'use strict';

/**
 * Usage insights shared by the server (status API) and the Electron main
 * process (auto-switch, alerts, hotkeys): reset times, burn-rate forecast,
 * and "which account has the most room left".
 */

const FORECAST_WINDOW_MS = 90 * 60 * 1000;
const MIN_SPAN_MS = 8 * 60 * 1000;

function num(v) {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function futureIso(value, now = Date.now()) {
  if (!value) return null;
  const t = Date.parse(value);
  if (!Number.isFinite(t) || t <= now) return null;
  return new Date(t).toISOString();
}

/**
 * Estimate when the 5h window hits 100% at the current pace.
 * Uses samples from the last 90 min, after the most recent reset (a drop).
 */
function computeForecast(history, usage, now = Date.now()) {
  const current = usage ? num(usage.fiveHour) : null;
  if (current === null || current >= 100) return null;

  const points = (Array.isArray(history) ? history : [])
    .map((h) => ({ t: Date.parse(h.t), v: num(h.fiveHour) }))
    .filter((p) => Number.isFinite(p.t) && p.v !== null && now - p.t <= FORECAST_WINDOW_MS)
    .sort((a, b) => a.t - b.t);

  // Keep only the run after the last reset (usage dropped noticeably).
  let start = 0;
  for (let i = 1; i < points.length; i += 1) {
    if (points[i].v < points[i - 1].v - 5) start = i;
  }
  const run = points.slice(start);
  if (run.length < 2) return null;

  const first = run[0];
  const last = run[run.length - 1];
  const spanMs = last.t - first.t;
  if (spanMs < MIN_SPAN_MS) return null;

  const ratePerMin = (last.v - first.v) / (spanMs / 60000);
  if (!(ratePerMin > 0.02)) return null; // flat or idle

  const minutesToFull = (100 - current) / ratePerMin;
  const eta = now + minutesToFull * 60000;
  const resetAt = usage && usage.fiveHourResetsAt ? Date.parse(usage.fiveHourResetsAt) : NaN;
  const resetsFirst = Number.isFinite(resetAt) && resetAt > now && resetAt <= eta;

  return {
    fiveHourFullAt: new Date(eta).toISOString(),
    minutesToFull: Math.max(0, Math.round(minutesToFull)),
    ratePerHour: Math.round(ratePerMin * 60 * 10) / 10,
    resetsFirst
  };
}

/** Room left before the tighter of the two limits (0–100, null when unknown). */
function headroom(profile) {
  const u = profile && profile.Usage;
  if (!u) return null;
  const five = num(u.fiveHour);
  const seven = num(u.sevenDay);
  if (five === null && seven === null) return null;
  return Math.min(five === null ? 100 : 100 - five, seven === null ? 100 : 100 - seven);
}

function isUsable(p) {
  return p && p.Health !== 'expired' && p.Health !== 'needs-login';
}

/**
 * Best account to move to: not the active one, signed in, under both limits.
 * Regular accounts beat spares; then most headroom wins; unknown usage last.
 */
function pickBestAccount(profiles, opts = {}) {
  const {
    excludeName = null,
    fiveLimit = 100,
    sevenLimit = 100,
    forAutoSwitch = false,
    /** 'most-room' (default) or 'resets-soonest': use up capacity that resets first. */
    strategy = 'most-room',
    now = Date.now()
  } = opts;

  const candidates = (profiles || []).filter((p) => {
    if (!p || p.Name === excludeName || p.Active) return false;
    if (!isUsable(p)) return false;
    if (forAutoSwitch && (p.NoAutoSwitch || p.Locked)) return false;
    const u = p.Usage || {};
    if (num(u.fiveHour) !== null && u.fiveHour >= fiveLimit) return false;
    if (num(u.sevenDay) !== null && u.sevenDay >= sevenLimit) return false;
    return true;
  });

  const resetIn = (p) => {
    const t = p.Usage && p.Usage.fiveHourResetsAt ? Date.parse(p.Usage.fiveHourResetsAt) : NaN;
    return Number.isFinite(t) && t > now ? t - now : Infinity;
  };

  candidates.sort((a, b) => {
    if (!!a.Spare !== !!b.Spare) return a.Spare ? 1 : -1;
    if (strategy === 'resets-soonest') {
      // An account whose window resets soon loses its unused room at the reset,
      // so spend it first. Accounts with no running window (full room) come after.
      const ra = resetIn(a);
      const rb = resetIn(b);
      if (ra !== rb) return ra - rb;
    }
    const ha = headroom(a);
    const hb = headroom(b);
    if (ha === null && hb === null) return 0;
    if (ha === null) return 1;
    if (hb === null) return -1;
    return hb - ha;
  });

  return candidates[0] || null;
}

/**
 * Room left across all usable accounts, plus when the next limited one frees up.
 * room: average headroom (0–100) of accounts with known usage.
 */
function computeCapacity(profiles, now = Date.now()) {
  const usable = (profiles || []).filter(isUsable);
  const known = usable.map(headroom).filter((h) => h !== null);
  const room = known.length ? Math.round(known.reduce((a, b) => a + b, 0) / known.length) : null;
  let nextFree = null;
  for (const p of usable) {
    const u = p.Usage || {};
    const limited =
      (num(u.fiveHour) !== null && u.fiveHour >= 100) || (num(u.sevenDay) !== null && u.sevenDay >= 100);
    if (!limited) continue;
    const resetKey = num(u.sevenDay) !== null && u.sevenDay >= 100 ? 'sevenDayResetsAt' : 'fiveHourResetsAt';
    const t = u[resetKey] ? Date.parse(u[resetKey]) : NaN;
    if (!Number.isFinite(t) || t <= now) continue;
    if (!nextFree || t < Date.parse(nextFree.at)) {
      nextFree = { name: p.DisplayName || p.Name, at: new Date(t).toISOString() };
    }
  }
  const available = usable.filter((p) => {
    const h = headroom(p);
    return h === null || h > 0;
  }).length;
  return {
    room,
    accounts: usable.length,
    measured: known.length,
    available,
    limited: usable.length - available,
    nextFree
  };
}

// ---------------------------------------------------------------------------
// Schedules: "Mon-Fri 09:00-18:00 => Work" (one rule per line, first match wins)
// ---------------------------------------------------------------------------
const DAY_NAMES = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

function parseDays(token) {
  const t = String(token || '').trim().toLowerCase();
  if (!t || t === '*' || t === 'daily' || t === 'every' || t === 'everyday') return [0, 1, 2, 3, 4, 5, 6];
  if (t === 'weekdays') return [1, 2, 3, 4, 5];
  if (t === 'weekends' || t === 'weekend') return [0, 6];
  const out = new Set();
  for (const part of t.split(',')) {
    const [a, b] = part.split('-').map((x) => DAY_NAMES.indexOf(x.trim().slice(0, 3)));
    if (a < 0 || (part.includes('-') && b < 0)) return null;
    if (!part.includes('-')) {
      out.add(a);
      continue;
    }
    for (let d = a; ; d = (d + 1) % 7) {
      out.add(d);
      if (d === b) break;
    }
  }
  return [...out].sort();
}

function parseClock(v) {
  const m = /^(\d{1,2})(?::(\d{2}))?$/.exec(String(v || '').trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2] || 0);
  if (h > 24 || min > 59 || (h === 24 && min)) return null;
  return h * 60 + min;
}

/** Parse schedule text. Returns { rules, invalid }. */
function parseSchedule(text) {
  const rules = [];
  const invalid = [];
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const m = /^(.*?)\s*=>\s*(.+)$/.exec(line);
    if (!m) {
      invalid.push(line);
      continue;
    }
    const when = m[1].trim();
    const profile = m[2].trim();
    let daysTok = when;
    let range = null;
    const tm = /^(.*?)\s*(\d{1,2}(?::\d{2})?)\s*-\s*(\d{1,2}(?::\d{2})?)\s*$/.exec(when);
    if (tm) {
      daysTok = tm[1];
      const from = parseClock(tm[2]);
      const to = parseClock(tm[3]);
      if (from === null || to === null) {
        invalid.push(line);
        continue;
      }
      range = { from, to };
    }
    const days = parseDays(daysTok);
    if (!days || !profile) {
      invalid.push(line);
      continue;
    }
    rules.push({ line, days, range, profile });
  }
  return { rules, invalid };
}

/** Point schedule lines at an account's new name; comments and other lines stay as typed. */
function renameInSchedule(text, from, to) {
  const old = String(from || '').trim().toLowerCase();
  return String(text || '')
    .split('\n')
    .map((line) => {
      if (line.trim().startsWith('#')) return line;
      const m = /^(.*?=>\s*)(.*?)(\s*)$/.exec(line);
      return m && m[2].toLowerCase() === old ? m[1] + to + m[3] : line;
    })
    .join('\n');
}

/** First rule active at `date`, or null. Overnight ranges (22:00-06:00) belong to the start day. */
function activeScheduleRule(rules, date = new Date()) {
  const day = date.getDay();
  const mins = date.getHours() * 60 + date.getMinutes();
  for (const r of rules || []) {
    if (!r.range) {
      if (r.days.includes(day)) return r;
      continue;
    }
    const { from, to } = r.range;
    if (from <= to) {
      if (r.days.includes(day) && mins >= from && mins < to) return r;
    } else {
      if (r.days.includes(day) && mins >= from) return r;
      if (r.days.includes((day + 6) % 7) && mins < to) return r;
    }
  }
  return null;
}

/**
 * Day the active rule's current run began. Overnight ranges began yesterday once
 * past midnight; all-day rules on consecutive days ("weekends") are one long run.
 */
function scheduleRunStart(rule, date = new Date()) {
  const start = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  if (rule.range) {
    const { from, to } = rule.range;
    const mins = date.getHours() * 60 + date.getMinutes();
    if (from > to && mins < from) start.setDate(start.getDate() - 1);
    return start;
  }
  if (rule.days.length >= 7) return new Date(0); // always on: a single run
  while (rule.days.includes((start.getDay() + 6) % 7)) start.setDate(start.getDate() - 1);
  return start;
}

/**
 * Next renewal date for a plan renewing on `day` of each month (1–31; clamped
 * to the month's last day). Returns { at, daysLeft } in local time.
 */
function nextRenewal(day, now = new Date()) {
  const d = Math.round(Number(day));
  if (!(d >= 1 && d <= 31)) return null;
  const pick = (y, m) => {
    const last = new Date(y, m + 1, 0).getDate();
    return new Date(y, m, Math.min(d, last));
  };
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  let at = pick(now.getFullYear(), now.getMonth());
  if (at < today) at = pick(now.getFullYear(), now.getMonth() + 1);
  const daysLeft = Math.round((at - today) / 86400000);
  return { at: at.toISOString(), daysLeft };
}

/** "1h 12m", "45m", "2d 3h" */
function formatDuration(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return 'now';
  const mins = Math.round(ms / 60000);
  if (mins < 1) return '<1m';
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  const rem = mins % 60;
  if (hours < 24) return rem ? `${hours}h ${rem}m` : `${hours}h`;
  const days = Math.floor(hours / 24);
  const h = hours % 24;
  return h ? `${days}d ${h}h` : `${days}d`;
}

module.exports = {
  renameInSchedule,
  computeForecast,
  computeCapacity,
  parseSchedule,
  activeScheduleRule,
  scheduleRunStart,
  nextRenewal,
  pickBestAccount,
  headroom,
  futureIso,
  formatDuration
};
