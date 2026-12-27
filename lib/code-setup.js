'use strict';

/**
 * Shared Claude Code setup.
 *
 * Each account runs Claude Code with its own CLAUDE_CONFIG_DIR
 * (~/.claude-switch/profiles/<name>/claude-code). When sharing is on, the
 * user's normal setup in ~/.claude (and MCP servers in ~/.claude.json) is
 * copied into that folder every time Claude Code is opened for an account,
 * so CLAUDE.md, settings, MCP servers and agents/commands/skills stay the same
 * everywhere. Sign-ins are never copied.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const SHARE_KEYS = ['claudeMd', 'settings', 'mcp', 'extras'];
const EXTRA_DIRS = ['agents', 'commands', 'skills', 'output-styles'];

function sourceDir() {
  return path.join(os.homedir(), '.claude');
}

function sourceClaudeJson() {
  return path.join(os.homedir(), '.claude.json');
}

function normalizeShare(share) {
  const s = share && typeof share === 'object' ? share : {};
  const out = {};
  for (const k of SHARE_KEYS) out[k] = !!s[k];
  return out;
}

function anyShared(share) {
  return SHARE_KEYS.some((k) => share[k]);
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return null;
  }
}

function copyFileIfPresent(src, dest) {
  if (!fs.existsSync(src)) return false;
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(src, dest);
  return true;
}

/** What would be shared right now (for the Settings help text). */
function describeSource() {
  const dir = sourceDir();
  const mcp = readJson(sourceClaudeJson());
  return {
    dir,
    claudeMd: fs.existsSync(path.join(dir, 'CLAUDE.md')),
    settings: fs.existsSync(path.join(dir, 'settings.json')),
    mcpServers: mcp && mcp.mcpServers ? Object.keys(mcp.mcpServers).length : 0,
    extras: EXTRA_DIRS.filter((d) => fs.existsSync(path.join(dir, d)))
  };
}

/**
 * Copy the shared setup into one account's Claude Code folder.
 * @returns {string[]} what was synced
 */
function syncSharedSetup(configDir, share, { srcDir = sourceDir(), srcClaudeJson = sourceClaudeJson() } = {}) {
  const want = normalizeShare(share);
  const done = [];
  if (!anyShared(want) || !configDir) return done;
  if (path.resolve(configDir) === path.resolve(srcDir)) return done;
  fs.mkdirSync(configDir, { recursive: true });

  if (want.claudeMd && copyFileIfPresent(path.join(srcDir, 'CLAUDE.md'), path.join(configDir, 'CLAUDE.md'))) {
    done.push('CLAUDE.md');
  }
  if (want.settings && copyFileIfPresent(path.join(srcDir, 'settings.json'), path.join(configDir, 'settings.json'))) {
    done.push('settings.json');
  }
  if (want.extras) {
    for (const d of EXTRA_DIRS) {
      const src = path.join(srcDir, d);
      if (!fs.existsSync(src)) continue;
      fs.cpSync(src, path.join(configDir, d), { recursive: true, force: true });
      done.push(`${d}/`);
    }
  }
  if (want.mcp) {
    const shared = readJson(srcClaudeJson);
    const servers = shared && shared.mcpServers && typeof shared.mcpServers === 'object' ? shared.mcpServers : null;
    if (servers && Object.keys(servers).length) {
      const destFile = path.join(configDir, '.claude.json');
      const dest = fs.existsSync(destFile) ? readJson(destFile) : {};
      // Unreadable (e.g. Claude Code is writing it right now): leave it alone, sync next time.
      if (!dest || typeof dest !== 'object') return done;
      // Shared servers win by name; servers added only for this account are kept.
      dest.mcpServers = { ...(dest.mcpServers || {}), ...servers };
      // Swap in a finished file, so a crash can't leave a half-written one.
      const tmp = `${destFile}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(dest, null, 2), 'utf8');
      try {
        fs.renameSync(tmp, destFile);
      } catch (err) {
        fs.rmSync(tmp, { force: true });
        throw err;
      }
      done.push(`MCP servers (${Object.keys(servers).length})`);
    }
  }
  return done;
}

module.exports = { SHARE_KEYS, EXTRA_DIRS, normalizeShare, describeSource, syncSharedSetup, sourceDir };
