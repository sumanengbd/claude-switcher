/*
 * Sample backend for the app preview on the website.
 *
 * docs/app/ holds the app's real interface (copied from ui/ by
 * scripts/build-demo.js). This file answers its API calls in the browser with
 * made-up accounts. Nothing is sent or saved anywhere.
 */
(() => {
  'use strict';
  const VERSION = document.documentElement.dataset.version || '';
  const HOUR = 36e5;
  const DAY = 864e5;
  const PREVIEW_ONLY = 'This is a preview. Install the app to do this for real.';
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const copy = (x) => JSON.parse(JSON.stringify(x));
  const iso = (ms) => new Date(ms).toISOString();

  // Keep the preview's theme and menu state out of the website's own storage.
  const mem = new Map();
  const store = {
    getItem: (k) => (mem.has(k) ? mem.get(k) : null),
    setItem: (k, v) => void mem.set(k, String(v)),
    removeItem: (k) => void mem.delete(k),
    clear: () => mem.clear(),
    key: (i) => [...mem.keys()][i] ?? null,
    get length() { return mem.size; }
  };
  try { Object.defineProperty(window, 'localStorage', { value: store, configurable: true }); } catch (_) {}
  const dark = matchMedia('(prefers-color-scheme: dark)');
  window.localStorage.setItem('cs-theme', dark.matches ? 'dark' : 'light');
  dark.addEventListener('change', () => {
    window.localStorage.setItem('cs-theme', dark.matches ? 'dark' : 'light');
    document.documentElement.setAttribute('data-theme', dark.matches ? 'dark' : 'light');
  });

  /* ---------- sample data ---------- */
  const start = Date.now();
  const account = (Name, DisplayName, Color, plan, five, seven, fiveIn, sevenIn, extra = {}) => ({
    Name, DisplayName, Color, Active: false, Status: 'Stopped', ProfileExists: true, DesktopExists: true,
    AccountUuid: Name, Email: null, Health: 'ok', SubscriptionType: plan, Subtitle: '',
    Usage: { fiveHour: five, sevenDay: seven, fiveHourResetsAt: iso(start + fiveIn * HOUR), sevenDayResetsAt: iso(start + sevenIn * HOUR) },
    UsageHistory: [], Forecast: null, Spare: false, NoAutoSwitch: false, PlanCost: null, RenewalDay: null, Renewal: null,
    Locked: false, CodeShareOff: false, CliDefaults: { cwd: '', model: '', env: '' }, LastSignedInAt: iso(start - 9 * DAY),
    Label: null, Notes: '', Tags: [], Pinned: false, HasCodeCreds: true, ...extra
  });
  const curve = (...v) => v.map((fiveHour, i) => ({ at: iso(start - (v.length - i) * HOUR), fiveHour }));
  let accounts = [
    account('work', 'Work', '#8b5cf6', 'max', 88, 55, 1.4, 30, { Active: true, Status: 'Running', Forecast: { minutesToFull: 22, ratePerHour: 33, resetsFirst: false }, PlanCost: 100, Tags: ['work'], UsageHistory: curve(20, 28, 35, 44, 52, 61, 74, 88) }),
    account('personal', 'Personal', '#22c55e', 'pro', 12, 31, 3.1, 50, { PlanCost: 20, RenewalDay: new Date(start + 2 * DAY).getDate(), Tags: ['home'], UsageHistory: curve(30, 24, 18, 6, 0, 4, 8, 12) }),
    account('client', 'Client', '#38bdf8', 'max', 22, 40, 4.2, 90, { Locked: true, PlanCost: 100, Tags: ['work'], UsageHistory: curve(5, 9, 12, 14, 16, 19, 20, 22) }),
    account('side-project', 'Side project', '#f59e0b', 'pro', 4, 9, 2.2, 110, { Spare: true, PlanCost: 20, Notes: 'Weekend ideas', UsageHistory: curve(12, 8, 3, 0, 0, 2, 3, 4) })
  ];
  let settings = {
    version: 1, startWithWindows: true, startMinimizedToTray: false, autoSwitchEnabled: true, autoSwitchThreshold: 90,
    autoSwitchNotify: true, autoSwitchOnlyWhenStopped: true, autoSwitchSevenDayThreshold: 95, autoSwitchStrategy: 'most-room',
    backInAlertEnabled: true, forecastAlertEnabled: true, forecastAlertMinutes: 30, expiryAlertEnabled: true, telemetryEnabled: false,
    currencySymbol: '$', projectRules: [{ pattern: 'C:\\clients\\*', profile: 'client' }], usageAlertEnabled: true, usageAlertThreshold: 85,
    hotkeysEnabled: true, profileOrder: [], pinnedProfiles: [], wizardCompleted: true, lastBackupAt: iso(start - 2 * HOUR),
    backupSchedule: 'daily', backupKeep: 5, backupCloudDir: '', backupCloudPassword: '', trayUsageBadge: true, menuBarPercent: true,
    scheduleEnabled: true, scheduleText: 'Mon-Fri 09:00-18:00 => Work\nSat-Sun => Personal', lastScheduleKey: null, renewalReminderDays: 2,
    autoDownloadUpdates: true, codeShare: { claudeMd: true, settings: false, mcp: true, extras: false }, updateManifestUrl: ''
  };

  const find = (name) => accounts.find((a) => a.Name === name);
  const BACKUPS = 'C:\\Users\\you\\.claude-switch\\backups';
  const backup = (ago, kind, origin, mb, profile = null) => {
    const at = Date.now() - ago;
    const stamp = iso(at).slice(0, 19).replace(/:/g, '-');
    const name = `${profile ? `profile-${profile}` : 'profiles'}-${stamp}.zip`;
    return { name, path: `${BACKUPS}\\${name}`, size: Math.round(mb * 1048576), sizeMB: mb, mtime: iso(at), kind, profile, stamp, origin, label: profile ? `Account · ${profile}` : 'All accounts' };
  };
  let backups = [
    backup(2 * HOUR, 'full', 'auto', 6.2), backup(5 * HOUR, 'profile', 'manual', 2.1, 'work'),
    backup(26 * HOUR, 'full', 'auto', 6.1), backup(7 * DAY, 'full', 'safety', 6)
  ];

  const sessions = [
    ['work', 'C:\\projects\\website', 'Redesign the pricing page', 0.05],
    ['work', 'C:\\projects\\website', 'Fix the menu on small screens', 1],
    ['client', 'C:\\clients\\shop', 'Checkout form validation', 2],
    ['client', 'C:\\clients\\shop', 'Speed up product images', 4],
    ['personal', 'C:\\notes', 'Plan a week of dinners', 5],
    ['work', 'C:\\projects\\api', 'Write tests for the login endpoint', 6],
    ['side-project', 'C:\\projects\\game', 'Add a high score table', 7],
    ['personal', 'C:\\notes', 'Summarize my reading list', 9],
    ['work', 'C:\\projects\\api', 'Move the database to a new server', 12, true]
  ].map(([owner, cwd, title, ago, compacted], i) => {
    const id = `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`;
    const at = start - ago * DAY;
    const shown = find(owner).DisplayName;
    return { Id: `${id}.jsonl`, SessionId: id, Title: title, Path: cwd, Source: 'Code', Account: shown, Owner: owner, Instance: shown, At: iso(at), Date: new Date(at).toLocaleDateString(), Compacted: !!compacted, FullPath: `${cwd}\\${id}.jsonl`, Resumable: true };
  });

  /* ---------- answers ---------- */
  const room = (a) => 100 - Math.max(a.Usage ? a.Usage.fiveHour : 0, a.Usage ? a.Usage.sevenDay : 0);
  const health = () => ({
    ok: true, issueCount: 0,
    issues: accounts.filter((a) => a.Renewal && a.Renewal.daysLeft <= 3).map((a) => ({
      level: 'info', message: `${a.DisplayName}: plan renews ${a.Renewal.daysLeft ? `in ${a.Renewal.daysLeft} day${a.Renewal.daysLeft === 1 ? '' : 's'}` : 'today'}`
    }))
  });
  function status() {
    const nextRenewal = (day) => {
      const now = new Date(), at = (m) => new Date(now.getFullYear(), m, Math.min(day, new Date(now.getFullYear(), m + 1, 0).getDate()));
      const today = addDays(now, 0);
      const next = at(now.getMonth()) >= today ? at(now.getMonth()) : at(now.getMonth() + 1);
      return { daysLeft: Math.round((next - today) / DAY) };
    };
    for (const a of accounts) {
      a.Subtitle = a.Label || a.Notes || '';
      a.Renewal = a.RenewalDay ? nextRenewal(a.RenewalDay) : null;
    }
    const others = accounts.filter((a) => !a.Active && a.Usage && !a.NoAutoSwitch).sort((a, b) => a.Spare - b.Spare || room(b) - room(a));
    const auto = others.find((a) => !a.Locked);
    const active = accounts.find((a) => a.Active);
    return {
      Managed: true, ClaudeRunning: !!active && active.Status === 'Running', ActiveProfile: active ? active.Name : null,
      Profiles: accounts, Version: VERSION, Settings: settings,
      Capacity: { room: null, accounts: accounts.length, measured: accounts.length, available: accounts.length, limited: 0, nextFree: null },
      BestNext: others[0] ? others[0].Name : null, AutoNext: auto ? auto.Name : null,
      HealthSummary: health()
    };
  }

  const dayKey = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
  const monday = (d) => addDays(d, -((d.getDay() + 6) % 7));
  /** Five-hour peaks per weekday: this week, last week and the week before. */
  const PEAKS = {
    work: [[72, 95, 88, 64, 91, 20, 35], [60, 70, 55, 80, 40, 10, 0], [55, 62, 70, 48, 66, 0, 12]],
    client: [[30, 42, 55, 38, 22, 0, 0], [50, 45, 60, 30, 20, 5, 0], [20, 35, 25, 40, 30, 0, 0]],
    personal: [[10, 5, 12, 18, 9, 46, 31], [5, 5, 20, 0, 0, 60, 40], [8, 0, 10, 0, 15, 52, 44]],
    'side-project': [[0, 12, 4, 0, 0, 25, 18], [0, 0, 0, 8, 0, 30, 22], [0, 0, 0, 0, 0, 14, 28]]
  };
  const WEEKLY = { work: [78, 66, 59], client: [40, 46, 33], personal: [31, 31, 36], 'side-project': [9, 14, 11] };
  function report(week) {
    const now = new Date();
    const thisMonday = monday(now);
    let first = thisMonday;
    if (/^\d{4}-\d{2}-\d{2}$/.test(week || '')) {
      const [y, m, d] = week.split('-').map(Number);
      first = monday(new Date(y, m - 1, d));
    }
    const back = Math.min(2, Math.max(0, Math.round((thisMonday - first) / (7 * DAY))));
    first = addDays(thisMonday, -7 * back);
    const today = dayKey(now);
    const days = Array.from({ length: 7 }, (_, i) => dayKey(addDays(first, i)));
    const values = (name, w) => (PEAKS[name] || [])[w] || null;
    const counted = days.filter((d) => d <= today).length;
    // This week climbs to today's live number, earlier weeks to their final one.
    const reach = back === 0 ? counted : 7;
    const total = (w, n) => Object.keys(PEAKS).reduce((s, k) => s + (values(k, w) || []).slice(0, n).reduce((a, b) => a + b, 0), 0);
    const profiles = accounts.map(({ Name: name }) => {
      const v = values(name, back);
      const live = find(name).Usage;
      const seven = v ? (back === 0 && live ? live.sevenDay : WEEKLY[name][back]) : 0;
      const list = days.map((date, i) => {
        const known = v && date <= today;
        return { date, fiveHourMax: known ? v[i] : null, sevenDayMax: known ? Math.round((seven * (i + 1)) / reach) : null, samples: known ? 5 : 0 };
      });
      const seen = list.filter((d) => d.samples);
      const before = values(name, back + 1);
      return {
        name, days: list,
        peakFiveHour: seen.length ? Math.max(...seen.map((d) => d.fiveHourMax)) : null,
        peakSevenDay: seen.length ? Math.max(...seen.map((d) => d.sevenDayMax)) : null,
        avgFiveHour: seen.length ? seen.reduce((s, d) => s + d.fiveHourMax, 0) / seen.length : null,
        activeDays: seen.length,
        lastWeekAvgFiveHour: before ? before.reduce((a, b) => a + b, 0) / 7 : null,
        lastWeekPeakSevenDay: before ? WEEKLY[name][back + 1] : null
      };
    });
    const now2 = total(back, counted);
    const last = back < 2 ? total(back + 1, counted) : 0;
    return {
      ok: true, earliest: dayKey(addDays(thisMonday, -14)), weekStart: days[0], weekEnd: days[6], days, profiles,
      comparison: { previousWeekStart: dayKey(addDays(first, -7)), daysCompared: counted, thisWeek: now2, lastWeek: last, changePct: last ? Math.round(((now2 - last) / last) * 100) : null },
      calendar: days.map((date, i) => {
        const top = profiles.filter((p) => p.days[i].samples).sort((a, b) => b.days[i].fiveHourMax - a.days[i].fiveHourMax)[0];
        return { date, hottest: top ? { name: top.name, fiveHourMax: top.days[i].fiveHourMax, sevenDayMax: top.days[i].sevenDayMax } : null };
      }),
      note: null, current: back === 0
    };
  }

  const get = {
    status, settings: () => settings, sessions: () => ({ sessions }),
    backups: () => ({ lastBackupAt: settings.lastBackupAt, dir: BACKUPS, items: backups }),
    health: () => (status(), health()),
    version: () => ({ version: VERSION, name: 'Claude Switcher', platform: 'win32', arch: 'x64', osName: 'Windows 11', electron: null, node: null, dataDir: 'C:\\Users\\you\\.claude-switch', lastBackupAt: settings.lastBackupAt }),
    'usage-report': (q) => report(q.get('week')),
    'code-setup': () => ({ source: { dir: 'C:\\Users\\you\\.claude', claudeMd: true, settings: true, mcpServers: 2, extras: ['commands', 'skills'] }, share: settings.codeShare }),
    'session-search': (q) => {
      const text = (q.get('q') || '').toLowerCase();
      return {
        query: text,
        results: sessions.filter((s) => `${s.Title} ${s.Path}`.toLowerCase().includes(text)).map((s) => ({
          id: s.SessionId, profile: s.Owner, title: s.Title, cwd: s.Path, date: s.At, hits: 1, snippet: s.Title, role: 'user', resumable: true
        }))
      };
    }
  };

  /* ---------- windows outside the app (folder picker, Windows Hello, terminal) ---------- */
  const el = (tag, cls, text) => { const n = document.createElement(tag); n.className = cls || ''; if (text) n.textContent = text; return n; };
  let closePanel = null;
  /** A small window over the app. Resolves with the picked value, or null when closed. */
  function panel(title, help, fill, buttons = []) {
    if (closePanel) closePanel();
    return new Promise((resolve) => {
      const back = el('div', 'modal-backdrop');
      back.id = 'previewWindow';
      back.style.zIndex = 9999;
      const box = el('div', 'modal modal-sm');
      box.setAttribute('role', 'dialog');
      box.setAttribute('aria-label', title);
      const head = el('div', 'modal-header');
      const x = el('button', 'icon-btn modal-close', '✕');
      x.type = 'button';
      x.setAttribute('aria-label', 'Close');
      head.append(el('h2', '', title), x);
      box.append(head, el('p', 'help', help));
      const done = (v) => { back.remove(); closePanel = null; document.removeEventListener('keydown', onKey, true); resolve(v); };
      const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); done(null); } };
      closePanel = () => done(null);
      x.onclick = () => done(null);
      back.onclick = (e) => { if (e.target === back) done(null); };
      document.addEventListener('keydown', onKey, true);
      if (fill) box.append(fill(done));
      if (buttons.length) {
        const foot = el('div', 'modal-footer');
        buttons.forEach(([label, value, main]) => {
          const b = el('button', `btn ${main ? 'btn-primary' : 'btn-ghost'}`, label);
          b.type = 'button';
          b.onclick = () => done(value);
          foot.append(b);
        });
        box.append(foot);
      }
      back.append(box);
      document.body.append(back);
      (box.querySelector('.btn-primary, .preview-pick') || x).focus({ preventScroll: true });
    });
  }
  const choose = (title, list) => panel(title, 'Sample files for this preview. The app opens the normal Windows picker.', (done) => {
    const wrap = el('div');
    wrap.style.cssText = 'display:grid;gap:8px';
    list.forEach((path) => {
      const b = el('button', 'btn btn-ghost preview-pick', path);
      b.type = 'button';
      b.style.cssText = 'justify-content:flex-start;text-align:left;white-space:normal;height:auto;min-height:40px;overflow-wrap:anywhere';
      b.onclick = () => done(path);
      wrap.append(b);
    });
    return wrap;
  });
  const FOLDERS = ['C:\\projects\\website', 'C:\\projects\\api', 'C:\\clients\\shop', 'C:\\notes'];
  const terminal = (a, cwd, line) => void panel('Claude Code', 'The app opens this in a real terminal window.', () => {
    const pre = el('pre');
    pre.style.cssText = 'margin:0;padding:16px;border-radius:10px;background:#141416;color:#e8e6e3;font:13px/1.7 Consolas,monospace;white-space:pre-wrap;overflow-wrap:anywhere';
    pre.textContent = `${cwd}> claude${line ? ' --resume' : ''}\n\nAccount   ${a.DisplayName}\nFolder    ${cwd}${line ? `\nResumed   ${line}` : ''}\n\n> _`;
    return pre;
  }, [['Close', null, true]]);
  const unlocked = new Set();
  async function unlock(a, action) {
    if (!a.Locked || unlocked.has(a.Name)) return;
    const ok = await panel('Windows Hello', `${action} “${a.DisplayName}”. The app asks for your face, fingerprint or PIN here. This preview needs neither.`, null, [['Cancel', false], ['Verify', true, true]]);
    if (!ok) throw new Error(`“${a.DisplayName}” stays locked`);
    unlocked.add(a.Name);
  }
  const homeOf = (a) => (a.CliDefaults && a.CliDefaults.cwd) || 'C:\\Users\\you';
  const baseName = (p) => String(p).split('\\').pop();

  const rename = { label: 'Label', notes: 'Notes', color: 'Color', displayName: 'DisplayName', spare: 'Spare', noAutoSwitch: 'NoAutoSwitch', planCost: 'PlanCost', renewalDay: 'RenewalDay', codeShareOff: 'CodeShareOff', locked: 'Locked', cli: 'CliDefaults' };
  const need = (name) => { const a = find(name); if (!a) throw new Error(`No account named “${name}”.`); return a; };
  const addBackup = (profile) => {
    const b = backup(0, profile ? 'profile' : 'full', 'manual', profile ? 2.1 : 6.3, profile || null);
    backups = [b, ...backups.filter((x) => x.name !== b.name)];
    if (!profile) settings = { ...settings, lastBackupAt: b.mtime };
    return { ok: true, path: b.path, name: b.name, sizeMB: b.sizeMB };
  };
  const post = {
    switch: async ({ name }) => {
      const next = need(name);
      await unlock(next, 'Switch to');
      await wait(1100);
      accounts.forEach((a) => { a.Active = a === next; a.Status = a === next ? 'Running' : 'Stopped'; });
      if (parent !== window) parent.postMessage({ csSwitched: true }, location.origin); // the website offers the download now
      return { ok: true };
    },
    stop: async () => { await wait(500); accounts.forEach((a) => { a.Status = 'Stopped'; }); return { ok: true }; },
    settings: (patch) => (settings = { ...settings, ...patch }),
    meta: (body) => {
      const a = need(body.name);
      for (const [k, v] of Object.entries(body)) if (rename[k]) a[rename[k]] = v;
      if (body.tags !== undefined) a.Tags = (Array.isArray(body.tags) ? body.tags : String(body.tags).split(',')).map((t) => t.trim()).filter(Boolean);
      return { ok: true };
    },
    pin: ({ name, pinned }) => { need(name).Pinned = !!pinned; accounts.sort((a, b) => b.Pinned - a.Pinned); return { ok: true }; },
    reorder: ({ order }) => { accounts.sort((a, b) => order.indexOf(a.Name) - order.indexOf(b.Name)); return { ok: true }; },
    rename: ({ name, newName }) => {
      if (!/^[\w-]+$/.test(newName || '')) throw new Error('Use letters, numbers, _ or - only.');
      if (find(newName)) throw new Error(`“${newName}” already exists.`);
      const a = need(name);
      a.Name = newName; a.DisplayName = newName;
      return { ok: true };
    },
    remove: ({ name }) => {
      if (need(name).Active) throw new Error('Switch to another account before removing this one.');
      accounts = accounts.filter((a) => a.Name !== name);
      return { ok: true };
    },
    create: async ({ name, source, color }) => {
      if (find(name)) throw new Error(`“${name}” already exists.`);
      await wait(700);
      accounts.push(account(name, name, color, 'pro', 0, 0, 5, 160));
      return { ok: true };
    },
    backup: async ({ name, profile } = {}) => { await wait(900); return addBackup(name || profile); },
    'delete-backup': (body) => { const f = body.file || body.name; backups = backups.filter((b) => b.name !== f); return { ok: true }; },
    'wizard-complete': () => ({ ok: true }),
    'health-fix': () => ({ ok: true, note: 'Fixed' }),
    'launch-cli': async ({ name }) => { const a = need(name); await unlock(a, 'Open Claude Code for'); terminal(a, homeOf(a)); return { ok: true, profile: name }; },
    'session-resume': async ({ id, profile }) => {
      const s = sessions.find((x) => x.SessionId === id);
      const a = need(profile || s.Owner);
      await unlock(a, 'Open Claude Code for');
      terminal(a, s.Path, s.Title);
      return { ok: true, profile: a.Name, copied: a.Name !== s.Owner };
    },
    'transfer-sessions': async ({ target, ids }) => {
      const a = need(target);
      await wait(600);
      const picked = sessions.filter((s) => ids.includes(s.SessionId) || ids.includes(s.Id));
      const fresh = picked.filter((s) => !sessions.some((x) => x.SessionId === s.SessionId && x.Owner === target));
      sessions.unshift(...fresh.map((s) => ({ ...s, Owner: target, Account: a.DisplayName, Instance: a.DisplayName })));
      return { ok: true, transferred: fresh.length, note: `Copied ${fresh.length} conversation${fresh.length === 1 ? '' : 's'} to ${a.DisplayName}` };
    },
    'export-profile': async ({ name }) => { await unlock(need(name), 'Back up'); await wait(700); return addBackup(name); },
    'share-pack': async ({ name, password }) => {
      await unlock(need(name), 'Export');
      await wait(900);
      return { ok: true, encrypted: !!password, sizeMB: 2.2, path: `${BACKUPS}\\${name}.${password ? 'cspack' : 'zip'}` };
    },
    'backup-preview': async ({ file }) => {
      const b = backups.find((x) => x.name === file);
      await wait(400);
      const names = b.profile ? [b.profile] : accounts.map((a) => a.Name);
      return {
        valid: true, problems: [], zipBytes: b.size,
        profiles: names.map((name, i) => ({ name, email: null, label: null, files: 38 + i * 7, bytes: Math.round(b.size / names.length), hasCodeCreds: true, issues: [], current: { exists: !!find(name) } }))
      };
    },
    'restore-backup': async ({ file, profiles }) => {
      const b = backups.find((x) => x.name === file);
      if (accounts.some((a) => a.Status === 'Running')) throw new Error('Stop Claude first, then restore.');
      await wait(900);
      backups = [backup(0, 'full', 'safety', 6.3), ...backups];
      return { ok: true, restored: profiles || (b.profile ? [b.profile] : accounts.map((a) => a.Name)) };
    },
    'import-backup': async ({ path }) => {
      await wait(700);
      const b = { ...backup(0, 'full', 'imported', 4.8), name: baseName(path) };
      backups = [b, ...backups.filter((x) => x.name !== b.name)];
      return { ok: true, restored: [] };
    },
    'move-export': async () => {
      for (const a of accounts) await unlock(a, 'Export');
      await wait(1200);
      return { ok: true, sizeMB: 9.4, path: `${BACKUPS}\\Claude-Switcher-Move.cspack` };
    },
    'move-import': async () => {
      await wait(1200);
      if (!find('laptop')) accounts.push(account('laptop', 'Laptop', '#ec4899', 'pro', 0, 3, 5, 140));
      return { ok: true, note: 'Imported 1 account, settings and rules' };
    },
    feedback: () => { throw new Error('This is a preview, so nothing was sent. Use Contact on the website.'); }
  };

  const json = (data, code = 200) => new Response(JSON.stringify(data), { status: code, headers: { 'Content-Type': 'application/json' } });
  window.fetch = async (input, options = {}) => {
    const url = new URL(typeof input === 'string' ? input : input.url, location.href);
    const name = url.pathname.replace(/^.*\/api\//, '');
    await wait(60);
    try {
      if ((options.method || 'GET') === 'GET') return get[name] ? json(copy(get[name](url.searchParams))) : json({ error: PREVIEW_ONLY }, 404);
      if (!post[name]) return json({ error: PREVIEW_ONLY }, 400);
      return json(copy(await post[name](JSON.parse(options.body || '{}'))));
    } catch (err) {
      return json({ error: err.message }, 400);
    }
  };

  /* ---------- desktop bridge ---------- */
  let cliInstalled = false;
  window.claudeSwitcher = {
    isDesktop: true, platform: 'win32', getVersion: async () => VERSION,
    minimize: () => tell({ csWin: 'min' }), maximize: () => tell({ csWin: 'max' }), close: () => tell({ csWin: 'min' }),
    checkUpdate: async () => { await wait(600); return { ok: true, updateAvailable: false, currentVersion: VERSION }; },
    openCliInFolder: async (name) => {
      const cwd = await choose('Choose a project folder', FOLDERS);
      if (!cwd) return null;
      const hit = (p) => new RegExp(`^${p.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`, 'i').test(cwd);
      const rule = name ? null : (settings.projectRules || []).find((x) => hit(x.pattern)) || null;
      const a = need(name || (rule ? rule.profile : accounts.find((x) => x.Active).Name));
      await unlock(a, 'Open Claude Code for');
      terminal(a, cwd);
      return { profile: a.DisplayName, rule };
    },
    openDirectoryDialog: (o = {}) => choose(o.title || 'Choose a folder', /cloud/i.test(o.title || '') ? ['C:\\Users\\you\\OneDrive\\Claude backups', 'C:\\Users\\you\\Google Drive\\Claude backups'] : FOLDERS),
    openZipDialog: (o = {}) => choose(o.title || 'Choose a backup', /cspack\)/.test(o.title || '') ? ['C:\\Users\\you\\Downloads\\Claude-Switcher-Move.cspack'] : ['C:\\Users\\you\\Downloads\\old-laptop-backup.zip', 'C:\\Users\\you\\Downloads\\team-account.zip']),
    openPath: async (path) => void (await panel('Folder', 'The app opens this folder in File Explorer.', () => { const c = el('code', '', path); c.style.overflowWrap = 'anywhere'; return c; }, [['Close', null, true]])),
    cliStatus: async () => ({ installed: cliInstalled, onPath: true, dir: 'C:\\Users\\you\\.claude-switch\\bin' }),
    installCli: async () => { cliInstalled = true; return { installed: true }; },
    uninstallCli: async () => { cliInstalled = false; return { installed: false }; },
    lockAvailable: async () => ({ available: true, method: 'Windows Hello' }),
    telemetryInfo: async () => ({ installId: 'preview0' }),
    refreshTray: async () => {}, pendingUpdate: async () => null
  };
  window.open = () => null;
  document.addEventListener('click', (e) => {
    const a = e.target.closest && e.target.closest('a[href^="http"]');
    if (a) { a.target = '_blank'; a.rel = 'noopener'; }
  }, true);
  // Buttons whose errors are not shown as a message in the app itself.
  window.addEventListener('unhandledrejection', (e) => {
    if (!e.reason || e.reason.message !== PREVIEW_ONLY) return;
    e.preventDefault();
    const t = document.getElementById('toast');
    if (!t) return;
    t.textContent = PREVIEW_ONLY;
    t.classList.remove('hidden');
    setTimeout(() => t.classList.add('hidden'), 3500);
  });

  /* ---------- the website picks a page ---------- */
  const NAV = { accounts: 'navAccounts', sessions: 'btnSessions', report: 'btnWeeklyReport', backups: 'btnBackup', health: 'btnHealth', settings: 'btnSettings', folder: 'btnCliFolder', about: 'btnAbout' };
  const go = (page) => {
    const b = document.getElementById(NAV[page]);
    if (!b) return;
    if (closePanel) closePanel();
    document.querySelectorAll('.modal-backdrop:not(.hidden) [data-close]').forEach((x) => x.click());
    if (page === 'folder') document.getElementById('navAccounts').click();
    b.click();
  };
  window.addEventListener('message', (e) => {
    if (e.origin === location.origin && e.data && e.data.csPage) go(e.data.csPage);
  });
  const tell = (msg) => { if (parent !== window) parent.postMessage(msg, location.origin); };
  document.addEventListener('click', (e) => { if (e.isTrusted) tell({ csUsed: true }); });
  window.addEventListener('load', async () => {
    const page = new URLSearchParams(location.search).get('page');
    for (let i = 0; i < 50 && !document.querySelector('.instance-row'); i++) await wait(100);
    await wait(250);
    if (page) go(page);
    tell({ csReady: true });
    // One hint, once: a ring around the button to try first.
    if (!page) {
      const first = '.cs-hint .row-btn[aria-label="Switch to Personal"]';
      const css = document.createElement('style');
      css.textContent = `@keyframes cs-hint{from{box-shadow:0 0 0 0 rgba(217,119,87,.65)}to{box-shadow:0 0 0 14px rgba(217,119,87,0)}}${first}{outline:2px solid #d97757;outline-offset:2px;animation:cs-hint 1.4s ease-out 2}@media (prefers-reduced-motion:reduce){${first}{animation:none}}`;
      document.head.append(css);
      document.body.classList.add('cs-hint');
      document.addEventListener('click', () => document.body.classList.remove('cs-hint'), { once: true });
    }
  });
})();
