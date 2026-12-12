'use strict';

/**
 * Cross-platform zip / unzip for backups and share packs.
 * Windows: PowerShell Compress-Archive / Expand-Archive.
 * macOS / Linux: ditto (macOS) or zip/unzip (built in on macOS, common on Linux).
 */

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { spawnPowerShellSync } = require('./powershell');

function failText(r, fallback) {
  if (r.error) return r.error.message || String(r.error);
  return String(r.stderr || r.stdout || fallback).trim();
}

function zipDirContents(stageDir, destZip) {
  if (fs.existsSync(destZip)) fs.unlinkSync(destZip);

  if (process.platform === 'win32') {
    const r = spawnPowerShellSync(
      [
        '-NoProfile',
        '-Command',
        `$ErrorActionPreference='Stop'; Compress-Archive -Path '${stageDir.replace(/'/g, "''")}\\*' -DestinationPath '${destZip.replace(/'/g, "''")}' -Force`
      ],
      { timeout: 120_000 }
    );
    if (r.status !== 0) throw new Error(failText(r, 'Zip failed'));
    return destZip;
  }

  // zip -r from inside the stage so archive paths are relative (profiles/..., config.json).
  // -y stores symlinks as links instead of following them.
  const r = spawnSync('zip', ['-r', '-q', '-y', destZip, '.'], {
    cwd: stageDir,
    encoding: 'utf8',
    timeout: 120_000
  });
  if (r.status === 0 && fs.existsSync(destZip)) return destZip;

  if (process.platform === 'darwin') {
    // Fallback: ditto ships with every macOS install.
    const d = spawnSync('ditto', ['-c', '-k', '--norsrc', '.', destZip], {
      cwd: stageDir,
      encoding: 'utf8',
      timeout: 120_000
    });
    if (d.status === 0 && fs.existsSync(destZip)) return destZip;
    throw new Error(failText(d, 'Zip failed'));
  }
  throw new Error(failText(r, 'Zip failed (is the `zip` command installed?)'));
}

function unzipTo(zipPath, destDir) {
  fs.mkdirSync(destDir, { recursive: true });

  if (process.platform === 'win32') {
    const r = spawnPowerShellSync(
      [
        '-NoProfile',
        '-Command',
        `$ErrorActionPreference='Stop'; Expand-Archive -LiteralPath '${zipPath.replace(/'/g, "''")}' -DestinationPath '${destDir.replace(/'/g, "''")}' -Force`
      ],
      { timeout: 180_000 }
    );
    if (r.status !== 0) throw new Error(failText(r, 'Unzip failed'));
    return destDir;
  }

  if (process.platform === 'darwin') {
    const d = spawnSync('ditto', ['-x', '-k', zipPath, destDir], {
      encoding: 'utf8',
      timeout: 180_000
    });
    if (d.status === 0) {
      normalizeBackslashPaths(destDir);
      return destDir;
    }
  }

  const r = spawnSync('unzip', ['-o', '-q', zipPath, '-d', destDir], {
    encoding: 'utf8',
    timeout: 180_000
  });
  // unzip exits 1 for warnings (e.g. Windows backslash paths) but still extracts.
  if (r.status === 0 || r.status === 1) {
    normalizeBackslashPaths(destDir);
    return destDir;
  }
  throw new Error(failText(r, 'Unzip failed'));
}

/**
 * Zips made by Windows PowerShell 5 store paths with backslashes; Unix unzip
 * then creates files literally named "profiles\\a\\meta.json". Re-home them.
 */
function normalizeBackslashPaths(root) {
  let entries = [];
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return;
  }
  for (const ent of entries) {
    const full = path.join(root, ent.name);
    if (ent.name.includes('\\')) {
      const parts = ent.name.split('\\').filter(Boolean);
      const target = path.join(root, ...parts);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      try {
        fs.renameSync(full, target);
      } catch (_) {}
      continue;
    }
    if (ent.isDirectory()) normalizeBackslashPaths(full);
  }
}

module.exports = { zipDirContents, unzipTo, normalizeBackslashPaths };
