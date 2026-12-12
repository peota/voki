//! The dictation lifecycle: one state machine for both engines, driven by the
//! hotkey, Escape and the overlay reporting that it is done.
//!
//! The transitions are pure functions (tested below). The runtime part keeps the
//! current phase, runs each resulting action in order on one worker thread (so a
//! quick tap can never deliver "stop" before "start"), listens for Escape only
//! while a dictation is active, and a watchdog returns to idle if the overlay
//! never reports back. Each dictation has a number, so a late report from one
//! never ends the next.

use std::sync::mpsc::{channel, Sender};
use std::sync::{LazyLock, Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};
#[cfg(not(windows))]
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Phase {
    Idle,
    Recording,
    Transcribing,
    /// Cancelled while the hold-mode hotkey is still down: its release is swallowed.
    Cancelled,
}

/// What a dictation is for: text to insert, or an instruction for the selected text.
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Kind {
    Dictate,
    Transform,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Action {
    None,
    Start,
    Stop,
    Cancel,
}


pub(crate) fn on_hotkey(phase: Phase, toggle: bool, pressed: bool) -> (Phase, Action) {
    match (phase, toggle, pressed) {
        (Phase::Idle, _, true) => (Phase::Recording, Action::Start),
        (Phase::Recording, false, false) => (Phase::Transcribing, Action::Stop),
        (Phase::Recording, true, true) => (Phase::Transcribing, Action::Stop),
        (Phase::Cancelled, false, false) => (Phase::Idle, Action::None),
        (p, _, _) => (p, Action::None),
    }
}

/// A hotkey of `kind` while a dictation of `active` kind may be running: the
/// other hotkey is ignored until that dictation is over.
pub(crate) fn on_hotkey_of(phase: Phase, active: Kind, kind: Kind, toggle: bool, pressed: bool) -> (Phase, Action) {
    if phase != Phase::Idle && kind != active {
        return (phase, Action::None);
    }
    on_hotkey(phase, toggle, pressed)
}

pub(crate) fn on_escape(phase: Phase, toggle: bool) -> (Phase, Action) {
    match phase {
        Phase::Recording if !toggle => (Phase::Cancelled, Action::Cancel),
        Phase::Recording | Phase::Transcribing => (Phase::Idle, Action::Cancel),
        p => (p, Action::None),
    }
}

/// The overlay finished (inserted, found nothing, failed or was cancelled).
pub(crate) fn on_finished(phase: Phase) -> Phase {
    match phase {
        Phase::Cancelled => Phase::Cancelled,
        _ => Phase::Idle,
    }
}

/// How long a phase may last before the overlay is presumed gone. A recording
/// is the user's to end, however long it runs.
pub(crate) fn watchdog_limit(phase: Phase) -> Option<Duration> {
    match phase {
        Phase::Idle | Phase::Recording => None,
        // Generous: a long dictation on CPU, then translation and the paste
        Phase::Transcribing => Some(Duration::from_secs(300)),
        // A hold-mode release that was never delivered
        Phase::Cancelled => Some(Duration::from_secs(60)),
    }
}

pub(crate) fn expired(phase: Phase, since: Instant, now: Instant) -> bool {
    watchdog_limit(phase).is_some_and(|limit| now.duration_since(since) > limit)
}

/// A report that the dictation is done counts only for the dictation it names
/// (`None`: whichever is current).
pub(crate) fn accepts_finish(current: u64, reported: Option<u64>) -> bool {
    reported.is_none_or(|g| g == current)
}

pub(crate) fn wants_escape(phase: Phase) -> bool {
    matches!(phase, Phase::Recording | Phase::Transcribing)
}

// ---- Runtime ----

struct State {
    phase: Phase,
    changed: Instant,
    /// Number of the current (or last) dictation
    generation: u64,
    escape_active: bool,
    /// The kind of the current (or last) dictation
    kind: Kind,
}

static STATE: LazyLock<Mutex<State>> = LazyLock::new(|| {
    Mutex::new(State { phase: Phase::Idle, changed: Instant::now(), generation: 0, escape_active: false, kind: Kind::Dictate })
});
static WORKER: OnceLock<Sender<(Action, u64, Kind)>> = OnceLock::new();

#[derive(serde::Serialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
struct StartPayload {
    /// The dictation's number, passed back with `dictation_finished`.
    generation: u64,
    /// Set when the chosen microphone couldn't be used and the default was.
    mic_fallback: Option<MicFallbackPayload>,
    /// The language decided at hotkey press (`language.rs`).
    language: Option<crate::language::StartLanguage>,
    /// Dictation, or an instruction for the selected text.
    kind: Option<Kind>,
    /// The app being typed into (`apps.rs`).
    app: Option<crate::apps::ForegroundApp>,
}

#[derive(serde::Serialize, Clone)]
struct MicFallbackPayload {
    reason: &'static str,
    count: usize,
}

impl StartPayload {
    fn new(generation: u64, reason: Option<crate::audio::FallbackReason>) -> Self {
        use crate::audio::FallbackReason;
        let mic_fallback = reason.map(|r| match r {
            FallbackReason::Missing => MicFallbackPayload { reason: "missing", count: 0 },
            FallbackReason::Ambiguous(count) => MicFallbackPayload { reason: "ambiguous", count },
        });
        Self { generation, mic_fallback, language: None, kind: None, app: None }
    }
}

#[derive(serde::Serialize, Clone)]
struct ErrorPayload {
    message: String,
    /// The dictation that failed to start (no `recording-start` came for it).
    generation: u64,
    kind: Kind,
}

/// `recording-cancel` from the watchdog. Escape's cancel sends no payload.
#[derive(serde::Serialize, Clone, Debug)]
struct CancelPayload {
    reason: &'static str,
}

impl CancelPayload {
    /// The dictation never finished: the overlay reports it as an error, not a cancel.
    fn timeout() -> Self {
        CancelPayload { reason: "timeout" }
    }
}

/// Apply one transition atomically (a Start opens a new dictation number),
/// then listen for Escape exactly while a dictation is active.
fn transition(app: &AppHandle, f: impl FnOnce(Phase, Kind) -> (Phase, Action), start_kind: Kind) -> (Action, u64, Kind) {
    let (action, generation, kind) = {
        let Ok(mut s) = STATE.lock() else { return (Action::None, 0, Kind::Dictate) };
        let (next, action) = f(s.phase, s.kind);
        if action == Action::Start {
            s.generation += 1;
            s.kind = start_kind;
        }
        if next != s.phase {
            s.phase = next;
            s.changed = Instant::now();
        }
        (action, s.generation, s.kind)
    };
    // The shortcut plugin blocks until the main thread runs each (un)register, so
    // reconcile there (inline when already on it), never while holding STATE.
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || sync_escape(&handle));
    (action, generation, kind)
}

/// Runs on the main thread only, so registrations never race each other.
fn sync_escape(app: &AppHandle) {
    let (want, have) = match STATE.lock() {
        Ok(s) => (wants_escape(s.phase), s.escape_active),
        Err(_) => return,
    };
    if want == have {
        return;
    }
    let active = set_escape(app, want);
    if let Ok(mut s) = STATE.lock() {
        s.escape_active = active;
    }
}

/// Windows: a low-level keyboard hook, because a registered Escape hotkey only
/// fires with no modifiers held, and Ctrl+Shift+Esc (Escape while holding the
/// default Ctrl+Shift+Space) belongs to Task Manager.
#[cfg(windows)]
fn set_escape(app: &AppHandle, on: bool) -> bool {
    crate::keys_win::set_escape_hook(app, on)
}

/// Elsewhere: global shortcuts for Escape alone and with the hotkey's
/// modifiers, so it also works while a hold-mode hotkey is down.
#[cfg(not(windows))]
fn set_escape(app: &AppHandle, on: bool) -> bool {
    use tauri_plugin_global_shortcut::{Code, Modifiers};
    let shortcuts = app.global_shortcut();
    let mut keys = vec![Shortcut::new(None, Code::Escape)];
    // While either hotkey is held in hold mode, Escape arrives with its modifiers
    for mods in [crate::hotkey::current_modifiers(), crate::hotkey::transform_modifiers()].into_iter().flatten() {
        // Cmd+Option+Esc is Force Quit: never take it
        let force_quit = mods.contains(Modifiers::SUPER) && mods.contains(Modifiers::ALT);
        let key = Shortcut::new(Some(mods), Code::Escape);
        if !mods.is_empty() && !force_quit && !keys.contains(&key) {
            keys.push(key);
        }
    }
    if !on {
        for key in keys {
            let _ = shortcuts.unregister(key);
        }
        return false;
    }
    let mut any = false;
    for key in keys {
        let result = shortcuts.on_shortcut(key, |app, _shortcut, event| {
            if event.state == ShortcutState::Pressed {
                handle_escape(app);
            }
        });
        match result {
            Ok(()) => any = true,
            Err(e) => eprintln!("[dictation] Couldn't register {:?} (cancel may be unavailable): {}", key, e),
        }
    }
    any
}

fn dispatch(app: &AppHandle, f: impl FnOnce(Phase, Kind) -> (Phase, Action), start_kind: Kind) {
    let (action, generation, kind) = transition(app, f, start_kind);
    if action != Action::None {
        if let Some(worker) = WORKER.get() {
            let _ = worker.send((action, generation, kind));
        }
    }
}

pub fn handle_hotkey(app: &AppHandle, pressed: bool) {
    let toggle = crate::hotkey::is_toggle_mode();
    dispatch(app, |p, active| on_hotkey_of(p, active, Kind::Dictate, toggle, pressed), Kind::Dictate);
}

/// The transform hotkey: an instruction for the selected text.
pub fn handle_transform_hotkey(app: &AppHandle, pressed: bool) {
    let toggle = crate::hotkey::is_toggle_mode();
    dispatch(app, |p, active| on_hotkey_of(p, active, Kind::Transform, toggle, pressed), Kind::Transform);
}

pub fn handle_escape(app: &AppHandle) {
    let toggle = crate::hotkey::is_toggle_mode();
    dispatch(app, |p, _| on_escape(p, toggle), Kind::Dictate);
}

/// The overlay is done with dictation `generation` (command `dictation_finished`).
/// Also stops the local recorder, in case the overlay never asked for the recording.
pub fn finished(app: &AppHandle, generation: Option<u64>) {
    let current = STATE.lock().map(|s| s.generation).unwrap_or(0);
    if !accepts_finish(current, generation) {
        return;
    }
    crate::whisper::stop_live_preview();
    crate::audio::cancel();
    transition(app, |p, _| (on_finished(p), Action::None), Kind::Dictate);
}

/// A dictation is recording or being transcribed (History → Retry waits for it).
pub fn is_active() -> bool {
    STATE.lock().map(|s| s.phase != Phase::Idle).unwrap_or(false)
}

/// Forget any dictation in progress (the hotkey was re-registered, or the watchdog fired).
pub fn reset(app: &AppHandle) {
    crate::audio::cancel();
    transition(app, |_, _| (Phase::Idle, Action::None), Kind::Dictate);
}

/// Start the worker thread and the watchdog. Called once at setup.
pub fn init(app: &AppHandle) {
    let (tx, rx) = channel::<(Action, u64, Kind)>();
    if WORKER.set(tx).is_err() {
        return;
    }
    let worker_app = app.clone();
    std::thread::spawn(move || {
        // A failed start makes the stop that follows it meaningless
        let mut start_failed = false;
        for (action, generation, kind) in rx {
            match action {
                Action::Start => {
                    start_failed = false;
                    if crate::audio::is_local() {
                        match crate::audio::start() {
                            Ok(fallback) => {
                                // Capture is running: now the language (and its model, in the background)
                                let mut payload = StartPayload::new(generation, fallback);
                                let language = crate::language::on_dictation_start(&worker_app, true);
                                let preview_language = language.language.clone().or_else(|| Some(language.hint.clone()));
                                payload.language = Some(language);
                                payload.kind = Some(kind);
                                payload.app = crate::apps::foreground_app(&worker_app);
                                crate::whisper::start_live_preview(&worker_app, generation, preview_language);
                                let _ = worker_app.emit("recording-start", payload);
                            }
                            Err(message) => {
                                start_failed = true;
                                eprintln!("[dictation] Recording failed to start: {}", message);
                                let _ = worker_app.emit("recording-error", ErrorPayload { message, generation, kind });
                                finished(&worker_app, Some(generation));
                            }
                        }
                    } else {
                        let mut payload = StartPayload::new(generation, None);
                        payload.language = Some(crate::language::on_dictation_start(&worker_app, false));
                        payload.kind = Some(kind);
                        payload.app = crate::apps::foreground_app(&worker_app);
                        let _ = worker_app.emit("recording-start", payload);
                    }
                }
                Action::Stop => {
                    if !start_failed {
                        let _ = worker_app.emit("recording-stop", ());
                    }
                }
                Action::Cancel => {
                    crate::whisper::stop_live_preview();
                    crate::audio::cancel();
                    let _ = worker_app.emit("recording-cancel", ());
                }
                Action::None => {}
            }
        }
    });

    let watchdog_app = app.clone();
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_secs(5));
        let stale = STATE.lock().map(|s| expired(s.phase, s.changed, Instant::now())).unwrap_or(false);
        if stale {
            reset(&watchdog_app);
            // Let the overlay drop whatever it still shows, and report the dictation as failed
            let _ = watchdog_app.emit("recording-cancel", CancelPayload::timeout());
            eprintln!("[dictation] Watchdog: the overlay never reported back; cancelled");
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{Duration, Instant};

    const HOLD: bool = false;
    const TOGGLE: bool = true;

    #[test]
    fn watchdog_cancel_says_timeout() {
        // The overlay reports an error, not a cancel, for this payload; Escape's cancel has none
        assert_eq!(serde_json::to_value(CancelPayload::timeout()).unwrap(), serde_json::json!({ "reason": "timeout" }));
    }

    #[test]
    fn other_hotkey_is_ignored_during_a_dictation() {
        use Kind::*;
        assert_eq!(on_hotkey_of(Phase::Idle, Dictate, Transform, HOLD, true), (Phase::Recording, Action::Start));
        // The dictation hotkey can't stop a transform, nor the transform hotkey a dictation
        assert_eq!(on_hotkey_of(Phase::Recording, Transform, Dictate, HOLD, false), (Phase::Recording, Action::None));
        assert_eq!(on_hotkey_of(Phase::Recording, Dictate, Transform, TOGGLE, true), (Phase::Recording, Action::None));
        assert_eq!(on_hotkey_of(Phase::Recording, Transform, Transform, HOLD, false), (Phase::Transcribing, Action::Stop));
        assert_eq!(on_hotkey_of(Phase::Transcribing, Transform, Dictate, HOLD, true), (Phase::Transcribing, Action::None));
    }

    #[test]
    fn hold_press_starts_release_stops() {
        assert_eq!(on_hotkey(Phase::Idle, HOLD, true), (Phase::Recording, Action::Start));
        assert_eq!(on_hotkey(Phase::Recording, HOLD, false), (Phase::Transcribing, Action::Stop));
    }

    #[test]
    fn hold_key_repeat_is_ignored() {
        assert_eq!(on_hotkey(Phase::Recording, HOLD, true), (Phase::Recording, Action::None));
    }

    #[test]
    fn toggle_press_twice_starts_then_stops() {
        assert_eq!(on_hotkey(Phase::Idle, TOGGLE, true), (Phase::Recording, Action::Start));
        assert_eq!(on_hotkey(Phase::Recording, TOGGLE, false), (Phase::Recording, Action::None));
        assert_eq!(on_hotkey(Phase::Recording, TOGGLE, true), (Phase::Transcribing, Action::Stop));
    }

    #[test]
    fn escape_while_recording_cancels() {
        assert_eq!(on_escape(Phase::Recording, TOGGLE), (Phase::Idle, Action::Cancel));
        // Hold mode: the hotkey is still down, so wait for its release
        assert_eq!(on_escape(Phase::Recording, HOLD), (Phase::Cancelled, Action::Cancel));
    }

    #[test]
    fn hold_release_after_cancel_is_ignored() {
        assert_eq!(on_hotkey(Phase::Cancelled, HOLD, true), (Phase::Cancelled, Action::None));
        assert_eq!(on_hotkey(Phase::Cancelled, HOLD, false), (Phase::Idle, Action::None));
    }

    #[test]
    fn escape_while_transcribing_cancels() {
        assert_eq!(on_escape(Phase::Transcribing, HOLD), (Phase::Idle, Action::Cancel));
        assert_eq!(on_escape(Phase::Transcribing, TOGGLE), (Phase::Idle, Action::Cancel));
    }

    #[test]
    fn press_while_transcribing_is_ignored() {
        assert_eq!(on_hotkey(Phase::Transcribing, HOLD, true), (Phase::Transcribing, Action::None));
        assert_eq!(on_hotkey(Phase::Transcribing, TOGGLE, true), (Phase::Transcribing, Action::None));
    }

    #[test]
    fn escape_when_idle_does_nothing() {
        assert_eq!(on_escape(Phase::Idle, HOLD), (Phase::Idle, Action::None));
        assert_eq!(on_escape(Phase::Cancelled, HOLD), (Phase::Cancelled, Action::None));
    }

    #[test]
    fn release_when_idle_does_nothing() {
        assert_eq!(on_hotkey(Phase::Idle, HOLD, false), (Phase::Idle, Action::None));
    }

    #[test]
    fn start_failure_returns_to_idle() {
        assert_eq!(on_finished(Phase::Recording), Phase::Idle);
        assert_eq!(on_finished(Phase::Transcribing), Phase::Idle);
        // After a failed start in toggle mode, the next press starts again
        assert_eq!(on_hotkey(on_finished(Phase::Recording), TOGGLE, true), (Phase::Recording, Action::Start));
    }

    #[test]
    fn finished_while_hotkey_still_held_waits_for_release() {
        // An error shown while the user still holds the key: its release must not start anything
        assert_eq!(on_finished(Phase::Cancelled), Phase::Cancelled);
    }

    #[test]
    fn watchdog_never_ends_a_recording() {
        let t0 = Instant::now();
        assert!(!expired(Phase::Recording, t0, t0 + Duration::from_secs(3 * 3600)));
        assert!(!expired(Phase::Idle, t0, t0 + Duration::from_secs(3 * 3600)));
    }

    #[test]
    fn watchdog_releases_escape() {
        let t0 = Instant::now();
        // A long CPU transcription is fine...
        assert!(!expired(Phase::Transcribing, t0, t0 + Duration::from_secs(120)));
        // ...but an overlay that never reports back is not
        assert!(expired(Phase::Transcribing, t0, t0 + Duration::from_secs(301)));
        // A hold-mode release that never came
        assert!(expired(Phase::Cancelled, t0, t0 + Duration::from_secs(61)));
    }

    #[test]
    fn a_late_finish_does_not_end_the_next_dictation() {
        assert!(accepts_finish(7, Some(7)));
        assert!(!accepts_finish(8, Some(7)));
        assert!(accepts_finish(8, None));
    }

    #[test]
    fn escape_is_held_only_outside_idle() {
        assert!(!wants_escape(Phase::Idle));
        assert!(wants_escape(Phase::Recording));
        assert!(wants_escape(Phase::Transcribing));
        assert!(!wants_escape(Phase::Cancelled));
    }
}
