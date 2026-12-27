'use strict';

/**
 * Anonymous usage pings (installs, activations, daily active).
 *
 * Sent: a random install ID (made on this PC), app version, OS and its version,
 * CPU arch, language, region, installer/portable, the NUMBER of accounts and
 * which features are switched on (names only, see featuresOn). The server saves
 * the country, never the IP address. Never sent: emails, account names, folders,
 * rules, usage, tokens.
 * Turned off by Settings → "Share anonymous usage stats", or when the config
 * file has no Supabase URL/key. Dev runs (npm start) never send unless
 * CLAUDE_SWITCH_TELEMETRY=1 is set.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { storeRoot } = require('./paths');

const STATE_PATH = path.join(storeRoot(), 'telemetry.json');

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, ''));
  } catch {
    return null;
  }
}

function loadConfig(appDir) {
  const cfg = readJson(path.join(appDir, 'telemetry-config.json')) || {};
  const url = String(cfg.supabaseUrl || '').replace(/\/+$/, '');
  const key = String(cfg.anonKey || '');
  if (!/^https:\/\/[a-z0-9-]+\.supabase\.co$/i.test(url) || !key) return null;
  return { url, key };
}

function readState() {
  const s = readJson(STATE_PATH) || {};
  if (!s.installId || !/^[0-9a-f-]{36}$/i.test(s.installId)) {
    s.installId = crypto.randomUUID();
    writeState(s);
  }
  return s;
}

function writeState(s) {
  try {
    fs.mkdirSync(path.dirname(STATE_PATH), { recursive: true });
    fs.writeFileSync(STATE_PATH, JSON.stringify(s, null, 2), 'utf8');
  } catch (_) {}
}

function utcDay(d = new Date()) {
  return d.toISOString().slice(0, 10);
}

/** Which event (if any) is due now. */
function nextEvent(state, accounts, today = utcDay()) {
  if (!state.installSentAt) return 'install';
  if (accounts > 0 && !state.activatedSentAt) return 'activate';
  if (state.lastHeartbeatDay !== today) return 'heartbeat';
  return null;
}

/** Names of the features that are switched on. Never their contents. */
function featuresOn(settings = {}, profiles = []) {
  const s = settings || {};
  const share = s.codeShare || {};
  const on = {
    auto_switch: s.autoSwitchEnabled === true,
    schedule: s.scheduleEnabled === true && !!String(s.scheduleText || '').trim(),
    hotkeys: s.hotkeysEnabled !== false,
    auto_backup: s.backupSchedule === 'daily' || s.backupSchedule === 'weekly',
    cloud_backup: !!s.backupCloudDir,
    locks: (profiles || []).some((p) => p && p.Locked),
    shared_setup: Object.values(share).some(Boolean),
    project_rules: Array.isArray(s.projectRules) && s.projectRules.length > 0,
    tray_usage: (process.platform === 'darwin' ? s.menuBarPercent : s.trayUsageBadge) !== false,
    start_at_login: s.startWithWindows === true
  };
  return Object.keys(on).filter((k) => on[k]);
}

/** The extra details sent with a ping. */
function buildInfo({ settings, profiles, systemVersion, locale, region, portable } = {}) {
  const lang = String(locale || '').toLowerCase().split(/[-_]/)[0];
  const info = {
    os_version: String(systemVersion || ''),
    lang: /^[a-z]{2,3}$/.test(lang) ? lang : '',
    region: String(region || '').toUpperCase().slice(0, 2),
    features: featuresOn(settings, profiles)
  };
  if (process.platform === 'win32') info.install = portable ? 'portable' : 'installer';
  return info;
}

async function post(config, body, fetchImpl = fetch) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 10_000);
  try {
    const res = await fetchImpl(`${config.url}/rest/v1/rpc/cs_track`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: config.key,
        Authorization: `Bearer ${config.key}`
      },
      body: JSON.stringify(body),
      signal: ctrl.signal
    });
    return res.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Send whatever is due. Safe to call often: at most one install, one
 * activation and one heartbeat per UTC day reach the server.
 */
async function report({ appDir, version, enabled, isPackaged, accounts, info = null, fetchImpl } = {}) {
  if (!enabled) return { sent: null, reason: 'disabled' };
  if (!isPackaged && process.env.CLAUDE_SWITCH_TELEMETRY !== '1') return { sent: null, reason: 'dev' };
  const config = loadConfig(appDir);
  if (!config) return { sent: null, reason: 'not-configured' };

  const state = readState();
  const n = Math.max(0, Number(accounts) || 0);
  const today = utcDay();
  const event = nextEvent(state, n, today);
  if (!event) return { sent: null, reason: 'up-to-date' };

  const ok = await post(
    config,
    {
      p_install_id: state.installId,
      p_event: event,
      p_version: String(version || ''),
      p_os: process.platform,
      p_arch: process.arch,
      p_accounts: n,
      ...(info ? { p_info: info } : {})
    },
    fetchImpl
  );
  if (!ok) return { sent: null, reason: 'network' };

  const now = new Date().toISOString();
  if (event === 'install') state.installSentAt = now;
  // Every event also counts as today's activity; one with accounts also activates.
  if (n > 0 && !state.activatedSentAt) state.activatedSentAt = now;
  state.lastHeartbeatDay = today;
  writeState(state);
  return { sent: event };
}

function installId() {
  return readState().installId;
}

module.exports = { report, buildInfo, featuresOn, installId, nextEvent, loadConfig, STATE_PATH };
