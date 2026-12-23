#!/usr/bin/env node

/**
 * Stages the app-local Universal CRT (UCRT) for the Windows Legacy builds.
 * Usage: node scripts/prepare-ucrt-app-local.cjs [x64|x86]   (default x64)
 *
 * Windows 7 SP1 ships no UCRT, so a binary that imports api-ms-win-crt-*.dll dies at
 * launch with "The program can't start because api-ms-win-crt-string-l1-1-0.dll is
 * missing from your computer". Placing the UCRT beside the executable is Microsoft's
 * supported (explicitly "not recommended") app-local deployment path, and it is the
 * only option for tills that never reach Windows Update.
 *
 * UCRT_FILES is what the till needs beside every image that uses the CRT: the CRT forwarders
 * KB2999226 drops into %SystemRoot%\System32 on Windows 7, plus the core API-set forwarders that
 * ucrtbase.dll itself imports (Windows 7 resolves those only as physical files, never through an
 * API-set schema). tauri.legacy.conf.json installs the same names flat next to the app executable
 * through `bundle.resources`, so the list and the config are cross-checked here and must never drift.
 *
 * No Windows binary is committed: files are resolved from the build host at build time,
 * in the order below, and every candidate is verified to match the requested architecture.
 *   1. LAMSUITE_UCRT_DIR (operator-supplied, e.g. a copy pinned from one patched machine)
 *   2. Windows SDK redist: Windows Kits\10\Redist\<ver>\ucrt\DLLs\<arch>
 *   3. The build OS itself: System32 / SysWOW64 plus their `downlevel` API-set folders —
 *      after the official VC++ redistributable is installed (the CI steps do that), this is
 *      where the core forwarders live, because that is exactly the package Microsoft ships
 *      to put them on an un-updated Windows 7.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const UCRT_FILES = [
  'ucrtbase.dll',
  // Universal CRT contract. Windows 7 only has these as physical files after KB2999226/KB3118401;
  // these are the names the app exe and the WebView2 runtime DLLs import directly.
  'api-ms-win-crt-conio-l1-1-0.dll',
  'api-ms-win-crt-convert-l1-1-0.dll',
  'api-ms-win-crt-environment-l1-1-0.dll',
  'api-ms-win-crt-filesystem-l1-1-0.dll',
  'api-ms-win-crt-heap-l1-1-0.dll',
  'api-ms-win-crt-locale-l1-1-0.dll',
  'api-ms-win-crt-math-l1-1-0.dll',
  'api-ms-win-crt-multibyte-l1-1-0.dll',
  'api-ms-win-crt-private-l1-1-0.dll',
  'api-ms-win-crt-process-l1-1-0.dll',
  'api-ms-win-crt-runtime-l1-1-0.dll',
  'api-ms-win-crt-stdio-l1-1-0.dll',
  'api-ms-win-crt-string-l1-1-0.dll',
  'api-ms-win-crt-time-l1-1-0.dll',
  'api-ms-win-crt-utility-l1-1-0.dll',
  // Downlevel core contracts. ucrtbase.dll itself imports every one of these, and Windows 7 has no
  // API-set schema, so each must be a physical file beside ucrtbase.dll. v3.3.8/3.3.9 shipped only
  // the CRT names above and the till reported the first missing core name —
  // "api-ms-win-core-sysinfo-l1-2-0.dll is missing" — which is not a file KB3118401 carries and is
  // why no import rewrite of our exe could answer it. The list is exactly the api-set imports of the
  // downlevel ucrtbase.dll Microsoft publishes (verified against the shipped v3.3.9 installer).
  'api-ms-win-core-console-l1-1-0.dll',
  'api-ms-win-core-datetime-l1-1-0.dll',
  'api-ms-win-core-debug-l1-1-0.dll',
  'api-ms-win-core-errorhandling-l1-1-0.dll',
  'api-ms-win-core-fibers-l1-1-0.dll',
  'api-ms-win-core-fibers-l1-1-1.dll',
  'api-ms-win-core-file-l1-1-0.dll',
  'api-ms-win-core-file-l1-2-0.dll',
  'api-ms-win-core-file-l2-1-0.dll',
  'api-ms-win-core-handle-l1-1-0.dll',
  'api-ms-win-core-heap-l1-1-0.dll',
  'api-ms-win-core-interlocked-l1-1-0.dll',
  'api-ms-win-core-kernel32-legacy-l1-1-1.dll',
  'api-ms-win-core-libraryloader-l1-1-0.dll',
  'api-ms-win-core-localization-l1-2-0.dll',
  'api-ms-win-core-memory-l1-1-0.dll',
  'api-ms-win-core-namedpipe-l1-1-0.dll',
  'api-ms-win-core-processenvironment-l1-1-0.dll',
  'api-ms-win-core-processthreads-l1-1-0.dll',
  'api-ms-win-core-processthreads-l1-1-1.dll',
  'api-ms-win-core-profile-l1-1-0.dll',
  'api-ms-win-core-rtlsupport-l1-1-0.dll',
  'api-ms-win-core-string-l1-1-0.dll',
  'api-ms-win-core-synch-l1-1-0.dll',
  'api-ms-win-core-synch-l1-2-0.dll',
  'api-ms-win-core-sysinfo-l1-1-0.dll',
  'api-ms-win-core-sysinfo-l1-2-0.dll',
  'api-ms-win-core-timezone-l1-1-0.dll',
  'api-ms-win-core-util-l1-1-0.dll',
];

const PE_MACHINE = { x64: 0x8664, x86: 0x014c };

const repoRoot = path.resolve(__dirname, '..');
const srcTauri = path.join(repoRoot, 'frontend', 'src-tauri');
const ucrtDir = path.join(srcTauri, 'ucrt');
const runtimeDir = path.join(srcTauri, 'WebView2FixedRuntime');
const legacyConfPath = path.join(srcTauri, 'tauri.legacy.conf.json');

/** Architecture of a PE image, or null when the file is not a readable PE. */
function peArch(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const head = Buffer.alloc(4096);
    const read = fs.readSync(fd, head, 0, head.length, 0);
    if (read < 64 || head.readUInt16LE(0) !== 0x5a4d) return null;
    const pe = head.readUInt32LE(0x3c);
    if (pe + 6 > read || head.readUInt32LE(pe) !== 0x00004550) return null;
    return head.readUInt16LE(pe + 4);
  } finally {
    fs.closeSync(fd);
  }
}

function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

/** Directories searched for the UCRT DLLs, highest priority first. */
function candidateSources(targetArch) {
  const dirs = [];
  if (process.env.LAMSUITE_UCRT_DIR) {
    dirs.push(process.env.LAMSUITE_UCRT_DIR);
  }

  const programFiles = [
    process.env['ProgramFiles(x86)'],
    process.env.ProgramFiles,
    'C:\\Program Files (x86)',
    'C:\\Program Files',
  ].filter(Boolean);

  for (const pf of programFiles) {
    const redist = path.join(pf, 'Windows Kits', '10', 'Redist');
    if (fs.existsSync(redist)) {
      const versions = fs
        .readdirSync(redist)
        .filter((v) => /^\d+\.\d+\.\d+/.test(v))
        .sort()
        .reverse();
      // Newest SDK first: an operator who wants a specific build overrides with LAMSUITE_UCRT_DIR.
      for (const version of versions) {
        dirs.push(path.join(redist, version, 'ucrt', 'DLLs', targetArch));
      }
    }
    dirs.push(path.join(redist, 'ucrt', 'DLLs', targetArch)); // pre-10.0.10240 layout
  }

  const sysRoot = process.env.SystemRoot || process.env.windir || 'C:\\Windows';
  const systemDir = targetArch === 'x64' ? 'System32' : 'SysWOW64';
  dirs.push(path.join(sysRoot, systemDir, 'downlevel'));
  dirs.push(path.join(sysRoot, systemDir));

  return dirs;
}

/**
 * Finds every UCRT file for `targetArch`, first source directory wins.
 * Returns { found: Map<name, { source, sha256, size }>, missing: string[], searched: string[] }.
 */
function resolveUcrtFiles(targetArch, log = console.log) {
  const searched = [];
  const found = new Map();

  for (const dir of candidateSources(targetArch)) {
    searched.push(dir);
    if (!fs.existsSync(dir)) continue;

    for (const name of UCRT_FILES) {
      if (found.has(name)) continue;
      const file = path.join(dir, name);
      if (!fs.existsSync(file) || !fs.statSync(file).isFile()) continue;

      const machine = peArch(file);
      if (machine !== PE_MACHINE[targetArch]) {
        log(
          `[WARN] Skipping ${file}: PE machine 0x${(machine ?? 0).toString(16)} is not a ${targetArch} binary.`
        );
        continue;
      }

      found.set(name, { source: file, sha256: sha256(file), size: fs.statSync(file).size });
    }
  }

  return { found, missing: UCRT_FILES.filter((name) => !found.has(name)), searched };
}

/** The WebView2 fixed runtime is a separate process and needs its own UCRT copy. */
function assertRuntimeStaged(targetArch) {
  const runtimeExe = path.join(runtimeDir, 'msedgewebview2.exe');
  if (!fs.existsSync(runtimeExe)) {
    throw new Error(
      `[FATAL] ${runtimeExe} is missing. Run scripts/prepare-webview2-fixed-runtime.cjs ${targetArch} ` +
        'before staging the UCRT, so the runtime folder is not wiped after the DLLs land in it.'
    );
  }
  const machine = peArch(runtimeExe);
  if (machine !== PE_MACHINE[targetArch]) {
    throw new Error(
      `[FATAL] The staged WebView2 runtime at ${runtimeDir} is not a ${targetArch} build ` +
        `(PE machine 0x${(machine ?? 0).toString(16)}). Re-run prepare-webview2-fixed-runtime.cjs ${targetArch}.`
    );
  }
  return runtimeExe;
}

/**
 * tauri.legacy.conf.json must list exactly the staged files, each mapped to "" so the installer
 * puts them in the application folder. In tauri 1.x a resources map value is a destination
 * *directory* (`ResourcePathsIter` builds the target as `dest.join(sourceFileName)`), so naming the
 * file there installs `$INSTDIR\ucrtbase.dll\ucrtbase.dll`: a folder shadows the DLL and the loader
 * fails with STATUS_FILE_IS_A_DIRECTORY (0xC00000BA) on the till. v3.3.7 shipped exactly that.
 */
function assertLegacyConfigMatches(confPath = legacyConfPath) {
  if (!fs.existsSync(confPath)) {
    return [`Legacy config not found at ${confPath}`];
  }

  let resources;
  try {
    const conf = JSON.parse(fs.readFileSync(confPath, 'utf8'));
    resources = conf?.tauri?.bundle?.resources;
  } catch (e) {
    return [`Legacy config ${confPath} is not readable JSON: ${e.message}`];
  }

  if (!resources || typeof resources !== 'object' || Array.isArray(resources)) {
    return [
      `${confPath} has no tauri.bundle.resources map; the app-local UCRT cannot reach the executable folder.` +
        ' A list entry would nest the DLL under $INSTDIR\\ucrt, which the loader ignores.',
    ];
  }

  const problems = [];
  const expected = new Set(UCRT_FILES.map((name) => `ucrt/${name}`));

  for (const [source, target] of Object.entries(resources)) {
    const key = source.replace(/^\.\//, '');
    if (!key.startsWith('ucrt/')) continue;
    const name = key.slice('ucrt/'.length);
    if (!UCRT_FILES.includes(name)) {
      problems.push(`Unexpected UCRT resource "${name}" is not in UCRT_FILES.`);
    } else if (target !== '') {
      problems.push(
        `Resource "${source}" maps to "${target}", which tauri reads as a folder: ${name} would land in` +
          ` $INSTDIR\\${target} instead of beside the executable. Map it to "" instead.`
      );
    }
    expected.delete(key);
  }

  for (const key of expected) {
    problems.push(`Legacy config is missing the resource entry "./${key}".`);
  }

  return problems;
}

function main() {
  const arch = process.argv[2] || 'x64';
  if (!['x64', 'x86'].includes(arch)) {
    throw new Error(`[FATAL] Unknown architecture "${arch}". Use x64 or x86.`);
  }

  console.log('=== Staging app-local Universal CRT for the Legacy build ===');
  console.log(`Architecture: ${arch}`);

  const runtimeExe = assertRuntimeStaged(arch);

  const configProblems = assertLegacyConfigMatches();
  if (configProblems.length > 0) {
    console.error('[FATAL] tauri.legacy.conf.json does not match the staged UCRT set:');
    for (const problem of configProblems) {
      console.error(`  - ${problem}`);
    }
    process.exit(1);
  }

  const { found, missing, searched } = resolveUcrtFiles(arch);

  if (missing.length > 0) {
    console.error('[FATAL] Could not resolve the app-local UCRT set.');
    console.error(`Missing ${missing.length} file(s): ${missing.join(', ')}`);
    console.error('Searched:');
    for (const dir of searched) {
      console.error(`  - ${dir}${fs.existsSync(dir) ? '' : ' (absent)'}`);
    }
    console.error(
      'Fix: install the Windows 10/11 SDK Universal CRT redist on the build host, or point\n' +
        'LAMSUITE_UCRT_DIR at a folder holding the same-architecture UCRT files (for example a\n' +
        'copy of Redist\\ucrt\\DLLs\\' + arch + ' from any machine with the SDK).'
    );
    process.exit(1);
  }

  fs.rmSync(ucrtDir, { recursive: true, force: true });
  fs.mkdirSync(ucrtDir, { recursive: true });

  const manifest = {
    arch,
    stagedAt: new Date().toISOString(),
    ucrtbaseSource: found.get('ucrtbase.dll').source,
    files: [],
  };

  let total = 0;
  for (const name of UCRT_FILES) {
    const entry = found.get(name);
    const staged = path.join(ucrtDir, name);
    fs.copyFileSync(entry.source, staged);
    // msedgewebview2.exe resolves imports from its own folder, not the app folder.
    fs.copyFileSync(entry.source, path.join(runtimeDir, name));
    manifest.files.push({ name, sha256: entry.sha256, size: entry.size, source: entry.source });
    total += entry.size;
  }

  manifest.totalBytes = total;
  manifest.installedNextTo = [
    'the application executable (tauri.bundle.resources in tauri.legacy.conf.json)',
    path.relative(repoRoot, runtimeDir),
  ];
  fs.writeFileSync(path.join(ucrtDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);

  console.log(
    `[PASS] Staged ${UCRT_FILES.length} UCRT file(s) (${Math.round(total / (1024 * 1024))} MB) ` +
      `from ${path.dirname(found.get('ucrtbase.dll').source)}.`
  );
  console.log(`       ${path.relative(repoRoot, ucrtDir)} -> $INSTDIR via bundle.resources`);
  console.log(`       ${path.relative(repoRoot, runtimeDir)} -> beside ${path.basename(runtimeExe)}`);
  console.log(`       Manifest: ${path.relative(repoRoot, path.join(ucrtDir, 'manifest.json'))}`);
}

if (require.main === module) {
  main();
}

module.exports = { UCRT_FILES, peArch, candidateSources, resolveUcrtFiles, assertLegacyConfigMatches };
