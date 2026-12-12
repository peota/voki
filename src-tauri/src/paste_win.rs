//! Windows clipboard backend.
//!
//! A hidden message-only window on its own thread owns the clipboard while Voki
//! pastes. The dictation is put on the clipboard with delayed rendering
//! (`SetClipboardData(CF_UNICODETEXT, NULL)`), so Windows sends that window
//! `WM_RENDERFORMAT` when an app actually reads it, which is the paste.
//! `WM_DESTROYCLIPBOARD` means someone else took the clipboard.

use crate::paste::{ClipEvent, ClipboardBackend, SnapshotInfo};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{channel, Receiver, Sender};
use std::collections::HashSet;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};
use windows_sys::Win32::Foundation::{GlobalFree, HANDLE, HWND, LPARAM, LRESULT, WPARAM};
use windows_sys::Win32::Graphics::Gdi::{DeleteEnhMetaFile, GetEnhMetaFileBits, SetEnhMetaFileBits};
use windows_sys::Win32::System::DataExchange::{
    CloseClipboard, EmptyClipboard, EnumClipboardFormats, GetClipboardData, GetClipboardOwner, GetOpenClipboardWindow,
    OpenClipboard, RegisterClipboardFormatW, SetClipboardData,
};
use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
use windows_sys::Win32::System::Memory::{GlobalAlloc, GlobalLock, GlobalSize, GlobalUnlock, GMEM_MOVEABLE};
use windows_sys::Win32::System::Ole::{
    CF_BITMAP, CF_DSPBITMAP, CF_DSPENHMETAFILE, CF_DSPMETAFILEPICT, CF_ENHMETAFILE, CF_METAFILEPICT, CF_OWNERDISPLAY,
    CF_PALETTE, CF_UNICODETEXT,
};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, DispatchMessageW, GetForegroundWindow, GetMessageW, GetWindowThreadProcessId,
    PostMessageW, RegisterClassW, HWND_MESSAGE, MSG, WM_APP, WM_DESTROYCLIPBOARD, WM_RENDERALLFORMATS, WM_RENDERFORMAT,
    WNDCLASSW,
};

/// Run a closure on the clipboard thread (lparam: `Box<Job>`).
const WM_RUN: u32 = WM_APP + 1;
/// A clipboard bigger than this isn't saved (and so isn't restored).
const MAX_SNAPSHOT_BYTES: usize = 64 * 1024 * 1024;

type Job = Box<dyn FnOnce() + Send>;

/// The dictation, as NUL-terminated UTF-16, until an app asks for it.
static PENDING: Mutex<Option<Vec<u16>>> = Mutex::new(None);
/// Where render requests and ownership changes go while a paste is watched.
static EVENTS: Mutex<Option<Sender<ClipEvent>>> = Mutex::new(None);
/// Set while Voki empties the clipboard itself, so that isn't "someone else took it".
static SELF_EMPTYING: AtomicBool = AtomicBool::new(false);
/// Jobs posted by Voki and not yet run. WM_RUN is only honoured for these, so
/// another process posting to the window can't make it run an arbitrary pointer.
static OUTSTANDING: Mutex<Option<HashSet<usize>>> = Mutex::new(None);

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

fn notify(event: ClipEvent) {
    if let Ok(events) = EVENTS.lock() {
        if let Some(tx) = events.as_ref() {
            let _ = tx.send(event);
        }
    }
}

/// The clipboard thread's window, created on first use.
fn window() -> Result<isize, String> {
    static WINDOW: OnceLock<Result<isize, String>> = OnceLock::new();
    WINDOW
        .get_or_init(|| {
            let (tx, rx) = channel();
            let spawned = std::thread::Builder::new().name("voki-clipboard".into()).spawn(move || unsafe {
                let instance = GetModuleHandleW(std::ptr::null());
                let class = wide("VokiClipboardOwner");
                let mut wc: WNDCLASSW = std::mem::zeroed();
                wc.lpfnWndProc = Some(wndproc);
                wc.hInstance = instance;
                wc.lpszClassName = class.as_ptr();
                RegisterClassW(&wc);
                let hwnd = CreateWindowExW(
                    0,
                    class.as_ptr(),
                    std::ptr::null(),
                    0,
                    0,
                    0,
                    0,
                    0,
                    HWND_MESSAGE,
                    std::ptr::null_mut(),
                    instance,
                    std::ptr::null(),
                );
                if hwnd.is_null() {
                    let _ = tx.send(Err("Couldn't create the clipboard window".to_string()));
                    return;
                }
                let _ = tx.send(Ok(hwnd as isize));
                let mut msg: MSG = std::mem::zeroed();
                while GetMessageW(&mut msg, std::ptr::null_mut(), 0, 0) > 0 {
                    DispatchMessageW(&msg);
                }
            });
            match spawned {
                Ok(_) => rx.recv().unwrap_or_else(|_| Err("Clipboard thread failed".into())),
                Err(e) => Err(format!("Couldn't start the clipboard thread: {}", e)),
            }
        })
        .clone()
}

/// Run `f` on the clipboard thread, where the window that owns the clipboard lives.
fn on_clipboard_thread<R: Send + 'static>(f: impl FnOnce(HWND) -> R + Send + 'static) -> Result<R, String> {
    let hwnd = window()?;
    let (tx, rx) = channel();
    let job: Job = Box::new(move || {
        let _ = tx.send(f(hwnd as HWND));
    });
    let raw = Box::into_raw(Box::new(job));
    if let Ok(mut jobs) = OUTSTANDING.lock() {
        jobs.get_or_insert_with(HashSet::new).insert(raw as usize);
    }
    unsafe {
        if PostMessageW(hwnd as HWND, WM_RUN, 0, raw as LPARAM) == 0 {
            if let Ok(mut jobs) = OUTSTANDING.lock() {
                jobs.get_or_insert_with(HashSet::new).remove(&(raw as usize));
            }
            drop(Box::from_raw(raw));
            return Err("Clipboard thread unavailable".into());
        }
    }
    rx.recv_timeout(Duration::from_secs(10)).map_err(|_| "Clipboard thread didn't respond".to_string())
}

unsafe extern "system" fn wndproc(hwnd: HWND, msg: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    match msg {
        WM_RUN => {
            let ours = OUTSTANDING
                .lock()
                .ok()
                .is_some_and(|mut jobs| jobs.get_or_insert_with(HashSet::new).remove(&(lparam as usize)));
            if ours {
                let job = Box::from_raw(lparam as *mut Job);
                job();
            }
            0
        }
        // An app is reading the dictation: render it now (the clipboard is already open)
        WM_RENDERFORMAT => {
            if wparam as u32 == CF_UNICODETEXT as u32 {
                render_pending();
                if read_by_foreground_app() {
                    notify(ClipEvent::DataRequested);
                }
            }
            0
        }
        // Voki is exiting while it still owns delayed data: render it for good
        WM_RENDERALLFORMATS => {
            if OpenClipboard(hwnd) != 0 {
                if GetClipboardOwner() == hwnd {
                    render_pending();
                }
                CloseClipboard();
            }
            0
        }
        WM_DESTROYCLIPBOARD => {
            if !SELF_EMPTYING.load(Ordering::SeqCst) {
                if let Ok(mut p) = PENDING.lock() {
                    *p = None;
                }
                notify(ClipEvent::OwnershipLost);
            }
            0
        }
        _ => DefWindowProcW(hwnd, msg, wparam, lparam),
    }
}

/// Whether the app reading the clipboard is the one in front (the paste target),
/// rather than a clipboard tool in the background. Unknown counts as yes.
unsafe fn read_by_foreground_app() -> bool {
    let reader = GetOpenClipboardWindow();
    let foreground = GetForegroundWindow();
    if reader.is_null() || foreground.is_null() {
        return true;
    }
    let (mut reader_pid, mut foreground_pid) = (0u32, 0u32);
    GetWindowThreadProcessId(reader, &mut reader_pid);
    GetWindowThreadProcessId(foreground, &mut foreground_pid);
    reader_pid == 0 || reader_pid == foreground_pid
}

/// SetClipboardData with a copy of `bytes` in global memory. The clipboard must be open.
unsafe fn set_global(format: u32, bytes: &[u8]) -> bool {
    let h = GlobalAlloc(GMEM_MOVEABLE, bytes.len().max(1));
    if h.is_null() {
        return false;
    }
    let p = GlobalLock(h) as *mut u8;
    if p.is_null() {
        GlobalFree(h);
        return false;
    }
    std::ptr::copy_nonoverlapping(bytes.as_ptr(), p, bytes.len());
    GlobalUnlock(h);
    if SetClipboardData(format, h as HANDLE).is_null() {
        GlobalFree(h);
        return false;
    }
    true
}

unsafe fn render_pending() {
    let text = PENDING.lock().ok().and_then(|p| p.clone());
    if let Some(text) = text {
        let bytes = std::slice::from_raw_parts(text.as_ptr() as *const u8, text.len() * 2);
        set_global(CF_UNICODETEXT as u32, bytes);
    }
}

/// OpenClipboard, retrying while another app has it open.
unsafe fn open(hwnd: HWND) -> Result<(), String> {
    for _ in 0..25 {
        if OpenClipboard(hwnd) != 0 {
            return Ok(());
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    Err("The clipboard is in use by another app".into())
}

/// Formats whose data isn't plain memory. Bitmaps and metafile pictures are
/// synthesized by Windows from CF_DIB / CF_ENHMETAFILE, which are saved.
fn is_handle_format(format: u32) -> bool {
    let f = format;
    f == CF_BITMAP as u32
        || f == CF_METAFILEPICT as u32
        || f == CF_PALETTE as u32
        || f == CF_OWNERDISPLAY as u32
        || f == CF_DSPBITMAP as u32
        || f == CF_DSPMETAFILEPICT as u32
        || f == CF_DSPENHMETAFILE as u32
        // CF_PRIVATEFIRST..=CF_PRIVATELAST and CF_GDIOBJFIRST..=CF_GDIOBJLAST
        || (0x0200..=0x03FF).contains(&f)
}

enum Data {
    Global(Vec<u8>),
    EnhMetafile(Vec<u8>),
}

pub(crate) struct WinSnapshot {
    formats: Vec<(u32, Data)>,
    complete: bool,
}

impl SnapshotInfo for WinSnapshot {
    fn is_empty(&self) -> bool {
        self.formats.is_empty()
    }
    fn is_complete(&self) -> bool {
        self.complete
    }
}

unsafe fn take_snapshot(hwnd: HWND) -> Result<WinSnapshot, String> {
    open(hwnd)?;
    let mut formats = Vec::new();
    let mut complete = true;
    let mut total = 0usize;
    let mut format = 0u32;
    loop {
        format = EnumClipboardFormats(format);
        if format == 0 {
            break;
        }
        if format == CF_ENHMETAFILE as u32 {
            let h = GetClipboardData(format);
            let size = if h.is_null() { 0 } else { GetEnhMetaFileBits(h as _, 0, std::ptr::null_mut()) };
            if size == 0 {
                complete = false;
                continue;
            }
            let mut bits = vec![0u8; size as usize];
            GetEnhMetaFileBits(h as _, size, bits.as_mut_ptr());
            total += bits.len();
            formats.push((format, Data::EnhMetafile(bits)));
            continue;
        }
        if is_handle_format(format) {
            continue;
        }
        let h = GetClipboardData(format);
        if h.is_null() {
            continue;
        }
        let size = GlobalSize(h as _);
        if size == 0 {
            continue;
        }
        let p = GlobalLock(h as _) as *const u8;
        if p.is_null() {
            continue;
        }
        total += size;
        if total > MAX_SNAPSHOT_BYTES {
            GlobalUnlock(h as _);
            complete = false;
            break;
        }
        let bytes = std::slice::from_raw_parts(p, size).to_vec();
        GlobalUnlock(h as _);
        formats.push((format, Data::Global(bytes)));
    }
    CloseClipboard();
    Ok(WinSnapshot { formats, complete })
}

unsafe fn empty(hwnd: HWND) -> Result<(), String> {
    open(hwnd)?;
    SELF_EMPTYING.store(true, Ordering::SeqCst);
    let ok = EmptyClipboard() != 0;
    SELF_EMPTYING.store(false, Ordering::SeqCst);
    if !ok {
        CloseClipboard();
        return Err("Couldn't take the clipboard".into());
    }
    Ok(())
}

unsafe fn put(hwnd: HWND, text: Vec<u16>, for_paste: bool) -> Result<(), String> {
    empty(hwnd)?;
    if for_paste {
        if let Ok(mut p) = PENDING.lock() {
            *p = Some(text);
        }
        SetClipboardData(CF_UNICODETEXT as u32, std::ptr::null_mut());
        // Keep this transient text out of Win+V history, cloud clipboard and clipboard managers
        let no: [u8; 4] = 0u32.to_le_bytes();
        for name in [
            "ExcludeClipboardContentFromMonitorProcessing",
            "CanIncludeInClipboardHistory",
            "CanUploadToCloudClipboard",
            "Clipboard Viewer Ignore",
        ] {
            let format = RegisterClipboardFormatW(wide(name).as_ptr());
            if format != 0 {
                set_global(format, &no);
            }
        }
    } else {
        if let Ok(mut p) = PENDING.lock() {
            *p = None;
        }
        let bytes = std::slice::from_raw_parts(text.as_ptr() as *const u8, text.len() * 2);
        set_global(CF_UNICODETEXT as u32, bytes);
    }
    CloseClipboard();
    Ok(())
}

/// Put the snapshot back if Voki still owns the clipboard, checked with the
/// clipboard open so nobody can copy in between. Ok(false): it doesn't.
unsafe fn restore_snapshot(hwnd: HWND, snapshot: &WinSnapshot, only_if_ours: bool) -> Result<bool, String> {
    open(hwnd)?;
    if only_if_ours && GetClipboardOwner() != hwnd {
        CloseClipboard();
        return Ok(false);
    }
    SELF_EMPTYING.store(true, Ordering::SeqCst);
    let emptied = EmptyClipboard() != 0;
    SELF_EMPTYING.store(false, Ordering::SeqCst);
    if !emptied {
        CloseClipboard();
        return Err("Couldn't take the clipboard".into());
    }
    if let Ok(mut p) = PENDING.lock() {
        *p = None;
    }
    for (format, data) in &snapshot.formats {
        match data {
            Data::Global(bytes) => {
                set_global(*format, bytes);
            }
            Data::EnhMetafile(bits) => {
                let h = SetEnhMetaFileBits(bits.len() as u32, bits.as_ptr());
                if !h.is_null() && SetClipboardData(*format, h as HANDLE).is_null() {
                    DeleteEnhMetaFile(h);
                }
            }
        }
    }
    CloseClipboard();
    Ok(true)
}

/// Replace the on-request dictation with real data, if it is still Voki's.
unsafe fn render_for_good(hwnd: HWND) {
    if open(hwnd).is_err() {
        return;
    }
    if GetClipboardOwner() == hwnd {
        render_pending();
    }
    CloseClipboard();
}

/// One paste's view of the Windows clipboard.
pub(crate) struct WinClipboard {
    events: Option<Receiver<ClipEvent>>,
    armed_at: Instant,
}

impl WinClipboard {
    pub(crate) fn new() -> Self {
        Self { events: None, armed_at: Instant::now() }
    }
}

impl Drop for WinClipboard {
    fn drop(&mut self) {
        if let Ok(mut events) = EVENTS.lock() {
            *events = None;
        }
    }
}

impl ClipboardBackend for WinClipboard {
    type Snapshot = WinSnapshot;

    fn snapshot(&mut self) -> Result<WinSnapshot, String> {
        // The snapshot crosses threads only as owned bytes
        struct SendSnapshot(WinSnapshot);
        unsafe impl Send for SendSnapshot {}
        on_clipboard_thread(|hwnd| unsafe { take_snapshot(hwnd).map(SendSnapshot) })?.map(|s| s.0)
    }

    fn put_text(&mut self, text: &str, for_paste: bool) -> Result<(), String> {
        let text = wide(text);
        on_clipboard_thread(move |hwnd| unsafe { put(hwnd, text, for_paste) })?
    }

    fn arm(&mut self) {
        let (tx, rx) = channel();
        if let Ok(mut events) = EVENTS.lock() {
            *events = Some(tx);
        }
        self.events = Some(rx);
        self.armed_at = Instant::now();
    }

    fn now(&self) -> Duration {
        self.armed_at.elapsed()
    }

    fn next_event(&mut self, wait: Duration) -> Option<ClipEvent> {
        self.events.as_ref()?.recv_timeout(wait).ok()
    }

    fn pause(&mut self, d: Duration) {
        std::thread::sleep(d);
    }

    fn restore_if_ours(&mut self, snapshot: &WinSnapshot) -> Result<bool, String> {
        restore_on_thread(snapshot, true)
    }

    fn keep_text(&mut self) {
        let _ = on_clipboard_thread(|hwnd| unsafe { render_for_good(hwnd) });
    }
}

/// Restore on the clipboard thread from a copy of the bytes.
fn restore_on_thread(snapshot: &WinSnapshot, only_if_ours: bool) -> Result<bool, String> {
    let formats: Vec<(u32, bool, Vec<u8>)> = snapshot
        .formats
        .iter()
        .map(|(f, d)| match d {
            Data::Global(b) => (*f, false, b.clone()),
            Data::EnhMetafile(b) => (*f, true, b.clone()),
        })
        .collect();
    on_clipboard_thread(move |hwnd| unsafe {
        let snapshot = WinSnapshot {
            formats: formats
                .into_iter()
                .map(|(f, emf, b)| (f, if emf { Data::EnhMetafile(b) } else { Data::Global(b) }))
                .collect(),
            complete: true,
        };
        restore_snapshot(hwnd, &snapshot, only_if_ours)
    })?
}

// ---- Selection capture (transform dictations) ----

/// Changes whenever anything is put on the clipboard.
pub(crate) fn sequence_number() -> u32 {
    unsafe { windows_sys::Win32::System::DataExchange::GetClipboardSequenceNumber() }
}

/// The clipboard's text, if it has any.
pub(crate) fn read_text() -> Result<Option<String>, String> {
    on_clipboard_thread(|hwnd| unsafe {
        open(hwnd)?;
        let h = GetClipboardData(CF_UNICODETEXT as u32);
        let text = if h.is_null() {
            None
        } else {
            let p = GlobalLock(h as _) as *const u16;
            if p.is_null() {
                None
            } else {
                let max = GlobalSize(h as _) / 2;
                let len = (0..max).take_while(|&i| *p.add(i) != 0).count();
                let s = String::from_utf16_lossy(std::slice::from_raw_parts(p, len));
                GlobalUnlock(h as _);
                Some(s)
            }
        };
        CloseClipboard();
        Ok(text)
    })?
}

/// Put a snapshot back whoever owns the clipboard now (the copy Voki asked for).
pub(crate) fn restore_always(snapshot: &WinSnapshot) -> Result<(), String> {
    restore_on_thread(snapshot, false).map(|_| ())
}

/// These use the real Windows clipboard (and put back what was on it), so they
/// only run on request: `cargo test --lib paste_win -- --ignored --test-threads=1`
#[cfg(test)]
mod system_tests {
    use super::*;

    /// What another app would see if it pasted now.
    fn read_text_as_other_app() -> Option<String> {
        std::thread::spawn(|| unsafe {
            open(std::ptr::null_mut()).ok()?;
            let h = GetClipboardData(CF_UNICODETEXT as u32);
            let text = if h.is_null() {
                None
            } else {
                let p = GlobalLock(h as _) as *const u16;
                let len = (0..).take_while(|&i| *p.add(i) != 0).count();
                let s = String::from_utf16_lossy(std::slice::from_raw_parts(p, len));
                GlobalUnlock(h as _);
                Some(s)
            };
            CloseClipboard();
            text
        })
        .join()
        .unwrap()
    }

    fn copy_as_other_app(text: &str) {
        let text = wide(text);
        std::thread::spawn(move || unsafe {
            open(std::ptr::null_mut()).unwrap();
            EmptyClipboard();
            let bytes = std::slice::from_raw_parts(text.as_ptr() as *const u8, text.len() * 2);
            set_global(CF_UNICODETEXT as u32, bytes);
            CloseClipboard();
        })
        .join()
        .unwrap();
    }

    /// Puts the user's clipboard back even if a test panics.
    struct KeepUserClipboard(Option<WinSnapshot>);
    impl Drop for KeepUserClipboard {
        fn drop(&mut self) {
            if let Some(s) = self.0.take() {
                struct SendSnapshot(WinSnapshot);
                unsafe impl Send for SendSnapshot {}
                let s = SendSnapshot(s);
                let _ = on_clipboard_thread(move |hwnd| unsafe {
                    let s = s;
                    restore_snapshot(hwnd, &s.0, false)
                });
            }
        }
    }

    #[test]
    #[ignore = "uses the system clipboard"]
    fn paste_is_detected_and_clipboard_restored() {
        let _keep = KeepUserClipboard(WinClipboard::new().snapshot().ok());
        let mut b = WinClipboard::new();
        b.put_text("what the user had copied", false).unwrap();
        let saved = b.snapshot().unwrap();
        assert!(!saved.is_empty() && saved.is_complete());

        b.put_text("the dictation", true).unwrap();
        b.arm();
        assert_eq!(b.next_event(Duration::from_millis(100)), None, "nothing read yet");
        assert_eq!(read_text_as_other_app().as_deref(), Some("the dictation"));
        assert_eq!(b.next_event(Duration::from_secs(2)), Some(ClipEvent::DataRequested));

        assert_eq!(b.restore_if_ours(&saved), Ok(true));
        assert_eq!(read_text_as_other_app().as_deref(), Some("what the user had copied"));
    }

    #[test]
    #[ignore = "uses the system clipboard"]
    fn a_copy_by_someone_else_is_seen() {
        let _keep = KeepUserClipboard(WinClipboard::new().snapshot().ok());
        let mut b = WinClipboard::new();
        b.put_text("the dictation", true).unwrap();
        b.arm();
        copy_as_other_app("copied meanwhile");
        assert_eq!(b.next_event(Duration::from_secs(2)), Some(ClipEvent::OwnershipLost));
        let saved = WinClipboard::new().snapshot().unwrap();
        assert_eq!(b.restore_if_ours(&saved), Ok(false), "never restores over someone else's copy");
        assert_eq!(read_text_as_other_app().as_deref(), Some("copied meanwhile"));
    }

    #[test]
    #[ignore = "uses the system clipboard"]
    fn kept_text_no_longer_depends_on_voki() {
        let _keep = KeepUserClipboard(WinClipboard::new().snapshot().ok());
        let mut b = WinClipboard::new();
        b.put_text("the dictation", true).unwrap();
        b.keep_text();
        b.arm();
        // Rendered for real: reading it asks Voki for nothing
        assert_eq!(read_text_as_other_app().as_deref(), Some("the dictation"));
        assert_eq!(b.next_event(Duration::from_millis(300)), None);
    }

    #[test]
    #[ignore = "uses the system clipboard"]
    fn mixed_direction_clipboard() {
        let _keep = KeepUserClipboard(WinClipboard::new().snapshot().ok());
        for text in crate::history::MIXED_DIRECTION_SAMPLES {
            // Delayed rendering (auto-paste) and a plain copy both hand over the exact characters
            let mut b = WinClipboard::new();
            b.put_text(text, true).unwrap();
            b.arm();
            assert_eq!(read_text_as_other_app().as_deref(), Some(*text));
            let mut b = WinClipboard::new();
            b.put_text(text, false).unwrap();
            assert_eq!(read_text_as_other_app().as_deref(), Some(*text));
        }
    }

    #[test]
    #[ignore = "uses the system clipboard"]
    fn full_insert_restores_after_a_paste() {
        let _keep = KeepUserClipboard(WinClipboard::new().snapshot().ok());
        let mut b = WinClipboard::new();
        b.put_text("before", false).unwrap();
        // Stand in for Ctrl+V: another app reads the clipboard
        let paste = || {
            std::thread::spawn(|| {
                std::thread::sleep(Duration::from_millis(50));
                read_text_as_other_app()
            });
            Ok(())
        };
        let mode = crate::paste::Mode::Detect { timeout: Duration::from_secs(2), grace: Duration::from_millis(150) };
        let out = crate::paste::run_insert(&mut b, paste, true, "dictated", true, true, mode).unwrap();
        assert_eq!(out, crate::paste::InsertOutcome::Pasted);
        assert_eq!(read_text_as_other_app().as_deref(), Some("before"));
    }
}
