'use strict';

/**
 * Writes release/version.json — the update feed the app reads from GitHub.
 *
 *   node scripts/write-manifest.js            # Windows + macOS downloads
 *   node scripts/write-manifest.js --win-only # Windows only (local Windows build)
 *
 * `downloadUrl` stays the Windows installer so v1.2.x Windows builds keep updating.
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');

function repoSlug(pkg) {
  return (process.env.GITHUB_REPO || (pkg.repository && pkg.repository.url) || '')
    .replace(/^git\+/, '')
    .replace(/^https?:\/\/github\.com\//, '')
    .replace(/^git@github\.com:/, '')
    .replace(/\.git$/, '');
}

/** Reads the built installers in dist/<version>/. Null when they are not on this computer. */
function fileInfo(version, base, winOnly) {
  const out = {};
  const names = { setup: `Claude-Switcher-Setup-${version}.exe`, portable: `Claude-Switcher-Portable-${version}.exe` };
  if (!winOnly) {
    names.arm64 = `Claude-Switcher-${version}-mac-arm64.dmg`;
    names.x64 = `Claude-Switcher-${version}-mac-x64.dmg`;
  }
  for (const [key, name] of Object.entries(names)) {
    const local = path.join(root, 'dist', version, name);
    if (!fs.existsSync(local)) continue;
    const data = fs.readFileSync(local);
    out[key] = { url: `${base}/${name}`, size: data.length, sha256: crypto.createHash('sha256').update(data).digest('hex') };
  }
  return Object.keys(out).length ? out : null;
}

function buildManifest({ winOnly = false, notes = null } = {}) {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const version = pkg.version;
  const slug = repoSlug(pkg);
  if (!slug) throw new Error('Set package.json "repository" or GITHUB_REPO=owner/repo');
  const base = `https://github.com/${slug}/releases/download/v${version}`;
  const win = `${base}/Claude-Switcher-Setup-${version}.exe`;
  const downloads = { 'win32-x64': win };
  if (!winOnly) {
    downloads['darwin-arm64'] = `${base}/Claude-Switcher-${version}-mac-arm64.dmg`;
    downloads['darwin-x64'] = `${base}/Claude-Switcher-${version}-mac-x64.dmg`;
  }
  // Size and checksum of each file, for the website (older apps ignore this).
  const files = fileInfo(version, base, winOnly);
  return {
    slug,
    manifest: {
      version,
      name: 'Claude Switcher',
      notes: notes || `Claude Switcher v${version}`,
      downloadUrl: win,
      downloads,
      ...(files && { files }),
      publishedAt: new Date().toISOString()
    }
  };
}

function writeManifest(opts = {}) {
  const { slug, manifest } = buildManifest(opts);
  const releaseDir = path.join(root, 'release');
  fs.mkdirSync(releaseDir, { recursive: true });
  fs.writeFileSync(path.join(releaseDir, 'version.json'), JSON.stringify(manifest, null, 2) + '\n');
  fs.writeFileSync(
    path.join(root, 'update-config.json'),
    JSON.stringify({ manifestUrl: `https://raw.githubusercontent.com/${slug}/main/release/version.json` }, null, 2) + '\n'
  );
  return manifest;
}

if (require.main === module) {
  const notesIdx = process.argv.indexOf('--notes');
  const m = writeManifest({
    winOnly: process.argv.includes('--win-only'),
    notes: notesIdx > -1 ? process.argv[notesIdx + 1] : null
  });
  console.log(JSON.stringify(m, null, 2));
}

module.exports = { buildManifest, writeManifest };
