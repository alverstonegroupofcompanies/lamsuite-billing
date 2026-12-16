#!/usr/bin/env node

/**
 * Prepares the Microsoft Edge WebView2 Fixed Version Runtime (v109.0.1518.78)
 * for bundling into the Windows Legacy NSIS installer.
 * Usage: node prepare-webview2-fixed-runtime.cjs [x64|x86]  (default x64)
 *
 * WebView2 version 109 is the final supported release for Windows 7 SP1 and Windows 8.1.
 * When tauri.legacy.conf.json specifies webviewInstallMode: fixedRuntime,
 * Tauri packages this folder directly into the NSIS setup executable.
 */

const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const arch = process.argv[2] || 'x64';
if (!['x64', 'x86'].includes(arch)) {
  throw new Error(`[FATAL] Unknown architecture "${arch}". Use x64 or x86.`);
}
const PE_MACHINE = { x64: 0x8664, x86: 0x014c };

/** True when `exe` is a whole msedgewebview2.exe built for the requested architecture. */
function isRuntimeFor(exe) {
  if (!fs.existsSync(exe) || fs.statSync(exe).size <= 100000) return false;
  const fd = fs.openSync(exe, 'r');
  const head = Buffer.alloc(4096);
  fs.readSync(fd, head, 0, head.length, 0);
  fs.closeSync(fd);
  return head.readUInt16LE(head.readUInt32LE(0x3c) + 4) === PE_MACHINE[arch];
}

const targetDir = path.resolve(__dirname, '..', 'frontend', 'src-tauri', 'WebView2FixedRuntime');
const legacyVendorDir = path.resolve(__dirname, '..', 'frontend', 'vendor', `Microsoft.WebView2.FixedVersionRuntime${arch === 'x64' ? '' : `-${arch}`}`);

console.log('=== Preparing WebView2 Fixed Version 109 Runtime for Legacy Build ===');
console.log(`Target Directory: ${targetDir}`);

const runtimeExe = path.join(targetDir, 'msedgewebview2.exe');
const legacyExe = path.join(legacyVendorDir, 'msedgewebview2.exe');

// Check if already populated in targetDir or legacyVendorDir
if (isRuntimeFor(runtimeExe)) {
  console.log('[PASS] WebView2 Fixed Version Runtime already exists in target directory.');
  process.exit(0);
}
// Left over from the other architecture.
fs.rmSync(targetDir, { recursive: true, force: true });
if (isRuntimeFor(legacyExe)) {
  console.log('[INFO] Populating WebView2 Fixed Version Runtime from legacy vendor cache...');
  fs.mkdirSync(targetDir, { recursive: true });
  fs.cpSync(legacyVendorDir, targetDir, { recursive: true });
  console.log('[PASS] WebView2 Fixed Version Runtime successfully populated.');
  process.exit(0);
}

fs.mkdirSync(targetDir, { recursive: true });
fs.mkdirSync(path.dirname(legacyVendorDir), { recursive: true });

// Reliable fixed runtime archive URLs (Primary GitHub mirror + Microsoft CDN fallback)
const mirrorUrl = `https://github.com/westinyang/WebView2RuntimeArchive/releases/download/109.0.1518.78/Microsoft.WebView2.FixedVersionRuntime.109.0.1518.78.${arch}.cab`;
const runtimeUrls = [
  mirrorUrl,
  ...(arch === 'x64'
    ? ['https://msedge.sf.dl.delivery.mp.microsoft.com/filestreamingservice/files/e97607f4-c5f1-4684-95c3-c61555f08f19/Microsoft.WebView2.FixedVersionRuntime.109.0.1518.78.x64.cab']
    : []),
];
const cabFile = path.resolve(__dirname, '..', 'frontend', 'vendor', `webview2_fixed_109_${arch}.cab`);

let downloaded = false;
for (const url of runtimeUrls) {
  try {
    console.log(`Attempting to retrieve WebView2 Fixed Runtime 109 from: ${url}...`);
    execSync(`curl -fsSL --connect-timeout 20 --max-time 300 "${url}" -o "${cabFile}"`, { stdio: 'inherit' });
    if (fs.existsSync(cabFile) && fs.statSync(cabFile).size > 50000000) {
      console.log(`[PASS] Successfully downloaded runtime archive (${Math.round(fs.statSync(cabFile).size / (1024 * 1024))} MB).`);
      downloaded = true;
      break;
    }
  } catch (e) {
    console.warn(`[WARN] Download from ${url} failed: ${e.message}`);
  }
}

if (!downloaded || !fs.existsSync(cabFile)) {
  throw new Error(`[FATAL] Failed to download WebView2 Fixed Version 109 CAB archive from all sources.`);
}

console.log('Extracting CAB archive into target runtime directory...');

let extracted = false;
if (process.platform === 'win32') {
  // 1. Try 7-Zip first if available (faster and handles large CABs reliably)
  const possible7z = [
    '7z',
    'C:\\Program Files\\7-Zip\\7z.exe',
    'C:\\Program Files (x86)\\7-Zip\\7z.exe',
  ];
  for (const cmd7z of possible7z) {
    try {
      console.log(`Attempting extraction using: ${cmd7z}`);
      execSync(`"${cmd7z}" x "${cabFile}" -o"${targetDir}" -y`, { stdio: 'inherit' });
      extracted = true;
      break;
    } catch {
      // try next
    }
  }

  // 2. Fallback to native Windows expand.exe (must use System32 to avoid Git bash's expand)
  if (!extracted) {
    const sysRoot = process.env.SystemRoot || 'C:\\Windows';
    const winExpand = path.join(sysRoot, 'System32', 'expand.exe');
    console.log(`Attempting extraction using native Windows expand: ${winExpand}`);
    try {
      execSync(`"${winExpand}" "${cabFile}" -F:* "${targetDir}"`, { stdio: 'inherit' });
      extracted = true;
    } catch (e) {
      console.error(`[ERROR] Native expand failed: ${e.message}`);
    }
  }
} else {
  // Non-Windows (macOS / Linux development environments)
  try {
    execSync(`cabextract -d "${targetDir}" "${cabFile}"`, { stdio: 'inherit' });
    extracted = true;
  } catch (e) {
    console.warn(`cabextract failed or missing: ${e.message}`);
  }
}

// Verification: Ensure the extracted runtime is valid
if (fs.existsSync(runtimeExe) && fs.statSync(runtimeExe).size > 100000) {
  console.log(`[PASS] Verified msedgewebview2.exe (${Math.round(fs.statSync(runtimeExe).size / 1024)} KB) successfully staged.`);
} else {
  // Check if files were extracted into a nested subfolder
  const entries = fs.readdirSync(targetDir);
  let foundNested = false;
  for (const entry of entries) {
    const candidate = path.join(targetDir, entry, 'msedgewebview2.exe');
    if (fs.existsSync(candidate) && fs.statSync(candidate).size > 100000) {
      console.log(`Found msedgewebview2.exe in subfolder: ${entry}. Moving contents up...`);
      const subDir = path.join(targetDir, entry);
      const subFiles = fs.readdirSync(subDir);
      for (const sf of subFiles) {
        fs.renameSync(path.join(subDir, sf), path.join(targetDir, sf));
      }
      foundNested = true;
      break;
    }
  }

  if (!foundNested && (!fs.existsSync(runtimeExe) || fs.statSync(runtimeExe).size < 100000)) {
    throw new Error(`[FATAL] WebView2 Fixed Version Runtime extraction failed! msedgewebview2.exe not found in ${targetDir}`);
  }
}

if (!isRuntimeFor(runtimeExe)) {
  throw new Error(`[FATAL] The extracted runtime is not an ${arch} build.`);
}

// The x86 archive comes from a third-party mirror only: accept it only if Microsoft signed it.
if (arch === 'x86' && process.platform === 'win32') {
  const signer = execSync(
    `powershell -NoProfile -Command "$s = Get-AuthenticodeSignature '${runtimeExe}'; $s.Status.ToString() + '|' + $s.SignerCertificate.Subject"`
  ).toString().trim();
  if (!/^Valid\|.*O=Microsoft Corporation/.test(signer)) {
    throw new Error(`[FATAL] msedgewebview2.exe is not signed by Microsoft: ${signer}`);
  }
  console.log('[PASS] msedgewebview2.exe carries a valid Microsoft signature.');
}

const versionFile = path.join(targetDir, 'version.txt');
fs.writeFileSync(versionFile, '109.0.1518.78');

// Mirror to legacy vendor directory if needed
try {
  if (!isRuntimeFor(legacyExe)) {
    console.log(`[INFO] Mirroring runtime to legacy vendor directory: ${legacyVendorDir}`);
    fs.mkdirSync(legacyVendorDir, { recursive: true });
    fs.cpSync(targetDir, legacyVendorDir, { recursive: true });
  }
} catch (e) {
  console.warn(`[WARN] Could not mirror to legacy vendor dir: ${e.message}`);
}

console.log('[SUCCESS] WebView2 Fixed Version 109 directory staging completed successfully.');
