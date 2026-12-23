#!/usr/bin/env node

/**
 * Post-Build Windows 7 Compatibility Binary Import Patcher
 *
 * For MSVC builds where the toolchain injects Windows 8+ API import names
 * (specifically GetSystemTimePreciseAsFileTime in KERNEL32.dll) that have exact
 * signature-compatible Windows 7 equivalents (GetSystemTimeAsFileTime), this script
 * patches the Import Name Table in the PE binary in-place without altering file size
 * or section offsets.
 *
 * MODULE_PATCHES does the same for an imported *module* Windows 7 cannot have at all:
 * API sets do not exist before Windows 8, so the name is rewritten to the system DLL
 * that carries the contract downlevel.
 */

const fs = require('fs');
const path = require('path');

const PATCHES = [
  {
    original: Buffer.from('GetSystemTimePreciseAsFileTime\0', 'ascii'),
    // GetSystemTimeAsFileTime is 23 chars. 23 + 8 nulls = 31 bytes (exact match)
    replacement: Buffer.from('GetSystemTimeAsFileTime\0\0\0\0\0\0\0\0', 'ascii'),
    name: 'GetSystemTimePreciseAsFileTime -> GetSystemTimeAsFileTime',
  },
];

const MODULE_PATCHES = [
  {
    // Windows 7 has no API sets, so this module never resolves there. KB3118401 does not ship it
    // either — its manifests carry only the 15 api-ms-win-crt-* forwarders plus core-file,
    // core-localization, core-processthreads, core-synch, core-timezone and core-xstate. The
    // sysinfo contract lives in kernel32.dll on Windows 7, and the one member of it that does not
    // (GetSystemTimePreciseAsFileTime) is renamed by PATCHES above.
    original: 'api-ms-win-core-sysinfo-l1-2-0.dll',
    replacement: 'kernel32.dll',
    name: 'api-ms-win-core-sysinfo-l1-2-0.dll -> kernel32.dll',
  },
];

/**
 * Offsets of a NUL-delimited, case-insensitive ASCII name in a PE blob — the shape the import
 * table uses. Comparing the upper-cased copy keeps offsets 1:1 with the original buffer, and the
 * surrounding-NUL rule skips any longer string that merely contains the name.
 */
function findAsciiNames(buffer, needle) {
  const upper = Buffer.from(buffer);
  for (let i = 0; i < upper.length; i += 1) {
    if (upper[i] >= 0x61 && upper[i] <= 0x7a) upper[i] -= 32; // a-z -> A-Z
  }
  const want = Buffer.from(needle.toUpperCase(), 'ascii');
  const hits = [];
  let index = 0;
  while ((index = upper.indexOf(want, index)) !== -1) {
    const startsClean = index === 0 || upper[index - 1] === 0x00;
    const endsClean = upper[index + want.length] === 0x00;
    if (startsClean && endsClean) hits.push(index);
    index += want.length;
  }
  return hits;
}

/** Rewrites imported module names in place, keeping every string's original byte span. */
function patchModules(buffer, filePath, report) {
  let modified = false;

  for (const { original, replacement, name } of MODULE_PATCHES) {
    // The linker may store the module with or without the .dll extension.
    for (const variant of [original, original.replace(/\.dll$/i, '')]) {
      const target = variant.toLowerCase().endsWith('.dll') ? replacement : replacement.replace(/\.dll$/i, '');
      const span = Buffer.byteLength(variant, 'ascii') + 1; // trailing NUL included
      if (Buffer.byteLength(target, 'ascii') + 1 > span) {
        throw new Error(`[FATAL] Module replacement "${target}" does not fit "${variant}".`);
      }
      const patch = Buffer.alloc(span);
      patch.write(target, 0, Buffer.byteLength(target, 'ascii'), 'ascii');

      for (const index of findAsciiNames(buffer, variant)) {
        console.log(`[PATCH] Patching ${name} at offset 0x${index.toString(16)} in ${filePath}`);
        patch.copy(buffer, index);
        modified = true;
        if (report) report.modules.add(original.toLowerCase());
      }
    }
  }

  return modified;
}

function patchBuffer(buffer, filePath, report) {
  let modified = false;

  for (const { original, replacement, name } of PATCHES) {
    let index = 0;
    while ((index = buffer.indexOf(original, index)) !== -1) {
      console.log(`[PATCH] Patching ${name} at offset 0x${index.toString(16)} in ${filePath}`);
      replacement.copy(buffer, index);
      modified = true;
      index += replacement.length;
    }
  }

  if (patchModules(buffer, filePath, report)) modified = true;

  return modified;
}

function patchFile(filePath, report) {
  const stats = fs.statSync(filePath);
  if (stats.isDirectory()) {
    const dirBase = path.basename(filePath);
    if (['build', 'deps', '.fingerprint', 'incremental'].includes(dirBase)) {
      return;
    }
    const entries = fs.readdirSync(filePath);
    for (const entry of entries) {
      patchFile(path.join(filePath, entry), report);
    }
    return;
  }

  const ext = path.extname(filePath).toLowerCase();
  if (ext !== '.exe' && ext !== '.dll') {
    return;
  }

  const buffer = fs.readFileSync(filePath);
  // Basic PE check
  if (buffer.length < 64 || buffer.readUInt16LE(0) !== 0x5a4d) {
    return;
  }

  const modified = patchBuffer(buffer, filePath, report);
  if (modified) {
    fs.writeFileSync(filePath, buffer);
    if (report) report.files.push(filePath);
    console.log(`[SUCCESS] Saved patched binary: ${filePath}`);
  }
}

function parseArgs(argv) {
  const targets = [];
  const requires = [];
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--require') {
      const value = argv[i + 1];
      if (!value || value.startsWith('--')) {
        throw new Error('--require needs an api set or module name, e.g. api-ms-win-core-sysinfo-l1-2-0.dll');
      }
      requires.push(value.toLowerCase());
      i += 1;
    } else {
      targets.push(argv[i]);
    }
  }
  if (targets.length === 0) targets.push('frontend/src-tauri/target/release');
  return { targets, requires };
}

function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`[FATAL] ${err.message}`);
    process.exit(2);
  }
  const { targets, requires } = options;

  console.log('=== Windows 7 Compatibility Binary Import Patcher ===');
  const report = { files: [], modules: new Set() };
  for (const target of targets) {
    const fullPath = path.resolve(target);
    if (fs.existsSync(fullPath)) {
      console.log(`Scanning and patching target: ${fullPath}`);
      patchFile(fullPath, report);
    } else {
      console.log(`Target not found (skipping): ${fullPath}`);
    }
  }

  console.log(
    `[SUMMARY] Patched ${report.files.length} PE file(s); module rewrites applied for: ` +
      `${report.modules.size > 0 ? [...report.modules].join(', ') : 'none'}.`
  );

  let failed = false;
  for (const wanted of requires) {
    if (!report.modules.has(wanted)) {
      console.error(
        `[FATAL] --require ${wanted}: no scanned PE imported that module, so nothing was rewritten.\n` +
          '        Either a bundled Microsoft image (ucrtbase.dll, msedgewebview2.exe) imports it —\n' +
          '        which needs an app-local forwarder, not an edit of our binary — or the name in the\n' +
          '        field dialog differs from the one patched here.'
      );
      failed = true;
    }
  }
  if (failed) process.exit(1);
}

if (require.main === module) {
  main();
}

module.exports = {
  PATCHES,
  MODULE_PATCHES,
  findAsciiNames,
  patchModules,
  patchBuffer,
  patchFile,
  parseArgs,
};
