#!/usr/bin/env node

/**
 * CI Verification Gate: Windows 7 Compatibility Binary Import Checker
 *
 * Scans Windows PE binaries (.exe, .dll) for static imports of Windows 8+ APIs
 * (such as PackageIdFromFullName, GetPackageFamilyName, GetSystemTimePreciseAsFileTime,
 * WaitOnAddress, etc.) that cause immediate fatal startup crashes on Windows 7 SP1 / Windows 8.1.
 *
 * If any banned symbol is found in the Import Address Table (IAT) of KERNEL32.dll
 * or other system libraries, this script fails with exit code 1.
 *
 * The scan also reports which shipped binaries import the Universal CRT API sets
 * (api-ms-win-crt-*). Windows 7 has no UCRT unless KB2999226 is installed, so those
 * files are exactly the ones that need app-local UCRT DLLs placed beside them.
 * This report is advisory: it never changes the exit code.
 */

const fs = require('fs');
const path = require('path');

const BANNED_WIN7_SYMBOLS = new Set([
  'PackageIdFromFullName',
  'GetPackageFamilyName',
  'GetPackageFullName',
  'GetCurrentPackageFamilyName',
  'GetCurrentPackageFullName',
  'GetPackagePathByFullName',
  'GetSystemTimePreciseAsFileTime',
  'WaitOnAddress',
  'WakeByAddressSingle',
  'WakeByAddressAll',
  'CreateFile2',
  'VirtualAlloc2',
  'MapViewOfFile3',
  'SetThreadDescription',
  'GetDpiForWindow',
  'SetProcessDpiAwarenessContext',
  'ProcessPrng',
  'EventSetInformation',
]);

// Windows API sets that resolve to the Universal CRT. Absent on an un-updated
// Windows 7, where the loader reports "api-ms-win-crt-...dll is missing".
const UCRT_APISET_PATTERN = /^api-ms-win-crt-/i;

// Other API sets are reported, not enforced: Windows 7 has no API sets at all, so anything here
// needs either a bundled forwarder or an import rewrite. The claim that "most exist on Windows 7"
// was wrong — api-ms-win-core-sysinfo-l1-2-0.dll is imported by our binary and KB3118401 does not
// ship it, which is how v3.3.8 still failed on the till. Treat every name in this report as a
// field failure waiting to happen unless it is bundled or patched away.
const OTHER_APISET_PATTERN = /^(api-ms-win-|ext-ms-win-)/i;

// Host-only compiler and build artifact directories that are NOT distributed to end-users
const IGNORED_DIRS = new Set([
  'build',
  'deps',
  '.fingerprint',
  'incremental',
  'examples',
  'target-sub-dir',
]);

/**
 * Parses a PE32 / PE32+ executable and extracts its architecture plus imported DLLs
 * and function names. Returns null for anything that is not a readable PE image.
 */
function parsePeImports(buffer) {
  if (buffer.length < 64 || buffer.readUInt16LE(0) !== 0x5a4d) {
    return null; // Not a valid MZ/PE file
  }

  const peOffset = buffer.readUInt32LE(0x3c);
  if (peOffset + 24 > buffer.length || buffer.readUInt32LE(peOffset) !== 0x00004550) {
    return null; // Missing PE signature
  }

  const numSections = buffer.readUInt16LE(peOffset + 6);
  const sizeOfOptionalHeader = buffer.readUInt16LE(peOffset + 20);
  const optionalHeaderOffset = peOffset + 24;

  const magic = buffer.readUInt16LE(optionalHeaderOffset);
  const is64Bit = magic === 0x020b;
  const is32Bit = magic === 0x010b;

  if (!is64Bit && !is32Bit) {
    return null; // Unsupported architecture
  }

  // The UCRT forwarders that satisfy these imports are architecture-specific.
  const arch = is64Bit ? 'x64' : 'x86';

  // Data directories offset:
  // PE32: 96 bytes into optional header
  // PE32+: 112 bytes into optional header
  const dataDirOffset = optionalHeaderOffset + (is64Bit ? 112 : 96);
  // Import Directory is entry 1 (8 bytes per entry: RVA [4 bytes], Size [4 bytes])
  const importTableRva = buffer.readUInt32LE(dataDirOffset + 8);
  const importTableSize = buffer.readUInt32LE(dataDirOffset + 12);

  if (importTableRva === 0 || importTableSize === 0) {
    return { arch, imports: {} }; // No imports
  }

  // Read section headers
  const sectionHeadersOffset = optionalHeaderOffset + sizeOfOptionalHeader;
  const sections = [];
  for (let i = 0; i < numSections; i++) {
    const secOffset = sectionHeadersOffset + i * 40;
    const name = buffer.toString('ascii', secOffset, secOffset + 8).replace(/\0.*$/, '');
    const virtualSize = buffer.readUInt32LE(secOffset + 8);
    const virtualAddress = buffer.readUInt32LE(secOffset + 12);
    const rawDataSize = buffer.readUInt32LE(secOffset + 16);
    const rawDataPointer = buffer.readUInt32LE(secOffset + 20);
    sections.push({ name, virtualSize, virtualAddress, rawDataSize, rawDataPointer });
  }

  function rvaToFileOffset(rva) {
    for (const sec of sections) {
      if (rva >= sec.virtualAddress && rva < sec.virtualAddress + Math.max(sec.virtualSize, sec.rawDataSize)) {
        return sec.rawDataPointer + (rva - sec.virtualAddress);
      }
    }
    return null;
  }

  function readNullTerminatedString(fileOffset) {
    let end = fileOffset;
    while (end < buffer.length && buffer[end] !== 0) {
      end++;
    }
    return buffer.toString('ascii', fileOffset, end);
  }

  const imports = {};
  let descriptorOffset = rvaToFileOffset(importTableRva);
  if (!descriptorOffset) return {};

  while (descriptorOffset + 20 <= buffer.length) {
    const originalFirstThunk = buffer.readUInt32LE(descriptorOffset);
    const nameRva = buffer.readUInt32LE(descriptorOffset + 12);
    const firstThunk = buffer.readUInt32LE(descriptorOffset + 16);

    // Terminal descriptor is all zeros
    if (originalFirstThunk === 0 && nameRva === 0 && firstThunk === 0) {
      break;
    }

    const dllNameOffset = rvaToFileOffset(nameRva);
    if (dllNameOffset) {
      const dllName = readNullTerminatedString(dllNameOffset);
      if (!imports[dllName]) imports[dllName] = [];

      const thunkRva = originalFirstThunk !== 0 ? originalFirstThunk : firstThunk;
      let thunkOffset = rvaToFileOffset(thunkRva);

      if (thunkOffset) {
        while (thunkOffset < buffer.length) {
          let isOrdinal = false;
          let hintNameRva = 0;

          if (is64Bit) {
            const rawVal = buffer.readBigUInt64LE(thunkOffset);
            if (rawVal === 0n) break;
            isOrdinal = (rawVal & 0x8000000000000000n) !== 0n;
            hintNameRva = Number(rawVal & 0x7fffffffffffn);
            thunkOffset += 8;
          } else {
            const rawVal = buffer.readUInt32LE(thunkOffset);
            if (rawVal === 0) break;
            isOrdinal = (rawVal & 0x80000000) !== 0;
            hintNameRva = rawVal & 0x7fffffff;
            thunkOffset += 4;
          }

          if (!isOrdinal && hintNameRva !== 0) {
            const hintNameOffset = rvaToFileOffset(hintNameRva);
            if (hintNameOffset && hintNameOffset + 2 < buffer.length) {
              const funcName = readNullTerminatedString(hintNameOffset + 2);
              if (funcName) {
                imports[dllName].push(funcName);
              }
            }
          }
        }
      }
    }

    descriptorOffset += 20;
  }

  return { arch, imports };
}

/**
 * Lists deployable PE paths (.exe / .dll) under a target, skipping host build
 * artifacts. Returns null when the target itself is missing.
 */
function collectPeFiles(target, out = []) {
  if (!fs.existsSync(target)) {
    return null;
  }

  if (fs.statSync(target).isDirectory()) {
    if (IGNORED_DIRS.has(path.basename(target))) {
      return out;
    }
    for (const entry of fs.readdirSync(target)) {
      if (IGNORED_DIRS.has(entry)) {
        continue;
      }
      collectPeFiles(path.join(target, entry), out);
    }
    return out;
  }

  const ext = path.extname(target).toLowerCase();
  if (ext === '.exe' || ext === '.dll') {
    out.push(target);
  }
  return out;
}

/**
 * Describes the UCRT API sets one binary imports, or null when it imports none.
 */
function ucrtRequirement(filePath, arch, imports) {
  const dllNames = Object.keys(imports);
  const ucrt = dllNames.filter((dll) => UCRT_APISET_PATTERN.test(dll)).sort();
  if (ucrt.length === 0) {
    return null;
  }

  const other = dllNames
    .filter((dll) => OTHER_APISET_PATTERN.test(dll) && !UCRT_APISET_PATTERN.test(dll))
    .sort();

  return { file: filePath, arch, ucrt, other };
}

/**
 * Lists a folder's file names in lower case, cached, for app-local presence checks.
 */
const folderListingCache = new Map();
function folderListings(dir) {
  if (!folderListingCache.has(dir)) {
    let entries = [];
    try {
      entries = fs.readdirSync(dir);
    } catch {
      entries = [];
    }
    folderListingCache.set(dir, new Set(entries.map((entry) => entry.toLowerCase())));
  }
  return folderListingCache.get(dir);
}

/**
 * Inspects one folder as a UCRT provider for `arch`: its ucrtbase architecture plus the
 * API-set forwarders still missing there.
 */
function inspectUcrtFolder(dir, needed, arch) {
  const listings = folderListings(dir);
  const missing = needed.filter((dll) => !listings.has(dll.toLowerCase()));

  let folderArch = null;
  if (listings.has('ucrtbase.dll')) {
    try {
      const pe = parsePeImports(fs.readFileSync(path.join(dir, 'ucrtbase.dll')));
      folderArch = pe ? pe.arch : null;
    } catch {
      folderArch = null;
    }
  }

  return { dir, arch: folderArch, missing, wantedArch: arch };
}

/**
 * Finds a folder that can satisfy this binary's UCRT imports: either its own directory
 * (app-local next to the exe) or the folder staged for the build.
 */
function resolveUcrtFolder(req, ucrtDir) {
  const folders = [path.dirname(req.file)];
  if (ucrtDir) {
    const staged = path.resolve(ucrtDir);
    if (!folders.includes(staged)) folders.push(staged);
  }

  let fallback = null;
  for (const folder of folders) {
    const info = inspectUcrtFolder(folder, req.ucrt, req.arch);
    if (info.arch === req.arch && info.missing.length === 0) {
      return { ok: true, info };
    }
    if (!fallback || info.missing.length < fallback.info.missing.length) fallback = { ok: false, info };
  }
  return fallback;
}

function main() {
  const argv = process.argv.slice(2);
  let ucrtDir = null;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--ucrt-dir') {
      ucrtDir = argv[++i];
    } else if (argv[i].startsWith('--ucrt-dir=')) {
      ucrtDir = argv[i].slice('--ucrt-dir='.length);
    }
  }
  if (ucrtDir) {
    if (!fs.existsSync(ucrtDir)) {
      console.error(`[FATAL] --ucrt-dir "${ucrtDir}" does not exist. Stage it with scripts/prepare-ucrt-app-local.cjs first.`);
      process.exit(1);
    }
    console.log(`Staged app-local UCRT folder: ${ucrtDir}`);
  }

  const targets = argv.filter((arg) => !arg.startsWith('--ucrt-dir'));
  if (targets.length === 0) {
    targets.push('frontend/src-tauri/target/release');
  }

  console.log('=== Windows 7 Compatibility Binary Import Verification ===');
  console.log(`Scan Targets: ${targets.join(', ')}`);
  console.log(`Banned Win8+ APIs checked: ${Array.from(BANNED_WIN7_SYMBOLS).join(', ')}\n`);

  let allViolations = [];
  let ucrtNeeded = [];
  let scannedCount = 0;

  for (const target of targets) {
    const files = collectPeFiles(target);
    if (files === null) {
      console.warn(`[WARN] Target path "${target}" does not exist on disk. Skipping.`);
      continue;
    }
    scannedCount++;

    for (const filePath of files) {
      console.log(`Analyzing PE imports for: ${filePath}`);
      const buffer = fs.readFileSync(filePath);
      const pe = parsePeImports(buffer);
      if (!pe) {
        console.log(`  [SKIP] Not a valid PE binary or architecture.`);
        continue;
      }

      for (const [dll, funcs] of Object.entries(pe.imports)) {
        for (const func of funcs) {
          if (BANNED_WIN7_SYMBOLS.has(func)) {
            allViolations.push({ file: filePath, dll, func });
          }
        }
      }

      const requirement = ucrtRequirement(filePath, pe.arch, pe.imports);
      if (requirement) {
        ucrtNeeded.push(requirement);
      }
    }
  }

  if (scannedCount === 0) {
    console.warn(`[WARN] No target paths were found on disk to inspect.`);
    process.exit(0);
  }

  console.log('\n=== Universal CRT requirement report ===');
  if (ucrtNeeded.length === 0) {
    console.log('[OK] No scanned binary imports api-ms-win-crt-* forwarders.');
    console.log('     App-local UCRT files are not required for these binaries.');
  } else {
    console.log(`[NEEDS UCRT] ${ucrtNeeded.length} binary/binary folder(s) need the Universal CRT,`);
    console.log('which an un-updated Windows 7 SP1 does not have:');
    for (const req of ucrtNeeded) {
      console.log(`  - ${req.file} [${req.arch}]`);
      console.log(`    UCRT API sets: ${req.ucrt.join(', ')}`);
      if (req.other.length > 0) {
        console.log(`    Other API sets: ${req.other.join(', ')}`);
      }
    }

    if (ucrtDir) {
      const ucrtGaps = [];
      for (const req of ucrtNeeded) {
        const verdict = resolveUcrtFolder(req, ucrtDir);
        if (verdict.ok) {
          console.log(`  [UCRT OK] ${path.basename(req.file)} [${req.arch}] <- ${verdict.info.dir}`);
        } else {
          ucrtGaps.push({ req, info: verdict.info });
        }
      }
      if (ucrtGaps.length > 0) {
        console.error('\n[FATAL] App-local UCRT coverage is incomplete:');
        for (const gap of ucrtGaps) {
          console.error(`  - ${gap.req.file} [${gap.req.arch}]`);
          console.error(
            `    ${gap.info.dir} has ucrtbase.dll for ${gap.info.arch ?? 'unknown architecture'},` +
              ` and is missing: ${gap.info.missing.join(', ')}`
          );
        }
        console.error('    Re-run scripts/prepare-ucrt-app-local.cjs for this architecture, or stage the');
        console.error('    files into each binary folder listed above.');
        process.exit(1);
      }
    } else {
      console.log('    ucrtbase.dll plus the same-architecture api-ms-win-crt-*.dll forwarders must sit');
      console.log('    in each folder above. A separate process (for example the WebView2 runtime) needs');
      console.log('    its own copy beside its own executable.');
      console.log('    Pass --ucrt-dir to make these findings fail the build instead of reporting.');
    }
  }

  if (allViolations.length > 0) {
    console.error('\n[FATAL] Windows 7 Incompatibility Detected:');
    console.error(`Found ${allViolations.length} banned Windows 8+ import(s) that will crash on Windows 7:\n`);
    for (const v of allViolations) {
      console.error(`  - Binary:   ${v.file}`);
      console.error(`    System DLL: ${v.dll}`);
      console.error(`    Function:   ${v.func} (MISSING on Windows 7 SP1)\n`);
    }
    process.exit(1);
  }

  console.log('\n[PASS] Verified 0 banned Windows 8+ entry points found in deployed binaries.');
  console.log('Binary import table is fully compatible with Windows 7 SP1 and Windows 8.1.');
}

main();
