'use strict';

/**
 * Anonymous usage pings (installs, activations, daily active).
 *
 * Sent: a random install ID (made on this PC), app version, OS, CPU arch and
 * the NUMBER of accounts. Never sent: emails, account names, usage, tokens.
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
async function report({ appDir, version, enabled, isPackaged, accounts, fetchImpl } = {}) {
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
      p_accounts: n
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

module.exports = { report, installId, nextEvent, loadConfig, STATE_PATH };
