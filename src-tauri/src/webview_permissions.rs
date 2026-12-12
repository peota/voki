//! Microphone access for Voki's own pages, without the WebView's permission prompt.
//!
//! The overlay opens the microphone for its level meter (and the cloud engine's
//! capture). On a fresh install WebView2 answers that with a permission prompt,
//! and the overlay (small, transparent, never focused) has nowhere to show it:
//! getUserMedia then never resolves and the first dictation never finishes.
//! Voki is a dictation app the user installed for its microphone, so its own
//! pages are allowed; anything else keeps WebView2's default.

/// Only pages Voki itself serves: the bundled app, or the dev server.
pub(crate) fn is_own_page(uri: &str) -> bool {
    ["http://tauri.localhost/", "https://tauri.localhost/", "tauri://localhost/", "http://localhost:1420/"]
        .iter()
        .any(|prefix| uri.starts_with(prefix))
}

#[cfg(windows)]
pub fn allow_microphone(window: &tauri::WebviewWindow) {
    let label = window.label().to_string();
    let result = window.with_webview(move |webview| unsafe {
        use webview2_com::Microsoft::Web::WebView2::Win32::{
            COREWEBVIEW2_PERMISSION_KIND, COREWEBVIEW2_PERMISSION_KIND_MICROPHONE, COREWEBVIEW2_PERMISSION_STATE_ALLOW,
        };
        let core = match webview.controller().CoreWebView2() {
            Ok(core) => core,
            Err(e) => {
                eprintln!("[permissions] No WebView2 for '{}': {}", label, e);
                return;
            }
        };
        let handler = webview2_com::PermissionRequestedEventHandler::create(Box::new(|_sender, args| {
            let Some(args) = args else { return Ok(()) };
            let mut kind = COREWEBVIEW2_PERMISSION_KIND::default();
            args.PermissionKind(&mut kind)?;
            if kind != COREWEBVIEW2_PERMISSION_KIND_MICROPHONE {
                return Ok(());
            }
            let mut uri = windows_core::PWSTR::null();
            args.Uri(&mut uri)?;
            if is_own_page(&webview2_com::take_pwstr(uri)) {
                args.SetState(COREWEBVIEW2_PERMISSION_STATE_ALLOW)?;
            }
            Ok(())
        }));
        let mut token = 0i64;
        if let Err(e) = core.add_PermissionRequested(&handler, &mut token) {
            eprintln!("[permissions] Couldn't watch permission requests for '{}': {}", label, e);
        }
    });
    if let Err(e) = result {
        eprintln!("[permissions] {}", e);
    }
}

#[cfg(not(windows))]
pub fn allow_microphone(_window: &tauri::WebviewWindow) {}

#[cfg(test)]
mod tests {
    use super::is_own_page;

    #[test]
    fn only_voki_pages_get_the_microphone() {
        assert!(is_own_page("http://tauri.localhost/index.html"));
        assert!(is_own_page("http://localhost:1420/"));
        assert!(!is_own_page("http://tauri.localhost.evil.com/"));
        assert!(!is_own_page("https://example.com/"));
        assert!(!is_own_page("http://localhost:14200/"));
    }
}
