/**
 * The legacy (Windows 7/8.1) builds and the updater platform each one serves.
 * 64-bit is required; 32-bit is published when its build succeeds.
 */
const LEGACY_BUILDS = [
  { platform: 'windows-x86_64', tag: 'x64', required: true },
  { platform: 'windows-i686', tag: 'x86', required: false },
];

/** The update package and its signature among a release's assets, for one build. */
function findLegacyPackage(assets, tag) {
  const own = (ext) => new RegExp(`windows-legacy-${tag}-.*\\.${ext}$`, 'i');
  const file = assets.find((a) => own('zip').test(a.name)) || assets.find((a) => own('exe').test(a.name));
  if (!file) return null;
  return { file, sig: assets.find((a) => a.name === `${file.name}.sig`) || null };
}

module.exports = { LEGACY_BUILDS, findLegacyPackage };
