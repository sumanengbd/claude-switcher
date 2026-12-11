'use strict';

const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

let cachedPath = null;

function resolvePowerShell() {
  if (cachedPath && (cachedPath === 'powershell.exe' || fs.existsSync(cachedPath))) {
    return cachedPath;
  }

  const root = process.env.SystemRoot || process.env.WINDIR || 'C:\\Windows';
  const candidates = [
    path.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    path.join(root, 'SysWOW64', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    // Fallbacks if SystemRoot is weird / redirected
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

function spawnPowerShell(args, options = {}) {
  return spawn(resolvePowerShell(), args, {
    windowsHide: true,
    ...options
  });
}

function spawnPowerShellSync(args, options = {}) {
  return spawnSync(resolvePowerShell(), args, {
    windowsHide: true,
    encoding: 'utf8',
    ...options
  });
}

module.exports = {
  resolvePowerShell,
  spawnPowerShell,
  spawnPowerShellSync
};
