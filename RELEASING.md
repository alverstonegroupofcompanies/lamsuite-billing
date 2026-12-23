# LamSuite Billing Desktop — Release & Auto-Updater Guide

This document outlines the complete build, signing, verification, and deployment lifecycle for the LamSuite Billing multi-platform desktop application.

---

## 1. Architecture Overview

The release pipeline builds, signs, and distributes auto-updating desktop packages across all supported client platforms from a single git version tag (`v*.*.*`).

```
                +---------------------------------------+
                |          Git Tag: vX.Y.Z              |
                +---------------------------------------+
                                   |
                +---------------------------------------+
                | validate-and-gate (Security & Version)|
                +---------------------------------------+
                                   |
                +---------------------------------------+
                |   create-release (Draft Release ID)   |
                +---------------------------------------+
                 /           |             |           \
+----------------+   +-------+-------+   +-+-----------+   +-------------------+
| Windows x64    |   | macOS ARM64   |   | macOS Intel |   | Linux x64 (Ubuntu)|
| NSIS & MSI     |   | Apple Silicon |   | x86_64 DMG  |   | AppImage, deb, rpm|
| + Minisign sig |   | + Tarball sig |   | + Tarball sig|  | + Tarball sig     |
+----------------+   +---------------+   +-------------+   +-------------------+
        \                    |             |                    /
         \                   |             |                   /
          +------------------+-------------+------------------+
                             |
             +-------------------------------+
             | Windows 7/8.1 Legacy Job      |
             | (Rust 1.75.0 + WebView2 109)  |
             +-------------------------------+
                             |
             +-------------------------------+
             | publish-release               |
             | Reconcile & Upload latest.json|
             | Undraft GitHub Release        |
             +-------------------------------+
                             |
             +-------------------------------+
             | verify-release Gate           |
             | Inspects all assets & URLs    |
             +-------------------------------+
                             |
             +-------------------------------+
             | deploy-updater                |
             | Sync to updates.DOMAIN via SSH|
             +-------------------------------+
```

---

## 2. GitHub Secrets Configuration

Set the following secrets under **Repository Settings -> Secrets and variables -> Actions**:

### A. Tauri Auto-Updater Signing (Required)
The pipeline supports both Tauri 1 and Tauri 2 secret naming conventions:

| Secret Name | Compatible Alias | Description |
| :--- | :--- | :--- |
| `TAURI_PRIVATE_KEY` | `TAURI_SIGNING_PRIVATE_KEY` | Minisign private key content (including untrusted comments). |
| `TAURI_KEY_PASSWORD` | `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | Passphrase used when generating the Minisign key. |

### B. Updates Server SSH Deployment (Required for Private Repos)
Because GitHub Releases on private repositories require authentication headers that client updaters cannot supply anonymously, update artifacts and manifests are synchronized to `https://updates.lamstonehealthcare.com/`:

| Secret Name | Description |
| :--- | :--- |
| `SSH_HOST` | Server IPv4 or hostname (`api.lamstonehealthcare.com`). |
| `SSH_USER` | Restricted deployment user (`deploy`). |
| `SSH_PRIVATE_KEY` | OpenSSH private key (ED25519 or RSA) with write access to `/opt/lamsuite/updates/`. |
| `SSH_PASSPHRASE` | *(Optional)* Passphrase if the SSH key is encrypted. |

### C. Apple Code Signing & Notarization (Optional)
If omitted, macOS builds succeed unsigned. Unsigned builds require users to right-click and choose *Open* or execute `xattr -d com.apple.quarantine /Applications/LamSuite\ Billing.app` on first run.

| Secret Name | Description |
| :--- | :--- |
| `APPLE_CERTIFICATE` | Base64-encoded Developer ID Application `.p12` certificate. |
| `APPLE_CERTIFICATE_PASSWORD` | Password for the `.p12` certificate. |
| `APPLE_SIGNING_IDENTITY` | Signing identity string (e.g. `Developer ID Application: Alverstone (...)`). |
| `APPLE_ID` | Apple Developer account email address. |
| `APPLE_PASSWORD` | App-specific password generated via appleid.apple.com. |
| `APPLE_TEAM_ID` | 10-character Apple Developer Team ID. |

---

## 3. Signing Key Management & Rotation

### Generate a New Keypair
From the `frontend` directory:
```bash
npm run tauri signer generate -- -w ~/.tauri/lamsuite_release.key
```
You will be prompted for a password. This command outputs:
1. **Public Key**: Displayed on stdout and saved as `~/.tauri/lamsuite_release.key.pub`.
2. **Private Key**: Saved encrypted at `~/.tauri/lamsuite_release.key`.

### Key Rotation Steps
1. Copy the public key string into `frontend/src-tauri/tauri.conf.json` under `tauri.updater.pubkey`.
2. Update `frontend/src-tauri/tauri.legacy.conf.json` with the same public key.
3. Update GitHub repository secret `TAURI_PRIVATE_KEY` with the entire content of `~/.tauri/lamsuite_release.key`.
4. Update GitHub repository secret `TAURI_KEY_PASSWORD` with the new password.
5. Commit and tag a release.

---

## 4. Cutting a Release Step-by-Step

### Step 1: Synchronize Version Numbers
Ensure `package.json`, `Cargo.toml`, and `tauri.conf.json` reflect the exact same SemVer version:
```bash
# Example bumping to 2.0.13
node scripts/check-release-versions.cjs 2.0.13
```
If versions disagree, update:
- `frontend/package.json`: `"version": "2.0.13"`
- `admin-panel/package.json`: `"version": "2.0.13"` (rendered in the admin sidebar footer)
- `frontend/src-tauri/Cargo.toml`: `version = "2.0.13"`
- `frontend/src-tauri/tauri.conf.json`: `"package": { "version": "2.0.13" }`
- `frontend/src-tauri/tauri.legacy.conf.json`: `"package": { "version": "2.0.13" }`

### Step 2: Run Local Quality & Security Gates
```bash
cd frontend
npm ci
npm run check:security
npm test
```

### Step 3: Tag and Push
```bash
git add frontend/package.json frontend/src-tauri/Cargo.toml frontend/src-tauri/tauri.conf.json frontend/src-tauri/tauri.legacy.conf.json
git commit -m "chore(release): bump desktop version to 2.0.13"
git tag -a v2.0.13 -m "Release v2.0.13"
git push origin main
git push origin v2.0.13
```

---

## 5. Pipeline Stages & Verification Gate

The release workflow `.github/workflows/release.yml` executes in seven stages:

1. **`validate-and-gate`**: Enforces version integrity across all 3 configuration files, checks for demo code leaks via `npm run check:security`, and gathers Git changelog notes.
2. **`create-release`**: Initializes a draft GitHub release with the compiled changelog.
3. **`build-and-release`**: Runs parallel builders across:
   - `windows-latest` -> NSIS single-file installer (`.exe`), WiX installer (`.msi`), and `.nsis.zip.sig`.
   - `macos-latest` (Apple Silicon) -> DMG, `.app.tar.gz`, and `.app.tar.gz.sig`.
   - `macos-latest` (Intel) -> DMG, `.app.tar.gz`, and `.app.tar.gz.sig`.
   - `ubuntu-22.04` (Linux) -> `.AppImage`, `.deb`, `.rpm`, `.AppImage.tar.gz`, and `.sig`.
4. **`build-windows-legacy`** (runs once for x64 and once for x86; a failed x86 run does not block the release, so check its log): Compiles an isolated Windows 7/8.1 binary using `win7_compat_shim.c` (neutralizing Windows 8+ `PackageIdFromFullName`, `EventSetInformation` and `GetSystemTimePreciseAsFileTime` imports) plus `patch-win7-binary-imports.cjs` for the entry-point renames (the v3.3.9 module-name rewrite is inert since 3.3.10: the importing image is the bundled `ucrtbase.dll`, not our exe). Stages **WebView2 Fixed Version Runtime 109** and the **app-local Universal CRT** (`prepare-ucrt-app-local.cjs`, 45 files: `ucrtbase.dll` + the 15 `api-ms-win-crt-*` forwarders + the 29 `api-ms-win-core-*` forwarders that `ucrtbase.dll` itself imports; the job installs Microsoft's official VC++ redistributable as the source, so an un-patched Windows 7 starts without KB2999226), verifies zero banned entry points and complete API-set coverage via `verify-win7-binary-imports.cjs --ucrt-dir` — which scans the built exe, the staged `ucrt/` and `WebView2FixedRuntime/` folders, and fails when any imported `api-ms-win-*` name (except the advisory WinRT sets) is not a staged file — then lists the finished NSIS payload with `verify-ucrt-installer-layout.cjs` so no UCRT name may exist as a *folder* in `$INSTDIR` (the v3.3.7 defect that produced `0xc0000ba` on the till), and packages `LamSuite-Billing-windows-legacy-<x64|x86>-setup.exe`.
5. **`publish-release`**: Consolidates all platform signatures into `latest.json` and legacy channel `latest-legacy-win7.json`, and changes release status from Draft to Published.
6. **`verify-release`**: **The release quality gate.** It:
   - Confirms all required assets (modern installer, legacy installer, updater signatures, manifests) are attached to the release.
   - Inspects `latest.json` and `latest-legacy-win7.json` to verify entries exist for `windows-x86_64`, `darwin-aarch64`, `darwin-x86_64`, and `linux-x86_64`.
   - Sends HTTP requests to ensure every update URL resolves (200 OK) and signatures are valid.
   - Fails the workflow immediately if any artifact or entry is missing.
7. **`deploy-updater`**: Syncs update archives, `latest.json`, and `latest-legacy-win7.json` to the updates hosting server (`/opt/lamsuite/updates/`) via SSH key authentication.

---

## 6. How to Test Auto-Update from Version $N$ to $N+1$

### Windows 10 / 11 Testing
1. Install version $N$ on a test machine using the `.exe` installer.
2. Launch LamSuite Billing and verify the version in the bottom status bar displays $N$.
3. Publish version $N+1$ to the release endpoint.
4. Either wait for the scheduled background check (triggered every 30 minutes in `autoUpdateService.ts`) or trigger it manually from Settings -> Check for Updates.
5. Verify:
   - A download progress dialog or notification appears.
   - Upon completion, the application restarts automatically.
   - Version displayed after restart is $N+1$.
   - SQLite offline database and activation credentials remain intact.

### macOS Testing (Apple Silicon & Intel)
1. Mount the `.dmg` of version $N$ and drag `LamSuite Billing.app` into `/Applications`.
2. Launch the application.
3. Trigger the update check; verify `AutoUpdateService` downloads the update archive (`.app.tar.gz`).
4. Minisign validates the payload against the embedded public key.
5. Application relaunches seamlessly into version $N+1$.

### Linux Testing (AppImage)
1. Make version $N$ executable: `chmod +x LamSuite-Billing.AppImage`.
2. Run `./LamSuite-Billing.AppImage`.
3. Check for update: verify the new AppImage is downloaded and replaces the running binary on restart.

### Windows 7 / 8.1 Legacy VM Test Procedure
> [!IMPORTANT]
> Microsoft ceased all security updates for Windows 7 (Jan 2020) and Windows 8.1 (Jan 2023). WebView2 runtime 109 is the final supported build and contains known unpatched Chromium CVEs. From 3.3.7 the legacy installer carries its own Universal CRT, so it must be tested on a VM that has **not** received KB2999226; a patched VM hides the defect.

#### VM Environment Setup:
1. **Clean Virtual Machine**: Windows 7 SP1 (Build 7601) or Windows 8.1, both x64 and x86. Keep one Windows 7 SP1 x86 VM with **no** optional updates installed — that is the till condition.
2. **Baseline only**:
   - **KB4474419**: SHA-2 code signing support (mandatory for driver and installer validation).
   - **KB4490628**: Servicing Stack Update (SSU).
   - Do **not** install **KB2999226 / KB3118401** on the no-update VM. A legacy build that needs them is a regression: the installer must carry `ucrtbase.dll`, the `api-ms-win-crt-*.dll` forwarders and the `api-ms-win-core-*.dll` forwarders itself (see `specs/cr/2026-12-22-app-local-ucrt/`).
3. **TLS 1.2 Protocol Activation**:
   - Run the provided registry script (`enable-tls12-windows7.reg`) to set `DefaultSecureProtocols = 0x00000a00` in `HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Internet Settings\WinHttp`.
4. **Root Certificate Installation**:
   - Import `isrgrootx1.der` (ISRG Root X1 / Let's Encrypt CA) into the Local Machine **Trusted Root Certification Authorities** store using `certmgr.msc` or `certutil -addstore -f "ROOT" isrgrootx1.der`.
5. **Install & Verify**:
   - Get the build to test **before** tagging: run the *Win7 Legacy UCRT Dry Run* workflow
     (Actions -> *Run workflow*) and download `LamSuite-Billing-windows-legacy-<arch>-setup` from that
     run's artifacts. Two of its steps carry the evidence; both must be green before the tag.
     - *Inspect Installer Contents*: `[PASS] Installer carries all 45 app-local UCRT files as loadable files.`
     - *Verify Windows 7 Binary Imports*: `[PASS] Verified 0 banned Windows 8+ entry points found in
       deployed binaries.` — the step now scans the staged `ucrt/` and `WebView2FixedRuntime/` folders
       too, so a forwarder that `ucrtbase.dll` or the runtime needs but is not staged fails the leg
       (the gap that let v3.3.8/3.3.9 ship). `WinRT API sets (advisory...)` lines are expected and
       must stay advisory.
     Tagging without these publishes the updater manifest as a side effect.
   - Run `LamSuite-Billing-windows-legacy-x64-setup.exe` (`-x86-` on a 32-bit machine).
   - Confirm the install folder holds `ucrtbase.dll` plus 15 `api-ms-win-crt-*.dll` and 29 `api-ms-win-core-*.dll` forwarders next to the executable, and that the bundled WebView2 runtime folder has the same files beside `msedgewebview2.exe`.
     Each must be a **file**: an item of the same name that opens as an empty folder is the v3.3.7 layout bug and makes the app fail at launch with *Application Error `0xc0000ba`* — no missing-DLL dialog, because the loader found a directory where it wanted a DLL.
   - Confirm installer unpacks and launches with **zero** `PackageIdFromFullName`, `KERNEL32.dll` missing-entry-point, `api-ms-win-*.dll is missing`, or `0xc0000ba` dialogs.
   - If a *different* `api-ms-win-*` or `ext-ms-win-*` file is reported missing, capture the exact name.
     The Actions log of the same build lists those imports under "Other API sets" / "WinRT API sets",
     which says which image asks for them. A new `api-ms-win-core-*` (non-winrt) name means the pinned
     29-name list in `scripts/prepare-ucrt-app-local.cjs` is stale: extend it, mirror the entry in
     `tauri.legacy.conf.json`, and rebuild. A winrt name would be the first field evidence that a
     runtime component the till loads needs them — until then they are advisory.
   - Confirm bundled WebView2 Fixed Version 109 initializes the POS interface.
   - Log in with staff PIN, sync master catalogue from `https://api.lamstonehealthcare.com`, and execute test bills.
   - Verify local thermal receipt spooling (`RAW` ESC/POS) and dot-matrix continuous feed spooling (`ESC/P2`).
   - Trigger manual update check: verify `latest-legacy-win7.json` is queried and the app auto-updates strictly on the legacy channel without offering Windows 10/11 binaries.

---

## 7. Pulling a Bad Legacy Build Off the Air

Tills poll the legacy channel every 30 minutes (`autoUpdateService.ts`), so a legacy release that
cannot start — v3.3.7 reached the till as *Application Error `0xc0000ba`* — spreads on its own. The
manifest, not the installer, is the kill switch: it decides what a healthy till downloads.

1. **Rewind the served manifest.** Overwrite `latest-legacy-win7.json` on the updates host
   (`/opt/lamsuite/updates/`) with the copy attached to the last known-good legacy release, then
   re-point the GitHub fallback asset too, because a till that cannot reach the API reads
   `releases/latest/download/latest-legacy-win7.json`:
   ```bash
   gh release download v3.3.6 -p latest-legacy-win7.json -D /tmp/legacy-rollback
   scp /tmp/legacy-rollback/latest-legacy-win7.json "$SSH_USER@$SSH_HOST:/opt/lamsuite/updates/"
   gh release upload v3.3.7 /tmp/legacy-rollback/latest-legacy-win7.json --clobber
   ```
   The manifest names the v3.3.6 archive and signature, both of which stay attached to `v3.3.6`, so
   nothing else has to move. `deploy-updater` and `publish-release` will regenerate this file on the
   next tag — that is intended, provided the next tag is proven first.
2. **Leave the modern channel alone.** `latest.json` feeds Windows 10/11, macOS and Linux and is
   independent; a legacy defect never touches it, and rewinding it would break healthy clients.
3. **Reinstall the already-updated tills by hand.** A till running the broken build cannot start, so
   it cannot run the updater. Run the last known-good legacy installer over it; local SQLite data and
   activation survive an in-place reinstall.
4. **Prove the rewind.** Fetch both URLs and confirm the version they advertise:
   ```bash
   curl -fsS https://api.lamstonehealthcare.com/api/app/update/latest-legacy-win7.json | head -5
   curl -fsSL https://github.com/alverstonegroupofcompanies/lamsuite-billing/releases/latest/download/latest-legacy-win7.json | head -5
   ```
   `releases/latest` resolves to the newest tag, so after shipping a newer good legacy release this
   second check must be pointed at that tag instead.
5. **Optional field unblock for a till that will not start: KB3118401.** Microsoft's offline UCRT
   update for Windows 7 SP1 installs the same `api-ms-win-crt-*` forwarders plus `ucrtbase.dll` that
   3.3.7 onward ships inside the installer, so on a machine where a reinstall is awkward it clears a
   missing-UCRT dialog on its own. Copy the MSU to the till on USB and run
   `wusa.exe Windows6.1-KB3118401-x86.msu /quiet /norestart`. Verify the download against the copy
   used while planning this CR before installing it: 639,386 bytes, SHA-256
   `46af0fb4eb4452b03790887950add4590f0754657760940f6daefdf7eee1003f` (the x86 package; x64 is a
   separate download from the same Microsoft page).
   It is **not** a fix for 3.3.7's or 3.3.8's specific failures — the layout bug is a folder, and
   `api-ms-win-core-sysinfo-l1-2-0.dll` is not in this update's manifest at all — so a till on 3.3.8
   still needs 3.3.9 or later. Treat it as a stopgap that buys time, not as a release prerequisite.
