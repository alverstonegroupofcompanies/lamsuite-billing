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
| T12 Decide whether the `Other API sets` (core downlevel) imports need bundling | **open** | UCR-001 follow-up | gate report from T9's log; VM launch outcome |
| T13 Re-visit `continue-on-error` for the x86 legacy leg | **open** | release policy | after one green x86 leg |
| T14 Pin a SHA-256 for the WebView2 fixed-runtime CABs (x86 is mirror-only today) | **open**, out of scope | supply chain | separate change request |
| T15 Ship the corrected map targets (`""`) so the DLLs land beside the exe | done (v3.3.8) | UCR-003 | `ucrt-app-local.test.cjs`: the shipped-config case reads `tauri.legacy.conf.json` and asserts every target is `""` |
| T16 Prove the built installer, not just the staged folder | done (gate written) | UCR-011 | `scripts/verify-ucrt-installer-layout.cjs` + `scripts/ucrt-installer-layout.test.cjs` (7 cases); steps in `release.yml` and the dry run |
| T17 Stop tills still on ≤3.3.6 from upgrading to 3.3.7 | **open** | field safety | overwrite `latest-legacy-win7.json` with the v3.3.6 asset copy on `/opt/lamsuite/updates/` **and** on the v3.3.7 GitHub release (the till falls back to `releases/latest/download/`); confirm with a fetch of both URLs |
| T18 Reinstall the tills that already took 3.3.7 | **open** | field safety | manual: they cannot self-update because the app never starts |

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
