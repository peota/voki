# NVIDIA Parakeet as a Voki engine: evaluation

December 2026. Sources are linked inline. Anything marked *(unverified)* could not be confirmed from a primary source.

## Executive summary

- **No official Parakeet model supports Hebrew.** The multilingual v3 (and Moondream's Ultra/Redux built from it) covers 25 European languages. NVIDIA's newer Nemotron 3.5 ASR Streaming lists Hebrew only as "adaptation-ready", meaning "recognized by the tokenizer; fine-tune on in-domain data to unlock full transcription" ([model card](https://huggingface.co/nvidia/nemotron-3.5-asr-streaming-0.6b)).
- **Community Hebrew fine-tunes exist but trail Voki's Hebrew Turbo.** The best published comparison has 7.90% WER against 4.80% for ivrit.ai's Whisper turbo on ivrit eval-d1 ([dm15 Hebrew Parakeet](https://github.com/danielm1515/parakeet-tdt-0.6b-hebrew)). Hebrew Turbo stays.
- **On English, Parakeet beats Whisper on both accuracy and speed.** On the Open ASR leaderboard, v2 scores 6.05% average WER and v3 6.32%, against 7.44% for Whisper large-v3 and 7.83% for large-v3-turbo. Throughput is about 17–23x higher on GPU ([leaderboard paper, v4, Mar 2026](https://arxiv.org/html/2510.06961v4)). Parakeet Unified EN (April 2026) reaches 5.91% offline.
- **Short clips favour Parakeet even more.** Whisper's encoder always works on a 30 s window, while Parakeet's cost grows with clip length. Parakeet int8 also runs at about 20–30x real time on a plain CPU ([transcribe-rs](https://github.com/cjpais/transcribe-rs)). That speed matters most to Voki users without a usable GPU.
- **Voki would lose things it relies on.** There is no `initial_prompt`, so the Dictionary feature would need a hotword-biasing path instead. v3 cannot be forced to a language, and a user reports it heard Polish as Russian. Apps report weaker punctuation, made-up text on one-word recordings, and dropped disfluent speech.
- **The runtime fits Voki's stack.** The GGML ports transcribe.cpp (MIT, official Rust binding, Vulkan/Metal/CUDA) and parakeet.cpp (MIT, C API) use the same backends as whisper.cpp. sherpa-onnx and ONNX Runtime are the more mature alternative, at about 15–40 MB more in the installer. Models are 0.5–0.75 GB at 8-bit, about the size of Small.
- **Every major Mac dictation app now ships Parakeet**, and most recommend it as their default local model for English and European languages: MacWhisper, Superwhisper, VoiceInk, Spokenly, and Handy, which is Tauri and Rust like Voki. All of them keep Whisper for languages outside Parakeet's coverage.
- **Recommendation: don't add it now, and plan it as an optional engine.** It would be a "Fast English / European" model that users pick per language through `modelByLanguage`, never a replacement for Whisper. A short spike, to measure, is worth doing once Hebrew work is not competing for time. Revisit sooner if a Hebrew Parakeet matches ivrit turbo, or if Voki adds live preview.

## 1. Models

| Model | Released | Params | Languages | Punct./caps | Streaming | Licence |
|---|---|---|---|---|---|---|
| [parakeet-tdt-0.6b-v2](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v2) | May 2025 | 0.6B | English | Yes | No (offline) | CC-BY-4.0 |
| [parakeet-tdt-0.6b-v3](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3) | Aug 2025 | 0.6B | 25 European (below) | Yes | No | CC-BY-4.0 |
| [parakeet-unified-en-0.6b](https://huggingface.co/nvidia/parakeet-unified-en-0.6b) | Apr 2026 | 0.6B (RNNT) | English | Yes | Buffered, 160 ms – 2.08 s | NVIDIA Open Model License |
| Parakeet Realtime EOU 120M | not stated | 120M | English | **No** | Cache-aware, 80–160 ms | NVIDIA Open Model License ([Spokenly](https://spokenly.app/blog/parakeet-models)) |
| [Moondream Parakeet Ultra](https://huggingface.co/DictionLabs/parakeet-ultra) | Sep 2026 | 0.6B (post-trained v3) | Same 25 as v3 | Yes | No | CC-BY-4.0 |
| Moondream Parakeet Redux | Sep 2026 | 0.6B, ternary encoder (178 MB) | Same 25 as v3 | Yes | No | CC-BY-4.0 ([Spokenly](https://spokenly.app/blog/parakeet-models)) |
| parakeet-tdt_ctc-110m | 2024 | 114M | English | Yes | No | CC-BY-4.0 |
| parakeet-{ctc,rnnt,tdt}-1.1b, -0.6b (first gen) | Dec 2023 – Jan 2024 | 0.6–1.1B | English | **No** (lowercase) | No | CC-BY-4.0 |
| Language-specific (ja, vi, da, zh, es…) | various | 0.1–0.6B | one language each | varies | No | varies |
| *Related:* [Nemotron 3.5 ASR Streaming 0.6B](https://huggingface.co/nvidia/nemotron-3.5-asr-streaming-0.6b) | Jun 2026 | 0.6B (cache-aware RNNT) | 40 locales in tiers; **Hebrew "adaptation-ready" only** | Yes | Cache-aware, 80 ms – 1.12 s | OpenMDW-1.1 |

There is **no "Parakeet v4"**: "Not as of September 2026" ([Spokenly](https://spokenly.app/blog/parakeet-models)). I found nothing newer from NVIDIA up to December 2026. A day before this report, Tether released TranscribePsy2, a v3 fine-tune for the same 25 languages with only self-reported numbers ([Yahoo Tech](https://tech.yahoo.com/ai/meta-ai/articles/tether-releases-offline-speech-model-195000726.html)).

**v3's languages, from the [model card](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3):** Bulgarian, Croatian, Czech, Danish, Dutch, English, Estonian, Finnish, French, German, Greek, Hungarian, Italian, Latvian, Lithuanian, Maltese, Polish, Portuguese, Romanian, Russian, Slovak, Slovenian, Spanish, Swedish, Ukrainian. **Hebrew is not listed.** The model detects the language itself, and the card documents no way to force one.

**Nemotron 3.5 tiers, from the [card](https://huggingface.co/nvidia/nemotron-3.5-asr-streaming-0.6b):**
- **Transcription-ready:** en, es, fr, it, pt, nl, de, tr, ru, ar, hi, ja, ko, vi, uk.
- **Broad coverage:** 13 more European locales plus zh-CN.
- **Adaptation-ready:** Greek, Lithuanian, Latvian, Maltese, Slovenian, **Hebrew (he-IL)**, Thai, Norwegian Nynorsk. The card describes these as "recognized by the tokenizer; fine-tune on in-domain data to unlock full transcription."

### Hebrew: community fine-tunes

| Model | Base | eval-d1 | eval-whatsapp | FLEURS he | Notes |
|---|---|---|---|---|---|
| ivrit-ai whisper-large-v3-turbo (Voki's **Hebrew Turbo**) | Whisper turbo | **4.80** | **7.68** | **18.88** | Scored in the dm15 repo with the same clips and normalization |
| [dm15 parakeet-tdt-0.6b-hebrew v4](https://github.com/danielm1515/parakeet-tdt-0.6b-hebrew) | v3, new 1024-token Hebrew BPE | 7.90 | 11.37 | 24.71 | ~8.4k h of ivrit.ai data; about 768x real time on GPU, 25x on a 24-core CPU |
| [thewh1teagle parakeet-tdt-0.6b-v3-he](https://huggingface.co/thewh1teagle/parakeet-tdt-0.6b-v3-he) | v3, extended tokenizer | 6.1 | 8.8 | n/a | Trained on pseudo-labels from ivrit turbo; the card ranks it below ivrit turbo. Ships a q8_0 GGUF |
| openai whisper-large-v3 | n/a | 9.8 | 13.2 | n/a | Numbers from the thewh1teagle card |
| [mralexivy nemotron-3.5 hebrew](https://huggingface.co/mralexivy/nemotron-3.5-asr-streaming-0.6b-hebrew) | Nemotron 3.5 | n/a | n/a | n/a | 33% normalized WER on its own test set, with the encoder frozen; not usable |

All of these are single-maintainer projects. Neither model card says whether it outputs punctuation *(unverified)*. The training data is under the ivrit.ai licence.

## 2. Accuracy

### English: HF Open ASR leaderboard

Average WER across 8 datasets, greedy decoding. Snapshot of 27 March 2026 from the [leaderboard paper, v4](https://arxiv.org/html/2510.06961v4).

| Model | Avg WER | RTFx (A100, batched) |
|---|---|---|
| Canary Qwen 2.5B (reference, LLM decoder) | 5.63 | 418 |
| Parakeet Unified EN 0.6B (offline) | 5.91 ([card](https://huggingface.co/nvidia/parakeet-unified-en-0.6b), WER without punctuation; not on the snapshot) | n/a |
| Parakeet Ultra | 5.80 vs v3's 6.26 (Moondream's own numbers, [card mirror](https://huggingface.co/DictionLabs/parakeet-ultra)) | n/a |
| **Parakeet TDT 0.6B v2** | **6.05** | **3390** |
| **Parakeet TDT 0.6B v3** | **6.32** | **3330** |
| Canary 1B v2 | 7.15 | 749 |
| Whisper large-v3 | 7.44 | 146 |
| Whisper large-v3-turbo | 7.83 | 200 |
| Whisper small | Not in the snapshot I could get *(unverified)*; expected well above large-v3 | n/a |

Per-dataset numbers for v2: LibriSpeech clean 1.69 and other 3.19, AMI 11.16, Earnings-22 11.15 ([card](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v2)). In noise, v3 goes from 6.34% when clean to 11.66% at 0 dB SNR ([card](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3)).

### Multilingual

- **Open ASR multilingual track** ([paper](https://arxiv.org/html/2510.06961v4)): v3 averages 4.81% across de, fr, it, es and pt, the same as Whisper large-v3, at 1720 against 111 RTFx. Whisper is slightly better on it, es and pt; Parakeet is better on fr.
- **v3 card, all 25 languages:** FLEURS average 11.97%. The worst is Latvian, at 22.84% on FLEURS.
- **Ultra:** a 25-language FLEURS average of 9.55% against 11.62% for v3 (self-reported).

### Output features

| | Parakeet v2/v3/Ultra/Unified | Whisper (whisper.cpp) |
|---|---|---|
| Punctuation and capitalization | Built in. Superwhisper says the models "can struggle with punctuation" ([docs](https://superwhisper.com/docs/models/voice)) | Built in, generally strong |
| Timestamps | Word, segment and character ([v3 card](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3)) | Segment; word-level is approximate |
| Vocabulary biasing | No prompt. Hotwords work only through transducer beam search ([sherpa-onnx](https://csukuangfj.github.io/sherpa/onnx/hotwords/index.html), not confirmed for TDT) or NeMo word boosting (Python) | `initial_prompt`, which Voki uses today |
| Choosing the language | v3/Ultra: auto-detect only. Nemotron 3.5: a `target_lang` prompt | Fixed or detected |
| Made-up text | Superwhisper: "occasionally hallucinate on single-word recordings" | Known to make up text over silence; Voki already guards against it |
| Disfluent speech | One user says Parakeet "drops or mangles speech with pauses and stutters" and Turbo is more forgiving ([HN thread, Jul 2026](https://hn.algolia.com/api/v1/items/48894752)) | n/a |

## 3. Speed and resources

| Item | Value | Source |
|---|---|---|
| GPU, batched (A100) | v2 3390 / v3 3330 RTFx, against 146–200 for Whisper large | [paper](https://arxiv.org/html/2510.06961v4) |
| CPU, int8 (ONNX Runtime) | ~30x real time on an M4 Max, ~20x on a Ryzen 5700X, ~5x on a Skylake i5-6500 | [transcribe-rs](https://github.com/cjpais/transcribe-rs) |
| CPU, sherpa-onnx int8 | RTF 0.028 on a 334 s file; 0.325 on a 3.8 s clip, which shows the fixed cost per call | [sherpa-onnx docs](https://csukuangfj.github.io/sherpa/onnx/pretrained_models/offline-transducer/nemo-transducer-models.html) |
| Apple Neural Engine (CoreML) | ~190x on an M4 Pro (FluidAudio); Ultra 127x, Redux 84x | [FluidAudio](https://github.com/FluidInference/FluidAudio), [Spokenly](https://spokenly.app/blog/parakeet-models) |
| parakeet.cpp against whisper.cpp turbo | "about 12x faster" on GPU and "about 27x" on CPU; the project calls these single-clip demos, not benchmarks | [parakeet.cpp](https://github.com/mudler/parakeet.cpp) |
| Short-utterance latency | ~62 ms on GPU (dm15 Hebrew fine-tune) | [dm15](https://github.com/danielm1515/parakeet-tdt-0.6b-hebrew) |
| RAM | NeMo needs ≥2 GB to load; parakeet.cpp's peak at f32 is about half of NeMo's; int8/q8 working set ~1 GB *(unverified)* | v3 card, parakeet.cpp |

**Download sizes (0.6B models):**

| Format | Size |
|---|---|
| NeMo fp32 | ~2.5 GB |
| ONNX int8, sherpa-onnx (v3) | encoder 622 MB + decoder 12 MB + joiner 6 MB ≈ 640 MB (487 MB as a compressed tarball) |
| GGUF Q8_0 (transcribe.cpp) | v2 730 MB, v3 and Ultra 740 MB, Unified 731 MB |
| GGUF q4_k/q5_k (parakeet.cpp) | Published; sizes not stated (~0.4 GB estimated, *unverified*) |
| CoreML (Spokenly/Fluid) | v2/v3 496 MB, Ultra 632 MB, Redux 220 MB (macOS 15+) |
| 110M English, Q8_0 | 135 MB (2.43% on LibriSpeech clean) |

**Against Voki's current models:** Small is 466 MB, Large v3 Turbo q5_0 574 MB, and Hebrew Turbo 1.6 GB. An 8-bit Parakeet is about the size of Turbo q5_0.

**Short clips (2–60 s):** whisper.cpp runs the encoder on a padded 30 s window whatever the clip length. Parakeet's FastConformer encoder runs only on the real audio. The relative gain is therefore largest on Voki's typical 3–15 s dictations, though the fixed cost per call (model already loaded) matters there too. I have no measured head-to-head numbers on the same Windows or Mac hardware at these lengths *(unverified)*. That gap is the main thing a spike should close.

## 4. Running it from Rust on Windows and macOS

| Runtime | Licence | Rust | Windows GPU | macOS GPU | Size added | Streaming | Maturity |
|---|---|---|---|---|---|---|---|
| [transcribe.cpp](https://github.com/handy-computer/transcribe.cpp) (ggml) | MIT | Official binding (`bindings/rust/transcribe-cpp`) | Vulkan, CUDA, HIP | Metal | Small (ggml is vendored; MB not measured) | Unified EN and Nemotron, buffered or cache-aware | ~2.3k stars, version 0.2, young. 16 model families including Whisper; GGUFs on HF under `handy-computer` |
| [parakeet.cpp](https://github.com/mudler/parakeet.cpp) (ggml) | MIT | None; flat C API (`parakeet_capi.h`, ABI v11), so bindgen | Vulkan (release binaries), CUDA | Metal | Small | EOU 120M, Nemotron 3.5, Unified | 911 stars, v0.5.0 (Aug 2026). **GPU backends are not tested in CI** |
| [sherpa-onnx](https://csukuangfj.github.io/sherpa/onnx/pretrained_models/offline-transducer/nemo-transducer-models.html) | Apache-2.0 | Official [`sherpa-onnx` crate](https://docs.rs/sherpa-onnx) 1.13.x, static by default; community `sherpa-rs` (MIT) | CUDA; DirectML not confirmed for Parakeet *(unverified)* | CoreML provider not confirmed for Parakeet *(unverified)* | Embeds ONNX Runtime, ~14–20 MB | Parakeet ONNX is offline only (Unified's ONNX export is "non-streaming only") | Mature, widely deployed; prebuilt v2, v3 and Unified int8 |
| ONNX Runtime via `ort` + your own TDT decoder, or [transcribe-rs](https://github.com/cjpais/transcribe-rs) | MIT (ORT, transcribe-rs) | `ort` 2.0 rc; transcribe-rs 0.3 | DirectML (explicit opt-in), CUDA | CoreML | onnxruntime.dll ~20 MB + DirectML.dll ~20 MB ([Microsoft](https://learn.microsoft.com/en-nz/windows/ai/new-windows-ml/distributing-your-app)) | Your own code | Handy shipped Parakeet V3 on this path |
| [FluidAudio](https://github.com/FluidInference/FluidAudio) (CoreML/ANE) | Apache-2.0 | Swift only, so it needs an FFI bridge | n/a (no Windows) | Neural Engine | Small | EOU 120M | Mature; used by VoiceInk, Spokenly and others. **macOS/iOS only** |

**Notes for Voki:**
- **The ggml route fits best.** It keeps Vulkan on Windows and Metal on macOS, one model file per model, and the same setup on both platforms.
- **Risk: two copies of ggml in one binary.** whisper-rs builds whisper.cpp's ggml, and transcribe.cpp vendors its own. Linking both statically may clash on symbols *(unverified)*. Two ways out:
  - load one of them as a dynamic library;
  - move Whisper to transcribe.cpp as well, which supports Whisper. Whether it matches what Voki uses from whisper.cpp (`initial_prompt`, `lang_detect`, flash attention, `pcm_to_mel`) is *unverified*.
- **sherpa-onnx is the most proven path, but probably CPU-only for Parakeet.** That is acceptable, since Parakeet is fast on CPU, but it adds a second inference stack and ~15–20 MB.
- **Streaming is real, but only with the newer models:**
  - Unified EN: buffered streaming, 6.29% WER at 1.12 s latency.
  - Nemotron 3.5: cache-aware, 80 ms – 1.12 s.
  - EOU 120M: no punctuation.
  - The TDT v2/v3/Ultra models are offline only.
  - Superwhisper offers realtime on Windows only with "experimental Parakeet Real-time models" ([docs](https://superwhisper.com/docs/models/voice)).

## 5. Licences

| Item | Licence | Commercial use and redistribution |
|---|---|---|
| v2, v3, 110M, 1.1B | CC-BY-4.0 | Yes, with attribution. Quantized or converted builds count as changes, which should be noted. Credit NVIDIA in About/licences |
| Ultra, Redux (Moondream) | CC-BY-4.0 | Same |
| Unified EN, EOU 120M | [NVIDIA Open Model License](https://www.nvidia.com/en-us/agreements/enterprise-software/nvidia-open-model-license) | Commercial use and redistribution allowed. Rights end if built-in guardrails are bypassed or the user sues over the model, and NVIDIA may update the terms. Usable, but heavier than CC-BY |
| Nemotron 3.5 ASR | [OpenMDW-1.1](https://github.com/OpenMDW/openmdw) | Permissive; still under OSI review and not on SPDX as of Aug 2026 ([OSI list](https://lists.opensource.org/pipermail/license-review_lists.opensource.org/2026-August/006125.html)) |
| Community Hebrew fine-tunes | CC-BY-4.0 weights; ivrit.ai licence on the data | Same position as the ivrit.ai Hebrew Turbo Voki already ships; check the ivrit.ai terms |
| transcribe.cpp, parakeet.cpp, transcribe-rs | MIT | Yes |
| sherpa-onnx | Apache-2.0 | Yes |
| ONNX Runtime | MIT | Yes |
| `ort` crate | MIT / Apache-2.0 *(from memory, not re-checked)* | Yes |
| FluidAudio | Apache-2.0 | Yes |

No licence blocks Voki. The CC-BY models (v2, v3, Ultra) are the simplest choice.

## 6. What other dictation apps do

| App | Parakeet offered | Runtime | What they say |
|---|---|---|---|
| **MacWhisper** | Since v13, June 2025, English first; Pro only ([9to5Mac](https://9to5mac.com/2025/06/27/macwhisper-13-supports-nvidia-parakeet-transcription-model/)) | Not stated | "Impossibly fast". Whether v3 shipped later is *unverified* |
| **Superwhisper** | "Parakeet" (English, 476 MB) and "Parakeet Multilanguage" (24 languages, 494 MB); Pro only | macOS: Argmax WhisperKit SDK. Windows: ONNX | Speed 10/10, accuracy 8/10. "Can struggle with punctuation", "occasionally hallucinate on single-word recordings". Parakeet Multilanguage is the only local option on Windows ARM. Recommends Cohere Transcribe or Parakeet Multilanguage for local use ([docs](https://superwhisper.com/docs/models/voice)) |
| **VoiceInk** | v2 and v3 since 1.60 (Oct 2025), then Ultra and Unified ([changelog mirror](https://mac.softpedia.com/progChangelog/VoiceInk-Changelog-143531.html)) | FluidAudio (CoreML) | "Start with Parakeet Ultra". Live text only with Parakeet ([docs](https://tryvoiceink.com/docs/local-models)). A recent prerelease investigates "Parakeet transcription failures and hangs" |
| **Spokenly** | v2, v3, Ultra, Redux, Unified, EOU | Mac: CoreML (Fluid builds). Windows: GGUF. Linux: CPU | Choose Whisper for "less common languages or mixed-language speech" ([blog](https://spokenly.app/blog/parakeet-vs-whisper)) |
| **Handy** (Tauri + Rust) | Parakeet V3, Parakeet Unified EN | GGUF files today; earlier ONNX via transcribe-rs. That it moved to transcribe.cpp is a guess from the shared `handy-computer` org *(unverified)* | V3 is a "CPU-optimized model with excellent performance and automatic language detection". Unified EN Q8_0 (731 MB) is "recommended" ([README](https://github.com/cjpais/Handy)) |

The pattern: Parakeet is the default local engine for English and European languages, and Whisper stays for everything else. None of these apps claims Hebrew support through Parakeet.

## 7. Recommendation for Voki

### Is it worth adding?

**Not now. It is worth adding later as an optional engine, for English and European languages only.**

**Who would gain:**
- English-only users and users of the other 24 v3 languages.
- Most of all, people on CPU-only or weak-GPU machines. For them, Parakeet would cut latency after release several-fold compared with Small or Turbo, and English accuracy would improve too.
- Mixed Hebrew/English users, but only for their English dictations, routed through keyboard or detect mode.

**Who would not:**
- Hebrew dictation, and Hebrew-English code-switching inside one dictation. Hebrew Turbo remains the clear choice.

Users with a working GPU already get Turbo-level results quickly, so for them the gain is real but smaller.

**Why not now:**
- Voki's priority audience includes Hebrew speakers, and Parakeet does nothing for them.
- It would cost the Dictionary feature, the vocabulary prompt, for Parakeet dictations unless hotword biasing is built.
- The runtimes that fit Voki best, transcribe.cpp and parakeet.cpp, are 2025–2026 projects still before 1.0.

### Cost to integrate

**Spike: 2–3 days.**
- transcribe.cpp's Rust binding with Unified EN or v3 Q8_0.
- Check whether it can be linked alongside whisper-rs.
- Measure release-to-text latency on 3, 10 and 30 s clips: Windows with Vulkan and with CPU only, and an Apple-silicon Mac with Metal, against Small and Large v3 Turbo.

**Production: about 1.5–3 weeks (estimate).**
- **Model catalog:** an `engine` field and a per-model language list in `MODELS`. GGUF downloads go through the existing `.part` and progress flow.
- **`models.rs`:** pool and LRU over both engines, counted by file size as today, with the shared `INFERENCE` lock and warm-up.
- **`language.rs` and `choose_language`:** language detection must still run on a Whisper model.
- **Settings UI:** show each model's languages, and only offer Parakeet for languages it covers.
- **Vocabulary:** hotwords if the runtime supports them, otherwise a note. Replacement rules still apply, since they run in `postProcess`.
- **History retry:** works unchanged on the kept 16 kHz audio.
- macOS CI and the licence notice.

**Download and installer:**
- Models are downloaded on demand, so the installer grows only by the runtime: a few MB for a ggml port, ~15–40 MB for ONNX Runtime with DirectML.
- The model download is 0.73–0.74 GB at Q8_0, or ~0.5 GB as CoreML on Mac only.

### Risks

| Risk | Effect |
|---|---|
| Hebrew, or Hebrew mixed into English speech | Garbled output if the routing guesses wrong |
| No `initial_prompt` | Dictionary terms are not applied unless hotword biasing works with TDT (*unverified*) |
| v3/Ultra cannot be forced to a language | Misidentified languages (a Polish→Russian report), which breaks the promise of Voki's `fixed` mode. Unified EN and v2 are English-only, so it doesn't apply to them |
| Duplicate ggml in one binary | Build or link trouble; may force a dynamic library or moving Whisper to transcribe.cpp |
| Immature runtimes | GPU paths not tested in CI (parakeet.cpp); API churn (transcribe.cpp 0.x) |
| Quality quirks | Punctuation, one-word recordings, dropped disfluent speech |
| Two inference stacks | More to maintain and test on both operating systems |
| NVIDIA Open Model License (Unified EN) | Termination clauses; prefer CC-BY v2, v3 or Ultra if that matters |

### When to revisit

Any one of these should reopen the question:
1. **A Hebrew Parakeet or Nemotron model** comes within about 10% relative WER of ivrit turbo on ivrit eval-d1 and eval-whatsapp, with punctuation. NVIDIA moving he-IL into Nemotron's "transcription-ready" tier would count. Then a "Fast Hebrew" option becomes valuable, since Hebrew Turbo is heavy on CPU.
2. **Voki adds a live preview.** Unified EN or Nemotron 3.5 streaming would then be the natural local engine for it, and Whisper has no real equivalent.
3. **Latency complaints from CPU-only users**, or a growing share of English-only users.
4. **transcribe.cpp reaches a stable release** with a Rust binding that can coexist with whisper-rs, or that can replace whisper-rs with every feature Voki uses.
5. **Hotword biasing for TDT is confirmed** in the chosen runtime, which keeps the Dictionary feature working.

### Suggested shape if added

- **Two catalog entries, marked with their engine and languages:**
  - *Parakeet English*: Unified EN, or v2 if CC-BY is preferred.
  - *Parakeet European*: Ultra or v3, labelled "25 European languages, no Hebrew".
- **Choosing it per language:** in `modelByLanguage`, Parakeet is offered only for languages it covers. A user whose languages are all covered (for example English only) may pick it as the main model.
- **Detect mode:** detection keeps using the Whisper main model (`choose_language`), then sends the audio to the model mapped for that language. If no Whisper model is available for detection, Parakeet cannot be the main model in detect mode.
- **Fixed and keyboard modes:** route by language as today. For a multilingual Parakeet model, warn that it picks the language itself.
- **Vocabulary:** passed as hotwords when supported. Otherwise Settings says plainly that vocabulary isn't used by Parakeet, while replacement rules still apply.
- **Runtime:** one cross-platform ggml runtime (transcribe.cpp preferred, parakeet.cpp as the fallback through its C API), Vulkan on Windows and Metal on macOS, CPU fallback. Don't use FluidAudio: it would make macOS behave differently from Windows.
- **Later:** a live-preview mode on the same runtime with Unified EN or Nemotron streaming.
