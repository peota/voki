//! Which language a dictation is in (Settings → Speech → My languages).
//!
//! Decided at hotkey press, right after audio capture has started, for both
//! engines: always the main language, detected among the user's languages
//! (local engine, after recording), or the keyboard layout of the app being
//! typed into. Anything that can't be honored falls back to the main language
//! and says so (`LanguageNotice`).

use serde::Serialize;
use std::collections::HashMap;
use std::sync::Mutex;
use tauri::AppHandle;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Mode {
    Fixed,
    Detect,
    Keyboard,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Prefs {
    /// Never empty; the first is the main language.
    pub languages: Vec<String>,
    pub mode: Mode,
    pub model_by_language: HashMap<String, String>,
    /// The main Whisper model (`whisperModel`).
    pub main_model: String,
}

impl Default for Prefs {
    fn default() -> Self {
        Prefs { languages: vec!["en".into()], mode: Mode::Fixed, model_by_language: HashMap::new(), main_model: "small".into() }
    }
}

impl Prefs {
    pub fn main(&self) -> &str {
        self.languages.first().map(|s| s.as_str()).unwrap_or("en")
    }

    fn has(&self, lang: &str) -> bool {
        self.languages.iter().any(|l| l == lang)
    }
}

/// Settings as the frontend stores them (`languages`, `languageMode`,
/// `modelByLanguage`, `whisperModel`; `language` for settings saved before them).
pub fn parse_prefs(settings: &serde_json::Value) -> Prefs {
    let str_of = |v: &serde_json::Value| v.as_str().map(|s| s.trim().to_lowercase()).filter(|s| !s.is_empty());
    let mut languages: Vec<String> = Vec::new();
    if let Some(list) = settings.get("languages").and_then(|v| v.as_array()) {
        for code in list.iter().filter_map(str_of) {
            if !languages.contains(&code) {
                languages.push(code);
            }
        }
    }
    if languages.is_empty() {
        languages.push(settings.get("language").and_then(str_of).unwrap_or_else(|| "en".into()));
    }
    let mode = match settings.get("languageMode").and_then(|v| v.as_str()) {
        Some("detect") => Mode::Detect,
        Some("keyboard") => Mode::Keyboard,
        _ => Mode::Fixed,
    };
    let model_by_language = settings
        .get("modelByLanguage")
        .and_then(|v| v.as_object())
        .map(|m| m.iter().filter_map(|(k, v)| Some((k.to_lowercase(), v.as_str()?.to_string()))).collect())
        .unwrap_or_default();
    let main_model = settings.get("whisperModel").and_then(|v| v.as_str()).unwrap_or("small").to_string();
    Prefs { languages, mode, model_by_language, main_model }
}

/// Why the language isn't what the mode asked for.
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum LanguageNotice {
    /// Keyboard mode, but the layout couldn't be read.
    KeyboardUnknown,
    /// Keyboard mode, but the layout's language isn't one of the user's.
    KeyboardNotMine { layout: String },
}

/// The language decision made at hotkey press.
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct StartLanguage {
    /// The language to use; None = detect among `languages` after recording.
    pub language: Option<String>,
    /// For detect: the language short or ambiguous clips go to.
    pub hint: String,
    /// The keyboard layout's language, when it could be read.
    pub keyboard_language: Option<String>,
    pub notice: Option<LanguageNotice>,
}

pub(crate) fn resolve_start(prefs: &Prefs, keyboard: Option<String>) -> StartLanguage {
    let main = prefs.main().to_string();
    let mine = keyboard.as_deref().filter(|k| prefs.has(k)).map(String::from);
    let single = prefs.languages.len() < 2;
    match prefs.mode {
        Mode::Fixed => StartLanguage { language: Some(main.clone()), hint: main, keyboard_language: keyboard, notice: None },
        _ if single => StartLanguage { language: Some(main.clone()), hint: main, keyboard_language: keyboard, notice: None },
        Mode::Keyboard => {
            let notice = match (&keyboard, &mine) {
                (_, Some(_)) => None,
                (None, None) => Some(LanguageNotice::KeyboardUnknown),
                (Some(k), None) => Some(LanguageNotice::KeyboardNotMine { layout: k.clone() }),
            };
            let language = mine.unwrap_or(main);
            StartLanguage { language: Some(language.clone()), hint: language, keyboard_language: keyboard, notice }
        }
        // Detect: a readable layout that is one of the user's languages breaks ties
        Mode::Detect => StartLanguage { language: None, hint: mine.unwrap_or(main), keyboard_language: keyboard, notice: None },
    }
}

/// The model for `lang`: its own if one is set and downloaded, else the main model.
pub(crate) fn model_for_language(prefs: &Prefs, lang: &str, downloaded: impl Fn(&str) -> bool) -> String {
    match prefs.model_by_language.get(lang) {
        Some(m) if !m.is_empty() && downloaded(m) => m.clone(),
        _ => prefs.main_model.clone(),
    }
}

/// "he-IL" → "he", "zh-Hans-CN" → "zh", "nb-NO" → "no" (Whisper's Norwegian).
pub(crate) fn layout_language(locale_name: &str) -> Option<String> {
    let primary = locale_name.split(['-', '_']).next()?.trim().to_lowercase();
    if primary.len() < 2 || !primary.chars().all(|c| c.is_ascii_alphabetic()) {
        return None;
    }
    Some(match primary.as_str() {
        "nb" | "nn" => "no".into(),
        "iw" => "he".into(),
        "fil" => "tl".into(),
        _ => primary,
    })
}

// ---- Runtime ----

static PREFS: Mutex<Option<Prefs>> = Mutex::new(None);

pub fn prefs() -> Prefs {
    PREFS.lock().ok().and_then(|p| p.clone()).unwrap_or_default()
}

pub fn configure(prefs: Prefs) {
    if let Ok(mut p) = PREFS.lock() {
        *p = Some(prefs);
    }
}

pub fn init(settings: &serde_json::Value) {
    configure(parse_prefs(settings));
}

/// Decide the language for a dictation starting now (audio is already being
/// captured), and start loading the model it will need.
pub fn on_dictation_start(app: &AppHandle, local: bool) -> StartLanguage {
    let prefs = prefs();
    // The cloud engine waits for this before capturing: read the layout only
    // where it changes the outcome (keyboard mode; detect's hint is local-only)
    let wants_layout = prefs.languages.len() > 1 && (prefs.mode == Mode::Keyboard || (local && prefs.mode == Mode::Detect));
    let keyboard = if wants_layout { foreground_layout_language(app) } else { None };
    let start = resolve_start(&prefs, keyboard);
    if local {
        let downloaded = crate::whisper::is_model_downloaded;
        match &start.language {
            Some(lang) => crate::whisper::preload(model_for_language(&prefs, lang, downloaded)),
            None => {
                // Detection runs on the main model; the hint's model is the likely next
                let mut models = vec![prefs.main_model.clone()];
                let likely = model_for_language(&prefs, &start.hint, downloaded);
                if likely != prefs.main_model {
                    models.push(likely);
                }
                crate::whisper::preload_in_order(models);
            }
        }
    }
    start
}

/// The language of the keyboard layout in the app being typed into.
#[cfg(windows)]
pub fn foreground_layout_language(_app: &AppHandle) -> Option<String> {
    use windows_sys::Win32::Globalization::LCIDToLocaleName;
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::GetKeyboardLayout;
    use windows_sys::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, GetGUIThreadInfo, GetWindowThreadProcessId, GUITHREADINFO};
    unsafe {
        let foreground = GetForegroundWindow();
        if foreground.is_null() {
            return None;
        }
        let mut thread = GetWindowThreadProcessId(foreground, std::ptr::null_mut());
        // The focused control may belong to another thread (UWP apps: the frame
        // window is the host's, the text box the app's)
        let mut info: GUITHREADINFO = std::mem::zeroed();
        info.cbSize = std::mem::size_of::<GUITHREADINFO>() as u32;
        if GetGUIThreadInfo(thread, &mut info) != 0 && !info.hwndFocus.is_null() {
            thread = GetWindowThreadProcessId(info.hwndFocus, std::ptr::null_mut());
        }
        let layout = GetKeyboardLayout(thread);
        let langid = (layout as usize & 0xFFFF) as u32;
        if langid == 0 {
            return None;
        }
        let mut buf = [0u16; 85];
        let n = LCIDToLocaleName(langid, buf.as_mut_ptr(), buf.len() as i32, 0);
        if n <= 1 {
            return None;
        }
        layout_language(&String::from_utf16_lossy(&buf[..(n - 1) as usize]))
    }
}

/// The current input source's language. TIS wants the main thread; a busy
/// main thread costs at most 150 ms here, and then the main language is used
/// (with the keyboard-unknown notice).
#[cfg(target_os = "macos")]
pub fn foreground_layout_language(app: &AppHandle) -> Option<String> {
    let (tx, rx) = std::sync::mpsc::channel();
    app.run_on_main_thread(move || {
        let _ = tx.send(mac_input_source_language());
    })
    .ok()?;
    rx.recv_timeout(std::time::Duration::from_millis(150)).ok().flatten()
}

#[cfg(target_os = "macos")]
fn mac_input_source_language() -> Option<String> {
    use std::ffi::{c_char, c_void, CStr};
    #[link(name = "Carbon", kind = "framework")]
    extern "C" {
        fn TISCopyCurrentKeyboardInputSource() -> *const c_void;
        fn TISGetInputSourceProperty(source: *const c_void, key: *const c_void) -> *const c_void;
        static kTISPropertyInputSourceLanguages: *const c_void;
    }
    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        fn CFArrayGetCount(array: *const c_void) -> isize;
        fn CFArrayGetValueAtIndex(array: *const c_void, index: isize) -> *const c_void;
        fn CFStringGetCString(s: *const c_void, buf: *mut c_char, size: isize, encoding: u32) -> u8;
        fn CFRelease(cf: *const c_void);
    }
    const UTF8: u32 = 0x0800_0100;
    unsafe {
        let source = TISCopyCurrentKeyboardInputSource();
        if source.is_null() {
            return None;
        }
        // The property is owned by the source (Get rule): don't release it
        let langs = TISGetInputSourceProperty(source, kTISPropertyInputSourceLanguages);
        let mut result = None;
        if !langs.is_null() && CFArrayGetCount(langs) > 0 {
            let first = CFArrayGetValueAtIndex(langs, 0);
            let mut buf = [0 as c_char; 64];
            if !first.is_null() && CFStringGetCString(first, buf.as_mut_ptr(), buf.len() as isize, UTF8) != 0 {
                result = CStr::from_ptr(buf.as_ptr()).to_str().ok().and_then(layout_language);
            }
        }
        CFRelease(source);
        result
    }
}

#[cfg(not(any(windows, target_os = "macos")))]
pub fn foreground_layout_language(_app: &AppHandle) -> Option<String> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    fn prefs(langs: &[&str], mode: Mode) -> Prefs {
        Prefs { languages: langs.iter().map(|s| s.to_string()).collect(), mode, ..Prefs::default() }
    }

    #[test]
    fn fixed_uses_main() {
        let s = resolve_start(&prefs(&["he", "en"], Mode::Fixed), Some("en".into()));
        assert_eq!(s.language.as_deref(), Some("he"));
        assert_eq!(s.notice, None);
    }

    #[test]
    fn keyboard_in_my_languages_is_used() {
        let s = resolve_start(&prefs(&["he", "en"], Mode::Keyboard), Some("en".into()));
        assert_eq!(s.language.as_deref(), Some("en"));
        assert_eq!(s.notice, None);
    }

    #[test]
    fn keyboard_fallback_is_reported() {
        let p = prefs(&["he", "en"], Mode::Keyboard);
        let unknown = resolve_start(&p, None);
        assert_eq!(unknown.language.as_deref(), Some("he"));
        assert_eq!(unknown.notice, Some(LanguageNotice::KeyboardUnknown));
        let other = resolve_start(&p, Some("ru".into()));
        assert_eq!(other.language.as_deref(), Some("he"));
        assert_eq!(other.notice, Some(LanguageNotice::KeyboardNotMine { layout: "ru".into() }));
    }

    #[test]
    fn detect_hint_prefers_keyboard() {
        let p = prefs(&["he", "en"], Mode::Detect);
        let s = resolve_start(&p, Some("en".into()));
        assert_eq!(s.language, None);
        assert_eq!(s.hint, "en");
        // Not one of mine, or unreadable: the main language
        assert_eq!(resolve_start(&p, Some("ru".into())).hint, "he");
        assert_eq!(resolve_start(&p, None).hint, "he");
        assert_eq!(resolve_start(&p, None).notice, None);
    }

    #[test]
    fn single_language_never_detects() {
        for mode in [Mode::Detect, Mode::Keyboard] {
            let s = resolve_start(&prefs(&["fr"], mode), Some("en".into()));
            assert_eq!(s.language.as_deref(), Some("fr"));
            assert_eq!(s.notice, None);
        }
    }

    #[test]
    fn locale_names_map_to_codes() {
        assert_eq!(layout_language("he-IL").as_deref(), Some("he"));
        assert_eq!(layout_language("en-US").as_deref(), Some("en"));
        assert_eq!(layout_language("zh-Hans-CN").as_deref(), Some("zh"));
        assert_eq!(layout_language("nb-NO").as_deref(), Some("no"));
        assert_eq!(layout_language("iw").as_deref(), Some("he"));
        assert_eq!(layout_language("").as_deref(), None);
        assert_eq!(layout_language("x").as_deref(), None);
    }

    #[test]
    fn missing_mapped_model_falls_back() {
        let mut p = prefs(&["he", "en"], Mode::Detect);
        p.model_by_language.insert("he".into(), "ivrit-turbo".into());
        assert_eq!(model_for_language(&p, "he", |m| m == "ivrit-turbo"), "ivrit-turbo");
        assert_eq!(model_for_language(&p, "he", |_| false), "small");
        assert_eq!(model_for_language(&p, "en", |_| true), "small");
    }

    #[test]
    fn prefs_parse_and_migrate() {
        let old = serde_json::json!({ "language": "he", "whisperModel": "medium" });
        let p = parse_prefs(&old);
        assert_eq!(p.languages, vec!["he"]);
        assert_eq!(p.mode, Mode::Fixed);
        assert_eq!(p.main_model, "medium");
        let new = serde_json::json!({
            "language": "he", "languages": ["HE", "en", "he"], "languageMode": "keyboard",
            "modelByLanguage": { "he": "ivrit-turbo" }
        });
        let p = parse_prefs(&new);
        assert_eq!(p.languages, vec!["he", "en"]);
        assert_eq!(p.mode, Mode::Keyboard);
        assert_eq!(p.model_by_language.get("he").map(String::as_str), Some("ivrit-turbo"));
    }
}
