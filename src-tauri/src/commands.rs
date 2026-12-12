use tauri::AppHandle;

/// Put the dictation where the user is typing, or on the clipboard; with
/// auto-paste the user's clipboard is given back once that's safe.
#[tauri::command]
pub async fn insert_text(
    app: AppHandle,
    text: String,
    auto_paste: bool,
    restore_clipboard: bool,
    restore_ms: Option<u64>,
) -> Result<crate::paste::InsertOutcome, String> {
    tauri::async_runtime::spawn_blocking(move || {
        crate::paste::insert(&app, &text, auto_paste, restore_clipboard, restore_ms)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn get_window_label(window: tauri::WebviewWindow) -> String {
    window.label().to_string()
}

#[tauri::command]
pub fn update_hotkey(app: AppHandle, hotkey: String) -> Result<(), String> {
    crate::hotkey::register_hotkey(&app, &hotkey).map_err(|e| e.to_string())
}

/// "" removes it. Sync: shortcut registration runs on the main thread.
#[tauri::command]
pub fn update_paste_last_hotkey(app: AppHandle, hotkey: String) -> Result<(), String> {
    crate::hotkey::set_extra_hotkey(&app, crate::hotkey::Extra::PasteLast, &hotkey)
}

/// "" removes it. Sync: shortcut registration runs on the main thread.
#[tauri::command]
pub fn update_transform_hotkey(app: AppHandle, hotkey: String) -> Result<(), String> {
    crate::hotkey::set_extra_hotkey(&app, crate::hotkey::Extra::Transform, &hotkey)
}

/// The selected text in the app being typed into, copied and the clipboard put
/// back (transform dictations). None when nothing was selected.
#[tauri::command]
pub async fn selection_capture(app: AppHandle) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || crate::selection::capture(&app))
        .await
        .map_err(|e| e.to_string())?
}

/// "" removes it. Sync: shortcut registration runs on the main thread.
#[tauri::command]
pub fn update_paste_original_hotkey(app: AppHandle, hotkey: String) -> Result<(), String> {
    crate::hotkey::set_extra_hotkey(&app, crate::hotkey::Extra::PasteOriginal, &hotkey)
}

#[tauri::command]
pub fn update_hotkey_mode(mode: String) {
    crate::hotkey::set_hotkey_mode(&mode);
}

#[tauri::command]
pub fn whisper_is_ready(model: String) -> bool {
    crate::whisper::is_model_downloaded(&model)
}

#[tauri::command]
pub async fn whisper_download_model(app: AppHandle, model: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        crate::whisper::download_model(&app, &model)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn whisper_preload(model: String) {
    crate::whisper::preload(model)
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecorderSettings {
    engine_local: bool,
    device_id: String,
    device_label: String,
    preroll: bool,
    model: String,
    /// Preview the words while recording (local engine).
    #[serde(default)]
    pub live_preview: bool,
}

/// The frontend pushes the settings the recorder needs whenever they change.
#[tauri::command]
pub fn recorder_configure(settings: RecorderSettings) {
    crate::whisper::set_live_preview(settings.live_preview);
    crate::audio::configure(crate::audio::RecorderConfig {
        engine_local: settings.engine_local,
        device_id: settings.device_id,
        device_label: settings.device_label,
        preroll: settings.preroll,
        model: settings.model,
    })
}

/// The overlay is done with the current dictation, however it ended.
#[tauri::command]
pub fn dictation_finished(app: AppHandle, generation: Option<u64>) {
    crate::dictation::finished(&app, generation)
}

#[tauri::command]
pub fn list_input_devices() -> Vec<crate::audio::InputDevice> {
    crate::audio::list_input_devices()
}

#[tauri::command]
pub async fn whisper_stop_and_transcribe(
    app: AppHandle,
    language: Option<String>,
    hint: Option<String>,
    languages: Option<Vec<String>>,
    vocabulary: Option<Vec<String>>,
) -> Result<crate::whisper::Transcription, String> {
    let choice = language_choice(language, hint, languages);
    tauri::async_runtime::spawn_blocking(move || {
        crate::whisper::stop_and_transcribe(&app, choice, vocabulary.unwrap_or_default())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn whisper_warm_up(model: String) {
    crate::whisper::warm_up(model)
}

#[tauri::command]
pub fn whisper_set_keep_loaded(keep: bool) {
    crate::whisper::set_keep_loaded(keep)
}

#[tauri::command]
pub fn whisper_unload() {
    crate::whisper::unload_model()
}

#[tauri::command]
pub fn whisper_list_models() -> Vec<crate::whisper::WhisperModelInfo> {
    crate::whisper::list_available_models()
}

#[tauri::command]
pub fn whisper_delete_model(model: String) -> Result<(), String> {
    crate::whisper::delete_model(&model)
}

#[tauri::command]
pub fn focus_duck_volume() -> Result<(), String> {
    crate::focus::duck_volume()
}

#[tauri::command]
pub fn focus_restore_volume() -> Result<(), String> {
    crate::focus::restore_volume()
}

// ---- History ----

// The writing ones are async so the file I/O stays off the main thread
use crate::history::{EntryUpdate, HistoryEntry, NewEntry, Retention};

#[tauri::command]
pub fn history_list() -> Vec<HistoryEntry> {
    crate::history::with_store(|s| s.list())
}

#[tauri::command]
pub fn history_last() -> Option<HistoryEntry> {
    crate::history::with_store(|s| s.last())
}

#[tauri::command]
pub async fn history_add(app: AppHandle, entry: NewEntry, audio_id: Option<String>) -> HistoryEntry {
    crate::history::add(&app, entry, audio_id)
}

#[tauri::command]
pub async fn history_update(app: AppHandle, id: String, update: EntryUpdate) -> Option<HistoryEntry> {
    let updated = crate::history::with_store(|s| s.update(&id, update));
    crate::history::notify(&app);
    updated
}

#[tauri::command]
pub async fn history_delete(app: AppHandle, id: String) {
    crate::history::with_store(|s| s.delete(&id));
    crate::history::notify(&app);
}

#[tauri::command]
pub async fn history_clear(app: AppHandle) {
    crate::history::with_store(|s| s.clear());
    crate::history::notify(&app);
}

#[tauri::command]
pub async fn history_set_retention(app: AppHandle, retention: String) -> Result<(), String> {
    let r = Retention::parse(&retention).ok_or_else(|| format!("Unknown retention: {}", retention))?;
    crate::history::set_retention(&app, r);
    Ok(())
}

#[derive(serde::Serialize)]
pub struct RetryResult {
    /// The raw transcript.
    text: String,
    /// The language used (detected, when asked to detect).
    language: String,
}

/// Transcribe a history entry's audio again with `model`. `language` "detect"
/// detects among my languages (with the main model), anything else is used as is.
#[tauri::command]
pub async fn history_retry(id: String, model: String, language: String, vocabulary: Option<Vec<String>>) -> Result<RetryResult, String> {
    if crate::dictation::is_active() {
        return Err("Finish the current dictation first".into());
    }
    let samples = crate::history::with_store(|s| s.audio.get(&id)).ok_or("Audio no longer available")?;
    let choice = if language == "detect" { language_choice(None, None, None) } else { crate::whisper::LanguageChoice::Fixed(language) };
    tauri::async_runtime::spawn_blocking(move || {
        let main = crate::language::prefs().main_model;
        let language = crate::whisper::choose_language(&samples, &choice, &main);
        let text = crate::whisper::transcribe(&samples, &language, &model, &vocabulary.unwrap_or_default())?;
        Ok(RetryResult { text, language })
    })
    .await
    .map_err(|e| e.to_string())?
}

// ---- Languages ----

/// The language settings Rust decides each dictation's language from
/// (`languages`, `languageMode`, `modelByLanguage`, `whisperModel`).
#[tauri::command]
pub fn language_configure(settings: serde_json::Value) {
    crate::language::configure(crate::language::parse_prefs(&settings));
}

#[derive(serde::Serialize)]
pub struct WhisperLanguage {
    code: &'static str,
    name: &'static str,
}

/// The languages set up on this computer (preferred languages, then keyboard
/// layouts), only those Whisper knows. Async: macOS reads TIS on the main thread.
#[tauri::command]
pub async fn system_languages(app: tauri::AppHandle) -> Vec<String> {
    let known: Vec<&str> = whisper_languages().iter().map(|l| l.code).collect();
    let found = crate::system_languages::merge(crate::system_languages::system_language_names(&app));
    found.into_iter().filter(|c| known.contains(&c.as_str())).collect()
}

/// Every language Whisper knows, in its own order.
#[tauri::command]
pub fn whisper_languages() -> Vec<WhisperLanguage> {
    (0..=whisper_rs::get_lang_max_id())
        .filter_map(|id| Some(WhisperLanguage { code: whisper_rs::get_lang_str(id)?, name: whisper_rs::get_lang_str_full(id)? }))
        .collect()
}

/// `language` set = that language; None = detect among `languages` (or the
/// configured ones), with `hint` for short or unclear clips.
fn language_choice(language: Option<String>, hint: Option<String>, languages: Option<Vec<String>>) -> crate::whisper::LanguageChoice {
    let prefs = crate::language::prefs();
    match language.filter(|l| !l.is_empty()) {
        Some(l) => crate::whisper::LanguageChoice::Fixed(l),
        None => {
            let allowed = languages.filter(|l| !l.is_empty()).unwrap_or_else(|| prefs.languages.clone());
            let hint = hint.filter(|h| allowed.contains(h)).unwrap_or_else(|| allowed[0].clone());
            crate::whisper::LanguageChoice::Detect { allowed, hint }
        }
    }
}

// ---- API keys ----

/// Whether API keys are kept in the system's credential store on this platform.
#[tauri::command]
pub fn secrets_supported() -> bool {
    crate::secrets::supported()
}

/// The stored API keys by name ("deepgram", "ai"), "" when not set.
#[tauri::command]
pub fn secrets_get() -> Result<std::collections::HashMap<String, String>, String> {
    crate::secrets::get_all()
}

/// Store an API key; "" removes it.
#[tauri::command]
pub fn secret_set(name: String, value: String) -> Result<(), String> {
    crate::secrets::set(&name, &value)
}

// ---- Updates ----

/// The tray's "Update to vX" item: shown for a version, removed for None.
#[tauri::command]
pub fn tray_set_update(app: tauri::AppHandle, version: Option<String>) -> Result<(), String> {
    crate::tray::set_update(&app, version.as_deref())
}

/// A dictation is recording or transcribing: an update waits for it.
#[tauri::command]
pub fn dictation_is_active() -> bool {
    crate::dictation::is_active()
}
