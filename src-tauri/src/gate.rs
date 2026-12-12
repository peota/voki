//! The version gate: reads `minVersion` from the release manifest and blocks
//! versions older than it. Finding, downloading and installing updates is the
//! updater plugin's job (src/hooks/useUpdater.ts).
use serde::Serialize;
use tauri::AppHandle;

#[derive(Serialize)]
pub struct GateResult {
    pub blocked: bool,
    pub min_version: String,
    pub current_version: String,
}

/// Compare two semver-like version strings. Returns true if `current >= min`.
fn version_gte(current: &str, min: &str) -> bool {
    let parse = |v: &str| -> Vec<u64> {
        v.split('.').filter_map(|s| s.parse().ok()).collect()
    };
    let c = parse(current);
    let m = parse(min);
    for i in 0..c.len().max(m.len()) {
        let cv = c.get(i).copied().unwrap_or(0);
        let mv = m.get(i).copied().unwrap_or(0);
        if cv != mv {
            return cv > mv;
        }
    }
    true // equal
}

/// Read updater endpoint URL from tauri.conf.json plugin config.
fn get_endpoint(app: &AppHandle) -> Result<String, String> {
    let config = app.config();
    let plugins = &config.plugins.0;
    let updater = plugins.get("updater").ok_or("No updater plugin config")?;

    updater
        .get("endpoints")
        .and_then(|e| e.as_array())
        .and_then(|a| a.first())
        .and_then(|u| u.as_str())
        .map(|s| s.to_string())
        .ok_or_else(|| "No endpoint URL".to_string())
}

/// Fetch latest.json from the public releases repo.
async fn fetch_manifest(app: &AppHandle) -> Result<serde_json::Value, String> {
    let url = get_endpoint(app)?;
    let resp = reqwest::get(&url).await.map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err(format!("Fetch failed: HTTP {}", resp.status()));
    }
    let body = resp.text().await.map_err(|e| e.to_string())?;
    serde_json::from_str(&body).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn check_version_gate(app: AppHandle) -> Result<GateResult, String> {
    let current_version = app
        .config()
        .version
        .clone()
        .unwrap_or_else(|| "0.0.0".to_string());

    let manifest = fetch_manifest(&app).await?;

    let min_version = manifest
        .get("minVersion")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("0.0.0")
        .to_string();

    let blocked = !version_gte(&current_version, &min_version);

    Ok(GateResult {
        blocked,
        min_version,
        current_version,
    })
}
