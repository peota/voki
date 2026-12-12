<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/voki-lockup-light.svg">
  <img src=".github/assets/voki-lockup-dark.svg" alt="Voki" width="300">
</picture>

**Type with your voice.**

Hold a key, say it, and the text lands wherever you were typing.<br>
Free speech-to-text that runs on your own computer.

<a href="https://github.com/peota/voki-releases/releases/latest"><img src="https://img.shields.io/badge/Download_Voki-6e86ff?style=for-the-badge&logo=github&logoColor=white" alt="Download Voki" height="36"></a>

Windows · macOS (beta) &nbsp;|&nbsp; [Features](#features) · [Themes](#six-themes-for-the-overlay) · [Download](#download) · [Getting started](#getting-started) · [Privacy](#privacy) · [FAQ](#faq) · [Build from source](#build-from-source)

[![Latest release](https://img.shields.io/github/v/release/peota/voki-releases?label=release&color=6e86ff)](https://github.com/peota/voki-releases/releases/latest)
[![Downloads](https://img.shields.io/github/downloads/peota/voki-releases/total?color=6e86ff)](https://github.com/peota/voki-releases/releases)
[![Built with Tauri](https://img.shields.io/badge/built_with-Tauri_2-24c8db)](https://tauri.app)

<br>

<img src=".github/assets/tour.gif" alt="A Windows desktop with chat, mail, an assistant and notes open. The camera pushes in on the chat box while F2 is held and Voki's recording pill listens; the spoken message is pasted and sent. It pans to mail and to the assistant, where a reply and a prompt are dictated the same way. Then Wi-Fi is switched off in Quick Settings and a note is still dictated: no internet, still works. Ends on Voki: Type with your voice. Free, no account, runs on your computer so your audio never leaves it." width="100%">

</div>

---

You know what you want to say long before your fingers catch up. Hold your hotkey, talk, and let go. Voki turns your speech into text on your own GPU, copies it, and pastes it into the app you were in: an email, a chat, a document, or a prompt for your AI assistant.

There's no account and no subscription. Your voice stays on your computer unless you choose the cloud engine.

## Features

<table>
<tr>
<td width="50%" valign="top">
<img src=".github/assets/recording.png" alt="Voki's Recording settings: the push-to-talk hotkey, hold or toggle mode, microphone and focus mode">
<h3>Hold a key, talk, done</h3>
Push-to-talk with any hotkey, held down or toggled. Voki pastes the text straight into the app you're in, or only copies it if you prefer. Switch anytime with <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>V</kbd>.
</td>
<td width="50%" valign="top">
<img src=".github/assets/speech.png" alt="Voki's Speech settings: the languages you speak, how each dictation picks its language, and on-device or cloud transcription">
<h3>Private, and fast on your GPU</h3>
Whisper runs on your own machine, accelerated by your graphics card (Vulkan on Windows, Metal on macOS). Pick a model from Base to Large v3 Turbo, or one made for a single language. Prefer the cloud? Deepgram Nova-3 is one switch away.
</td>
</tr>
<tr>
<td width="50%" valign="top">
<img src=".github/assets/ai.png" alt="Voki's AI settings: Light cleanup, translation into English, ready with OpenAI, and change selected text by voice">
<h3>Clean text, in any language</h3>
Optional AI cleanup fixes punctuation and drops the "um"s, or rewrites in a style you choose. Speak in one language and paste in another. Use your own OpenAI key, another service, or an AI running on your own computer (Ollama, LM Studio).
</td>
<td width="50%" valign="top">
<img src=".github/assets/appearance.png" alt="Voki's Appearance settings: six overlay themes and a row of two-tone color swatches">
<h3>Make it yours</h3>
Choose how the recording overlay looks and give it one of seven two-tone colors, from Sakura Dusk to Royal Gold. Drag the overlay anywhere on screen.
</td>
</tr>
</table>

## Six themes for the overlay

<img src=".github/assets/themes.png" alt="The six overlay themes while someone talks: Equalizer, Live Wire, Awakened (glowing anime eyes), Manga Eye (a torn manga panel), Particle Globe and Ki Charge (an anime energy ball)" width="100%">

Every theme follows your voice as you talk. Equalizer is a live spectrum, Live Wire is a crackling bolt, and Awakened is a pair of glowing anime eyes. The last three replace the pill altogether: Manga Eye tears open a manga panel, Particle Globe is a sphere of light, and Ki Charge is an anime energy ball. They also show translating and copying in their own style.

### And the rest

- **Checked from the start.** The first run has you try a dictation and checks your hotkey, microphone, speech engine and pasting, with a fix for anything that doesn't work. Run it again anytime from Settings → About, along with a short tour.
- **Your languages.** About 100 languages. List the ones you speak (Voki finds them on your computer), and it picks the one you're speaking or follows your keyboard. Right-to-left and mixed text come out exactly as said, and Hebrew has its own model, Hebrew Turbo by ivrit.ai.
- **Never loses a word.** The first word isn't cut off, <kbd>Esc</kbd> cancels, and your clipboard is put back after pasting.
- **History.** Your recent dictations, ready to copy again or retry with a bigger model. A hotkey pastes the last one again.
- **Your words.** A dictionary for names and jargon, and replacements like "btw" → "by the way".
- **Change selected text by voice.** Select text, hold a hotkey and say "make it shorter" or "translate to French".
- **Made for each app.** Rules per app, and a Developer mode that turns "open paren" or "camel case user name" into code and keeps terminals to one line.
- **Ready when you are.** The model warms up in the background, so even the first dictation is quick.
- **Focus mode.** Lowers your other audio while you record.
- **Light on your computer.** A small native app that lives in the tray and stays out of the way.
- **Updates itself.** Voki checks every few hours (or only when you ask); install from the tray when it suits you, or next time Voki starts.

## Download

Get the latest version from the [releases page](https://github.com/peota/voki-releases/releases/latest).

| Platform              | File                         |
| --------------------- | ---------------------------- |
| Windows               | `Voki_x.y.z_x64-setup.exe`   |
| macOS (Apple Silicon), beta | `Voki_x.y.z_aarch64.dmg` |
| macOS (Intel), beta   | `Voki_x.y.z_x64.dmg`         |

Windows users can also install it with [winget](https://learn.microsoft.com/windows/package-manager/) once it's listed: `winget install Peota.Voki`.

<details>
<summary><b>First launch: the builds aren't code-signed yet</b></summary>
<br>

- **Windows:** SmartScreen may warn about an unknown publisher. Click **More info → Run anyway**.
- **macOS:** right-click Voki and choose **Open**. On macOS 15 and later, try to open it once, then go to **System Settings → Privacy & Security** and click **Open Anyway**. Or run:
  ```sh
  xattr -dr com.apple.quarantine /Applications/Voki.app
  ```

</details>

## Getting started

1. Install Voki. The welcome screen opens.
2. Check your languages (Voki starts with the ones on your computer) and pick a speech engine: on this device (free, offline; Voki downloads a model chosen for your main language) or cloud (Deepgram, needs an API key).
3. Try a dictation right there: hold your hotkey (<kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>Space</kbd> by default), talk, and let go. Voki checks that everything works, then offers a short tour.
4. From then on, click into any text box, hold your hotkey and talk. Press <kbd>Esc</kbd> to cancel.

Voki lives in the tray; open Settings from there.

## Privacy

Your voice is transcribed on your computer, and nothing leaves it unless you turn on the cloud engine or an AI service. No account, no analytics. Details in [PRIVACY.md](PRIVACY.md), and in the app under **Settings → About**.

## FAQ

<details>
<summary><b>Is it really free?</b></summary>
<br>
Yes: no account, no subscription, no limits. Optional cloud services (Deepgram, OpenAI) use your own keys and bill you directly.
</details>

<details>
<summary><b>Why does Windows or macOS warn me when I install it?</b></summary>
<br>
The installers aren't code-signed yet, so the system doesn't know the publisher. Updates are verified with Voki's own signature. See "First launch" under <a href="#download">Download</a>.
</details>

<details>
<summary><b>Does it need a graphics card?</b></summary>
<br>
No. A GPU makes it much faster (Vulkan on Windows, Metal on Mac); without one Voki uses the CPU. On CPU, pick the Base or Small model.
</details>

<details>
<summary><b>Which apps does it work in?</b></summary>
<br>
Any app with a text field. Apps running as administrator only accept the paste if Voki runs as administrator too; otherwise the text stays on your clipboard.
</details>

<details>
<summary><b>Where are my files, and how do I remove Voki?</b></summary>
<br>
Settings, history and models are in <code>%LOCALAPPDATA%\com.sahar.voki</code> and <code>%APPDATA%\com.sahar.voki</code> on Windows (<code>~/Library/Application Support/com.sahar.voki</code> on Mac). Uninstall from Windows Settings → Apps, and delete those folders to remove everything.
</details>

## Feedback

Found a bug or have an idea? [Open an issue](https://github.com/peota/voki/issues/new). In Voki, **Settings → About → Copy version info** copies what helps.

If Voki saves you some typing, a ⭐ helps other people find it. To hear about new versions, choose **Watch → Custom → Releases**.

## Build from source

Voki is a [Tauri 2](https://tauri.app) app: Rust (whisper.cpp through whisper-rs) with a React and TypeScript interface.

You need:

- [Node.js](https://nodejs.org/) 18 or later and the [Rust](https://rustup.rs/) toolchain
- [LLVM/Clang](https://releases.llvm.org/) and [CMake](https://cmake.org/), to build whisper.cpp
- On Windows, the [Vulkan SDK](https://vulkan.lunarg.com/) for GPU speed-up

On Windows:

```bash
winget install Rustlang.Rustup LLVM.LLVM Kitware.CMake KhronosGroup.VulkanSDK
export LIBCLANG_PATH="C:/Program Files/LLVM/bin"   # add to your shell profile
```

Then:

```bash
npm install
npm run tauri dev      # run it
npm run tauri build    # build an installer (lands in .t/release/bundle/)
```

`http://localhost:1420/preview.html` (while `npm run tauri dev` runs) shows the Settings window in a normal browser with the backend mocked, which is the quickest way to work on the interface. Tests: `npm test` and `cd src-tauri && cargo test --lib`.

[CONTRIBUTING.md](CONTRIBUTING.md) explains how to send a change, and [CLAUDE.md](CLAUDE.md) describes the architecture in detail.

## License

Voki is free software under the [GNU General Public License v3](LICENSE) or (at your option) any later version. Third-party components keep their own licenses (whisper.cpp MIT, Vulkan loader Apache 2.0, Poppins and Yuji Boku OFL 1.1), and speech models are downloaded from their authors under their own licenses.

Official releases are signed with Voki's update key, which isn't in this repository: builds you make yourself run normally but can't be updated through Voki's updater.
