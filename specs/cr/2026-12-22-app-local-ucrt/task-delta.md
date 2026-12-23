# Task Delta — App-local Universal CRT (CR 2026-12-22)

| Task | State | Requirement | Verification |
|---|---|---|---|
| T1 Report which PE imports which `api-ms-win-*` set, with architecture | done | UCR-008 | `verify-win7-binary-imports.test.cjs` (13 cases, synthetic PE32/PE32+ images) |
| T2 `scripts/prepare-ucrt-app-local.cjs <arch>`: discover, verify, stage, manifest | done | UCR-002/004/005/010 | `scripts/ucrt-app-local.test.cjs` (12 cases) |
| T3 Install the pinned set flat next to the exe via `bundle.resources` map | done (v3.3.8) | UCR-003 | v3.3.7 mapped each entry to its own file name; tauri 1.x reads that value as a destination **directory**, so the installer created `$INSTDIR\ucrtbase.dll\` and the till failed with 0xC00000BA. The values are now `""` and `assertLegacyConfigMatches` rejects any non-empty target. |
| T4 Copy the same files into the staged `WebView2FixedRuntime/` for the WebView2 process | done | UCR-003 | staging tests; runtime-present/wrong-arch assertions |
| T5 Gate fails when a required forwarder is not app-local | done | UCR-007 | `--ucrt-dir` cases in the import-gate tests (missing file, wrong arch, co-located wins) |
| T6 Keep the UCRT binaries out of git | done | UCR-009 | `.gitignore` adds `frontend/src-tauri/ucrt/` |
| T7 Wire staging before bundle, gate with `--ucrt-dir`, in that order | done | UCR-001/006 | `.github/workflows/release.yml` Job 4 steps "Stage App-local Universal CRT" → "Build Legacy Windows NSIS Bundle" → gate |
| T8 CR docs + RELEASING runbook note + CHANGELOG | done | — | this directory |
| T9 **Run the stager on a Windows host** and inspect a produced installer's `$INSTDIR` contents | **open** | UCR-001/003/011 | `.github/workflows/win7-ucrt-dryrun.yml`: staging `[PASS]`, gate `[UCRT OK]`, then `scripts/verify-ucrt-installer-layout.cjs` → `[PASS] Installer carries all 16 app-local UCRT files as loadable files.` The v3.3.7 check was a substring grep over the 7z listing and passed on the broken layout, which is why it is a script now |
| T10 **Launch on the never-updated Win7 SP1 x86 till VM** | **open** | UCR-001 | Install the `LamSuite-Billing-windows-legacy-x86-setup` artifact from that dry run, cold boot, then a full POS smoke. v3.3.7 reached this step in the field and produced 0xC00000BA |
| T11 Confirm the SDK `Redist\*\ucrt\DLLs` assumption on `windows-latest` | **open** | UCR-005 | Dry-run log: `Report UCRT staging provenance` prints `ucrt/manifest.json`, whose `source` field is the directory the files came from |
| T12 Decide whether the `Other API sets` (core downlevel) imports need bundling | **done (v3.3.10): yes, all 29 core names** | UCR-013 | shipped installer's `ucrtbase.dll` scanned locally (7z-extracted from the public v3.3.9 release): it statically imports 29 `api-ms-win-core-*` sets including `core-sysinfo-l1-2-0`; the till reported the first missing name, which is why every one must be a physical file |
| T13 Re-visit `continue-on-error` for the x86 legacy leg | **open** | release policy | after one green x86 leg |
| T14 Pin a SHA-256 for the WebView2 fixed-runtime CABs (x86 is mirror-only today) | **open**, out of scope | supply chain | separate change request |
| T15 Ship the corrected map targets (`""`) so the DLLs land beside the exe | done (v3.3.8) | UCR-003 | `ucrt-app-local.test.cjs`: the shipped-config case reads `tauri.legacy.conf.json` and asserts every target is `""` |
| T16 Prove the built installer, not just the staged folder | done (gate written) | UCR-011 | `scripts/verify-ucrt-installer-layout.cjs` + `scripts/ucrt-installer-layout.test.cjs` (9 cases); steps in `release.yml` and the dry run |
| T17 Stop tills still on ≤3.3.6 from upgrading to 3.3.7 | **open** | field safety | overwrite `latest-legacy-win7.json` with the v3.3.6 asset copy on `/opt/lamsuite/updates/` **and** on the v3.3.7 GitHub release (the till falls back to `releases/latest/download/`); confirm with a fetch of both URLs |
| T18 Reinstall the tills that already took 3.3.7 | **open** | field safety | manual: they cannot self-update because the app never starts |
| T19 Rewrite the `api-ms-win-core-sysinfo-l1-2-0.dll` import to `kernel32.dll` | **shipped but inert (v3.3.10 finding)** | UCR-012 | `MODULE_PATCHES` in `scripts/patch-win7-binary-imports.cjs` + `scripts/patch-win7-binary-imports.test.cjs` (10 cases). The shipped v3.3.9 installer proves the importing image is `ucrtbase.dll`, not our exe, so the rewrite never fired for the field failure; it stays for the entry-point renames |
| T20 Prove the rewrite actually applied on the Windows build, not just in a unit test | **cancelled (v3.3.10)** | UCR-012 | premise disproven: the dry-run `--require api-ms-win-core-sysinfo-l1-2-0.dll` was removed with a comment explaining the disproven theory — our exe imports only crt sets |
| T21 Check whether a *bundled* Microsoft image (ucrtbase.dll, msedgewebview2.exe) imports a non-`crt` api set | **done (v3.3.10): ucrtbase.dll imports all 29 core names; runtime DLLs import 3 winrt names** | UCR-013 | local PE scan of the shipped installer payload; winrt names are advisory-only (no legitimate source exists for them) |
| T22 Roll tills off 3.3.8 onto 3.3.10 | **open** | field safety | 3.3.8 starts, so the updater channel carries it; no manifest rollback needed unless 3.3.10 fails to start |
| T23 Extend the staged set to 45 files (29 core names) and the config to match | done | UCR-002/013 | `scripts/prepare-ucrt-app-local.cjs` `UCRT_FILES` + `tauri.legacy.conf.json` resources; `ucrt-app-local.test.cjs` pins 45/15/29 |
| T24 Source the core forwarders from Microsoft's vc_redist on the build host | done (v3.3.11 fixed the exit-code handling) | UCR-013 | pwsh step in `release.yml` + `win7-ucrt-dryrun.yml` installs `aka.ms/vs/17/release/vc_redist.<arch>.exe` silently (exit 0/3010, and 1638 — "another version is already installed", which the v3.3.10 run hit on both legs — accepted as success), then the stager's `System32`/`SysWOW64` search resolves the names |
| T25 Enforce coverage of every stageable api set and scan the staged folders | done | UCR-007/013 | `verify-win7-binary-imports.cjs` `--ucrt-dir` now covers crt+core per scanned PE; winrt advisory; `pdfpreview` skipped; runtime banned-imports warn; both workflows pass `ucrt/` and `WebView2FixedRuntime/` as scan targets. 19 gate cases; proven both ways against the shipped v3.3.9 payload (exit 1 naming the 29 missing names → exit 0 once staged) |

## v3.3.8 field regression — re-diagnosed by v3.3.10

3.3.8 fixed the layout: the till got past 0xc0000ba and reported the next loader gap —
`api-ms-win-core-sysinfo-l1-2-0.dll is missing from your computer`. The v3.3.9 theory was that
**our exe** imports that set, so the fix rewrote the module name to `kernel32.dll`. The till still
failed, and opening the shipped v3.3.9 installer proved why: the importing image is the bundled
**`ucrtbase.dll`**, which statically imports 29 `api-ms-win-core-*` sets (including
`core-sysinfo-l1-2-0`) — Microsoft's downlevel CRT build assumes every one of those names is a
physical file beside it. Windows 7 predates API sets entirely, and KB3118401 (official x86 MSU,
639,386 bytes, SHA-256 `46af0fb4eb4452b03790887950add4590f0754657760940f6daefdf7eee1003f`) ships
only 22 forwarders — the 15 `api-ms-win-crt-*` plus 7 core names — so an MSU could never satisfy
ucrtbase either. The only legitimate source of all 29 core names is Microsoft's own VC++
redistributable (`vc_redist`), which exists precisely to place them on an un-updated Windows 7:
T24 installs it on the build host and the stager's existing OS-folder search picks the files up.
Windows 7 has no API-set schema, so `kernel32.dll` is never consulted for those names — the module
rewrite (T19) was inert for this failure, not wrong, and stays for the entry-point renames.

## v3.3.7 field regression

`main` is at `68401ba5` with tag `v3.3.7` pushed, and its pipeline already published
`latest-legacy-win7.json`, so the broken build reached the tills. The symptom changed from
`api-ms-win-crt-string-l1-1-0.dll is missing` to *Application Error — 0xc0000ba*
(STATUS_FILE_IS_A_DIRECTORY), which is what a folder named `ucrtbase.dll` in `$INSTDIR` produces: the
UCRT got closer to the loader but not as a file. T17 is the only thing that limits the blast radius
meanwhile, and it must run before anything else is tagged.

## Release gate for v3.3.8

T9–T11 are the reason this CR is not tagged as shipped: an unverified installer would be pushed to
every legacy till by the updater manifest. `release.yml` only runs on a `v*` tag, and that same run
finishes in `publish-release` and `deploy-updater` — so the tag cannot be used to obtain the log.
`.github/workflows/win7-ucrt-dryrun.yml` (manual trigger, no release, no secrets, no SSH) builds the
legacy NSIS installers on `windows-latest`, proves staging plus the gate, and uploads the `.exe` as
an artifact for T10. The commit goes to `main`; the tag waits for that dry run plus the VM launch,
and `deploy-updater` / the manifest refresh must not run before that.

v3.3.7 showed the first two proofs are not enough: staging and the import gate were both green and the
installer was still wrong. A `v3.3.8` tag therefore needs the dry run to show
`[PASS] Installer carries all 16 app-local UCRT files as loadable files.` **and** a cold-boot launch on
the never-patched x86 VM before `deploy-updater` is allowed to republish the legacy channel.

That gate ran for real and 3.3.8 started — it just hit the next loader gap. For `v3.3.10` the dry run
must show `[PASS] Installer carries all 45 app-local UCRT files as loadable files.` **and** the import
gate `[PASS]` while scanning the staged `ucrt/` and `WebView2FixedRuntime/` folders (T25): the
45-name set, the enforced core coverage, and the staged-folder scan targets are what would have
stopped 3.3.8 and 3.3.9 at the build instead of the counter. `WinRT API sets (advisory...)` lines are
expected; a red leg over a winrt name would be a bug in the gate, not a real gap.
