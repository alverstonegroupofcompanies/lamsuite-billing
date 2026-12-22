# Task Delta — App-local Universal CRT (CR 2026-12-22)

| Task | State | Requirement | Verification |
|---|---|---|---|
| T1 Report which PE imports which `api-ms-win-*` set, with architecture | done | UCR-008 | `verify-win7-binary-imports.test.cjs` (13 cases, synthetic PE32/PE32+ images) |
| T2 `scripts/prepare-ucrt-app-local.cjs <arch>`: discover, verify, stage, manifest | done | UCR-002/004/005/010 | `scripts/ucrt-app-local.test.cjs` (11 cases) |
| T3 Install the pinned set flat next to the exe via `bundle.resources` map | done | UCR-003 | `assertLegacyConfigMatches(LEGACY_CONF) === []` in the staging tests; mechanism read from tauri 1.x `nsis.rs` + `installer.nsi` |
| T4 Copy the same files into the staged `WebView2FixedRuntime/` for the WebView2 process | done | UCR-003 | staging tests; runtime-present/wrong-arch assertions |
| T5 Gate fails when a required forwarder is not app-local | done | UCR-007 | `--ucrt-dir` cases in the import-gate tests (missing file, wrong arch, co-located wins) |
| T6 Keep the UCRT binaries out of git | done | UCR-009 | `.gitignore` adds `frontend/src-tauri/ucrt/` |
| T7 Wire staging before bundle, gate with `--ucrt-dir`, in that order | done | UCR-001/006 | `.github/workflows/release.yml` Job 4 steps "Stage App-local Universal CRT" → "Build Legacy Windows NSIS Bundle" → gate |
| T8 CR docs + RELEASING runbook note + CHANGELOG | done | — | this directory |
| T9 **Run the stager on a Windows host** and inspect a produced installer's `$INSTDIR` contents | **open** | UCR-001/003 | `.github/workflows/win7-ucrt-dryrun.yml`: staging `[PASS]` line, gate `[UCRT OK]`, then `[PASS] <setup.exe> carries all 16 app-local UCRT files.` from the 7z listing |
| T10 **Launch on the never-updated Win7 SP1 x86 till VM** | **open** | UCR-001 | Install the `LamSuite-Billing-windows-legacy-x86-setup` artifact from that dry run, cold boot, then a full POS smoke |
| T11 Confirm the SDK `Redist\*\ucrt\DLLs` assumption on `windows-latest` | **open** | UCR-005 | Dry-run log: `Report UCRT staging provenance` prints `ucrt/manifest.json`, whose `source` field is the directory the files came from |
| T12 Decide whether the `Other API sets` (core downlevel) imports need bundling | **open** | UCR-001 follow-up | gate report from T9's log; VM launch outcome |
| T13 Re-visit `continue-on-error` for the x86 legacy leg | **open** | release policy | after one green x86 leg |
| T14 Pin a SHA-256 for the WebView2 fixed-runtime CABs (x86 is mirror-only today) | **open**, out of scope | supply chain | separate change request |

## Release gate for v3.3.7

T9–T11 are the reason this CR is not tagged as shipped: an unverified installer would be pushed to
every legacy till by the updater manifest. `release.yml` only runs on a `v*` tag, and that same run
finishes in `publish-release` and `deploy-updater` — so the tag cannot be used to obtain the log.
`.github/workflows/win7-ucrt-dryrun.yml` (manual trigger, no release, no secrets, no SSH) builds the
legacy NSIS installers on `windows-latest`, proves staging plus the gate, and uploads the `.exe` as
an artifact for T10. The commit goes to `main`; the tag waits for that dry run plus the VM launch,
and `deploy-updater` / the manifest refresh must not run before that.
