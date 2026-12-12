use std::sync::Mutex;
use tauri::{
    image::Image,
    menu::{Menu, MenuItem},
    tray::TrayIconBuilder,
    AppHandle, Emitter, Manager, Wry,
};

/// The tray menu, kept so an "Update to vX" item can come and go.
struct TrayMenu {
    menu: Menu<Wry>,
    update: Mutex<Option<MenuItem<Wry>>>,
}

/// Shows "Update to vX (restarts Voki)" at the top of the tray menu, or removes it (None).
pub fn set_update(app: &AppHandle, version: Option<&str>) -> Result<(), String> {
    let Some(tray) = app.try_state::<TrayMenu>() else { return Ok(()) };
    let mut current = tray.update.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(item) = current.take() {
        tray.menu.remove(&item).map_err(|e| e.to_string())?;
    }
    if let Some(v) = version {
        let item = MenuItem::with_id(app, "install-update", format!("Update to {v} (restarts Voki)"), true, None::<&str>)
            .map_err(|e| e.to_string())?;
        tray.menu.insert(&item, 0).map_err(|e| e.to_string())?;
        *current = Some(item);
    }
    Ok(())
}

pub fn create_tray(app: &tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    let copy_last_item = MenuItem::with_id(app, "copy-last", "Copy last dictation", true, None::<&str>)?;
    let copy_original_item = MenuItem::with_id(app, "copy-original", "Copy original of last dictation", true, None::<&str>)?;
    let settings_item = MenuItem::with_id(app, "settings", "Settings", true, None::<&str>)?;
    let quit_item = MenuItem::with_id(app, "quit", "Quit Voki", true, None::<&str>)?;

    let menu = Menu::with_items(app, &[&copy_last_item, &copy_original_item, &settings_item, &quit_item])?;

    // Bare wave, no tile, so it reads at 16 px. macOS recolours a template icon for
    // light/dark menu bars itself; on Windows pick the colour for the taskbar theme.
    let builder = TrayIconBuilder::new();
    #[cfg(target_os = "macos")]
    let builder = builder.icon_templated(Image::from_bytes(include_bytes!("../icons/tray-black.png"))?);
    #[cfg(not(target_os = "macos"))]
    let builder = builder.icon(if taskbar_is_light() {
        Image::from_bytes(include_bytes!("../icons/tray-black.png"))?
    } else {
        Image::from_bytes(include_bytes!("../icons/tray-white.png"))?
    });

    builder
        .menu(&menu)
        .tooltip("Voki - Push to Talk")
        .on_menu_event(|app, event| match event.id.as_ref() {
            "settings" => {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.show();
                    let _ = window.unminimize();
                    let _ = window.set_focus();
                } else {
                    // Window was destroyed, recreate it
                    let _window = tauri::WebviewWindowBuilder::new(
                        app,
                        "main",
                        tauri::WebviewUrl::App("/".into()),
                    )
                    .title("Voki Settings")
                    .inner_size(700.0, 900.0)
                    .decorations(false)
                    .center()
                    .build();
                }
            }
            id @ ("copy-last" | "copy-original") => {
                // Copy, not paste: opening the menu took focus from the app being typed into.
                // The original is the dictation before AI cleanup and translation.
                let Some(entry) = crate::history::with_store(|s| s.last()) else { return };
                let text = if id == "copy-original" { entry.original } else { entry.text };
                let app = app.clone();
                std::thread::spawn(move || {
                    if let Err(e) = crate::paste::insert(&app, &text, false, false, None) {
                        eprintln!("[tray] Couldn't copy the last dictation: {}", e);
                    }
                });
            }
            "install-update" => {
                // The Settings window owns the updater (it checks, downloads, waits for an idle moment, installs)
                let _ = app.emit("tray-install-update", ());
            }
            "quit" => {
                app.exit(0);
            }
            _ => {}
        })
        .build(app)?;

    app.manage(TrayMenu { menu, update: Mutex::new(None) });
    Ok(())
}

/// Windows: true when the taskbar uses the light theme (white tray icon would vanish).
/// Read once at startup; a theme switch while running keeps the old icon until restart.
#[cfg(windows)]
fn taskbar_is_light() -> bool {
    use windows_sys::Win32::System::Registry::{RegGetValueW, HKEY_CURRENT_USER, RRF_RT_REG_DWORD};
    let key: Vec<u16> = r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize"
        .encode_utf16()
        .chain(std::iter::once(0))
        .collect();
    let value: Vec<u16> = "SystemUsesLightTheme".encode_utf16().chain(std::iter::once(0)).collect();
    let mut data: u32 = 0;
    let mut size = std::mem::size_of::<u32>() as u32;
    let status = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            key.as_ptr(),
            value.as_ptr(),
            RRF_RT_REG_DWORD,
            std::ptr::null_mut(),
            &mut data as *mut u32 as *mut _,
            &mut size,
        )
    };
    status == 0 && data == 1
}

#[cfg(all(not(windows), not(target_os = "macos")))]
fn taskbar_is_light() -> bool {
    false
}
