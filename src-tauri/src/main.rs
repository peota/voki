// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::fs;
use std::io::Write;
use std::path::PathBuf;

fn log_dir() -> PathBuf {
    // Place logs next to the executable: <install_dir>/logs/
    let exe = std::env::current_exe().unwrap_or_else(|_| PathBuf::from("."));
    let dir = exe.parent().unwrap_or_else(|| std::path::Path::new(".")).join("logs");
    let _ = fs::create_dir_all(&dir);
    dir
}

fn setup_logging() -> Option<PathBuf> {
    let log_path = log_dir().join("voki.log");

    // Rotate: keep last log as voki.prev.log
    let prev = log_dir().join("voki.prev.log");
    if log_path.exists() {
        let _ = fs::copy(&log_path, &prev);
    }

    // Redirect stderr to log file (catches panics, eprintln, etc.)
    let file = fs::File::create(&log_path).ok()?;
    let fd = os_redirect_stderr(file);
    if fd {
        Some(log_path)
    } else {
        None
    }
}

#[cfg(windows)]
fn os_redirect_stderr(file: fs::File) -> bool {
    use std::os::windows::io::IntoRawHandle;
    unsafe {
        let handle = file.into_raw_handle();
        let result = windows_sys::Win32::System::Console::SetStdHandle(
            windows_sys::Win32::System::Console::STD_ERROR_HANDLE,
            handle as *mut std::ffi::c_void,
        );
        result != 0
    }
}

#[cfg(not(windows))]
fn os_redirect_stderr(_file: fs::File) -> bool {
    false
}

fn main() {
    let log_path = setup_logging();

    // Write a startup marker
    if let Some(ref path) = log_path {
        if let Ok(mut f) = fs::OpenOptions::new().append(true).open(path) {
            let now = chrono::Local::now().format("%Y-%m-%d %H:%M:%S");
            let _ = writeln!(f, "[{}] Voki starting...", now);
        }
    }

    // Catch panics and log them
    std::panic::set_hook(Box::new(move |info| {
        let msg = format!("PANIC: {}", info);
        eprintln!("{}", msg);

        // Also write directly in case stderr redirect failed
        if let Some(ref path) = log_path {
            if let Ok(mut f) = fs::OpenOptions::new().append(true).open(path) {
                let now = chrono::Local::now().format("%Y-%m-%d %H:%M:%S");
                let _ = writeln!(f, "[{}] {}", now, msg);
            }
        }
    }));

    voki_lib::run()
}
