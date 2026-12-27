'use strict';

const fs = require('fs');
const path = require('path');
const { storeRoot } = require('./paths');

const HISTORY_PATH = path.join(storeRoot(), 'usage-history.json');

const MAX_POINTS = 336; // ~14 days of hourly-ish samples
const DAY_MS = 24 * 60 * 60 * 1000;

function ensureDir() {
  fs.mkdirSync(path.dirname(HISTORY_PATH), { recursive: true });
}

function emptyStore() {
  return { version: 2, series: {}, daily: {} };
}

function readStore() {
  ensureDir();
  if (!fs.existsSync(HISTORY_PATH)) return emptyStore();
  try {
    const raw = JSON.parse(fs.readFileSync(HISTORY_PATH, 'utf8'));
    if (!raw || typeof raw !== 'object') return emptyStore();
    // Migrate v1 flat map { name: [points] }
    if (!raw.version && !raw.series) {
      return { version: 2, series: raw, daily: {} };
    }
    return {
      version: 2,
      series: raw.series && typeof raw.series === 'object' ? raw.series : {},
      daily: raw.daily && typeof raw.daily === 'object' ? raw.daily : {}
    };
  } catch {
    return emptyStore();
  }
}

function writeStore(data) {
  ensureDir();
  fs.writeFileSync(
    HISTORY_PATH,
    JSON.stringify({ version: 2, series: data.series || {}, daily: data.daily || {} }, null, 2),
    'utf8'
  );
}

function dayKey(d = new Date()) {
  const x = d instanceof Date ? d : new Date(d);
  const y = x.getFullYear();
  const m = String(x.getMonth() + 1).padStart(2, '0');
  const day = String(x.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function startOfWeek(d = new Date()) {
  const x = new Date(d);
  const day = x.getDay(); // 0 Sun
  const diff = day === 0 ? -6 : 1 - day; // Monday start
  x.setHours(0, 0, 0, 0);
  x.setDate(x.getDate() + diff);
  return x;
}

function recordUsage(name, usage) {
  if (!name || !usage) return [];
  const five = typeof usage.fiveHour === 'number' ? usage.fiveHour : null;
  const seven = typeof usage.sevenDay === 'number' ? usage.sevenDay : null;
  if (five === null && seven === null) return getHistory(name);

  const store = readStore();
  const list = Array.isArray(store.series[name]) ? store.series[name].slice() : [];
  const last = list[list.length - 1];
  const now = Date.now();
  if (last) {
    const age = now - Date.parse(last.t || 0);
    const same = last.fiveHour === five && last.sevenDay === seven;
    if (same && age < 20 * 60 * 1000) {
      // still update daily max
    } else {
      list.push({
        t: new Date(now).toISOString(),
        fiveHour: five,
        sevenDay: seven
      });
      while (list.length > MAX_POINTS) list.shift();
      store.series[name] = list;
    }
  } else {
    list.push({
      t: new Date(now).toISOString(),
      fiveHour: five,
      sevenDay: seven
    });
    store.series[name] = list;
  }

  const dk = dayKey(now);
  if (!store.daily[name]) store.daily[name] = {};
  const prev = store.daily[name][dk] || { fiveHourMax: null, sevenDayMax: null, samples: 0 };
  store.daily[name][dk] = {
    fiveHourMax:
      five === null
        ? prev.fiveHourMax
        : prev.fiveHourMax === null
          ? five
          : Math.max(prev.fiveHourMax, five),
    sevenDayMax:
      seven === null
        ? prev.sevenDayMax
        : prev.sevenDayMax === null
          ? seven
          : Math.max(prev.sevenDayMax, seven),
    samples: (prev.samples || 0) + 1
  };

  // Prune daily older than 60 days
  const cutoff = Date.now() - 60 * DAY_MS;
  for (const [profile, days] of Object.entries(store.daily)) {
    for (const key of Object.keys(days)) {
      if (Date.parse(key) < cutoff) delete days[key];
    }
    if (!Object.keys(days).length) delete store.daily[profile];
  }

  writeStore(store);
  return store.series[name] || [];
}

function getHistory(name) {
  const store = readStore();
  return Array.isArray(store.series[name]) ? store.series[name] : [];
}

function startOfDay(d) {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  return x;
}

function getWeeklyReport(now = new Date(), { compare = true } = {}) {
  const store = readStore();
  const weekStart = startOfWeek(now);
  const days = [];
  for (let i = 0; i < 7; i += 1) {
    const d = new Date(weekStart);
    d.setDate(weekStart.getDate() + i);
    days.push(dayKey(d));
  }

  const names = new Set([
    ...Object.keys(store.series || {}),
    ...Object.keys(store.daily || {})
  ]);

  const profiles = [...names]
    .map((name) => {
      const dailyMap = store.daily[name] || {};
      const dayRows = days.map((dk) => {
        const row = dailyMap[dk] || null;
        return {
          date: dk,
          fiveHourMax: row && typeof row.fiveHourMax === 'number' ? row.fiveHourMax : null,
          sevenDayMax: row && typeof row.sevenDayMax === 'number' ? row.sevenDayMax : null,
          samples: row ? row.samples || 0 : 0
        };
      });
      const fiveVals = dayRows.map((r) => r.fiveHourMax).filter((n) => typeof n === 'number');
      const sevenVals = dayRows.map((r) => r.sevenDayMax).filter((n) => typeof n === 'number');
      const peakFive = fiveVals.length ? Math.max(...fiveVals) : null;
      const peakSeven = sevenVals.length ? Math.max(...sevenVals) : null;
      const avgFive = fiveVals.length
        ? fiveVals.reduce((a, b) => a + b, 0) / fiveVals.length
        : null;
      return {
        name,
        days: dayRows,
        peakFiveHour: peakFive,
        peakSevenDay: peakSeven,
        avgFiveHour: avgFive,
        activeDays: dayRows.filter((r) => r.samples > 0).length
      };
    })
    .sort((a, b) => {
      const av = a.peakFiveHour == null ? -1 : a.peakFiveHour;
      const bv = b.peakFiveHour == null ? -1 : b.peakFiveHour;
      return bv - av;
    });

  // Per-day hottest account (by 5h max)
  const calendar = days.map((dk) => {
    let best = null;
    for (const p of profiles) {
      const row = p.days.find((d) => d.date === dk);
      const v = row && typeof row.fiveHourMax === 'number' ? row.fiveHourMax : null;
      if (v == null) continue;
      if (!best || v > best.fiveHourMax) {
        best = { name: p.name, fiveHourMax: v, sevenDayMax: row.sevenDayMax };
      }
    }
    return { date: dk, hottest: best };
  });

  // Compare with last week: per-account average and the same weekdays so far.
  let comparison = null;
  if (compare) {
    const prevNow = new Date(weekStart);
    prevNow.setDate(prevNow.getDate() - 1);
    const prev = getWeeklyReport(prevNow, { compare: false });
    const prevBy = new Map(prev.profiles.map((p) => [p.name, p]));
    for (const p of profiles) {
      const before = prevBy.get(p.name);
      p.lastWeekAvgFiveHour = before ? before.avgFiveHour : null;
      p.lastWeekPeakSevenDay = before ? before.peakSevenDay : null;
    }
    const todayIdx = Math.min(6, Math.max(0, Math.floor((startOfDay(now) - weekStart) / DAY_MS)));
    const sumDays = (rep, upto) =>
      rep.profiles.reduce(
        (acc, p) => acc + p.days.slice(0, upto + 1).reduce((a, d) => a + (typeof d.fiveHourMax === 'number' ? d.fiveHourMax : 0), 0),
        0
      );
    const thisWeek = sumDays({ profiles }, todayIdx);
    const lastWeek = sumDays(prev, todayIdx);
    comparison = {
      previousWeekStart: prev.weekStart,
      daysCompared: todayIdx + 1,
      thisWeek: Math.round(thisWeek),
      lastWeek: Math.round(lastWeek),
      changePct: lastWeek > 0 ? Math.round(((thisWeek - lastWeek) / lastWeek) * 100) : null
    };
  }

  // Oldest day on record, so the report knows how far back it can go.
  const allDays = Object.values(store.daily || {}).flatMap((m) => Object.keys(m));

  return {
    ok: true,
    earliest: allDays.length ? allDays.sort()[0] : null,
    comparison,
    weekStart: dayKey(weekStart),
    weekEnd: days[6],
    days,
    profiles,
    calendar,
    note:
      profiles.length === 0
        ? 'No usage samples yet. Keep Claude Switcher running to collect weekly data.'
        : null
  };
}

/** The report for the week holding `day` (YYYY-MM-DD). Past weeks are compared in full; no day = this week. */
function getWeeklyReportFor(day, now = new Date()) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(day || ''));
  const picked = m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12) : null;
  const thisWeek = startOfWeek(now);
  if (!picked || Number.isNaN(picked.getTime()) || startOfWeek(picked) >= thisWeek) {
    return { ...getWeeklyReport(now), current: true };
  }
  const sunday = startOfWeek(picked);
  sunday.setDate(sunday.getDate() + 6);
  sunday.setHours(12);
  return { ...getWeeklyReport(sunday), current: false };
}

// Back-compat alias used by older require sites
function readHistory() {
  return readStore().series;
}

/** Keep an account's usage history when it is renamed. */
function renameHistory(from, to) {
  if (!from || !to || from === to) return;
  const store = readStore();
  let changed = false;
  for (const group of [store.series, store.daily]) {
    if (!Object.prototype.hasOwnProperty.call(group, from)) continue;
    group[to] = group[from];
    delete group[from];
    changed = true;
  }
  if (changed) writeStore(store);
}

module.exports = {
  renameHistory,
  HISTORY_PATH,
  readHistory,
  recordUsage,
  getHistory,
  getWeeklyReport,
  getWeeklyReportFor,
  dayKey,
  startOfWeek
};
