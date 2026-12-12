'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { spawnPowerShellSync } = require('./powershell');

// ---------------------------------------------------------------------------
// macOS: Electron safeStorage = "v10" + AES-128-CBC, key derived from the
// Keychain item "<App> Safe Storage" (PBKDF2-SHA1, salt "saltysalt", 1003 iters).
// ---------------------------------------------------------------------------
const MAC_SAFE_STORAGE_SERVICE = 'Claude Safe Storage';
let macKeyPromise = null;
let macKeyDenied = false;

function getMacSafeStorageKey() {
  if (macKeyDenied) return Promise.resolve(null);
  if (macKeyPromise) return macKeyPromise;
  macKeyPromise = new Promise((resolve) => {
    // First use shows a Keychain prompt ("Always Allow" avoids repeats).
    execFile(
      '/usr/bin/security',
      ['find-generic-password', '-w', '-s', MAC_SAFE_STORAGE_SERVICE],
      { timeout: 120_000, encoding: 'utf8' },
      (err, stdout) => {
        const pass = String(stdout || '').replace(/\r?\n$/, '');
        if (err || !pass) {
          macKeyDenied = true;
          macKeyPromise = null;
          return resolve(null);
        }
        resolve(crypto.pbkdf2Sync(pass, 'saltysalt', 1003, 16, 'sha1'));
      }
    );
  });
  return macKeyPromise;
}

function decryptMacSafeStorage(key, value) {
  if (!key || !value || typeof value !== 'string') return null;
  const blob = Buffer.from(value, 'base64');
  if (blob.length < 4) return null;
  const prefix = blob.subarray(0, 3).toString('latin1');
  const body = prefix === 'v10' || prefix === 'v11' ? blob.subarray(3) : blob;
  const iv = Buffer.alloc(16, 0x20);
  const decipher = crypto.createDecipheriv('aes-128-cbc', key, iv);
  return Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8');
}

async function readDesktopOAuthMac(desktopDir) {
  const configPath = path.join(desktopDir, 'config.json');
  if (!fs.existsSync(configPath)) return null;
  let cfg;
  try {
    cfg = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  } catch {
    return null;
  }
  const enc = cfg['oauth:tokenCacheV2'] || cfg['oauth:tokenCache'] || null;
  if (!enc) return null;
  const key = await getMacSafeStorageKey();
  if (!key) return null;
  try {
    const plain = decryptMacSafeStorage(key, enc);
    return plain ? pickBestOAuthEntry(JSON.parse(plain)) : null;
  } catch {
    return null;
  }
}

function getChromiumAesKey(localStatePath) {
  const ps = `
Add-Type -AssemblyName System.Security
$ls = Get-Content -LiteralPath '${localStatePath.replace(/'/g, "''")}' -Raw | ConvertFrom-Json
$enc = [Convert]::FromBase64String($ls.os_crypt.encrypted_key)
$prot = $enc[5..($enc.Length-1)]
$key = [System.Security.Cryptography.ProtectedData]::Unprotect($prot, $null, 'CurrentUser')
[Console]::Out.Write([Convert]::ToBase64String($key))
`.trim();

  const result = spawnPowerShellSync(
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', ps]
  );
  if (result.status !== 0) {
    throw new Error((result.stderr || result.stdout || 'DPAPI failed').trim());
  }
  const b64 = (result.stdout || '').trim();
  if (!b64) throw new Error('Empty AES key from DPAPI');
  return Buffer.from(b64, 'base64');
}

function decryptChromeValue(aesKey, value) {
  if (!value || typeof value !== 'string') return null;
  const blob = Buffer.from(value, 'base64');
  if (blob.length < 32) return null;
  // v10 / v11 prefix
  const nonce = blob.subarray(3, 15);
  const data = blob.subarray(15);
  const tag = data.subarray(data.length - 16);
  const enc = data.subarray(0, data.length - 16);
  const decipher = crypto.createDecipheriv('aes-256-gcm', aesKey, nonce);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(enc), decipher.final()]).toString('utf8');
}

function pickBestOAuthEntry(cache) {
  let entries = [];
  if (!cache) return null;
  if (Array.isArray(cache)) entries = cache;
  else if (typeof cache === 'object') entries = Object.values(cache);
  else return null;

  const scored = entries
    .map((e) => {
      if (!e || typeof e !== 'object') return null;
      const token =
        e.accessToken ||
        e.access_token ||
        e.token ||
        (e.claudeAiOauth && e.claudeAiOauth.accessToken) ||
        null;
      if (!token) return null;
      const scopes = []
        .concat(e.scopes || e.scope || (e.claudeAiOauth && e.claudeAiOauth.scopes) || [])
        .join(' ');
      const hasProfile = /user:profile/.test(scopes);
      const expiresAt =
        e.expiresAt ||
        e.expires_at ||
        (e.claudeAiOauth && e.claudeAiOauth.expiresAt) ||
        0;
      const live = !expiresAt || Number(expiresAt) > Date.now() / 1000 || Number(expiresAt) > Date.now();
      return {
        token,
        scopes,
        hasProfile,
        live,
        expiresAt,
        email: e.email || e.userEmail || null,
        subscriptionType:
          e.subscriptionType ||
          (e.claudeAiOauth && e.claudeAiOauth.subscriptionType) ||
          null,
        raw: e
      };
    })
    .filter(Boolean);

  scored.sort((a, b) => {
    if (a.hasProfile !== b.hasProfile) return a.hasProfile ? -1 : 1;
    if (a.live !== b.live) return a.live ? -1 : 1;
    return Number(b.expiresAt || 0) - Number(a.expiresAt || 0);
  });
  return scored[0] || null;
}

function readDesktopOAuth(desktopDir) {
  const configPath = path.join(desktopDir, 'config.json');
  const localStatePath = path.join(desktopDir, 'Local State');
  if (!fs.existsSync(configPath) || !fs.existsSync(localStatePath)) return null;

  const cfg = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  const enc =
    cfg['oauth:tokenCacheV2'] ||
    cfg['oauth:tokenCache'] ||
    null;
  if (!enc) return null;

  const aesKey = getChromiumAesKey(localStatePath);
  const plain = decryptChromeValue(aesKey, enc);
  if (!plain) return null;

  let parsed;
  try {
    parsed = JSON.parse(plain);
  } catch {
    return null;
  }
  return pickBestOAuthEntry(parsed);
}

function readCodeCredentials(credPath) {
  if (!fs.existsSync(credPath)) return null;
  try {
    const raw = JSON.parse(fs.readFileSync(credPath, 'utf8'));
    const oauth = raw.claudeAiOauth || raw;
    if (!oauth || !oauth.accessToken) return null;
    return {
      token: oauth.accessToken,
      scopes: [].concat(oauth.scopes || []).join(' '),
      hasProfile: /user:profile/.test([].concat(oauth.scopes || []).join(' ')),
      live: true,
      expiresAt: oauth.expiresAt,
      email: null,
      subscriptionType: oauth.subscriptionType || null,
      raw: oauth
    };
  } catch {
    return null;
  }
}

async function fetchJson(url, token) {
  const res = await fetch(url, {
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      'anthropic-beta': 'oauth-2024-09-01'
    }
  });
  const text = await res.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = { raw: text };
  }
  return { ok: res.ok, status: res.status, body };
}

function readLocalUsageHistory(desktopDir) {
  const p = path.join(desktopDir, 'plan-usage-history.json');
  if (!fs.existsSync(p)) return null;
  try {
    const data = JSON.parse(fs.readFileSync(p, 'utf8'));
    const samples = Array.isArray(data.samples) ? data.samples : [];
    if (!samples.length) return null;
    const latest = samples[samples.length - 1];
    const u = latest.u || {};
    return {
      source: 'local-history',
      fiveHour: typeof u.fh === 'number' ? u.fh : null,
      sevenDay: typeof u.sd === 'number' ? u.sd : null,
      extra: typeof u.xu === 'number' ? u.xu : null,
      sampledAt: latest.t ? new Date(latest.t).toISOString() : null,
      org: latest.org || null
    };
  } catch {
    return null;
  }
}

async function getUsageForProfile(profile) {
  const desktopDir = profile.desktopDir;
  const codeCredsPath = profile.codeCredsPath;

  // Prefer Desktop OAuth — CLI credentials are often stale/revoked.
  let desktopAuth = null;
  if (desktopDir) {
    try {
      desktopAuth =
        process.platform === 'darwin'
          ? await readDesktopOAuthMac(desktopDir)
          : process.platform === 'win32'
            ? readDesktopOAuth(desktopDir)
            : null;
    } catch (_) {
      desktopAuth = null;
    }
  }
  let auth = desktopAuth || readCodeCredentials(codeCredsPath);

  const local = desktopDir ? readLocalUsageHistory(desktopDir) : null;
  const result = {
    email: null,
    subscriptionType: auth && auth.subscriptionType,
    health: profile.accountUuid ? 'signed-in' : 'needs-login',
    usage: local,
    profileName: null
  };

  if (!auth || !auth.token) {
    if (!profile.accountUuid) result.health = 'needs-login';
    else if (local) result.health = 'signed-in';
    else result.health = 'unknown';
    return result;
  }

  try {
    const profileRes = await fetchJson('https://api.anthropic.com/api/oauth/profile', auth.token);
    if (profileRes.ok && profileRes.body) {
      result.email =
        profileRes.body.email ||
        profileRes.body.user_email ||
        (profileRes.body.account && profileRes.body.account.email) ||
        null;
      result.profileName =
        profileRes.body.name ||
        profileRes.body.display_name ||
        null;
      result.health = 'signed-in';
    } else if (profileRes.status === 401) {
      result.health = 'expired';
    }
  } catch {
    // ignore profile errors
  }

  try {
    const usageRes = await fetchJson('https://api.anthropic.com/api/oauth/usage', auth.token);
    if (usageRes.ok && usageRes.body) {
      const five = usageRes.body.five_hour || usageRes.body.fiveHour || {};
      const seven = usageRes.body.seven_day || usageRes.body.sevenDay || {};
      result.usage = {
        source: 'live',
        fiveHour: typeof five.utilization === 'number' ? five.utilization : null,
        fiveHourResetsAt: five.resets_at || five.resetsAt || null,
        sevenDay: typeof seven.utilization === 'number' ? seven.utilization : null,
        sevenDayResetsAt: seven.resets_at || seven.resetsAt || null,
        sampledAt: new Date().toISOString()
      };
      result.health = 'signed-in';
    } else if (usageRes.status === 401) {
      result.health = 'expired';
    } else if (usageRes.status === 429 && !result.usage) {
      result.usage = local;
    }
  } catch {
    if (!result.usage) result.usage = local;
  }

  return result;
}

module.exports = {
  getUsageForProfile,
  readLocalUsageHistory,
  readDesktopOAuth,
  readDesktopOAuthMac,
  decryptMacSafeStorage,
  readCodeCredentials
};
