# Privacy

Voki is built to keep what you say on your computer. There is no account, no analytics and no
tracking, and Voki has no server of its own. In the app, **Settings → About → What leaves your
computer** shows the same list for your current settings.

## What stays on your computer

- **Your voice**, with the default on-device engine. Whisper transcribes it locally.
- **History**: your recent dictations, kept for the time you choose (7 days by default, or never).
  Recordings for Retry stay in memory and are gone when Voki quits.
- **Your settings, dictionary and app rules.**
- **API keys**: on Windows in Credential Manager. On macOS (beta) in Voki's settings file, until
  the app is signed.

## What leaves it, and only when you choose it

| What | Where it goes | When |
| --- | --- | --- |
| Your voice | Deepgram | Only with the **Cloud** engine (Settings → Speech), with your Deepgram key |
| Your text | The AI service you set up: OpenAI, another service, or a server on your own computer (Ollama, LM Studio) | Only when AI cleanup, translation or "change selected text" is on (Settings → AI) |

Those services handle the data under their own terms and your own account. Voki sends them only
the dictation or selected text being worked on, plus your dictionary words and the instructions
for the task.

## What Voki downloads

- **Speech models** from Hugging Face, when you choose one. Each download is checked against a
  known fingerprint (SHA-256) before it's used.
- **Updates** from GitHub: Voki checks for a new version at launch and every few hours, or only when
  you click Check for updates (Settings → About). Updates are verified with Voki's signature before
  they install.

These requests send nothing about you beyond what any download does (your IP address, to GitHub
and Hugging Face).

## Requests to this computer

The AI cleanup card in the first-run tour checks whether Ollama or LM Studio is running on this
computer (127.0.0.1 only). Requests to apps on this computer never go through a proxy.

## Questions

[Open an issue](https://github.com/peota/voki/issues/new).
