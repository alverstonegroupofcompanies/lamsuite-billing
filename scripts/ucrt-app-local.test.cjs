#!/usr/bin/env node

/**
 * Local regression test for scripts/prepare-ucrt-app-local.cjs.
 *
 * The stager runs on Windows build hosts, so these cases exercise the parts that are
 * architecture and layout logic: source discovery, refusing a wrong-arch DLL, the pinned
 * file list, and the invariant that tauri.legacy.conf.json maps every pinned file to the
 * installer root — the only placement the Windows loader accepts beside the executable.
 *
 * Run with: node scripts/ucrt-app-local.test.cjs
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const {
  UCRT_FILES,
  peArch,
  candidateSources,
  resolveUcrtFiles,
  assertLegacyConfigMatches,
} = require('./prepare-ucrt-app-local.cjs');

const REPO_ROOT = path.resolve(__dirname, '..');
const LEGACY_CONF = path.join(REPO_ROOT, 'frontend', 'src-tauri', 'tauri.legacy.conf.json');
const quiet = () => {};

/** Minimal MZ + PE header carrying only the machine field that peArch reads. */
function fakePe(is64Bit = false) {
  const buf = Buffer.alloc(512);
  buf.write('MZ', 0, 'ascii');
  buf.writeUInt32LE(0x80, 0x3c);
  buf.write('PE\0\0', 0x80, 'ascii');
  buf.writeUInt16LE(is64Bit ? 0x8664 : 0x014c, 0x84);
  return buf;
}

function ucrtFolder({ is64Bit = false, omit = [] } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ucrt-src-'));
  for (const name of UCRT_FILES) {
    if (omit.includes(name)) continue;
    fs.writeFileSync(path.join(dir, name), fakePe(is64Bit));
  }
  return dir;
}

const cases = [];
function test(name, fn) {
  cases.push({ name, fn });
}

function withUcrtDir(dir, fn) {
  const saved = process.env.LAMSUITE_UCRT_DIR;
  if (dir === undefined) {
    delete process.env.LAMSUITE_UCRT_DIR;
  } else {
    process.env.LAMSUITE_UCRT_DIR = dir;
  }
  try {
    return fn();
  } finally {
    if (saved === undefined) delete process.env.LAMSUITE_UCRT_DIR;
    else process.env.LAMSUITE_UCRT_DIR = saved;
  }
}

test('pins ucrtbase plus the crt and core API sets, without duplicates', () => {
  assert.ok(UCRT_FILES.includes('ucrtbase.dll'));
  assert.strictEqual(new Set(UCRT_FILES).size, UCRT_FILES.length);
  assert.strictEqual(UCRT_FILES.length, 45, '16 crt names + 29 core names = 45 files');

  const crt = UCRT_FILES.filter((name) => name.startsWith('api-ms-win-crt-'));
  const core = UCRT_FILES.filter((name) => name.startsWith('api-ms-win-core-'));
  assert.strictEqual(crt.length, 15);
  assert.strictEqual(core.length, 29);
  assert.ok(
    crt.every((name) => /^api-ms-win-crt-[a-z]+-l\d-\d-\d\.dll$/.test(name)),
    `unexpected crt entry: ${crt.find((name) => !/^api-ms-win-crt-[a-z]+-l\d-\d-\d\.dll$/.test(name))}`
  );
  assert.ok(
    core.every((name) => /^api-ms-win-core-[a-z0-9-]+-l\d-\d-\d\.dll$/.test(name)),
    `unexpected core entry: ${core.find((name) => !/^api-ms-win-core-[a-z0-9-]+-l\d-\d-\d\.dll$/.test(name))}`
  );
  // The two field failures were on these exact files; they must never drop out of the list.
  assert.ok(UCRT_FILES.includes('api-ms-win-crt-string-l1-1-0.dll'));
  assert.ok(UCRT_FILES.includes('api-ms-win-core-sysinfo-l1-2-0.dll'));
});

test('reads the architecture out of a PE header', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ucrt-pe-'));
  const write = (name, buf) => {
    const file = path.join(dir, name);
    fs.writeFileSync(file, buf);
    return file;
  };

  assert.strictEqual(peArch(write('x86.dll', fakePe(false))), 0x014c);
  assert.strictEqual(peArch(write('x64.dll', fakePe(true))), 0x8664);
  assert.strictEqual(peArch(write('notes.dll', Buffer.from('not a portable executable at all'))), null);
});

test('puts the operator override ahead of the SDK and OS folders', () => {
  withUcrtDir('/srv/pinned-ucrt', () => {
    const sources = candidateSources('x86');
    assert.strictEqual(sources[0], '/srv/pinned-ucrt');
    assert.ok(sources.some((s) => s.includes(path.join('Windows Kits', '10', 'Redist'))));
  });
});

test('searches the 32-bit OS folders for x86 and System32 for x64', () => {
  const x86 = candidateSources('x86');
  assert.ok(x86.some((s) => s.includes('SysWOW64') && s.endsWith('downlevel')));
  assert.ok(!x86.some((s) => s.includes('System32')));

  const x64 = candidateSources('x64');
  assert.ok(x64.some((s) => s.includes('System32') && s.endsWith('downlevel')));
  assert.ok(x64.some((s) => s.endsWith(path.join('DLLs', 'x64'))));
});

test('resolves the whole set from a same-architecture folder', () => {
  withUcrtDir(ucrtFolder({ is64Bit: true }), () => {
    const { found, missing } = resolveUcrtFiles('x64', quiet);
    assert.deepStrictEqual(missing, []);
    assert.strictEqual(found.size, UCRT_FILES.length);
    assert.match(found.get('ucrtbase.dll').sha256, /^[0-9a-f]{64}$/);
  });
});

test('refuses a folder built for the other architecture', () => {
  withUcrtDir(ucrtFolder({ is64Bit: true }), () => {
    const { found, missing } = resolveUcrtFiles('x86', quiet);
    assert.strictEqual(found.size, 0);
    assert.deepStrictEqual(missing, UCRT_FILES);
  });
});

test('names every file it could not find', () => {
  withUcrtDir(ucrtFolder({ omit: ['ucrtbase.dll', 'api-ms-win-crt-time-l1-1-0.dll'] }), () => {
    const { missing } = resolveUcrtFiles('x86', quiet);
    assert.deepStrictEqual(missing, ['ucrtbase.dll', 'api-ms-win-crt-time-l1-1-0.dll']);
  });
});

/** A config body carrying `resources` exactly as the shipped file does. */
function writeConf(resources) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ucrt-conf-'));
  const conf = path.join(dir, 'tauri.legacy.conf.json');
  fs.writeFileSync(conf, JSON.stringify({ tauri: { bundle: { resources } } }));
  return conf;
}

test('the shipped legacy config maps every pinned UCRT file to the install root', () => {
  assert.deepStrictEqual(assertLegacyConfigMatches(LEGACY_CONF), []);
  const shipped = JSON.parse(fs.readFileSync(LEGACY_CONF, 'utf8')).tauri.bundle.resources;
  for (const name of UCRT_FILES) {
    assert.strictEqual(shipped[`./ucrt/${name}`], '', `${name} must install into $INSTDIR`);
  }
});

test('rejects the v3.3.7 form that named the destination file', () => {
  // Tauri 1.x treats a resources map value as a destination *directory*, so naming the file there
  // installs $INSTDIR\ucrtbase.dll\ucrtbase.dll and the loader fails with 0xC00000BA on the till.
  const conf = writeConf(Object.fromEntries(UCRT_FILES.map((n) => [`./ucrt/${n}`, n])));

  const problems = assertLegacyConfigMatches(conf);
  assert.strictEqual(problems.length, UCRT_FILES.length);
  assert.match(problems[0], /which tauri reads as a folder/);
  assert.match(problems[0], /Map it to ""/);
});

test('rejects a legacy config entry that would nest the DLL in a subfolder', () => {
  const conf = writeConf(Object.fromEntries(UCRT_FILES.map((n) => [`./ucrt/${n}`, 'ucrt'])));

  const problems = assertLegacyConfigMatches(conf);
  assert.strictEqual(problems.length, UCRT_FILES.length);
  assert.match(problems[0], /\$INSTDIR\\ucrt/);
});

test('rejects a legacy config that forgot the UCRT resources entirely', () => {
  const conf = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ucrt-conf-')), 'tauri.legacy.conf.json');
  fs.writeFileSync(conf, JSON.stringify({ tauri: { bundle: { targets: ['nsis'] } } }));

  const problems = assertLegacyConfigMatches(conf);
  assert.strictEqual(problems.length, 1);
  assert.match(problems[0], /has no tauri\.bundle\.resources map/);
});

test('flags a config entry that is not in the pinned list', () => {
  const resources = Object.fromEntries(UCRT_FILES.map((n) => [`./ucrt/${n}`, '']));
  resources['./ucrt/api-ms-win-crt-future-l1-1-0.dll'] = '';
  const problems = assertLegacyConfigMatches(writeConf(resources));
  assert.deepStrictEqual(problems, ['Unexpected UCRT resource "api-ms-win-crt-future-l1-1-0.dll" is not in UCRT_FILES.']);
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
  console.error(`[FAIL] app-local UCRT staging: ${failures}/${cases.length} cases failed.`);
  process.exit(1);
}

console.log(`[PASS] app-local UCRT staging: ${cases.length}/${cases.length} cases passed.`);
