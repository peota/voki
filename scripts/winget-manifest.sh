#!/usr/bin/env bash
# Writes the winget manifest for a published release, ready to submit to
# microsoft/winget-pkgs (see docs/distribution.md).
#
#   scripts/winget-manifest.sh 1.1.0 [out-dir]
#
# Downloads the public installer to hash it. out-dir defaults to
# ../voki-releases/winget; the files land in manifests/p/Peota/Voki/<version>/.
set -euo pipefail

VERSION="${1:?usage: scripts/winget-manifest.sh <version> [out-dir]}"
OUT_ROOT="${2:-$(cd "$(dirname "$0")/.." && pwd)/../voki-releases/winget}"
ID="Peota.Voki"
REPO="peota/voki-releases"
INSTALLER="Voki_${VERSION}_x64-setup.exe"
URL="https://github.com/${REPO}/releases/download/v${VERSION}/${INSTALLER}"
DIR="${OUT_ROOT}/manifests/p/Peota/Voki/${VERSION}"
MANIFEST_VERSION="1.9.0"

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
echo "Downloading ${URL}"
curl -fsSL -o "$tmp/$INSTALLER" "$URL"
SHA="$(sha256sum "$tmp/$INSTALLER" | cut -d' ' -f1 | tr '[:lower:]' '[:upper:]')"
DATE="$(gh release view "v${VERSION}" --repo "$REPO" --json publishedAt -q '.publishedAt[0:10]' 2>/dev/null || date +%F)"

mkdir -p "$DIR"

cat > "$DIR/${ID}.yaml" <<EOF
# yaml-language-server: \$schema=https://aka.ms/winget-manifest.version.${MANIFEST_VERSION}.schema.json
PackageIdentifier: ${ID}
PackageVersion: ${VERSION}
DefaultLocale: en-US
ManifestType: version
ManifestVersion: ${MANIFEST_VERSION}
EOF

cat > "$DIR/${ID}.installer.yaml" <<EOF
# yaml-language-server: \$schema=https://aka.ms/winget-manifest.installer.${MANIFEST_VERSION}.schema.json
PackageIdentifier: ${ID}
PackageVersion: ${VERSION}
InstallerLocale: en-US
InstallerType: nullsoft
Scope: user
InstallModes:
- interactive
- silent
- silentWithProgress
UpgradeBehavior: install
ReleaseDate: ${DATE}
Installers:
- Architecture: x64
  InstallerUrl: ${URL}
  InstallerSha256: ${SHA}
ManifestType: installer
ManifestVersion: ${MANIFEST_VERSION}
EOF

cat > "$DIR/${ID}.locale.en-US.yaml" <<EOF
# yaml-language-server: \$schema=https://aka.ms/winget-manifest.defaultLocale.${MANIFEST_VERSION}.schema.json
PackageIdentifier: ${ID}
PackageVersion: ${VERSION}
PackageLocale: en-US
Publisher: Peota
PublisherUrl: https://github.com/peota
PublisherSupportUrl: https://github.com/${REPO}/issues
PrivacyUrl: https://github.com/${REPO}/blob/main/PRIVACY.md
PackageName: Voki
PackageUrl: https://github.com/${REPO}
License: Proprietary (free to use)
LicenseUrl: https://github.com/peota/voki/blob/master/LICENSE
ShortDescription: Type with your voice. Hold a key, speak, and the text is pasted where you were typing.
Description: |-
  Voki is push-to-talk speech-to-text for Windows. Hold a hotkey, talk, and let go: Voki
  transcribes on your own computer with Whisper (GPU-accelerated), then pastes the text into
  the app you were in. It handles many languages, including Hebrew, right-to-left and mixed text.
  Optional: Deepgram cloud transcription, AI cleanup and translation with OpenAI or a local
  server (Ollama, LM Studio), app rules and a Developer mode. No account, no analytics.
Moniker: voki
Tags:
- dictation
- speech-to-text
- transcription
- voice-typing
- whisper
- hebrew
ReleaseNotesUrl: https://github.com/${REPO}/releases/tag/v${VERSION}
ManifestType: defaultLocale
ManifestVersion: ${MANIFEST_VERSION}
EOF

echo "Wrote ${DIR}"
echo "Check: winget validate --manifest \"${DIR}\""
