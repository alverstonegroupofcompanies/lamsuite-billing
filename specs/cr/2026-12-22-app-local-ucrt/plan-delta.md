# Plan Delta — App-local Universal CRT (CR 2026-12-22)

## Why app-local instead of a prerequisite

Microsoft documents app-local UCRT deployment as "supported, though not recommended for both
performance and security reasons". For a counter till that never reaches Windows Update it is
the only remaining option: the alternative is asking a pharmacy to install SP1, KB4474419 and
KB2999226 before the POS boots — and the field report says the servicing updates do not help on
x86. The security cost is bounded and understood: the DLLs are Microsoft's own, loaded only by
our signed installer directory, and the folder is not writable by standard users under
`Program Files`; a per-machine install mode keeps that true.

## Loader reasoning

`SetDllDirectory`/manifest tricks cannot help: the failure happens while the loader resolves
static imports, before any of our code (or the Win7 shim in `win7_compat_shim.c`) runs. The
loader searches the **image directory** first, so the UCRT files must be next to each importing
image. Two images import it here:

1. `LamSuite-Billing-Legacy.exe` → files go into `$INSTDIR`.
2. `msedgewebview2.exe` (separate process, launched from the bundled fixed runtime) → files go
   into that runtime's folder, which is why staging copies into `WebView2FixedRuntime/` too.

## How the files reach `$INSTDIR` (verified against tauri 1.x source)

`tauri.legacy.conf.json` uses `bundle.resources` in **map form**. Tauri v1's
`tooling/bundler/src/bundle/windows/nsis.rs` (`generate_resource_data`) turns each entry into a
`(relative dir, file name)` pair and `templates/installer.nsi` emits, inside `Section Install`
after `SetOutPath $INSTDIR`:

```nsis
{{#each resources}}
  File /a "/oname={{this.[1]}}" "{{unescape-dollar-sign @key}}"
{{/each}}
```

So `{"./ucrt/ucrtbase.dll": "ucrtbase.dll"}` installs to `$INSTDIR\ucrtbase.dll` — next to the
exe, which is what the loader needs. Two consequences that shaped the design:

- List-form or directory resources would land under a subfolder, which the loader ignores.
  Hence the 16 explicit entries in the config instead of one directory.
- No custom NSIS `template` is required, so v3.3.7 does not fork upstream installer logic.
- Resource paths are relative to the Tauri directory (same base as the existing
  `beforeBundleCommand: node ../scripts/...`), not the repo root.

## Source decision

The build-time source had to yield plain, correctly named, same-architecture DLLs.

| Candidate | Verdict |
|---|---|
| KB2999226 MSU, downloaded and unpacked in CI | **Rejected.** Verified on this machine: the x86 MSU (`https://download.microsoft.com/download/4/f/e/4fe73868-5edd-4b47-8b33-ce1bb7b2b16a/Windows6.1-KB2999226-x86.msu`, 629,006 bytes, SHA-256 `909e76c81ef0eb176144b253ddffe7a8fdfacebfaa15e97def003d2262fbf084`) unpacks to cab entries named `0`–`23`, and each payload starts with `PA30` — Microsoft's patch-stream container, which `expand`, `cabextract` and 7-Zip will not decode into a DLL. Recovering the files needs a decompressor we would be writing blind. The x64 MSU is not in that folder either. |
| Windows SDK `Redist\<ver>\ucrt\DLLs\<arch>` | **Primary.** Clean names, both architectures, documented app-local source; the SDK is already on the runner because `build.rs` assembles `win7_compat_shim_x86.asm` with `ml.exe` from it. |
| `%SystemRoot%\System32\downlevel` + `SysWOW64\downlevel` | **Fallback.** Same files the OS carries for downlevel deployment; present on the Server 2022 images the runners use. |
| `LAMSUITE_UCRT_DIR` | **Always available override**, used when a specific UCRT build must be pinned for one store or one release. |

Unverified assumption: that `windows-latest` actually carries `Redist\*\ucrt\DLLs`. If it does
not, the SDK probe falls through to the OS folders; if both miss, staging aborts with the full
searched list, which is the intended loud failure.

## Bundling and gate design

`scripts/prepare-ucrt-app-local.cjs <arch>` wipes and refills
`frontend/src-tauri/ucrt/`, copies the same files into `frontend/src-tauri/WebView2FixedRuntime/`,
writes `manifest.json` (arch, per-file SHA-256, size, source path) and refuses to run when the
WebView2 runtime is absent or the wrong architecture — which is also what forces step order in CI,
because the WebView2 stager wipes and repopulates that folder on an architecture switch.

`scripts/verify-win7-binary-imports.cjs` gained a second output on top of the banned-entry-point
list: which PE imports which `api-ms-win-*` set, plus its architecture. With `--ucrt-dir` it becomes
a hard gate (a required forwarder missing from both the image folder and the staged folder fails the
build); without it the same information is advisory. The legacy job passes `--ucrt-dir`, so a future
dependency that pulls in a new `api-ms-win-crt-*` import breaks the build instead of the till.

## Release sequencing

`continue-on-error: ${{ matrix.arch == 'x86' }}` stays as it is for v3.3.7. Promoting the x86 leg to
blocking is deferred until one Actions run proves staging plus the gate on that architecture; the
safety that matters meanwhile is in `scripts/legacy-platforms.cjs`, which treats `windows-i686` as
not required, so a failed x86 leg means those tills are simply not offered the update rather than
being offered a broken one.

## Not proven by this plan

Nothing here has been executed on Windows: no `tauri build`, no NSIS run, no installer contents
inspection, and no launch on the field till. The PE parsing and all staging logic are covered by
synthetic-binary tests that do run on macOS, but the placement claim rests on reading tauri 1.x
source, not on a built installer. `.github/workflows/win7-ucrt-dryrun.yml` is the pre-tag check that
has to retire that gap: it builds the real legacy NSIS installer on `windows-latest`, then asserts the
staging `[PASS]`, the gate's `[UCRT OK]`, and that a 7-Zip listing of the `.exe` names all 16 UCRT
files — none of which requires a release, a signing key, or the updates server.
