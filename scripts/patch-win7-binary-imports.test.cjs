#!/usr/bin/env node

/**
 * Regression test for scripts/patch-win7-binary-imports.cjs.
 *
 * The module rewrite exists because v3.3.8's till reported "api-ms-win-core-sysinfo-l1-2-0.dll is
 * missing": Windows 7 has no API sets, so the imported module name has to become the DLL that
 * carries the contract there. These cases use synthetic PE blobs (MZ header + .rdata-shaped string
 * runs) so they run on any host.
 *
 * Run with: node scripts/patch-win7-binary-imports.test.cjs
 */

const assert = require('assert');
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const {
  MODULE_PATCHES,
  findAsciiNames,
  patchModules,
  patchBuffer,
  parseArgs,
} = require('./patch-win7-binary-imports.cjs');

const PATCHER = path.join(__dirname, 'patch-win7-binary-imports.cjs');
const SYSINFO = 'api-ms-win-core-sysinfo-l1-2-0.dll';

/** A byte blob with a MZ header and a NUL-delimited ASCII string run, like an import table. */
function fakePe(strings, size = 4096) {
  const buf = Buffer.alloc(size);
  buf.write('MZ', 0, 'ascii');
  let at = 0x200;
  for (const s of strings) {
    buf.write(s, at, 'ascii');
    at += Buffer.byteLength(s, 'ascii') + 1; // NUL terminated
  }
  return buf;
}

function offsetsOf(buffer, needle) {
  const hits = [];
  let i = 0;
  while ((i = buffer.indexOf(needle, i)) !== -1) {
    hits.push(i);
    i += needle.length;
  }
  return hits;
}

const cases = [];
function test(name, fn) {
  cases.push({ name, fn });
}

test('pins the sysinfo contract that Windows 7 has no way to satisfy', () => {
  assert.deepStrictEqual(
    MODULE_PATCHES.map((p) => p.original),
    [SYSINFO]
  );
  for (const entry of MODULE_PATCHES) {
    assert.ok(entry.replacement.length < entry.original.length, `${entry.original} must shorten`);
  }
});

test('matches a NUL-delimited module name ignoring case', () => {
  const buf = fakePe(['kernel32.dll', SYSINFO.toUpperCase(), 'ntdll.dll']);
  const hits = findAsciiNames(buf, SYSINFO);
  assert.strictEqual(hits.length, 1);
  assert.strictEqual(buf.slice(hits[0], hits[0] + SYSINFO.length).toString('ascii').toLowerCase(), SYSINFO);
});

test('does not match the name inside a longer string', () => {
  const buf = fakePe([`vendor-prefix-${SYSINFO}`]);
  assert.deepStrictEqual(findAsciiNames(buf, SYSINFO), []);

  const truncated = fakePe(['api-ms-win-core-sysinfo-l1-2']);
  assert.deepStrictEqual(findAsciiNames(truncated, SYSINFO), []);
});

test('rewrites the module to kernel32.dll without changing file size', () => {
  const buf = fakePe(['kernel32.dll', SYSINFO]);
  const before = buf.length;
  const report = { files: [], modules: new Set() };

  assert.ok(patchModules(buf, 'app.exe', report));
  assert.strictEqual(buf.length, before);
  assert.deepStrictEqual(offsetsOf(buf, SYSINFO), [], 'the api set name must be gone');
  assert.strictEqual(buf[before - 1], 0x00);
  assert.strictEqual(
    buf.slice(0x200 + 'kernel32.dll'.length + 1, 0x200 + 'kernel32.dll'.length + 1 + 'kernel32.dll'.length).toString('ascii'),
    'kernel32.dll'
  );
  assert.deepStrictEqual([...report.modules], [SYSINFO]);
});

test('handles a module stored without the .dll extension', () => {
  const buf = fakePe(['api-ms-win-core-sysinfo-l1-2-0']);
  assert.ok(patchModules(buf, 'app.exe', { modules: new Set() }));
  assert.deepStrictEqual(findAsciiNames(buf, 'api-ms-win-core-sysinfo-l1-2-0'), []);
  assert.deepStrictEqual(findAsciiNames(buf, 'kernel32'), [0x200]);
});

test('keeps patching the Win8+ function name alongside the module rewrite', () => {
  const buf = fakePe(['kernel32.dll', 'GetSystemTimePreciseAsFileTime', SYSINFO]);
  const report = { files: [], modules: new Set() };
  assert.ok(patchBuffer(buf, 'app.exe', report));
  assert.deepStrictEqual(offsetsOf(buf, Buffer.from('GetSystemTimePreciseAsFileTime', 'ascii')), []);
  assert.deepStrictEqual(offsetsOf(buf, Buffer.from('GetSystemTimeAsFileTime', 'ascii')).length, 1);
  assert.deepStrictEqual([...report.modules], [SYSINFO]);
});

test('reports nothing when a binary does not import the module', () => {
  const buf = fakePe(['kernel32.dll', 'advapi32.dll']);
  const report = { files: [], modules: new Set() };
  assert.strictEqual(patchModules(buf, 'app.exe', report), false);
  assert.deepStrictEqual([...report.modules], []);
});

test('parses --require separately from the scan targets', () => {
  const { targets, requires } = parseArgs(['dist-legacy', '--require', SYSINFO, 'target/release']);
  assert.deepStrictEqual(targets, ['dist-legacy', 'target/release']);
  assert.deepStrictEqual(requires, [SYSINFO.toLowerCase()]);
  assert.deepStrictEqual(parseArgs([]).targets, ['frontend/src-tauri/target/release']);
  assert.throws(() => parseArgs(['--require']), /needs an api set or module name/);
});

function runPatcher(files, args) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'win7-patch-'));
  for (const [name, buf] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), buf);
  let stdout = '';
  let stderr = '';
  let code = 0;
  try {
    stdout = execFileSync(process.execPath, [PATCHER, dir, ...args], { encoding: 'utf8', stdio: 'pipe' });
  } catch (err) {
    code = err.status;
    stdout = err.stdout;
    stderr = err.stderr;
  }
  const patched = fs.readFileSync(path.join(dir, 'app.exe'));
  return { code, stdout, stderr, patched, dir };
}

test('CLI fails loudly when --require names a module nothing imported', () => {
  const { code, stderr } = runPatcher({ 'app.exe': fakePe(['kernel32.dll']) }, ['--require', SYSINFO]);
  assert.strictEqual(code, 1);
  assert.match(stderr, /no scanned PE imported that module/);
  assert.match(stderr, /ucrtbase\.dll, msedgewebview2\.exe/);
});

test('CLI succeeds and rewrites the import when the module is present', () => {
  const { code, stdout, patched } = runPatcher({ 'app.exe': fakePe(['kernel32.dll', SYSINFO]) }, [
    '--require',
    SYSINFO,
  ]);
  assert.strictEqual(code, 0, stdout + patched.length);
  assert.match(stdout, /\[SUMMARY\] Patched 1 PE file\(s\); module rewrites applied for: api-ms-win-core-sysinfo-l1-2-0\.dll/);
  assert.deepStrictEqual(offsetsOf(patched, SYSINFO), []);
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
  console.error(`[FAIL] Windows 7 import patcher: ${failures}/${cases.length} cases failed.`);
  process.exit(1);
}

console.log(`[PASS] Windows 7 import patcher: ${cases.length}/${cases.length} cases passed.`);
