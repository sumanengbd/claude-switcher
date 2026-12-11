'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

let cachedPath = null;

function isInsideAsar(p) {
  const normalized = String(p || '').replace(/\\/g, '/');
  return normalized.includes('/app.asar/') || normalized.endsWith('/app.asar');
}

function resolvePowerShell() {
  if (cachedPath && (cachedPath === 'powershell.exe' || fs.existsSync(cachedPath))) {
    return cachedPath;
  }

  const root = process.env.SystemRoot || process.env.WINDIR || 'C:\\Windows';
  const candidates = [
    path.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    path.join(root, 'SysWOW64', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
    'C:\\Windows\\SysWOW64\\WindowsPowerShell\\v1.0\\powershell.exe'
  ];

  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) {
        cachedPath = candidate;
        return cachedPath;
      }
    } catch (_) {}
  }

  cachedPath = 'powershell.exe';
  return cachedPath;
}

/** cwd inside app.asar makes Windows spawn() fail with ENOENT even if exe exists. */
function safeSpawnCwd(preferred) {
  const candidates = [
    preferred,
    process.env.USERPROFILE,
    os.homedir(),
    os.tmpdir(),
    process.cwd()
  ].filter(Boolean);

  for (const dir of candidates) {
    try {
      if (!isInsideAsar(dir) && fs.existsSync(dir)) return dir;
    } catch (_) {}
  }
  return os.tmpdir();
}

function spawnPowerShell(args, options = {}) {
  const { onSpawnError, ...rest } = options;
  const opts = { windowsHide: true, ...rest };
  opts.cwd = safeSpawnCwd(opts.cwd);
  const child = spawn(resolvePowerShell(), args, opts);
  // Prevent uncaught Exception dialog if spawn fails.
  child.on('error', typeof onSpawnError === 'function' ? onSpawnError : () => {});
  return child;
}

function spawnPowerShellSync(args, options = {}) {
  const { onSpawnError, ...rest } = options;
  const opts = { windowsHide: true, encoding: 'utf8', ...rest };
  opts.cwd = safeSpawnCwd(opts.cwd);
  return spawnSync(resolvePowerShell(), args, opts);
}

module.exports = {
  resolvePowerShell,
  safeSpawnCwd,
  isInsideAsar,
  spawnPowerShell,
  spawnPowerShellSync
};
