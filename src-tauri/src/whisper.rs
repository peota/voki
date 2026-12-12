use std::path::PathBuf;
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};
use serde::Serialize;
use tauri::{AppHandle, Emitter};

macro_rules! whisper_cpp_url {
    ($file:literal) => {
        concat!("https://huggingface.co/ggerganov/whisper.cpp/resolve/main/", $file)
    };
}

struct ModelDef {
    id: &'static str,
    /// Local filename under the models dir.
    filename: &'static str,
    /// Full download URL.
    url: &'static str,
    name: &'static str,
    size_label: &'static str,
    /// Short hint shown next to the model, e.g. which language it is tuned for.
    note: Option<&'static str>,
    /// SHA-256 of the file (Hugging Face's LFS oid), checked as it downloads.
    sha256: &'static str,
}

const MODELS: &[ModelDef] = &[
    ModelDef {
        id: "base", filename: "ggml-base.bin",
        url: whisper_cpp_url!("ggml-base.bin"),
        name: "Base", size_label: "~142 MB", note: None, sha256: "60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe",
    },
    ModelDef {
        id: "small", filename: "ggml-small.bin",
        url: whisper_cpp_url!("ggml-small.bin"),
        name: "Small", size_label: "~466 MB", note: None, sha256: "1be3a9b2063867b937e64e2ec7483364a79917e157fa98c5d94b5c1fffea987b",
    },
    // Multilingual large-v3-turbo, 5-bit quantized: better than Medium for most
    // languages at about a third of its size
    ModelDef {
        id: "large-v3-turbo", filename: "ggml-large-v3-turbo-q5_0.bin",
        url: whisper_cpp_url!("ggml-large-v3-turbo-q5_0.bin"),
        name: "Large v3 Turbo", size_label: "~574 MB", note: Some("Best all-round multilingual"), sha256: "394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2",
    },
    ModelDef {
        id: "medium", filename: "ggml-medium.bin",
        url: whisper_cpp_url!("ggml-medium.bin"),
        name: "Medium", size_label: "~1.5 GB", note: None, sha256: "6c14d5adee5f86394037b4e4e8b59f1673b6cee10e3cf0b11bbdbee79c156208",
    },
    // ivrit.ai fine-tune of large-v3-turbo (Apache-2.0). Much better Hebrew WER than
    // stock Whisper; heavy on CPU since it keeps the full large-v3 encoder.
    ModelDef {
        id: "ivrit-turbo", filename: "ivrit-ggml-large-v3-turbo.bin",
        url: "https://huggingface.co/ivrit-ai/whisper-large-v3-turbo-ggml/resolve/main/ggml-model.bin",
        name: "Hebrew Turbo", size_label: "~1.6 GB", note: Some("Best for Hebrew · ivrit.ai"), sha256: "c8090411113357097bfafc2b8e228ec1639fa7f5fe4ecb5d054ac0ccef8641b1",
    },
];

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn find_model(model_id: &str) -> Result<&'static ModelDef, String> {
    MODELS.iter().find(|m| m.id == model_id)
        .ok_or_else(|| format!("Unknown model: {}", model_id))
}

#[derive(Serialize, Clone)]
pub struct WhisperModelInfo {
    pub id: String,
    pub name: String,
    pub size_label: String,
    pub note: Option<String>,
    pub downloaded: bool,
}

#[derive(Serialize, Clone)]
struct DownloadProgress<'a> {
    id: &'a str,
    downloaded: u64,
    total: u64,
}

fn get_model_dir() -> PathBuf {
    let data_dir = dirs::data_local_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join("com.sahar.voki")
        .join("models");
    std::fs::create_dir_all(&data_dir).ok();
    data_dir
}

fn get_model_path(model_id: &str) -> Result<PathBuf, String> {
    let model = find_model(model_id)?;
    Ok(get_model_dir().join(model.filename))
}

pub fn is_model_downloaded(model_id: &str) -> bool {
    get_model_path(model_id).map(|p| p.exists()).unwrap_or(false)
}

pub fn list_available_models() -> Vec<WhisperModelInfo> {
    MODELS.iter().map(|m| WhisperModelInfo {
        id: m.id.to_string(),
        name: m.name.to_string(),
        size_label: m.size_label.to_string(),
        note: m.note.map(str::to_string),
        downloaded: get_model_dir().join(m.filename).exists(),
    }).collect()
}

pub fn delete_model(model_id: &str) -> Result<(), String> {
    let model = find_model(model_id)?;
    let path = get_model_dir().join(model.filename);
    if path.exists() {
        std::fs::remove_file(&path).map_err(|e| format!("Failed to delete model: {}", e))?;
    }
    Ok(())
}

pub fn download_model(app: &AppHandle, model_id: &str) -> Result<(), String> {
    use std::io::{Read, Write};

    let model = find_model(model_id)?;
    let path = get_model_dir().join(model.filename);
    if path.exists() {
        return Ok(());
    }
    // Stream into a .part file and rename at the end, so an interrupted download
    // never leaves a truncated model that looks "ready".
    let part_path = path.with_extension("part");

    let _ = app.emit("whisper-download-start", model_id);

    // The blocking client's default 30s timeout would abort multi-GB downloads.
    let client = reqwest::blocking::Client::builder()
        .connect_timeout(std::time::Duration::from_secs(30))
        .timeout(None)
        .build()
        .map_err(|e| format!("Failed to create HTTP client: {}", e))?;

    let mut response = client.get(model.url).send()
        .map_err(|e| format!("Failed to download model: {}", e))?;

    if !response.status().is_success() {
        return Err(format!("Download failed with status: {}", response.status()));
    }

    let total = response.content_length().unwrap_or(0);
    let result = (|| -> Result<(), String> {
        let mut file = std::fs::File::create(&part_path)
            .map_err(|e| format!("Failed to create model file: {}", e))?;
        let mut buf = vec![0u8; 1 << 20];
        let mut hasher = <sha2::Sha256 as sha2::Digest>::new();
        let mut downloaded: u64 = 0;
        let mut last_emit = std::time::Instant::now();
        loop {
            let n = response.read(&mut buf).map_err(|e| format!("Download interrupted: {}", e))?;
            if n == 0 {
                break;
            }
            file.write_all(&buf[..n]).map_err(|e| format!("Failed to save model: {}", e))?;
            sha2::Digest::update(&mut hasher, &buf[..n]);
            downloaded += n as u64;
            if last_emit.elapsed() >= std::time::Duration::from_millis(250) {
                last_emit = std::time::Instant::now();
                let _ = app.emit("whisper-download-progress", DownloadProgress { id: model_id, downloaded, total });
            }
        }
        file.flush().map_err(|e| format!("Failed to save model: {}", e))?;
        if total > 0 && downloaded != total {
            return Err(format!("Download incomplete ({} of {} bytes)", downloaded, total));
        }
        let digest = hex(&sha2::Digest::finalize(hasher)[..]);
        if !digest.eq_ignore_ascii_case(model.sha256) {
            return Err("The download was damaged. Try again.".into());
        }
        let _ = app.emit("whisper-download-progress", DownloadProgress { id: model_id, downloaded, total });
        Ok(())
    })();

    if let Err(e) = result {
        let _ = std::fs::remove_file(&part_path);
        return Err(e);
    }
    std::fs::rename(&part_path, &path).map_err(|e| format!("Failed to save model: {}", e))?;

    let _ = app.emit("whisper-download-complete", model_id);
    Ok(())
}

// Models in memory (`models.rs`): loaded on demand, reused, bounded by count and RAM.
static POOL: crate::models::Pool<whisper_rs::WhisperContext> = crate::models::Pool::new();
/// One inference at a time: the GPU (or CPU threads) never runs two at once,
/// and a warm-up never competes with a dictation.
static INFERENCE: Mutex<()> = Mutex::new(());

// ---- Live preview (opt-in `livePreview`) ----

/// The setting: preview the words in the overlay while recording (local engine).
static LIVE_PREVIEW: AtomicBool = AtomicBool::new(false);
/// The dictation being previewed; 0 = none. Changing it aborts a running preview.
static PREVIEW_GEN: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
const PREVIEW_EVERY: std::time::Duration = std::time::Duration::from_millis(1500);
/// Only the end of a long dictation is previewed, so each step stays short.
const PREVIEW_MAX_SECS: f32 = 20.0;

pub fn set_live_preview(on: bool) {
    LIVE_PREVIEW.store(on, Ordering::SeqCst);
}

/// End any preview now (recording stopped or cancelled): its inference aborts.
pub fn stop_live_preview() {
    PREVIEW_GEN.store(0, Ordering::SeqCst);
}

/// While dictation `generation` records, transcribe its last seconds every
/// 1.5 s with the main model and emit `live-transcript`. A step runs only when
/// no other inference is running, and aborts as soon as the recording stops,
/// so the final transcription never waits for more than an aborted step.
pub fn start_live_preview(app: &AppHandle, generation: u64, language: Option<String>) {
    if !LIVE_PREVIEW.load(Ordering::SeqCst) {
        return;
    }
    PREVIEW_GEN.store(generation, Ordering::SeqCst);
    let app = app.clone();
    std::thread::spawn(move || {
        let current = || PREVIEW_GEN.load(Ordering::SeqCst) == generation;
        let mut last = String::new();
        loop {
            std::thread::sleep(PREVIEW_EVERY);
            if !current() {
                break;
            }
            let Some((samples, rate, channels)) = crate::audio::peek_recording(PREVIEW_MAX_SECS) else { break };
            let mono = crate::audio::resample_to_16k_mono(&samples, rate, channels);
            if mono.len() < 16_000 {
                continue;
            }
            let prefs = crate::language::prefs();
            let lang = language.clone().unwrap_or_else(|| prefs.languages.first().cloned().unwrap_or_else(|| "en".into()));
            // Only a model that's already loaded, and only while nothing else runs
            if !POOL.is_loaded(&prefs.main_model) {
                continue;
            }
            let Ok(ctx) = acquire_model(&prefs.main_model) else { continue };
            let Ok(_turn) = INFERENCE.try_lock() else { continue };
            if !current() {
                break;
            }
            match preview_inference(&ctx, &mono, &lang, generation) {
                Some(text) if !text.is_empty() && text != last && current() => {
                    let _ = app.emit("live-transcript", serde_json::json!({ "generation": generation, "text": text }));
                    last = text;
                }
                _ => {}
            }
        }
    });
}

/// One preview step: no prompt, aborted when the preview ends.
fn preview_inference(ctx: &whisper_rs::WhisperContext, samples: &[f32], language: &str, generation: u64) -> Option<String> {
    let mut state = ctx.create_state().ok()?;
    let mut params = whisper_rs::FullParams::new(whisper_rs::SamplingStrategy::Greedy { best_of: 1 });
    params.set_language(Some(language));
    params.set_n_threads(n_threads());
    params.set_print_special(false);
    params.set_print_progress(false);
    params.set_print_realtime(false);
    params.set_print_timestamps(false);
    params.set_suppress_blank(true);
    params.set_no_timestamps(true);
    params.set_abort_callback_safe(move || PREVIEW_GEN.load(Ordering::SeqCst) != generation);
    state.full(params, samples).ok()?;
    let mut text = String::new();
    for i in 0..state.full_n_segments() {
        if let Some(segment) = state.get_segment(i) {
            if let Ok(s) = segment.to_str_lossy() {
                text.push_str(&s);
            }
        }
    }
    Some(text.trim().to_string())
}
// Idle time before a model is dropped from memory (RAM/VRAM). Long enough to
// cover normal gaps between dictations; short enough that an idle app doesn't hold
// ~0.5-1.6 GB (and keep a laptop's discrete GPU awake) indefinitely.
const CACHE_TTL_SECS: u64 = 30 * 60;
static EVICTOR_STARTED: AtomicBool = AtomicBool::new(false);
// "Keep model loaded" setting: disables idle eviction.
static KEEP_LOADED: AtomicBool = AtomicBool::new(false);
// Delay before the startup warm-up, so it doesn't compete with login/boot load.
const STARTUP_WARMUP_DELAY_SECS: u64 = 30;

fn start_evictor() {
    if EVICTOR_STARTED.swap(true, Ordering::SeqCst) {
        return;
    }
    std::thread::spawn(|| loop {
        std::thread::sleep(std::time::Duration::from_secs(30));
        if !KEEP_LOADED.load(Ordering::SeqCst) {
            let n = POOL.evict_idle(std::time::Duration::from_secs(CACHE_TTL_SECS));
            if n > 0 {
                eprintln!("[whisper] Unloaded {} idle model(s)", n);
            }
        }
    });
}

/// The model `model_id`, from memory or loaded from disk.
fn acquire_model(model_id: &str) -> Result<std::sync::Arc<whisper_rs::WhisperContext>, String> {
    let model_path = get_model_path(model_id)?;
    let bytes = std::fs::metadata(&model_path)
        .map(|m| m.len())
        .map_err(|_| format!("Whisper model '{}' not downloaded", model_id))?;
    start_evictor();
    let budget = crate::models::memory_budget();
    // The main model is what everything falls back to: never unloaded to make room for a retry
    let main = crate::language::prefs().main_model;
    POOL.acquire(model_id, bytes, budget, crate::models::MAX_MODELS, Some(&main), || {
        let started = std::time::Instant::now();
        let mut params = whisper_rs::WhisperContextParameters::default();
        // GPU (Vulkan/Metal) when available; ggml falls back to CPU otherwise.
        // Flash attention: ~1.8x faster encoder on GPU (large-v3-turbo 0.32s -> 0.18s
        // for a 15s clip on an RTX 4070 SUPER).
        params.use_gpu(true);
        params.flash_attn(true);
        let ctx = whisper_rs::WhisperContext::new_with_params(model_path.to_str().ok_or("Invalid model path")?, params)
            .map_err(|e| format!("Failed to load Whisper model: {}", e))?;
        eprintln!("[whisper] Loaded '{}' in {:.1}s", model_id, started.elapsed().as_secs_f32());
        Ok(ctx)
    })
}

/// Load the model in the background so it is ready when recording stops.
/// Overlaps the 0.3-2.5s model load with the time the user is speaking; never
/// blocks the caller (audio capture has already started).
fn preload_models(models: Vec<String>) {
    std::thread::spawn(move || {
        // One after the other: never two big loads at once, and the first (the
        // one needed first) is the most recently used when the next makes room
        for model_id in models {
            if let Err(e) = acquire_model(&model_id) {
                eprintln!("Model preload failed: {}", e);
            }
        }
    });
}

pub fn set_keep_loaded(keep: bool) {
    KEEP_LOADED.store(keep, Ordering::SeqCst);
}

/// Drop every loaded model, freeing its RAM/VRAM (e.g. when switching to the cloud engine).
pub fn unload_model() {
    POOL.clear();
}

fn n_threads() -> i32 {
    // Half the logical CPUs (≈ physical cores on SMT machines), capped at 16.
    // Using every logical CPU oversubscribes ggml's spin-waiting thread pool:
    // on a 28-thread i7-14700K, small took minutes at 28 threads vs ~1.9s at 16.
    std::thread::available_parallelism()
        .map(|n| (n.get() / 2).clamp(2, 16) as i32)
        .unwrap_or(4)
}

/// Load the model and run one inference on a second of silence, in the background.
///
/// The first transcription in a process pays one-time costs on top of loading the
/// model: Vulkan/Metal pipeline compilation (seconds on a cold driver cache) and GPU
/// buffer setup. Doing it ahead of time makes the user's first dictation as fast as
/// the rest. No-op if the model isn't downloaded or is already loaded. Holds the cache
/// lock throughout, so a dictation that starts meanwhile simply waits for it.
pub fn warm_up(model_id: String) {
    std::thread::spawn(move || {
        if !is_model_downloaded(&model_id) || POOL.is_loaded(&model_id) {
            return;
        }
        let started = std::time::Instant::now();
        let result = (|| -> Result<(), String> {
            let ctx = acquire_model(&model_id)?;
            let _turn = INFERENCE.lock().unwrap_or_else(|p| p.into_inner());
            let mut state = ctx.create_state().map_err(|e| e.to_string())?;
            let mut params = whisper_rs::FullParams::new(whisper_rs::SamplingStrategy::Greedy { best_of: 1 });
            params.set_language(Some("en"));
            params.set_n_threads(n_threads());
            params.set_print_special(false);
            params.set_print_progress(false);
            params.set_print_realtime(false);
            params.set_print_timestamps(false);
            params.set_no_timestamps(true);
            params.set_single_segment(true);
            params.set_max_tokens(1);
            state.full(params, &vec![0.0f32; 16_000]).map_err(|e| e.to_string())?;
            Ok(())
        })();
        match result {
            Ok(()) => eprintln!("[whisper] Warmed up '{}' in {:.1}s", model_id, started.elapsed().as_secs_f32()),
            Err(e) => eprintln!("[whisper] Warm-up of '{}' failed: {}", model_id, e),
        }
    });
}

/// At app start: wait a bit, then warm up the configured model if the local engine is
/// selected. Reads settings.json directly (written by the frontend's plugin-store).
pub fn warm_up_on_startup(app: &AppHandle) {
    use tauri::Manager;
    let Ok(dir) = app.path().app_data_dir() else { return };
    let settings_path = dir.join("settings.json");
    std::thread::spawn(move || {
        let settings = std::fs::read_to_string(&settings_path)
            .ok()
            .and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok())
            .and_then(|v| v.get("settings").cloned());
        // Same defaults as the frontend (appStore.ts): local engine, small model
        let get = |key: &str| settings.as_ref().and_then(|s| s.get(key).cloned());
        if let Some(keep) = get("keepModelLoaded").and_then(|v| v.as_bool()) {
            KEEP_LOADED.store(keep, Ordering::SeqCst);
        }
        let engine = get("sttEngine").and_then(|v| v.as_str().map(String::from)).unwrap_or_else(|| "local".into());
        if engine != "local" {
            return;
        }
        let model = get("whisperModel").and_then(|v| v.as_str().map(String::from)).unwrap_or_else(|| "small".into());
        std::thread::sleep(std::time::Duration::from_secs(STARTUP_WARMUP_DELAY_SECS));
        warm_up(model);
    });
}

/// Start loading `model_id` while the user speaks (the recorder is already running).
pub fn preload(model_id: String) {
    preload_models(vec![model_id]);
}

/// Several models, loaded in order on one background thread.
pub fn preload_in_order(models: Vec<String>) {
    preload_models(models);
}

/// Characters of glossary Whisper is given (its prompt holds ~224 tokens, and a
/// long one pulls the output toward the prompt's style).
const PROMPT_BUDGET_CHARS: usize = 600;
/// Clips shorter than this get no prompt: on near-silence Whisper tends to
/// repeat the prompt back as the transcript.
const MIN_PROMPT_SAMPLES: usize = 16_000 / 2;
const GLOSSARY: &str = "Glossary: ";

/// whisper.cpp keeps at most n_text_ctx / 2 (224) prompt tokens and drops the
/// start of a longer prompt; stay under that with room to spare.
const MAX_PROMPT_TOKENS: usize = 200;

/// The prompt, and how many leading entries of `terms` it covers.
fn build_prompt(terms: &[String]) -> Option<(String, usize)> {
    let mut prompt = String::from(GLOSSARY);
    let mut listed = 0;
    let mut covered = 0;
    for (i, term) in terms.iter().enumerate() {
        let term = term.trim();
        if term.is_empty() {
            covered = i + 1;
            continue;
        }
        let sep = if listed == 0 { "" } else { ", " };
        // +1 for the closing period
        if prompt.chars().count() + sep.chars().count() + term.chars().count() + 1 > PROMPT_BUDGET_CHARS {
            break;
        }
        prompt.push_str(sep);
        prompt.push_str(term);
        listed += 1;
        covered = i + 1;
    }
    if listed == 0 {
        return None;
    }
    prompt.push('.');
    Some((prompt, covered))
}

/// The initial prompt for a personal vocabulary: `Glossary: a, b, c.`, cut by
/// whole terms to the budget. None without terms.
pub(crate) fn whisper_prompt(terms: &[String]) -> Option<String> {
    build_prompt(terms).map(|(p, _)| p)
}

/// `whisper_prompt`, with terms dropped from the end until the model's
/// tokenizer says it fits (Hebrew, for one, takes far more tokens per character
/// than English). If the tokens can't be counted, the character budget stands.
pub(crate) fn fit_prompt(terms: &[String], count_tokens: impl Fn(&str) -> Option<usize>) -> Option<String> {
    let mut end = terms.len();
    loop {
        let (prompt, covered) = build_prompt(&terms[..end])?;
        match count_tokens(&prompt) {
            Some(n) if n > MAX_PROMPT_TOKENS => {
                // Drop the last listed term
                end = terms[..covered].iter().rposition(|t| !t.trim().is_empty())?;
            }
            _ => return Some(prompt),
        }
    }
}

fn alnum_lower(s: &str) -> String {
    s.chars().filter(|c| c.is_alphanumeric()).flat_map(|c| c.to_lowercase()).collect()
}

/// Whisper heard nothing and wrote the prompt back (all of it, or the start
/// of the "Glossary:" line, or just the term list).
pub(crate) fn is_prompt_echo(text: &str, prompt: &str) -> bool {
    let text = alnum_lower(text);
    if text.is_empty() {
        return false;
    }
    let prompt_norm = alnum_lower(prompt);
    let terms = prompt.strip_prefix(GLOSSARY).unwrap_or(prompt);
    // Saying the one word in a one-term vocabulary is a real dictation; reciting
    // a whole list of several is not something people dictate
    let several = terms.contains(", ");
    (several && text == alnum_lower(terms)) || text == prompt_norm || (text.starts_with("glossary") && prompt_norm.starts_with(&text))
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Transcription {
    pub text: String,
    /// The audio, kept in memory for History → Retry once the dictation is added to history.
    pub audio_id: Option<String>,
    /// The language and model actually used.
    pub language: String,
    pub model: String,
}

/// How a dictation's language is chosen once it has been recorded.
#[derive(Clone, Debug, PartialEq)]
pub enum LanguageChoice {
    Fixed(String),
    /// Find the dominant language among `allowed`; short or unclear clips get `hint`.
    Detect { allowed: Vec<String>, hint: String },
}

pub fn stop_and_transcribe(app: &AppHandle, choice: LanguageChoice, vocabulary: Vec<String>) -> Result<Transcription, String> {
    // The final transcription goes first: end the preview (aborting its step)
    stop_live_preview();
    // Stop the recorder and resample to 16 kHz mono for Whisper
    let Some((raw, rate, channels)) = crate::audio::take_recording() else {
        let prefs = crate::language::prefs();
        return Ok(Transcription { text: String::new(), audio_id: None, language: prefs.main().into(), model: prefs.main_model });
    };
    let samples = crate::audio::resample_to_16k_mono(&raw, rate, channels);
    // The overlay shows the language while the transcription runs
    let mut result = transcribe_with(&samples, &choice, &vocabulary, |lang| {
        let _ = app.emit("dictation-language", lang);
    })?;
    result.audio_id = (!result.text.is_empty()).then(|| crate::history::stage_audio(samples));
    Ok(result)
}

/// Clips shorter than this aren't detected: they go to the hint.
const MIN_DETECT_SECS: f32 = 2.0;
/// The winner's share among the allowed languages, and its lead over the
/// runner-up, below which a detection counts as unclear (→ the hint).
const MIN_DETECT_SHARE: f32 = 0.6;
const MIN_DETECT_MARGIN: f32 = 0.15;

/// The dominant language among `allowed`, from Whisper's language
/// probabilities. Short or unclear clips get `hint`. Returns the language and
/// whether the detection was confident.
pub(crate) fn pick_language(probs: &[(String, f32)], allowed: &[String], hint: &str, duration_secs: f32) -> (String, bool) {
    let fallback = if allowed.iter().any(|a| a == hint) { hint.to_string() } else { allowed.first().cloned().unwrap_or_else(|| hint.to_string()) };
    if allowed.len() < 2 || duration_secs < MIN_DETECT_SECS {
        return (fallback, false);
    }
    let mut scored: Vec<(String, f32)> = allowed
        .iter()
        .map(|a| (a.clone(), probs.iter().find(|(c, _)| c == a).map(|(_, p)| p.max(0.0)).unwrap_or(0.0)))
        .collect();
    let total: f32 = scored.iter().map(|(_, p)| p).sum();
    if total <= 0.0 {
        return (fallback, false);
    }
    scored.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
    let top = scored[0].1 / total;
    let second = scored.get(1).map(|s| s.1 / total).unwrap_or(0.0);
    if top < MIN_DETECT_SHARE || top - second < MIN_DETECT_MARGIN {
        return (fallback, false);
    }
    (scored[0].0.clone(), true)
}

/// Whisper's probability for every language, from the first 30 s, using `model_id`.
fn language_probabilities(samples: &[f32], model_id: &str) -> Result<Vec<(String, f32)>, String> {
    let ctx = acquire_model(model_id)?;
    let _turn = INFERENCE.lock().unwrap_or_else(|p| p.into_inner());
    let mut state = ctx.create_state().map_err(|e| format!("Failed to create state: {}", e))?;
    let threads = n_threads() as usize;
    state.pcm_to_mel(samples, threads).map_err(|e| format!("Language detection failed: {}", e))?;
    let (_, probs) = state.lang_detect(0, threads).map_err(|e| format!("Language detection failed: {}", e))?;
    Ok(probs
        .iter()
        .enumerate()
        .filter_map(|(id, p)| Some((whisper_rs::get_lang_str(id as i32)?.to_string(), *p)))
        .collect())
}

/// The language for `choice`: fixed, or detected among the allowed languages
/// with the main model (a model tuned for one language is biased toward it).
pub(crate) fn choose_language(samples: &[f32], choice: &LanguageChoice, main_model: &str) -> String {
    match choice {
        LanguageChoice::Fixed(l) => l.clone(),
        LanguageChoice::Detect { allowed, hint } => {
            let secs = samples.len() as f32 / 16_000.0;
            if allowed.len() < 2 || secs < MIN_DETECT_SECS {
                return pick_language(&[], allowed, hint, secs).0;
            }
            match language_probabilities(samples, main_model) {
                Ok(probs) => {
                    let (lang, confident) = pick_language(&probs, allowed, hint, secs);
                    eprintln!("[whisper] Detected '{}'{}", lang, if confident { "" } else { " (unclear: the hint)" });
                    lang
                }
                Err(e) => {
                    eprintln!("[whisper] {}; using '{}'", e, hint);
                    hint.clone()
                }
            }
        }
    }
}

/// Pick the language, then the model for it, and transcribe.
pub fn transcribe_with(
    samples: &[f32],
    choice: &LanguageChoice,
    vocabulary: &[String],
    on_language: impl Fn(&str),
) -> Result<Transcription, String> {
    let prefs = crate::language::prefs();
    let language = choose_language(samples, choice, &prefs.main_model);
    on_language(&language);
    let model = crate::language::model_for_language(&prefs, &language, is_model_downloaded);
    match transcribe(samples, &language, &model, vocabulary) {
        Ok(text) => Ok(Transcription { text, audio_id: None, language, model }),
        // The language's own model couldn't load or run: the main model still delivers
        Err(e) if model != prefs.main_model => {
            eprintln!("[whisper] '{}' failed ({}); using the main model '{}'", model, e, prefs.main_model);
            let text = transcribe(samples, &language, &prefs.main_model, vocabulary)?;
            Ok(Transcription { text, audio_id: None, language, model: prefs.main_model })
        }
        Err(e) => Err(e),
    }
}

/// Run Whisper on 16 kHz mono samples.
pub fn transcribe(samples: &[f32], language: &str, model_id: &str, vocabulary: &[String]) -> Result<String, String> {
    if samples.is_empty() {
        return Ok(String::new());
    }
    let ctx = acquire_model(model_id)?;
    let _turn = INFERENCE.lock().unwrap_or_else(|p| p.into_inner());

    let prompt = if samples.len() >= MIN_PROMPT_SAMPLES {
        fit_prompt(vocabulary, |p| ctx.tokenize(p, 4 * MAX_PROMPT_TOKENS).ok().map(|t| t.len()))
    } else {
        None
    };

    let mut state = ctx.create_state().map_err(|e| format!("Failed to create state: {}", e))?;

    let mut params = whisper_rs::FullParams::new(whisper_rs::SamplingStrategy::Greedy { best_of: 1 });
    params.set_language(Some(language));
    params.set_n_threads(n_threads());
    params.set_print_special(false);
    params.set_print_progress(false);
    params.set_print_realtime(false);
    params.set_print_timestamps(false);
    params.set_suppress_blank(true);
    params.set_no_timestamps(true);
    if let Some(p) = &prompt {
        params.set_initial_prompt(p);
    }

    state.full(params, samples)
        .map_err(|e| format!("Whisper inference failed: {}", e))?;


    let mut text = String::new();
    for i in 0..state.full_n_segments() {
        if let Some(segment) = state.get_segment(i) {
            if let Ok(s) = segment.to_str_lossy() {
                text.push_str(&s);
            }
        }
    }

    let text = text.trim().to_string();
    if prompt.as_deref().is_some_and(|p| is_prompt_echo(&text, p)) {
        eprintln!("[whisper] Transcript repeated the vocabulary prompt; treating it as silence");
        return Ok(String::new());
    }
    Ok(text)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_model_has_a_sha256() {
        for m in MODELS {
            assert_eq!(m.sha256.len(), 64, "{}", m.id);
            assert!(m.sha256.chars().all(|c| c.is_ascii_hexdigit()), "{}", m.id);
        }
        assert_eq!(hex(&[0x00, 0xab, 0x0f]), "00ab0f");
    }

    fn terms(v: &[&str]) -> Vec<String> {
        v.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn no_terms_no_prompt() {
        assert_eq!(whisper_prompt(&[]), None);
        assert_eq!(whisper_prompt(&terms(&["", "  "])), None);
    }

    #[test]
    fn prompt_lists_terms() {
        assert_eq!(whisper_prompt(&terms(&["Voki", "Tauri", "תל אביב"])).as_deref(), Some("Glossary: Voki, Tauri, תל אביב."));
    }

    #[test]
    fn prompt_is_truncated_by_terms() {
        let many: Vec<String> = (0..200).map(|i| format!("term{:03}", i)).collect();
        let prompt = whisper_prompt(&many).unwrap();
        assert!(prompt.chars().count() <= PROMPT_BUDGET_CHARS);
        assert!(prompt.ends_with('.'));
        // Cut between terms, never inside one
        let listed: Vec<&str> = prompt.trim_start_matches(GLOSSARY).trim_end_matches('.').split(", ").collect();
        assert!(listed.len() > 10 && listed.len() < 200);
        assert!(listed.iter().enumerate().all(|(i, t)| *t == many[i]));
        // Counted in characters, not bytes
        let hebrew: Vec<String> = (0..200).map(|_| "שלוםשלום".to_string()).collect();
        assert!(whisper_prompt(&hebrew).unwrap().chars().count() > 300);
    }

    #[test]
    fn prompt_fits_the_token_limit() {
        let many: Vec<String> = (0..40).map(|i| format!("t{:02}", i)).collect();
        // Pretend every term costs 10 tokens: at most 20 terms fit in 200
        let prompt = fit_prompt(&many, |p| Some(p.matches(", ").count() * 10 + 10)).unwrap();
        assert_eq!(prompt.matches(", ").count() + 1, 20);
        assert!(prompt.starts_with("Glossary: t00, t01"));
        // Unknown token count: the character budget alone
        assert_eq!(fit_prompt(&many, |_| None), whisper_prompt(&many));
        // Nothing fits
        assert_eq!(fit_prompt(&many, |_| Some(1000)), None);
        // Blank terms are skipped while trimming
        let gappy = terms(&["a", "", "b", " "]);
        assert_eq!(fit_prompt(&gappy, |p| Some(if p.contains('b') { 500 } else { 5 })).as_deref(), Some("Glossary: a."));
    }

    fn langs(v: &[&str]) -> Vec<String> {
        v.iter().map(|s| s.to_string()).collect()
    }

    fn probs(v: &[(&str, f32)]) -> Vec<(String, f32)> {
        v.iter().map(|(c, p)| (c.to_string(), *p)).collect()
    }

    #[test]
    fn picks_most_probable_allowed() {
        let p = probs(&[("en", 0.1), ("he", 0.8), ("ar", 0.05)]);
        assert_eq!(pick_language(&p, &langs(&["en", "he"]), "en", 5.0), ("he".to_string(), true));
    }

    #[test]
    fn ignores_disallowed_languages() {
        // Russian is the most probable overall, but isn't one of mine
        let p = probs(&[("ru", 0.7), ("en", 0.25), ("he", 0.02)]);
        assert_eq!(pick_language(&p, &langs(&["he", "en"]), "he", 5.0), ("en".to_string(), true));
    }

    #[test]
    fn short_clip_prefers_hint() {
        let p = probs(&[("en", 0.9), ("he", 0.1)]);
        assert_eq!(pick_language(&p, &langs(&["he", "en"]), "he", 1.2), ("he".to_string(), false));
    }

    #[test]
    fn close_call_prefers_hint() {
        let p = probs(&[("en", 0.45), ("he", 0.40)]);
        assert_eq!(pick_language(&p, &langs(&["he", "en"]), "he", 5.0), ("he".to_string(), false));
        // Nothing known about my languages: the hint
        assert_eq!(pick_language(&probs(&[("ru", 1.0)]), &langs(&["he", "en"]), "en", 5.0), ("en".to_string(), false));
        // A hint that isn't mine: the main language
        assert_eq!(pick_language(&[], &langs(&["he", "en"]), "ru", 5.0), ("he".to_string(), false));
    }

    #[test]
    fn prompt_echo_is_detected() {
        let p = "Glossary: Voki, Tauri.";
        assert!(is_prompt_echo("Glossary: Voki, Tauri.", p));
        assert!(is_prompt_echo("glossary voki tauri", p));
        assert!(is_prompt_echo("Voki, Tauri.", p));
        // One term: saying it is a real dictation
        assert!(!is_prompt_echo("Sahar.", "Glossary: Sahar."));
        assert!(is_prompt_echo("Glossary: Sahar.", "Glossary: Sahar."));
        assert!(is_prompt_echo("Glossary:", p));
        assert!(!is_prompt_echo("Voki is great.", p));
        assert!(!is_prompt_echo("", p));
    }
}
