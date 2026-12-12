# Voki

Push-to-talk speech-to-text for Windows (macOS in beta). Press a hotkey, speak, and your words are transcribed and pasted into any app.

**Download:** [latest release](https://github.com/peota/voki-releases/releases/latest) · [user guide and privacy](https://github.com/peota/voki-releases) · [report a problem](https://github.com/peota/voki/issues)

This repository is Voki's source code. To build it yourself, see [Prerequisites](#prerequisites); to help, see [CONTRIBUTING.md](CONTRIBUTING.md).

## Features

- **Global hotkey** with hold-to-talk or toggle modes
- **Cloud STT** via Deepgram Nova-3 (real-time streaming)
- **Local STT** via Whisper.cpp (offline, no API key needed)
- **Always-on-top overlay** showing recording status; it never takes keyboard focus
- **Escape cancels** a dictation while recording or transcribing; nothing is pasted
- **Auto-paste** into the focused application, then your clipboard is put back
  (Windows restores it once the paste is detected; anything you copy meanwhile is kept)
- **Microphone choice** by device, for both engines; a missing or ambiguous device
  falls back to the system default and the overlay says so
- **Pre-capture** (optional, both engines) keeps the mic open to catch the first word
- **History** of recent dictations: copy, delete, or retry with another Whisper model or language
  (the audio of the last 5 local dictations stays in memory, never on disk). Kept 7 days by
  default; "Never" keeps nothing on disk
- **Paste last dictation** from an optional hotkey; the tray can copy it
- **AI cleanup** (optional): Literal (no AI), Light (punctuation, capitals, filler words and false
  starts, same words) or Rewrite (clearer phrasing in a writing style), always in the language you
  spoke. One OpenAI-compatible provider does cleanup and translation in a single request: OpenAI, or
  a local server (Ollama, LM Studio, llama.cpp) so the text never leaves the computer. A reply that
  changes the language, answers instead of editing, or adds or drops a lot is discarded and the
  dictation is pasted as spoken, with a notice. The original is always kept: History shows both,
  and an optional hotkey (and the tray) pastes or copies the original
- **Personal vocabulary**: names and jargon hinted to Whisper (prompt) and Deepgram (keyterms)
- **Replacement rules**: "btw" → "by the way", whole words, any language, before translation
- **Change selected text by voice** (optional hotkey): select text anywhere, hold the hotkey and say
  "make it shorter" or "translate to Hebrew"; the AI's version replaces the selection, and the
  original stays in History. Never sends Ctrl+C where it would stop a program (terminals, VS Code)
- **App rules and Developer mode**: per-app overrides (cleanup, style, translation, Developer mode)
  for the app you're typing into. Developer mode turns spoken symbols and case commands into code
  ("open paren", "camel case get user name" → `getUserName`), drops the engine's capital and final
  period on a single phrase, and keeps terminals to one line. On for code editors and terminals, everywhere,
  or off
- **Live preview** (optional): the overlay shows the words while you speak (cloud: Deepgram's
  interim results; local: Whisper every 1.5 s, aborted the moment you stop)
- **System tray** app — runs in the background, settings accessible from tray icon
- **Auto-updates**: checked at launch and every 6 hours; install from the tray or Settings → About
  (never mid-dictation), with "Updated to vX" and the notes after the restart
- **Privacy**: API keys in Windows Credential Manager (macOS: the settings file until the app is
  signed), models checked against pinned SHA-256s, no web fonts, a content security policy, and
  About → "What leaves your computer" for the current settings. No account, no analytics
- **Your languages, found**: Settings → Speech suggests the languages set up on the computer, and a
  new install starts with them
- **7 color palettes** and **6 overlay themes**
- **Multilingual**: list the languages you speak, then per dictation use your main language, detect
  the dominant one among yours (short or unclear clips use your keyboard layout's language when it's
  one of yours, else the main one), or follow the keyboard layout of the app you're typing in (with a
  notice when it falls back). Whisper finds one language per dictation; mid-sentence switching only
  with Deepgram's multilingual model, for the languages it covers
- **A Whisper model per language** (e.g. Hebrew Turbo for Hebrew), loaded on demand; at most two in
  memory, within 40% of RAM; a model that can't load falls back to the main one
- **Right-to-left and mixed-direction text** (Hebrew + English, numbers, punctuation) shown correctly
  and pasted exactly as transcribed

## Tech Stack

| Layer | Technology |
|-------|-----------|
| Framework | Tauri 2.x |
| Frontend | React 19, TypeScript, Tailwind CSS 4 |
| State | Zustand 5 |
| Backend | Rust |
| Cloud STT | Deepgram WebSocket API (Nova-3) |
| Local STT | whisper-rs (whisper.cpp bindings) |
| Audio | WebAPI MediaRecorder / AudioWorklet (cloud), cpal (local) |
| Tests | `cargo test --lib` (Rust), Vitest (`npm test`) |
| Build | Vite 7 |

## Prerequisites

- [Node.js](https://nodejs.org/) (v18+)
- [Rust](https://rustup.rs/) toolchain
- [LLVM/Clang](https://releases.llvm.org/) (for whisper-rs bindgen)
- [CMake](https://cmake.org/) (for whisper.cpp compilation)

### Windows Environment Setup

```bash
# Install Rust
winget install Rustlang.Rustup

# Install LLVM and CMake
winget install LLVM.LLVM
winget install Kitware.CMake

# Set LLVM path (add to your shell profile)
export LIBCLANG_PATH="C:/Program Files/LLVM/bin"
```

## Getting Started

```bash
# Install frontend dependencies
npm install

# Run in development mode (starts Vite + Tauri)
npm run tauri dev

# Build for production
npm run tauri build
```

## Architecture

Voki uses a **two-window architecture**:

```
System Tray
├── Settings Window (main)     — hidden by default, opened from tray
│   ├── Recording tab (hotkey, mic, pre-buffer)
│   ├── Speech tab (engine, API key / Whisper model, language)
│   ├── General tab (theme, auto-paste, auto-start)
│   └── About tab (version, updates)
│
└── Overlay Window (overlay)   — transparent, always-on-top pill
    ├── Recording indicator (timer optional)
    └── "Copied" confirmation
```

### Recording Flow

```
Hotkey pressed → dictation.rs (Rust) → local engine: recording starts right here
    │                                 → recording-start event → overlay appears
    │  (hold: release key · toggle: press again · Esc: cancel, nothing pasted)
    ▼
recording-stop → STT finishes → replacements → AI cleanup + translation (one request, optional)
    → dictation_finished → history_add
    → insert_text (paste + clipboard restore)
```

### Project Structure

```
src/                          # React frontend
├── components/
│   ├── overlay/              # Recording overlay (pill indicator, themes)
│   └── settings/             # Settings UI (tabbed layout, reusable form components)
├── hooks/                    # useSettings, useSpeechToText, useDeepgram, useAudioCapture, useUpdater
├── stores/appStore.ts        # Zustand store (recording state + settings)
├── lib/                      # Logger, Deepgram connection, PCM capture, mic choice, dictation session,
│                             # pipeline (replacements → AI), AI prompts + guard (enhance.ts),
│                             # vocabulary, history helpers
└── App.tsx                   # Window label router

src-tauri/                    # Rust backend
├── src/
│   ├── lib.rs                # App setup, plugin registration, window events
│   ├── commands.rs           # Tauri commands
│   ├── dictation.rs          # Dictation state machine (hotkey, Escape, watchdog)
│   ├── audio.rs              # Mic choice, local recorder thread, pre-capture buffer
│   ├── paste.rs              # insert_text: paste + clipboard restore policy
│   ├── paste_win.rs          # Windows clipboard (delayed rendering detects the paste)
│   ├── paste_mac.rs          # macOS pasteboard + Accessibility check
│   ├── history.rs            # Dictation history (history.json), retention, retry audio cache
│   ├── hotkey.rs             # Global shortcuts (dictation, auto-paste toggle, paste-last, paste-original, transform)
│   ├── apps.rs               # The app being typed into (Windows process, macOS frontmost app)
│   ├── selection.rs          # Copies the selected text (transform hotkey) and puts the clipboard back
│   ├── llm.rs                # Requests to the OpenAI-compatible AI provider (cleanup, translation)
│   ├── tray.rs               # System tray menu
│   ├── whisper.rs            # Local STT models + whisper-rs inference
│   └── gate.rs               # Version gate + update download/install
├── tauri.conf.json           # Window definitions, build config
└── capabilities/default.json # Permission declarations
```

## Configuration

All settings are persisted to disk via Tauri's plugin-store (`settings.json`) and sync across windows.

| Setting | Default | Description |
|---------|---------|-------------|
| Hotkey | `Ctrl+Shift+Space` | Global push-to-talk shortcut |
| Hotkey Mode | Hold | Hold-to-talk or toggle on/off |
| STT Engine | Local | Cloud (Deepgram) or Local (Whisper) |
| Whisper Model | Small | Base, Small, Large v3 Turbo, Medium, or Hebrew Turbo |
| My languages | English | Languages you dictate in; the first is the main one |
| Choose the language | Always main | Always main, Detect (among my languages), or Keyboard layout |
| Model per language | Main model | A Whisper model for each of my languages |
| Pre-capture | Off | Keep the mic open between dictations to catch the first word (both engines) |
| Microphone | System default | Input device, by native id; falls back to the default with a notice |
| Color | Lunar | Color palette for the UI and overlay |
| Auto-paste | Off | Paste into the focused app after transcription |
| Keep my clipboard | On | After auto-paste, put back what was on the clipboard |
| Auto-start | Off | Launch with Windows |
| Vocabulary | Empty | Words the engines should spell your way (Dictionary tab) |
| Replacements | Empty | Phrases rewritten before translation (Dictionary tab) |
| Keep history for | 7 days | Never (this session only), 24 hours, 7 days, 30 days, Forever |
| Paste last dictation | None | Optional hotkey that pastes the last dictation again |
| Paste original of last dictation | None | Optional hotkey that pastes the last dictation before AI |
| AI cleanup | Literal | Literal (no AI), Light, or Rewrite (AI tab) |
| Translate | Off | Translate each dictation, in the same AI request as the cleanup |
| Writing style | None | Tone for Rewrite and translation, or custom instructions |
| Change selected text | None | Optional hotkey: speak an instruction for the selected text |
| Developer mode | Off | Spoken symbols and case commands, no automatic capital/period (Apps tab) |
| Rules for apps | None | Per-app cleanup, style, translation, Developer mode (Apps tab) |
| Show words while you speak | Off | Live preview in the overlay (Appearance) |
| AI provider | OpenAI | OpenAI, Ollama, LM Studio, or any OpenAI-compatible server (address, model, key) |

## Logging

Controlled via `VITE_LOG_LEVEL` environment variable:

```bash
# Show all logs during development (default in dev mode)
VITE_LOG_LEVEL=debug cargo tauri dev

# Only warnings and errors (default in production)
VITE_LOG_LEVEL=warn cargo tauri dev

# Silence all logs
VITE_LOG_LEVEL=silent cargo tauri dev
```

## License

Voki is free software: you can redistribute it and/or modify it under the terms of the [GNU General Public License v3](LICENSE) or (at your option) any later version. Third-party components keep their own licenses (whisper.cpp MIT, Vulkan loader Apache 2.0, Poppins and Yuji Boku OFL 1.1). Speech models are downloaded from their authors under their own licenses.

Official builds are signed with Voki's update key, which isn't part of this repository: builds you make yourself install and run, but can't be updated through Voki's updater.
