'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { URL } = require('url');
const { getUsageForProfile, readLocalUsageHistory } = require('./lib/chrome-crypt');
const { readSettings, updateSettings } = require('./lib/settings');
const { recordUsage, getHistory } = require('./lib/usage-history');
const {
  spawnPowerShell,
  spawnPowerShellSync,
  isInsideAsar,
  safeSpawnCwd
} = require('./lib/powershell');

const ROOT = __dirname;
const UI_ROOT = path.join(ROOT, 'ui');
const STORE = path.join(process.env.USERPROFILE || '', '.claude-switch');
const PORT = Number(process.env.CLAUDE_SWITCH_PORT || 47821);
const HOST = '127.0.0.1';
const APP_VERSION = '1.2.3';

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

function readMeta(name) {
  const { metaPath } = profilePaths(name);
  if (!fs.existsSync(metaPath)) return {};
  try {
    return JSON.parse(fs.readFileSync(metaPath, 'utf8'));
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
          if (Object.keys(patch).length) writeMeta(p.Name, patch);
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

      const usage = u.usage || null;
      if (usage) recordUsage(p.Name, usage);
      const history = getHistory(p.Name);

      return {
        ...p,
        Email: email,
        Health: health,
        SubscriptionType: u.subscriptionType || meta.subscriptionType || null,
        Subtitle: subtitle,
        Usage: usage,
        UsageHistory: history,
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
    HealthSummary: buildHealthSummary(base, enriched)
  };
}

function buildHealthSummary(base, profiles) {
  const issues = [];
  if (!fs.existsSync(STORE)) {
    issues.push({ level: 'error', message: 'Store folder missing (~/.claude-switch)' });
  }
  const cfgPath = path.join(STORE, 'config.json');
  if (!fs.existsSync(cfgPath)) {
    issues.push({ level: 'warn', message: 'config.json missing' });
  }
  if (!base.Managed) {
    issues.push({ level: 'warn', message: 'Claude data folder is not managed by a junction yet' });
  }
  for (const p of profiles || []) {
    if (!p.ProfileExists) {
      issues.push({ level: 'error', message: `Profile folder missing: ${p.Name}` });
    } else if (!p.DesktopExists) {
      issues.push({ level: 'error', message: `Desktop data missing: ${p.Name}` });
    }
    if (p.Health === 'expired' || p.Health === 'needs-login') {
      issues.push({ level: 'warn', message: `${p.DisplayName || p.Name}: ${p.Health}` });
    }
  }
  return {
    ok: !issues.some((i) => i.level === 'error'),
    issueCount: issues.length,
    issues
  };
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

function cleanBackupStages() {
  try {
    for (const ent of fs.readdirSync(STORE)) {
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
  if (fs.existsSync(destZip)) fs.unlinkSync(destZip);
  const r = spawnPowerShellSync(
    [
      '-NoProfile',
      '-Command',
      `$ErrorActionPreference='Stop'; Compress-Archive -Path '${stageDir.replace(/'/g, "''")}\\*' -DestinationPath '${destZip.replace(/'/g, "''")}' -Force`
    ],
    { timeout: 120_000 }
  );
  if (r.status !== 0) {
    throw new Error((r.stderr || r.stdout || 'Zip failed').trim());
  }
}

function backupProfiles({ profileName = null } = {}) {
  const settings = readSettings();
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backups = path.join(STORE, 'backups');
  fs.mkdirSync(backups, { recursive: true });
  const profilesDir = path.join(STORE, 'profiles');
  if (!fs.existsSync(profilesDir)) throw new Error('No profiles to back up');

  const single = profileName ? String(profileName).trim() : '';
  if (single && !fs.existsSync(path.join(profilesDir, single))) {
    throw new Error(`Profile '${single}' not found`);
  }

  const destZip = path.join(
    backups,
    single ? `profile-${single}-${stamp}.zip` : `profiles-${stamp}.zip`
  );
  const stage = path.join(STORE, `.backup-stage-${Date.now()}-${process.pid}`);
  cleanBackupStages();
  fs.mkdirSync(path.join(stage, 'profiles'), { recursive: true });

  try {
    for (const f of ['config.json', 'settings.json']) {
      const src = path.join(STORE, f);
      if (fs.existsSync(src)) copyPathSafe(src, path.join(stage, f));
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

  const size = fs.statSync(destZip).size;
  return {
    ok: true,
    path: destZip,
    size,
    sizeMB: Math.round((size / (1024 * 1024)) * 10) / 10,
    profile: single || null,
    lastBackupAt: readSettings().lastBackupAt,
    note: 'Lean backup (login/meta). Caches and session trees excluded.'
  };
}

function listBackups() {
  const backups = path.join(STORE, 'backups');
  if (!fs.existsSync(backups)) return [];
  return fs
    .readdirSync(backups)
    .filter((f) => /\.zip$/i.test(f))
    .map((f) => {
      const full = path.join(backups, f);
      const st = fs.statSync(full);
      return {
        name: f,
        path: full,
        size: st.size,
        sizeMB: Math.round((st.size / (1024 * 1024)) * 10) / 10,
        mtime: st.mtime.toISOString()
      };
    })
    .sort((a, b) => (a.mtime < b.mtime ? 1 : -1));
}

function launchClaudeCode(profileName) {
  const paths = profilePaths(profileName);
  const configDir = path.join(paths.dir, 'claude-code');
  fs.mkdirSync(configDir, { recursive: true });

  // Seed credentials if we have a saved copy
  if (fs.existsSync(paths.codeCredsPath)) {
    fs.copyFileSync(paths.codeCredsPath, path.join(configDir, '.credentials.json'));
  }

  const claudeCmd =
    [path.join(process.env.USERPROFILE || '', '.local', 'bin', 'claude.exe'), 'claude'].find(
      (c) => (c === 'claude' ? true : fs.existsSync(c))
    ) || 'claude';

  // Open a new PowerShell window with CLAUDE_CONFIG_DIR set
  const ps = `
$env:CLAUDE_CONFIG_DIR = '${configDir.replace(/'/g, "''")}'
Set-Location $env:USERPROFILE
Write-Host "Claude Switcher → profile ${profileName}" -ForegroundColor Cyan
Write-Host "CLAUDE_CONFIG_DIR=$env:CLAUDE_CONFIG_DIR"
& '${String(claudeCmd).replace(/'/g, "''")}'
`;
  spawnPowerShell(
    ['-NoExit', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', ps],
    { windowsHide: false, detached: true, stdio: 'ignore' }
  ).unref();

  return { ok: true, configDir };
}

async function handleApi(req, res, pathname) {
  try {
    if (req.method === 'GET' && pathname === '/api/status') {
      const force = new URL(req.url, `http://${HOST}`).searchParams.get('force') === '1';
      const result = await runPs('json');
      if (!result.ok) return sendJson(res, 500, { error: result.error });
      const enriched = await enrichStatus(result.data, { forceUsage: force });
      return sendJson(res, 200, enriched);
    }

    if (req.method === 'GET' && pathname === '/api/sessions') {
      const result = await runPs('sessions');
      if (!result.ok) return sendJson(res, 500, { error: result.error });
      return sendJson(res, 200, result.data);
    }

    if (req.method === 'GET' && pathname === '/api/settings') {
      return sendJson(res, 200, readSettings());
    }

    if (req.method === 'GET' && pathname === '/api/version') {
      return sendJson(res, 200, {
        version: APP_VERSION,
        name: 'Claude Switcher',
        updateHint: 'Use Check update in the footer (desktop app) with your Supabase version.json URL.'
      });
    }

    if (req.method === 'GET' && pathname === '/api/backups') {
      return sendJson(res, 200, {
        lastBackupAt: readSettings().lastBackupAt,
        items: listBackups()
      });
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

    if (pathname === '/api/settings') {
      const next = updateSettings(body || {});
      return sendJson(res, 200, next);
    }

    if (pathname === '/api/switch') {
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
      const args = [
        '-Name', String(body.name || ''),
        '-Source', body.source === 'import' ? 'import' : 'fresh'
      ];
      if (body.color) args.push('-Color', String(body.color));
      if (body.includeCode) args.push('-IncludeCode');
      if (body.noLaunch) args.push('-NoLaunch');
      args.push('-Force');
      const result = await runPs('add', args);
      usageCache.clear();
      return sendJson(res, result.ok ? 200 : 400, result.ok ? result.data : { error: result.error });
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
      return sendJson(res, result.ok ? 200 : 400, result.ok ? result.data : { error: result.error });
    }

    if (pathname === '/api/remove') {
      const result = await runPs('remove', ['-Name', String(body.name || ''), '-Force']);
      usageCache.delete(String(body.name || ''));
      return sendJson(res, result.ok ? 200 : 400, result.ok ? result.data : { error: result.error });
    }

    if (pathname === '/api/meta') {
      const name = String(body.name || '');
      if (!name) return sendJson(res, 400, { error: 'name required' });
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
        return sendJson(res, 200, backupProfiles({ profileName: body.name || null }));
      } catch (err) {
        return sendJson(res, 500, { error: err.message });
      }
    }

    if (pathname === '/api/export-profile') {
      try {
        const name = String(body.name || '');
        if (!name) return sendJson(res, 400, { error: 'name required' });
        return sendJson(res, 200, backupProfiles({ profileName: name }));
      } catch (err) {
        return sendJson(res, 500, { error: err.message });
      }
    }

    if (pathname === '/api/transfer-sessions') {
      const target = String(body.target || '');
      const ids = Array.isArray(body.ids) ? body.ids : [];
      if (!target) return sendJson(res, 400, { error: 'target required' });
      const result = await runPs('transfer-sessions', [
        '-Name', target,
        '-Label', ids.join('|')
      ]);
      return sendJson(res, result.ok ? 200 : 400, result.ok ? result.data : { error: result.error });
    }

    if (pathname === '/api/launch-cli') {
      try {
        return sendJson(res, 200, launchClaudeCode(String(body.name || '')));
      } catch (err) {
        return sendJson(res, 500, { error: err.message });
      }
    }

    if (pathname === '/api/wizard-complete') {
      return sendJson(res, 200, updateSettings({ wizardCompleted: true }));
    }

    return sendJson(res, 404, { error: 'Unknown API route' });
  } catch (err) {
    return sendJson(res, 500, { error: err.message || String(err) });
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
      [`--user-data-dir=${profileDir}`, `--app=${appUrl}`, '--window-size=960,740'],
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

module.exports = { startServer, PORT, HOST, APP_VERSION, readSettings, updateSettings };

if (require.main === module) {
  startServer().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
