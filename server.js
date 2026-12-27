'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { URL } = require('url');
const { getUsageForProfile, readLocalUsageHistory } = require('./lib/chrome-crypt');
const { readSettings, updateSettings } = require('./lib/settings');
const { recordUsage, getHistory, getWeeklyReportFor, renameHistory } = require('./lib/usage-history');
const {
  spawnPowerShell,
  spawnPowerShellSync,
  isInsideAsar,
  safeSpawnCwd
} = require('./lib/powershell');
const { storeRoot } = require('./lib/paths');
const claudeEngine = require('./lib/claude-engine');
const { zipDirContents, unzipTo } = require('./lib/archive');
const { computeForecast, computeCapacity, pickBestAccount, nextRenewal, parseSchedule, renameInSchedule, futureIso } = require('./lib/insights');
const { verifyZip } = require('./lib/zip-verify');
const packCrypt = require('./lib/pack-crypt');
const codeSetup = require('./lib/code-setup');
const sessionsLib = require('./lib/sessions');

const ROOT = __dirname;
const UI_ROOT = path.join(ROOT, 'ui');
const STORE = storeRoot();
const PORT = Number(process.env.CLAUDE_SWITCH_PORT || 47821);
const HOST = '127.0.0.1';
const USE_NODE_ENGINE = process.platform !== 'win32';
const APP_VERSION = (() => {
  try {
    return String(require(path.join(ROOT, 'package.json')).version || '').trim() || '0.0.0';
  } catch {
    return '0.0.0';
  }
})();

function resolvePs1Path() {
  const local = path.join(ROOT, 'ClaudeSwitch.ps1');
  if (!isInsideAsar(local) && fs.existsSync(local)) return local;

  // Packaged: prefer asarUnpack output
  if (process.resourcesPath) {
    const unpacked = path.join(process.resourcesPath, 'app.asar.unpacked', 'ClaudeSwitch.ps1');
    if (fs.existsSync(unpacked)) return unpacked;
  }

  // Electron can read asar files — copy script to a real path PowerShell can -File
  const dest = path.join(STORE, 'runtime', 'ClaudeSwitch.ps1');
  try {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    if (fs.existsSync(local)) {
      const src = fs.readFileSync(local);
      if (!fs.existsSync(dest) || !fs.readFileSync(dest).equals(src)) {
        fs.writeFileSync(dest, src);
      }
      return dest;
    }
  } catch (_) {}

  return local;
}

const PS1 = resolvePs1Path();
const PS_CWD = safeSpawnCwd(path.dirname(PS1));

// Lean backup allowlist — keeps login/meta, avoids caches and long-path session trees.
const BACKUP_DESKTOP_DIRS = [
  'Local Storage',
  'Session Storage',
  'IndexedDB',
  'Network',
  'Preferences',
  'Secure Preferences',
  'Local State',
  'Cookies',
  'Web Data',
  'Login Data'
];
const BACKUP_PROFILE_FILES = ['meta.json', 'code-credentials.json'];

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json; charset=utf-8',
  '.ico': 'image/x-icon'
};

const usageCache = new Map(); // name -> { at, data }

// ---------------------------------------------------------------------------
// Locked accounts: the desktop app registers a verifier (Windows Hello /
// Touch ID). Switching to, opening or exporting a locked account needs it.
// ---------------------------------------------------------------------------
let authHook = null;
const unlockedUntil = new Map(); // name -> ms
const UNLOCK_GRACE_MS = 2 * 60 * 1000;

function setAuthHook(fn) {
  authHook = typeof fn === 'function' ? fn : null;
}

function lockedError(message) {
  const err = new Error(message);
  err.code = 'LOCKED';
  err.status = 403;
  return err;
}

/** Throws unless the account is unlocked (or verified now). `auto` never prompts. */
async function requireUnlock(name, action, { auto = false, force = false } = {}) {
  if (!name) return;
  const meta = readMeta(name);
  if (!meta.locked && !force) return;
  const label = meta.displayName || name;
  if (auto) throw lockedError(`“${label}” is locked, so it is never switched to automatically.`);
  const until = unlockedUntil.get(name) || 0;
  if (!force && until > Date.now()) return;
  if (!authHook) throw lockedError(`“${label}” is locked. Unlock it in the Claude Switcher app.`);
  let ok = false;
  try {
    ok = await authHook(`${action} “${label}”`);
  } catch (err) {
    throw lockedError(err.message || 'Verification failed');
  }
  if (!ok) throw lockedError('Verification was cancelled.');
  unlockedUntil.set(name, Date.now() + UNLOCK_GRACE_MS);
}

/** One verification covering every locked account (whole-app exports and backups). */
async function requireUnlockAll(action) {
  let names = [];
  try {
    names = fs.readdirSync(path.join(STORE, 'profiles'));
  } catch (_) {}
  const locked = names.filter((n) => readMeta(n).locked && (unlockedUntil.get(n) || 0) <= Date.now());
  if (!locked.length) return;
  if (!authHook) throw lockedError('Some accounts are locked. Unlock them in the Claude Switcher app.');
  let ok = false;
  try {
    ok = await authHook(`${action} (includes ${locked.length} locked account${locked.length === 1 ? '' : 's'})`);
  } catch (err) {
    throw lockedError(err.message || 'Verification failed');
  }
  if (!ok) throw lockedError('Verification was cancelled.');
}

/**
 * Only this app may use the local API. Browsers attach Origin / Sec-Fetch-Site
 * to requests made by web pages, and the Host check stops DNS rebinding.
 * The desktop app and cswitch send neither header, so they pass.
 */
function isTrustedRequest(req) {
  const hosts = [`127.0.0.1:${PORT}`, `localhost:${PORT}`];
  if (!hosts.includes(String(req.headers.host || '').toLowerCase())) return false;
  const origin = req.headers.origin;
  if (origin && !hosts.some((h) => origin.toLowerCase() === `http://${h}`)) return false;
  const site = req.headers['sec-fetch-site'];
  return !site || site === 'same-origin' || site === 'none';
}

/** Account names become folder names, so they must never contain path parts. */
function isSafeName(value) {
  if (value === undefined || value === null || value === '') return true;
  const v = String(value).trim();
  return v !== '.' && v !== '..' && !/[\\/:\0]/.test(v);
}

function sendJson(res, status, body) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(JSON.stringify(body));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

function runPs(action, extraArgs = []) {
  if (USE_NODE_ENGINE) {
    return claudeEngine.runAction(action, extraArgs);
  }
  return new Promise((resolve) => {
    const args = [
      '-NoProfile',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      PS1,
      '-Action',
      action,
      ...extraArgs
    ];
    const child = spawnPowerShell(args, {
      cwd: PS_CWD,
      onSpawnError: (err) => {
        resolve({
          ok: false,
          error: `Failed to start PowerShell: ${err.message || err}`,
          code: -1
        });
      }
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d.toString('utf8'); });
    child.stderr.on('data', (d) => { stderr += d.toString('utf8'); });
    child.on('close', (code) => {
      const text = stdout.trim();
      const match = text.match(/\{[\s\S]*\}\s*$/);
      if (match) {
        try {
          const parsed = JSON.parse(match[0]);
          if (parsed && parsed.ok === false) {
            return resolve({ ok: false, error: parsed.error || 'Action failed', code, stderr });
          }
          return resolve({ ok: true, data: parsed, code, stderr });
        } catch (_) {}
      }
      if (code !== 0) {
        return resolve({
          ok: false,
          error: (stderr || text || `PowerShell exited with code ${code}`).trim(),
          code,
          stderr,
          stdout
        });
      }
      resolve({ ok: true, data: text ? { raw: text } : { ok: true }, code, stderr });
    });
  });
}

function profilePaths(name) {
  const dir = path.join(STORE, 'profiles', name);
  return {
    dir,
    desktopDir: path.join(dir, 'desktop'),
    codeCredsPath: path.join(dir, 'code-credentials.json'),
    metaPath: path.join(dir, 'meta.json')
  };
}

/**
 * Windows PowerShell 5.1 (`Set-Content -Encoding UTF8`) writes a byte-order mark,
 * which JSON.parse rejects. Without stripping it, a meta.json touched by the
 * PowerShell engine (rename, setmeta) reads as {} and the next write wipes it.
 */
function readJsonFile(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, ''));
}

function readMeta(name) {
  const { metaPath } = profilePaths(name);
  if (!fs.existsSync(metaPath)) return {};
  try {
    return readJsonFile(metaPath);
  } catch {
    return {};
  }
}

function writeMeta(name, patch) {
  const { metaPath, dir } = profilePaths(name);
  fs.mkdirSync(dir, { recursive: true });
  const current = readMeta(name);
  const next = {
    ...current,
    ...patch,
    name,
    updatedAt: new Date().toISOString()
  };
  fs.writeFileSync(metaPath, JSON.stringify(next, null, 2), 'utf8');
  return next;
}

async function enrichStatus(base, { forceUsage = false } = {}) {
  const settings = readSettings();
  const profiles = Array.isArray(base.Profiles) ? [...base.Profiles] : [];
  const pinned = Array.isArray(settings.pinnedProfiles) ? settings.pinnedProfiles : [];

  // Pinned first, then saved order
  profiles.sort((a, b) => {
    const pa = pinned.includes(a.Name) ? 0 : 1;
    const pb = pinned.includes(b.Name) ? 0 : 1;
    if (pa !== pb) return pa - pb;
    if (settings.profileOrder && settings.profileOrder.length) {
      const ia = settings.profileOrder.indexOf(a.Name);
      const ib = settings.profileOrder.indexOf(b.Name);
      if (ia === -1 && ib === -1) return 0;
      if (ia === -1) return 1;
      if (ib === -1) return -1;
      return ia - ib;
    }
    return 0;
  });

  const enriched = await Promise.all(
    profiles.map(async (p) => {
      const paths = profilePaths(p.Name);
      const meta = readMeta(p.Name);
      let usagePack = usageCache.get(p.Name);
      const stale = !usagePack || Date.now() - usagePack.at > 90_000;

      // Fast path: local usage history + saved meta (no network / DPAPI).
      if (!usagePack) {
        const local = readLocalUsageHistory(paths.desktopDir);
        usagePack = {
          at: 0, // treat as stale so live refresh can upgrade
          data: {
            health: meta.health || (p.AccountUuid ? 'signed-in' : 'needs-login'),
            usage: local,
            email: meta.email || null,
            subscriptionType: meta.subscriptionType || null
          }
        };
        usageCache.set(p.Name, usagePack);
      }

      if (forceUsage || stale) {
        try {
          const data = await Promise.race([
            getUsageForProfile({
              desktopDir: paths.desktopDir,
              codeCredsPath: paths.codeCredsPath,
              accountUuid: p.AccountUuid || meta.accountUuid || null
            }),
            new Promise((_, reject) =>
              setTimeout(() => reject(new Error('usage timeout')), 10000)
            )
          ]);
          usagePack = { at: Date.now(), data };
          usageCache.set(p.Name, usagePack);

          const patch = {};
          if (data.email && data.email !== meta.email) patch.email = data.email;
          if (data.subscriptionType && data.subscriptionType !== meta.subscriptionType) {
            patch.subscriptionType = data.subscriptionType;
          }
          if (data.health) patch.health = data.health;
          if (data.health === 'signed-in') patch.lastSignedInAt = new Date().toISOString();
          // Remember reset times so countdowns survive restarts / local-history fallback.
          if (data.usage && data.usage.fiveHourResetsAt) {
            patch.fiveHourResetsAt = data.usage.fiveHourResetsAt;
          }
          if (data.usage && data.usage.sevenDayResetsAt) {
            patch.sevenDayResetsAt = data.usage.sevenDayResetsAt;
          }
          // writeMeta creates the folder, which would hide a missing profile from Health check.
          if (Object.keys(patch).length && fs.existsSync(paths.dir)) writeMeta(p.Name, patch);
        } catch (_) {
          // Keep local/cached values.
          if (usagePack) usagePack.at = Date.now();
        }
      }

      const u = (usagePack && usagePack.data) || {};
      const email = u.email || meta.email || null;
      const health = u.health || meta.health || (p.AccountUuid ? 'signed-in' : 'needs-login');
      const label = p.Label || meta.label || null;
      const notes = typeof meta.notes === 'string' ? meta.notes : '';
      const tags = Array.isArray(meta.tags)
        ? meta.tags.map(String)
        : typeof meta.tags === 'string' && meta.tags.trim()
          ? meta.tags.split(',').map((t) => t.trim()).filter(Boolean)
          : [];
      const subtitle =
        label ||
        notes ||
        email ||
        (u.subscriptionType ? `${u.subscriptionType} plan` : null) ||
        (p.AccountUuid ? String(p.AccountUuid) : null) ||
        p.Subtitle ||
        'Sign in pending';

      let usage = u.usage || null;
      if (usage) {
        const fiveReset = futureIso(usage.fiveHourResetsAt || meta.fiveHourResetsAt);
        const sevenReset = futureIso(usage.sevenDayResetsAt || meta.sevenDayResetsAt);
        usage = { ...usage, fiveHourResetsAt: fiveReset, sevenDayResetsAt: sevenReset };
        recordUsage(p.Name, usage);
      }
      const history = getHistory(p.Name);
      const cli = meta.cli && typeof meta.cli === 'object' ? meta.cli : {};

      return {
        ...p,
        Email: email,
        Health: health,
        SubscriptionType: u.subscriptionType || meta.subscriptionType || null,
        Subtitle: subtitle,
        Usage: usage,
        UsageHistory: history,
        Forecast: computeForecast(history, usage),
        Spare: !!meta.spare,
        NoAutoSwitch: !!meta.noAutoSwitch,
        PlanCost: typeof meta.planCost === 'number' ? meta.planCost : null,
        RenewalDay: typeof meta.renewalDay === 'number' ? meta.renewalDay : null,
        Renewal: typeof meta.renewalDay === 'number' ? nextRenewal(meta.renewalDay) : null,
        Locked: !!meta.locked,
        CodeShareOff: !!meta.codeShareOff,
        CliDefaults: {
          cwd: typeof cli.cwd === 'string' ? cli.cwd : '',
          model: typeof cli.model === 'string' ? cli.model : '',
          env: typeof cli.env === 'string' ? cli.env : ''
        },
        LastSignedInAt: meta.lastSignedInAt || null,
        Label: label,
        Notes: notes,
        Tags: tags,
        Pinned: pinned.includes(p.Name),
        HasCodeCreds: fs.existsSync(paths.codeCredsPath) || !!p.HasCodeCreds,
        ProfileExists: fs.existsSync(paths.dir),
        DesktopExists: fs.existsSync(paths.desktopDir)
      };
    })
  );

  return {
    ...base,
    Version: APP_VERSION,
    Profiles: enriched,
    Settings: settings,
    Capacity: computeCapacity(enriched),
    BestNext: bestNextName(enriched, settings),
    AutoNext: bestNextName(enriched, settings, true),
    HealthSummary: buildHealthSummary(base, enriched)
  };
}

/** The account to suggest when the active one is nearly full (same limits as the alerts), or the one auto-switch would pick. */
function bestNextName(profiles, settings, forAutoSwitch = false) {
  const best = pickBestAccount(profiles, {
    fiveLimit: Number(settings.autoSwitchThreshold || 90),
    sevenLimit: Number(settings.autoSwitchSevenDayThreshold || 95),
    forAutoSwitch,
    strategy: forAutoSwitch ? settings.autoSwitchStrategy || 'most-room' : 'most-room'
  });
  return best ? best.Name : null;
}

function buildHealthSummary(base, profiles) {
  const issues = [];
  if (!fs.existsSync(STORE)) {
    issues.push({ level: 'error', message: 'Store folder missing (~/.claude-switch)', fix: 'repair-store', fixLabel: 'Recreate' });
  }
  const cfgPath = path.join(STORE, 'config.json');
  if (!fs.existsSync(cfgPath)) {
    issues.push({ level: 'warn', message: 'config.json missing', fix: 'repair-store', fixLabel: 'Recreate' });
  }
  if (!base.Managed && (profiles || []).length) {
    issues.push({
      level: 'warn',
      message: 'Claude data folder is not linked to an account (Claude may have been reinstalled)',
      fix: 'relink',
      fixLabel: 'Re-link',
      confirm: 'Claude Desktop will be closed. If Claude made a new data folder, it is kept as a new account named “Recovered…”, so nothing is lost.'
    });
  }
  for (const p of profiles || []) {
    const label = p.DisplayName || p.Name;
    if (!p.ProfileExists) {
      issues.push({
        level: 'error',
        message: `Account folder missing: ${label}`,
        fix: 'remove-missing',
        name: p.Name,
        fixLabel: 'Remove from list',
        confirm: `Remove “${label}” from the list? Its folder is already gone.`
      });
    } else if (!p.DesktopExists) {
      issues.push({
        level: 'error',
        message: `Desktop data missing: ${label}`,
        fix: 'recreate-desktop',
        name: p.Name,
        fixLabel: 'Recreate (sign in again)'
      });
    }
    if (p.Health === 'expired' || p.Health === 'needs-login') {
      issues.push({
        level: 'warn',
        message: `${label}: ${p.Health === 'expired' ? 'sign-in expired' : 'not signed in'}`,
        fix: 'signin',
        name: p.Name,
        fixLabel: 'Switch & sign in'
      });
    }
    if (p.Renewal && p.Renewal.daysLeft <= 3) {
      issues.push({
        level: 'info',
        message: `${label}: plan renews ${p.Renewal.daysLeft === 0 ? 'today' : `in ${p.Renewal.daysLeft} day${p.Renewal.daysLeft === 1 ? '' : 's'}`}`
      });
    }
  }
  return {
    ok: !issues.some((i) => i.level === 'error'),
    issueCount: issues.filter((i) => i.level !== 'info').length,
    issues
  };
}

async function applyHealthFix(fix, name) {
  const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  switch (fix) {
    case 'repair-store': {
      fs.mkdirSync(path.join(STORE, 'profiles'), { recursive: true });
      const r = await runPs('json');
      if (!r.ok) throw new Error(r.error);
      return { note: 'Store folder checked and recreated where missing.' };
    }
    case 'relink': {
      const st = await runPs('json');
      if (!st.ok) throw new Error(st.error);
      const data = st.data || {};
      const active = data.ActiveProfile || ((data.Profiles || []).find((p) => p.Active) || {}).Name;
      const dataDir = data.DataDir || '';
      const realFolder = dataDir && fs.existsSync(dataDir) && !fs.lstatSync(dataDir).isSymbolicLink() &&
        !(data.Managed);
      if (realFolder) {
        // Keep whatever Claude created as its own account; nothing is deleted.
        const r = await runPs('adopt', ['-Name', `Recovered_${stamp}`, '-Force']);
        if (!r.ok) throw new Error(r.error);
        return { note: `Claude's current data was kept as account “Recovered_${stamp}”. Switch back to your account when ready.` };
      }
      if (!active) throw new Error('No active account to link to.');
      const r = await runPs('switch', ['-Name', active, '-Force']);
      if (!r.ok) throw new Error(r.error);
      return { note: `Claude is linked to “${active}” again.` };
    }
    case 'remove-missing': {
      if (!name) throw new Error('name required');
      if (fs.existsSync(profilePaths(name).dir)) throw new Error('That account folder exists — use ⋯ → Remove instead.');
      const r = await runPs('remove', ['-Name', name, '-Force']);
      if (!r.ok) throw new Error(r.error);
      usageCache.delete(name);
      return { note: `Removed “${name}” from the list.` };
    }
    case 'recreate-desktop': {
      if (!name) throw new Error('name required');
      if (!fs.existsSync(profilePaths(name).dir)) throw new Error(`No account named “${name}”.`);
      fs.mkdirSync(profilePaths(name).desktopDir, { recursive: true });
      usageCache.delete(name);
      return { note: `Recreated an empty data folder for “${name}”. Switch to it and sign in.` };
    }
    case 'signin': {
      if (!name) throw new Error('name required');
      await requireUnlock(name, 'Switch to');
      const r = await runPs('switch', ['-Name', name, '-Force']);
      if (!r.ok) throw new Error(r.error);
      usageCache.delete(name);
      return { note: `Switched to “${name}”. Sign in inside Claude Desktop.` };
    }
    default:
      throw new Error(`Unknown fix: ${fix}`);
  }
}

function serveStatic(req, res, pathname) {
  let rel = pathname === '/' ? '/index.html' : pathname;
  rel = decodeURIComponent(rel).replace(/\?.*$/, '');
  const filePath = path.normalize(path.join(UI_ROOT, rel));
  if (!filePath.startsWith(UI_ROOT)) {
    res.writeHead(403);
    return res.end('Forbidden');
  }
  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404);
      return res.end('Not found');
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
    res.end(data);
  });
}

function pruneBackups(backupsDir, keep) {
  const keepN = Math.max(1, Number(keep) || 5);
  const zips = fs
    .readdirSync(backupsDir)
    .filter((f) => /^profiles-.*\.zip$/i.test(f))
    .map((f) => {
      const full = path.join(backupsDir, f);
      return { full, mtime: fs.statSync(full).mtimeMs };
    })
    .sort((a, b) => b.mtime - a.mtime);
  for (const old of zips.slice(keepN)) {
    try {
      fs.unlinkSync(old.full);
    } catch (_) {}
  }
}

// Stage folders currently in use (e.g. an unzipped restore). cleanBackupStages()
// must not delete these: restoreBackup() takes a safety backup mid-restore.
const activeStages = new Set();

function cleanBackupStages() {
  try {
    for (const ent of fs.readdirSync(STORE)) {
      if (activeStages.has(path.join(STORE, ent))) continue;
      if (/^\.backup-stage-/.test(ent)) {
        fs.rmSync(path.join(STORE, ent), { recursive: true, force: true });
      }
    }
  } catch (_) {}
}

function copyPathSafe(src, dest) {
  let st;
  try {
    st = fs.statSync(src);
  } catch {
    return;
  }
  if (st.isDirectory()) {
    fs.mkdirSync(dest, { recursive: true });
    let entries = [];
    try {
      entries = fs.readdirSync(src);
    } catch {
      return;
    }
    for (const name of entries) {
      copyPathSafe(path.join(src, name), path.join(dest, name));
    }
    return;
  }
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  try {
    fs.copyFileSync(src, dest);
  } catch (_) {
    // Skip locked/unreadable files — never abort the whole backup.
  }
}

function zipStage(stageDir, destZip) {
  zipDirContents(stageDir, destZip);
}

function backupProfiles({ profileName = null, origin = 'manual' } = {}) {
  const settings = readSettings();
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backups = path.join(STORE, 'backups');
  fs.mkdirSync(backups, { recursive: true });
  const profilesDir = path.join(STORE, 'profiles');
  if (!fs.existsSync(profilesDir)) throw new Error('No profiles to back up');

  const single = profileName ? String(profileName).trim() : '';
  if (single && !fs.existsSync(path.join(profilesDir, single))) {
    throw new Error(`Account '${single}' not found`);
  }

  const destZip = path.join(
    backups,
    single ? `profile-${single}-${stamp}.zip` : `profiles-${stamp}.zip`
  );
  const stage = path.join(STORE, `.backup-stage-${Date.now()}-${process.pid}`);
  cleanBackupStages();
  fs.mkdirSync(path.join(stage, 'profiles'), { recursive: true });

  try {
    // App-wide files belong in full backups only: a one-account export may be given to someone else.
    if (!single) {
      for (const f of ['config.json', 'usage-history.json']) {
        const src = path.join(STORE, f);
        if (fs.existsSync(src)) copyPathSafe(src, path.join(stage, f));
      }
      const { backupCloudPassword, ...safeSettings } = settings;
      fs.writeFileSync(path.join(stage, 'settings.json'), JSON.stringify(safeSettings, null, 2), 'utf8');
    }

    const targets = single
      ? [single]
      : fs.readdirSync(profilesDir).filter((n) => {
          try {
            return fs.statSync(path.join(profilesDir, n)).isDirectory();
          } catch {
            return false;
          }
        });

    for (const name of targets) {
      const src = path.join(profilesDir, name);
      const dst = path.join(stage, 'profiles', name);
      fs.mkdirSync(path.join(dst, 'desktop'), { recursive: true });
      for (const pf of BACKUP_PROFILE_FILES) {
        const p = path.join(src, pf);
        if (fs.existsSync(p)) copyPathSafe(p, path.join(dst, pf));
      }
      const srcDesktop = path.join(src, 'desktop');
      if (!fs.existsSync(srcDesktop)) continue;
      for (const item of BACKUP_DESKTOP_DIRS) {
        const from = path.join(srcDesktop, item);
        if (!fs.existsSync(from)) continue;
        copyPathSafe(from, path.join(dst, 'desktop', item));
      }
    }

    zipStage(stage, destZip);
    // Check the zip right away, so a broken backup is caught now, not at restore time.
    const check = verifyZip(destZip, { minFiles: countFiles(stage) });
    if (!check.ok) {
      try {
        fs.unlinkSync(destZip);
      } catch (_) {}
      throw new Error(`Backup failed its integrity check (${check.error}). Nothing was saved — try again.`);
    }
  } finally {
    try {
      fs.rmSync(stage, { recursive: true, force: true });
    } catch (_) {}
    cleanBackupStages();
  }

  if (!fs.existsSync(destZip)) throw new Error('Backup zip was not created');

  if (!single) {
    pruneBackups(backups, settings.backupKeep);
    updateSettings({ lastBackupAt: new Date().toISOString() });
  }

  rememberBackupOrigin(path.basename(destZip), origin);

  const cloudCopy = syncBackupToCloud(destZip);

  const size = fs.statSync(destZip).size;
  return {
    ok: true,
    path: destZip,
    cloudPath: cloudCopy,
    size,
    sizeMB: Math.round((size / (1024 * 1024)) * 10) / 10,
    profile: single || null,
    lastBackupAt: readSettings().lastBackupAt,
    verified: true,
    cloudEncrypted: !!(cloudCopy && cloudCopy.endsWith(packCrypt.EXT)),
    note: 'Lean backup (login/meta). Caches and session trees excluded.'
  };
}

function countFiles(dir) {
  let n = 0;
  const walk = (d) => {
    for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, ent.name);
      if (ent.isDirectory()) walk(full);
      else if (ent.isFile()) n += 1;
    }
  };
  try {
    walk(dir);
  } catch (_) {}
  return n;
}

/**
 * Copy a backup into the cloud folder. With a cloud password set, the copy
 * that leaves this PC is encrypted (.cspack); the local zip stays as is.
 */
function syncBackupToCloud(zipPath) {
  const settings = readSettings();
  const dir = String(settings.backupCloudDir || '').trim();
  if (!dir) return null;
  try {
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const pw = String(settings.backupCloudPassword || '');
    if (pw.length >= 6 && !packCrypt.isEncryptedFile(zipPath)) {
      const dest = path.join(dir, path.basename(zipPath).replace(/\.zip$/i, packCrypt.EXT));
      packCrypt.encryptFile(zipPath, dest, pw);
      return dest;
    }
    const dest = path.join(dir, path.basename(zipPath));
    fs.copyFileSync(zipPath, dest);
    return dest;
  } catch (err) {
    return null;
  }
}

function createSharePack(profileName, { password = '' } = {}) {
  const name = String(profileName || '').trim();
  if (!name) throw new Error('Account name required');
  const profilesDir = path.join(STORE, 'profiles');
  const src = path.join(profilesDir, name);
  if (!fs.existsSync(src)) throw new Error(`Account '${name}' not found`);

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const outDir = path.join(STORE, 'share-packs');
  fs.mkdirSync(outDir, { recursive: true });
  const destZip = path.join(outDir, `Claude-Switcher-Share-${name}-${stamp}.zip`);
  const stage = path.join(STORE, `.backup-stage-share-${Date.now()}-${process.pid}`);
  cleanBackupStages();
  fs.mkdirSync(path.join(stage, 'profiles', name, 'desktop'), { recursive: true });

  try {
    for (const pf of BACKUP_PROFILE_FILES) {
      const p = path.join(src, pf);
      if (fs.existsSync(p)) copyPathSafe(p, path.join(stage, 'profiles', name, pf));
    }
    const srcDesktop = path.join(src, 'desktop');
    if (fs.existsSync(srcDesktop)) {
      for (const item of BACKUP_DESKTOP_DIRS) {
        const from = path.join(srcDesktop, item);
        if (!fs.existsSync(from)) continue;
        copyPathSafe(from, path.join(stage, 'profiles', name, 'desktop', item));
      }
    }

    const readme = `# Claude Switcher — share pack

Profile: **${name}**
Created: ${new Date().toISOString()}

## What's inside
Lean login/meta for this profile only (caches excluded). Compatible with Claude Switcher **Import zip / Restore**.

## Move to another PC
1. Install Claude Switcher on the other PC (GitHub Releases).
2. Create an empty profile with the **same name** (“${name}”), or any name if you restore a single-profile zip into it.
3. Open **Backups → Import zip…**, select this file, then **Restore**.
   - Or: ⋯ on the target profile → **Restore this profile…** after importing.
4. Stop Claude Desktop first if it is running, then switch to the restored profile.

## Safety
- Do not unzip manually into Claude’s AppData unless you know what you are doing.
- Prefer Claude Switcher’s Restore flow (it creates a safety backup first).
`;
    fs.writeFileSync(path.join(stage, 'README-SHARE.md'), readme, 'utf8');
    zipStage(stage, destZip);
  } finally {
    try {
      fs.rmSync(stage, { recursive: true, force: true });
    } catch (_) {}
    cleanBackupStages();
  }

  if (!fs.existsSync(destZip)) throw new Error('Share pack was not created');

  // Optional password: replace the plain zip with an encrypted .cspack.
  let outPath = destZip;
  if (password) {
    outPath = destZip.replace(/\.zip$/i, packCrypt.EXT);
    try {
      packCrypt.encryptFile(destZip, outPath, password);
    } finally {
      try {
        fs.unlinkSync(destZip);
      } catch (_) {}
    }
  }

  const cloudCopy = syncBackupToCloud(outPath);
  const size = fs.statSync(outPath).size;
  return {
    ok: true,
    path: outPath,
    encrypted: !!password,
    cloudPath: cloudCopy,
    size,
    sizeMB: Math.round((size / (1024 * 1024)) * 10) / 10,
    profile: name
  };
}

function dirStats(dir) {
  let files = 0;
  let bytes = 0;
  const walk = (d) => {
    let entries = [];
    try {
      entries = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      const full = path.join(d, ent.name);
      if (ent.isDirectory()) walk(full);
      else {
        files += 1;
        try {
          bytes += fs.statSync(full).size;
        } catch (_) {}
      }
    }
  };
  walk(dir);
  return { files, bytes };
}

const LOGIN_MARKERS = ['Local State', 'Cookies', 'Network', 'Local Storage', 'config.json'];

/** Read-only look inside a backup: profiles, sizes, and a basic integrity check. */
function previewBackup(fileName) {
  const zipPath = resolveBackupZip(fileName);
  const zipSize = fs.statSync(zipPath).size;
  let stage = null;
  try {
    try {
      stage = unzipToStage(zipPath);
    } catch (err) {
      return {
        ok: true,
        file: path.basename(zipPath),
        valid: false,
        problems: [`Zip could not be opened: ${err.message}`],
        profiles: []
      };
    }
    let profilesRoot;
    try {
      profilesRoot = findProfilesRoot(stage);
    } catch (err) {
      return {
        ok: true,
        file: path.basename(zipPath),
        valid: false,
        problems: [err.message],
        profiles: []
      };
    }

    const problems = [];
    const profiles = listStageProfiles(profilesRoot).map((name) => {
      const src = path.join(profilesRoot, name);
      const desktop = path.join(src, 'desktop');
      let meta = {};
      try {
        meta = readJsonFile(path.join(src, 'meta.json'));
      } catch (_) {}
      const markers = LOGIN_MARKERS.filter((m) => fs.existsSync(path.join(desktop, m)));
      const stats = dirStats(src);
      const issues = [];
      if (!fs.existsSync(desktop)) issues.push('no desktop/ data');
      else if (!markers.includes('Local State') && !markers.includes('Cookies')) {
        issues.push('no login data (Local State / Cookies missing)');
      }
      issues.forEach((i) => problems.push(`${name}: ${i}`));

      const currentDir = path.join(STORE, 'profiles', name);
      const curMeta = fs.existsSync(currentDir) ? readMeta(name) : null;
      const current = curMeta
        ? { exists: true, email: curMeta.email || null, updatedAt: curMeta.updatedAt || null }
        : { exists: false };
      return {
        name,
        email: meta.email || null,
        label: meta.label || null,
        files: stats.files,
        bytes: stats.bytes,
        hasCodeCreds: fs.existsSync(path.join(src, 'code-credentials.json')),
        loginMarkers: markers,
        issues,
        current
      };
    });
    if (!profiles.length) problems.push('Backup contains no profiles');

    return {
      ok: true,
      file: path.basename(zipPath),
      zipBytes: zipSize,
      valid: problems.length === 0,
      problems,
      profiles
    };
  } finally {
    if (stage) {
      activeStages.delete(stage);
      try {
        fs.rmSync(stage, { recursive: true, force: true });
      } catch (_) {}
    }
    cleanBackupStages();
  }
}

function parseBackupName(fileName) {
  const base = String(fileName || '');
  const profileMatch = /^profile-(.+)-(\d{4}-\d{2}-\d{2}T.+)\.zip$/i.exec(base);
  if (profileMatch) {
    return { kind: 'profile', profile: profileMatch[1], stamp: profileMatch[2] };
  }
  const fullMatch = /^profiles-(\d{4}-\d{2}-\d{2}T.+)\.zip$/i.exec(base);
  if (fullMatch) {
    return { kind: 'full', profile: null, stamp: fullMatch[1] };
  }
  return { kind: 'other', profile: null, stamp: null };
}

const backupOriginsFile = () => path.join(STORE, 'backups', 'origins.json');

/** How each backup was made: { "file.zip": "auto" | "manual" | "safety" }. */
function readBackupOrigins() {
  try {
    const data = JSON.parse(fs.readFileSync(backupOriginsFile(), 'utf8'));
    return data && typeof data === 'object' ? data : {};
  } catch {
    return {};
  }
}

function rememberBackupOrigin(file, origin) {
  try {
    const dir = path.dirname(backupOriginsFile());
    const kept = Object.entries(readBackupOrigins()).filter(([f]) => fs.existsSync(path.join(dir, path.basename(f))));
    fs.writeFileSync(backupOriginsFile(), JSON.stringify({ ...Object.fromEntries(kept), [file]: origin }, null, 2), 'utf8');
  } catch (_) {
    // Only a label in the list; the backup itself is already saved.
  }
}

function listBackups() {
  const backups = path.join(STORE, 'backups');
  if (!fs.existsSync(backups)) return [];
  const origins = readBackupOrigins();
  return fs
    .readdirSync(backups)
    .filter((f) => /\.zip$/i.test(f))
    .map((f) => {
      const full = path.join(backups, f);
      const st = fs.statSync(full);
      const meta = parseBackupName(f);
      return {
        name: f,
        path: full,
        size: st.size,
        sizeMB: Math.round((st.size / (1024 * 1024)) * 10) / 10,
        mtime: st.mtime.toISOString(),
        kind: meta.kind,
        profile: meta.profile,
        stamp: meta.stamp,
        origin: origins[f] || null,
        label:
          meta.kind === 'full'
            ? 'All accounts'
            : meta.kind === 'profile'
              ? `Account · ${meta.profile}`
              : 'Imported zip'
      };
    })
    .sort((a, b) => (a.mtime < b.mtime ? 1 : -1));
}

function backupsDir() {
  const dir = path.join(STORE, 'backups');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function resolveBackupZip(fileName) {
  const base = path.basename(String(fileName || ''));
  if (!base || base !== String(fileName || '').replace(/^.*[\\/]/, '') || !/\.zip$/i.test(base)) {
    throw new Error('Invalid backup file name');
  }
  const full = path.join(backupsDir(), base);
  if (!fs.existsSync(full)) throw new Error('Backup zip not found');
  return full;
}

function unzipToStage(zipPath) {
  const stage = path.join(STORE, `.backup-stage-${Date.now()}-${process.pid}`);
  cleanBackupStages();
  fs.mkdirSync(stage, { recursive: true });
  activeStages.add(stage);
  try {
    unzipTo(zipPath, stage);
  } catch (err) {
    activeStages.delete(stage);
    try {
      fs.rmSync(stage, { recursive: true, force: true });
    } catch (_) {}
    throw err;
  }
  return stage;
}

function findProfilesRoot(stage) {
  const direct = path.join(stage, 'profiles');
  if (fs.existsSync(direct)) return direct;
  // Some zips nest one extra folder
  try {
    const kids = fs.readdirSync(stage);
    for (const k of kids) {
      const nested = path.join(stage, k, 'profiles');
      if (fs.existsSync(nested)) return nested;
    }
  } catch (_) {}
  throw new Error('Backup zip has no profiles/ folder');
}

function listStageProfiles(profilesRoot) {
  return fs.readdirSync(profilesRoot).filter((n) => {
    try {
      return fs.statSync(path.join(profilesRoot, n)).isDirectory();
    } catch {
      return false;
    }
  });
}

function rmProfileDir(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  } catch (err) {
    throw new Error(`Could not replace account folder: ${err.message}`);
  }
}

async function restoreBackup({
  file,
  profiles = null,
  targetProfile = null,
  requireStopped = true
} = {}) {
  const zipPath = resolveBackupZip(file);
  let status = null;
  try {
    const result = await runPs('json');
    if (result.ok) status = result.data;
  } catch (_) {}

  if (requireStopped && status && status.ClaudeRunning) {
    throw new Error('Stop Claude first (⋯ → Stop Claude), then restore.');
  }

  const stage = unzipToStage(zipPath);
  try {
    const profilesRoot = findProfilesRoot(stage);
    let names = listStageProfiles(profilesRoot);
    if (!names.length) throw new Error('Backup contains no profiles');

    // Map source folder name -> destination profile name
    const jobs = [];
    const target = targetProfile ? String(targetProfile).trim() : '';
    if (target) {
      if (names.includes(target)) {
        jobs.push({ srcName: target, destName: target });
      } else if (names.length === 1) {
        jobs.push({ srcName: names[0], destName: target });
      } else if (Array.isArray(profiles) && profiles.length === 1 && names.includes(profiles[0])) {
        jobs.push({ srcName: profiles[0], destName: target });
      } else {
        throw new Error(
          `Zip has [${names.join(', ')}] — pick a matching profile backup, or a single-profile zip to restore into “${target}”.`
        );
      }
    } else if (Array.isArray(profiles) && profiles.length) {
      const want = new Set(profiles.map(String));
      for (const n of names.filter((x) => want.has(x))) {
        jobs.push({ srcName: n, destName: n });
      }
      if (!jobs.length) throw new Error('Requested account(s) not in this backup');
    } else {
      for (const n of names) jobs.push({ srcName: n, destName: n });
    }

    const existing = jobs
      .map((j) => j.destName)
      .filter((n) => fs.existsSync(path.join(STORE, 'profiles', n)));
    let safety = null;
    if (existing.length === 1) {
      safety = backupProfiles({ profileName: existing[0], origin: 'safety' });
    } else if (existing.length > 1) {
      safety = backupProfiles({ origin: 'safety' });
    }

    const restored = [];
    for (const job of jobs) {
      // An older backup must not take a lock off, here or by restoring it into another account.
      const keepLock = !!(readMeta(job.destName).locked || readMeta(job.srcName).locked);
      const src = path.join(profilesRoot, job.srcName);
      const dest = path.join(STORE, 'profiles', job.destName);
      if (!fs.existsSync(src)) {
        throw new Error(`Backup contents for '${job.srcName}' went missing — nothing was replaced.`);
      }
      fs.mkdirSync(path.join(STORE, 'profiles'), { recursive: true });
      if (fs.existsSync(dest)) rmProfileDir(dest);
      fs.mkdirSync(dest, { recursive: true });
      copyPathSafe(src, dest);
      // Keep destination identity if restoring under a different folder name
      if (job.srcName !== job.destName) {
        try {
          const metaPath = path.join(dest, 'meta.json');
          if (fs.existsSync(metaPath)) {
            const meta = readJsonFile(metaPath);
            meta.name = job.destName;
            meta.displayName = job.destName;
            fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2));
          }
        } catch (_) {}
      }
      if (keepLock) writeMeta(job.destName, { locked: true });
      restored.push(job.destName);
      usageCache.delete(job.destName);
    }

    return {
      ok: true,
      restored,
      safetyBackup: safety ? safety.path : null,
      note: 'Restored the account folders only. Switch to an account to use its restored sign-in.'
    };
  } finally {
    activeStages.delete(stage);
    try {
      fs.rmSync(stage, { recursive: true, force: true });
    } catch (_) {}
    cleanBackupStages();
  }
}

function importBackupZip(sourcePath, { restore = false, profileName = null, password = '' } = {}) {
  const src = path.resolve(String(sourcePath || ''));
  if (!src || !/\.(zip|cspack)$/i.test(src)) throw new Error('Choose a .zip or .cspack backup file');
  if (!fs.existsSync(src)) throw new Error('Zip file not found');

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const baseName = profileName
    ? `profile-${String(profileName).trim()}-${stamp}.zip`
    : `imported-${stamp}.zip`;
  const dest = path.join(backupsDir(), baseName);
  if (packCrypt.isEncryptedFile(src)) {
    try {
      packCrypt.decryptFile(src, dest, password);
    } catch (err) {
      try {
        if (fs.existsSync(dest)) fs.unlinkSync(dest);
      } catch (_) {}
      throw err;
    }
  } else {
    fs.copyFileSync(src, dest);
  }

  const item = listBackups().find((b) => b.name === baseName) || {
    name: baseName,
    path: dest
  };

  return { ok: true, item, restore };
}

/** Export every account + settings into one password-protected file. */
function moveExport({ password, destPath = '' } = {}) {
  if (!password || String(password).length < 6) throw new Error('Choose a password of at least 6 characters.');
  const full = backupProfiles({});
  const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
  let dest = String(destPath || '').trim();
  if (!dest) {
    const outDir = path.join(STORE, 'share-packs');
    fs.mkdirSync(outDir, { recursive: true });
    dest = path.join(outDir, `Claude-Switcher-Move-${stamp}${packCrypt.EXT}`);
  }
  if (!dest.toLowerCase().endsWith(packCrypt.EXT)) dest += packCrypt.EXT;
  packCrypt.encryptFile(full.path, dest, password);
  const size = fs.statSync(dest).size;
  return {
    ok: true,
    path: dest,
    size,
    sizeMB: Math.round((size / (1024 * 1024)) * 10) / 10,
    note: 'Copy this file to the new computer, install Claude Switcher there, then use Backups → Move to another PC → Import.'
  };
}

// Settings that describe this computer, not the user: never copied across.
const MACHINE_SETTINGS = [
  'startWithWindows',
  'startMinimizedToTray',
  'backupCloudDir',
  'backupCloudPassword',
  'lastBackupAt',
  'lastScheduleKey',
  'updateManifestUrl',
  'telemetryInstallId',
  'telemetryLastSent',
  'version'
];

/** Import a move file: create missing accounts, restore all of them, merge settings. */
async function moveImport({ sourcePath, password = '' } = {}) {
  const imported = importBackupZip(sourcePath, { password });
  const zipPath = resolveBackupZip(imported.item.name);
  const stage = unzipToStage(zipPath);
  let names = [];
  let incomingSettings = null;
  let incomingHistory = null;
  try {
    names = listStageProfiles(findProfilesRoot(stage));
    try {
      incomingSettings = readJsonFile(path.join(stage, 'settings.json'));
    } catch (_) {}
    try {
      incomingHistory = fs.readFileSync(path.join(stage, 'usage-history.json'));
    } catch (_) {}
  } finally {
    activeStages.delete(stage);
    try {
      fs.rmSync(stage, { recursive: true, force: true });
    } catch (_) {}
  }
  if (!names.length) throw new Error('This file contains no accounts.');

  const st = await runPs('json');
  if (st.ok && st.data && st.data.ClaudeRunning) throw new Error('Quit Claude Desktop first, then import.');
  if (!st.ok) throw new Error(st.error);
  const existing = new Set(((st.data && st.data.Profiles) || []).map((p) => p.Name));
  let current = (st.data && st.data.ActiveProfile) || '';
  if (!st.data || !st.data.Managed) {
    // First run here: keep this computer's own login under a name the file does not use,
    // otherwise it would take one of the incoming names and be replaced.
    const taken = new Set([...names, ...existing].map((n) => n.toLowerCase()));
    let own = 'This-PC';
    for (let i = 2; taken.has(own.toLowerCase()); i += 1) own = `This-PC-${i}`;
    const r = await runPs('adopt', ['-Name', own, '-Force']);
    if (!r.ok) throw new Error(`Could not keep this computer's current login: ${r.error}`);
    current = (r.data && r.data.Profile) || own;
  }
  const created = [];
  try {
    for (const n of names) {
      if (existing.has(n)) continue;
      const r = await runPs('add', ['-Name', n, '-Source', 'fresh', '-NoLaunch', '-Force']);
      if (!r.ok) throw new Error(`Could not create “${n}”: ${r.error}`);
      created.push(n);
    }
  } finally {
    // Creating an account makes it the active one; go back to the one in use.
    if (created.length && current) {
      const back = await runPs('switch', ['-Name', current, '-NoLaunch', '-Force']);
      if (!back.ok) console.error('move import: could not switch back:', back.error);
    }
  }
  const restored = await restoreBackup({ file: imported.item.name, requireStopped: true });

  let settingsMerged = false;
  if (incomingSettings && typeof incomingSettings === 'object') {
    const patch = { ...incomingSettings };
    for (const k of MACHINE_SETTINGS) delete patch[k];
    patch.wizardCompleted = true;
    updateSettings(patch);
    settingsMerged = true;
  }
  const historyPath = path.join(STORE, 'usage-history.json');
  if (incomingHistory && !fs.existsSync(historyPath)) {
    try {
      fs.writeFileSync(historyPath, incomingHistory);
    } catch (_) {}
  }
  usageCache.clear();
  return {
    ok: true,
    accounts: names,
    created,
    restored: restored.restored,
    safetyBackup: restored.safetyBackup,
    settingsMerged,
    note: `Imported ${names.length} account${names.length === 1 ? '' : 's'}${settingsMerged ? ' and your settings' : ''}. Switch to an account to start using it.`
  };
}

function telemetryConfig() {
  try {
    return readJsonFile(path.join(ROOT, 'telemetry-config.json'));
  } catch {
    return null;
  }
}

/** Send in-app feedback to the same inbox as the website's contact form. */
async function sendFeedback({ kind = 'bug', message = '', email = '', name = '', info = '' } = {}) {
  const msg = String(message || '').trim();
  if (msg.length < 10) throw new Error('Please write a little more (at least 10 characters).');
  if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(email))) throw new Error('That email doesn’t look right.');
  const cfg = telemetryConfig();
  if (!cfg || !cfg.supabaseUrl || !cfg.anonKey) throw new Error('Feedback is not set up in this build.');
  const kinds = ['bug', 'feature', 'question', 'other'];
  const os = require('os');
  const body = {
    p_kind: kinds.includes(kind) ? kind : 'other',
    p_name: String(name || '').slice(0, 80),
    p_email: String(email || '').slice(0, 120),
    p_message: (msg + (info ? `\n\n---\n${String(info).slice(0, 1500)}` : '')).slice(0, 4000),
    p_app_version: APP_VERSION,
    p_os: `${process.platform === 'darwin' ? 'macOS' : process.platform === 'win32' ? 'Windows' : os.type()} ${os.release()} ${process.arch}`,
    p_page: 'app',
    p_website: ''
  };
  const res = await fetch(`${String(cfg.supabaseUrl).replace(/\/$/, '')}/rest/v1/rpc/cs_contact`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', apikey: cfg.anonKey, Authorization: `Bearer ${cfg.anonKey}` },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15000)
  });
  const out = await res.json().catch(() => null);
  if (!res.ok || !out || out.error) {
    const err = (out && (out.error || out.message)) || `error ${res.status}`;
    if (/too many/i.test(err)) throw new Error('You have sent several messages already. Please try again in an hour.');
    throw new Error(`Couldn't send: ${err}`);
  }
  return { ok: true };
}

/** Sessions list (both platforms): every Claude Code conversation, with the account that made it. */
async function listSessions() {
  const st = await runPs('json');
  const data = (st.ok && st.data) || {};
  const names = (data.Profiles || []).map((p) => p.Name);
  const display = new Map((data.Profiles || []).map((p) => [p.Name, p.DisplayName || p.Name]));
  const active = (data.Profiles || []).find((p) => p.Active);
  const out = [];
  for (const t of sessionsLib.listTranscripts(STORE, names, { limit: 120 })) {
    const head = readSessionHeadCached(t);
    const d = new Date(t.mtime);
    out.push({
      Id: `${t.id}.jsonl`,
      SessionId: t.id,
      Title: head.title || (head.firstPrompt ? head.firstPrompt.slice(0, 90) : t.id),
      Path: head.cwd || t.projectKey,
      Source: 'Code',
      Account: t.profile ? display.get(t.profile) || t.profile : 'Default (~/.claude)',
      Owner: t.profile,
      Instance: active ? active.DisplayName || active.Name : '—',
      At: d.toISOString(),
      Date: `${d.getMonth() + 1}/${d.getDate()}/${d.getFullYear()}`,
      Compacted: !!head.title && /compact/i.test(head.title),
      FullPath: t.file,
      Resumable: sessionsLib.SESSION_ID.test(t.id)
    });
  }
  return out;
}

let searchRun = 0;
/** A newer search replaces the one still running. */
function searchSessions(names, q) {
  searchRun += 1;
  const run = searchRun;
  return sessionsLib.searchTranscripts(STORE, names, q, { isCancelled: () => run !== searchRun });
}

const sessionHeadCache = new Map(); // file -> { mtime, head }
function readSessionHeadCached(t) {
  const hit = sessionHeadCache.get(t.file);
  if (hit && hit.mtime === t.mtime) return hit.head;
  const head = sessionsLib.readHeader(t.file);
  sessionHeadCache.set(t.file, { mtime: t.mtime, head });
  return head;
}

/** Resume a Claude Code conversation, in its own account or another one. */
/** Copy conversations into an account's Claude Code folder, wherever they are stored now. */
async function transferSessions(target, ids) {
  const st = await runPs('json');
  if (!st.ok) throw new Error(st.error);
  const names = ((st.data && st.data.Profiles) || []).map((p) => p.Name);
  if (!names.includes(target)) throw new Error(`No account named “${target}”.`);
  let transferred = 0;
  let already = 0;
  let missing = 0;
  for (const raw of ids) {
    const sess = sessionsLib.findSession(STORE, names, String(raw).replace(/\.jsonl$/i, ''));
    if (!sess) {
      missing += 1;
      continue;
    }
    const destDir = path.join(profilePaths(target).dir, 'claude-code', 'projects', sess.projectKey);
    const dest = path.join(destDir, `${sess.id}.jsonl`);
    if (path.resolve(dest) === path.resolve(sess.file) || (fs.existsSync(dest) && fs.statSync(dest).mtimeMs >= sess.mtime)) {
      already += 1;
      continue;
    }
    fs.mkdirSync(destDir, { recursive: true });
    fs.copyFileSync(sess.file, dest);
    transferred += 1;
  }
  const parts = [`Copied ${transferred} conversation${transferred === 1 ? '' : 's'} to ${target}`];
  if (already) parts.push(`${already} already there`);
  if (missing) parts.push(`${missing} not found`);
  return { ok: true, target, transferred, already, missing, note: parts.join(', ') + '.' };
}

async function resumeSession({ id, profile = '' } = {}) {
  const st = await runPs('json');
  const data = (st.ok && st.data) || {};
  const names = (data.Profiles || []).map((p) => p.Name);
  const sess = sessionsLib.findSession(STORE, names, id);
  if (!sess) throw new Error('Session not found.');
  let target = String(profile || '') || sess.profile || '';
  if (!target) {
    const active = (data.Profiles || []).find((p) => p.Active);
    if (!active) throw new Error('Pick an account to resume this conversation in.');
    target = active.Name;
  }
  if (!names.includes(target)) throw new Error(`No account named “${target}”.`);
  await requireUnlock(target, 'Open Claude Code for');
  let copied = false;
  if (target !== sess.profile) {
    // Claude Code only finds conversations inside its own config folder.
    const destDir = path.join(profilePaths(target).dir, 'claude-code', 'projects', sess.projectKey);
    const dest = path.join(destDir, `${sess.id}.jsonl`);
    fs.mkdirSync(destDir, { recursive: true });
    if (!fs.existsSync(dest) || fs.statSync(dest).mtimeMs < sess.mtime) {
      fs.copyFileSync(sess.file, dest);
      copied = true;
    }
  }
  // Claude Code looks conversations up by folder, so it cannot resume without it.
  if (sess.cwd && !fs.existsSync(sess.cwd)) {
    throw new Error(`This conversation's folder no longer exists: ${sess.cwd}`);
  }
  const cwd = sess.cwd || null;
  const launched = launchClaudeCode(target, { cwd, args: ['--resume', sess.id] });
  return { ...launched, sessionId: sess.id, copied, from: sess.profile };
}

function deleteBackup(fileName) {
  const full = resolveBackupZip(fileName);
  fs.unlinkSync(full);
  return { ok: true, deleted: path.basename(full) };
}

/** "KEY=value" per line; blank lines and # comments ignored. */
function parseEnvLines(text) {
  const vars = [];
  const invalid = [];
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const m = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line);
    if (!m) {
      invalid.push(line);
      continue;
    }
    vars.push({ name: m[1], value: m[2] });
  }
  return { vars, invalid };
}

function expandHome(p) {
  const s = String(p || '').trim();
  if (s === '~' || s.startsWith('~/') || s.startsWith('~\\')) {
    return path.join(require('os').homedir(), s.slice(1));
  }
  return s;
}

function normPathForMatch(p) {
  let s = path.resolve(expandHome(p)).replace(/\\/g, '/').replace(/\/+$/, '');
  if (process.platform === 'win32' || process.platform === 'darwin') s = s.toLowerCase();
  return s;
}

/**
 * Most specific rule whose pattern matches the folder.
 * "C:\clients" matches that folder and everything inside it; "*" is a wildcard.
 */
/** "github.com/acme/app" from the folder's git origin (walks up to the repo root). */
function gitRemoteFor(folder) {
  let dir = path.resolve(expandHome(folder));
  for (let i = 0; i < 40; i += 1) {
    const dotGit = path.join(dir, '.git');
    try {
      let gitDir = null;
      const st = fs.statSync(dotGit);
      if (st.isDirectory()) gitDir = dotGit;
      else if (st.isFile()) {
        const m = /gitdir:\s*(.+)/.exec(fs.readFileSync(dotGit, 'utf8'));
        if (m) gitDir = path.resolve(dir, m[1].trim());
        // Worktrees point at .git/worktrees/<name>; the config lives two levels up.
        if (gitDir && /[\\/]worktrees[\\/][^\\/]+$/.test(gitDir)) gitDir = path.resolve(gitDir, '..', '..');
      }
      if (gitDir) {
        const cfg = fs.readFileSync(path.join(gitDir, 'config'), 'utf8');
        const sec = /\[remote "origin"\]([^[]*)/.exec(cfg) || /\[remote "[^"]+"\]([^[]*)/.exec(cfg);
        const url = sec && /url\s*=\s*(.+)/.exec(sec[1]);
        return url ? normalizeGitUrl(url[1].trim()) : null;
      }
    } catch (_) {}
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

function normalizeGitUrl(url) {
  let u = String(url || '').trim();
  u = u.replace(/^[a-z+]+:\/\//i, '').replace(/^[^@/]+@/, '');
  u = u.replace(/^([^/:]+):(?!\d+\/)/, '$1/'); // git@github.com:org/repo
  u = u.replace(/:\d+\//, '/').replace(/\.git$/i, '').replace(/\/+$/, '');
  return u.toLowerCase();
}

function globToRegex(glob) {
  return new RegExp(
    `^${String(glob).split('*').map((x) => x.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}(/.*)?$`,
    'i'
  );
}

/**
 * Most specific rule whose pattern matches the folder.
 * "C:\clients" matches that folder and everything inside it; "*" is a wildcard.
 * "git:github.com/acme/*" matches by the folder's git origin and wins over path rules.
 */
function matchProjectRule(folder, rules) {
  const target = normPathForMatch(folder);
  let best = null;
  let remote;
  for (const rule of Array.isArray(rules) ? rules : []) {
    if (!rule || !rule.pattern || !rule.profile) continue;
    const pattern = String(rule.pattern).trim();
    if (/^git:/i.test(pattern)) {
      if (remote === undefined) remote = gitRemoteFor(folder);
      if (!remote) continue;
      const glob = normalizeGitUrl(pattern.slice(4));
      if (!globToRegex(glob).test(remote)) continue;
      const score = 100000 + glob.replace(/\*/g, '').length;
      if (!best || score > best.score) best = { ...rule, score, remote };
      continue;
    }
    const hasStar = pattern.includes('*');
    const base = normPathForMatch(hasStar ? pattern.replace(/\*/g, '__STAR__') : pattern).replace(
      /__star__/gi,
      '*'
    );
    const rx = new RegExp(
      `^${base.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^]*')}(/.*)?$`
    );
    if (!rx.test(target)) continue;
    const score = base.replace(/\*/g, '').length;
    if (!best || score > best.score) best = { ...rule, score };
  }
  return best ? { pattern: best.pattern, profile: best.profile, remote: best.remote || null } : null;
}

/** Only these extra Claude Code arguments are ever passed through. */
function safeCodeArgs(args) {
  const out = [];
  const list = Array.isArray(args) ? args.map(String) : [];
  for (let i = 0; i < list.length; i += 1) {
    if (list[i] === '--resume' && sessionsLib.SESSION_ID.test(list[i + 1] || '')) {
      out.push('--resume', list[i + 1]);
      i += 1;
    } else if (list[i] === '--continue') {
      out.push('--continue');
    }
  }
  return out;
}

/** Copy the shared ~/.claude setup into this account's Claude Code folder (if enabled). */
function syncCodeSetupFor(profileName, configDir) {
  const settings = readSettings();
  if (readMeta(profileName).codeShareOff) return [];
  try {
    return codeSetup.syncSharedSetup(configDir, settings.codeShare);
  } catch (err) {
    console.warn(`Shared Claude Code setup sync failed: ${err.message}`);
    return [];
  }
}

function launchClaudeCode(profileName, { cwd: cwdOverride = null, args = [] } = {}) {
  const paths = profilePaths(profileName);
  if (!fs.existsSync(paths.dir)) throw new Error(`Account '${profileName}' not found`);
  const configDir = path.join(paths.dir, 'claude-code');
  fs.mkdirSync(configDir, { recursive: true });
  const synced = syncCodeSetupFor(profileName, configDir);
  const extra = safeCodeArgs(args);

  // Seed credentials if we have a saved copy
  if (fs.existsSync(paths.codeCredsPath)) {
    fs.copyFileSync(paths.codeCredsPath, path.join(configDir, '.credentials.json'));
  }

  const meta = readMeta(profileName);
  const cli = meta.cli && typeof meta.cli === 'object' ? meta.cli : {};
  const cwdRaw = cwdOverride || cli.cwd || '';
  const cwd = cwdRaw && fs.existsSync(expandHome(cwdRaw)) ? path.resolve(expandHome(cwdRaw)) : '';
  const model = /^[\w.\-[\]:]+$/.test(String(cli.model || '')) ? String(cli.model) : '';
  const { vars } = parseEnvLines(cli.env);
  const opts = { cwd, model, vars, extra };

  if (process.platform !== 'win32') {
    return { ...launchClaudeCodeUnix(profileName, configDir, opts), synced, args: extra };
  }

  const claudeCmd =
    [path.join(process.env.USERPROFILE || '', '.local', 'bin', 'claude.exe'), 'claude'].find(
      (c) => (c === 'claude' ? true : fs.existsSync(c))
    ) || 'claude';

  const q = (v) => `'${String(v).replace(/'/g, "''")}'`;
  const envLines = vars.map((v) => `$env:${v.name} = ${q(v.value)}`).join('\n');
  const location = cwd ? `Set-Location -LiteralPath ${q(cwd)}` : 'Set-Location $env:USERPROFILE';
  const modelArgs = (model ? ` --model ${q(model)}` : '') + extra.map((a) => ` ${q(a)}`).join('');

  // Open a new PowerShell window with CLAUDE_CONFIG_DIR set
  const ps = `
$env:CLAUDE_CONFIG_DIR = ${q(configDir)}
${envLines}
${location}
Write-Host ${q(`Claude Switcher → profile ${profileName}`)} -ForegroundColor Cyan
Write-Host "CLAUDE_CONFIG_DIR=$env:CLAUDE_CONFIG_DIR"
& ${q(claudeCmd)}${modelArgs}
`;
  spawnPowerShell(
    ['-NoExit', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', ps],
    { windowsHide: false, detached: true, stdio: 'ignore' }
  ).unref();

  return { ok: true, configDir, cwd: cwd || null, model: model || null, profile: profileName, synced, args: extra };
}

function shQuote(v) {
  return `'${String(v).replace(/'/g, `'\\''`)}'`;
}

/**
 * macOS / Linux: write a small .command script and open it in Terminal.
 * Using `open` on a .command file needs no Automation (AppleScript) permission.
 */
function launchClaudeCodeUnix(profileName, configDir, opts = {}) {
  const { cwd = '', model = '', vars = [], extra = [] } = opts;
  const home = require('os').homedir();
  const candidates = [
    path.join(home, '.local', 'bin', 'claude'),
    path.join(home, '.claude', 'local', 'claude'),
    '/opt/homebrew/bin/claude',
    '/usr/local/bin/claude'
  ];
  const claudeCmd = candidates.find((c) => fs.existsSync(c)) || 'claude';
  const runtime = path.join(STORE, 'runtime');
  fs.mkdirSync(runtime, { recursive: true });
  const safe = String(profileName).replace(/[^a-zA-Z0-9_-]/g, '_') || 'profile';
  const script = path.join(runtime, `claude-code-${safe}.command`);
  const body = `#!/bin/zsh -l
export CLAUDE_CONFIG_DIR=${shQuote(configDir)}
export PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
${vars.map((v) => `export ${v.name}=${shQuote(v.value)}`).join('\n')}
cd ${cwd ? shQuote(cwd) : '"$HOME"'}
clear
printf '\\033[36mClaude Switcher → profile %s\\033[0m\\n' ${shQuote(profileName)}
echo "CLAUDE_CONFIG_DIR=$CLAUDE_CONFIG_DIR"
if [ -x ${shQuote(claudeCmd)} ] || command -v ${shQuote(claudeCmd)} >/dev/null 2>&1; then
  exec ${shQuote(claudeCmd)}${model ? ` --model ${shQuote(model)}` : ''}${extra.map((a) => ` ${shQuote(a)}`).join('')}
else
  echo "Claude Code CLI not found. Install it: https://docs.claude.com/en/docs/claude-code"
  exec "$SHELL" -l
fi
`;
  fs.writeFileSync(script, body, { encoding: 'utf8', mode: 0o755 });
  try {
    fs.chmodSync(script, 0o755);
  } catch (_) {}

  if (process.platform === 'darwin') {
    spawn('open', ['-a', 'Terminal', script], { detached: true, stdio: 'ignore' }).unref();
  } else {
    const term = ['x-terminal-emulator', 'gnome-terminal', 'konsole', 'xterm'][0];
    spawn(term, ['-e', script], { detached: true, stdio: 'ignore' }).unref();
  }
  return { ok: true, configDir, script, cwd: cwd || null, model: model || null, profile: profileName };
}

/** Facts shown in the About window. */
function aboutInfo() {
  const os = require('os');
  let osName = os.type();
  if (process.platform === 'win32') {
    const build = Number(String(os.release()).split('.')[2] || 0);
    osName = build >= 22000 ? 'Windows 11' : 'Windows 10';
  } else if (process.platform === 'darwin') {
    const major = Number(String(os.release()).split('.')[0] || 0); // Darwin 20 = macOS 11
    osName = major >= 20 ? `macOS ${major - 9}` : 'macOS';
  }
  return {
    platform: process.platform,
    arch: process.arch,
    osName,
    electron: process.versions.electron || null,
    node: process.versions.node,
    dataDir: STORE,
    lastBackupAt: readSettings().lastBackupAt || null
  };
}

async function handleApi(req, res, pathname) {
  try {
    if (!isTrustedRequest(req)) {
      return sendJson(res, 403, { error: 'Only the Claude Switcher app can use this' });
    }
    if (req.method === 'GET' && pathname === '/api/status') {
      const force = new URL(req.url, `http://${HOST}`).searchParams.get('force') === '1';
      const result = await runPs('json');
      if (!result.ok) return sendJson(res, 500, { error: result.error });
      const enriched = await enrichStatus(result.data, { forceUsage: force });
      return sendJson(res, 200, enriched);
    }

    if (req.method === 'GET' && pathname === '/api/sessions') {
      return sendJson(res, 200, { sessions: await listSessions() });
    }

    if (req.method === 'GET' && pathname === '/api/session-search') {
      const q = new URL(req.url, `http://${HOST}`).searchParams.get('q') || '';
      const st = await runPs('json');
      const names = ((st.ok && st.data && st.data.Profiles) || []).map((p) => p.Name);
      return sendJson(res, 200, { query: q, results: await searchSessions(names, q) });
    }

    if (req.method === 'GET' && pathname === '/api/code-setup') {
      return sendJson(res, 200, { source: codeSetup.describeSource(), share: codeSetup.normalizeShare(readSettings().codeShare) });
    }

    if (req.method === 'GET' && pathname === '/api/settings') {
      return sendJson(res, 200, readSettings());
    }

    if (req.method === 'GET' && pathname === '/api/version') {
      return sendJson(res, 200, {
        version: APP_VERSION,
        name: 'Claude Switcher',
        updateHint: 'Use Check update in the footer — feeds from GitHub Releases automatically.',
        ...aboutInfo()
      });
    }

    if (req.method === 'GET' && pathname === '/api/backups') {
      return sendJson(res, 200, {
        lastBackupAt: readSettings().lastBackupAt,
        dir: backupsDir(),
        items: listBackups()
      });
    }

    if (req.method === 'GET' && pathname === '/api/usage-report') {
      const week = new URL(req.url, `http://${HOST}`).searchParams.get('week') || '';
      return sendJson(res, 200, getWeeklyReportFor(week));
    }

    if (req.method === 'GET' && pathname === '/api/health') {
      const result = await runPs('json');
      if (!result.ok) return sendJson(res, 500, { error: result.error });
      const enriched = await enrichStatus(result.data, { forceUsage: false });
      return sendJson(res, 200, enriched.HealthSummary || { ok: true, issueCount: 0, issues: [] });
    }

    if (req.method !== 'POST') {
      return sendJson(res, 405, { error: 'Method not allowed' });
    }

    const body = await readBody(req);

    // New names (create / adopt / rename to) are cleaned up by the engine instead.
    if (body && pathname !== '/api/create' && pathname !== '/api/adopt') {
      const named = [body.name, body.profile, body.profileName, body.targetProfile];
      if (!named.every(isSafeName)) return sendJson(res, 400, { error: 'Invalid account name' });
    }

    if (pathname === '/api/settings') {
      if (body && typeof body.scheduleText === 'string') {
        const { invalid } = parseSchedule(body.scheduleText);
        if (invalid.length) return sendJson(res, 400, { error: `Schedule: can't read “${invalid[0]}”` });
      }
      if (body && typeof body.backupCloudPassword === 'string' && body.backupCloudPassword && body.backupCloudPassword.length < 6) {
        return sendJson(res, 400, { error: 'The cloud backup password needs at least 6 characters' });
      }
      if (body && body.codeShare) body.codeShare = codeSetup.normalizeShare(body.codeShare);
      const next = updateSettings(body || {});
      return sendJson(res, 200, next);
    }

    if (pathname === '/api/switch') {
      await requireUnlock(String(body.name || ''), 'Switch to', { auto: !!body.auto });
      const result = await runPs('switch', ['-Name', String(body.name || ''), '-Force']);
      usageCache.delete(String(body.name || ''));
      return sendJson(res, result.ok ? 200 : 400, result.ok ? result.data : { error: result.error });
    }

    if (pathname === '/api/stop') {
      const result = await runPs('stop');
      return sendJson(res, result.ok ? 200 : 400, result.ok ? result.data : { error: result.error });
    }

    if (pathname === '/api/open') {
      const result = await runPs('open');
      return sendJson(res, result.ok ? 200 : 400, result.ok ? result.data : { error: result.error });
    }

    if (pathname === '/api/create') {
      // Same clean-up as the engine, so a zip is restored into the folder it creates.
      const name = String(body.name || '')
        .trim()
        .replace(/[^a-zA-Z0-9_-]/g, '_')
        .replace(/^_+|_+$/g, '');
      if (!name) return sendJson(res, 400, { error: 'Choose a name with at least one letter or number.' });
      const fromZip = body.fromZip ? String(body.fromZip).trim() : '';
      const source =
        fromZip || body.source === 'zip' ? 'fresh' : body.source === 'import' ? 'import' : 'fresh';
      const args = ['-Name', name, '-Source', source];
      if (body.color) args.push('-Color', String(body.color));
      if (body.includeCode && !fromZip) args.push('-IncludeCode');
      // Creating from a zip: build empty shell first, then restore login data into it.
      if (fromZip || body.noLaunch) args.push('-NoLaunch');
      args.push('-Force');

      // Import (and decrypt) the zip before creating anything, so a missing or
      // wrong password never leaves an empty profile behind.
      let imported = null;
      if (fromZip) {
        try {
          imported = importBackupZip(fromZip, {
            restore: true,
            profileName: name,
            password: body.password || ''
          });
        } catch (err) {
          return sendJson(res, 400, { error: err.message, code: err.code || null });
        }
      }

      const result = await runPs('add', args);
      usageCache.clear();
      if (!result.ok) {
        return sendJson(res, 400, { error: result.error });
      }

      if (fromZip) {
        try {
          const restored = await restoreBackup({
            file: imported.item.name,
            targetProfile: name,
            requireStopped: true
          });
          // Activate the restored profile so the user can work immediately.
          let switched;
          try {
            await requireUnlock(name, 'Switch to');
            switched = await runPs('switch', ['-Name', name, '-Force']);
          } catch (err) {
            switched = { ok: false, error: err.message };
          }
          usageCache.delete(name);
          return sendJson(res, 200, {
            ...result.data,
            fromZip: true,
            imported: imported.item,
            restored: restored.restored,
            switched: !!switched.ok,
            switchError: switched.ok ? null : switched.error,
            note: switched.ok
              ? `Created “${name}” from zip and switched to it.`
              : `Created “${name}” from zip. Switch manually if Claude did not open.`
          });
        } catch (err) {
          return sendJson(res, 500, {
            error: `Account “${name}” was created empty, but restore failed: ${err.message}`,
            code: err.code || null,
            created: true,
            name
          });
        }
      }

      return sendJson(res, 200, result.data);
    }

    if (pathname === '/api/adopt') {
      const args = ['-Name', String(body.name || 'account1'), '-Force'];
      if (body.color) args.push('-Color', String(body.color));
      const result = await runPs('adopt', args);
      updateSettings({ wizardCompleted: true });
      usageCache.clear();
      return sendJson(res, result.ok ? 200 : 400, result.ok ? result.data : { error: result.error });
    }

    if (pathname === '/api/rename') {
      const result = await runPs('rename', [
        '-Name', String(body.name || ''),
        '-NewName', String(body.newName || '')
      ]);
      usageCache.clear();
      if (result.ok) {
        // The engine sanitizes the new name the same way (it echoes the raw name back).
        const from = String(body.name || '');
        const to = String(body.newName || '')
          .replace(/[^a-zA-Z0-9_-]/g, '_')
          .replace(/^_+|_+$/g, '');
        if (to && to !== from) {
          // Show the new name (displayName would otherwise keep the old one).
          const meta = readMeta(to);
          if (!meta.displayName || meta.displayName === from) writeMeta(to, { displayName: to });
          renameHistory(from, to);
          // Keep rules, schedules, pins and ordering pointing at the renamed account.
          const s = readSettings();
          const swap = (n) => (n === from ? to : n);
          updateSettings({
            projectRules: (Array.isArray(s.projectRules) ? s.projectRules : []).map((r) =>
              r && r.profile === from ? { ...r, profile: to } : r
            ),
            scheduleText: renameInSchedule(s.scheduleText, from, to),
            pinnedProfiles: (Array.isArray(s.pinnedProfiles) ? s.pinnedProfiles : []).map(swap),
            profileOrder: (Array.isArray(s.profileOrder) ? s.profileOrder : []).map(swap)
          });
        }
      }
      return sendJson(res, result.ok ? 200 : 400, result.ok ? result.data : { error: result.error });
    }

    if (pathname === '/api/remove') {
      await requireUnlock(String(body.name || ''), 'Remove');
      const result = await runPs('remove', ['-Name', String(body.name || ''), '-Force']);
      usageCache.delete(String(body.name || ''));
      return sendJson(res, result.ok ? 200 : 400, result.ok ? result.data : { error: result.error });
    }

    if (pathname === '/api/meta') {
      const name = String(body.name || '');
      if (!name) return sendJson(res, 400, { error: 'name required' });
      if (!fs.existsSync(profilePaths(name).dir)) {
        return sendJson(res, 404, { error: `No account named “${name}”.` });
      }
      const patch = {};
      if (body.color) patch.color = String(body.color);
      if (typeof body.label === 'string') patch.label = body.label;
      if (typeof body.notes === 'string') patch.notes = body.notes;
      if (Array.isArray(body.tags)) {
        patch.tags = body.tags.map(String).map((t) => t.trim()).filter(Boolean);
      } else if (typeof body.tags === 'string') {
        patch.tags = body.tags.split(',').map((t) => t.trim()).filter(Boolean);
      }
      if (body.displayName) patch.displayName = String(body.displayName);
      if (typeof body.spare === 'boolean') patch.spare = body.spare;
      if (typeof body.noAutoSwitch === 'boolean') patch.noAutoSwitch = body.noAutoSwitch;
      if (typeof body.codeShareOff === 'boolean') patch.codeShareOff = body.codeShareOff;
      if (body.renewalDay === null || body.renewalDay === '') {
        patch.renewalDay = null;
      } else if (body.renewalDay !== undefined) {
        const day = Number(body.renewalDay);
        if (!Number.isInteger(day) || day < 1 || day > 31) {
          return sendJson(res, 400, { error: 'Renewal day must be a day of the month (1–31)' });
        }
        patch.renewalDay = day;
      }
      if (typeof body.locked === 'boolean' && body.locked !== !!readMeta(name).locked) {
        // Turning a lock on or off always needs Windows Hello / Touch ID.
        await requireUnlock(name, body.locked ? 'Lock' : 'Unlock', { force: true });
        patch.locked = body.locked;
      }
      if (body.planCost === null || body.planCost === '') {
        patch.planCost = null;
      } else if (body.planCost !== undefined) {
        const cost = Number(body.planCost);
        if (!Number.isFinite(cost) || cost < 0) {
          return sendJson(res, 400, { error: 'Plan cost must be a positive number' });
        }
        patch.planCost = Math.round(cost * 100) / 100;
      }
      if (body.cli && typeof body.cli === 'object') {
        const env = String(body.cli.env || '');
        const bad = parseEnvLines(env).invalid;
        if (bad.length) {
          return sendJson(res, 400, { error: `Invalid environment line: ${bad[0]}` });
        }
        const cwd = String(body.cli.cwd || '').trim();
        if (cwd && !fs.existsSync(cwd)) {
          return sendJson(res, 400, { error: `Folder not found: ${cwd}` });
        }
        patch.cli = {
          cwd,
          model: String(body.cli.model || '').trim(),
          env
        };
        if (patch.cli.model && !/^[\w.\-[\]:]+$/.test(patch.cli.model)) {
          return sendJson(res, 400, { error: 'Model name can only use letters, numbers and . - _ [ ] :' });
        }
      }
      const meta = writeMeta(name, patch);
      // Keep PS meta path in sync for color via setmeta when needed
      if (body.color || body.label || body.displayName) {
        const args = ['-Name', name];
        if (body.color) args.push('-Color', String(body.color));
        if (typeof body.label === 'string') args.push('-Label', body.label);
        if (body.displayName) args.push('-NewName', String(body.displayName));
        await runPs('setmeta', args);
      }
      usageCache.delete(name);
      return sendJson(res, 200, meta);
    }

    if (pathname === '/api/reorder') {
      const order = Array.isArray(body.order) ? body.order.map(String) : [];
      const next = updateSettings({ profileOrder: order });
      return sendJson(res, 200, next);
    }

    if (pathname === '/api/pin') {
      const name = String(body.name || '');
      if (!name) return sendJson(res, 400, { error: 'name required' });
      const settings = readSettings();
      let pinned = Array.isArray(settings.pinnedProfiles) ? settings.pinnedProfiles.slice() : [];
      const shouldPin = body.pinned !== false && body.pinned !== 0 && body.pinned !== 'false';
      if (shouldPin) {
        if (!pinned.includes(name)) pinned.push(name);
      } else {
        pinned = pinned.filter((n) => n !== name);
      }
      return sendJson(res, 200, updateSettings({ pinnedProfiles: pinned }));
    }

    if (pathname === '/api/backup') {
      try {
        // The scheduled local backup (auto) runs unattended, so it can't ask.
        if (body.name) await requireUnlock(String(body.name), 'Back up');
        else if (!body.auto) await requireUnlockAll('Back up every account');
        return sendJson(res, 200, backupProfiles({ profileName: body.name || null, origin: body.auto ? 'auto' : 'manual' }));
      } catch (err) {
        return sendJson(res, err.status || 500, { error: err.message, code: err.code || null });
      }
    }

    if (pathname === '/api/export-profile') {
      try {
        const name = String(body.name || '');
        if (!name) return sendJson(res, 400, { error: 'name required' });
        await requireUnlock(name, 'Export');
        return sendJson(res, 200, backupProfiles({ profileName: name }));
      } catch (err) {
        return sendJson(res, err.status || 500, { error: err.message, code: err.code || null });
      }
    }

    if (pathname === '/api/share-pack') {
      try {
        const name = String(body.name || '');
        if (!name) return sendJson(res, 400, { error: 'name required' });
        await requireUnlock(name, 'Export');
        return sendJson(res, 200, createSharePack(name, { password: body.password || '' }));
      } catch (err) {
        return sendJson(res, err.status || 500, { error: err.message, code: err.code || null });
      }
    }

    if (pathname === '/api/restore-backup') {
      try {
        const file = String(body.file || '');
        const profiles = Array.isArray(body.profiles) ? body.profiles : null;
        const targetProfile = body.targetProfile ? String(body.targetProfile) : null;
        const result = await restoreBackup({ file, profiles, targetProfile });
        return sendJson(res, 200, result);
      } catch (err) {
        return sendJson(res, err.status || 500, { error: err.message, code: err.code || null });
      }
    }

    if (pathname === '/api/import-backup') {
      try {
        const sourcePath = String(body.path || '');
        const doRestore = !!body.restore;
        const profileName = body.profileName ? String(body.profileName) : null;
        const imported = importBackupZip(sourcePath, {
          restore: doRestore,
          profileName,
          password: body.password || ''
        });
        if (doRestore) {
          const restored = await restoreBackup({
            file: imported.item.name,
            targetProfile: profileName || null,
            profiles: profileName ? [profileName] : null
          });
          return sendJson(res, 200, { ...imported, ...restored });
        }
        return sendJson(res, 200, imported);
      } catch (err) {
        return sendJson(res, err.status || 500, { error: err.message, code: err.code || null });
      }
    }

    if (pathname === '/api/delete-backup') {
      try {
        return sendJson(res, 200, deleteBackup(String(body.file || '')));
      } catch (err) {
        return sendJson(res, err.status || 500, { error: err.message, code: err.code || null });
      }
    }

    if (pathname === '/api/transfer-sessions') {
      const target = String(body.target || '');
      const ids = Array.isArray(body.ids) ? body.ids : [];
      if (!target) return sendJson(res, 400, { error: 'target required' });
      return sendJson(res, 200, await transferSessions(target, ids));
    }

    if (pathname === '/api/launch-cli') {
      try {
        const folder = body.folder ? String(body.folder) : '';
        let name = String(body.name || '');
        let rule = null;
        if (folder && !fs.existsSync(folder)) {
          return sendJson(res, 400, { error: `Folder not found: ${folder}` });
        }
        // No account given: pick by project rule, else the active account.
        if (!name && folder) {
          rule = matchProjectRule(folder, readSettings().projectRules);
          if (rule) name = rule.profile;
        }
        if (!name) {
          const st = await runPs('json');
          const active = st.ok && (st.data.Profiles || []).find((p) => p.Active);
          if (!active) return sendJson(res, 400, { error: 'No active account — pick one first' });
          name = active.Name;
        }
        await requireUnlock(name, 'Open Claude Code for');
        const result = launchClaudeCode(name, { cwd: folder || null });
        return sendJson(res, 200, { ...result, rule });
      } catch (err) {
        return sendJson(res, err.status || 500, { error: err.message, code: err.code || null });
      }
    }

    if (pathname === '/api/match-rule') {
      return sendJson(res, 200, {
        rule: matchProjectRule(String(body.folder || ''), readSettings().projectRules)
      });
    }

    if (pathname === '/api/backup-preview') {
      try {
        return sendJson(res, 200, previewBackup(String(body.file || '')));
      } catch (err) {
        return sendJson(res, err.status || 500, { error: err.message, code: err.code || null });
      }
    }

    if (pathname === '/api/session-resume') {
      return sendJson(res, 200, await resumeSession({ id: String(body.id || ''), profile: String(body.profile || '') }));
    }

    if (pathname === '/api/health-fix') {
      const out = await applyHealthFix(String(body.fix || ''), body.name ? String(body.name) : '');
      usageCache.clear();
      return sendJson(res, 200, { ok: true, ...out });
    }

    if (pathname === '/api/feedback') {
      return sendJson(res, 200, await sendFeedback(body || {}));
    }

    if (pathname === '/api/move-export') {
      await requireUnlockAll('Export every account');
      return sendJson(res, 200, moveExport({ password: body.password, destPath: body.dest || '' }));
    }

    if (pathname === '/api/move-import') {
      return sendJson(res, 200, await moveImport({ sourcePath: String(body.path || ''), password: body.password || '' }));
    }

    if (pathname === '/api/wizard-complete') {
      return sendJson(res, 200, updateSettings({ wizardCompleted: true }));
    }

    return sendJson(res, 404, { error: 'Unknown API route' });
  } catch (err) {
    return sendJson(res, err.status || 500, { error: err.message || String(err), code: err.code || null });
  }
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://${HOST}:${PORT}`);
  if (url.pathname.startsWith('/api/')) {
    return handleApi(req, res, url.pathname);
  }
  return serveStatic(req, res, url.pathname);
});

function findEdge() {
  const candidates = [
    path.join(process.env['ProgramFiles(x86)'] || '', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    path.join(process.env.ProgramFiles || '', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    path.join(process.env.LOCALAPPDATA || '', 'Microsoft', 'Edge', 'Application', 'msedge.exe')
  ];
  return candidates.find((p) => p && fs.existsSync(p));
}

function openAppWindow(appUrl) {
  const edge = findEdge();
  const profileDir = path.join(STORE, 'edge-profile');
  fs.mkdirSync(profileDir, { recursive: true });
  if (edge) {
    spawn(
      edge,
      [`--user-data-dir=${profileDir}`, `--app=${appUrl}`, '--window-size=920,760'],
      { stdio: 'ignore', windowsHide: false, detached: true }
    ).unref();
    return;
  }
  spawn('cmd', ['/c', 'start', '', appUrl], { windowsHide: true, shell: false });
}

function startServer(options = {}) {
  const openBrowser = options.openBrowser !== false && process.env.CLAUDE_SWITCH_NO_OPEN !== '1';
  return new Promise((resolve, reject) => {
    const onListening = () => {
      const appUrl = `http://${HOST}:${PORT}/`;
      if (openBrowser) openAppWindow(appUrl);
      resolve({ port: PORT, host: HOST, url: appUrl });
    };
    server.once('error', (err) => {
      if (err && err.code === 'EADDRINUSE') {
        const appUrl = `http://${HOST}:${PORT}/`;
        if (openBrowser) openAppWindow(appUrl);
        resolve({ port: PORT, host: HOST, url: appUrl, reused: true });
        return;
      }
      reject(err);
    });
    server.listen(PORT, HOST, onListening);
  });
}

module.exports = {
  startServer,
  PORT,
  HOST,
  APP_VERSION,
  readSettings,
  updateSettings,
  setAuthHook,
  // exported for tests
  _clearUnlocks: () => unlockedUntil.clear(),
  matchProjectRule,
  gitRemoteFor,
  normalizeGitUrl,
  launchClaudeCode,
  parseEnvLines
};

if (require.main === module) {
  startServer().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
