mod apps;
mod audio;
mod commands;
mod dictation;
mod focus;
mod gate;
mod history;
mod hotkey;
mod language;
mod llm;
mod models;
#[cfg(windows)]
mod keys_win;
mod paste;
mod secrets;
mod selection;
mod system_languages;
#[cfg(windows)]
mod paste_win;
#[cfg(target_os = "macos")]
mod paste_mac;
mod tray;
mod webview_permissions;
mod whisper;

use tauri::Manager;
use tauri_plugin_autostart::MacosLauncher;

/// The `settings` object of settings.json (written by the frontend's plugin-store), or null.
fn read_saved_settings(app: &tauri::AppHandle) -> serde_json::Value {
    app.path()
        .app_data_dir()
        .ok()
        .and_then(|dir| std::fs::read_to_string(dir.join("settings.json")).ok())
        .and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok())
        .and_then(|v| v.get("settings").cloned())
        .unwrap_or(serde_json::Value::Null)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_store::Builder::new().build())
        .plugin(tauri_plugin_autostart::init(
            MacosLauncher::LaunchAgent,
            Some(vec![]),
        ))
        .plugin(tauri_plugin_process::init())
        .invoke_handler(tauri::generate_handler![
            commands::insert_text,
            commands::get_window_label,
            commands::update_hotkey,
            commands::update_hotkey_mode,
            commands::update_paste_last_hotkey,
            commands::update_paste_original_hotkey,
            commands::update_transform_hotkey,
            commands::selection_capture,
            commands::whisper_is_ready,
            commands::whisper_download_model,
            commands::whisper_preload,
            commands::recorder_configure,
            commands::dictation_finished,
            commands::list_input_devices,
            commands::whisper_stop_and_transcribe,
            commands::whisper_list_models,
            commands::whisper_delete_model,
            commands::whisper_warm_up,
            commands::whisper_set_keep_loaded,
            commands::whisper_unload,
            commands::language_configure,
            commands::whisper_languages,
            commands::system_languages,
            commands::secrets_supported,
            commands::secrets_get,
            commands::secret_set,
            commands::tray_set_update,
            commands::dictation_is_active,
            commands::history_list,
            commands::history_add,
            commands::history_update,
            commands::history_delete,
            commands::history_clear,
            commands::history_set_retention,
            commands::history_last,
            commands::history_retry,
            commands::focus_duck_volume,
            commands::focus_restore_volume,
            llm::llm_chat,
            llm::llm_models,
            llm::local_ai_servers,
            gate::check_version_gate,
        ])
        .setup(|app| {
            // Before any page asks: the overlay's microphone must never wait on a prompt
            for label in ["main", "overlay"] {
                if let Some(w) = tauri::Manager::get_webview_window(app, label) {
                    webview_permissions::allow_microphone(&w);
                }
            }

            eprintln!("[setup] Creating system tray...");
            tray::create_tray(app)?;

            eprintln!("[setup] Starting recorder...");
            let saved = read_saved_settings(app.handle());
            audio::init(&saved);
            whisper::set_live_preview(saved.get("livePreview").and_then(|v| v.as_bool()).unwrap_or(false));
            history::init(app.handle(), &saved);
            language::init(&saved);
            dictation::init(app.handle());

            eprintln!("[setup] Registering hotkey...");
            let app_handle = app.handle().clone();
            if let Err(e) = hotkey::register_default_hotkey(&app_handle) {
                eprintln!("[setup] Warning: failed to register hotkey: {}. User can set a different one in Settings.", e);
            }
            for (key, extra) in [
                ("pasteLastHotkey", hotkey::Extra::PasteLast),
                ("pasteOriginalHotkey", hotkey::Extra::PasteOriginal),
                ("transformHotkey", hotkey::Extra::Transform),
            ] {
                if let Some(value) = saved.get(key).and_then(|v| v.as_str()) {
                    if let Err(e) = hotkey::set_extra_hotkey(&app_handle, extra, value) {
                        eprintln!("[setup] Warning: {} not registered: {}", key, e);
                    }
                }
            }

            eprintln!("[setup] Initializing updater plugin...");
            app.handle().plugin(tauri_plugin_updater::Builder::new().build())?;

            eprintln!("[setup] Showing main window...");
            if let Some(main_window) = app.get_webview_window("main") {
                let _ = main_window.show();
                let _ = main_window.set_focus();
            }

            whisper::warm_up_on_startup(app.handle());

            eprintln!("[setup] Setup complete.");
            Ok(())
        })
        .on_window_event(|window, event| {
            // Intercept close on main window — hide instead of destroy
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                if window.label() == "main" {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
