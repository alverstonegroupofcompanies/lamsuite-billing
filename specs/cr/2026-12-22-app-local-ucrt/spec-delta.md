# Spec Delta — App-local Universal CRT for Legacy Tills (CR 2026-12-22)

Background: after v3.3.6 answered the `advapi32!EventSetInformation` entry point, the
Windows 7 32-bit field till failed at the next loader step:

> System Error: The program can't start because
> api-ms-win-crt-string-l1-1-0.dll is missing from your computer.

That DLL is part of the Universal CRT, which Windows 7 SP1 only has after KB2999226.
Store tills are offline or never patched, so a Windows Update prerequisite is not a fix.

| ID | Requirement | Verification |
|---|---|---|
| UCR-001 | A legacy installer must carry the UCRT files itself; no KB2999226, no Visual C++ redist, no Windows Update may be required on the till. | Cold-boot launch of the legacy setup on an un-patched Windows 7 SP1 x86 VM |
| UCR-002 | The bundled file set is the exact UCRT payload Microsoft ships for Windows 7 in KB2999226: `ucrtbase.dll` plus the 15 `api-ms-win-crt-*-l1-1-0.dll` forwarders. | `scripts/ucrt-app-local.test.cjs` pins the list |
| UCR-003 | The files must sit **in the same directory as the image that imports them**, because that is the only UCRT location the loader searches besides system folders. | `tauri.legacy.conf.json` maps each file to `""`, which is tauri 1.x's installer-root target; the stager copies them into `WebView2FixedRuntime/` for the `msedgewebview2.exe` process |
| UCR-004 | Staging refuses a DLL whose PE machine does not match the build architecture; the x86 leg never picks up an x64 `ucrtbase.dll`. | `ucrt-app-local.test.cjs` "refuses a folder built for the other architecture" |
| UCR-005 | Sources are resolved on the build host in a fixed order: `LAMSUITE_UCRT_DIR`, Windows SDK `Redist\<ver>\ucrt\DLLs\<arch>`, then the OS `downlevel` folders. Every searched path is printed on failure. | `ucrt-app-local.test.cjs` source-order and layout cases |
| UCR-006 | Staging fails loudly rather than shipping a half-fixed installer: missing files, an unbundled name in `tauri.legacy.conf.json`, or a stale/wrong-architecture WebView2 runtime all abort the legacy build. | `assertLegacyConfigMatches` + `assertRuntimeStaged` cases |
| UCR-007 | The release gate proves coverage: any scanned PE that imports `api-ms-win-crt-*` must have `ucrtbase.dll` and those forwarders either beside it or in `--ucrt-dir`, same architecture; otherwise CI exits 1. | `verify-win7-binary-imports.test.cjs` `--ucrt-dir` cases |
| UCR-008 | When no binary needs it, the gate reports that plainly instead of claiming compatibility. | gate "[OK] No scanned binary imports api-ms-win-crt-*" |
| UCR-009 | No Windows binary enters git. The staged folder is ignored and rebuilt per architecture on the runner. | `.gitignore` `frontend/src-tauri/ucrt/`; `git status` stays clean after staging |
| UCR-010 | The manifest records where each staged DLL came from and its SHA-256, so a field failure can be traced to a specific UCRT build. | `frontend/src-tauri/ucrt/manifest.json` |
| UCR-011 | The **built installer**, not just the staged folder, must carry every pinned file as a loadable file: no entry may be a directory whose name is one of them. UCR-007 alone cannot prove this — v3.3.7 passed the staged-file gate and still put `$INSTDIR\ucrtbase.dll\` on the till, which fails at launch with 0xC00000BA. | `scripts/ucrt-installer-layout.test.cjs` (7 cases on synthetic `-slt` listings) + `scripts/verify-ucrt-installer-layout.cjs` step in `release.yml` and `win7-ucrt-dryrun.yml`, which lists the real installer with 7-Zip |

## Explicitly out of scope (this CR)

- Non-`crt` API sets (`api-ms-win-core-*-l1-2-0`, `ext-ms-win-*`). KB2999226 also carries a
  handful of downlevel core forwarders. They are **not** bundled yet: no confirmed field
  failure names one, and the SDK `ucrt\DLLs` folder does not contain them. The gate reports
  them under "Other API sets" so the Actions log tells us whether a till needs them next.
- Replacing the WebView2 x86 fixed runtime's third-party mirror source, or pinning its
  SHA-256 (tracked as a separate risk).
- Windows 8.1: it has the UCRT in box, so this CR neither helps nor hurts it.
