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
    forAutoSwitch = false
  } = opts;

  const candidates = (profiles || []).filter((p) => {
    if (!p || p.Name === excludeName || p.Active) return false;
    if (!isUsable(p)) return false;
    if (forAutoSwitch && p.NoAutoSwitch) return false;
    const u = p.Usage || {};
    if (num(u.fiveHour) !== null && u.fiveHour >= fiveLimit) return false;
    if (num(u.sevenDay) !== null && u.sevenDay >= sevenLimit) return false;
    return true;
  });

  candidates.sort((a, b) => {
    if (!!a.Spare !== !!b.Spare) return a.Spare ? 1 : -1;
    const ha = headroom(a);
    const hb = headroom(b);
    if (ha === null && hb === null) return 0;
    if (ha === null) return 1;
    if (hb === null) return -1;
    return hb - ha;
  });

  return candidates[0] || null;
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
  computeForecast,
  pickBestAccount,
  headroom,
  futureIso,
  formatDuration
};
