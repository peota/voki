//! The languages set up on this computer, for Settings → Speech to suggest
//! ("On this computer: English") and to start a new install with. Read only
//! when Settings asks; nothing leaves the computer.

#[cfg(target_os = "macos")]
use tauri::AppHandle;

/// Locale names ("en-US", "he") in order of preference → language codes,
/// without repeats. Unknown or malformed names are dropped.
pub(crate) fn merge(names: impl IntoIterator<Item = String>) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for name in names {
        if let Some(code) = crate::language::layout_language(&name) {
            if !out.contains(&code) {
                out.push(code);
            }
        }
    }
    out
}

/// Windows: the user's preferred languages (Settings → Time & language, in
/// their order), then the keyboard layouts installed.
#[cfg(windows)]
pub fn system_language_names(_app: &tauri::AppHandle) -> Vec<String> {
    let mut names = preferred_languages();
    names.extend(keyboard_layouts());
    names
}

#[cfg(windows)]
fn preferred_languages() -> Vec<String> {
    use windows_sys::Win32::System::Registry::{RegGetValueW, HKEY_CURRENT_USER, RRF_RT_REG_MULTI_SZ};
    let wide = |s: &str| s.encode_utf16().chain(std::iter::once(0)).collect::<Vec<u16>>();
    let key = wide(r"Control Panel\International\User Profile");
    let value = wide("Languages");
    let mut buf = [0u16; 2048];
    let mut size = std::mem::size_of_val(&buf) as u32;
    let status = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            key.as_ptr(),
            value.as_ptr(),
            RRF_RT_REG_MULTI_SZ,
            std::ptr::null_mut(),
            buf.as_mut_ptr() as *mut _,
            &mut size,
        )
    };
    if status != 0 {
        return Vec::new();
    }
    let len = (size as usize / 2).min(buf.len());
    // REG_MULTI_SZ: names separated by NULs, ending with two
    String::from_utf16_lossy(&buf[..len]).split('\0').filter(|s| !s.is_empty()).map(str::to_string).collect()
}

#[cfg(windows)]
fn keyboard_layouts() -> Vec<String> {
    use windows_sys::Win32::Globalization::LCIDToLocaleName;
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::GetKeyboardLayoutList;
    unsafe {
        let mut layouts = [std::ptr::null_mut(); 64];
        let n = GetKeyboardLayoutList(layouts.len() as i32, layouts.as_mut_ptr());
        let mut names = Vec::new();
        for layout in layouts.iter().take(n.max(0) as usize) {
            let langid = (*layout as usize & 0xFFFF) as u32;
            let mut buf = [0u16; 85];
            let len = LCIDToLocaleName(langid, buf.as_mut_ptr(), buf.len() as i32, 0);
            if len > 1 {
                names.push(String::from_utf16_lossy(&buf[..(len - 1) as usize]));
            }
        }
        names
    }
}

/// macOS: the preferred languages (System Settings → Language & Region), then
/// the enabled keyboard input sources. TIS wants the main thread; gives up
/// after 300 ms and keeps the preferred languages.
#[cfg(target_os = "macos")]
pub fn system_language_names(app: &AppHandle) -> Vec<String> {
    let mut names = mac::preferred_languages();
    let (tx, rx) = std::sync::mpsc::channel();
    if app.run_on_main_thread(move || {
        let _ = tx.send(mac::keyboard_languages());
    })
    .is_ok()
    {
        names.extend(rx.recv_timeout(std::time::Duration::from_millis(300)).unwrap_or_default());
    }
    names
}

#[cfg(target_os = "macos")]
mod mac {
    use std::ffi::{c_char, c_void, CStr};

    #[link(name = "Carbon", kind = "framework")]
    extern "C" {
        fn TISCreateInputSourceList(properties: *const c_void, include_all_installed: u8) -> *const c_void;
        fn TISGetInputSourceProperty(source: *const c_void, key: *const c_void) -> *const c_void;
        static kTISPropertyInputSourceLanguages: *const c_void;
        static kTISPropertyInputSourceCategory: *const c_void;
        static kTISCategoryKeyboardInputSource: *const c_void;
    }
    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        fn CFLocaleCopyPreferredLanguages() -> *const c_void;
        fn CFArrayGetCount(array: *const c_void) -> isize;
        fn CFArrayGetValueAtIndex(array: *const c_void, index: isize) -> *const c_void;
        fn CFStringGetCString(s: *const c_void, buf: *mut c_char, size: isize, encoding: u32) -> u8;
        fn CFEqual(a: *const c_void, b: *const c_void) -> u8;
        fn CFRelease(cf: *const c_void);
    }
    const UTF8: u32 = 0x0800_0100;

    unsafe fn string(s: *const c_void) -> Option<String> {
        if s.is_null() {
            return None;
        }
        let mut buf = [0 as c_char; 64];
        if CFStringGetCString(s, buf.as_mut_ptr(), buf.len() as isize, UTF8) == 0 {
            return None;
        }
        CStr::from_ptr(buf.as_ptr()).to_str().ok().map(str::to_string)
    }

    pub fn preferred_languages() -> Vec<String> {
        unsafe {
            let list = CFLocaleCopyPreferredLanguages();
            if list.is_null() {
                return Vec::new();
            }
            let names = (0..CFArrayGetCount(list)).filter_map(|i| string(CFArrayGetValueAtIndex(list, i))).collect();
            CFRelease(list);
            names
        }
    }

    /// The main language of each enabled keyboard layout or input method. A
    /// layout lists many languages (ABC: dozens); the first is its own.
    pub fn keyboard_languages() -> Vec<String> {
        unsafe {
            let list = TISCreateInputSourceList(std::ptr::null(), 0);
            if list.is_null() {
                return Vec::new();
            }
            let mut names = Vec::new();
            for i in 0..CFArrayGetCount(list) {
                let source = CFArrayGetValueAtIndex(list, i);
                let category = TISGetInputSourceProperty(source, kTISPropertyInputSourceCategory);
                if category.is_null() || CFEqual(category, kTISCategoryKeyboardInputSource) == 0 {
                    continue;
                }
                let langs = TISGetInputSourceProperty(source, kTISPropertyInputSourceLanguages);
                if !langs.is_null() && CFArrayGetCount(langs) > 0 {
                    names.extend(string(CFArrayGetValueAtIndex(langs, 0)));
                }
            }
            CFRelease(list);
            names
        }
    }
}

#[cfg(not(any(windows, target_os = "macos")))]
pub fn system_language_names(_app: &tauri::AppHandle) -> Vec<String> {
    Vec::new()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn locale_names_merge_in_order() {
        let names = ["en-US", "he", "en-GB", "he-IL", "zh-Hans-CN", "", "x"].map(String::from);
        assert_eq!(merge(names), vec!["en", "he", "zh"]);
        assert_eq!(merge(["iw-IL".to_string(), "nb-NO".to_string()]), vec!["he", "no"]);
    }

    /// Prints what this computer reports: `cargo test --lib system_languages -- --ignored --nocapture`
    #[cfg(windows)]
    #[test]
    #[ignore]
    fn print_this_computer() {
        let (pref, kb) = (preferred_languages(), keyboard_layouts());
        println!("preferred {pref:?} keyboards {kb:?} merged {:?}", merge(pref.iter().chain(&kb).cloned()));
    }
}
