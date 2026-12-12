//! Which app the user is dictating into, read at hotkey press. Used for app
//! rules (Settings → Apps), Developer mode in terminals, and history. It never
//! leaves the computer.

use serde::Serialize;
#[cfg(any(windows, target_os = "macos"))]
use tauri::AppHandle;

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ForegroundApp {
    /// Stable id: the executable name in lowercase on Windows ("code.exe"),
    /// the bundle id on macOS ("com.microsoft.VSCode").
    pub id: String,
    /// For display ("Code", "Visual Studio Code").
    pub name: String,
    /// A terminal or console window: Ctrl+C interrupts, a pasted line break runs
    /// a command. From the window's class on Windows (a console reports the
    /// program running in it, e.g. python.exe, as its process).
    #[serde(default)]
    pub terminal: bool,
}

/// "C:\\Program Files\\Microsoft VS Code\\Code.exe" → ("code.exe", "Code").
pub(crate) fn from_image_path(path: &str) -> Option<ForegroundApp> {
    let file = path.rsplit(['\\', '/']).next()?.trim();
    if file.is_empty() {
        return None;
    }
    let name = file.strip_suffix(".exe").or_else(|| file.strip_suffix(".EXE")).unwrap_or(file);
    let id = file.to_lowercase();
    Some(ForegroundApp { terminal: is_terminal_id(&id), id, name: name.to_string() })
}

/// The app that has keyboard focus. Windows: the process of the focused
/// control's window (a UWP app's frame belongs to ApplicationFrameHost).
#[cfg(windows)]
pub fn foreground_app(_app: &AppHandle) -> Option<ForegroundApp> {
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::Threading::{OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION};
    use windows_sys::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, GetGUIThreadInfo, GetWindowThreadProcessId, GUITHREADINFO};
    unsafe {
        let foreground = GetForegroundWindow();
        if foreground.is_null() {
            return None;
        }
        let terminal_window = is_terminal_class(&window_class(foreground));
        let mut window = foreground;
        let thread = GetWindowThreadProcessId(foreground, std::ptr::null_mut());
        let mut info: GUITHREADINFO = std::mem::zeroed();
        info.cbSize = std::mem::size_of::<GUITHREADINFO>() as u32;
        if GetGUIThreadInfo(thread, &mut info) != 0 && !info.hwndFocus.is_null() {
            window = info.hwndFocus;
        }
        let mut pid = 0u32;
        GetWindowThreadProcessId(window, &mut pid);
        if pid == 0 {
            return None;
        }
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if process.is_null() {
            return None;
        }
        let mut buf = [0u16; 1024];
        let mut len = buf.len() as u32;
        let ok = QueryFullProcessImageNameW(process, PROCESS_NAME_WIN32, buf.as_mut_ptr(), &mut len);
        CloseHandle(process);
        if ok == 0 || len == 0 {
            return None;
        }
        from_image_path(&String::from_utf16_lossy(&buf[..len as usize])).map(|mut app| {
            app.terminal |= terminal_window;
            app
        })
    }
}

#[cfg(windows)]
unsafe fn window_class(window: windows_sys::Win32::Foundation::HWND) -> String {
    use windows_sys::Win32::UI::WindowsAndMessaging::GetClassNameW;
    let mut buf = [0u16; 256];
    let n = GetClassNameW(window, buf.as_mut_ptr(), buf.len() as i32);
    if n <= 0 {
        return String::new();
    }
    String::from_utf16_lossy(&buf[..n as usize])
}

/// Window classes of terminals and consoles (classic console, Windows
/// Terminal, PuTTY/KiTTY, mintty/Git Bash, ConEmu).
pub(crate) fn is_terminal_class(class: &str) -> bool {
    matches!(class, "ConsoleWindowClass" | "CASCADIA_HOSTING_WINDOW_CLASS" | "PuTTY" | "KiTTY" | "mintty" | "VirtualConsoleClass")
}

/// Terminal programs by executable name.
pub(crate) fn is_terminal_id(id: &str) -> bool {
    const IDS: &[&str] = &[
        "windowsterminal.exe",
        "cmd.exe",
        "powershell.exe",
        "pwsh.exe",
        "conhost.exe",
        "openconsole.exe",
        "wezterm-gui.exe",
        "alacritty.exe",
        "mintty.exe",
        "hyper.exe",
        "tabby.exe",
        "warp.exe",
        "putty.exe",
        "kitty.exe",
        "conemu64.exe",
        "wsl.exe",
        "bash.exe",
        "ssh.exe",
    ];
    IDS.contains(&id)
}

/// macOS: the frontmost app, read on the main thread (AppKit), giving up after
/// 150 ms so a busy main thread can't hold up the dictation.
#[cfg(target_os = "macos")]
pub fn foreground_app(app: &AppHandle) -> Option<ForegroundApp> {
    let (tx, rx) = std::sync::mpsc::channel();
    app.run_on_main_thread(move || {
        let _ = tx.send(mac_frontmost());
    })
    .ok()?;
    rx.recv_timeout(std::time::Duration::from_millis(150)).ok().flatten()
}

#[cfg(target_os = "macos")]
fn mac_frontmost() -> Option<ForegroundApp> {
    use objc2_app_kit::NSWorkspace;
    let workspace = NSWorkspace::sharedWorkspace();
    let running = workspace.frontmostApplication()?;
    let id = running.bundleIdentifier().map(|s| s.to_string());
    let name = running.localizedName().map(|s| s.to_string());
    // Cmd+C never interrupts on macOS; `terminal` only keeps pasted text to one line
    const TERMINALS: &[&str] = &["com.apple.Terminal", "com.googlecode.iterm2", "dev.warp.Warp-Stable", "com.mitchellh.ghostty", "net.kovidgoyal.kitty", "io.alacritty", "com.github.wez.wezterm"];
    match (id, name) {
        (Some(id), name) => Some(ForegroundApp { terminal: TERMINALS.contains(&id.as_str()), name: name.unwrap_or_else(|| id.clone()), id }),
        (None, Some(name)) => Some(ForegroundApp { id: name.clone(), name, terminal: false }),
        (None, None) => None,
    }
}

#[cfg(not(any(windows, target_os = "macos")))]
pub fn foreground_app(_app: &tauri::AppHandle) -> Option<ForegroundApp> {
    None
}

/// Where Ctrl+C may interrupt a program: terminals and consoles, and editors
/// whose built-in terminal can't be told apart from the editor (VS Code and
/// its forks, JetBrains IDEs).
pub(crate) fn ctrl_c_interrupts(app: &ForegroundApp) -> bool {
    const EDITORS_WITH_TERMINALS: &[&str] = &[
        "code.exe",
        "code - insiders.exe",
        "cursor.exe",
        "windsurf.exe",
        "idea64.exe",
        "pycharm64.exe",
        "webstorm64.exe",
        "rider64.exe",
        "goland64.exe",
        "clion64.exe",
        "phpstorm64.exe",
        "rubymine64.exe",
        "datagrip64.exe",
        "studio64.exe",
    ];
    app.terminal || is_terminal_id(&app.id) || EDITORS_WITH_TERMINALS.contains(&app.id.as_str())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn image_paths_become_app_ids() {
        assert_eq!(
            from_image_path(r"C:\Program Files\Microsoft VS Code\Code.exe"),
            Some(ForegroundApp { id: "code.exe".into(), name: "Code".into(), terminal: false })
        );
        assert!(from_image_path(r"C:\Windows\System32\cmd.exe").unwrap().terminal);
        assert_eq!(
            from_image_path(r"C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe").map(|a| a.id),
            Some("powershell.exe".into())
        );
        assert_eq!(from_image_path(""), None);
        assert_eq!(from_image_path(r"C:\dir\"), None);
    }

    #[test]
    fn terminals_never_get_ctrl_c() {
        let app = |id: &str, terminal: bool| ForegroundApp { id: id.into(), name: id.into(), terminal };
        assert!(ctrl_c_interrupts(&app("windowsterminal.exe", false)));
        assert!(ctrl_c_interrupts(&app("code.exe", false)));
        assert!(ctrl_c_interrupts(&app("idea64.exe", false)));
        // A console window reports the program in it: its class says terminal
        assert!(ctrl_c_interrupts(&app("python.exe", true)));
        assert!(!ctrl_c_interrupts(&app("winword.exe", false)));
        assert!(!ctrl_c_interrupts(&app("chrome.exe", false)));
        assert!(is_terminal_class("ConsoleWindowClass"));
        assert!(is_terminal_class("CASCADIA_HOSTING_WINDOW_CLASS"));
        assert!(!is_terminal_class("Chrome_WidgetWin_1"));
    }
}
