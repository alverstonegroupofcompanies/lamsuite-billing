#!/usr/bin/env node

/**
 * Local regression test for scripts/verify-win7-binary-imports.cjs.
 *
 * The gate parses PE import tables, but the repo ships no Windows binaries to scan
 * from macOS, so these cases synthesise minimal PE32 / PE32+ images and run the
 * script as a child process. That covers both the banned-entry-point failure and the
 * Universal CRT requirement report, which decides where app-local UCRT DLLs go.
 *
 * Run with: node scripts/verify-win7-binary-imports.test.cjs
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const SCRIPT = path.join(__dirname, 'verify-win7-binary-imports.cjs');

/** Builds a single-section PE image whose IAT contains the requested imports. */
function buildPe({ is64Bit = false, imports = [] } = {}) {
  const thunkSize = is64Bit ? 8 : 4;
  const buf = Buffer.alloc(0x2000);

  buf.write('MZ', 0, 'ascii');
  buf.writeUInt32LE(0x80, 0x3c); // e_lfanew

  const coff = 0x80;
  buf.write('PE\0\0', coff, 'ascii');
  buf.writeUInt16LE(is64Bit ? 0x8664 : 0x014c, coff + 4); // Machine
  buf.writeUInt16LE(1, coff + 6); // NumberOfSections
  buf.writeUInt16LE(240, coff + 20); // SizeOfOptionalHeader

  const opt = coff + 24;
  buf.writeUInt16LE(is64Bit ? 0x020b : 0x010b, opt); // Magic

  const dataDir = opt + (is64Bit ? 112 : 96);
  buf.writeUInt32LE(0x1000, dataDir + 8); // Import directory RVA
  buf.writeUInt32LE(20 * (imports.length + 1), dataDir + 12);

  const sec = opt + 240;
  buf.write('.text', sec, 'ascii');
  buf.writeUInt32LE(0x2000, sec + 8); // VirtualSize
  buf.writeUInt32LE(0x1000, sec + 12); // VirtualAddress
  buf.writeUInt32LE(0x2000, sec + 16); // SizeOfRawData
  buf.writeUInt32LE(0x200, sec + 20); // PointerToRawData

  const toFile = (rva) => 0x200 + (rva - 0x1000);

  let nameCursor = 0x1400;
  let hintCursor = 0x1600;

  imports.forEach((entry, i) => {
    const desc = toFile(0x1000) + i * 20;
    const intRva = 0x1100 + i * 0x40;
    const iatRva = 0x1200 + i * 0x40;

    buf.writeUInt32LE(intRva, desc); // OriginalFirstThunk
    buf.writeUInt32LE(nameCursor, desc + 12); // Name
    buf.write(entry.dll, toFile(nameCursor), 'ascii');
    nameCursor += Buffer.byteLength(entry.dll) + 1;

    entry.funcs.forEach((func, j) => {
      const entryRva = hintCursor;
      buf.writeUInt16LE(0, toFile(entryRva)); // Hint
      buf.write(func, toFile(entryRva) + 2, 'ascii');
      const consumed = 2 + Buffer.byteLength(func) + 1; // + null terminator
      hintCursor += consumed + (consumed % 2);

      buf.writeUInt32LE(entryRva, toFile(intRva) + j * thunkSize);
      buf.writeUInt32LE(entryRva, toFile(iatRva) + j * thunkSize);
    });
    // The thunk list terminator is the zero that Buffer.alloc left in place.
  });

  return buf;
}

function scan(args) {
  const result = spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' });
  return {
    status: result.status,
    out: `${result.stdout || ''}${result.stderr || ''}`,
  };
}

function tempDir(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'win7-gate-'));
  for (const [name, buffer] of Object.entries(files)) {
    const full = path.join(dir, name);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, buffer);
  }
  return dir;
}

const cases = [];
function test(name, fn) {
  cases.push({ name, fn });
}

test('reports UCRT API sets and the image architecture', () => {
  const dir = tempDir({
    'App.exe': buildPe({
      imports: [
        { dll: 'api-ms-win-crt-string-l1-1-0.dll', funcs: ['strlen', 'strcpy_s'] },
        { dll: 'api-ms-win-core-synch-l1-2-0.dll', funcs: ['WaitForSingleObjectEx'] },
        { dll: 'KERNEL32.dll', funcs: ['LoadLibraryA'] },
      ],
    }),
  });
  const { status, out } = scan([dir]);

  assert.strictEqual(status, 0, `gate must stay advisory for API-set findings:\n${out}`);
  assert.match(out, /\[NEEDS APISETS\]/);
  assert.match(out, /App\.exe \[x86\]/);
  assert.match(out, /api-ms-win-crt-string-l1-1-0\.dll/);
  assert.match(out, /Other API sets: api-ms-win-core-synch-l1-2-0\.dll/);
  assert.ok(!out.includes('api-ms-win-crt-string-l1-1-0.dll, api-ms-win-core-synch'),
    'UCRT and non-UCRT API sets must stay separated');
});

test('labels a PE32+ image as x64 so the matching forwarders are placed', () => {
  const dir = tempDir({
    'msedgewebview2.exe': buildPe({
      is64Bit: true,
      imports: [{ dll: 'api-ms-win-crt-heap-l1-1-0.dll', funcs: ['malloc'] }],
    }),
  });
  const { status, out } = scan([dir]);

  assert.strictEqual(status, 0, out);
  assert.match(out, /msedgewebview2\.exe \[x64\]/);
  assert.match(out, /api-ms-win-crt-heap-l1-1-0\.dll/);
});

test('says nothing is needed when no binary imports the UCRT', () => {
  const dir = tempDir({
    'Clean.dll': buildPe({ imports: [{ dll: 'KERNEL32.dll', funcs: ['GetTickCount'] }] }),
  });
  const { status, out } = scan([dir]);

  assert.strictEqual(status, 0, out);
  assert.match(out, /\[OK\] No scanned binary imports Windows API-set forwarders\./);
});

test('fails on a banned Windows 8+ entry point from advapi32', () => {
  const dir = tempDir({
    'Broken.exe': buildPe({
      imports: [{ dll: 'advapi32.dll', funcs: ['EventSetInformation', 'RegOpenKeyExW'] }],
    }),
  });
  const { status, out } = scan([dir]);

  assert.strictEqual(status, 1, `banned import must fail the gate:\n${out}`);
  assert.match(out, /\[FATAL\] Windows 7 Incompatibility Detected/);
  assert.match(out, /Function:\s+EventSetInformation/);
  assert.match(out, /System DLL:\s+advapi32\.dll/);
});

test('fails on a banned kernel32 entry point', () => {
  const dir = tempDir({
    'Broken.dll': buildPe({
      imports: [{ dll: 'KERNEL32.dll', funcs: ['GetSystemTimePreciseAsFileTime'] }],
    }),
  });
  const { status, out } = scan([dir]);

  assert.strictEqual(status, 1, `banned import must fail the gate:\n${out}`);
  assert.match(out, /Function:\s+GetSystemTimePreciseAsFileTime/);
});

test('skips files that are not PE images', () => {
  const dir = tempDir({
    'notes.dll': Buffer.from('this is a text file, not a binary\n'),
    'Real.exe': buildPe({ imports: [{ dll: 'ntdll.dll', funcs: ['NtAllocateVirtualMemory'] }] }),
  });
  const { status, out } = scan([dir]);

  assert.strictEqual(status, 0, out);
  assert.match(out, /\[SKIP\] Not a valid PE binary or architecture\./);
  assert.match(out, /\[PASS\] Verified 0 banned Windows 8\+ entry points/);
});

test('ignores host build artifact directories', () => {
  const dir = tempDir({
    'build/Stale.dll': buildPe({
      imports: [{ dll: 'api-ms-win-crt-stdio-l1-1-0.dll', funcs: ['printf'] }],
    }),
    'deps/Nested.dll': buildPe({
      imports: [{ dll: 'advapi32.dll', funcs: ['EventSetInformation'] }],
    }),
    'App.exe': buildPe({ imports: [{ dll: 'KERNEL32.dll', funcs: ['GetTickCount'] }] }),
  });
  const { status, out } = scan([dir]);

  assert.strictEqual(status, 0, `artifact dirs must not fail the release:\n${out}`);
  assert.ok(!out.includes('Stale.dll'), 'build/ must be skipped');
  assert.ok(!out.includes('Nested.dll'), 'deps/ must be skipped');
});

test('warns instead of failing when a target path is absent', () => {
  const { status, out } = scan([path.join(os.tmpdir(), 'definitely-not-a-build-dir-42')]);

  assert.strictEqual(status, 0, out);
  assert.match(out, /\[WARN\] Target path .* does not exist on disk/);
});

/** Writes a same-architecture ucrtbase.dll plus every forwarder the app binary imports. */
function stageUcrt({ is64Bit = false, skip = [], extra = [] } = {}) {
  const names = [
    'ucrtbase.dll',
    'api-ms-win-crt-string-l1-1-0.dll',
    'api-ms-win-crt-heap-l1-1-0.dll',
    ...extra,
  ].filter((name) => !skip.includes(name));

  const files = {};
  for (const name of names) {
    files[name] = buildPe({ is64Bit, imports: [{ dll: 'KERNEL32.dll', funcs: ['GetTickCount'] }] });
  }
  return tempDir(files);
}

const CRT_APP = {
  'App.exe': buildPe({
    imports: [
      { dll: 'api-ms-win-crt-string-l1-1-0.dll', funcs: ['strlen'] },
      { dll: 'api-ms-win-crt-heap-l1-1-0.dll', funcs: ['malloc'] },
    ],
  }),
};

test('--ucrt-dir passes when the staged set matches the imports', () => {
  const appDir = tempDir(CRT_APP);
  const ucrtDir = stageUcrt();
  const { status, out } = scan(['--ucrt-dir', ucrtDir, appDir]);

  assert.strictEqual(status, 0, out);
  assert.match(out, /\[COVERED\] App\.exe \[x86\]/);
  assert.match(out, /\[PASS\] Verified 0 banned Windows 8\+ entry points/);
});

test('--ucrt-dir fails when a forwarder is missing', () => {
  const appDir = tempDir(CRT_APP);
  const ucrtDir = stageUcrt({ skip: ['api-ms-win-crt-heap-l1-1-0.dll'] });
  const { status, out } = scan(['--ucrt-dir', ucrtDir, appDir]);

  assert.strictEqual(status, 1, `an incomplete UCRT set must fail the build:\n${out}`);
  assert.match(out, /\[FATAL\] App-local API-set coverage is incomplete/);
  assert.match(out, /missing: api-ms-win-crt-heap-l1-1-0\.dll/);
});

const CORE_APP = {
  'App.exe': buildPe({
    imports: [
      { dll: 'api-ms-win-core-sysinfo-l1-2-0.dll', funcs: ['GetSystemTimePreciseAsFileTime'] },
      { dll: 'api-ms-win-core-synch-l1-2-0.dll', funcs: ['WaitOnAddress'] },
    ],
  }),
};

test('--ucrt-dir covers core api sets, not just the crt-* names', () => {
  const appDir = tempDir(CORE_APP);
  const ucrtDir = stageUcrt({
    extra: ['api-ms-win-core-sysinfo-l1-2-0.dll', 'api-ms-win-core-synch-l1-2-0.dll'],
  });
  const { status, out } = scan(['--ucrt-dir', ucrtDir, appDir]);

  assert.strictEqual(status, 0, out);
  assert.match(out, /\[COVERED\] App\.exe \[x86\]/);
});

test('--ucrt-dir fails when a core api set is missing', () => {
  const appDir = tempDir(CORE_APP);
  const ucrtDir = stageUcrt({ extra: ['api-ms-win-core-sysinfo-l1-2-0.dll'] });
  const { status, out } = scan(['--ucrt-dir', ucrtDir, appDir]);

  assert.strictEqual(status, 1, `ucrtbase's own core-set imports must be covered:\n${out}`);
  assert.match(out, /\[FATAL\] App-local API-set coverage is incomplete/);
  assert.match(out, /missing: api-ms-win-core-synch-l1-2-0\.dll/);
});

const WINRT_APP = {
  'App.exe': buildPe({
    imports: [{ dll: 'api-ms-win-core-winrt-string-l1-1-0.dll', funcs: ['WindowsCreateString'] }],
  }),
};

test('winrt api sets are reported but never fail coverage', () => {
  const appDir = tempDir(WINRT_APP);
  const ucrtDir = stageUcrt();
  const { status, out } = scan(['--ucrt-dir', ucrtDir, appDir]);

  // No package Microsoft ships for Windows 7 carries the winrt names; the binaries
  // that import them (vccorlib140, notification_helper) are never loaded by the till.
  assert.strictEqual(status, 0, out);
  assert.match(out, /WinRT API sets \(advisory, never staged/);
  assert.match(out, /api-ms-win-core-winrt-string-l1-1-0\.dll/);
  assert.match(out, /\[PASS\] Verified 0 banned Windows 8\+ entry points/);
});

test('banned names imported from an API set are not violations', () => {
  const dir = tempDir(CORE_APP);
  const { status, out } = scan([dir]);

  // The app-local forwarder resolves these to Win7-safe functions; only real
  // system DLL imports (kernel32, advapi32, ...) can carry a banned entry point.
  assert.strictEqual(status, 0, out);
  assert.match(out, /\[PASS\] Verified 0 banned Windows 8\+ entry points/);
});

test('banned imports inside WebView2FixedRuntime warn instead of failing', () => {
  const dir = tempDir({
    'WebView2FixedRuntime/dwritemin.dll': buildPe({
      imports: [{ dll: 'advapi32.dll', funcs: ['EventSetInformation'] }],
    }),
    'App.exe': buildPe({ imports: [{ dll: 'KERNEL32.dll', funcs: ['GetTickCount'] }] }),
  });
  const { status, out } = scan([dir]);

  assert.strictEqual(status, 0, `Microsoft-shipped runtime binaries must not block the release:\n${out}`);
  assert.match(out, /\[WARN\] Windows 8\+ imports inside WebView2FixedRuntime/);
  assert.match(out, /advapi32\.dll!EventSetInformation/);
});

test('skips the PdfPreview folder inside WebView2FixedRuntime', () => {
  const dir = tempDir({
    'WebView2FixedRuntime/PdfPreview/PdfPreviewHandler.dll': buildPe({
      imports: [{ dll: 'api-ms-win-core-path-l1-1-0.dll', funcs: ['PathCchCombineEx'] }],
    }),
    'App.exe': buildPe({ imports: [{ dll: 'KERNEL32.dll', funcs: ['GetTickCount'] }] }),
  });
  const { status, out } = scan([dir]);

  // path-l1-1-0 can never exist on Windows 7; the folder is never loaded by the till.
  assert.strictEqual(status, 0, out);
  assert.ok(!out.includes('PdfPreviewHandler.dll'), 'PdfPreview must be skipped entirely');
  assert.ok(!out.includes('path-l1-1-0'), 'the unsatisfiable api set must never be reported');
});

test('--ucrt-dir fails when the staged ucrtbase is the wrong architecture', () => {
  const appDir = tempDir(CRT_APP);
  const ucrtDir = stageUcrt({ is64Bit: true });
  const { status, out } = scan(['--ucrt-dir', ucrtDir, appDir]);

  assert.strictEqual(status, 1, `an x64 ucrtbase cannot satisfy an x86 binary:\n${out}`);
  assert.match(out, /has ucrtbase\.dll for x64/);
});

test('a binary folder that carries its own UCRT wins over the staged folder', () => {
  const staged = stageUcrt({ is64Bit: true }); // wrong arch on purpose
  const coLocated = stageUcrt();
  const appDir = tempDir({
    ...CRT_APP,
    'ucrtbase.dll': fs.readFileSync(path.join(coLocated, 'ucrtbase.dll')),
    'api-ms-win-crt-string-l1-1-0.dll': fs.readFileSync(path.join(coLocated, 'api-ms-win-crt-string-l1-1-0.dll')),
    'api-ms-win-crt-heap-l1-1-0.dll': fs.readFileSync(path.join(coLocated, 'api-ms-win-crt-heap-l1-1-0.dll')),
  });
  const { status, out } = scan(['--ucrt-dir', staged, appDir]);

  assert.strictEqual(status, 0, `the exe folder already satisfies the imports:\n${out}`);
  assert.match(out, /\[COVERED\] App\.exe \[x86\]/);
});

test('--ucrt-dir must exist', () => {
  const appDir = tempDir(CRT_APP);
  const { status, out } = scan(['--ucrt-dir', path.join(os.tmpdir(), 'no-such-ucrt-dir-13'), appDir]);

  assert.strictEqual(status, 1, out);
  assert.match(out, /\[FATAL\] --ucrt-dir .* does not exist/);
});

let failures = 0;
for (const { name, fn } of cases) {
  try {
    fn();
    console.log(`  [ok] ${name}`);
  } catch (err) {
    failures++;
    console.error(`  [FAIL] ${name}\n${err.message}\n`);
  }
}

if (failures > 0) {
  console.error(`[FAIL] ${failures}/${cases.length} Windows 7 import gate cases failed.`);
  process.exit(1);
}

console.log(`[PASS] Windows 7 import gate: ${cases.length}/${cases.length} cases passed.`);
