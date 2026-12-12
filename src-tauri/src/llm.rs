//! Requests to an OpenAI-compatible chat server (OpenAI, Ollama, LM Studio,
//! llama.cpp server, ...) for AI cleanup and translation. Sent from Rust, not
//! the WebView: local servers often don't allow the WebView's origin (CORS).

use std::sync::OnceLock;
use std::time::Duration;

use reqwest::{StatusCode, Url};
use serde::{Deserialize, Serialize};

/// A local server's first request may load the model into memory.
const LOCAL_TIMEOUT: Duration = Duration::from_secs(30);
const CLOUD_TIMEOUT: Duration = Duration::from_secs(12);
const MODELS_TIMEOUT: Duration = Duration::from_secs(8);

#[derive(Deserialize, Serialize, Clone, Debug)]
pub struct Message {
    pub role: String,
    pub content: String,
}

#[derive(Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ChatRequest {
    pub base_url: String,
    #[serde(default)]
    pub api_key: String,
    pub model: String,
    pub messages: Vec<Message>,
    #[serde(default)]
    pub temperature: Option<f32>,
}

/// One client for every request, so connections (and TLS) are reused.
fn client() -> &'static reqwest::Client {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(5))
            .build()
            .unwrap_or_default()
    })
}

/// For servers on this computer: never through a proxy (it would send the
/// request off the machine) and never following a redirect (a local server
/// could point it anywhere). `None` if it couldn't be built: there is no
/// fallback to a default client, which would use a proxy and follow redirects.
fn local_client() -> Option<&'static reqwest::Client> {
    static CLIENT: OnceLock<Option<reqwest::Client>> = OnceLock::new();
    CLIENT
        .get_or_init(|| {
            reqwest::Client::builder()
                .connect_timeout(Duration::from_secs(5))
                .no_proxy()
                .redirect(reqwest::redirect::Policy::none())
                .build()
                .map_err(|e| eprintln!("[llm] Couldn't set up requests to this computer: {}", e))
                .ok()
        })
        .as_ref()
}

/// True for localhost, 127.0.0.0/8 and ::1.
pub(crate) fn is_loopback_url(url: &Url) -> bool {
    let Some(host) = url.host_str() else { return false };
    let host = host.trim_start_matches('[').trim_end_matches(']');
    host.eq_ignore_ascii_case("localhost") || host.parse::<std::net::IpAddr>().map(|ip| ip.is_loopback()).unwrap_or(false)
}

/// The client for `url`: `local_client()` for loopback, the shared one otherwise.
fn client_for(url: &Url) -> Result<&'static reqwest::Client, String> {
    if is_loopback_url(url) {
        local_client().ok_or_else(|| "Couldn't set up requests to this computer".to_string())
    } else {
        Ok(client())
    }
}

/// `base` (e.g. "http://localhost:11434/v1") joined with `path` ("chat/completions").
/// Only http and https.
pub(crate) fn endpoint(base: &str, path: &str) -> Result<Url, String> {
    let base = base.trim();
    if base.is_empty() {
        return Err("Enter the server address".into());
    }
    let mut url = Url::parse(base).map_err(|_| format!("\"{}\" isn't a valid address", base))?;
    if url.scheme() != "http" && url.scheme() != "https" {
        return Err("The address must start with http:// or https://".into());
    }
    if url.host_str().is_none() {
        return Err(format!("\"{}\" has no host", base));
    }
    let joined = format!("{}/{}", url.path().trim_end_matches('/'), path.trim_start_matches('/'));
    url.set_path(&joined);
    url.set_query(None);
    Ok(url)
}

/// True for a server on this computer: the text never leaves it.
pub(crate) fn is_local(url: &Url) -> bool {
    let Some(host) = url.host_str() else { return false };
    let host = host.trim_start_matches('[').trim_end_matches(']').to_ascii_lowercase();
    host == "localhost"
        || host.ends_with(".localhost")
        || host.parse::<std::net::IpAddr>().map(|ip| ip.is_loopback()).unwrap_or(false)
}

fn timeout_for(url: &Url) -> Duration {
    if is_local(url) {
        LOCAL_TIMEOUT
    } else {
        CLOUD_TIMEOUT
    }
}

/// A short, readable reason for a failed request.
pub(crate) fn status_message(status: StatusCode, body: &str) -> String {
    let detail = serde_json::from_str::<serde_json::Value>(body)
        .ok()
        .and_then(|v| {
            v.pointer("/error/message")
                .or_else(|| v.get("error"))
                .and_then(|m| m.as_str().map(str::to_string))
        })
        .unwrap_or_else(|| body.chars().take(160).collect());
    let detail = detail.trim();
    let reason = match status.as_u16() {
        401 | 403 => "The API key was refused".to_string(),
        404 => "Not found: check the address and the model name".to_string(),
        429 => "Rate limited or out of credits".to_string(),
        s => format!("The server answered {}", s),
    };
    if detail.is_empty() {
        reason
    } else {
        format!("{} ({})", reason, detail)
    }
}

fn send_error(e: reqwest::Error, url: &Url, timeout: Duration) -> String {
    let host = url.host_str().unwrap_or("the server");
    if e.is_timeout() {
        format!("No answer from {} in {} s", host, timeout.as_secs())
    } else if e.is_connect() {
        if is_local(url) {
            format!("Couldn't reach {}:{}. Is the server running?", host, url.port_or_known_default().unwrap_or(0))
        } else {
            format!("Couldn't reach {}", host)
        }
    } else {
        e.to_string()
    }
}

fn with_key(req: reqwest::RequestBuilder, api_key: &str) -> reqwest::RequestBuilder {
    if api_key.trim().is_empty() {
        req
    } else {
        req.bearer_auth(api_key.trim())
    }
}

/// The assistant's reply text from a chat completion.
pub(crate) fn reply_text(body: &serde_json::Value) -> Option<String> {
    body.pointer("/choices/0/message/content")
        .and_then(|c| c.as_str())
        .map(str::to_string)
}

/// A 400 about the temperature: some models accept only their default.
pub(crate) fn rejects_temperature(status: StatusCode, body: &str) -> bool {
    status == StatusCode::BAD_REQUEST && body.to_ascii_lowercase().contains("temperature")
}

async fn post_chat(url: &Url, req: &ChatRequest, temperature: Option<f32>, timeout: Duration) -> Result<(StatusCode, String), String> {
    let mut body = serde_json::json!({
        "model": req.model.trim(),
        "messages": req.messages,
        "stream": false,
    });
    if let Some(t) = temperature {
        body["temperature"] = serde_json::json!(t);
    }
    let resp = with_key(client_for(url)?.post(url.clone()), &req.api_key)
        .timeout(timeout)
        .json(&body)
        .send()
        .await
        .map_err(|e| send_error(e, url, timeout))?;
    let status = resp.status();
    let text = resp.text().await.map_err(|e| send_error(e, url, timeout))?;
    Ok((status, text))
}

/// Send a chat request; returns the reply text.
#[tauri::command]
pub async fn llm_chat(request: ChatRequest) -> Result<String, String> {
    if request.model.trim().is_empty() {
        return Err("Choose a model".into());
    }
    let url = endpoint(&request.base_url, "chat/completions")?;
    let timeout = timeout_for(&url);
    let (mut status, mut body) = post_chat(&url, &request, request.temperature, timeout).await?;
    if request.temperature.is_some() && rejects_temperature(status, &body) {
        (status, body) = post_chat(&url, &request, None, timeout).await?;
    }
    if !status.is_success() {
        return Err(status_message(status, &body));
    }
    let json: serde_json::Value = serde_json::from_str(&body).map_err(|_| "The server's answer wasn't JSON".to_string())?;
    reply_text(&json).ok_or_else(|| "The server's answer had no text".to_string())
}

/// The models the server offers (`GET /models`), sorted. Also the connection test.
#[tauri::command]
pub async fn llm_models(base_url: String, api_key: String) -> Result<Vec<String>, String> {
    let url = endpoint(&base_url, "models")?;
    let resp = with_key(client_for(&url)?.get(url.clone()), &api_key)
        .timeout(MODELS_TIMEOUT)
        .send()
        .await
        .map_err(|e| send_error(e, &url, MODELS_TIMEOUT))?;
    let status = resp.status();
    let body = resp.text().await.map_err(|e| send_error(e, &url, MODELS_TIMEOUT))?;
    if !status.is_success() {
        return Err(status_message(status, &body));
    }
    let json: serde_json::Value = serde_json::from_str(&body).map_err(|_| "The server's answer wasn't JSON".to_string())?;
    Ok(model_ids(&json))
}

/// Each probe of a local AI server gives up after this, connect included.
const PROBE_TIMEOUT: Duration = Duration::from_millis(500);
const OLLAMA_PORT: u16 = 11434;
const LMSTUDIO_PORT: u16 = 1234;

/// A local AI server that answered with at least one model.
#[derive(Serialize, Debug)]
pub struct LocalAiServer {
    /// "ollama" | "lmstudio"
    pub preset: &'static str,
    pub models: Vec<String>,
}

/// GET `http://127.0.0.1:{port}/v1/models`, no API key. `None` on any error, a
/// non-2xx status or an empty model list. 127.0.0.1, never "localhost": that
/// tries IPv6 first and can take seconds to fail.
async fn probe(port: u16, timeout: Duration) -> Option<Vec<String>> {
    let url = format!("http://127.0.0.1:{}/v1/models", port);
    // No proxy, no redirects (local_client). The request timeout covers
    // connecting too, so the client's longer connect_timeout never applies here.
    let resp = local_client()?.get(url).timeout(timeout).send().await.ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let json: serde_json::Value = resp.json().await.ok()?;
    let ids = model_ids(&json);
    (!ids.is_empty()).then_some(ids)
}

/// Ollama and LM Studio running on this computer with a model, found by asking
/// only 127.0.0.1:11434 and 127.0.0.1:1234, both at once, 500 ms each.
#[tauri::command]
pub async fn local_ai_servers() -> Vec<LocalAiServer> {
    let (ollama, lmstudio) = tokio::join!(probe(OLLAMA_PORT, PROBE_TIMEOUT), probe(LMSTUDIO_PORT, PROBE_TIMEOUT));
    [("ollama", ollama), ("lmstudio", lmstudio)]
        .into_iter()
        .filter_map(|(preset, models)| models.map(|models| LocalAiServer { preset, models }))
        .collect()
}

pub(crate) fn model_ids(json: &serde_json::Value) -> Vec<String> {
    let mut ids: Vec<String> = json
        .get("data")
        .and_then(|d| d.as_array())
        .map(|a| a.iter().filter_map(|m| m.get("id").and_then(|i| i.as_str()).map(str::to_string)).collect())
        .unwrap_or_default();
    ids.sort();
    ids.dedup();
    ids
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn endpoint_joins_paths() {
        assert_eq!(endpoint("http://localhost:11434/v1", "chat/completions").unwrap().as_str(), "http://localhost:11434/v1/chat/completions");
        assert_eq!(endpoint("https://api.openai.com/v1/", "/models").unwrap().as_str(), "https://api.openai.com/v1/models");
        assert_eq!(endpoint(" http://127.0.0.1:1234 ", "models").unwrap().as_str(), "http://127.0.0.1:1234/models");
    }

    #[test]
    fn only_http_schemes() {
        assert!(endpoint("", "models").is_err());
        assert!(endpoint("localhost:11434", "models").is_err(), "no scheme");
        assert!(endpoint("file:///etc/passwd", "models").is_err());
        assert!(endpoint("ftp://example.com", "models").is_err());
    }

    #[test]
    fn localhost_is_local() {
        let local = |s: &str| is_local(&Url::parse(s).unwrap());
        assert!(local("http://localhost:11434/v1"));
        assert!(local("http://LOCALHOST:1234"));
        assert!(local("http://127.0.0.1:8080"));
        assert!(local("http://[::1]:8080"));
        assert!(!local("https://api.openai.com/v1"));
        assert!(!local("http://192.168.1.20:11434"), "another machine on the network");
        assert!(!local("http://localhost.example.com"));
    }

    #[test]
    fn failures_read_well() {
        assert!(status_message(StatusCode::UNAUTHORIZED, r#"{"error":{"message":"Incorrect API key"}}"#).starts_with("The API key was refused"));
        assert!(status_message(StatusCode::NOT_FOUND, r#"{"error":"model 'x' not found"}"#).contains("model 'x' not found"));
        assert_eq!(status_message(StatusCode::INTERNAL_SERVER_ERROR, ""), "The server answered 500");
    }

    #[test]
    fn reads_reply_and_models() {
        let reply = serde_json::json!({"choices":[{"message":{"role":"assistant","content":"Hi."}}]});
        assert_eq!(reply_text(&reply).as_deref(), Some("Hi."));
        assert_eq!(reply_text(&serde_json::json!({"choices":[]})), None);
        let models = serde_json::json!({"data":[{"id":"llama3.2"},{"id":"gemma3"},{"id":"gemma3"}]});
        assert_eq!(model_ids(&models), vec!["gemma3", "llama3.2"]);
        assert!(rejects_temperature(StatusCode::BAD_REQUEST, "Unsupported value: 'temperature' does not support 0.2"));
        assert!(!rejects_temperature(StatusCode::BAD_REQUEST, "bad model"));
    }

    /// A server on 127.0.0.1 that answers one request with `status` and `body`.
    fn serve_once(status: &'static str, body: &'static str) -> u16 {
        use std::io::{Read, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        std::thread::spawn(move || {
            let Ok((mut stream, _)) = listener.accept() else { return };
            let mut request = Vec::new();
            let mut buf = [0u8; 1024];
            while !request.windows(4).any(|w| w == b"\r\n\r\n") {
                match stream.read(&mut buf) {
                    Ok(0) | Err(_) => return,
                    Ok(n) => request.extend_from_slice(&buf[..n]),
                }
            }
            let response = format!(
                "HTTP/1.1 {}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                status,
                body.len(),
                body
            );
            let _ = stream.write_all(response.as_bytes());
        });
        port
    }

    #[test]
    fn probe_reads_models_from_a_local_server() {
        let port = serve_once("200 OK", r#"{"data":[{"id":"qwen"}]}"#);
        let models = tauri::async_runtime::block_on(probe(port, PROBE_TIMEOUT));
        assert_eq!(models, Some(vec!["qwen".to_string()]));
    }

    #[test]
    fn probe_gives_up_fast_on_a_closed_port() {
        let port = {
            let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            listener.local_addr().unwrap().port()
        };
        local_client(); // built before the timer starts
        let started = std::time::Instant::now();
        let models = tauri::async_runtime::block_on(probe(port, PROBE_TIMEOUT));
        let elapsed = started.elapsed();
        assert_eq!(models, None);
        assert!(elapsed < Duration::from_millis(700), "took {:?}", elapsed);
    }

    #[test]
    fn loopback_urls() {
        let lo = |s: &str| is_loopback_url(&Url::parse(s).unwrap());
        assert!(lo("http://localhost:11434/v1"));
        assert!(lo("http://LocalHost:1234"));
        assert!(lo("http://127.0.0.1:1234/v1"));
        assert!(lo("http://127.5.6.7"));
        assert!(lo("http://[::1]:8080"));
        assert!(!lo("https://api.openai.com/v1"));
        assert!(!lo("http://192.168.1.20:11434"));
        assert!(!lo("http://localhost.example.com"));
        assert!(!lo("http://128.0.0.1"));
    }

    #[test]
    fn probe_does_not_follow_redirects() {
        use std::sync::atomic::{AtomicBool, Ordering};
        use std::sync::Arc;
        let target = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let target_port = target.local_addr().unwrap().port();
        target.set_nonblocking(true).unwrap();
        let hit = Arc::new(AtomicBool::new(false));
        let hit_seen = hit.clone();
        let watcher = std::thread::spawn(move || {
            let until = std::time::Instant::now() + Duration::from_millis(800);
            while std::time::Instant::now() < until {
                if target.accept().is_ok() {
                    hit_seen.store(true, Ordering::SeqCst);
                    return;
                }
                std::thread::sleep(Duration::from_millis(10));
            }
        });
        let location: &'static str = Box::leak(format!("302 Found\r\nLocation: http://127.0.0.1:{}/v1/models", target_port).into_boxed_str());
        let port = serve_once(location, r#"{"data":[{"id":"qwen"}]}"#);
        assert_eq!(tauri::async_runtime::block_on(probe(port, PROBE_TIMEOUT)), None);
        watcher.join().unwrap();
        assert!(!hit.load(Ordering::SeqCst), "the redirect was followed");
    }

    #[test]
    fn probe_ignores_a_server_without_models() {
        let empty = serve_once("200 OK", r#"{"data":[]}"#);
        assert_eq!(tauri::async_runtime::block_on(probe(empty, PROBE_TIMEOUT)), None);
        let refused = serve_once("404 Not Found", r#"{"data":[{"id":"qwen"}]}"#);
        assert_eq!(tauri::async_runtime::block_on(probe(refused, PROBE_TIMEOUT)), None, "non-2xx");
        let not_json = serve_once("200 OK", "hello");
        assert_eq!(tauri::async_runtime::block_on(probe(not_json, PROBE_TIMEOUT)), None, "not JSON");
    }
}
