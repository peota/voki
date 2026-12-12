# Security

## Reporting a vulnerability

Please don't open a public issue for a security problem. Use GitHub's
[private vulnerability reporting](https://github.com/peota/voki/security/advisories/new) instead.
You'll get a reply as soon as possible.

## How updates are protected

Voki's updater installs only releases signed with Voki's update key (minisign, checked against
`plugins.updater.pubkey` in `src-tauri/tauri.conf.json`). The private key is not in this repository
and never will be. Builds you make yourself run normally but can't be updated through Voki's
updater.

Speech models are checked against pinned SHA-256 fingerprints before use (`ModelDef.sha256` in
`src-tauri/src/whisper.rs`).

## What Voki sends

On-device transcription sends nothing. Audio or text goes to a cloud service only when the user sets
one up (Deepgram, or an AI service), and requests to apps on the same computer (Ollama, LM Studio)
never use a proxy. Details: [PRIVACY.md](https://github.com/peota/voki-releases/blob/main/PRIVACY.md),
and in the app under Settings → About → What leaves your computer.
