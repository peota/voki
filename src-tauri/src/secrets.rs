//! API keys (Deepgram, the AI provider) in the operating system's credential
//! store instead of settings.json. Windows: Credential Manager. macOS keeps
//! them in the settings file for now: an unsigned app's Keychain entry would
//! ask for the password after every update.

use std::collections::HashMap;
use std::sync::Mutex;

/// The keys Voki stores: "deepgram" and "ai".
const NAMES: &[&str] = &["deepgram", "ai"];

/// Read once, then served from memory (both windows read keys on every load).
static CACHE: Mutex<Option<HashMap<String, String>>> = Mutex::new(None);

fn check_name(name: &str) -> Result<(), String> {
    if NAMES.contains(&name) {
        Ok(())
    } else {
        Err(format!("Unknown key: {name}"))
    }
}

#[cfg(windows)]
mod store {
    const SERVICE: &str = "com.sahar.voki";

    fn entry(name: &str) -> Result<keyring::Entry, String> {
        keyring::Entry::new(SERVICE, name).map_err(|e| e.to_string())
    }

    pub fn get(name: &str) -> Result<Option<String>, String> {
        match entry(name)?.get_password() {
            Ok(v) => Ok(Some(v)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(e) => Err(e.to_string()),
        }
    }

    pub fn set(name: &str, value: &str) -> Result<(), String> {
        let entry = entry(name)?;
        if value.is_empty() {
            match entry.delete_credential() {
                Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
                Err(e) => Err(e.to_string()),
            }
        } else {
            entry.set_password(value).map_err(|e| e.to_string())
        }
    }
}

#[cfg(not(windows))]
mod store {
    pub fn get(_name: &str) -> Result<Option<String>, String> {
        Err("No credential store on this platform".into())
    }
    pub fn set(_name: &str, _value: &str) -> Result<(), String> {
        Err("No credential store on this platform".into())
    }
}

/// Whether keys live in the credential store on this platform.
pub fn supported() -> bool {
    cfg!(windows)
}

/// Every stored key ("" for none). Errors only if the store can't be read.
pub fn get_all() -> Result<HashMap<String, String>, String> {
    let mut cache = CACHE.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(c) = cache.as_ref() {
        return Ok(c.clone());
    }
    let mut all = HashMap::new();
    for name in NAMES {
        all.insert(name.to_string(), store::get(name)?.unwrap_or_default());
    }
    *cache = Some(all.clone());
    Ok(all)
}

/// Store a key; "" removes it.
pub fn set(name: &str, value: &str) -> Result<(), String> {
    check_name(name)?;
    let value = value.trim();
    store::set(name, value)?;
    let mut cache = CACHE.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(c) = cache.as_mut() {
        c.insert(name.to_string(), value.to_string());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_known_names() {
        assert!(check_name("deepgram").is_ok());
        assert!(check_name("ai").is_ok());
        assert!(check_name("openai").is_err());
    }

    /// The real Credential Manager, under a name Voki never uses:
    /// `cargo test --lib secrets -- --ignored`
    #[cfg(windows)]
    #[test]
    #[ignore]
    fn credential_manager_round_trip() {
        store::set("test-round-trip", "sk-test").unwrap();
        assert_eq!(store::get("test-round-trip").unwrap().as_deref(), Some("sk-test"));
        store::set("test-round-trip", "").unwrap();
        assert_eq!(store::get("test-round-trip").unwrap(), None);
        store::set("test-round-trip", "").unwrap();
    }
}
