#!/usr/bin/env node

/**
 * Regression test for scripts/verify-ucrt-installer-layout.cjs — the check that would have caught
 * the v3.3.7 field failure. Listings are synthetic `-slt` text, so this runs on any host.
 *
 * Run with: node scripts/ucrt-installer-layout.test.cjs
 */

const assert = require('assert');
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { parseSltListing, checkUcrtLayout } = require('./verify-ucrt-installer-layout.cjs');
const { UCRT_FILES } = require('./prepare-ucrt-app-local.cjs');

/** `-slt` block for one installer entry. */
function entry(name, { attrs = '....A..', folder = false } = {}) {
  return `Path = ${name}\nSize = 1024\nAttributes = ${attrs}\nFolder = ${folder ? '+' : '-'}`;
}

/** A listing that installs the whole pinned set flat in the installer root. */
function flatListing(prefix = '') {
  const lines = ['Path = LamSuite-Billing-windows-legacy-x86-setup.exe', 'Type = Nsis'];
  for (const name of UCRT_FILES) lines.push(entry(`${prefix}${name}`));
  return lines.join('\n');
}

/** The v3.3.7 shape: each DLL is a folder holding the file of the same name. */
function nestedListing() {
  const lines = ['Path = setup.exe', 'Type = Nsis'];
  for (const name of UCRT_FILES) {
    lines.push(entry(`${name}\\${name}`));
    lines.push(entry(name, { attrs: 'D....', folder: true }));
  }
  return lines.join('\n');
}

const cases = [];
function test(name, fn) {
  cases.push({ name, fn });
}

test('parses Path, Attributes and Folder out of a -slt listing', () => {
  const entries = parseSltListing(entry('ucrtbase.dll', { attrs: 'D....', folder: true }));
  assert.strictEqual(entries.length, 1);
  assert.strictEqual(entries[0].path, 'ucrtbase.dll');
  assert.strictEqual(entries[0].attrs, 'D....');
  assert.strictEqual(entries[0].folder, true);
});

test('accepts the pinned set flat beside the executable', () => {
  const { ok, problems } = checkUcrtLayout(parseSltListing(flatListing()));
  assert.deepStrictEqual(problems, []);
  assert.ok(ok);
});

test('accepts an installer that prefixes entries with its payload folder', () => {
  const { ok } = checkUcrtLayout(parseSltListing(flatListing('Payload\\')));
  assert.ok(ok);
});

test('rejects the v3.3.7 layout where a DLL name is a folder', () => {
  const { ok, problems } = checkUcrtLayout(parseSltListing(nestedListing()));
  assert.ok(!ok);
  // One problem per shadowed name, not one per listing entry.
  assert.strictEqual(problems.length, UCRT_FILES.length);
  assert.ok(problems.some((p) => p.includes('"ucrtbase.dll" is a directory')));
  assert.ok(
    problems.every((p) => p.includes('needs it as a file')),
    problems.join('\n')
  );
});

test('catches a DLL-named folder even when 7z lists no directory entry for it', () => {
  const listing = ['Path = setup.exe', entry('ucrtbase.dll\\ucrtbase.dll')].join('\n');
  const { ok, problems } = checkUcrtLayout(parseSltListing(listing), ['ucrtbase.dll']);
  assert.ok(!ok);
  assert.strictEqual(problems.length, 1);
  assert.match(problems[0], /is a directory in the installer/);
});

test('fails when a required forwarder is absent', () => {
  const listing = flatListing().replace(entry('api-ms-win-crt-string-l1-1-0.dll'), '');
  const { ok, problems } = checkUcrtLayout(parseSltListing(listing));
  assert.ok(!ok);
  assert.deepStrictEqual(problems, ['api-ms-win-crt-string-l1-1-0.dll is not in the installer at all.']);
});

test('allows the WebView2 runtime copy to stay inside its own folder', () => {
  const listing = [flatListing(), entry('WebView2FixedRuntime\\ucrtbase.dll')].join('\n');
  const { ok } = checkUcrtLayout(parseSltListing(listing));
  assert.ok(ok);
});

test('the CLI runs from CI flags without the stager import reading its argv', () => {
  // prepare-ucrt-app-local.cjs used to validate process.argv[2] at module load, so any
  // "--listing" invocation died before checking anything.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ucrt-cli-'));
  const good = path.join(dir, 'good.txt');
  const bad = path.join(dir, 'bad.txt');
  fs.writeFileSync(good, flatListing());
  fs.writeFileSync(bad, nestedListing());
  const script = path.join(__dirname, 'verify-ucrt-installer-layout.cjs');

  const pass = execFileSync(process.execPath, [script, '--listing', good], { encoding: 'utf8' });
  assert.match(pass, /\[PASS\] Installer carries all 16 app-local UCRT files as loadable files\./);

  let code = 0;
  try {
    execFileSync(process.execPath, [script, '--listing', bad], { encoding: 'utf8', stdio: 'pipe' });
  } catch (err) {
    code = err.status;
    assert.match(err.stderr, /is a directory in the installer/);
  }
  assert.strictEqual(code, 1, 'the nested v3.3.7 layout must fail the build');
});

test('the CLI reports a missing 7-Zip instead of passing silently', () => {
  const installer = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ucrt-7z-')), 'setup.exe');
  fs.writeFileSync(installer, 'not really an installer');
  let message = '';
  let code = 0;
  try {
    execFileSync(process.execPath, [path.join(__dirname, 'verify-ucrt-installer-layout.cjs'), installer, '--7z', '/no/such/7z.exe'], {
      encoding: 'utf8',
      stdio: 'pipe',
    });
  } catch (err) {
    code = err.status;
    message = err.stderr;
  }
  assert.strictEqual(code, 2);
  assert.match(message, /7-Zip not found/);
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
  console.error(`[FAIL] UCRT installer layout check: ${failures}/${cases.length} cases failed.`);
  process.exit(1);
}

console.log(`[PASS] UCRT installer layout check: ${cases.length}/${cases.length} cases passed.`);
