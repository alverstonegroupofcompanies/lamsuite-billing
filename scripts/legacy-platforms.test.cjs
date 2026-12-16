#!/usr/bin/env node

const assert = require('assert');
const { LEGACY_BUILDS, findLegacyPackage } = require('./legacy-platforms.cjs');

const set = (tag) =>
  ['exe', 'exe.sha256', 'nsis.zip', 'nsis.zip.sha256', 'nsis.zip.sig'].map((ext) => ({
    name: `LamSuite-Billing-windows-legacy-${tag}-setup.${ext}`,
  }));

// Each build gets its own package and signature, never the other's.
const both = [...set('x86'), ...set('x64')];
for (const { tag } of LEGACY_BUILDS) {
  const found = findLegacyPackage(both, tag);
  assert.strictEqual(found.file.name, `LamSuite-Billing-windows-legacy-${tag}-setup.nsis.zip`);
  assert.strictEqual(found.sig.name, `${found.file.name}.sig`);
}

// A release whose 32-bit build failed has no 32-bit package.
assert.strictEqual(findLegacyPackage(set('x64'), 'x86'), null);

// An installer with no update archive has no signature to publish.
assert.strictEqual(findLegacyPackage(set('x86').slice(0, 1), 'x86').sig, null);

console.log('[PASS] Legacy package selection per architecture.');
