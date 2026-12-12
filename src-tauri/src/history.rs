//! Dictation history (Settings → History).
//!
//! Entries live in memory and in `history.json` in the app data dir, pruned by
//! the `historyRetention` setting; "never" keeps them in memory for this session
//! only and deletes the file. The audio of the last few local dictations is
//! kept in memory (never on disk) so they can be transcribed again with another
//! model or language.

use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager};

const FILE: &str = "history.json";
/// Upper bound whatever the retention, so the file stays small.
const MAX_ENTRIES: usize = 1000;
pub(crate) const AUDIO_CLIPS: usize = 5;
pub(crate) const AUDIO_BYTES: usize = 60 * 1024 * 1024;
const PRUNE_EVERY: Duration = Duration::from_secs(60 * 60);

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct HistoryEntry {
    pub id: String,
    /// Epoch milliseconds.
    pub created_at: i64,
    /// What was delivered.
    pub text: String,
    /// The transcript before replacement rules, AI and translation.
    pub raw: String,
    /// After replacement rules, before AI cleanup and translation (= `text` without AI).
    #[serde(default)]
    pub original: String,
    /// The AI cleanup applied ("light" | "rewrite"), if any.
    #[serde(default)]
    pub enhanced: Option<String>,
    pub engine: String,
    #[serde(default)]
    pub model: Option<String>,
    pub language: String,
    #[serde(default)]
    pub translated: bool,
    /// The language it was translated into, if it was.
    #[serde(default)]
    pub target_language: Option<String>,
    /// The app it went to ("Code"), when known.
    #[serde(default)]
    pub app: Option<String>,
    /// That app's id ("code.exe"), for its rule when retrying.
    #[serde(default)]
    pub app_id: Option<String>,
    /// Why AI cleanup, translation or a change didn't happen, when it didn't.
    #[serde(default)]
    pub note: Option<String>,
    /// "transform" for a change to selected text (`original` is the selection,
    /// `raw` the spoken instruction); absent for a dictation.
    #[serde(default)]
    pub kind: Option<String>,
    #[serde(default)]
    pub duration_ms: u64,
    /// Whether its audio is still in memory (computed, never stored).
    #[serde(default, skip_deserializing)]
    pub has_audio: bool,
}

/// What the overlay reports after delivering a dictation.
#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NewEntry {
    #[serde(default)]
    pub target_language: Option<String>,
    #[serde(default)]
    pub app: Option<String>,
    #[serde(default)]
    pub app_id: Option<String>,
    #[serde(default)]
    pub note: Option<String>,
    #[serde(default)]
    pub kind: Option<String>,
    pub text: String,
    pub raw: String,
    #[serde(default)]
    pub original: String,
    #[serde(default)]
    pub enhanced: Option<String>,
    pub engine: String,
    #[serde(default)]
    pub model: Option<String>,
    pub language: String,
    #[serde(default)]
    pub translated: bool,
    #[serde(default)]
    pub duration_ms: u64,
}

/// The result of History → Retry, written over the entry.
#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct EntryUpdate {
    #[serde(default)]
    pub target_language: Option<String>,
    #[serde(default)]
    pub note: Option<String>,
    pub text: String,
    pub raw: String,
    #[serde(default)]
    pub original: String,
    #[serde(default)]
    pub enhanced: Option<String>,
    #[serde(default)]
    pub model: Option<String>,
    pub language: String,
    #[serde(default)]
    pub translated: bool,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
pub enum Retention {
    #[serde(rename = "never")]
    Never,
    #[serde(rename = "24h")]
    Hours24,
    #[serde(rename = "7d")]
    Days7,
    #[serde(rename = "30d")]
    Days30,
    #[serde(rename = "forever")]
    Forever,
}

impl Retention {
    pub fn parse(s: &str) -> Option<Self> {
        serde_json::from_value(serde_json::Value::String(s.to_string())).ok()
    }

    fn max_age_ms(self) -> Option<i64> {
        const HOUR: i64 = 60 * 60 * 1000;
        match self {
            Retention::Never | Retention::Forever => None,
            Retention::Hours24 => Some(24 * HOUR),
            Retention::Days7 => Some(7 * 24 * HOUR),
            Retention::Days30 => Some(30 * 24 * HOUR),
        }
    }
}

impl Default for Retention {
    fn default() -> Self {
        Retention::Days7
    }
}

/// Entries the retention keeps (all of them in memory for "never": that one
/// only keeps them off the disk), newest `MAX_ENTRIES` at most.
pub(crate) fn prune(mut entries: Vec<HistoryEntry>, retention: Retention, now_ms: i64) -> Vec<HistoryEntry> {
    if let Some(max_age) = retention.max_age_ms() {
        entries.retain(|e| now_ms - e.created_at <= max_age);
    }
    if entries.len() > MAX_ENTRIES {
        entries.drain(..entries.len() - MAX_ENTRIES);
    }
    entries
}

// ---- Audio cache ----

/// 16 kHz mono audio of recent local dictations, in memory only. The newest
/// transcription waits in `pending` until the overlay adds it to history, so a
/// cancelled or empty dictation never pushes out the audio of a kept one.
#[derive(Default)]
pub(crate) struct AudioCache {
    clips: VecDeque<(String, Arc<Vec<f32>>)>,
    pending: Option<(String, Arc<Vec<f32>>)>,
}

impl AudioCache {
    fn bytes(&self) -> usize {
        self.clips.iter().map(|(_, s)| s.len() * std::mem::size_of::<f32>()).sum()
    }

    pub fn stage(&mut self, id: String, samples: Vec<f32>) {
        self.pending = Some((id, Arc::new(samples)));
    }

    /// Keep the staged clip under `id` if it is the one staged.
    pub fn promote(&mut self, id: &str) -> bool {
        match self.pending.take() {
            Some((pid, samples)) if pid == id => {
                self.insert(pid, samples);
                true
            }
            other => {
                self.pending = other;
                false
            }
        }
    }

    pub fn insert(&mut self, id: String, samples: Arc<Vec<f32>>) {
        self.clips.retain(|(cid, _)| *cid != id);
        self.clips.push_back((id, samples));
        while self.clips.len() > AUDIO_CLIPS || (self.bytes() > AUDIO_BYTES && !self.clips.is_empty()) {
            self.clips.pop_front();
        }
    }

    pub fn get(&self, id: &str) -> Option<Arc<Vec<f32>>> {
        self.clips.iter().find(|(cid, _)| cid == id).map(|(_, s)| s.clone())
    }

    pub fn remove(&mut self, id: &str) {
        self.clips.retain(|(cid, _)| cid != id);
    }

    pub fn clear(&mut self) {
        self.clips.clear();
        self.pending = None;
    }
}

// ---- Store ----

pub(crate) struct HistoryStore {
    /// Where history.json lives; None keeps everything in memory (no app dir).
    dir: Option<PathBuf>,
    retention: Retention,
    /// Oldest first.
    entries: Vec<HistoryEntry>,
    pub audio: AudioCache,
}

fn now_ms() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

static NEXT_ID: AtomicU64 = AtomicU64::new(0);

/// A fresh id, unique for this run and unlikely to repeat across runs.
pub(crate) fn new_id() -> String {
    format!("{:x}-{:x}", now_ms(), NEXT_ID.fetch_add(1, Ordering::Relaxed))
}

impl HistoryStore {
    pub fn open(dir: Option<PathBuf>, retention: Retention, now: i64) -> Self {
        let saved = match (&dir, retention) {
            (Some(d), r) if r != Retention::Never => read_file(d),
            _ => Vec::new(),
        };
        let count = saved.len();
        let entries = prune(saved, retention, now);
        let store = HistoryStore { dir, retention, entries, audio: AudioCache::default() };
        // Rewrite only when something expired (or to delete the file for "never")
        if retention == Retention::Never || store.entries.len() != count {
            store.persist();
        }
        store
    }

    fn path(&self) -> Option<PathBuf> {
        self.dir.as_ref().map(|d| d.join(FILE))
    }

    /// Write the entries (or, for "never", make sure there is no file).
    fn persist(&self) {
        let Some(path) = self.path() else { return };
        if self.retention == Retention::Never {
            // Nothing of the history on disk: the file, a half-written one, a set-aside one
            for p in [path.clone(), path.with_extension("json.tmp"), path.with_extension("corrupt.json")] {
                if p.exists() {
                    if let Err(e) = std::fs::remove_file(&p) {
                        eprintln!("[history] Couldn't delete {}: {}", p.display(), e);
                    }
                }
            }
            return;
        }
        if let Err(e) = write_atomic(&path, &self.entries) {
            eprintln!("[history] Couldn't save history: {}", e);
        }
    }

    fn with_audio(&self, mut e: HistoryEntry) -> HistoryEntry {
        e.has_audio = self.audio.get(&e.id).is_some();
        e
    }

    /// Newest first.
    pub fn list(&self) -> Vec<HistoryEntry> {
        self.entries.iter().rev().cloned().map(|e| self.with_audio(e)).collect()
    }

    pub fn last(&self) -> Option<HistoryEntry> {
        self.entries.last().cloned().map(|e| self.with_audio(e))
    }

    /// Add a delivered dictation. Its audio, if staged under `audio_id`, is kept for retry.
    pub fn add(&mut self, new: NewEntry, audio_id: Option<String>, now: i64) -> HistoryEntry {
        let id = match audio_id {
            Some(aid) if self.audio.promote(&aid) => aid,
            _ => new_id(),
        };
        let entry = HistoryEntry {
            id,
            created_at: now,
            original: original_or(new.original, &new.text),
            enhanced: new.enhanced,
            text: new.text,
            raw: new.raw,
            engine: new.engine,
            model: new.model,
            language: new.language,
            translated: new.translated,
            target_language: new.target_language,
            app: new.app,
            app_id: new.app_id,
            note: new.note,
            kind: new.kind,
            duration_ms: new.duration_ms,
            has_audio: false,
        };
        self.entries.push(entry.clone());
        self.entries = prune(std::mem::take(&mut self.entries), self.retention, now);
        self.persist();
        self.with_audio(entry)
    }

    pub fn update(&mut self, id: &str, u: EntryUpdate) -> Option<HistoryEntry> {
        let e = self.entries.iter_mut().find(|e| e.id == id)?;
        e.original = original_or(u.original, &u.text);
        e.enhanced = u.enhanced;
        e.text = u.text;
        e.raw = u.raw;
        e.model = u.model;
        e.language = u.language;
        e.translated = u.translated;
        e.target_language = u.target_language;
        e.note = u.note;
        let updated = e.clone();
        self.persist();
        Some(self.with_audio(updated))
    }

    pub fn delete(&mut self, id: &str) {
        self.entries.retain(|e| e.id != id);
        self.audio.remove(id);
        self.persist();
    }

    pub fn clear(&mut self) {
        self.entries.clear();
        self.audio.clear();
        self.persist();
    }

    pub fn set_retention(&mut self, retention: Retention, now: i64) {
        self.retention = retention;
        self.prune_now(now);
    }

    /// Drop expired entries; true if any were dropped.
    pub fn prune_now(&mut self, now: i64) -> bool {
        let before = self.entries.len();
        self.entries = prune(std::mem::take(&mut self.entries), self.retention, now);
        let ids: Vec<String> = self.entries.iter().map(|e| e.id.clone()).collect();
        self.audio.clips.retain(|(id, _)| ids.contains(id));
        self.persist();
        self.entries.len() != before
    }
}

/// `original`, or `text` when there was none (no AI, or an older caller).
fn original_or(original: String, text: &str) -> String {
    if original.is_empty() {
        text.to_string()
    } else {
        original
    }
}

/// The saved entries; a missing or unreadable file is an empty history.
fn read_file(dir: &Path) -> Vec<HistoryEntry> {
    let path = dir.join(FILE);
    let Ok(text) = std::fs::read_to_string(&path) else { return Vec::new() };
    match serde_json::from_str::<Vec<HistoryEntry>>(&text) {
        // Entries from before AI cleanup: what was delivered is the original,
        // unless it was translated (then the transcript is the closest)
        Ok(entries) => entries
            .into_iter()
            .map(|mut e| {
                let fallback = if e.translated { e.raw.clone() } else { e.text.clone() };
                e.original = original_or(std::mem::take(&mut e.original), &fallback);
                e
            })
            .collect(),
        Err(e) => {
            // Set it aside rather than overwrite it with the next dictation
            let aside = path.with_extension("corrupt.json");
            eprintln!("[history] {} is unreadable ({}), moved to {} and starting empty", path.display(), e, aside.display());
            let _ = std::fs::rename(&path, &aside);
            Vec::new()
        }
    }
}

/// Write to a temporary file and rename it over the old one, so a crash never
/// leaves half a file.
fn write_atomic(path: &Path, entries: &[HistoryEntry]) -> Result<(), String> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let tmp = path.with_extension("json.tmp");
    let json = serde_json::to_vec(entries).map_err(|e| e.to_string())?;
    std::fs::write(&tmp, json).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, path).map_err(|e| e.to_string())
}

// ---- Runtime ----

static STORE: Mutex<Option<HistoryStore>> = Mutex::new(None);

/// Run `f` on the store, opening an in-memory one if `init` never ran.
pub(crate) fn with_store<R>(f: impl FnOnce(&mut HistoryStore) -> R) -> R {
    let mut guard = STORE.lock().unwrap_or_else(|p| p.into_inner());
    let store = guard.get_or_insert_with(|| HistoryStore::open(None, Retention::default(), now_ms()));
    f(store)
}

pub(crate) fn notify(app: &AppHandle) {
    let _ = app.emit("history-changed", ());
}

/// Keep a transcription's audio until the overlay adds it to history.
pub(crate) fn stage_audio(samples: Vec<f32>) -> String {
    let id = new_id();
    with_store(|s| s.audio.stage(id.clone(), samples));
    id
}

pub(crate) fn add(app: &AppHandle, new: NewEntry, audio_id: Option<String>) -> HistoryEntry {
    let entry = with_store(|s| s.add(new, audio_id, now_ms()));
    notify(app);
    entry
}

pub(crate) fn set_retention(app: &AppHandle, retention: Retention) {
    with_store(|s| s.set_retention(retention, now_ms()));
    notify(app);
}

pub fn init(app: &AppHandle, settings: &serde_json::Value) {
    let retention = settings
        .get("historyRetention")
        .and_then(|v| v.as_str())
        .and_then(Retention::parse)
        .unwrap_or_default();
    let dir = app.path().app_data_dir().ok();
    let store = HistoryStore::open(dir, retention, now_ms());
    *STORE.lock().unwrap_or_else(|p| p.into_inner()) = Some(store);

    let app = app.clone();
    let _ = std::thread::Builder::new().name("voki-history".into()).spawn(move || loop {
        std::thread::sleep(PRUNE_EVERY);
        if with_store(|s| s.prune_now(now_ms())) {
            notify(&app);
        }
    });
}

/// Hebrew and English in one text, in both orders, with numbers, punctuation,
/// parentheses, symbols, a URL, emoji and a line break: what must come through
/// history and the clipboard character for character.
#[cfg(test)]
pub(crate) const MIXED_DIRECTION_SAMPLES: &[&str] = &[
    "שלום, I'm using Voki 2.0 (beta) היום.",
    "Meeting at 10:30 עם דנה (בחדר 3) - 50% done!",
    "המחיר הוא $1,234.50 (כולל מע\"מ) => ok 👍",
    "ראה https://example.com/page?q=1&x=2 ואז [סוגריים] {ועוד}",
    "שורה ראשונה\nSecond line 123\n- נקודה 1.",
    "Start in English, ממשיכים בעברית, and back: 3.14 / -7 / 1e5 #tag @name",
];

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mixed_direction_roundtrip() {
        let dir = TempDir::new("bidi");
        let mut store = HistoryStore::open(Some(dir.0.clone()), Retention::Days7, DAY);
        for text in MIXED_DIRECTION_SAMPLES {
            store.add(new_entry(text), None, DAY);
        }
        let reopened = HistoryStore::open(Some(dir.0.clone()), Retention::Days7, DAY);
        let texts: Vec<String> = reopened.list().into_iter().rev().map(|e| e.text).collect();
        assert_eq!(texts, MIXED_DIRECTION_SAMPLES.iter().map(|s| s.to_string()).collect::<Vec<_>>());
        // No direction marks or embeddings were added anywhere
        let bidi_controls = ['\u{200E}', '\u{200F}', '\u{202A}', '\u{202B}', '\u{202C}', '\u{202D}', '\u{202E}', '\u{2066}', '\u{2067}', '\u{2068}', '\u{2069}'];
        assert!(texts.iter().all(|t| !t.chars().any(|c| bidi_controls.contains(&c))));
    }

    const HOUR: i64 = 60 * 60 * 1000;
    const DAY: i64 = 24 * HOUR;

    fn entry(id: &str, created_at: i64) -> HistoryEntry {
        HistoryEntry {
            id: id.into(),
            created_at,
            text: format!("text {id}"),
            raw: format!("raw {id}"),
            original: format!("text {id}"),
            enhanced: None,
            engine: "local".into(),
            model: Some("small".into()),
            language: "en".into(),
            translated: false,
            target_language: None,
            app: None,
            app_id: None,
            note: None,
            kind: None,
            duration_ms: 1200,
            has_audio: false,
        }
    }

    fn new_entry(text: &str) -> NewEntry {
        NewEntry {
            target_language: None,
            app: None,
            app_id: None,
            note: None,
            kind: None,
            text: text.into(),
            raw: text.into(),
            original: String::new(),
            enhanced: None,
            engine: "local".into(),
            model: Some("small".into()),
            language: "en".into(),
            translated: false,
            duration_ms: 1000,
        }
    }

    /// A fresh directory under the system temp dir, removed on drop.
    struct TempDir(PathBuf);
    impl TempDir {
        fn new(name: &str) -> Self {
            let dir = std::env::temp_dir().join(format!("voki-history-test-{}-{}", name, new_id()));
            std::fs::create_dir_all(&dir).unwrap();
            TempDir(dir)
        }
    }
    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn prune_drops_entries_older_than_retention() {
        let now = 100 * DAY;
        let entries = vec![entry("old", now - 8 * DAY), entry("week", now - 6 * DAY), entry("new", now - HOUR)];
        let kept: Vec<String> = prune(entries.clone(), Retention::Days7, now).into_iter().map(|e| e.id).collect();
        assert_eq!(kept, ["week", "new"]);
        let kept: Vec<String> = prune(entries, Retention::Hours24, now).into_iter().map(|e| e.id).collect();
        assert_eq!(kept, ["new"]);
    }

    #[test]
    fn forever_keeps_everything() {
        let now = 1000 * DAY;
        let entries = vec![entry("ancient", 0), entry("new", now)];
        assert_eq!(prune(entries, Retention::Forever, now).len(), 2);
        // ...up to the cap
        let many: Vec<_> = (0..MAX_ENTRIES + 5).map(|i| entry(&i.to_string(), i as i64)).collect();
        let kept = prune(many, Retention::Forever, now);
        assert_eq!(kept.len(), MAX_ENTRIES);
        assert_eq!(kept[0].id, "5");
    }

    #[test]
    fn never_keep_writes_nothing() {
        let dir = TempDir::new("never");
        let mut store = HistoryStore::open(Some(dir.0.clone()), Retention::Days7, DAY);
        store.add(new_entry("saved"), None, DAY);
        let file = dir.0.join(FILE);
        assert!(file.exists());

        std::fs::write(dir.0.join("history.corrupt.json"), b"old").unwrap();
        store.set_retention(Retention::Never, DAY);
        assert!(!file.exists(), "switching to never deletes the file");
        assert!(!dir.0.join("history.corrupt.json").exists(), "and any set-aside copy");
        store.add(new_entry("memory only"), None, DAY);
        assert!(!file.exists(), "and never writes it again");
        // This session still has them, for paste-last
        assert_eq!(store.last().unwrap().text, "memory only");
        assert_eq!(store.list().len(), 2);

        // A restart with "never" finds nothing, and leaves nothing
        let reopened = HistoryStore::open(Some(dir.0.clone()), Retention::Never, DAY);
        assert!(reopened.list().is_empty());
        assert!(!file.exists());
    }

    #[test]
    fn audio_cache_keeps_last_five() {
        let mut cache = AudioCache::default();
        for i in 0..7 {
            cache.insert(i.to_string(), Arc::new(vec![0.0; 16]));
        }
        assert!(cache.get("0").is_none());
        assert!(cache.get("1").is_none());
        for i in 2..7 {
            assert!(cache.get(&i.to_string()).is_some());
        }
    }

    #[test]
    fn audio_cache_respects_byte_cap() {
        let mut cache = AudioCache::default();
        let clip = AUDIO_BYTES / std::mem::size_of::<f32>() / 2 + 1; // just over half the cap
        cache.insert("a".into(), Arc::new(vec![0.0; clip]));
        cache.insert("b".into(), Arc::new(vec![0.0; clip]));
        assert!(cache.get("a").is_none(), "two clips over the cap: the older goes");
        assert!(cache.get("b").is_some());
        // A single clip over the cap isn't kept at all
        cache.insert("huge".into(), Arc::new(vec![0.0; AUDIO_BYTES / 4 + 1]));
        assert!(cache.get("huge").is_none());
    }

    #[test]
    fn staged_audio_is_kept_only_when_added() {
        let mut store = HistoryStore::open(None, Retention::Days7, DAY);
        store.audio.stage("cancelled".into(), vec![0.0; 16]);
        store.audio.stage("kept".into(), vec![0.0; 16]);
        let e = store.add(new_entry("hi"), Some("kept".into()), DAY);
        assert_eq!(e.id, "kept");
        assert!(e.has_audio);
        assert!(store.audio.get("cancelled").is_none());
        // An id that isn't staged (cloud, or replaced) gets no audio
        let e = store.add(new_entry("cloud"), Some("cancelled".into()), DAY);
        assert!(!e.has_audio);
        assert_ne!(e.id, "cancelled");
    }

    #[test]
    fn retry_unavailable_after_eviction() {
        let mut store = HistoryStore::open(None, Retention::Days7, DAY);
        let mut ids = Vec::new();
        for i in 0..6 {
            let aid = format!("clip{i}");
            store.audio.stage(aid.clone(), vec![0.0; 16]);
            ids.push(store.add(new_entry(&format!("d{i}")), Some(aid), DAY).id);
        }
        let list = store.list();
        assert_eq!(list.len(), 6);
        assert!(list[0].has_audio, "newest can be retried");
        assert!(!list[5].has_audio, "the 6th oldest can't");
        assert!(store.audio.get(&ids[0]).is_none());

        // After a restart nothing has audio
        let dir = TempDir::new("restart");
        let mut store = HistoryStore::open(Some(dir.0.clone()), Retention::Days7, DAY);
        store.audio.stage("x".into(), vec![0.0; 16]);
        assert!(store.add(new_entry("x"), Some("x".into()), DAY).has_audio);
        let reopened = HistoryStore::open(Some(dir.0.clone()), Retention::Days7, DAY);
        assert!(!reopened.list()[0].has_audio);
    }

    #[test]
    fn original_defaults_to_text() {
        // A history.json written before AI cleanup existed
        let dir = TempDir::new("legacy");
        std::fs::write(
            dir.0.join(FILE),
            r#"[{"id":"a","createdAt":1,"text":"by the way","raw":"btw","engine":"local","language":"en"},
                {"id":"b","createdAt":2,"text":"Bonjour","raw":"hello","engine":"local","language":"en","translated":true}]"#,
        )
        .unwrap();
        let store = HistoryStore::open(Some(dir.0.clone()), Retention::Forever, DAY);
        let list = store.list();
        assert_eq!(list[1].original, "by the way");
        assert_eq!(list[1].enhanced, None);
        assert_eq!(list[0].original, "hello", "translated: the transcript, not the translation");
    }

    #[test]
    fn history_file_roundtrip() {
        let dir = TempDir::new("roundtrip");
        let mut store = HistoryStore::open(Some(dir.0.clone()), Retention::Days30, DAY);
        let a = store.add(new_entry("שלום עולם"), None, DAY);
        store.add(new_entry("second"), None, DAY + 1);
        store.update(
            &a.id,
            EntryUpdate {
                target_language: None,
                note: None,
                text: "Retried.".into(),
                raw: "retried raw".into(),
                original: "retried".into(),
                enhanced: Some("light".into()),
                model: Some("medium".into()),
                language: "he".into(),
                translated: false,
            },
        );
        let reopened = HistoryStore::open(Some(dir.0.clone()), Retention::Days30, DAY + 2);
        let list = reopened.list();
        assert_eq!(list.len(), 2);
        assert_eq!(list[0].text, "second");
        assert_eq!(list[1].text, "Retried.");
        assert_eq!(list[1].original, "retried");
        assert_eq!(list[1].enhanced.as_deref(), Some("light"));
        assert_eq!(list[1].model.as_deref(), Some("medium"));
        assert_eq!(list[0].original, "second", "no AI: the original is the text");
        assert!(!dir.0.join("history.json.tmp").exists());

        store.delete(&a.id);
        store.clear();
        assert!(HistoryStore::open(Some(dir.0.clone()), Retention::Days30, DAY).list().is_empty());
    }

    #[test]
    fn corrupt_history_file_starts_empty() {
        let dir = TempDir::new("corrupt");
        std::fs::write(dir.0.join(FILE), b"{ not json").unwrap();
        let mut store = HistoryStore::open(Some(dir.0.clone()), Retention::Days7, DAY);
        assert!(store.list().is_empty());
        assert!(dir.0.join("history.corrupt.json").exists(), "the unreadable file is kept aside");
        store.add(new_entry("fresh"), None, DAY);
        assert_eq!(HistoryStore::open(Some(dir.0.clone()), Retention::Days7, DAY).list().len(), 1);
    }

    #[test]
    fn retention_parses_setting_values() {
        assert_eq!(Retention::parse("never"), Some(Retention::Never));
        assert_eq!(Retention::parse("24h"), Some(Retention::Hours24));
        assert_eq!(Retention::parse("7d"), Some(Retention::Days7));
        assert_eq!(Retention::parse("30d"), Some(Retention::Days30));
        assert_eq!(Retention::parse("forever"), Some(Retention::Forever));
        assert_eq!(Retention::parse("bogus"), None);
    }
}
