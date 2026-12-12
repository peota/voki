//! macOS clipboard backend (NSPasteboard), and the Accessibility check that
//! simulated paste keys need.
//!
//! There's no paste signal here: the restore waits a bounded delay, and is
//! skipped if the pasteboard's changeCount moved (someone else wrote to it).

use crate::paste::{ClipEvent, ClipboardBackend, SnapshotInfo};
use objc2::rc::Retained;
use objc2::runtime::ProtocolObject;
use objc2_app_kit::{NSPasteboard, NSPasteboardItem, NSPasteboardTypeString, NSPasteboardWriting};
use objc2_foundation::{NSArray, NSData, NSString};
use std::ffi::c_void;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};
use tauri::AppHandle;

/// Marks content as short-lived so clipboard managers skip it (nspasteboard.org).
const TRANSIENT_TYPE: &str = "org.nspasteboard.TransientType";
/// How often the changeCount is checked while waiting to restore.
const POLL: Duration = Duration::from_millis(25);

/// Every item on the pasteboard, as (type, bytes) pairs.
pub(crate) struct MacSnapshot {
    items: Vec<Vec<(String, Vec<u8>)>>,
    complete: bool,
}

impl SnapshotInfo for MacSnapshot {
    fn is_empty(&self) -> bool {
        self.items.iter().all(|item| item.is_empty())
    }
    fn is_complete(&self) -> bool {
        self.complete
    }
}

pub(crate) struct MacClipboard {
    app: AppHandle,
    /// changeCount right after Voki's write
    ours: Option<isize>,
    armed_at: Instant,
}

impl MacClipboard {
    pub(crate) fn new(app: AppHandle) -> Self {
        Self { app, ours: None, armed_at: Instant::now() }
    }

    /// AppKit objects are used on the main thread only.
    fn on_main<R: Send + 'static>(&self, f: impl FnOnce() -> R + Send + 'static) -> Result<R, String> {
        let (tx, rx) = std::sync::mpsc::channel();
        self.app
            .run_on_main_thread(move || {
                let _ = tx.send(f());
            })
            .map_err(|e| e.to_string())?;
        rx.recv_timeout(Duration::from_secs(10)).map_err(|_| "Main thread didn't respond".to_string())
    }

    fn change_count(&self) -> Option<isize> {
        self.on_main(|| NSPasteboard::generalPasteboard().changeCount()).ok()
    }

    /// Changes whenever anything is put on the pasteboard (selection capture).
    pub(crate) fn current_change_count(&self) -> Option<isize> {
        self.change_count()
    }

    /// The pasteboard's text, if it has any.
    pub(crate) fn read_text(&self) -> Result<Option<String>, String> {
        self.on_main(|| {
            NSPasteboard::generalPasteboard()
                .stringForType(unsafe { NSPasteboardTypeString })
                .map(|s| s.to_string())
        })
    }

    /// Put a snapshot back whoever wrote last (the copy Voki asked for).
    pub(crate) fn restore_always(&self, snapshot: &MacSnapshot) -> Result<(), String> {
        let items = snapshot.items.clone();
        self.on_main(move || write_items(&items))
    }
}

/// Replace the pasteboard's contents with saved items. Main thread only.
fn write_items(items: &[Vec<(String, Vec<u8>)>]) {
    let pasteboard = NSPasteboard::generalPasteboard();
    pasteboard.clearContents();
    let objects: Vec<Retained<ProtocolObject<dyn NSPasteboardWriting>>> = items
        .iter()
        .map(|entries| {
            let item = NSPasteboardItem::new();
            for (ty, bytes) in entries {
                item.setData_forType(&NSData::with_bytes(bytes), &NSString::from_str(ty));
            }
            ProtocolObject::from_retained(item)
        })
        .collect();
    pasteboard.writeObjects(&NSArray::from_retained_slice(&objects));
}

impl ClipboardBackend for MacClipboard {
    type Snapshot = MacSnapshot;

    fn snapshot(&mut self) -> Result<MacSnapshot, String> {
        self.on_main(|| {
            let pasteboard = NSPasteboard::generalPasteboard();
            let mut items = Vec::new();
            let mut complete = true;
            if let Some(list) = pasteboard.pasteboardItems() {
                for item in list.to_vec() {
                    let mut entries = Vec::new();
                    for ty in item.types().to_vec() {
                        match item.dataForType(&ty) {
                            Some(data) => entries.push((ty.to_string(), data.to_vec())),
                            // Promised data (e.g. file promises) can't be saved
                            None => complete = false,
                        }
                    }
                    items.push(entries);
                }
            }
            MacSnapshot { items, complete }
        })
    }

    fn put_text(&mut self, text: &str, for_paste: bool) -> Result<(), String> {
        let text = text.to_string();
        let count = self.on_main(move || {
            let pasteboard = NSPasteboard::generalPasteboard();
            pasteboard.clearContents();
            pasteboard.setString_forType(&NSString::from_str(&text), unsafe { NSPasteboardTypeString });
            if for_paste {
                pasteboard.setData_forType(Some(&NSData::new()), &NSString::from_str(TRANSIENT_TYPE));
            }
            pasteboard.changeCount()
        })?;
        self.ours = Some(count);
        Ok(())
    }

    fn pause(&mut self, d: Duration) {
        std::thread::sleep(d);
    }

    fn arm(&mut self) {
        self.armed_at = Instant::now();
    }

    fn now(&self) -> Duration {
        self.armed_at.elapsed()
    }

    fn next_event(&mut self, wait: Duration) -> Option<ClipEvent> {
        let until = Instant::now() + wait;
        while Instant::now() < until {
            if self.ours.is_none() || self.change_count() != self.ours {
                return Some(ClipEvent::OwnershipLost);
            }
            std::thread::sleep(POLL.min(until.saturating_duration_since(Instant::now())));
        }
        None
    }

    fn restore_if_ours(&mut self, snapshot: &MacSnapshot) -> Result<bool, String> {
        let Some(ours) = self.ours else { return Ok(false) };
        let items = snapshot.items.clone();
        // Check and restore in one main-thread step
        self.on_main(move || {
            let pasteboard = NSPasteboard::generalPasteboard();
            if pasteboard.changeCount() != ours {
                return false;
            }
            write_items(&items);
            true
        })
    }

    /// The text is ordinary pasteboard data already.
    fn keep_text(&mut self) {}
}

#[link(name = "ApplicationServices", kind = "framework")]
extern "C" {
    fn AXIsProcessTrustedWithOptions(options: *const c_void) -> bool;
    static kAXTrustedCheckOptionPrompt: *const c_void;
}

#[link(name = "CoreFoundation", kind = "framework")]
extern "C" {
    static kCFBooleanTrue: *const c_void;
    static kCFTypeDictionaryKeyCallBacks: c_void;
    static kCFTypeDictionaryValueCallBacks: c_void;
    fn CFDictionaryCreate(
        allocator: *const c_void,
        keys: *const *const c_void,
        values: *const *const c_void,
        count: isize,
        key_callbacks: *const c_void,
        value_callbacks: *const c_void,
    ) -> *const c_void;
    fn CFRelease(cf: *const c_void);
}

/// Whether Voki may send keystrokes to other apps. The first time it may not,
/// macOS shows its prompt to grant the Accessibility permission.
pub(crate) fn accessibility_trusted() -> bool {
    static PROMPTED: AtomicBool = AtomicBool::new(false);
    let prompt = !PROMPTED.swap(true, Ordering::SeqCst);
    unsafe {
        if !prompt {
            return AXIsProcessTrustedWithOptions(std::ptr::null());
        }
        let keys = [kAXTrustedCheckOptionPrompt];
        let values = [kCFBooleanTrue];
        let options = CFDictionaryCreate(
            std::ptr::null(),
            keys.as_ptr(),
            values.as_ptr(),
            1,
            &kCFTypeDictionaryKeyCallBacks as *const c_void,
            &kCFTypeDictionaryValueCallBacks as *const c_void,
        );
        let trusted = AXIsProcessTrustedWithOptions(options);
        if !options.is_null() {
            CFRelease(options);
        }
        trusted
    }
}
