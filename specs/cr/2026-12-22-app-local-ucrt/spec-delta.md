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
| UCR-002 | The bundled file set is 45 files: `ucrtbase.dll` plus the 15 `api-ms-win-crt-*-l1-1-0.dll` forwarders plus the 29 `api-ms-win-core-*` forwarders that `ucrtbase.dll` itself imports (verified against the shipped v3.3.9 installer's `ucrtbase.dll`). | `scripts/ucrt-app-local.test.cjs` pins the list (45 total, 15 crt + 29 core) |
| UCR-003 | The files must sit **in the same directory as the image that imports them**, because that is the only UCRT location the loader searches besides system folders. | `tauri.legacy.conf.json` maps each file to `""`, which is tauri 1.x's installer-root target; the stager copies them into `WebView2FixedRuntime/` for the `msedgewebview2.exe` process |
| UCR-004 | Staging refuses a DLL whose PE machine does not match the build architecture; the x86 leg never picks up an x64 `ucrtbase.dll`. | `ucrt-app-local.test.cjs` "refuses a folder built for the other architecture" |
| UCR-005 | Sources are resolved on the build host in a fixed order: `LAMSUITE_UCRT_DIR`, Windows SDK `Redist\<ver>\ucrt\DLLs\<arch>`, then the OS `downlevel` folders. Every searched path is printed on failure. | `ucrt-app-local.test.cjs` source-order and layout cases |
| UCR-006 | Staging fails loudly rather than shipping a half-fixed installer: missing files, an unbundled name in `tauri.legacy.conf.json`, or a stale/wrong-architecture WebView2 runtime all abort the legacy build. | `assertLegacyConfigMatches` + `assertRuntimeStaged` cases |
| UCR-007 | The release gate proves coverage: any scanned PE that imports an `api-ms-win-*` set must have that name as a physical file either beside it or in `--ucrt-dir`, same architecture; otherwise CI exits 1. Only the WinRT sets (`api-ms-win-core-winrt-*`) are exempt — advisory, because no package Microsoft ships for Windows 7 carries them and the binaries that import them are never loaded by the till. | `verify-win7-binary-imports.test.cjs` `--ucrt-dir` cases (crt, core and winrt) |
| UCR-008 | When no binary needs it, the gate reports that plainly instead of claiming compatibility. | gate "[OK] No scanned binary imports Windows API-set forwarders" |
| UCR-009 | No Windows binary enters git. The staged folder is ignored and rebuilt per architecture on the runner. | `.gitignore` `frontend/src-tauri/ucrt/`; `git status` stays clean after staging |
| UCR-010 | The manifest records where each staged DLL came from and its SHA-256, so a field failure can be traced to a specific UCRT build. | `frontend/src-tauri/ucrt/manifest.json` |
| UCR-011 | The **built installer**, not just the staged folder, must carry every pinned file as a loadable file: no entry may be a directory whose name is one of them. UCR-007 alone cannot prove this — v3.3.7 passed the staged-file gate and still put `$INSTDIR\ucrtbase.dll\` on the till, which fails at launch with 0xC00000BA. | `scripts/ucrt-installer-layout.test.cjs` (7 cases on synthetic `-slt` listings) + `scripts/verify-ucrt-installer-layout.cjs` step in `release.yml` and `win7-ucrt-dryrun.yml`, which lists the real installer with 7-Zip |
| UCR-012 | An imported module that Windows 7 has no way to satisfy is rewritten in the PE import table to the system DLL that does carry the contract, keeping every string's original byte span. `api-ms-win-core-sysinfo-l1-2-0.dll` → `kernel32.dll` was the first such rewrite and pairs with the existing `GetSystemTimePreciseAsFileTime` → `GetSystemTimeAsFileTime` rename. **Superseded finding (v3.3.10):** the till's sysinfo error persisted after this shipped, and the shipped installer's binaries proved the importing image is the bundled `ucrtbase.dll`, not our exe — the rewrite was inert, not wrong, and stays for the entry-point renames. | `scripts/patch-win7-binary-imports.test.cjs` (10 cases) |
| UCR-013 | **The core forwarders ship as files.** `ucrtbase.dll`'s own 29 `api-ms-win-core-*` imports must be physical files beside it in `$INSTDIR` and in `WebView2FixedRuntime/` — v3.3.7–v3.3.9 shipped only the crt names and every one failed on the till with the first missing core name. The CI build host installs Microsoft's official VC++ redistributable (`https://aka.ms/vs/17/release/vc_redist.<arch>.exe`, exit codes 0/3010/1638 accepted — 1638 means the runner image already carries it, the v3.3.10 failure) as the source for these files; the stager's existing `System32`/`SysWOW64` search paths resolve them. The gate's `--ucrt-dir` coverage spans **all** stageable api-set names, and both workflows scan the staged `ucrt/` and `WebView2FixedRuntime/` folders — the blind spot that let v3.3.8 pass every check. | `ucrt-app-local.test.cjs` (45-name pin), `verify-win7-binary-imports.test.cjs` (core-set coverage + winrt advisory cases), and the vc_redist step in `release.yml` + `win7-ucrt-dryrun.yml` |

## Explicitly out of scope (this CR)

- The **WinRT API sets** (`api-ms-win-core-winrt-error/winrt/winrt-string-l1-1-0.dll`): imported
  only by Microsoft's WinRT-adjacent runtime binaries (`vccorlib140.dll`, `notification_helper.exe`,
  `dwritemin.dll`) that the till never loads. KB3118401's manifest has no winrt names and Microsoft's
  own vc_redist installs `vccorlib140.dll` on Windows 7 without them, so there is no legitimate
  source to stage from; the gate reports them as advisory. First field evidence that a loaded
  component needs them would reopen this.
- Forwarding any `ext-ms-win-*` name: no scanned shipped binary imports one.
- Replacing the WebView2 x86 fixed runtime's third-party mirror source, or pinning its
  SHA-256 (tracked as a separate risk).
- Windows 8.1: it has the UCRT in box, so this CR neither helps nor hurts it.
