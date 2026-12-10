'use strict';

const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const version = pkg.version;
const outDir = path.join(root, 'dist', version);

// Set via env or edit after first push: owner/repo for GitHub Releases
const githubRepo = (process.env.GITHUB_REPO || pkg.repository?.url || '')
  .replace(/^git\+/, '')
  .replace(/^https?:\/\/github\.com\//, '')
  .replace(/\.git$/, '')
  .replace(/^git@github\.com:/, '');

fs.mkdirSync(outDir, { recursive: true });

console.log(`Building Claude Switcher v${version} → dist/${version}/`);
const build = spawnSync(
  process.platform === 'win32' ? 'npx.cmd' : 'npx',
  ['electron-builder', '--win', 'nsis', 'portable'],
  { cwd: root, stdio: 'inherit', shell: true }
);
if (build.status !== 0) process.exit(build.status || 1);

const setupName = `Claude-Switcher-Setup-${version}.exe`;
const setupPathHyphen = path.join(outDir, setupName);
const setupPathSpace = path.join(outDir, `Claude Switcher-Setup-${version}.exe`);
const setupPath = fs.existsSync(setupPathHyphen)
  ? setupPathHyphen
  : fs.existsSync(setupPathSpace)
    ? setupPathSpace
    : null;

let downloadUrl = '';
if (githubRepo) {
  downloadUrl = `https://github.com/${githubRepo}/releases/download/v${version}/${setupName}`;
}

const manifest = {
  version,
  name: 'Claude Switcher',
  notes: `Claude Switcher v${version}`,
  downloadUrl,
  publishedAt: new Date().toISOString()
};

const releaseDir = path.join(root, 'release');
fs.mkdirSync(releaseDir, { recursive: true });
fs.writeFileSync(path.join(releaseDir, 'version.json'), JSON.stringify(manifest, null, 2) + '\n');
fs.writeFileSync(path.join(outDir, 'version.json'), JSON.stringify(manifest, null, 2) + '\n');

if (githubRepo) {
  const updateConfig = {
    manifestUrl: `https://raw.githubusercontent.com/${githubRepo}/main/release/version.json`
  };
  fs.writeFileSync(path.join(root, 'update-config.json'), JSON.stringify(updateConfig, null, 2) + '\n');
}

const uploadDir = path.join(outDir, 'upload');
fs.mkdirSync(uploadDir, { recursive: true });
if (setupPath) {
  fs.copyFileSync(setupPath, path.join(uploadDir, setupName));
}
fs.copyFileSync(path.join(releaseDir, 'version.json'), path.join(uploadDir, 'version.json'));

console.log(`\nRelease ready in dist/${version}/`);
if (setupPath) console.log(`Setup: ${setupPath}`);
else console.warn('Setup exe not found — check dist output names.');
console.log(`Manifest: release/version.json`);
if (githubRepo) {
  console.log(`\nPublish release:\n  gh release create v${version} "${path.join(uploadDir, setupName)}" --title "v${version}" --notes-file release/version.json`);
} else {
  console.log('\nSet package.json "repository" or GITHUB_REPO=owner/repo, then re-run to fill download URLs.');
}
