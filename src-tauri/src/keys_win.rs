//! Escape while a dictation is active, on Windows.
//!
//! A registered hotkey (RegisterHotKey) only fires when exactly its modifiers
//! are down, so a plain Escape hotkey never sees Escape pressed while the
//! default Ctrl+Shift+Space is still held; Windows reads that as Ctrl+Shift+Esc
//! and opens Task Manager. A low-level keyboard hook sees every Escape. It is
//! installed only while a dictation is active, on a thread of its own, and it
//! swallows Escape only then.

use std::sync::atomic::{AtomicIsize, Ordering};
use std::sync::mpsc::channel;
use std::sync::OnceLock;
use tauri::AppHandle;
use windows_sys::Win32::Foundation::{LPARAM, LRESULT, WPARAM};
use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
use windows_sys::Win32::System::Threading::GetCurrentThreadId;
use windows_sys::Win32::UI::Input::KeyboardAndMouse::VK_ESCAPE;
use windows_sys::Win32::UI::WindowsAndMessaging::{
    CallNextHookEx, DispatchMessageW, GetMessageW, PeekMessageW, PostThreadMessageW, SetWindowsHookExW,
    UnhookWindowsHookEx, HC_ACTION, KBDLLHOOKSTRUCT, LLKHF_INJECTED, MSG, PM_NOREMOVE, WH_KEYBOARD_LL, WM_APP,
    WM_KEYDOWN, WM_SYSKEYDOWN,
};

const WM_HOOK_ON: u32 = WM_APP + 20;
const WM_HOOK_OFF: u32 = WM_APP + 21;

static APP: OnceLock<AppHandle> = OnceLock::new();
/// The hook thread's id, or the error that kept it from starting.
static THREAD: OnceLock<Result<u32, String>> = OnceLock::new();
static HOOK: AtomicIsize = AtomicIsize::new(0);

fn hook_thread() -> Result<u32, String> {
    THREAD
        .get_or_init(|| {
            let (tx, rx) = channel();
            let spawned = std::thread::Builder::new().name("voki-keys".into()).spawn(move || unsafe {
                let mut msg: MSG = std::mem::zeroed();
                // Create this thread's message queue before anyone posts to it
                PeekMessageW(&mut msg, std::ptr::null_mut(), 0, 0, PM_NOREMOVE);
                let _ = tx.send(GetCurrentThreadId());
                while GetMessageW(&mut msg, std::ptr::null_mut(), 0, 0) > 0 {
                    match msg.message {
                        WM_HOOK_ON if HOOK.load(Ordering::SeqCst) == 0 => {
                            let hook = SetWindowsHookExW(WH_KEYBOARD_LL, Some(hook_proc), GetModuleHandleW(std::ptr::null()), 0);
                            if hook.is_null() {
                                eprintln!("[keys] Couldn't install the Escape hook (cancel unavailable)");
                            }
                            HOOK.store(hook as isize, Ordering::SeqCst);
                        }
                        WM_HOOK_OFF => {
                            let hook = HOOK.swap(0, Ordering::SeqCst);
                            if hook != 0 {
                                UnhookWindowsHookEx(hook as _);
                            }
                        }
                        _ => {
                            DispatchMessageW(&msg);
                        }
                    }
                }
            });
            match spawned {
                Ok(_) => rx.recv().map_err(|_| "Keyboard thread failed".to_string()),
                Err(e) => Err(format!("Couldn't start the keyboard thread: {}", e)),
            }
        })
        .clone()
}

/// Start or stop catching Escape. Returns whether it is now being caught.
pub fn set_escape_hook(app: &AppHandle, on: bool) -> bool {
    let _ = APP.set(app.clone());
    let thread = match hook_thread() {
        Ok(t) => t,
        Err(e) => {
            eprintln!("[keys] {}", e);
            return false;
        }
    };
    let posted = unsafe { PostThreadMessageW(thread, if on { WM_HOOK_ON } else { WM_HOOK_OFF }, 0, 0) } != 0;
    on && posted
}

unsafe extern "system" fn hook_proc(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    if code == HC_ACTION as i32 && (wparam == WM_KEYDOWN as WPARAM || wparam == WM_SYSKEYDOWN as WPARAM) {
        let key = &*(lparam as *const KBDLLHOOKSTRUCT);
        if key.vkCode == VK_ESCAPE as u32 && key.flags & LLKHF_INJECTED == 0 {
            if let Some(app) = APP.get() {
                crate::dictation::handle_escape(app);
            }
            // Escape belongs to the dictation while one is active
            return 1;
        }
    }
    CallNextHookEx(std::ptr::null_mut(), code, wparam, lparam)
}
