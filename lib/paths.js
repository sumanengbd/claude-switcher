'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

function homeDir() {
  return process.env.HOME || process.env.USERPROFILE || os.homedir() || '';
}

function storeRoot() {
  return path.join(homeDir(), '.claude-switch');
}

function profilesRoot() {
  return path.join(storeRoot(), 'profiles');
}

function configPath() {
  return path.join(storeRoot(), 'config.json');
}

function claudeCodeCredsPath() {
  return path.join(homeDir(), '.claude', '.credentials.json');
}

function claudeCodeProjectsRoot() {
  return path.join(homeDir(), '.claude', 'projects');
}

/** Claude Desktop user-data candidates by platform. */
function claudeDataCandidates() {
  const home = homeDir();
  if (process.platform === 'darwin') {
    return [path.join(home, 'Library', 'Application Support', 'Claude')];
  }
  if (process.platform === 'win32') {
    const local = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    const roaming = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
    const list = [];
    const dataRoot = path.join(local, 'Claude-Data');
    if (fs.existsSync(dataRoot)) {
      try {
        for (const name of fs.readdirSync(dataRoot)) {
          if (name.startsWith('claude_')) list.push(path.join(dataRoot, name));
        }
      } catch (_) {}
    }
    const pkg = path.join(
      local,
      'Packages',
      'Claude_pzs8sxrjxfjjc',
      'LocalCache',
      'Roaming',
      'Claude'
    );
    if (fs.existsSync(pkg)) list.push(pkg);
    list.push(path.join(roaming, 'Claude'));
    return list;
  }
  // Linux / other — best-effort Electron path
  return [path.join(home, '.config', 'Claude')];
}

module.exports = {
  homeDir,
  storeRoot,
  profilesRoot,
  configPath,
  claudeCodeCredsPath,
  claudeCodeProjectsRoot,
  claudeDataCandidates
};
