//! Microphone capture: device selection, the capture buffer (pre-roll ring +
//! recording), and resampling to Whisper's 16 kHz mono.

use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{channel, Receiver, RecvTimeoutError, Sender};
use std::sync::{LazyLock, Mutex, OnceLock};
use std::time::{Duration, Instant};

/// Audio kept from just before the hotkey press when pre-roll is on. Covers the
/// overlap between pressing the key and starting to speak, without pulling in
/// whatever was said to someone else a moment earlier.
pub(crate) const PREROLL_MS: u32 = 500;

/// One capture session's audio, in the device's native interleaved format.
///
/// `push` always feeds a short ring (the pre-roll) and, while recording, the
/// recording itself. `begin` seeds the recording with the ring, so frames are
/// neither lost nor counted twice at the moment recording starts. The caller
/// keeps it behind one mutex shared with the audio callback.
pub(crate) struct CaptureBuffer {
    channels: usize,
    ring: VecDeque<f32>,
    ring_cap: usize,
    recording: Option<Vec<f32>>,
}

impl CaptureBuffer {
    pub(crate) fn new(rate: u32, channels: u16, preroll_ms: u32) -> Self {
        let channels = channels.max(1) as usize;
        let frames = rate as usize * preroll_ms as usize / 1000;
        let ring_cap = frames * channels;
        Self { channels, ring: VecDeque::with_capacity(ring_cap), ring_cap, recording: None }
    }

    pub(crate) fn push(&mut self, data: &[f32]) {
        if let Some(rec) = self.recording.as_mut() {
            rec.extend_from_slice(data);
        }
        if self.ring_cap == 0 {
            return;
        }
        self.ring.extend(data.iter().copied());
        let excess = self.ring.len().saturating_sub(self.ring_cap);
        // Drop whole frames only, so channels stay aligned
        let excess = excess.div_ceil(self.channels) * self.channels;
        self.ring.drain(..excess.min(self.ring.len()));
    }

    /// Start recording, beginning with the pre-roll already in the ring.
    pub(crate) fn begin(&mut self) {
        let mut rec = Vec::with_capacity(self.ring.len() + self.ring_cap * 20);
        rec.extend(self.ring.drain(..));
        self.recording = Some(rec);
    }

    pub(crate) fn is_recording(&self) -> bool {
        self.recording.is_some()
    }

    /// A copy of the last `max` samples of the recording so far (whole frames),
    /// without stopping it. None when not recording.
    pub(crate) fn tail(&self, max: usize) -> Option<Vec<f32>> {
        let rec = self.recording.as_ref()?;
        let max = max / self.channels * self.channels;
        let start = rec.len().saturating_sub(max);
        let start = start.div_ceil(self.channels) * self.channels;
        Some(rec[start.min(rec.len())..].to_vec())
    }

    /// Stop recording and return it (empty if nothing was recording).
    pub(crate) fn take(&mut self) -> Vec<f32> {
        self.recording.take().unwrap_or_default()
    }

    /// Stop recording and throw it away.
    pub(crate) fn discard(&mut self) {
        self.recording = None;
    }
}

/// An input device as the settings picker lists it. `id` is cpal's stable
/// `DeviceId` as text: the WASAPI endpoint id on Windows, the CoreAudio UID on macOS.
#[derive(serde::Serialize, Clone, Debug, PartialEq)]
pub struct InputDevice {
    pub id: String,
    pub label: String,
    pub is_default: bool,
}

/// Why the user's microphone choice wasn't used.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum FallbackReason {
    Missing,
    /// This many devices share the chosen name, so none of them is picked.
    Ambiguous(usize),
}

#[derive(Debug, PartialEq)]
pub(crate) enum Resolution {
    Default,
    Device(String),
    Fallback(FallbackReason),
}

/// Lowercase, collapse whitespace and drop the " (046d:0aaa)" USB suffix that
/// Chromium/WebView2 add, so labels from either side compare equal.
pub(crate) fn normalize_label(s: &str) -> String {
    let collapsed = s.split_whitespace().collect::<Vec<_>>().join(" ").to_lowercase();
    let b = collapsed.as_bytes();
    let n = b.len();
    let is_usb_suffix = n >= 12
        && b[n - 12] == b' '
        && b[n - 11] == b'('
        && b[n - 6] == b':'
        && b[n - 1] == b')'
        && b[n - 10..n - 6].iter().chain(&b[n - 5..n - 1]).all(u8::is_ascii_hexdigit);
    if is_usb_suffix {
        collapsed[..n - 12].to_string()
    } else {
        collapsed
    }
}

/// Which device to record from. The native id wins; a label is only a
/// fallback, and one shared by several devices never picks any of them.
pub(crate) fn resolve(devices: &[InputDevice], wanted_id: &str, wanted_label: &str) -> Resolution {
    if wanted_id.is_empty() && wanted_label.trim().is_empty() {
        return Resolution::Default;
    }
    if !wanted_id.is_empty() && devices.iter().any(|d| d.id == wanted_id) {
        return Resolution::Device(wanted_id.to_string());
    }
    let wanted = normalize_label(wanted_label);
    if wanted.is_empty() {
        return Resolution::Fallback(FallbackReason::Missing);
    }
    let matches: Vec<&InputDevice> = devices.iter().filter(|d| normalize_label(&d.label) == wanted).collect();
    match matches.len() {
        0 => Resolution::Fallback(FallbackReason::Missing),
        1 => Resolution::Device(matches[0].id.clone()),
        n => Resolution::Fallback(FallbackReason::Ambiguous(n)),
    }
}

use cpal::traits::{DeviceTrait, HostTrait};

/// Every input device on the default host. Devices whose id can't be read are skipped.
pub fn list_input_devices() -> Vec<InputDevice> {
    let host = cpal::default_host();
    let default_id = host.default_input_device().and_then(|d| d.id().ok()).map(|id| id.to_string());
    let Ok(devices) = host.input_devices() else { return Vec::new() };
    devices
        .filter_map(|d| {
            let id = d.id().ok()?.to_string();
            let label = d.description().map(|desc| desc.name().to_string()).unwrap_or_else(|_| id.clone());
            let is_default = default_id.as_deref() == Some(id.as_str());
            Some(InputDevice { id, label, is_default })
        })
        .collect()
}

/// Open the user's chosen device, or the system default with the reason when it
/// can't be used. Errors only when there is no input device at all.
pub(crate) fn open_device(wanted_id: &str, wanted_label: &str) -> Result<(cpal::Device, Option<FallbackReason>), String> {
    let host = cpal::default_host();
    let resolution = resolve(&list_input_devices(), wanted_id, wanted_label);
    let fallback = match resolution {
        Resolution::Default => None,
        Resolution::Fallback(reason) => Some(reason),
        Resolution::Device(id) => {
            let device = id.parse::<cpal::DeviceId>().ok().and_then(|id| host.device_by_id(&id));
            match device {
                Some(d) => return Ok((d, None)),
                None => Some(FallbackReason::Missing),
            }
        }
    };
    let device = host.default_input_device().ok_or("No microphone found")?;
    Ok((device, fallback))
}

// ---- Recorder (local engine) ----

/// What the recorder needs from the settings. Pushed by the frontend
/// (`recorder_configure`) and read from settings.json at startup.
#[derive(Clone, Debug, PartialEq)]
pub struct RecorderConfig {
    pub engine_local: bool,
    pub device_id: String,
    pub device_label: String,
    /// Keep the microphone open between dictations to capture `PREROLL_MS` before the hotkey.
    pub preroll: bool,
    pub model: String,
}

impl RecorderConfig {
    pub(crate) fn keeps_stream_open(&self) -> bool {
        self.engine_local && self.preroll
    }
}

/// Read the recorder's settings from the `settings` object of settings.json,
/// with the frontend's defaults (appStore.ts) for anything missing.
pub(crate) fn parse_recorder_config(settings: &serde_json::Value) -> RecorderConfig {
    let text = |v: &serde_json::Value| v.as_str().unwrap_or_default().to_string();
    let mic = &settings["microphone"];
    RecorderConfig {
        engine_local: settings["sttEngine"].as_str().unwrap_or("local") == "local",
        device_id: text(&mic["id"]),
        device_label: text(&mic["label"]),
        preroll: settings["enablePreBuffer"].as_bool().unwrap_or(false),
        model: settings["whisperModel"].as_str().unwrap_or("small").to_string(),
    }
}

/// The live capture, shared between the audio callback and everyone else.
struct Live {
    buffer: CaptureBuffer,
    rate: u32,
    channels: u16,
    fallback: Option<FallbackReason>,
}

enum Cmd {
    /// Make sure a stream is running and start recording; reply when it is.
    Start(Sender<Result<(), String>>),
    /// The dictation is over: close the stream unless pre-roll keeps it open.
    Release,
    /// The configuration changed.
    Sync,
}

static LIVE: Mutex<Option<Live>> = Mutex::new(None);
static CONFIG: LazyLock<Mutex<RecorderConfig>> =
    LazyLock::new(|| Mutex::new(parse_recorder_config(&serde_json::Value::Null)));
static STREAM_FAILED: AtomicBool = AtomicBool::new(false);
static AUDIO_THREAD: OnceLock<Sender<Cmd>> = OnceLock::new();

/// How long `start` waits for the microphone before giving up.
const START_TIMEOUT: Duration = Duration::from_millis(2500);
/// Audio still in the driver's buffers when the hotkey is released.
const TAIL: Duration = Duration::from_millis(80);

fn config() -> RecorderConfig {
    CONFIG.lock().map(|c| c.clone()).unwrap_or_else(|_| parse_recorder_config(&serde_json::Value::Null))
}

fn send(cmd: Cmd) {
    if let Some(tx) = AUDIO_THREAD.get() {
        let _ = tx.send(cmd);
    }
}

/// Start the audio thread with the settings saved on disk. Called once at setup.
pub fn init(settings: &serde_json::Value) {
    if let Ok(mut c) = CONFIG.lock() {
        *c = parse_recorder_config(settings);
    }
    let (tx, rx) = channel();
    if AUDIO_THREAD.set(tx).is_ok() {
        std::thread::Builder::new()
            .name("voki-audio".into())
            .spawn(move || audio_thread(rx))
            .ok();
        send(Cmd::Sync);
    }
}

pub fn configure(cfg: RecorderConfig) {
    if let Ok(mut c) = CONFIG.lock() {
        *c = cfg;
    }
    send(Cmd::Sync);
}

pub fn is_local() -> bool {
    config().engine_local
}

/// Start recording; returns once audio is flowing. `Some(reason)` when the
/// chosen microphone couldn't be used and the system default is recording.
pub fn start() -> Result<Option<FallbackReason>, String> {
    let (reply_tx, reply_rx) = channel();
    send(Cmd::Start(reply_tx));
    match reply_rx.recv_timeout(START_TIMEOUT) {
        Ok(Ok(())) => Ok(LIVE.lock().ok().and_then(|l| l.as_ref().and_then(|l| l.fallback))),
        Ok(Err(e)) => Err(e),
        Err(_) => {
            cancel();
            Err("Microphone didn't respond".into())
        }
    }
}

/// Stop recording and return it, in the device's format: (samples, rate, channels).
pub fn take_recording() -> Option<(Vec<f32>, u32, u16)> {
    let recording = LIVE.lock().ok().map(|l| l.as_ref().is_some_and(|l| l.buffer.is_recording())).unwrap_or(false);
    if recording {
        std::thread::sleep(TAIL);
    }
    let taken = LIVE.lock().ok().and_then(|mut l| {
        l.as_mut().map(|live| (live.buffer.take(), live.rate, live.channels))
    });
    send(Cmd::Release);
    taken.filter(|(samples, _, _)| !samples.is_empty())
}

/// The last `max_secs` of the recording in progress, without stopping it
/// (live preview): (samples, rate, channels).
pub fn peek_recording(max_secs: f32) -> Option<(Vec<f32>, u32, u16)> {
    let l = LIVE.lock().ok()?;
    let live = l.as_ref()?;
    let max = (max_secs * live.rate as f32) as usize * live.channels.max(1) as usize;
    live.buffer.tail(max).map(|t| (t, live.rate, live.channels))
}

/// Stop recording and throw it away.
pub fn cancel() {
    if let Ok(mut l) = LIVE.lock() {
        if let Some(live) = l.as_mut() {
            live.buffer.discard();
        }
    }
    send(Cmd::Release);
}

fn is_recording() -> bool {
    LIVE.lock().ok().is_some_and(|l| l.as_ref().is_some_and(|l| l.buffer.is_recording()))
}

/// Whether an open pre-capture stream should be reopened: the chosen
/// microphone is back after a fallback, or "system default" is selected and
/// the default device changed.
pub(crate) fn should_move_stream(
    selection_is_default: bool,
    opened_on_fallback: bool,
    opened_device: Option<&str>,
    resolution: &Resolution,
    default_device: Option<&str>,
) -> bool {
    if opened_on_fallback {
        return matches!(resolution, Resolution::Device(_));
    }
    selection_is_default && default_device.is_some() && default_device != opened_device
}

/// What the open stream was built for, and what it actually got.
struct Opened {
    /// (device id, label, pre-roll) of the configuration
    config: (String, String, bool),
    device: Option<String>,
    fallback: bool,
}

/// How often a pre-capture stream checks whether its device should change.
const DEVICE_CHECK: Duration = Duration::from_secs(5);
/// Wait between attempts to open a pre-capture stream that failed.
const REOPEN_BACKOFF: Duration = Duration::from_secs(5);

/// Owns the cpal stream (it is !Send), opening and closing it on request.
fn audio_thread(rx: Receiver<Cmd>) {
    let mut stream: Option<cpal::Stream> = None;
    let mut opened: Option<Opened> = None;
    let mut next_retry = Instant::now();
    let mut next_device_check = Instant::now() + DEVICE_CHECK;

    let close = |stream: &mut Option<cpal::Stream>, opened: &mut Option<Opened>| {
        *stream = None;
        *opened = None;
        if let Ok(mut l) = LIVE.lock() {
            *l = None;
        }
    };

    loop {
        let cmd = match rx.recv_timeout(Duration::from_secs(1)) {
            Ok(cmd) => Some(cmd),
            Err(RecvTimeoutError::Timeout) => None,
            Err(RecvTimeoutError::Disconnected) => return,
        };
        let cfg = config();
        let wanted = (cfg.device_id.clone(), cfg.device_label.clone(), cfg.keeps_stream_open());
        let stale = STREAM_FAILED.load(Ordering::SeqCst) || opened.as_ref().map(|o| &o.config) != Some(&wanted);

        match cmd {
            Some(Cmd::Start(reply)) => {
                if stream.is_none() || stale {
                    close(&mut stream, &mut opened);
                    match open_stream(&cfg, true) {
                        Ok((s, device, fallback)) => {
                            stream = Some(s);
                            opened = Some(Opened { config: wanted, device, fallback });
                        }
                        Err(e) => {
                            let _ = reply.send(Err(e));
                            continue;
                        }
                    }
                } else if let Ok(mut l) = LIVE.lock() {
                    // The pre-capture stream is already running: start from its ring
                    if let Some(live) = l.as_mut() {
                        live.buffer.begin();
                    }
                }
                // Nobody waiting any more (start timed out): don't record into the void
                if reply.send(Ok(())).is_err() {
                    if let Ok(mut l) = LIVE.lock() {
                        if let Some(live) = l.as_mut() {
                            live.buffer.discard();
                        }
                    }
                    if !cfg.keeps_stream_open() {
                        close(&mut stream, &mut opened);
                    }
                }
            }
            Some(Cmd::Release) | Some(Cmd::Sync) | None => {
                if is_recording() {
                    continue;
                }
                if !cfg.keeps_stream_open() {
                    if stream.is_some() {
                        close(&mut stream, &mut opened);
                    }
                    continue;
                }
                // Pre-capture: keep a stream open on the right device
                let mut reopen = stream.is_none() || stale;
                if !reopen && Instant::now() >= next_device_check {
                    next_device_check = Instant::now() + DEVICE_CHECK;
                    if let Some(o) = opened.as_ref() {
                        let host = cpal::default_host();
                        let default_device = host.default_input_device().and_then(|d| d.id().ok()).map(|id| id.to_string());
                        let selection_is_default = cfg.device_id.is_empty() && cfg.device_label.trim().is_empty();
                        let resolution = if o.fallback {
                            resolve(&list_input_devices(), &cfg.device_id, &cfg.device_label)
                        } else {
                            Resolution::Default
                        };
                        reopen = should_move_stream(selection_is_default, o.fallback, o.device.as_deref(), &resolution, default_device.as_deref());
                    }
                }
                if reopen && Instant::now() >= next_retry {
                    close(&mut stream, &mut opened);
                    match open_stream(&cfg, false) {
                        Ok((s, device, fallback)) => {
                            stream = Some(s);
                            opened = Some(Opened { config: wanted, device, fallback });
                        }
                        Err(e) => {
                            // Retried later without blocking dictations meanwhile
                            eprintln!("[audio] Pre-capture stream failed to open: {}", e);
                            next_retry = Instant::now() + REOPEN_BACKOFF;
                        }
                    }
                }
            }
        }
    }
}

/// Open the configured device and start a stream feeding `LIVE`. With
/// `record_now` recording begins before the first callback, so nothing is lost.
/// Returns the stream, the device it opened, and whether that was a fallback.
fn open_stream(cfg: &RecorderConfig, record_now: bool) -> Result<(cpal::Stream, Option<String>, bool), String> {
    use cpal::traits::StreamTrait;
    use cpal::SampleFormat;

    let (device, fallback) = open_device(&cfg.device_id, &cfg.device_label)?;
    if let Some(reason) = fallback {
        eprintln!("[audio] Chosen microphone not used ({:?}); recording from the default", reason);
    }
    let supported = device
        .default_input_config()
        .map_err(|e| format!("Microphone is busy or unavailable ({})", e))?;
    let format = supported.sample_format();
    let stream_config: cpal::StreamConfig = supported.into();
    let preroll_ms = if cfg.keeps_stream_open() { PREROLL_MS } else { 0 };

    let mut buffer = CaptureBuffer::new(stream_config.sample_rate, stream_config.channels, preroll_ms);
    if record_now {
        buffer.begin();
    }
    let device_id = device.id().ok().map(|id| id.to_string());
    if let Ok(mut l) = LIVE.lock() {
        *l = Some(Live { buffer, rate: stream_config.sample_rate, channels: stream_config.channels, fallback });
    }
    STREAM_FAILED.store(false, Ordering::SeqCst);

    let stream = match format {
        SampleFormat::F32 => build_stream::<f32>(&device, stream_config),
        SampleFormat::F64 => build_stream::<f64>(&device, stream_config),
        SampleFormat::I16 => build_stream::<i16>(&device, stream_config),
        SampleFormat::I32 => build_stream::<i32>(&device, stream_config),
        SampleFormat::I8 => build_stream::<i8>(&device, stream_config),
        SampleFormat::U16 => build_stream::<u16>(&device, stream_config),
        SampleFormat::U8 => build_stream::<u8>(&device, stream_config),
        other => Err(format!("Unsupported microphone sample format {:?}", other)),
    };
    let stream = match stream.and_then(|s| s.play().map(|_| s).map_err(|e| format!("Microphone is busy or unavailable ({})", e))) {
        Ok(s) => s,
        Err(e) => {
            if let Ok(mut l) = LIVE.lock() {
                *l = None;
            }
            return Err(e);
        }
    };
    Ok((stream, device_id, fallback.is_some()))
}

fn build_stream<T>(device: &cpal::Device, config: cpal::StreamConfig) -> Result<cpal::Stream, String>
where
    T: cpal::SizedSample + Send + 'static,
    f32: cpal::FromSample<T>,
{

    let mut scratch: Vec<f32> = Vec::new();
    device
        .build_input_stream::<T, _, _>(
            config,
            move |data: &[T], _: &cpal::InputCallbackInfo| {
                scratch.clear();
                scratch.extend(data.iter().map(|s| s.to_sample::<f32>()));
                if let Ok(mut l) = LIVE.lock() {
                    if let Some(live) = l.as_mut() {
                        live.buffer.push(&scratch);
                    }
                }
            },
            |err| {
                eprintln!("[audio] Stream error: {}", err);
                STREAM_FAILED.store(true, Ordering::SeqCst);
            },
            None,
        )
        .map_err(|e| format!("Microphone is busy or unavailable ({})", e))
}

/// Downmix to mono and resample from `src_rate` to 16000 Hz using linear interpolation.
pub(crate) fn resample_to_16k_mono(samples: &[f32], src_rate: u32, channels: u16) -> Vec<f32> {
    let mono: Vec<f32> = if channels <= 1 {
        samples.to_vec()
    } else {
        let ch = channels as usize;
        samples
            .chunks_exact(ch)
            .map(|frame| frame.iter().sum::<f32>() / ch as f32)
            .collect()
    };

    if src_rate == 16000 || mono.is_empty() {
        return mono;
    }

    let ratio = src_rate as f64 / 16000.0;
    let out_len = (mono.len() as f64 / ratio) as usize;
    let mut out = Vec::with_capacity(out_len);
    for i in 0..out_len {
        let src_idx = i as f64 * ratio;
        let idx0 = src_idx as usize;
        let frac = (src_idx - idx0 as f64) as f32;
        let s0 = mono[idx0];
        let s1 = if idx0 + 1 < mono.len() { mono[idx0 + 1] } else { s0 };
        out.push(s0 + frac * (s1 - s0));
    }
    out
}

#[cfg(test)]
mod tail_tests {
    use super::*;

    #[test]
    fn tail_copies_whole_frames_without_stopping() {
        let mut b = CaptureBuffer::new(4, 2, 0);
        assert_eq!(b.tail(4), None);
        b.begin();
        b.push(&[1.0, 2.0, 3.0, 4.0, 5.0, 6.0]);
        assert_eq!(b.tail(4), Some(vec![3.0, 4.0, 5.0, 6.0]));
        assert_eq!(b.tail(5), Some(vec![3.0, 4.0, 5.0, 6.0]), "never half a frame");
        assert_eq!(b.tail(100), Some(vec![1.0, 2.0, 3.0, 4.0, 5.0, 6.0]));
        assert!(b.is_recording());
        assert_eq!(b.take().len(), 6);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ramp(from: usize, to: usize) -> Vec<f32> {
        (from..to).map(|i| i as f32).collect()
    }

    #[test]
    fn preroll_is_capped() {
        let mut b = CaptureBuffer::new(1000, 1, 500);
        b.push(&ramp(0, 2000));
        b.begin();
        assert_eq!(b.take(), ramp(1500, 2000));
    }

    #[test]
    fn no_gap_or_duplicate_across_begin() {
        let mut b = CaptureBuffer::new(1000, 1, 500);
        b.push(&ramp(0, 300));
        b.begin();
        b.push(&ramp(300, 600));
        assert_eq!(b.take(), ramp(0, 600));
    }

    #[test]
    fn preroll_older_than_cap_is_dropped_before_begin() {
        let mut b = CaptureBuffer::new(1000, 1, 500);
        b.push(&ramp(0, 700));
        b.begin();
        b.push(&ramp(700, 800));
        assert_eq!(b.take(), ramp(200, 800));
    }

    #[test]
    fn preroll_zero_records_only_after_begin() {
        let mut b = CaptureBuffer::new(1000, 1, 0);
        b.push(&ramp(0, 300));
        b.begin();
        b.push(&ramp(300, 400));
        assert_eq!(b.take(), ramp(300, 400));
    }

    #[test]
    fn discard_clears_and_stops() {
        let mut b = CaptureBuffer::new(1000, 1, 0);
        b.begin();
        b.push(&ramp(0, 100));
        assert!(b.is_recording());
        b.discard();
        assert!(!b.is_recording());
        b.push(&ramp(100, 200));
        assert!(b.take().is_empty());
    }

    #[test]
    fn take_ends_recording() {
        let mut b = CaptureBuffer::new(1000, 1, 0);
        b.begin();
        b.push(&ramp(0, 10));
        assert_eq!(b.take().len(), 10);
        b.push(&ramp(10, 20));
        assert!(b.take().is_empty());
    }

    #[test]
    fn stereo_is_capped_in_frames_not_samples() {
        // 500 ms at 1 kHz stereo = 500 frames = 1000 samples
        let mut b = CaptureBuffer::new(1000, 2, 500);
        b.push(&ramp(0, 3000));
        b.begin();
        assert_eq!(b.take(), ramp(2000, 3000));
    }

    #[test]
    fn resample_48k_stereo_to_16k_length() {
        let stereo = vec![0.5f32; 48_000 * 2];
        let out = resample_to_16k_mono(&stereo, 48_000, 2);
        assert_eq!(out.len(), 16_000);
        assert!((out[100] - 0.5).abs() < 1e-6);
    }

    fn dev(id: &str, label: &str) -> InputDevice {
        InputDevice { id: id.into(), label: label.into(), is_default: false }
    }

    #[test]
    fn normalize_strips_usb_suffix() {
        assert_eq!(normalize_label("Microphone (Yeti)  (046d:0aaa)"), normalize_label("microphone (yeti)"));
    }

    #[test]
    fn empty_selection_is_default() {
        assert_eq!(resolve(&[dev("a", "Mic")], "", ""), Resolution::Default);
    }

    #[test]
    fn id_match_wins_over_label() {
        let devices = [dev("a", "Mic"), dev("b", "Other")];
        assert_eq!(resolve(&devices, "b", "Mic"), Resolution::Device("b".into()));
    }

    #[test]
    fn missing_id_unique_label_matches() {
        let devices = [dev("a", "Microphone (Realtek)"), dev("b", "Headset (Jabra)")];
        assert_eq!(resolve(&devices, "gone", "headset (jabra) (0b0e:245d)"), Resolution::Device("b".into()));
    }

    #[test]
    fn duplicate_labels_never_pick_one() {
        let devices = [dev("a", "USB Mic"), dev("b", "USB Mic"), dev("c", "Other")];
        assert_eq!(resolve(&devices, "gone", "USB Mic"), Resolution::Fallback(FallbackReason::Ambiguous(2)));
    }

    #[test]
    fn missing_device_falls_back() {
        assert_eq!(resolve(&[dev("a", "Mic")], "gone", "Yeti"), Resolution::Fallback(FallbackReason::Missing));
        assert_eq!(resolve(&[dev("a", "Mic")], "gone", ""), Resolution::Fallback(FallbackReason::Missing));
    }

    #[test]
    fn recorder_config_defaults() {
        let cfg = parse_recorder_config(&serde_json::Value::Null);
        assert_eq!(
            cfg,
            RecorderConfig {
                engine_local: true,
                device_id: String::new(),
                device_label: String::new(),
                preroll: false,
                model: "small".into()
            }
        );
    }

    #[test]
    fn recorder_config_reads_settings() {
        let settings = serde_json::json!({
            "sttEngine": "cloud",
            "microphone": { "id": "wasapi:{0.0.1}", "label": "Yeti", "webviewId": "abc" },
            "enablePreBuffer": true,
            "whisperModel": "ivrit-turbo"
        });
        let cfg = parse_recorder_config(&settings);
        assert!(!cfg.engine_local);
        assert_eq!(cfg.device_id, "wasapi:{0.0.1}");
        assert_eq!(cfg.device_label, "Yeti");
        assert!(cfg.preroll);
        assert_eq!(cfg.model, "ivrit-turbo");
    }

    #[test]
    fn keeps_stream_open_only_for_local_preroll() {
        let mut cfg = parse_recorder_config(&serde_json::Value::Null);
        assert!(!cfg.keeps_stream_open());
        cfg.preroll = true;
        assert!(cfg.keeps_stream_open());
        cfg.engine_local = false;
        assert!(!cfg.keeps_stream_open());
    }

    #[test]
    fn preroll_stream_returns_to_the_chosen_mic() {
        let back = Resolution::Device("usb".into());
        let still_gone = Resolution::Fallback(FallbackReason::Missing);
        // Opened on the default because the chosen mic was missing
        assert!(should_move_stream(false, true, Some("builtin"), &back, Some("builtin")));
        assert!(!should_move_stream(false, true, Some("builtin"), &still_gone, Some("builtin")));
        // The chosen mic is open: stay
        assert!(!should_move_stream(false, false, Some("usb"), &back, Some("builtin")));
    }

    #[test]
    fn preroll_stream_follows_the_system_default() {
        assert!(should_move_stream(true, false, Some("builtin"), &Resolution::Default, Some("headset")));
        assert!(!should_move_stream(true, false, Some("builtin"), &Resolution::Default, Some("builtin")));
        assert!(!should_move_stream(true, false, Some("builtin"), &Resolution::Default, None));
    }

    #[test]
    fn resample_16k_mono_is_identity() {
        let mono = ramp(0, 100);
        assert_eq!(resample_to_16k_mono(&mono, 16_000, 1), mono);
    }
}
