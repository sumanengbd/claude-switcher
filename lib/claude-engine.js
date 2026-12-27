'use strict';

/**
 * Cross-platform Claude Desktop profile engine (Node).
 * Used on macOS (and as a fallback). Windows still prefers ClaudeSwitch.ps1.
 */

const fs = require('fs');
const path = require('path');
const { spawnSync, execFileSync } = require('child_process');
const {
  storeRoot,
  profilesRoot,
  configPath,
  claudeCodeCredsPath,
  claudeCodeProjectsRoot,
  claudeDataCandidates
} = require('./paths');

const COLORS = ['#8b5cf6', '#22c55e', '#eab308', '#38bdf8', '#f97316', '#ef4444', '#b91c1c', '#14b8a6', '#9ca3af'];

function ensureStore() {
  fs.mkdirSync(profilesRoot(), { recursive: true });
  if (!fs.existsSync(configPath())) {
    writeConfig({
      version: 1,
      activeProfile: null,
      profiles: [],
      dataDir: null,
      createdAt: new Date().toISOString()
    });
  }
}

function readConfig() {
  ensureStore();
  try {
    const cfg = JSON.parse(fs.readFileSync(configPath(), 'utf8'));
    if (!Array.isArray(cfg.profiles)) {
      cfg.profiles = cfg.profiles ? [cfg.profiles] : [];
    }
    return cfg;
  } catch {
    return { version: 1, activeProfile: null, profiles: [], dataDir: null };
  }
}

function writeConfig(cfg) {
  // Don't call ensureStore() here: it calls writeConfig() on first run (infinite recursion).
  fs.mkdirSync(profilesRoot(), { recursive: true });
  fs.writeFileSync(configPath(), JSON.stringify(cfg, null, 2), 'utf8');
}

function safeName(name) {
  const s = String(name || '')
    .replace(/[^a-zA-Z0-9_\-]/g, '_')
    .replace(/^_+|_+$/g, '');
  return s || null;
}

function profileDir(name) {
  return path.join(profilesRoot(), name);
}
function desktopDir(name) {
  return path.join(profileDir(name), 'desktop');
}
function metaPath(name) {
  return path.join(profileDir(name), 'meta.json');
}
function codeCredsPath(name) {
  return path.join(profileDir(name), 'code-credentials.json');
}

function readMeta(name) {
  try {
    if (!fs.existsSync(metaPath(name))) return {};
    return JSON.parse(fs.readFileSync(metaPath(name), 'utf8'));
  } catch {
    return {};
  }
}

function writeMeta(name, meta) {
  fs.mkdirSync(profileDir(name), { recursive: true });
  fs.writeFileSync(metaPath(name), JSON.stringify(meta, null, 2), 'utf8');
}

function linkInfo(p) {
  try {
    if (!fs.existsSync(p) && !fs.lstatSync(p)) return null;
  } catch {
    try {
      const st = fs.lstatSync(p);
      if (st.isSymbolicLink()) {
        return { isLink: true, target: fs.readlinkSync(p) };
      }
    } catch {
      return null;
    }
  }
  try {
    const st = fs.lstatSync(p);
    if (st.isSymbolicLink()) {
      let target = fs.readlinkSync(p);
      if (!path.isAbsolute(target)) target = path.resolve(path.dirname(p), target);
      return { isLink: true, target };
    }
    return { isLink: false, target: null };
  } catch {
    return null;
  }
}

function resolveClaudeDataDir() {
  for (const c of claudeDataCandidates()) {
    const link = linkInfo(c);
    if (link && link.isLink) return c;
    if (fs.existsSync(path.join(c, 'config.json')) || fs.existsSync(path.join(c, 'Local State'))) {
      return c;
    }
  }
  const first = claudeDataCandidates()[0];
  return first || null;
}

function isClaudeRunning() {
  if (process.platform === 'darwin') {
    try {
      execFileSync('pgrep', ['-x', 'Claude'], { stdio: 'ignore' });
      return true;
    } catch {
      return false;
    }
  }
  if (process.platform === 'win32') {
    const r = spawnSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-Command',
        "Get-Process claude -ErrorAction SilentlyContinue | Where-Object { $_.Path -match 'Claude' } | Select-Object -First 1"
      ],
      { encoding: 'utf8', windowsHide: true }
    );
    return !!(r.stdout && r.stdout.trim());
  }
  try {
    execFileSync('pgrep', ['-f', 'claude'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function stopClaude() {
  if (!isClaudeRunning()) return true;
  if (process.platform === 'darwin') {
    // SIGTERM makes Electron quit cleanly and, unlike AppleScript, needs no
    // Automation permission prompt.
    try {
      execFileSync('pkill', ['-TERM', '-x', 'Claude'], { stdio: 'ignore', timeout: 8000 });
    } catch (_) {}
    const deadline = Date.now() + 12000;
    while (Date.now() < deadline) {
      if (!isClaudeRunning()) return true;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 400);
    }
    try {
      execFileSync('pkill', ['-KILL', '-x', 'Claude'], { stdio: 'ignore' });
    } catch (_) {}
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 600);
    if (isClaudeRunning()) throw new Error('Could not close Claude. Quit it from the menu bar and try again.');
    return true;
  }
  throw new Error('Stop Claude is handled by the Windows PowerShell engine on this platform.');
}

function startClaude() {
  if (process.platform === 'darwin') {
    const apps = [
      '/Applications/Claude.app',
      path.join(require('./paths').homeDir(), 'Applications', 'Claude.app')
    ];
    const app = apps.find((p) => fs.existsSync(p));
    if (app) {
      spawnSync('open', ['-a', app], { stdio: 'ignore' });
      return;
    }
    spawnSync('open', ['-a', 'Claude'], { stdio: 'ignore' });
    return;
  }
  throw new Error('Launch Claude is handled by the Windows PowerShell engine on this platform.');
}

function sleepMs(ms) {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch {
    const end = Date.now() + ms;
    while (Date.now() < end) {}
  }
}

function setDataLink(dataDir, targetDesktop) {
  if (!fs.existsSync(targetDesktop)) {
    throw new Error(`Profile desktop folder missing: ${targetDesktop}`);
  }
  fs.mkdirSync(path.dirname(dataDir), { recursive: true });
  const link = linkInfo(dataDir);
  if (link && link.isLink) {
    fs.unlinkSync(dataDir);
  } else if (fs.existsSync(dataDir)) {
    throw new Error(`Claude data path is a real folder, not a symlink: ${dataDir}. Run adopt first.`);
  }
  fs.symlinkSync(targetDesktop, dataDir, 'dir');
  const verify = linkInfo(dataDir);
  if (!verify || !verify.isLink) throw new Error('Failed to create symlink to profile desktop folder.');
}

function moveFolderContents(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const name of fs.readdirSync(src)) {
    const from = path.join(src, name);
    const to = path.join(dest, name);
    if (fs.existsSync(to)) fs.rmSync(to, { recursive: true, force: true });
    fs.renameSync(from, to);
  }
}

function copyDir(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const ent of fs.readdirSync(src, { withFileTypes: true })) {
    const from = path.join(src, ent.name);
    const to = path.join(dest, ent.name);
    if (ent.isDirectory()) copyDir(from, to);
    else if (ent.isSymbolicLink()) {
      fs.symlinkSync(fs.readlinkSync(from), to);
    } else {
      fs.copyFileSync(from, to);
    }
  }
}

// ---------------------------------------------------------------------------
// Claude Code credentials. On macOS Claude Code keeps its OAuth token in the
// login Keychain (service "Claude Code-credentials"), not in ~/.claude.
// ---------------------------------------------------------------------------
const CODE_KEYCHAIN_SERVICE = 'Claude Code-credentials';

function keychainAccount() {
  try {
    return require('os').userInfo().username;
  } catch {
    return process.env.USER || '';
  }
}

function readCodeKeychain() {
  if (process.platform !== 'darwin') return null;
  const r = spawnSync(
    '/usr/bin/security',
    ['find-generic-password', '-s', CODE_KEYCHAIN_SERVICE, '-a', keychainAccount(), '-w'],
    { encoding: 'utf8', timeout: 15000 }
  );
  if (r.status !== 0) return null;
  const raw = String(r.stdout || '').trim();
  if (!raw) return null;
  try {
    JSON.parse(raw);
    return raw;
  } catch {
    return null;
  }
}

function writeCodeKeychain(json) {
  if (process.platform !== 'darwin') return false;
  const hex = Buffer.from(String(json), 'utf8').toString('hex');
  const acct = keychainAccount().replace(/"/g, '\\"');
  // `security -i` reads the command from stdin so the token never appears in `ps`.
  const cmd = `add-generic-password -U -a "${acct}" -s "${CODE_KEYCHAIN_SERVICE}" -X "${hex}"\n`;
  const r = spawnSync('/usr/bin/security', ['-i'], { input: cmd, encoding: 'utf8', timeout: 15000 });
  return r.status === 0;
}

function deleteCodeKeychain() {
  if (process.platform !== 'darwin') return;
  spawnSync(
    '/usr/bin/security',
    ['delete-generic-password', '-s', CODE_KEYCHAIN_SERVICE, '-a', keychainAccount()],
    { stdio: 'ignore', timeout: 15000 }
  );
}

function writePrivate(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, data, { encoding: 'utf8', mode: 0o600 });
  try {
    fs.chmodSync(file, 0o600);
  } catch (_) {}
}

function saveCodeCreds(name) {
  const fromKeychain = readCodeKeychain();
  if (fromKeychain) {
    writePrivate(codeCredsPath(name), fromKeychain);
    return;
  }
  const src = claudeCodeCredsPath();
  if (!fs.existsSync(src)) return;
  fs.mkdirSync(profileDir(name), { recursive: true });
  fs.copyFileSync(src, codeCredsPath(name));
}

function restoreCodeCreds(name) {
  const src = codeCredsPath(name);
  if (!fs.existsSync(src)) return;
  if (process.platform === 'darwin') {
    const json = fs.readFileSync(src, 'utf8');
    writeCodeKeychain(json);
    // Keep the plaintext file in sync only if Claude Code was already using one.
    if (fs.existsSync(claudeCodeCredsPath())) writePrivate(claudeCodeCredsPath(), json);
    return;
  }
  const dest = claudeCodeCredsPath();
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(src, dest);
}

function clearCodeCreds() {
  deleteCodeKeychain();
  const p = claudeCodeCredsPath();
  if (fs.existsSync(p)) fs.unlinkSync(p);
}

function emptyDesktop(dir) {
  if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'config.json'), '{}\n', 'utf8');
}

function updateMetaFromDesktop(name) {
  const cfgPath = path.join(desktopDir(name), 'config.json');
  const meta = { ...readMeta(name), name, updatedAt: new Date().toISOString() };
  if (!meta.createdAt) meta.createdAt = new Date().toISOString();
  try {
    if (fs.existsSync(cfgPath)) {
      const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
      if (cfg.lastKnownAccountUuid) meta.accountUuid = String(cfg.lastKnownAccountUuid);
    }
  } catch (_) {}
  writeMeta(name, meta);
  return meta;
}

function assertManaged() {
  const dataDir = resolveClaudeDataDir();
  if (!dataDir) throw new Error('Claude data folder not found.');
  const link = linkInfo(dataDir);
  if (!link || !link.isLink) {
    throw new Error('Claude data is not managed yet. Adopt your current login first.');
  }
  return dataDir;
}

function syncActive() {
  const cfg = readConfig();
  if (!cfg.activeProfile) return;
  if (!fs.existsSync(profileDir(cfg.activeProfile))) return;
  saveCodeCreds(cfg.activeProfile);
  updateMetaFromDesktop(cfg.activeProfile);
}

function adopt({ name = 'account1', color = null, force = false } = {}) {
  ensureStore();
  let dataDir = resolveClaudeDataDir();
  if (!dataDir || (!fs.existsSync(dataDir) && !linkInfo(dataDir))) {
    // Prefer creating expected Mac path if Claude has never written yet — still require folder.
    dataDir = claudeDataCandidates()[0];
    if (!dataDir || !fs.existsSync(dataDir)) {
      throw new Error('Claude Desktop data folder not found. Open Claude once, sign in, then try again.');
    }
  }

  const cfg = readConfig();
  const link = linkInfo(dataDir);
  if (link && link.isLink) {
    let matched = null;
    for (const p of cfg.profiles || []) {
      if (path.resolve(desktopDir(p)) === path.resolve(link.target)) matched = p;
    }
    if (matched) {
      cfg.activeProfile = matched;
      cfg.dataDir = dataDir;
      writeConfig(cfg);
    }
    return { DataDir: dataDir, Profile: cfg.activeProfile, Adopted: false };
  }

  if (isClaudeRunning()) {
    if (!force) throw new Error('Claude Desktop is running. Quit it first, or retry with Force.');
    stopClaude();
  }

  let safe = safeName(name) || 'account1';
  if (fs.existsSync(desktopDir(safe))) {
    safe = `${safe}-${Date.now()}`;
  }

  const destDesktop = desktopDir(safe);
  fs.mkdirSync(profileDir(safe), { recursive: true });
  fs.mkdirSync(destDesktop, { recursive: true });

  const tempName = `${dataDir}.__switch_adopting`;
  if (fs.existsSync(tempName)) fs.rmSync(tempName, { recursive: true, force: true });
  fs.renameSync(dataDir, tempName);
  moveFolderContents(tempName, destDesktop);
  try {
    fs.rmSync(tempName, { recursive: true, force: true });
  } catch (_) {}

  setDataLink(dataDir, destDesktop);
  saveCodeCreds(safe);
  const meta = updateMetaFromDesktop(safe);
  if (color) {
    meta.color = color;
    writeMeta(safe, meta);
  }

  const next = readConfig();
  next.profiles = [...new Set([...(next.profiles || []).filter((p) => p !== safe), safe])];
  next.activeProfile = safe;
  next.dataDir = dataDir;
  writeConfig(next);

  return { DataDir: dataDir, Profile: safe, Adopted: true, Account: meta.accountUuid || null };
}

function addFresh({ name, color = null, noLaunch = false, force = false } = {}) {
  const safe = safeName(name);
  if (!safe) throw new Error('Invalid profile name.');
  ensureStore();
  let cfg = readConfig();
  if (!cfg.activeProfile) {
    adopt({ name: 'account1', force: true });
    cfg = readConfig();
  }
  if ((cfg.profiles || []).includes(safe) || fs.existsSync(profileDir(safe))) {
    throw new Error(`Profile '${safe}' already exists. Choose another name.`);
  }
  const dataDir = assertManaged();
  if (isClaudeRunning()) stopClaude();
  syncActive();
  emptyDesktop(desktopDir(safe));
  writeMeta(safe, {
    name: safe,
    createdAt: new Date().toISOString(),
    note: 'Sign in inside Claude Desktop after launch.',
    ...(color ? { color } : {})
  });
  clearCodeCreds();
  setDataLink(dataDir, desktopDir(safe));
  cfg = readConfig();
  cfg.profiles = [...(cfg.profiles || []), safe];
  cfg.activeProfile = safe;
  cfg.dataDir = dataDir;
  writeConfig(cfg);
  if (!noLaunch) startClaude();
  return { ok: true, profile: safe };
}

function addImport({ name, color = null, includeCode = false, noLaunch = false } = {}) {
  const safe = safeName(name);
  if (!safe) throw new Error('Invalid profile name.');
  ensureStore();
  const dataDir = resolveClaudeDataDir();
  if (!dataDir) throw new Error('Claude Desktop data folder not found. Open Claude once, then try again.');
  const cfg = readConfig();
  if ((cfg.profiles || []).includes(safe) || fs.existsSync(profileDir(safe))) {
    throw new Error(`Profile '${safe}' already exists.`);
  }
  const link = linkInfo(dataDir);
  if (!link || !link.isLink) {
    const adopted = adopt({ name: safe, color, force: true });
    if (includeCode) saveCodeCreds(safe);
    if (!noLaunch) startClaude();
    return { ok: true, profile: adopted.Profile || safe };
  }
  if (isClaudeRunning()) stopClaude();
  syncActive();
  const srcName = cfg.activeProfile;
  if (!srcName) throw new Error('No active profile to import from.');
  fs.mkdirSync(profileDir(safe), { recursive: true });
  const dest = desktopDir(safe);
  if (fs.existsSync(dest)) fs.rmSync(dest, { recursive: true, force: true });
  copyDir(desktopDir(srcName), dest);
  if (includeCode || fs.existsSync(codeCredsPath(srcName))) {
    if (fs.existsSync(codeCredsPath(srcName))) {
      fs.copyFileSync(codeCredsPath(srcName), codeCredsPath(safe));
    } else if (includeCode) saveCodeCreds(safe);
  }
  writeMeta(safe, {
    name: safe,
    createdAt: new Date().toISOString(),
    note: `Imported from ${srcName}`,
    ...(color ? { color } : {})
  });
  updateMetaFromDesktop(safe);
  const next = readConfig();
  next.profiles = [...(next.profiles || []), safe];
  writeConfig(next);
  return { ok: true, profile: safe };
}

function switchProfile({ name, noLaunch = false } = {}) {
  const safe = String(name || '');
  const cfg = readConfig();
  if (!(cfg.profiles || []).includes(safe) && !fs.existsSync(profileDir(safe))) {
    throw new Error(`Unknown profile '${safe}'.`);
  }
  if (!fs.existsSync(desktopDir(safe))) throw new Error(`Profile folder missing: ${desktopDir(safe)}`);
  const dataDir = assertManaged();
  if (cfg.activeProfile === safe) {
    if (!noLaunch && !isClaudeRunning()) startClaude();
    return { ok: true, active: safe };
  }
  if (isClaudeRunning()) stopClaude();
  syncActive();
  setDataLink(dataDir, desktopDir(safe));
  restoreCodeCreds(safe);
  updateMetaFromDesktop(safe);
  const next = readConfig();
  if (!(next.profiles || []).includes(safe)) next.profiles = [...(next.profiles || []), safe];
  next.activeProfile = safe;
  next.dataDir = dataDir;
  next.lastSwitchedAt = new Date().toISOString();
  writeConfig(next);
  if (!noLaunch) startClaude();
  return { ok: true, active: safe };
}

function renameProfile({ name, newName } = {}) {
  const newSafe = safeName(newName);
  if (!newSafe) throw new Error('Invalid new name.');
  if (!fs.existsSync(profileDir(name))) throw new Error(`Profile '${name}' not found.`);
  if (fs.existsSync(profileDir(newSafe))) throw new Error(`Profile '${newSafe}' already exists.`);
  const cfg = readConfig();
  const wasActive = cfg.activeProfile === name;
  let dataDir = null;
  if (wasActive) {
    dataDir = assertManaged();
    if (isClaudeRunning()) stopClaude();
    const link = linkInfo(dataDir);
    if (link && link.isLink) fs.unlinkSync(dataDir);
  }
  fs.renameSync(profileDir(name), profileDir(newSafe));
  const meta = readMeta(newSafe);
  meta.name = newSafe;
  meta.displayName = newSafe;
  meta.updatedAt = new Date().toISOString();
  writeMeta(newSafe, meta);
  cfg.profiles = (cfg.profiles || []).map((p) => (p === name ? newSafe : p));
  if (wasActive) {
    cfg.activeProfile = newSafe;
    setDataLink(dataDir, desktopDir(newSafe));
  }
  writeConfig(cfg);
  return { ok: true, profile: newSafe };
}

function removeProfile({ name, force = false } = {}) {
  const cfg = readConfig();
  // A listed account whose folder is already gone can still be dropped from the list.
  if (!name || (!fs.existsSync(profileDir(name)) && !(cfg.profiles || []).includes(name))) {
    throw new Error(`Profile '${name}' not found.`);
  }
  if (cfg.activeProfile === name) {
    throw new Error('Cannot remove the active profile. Switch to another account first.');
  }
  if (!force) throw new Error('Removal requires confirmation.');
  fs.rmSync(profileDir(name), { recursive: true, force: true });
  cfg.profiles = (cfg.profiles || []).filter((p) => p !== name);
  writeConfig(cfg);
  return { ok: true, removed: name };
}

function setMeta({ name, color, label, displayName } = {}) {
  if (!fs.existsSync(profileDir(name))) throw new Error(`Profile '${name}' not found.`);
  const meta = { ...readMeta(name), name, updatedAt: new Date().toISOString() };
  if (!meta.createdAt) meta.createdAt = new Date().toISOString();
  if (color) meta.color = color;
  if (typeof label === 'string') meta.label = label;
  if (displayName) meta.displayName = displayName;
  writeMeta(name, meta);
  return meta;
}

function getStatus() {
  ensureStore();
  const cfg = readConfig();
  const dataDir = resolveClaudeDataDir();
  const link = dataDir ? linkInfo(dataDir) : null;
  const running = isClaudeRunning();
  const profiles = [];
  let idx = 0;
  for (const p of cfg.profiles || []) {
    const meta = readMeta(p);
    const color = meta.color || COLORS[idx % COLORS.length];
    const label = meta.label || null;
    let subtitle = 'Sign in pending';
    if (label) subtitle = label;
    else if (meta.accountUuid) subtitle = String(meta.accountUuid);
    else if (meta.note) subtitle = meta.note;
    const isActive = p === cfg.activeProfile;
    profiles.push({
      Name: p,
      DisplayName: meta.displayName || p,
      Active: isActive,
      Status: isActive && running ? 'Running' : isActive ? 'Active' : 'Stopped',
      Color: color,
      Label: label,
      Subtitle: subtitle,
      AccountUuid: meta.accountUuid || null,
      HasCodeCreds: fs.existsSync(codeCredsPath(p)),
      UpdatedAt: meta.updatedAt || null
    });
    idx += 1;
  }
  return {
    DataDir: dataDir,
    Managed: !!(link && link.isLink),
    JunctionTarget: link && link.isLink ? link.target : null,
    ActiveProfile: cfg.activeProfile,
    ClaudeRunning: running,
    Profiles: profiles,
    StoreRoot: storeRoot(),
    Version: null,
    Platform: process.platform
  };
}

function getSessions() {
  const root = claudeCodeProjectsRoot();
  const sessions = [];
  if (!fs.existsSync(root)) return { sessions };
  const active = readConfig().activeProfile || '—';
  for (const project of fs.readdirSync(root, { withFileTypes: true })) {
    if (!project.isDirectory()) continue;
    const projectDir = path.join(root, project.name);
    let files = [];
    try {
      files = fs
        .readdirSync(projectDir)
        .filter((f) => f.endsWith('.jsonl'))
        .map((f) => {
          const full = path.join(projectDir, f);
          let mtime = 0;
          try {
            mtime = fs.statSync(full).mtimeMs;
          } catch (_) {}
          return { f, full, mtime };
        })
        .sort((a, b) => b.mtime - a.mtime)
        .slice(0, 40);
    } catch {
      continue;
    }
    for (const { f, full, mtime } of files) {
      let title = path.basename(f, '.jsonl');
      let compacted = /compact/i.test(title);
      try {
        const fd = fs.openSync(full, 'r');
        const buf = Buffer.alloc(16384);
        const n = fs.readSync(fd, buf, 0, buf.length, 0);
        fs.closeSync(fd);
        const head = buf.subarray(0, n).toString('utf8').split(/\r?\n/).slice(0, 3).join(' ');
        if (/"type"\s*:\s*"summary"/.test(head)) compacted = true;
        const m = /"summary"\s*:\s*"([^"]+)"/.exec(head);
        if (m) title = m[1];
      } catch (_) {}
      // "-Users-me-code-app" -> "/Users/me/code/app" (best effort, same as Windows guess)
      const pathGuess = project.name.startsWith('-') ? project.name.replace(/-/g, '/') : project.name;
      const d = new Date(mtime || Date.now());
      sessions.push({
        Id: f,
        Title: title,
        Path: pathGuess,
        Source: 'Code',
        Account: 'Unknown',
        Instance: active,
        Date: `${d.getMonth() + 1}/${d.getDate()}/${d.getFullYear()}`,
        Compacted: compacted,
        FullPath: full,
        _mtime: mtime
      });
    }
  }
  sessions.sort((a, b) => b._mtime - a._mtime);
  return { sessions: sessions.slice(0, 80).map(({ _mtime, ...rest }) => rest) };
}

function findSessionFiles(root, ids, out = []) {
  let entries = [];
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const ent of entries) {
    const full = path.join(root, ent.name);
    if (ent.isDirectory()) findSessionFiles(full, ids, out);
    else if (ent.isFile() && ent.name.endsWith('.jsonl') && ids.has(ent.name)) out.push(full);
  }
  return out;
}

function transferSessions({ target, ids = [] } = {}) {
  const projectsRoot = claudeCodeProjectsRoot();
  if (!fs.existsSync(projectsRoot)) {
    return { ok: true, transferred: 0, note: 'No sessions folder found.' };
  }
  const targetDesktop = desktopDir(target);
  if (!fs.existsSync(targetDesktop)) throw new Error(`Target profile desktop missing: ${target}`);
  for (const sub of ['claude-code-sessions', 'local-agent-mode-sessions', 'session-inbox']) {
    fs.mkdirSync(path.join(targetDesktop, sub), { recursive: true });
  }
  const note =
    'Claude Code transcripts under ~/.claude/projects are already shared across accounts. Desktop indexes stay in the active profile after switch.';
  const logDir = path.join(profileDir(target), 'transfers');
  fs.mkdirSync(logDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
  fs.writeFileSync(
    path.join(logDir, `transfer-${stamp}.json`),
    JSON.stringify({ at: new Date().toISOString(), target, sessionIds: ids, note }, null, 2),
    'utf8'
  );
  let copied = 0;
  const want = new Set(ids.filter(Boolean));
  if (want.size) {
    for (const file of findSessionFiles(projectsRoot, want)) {
      fs.copyFileSync(file, path.join(targetDesktop, 'session-inbox', path.basename(file)));
      copied += 1;
    }
  }
  return { ok: true, transferred: copied, target, note };
}

/**
 * Parse PowerShell-style extra args from server.js into an options object.
 * Supports: -Name, -NewName, -Color, -Label, -Source, -IncludeCode, -NoLaunch, -Force
 */
function parseExtraArgs(extraArgs = []) {
  const out = {
    name: null,
    newName: null,
    color: null,
    label: null,
    source: 'fresh',
    includeCode: false,
    noLaunch: false,
    force: false
  };
  for (let i = 0; i < extraArgs.length; i += 1) {
    const a = extraArgs[i];
    if (a === '-Name') out.name = extraArgs[++i];
    else if (a === '-NewName') out.newName = extraArgs[++i];
    else if (a === '-Color') out.color = extraArgs[++i];
    else if (a === '-Label') out.label = extraArgs[++i];
    else if (a === '-Source') out.source = extraArgs[++i];
    else if (a === '-IncludeCode') out.includeCode = true;
    else if (a === '-NoLaunch') out.noLaunch = true;
    else if (a === '-Force') out.force = true;
  }
  return out;
}

async function runAction(action, extraArgs = []) {
  const opts = parseExtraArgs(extraArgs);
  try {
    switch (action) {
      case 'json':
      case 'status':
      case 'list':
        return { ok: true, data: getStatus() };
      case 'sessions':
        return { ok: true, data: getSessions() };
      case 'adopt':
        return {
          ok: true,
          data: adopt({ name: opts.name || 'account1', color: opts.color, force: opts.force })
        };
      case 'add':
      case 'import': {
        const created =
          action === 'import' || opts.source === 'import'
            ? addImport({
                name: opts.name,
                color: opts.color,
                includeCode: opts.includeCode,
                noLaunch: opts.noLaunch
              })
            : addFresh({
                name: opts.name,
                color: opts.color,
                noLaunch: opts.noLaunch,
                force: opts.force
              });
        return { ok: true, data: created };
      }
      case 'switch':
        return {
          ok: true,
          data: switchProfile({ name: opts.name, noLaunch: opts.noLaunch })
        };
      case 'stop':
        stopClaude();
        return { ok: true, data: { ok: true, stopped: true } };
      case 'open':
        startClaude();
        return { ok: true, data: { ok: true, launched: true } };
      case 'rename':
        return {
          ok: true,
          data: renameProfile({ name: opts.name, newName: opts.newName })
        };
      case 'remove':
        return {
          ok: true,
          data: removeProfile({ name: opts.name, force: opts.force || true })
        };
      case 'setmeta':
        return {
          ok: true,
          data: setMeta({
            name: opts.name,
            color: opts.color,
            label: opts.label,
            displayName: opts.newName
          })
        };
      case 'transfer-sessions':
        if (!opts.name) throw new Error('Provide -Name target profile.');
        return {
          ok: true,
          data: transferSessions({
            target: opts.name,
            ids: String(opts.label || '').split('|').map((x) => x.trim()).filter(Boolean)
          })
        };
      default:
        return { ok: false, error: `Unknown action: ${action}` };
    }
  } catch (err) {
    return { ok: false, error: err.message || String(err) };
  }
}

module.exports = {
  runAction,
  getStatus,
  isClaudeRunning,
  resolveClaudeDataDir,
  storeRoot
};
