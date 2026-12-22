#!/usr/bin/env node

/**
 * Asserts that a built legacy NSIS installer places the app-local UCRT where the Windows loader
 * looks for it. Usage:
 *
 *   node scripts/verify-ucrt-installer-layout.cjs <setup.exe> [--7z <path>] [--write-listing <file>]
 *   node scripts/verify-ucrt-installer-layout.cjs --listing <file>      # re-check a saved listing
 *
 * Presence alone is not enough, which is why v3.3.7 passed the old dry-run grep and still died on
 * the till with 0xC00000BA (STATUS_FILE_IS_A_DIRECTORY): tauri read each `bundle.resources` map
 * value as a destination folder, so the installer carried `ucrtbase.dll\ucrtbase.dll` — the DLL
 * name existed in the listing as a directory and the loader opened the directory instead of it.
 *
 * Therefore every required file must be a leaf entry that is not nested below a folder named like
 * a DLL. Any prefix the NSIS handler reports (the installer root, `Payload\`, ...) is accepted; the
 * WebView2 copy legitimately sits under `WebView2FixedRuntime\`.
 */

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const { UCRT_FILES } = require('./prepare-ucrt-app-local.cjs');

const DEFAULT_7Z = 'C:\\Program Files\\7-Zip\\7z.exe';

/** One `-slt` block = one entry. Returns [{ path, attrs, folder }]. */
function parseSltListing(text) {
  const entries = [];
  let current = null;
  const close = () => {
    if (current) entries.push(current);
    current = null;
  };
  for (const rawLine of String(text).split(/\r?\n/)) {
    const line = rawLine.trimStart();
    const pathMatch = /^Path = (.*)$/.exec(line);
    const attrMatch = /^Attributes = (.*)$/.exec(line);
    const folderMatch = /^Folder = (.*)$/.exec(line);
    if (pathMatch) {
      close();
      current = { path: pathMatch[1].trim(), attrs: '', folder: false };
    } else if (attrMatch && current) {
      current.attrs = attrMatch[1].trim();
    } else if (folderMatch && current) {
      current.folder = folderMatch[1].trim() === '+';
    }
  }
  close();
  return entries;
}

function isDirEntry(e) {
  return e.folder === true || /^D/.test(e.attrs);
}

/** Directory paths inferred from entry paths, so the check works without explicit dir entries. */
function parentDirs(entries) {
  const dirs = new Map(); // normalized path -> the entry that looked like a folder
  for (const e of entries) {
    const parts = e.path.split(/[\\/]/);
    for (let i = 1; i < parts.length; i += 1) {
      const dir = parts.slice(0, i).join('\\');
      if (!dirs.has(dir)) dirs.set(dir, e);
    }
  }
  return dirs;
}

/**
 * @returns {{ ok: boolean, problems: string[], matches: Map<string, string[]> }}
 */
function checkUcrtLayout(entries, required = UCRT_FILES) {
  const dirs = parentDirs(entries);
  const problems = [];
  const matches = new Map();

  // A folder whose name is a DLL is the exact 0xC00000BA shape: the loader resolves the import to
  // the directory and the open fails. Reported once per name, whether it came from a nested entry
  // or an explicit directory record.
  const shadows = new Map();
  const noteShadow = (dir, via) => {
    const name = dir.split(/[\\/]/).pop();
    if (/\.dll$/i.test(name) && !shadows.has(name.toLowerCase())) shadows.set(name.toLowerCase(), { name, via });
  };
  for (const [dir, via] of dirs) noteShadow(dir, via.path);
  for (const e of entries) if (isDirEntry(e)) noteShadow(e.path, e.path);
  for (const { name, via } of shadows.values()) {
    problems.push(
      `"${name}" is a directory in the installer (seen in "${via}"); the loader needs it as a file.`
    );
  }

  for (const name of required) {
    const hits = entries
      .filter((e) => e.path.split(/[\\/]/).pop() === name)
      .map((e) => e.path);
    matches.set(name, hits);

    if (hits.length === 0) {
      problems.push(`${name} is not in the installer at all.`);
    }
  }

  return { ok: problems.length === 0, problems, matches };
}

function parseArgs(argv) {
  const flags = new Set(['--listing', '--7z', '--write-listing']);
  const opts = {};
  const positional = [];
  for (let i = 0; i < argv.length; i += 1) {
    if (flags.has(argv[i])) {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith('--')) {
        throw new Error(`${argv[i]} needs a value.`);
      }
      opts[argv[i].slice(2)] = value;
      i += 1;
    } else if (argv[i].startsWith('--')) {
      throw new Error(`Unknown option "${argv[i]}".`);
    } else {
      positional.push(argv[i]);
    }
  }
  return { opts, positional };
}

function main(argv) {
  let opts;
  let positional;
  try {
    ({ opts, positional } = parseArgs(argv.slice(2)));
  } catch (err) {
    console.error(`[FATAL] ${err.message}`);
    console.error('Usage: node scripts/verify-ucrt-installer-layout.cjs <setup.exe> [--7z <path>] [--write-listing <file>]');
    console.error('       node scripts/verify-ucrt-installer-layout.cjs --listing <file>');
    process.exit(2);
  }
  const listingFile = opts.listing;
  const installer = positional[0];
  if (positional.length > 1) {
    console.error(`[FATAL] Unexpected extra argument(s): ${positional.slice(1).join(' ')}`);
    process.exit(2);
  }

  console.log('=== App-local UCRT installer layout check ===');

  let listing;
  if (listingFile) {
    if (installer) {
      console.error('[FATAL] Pass either an installer path or --listing, not both.');
      process.exit(2);
    }
    if (!fs.existsSync(listingFile)) {
      console.error(`[FATAL] No such listing file: ${listingFile}`);
      process.exit(2);
    }
    listing = fs.readFileSync(listingFile, 'utf8');
    console.log(`Listing read from ${listingFile}`);
  } else {
    if (!installer) {
      console.error('[FATAL] Usage: node scripts/verify-ucrt-installer-layout.cjs <setup.exe>');
      process.exit(2);
    }
    if (!fs.existsSync(installer)) {
      console.error(`[FATAL] No such installer: ${installer}`);
      process.exit(2);
    }
    const sevenZip = opts['7z'] || DEFAULT_7Z;
    if (!fs.existsSync(sevenZip)) {
      console.error(`[FATAL] 7-Zip not found at ${sevenZip}. Pass --7z <path to 7z.exe>.`);
      process.exit(2);
    }
    listing = execFileSync(sevenZip, ['l', '-slt', installer], {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    });
    if (opts['write-listing']) fs.writeFileSync(opts['write-listing'], listing);
    console.log(`Listing ${path.basename(installer)} with ${sevenZip}`);
  }

  const entries = parseSltListing(listing);
  if (entries.length === 0) {
    console.error('[FATAL] The listing has no "-slt" entry blocks; nothing was verified.');
    process.exit(2);
  }

  const { ok, problems, matches } = checkUcrtLayout(entries);
  console.log(`Parsed ${entries.length} installer entries.`);
  for (const name of UCRT_FILES) {
    console.log(`  ${name}: ${matches.get(name).join(' | ') || 'ABSENT'}`);
  }

  if (!ok) {
    console.error(`[FAIL] ${problems.length} layout problem(s):`);
    for (const problem of problems) {
      console.error(`  - ${problem}`);
    }
    process.exit(1);
  }

  console.log(`[PASS] Installer carries all ${UCRT_FILES.length} app-local UCRT files as loadable files.`);
}

if (require.main === module) {
  main(process.argv);
}

module.exports = { UCRT_FILES, parseSltListing, parentDirs, checkUcrtLayout };
