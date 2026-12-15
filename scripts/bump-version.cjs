#!/usr/bin/env node
// scripts/bump-version.cjs
// Syncs version across all package.json files and gh-pages/version.json
//
// Usage:
//   node scripts/bump-version.cjs 0.3.31-beta
//   node scripts/bump-version.cjs patch        (0.3.30 -> 0.3.31, preserves -beta suffix)
//   node scripts/bump-version.cjs minor        (0.3.30 -> 0.4.0, preserves -beta suffix)
//   node scripts/bump-version.cjs major        (0.3.30 -> 1.0.0, preserves -beta suffix)

const fs = require('fs');
const path = require('path');

// Where Clarity is published (shared/config/site.json).
const SITE = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'shared', 'config', 'site.json'), 'utf8'));

const ROOT = path.resolve(__dirname, '..');

// All files that contain hardcoded version strings
const PACKAGE_FILES = [
  'package.json',
  'frontend/package.json',
  'clarity-server/package.json',
];

const VERSION_JSON = 'gh-pages/version.json';
const GH_PAGES_INDEX = 'gh-pages/index.html';

function readJSON(filePath) {
  return JSON.parse(fs.readFileSync(path.join(ROOT, filePath), 'utf-8'));
}

function writeJSON(filePath, data) {
  fs.writeFileSync(path.join(ROOT, filePath), JSON.stringify(data, null, 2) + '\n');
}

function parseVersion(ver) {
  const match = ver.match(/^(\d+)\.(\d+)\.(\d+)(-(.+))?$/);
  if (!match) throw new Error(`Invalid version: ${ver}`);
  return {
    major: parseInt(match[1], 10),
    minor: parseInt(match[2], 10),
    patch: parseInt(match[3], 10),
    prerelease: match[5] || null,
  };
}

function formatVersion(v) {
  const base = `${v.major}.${v.minor}.${v.patch}`;
  return v.prerelease ? `${base}-${v.prerelease}` : base;
}

function bumpVersion(current, type) {
  const v = parseVersion(current);
  switch (type) {
    case 'patch':
      v.patch++;
      break;
    case 'minor':
      v.minor++;
      v.patch = 0;
      break;
    case 'major':
      v.major++;
      v.minor = 0;
      v.patch = 0;
      break;
    default:
      throw new Error(`Unknown bump type: ${type}`);
  }
  return formatVersion(v);
}

// --- Main ---

const arg = process.argv[2];
if (!arg) {
  console.error('Usage: node scripts/bump-version.cjs <version|patch|minor|major>');
  console.error('  Examples:');
  console.error('    node scripts/bump-version.cjs 0.3.31-beta');
  console.error('    node scripts/bump-version.cjs patch');
  process.exit(1);
}

// Determine new version
const currentVersion = readJSON('package.json').version;
let newVersion;

if (['patch', 'minor', 'major'].includes(arg)) {
  newVersion = bumpVersion(currentVersion, arg);
} else {
  // Explicit version provided
  newVersion = arg.replace(/^v/, ''); // strip leading v if present
  parseVersion(newVersion); // validate format
}

const today = new Date().toISOString().split('T')[0];

console.log(`Bumping version: ${currentVersion} -> ${newVersion}`);
console.log('');

// 1. Update all package.json files
for (const file of PACKAGE_FILES) {
  const pkg = readJSON(file);
  const oldVer = pkg.version;
  pkg.version = newVersion;
  writeJSON(file, pkg);
  console.log(`  ${file}: ${oldVer} -> ${newVersion}`);
}

// 2. Update gh-pages/version.json
const versionJson = readJSON(VERSION_JSON);
versionJson.version = newVersion;
versionJson.release_notes_url = `https://github.com/${SITE.repo}/releases/tag/v${newVersion}`;
versionJson.changelog_url = `${SITE.pages_base}/CHANGELOG.md`;
versionJson.release_date = today;
writeJSON(VERSION_JSON, versionJson);
console.log(`  ${VERSION_JSON}: updated to ${newVersion}`);

// 3. Update gh-pages/index.html version badge
const indexPath = path.join(ROOT, GH_PAGES_INDEX);
let indexHtml = fs.readFileSync(indexPath, 'utf-8');
indexHtml = indexHtml.replace(/v[\d.]+-?\w*/g, (match) => {
  // Only replace the version badge, not URLs or other references
  if (match.startsWith('v') && match.includes('.')) {
    return `v${newVersion}`;
  }
  return match;
});
fs.writeFileSync(indexPath, indexHtml);
console.log(`  ${GH_PAGES_INDEX}: updated badge to v${newVersion}`);

console.log('');
console.log(`Version ${newVersion} synced across all files.`);
console.log('');
console.log('Next steps:');
console.log(`  1. Update CHANGELOG.md with release notes (the release copies it to the site)`);
console.log(`  2. git add -A && git commit -m "Bump version to ${newVersion}"`);
console.log(`  3. git tag v${newVersion}`);
console.log(`  4. git push && git push origin v${newVersion}`);
