//! Text insertion that gives the user their clipboard back.
//!
//! Auto-paste has to go through the clipboard. Voki saves what was there,
//! puts the dictation on it, sends the paste keys, and restores the saved
//! content only when that is safe:
//!
//! - Windows: the dictation is placed with *delayed rendering*, so Windows asks
//!   Voki for the text at the moment the target app actually pastes it. The
//!   restore happens shortly after that request. No request before the timeout
//!   (the paste failed, or went to a window that ignores it) means no restore:
//!   the dictation stays on the clipboard for a manual paste.
//! - macOS: there is no such signal in this implementation, so the restore
//!   waits a bounded delay.
//!
//! Either way, if anything else takes the clipboard in the meantime (the user
//! copies something), Voki leaves it alone.

use std::time::Duration;
use tauri::AppHandle;

#[derive(serde::Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum InsertOutcome {
    /// Auto-paste off: the text is on the clipboard.
    Copied,
    /// Pasted, and the user's clipboard is back (or there was nothing to restore).
    Pasted,
    /// Pasted, but the clipboard was left as is: something else changed it, or
    /// the old content couldn't be saved whole or put back.
    PastedNotRestored,
    /// The paste keys went out but no app read the text in time (a window that
    /// ignores them, e.g. one running as administrator). The text stays on the
    /// clipboard for a manual paste.
    PasteNotSeen,
    /// The paste keys couldn't be sent (no Accessibility permission on macOS, or
    /// input failed). The text is on the clipboard for a manual paste.
    PasteUnavailable,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum ClipEvent {
    /// The target app asked for the text: the paste is happening.
    DataRequested,
    /// Something else took the clipboard.
    OwnershipLost,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Mode {
    /// Restore `grace` after the paste is detected; give up at `timeout`.
    Detect { timeout: Duration, grace: Duration },
    /// No detection: restore after a fixed delay (macOS).
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    Delay { after: Duration },
}

pub(crate) const DETECT_TIMEOUT_MS: u64 = 2000;
pub(crate) const DETECT_GRACE_MS: u64 = 150;
// Used by the macOS backend
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) const DELAY_MS: u64 = 600;

/// Keep a user-set restore delay/timeout within sane bounds.
pub(crate) fn clamp_restore_ms(ms: u64) -> u64 {
    ms.clamp(200, 5000)
}

pub(crate) trait SnapshotInfo {
    fn is_empty(&self) -> bool;
    /// False when part of the clipboard couldn't be saved; such a snapshot is never restored.
    fn is_complete(&self) -> bool;
}

pub(crate) trait ClipboardBackend {
    type Snapshot: SnapshotInfo;
    fn snapshot(&mut self) -> Result<Self::Snapshot, String>;
    /// `for_paste`: the text is only there for this paste (kept out of clipboard
    /// history; on Windows rendered on request, which is how the paste is seen).
    fn put_text(&mut self, text: &str, for_paste: bool) -> Result<(), String>;
    /// Sleep (a fake clock in tests).
    fn pause(&mut self, d: Duration);
    /// Start watching: events before this (clipboard monitors reacting to the
    /// write) don't count as the paste.
    fn arm(&mut self);
    /// Time since `arm`.
    fn now(&self) -> Duration;
    /// The next event, or None after `wait`.
    fn next_event(&mut self, wait: Duration) -> Option<ClipEvent>;
    /// Put the snapshot back, in one step with checking that Voki's text is
    /// still what's on the clipboard. Ok(false): it isn't, nothing was touched.
    fn restore_if_ours(&mut self, snapshot: &Self::Snapshot) -> Result<bool, String>;
    /// The dictation stays on the clipboard: make it permanent (on Windows it
    /// would otherwise vanish when Voki exits, being rendered on request).
    fn keep_text(&mut self);
}

/// Time for focus to return to the target window after the overlay hides,
/// before the paste keys go out (and before reads count as the paste).
const FOCUS_SETTLE: Duration = Duration::from_millis(60);

enum Decision {
    Wait(Duration),
    Restore,
    GiveUp,
}

/// When to restore, given what has been seen since the paste keys went out.
struct RestoreGuard {
    mode: Mode,
    last_request: Option<Duration>,
    lost: bool,
}

impl RestoreGuard {
    fn new(mode: Mode) -> Self {
        Self { mode, last_request: None, lost: false }
    }

    fn on_event(&mut self, event: ClipEvent, at: Duration) {
        match event {
            ClipEvent::DataRequested => self.last_request = Some(at),
            ClipEvent::OwnershipLost => self.lost = true,
        }
    }

    fn decide(&self, now: Duration) -> Decision {
        if self.lost {
            return Decision::GiveUp;
        }
        let due = |at: Duration| if now >= at { None } else { Some(at - now) };
        match self.mode {
            Mode::Detect { timeout, grace } => match self.last_request {
                Some(at) => due(at + grace).map_or(Decision::Restore, Decision::Wait),
                None => due(timeout).map_or(Decision::GiveUp, Decision::Wait),
            },
            Mode::Delay { after } => due(after).map_or(Decision::Restore, Decision::Wait),
        }
    }
}

/// Put `text` where the user is typing (or just on the clipboard), then give
/// the clipboard back when that's safe. `trusted`: the app may send keystrokes.
pub(crate) fn run_insert<B: ClipboardBackend>(
    backend: &mut B,
    paste_keys: impl FnOnce() -> Result<(), String>,
    trusted: bool,
    text: &str,
    auto_paste: bool,
    restore: bool,
    mode: Mode,
) -> Result<InsertOutcome, String> {
    if !auto_paste {
        backend.put_text(text, false)?;
        return Ok(InsertOutcome::Copied);
    }

    let snapshot = if restore {
        match backend.snapshot() {
            Ok(s) => Some(s),
            Err(e) => {
                eprintln!("[paste] Couldn't save the clipboard: {}", e);
                None
            }
        }
    } else {
        None
    };
    backend.put_text(text, true)?;
    if !trusted {
        backend.keep_text();
        return Ok(InsertOutcome::PasteUnavailable);
    }
    backend.pause(FOCUS_SETTLE);
    backend.arm();
    if let Err(e) = paste_keys() {
        eprintln!("[paste] Paste keys failed: {}", e);
        backend.keep_text();
        return Ok(InsertOutcome::PasteUnavailable);
    }

    let snapshot = match snapshot {
        Some(s) if !s.is_empty() && s.is_complete() => s,
        other => {
            // Nothing to put back: the dictation simply stays on the clipboard
            backend.keep_text();
            return Ok(match other {
                None if !restore => InsertOutcome::Pasted,
                Some(s) if s.is_empty() => InsertOutcome::Pasted,
                // Couldn't be saved, or not whole
                _ => InsertOutcome::PastedNotRestored,
            });
        }
    };

    let mut guard = RestoreGuard::new(mode);
    loop {
        match guard.decide(backend.now()) {
            Decision::Wait(wait) => {
                if let Some(event) = backend.next_event(wait) {
                    guard.on_event(event, backend.now());
                }
            }
            Decision::Restore => {
                return Ok(match backend.restore_if_ours(&snapshot) {
                    Ok(true) => InsertOutcome::Pasted,
                    Ok(false) => InsertOutcome::PastedNotRestored,
                    Err(e) => {
                        eprintln!("[paste] Couldn't restore the clipboard: {}", e);
                        backend.keep_text();
                        InsertOutcome::PastedNotRestored
                    }
                });
            }
            Decision::GiveUp => {
                backend.keep_text();
                return Ok(if guard.lost { InsertOutcome::PastedNotRestored } else { InsertOutcome::PasteNotSeen });
            }
        }
    }
}

/// One clipboard job at a time (inserts and selection captures): one that
/// starts while another is still waiting to restore the clipboard waits its turn.
static CLIPBOARD_TURN: std::sync::Mutex<()> = std::sync::Mutex::new(());

pub(crate) fn clipboard_turn() -> std::sync::MutexGuard<'static, ()> {
    CLIPBOARD_TURN.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// How long auto-paste waits for the user to let go of modifier keys.
const MODIFIERS_RELEASE_TIMEOUT: Duration = Duration::from_millis(1500);

/// A physical Ctrl/Alt/Shift/Win (Cmd/Option/Control/Shift on macOS) is down.
#[cfg(windows)]
fn modifiers_down() -> bool {
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_CONTROL, VK_LWIN, VK_MENU, VK_RWIN, VK_SHIFT};
    [VK_CONTROL, VK_MENU, VK_SHIFT, VK_LWIN, VK_RWIN]
        .iter()
        .any(|&vk| (unsafe { GetAsyncKeyState(vk as i32) } as u16) & 0x8000 != 0)
}

#[cfg(target_os = "macos")]
fn modifiers_down() -> bool {
    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGEventSourceFlagsState(state_id: i32) -> u64;
    }
    // kCGEventSourceStateHIDSystemState; shift, control, option, command
    const HID_SYSTEM_STATE: i32 = 1;
    const MODIFIERS: u64 = 0x0002_0000 | 0x0004_0000 | 0x0008_0000 | 0x0010_0000;
    (unsafe { CGEventSourceFlagsState(HID_SYSTEM_STATE) }) & MODIFIERS != 0
}

#[cfg(not(any(windows, target_os = "macos")))]
fn modifiers_down() -> bool {
    false
}

/// Wait until no modifier is held, so Ctrl+V doesn't arrive as, say,
/// Ctrl+Alt+V (Paste Special) while the user still holds a hotkey. False if
/// they are still down at the timeout.
pub(crate) fn wait_for_modifiers_released(timeout: Duration) -> bool {
    let start = std::time::Instant::now();
    while modifiers_down() {
        if start.elapsed() >= timeout {
            return false;
        }
        std::thread::sleep(Duration::from_millis(15));
    }
    true
}

/// Cmd+V on macOS, Ctrl+V elsewhere.
fn send_paste_keys() -> Result<(), String> {
    use enigo::{Direction, Key, Keyboard};
    let mut enigo = enigo::Enigo::new(&enigo::Settings::default()).map_err(|e| e.to_string())?;
    #[cfg(target_os = "macos")]
    let modifier = Key::Meta;
    #[cfg(not(target_os = "macos"))]
    let modifier = Key::Control;
    enigo.key(modifier, Direction::Press).map_err(|e| e.to_string())?;
    let clicked = enigo.key(Key::Unicode('v'), Direction::Click).map_err(|e| e.to_string());
    enigo.key(modifier, Direction::Release).map_err(|e| e.to_string())?;
    clicked
}

/// Put the dictation where the user is typing (`auto_paste`) or on the
/// clipboard. `restore_ms` overrides the paste-detection timeout (Windows) or
/// the restore delay (macOS).
pub fn insert(
    app: &AppHandle,
    text: &str,
    auto_paste: bool,
    restore: bool,
    restore_ms: Option<u64>,
) -> Result<InsertOutcome, String> {
    // One insertion at a time: a dictation that ends while the previous one is
    // still waiting to restore the clipboard waits its turn
    let _turn = clipboard_turn();
    let ms = |default: u64| Duration::from_millis(restore_ms.map(clamp_restore_ms).unwrap_or(default));
    // Keys still held from a hotkey would change what Ctrl+V does; if they
    // stay down, leave the text on the clipboard rather than send the wrong command
    let keys_free = !auto_paste || wait_for_modifiers_released(MODIFIERS_RELEASE_TIMEOUT);
    if !keys_free {
        eprintln!("[paste] Modifier keys still held; leaving the text on the clipboard");
    }
    #[cfg(windows)]
    {
        let _ = app;
        let mut backend = crate::paste_win::WinClipboard::new();
        let mode = Mode::Detect { timeout: ms(DETECT_TIMEOUT_MS), grace: Duration::from_millis(DETECT_GRACE_MS) };
        run_insert(&mut backend, send_paste_keys, keys_free, text, auto_paste, restore, mode)
    }
    #[cfg(target_os = "macos")]
    {
        let mut backend = crate::paste_mac::MacClipboard::new(app.clone());
        let trusted = !auto_paste || (keys_free && crate::paste_mac::accessibility_trusted());
        let mode = Mode::Delay { after: ms(DELAY_MS) };
        run_insert(&mut backend, send_paste_keys, trusted, text, auto_paste, restore, mode)
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        let _ = (app, text, auto_paste, restore, ms, keys_free);
        Err("Text insertion isn't supported on this platform".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::VecDeque;
    use std::time::Duration;

    const MS: fn(u64) -> Duration = Duration::from_millis;

    #[derive(Clone, Debug, PartialEq)]
    struct FakeSnapshot {
        data: &'static str,
        complete: bool,
    }

    impl SnapshotInfo for FakeSnapshot {
        fn is_empty(&self) -> bool {
            self.data.is_empty()
        }
        fn is_complete(&self) -> bool {
            self.complete
        }
    }

    /// A scripted clipboard on a virtual clock (milliseconds since `arm`).
    struct Fake {
        clipboard: String,
        snapshot: FakeSnapshot,
        /// (at, event): delivered once the clock reaches `at`
        script: VecDeque<(u64, ClipEvent)>,
        now: u64,
        armed: bool,
        ours: bool,
        restored: bool,
        delayed_writes: usize,
        /// Calls in order, to check the sequence
        calls: Vec<&'static str>,
        kept: bool,
        restore_fails: bool,
    }

    impl Fake {
        fn new(clipboard: &'static str, script: Vec<(u64, ClipEvent)>) -> Self {
            Fake {
                clipboard: clipboard.into(),
                snapshot: FakeSnapshot { data: clipboard, complete: true },
                script: script.into(),
                now: 0,
                armed: false,
                ours: false,
                restored: false,
                delayed_writes: 0,
                calls: Vec::new(),
                kept: false,
                restore_fails: false,
            }
        }
    }

    impl ClipboardBackend for Fake {
        type Snapshot = FakeSnapshot;
        fn snapshot(&mut self) -> Result<FakeSnapshot, String> {
            Ok(self.snapshot.clone())
        }
        fn put_text(&mut self, text: &str, for_paste: bool) -> Result<(), String> {
            self.clipboard = text.into();
            self.ours = true;
            if for_paste {
                self.delayed_writes += 1;
            }
            Ok(())
        }
        fn pause(&mut self, _d: Duration) {
            self.calls.push("pause");
        }
        fn arm(&mut self) {
            self.calls.push("arm");
            self.armed = true;
        }
        fn now(&self) -> Duration {
            MS(self.now)
        }
        fn next_event(&mut self, wait: Duration) -> Option<ClipEvent> {
            assert!(self.armed, "events are only read after arming");
            let deadline = self.now + wait.as_millis() as u64;
            match self.script.front() {
                Some(&(at, ev)) if at <= deadline => {
                    self.script.pop_front();
                    self.now = self.now.max(at);
                    if ev == ClipEvent::OwnershipLost {
                        self.ours = false;
                        self.clipboard = "user copy".into();
                    }
                    Some(ev)
                }
                _ => {
                    self.now = deadline;
                    None
                }
            }
        }
        fn restore_if_ours(&mut self, s: &FakeSnapshot) -> Result<bool, String> {
            if self.restore_fails {
                return Err("clipboard busy".into());
            }
            if !self.ours {
                return Ok(false);
            }
            self.clipboard = s.data.into();
            self.restored = true;
            Ok(true)
        }
        fn keep_text(&mut self) {
            self.kept = true;
        }
    }

    const DETECT: Mode = Mode::Detect { timeout: Duration::from_millis(2000), grace: Duration::from_millis(150) };

    fn ok() -> Result<(), String> {
        Ok(())
    }

    #[test]
    fn focus_settles_before_the_paste_is_watched() {
        let mut b = Fake::new("previous", vec![(40, ClipEvent::DataRequested)]);
        run_insert(&mut b, ok, true, "dictation", true, true, DETECT).unwrap();
        assert_eq!(b.calls, vec!["pause", "arm"], "readers reacting to the write itself don't count");
    }

    #[test]
    fn restore_failure_is_reported_as_not_restored() {
        let mut b = Fake::new("previous", vec![(40, ClipEvent::DataRequested)]);
        b.restore_fails = true;
        let out = run_insert(&mut b, ok, true, "dictation", true, true, DETECT).unwrap();
        assert_eq!(out, InsertOutcome::PastedNotRestored);
    }

    #[test]
    fn autopaste_off_writes_and_never_restores() {
        let mut b = Fake::new("previous", vec![]);
        let out = run_insert(&mut b, ok, true, "dictation", false, true, DETECT).unwrap();
        assert_eq!(out, InsertOutcome::Copied);
        assert_eq!(b.clipboard, "dictation");
        assert_eq!(b.delayed_writes, 0);
        assert!(!b.restored);
    }

    #[test]
    fn restores_after_paste_detected_plus_grace() {
        let mut b = Fake::new("previous", vec![(40, ClipEvent::DataRequested)]);
        let out = run_insert(&mut b, ok, true, "dictation", true, true, DETECT).unwrap();
        assert_eq!(out, InsertOutcome::Pasted);
        assert_eq!(b.clipboard, "previous");
        assert_eq!(b.now, 40 + 150, "restored right after the grace period, not at the timeout");
    }

    #[test]
    fn several_format_requests_extend_nothing_but_the_grace() {
        let mut b = Fake::new(
            "previous",
            vec![(40, ClipEvent::DataRequested), (60, ClipEvent::DataRequested)],
        );
        run_insert(&mut b, ok, true, "dictation", true, true, DETECT).unwrap();
        assert_eq!(b.now, 60 + 150);
    }

    #[test]
    fn restore_skipped_when_ownership_lost() {
        let mut b = Fake::new(
            "previous",
            vec![(40, ClipEvent::DataRequested), (100, ClipEvent::OwnershipLost)],
        );
        let out = run_insert(&mut b, ok, true, "dictation", true, true, DETECT).unwrap();
        assert_eq!(out, InsertOutcome::PastedNotRestored);
        assert_eq!(b.clipboard, "user copy");
        assert!(!b.restored);
    }

    #[test]
    fn restore_skipped_when_clipboard_changed() {
        // macOS style: no events, but the clipboard changed before the delay ran out
        let mut b = Fake::new("previous", vec![]);
        b.script.push_back((300, ClipEvent::OwnershipLost));
        let out = run_insert(&mut b, ok, true, "dictation", true, true, Mode::Delay { after: MS(600) }).unwrap();
        assert_eq!(out, InsertOutcome::PastedNotRestored);
        assert_eq!(b.clipboard, "user copy");
    }

    #[test]
    fn no_read_within_timeout_keeps_dictation() {
        let mut b = Fake::new("previous", vec![]);
        let out = run_insert(&mut b, ok, true, "dictation", true, true, DETECT).unwrap();
        assert_eq!(out, InsertOutcome::PasteNotSeen);
        assert_eq!(b.clipboard, "dictation");
        assert!(b.kept, "made permanent, so it survives Voki exiting");
        assert_eq!(b.now, 2000);
    }

    #[test]
    fn delay_mode_restores_after_delay() {
        let mut b = Fake::new("previous", vec![]);
        let out = run_insert(&mut b, ok, true, "dictation", true, true, Mode::Delay { after: MS(600) }).unwrap();
        assert_eq!(out, InsertOutcome::Pasted);
        assert_eq!(b.clipboard, "previous");
        assert_eq!(b.now, 600);
    }

    #[test]
    fn incomplete_snapshot_is_not_restored() {
        let mut b = Fake::new("previous", vec![(40, ClipEvent::DataRequested)]);
        b.snapshot.complete = false;
        let out = run_insert(&mut b, ok, true, "dictation", true, true, DETECT).unwrap();
        assert_eq!(out, InsertOutcome::PastedNotRestored);
        assert!(!b.restored);
    }

    #[test]
    fn empty_clipboard_needs_no_restore() {
        let mut b = Fake::new("", vec![]);
        let out = run_insert(&mut b, ok, true, "dictation", true, true, DETECT).unwrap();
        assert_eq!(out, InsertOutcome::Pasted);
        assert!(!b.restored);
        assert_eq!(b.now, 0, "nothing to wait for");
    }

    #[test]
    fn keystroke_failure_is_paste_unavailable() {
        let mut b = Fake::new("previous", vec![]);
        let out = run_insert(&mut b, || Err("no input".into()), true, "dictation", true, true, DETECT).unwrap();
        assert_eq!(out, InsertOutcome::PasteUnavailable);
        assert_eq!(b.clipboard, "dictation", "left on the clipboard for a manual paste");
        assert!(b.kept);
    }

    #[test]
    fn untrusted_mac_returns_paste_unavailable() {
        let mut b = Fake::new("previous", vec![]);
        let mut sent = false;
        let out = run_insert(&mut b, || { sent = true; Ok(()) }, false, "dictation", true, true, DETECT).unwrap();
        assert_eq!(out, InsertOutcome::PasteUnavailable);
        assert!(!sent, "no keys are sent without the Accessibility permission");
        assert_eq!(b.clipboard, "dictation");
    }

    #[test]
    fn restore_disabled_never_restores() {
        let mut b = Fake::new("previous", vec![(40, ClipEvent::DataRequested)]);
        let out = run_insert(&mut b, ok, true, "dictation", true, false, DETECT).unwrap();
        assert_eq!(out, InsertOutcome::Pasted);
        assert_eq!(b.clipboard, "dictation");
        assert!(b.kept);
    }

    #[test]
    fn restore_delay_is_clamped() {
        assert_eq!(clamp_restore_ms(10), 200);
        assert_eq!(clamp_restore_ms(99_999), 5000);
        assert_eq!(clamp_restore_ms(750), 750);
    }
}
