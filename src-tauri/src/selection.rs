//! The selected text in the app being typed into, for transform dictations:
//! save the clipboard, send the copy keys, read what arrived, put the
//! clipboard back. Never sends Ctrl+C where it could interrupt a program.

use std::time::{Duration, Instant};

/// How long the app gets to put its selection on the clipboard.
const COPY_WAIT: Duration = Duration::from_millis(400);
/// Remote desktops and VMs sync the clipboard late: a copy arriving this much
/// later still has to be read and undone.
const LATE_COPY_WAIT: Duration = Duration::from_millis(600);
/// The user may still be letting go of the transform hotkey.
const MODIFIERS_WAIT: Duration = Duration::from_millis(1500);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum CopyKeys {
    /// Ctrl+Insert: copy in Windows apps and terminals alike, never an interrupt.
    CtrlInsert,
    CtrlC,
    /// macOS
    CmdC,
}

/// The copy shortcuts to try, in order, for the app with keyboard focus.
/// Ctrl+C only where it can't stop a program, and never for an unknown app.
#[cfg_attr(target_os = "macos", allow(dead_code))]
pub(crate) fn copy_keys(app: Option<&crate::apps::ForegroundApp>) -> Vec<CopyKeys> {
    if cfg!(target_os = "macos") {
        return vec![CopyKeys::CmdC];
    }
    match app {
        Some(a) if !crate::apps::ctrl_c_interrupts(a) => vec![CopyKeys::CtrlInsert, CopyKeys::CtrlC],
        _ => vec![CopyKeys::CtrlInsert],
    }
}

fn send(keys: CopyKeys) -> Result<(), String> {
    use enigo::{Direction, Key, Keyboard};
    let mut enigo = enigo::Enigo::new(&enigo::Settings::default()).map_err(|e| e.to_string())?;
    let (modifier, key) = match keys {
        #[cfg(windows)]
        CopyKeys::CtrlInsert => (Key::Control, Key::Insert),
        #[cfg(not(windows))]
        CopyKeys::CtrlInsert => (Key::Control, Key::Unicode('c')),
        CopyKeys::CtrlC => (Key::Control, Key::Unicode('c')),
        CopyKeys::CmdC => (Key::Meta, Key::Unicode('c')),
    };
    enigo.key(modifier, Direction::Press).map_err(|e| e.to_string())?;
    let clicked = enigo.key(key, Direction::Click).map_err(|e| e.to_string());
    enigo.key(modifier, Direction::Release).map_err(|e| e.to_string())?;
    clicked
}

/// Wait until `changed()` says the clipboard moved, or `limit` passes.
fn wait_for(limit: Duration, mut changed: impl FnMut() -> bool) -> bool {
    let start = Instant::now();
    while start.elapsed() < limit {
        if changed() {
            return true;
        }
        std::thread::sleep(Duration::from_millis(15));
    }
    changed()
}

/// One copy attempt against some clipboard: its change counter, the copy keys,
/// reading, and putting the saved contents back.
trait Clip {
    fn moved(&self) -> bool;
    fn read(&self) -> Result<Option<String>, String>;
    fn restore(&self) -> Result<(), String>;
}

/// Send each set of copy keys until the clipboard moves; read what arrived,
/// then always put the clipboard back, even a copy that came in late.
fn copy_with(clip: &impl Clip, keys: &[CopyKeys], send: impl Fn(CopyKeys) -> Result<(), String>) -> Result<Option<String>, String> {
    let mut copied = false;
    for &k in keys {
        send(k)?;
        if wait_for(COPY_WAIT, || clip.moved()) {
            copied = true;
            break;
        }
    }
    if !copied && !wait_for(LATE_COPY_WAIT, || clip.moved()) {
        // Nothing arrived: nothing was selected, and the clipboard is untouched
        return Ok(None);
    }
    // Let the app finish writing (delayed rendering), then read and put back
    std::thread::sleep(Duration::from_millis(30));
    let text = clip.read();
    if let Err(e) = clip.restore() {
        eprintln!("[selection] Couldn't put the clipboard back: {}", e);
    }
    // A late copy is undone but not used: it may not be the selection
    if !copied {
        return Ok(None);
    }
    Ok(text?.filter(|t| !t.trim().is_empty()))
}

/// The selection, or None when nothing was selected (the copy changed nothing).
pub fn capture(app: &tauri::AppHandle) -> Result<Option<String>, String> {
    // Not while a paste is still waiting to put the clipboard back
    let _turn = crate::paste::clipboard_turn();
    // Keys still held from the hotkey would turn the copy into another shortcut
    if !crate::paste::wait_for_modifiers_released(MODIFIERS_WAIT) {
        return Err("Keys were still held down. Let go of all keys, then try again".into());
    }
    platform_capture(app)
}

#[cfg(windows)]
fn platform_capture(app: &tauri::AppHandle) -> Result<Option<String>, String> {
    use crate::paste::ClipboardBackend;
    use crate::paste_win::{read_text, restore_always, sequence_number, WinClipboard, WinSnapshot};
    struct Win {
        snapshot: WinSnapshot,
        before: u32,
    }
    impl Clip for Win {
        fn moved(&self) -> bool {
            sequence_number() != self.before
        }
        fn read(&self) -> Result<Option<String>, String> {
            read_text()
        }
        // A partial snapshot is still better than leaving the selection there
        fn restore(&self) -> Result<(), String> {
            restore_always(&self.snapshot)
        }
    }
    let keys = copy_keys(crate::apps::foreground_app(app).as_ref());
    let snapshot = WinClipboard::new().snapshot()?;
    let clip = Win { snapshot, before: sequence_number() };
    copy_with(&clip, &keys, send)
}

#[cfg(target_os = "macos")]
fn platform_capture(app: &tauri::AppHandle) -> Result<Option<String>, String> {
    use crate::paste::ClipboardBackend;
    use crate::paste_mac::{MacClipboard, MacSnapshot};
    struct Mac {
        clipboard: MacClipboard,
        snapshot: MacSnapshot,
        before: Option<isize>,
    }
    impl Clip for Mac {
        fn moved(&self) -> bool {
            self.clipboard.current_change_count() != self.before
        }
        fn read(&self) -> Result<Option<String>, String> {
            self.clipboard.read_text()
        }
        fn restore(&self) -> Result<(), String> {
            self.clipboard.restore_always(&self.snapshot)
        }
    }
    if !crate::paste_mac::accessibility_trusted() {
        return Err("Grant Voki Accessibility access to change selected text".into());
    }
    let mut clipboard = MacClipboard::new(app.clone());
    let snapshot = clipboard.snapshot()?;
    let before = clipboard.current_change_count();
    copy_with(&Mac { clipboard, snapshot, before }, &[CopyKeys::CmdC], send)
}

#[cfg(not(any(windows, target_os = "macos")))]
fn platform_capture(_app: &tauri::AppHandle) -> Result<Option<String>, String> {
    Err("Selecting text isn't supported on this platform".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::apps::ForegroundApp;
    use std::cell::{Cell, RefCell};

    #[test]
    #[cfg(windows)]
    fn ctrl_c_only_where_it_cannot_interrupt() {
        let app = |id: &str, terminal: bool| ForegroundApp { id: id.into(), name: id.into(), terminal };
        assert_eq!(copy_keys(Some(&app("windowsterminal.exe", true))), vec![CopyKeys::CtrlInsert]);
        assert_eq!(copy_keys(Some(&app("python.exe", true))), vec![CopyKeys::CtrlInsert], "a console window");
        assert_eq!(copy_keys(Some(&app("code.exe", false))), vec![CopyKeys::CtrlInsert]);
        assert_eq!(copy_keys(Some(&app("winword.exe", false))), vec![CopyKeys::CtrlInsert, CopyKeys::CtrlC]);
        assert_eq!(copy_keys(None), vec![CopyKeys::CtrlInsert], "unknown app: no Ctrl+C");
    }

    /// A clipboard that moves after `moves_after` checks (never if None).
    struct Fake {
        checks: Cell<u32>,
        moves_after: Option<u32>,
        restored: Cell<bool>,
        sent: RefCell<Vec<CopyKeys>>,
    }
    impl Fake {
        fn new(moves_after: Option<u32>) -> Self {
            Fake { checks: Cell::new(0), moves_after, restored: Cell::new(false), sent: RefCell::new(vec![]) }
        }
    }
    impl Clip for Fake {
        fn moved(&self) -> bool {
            self.checks.set(self.checks.get() + 1);
            self.moves_after.is_some_and(|n| self.checks.get() > n)
        }
        fn read(&self) -> Result<Option<String>, String> {
            Ok(Some("selected".into()))
        }
        fn restore(&self) -> Result<(), String> {
            self.restored.set(true);
            Ok(())
        }
    }

    #[test]
    fn copy_reads_and_restores() {
        let fake = Fake::new(Some(2));
        let out = copy_with(&fake, &[CopyKeys::CtrlInsert, CopyKeys::CtrlC], |k| {
            fake.sent.borrow_mut().push(k);
            Ok(())
        });
        assert_eq!(out, Ok(Some("selected".into())));
        assert!(fake.restored.get());
        assert_eq!(*fake.sent.borrow(), vec![CopyKeys::CtrlInsert]);
    }

    #[test]
    fn nothing_selected_leaves_clipboard_alone() {
        let fake = Fake::new(None);
        assert_eq!(copy_with(&fake, &[CopyKeys::CtrlInsert], |_| Ok(())), Ok(None));
        assert!(!fake.restored.get());
    }

    #[test]
    fn late_copy_is_undone() {
        // Moves only after the normal wait (~27 checks of 15 ms): restored, not used
        let fake = Fake::new(Some(40));
        assert_eq!(copy_with(&fake, &[CopyKeys::CtrlInsert], |_| Ok(())), Ok(None));
        assert!(fake.restored.get());
    }
}
