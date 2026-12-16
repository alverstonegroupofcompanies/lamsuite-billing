#!/usr/bin/env node

/**
 * The 32-bit import table (win7_compat_shim_x86.asm) must cover every function the
 * C shim replaces, each with the argument size the x86 linker expects.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const src = path.resolve(__dirname, '..', 'frontend', 'src-tauri', 'src');
const c = fs.readFileSync(path.join(src, 'win7_compat_shim.c'), 'utf8');
const asm = fs.readFileSync(path.join(src, 'win7_compat_shim_x86.asm'), 'utf8');

// stdcall pushes 4 bytes per argument, 8 for a 64-bit one.
const argBytes = (params) =>
  params.split(',').reduce((sum, p) => sum + (/\b(ULONG64|LONGLONG|DWORD64)\b(?!\s*\*)/.test(p) ? 8 : 4), 0);

const expected = [...c.matchAll(/\(WINAPI \*__imp_(\w+)\)\(([^)]*)\)/g)].map(
  ([, name, params]) => `${name}@${argBytes(params)}`
);
assert(expected.length >= 17, `found only ${expected.length} replaced functions in the C shim`);

for (const symbol of expected) {
  assert(asm.includes(`EXTERN _Shim_${symbol}:PROC`), `missing EXTERN for ${symbol}`);
  assert(asm.includes(`PUBLIC __imp__${symbol}`), `missing PUBLIC for ${symbol}`);
  assert(asm.includes(`__imp__${symbol} DD OFFSET _Shim_${symbol}`), `missing pointer for ${symbol}`);
}
assert.strictEqual((asm.match(/^PUBLIC /gm) || []).length, expected.length, 'the .asm lists functions the C shim does not have');

console.log(`[PASS] 32-bit import table covers all ${expected.length} replaced functions.`);
