#!/usr/bin/env bash
set -euo pipefail

# ─── Environment check ───────────────────────────────────────────────────────
# On Windows, this script must run under Git Bash (MINGW/MSYS), not WSL.
# WSL cannot invoke native Windows tools (node, npm, cargo, gh) reliably.
if grep -qiE '(microsoft|wsl)' /proc/version 2>/dev/null; then
  echo "ERROR: This script must be run with Git Bash, not WSL." >&2
  echo "  Run:  & 'C:\\Program Files\\Git\\bin\\bash.exe' scripts/release.sh" >&2
  exit 1
fi

# ─── Resolve Windows tools on PATH ───────────────────────────────────────────
if [[ -d "/c/Windows" ]]; then
  for _d in "/c/Program Files/nodejs" \
            "/c/Program Files/Git/bin" \
            "/c/Program Files/GitHub CLI" \
            "/c/Program Files/CMake/bin" \
            "/c/Program Files/LLVM/bin"; do
    [[ -d "$_d" ]] && export PATH="$_d:$PATH"
  done
  if [[ -z "${LIBCLANG_PATH:-}" && -d "/c/Program Files/LLVM/bin" ]]; then
    export LIBCLANG_PATH="C:/Program Files/LLVM/bin"
  fi
  # Vulkan SDK is required to build whisper.cpp's GPU backend (Windows only).
  if [[ -z "${VULKAN_SDK:-}" ]]; then
    _vk=$(ls -d /c/VulkanSDK/*/ 2>/dev/null | sort -V | tail -1)
    [[ -n "$_vk" ]] && export VULKAN_SDK="$(cygpath -m "$_vk")"
    unset _vk
  fi
  [[ -n "${VULKAN_SDK:-}" ]] || { echo "ERROR: Vulkan SDK not found. Install: winget install KhronosGroup.VulkanSDK" >&2; exit 1; }
  export PATH="$(cygpath -u "$VULKAN_SDK")/Bin:$PATH"
fi
export PATH="$HOME/.cargo/bin:$PATH"
unset _d

# ─── Colors ────────────────────────────────────────────────────────────────────
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
CYAN='\033[0;36m'
BOLD='\033[1m'
NC='\033[0m' # No Color

info()  { echo -e "${CYAN}ℹ${NC}  $*"; }
ok()    { echo -e "${GREEN}✔${NC}  $*"; }
warn()  { echo -e "${YELLOW}⚠${NC}  $*"; }
err()   { echo -e "${RED}✖${NC}  $*" >&2; }
fatal() { err "$@"; exit 1; }

# ─── Detect repo root & OWNER/REPO ────────────────────────────────────────────
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$REPO_ROOT"

REMOTE_URL=$(git remote get-url origin 2>/dev/null || true)
if [[ -z "$REMOTE_URL" ]]; then
  fatal "No git remote 'origin' found"
fi
# Extract OWNER/REPO from SSH or HTTPS URL
OWNER_REPO=$(echo "$REMOTE_URL" | sed -E 's#.*[:/]([^/]+/[^/.]+)(\.git)?$#\1#')
info "Repository: ${BOLD}$OWNER_REPO${NC}"

# ─── Current version ──────────────────────────────────────────────────────────
CURRENT_VERSION=$(node -p "require('./package.json').version")
info "Current version: ${BOLD}v${CURRENT_VERSION}${NC}"

# ─── Reset mode ───────────────────────────────────────────────────────────────
if [[ "${1:-}" == "--reset" ]]; then
  RESET_VERSION="${2:-}"
  if [[ -z "$RESET_VERSION" ]]; then
    fatal "Usage: $0 --reset <version>  (e.g. $0 --reset 0.2.0)"
  fi

  TAG="v${RESET_VERSION}"
  echo ""
  warn "Reset mode: will delete release & tag for ${BOLD}${TAG}${NC}"
  echo ""

  # Delete GitHub release
  if gh release view "$TAG" --repo "$OWNER_REPO" &>/dev/null; then
    info "Deleting GitHub release ${TAG}..."
    gh release delete "$TAG" --repo "$OWNER_REPO" --yes --cleanup-tag
    ok "GitHub release deleted"
  else
    warn "No GitHub release found for ${TAG}"
  fi

  # Delete local tag
  if git tag -l "$TAG" | grep -q "$TAG"; then
    git tag -d "$TAG" 2>/dev/null || true
    ok "Local tag deleted"
  fi

  # Delete remote tag
  if git ls-remote --tags origin "refs/tags/${TAG}" | grep -q "$TAG"; then
    git push origin --delete "$TAG" 2>/dev/null || true
    ok "Remote tag deleted"
  fi

  # Revert version in files to CURRENT_VERSION (what's already in package.json)
  # If the version was bumped, CURRENT_VERSION reflects the bumped version.
  # User should specify what to revert to, or we use the version before the bump.
  REVERT_TO="${3:-$CURRENT_VERSION}"
  if [[ "$REVERT_TO" == "$RESET_VERSION" ]]; then
    echo ""
    read -rp "$(echo -e "${YELLOW}Revert version to (current is ${RESET_VERSION}):${NC} ")" REVERT_TO
    [[ -z "$REVERT_TO" ]] && fatal "No version specified"
  fi

  info "Reverting version to ${BOLD}v${REVERT_TO}${NC} in all files..."
  sed -i "s/\"version\": \"${RESET_VERSION}\"/\"version\": \"${REVERT_TO}\"/" package.json
  sed -i "s/\"version\": \"${RESET_VERSION}\"/\"version\": \"${REVERT_TO}\"/" src-tauri/tauri.conf.json
  sed -i "s/^version = \"${RESET_VERSION}\"/version = \"${REVERT_TO}\"/" src-tauri/Cargo.toml
  ok "Version reverted to v${REVERT_TO}"

  echo ""
  ok "Reset complete. You can now re-run the release script."
  exit 0
fi

# ─── Pre-flight checks ────────────────────────────────────────────────────────
SIGNING_KEY="$HOME/.tauri/voki.key"
if [[ ! -f "$SIGNING_KEY" ]]; then
  fatal "Signing key not found at ${SIGNING_KEY}\nRun: npm run tauri signer generate -- -w ~/.tauri/voki.key"
fi

if ! command -v gh &>/dev/null; then
  fatal "'gh' CLI not found. Install: https://cli.github.com"
fi

if ! gh auth status &>/dev/null; then
  fatal "'gh' CLI not authenticated. Run: gh auth login"
fi

# ─── Flags (non-interactive mode) ─────────────────────────────────────────────
# Any value not given as a flag is prompted for. With --yes, nothing is prompted:
# missing notes default to "Release vX.Y.Z", missing min version to 0.0.0, and the
# signing key password comes from $TAURI_SIGNING_PRIVATE_KEY_PASSWORD (empty if unset).
#
#   scripts/release.sh --version 0.18.0 --notes-file notes.md --min-version 0.0.0 --yes
NEW_VERSION=""
RELEASE_NOTES=""
MIN_VERSION=""
ASSUME_YES=false
while [[ $# -gt 0 ]]; do
  case "$1" in
    --version)      NEW_VERSION="${2:?--version needs a value}"; shift 2 ;;
    --notes)        RELEASE_NOTES="${2:?--notes needs a value}"; shift 2 ;;
    --notes-file)   [[ -f "${2:?--notes-file needs a path}" ]] || fatal "Notes file not found: $2"
                    RELEASE_NOTES="$(cat "$2")"; shift 2 ;;
    --min-version)  MIN_VERSION="${2:?--min-version needs a value}"; shift 2 ;;
    -y|--yes)       ASSUME_YES=true; shift ;;
    *)              fatal "Unknown argument: $1" ;;
  esac
done

# ─── Prompt for anything not passed as a flag ─────────────────────────────────
if [[ -z "$NEW_VERSION" ]]; then
  $ASSUME_YES && fatal "--yes requires --version"
  echo ""
  read -rp "$(echo -e "${CYAN}New version${NC} (current ${CURRENT_VERSION}): ")" NEW_VERSION
  [[ -z "$NEW_VERSION" ]] && fatal "No version entered"
fi
[[ "$NEW_VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || fatal "Version must look like X.Y.Z (got '${NEW_VERSION}')"
[[ "$NEW_VERSION" == "$CURRENT_VERSION" ]] && fatal "New version equals current version (${CURRENT_VERSION})"

if [[ -z "$RELEASE_NOTES" ]] && ! $ASSUME_YES; then
  read -rp "$(echo -e "${CYAN}Release notes${NC}: ")" RELEASE_NOTES
fi
[[ -z "$RELEASE_NOTES" ]] && RELEASE_NOTES="Release v${NEW_VERSION}"

if [[ -z "$MIN_VERSION" ]] && ! $ASSUME_YES; then
  read -rp "$(echo -e "${CYAN}Minimum required version${NC} (Enter for no restriction): ")" MIN_VERSION
fi
[[ -z "$MIN_VERSION" ]] && MIN_VERSION="0.0.0"

TAG="v${NEW_VERSION}"

if git rev-parse -q --verify "refs/tags/${TAG}" >/dev/null; then
  fatal "Tag ${TAG} already exists locally. Use --reset ${NEW_VERSION} first if re-releasing."
fi

# ─── Confirmation ─────────────────────────────────────────────────────────────
echo ""
echo -e "${BOLD}Release Summary${NC}"
echo -e "  Version:     ${GREEN}${CURRENT_VERSION}${NC} → ${GREEN}${NEW_VERSION}${NC}"
echo -e "  Tag:         ${TAG}"
echo -e "  Notes:       ${RELEASE_NOTES}"
echo -e "  minVersion:  ${MIN_VERSION}"
echo -e "  Repo:        ${OWNER_REPO}"
echo ""
if ! $ASSUME_YES; then
  read -rp "$(echo -e "${YELLOW}Proceed? [y/N]${NC} ")" CONFIRM
  [[ "$CONFIRM" != "y" && "$CONFIRM" != "Y" ]] && { info "Aborted."; exit 0; }
fi

# ─── Bump version in all files ────────────────────────────────────────────────
info "Bumping version to ${NEW_VERSION}..."
sed -i "s/\"version\": \"${CURRENT_VERSION}\"/\"version\": \"${NEW_VERSION}\"/" package.json
sed -i "s/\"version\": \"${CURRENT_VERSION}\"/\"version\": \"${NEW_VERSION}\"/" src-tauri/tauri.conf.json
sed -i "s/^version = \"${CURRENT_VERSION}\"/version = \"${NEW_VERSION}\"/" src-tauri/Cargo.toml
ok "Version bumped in package.json, tauri.conf.json, Cargo.toml"

# ─── Build ─────────────────────────────────────────────────────────────────────
info "Building release (this may take a few minutes)..."
export TAURI_SIGNING_PRIVATE_KEY
TAURI_SIGNING_PRIVATE_KEY=$(cat "$SIGNING_KEY")
if [[ -z "${TAURI_SIGNING_PRIVATE_KEY_PASSWORD+set}" ]]; then
  if $ASSUME_YES; then
    TAURI_SIGNING_PRIVATE_KEY_PASSWORD=""
  else
    read -rsp "$(echo -e "${CYAN}Signing key password${NC}: ")" TAURI_SIGNING_PRIVATE_KEY_PASSWORD
    echo ""
  fi
fi
export TAURI_SIGNING_PRIVATE_KEY_PASSWORD

npm run tauri build
ok "Build complete"

# ─── Locate artifacts ─────────────────────────────────────────────────────────
BUNDLE_DIR=".t/release/bundle"  # cargo target-dir, see src-tauri/.cargo/config.toml

# Find the NSIS installer and its .sig for the current version
NSIS_INSTALLER=$(find "$BUNDLE_DIR/nsis" -name "*${NEW_VERSION}*.exe" -not -name "*.sig" | head -1)
NSIS_SIG="${NSIS_INSTALLER}.sig"

if [[ ! -f "$NSIS_INSTALLER" ]]; then
  fatal "NSIS installer not found in ${BUNDLE_DIR}/nsis/"
fi
if [[ ! -f "$NSIS_SIG" ]]; then
  fatal "Signature file not found: ${NSIS_SIG}"
fi

INSTALLER_NAME=$(basename "$NSIS_INSTALLER")
SIG_CONTENT=$(cat "$NSIS_SIG")

ok "Found installer: ${INSTALLER_NAME}"

# ─── Generate latest.json ─────────────────────────────────────────────────────
info "Generating latest.json..."
PUB_DATE="$(date -u +%Y-%m-%dT%H:%M:%SZ)"

# write_latest_json <repo> <output path>
# Built with node so quotes/newlines in the notes are escaped correctly.
write_latest_json() {
  V="$NEW_VERSION" N="$RELEASE_NOTES" D="$PUB_DATE" M="$MIN_VERSION" S="$SIG_CONTENT" \
  U="https://github.com/$1/releases/download/${TAG}/${INSTALLER_NAME}" \
  node -e '
    const e = process.env;
    const out = {
      version: e.V, notes: e.N, pub_date: e.D, minVersion: e.M,
      platforms: { "windows-x86_64": { signature: e.S, url: e.U } },
    };
    process.stdout.write(JSON.stringify(out, null, 2) + "\n");
  ' > "$2"
}

write_latest_json "$OWNER_REPO" "$BUNDLE_DIR/latest.json"
ok "latest.json generated"

# ─── Commit & tag ─────────────────────────────────────────────────────────────
info "Committing version bump..."
git add package.json src-tauri/tauri.conf.json src-tauri/Cargo.toml
git commit -m "release: v${NEW_VERSION}"
git tag "$TAG"
# Only this tag: never push every local tag (old ones point at history that is not public)
git push origin HEAD "refs/tags/${TAG}"
ok "Committed and tagged ${TAG}"

# ─── Create GitHub Release ────────────────────────────────────────────────────
info "Creating GitHub release..."
gh release create "$TAG" \
  --repo "$OWNER_REPO" \
  --title "v${NEW_VERSION}" \
  --notes "$RELEASE_NOTES" \
  "$NSIS_INSTALLER" \
  "$NSIS_SIG" \
  "$BUNDLE_DIR/latest.json"

ok "GitHub release created (source repo)!"

# ─── Publish to public releases repo ────────────────────────────────────────
PUBLIC_REPO="peota/voki-releases"
info "Publishing to public repo (${PUBLIC_REPO})..."

# Generate latest.json with public repo download URLs
PUBLIC_LATEST_DIR=$(mktemp -d)
write_latest_json "$PUBLIC_REPO" "$PUBLIC_LATEST_DIR/latest.json"

# Delete existing release on public repo if re-releasing
gh release delete "$TAG" --repo "$PUBLIC_REPO" --yes --cleanup-tag 2>/dev/null || true

gh release create "$TAG" \
  --repo "$PUBLIC_REPO" \
  --title "v${NEW_VERSION}" \
  --notes "$RELEASE_NOTES" \
  "$NSIS_INSTALLER" \
  "$NSIS_SIG" \
  "$PUBLIC_LATEST_DIR/latest.json"

rm -rf "$PUBLIC_LATEST_DIR"

ok "GitHub release created (public)!"

# ─── Trigger macOS CI build ──────────────────────────────────────────────────
info "Triggering macOS CI build..."
gh workflow run build-macos.yml \
  --repo "$OWNER_REPO" \
  -f version="$NEW_VERSION" \
  -f tag="$TAG"
ok "macOS build triggered (check Actions tab for progress)"

echo ""
echo -e "${GREEN}${BOLD}Release v${NEW_VERSION} published successfully!${NC}"
echo -e "  Private: https://github.com/${OWNER_REPO}/releases/tag/${TAG}"
echo -e "  Public:  https://github.com/${PUBLIC_REPO}/releases/tag/${TAG}"
echo -e "  macOS:   Building in CI — artifacts will be added automatically"
