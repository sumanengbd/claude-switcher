'use strict';

const fs = require('fs');
const path = require('path');
const https = require('https');
const http = require('http');
const { readSettings } = require('./settings');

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

function getManifestUrl(rootDir) {
  const settings = readSettings();
  if (settings.updateManifestUrl && String(settings.updateManifestUrl).trim()) {
    return String(settings.updateManifestUrl).trim();
  }
  const cfg = readUpdateConfig(rootDir);
  return (cfg.manifestUrl && String(cfg.manifestUrl).trim()) || '';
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
    const req = lib.get(url, { timeout: 20000 }, (res) => {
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
    });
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
  let manifestHost;
  let downloadHost;
  try {
    manifestHost = new URL(manifestUrl).hostname.toLowerCase();
    downloadHost = new URL(downloadUrl).hostname.toLowerCase();
  } catch {
    throw new Error('Invalid update URL');
  }
  // Prefer same host; allow GitHub Releases + Supabase storage feeds.
  const isGithubHost = (h) =>
    h === 'github.com' ||
    h.endsWith('.github.com') ||
    h === 'raw.githubusercontent.com' ||
    h.endsWith('.githubusercontent.com');
  const isSupabaseHost = (h) => h.endsWith('.supabase.co');
  const okSame = downloadHost === manifestHost;
  const okGithub = isGithubHost(downloadHost) && (isGithubHost(manifestHost) || isSupabaseHost(manifestHost));
  const okSupabase =
    isSupabaseHost(downloadHost) && (isSupabaseHost(manifestHost) || isGithubHost(manifestHost));
  if (!okSame && !okGithub && !okSupabase) {
    throw new Error('Download host does not match update feed host');
  }
  if (!/\.exe$/i.test(downloadUrl.split('?')[0])) {
    throw new Error('Update file must be an .exe installer');
  }
}

function downloadFile(url, destPath, onProgress) {
  return new Promise((resolve, reject) => {
    const follow = (current, redirects) => {
      if (redirects > 5) return reject(new Error('Too many redirects'));
      const lib = current.startsWith('https') ? https : http;
      const req = lib.get(current, { timeout: 60_000 }, (res) => {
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
      });
      req.on('timeout', () => {
        req.destroy();
        reject(new Error('Download timed out'));
      });
      req.on('error', reject);
    };
    follow(url, 0);
  });
}

async function checkForUpdate(currentVersion, rootDir) {
  const manifestUrl = getManifestUrl(rootDir);
  if (!manifestUrl) {
    return {
      ok: false,
      configured: false,
      error:
        'Update feed not set. Add your Supabase version.json URL in Settings → Update feed URL.'
    };
  }

  const manifest = await fetchJson(manifestUrl);
  const remoteVersion = String(manifest.version || '').trim();
  const downloadUrl = String(manifest.downloadUrl || '').trim();
  if (!remoteVersion || !downloadUrl) {
    throw new Error('Manifest missing version or downloadUrl');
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
    name: manifest.name || 'Claude Switcher'
  };
}

module.exports = {
  getManifestUrl,
  checkForUpdate,
  downloadFile,
  assertSafeDownloadUrl,
  isNewerVersion,
  parseVersion
};
