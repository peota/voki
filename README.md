<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/voki-lockup-light.svg">
  <img src=".github/assets/voki-lockup-dark.svg" alt="Voki" width="180">
</picture>

**Type with your voice.**

Hold a key, say it, and the text lands wherever you were typing.<br>
Free speech-to-text that runs on your own computer.

<a href="https://github.com/peota/voki/releases/latest"><img src="https://img.shields.io/badge/Download_Voki-6e86ff?style=for-the-badge&logo=github&logoColor=white" alt="Download Voki" height="36"></a>

Windows · macOS (beta) &nbsp;|&nbsp; [Features](#features) · [Download](#download) · [Privacy](#privacy) · [FAQ](docs/FAQ.md) · [Build from source](BUILD.md)

[![Latest release](https://img.shields.io/github/v/release/peota/voki?label=release&color=6e86ff)](https://github.com/peota/voki/releases/latest)
[![Downloads](https://img.shields.io/github/downloads/peota/voki/total?color=6e86ff)](https://github.com/peota/voki/releases)
[![License: GPL-3.0](https://img.shields.io/github/license/peota/voki?color=6e86ff)](LICENSE)

<br>

<img src=".github/assets/tour.gif" alt="Voki in four apps. In a code editor&#39;s AI chat panel, a chat and an email, Voki&#39;s recording pill listens while someone speaks, then the sentence appears in the app&#39;s text field and the pill shows Pasted: Why does this return NaN when the list is empty? Running late, start without me. Thanks, I&#39;ll review it tonight. Then a reply to a Spanish message: the pill says Translating, and the reply appears in Spanish: ¡Claro! Yo llevo el postre. Ends on Voki: Type with your voice." width="100%">

</div>

## How it works

1. Hold your hotkey (<kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>Space</kbd>, or any keys you choose) and talk.
2. Let go. Voki turns what you said into text on your own computer.
3. The text is pasted where your cursor was: an email, a chat, a document, a prompt for your AI assistant.

## Features

- **Private by default.** Whisper runs on your machine, on your graphics card or CPU, and works offline. No account, no analytics. A cloud engine (Deepgram) is there if you want it.
- **Your languages.** About 100 of them. Voki picks the one you're speaking or follows your keyboard, and right-to-left or mixed text comes out exactly as said. Hebrew has its own model, Hebrew Turbo by ivrit.ai.
- **Clean text.** Optional AI cleanup drops the "um"s and fixes punctuation, or rewrites in the style you pick. Use OpenAI, another service, or an AI that runs on your computer (Ollama, LM Studio).
- **Speak one language, type another.** Talk in your own language and Voki types it in the language you choose, through the same AI.
- **Change selected text by voice.** Select text, hold a hotkey and say "make it shorter" or "translate to French".
- **Your words.** A dictionary for names and jargon, and replacements like "btw" → "by the way".
- **Made for each app.** Rules per app, and a Developer mode that turns "open paren" into `(`.
- **Nothing gets lost.** <kbd>Esc</kbd> cancels, your clipboard is put back after pasting, and recent dictations wait in History.

The recording overlay follows your voice. Pick one of six themes and one of seven colors:

<p align="center"><img src=".github/assets/themes.png" alt="The six overlay themes while someone talks: Equalizer, Live Wire, Awakened (glowing anime eyes), Manga Eye (a torn manga panel), Particle Globe and Ki Charge (an anime energy ball)" width="80%"></p>

## Download

Get the latest version from the [releases page](https://github.com/peota/voki/releases/latest).

| Platform | File |
| --- | --- |
| Windows | `Voki_x.y.z_x64-setup.exe` |
| macOS, Apple Silicon (beta) | `Voki_x.y.z_aarch64.dmg` |
| macOS, Intel (beta) | `Voki_x.y.z_x64.dmg` |

<details>
<summary>The builds aren't code-signed yet: what to click on first launch</summary>
<br>

- **Windows:** SmartScreen may warn about an unknown publisher. Click **More info → Run anyway**.
- **macOS:** right-click Voki and choose **Open**. On macOS 15 and later, open it once, then go to **System Settings → Privacy & Security** and click **Open Anyway**.

</details>

The first run picks your languages and a speech model, then has you try a dictation to check that everything works. After that, Voki waits in the tray.

## Privacy

Your voice is transcribed on your computer and nothing leaves it, unless you turn on the cloud engine or an AI service. [PRIVACY.md](PRIVACY.md) lists exactly what goes where, and so does **Settings → About** in the app.

## Help and feedback

Questions about setup, apps and files are answered in the [FAQ](docs/FAQ.md). Found a bug or have an idea? [Open an issue](https://github.com/peota/voki/issues/new); **Settings → About → Copy version info** copies what helps.

If Voki saves you some typing, a ⭐ helps other people find it.

## Contributing

[BUILD.md](BUILD.md) explains how to build Voki, and [CONTRIBUTING.md](CONTRIBUTING.md) how to send a change.

## License

Free software under the [GNU General Public License v3](LICENSE) or any later version. Third-party components keep their own licenses.
