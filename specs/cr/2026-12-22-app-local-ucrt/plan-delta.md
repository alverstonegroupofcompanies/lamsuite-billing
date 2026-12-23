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

## How the files reach `$INSTDIR` — and the trap that shipped v3.3.7

`tauri.legacy.conf.json` uses `bundle.resources` in **map form**. The first version of this plan
claimed the map value was the installed file name, read off `templates/installer.nsi`:

```nsis
{{#each resources}}
  File /a "/oname={{this.[1]}}" "{{unescape-dollar-sign @key}}"
{{/each}}
```

That was a misreading of `{{this.[1]}}`, and v3.3.7 shipped it: `"./ucrt/ucrtbase.dll": "ucrtbase.dll"`
puts a **folder** named `ucrtbase.dll` in `$INSTDIR`, the loader opens the folder instead of the DLL and
the till dies with `0xC00000BA` — STATUS_FILE_IS_A_DIRECTORY — before any of our code runs.

What tauri 1.x actually does with a map entry (`core/tauri-utils/src/resources.rs`,
`ResourcePathsIter::next`; the value is fed through `resource_relpath(dest)` and then
`current_dest.join(path.file_name())`, and `tooling/bundler/src/bundle/windows/nsis.rs`
`generate_resource_data` keeps `target_path.parent()`):

- **the map value is a destination directory**, and the source file's own name is appended to it;
- `template/installer.nsi` then emits `CreateDirectory "$INSTDIR\<value>"` plus the `File /a` line,
  so `""` — the empty directory — is what installs a resource flat in the application folder;
- list form or a non-empty value nests the DLL under `$INSTDIR\...`, which the loader ignores;
- the paths are relative to the Tauri directory (same base as `beforeBundleCommand`), not the repo root.

So the shipped config maps all 16 entries to `""`. No custom NSIS `template` is needed, which keeps
v3.3.8 from forking upstream installer logic. The fixed-runtime folder is unaffected: under
`#[cfg(windows)]` `tooling/cli/src/interface/rust.rs` auto-`push`es it into resources, and
`BundleResources::push` on a Map inserts `path → path`, so the runtime still lands under
`$INSTDIR\WebView2FixedRuntime\` where `msedgewebview2.exe` looks for it.

## Source decision

The build-time source had to yield plain, correctly named, same-architecture DLLs.

| Candidate | Verdict |
|---|---|
| KB2999226 MSU, downloaded and unpacked in CI | **Rejected.** Verified on this machine: the x86 MSU (`https://download.microsoft.com/download/4/f/e/4fe73868-5edd-4b47-8b33-ce1bb7b2b16a/Windows6.1-KB2999226-x86.msu`, 629,006 bytes, SHA-256 `909e76c81ef0eb176144b253ddffe7a8fdfacebfaa15e97def003d2262fbf084`) unpacks to cab entries named `0`–`23`, and each payload starts with `PA30` — Microsoft's patch-stream container, which `expand`, `cabextract` and 7-Zip will not decode into a DLL. Recovering the files needs a decompressor we would be writing blind. The x64 MSU is not in that folder either. |
| Windows SDK `Redist\<ver>\ucrt\DLLs\<arch>` | **Primary.** Clean names, both architectures, documented app-local source; the SDK is already on the runner because `build.rs` assembles `win7_compat_shim_x86.asm` with `ml.exe` from it. |
| `%SystemRoot%\System32\downlevel` + `SysWOW64\downlevel` | **Fallback, and the only source for the 29 core names.** Same files the OS carries for downlevel deployment; present on the Server 2022 images the runners use. The core names come from installing Microsoft's official `vc_redist` on the runner first (the job step does this) — that package is exactly what Microsoft ships to put those forwarders on an un-updated Windows 7, so it is the honest provenance for them. |
| `LAMSUITE_UCRT_DIR` | **Always available override**, used when a specific UCRT build must be pinned for one store or one release. |

Unverified assumption: that `windows-latest` actually carries `Redist\*\ucrt\DLLs` for the crt names
and that the installed vc_redist lands the core names in the searched OS folders. If either misses,
staging aborts with the full searched list, which is the intended loud failure.

## Bundling and gate design

`scripts/prepare-ucrt-app-local.cjs <arch>` wipes and refills
`frontend/src-tauri/ucrt/`, copies the same files into `frontend/src-tauri/WebView2FixedRuntime/`,
writes `manifest.json` (arch, per-file SHA-256, size, source path) and refuses to run when the
WebView2 runtime is absent or the wrong architecture — which is also what forces step order in CI,
because the WebView2 stager wipes and repopulates that folder on an architecture switch.

`scripts/verify-win7-binary-imports.cjs` gained a second output on top of the banned-entry-point
list: which PE imports which `api-ms-win-*` set, plus its architecture. With `--ucrt-dir` it becomes
a hard gate (any imported stageable api-set name missing from both the image folder and the staged
folder fails the build); without it the same information is advisory. The legacy job passes
`--ucrt-dir` and scans the built exe, the staged `ucrt/` folder and `WebView2FixedRuntime/`, so a
future dependency that pulls in a new `api-ms-win-*` import — or a forwarder that `ucrtbase.dll`
needs — breaks the build instead of the till. WinRT names are advisory by design (see above), and
banned-entry-point findings inside `WebView2FixedRuntime` warn instead of failing.

That gate reads the **staged folder**, which is why it passed while the installer was wrong. The
installer itself is now checked too: `scripts/verify-ucrt-installer-layout.cjs <setup.exe>` lists the
built NSIS with `7z l -slt` and fails if any pinned name is missing, or if any path segment is a
directory named like a DLL. It is a step in both `release.yml` (before any asset reaches the draft
release) and the dry run, and its listing logic is covered by `scripts/ucrt-installer-layout.test.cjs`,
which runs on macOS against synthetic listings — including the exact v3.3.7 entry shape.

## When a file cannot answer: rewriting the imported module — disproven for the sysinfo case

The v3.3.9 theory was that `api-ms-win-core-sysinfo-l1-2-0.dll` is imported by **our exe** and that
no honest file exists for that name, so `MODULE_PATCHES` rewrote the module string to `kernel32.dll`
(which carries the contract on Windows 7). The till's "still im getting above error" report, plus
opening the shipped v3.3.9 installer with 7z and scanning the real payload PEs locally, disproved the
premise: the importing image is the bundled **`ucrtbase.dll`** — Microsoft's downlevel CRT build
statically imports 29 `api-ms-win-core-*` sets — and a module rewrite of our exe could never touch a
Microsoft image. The rewrite stays (it is inert, and the entry-point renames remain useful), but the
fix is to ship the 29 core names as physical forwarder files beside `ucrtbase.dll`, in `$INSTDIR` and
in `WebView2FixedRuntime/`.

The source is Microsoft's official VC++ redistributable (`https://aka.ms/vs/17/release/vc_redist.<arch>.exe`):
it exists precisely to place these files on an un-updated Windows 7. The CI legacy job installs it
silently (exit codes 0/3010 accepted, plus 1638 "another version is already installed" — the state
the v3.3.10 run met, since the runner image ships the redist already), after which the stager's
existing `System32` / `SysWOW64` search paths resolve every name. The residual risk is a **WinRT** api set (`api-ms-win-core-winrt-*`), which
no package Microsoft ships for Windows 7 carries: the gate reports those as advisory because the only
importers (`vccorlib140.dll`, `notification_helper.exe`, `dwritemin.dll`) are never loaded by the till.

## Release sequencing

`continue-on-error: ${{ matrix.arch == 'x86' }}` stays as it is for v3.3.7. Promoting the x86 leg to
blocking is deferred until one Actions run proves staging plus the gate on that architecture; the
safety that matters meanwhile is in `scripts/legacy-platforms.cjs`, which treats `windows-i686` as
not required, so a failed x86 leg means those tills are simply not offered the update rather than
being offered a broken one.

## Not proven by this plan

Nothing here has been executed on Windows: no `tauri build`, no NSIS run, no installer contents
inspection, and no launch on the field till. The PE parsing and all staging logic are covered by
synthetic-binary tests that do run on macOS, plus a local scan of the real binaries extracted from the
shipped v3.3.9 installer (which is how the 29-name list was obtained), but the placement claim rests on
reading tauri 1.x source and on the stager's Windows-host resolution. `.github/workflows/win7-ucrt-dryrun.yml`
is the pre-tag check that has to retire that gap: it builds the real legacy NSIS installer on
`windows-latest` (installing vc_redist first), then asserts the staging `[PASS]`, the gate's
`[PASS]` with the staged `ucrt/` and `WebView2FixedRuntime/` folders scanned under `--ucrt-dir`, and
that a 7-Zip listing of the `.exe` names all 45 UCRT files — none of which requires a release, a
signing key, or the updates server.
