'use strict';

const fs = require('fs');
const path = require('path');

const HISTORY_PATH = path.join(
  process.env.USERPROFILE || process.env.HOME || '',
  '.claude-switch',
  'usage-history.json'
);

const MAX_POINTS = 48;

function ensureDir() {
  fs.mkdirSync(path.dirname(HISTORY_PATH), { recursive: true });
}

function readHistory() {
  ensureDir();
  if (!fs.existsSync(HISTORY_PATH)) return {};
  try {
    const raw = JSON.parse(fs.readFileSync(HISTORY_PATH, 'utf8'));
    return raw && typeof raw === 'object' ? raw : {};
  } catch {
    return {};
  }
}

function writeHistory(data) {
  ensureDir();
  fs.writeFileSync(HISTORY_PATH, JSON.stringify(data, null, 2), 'utf8');
}

function recordUsage(name, usage) {
  if (!name || !usage) return [];
  const five = typeof usage.fiveHour === 'number' ? usage.fiveHour : null;
  const seven = typeof usage.sevenDay === 'number' ? usage.sevenDay : null;
  if (five === null && seven === null) return readHistory()[name] || [];

  const all = readHistory();
  const list = Array.isArray(all[name]) ? all[name].slice() : [];
  const last = list[list.length - 1];
  const now = Date.now();
  // Avoid flooding: keep at most one sample per ~20 minutes unless values changed a lot.
  if (last) {
    const age = now - Date.parse(last.t || 0);
    const same =
      last.fiveHour === five && last.sevenDay === seven;
    if (same && age < 20 * 60 * 1000) return list;
  }

  list.push({
    t: new Date(now).toISOString(),
    fiveHour: five,
    sevenDay: seven
  });
  while (list.length > MAX_POINTS) list.shift();
  all[name] = list;
  writeHistory(all);
  return list;
}

function getHistory(name) {
  const all = readHistory();
  return Array.isArray(all[name]) ? all[name] : [];
}

module.exports = {
  HISTORY_PATH,
  readHistory,
  recordUsage,
  getHistory
};
