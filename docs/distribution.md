# Distribution

How Voki reaches people, and what's still open. Decisions from 2026-12-12: no code signing for
now, macOS is beta. The source is open under GPL-3.0 (`LICENSE`, shown by the installer) in `peota/voki`.

## Channels

- **GitHub releases** on `peota/voki`. `scripts/release.sh` publishes the
  Windows installer and `latest.json`; `build-macos.yml` adds the `.dmg`s. The app's updater and
  version gate read `latest.json` there.
- **winget** (Windows Package Manager). After a release:
  1. `scripts/winget-manifest.sh X.Y.Z` writes `winget/manifests/p/Peota/Voki/X.Y.Z/`
     (it downloads the public installer to hash it).
  2. `winget validate --manifest <that folder>` must say "Manifest validation succeeded".
  3. Optional: `winget install --manifest <that folder>` on a test machine.
  4. Fork `microsoft/winget-pkgs`, copy the folder to the same path there, and open a pull
     request. Or use `wingetcreate submit <folder>`. Microsoft's pipeline scans the installer;
     an unsigned installer can be flagged or sent to manual review.
  5. Later versions: the same steps with the new version folder.
- **Microsoft Store**: not yet. It needs an MSIX package (or the Store's support for unpacked
  NSIS installers) and a developer account.

## Signing (not set up)

- **Windows:** without an Authenticode signature SmartScreen warns on install ("More info → Run
  anyway") and Smart App Control can block it. The cheapest route is Azure Trusted Signing
  (about $10/month): set `bundle.windows.signCommand` in `tauri.conf.json` to the
  `trusted-signing-cli` command and add its credentials to the release environment.
- **macOS:** unsigned builds need right-click → Open (or Privacy & Security → Open Anyway), and
  each update may ask for Accessibility again. Signing needs an Apple Developer account ($99/year),
  a Developer ID certificate and notarization in `build-macos.yml` (`APPLE_CERTIFICATE`,
  `APPLE_SIGNING_IDENTITY`, `APPLE_ID`, `APPLE_PASSWORD`, `APPLE_TEAM_ID`). Once signed, move API
  keys to the Keychain (`secrets.rs`; an unsigned app's Keychain entry asks for the password after
  every update, which is why macOS keeps them in the settings file today).

## The update signature

Separate from code signing: every installer and app archive is signed with the Tauri updater key
(`~/.tauri/voki.key`, password in `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`), and the app refuses an
update whose signature doesn't match `plugins.updater.pubkey`. Losing the key means installed
copies can't update; keep a backup.

## Public docs

`README.md` and `PRIVACY.md` here are what users read. Update them when a release changes what
Voki does or what leaves the computer. `peota/voki` was `peota/voki-releases`: GitHub redirects
the old name (installs before 1.1.1 check for updates there), so never reuse that name.
