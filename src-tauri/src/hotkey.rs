use std::sync::atomic::{AtomicU8, Ordering};
use std::sync::Mutex;
use tauri::AppHandle;
use tauri::Emitter;
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

// 0 = hold, 1 = toggle
static HOTKEY_MODE: AtomicU8 = AtomicU8::new(0);
static CURRENT: Mutex<Option<Shortcut>> = Mutex::new(None);
/// The optional extra hotkeys (Settings → History), indexed by `Extra`.
static EXTRAS: Mutex<[Option<Shortcut>; 3]> = Mutex::new([None, None, None]);

/// Optional hotkeys besides dictation: each emits an event the overlay acts on.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Extra {
    /// Paste the last dictation again.
    PasteLast = 0,
    /// Paste the last dictation as it was before AI cleanup or translation.
    PasteOriginal = 1,
    /// Hold (or toggle) to speak an instruction for the selected text.
    Transform = 2,
}

impl Extra {
    const ALL: [Extra; 3] = [Extra::PasteLast, Extra::PasteOriginal, Extra::Transform];

    fn event(self) -> &'static str {
        match self {
            Extra::PasteLast => "paste-last",
            Extra::PasteOriginal => "paste-original",
            Extra::Transform => "transform",
        }
    }
}
const AUTO_PASTE_TOGGLE: &str = "Alt+Shift+V";

/// The dictation hotkey's modifiers (used to catch Escape while they are held).
#[cfg_attr(windows, allow(dead_code))]
pub fn current_modifiers() -> Option<tauri_plugin_global_shortcut::Modifiers> {
    CURRENT.lock().ok().and_then(|c| c.map(|s| s.mods))
}

/// The transform hotkey's modifiers (Escape must also work while they are held).
#[cfg_attr(windows, allow(dead_code))]
pub fn transform_modifiers() -> Option<tauri_plugin_global_shortcut::Modifiers> {
    EXTRAS.lock().ok().and_then(|e| e[Extra::Transform as usize].map(|s| s.mods))
}

pub fn set_hotkey_mode(mode: &str) {
    HOTKEY_MODE.store(if mode == "toggle" { 1 } else { 0 }, Ordering::Relaxed);
}

pub fn is_toggle_mode() -> bool {
    HOTKEY_MODE.load(Ordering::Relaxed) == 1
}

fn register_auto_paste_shortcut(app: &AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    let shortcut: Shortcut = AUTO_PASTE_TOGGLE.parse()?;
    app.global_shortcut().on_shortcut(shortcut, move |app, _shortcut, event| {
        if event.state == ShortcutState::Pressed {
            let _ = app.emit("toggle-auto-paste", ());
        }
    })?;
    Ok(())
}

fn register(app: &AppHandle, shortcut: Shortcut) -> Result<(), Box<dyn std::error::Error>> {
    // unregister_all also drops Escape, so forget any dictation in progress
    crate::dictation::reset(app);
    let _ = app.global_shortcut().unregister_all();

    let dictation = app.global_shortcut().on_shortcut(shortcut, move |app, _shortcut, event| {
        crate::dictation::handle_hotkey(app, event.state == ShortcutState::Pressed);
    });
    if dictation.is_ok() {
        if let Ok(mut current) = CURRENT.lock() {
            *current = Some(shortcut);
        }
    }
    let auto_paste = register_auto_paste_shortcut(app);

    // unregister_all took the extra hotkeys too: put them back whatever
    // happened above. One that can't be is forgotten, so setting it again registers it.
    if let Ok(mut slots) = EXTRAS.lock() {
        for extra in Extra::ALL {
            if let Some(p) = slots[extra as usize] {
                if p == shortcut {
                    eprintln!("[hotkey] The {} hotkey is now the dictation hotkey; dropping it", extra.event());
                    slots[extra as usize] = None;
                } else if let Err(e) = register_extra(app, extra, p) {
                    eprintln!("[hotkey] Couldn't re-register the {} hotkey: {}", extra.event(), e);
                    slots[extra as usize] = None;
                }
            }
        }
    }

    dictation?;
    auto_paste?;
    Ok(())
}

/// The extra hotkey a setting asks for: None for "" (they're optional).
/// It may not be the dictation hotkey, the auto-paste toggle or another extra hotkey.
pub(crate) fn parse_extra(value: &str, dictation: Option<Shortcut>, others: &[Option<Shortcut>]) -> Result<Option<Shortcut>, String> {
    let value = value.trim();
    if value.is_empty() {
        return Ok(None);
    }
    let shortcut: Shortcut = value.parse().map_err(|e| format!("Invalid hotkey \"{}\": {}", value, e))?;
    if Some(shortcut) == dictation {
        return Err("That's already the dictation hotkey".into());
    }
    if AUTO_PASTE_TOGGLE.parse::<Shortcut>().ok() == Some(shortcut) {
        return Err(format!("{} already turns auto-paste on and off", AUTO_PASTE_TOGGLE));
    }
    if others.contains(&Some(shortcut)) {
        return Err("That hotkey is already used for something else in Voki".into());
    }
    Ok(Some(shortcut))
}

fn register_extra(app: &AppHandle, extra: Extra, shortcut: Shortcut) -> Result<(), String> {
    app.global_shortcut()
        .on_shortcut(shortcut, move |app, _shortcut, event| {
            if extra == Extra::Transform {
                // Press and release, like the dictation hotkey
                crate::dictation::handle_transform_hotkey(app, event.state == ShortcutState::Pressed);
            } else if event.state == ShortcutState::Pressed {
                let _ = app.emit(extra.event(), ());
            }
        })
        .map_err(|e| e.to_string())
}

/// Set (or with "" remove) an extra hotkey. Runs on the main thread (a sync
/// command), like the dictation hotkey's registration.
pub fn set_extra_hotkey(app: &AppHandle, extra: Extra, value: &str) -> Result<(), String> {
    let dictation = CURRENT.lock().ok().and_then(|c| *c);
    let mut slots = EXTRAS.lock().map_err(|e| e.to_string())?;
    let others: Vec<Option<Shortcut>> = Extra::ALL.iter().filter(|e| **e != extra).map(|e| slots[*e as usize]).collect();
    let wanted = parse_extra(value, dictation, &others)?;
    let slot = &mut slots[extra as usize];
    if *slot == wanted {
        return Ok(());
    }
    if let Some(old) = slot.take() {
        let _ = app.global_shortcut().unregister(old);
    }
    if let Some(new) = wanted {
        register_extra(app, extra, new)?;
        *slot = Some(new);
    }
    Ok(())
}

pub fn register_default_hotkey(app: &AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    register(app, "Ctrl+Shift+Space".parse()?)
}

pub fn register_hotkey(app: &AppHandle, shortcut_str: &str) -> Result<(), Box<dyn std::error::Error>> {
    register(app, shortcut_str.parse()?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extra_hotkeys_are_optional() {
        let dictation: Option<Shortcut> = "Ctrl+Shift+Space".parse().ok();
        assert_eq!(parse_extra("", dictation, &[]), Ok(None));
        assert_eq!(parse_extra("  ", dictation, &[]), Ok(None));
        assert_eq!(parse_extra("Ctrl+Alt+V", dictation, &[]), Ok("Ctrl+Alt+V".parse().ok()));
        assert!(parse_extra("Ctrl+Shift+Space", dictation, &[]).is_err(), "not the dictation hotkey");
        assert!(parse_extra("Alt+Shift+V", dictation, &[]).is_err(), "not the auto-paste toggle");
        assert!(parse_extra("Ctrl+Nonsense", dictation, &[]).is_err());
    }

    #[test]
    fn extra_hotkeys_differ() {
        let dictation: Option<Shortcut> = "Ctrl+Shift+Space".parse().ok();
        let paste_last: Option<Shortcut> = "Ctrl+Alt+V".parse().ok();
        assert!(parse_extra("Ctrl+Alt+V", dictation, &[paste_last, None]).is_err(), "paste-original can't be paste-last");
        assert_eq!(parse_extra("Ctrl+Alt+O", dictation, &[paste_last, None]), Ok("Ctrl+Alt+O".parse().ok()));
        assert_eq!(Extra::PasteOriginal.event(), "paste-original");
    }
}
