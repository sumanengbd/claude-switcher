'use strict';

const fs = require('fs');
const path = require('path');
const https = require('https');
const http = require('http');
const { readSettings, updateSettings } = require('./settings');

/** Canonical update feed — GitHub Releases (no Supabase; free tier is 50MB). */
const DEFAULT_MANIFEST_URL =
  'https://raw.githubusercontent.com/sumanengbd/claude-switcher/main/release/version.json';

function readUpdateConfig(rootDir) {
  const base = rootDir || path.join(__dirname, '..');
  const configPath = path.join(base, 'update-config.json');
  try {
    if (fs.existsSync(configPath)) {
      return JSON.parse(fs.readFileSync(configPath, 'utf8'));
    }
  } catch (_) {}
  return {};
}

function isSupabaseUrl(url) {
  try {
    return new URL(String(url || '')).hostname.toLowerCase().endsWith('.supabase.co');
  } catch {
    return false;
  }
}

function isGithubHost(hostname) {
  const h = String(hostname || '').toLowerCase();
  return (
    h === 'github.com' ||
    h.endsWith('.github.com') ||
    h === 'raw.githubusercontent.com' ||
    h.endsWith('.githubusercontent.com')
  );
}

function getManifestUrl(rootDir) {
  const settings = readSettings();
  let custom = String(settings.updateManifestUrl || '').trim();

  // Legacy installs saved a Supabase feed that is stuck on old versions.
  // Clear it so Check update uses GitHub Releases.
  if (custom && isSupabaseUrl(custom)) {
    try {
      updateSettings({ updateManifestUrl: '' });
    } catch (_) {}
    custom = '';
  }

  if (custom) return custom;

  const cfg = readUpdateConfig(rootDir);
  const fromFile = cfg.manifestUrl && String(cfg.manifestUrl).trim();
  if (fromFile && !isSupabaseUrl(fromFile)) return fromFile;

  return DEFAULT_MANIFEST_URL;
}

function parseVersion(v) {
  return String(v || '')
    .trim()
    .replace(/^v/i, '')
    .split(/[.+-]/)
    .map((p) => {
      const n = parseInt(p, 10);
      return Number.isFinite(n) ? n : 0;
    });
}

function isNewerVersion(remote, local) {
  const a = parseVersion(remote);
  const b = parseVersion(local);
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i += 1) {
    const x = a[i] || 0;
    const y = b[i] || 0;
    if (x > y) return true;
    if (x < y) return false;
  }
  return false;
}

function fetchJson(url, redirects = 0) {
  return new Promise((resolve, reject) => {
    if (!/^https:\/\//i.test(url)) {
      return reject(new Error('Update URL must be HTTPS'));
    }
    if (redirects > 5) return reject(new Error('Too many redirects'));
    const lib = url.startsWith('https') ? https : http;
    const req = lib.get(
      url,
      {
        timeout: 20000,
        headers: {
          'User-Agent': 'Claude-Switcher-Updater',
          Accept: 'application/json'
        }
      },
      (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          return resolve(fetchJson(res.headers.location, redirects + 1));
        }
        if (res.statusCode !== 200) {
          res.resume();
          return reject(new Error(`Update check failed (HTTP ${res.statusCode})`));
        }
        let raw = '';
        res.setEncoding('utf8');
        res.on('data', (c) => {
          raw += c;
          if (raw.length > 200_000) {
            req.destroy();
            reject(new Error('Update manifest too large'));
          }
        });
        res.on('end', () => {
          try {
            resolve(JSON.parse(raw));
          } catch {
            reject(new Error('Invalid update manifest JSON'));
          }
        });
      }
    );
    req.on('timeout', () => {
      req.destroy();
      reject(new Error('Update check timed out'));
    });
    req.on('error', reject);
  });
}

function assertSafeDownloadUrl(manifestUrl, downloadUrl) {
  if (!/^https:\/\//i.test(downloadUrl)) {
    throw new Error('Download URL must be HTTPS');
  }
  let downloadHost;
  try {
    downloadHost = new URL(downloadUrl).hostname.toLowerCase();
  } catch {
    throw new Error('Invalid update URL');
  }
  // Installers must come from GitHub Releases only.
  if (!isGithubHost(downloadHost)) {
    throw new Error('Download host must be GitHub Releases');
  }
  const file = downloadUrl.split('?')[0];
  const okExt = process.platform === 'darwin' ? /\.(dmg|zip)$/i : /\.exe$/i;
  if (!okExt.test(file)) {
    throw new Error(
      process.platform === 'darwin'
        ? 'Update file must be a .dmg or .zip'
        : 'Update file must be an .exe installer'
    );
  }
  // Manifest should also be GitHub (raw or api) when provided.
  try {
    const manifestHost = new URL(manifestUrl).hostname.toLowerCase();
    if (!isGithubHost(manifestHost) && !isSupabaseUrl(manifestUrl)) {
      throw new Error('Update feed host is not allowed');
    }
  } catch (err) {
    if (err.message === 'Update feed host is not allowed') throw err;
    throw new Error('Invalid update URL');
  }
}

function downloadFile(url, destPath, onProgress) {
  return new Promise((resolve, reject) => {
    const follow = (current, redirects) => {
      if (redirects > 5) return reject(new Error('Too many redirects'));
      const lib = current.startsWith('https') ? https : http;
      const req = lib.get(
        current,
        {
          timeout: 60_000,
          headers: { 'User-Agent': 'Claude-Switcher-Updater' }
        },
        (res) => {
          if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
            res.resume();
            return follow(res.headers.location, redirects + 1);
          }
          if (res.statusCode !== 200) {
            res.resume();
            return reject(new Error(`Download failed (HTTP ${res.statusCode})`));
          }
          const total = Number(res.headers['content-length'] || 0);
          let received = 0;
          const out = fs.createWriteStream(destPath);
          res.on('data', (chunk) => {
            received += chunk.length;
            if (typeof onProgress === 'function' && total > 0) {
              onProgress({
                received,
                total,
                percent: Math.min(99, Math.round((received / total) * 100))
              });
            }
          });
          res.pipe(out);
          out.on('finish', () => {
            out.close(() => {
              if (typeof onProgress === 'function') {
                onProgress({ received, total: total || received, percent: 100 });
              }
              resolve(destPath);
            });
          });
          out.on('error', reject);
        }
      );
      req.on('timeout', () => {
        req.destroy();
        reject(new Error('Download timed out'));
      });
      req.on('error', reject);
    };
    follow(url, 0);
  });
}

/**
 * Manifest shape (backward compatible):
 *   { version, downloadUrl: "<win .exe>", downloads: { "win32-x64": "...",
 *     "darwin-arm64": "...dmg", "darwin-x64": "...dmg" } }
 * Older Windows builds only read downloadUrl, so it stays the Windows installer.
 */
function pickDownloadUrl(manifest, platform = process.platform, arch = process.arch) {
  const d = (manifest && manifest.downloads) || {};
  const candidates = [d[`${platform}-${arch}`], d[platform]];
  if (platform === 'darwin') {
    // Intel build runs on Apple Silicon via Rosetta; the reverse is not true.
    if (arch === 'arm64') candidates.push(d['darwin-x64']);
    candidates.push(d['darwin-universal']);
  }
  if (platform === 'win32') candidates.push(manifest && manifest.downloadUrl);
  const hit = candidates.find((u) => typeof u === 'string' && u.trim());
  return hit ? hit.trim() : '';
}

async function checkForUpdate(currentVersion, rootDir) {
  const manifestUrl = getManifestUrl(rootDir);
  if (!manifestUrl) {
    return {
      ok: false,
      configured: false,
      error: 'Update feed not set. Reinstall from GitHub Releases.'
    };
  }

  const manifest = await fetchJson(manifestUrl);
  const remoteVersion = String(manifest.version || '').trim();
  const downloadUrl = pickDownloadUrl(manifest);
  if (!remoteVersion) throw new Error('Manifest missing version');
  if (!downloadUrl) {
    throw new Error(
      process.platform === 'darwin'
        ? 'This release has no macOS download yet. Check GitHub Releases.'
        : 'Manifest missing downloadUrl'
    );
  }
  assertSafeDownloadUrl(manifestUrl, downloadUrl);

  const updateAvailable = isNewerVersion(remoteVersion, currentVersion);
  return {
    ok: true,
    configured: true,
    updateAvailable,
    currentVersion,
    remoteVersion,
    notes: manifest.notes || '',
    downloadUrl,
    publishedAt: manifest.publishedAt || null,
    name: manifest.name || 'Claude Switcher',
    manifestUrl
  };
}

/** "owner/repo" from a GitHub release download URL or raw manifest URL. */
function repoFromUrl(url) {
  const m =
    /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\//i.exec(String(url || '')) ||
    /^https:\/\/raw\.githubusercontent\.com\/([\w.-]+)\/([\w.-]+)\//i.exec(String(url || ''));
  return m ? `${m[1]}/${m[2]}` : null;
}

/** Keep the readable part of a GitHub release body: bullet points, as plain text. */
function bulletsFromMarkdown(md) {
  const out = [];
  for (const raw of String(md || '').split(/\r?\n/)) {
    const m = /^\s*[-*]\s+(.+)$/.exec(raw);
    if (!m) continue;
    const text = m[1]
      .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/[`*_]/g, '')
      .trim();
    // Skip download lines ("Claude-Switcher-Setup-1.3.1.exe — installer").
    if (!text || /\.(exe|dmg|zip|cspack|blockmap)\b/i.test(text) || /^Claude-Switcher-/i.test(text)) continue;
    out.push(text);
  }
  return out.slice(0, 12);
}

const notesCache = new Map(); // version -> { at, notes }

/**
 * Release notes for a version, from its GitHub release ("What's new").
 * Best effort: returns { version, bullets, body, url } or null.
 */
async function fetchReleaseNotes(version, { repo = null, rootDir = null } = {}) {
  const v = String(version || '').replace(/^v/i, '');
  if (!/^\d+\.\d+\.\d+/.test(v)) return null;
  const hit = notesCache.get(v);
  if (hit && Date.now() - hit.at < 6 * 60 * 60 * 1000) return hit.notes;
  const slug = repo || repoFromUrl(rootDir ? getManifestUrl(rootDir) : DEFAULT_MANIFEST_URL) || 'sumanengbd/claude-switcher';
  try {
    const rel = await fetchJson(`https://api.github.com/repos/${slug}/releases/tags/v${v}`);
    const notes = {
      version: v,
      body: String(rel.body || '').slice(0, 20000),
      bullets: bulletsFromMarkdown(rel.body),
      url: rel.html_url || `https://github.com/${slug}/releases/tag/v${v}`,
      publishedAt: rel.published_at || null
    };
    notesCache.set(v, { at: Date.now(), notes });
    return notes;
  } catch {
    return null;
  }
}

module.exports = {
  DEFAULT_MANIFEST_URL,
  fetchReleaseNotes,
  bulletsFromMarkdown,
  repoFromUrl,
  getManifestUrl,
  checkForUpdate,
  pickDownloadUrl,
  downloadFile,
  assertSafeDownloadUrl,
  isNewerVersion,
  parseVersion
};
