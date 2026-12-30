(() => {
  const COLORS = ['#8b5cf6', '#22c55e', '#eab308', '#38bdf8', '#f97316', '#ef4444', '#b91c1c', '#14b8a6'];

  const state = {
    status: null,
    sessions: [],
    hideCompacted: false,
    selectedColor: COLORS[0],
    menuProfile: null,
    busy: false,
    promptResolver: null,
    confirmResolver: null,
    dragName: null,
    searchQuery: '',
    backups: [],
    backupsFilter: 'all',
    backupsFocusProfile: null,
    tagFilter: null,
    sessionAccount: null,
    sessionPicked: new Set(),
    sessionOpen: new Set(),
    settingsSection: 'general',
    week: '',
    accountProfile: null,
    previewResolver: null
  };

  const $ = (id) => document.getElementById(id);
  const { until, isExpired } = window.CSFormat;

  function findProfile(name) {
    return ((state.status && state.status.Profiles) || []).find((x) => x.Name === name) || null;
  }

  function toast(msg) {
    const el = $('toast');
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => el.classList.add('hidden'), 2800);
  }

  function setBusy(on, text) {
    state.busy = on;
    $('loadingPopover').classList.toggle('hidden', !on);
    if (text) $('busyText').textContent = text;
  }

  async function api(path, options = {}) {
    const res = await fetch(path, {
      headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
      ...options
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || (data && data.ok === false)) {
      const err = new Error(data.error || (res.ok ? 'Action failed' : `Request failed (${res.status})`));
      err.code = data.code || null;
      throw err;
    }
    return data;
  }

  /** Health summary: its `ok` means "healthy", not "request worked", so don't treat ok:false as an error. */
  async function getHealth() {
    const res = await fetch('/api/health');
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
    return data;
  }

  const isPasswordError = (err) =>
    err && (err.code === 'PASSWORD_REQUIRED' || err.code === 'PASSWORD_WRONG');

  /**
   * Runs fn(password); when the server says the pack is password-protected
   * (or the password was wrong), asks for it and tries again.
   */
  async function withPackPassword(fn) {
    let password = '';
    for (;;) {
      try {
        return await fn(password);
      } catch (err) {
        if (!isPasswordError(err)) throw err;
        setBusy(false);
        const entered = await askPrompt({
          title: 'Password-protected pack',
          help: err.code === 'PASSWORD_WRONG' ? 'Wrong password — try again.' : 'Enter the password this pack was exported with.',
          value: '',
          password: true,
          okText: 'Unlock'
        });
        if (entered === null || entered === '') return null;
        password = entered;
        setBusy(true, 'Unlocking pack…');
      }
    }
  }

  function applyTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem('cs-theme', theme);
    $('themeIcon').textContent = theme === 'dark' ? '☀' : '☾';
  }

  // Sidebar items open as pages in the main area; everything else is a dialog on top.
  const PAGES = {
    accountsPage: 'navAccounts',
    sessionsModal: 'btnSessions',
    weeklyModal: 'btnWeeklyReport',
    backupsModal: 'btnBackup',
    healthModal: 'btnHealth',
    settingsModal: 'btnSettings'
  };
  let currentPage = 'accountsPage';

  function showPage(id) {
    const changed = id !== currentPage;
    currentPage = id;
    for (const [page, nav] of Object.entries(PAGES)) {
      const on = page === id;
      $(page).classList.toggle('hidden', !on);
      $(nav).classList.toggle('active', on);
      if (on) $(nav).setAttribute('aria-current', 'page');
      else $(nav).removeAttribute('aria-current');
    }
    document.querySelector('.app-footer').classList.toggle('hidden', id !== 'accountsPage');
    if (changed) document.querySelector('.app-main').scrollTop = 0;
  }

  function openModal(id) {
    if (PAGES[id]) showPage(id);
    else $(id).classList.remove('hidden');
  }
  function closeModal(id) {
    if (!PAGES[id]) $(id).classList.add('hidden');
    else if (currentPage === id) showPage('accountsPage');
  }

  // Most settings save as soon as they change. Rules and the password wait for their Save button,
  // so a half-typed line never takes effect.
  const TYPED_SETTINGS = { setScheduleText: 'btnScheduleSave', setProjectRules: 'btnRulesSave', setCloudPassword: 'btnPasswordSave' };
  const typedSaved = {};
  const typedDirty = (id) => $(id).value !== (typedSaved[id] || '');
  const settingsDirty = () => currentPage === 'settingsModal' && Object.keys(TYPED_SETTINGS).some(typedDirty);
  function refreshDirty() {
    for (const [id, btn] of Object.entries(TYPED_SETTINGS)) {
      $(btn).parentElement.classList.toggle('on', typedDirty(id));
    }
  }
  function markTypedSaved(...ids) {
    (ids.length ? ids : Object.keys(TYPED_SETTINGS)).forEach((id) => {
      typedSaved[id] = $(id).value;
    });
    refreshDirty();
  }

  function askPrompt({ title, help, value, password = false, okText = 'Save' }) {
    return new Promise((resolve) => {
      state.promptResolver = resolve;
      $('promptTitle').textContent = title || 'Edit';
      $('promptHelp').textContent = help || '';
      $('promptInput').type = password ? 'password' : 'text';
      $('promptInput').value = value || '';
      $('btnPromptOk').textContent = okText;
      openModal('promptModal');
      setTimeout(() => $('promptInput').focus(), 50);
    });
  }

  function askConfirm({ title, text, okText = 'OK' }) {
    return new Promise((resolve) => {
      state.confirmResolver = resolve;
      $('confirmTitle').textContent = title || 'Confirm';
      $('confirmText').textContent = text || '';
      $('btnConfirmOk').textContent = okText;
      openModal('confirmModal');
    });
  }

  function renderColorPicker() {
    const row = $('colorRow');
    row.innerHTML = '';
    COLORS.forEach((c) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'color-choice' + (c === state.selectedColor ? ' selected' : '');
      btn.style.setProperty('--c', c);
      btn.addEventListener('click', () => {
        state.selectedColor = c;
        renderColorPicker();
      });
      row.appendChild(btn);
    });
  }

  function updateCreateHelp() {
    const source = $('createSource').value;
    const zipMode = source === 'zip';
    $('createZipBlock').classList.toggle('hidden', !zipMode);
    $('includeCodeRow').classList.toggle('hidden', zipMode);
    if (source === 'import') {
      $('createHelp').textContent =
        'Clones your currently logged-in Claude Desktop data into this new account (same sign-in copied).';
      $('btnCreateSubmit').textContent = 'Clone';
    } else if (zipMode) {
      $('createHelp').textContent =
        'Creates this account from a backup or share-pack zip (this PC or another laptop), restores login data into it, then switches so you can keep working. Stop Claude first if it is running.';
      $('btnCreateSubmit').textContent = 'Create from zip';
    } else {
      $('createHelp').textContent =
        'Creates an empty account and opens Claude so you can sign in with another account.';
      $('btnCreateSubmit').textContent = 'Create';
    }
  }

  function sparkline(history) {
    if (!Array.isArray(history) || history.length < 2) return '';
    const vals = history
      .map((h) => (typeof h.fiveHour === 'number' ? h.fiveHour : null))
      .filter((v) => v !== null);
    if (vals.length < 2) return '';
    const w = 72;
    const h = 18;
    const max = Math.max(100, ...vals);
    const step = w / (vals.length - 1);
    const points = vals
      .map((v, i) => `${(i * step).toFixed(1)},${(h - (v / max) * (h - 2) - 1).toFixed(1)}`)
      .join(' ');
    return `<svg class="usage-spark" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" aria-hidden="true"><polyline fill="none" stroke="currentColor" stroke-width="1.5" points="${points}" /></svg>`;
  }

  /** Compact age for sidebar badges: "now", "3h", "2d". */
  function shortAgo(at) {
    const mins = Math.floor((Date.now() - new Date(at).getTime()) / 60000);
    if (!Number.isFinite(mins)) return '';
    if (mins < 1) return 'now';
    if (mins < 60) return `${mins}m`;
    if (mins < 48 * 60) return `${Math.floor(mins / 60)}h`;
    return `${Math.floor(mins / 1440)}d`;
  }

  function renderSidebar() {
    $('navAccountCount').textContent = ((state.status && state.status.Profiles) || []).length || '';
  }

  // The sidebar shrinks to icons when the user asks, or when the window is too narrow for it.
  const narrowWindow = window.matchMedia('(max-width: 940px)');
  function applySidebar() {
    const collapsed = narrowWindow.matches || localStorage.getItem('cs-sidebar') === 'collapsed';
    document.body.classList.toggle('side-collapsed', collapsed);
    const btn = $('btnSidebar');
    btn.classList.toggle('hidden', narrowWindow.matches);
    const label = collapsed ? 'Open menu' : 'Collapse menu';
    btn.title = `${label} (${document.body.classList.contains('is-mac') ? '⌘B' : 'Ctrl+B'})`;
    btn.setAttribute('aria-label', label);
    btn.setAttribute('aria-expanded', String(!collapsed));
  }

  function formatBackupMeta(settings) {
    const el = $('backupMeta');
    if (!el) return;
    const at = settings && settings.lastBackupAt;
    const badge = $('navBackup');
    badge.textContent = at ? shortAgo(at) : 'None yet';
    badge.className = 'nav-badge' + (at ? '' : ' warn');
    if (!at) {
      el.textContent = 'Last backup: Never';
      return;
    }
    const d = new Date(at);
    el.textContent = `Last backup: ${d.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}`;
  }

  function updateHealthChip(summary) {
    const el = $('navHealth');
    const n = (summary && summary.issueCount) || 0;
    if (!summary) {
      el.textContent = '—';
      el.className = 'nav-badge';
    } else if (summary.ok && !n) {
      el.textContent = 'OK';
      el.className = 'nav-badge ok';
    } else {
      el.textContent = summary.ok ? `${n} warn` : `${n} issue${n === 1 ? '' : 's'}`;
      el.className = `nav-badge ${summary.ok ? 'warn' : 'bad'}`;
    }
  }

  function usageLevel(pct) {
    if (pct >= 90) return 'hot';
    if (pct >= 75) return 'warn';
    return '';
  }

  function usageMeter(label, pct, resetsAt) {
    const value = Math.max(0, Math.min(100, Math.round(pct)));
    const cls = usageLevel(value);
    const left = until(resetsAt);
    const resetText = left ? `resets in ${left}` : '';
    const resetTitle = resetsAt ? ` · resets ${new Date(resetsAt).toLocaleString()}` : '';
    return `
      <div class="usage-meter ${cls}" title="${label} ${value}%${resetTitle}">
        <div class="usage-meter-head">
          <span class="usage-meter-label">${label}</span>
          <span class="usage-meter-pct">${value}%</span>
        </div>
        <div class="usage-meter-track">
          <div class="usage-meter-fill" style="width:${value}%"></div>
        </div>
        ${resetText ? `<div class="usage-meter-reset">${resetText}</div>` : ''}
      </div>
    `;
  }

  function usagePills(usage) {
    if (!usage) return '';
    const meters = [];
    if (typeof usage.fiveHour === 'number') {
      meters.push(usageMeter('5h', usage.fiveHour, usage.fiveHourResetsAt));
    }
    if (typeof usage.sevenDay === 'number') {
      meters.push(usageMeter('7d', usage.sevenDay, usage.sevenDayResetsAt));
    }
    if (!meters.length) return '';
    return `<div class="usage-bar">${meters.join('')}</div>`;
  }

  /** "Full in ~40 min" when the current pace hits 100% before the window resets. */
  function forecastLine(p) {
    const f = p.Forecast;
    if (!f || f.resetsFirst) return '';
    const minutes = f.minutesToFull;
    if (!(minutes >= 0) || minutes > 300) return '';
    const cls = minutes <= 30 ? 'hot' : minutes <= 90 ? 'warn' : '';
    const text = `5h full in ~${window.CSFormat.formatDuration(minutes * 60000)} at this pace`;
    return `<div class="usage-forecast ${cls}" title="About ${f.ratePerHour}% per hour">${text}</div>`;
  }

  function allTags() {
    const seen = new Map();
    for (const p of (state.status && state.status.Profiles) || []) {
      for (const t of p.Tags || []) {
        const key = t.toLowerCase();
        if (!seen.has(key)) seen.set(key, t);
      }
    }
    return [...seen.values()].sort((a, b) => a.localeCompare(b));
  }

  function renderTagFilter() {
    const box = $('tagFilter');
    const tags = allTags();
    const hasSpare = ((state.status && state.status.Profiles) || []).some((p) => p.Spare);
    if (state.tagFilter && state.tagFilter !== ':spare' && !tags.some((t) => t.toLowerCase() === state.tagFilter)) {
      state.tagFilter = null;
    }
    if (!tags.length && !hasSpare) {
      box.classList.add('hidden');
      box.innerHTML = '';
      return;
    }
    box.classList.remove('hidden');
    box.innerHTML = '';
    const add = (label, value) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'tag-filter-chip' + (state.tagFilter === value ? ' active' : '');
      btn.textContent = label;
      btn.addEventListener('click', () => {
        state.tagFilter = state.tagFilter === value || value === null ? null : value;
        renderTagFilter();
        renderInstances();
      });
      box.appendChild(btn);
    };
    add('All', null);
    tags.forEach((t) => add(`#${t}`, t.toLowerCase()));
    if (hasSpare) add('Spare', ':spare');
  }

  function filteredProfiles() {
    let profiles = (state.status && state.status.Profiles) || [];
    if (state.tagFilter === ':spare') {
      profiles = profiles.filter((p) => p.Spare);
    } else if (state.tagFilter) {
      profiles = profiles.filter((p) => (p.Tags || []).some((t) => t.toLowerCase() === state.tagFilter));
    }
    const q = (state.searchQuery || '').toLowerCase().trim();
    if (!q) return profiles;
    return profiles.filter((p) => {
      const hay = [
        p.Name,
        p.DisplayName,
        p.Label,
        p.Notes,
        p.Email,
        p.Subtitle,
        ...(p.Tags || [])
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    });
  }

  const nameOf = (p) => p.DisplayName || p.Name;

  /** The account's own color, or a steady one picked from its name. */
  function accountColor(p) {
    if (/^#[0-9a-f]{6}$/i.test(p.Color || '')) return p.Color;
    let h = 0;
    for (const c of p.Name) h = (h * 31 + c.charCodeAt(0)) >>> 0;
    return COLORS[h % COLORS.length];
  }

  /** Black or white, whichever reads better on the color. */
  function inkOn(hex) {
    const [red, green, blue] = [1, 3, 5].map((i) => {
      const v = parseInt(hex.slice(i, i + 2), 16) / 255;
      return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * red + 0.7152 * green + 0.0722 * blue > 0.179 ? '#141414' : '#fff';
  }

  /** "Max plan · azizul@…": plan first, then the label, note or email. */
  function accountLine(p) {
    const plan = p.SubscriptionType ? `${p.SubscriptionType[0].toUpperCase()}${p.SubscriptionType.slice(1)} plan` : '';
    let sub = p.Subtitle || '';
    if (sub === p.AccountUuid || sub.toLowerCase() === plan.toLowerCase()) sub = '';
    const parts = [plan, sub].filter(Boolean);
    if (p.Active) parts.push(p.Status === 'Running' ? 'Claude is open' : 'Claude is closed');
    return parts.join(' · ') || (isExpired(p) ? '' : 'Signed in');
  }

  function renewsText(p) {
    const d = p.Renewal.daysLeft;
    return d === 0 ? 'today' : d === 1 ? 'tomorrow' : `in ${d} days`;
  }

  function renderCapacity() {
    const cap = state.status && state.status.Capacity;
    const show = cap && typeof cap.room === 'number' && (cap.accounts || 0) >= 2;
    const parts = [];
    if (show) {
      parts.push(`${cap.room}% room left across ${cap.measured} account${cap.measured === 1 ? '' : 's'}`);
      if (cap.limited) parts.push(`${cap.limited} at the limit`);
      if (cap.nextFree) {
        const t = until(cap.nextFree.at);
        parts.push(`${cap.nextFree.name} frees up ${t ? `in ${t}` : 'soon'}`);
      }
    }
    $('capacityMeta').textContent = parts.join(' · ');
  }

  /** When the active account is nearly full, point to the one with the most room. */
  function renderSuggestion() {
    const st = state.status || {};
    const active = (st.Profiles || []).find((p) => p.Active);
    const box = $('suggestBar');
    box.classList.add('hidden');
    if (!active || !active.Usage || (st.Profiles || []).length < 2) return;
    const s = st.Settings || {};
    const five = Number(active.Usage.fiveHour) || 0;
    const seven = Number(active.Usage.sevenDay) || 0;
    const f = active.Forecast;
    const soon = f && !f.resetsFirst && f.minutesToFull >= 0 && f.minutesToFull <= Number(s.forecastAlertMinutes || 30);
    const near = Number(s.usageAlertThreshold || 85);
    if (five < near && seven < near && !soon) return;

    const best = findProfile(st.BestNext);
    const room = best ? window.CSFormat.headroom(best.Usage) : null;
    const better = best && (room === null || room > window.CSFormat.headroom(active.Usage));
    $('suggestTitle').textContent = `${nameOf(active)} is ${five >= 100 || seven >= 100 ? 'at' : 'almost at'} its limit.`;
    $('suggestText').textContent = !better
      ? 'No other account has more room right now.'
      : room === null
        ? `${nameOf(best)} is signed in and ready.`
        : `${nameOf(best)} has ${Math.round(room)}% left.`;
    const btn = $('btnSuggest');
    btn.classList.toggle('hidden', !better);
    btn.textContent = better ? `Switch to ${nameOf(best)}` : '';
    btn.onclick = better ? () => startInstance(best.Name) : null;
    box.classList.remove('hidden');
  }

  /** Backup and renewal notes at the bottom, only when there is something to do. */
  function renderReminders() {
    const box = $('reminders');
    box.innerHTML = '';
    const st = state.status || {};
    const profiles = st.Profiles || [];
    const add = (icon, text, action) => {
      const el = document.createElement('div');
      el.className = 'reminder';
      el.innerHTML = `<span class="reminder-ico" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${icon}</svg></span><span class="reminder-text"></span>`;
      el.querySelector('.reminder-text').textContent = text;
      if (action) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'btn btn-ghost btn-sm';
        btn.textContent = action.label;
        btn.addEventListener('click', action.run);
        el.appendChild(btn);
      }
      box.appendChild(el);
    };
    const last = st.Settings && st.Settings.lastBackupAt;
    const days = last ? Math.floor((Date.now() - Date.parse(last)) / 86400000) : null;
    const backupDue = profiles.length > 0 && (days === null || days >= 14);
    if (backupDue) {
      add(
        '<ellipse cx="12" cy="6" rx="7" ry="3"/><path d="M5 6v12c0 1.700 3.100 3 7 3s7-1.300 7-3V6"/><path d="M5 12c0 1.700 3.100 3 7 3s7-1.300 7-3"/>',
        days === null ? 'No backup yet' : `Last backup was ${days} days ago`,
        { label: 'Back up now', run: backupAllNow }
      );
    }
    const due = profiles.filter((p) => p.Renewal && p.Renewal.daysLeft <= 3);
    if (due.length) {
      add(
        '<rect x="4" y="5" width="16" height="15" rx="2"/><path d="M4 10h16M8 3v4M16 3v4"/>',
        due.map((p) => `${nameOf(p)} renews ${renewsText(p)}`).join(' · ')
      );
    }
  }

  async function backupAllNow() {
    await withBusy(async () => {
      const res = await api('/api/backup', { method: 'POST', body: '{}' });
      toast(`Backup saved · ${res.sizeMB || '?'} MB${res.cloudPath ? ' · synced to cloud folder' : ''}`);
      await refreshStatus();
    }, 'Creating backup…');
  }

  /** One account: the large card for the active one, a list row for the others. */
  function buildAccount(p) {
    const row = document.createElement('div');
    row.className = 'instance-row' + (p.Active ? ' active' : '');
    row.dataset.name = p.Name;
    row.draggable = true;
    const color = accountColor(p);
    row.style.setProperty('--row-color', color);
    row.style.setProperty('--row-ink', inkOn(color));
    const running = p.Status === 'Running';
    const usage = usagePills(p.Usage) + forecastLine(p) + sparkline(p.UsageHistory);

    row.innerHTML = `
      <div class="instance-main">
        <span class="account-letter" aria-hidden="true"></span>
        <div class="instance-text">
          ${p.Active ? '<div class="using-now">Using now</div>' : ''}
          <div class="instance-name-row">
            ${p.Pinned ? '<span class="pin-mark" title="Pinned">★</span>' : ''}
            <div class="instance-name"></div>
            ${isExpired(p) ? `<span class="state-badge bad">${p.Health === 'expired' ? 'Sign-in expired' : 'Needs sign-in'}</span>` : ''}
            ${p.Spare ? '<span class="state-badge muted" title="Used last by auto-switch">Spare</span>' : ''}
            ${p.NoAutoSwitch ? '<span class="state-badge muted" title="Auto-switch never picks this account">No auto</span>' : ''}
            ${p.Locked ? '<span class="state-badge muted" title="Needs verification to use"><svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>Locked</span>' : ''}
          </div>
          <div class="instance-sub"></div>
          <div class="tag-row">${(p.Tags || []).slice(0, 3).map(() => '<span class="tag-chip"></span>').join('')}</div>
        </div>
      </div>
      <div class="instance-usage">${usage || '<span class="no-usage">No usage data yet</span>'}</div>
      <div class="row-actions">
        ${
          running
            ? '<button class="btn btn-ghost row-btn stop" type="button" title="Close Claude Desktop">Stop</button>'
            : `<button class="btn btn-ghost row-btn play" type="button">${p.Active ? 'Open Claude' : 'Switch'}</button>`
        }
        <button class="sq-btn more" type="button" title="More"><svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden="true"><circle cx="12" cy="5" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="12" cy="19" r="1.6"/></svg></button>
      </div>
    `;

    row.querySelector('.account-letter').textContent = [...nameOf(p)][0].toUpperCase();
    row.querySelector('.instance-name').textContent = nameOf(p);
    row.querySelector('.instance-name').title = nameOf(p);
    row.querySelector('.instance-sub').textContent = accountLine(p);
    row.querySelector('.instance-sub').title = accountLine(p);
    row.querySelector('.more').setAttribute('aria-label', `More for ${nameOf(p)}`);
    row.querySelectorAll('.tag-chip').forEach((el, i) => {
      el.textContent = p.Tags[i] || '';
    });

    const main = row.querySelector('.row-btn');
    main.setAttribute('aria-label', running ? 'Stop Claude' : p.Active ? 'Open Claude' : `Switch to ${nameOf(p)}`);
    main.addEventListener('click', () => (running ? stopClaude() : startInstance(p.Name)));
    row.querySelector('.more').addEventListener('click', (e) => {
      e.stopPropagation();
      openRowMenu(e.currentTarget, p.Name);
    });

    row.addEventListener('dragstart', () => {
      state.dragName = p.Name;
      row.classList.add('dragging');
    });
    row.addEventListener('dragend', () => {
      state.dragName = null;
      row.classList.remove('dragging');
    });
    row.addEventListener('dragover', (e) => {
      e.preventDefault();
      row.classList.add('drag-over');
    });
    row.addEventListener('dragleave', () => row.classList.remove('drag-over'));
    row.addEventListener('drop', async (e) => {
      e.preventDefault();
      row.classList.remove('drag-over');
      if (!state.dragName || state.dragName === p.Name) return;
      const names = ((state.status && state.status.Profiles) || []).map((x) => x.Name);
      const from = names.indexOf(state.dragName);
      const to = names.indexOf(p.Name);
      if (from < 0 || to < 0) return;
      names.splice(to, 0, names.splice(from, 1)[0]);
      await api('/api/reorder', { method: 'POST', body: JSON.stringify({ order: names }) });
      await refreshStatus();
    });
    return row;
  }

  /** While searching, Enter switches to the highlighted row. */
  function markSearchPick() {
    const rows = [...$('instanceList').querySelectorAll('.instance-row')];
    const on = !!(state.searchQuery || '').trim();
    state.searchPick = Math.max(0, Math.min(rows.length - 1, state.searchPick || 0));
    rows.forEach((row, i) => row.classList.toggle('picked', on && i === state.searchPick));
    if (on && rows[state.searchPick]) rows[state.searchPick].scrollIntoView({ block: 'nearest' });
    $('searchHint').textContent = on && rows.length ? 'Enter ↵' : document.body.classList.contains('is-mac') ? '⌘K' : 'Ctrl+K';
    return on ? rows[state.searchPick] || null : null;
  }

  function renderInstances() {
    renderSidebar();
    renderCapacity();
    renderSuggestion();
    renderReminders();
    const list = $('instanceList');
    const empty = $('emptyState');
    list.querySelectorAll('.instance-row').forEach((n) => n.remove());
    $('activeAccount').innerHTML = '';
    const all = (state.status && state.status.Profiles) || [];
    const shown = filteredProfiles();
    const active = shown.find((p) => p.Active);
    const others = shown.filter((p) => !p.Active);
    const filtering = !!(state.tagFilter || (state.searchQuery || '').trim());

    if (active) $('activeAccount').appendChild(buildAccount(active));
    others.forEach((p) => list.appendChild(buildAccount(p)));
    $('listHeading').textContent = all.some((p) => p.Active) ? 'Other accounts' : 'Your accounts';

    empty.classList.toggle('hidden', others.length > 0);
    if (!all.length) {
      empty.innerHTML = 'No accounts yet. Add one with <strong>New account</strong> or finish the first-run setup.';
    } else if (filtering) {
      empty.textContent = active ? 'No other accounts match.' : 'No accounts match.';
    } else {
      empty.innerHTML = 'Add a second account with <strong>New account</strong> to switch between them.';
    }
    markSearchPick();
  }

  function fillTransferAccounts() {
    const profiles = (state.status && state.status.Profiles) || [];
    const fill = (sel, first) => {
      const keep = sel.value;
      sel.innerHTML = '';
      sel.add(new Option(first, ''));
      profiles.forEach((p) => sel.add(new Option(nameOf(p), p.Name)));
      if (profiles.some((p) => p.Name === keep)) sel.value = keep;
    };
    fill($('transferAccount'), 'Choose an account');
    fill($('sessionResumeTarget'), 'Its own account');
  }

  /** Account letter used in lists; `p` may be null for the shared ~/.claude folder. */
  function letterEl(p, small = true) {
    const el = document.createElement('span');
    el.className = `account-letter${small ? ' small' : ''}`;
    el.setAttribute('aria-hidden', 'true');
    const color = p ? accountColor(p) : '#a8a29e';
    el.style.setProperty('--row-color', color);
    el.style.setProperty('--row-ink', inkOn(color));
    el.textContent = p ? [...nameOf(p)][0].toUpperCase() : '~';
    return el;
  }

  /** "Today", "Yesterday", or a short date. */
  function dayLabel(iso) {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    const start = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate());
    const days = Math.round((start(new Date()) - start(d)) / 86400000);
    if (days === 0) return 'Today';
    if (days === 1) return 'Yesterday';
    const opts = { month: 'short', day: 'numeric' };
    if (d.getFullYear() !== new Date().getFullYear()) opts.year = 'numeric';
    return d.toLocaleDateString([], opts);
  }

  const sessionKey = (s) => `${s.Id}|${s.Owner || ''}`;
  const SESSIONS_SHOWN = 5;

  /** Conversations matching the search and account filter: titles and folders first, then message hits. */
  function sessionRows() {
    const q = ($('sessionSearch').value || '').toLowerCase().trim();
    const has = (v) => String(v || '').toLowerCase().includes(q);
    const rows = new Map();
    state.sessions.filter((s) => !q || has(s.Title) || has(s.Path) || has(s.Account)).forEach((s) => rows.set(sessionKey(s), { ...s }));
    if (q.length >= 2) {
      (state.sessionHits || []).forEach((h) => {
        const row = {
          Id: `${h.id}.jsonl`,
          SessionId: h.id,
          Title: h.title,
          Path: h.cwd || '',
          Owner: h.profile,
          At: h.date,
          Resumable: h.resumable
        };
        const known = rows.get(sessionKey(row)) || state.sessions.find((s) => sessionKey(s) === sessionKey(row)) || row;
        rows.set(sessionKey(row), { ...known, Snippet: h.snippet, Hits: h.hits });
      });
    }
    let list = [...rows.values()];
    if (state.hideCompacted) list = list.filter((s) => !s.Compacted);
    if (typeof state.sessionAccount === 'string') list = list.filter((s) => (s.Owner || '') === state.sessionAccount);
    return list.sort((a, b) => (Date.parse(b.At) || 0) - (Date.parse(a.At) || 0));
  }

  function renderSessionPills() {
    const box = $('sessionPills');
    box.innerHTML = '';
    const owners = [...new Set(state.sessions.map((s) => s.Owner || ''))].sort((a, b) => (a ? 0 : 1) - (b ? 0 : 1) || a.localeCompare(b));
    if (typeof state.sessionAccount === 'string' && !owners.includes(state.sessionAccount)) state.sessionAccount = null;
    const add = (label, on, run, p) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'pill' + (on ? ' active' : '');
      btn.setAttribute('aria-pressed', String(on));
      if (p !== undefined) btn.appendChild(letterEl(p));
      btn.appendChild(document.createTextNode(label));
      btn.addEventListener('click', () => {
        run();
        renderSessions();
      });
      box.appendChild(btn);
    };
    if (owners.length > 1) {
      add('All accounts', typeof state.sessionAccount !== 'string', () => (state.sessionAccount = null));
      owners.forEach((o) => {
        const p = findProfile(o);
        add(o ? (p ? nameOf(p) : o) : 'Not in an account', state.sessionAccount === o, () => (state.sessionAccount = state.sessionAccount === o ? null : o), p);
      });
    }
    if (state.sessions.some((s) => s.Compacted)) {
      add('Hide compacted', state.hideCompacted, () => (state.hideCompacted = !state.hideCompacted));
    }
    box.classList.toggle('hidden', !box.children.length);
  }

  function renderCopyBar() {
    const n = state.sessionPicked.size;
    $('copyBar').classList.toggle('hidden', !n);
    $('copyCount').textContent = `${n} selected`;
    $('selectAllSessions').classList.toggle('hidden', sessionRows().every((s) => state.sessionPicked.has(sessionKey(s))));
  }

  function renderSessions() {
    renderSessionPills();
    const q = ($('sessionSearch').value || '').trim();
    const body = $('sessionsBody');
    body.innerHTML = '';
    const rows = sessionRows();
    $('sessionSearchNote').textContent = state.sessionSearching ? 'Searching messages…' : '';
    if (!rows.length) {
      const empty = document.createElement('div');
      empty.className = 'view-empty';
      empty.textContent = state.sessionSearching
        ? 'Searching…'
        : q || state.sessions.length
          ? 'No conversations match.'
          : 'No Claude Code conversations yet. Use “Code in folder…” to start one.';
      body.appendChild(empty);
      renderCopyBar();
      return;
    }

    const groups = new Map();
    rows.forEach((s) => {
      const key = String(s.Path || '');
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(s);
    });
    groups.forEach((list, folder) => {
      const head = document.createElement('div');
      head.className = 'list-heading';
      head.innerHTML = '<h2></h2><span class="capacity-meta"></span>';
      head.querySelector('h2').textContent = folder.split(/[\\/]/).filter(Boolean).pop() || 'Unknown folder';
      head.querySelector('h2').title = folder;
      head.querySelector('span').textContent = `${list.length} conversation${list.length === 1 ? '' : 's'}`;
      const card = document.createElement('section');
      card.className = 'card list-card';
      const all = !!q || state.sessionOpen.has(folder);
      (all ? list : list.slice(0, SESSIONS_SHOWN)).forEach((s) => card.appendChild(sessionRow(s)));
      if (!all && list.length > SESSIONS_SHOWN) {
        const more = document.createElement('button');
        more.type = 'button';
        more.className = 'list-more';
        more.textContent = `Show ${list.length - SESSIONS_SHOWN} more`;
        more.addEventListener('click', () => {
          state.sessionOpen.add(folder);
          renderSessions();
        });
        card.appendChild(more);
      }
      body.append(head, card);
    });
    renderCopyBar();
  }

  function sessionRow(s) {
    const key = sessionKey(s);
    const p = findProfile(s.Owner);
    const row = document.createElement('div');
    row.className = 'list-row' + (state.sessionPicked.has(key) ? ' picked' : '');
    row.innerHTML = `
      <label class="list-pick">
        <input type="checkbox" />
        <span class="list-text"><span class="list-title"></span></span>
      </label>
      <span class="list-owner"></span>
      <span class="list-date"></span>`;
    const cb = row.querySelector('input');
    cb.checked = state.sessionPicked.has(key);
    cb.addEventListener('change', () => {
      if (cb.checked) state.sessionPicked.add(key);
      else state.sessionPicked.delete(key);
      row.classList.toggle('picked', cb.checked);
      renderCopyBar();
    });
    const title = row.querySelector('.list-title');
    title.textContent = s.Title || s.SessionId;
    title.title = s.Title || '';
    if (s.Compacted) {
      const tag = document.createElement('span');
      tag.className = 'tag';
      tag.textContent = 'Compacted';
      title.appendChild(tag);
    }
    if (s.Snippet) {
      const snip = document.createElement('span');
      snip.className = 'list-sub';
      snip.textContent = `${s.Snippet}${s.Hits > 1 ? `  (${s.Hits} matches)` : ''}`;
      row.querySelector('.list-text').appendChild(snip);
    }
    const owner = row.querySelector('.list-owner');
    owner.append(letterEl(p), document.createTextNode(p ? nameOf(p) : s.Owner || 'Not in an account'));
    row.querySelector('.list-date').textContent = dayLabel(s.At);
    if (s.Resumable && s.SessionId) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn btn-ghost btn-sm';
      btn.textContent = 'Resume';
      btn.title = 'Open this conversation in Claude Code';
      btn.addEventListener('click', () => resumeSession(s));
      row.appendChild(btn);
    }
    return row;
  }

  async function resumeSession(s) {
    const target = $('sessionResumeTarget').value || s.Owner || '';
    await withBusy(async () => {
      const res = await api('/api/session-resume', {
        method: 'POST',
        body: JSON.stringify({ id: s.SessionId, profile: target })
      });
      const acct = findProfile(res.profile);
      toast(
        `Opened in Claude Code for ${acct ? acct.DisplayName || acct.Name : res.profile}` +
          (res.copied ? ' (copied into that account)' : '')
      );
    }, 'Opening Claude Code…');
  }

  let sessionSearchTimer = null;
  function scheduleDeepSearch() {
    clearTimeout(sessionSearchTimer);
    const q = ($('sessionSearch').value || '').trim();
    state.sessionHits = [];
    if (q.length < 2) {
      state.sessionSearching = false;
      renderSessions();
      return;
    }
    state.sessionSearching = true;
    renderSessions();
    sessionSearchTimer = setTimeout(async () => {
      try {
        const res = await api(`/api/session-search?q=${encodeURIComponent(q)}`);
        if (($('sessionSearch').value || '').trim() !== q) return;
        state.sessionHits = res.results || [];
      } catch (err) {
        toast(err.message || String(err));
      } finally {
        // A newer search is still running if the text changed meanwhile.
        if (($('sessionSearch').value || '').trim() === q) {
          state.sessionSearching = false;
          renderSessions();
        }
      }
    }, 350);
  }

  async function setVersionLabel(preferred) {
    let ver = preferred;
    if (window.claudeSwitcher?.getVersion) {
      try {
        const fromApp = await window.claudeSwitcher.getVersion();
        if (fromApp) ver = fromApp;
      } catch (_) {}
    }
    if (!ver && state.status && state.status.Version) ver = state.status.Version;
    $('versionLabel').textContent = ver ? `v${String(ver).replace(/^v/i, '')}` : '';
  }

  async function refreshStatus(force = false) {
    const data = await api('/api/status' + (force ? '?force=1' : ''));
    state.status = data;
    await setVersionLabel(data.Version);
    updateHealthChip(data.HealthSummary);
    formatBackupMeta(data.Settings);
    renderTagFilter();
    renderInstances();
    fillTransferAccounts();
    maybeShowWizard();
  }

  async function refreshSessions() {
    const data = await api('/api/sessions');
    state.sessions = data.sessions || [];
    renderSessions();
  }

  async function withBusy(fn, text) {
    if (state.busy) return;
    setBusy(true, text || 'Working…');
    try {
      await fn();
    } catch (err) {
      toast(err.message || String(err));
    } finally {
      setBusy(false);
    }
  }

  async function startInstance(name) {
    const p = findProfile(name);
    if (p && isExpired(p) && !p.Active) {
      const ok = await askConfirm({
        title: p.Health === 'expired' ? 'Sign-in expired' : 'Not signed in',
        text:
          `${p.DisplayName || p.Name} ${p.Health === 'expired' ? "has an expired sign-in" : 'is not signed in yet'}. ` +
          'Claude will open on the sign-in screen and you will need to log in again.\n\nSwitch anyway?',
        okText: 'Switch and sign in'
      });
      if (!ok) return;
    }
    await withBusy(async () => {
      $('busyText').textContent = 'Closing Claude…';
      await api('/api/switch', { method: 'POST', body: JSON.stringify({ name }) });
      $('busyText').textContent = 'Opening Claude…';
      toast(`Switched to ${p ? nameOf(p) : name}`);
      await refreshStatus(true);
    }, 'Switching account…');
  }

  async function stopClaude() {
    await withBusy(async () => {
      await api('/api/stop', { method: 'POST', body: '{}' });
      toast('Claude Desktop stopped');
      await refreshStatus();
    }, 'Stopping Claude…');
  }

  function openRowMenu(anchor, name) {
    state.menuProfile = name;
    const rect = anchor.getBoundingClientRect();
    const menu = $('rowMenu');
    const pad = 8;
    // Measure while visible but off-screen so height is accurate.
    menu.style.visibility = 'hidden';
    menu.style.maxHeight = '';
    menu.classList.remove('hidden');
    const menuWidth = Math.max(menu.offsetWidth || 220, 200);
    const menuHeight = menu.offsetHeight || 0;
    const spaceBelow = window.innerHeight - rect.bottom - pad;
    const spaceAbove = rect.top - pad;
    let top;
    let maxHeight = '';
    if (menuHeight <= spaceBelow) {
      top = rect.bottom + 6;
    } else if (menuHeight <= spaceAbove) {
      top = rect.top - menuHeight - 6;
    } else if (spaceBelow >= spaceAbove) {
      top = rect.bottom + 6;
      maxHeight = `${Math.max(120, spaceBelow - 6)}px`;
    } else {
      maxHeight = `${Math.max(120, spaceAbove - 6)}px`;
      top = Math.max(pad, rect.top - (parseFloat(maxHeight) || spaceAbove) - 6);
    }
    top = Math.max(pad, Math.min(top, window.innerHeight - pad - 40));
    const left = Math.min(
      Math.max(pad, rect.right - menuWidth),
      window.innerWidth - menuWidth - pad
    );
    menu.style.left = `${left}px`;
    menu.style.top = `${top}px`;
    menu.style.maxHeight = maxHeight;
    menu.style.visibility = '';
  }

  function maybeShowWizard() {
    const s = state.status;
    if (!s) return;
    const settings = s.Settings || {};
    if (settings.wizardCompleted) return;
    if (!s.Managed || !(s.Profiles || []).length) {
      openModal('wizardModal');
    }
  }

  async function loadSettingsForm() {
    await settingsQueue; // let a save that is still running finish first
    const s = await api('/api/settings');
    $('setStartWindows').checked = !!s.startWithWindows;
    $('setStartMinimized').checked = !!s.startMinimizedToTray;
    $('setHotkeys').checked = s.hotkeysEnabled !== false;
    $('setUsageAlert').checked = s.usageAlertEnabled !== false;
    $('setTrayBadge').checked = s.trayUsageBadge !== false;
    $('setAlertThreshold').value = s.usageAlertThreshold || 85;
    $('setAutoSwitch').checked = !!s.autoSwitchEnabled;
    $('setThreshold').value = s.autoSwitchThreshold || 90;
    $('setAutoOnlyStopped').checked = s.autoSwitchOnlyWhenStopped !== false;
    $('setAutoNotify').checked = s.autoSwitchNotify !== false;
    $('setSevenThreshold').value = s.autoSwitchSevenDayThreshold || 95;
    $('setBackInAlert').checked = s.backInAlertEnabled !== false;
    $('setForecastAlert').checked = s.forecastAlertEnabled !== false;
    $('setForecastMinutes').value = s.forecastAlertMinutes || 30;
    $('setExpiryAlert').checked = s.expiryAlertEnabled !== false;
    $('setCurrency').value = s.currencySymbol || '$';
    $('setTelemetry').checked = s.telemetryEnabled !== false;
    if (window.claudeSwitcher?.telemetryInfo) {
      try {
        const info = await window.claudeSwitcher.telemetryInfo();
        const base =
          'Sends a random install ID, app version, system version, language, country, how many accounts you have and which features are on, once a day at most. Your IP address is not stored. Never emails, account names, usage or sign-in data.';
        $('telemetryHelp').textContent = `${base} Your anonymous ID: ${String(info.installId || '').slice(0, 8)}…`;
      } catch (_) {}
    }
    $('setProjectRules').value = (Array.isArray(s.projectRules) ? s.projectRules : [])
      .map((r) => `${r.pattern} => ${r.profile}`)
      .join('\n');
    $('setBackupSchedule').value = s.backupSchedule || 'off';
    $('setBackupKeep').value = s.backupKeep || 5;
    $('setBackupCloudDir').value = s.backupCloudDir || '';
    $('setCloudPassword').value = s.backupCloudPassword || '';
    $('setAutoStrategy').value = s.autoSwitchStrategy === 'resets-soonest' ? 'resets-soonest' : 'most-room';
    $('setScheduleEnabled').checked = !!s.scheduleEnabled;
    $('setScheduleText').value = s.scheduleText || '';
    $('setMenuBarPercent').checked = s.menuBarPercent !== false;
    $('setRenewalDays').value = Number.isFinite(Number(s.renewalReminderDays)) ? Number(s.renewalReminderDays) : 2;
    $('setAutoDownload').checked = s.autoDownloadUpdates !== false;
    const share = s.codeShare || {};
    $('setShareClaudeMd').checked = !!share.claudeMd;
    $('setShareSettings').checked = !!share.settings;
    $('setShareMcp').checked = !!share.mcp;
    $('setShareExtras').checked = !!share.extras;
    api('/api/code-setup')
      .then((cs) => {
        const src = cs.source || {};
        const found = [
          src.claudeMd ? 'CLAUDE.md' : null,
          src.settings ? 'settings.json' : null,
          src.mcpServers ? `${src.mcpServers} MCP server${src.mcpServers === 1 ? '' : 's'}` : null,
          ...(src.extras || []).map((d) => `${d}/`)
        ].filter(Boolean);
        $('codeShareHelp').textContent =
          `Copied from your normal Claude Code setup each time it opens for an account. Sign-ins are never copied. ` +
          (found.length ? `Found in ${src.dir}: ${found.join(', ')}.` : `Nothing to share yet in ${src.dir}.`);
      })
      .catch(() => {});
    refreshCliRow();
    let ver = (state.status && state.status.Version) || '';
    if (window.claudeSwitcher?.getVersion) {
      try {
        ver = (await window.claudeSwitcher.getVersion()) || ver;
      } catch (_) {}
    }
    const last = s.lastBackupAt ? new Date(s.lastBackupAt).toLocaleString() : 'never';
    $('settingsAbout').textContent = `Claude Switcher v${String(ver).replace(/^v/i, '') || '?'} · Unofficial · Last backup: ${last}`;
    state.settings = s;
    markTypedSaved();
    renderAutoHint();
  }

  // Control → setting. Numbers carry their allowed range.
  const SETTING_KEYS = {
    setStartWindows: ['startWithWindows'],
    setStartMinimized: ['startMinimizedToTray'],
    setHotkeys: ['hotkeysEnabled'],
    setTrayBadge: ['trayUsageBadge'],
    setMenuBarPercent: ['menuBarPercent'],
    setCurrency: ['currencySymbol'],
    setUsageAlert: ['usageAlertEnabled'],
    setAlertThreshold: ['usageAlertThreshold', 50, 100],
    setForecastAlert: ['forecastAlertEnabled'],
    setForecastMinutes: ['forecastAlertMinutes', 5, 180],
    setBackInAlert: ['backInAlertEnabled'],
    setExpiryAlert: ['expiryAlertEnabled'],
    setRenewalDays: ['renewalReminderDays', 0, 14],
    setAutoSwitch: ['autoSwitchEnabled'],
    setThreshold: ['autoSwitchThreshold', 50, 100],
    setSevenThreshold: ['autoSwitchSevenDayThreshold', 50, 100],
    setAutoStrategy: ['autoSwitchStrategy'],
    setAutoOnlyStopped: ['autoSwitchOnlyWhenStopped'],
    setAutoNotify: ['autoSwitchNotify'],
    setScheduleEnabled: ['scheduleEnabled'],
    setBackupSchedule: ['backupSchedule'],
    setBackupKeep: ['backupKeep', 1, 30],
    setBackupCloudDir: ['backupCloudDir'],
    setAutoDownload: ['autoDownloadUpdates'],
    setTelemetry: ['telemetryEnabled']
  };
  const SHARE_IDS = ['setShareClaudeMd', 'setShareSettings', 'setShareMcp', 'setShareExtras'];

  /** The setting a control stands for, or null when there is nothing valid to save. */
  function settingPatch(el) {
    if (SHARE_IDS.includes(el.id)) {
      return {
        codeShare: {
          claudeMd: $('setShareClaudeMd').checked,
          settings: $('setShareSettings').checked,
          mcp: $('setShareMcp').checked,
          extras: $('setShareExtras').checked
        }
      };
    }
    const [key, min, max] = SETTING_KEYS[el.id] || [];
    if (!key) return null;
    if (el.type === 'checkbox') return { [key]: el.checked };
    if (el.type === 'number') {
      if (el.value.trim() === '' || !Number.isFinite(Number(el.value))) {
        el.value = (state.settings || {})[key] ?? el.defaultValue;
        return null;
      }
      const n = Math.max(min, Math.min(max, Math.round(Number(el.value))));
      el.value = n;
      return { [key]: n };
    }
    const text = el.value.trim();
    if (key === 'currencySymbol') el.value = text || '$';
    return { [key]: key === 'currencySymbol' ? text || '$' : text };
  }

  let settingsQueue = Promise.resolve(true);
  let savedTimer = null;
  /** Save some settings, one save after another. Resolves to true when saved. */
  function saveSettings(patch) {
    settingsQueue = settingsQueue.then(async () => {
      try {
        const next = await api('/api/settings', { method: 'POST', body: JSON.stringify(patch) });
        state.settings = next;
        if (state.status) state.status.Settings = { ...state.status.Settings, ...next };
        const d = window.claudeSwitcher;
        if (d?.applyStartup && ('startWithWindows' in patch || 'startMinimizedToTray' in patch)) await d.applyStartup(!!next.startWithWindows);
        if (d?.applyHotkeys && 'hotkeysEnabled' in patch) await d.applyHotkeys();
        if (d?.refreshTray) await d.refreshTray();
        if (patch.telemetryEnabled && d?.telemetryChanged) d.telemetryChanged().catch(() => {});
        $('settingsSaved').textContent = 'Saved ✓';
        clearTimeout(savedTimer);
        savedTimer = setTimeout(() => {
          $('settingsSaved').textContent = '';
        }, 2500);
        // The suggested account depends on these limits.
        if (Object.keys(patch).some((k) => /^autoSwitch/.test(k))) await refreshStatus();
        else if (state.status) renderInstances();
        renderAutoHint();
        return true;
      } catch (err) {
        toast(`Not saved: ${err.message || err}`);
        return false;
      }
    });
    return settingsQueue;
  }

  /** Put a control back to the saved value after a failed save. */
  function revertSetting(el) {
    const s = state.settings || {};
    if (SHARE_IDS.includes(el.id)) {
      el.checked = !el.checked;
      return;
    }
    const [key] = SETTING_KEYS[el.id];
    if (el.type === 'checkbox') el.checked = !el.checked;
    else el.value = s[key] ?? '';
  }

  /** In Auto-switch: what it would do with the accounts as they are now. */
  function renderAutoHint() {
    const st = state.status || {};
    const box = $('autoHint');
    const active = (st.Profiles || []).find((p) => p.Active);
    const on = $('setAutoSwitch').checked;
    box.classList.toggle('hidden', !on || !active);
    if (!on || !active) return;
    const next = findProfile(st.AutoNext);
    const room = next ? window.CSFormat.headroom(next.Usage) : null;
    box.textContent = next
      ? `If ${nameOf(active)} filled up now, it would switch to ${nameOf(next)}${room === null ? '' : `, which has ${Math.round(room)}% left`}.`
      : `If ${nameOf(active)} filled up now, there is no other account it could switch to.`;
  }

  function showSettingsSection(key) {
    state.settingsSection = key;
    document.querySelectorAll('#settingsNav button').forEach((b) => {
      const on = b.dataset.goto === key;
      b.classList.toggle('active', on);
      if (on) b.setAttribute('aria-current', 'true');
      else b.removeAttribute('aria-current');
    });
    filterSettings();
  }

  /** One section at a time, or every matching row while searching. */
  function filterSettings() {
    const q = $('settingsFind').value.trim().toLowerCase();
    let found = 0;
    document.querySelectorAll('#settingsModal .settings-card').forEach((card) => {
      const title = card.querySelector('h2').textContent.toLowerCase();
      let any = false;
      card.querySelectorAll('.set-row').forEach((row) => {
        const hit = !q || title.includes(q) || row.textContent.toLowerCase().includes(q);
        row.classList.toggle('no-match', !hit);
        any = any || hit;
      });
      const show = q ? any : card.dataset.section === state.settingsSection;
      card.classList.toggle('hidden', !show);
      if (show) found += 1;
    });
    $('settingsModal').classList.toggle('searching', !!q);
    $('settingsNone').classList.toggle('hidden', found > 0);
  }

  $('settingsNav').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-goto]');
    if (!btn) return;
    $('settingsFind').value = '';
    showSettingsSection(btn.dataset.goto);
    document.querySelector('.app-main').scrollTop = 0;
  });
  $('settingsFind').addEventListener('input', filterSettings);
  $('settingsModal').addEventListener('change', async (e) => {
    const patch = settingPatch(e.target);
    if (patch && !(await saveSettings(patch))) revertSetting(e.target);
  });

  // Events
  $('themeToggle').addEventListener('click', () => {
    const next = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
    applyTheme(next);
  });

  $('btnSidebar').addEventListener('click', () => {
    const collapse = !document.body.classList.contains('side-collapsed');
    localStorage.setItem('cs-sidebar', collapse ? 'collapsed' : 'open');
    applySidebar();
  });
  narrowWindow.addEventListener('change', applySidebar);
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'b' && !narrowWindow.matches) {
      e.preventDefault();
      $('btnSidebar').click();
    }
  });

  document.addEventListener('keydown', (e) => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== 'k') return;
    if (state.busy || document.querySelector('.modal-backdrop:not(.hidden)')) return;
    e.preventDefault();
    if (currentPage !== 'accountsPage') $('navAccounts').click();
    $('instanceSearch').focus();
    $('instanceSearch').select();
  });

  $('settingsModal').addEventListener('input', refreshDirty);
  // Leaving Settings with unsaved changes asks first (runs before the item's own handler).
  $('sidebar').addEventListener(
    'click',
    async (e) => {
      const btn = e.target.closest('.nav-item');
      if (!btn || !Object.values(PAGES).includes(btn.id) || btn.id === 'btnSettings' || !settingsDirty()) return;
      e.stopPropagation();
      e.preventDefault();
      const leave = await askConfirm({
        title: 'Leave without saving?',
        text: 'You changed rules or the password in Settings but did not save them.',
        okText: 'Leave'
      });
      if (!leave) return;
      markTypedSaved();
      btn.click();
    },
    true
  );
  $('navAccounts').addEventListener('click', () => {
    // Back to the full list: clear any search or tag filter.
    $('instanceSearch').value = '';
    state.searchQuery = '';
    state.tagFilter = null;
    renderInstances();
    showPage('accountsPage');
    document.querySelector('.app-main').scrollTo({ top: 0, behavior: 'smooth' });
  });

  $('btnSettings').addEventListener('click', async () => {
    if (currentPage === 'settingsModal') return;
    await loadSettingsForm();
    $('settingsFind').value = '';
    showSettingsSection(state.settingsSection || 'general');
    openModal('settingsModal');
  });

  /** Every "… => account" line in the schedule must name a real account. */
  function checkScheduleAccounts(text) {
    const names = new Set(
      ((state.status && state.status.Profiles) || []).flatMap((p) => [p.Name.toLowerCase(), String(p.DisplayName || p.Name).toLowerCase()])
    );
    String(text || '')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('#'))
      .forEach((line) => {
        const m = /^(.*?)\s*=>\s*(.+)$/.exec(line);
        if (!m) throw new Error(`Schedule rule needs “days time => account”: ${line}`);
        if (!names.has(m[2].trim().toLowerCase())) throw new Error(`Schedule: no account named “${m[2].trim()}”`);
      });
  }

  async function refreshCliRow() {
    const d = window.claudeSwitcher;
    const btn = $('btnCliInstall');
    if (!d?.cliStatus) {
      btn.disabled = true;
      return;
    }
    try {
      const st = await d.cliStatus();
      btn.disabled = false;
      btn.textContent = st.installed ? 'Remove' : 'Install';
      btn.dataset.installed = st.installed ? '1' : '';
      $('cliStatusText').innerHTML = st.installed
        ? `Installed. Open a new terminal and run <code>cswitch status</code>, <code>cswitch use Work</code> or <code>cswitch code .</code>${
            st.onPath ? '' : ` — add <code>${escapeHtml(st.dir)}</code> to your PATH first`
          }.`
        : 'Use <code>cswitch</code> in a terminal: <code>cswitch status</code>, <code>cswitch use Work</code>, <code>cswitch code .</code>';
    } catch (_) {}
  }

  $('btnCliInstall').addEventListener('click', async () => {
    const d = window.claudeSwitcher;
    if (!d?.installCli) return toast('The command-line tool is installed from the desktop app.');
    try {
      const st = $('btnCliInstall').dataset.installed ? await d.uninstallCli() : await d.installCli();
      toast(st.installed ? 'cswitch installed — open a new terminal to use it' : 'cswitch removed');
    } catch (err) {
      toast(err.message || String(err));
    }
    refreshCliRow();
  });

  /** "folder => account" lines → [{ pattern, profile }] (throws on a bad line). */
  function parseProjectRules(text) {
    const names = new Map(
      ((state.status && state.status.Profiles) || []).flatMap((p) => [
        [p.Name.toLowerCase(), p.Name],
        [String(p.DisplayName || p.Name).toLowerCase(), p.Name]
      ])
    );
    const rules = [];
    String(text || '')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('#'))
      .forEach((line) => {
        const m = /^(.+?)\s*=>\s*(.+)$/.exec(line);
        if (!m) throw new Error(`Rule needs “folder => account”: ${line}`);
        const profile = names.get(m[2].trim().toLowerCase());
        if (!profile) throw new Error(`No account named “${m[2].trim()}” (rule: ${line})`);
        rules.push({ pattern: m[1].trim(), profile });
      });
    return rules;
  }

  /** Save one typed field after checking it. */
  async function saveTyped(id, makePatch) {
    let patch;
    try {
      patch = makePatch($(id).value);
    } catch (err) {
      toast(err.message);
      return;
    }
    const value = $(id).value;
    if (!(await saveSettings(patch))) return;
    typedSaved[id] = value;
    refreshDirty();
    toast('Saved');
  }
  $('btnScheduleSave').addEventListener('click', () =>
    saveTyped('setScheduleText', (text) => {
      checkScheduleAccounts(text);
      return { scheduleText: text };
    })
  );
  $('btnRulesSave').addEventListener('click', () => saveTyped('setProjectRules', (text) => ({ projectRules: parseProjectRules(text) })));
  $('btnPasswordSave').addEventListener('click', () =>
    saveTyped('setCloudPassword', (text) => {
      if (text && text.length < 6) throw new Error('The password needs at least 6 characters');
      return { backupCloudPassword: text };
    })
  );

  $('btnPickCloudDir').addEventListener('click', async () => {
    if (!window.claudeSwitcher?.openDirectoryDialog) {
      toast('Folder picker works in the desktop app.');
      return;
    }
    const dir = await window.claudeSwitcher.openDirectoryDialog({
      title: 'Cloud backup folder (OneDrive / Google Drive / …)'
    });
    if (!dir) return;
    $('setBackupCloudDir').value = dir;
    if (!(await saveSettings({ backupCloudDir: dir }))) revertSetting($('setBackupCloudDir'));
  });

  async function runUpdateCheck() {
    const desktop = window.claudeSwitcher;
    if (!desktop?.checkUpdate) {
      toast('Updates work in the desktop app, not the browser preview.');
      return;
    }
    const btn = $('btnCheckUpdate');
    btn.disabled = true;
    try {
      setBusy(true, 'Checking for updates…');
      const result = await desktop.checkUpdate();
      setBusy(false);
      if (!result.ok) {
        toast(result.error || 'Update check failed');
        return;
      }
      if (!result.updateAvailable) {
        toast(`You're up to date (v${result.currentVersion})`);
        return;
      }
      const ok = await askConfirm({
        title: `Update to v${result.remoteVersion}?`,
        text:
          (result.notes ? `${result.notes}\n\n` : '') +
          (desktop.platform === 'darwin'
            ? 'Download the new .dmg now? Your accounts stay on this Mac.'
            : 'Download and open the installer now? Your accounts stay on this PC.')
      });
      if (!ok) return;

      let offProgress = null;
      if (desktop.onUpdateProgress) {
        offProgress = desktop.onUpdateProgress((p) => {
          setBusy(true, `Downloading update… ${p.percent || 0}%`);
        });
      }
      setBusy(true, 'Downloading update…');
      try {
        await desktop.downloadInstallUpdate(result.downloadUrl);
        toast(`Installer opened for v${result.remoteVersion}`);
      } finally {
        if (typeof offProgress === 'function') offProgress();
        setBusy(false);
      }
    } catch (err) {
      setBusy(false);
      toast(err.message || String(err));
    } finally {
      btn.disabled = false;
    }
  }

  $('btnCheckUpdate').addEventListener('click', () => {
    runUpdateCheck().catch(() => {});
  });

  // ---------------- About ----------------
  /** Release notes for About: newest item first, since only 3 show until expanded. Add an entry per release. */
  const WHATS_NEW = {
    '1.3.2': [
      'Anonymous stats now include country, language, system version and which features are on. Turn them off in Settings'
    ],
    '1.3.1': [
      'New look: left menu, full pages and a clearer Accounts page',
      'Schedules and a smarter auto-switch that can spend capacity before it resets',
      'Lock accounts behind Windows Hello or Touch ID',
      'Search inside conversations and resume them in any account',
      'cswitch command-line tool, git-remote project rules and a shared Claude Code setup',
      'Move everything to a new computer in one encrypted file',
      'Health check Fix buttons, verified backups, weekly CSV/PDF and background updates'
    ],
    '1.3.0': [
      'macOS app for Apple Silicon and Intel',
      'Claude Code sign-ins saved per account on Mac',
      'Safer backup restore into existing accounts'
    ]
  };
  const ABOUT_INFO = { text: '' };

  function aboutWhen(iso) {
    if (!iso) return 'Never';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return 'Never';
    const now = new Date();
    const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const dayDiff = Math.round(
      (new Date(now.getFullYear(), now.getMonth(), now.getDate()) -
        new Date(d.getFullYear(), d.getMonth(), d.getDate())) / 86400000
    );
    if (dayDiff === 0) return `Today, ${time}`;
    if (dayDiff === 1) return `Yesterday, ${time}`;
    return d.toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' }) + `, ${time}`;
  }

  function setAboutUpdate(kind, text, onClick) {
    const btn = $('aboutUpdate');
    btn.classList.remove('ok', 'update', 'muted');
    if (kind) btn.classList.add(kind);
    $('aboutUpdateText').textContent = text;
    btn.disabled = !onClick;
    btn.onclick = onClick || null;
  }

  async function checkAboutUpdate() {
    const desktop = window.claudeSwitcher;
    if (!desktop?.checkUpdate) {
      setAboutUpdate('muted', 'Desktop app only');
      return;
    }
    setAboutUpdate('muted', 'Checking…');
    try {
      const r = await desktop.checkUpdate();
      if (!$('aboutModal') || $('aboutModal').classList.contains('hidden')) return;
      if (!r || !r.ok) {
        setAboutUpdate('muted', "Couldn't check", () => checkAboutUpdate());
      } else if (r.updateAvailable) {
        setAboutUpdate('update', `Update to v${r.remoteVersion}`, () => {
          closeModal('aboutModal');
          runUpdateCheck().catch(() => {});
        });
      } else {
        setAboutUpdate('ok', 'Up to date');
      }
    } catch (_) {
      setAboutUpdate('muted', "Couldn't check", () => checkAboutUpdate());
    }
  }

  /** What's new: the first 3 items always show; expanding shows the rest. */
  function setNotesExpanded(expanded) {
    const items = [...$('aboutNewList').children];
    const extra = Math.max(0, items.length - 3);
    items.forEach((li, i) => li.classList.toggle('hidden', !expanded && i >= 3));
    $('aboutNewMore').textContent = extra ? (expanded ? 'Show less ▴' : `Show all ${items.length} ▾`) : '';
    $('aboutNewToggle').disabled = !extra;
    $('aboutNewToggle').setAttribute('aria-expanded', String(expanded));
    // Re-measure without the scrollbar, otherwise it can stay after collapsing.
    const modal = document.querySelector('.about-modal');
    modal.style.overflowY = 'hidden';
    void modal.offsetHeight;
    modal.style.overflowY = '';
  }
  $('aboutNewToggle').addEventListener('click', () => {
    setNotesExpanded($('aboutNewToggle').getAttribute('aria-expanded') !== 'true');
  });

  async function openAbout() {
    const desktop = window.claudeSwitcher;
    let info = {};
    try {
      info = await api('/api/version');
    } catch (_) {}
    let ver = info.version || (state.status && state.status.Version) || '';
    if (desktop?.getVersion) {
      try {
        ver = (await desktop.getVersion()) || ver;
      } catch (_) {}
    }
    ver = String(ver).replace(/^v/i, '');
    $('aboutVersion').textContent = ver ? `v${ver}` : 'v—';

    const platform = [info.osName, info.arch].filter(Boolean).join(' · ') || '—';
    $('aboutPlatform').textContent = platform;

    const profiles = (state.status && state.status.Profiles) || [];
    const active = profiles.find((p) => p.Active);
    $('aboutAccounts').textContent = profiles.length
      ? `${profiles.length} account${profiles.length === 1 ? '' : 's'}` +
        (active ? ` · active: ${active.DisplayName || active.Name}` : '')
      : 'No accounts yet';

    $('aboutDataDir').textContent = info.dataDir || '—';
    $('aboutDataDir').title = info.dataDir || '';
    $('aboutOpenData').disabled = !(info.dataDir && desktop?.openPath);

    $('aboutBackup').textContent = aboutWhen(info.lastBackupAt);

    const engine = [
      info.electron ? `Electron ${String(info.electron).split('.')[0]}` : null,
      info.node ? `Node ${String(info.node).split('.')[0]}` : null
    ].filter(Boolean);
    $('aboutEngine').textContent = engine.join(' · ') || '—';

    ABOUT_INFO.text = [
      `Claude Switcher v${ver || '?'}`,
      `Platform: ${platform}`,
      `Electron: ${info.electron || 'n/a'} · Node: ${info.node || 'n/a'}`,
      `Accounts: ${profiles.length}`
    ].join('\n');

    let notes = WHATS_NEW[ver];
    if (!notes && desktop?.releaseNotes) {
      try {
        const rel = await Promise.race([desktop.releaseNotes(ver), new Promise((r) => setTimeout(() => r(null), 2500))]);
        if (rel && rel.bullets && rel.bullets.length) notes = rel.bullets;
      } catch (_) {}
    }
    // A small release has fewer than the 3 lines shown: add the version before it.
    let mixed = false;
    if (notes && notes.length < 3 && WHATS_NEW[ver]) {
      const versions = Object.keys(WHATS_NEW);
      const before = WHATS_NEW[versions[versions.indexOf(ver) + 1]];
      if (before) {
        notes = [...notes, ...before];
        mixed = true;
      }
    }
    const box = $('aboutNew');
    if (notes && notes.length) {
      $('aboutNewTitle').textContent = mixed ? "What's new recently" : `What's new in ${ver}`;
      $('aboutNewList').innerHTML = '';
      for (const line of notes) {
        const li = document.createElement('li');
        li.textContent = line;
        $('aboutNewList').appendChild(li);
      }
      setNotesExpanded(false);
      box.classList.remove('hidden');
    } else {
      box.classList.add('hidden');
    }

    openModal('aboutModal');
    checkAboutUpdate();
  }

  $('btnAbout').addEventListener('click', () => {
    openAbout().catch((err) => toast(err.message || String(err)));
  });

  $('aboutOpenData').addEventListener('click', async () => {
    const dir = $('aboutDataDir').title;
    if (!dir || !window.claudeSwitcher?.openPath) return;
    const err = await window.claudeSwitcher.openPath(dir);
    if (err) toast(err);
  });

  $('aboutFeedback').addEventListener('click', (e) => {
    e.preventDefault();
    closeModal('aboutModal');
    openFeedback();
  });

  function openFeedback() {
    $('fbMessage').value = '';
    $('btnFeedbackSend').disabled = false;
    openModal('feedbackModal');
    setTimeout(() => $('fbMessage').focus(), 50);
  }

  $('btnFeedbackSend').addEventListener('click', async () => {
    const message = ($('fbMessage').value || '').trim();
    const email = ($('fbEmail').value || '').trim();
    if (message.length < 10) return toast('Please write a little more (at least 10 characters).');
    if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return toast('That email doesn’t look right.');
    let info = '';
    if ($('fbInfo').checked) {
      try {
        const v = await api('/api/version');
        const n = ((state.status && state.status.Profiles) || []).length;
        info = `Claude Switcher v${v.version} · ${[v.osName, v.arch].filter(Boolean).join(' ')} · Electron ${v.electron || 'n/a'} · ${n} account${n === 1 ? '' : 's'}`;
      } catch (_) {}
    }
    $('btnFeedbackSend').disabled = true;
    await withBusy(async () => {
      try {
        await api('/api/feedback', {
          method: 'POST',
          body: JSON.stringify({
            kind: (document.querySelector('input[name="fbKind"]:checked') || {}).value || 'other',
            message,
            email,
            info
          })
        });
        closeModal('feedbackModal');
        toast('Thanks! Your message was sent.');
      } finally {
        $('btnFeedbackSend').disabled = false;
      }
    }, 'Sending…');
  });

  $('aboutCopy').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(ABOUT_INFO.text);
      toast('App info copied');
    } catch (_) {
      toast("Couldn't copy to clipboard");
    }
  });

  $('btnNew').addEventListener('click', () => {
    $('createTitle').textContent = 'Add a new account';
    $('createSource').value = 'fresh';
    $('createZipPath').value = '';
    updateCreateHelp();
    renderColorPicker();
    openModal('createModal');
  });

  $('btnPickCreateZip').addEventListener('click', async () => {
    if (!window.claudeSwitcher?.openZipDialog) {
      toast('Zip picker works in the desktop app.');
      return;
    }
    const zipPath = await window.claudeSwitcher.openZipDialog({
      title: 'Choose backup or share pack zip'
    });
    if (zipPath) $('createZipPath').value = zipPath;
  });

  $('instanceSearch').addEventListener('input', () => {
    state.searchQuery = $('instanceSearch').value || '';
    state.searchPick = 0;
    renderInstances();
  });
  $('instanceSearch').addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      state.searchPick = (state.searchPick || 0) + (e.key === 'ArrowDown' ? 1 : -1);
      markSearchPick();
    } else if (e.key === 'Enter') {
      const row = markSearchPick();
      if (!row) return;
      const name = row.dataset.name;
      $('instanceSearch').value = '';
      state.searchQuery = '';
      renderInstances();
      startInstance(name);
    } else if (e.key === 'Escape' && $('instanceSearch').value) {
      e.preventDefault();
      $('instanceSearch').value = '';
      state.searchQuery = '';
      renderInstances();
    }
  });

  $('btnHealth').addEventListener('click', async () => {
    await withBusy(async () => {
      const summary = await getHealth();
      updateHealthChip(summary);
      renderHealth(summary);
      openModal('healthModal');
    }, 'Running health check…');
  });

  function renderHealth(summary) {
    const body = $('healthBody');
    body.innerHTML = '';
    const issues = (summary && summary.issues) || [];
    if (!issues.filter((i) => i.level !== 'info').length) {
      const ok = document.createElement('div');
      ok.className = 'health-ok';
      ok.textContent = 'All checks passed.';
      body.appendChild(ok);
    }
    for (const i of issues) {
      const row = document.createElement('div');
      row.className = `health-item ${i.level}`;
      const text = document.createElement('div');
      text.className = 'health-text';
      text.innerHTML = `<strong>${escapeHtml(i.level)}</strong> `;
      text.appendChild(document.createTextNode(i.message));
      row.appendChild(text);
      if (i.fix) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'btn btn-ghost btn-sm';
        btn.textContent = i.fixLabel || 'Fix';
        btn.addEventListener('click', async () => {
          if (i.confirm) {
            const go = await askConfirm({ title: i.fixLabel || 'Fix', text: i.confirm, okText: i.fixLabel || 'Fix' });
            if (!go) return;
          }
          await withBusy(async () => {
            const res = await api('/api/health-fix', { method: 'POST', body: JSON.stringify({ fix: i.fix, name: i.name || '' }) });
            toast(res.note || 'Fixed');
            await refreshStatus(true);
            const fresh = await getHealth();
            updateHealthChip(fresh);
            renderHealth(fresh);
          }, 'Fixing…');
        });
        row.appendChild(btn);
      }
      body.appendChild(row);
    }
  }


  function escapeHtml(s) {
    return String(s || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  $('createSource').addEventListener('change', updateCreateHelp);

  $('btnCreateSubmit').addEventListener('click', async () => {
    const name = ($('createName').value || '').trim();
    if (!name) return toast('Enter a name');
    const source = $('createSource').value;
    const fromZip = source === 'zip' ? ($('createZipPath').value || '').trim() : '';
    if (source === 'zip' && !fromZip) return toast('Choose a backup or share pack .zip');
    await withBusy(async () => {
      const res = await withPackPassword((password) =>
        api('/api/create', {
          method: 'POST',
          body: JSON.stringify({
            name,
            source,
            fromZip: fromZip || undefined,
            password: password || undefined,
            color: state.selectedColor,
            includeCode: $('includeCode').checked
          })
        })
      );
      if (!res) return;
      closeModal('createModal');
      $('createName').value = '';
      $('createZipPath').value = '';
      toast(
        fromZip
          ? res.switched
            ? `Created “${name}” from zip and switched`
            : `Created “${name}” from zip`
          : 'Account created'
      );
      await refreshStatus(true);
    }, fromZip ? 'Creating from zip…' : 'Creating account…');
  });

  $('btnWizardAdopt').addEventListener('click', async () => {
    const name = ($('wizardName').value || 'Personal').trim();
    await withBusy(async () => {
      await api('/api/adopt', {
        method: 'POST',
        body: JSON.stringify({ name, color: COLORS[0] })
      });
      await api('/api/wizard-complete', { method: 'POST', body: '{}' });
      closeModal('wizardModal');
      toast('Current login adopted');
      await refreshStatus(true);
      // First account set up: report the activation now, not at the next 10-minute check.
      if (window.claudeSwitcher?.refreshTray) await window.claudeSwitcher.refreshTray();
      if (window.claudeSwitcher?.telemetryChanged) window.claudeSwitcher.telemetryChanged().catch(() => {});
    }, 'Adopting current login…');
  });

  $('btnWizardSkip').addEventListener('click', async () => {
    await api('/api/wizard-complete', { method: 'POST', body: '{}' });
    closeModal('wizardModal');
  });

  async function refreshBackupsList() {
    const data = await api('/api/backups');
    state.backups = data.items || [];
    if (data.lastBackupAt) formatBackupMeta({ lastBackupAt: data.lastBackupAt });
    renderBackupStatus();
    renderBackupsList();
  }

  const SHIELD = {
    ok: '<path d="M12 3.500 5 6v5.500c0 4.300 2.900 7.600 7 9 4.100-1.400 7-4.700 7-9V6z"/><path d="m9 12 2.200 2.200L15.200 10"/>',
    warn: '<path d="M12 3.500 5 6v5.500c0 4.300 2.900 7.600 7 9 4.100-1.400 7-4.700 7-9V6z"/><path d="M12 8.500v4M12 15.500v.01"/>'
  };
  const timeOf = (iso) => new Date(iso).toLocaleTimeString([], { timeStyle: 'short' });

  /** Top of Backups: are all accounts covered, and since when? */
  function renderBackupStatus() {
    const s = (state.status && state.status.Settings) || {};
    const last = state.backups.find((b) => b.kind === 'full');
    const days = last ? Math.floor((Date.now() - Date.parse(last.mtime)) / 86400000) : null;
    const good = days !== null && days < 14;
    $('backupShield').className = `backup-shield ${good ? 'ok' : 'warn'}`;
    $('backupShield').innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.700" stroke-linecap="round" stroke-linejoin="round">${good ? SHIELD.ok : SHIELD.warn}</svg>`;
    $('backupStatusTitle').textContent = good ? 'Your accounts are backed up' : last ? 'Your last full backup is getting old' : 'No full backup yet';
    $('backupStatusText').textContent = last
      ? `${dayLabel(last.mtime)}, ${timeOf(last.mtime)}${last.origin ? ' · checked when it was made' : ''}`
      : 'If something goes wrong, you would have to sign in to every account again.';
    $('backupAuto').value = s.backupSchedule || 'off';
  }

  function renderBackupsList() {
    const box = $('backupsList');
    const focus = state.backupsFocusProfile;
    let items = state.backups.slice();
    $('backupsFocus').classList.toggle('hidden', !focus);
    if (focus) {
      const p = findProfile(focus);
      $('backupsFocusText').textContent = `Restoring only ${p ? nameOf(p) : focus}. Your other accounts won’t change.`;
      items = items.filter((b) => b.kind !== 'profile' || b.profile === focus);
    }
    const mixed = new Set(items.map((b) => (b.kind === 'full' ? 'full' : 'one'))).size > 1;
    $('backupsFilters').classList.toggle('hidden', !mixed);
    if (mixed && state.backupsFilter === 'full') items = items.filter((b) => b.kind === 'full');
    if (mixed && state.backupsFilter === 'profile') items = items.filter((b) => b.kind !== 'full');

    box.innerHTML = '';
    if (!items.length) {
      const empty = document.createElement('div');
      empty.className = 'view-empty';
      empty.textContent = 'Backups you make will be listed here.';
      box.appendChild(empty);
      return;
    }

    const groups = new Map();
    items.forEach((b) => {
      const day = dayLabel(b.mtime);
      const key = day === 'Today' || day === 'Yesterday' ? day : 'Earlier';
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(b);
    });
    groups.forEach((list, title) => {
      const head = document.createElement('div');
      head.className = 'list-heading';
      head.appendChild(document.createElement('h2')).textContent = title;
      const card = document.createElement('section');
      card.className = 'card list-card';
      list.forEach((b) => card.appendChild(backupRow(b, title === 'Earlier')));
      box.append(head, card);
    });
  }

  function backupRow(b, withDay) {
    const p = findProfile(b.profile);
    const title = b.kind === 'full' ? 'All accounts' : b.kind === 'profile' ? `${p ? nameOf(p) : b.profile} only` : 'Imported file';
    const how = { auto: 'automatic', manual: 'made by you', safety: 'safety copy before a restore' }[b.origin];
    const row = document.createElement('div');
    row.className = 'list-row';
    row.title = b.name;
    row.innerHTML = `
      <span class="list-ico" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.800" stroke-linecap="round" stroke-linejoin="round">${
        b.kind === 'full'
          ? '<ellipse cx="12" cy="6" rx="7" ry="3"/><path d="M5 6v12c0 1.700 3.100 3 7 3s7-1.300 7-3V6"/><path d="M5 12c0 1.700 3.100 3 7 3s7-1.300 7-3"/>'
          : b.kind === 'profile'
            ? '<circle cx="12" cy="8" r="3.200"/><path d="M5 19a7 7 0 0 1 14 0"/>'
            : '<path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4"/>'
      }</svg></span>
      <span class="list-text"><span class="list-title"></span><span class="list-sub"></span></span>
      <span class="list-date"></span>
      <button type="button" class="btn btn-ghost btn-sm" data-backup-act="restore">Restore</button>
      <button type="button" class="sq-btn" data-backup-act="delete" title="Delete"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.800" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 7h14"/><path d="M10 11v6M14 11v6"/><path d="M8 7l1-3h6l1 3"/><path d="M6 7v12a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1V7"/></svg></button>`;
    const when = `${withDay ? `${dayLabel(b.mtime)}, ` : ''}${timeOf(b.mtime)}`;
    row.querySelector('.list-title').textContent = title;
    row.querySelector('.list-sub').textContent = [when, how || (b.kind === 'other' ? b.name : null)].filter(Boolean).join(' · ');
    row.querySelector('.list-date').textContent = b.size < 100 * 1024 ? formatBytes(b.size) : `${b.sizeMB} MB`;
    const restore = row.querySelector('[data-backup-act="restore"]');
    const del = row.querySelector('[data-backup-act="delete"]');
    restore.setAttribute('aria-label', `Restore ${title}, ${when}`);
    del.setAttribute('aria-label', `Delete ${title}, ${when}`);
    restore.addEventListener('click', () => restoreBackupItem(b));
    del.addEventListener('click', () => deleteBackupItem(b));
    return row;
  }

  $('btnBackupsAll').addEventListener('click', () => openBackupsModal());
  $('backupAuto').addEventListener('change', async () => {
    const el = $('backupAuto');
    if (await saveSettings({ backupSchedule: el.value })) {
      toast(el.value === 'off' ? 'Automatic backup is off' : `Backing up ${el.value === 'daily' ? 'every day' : 'every week'}`);
    } else renderBackupStatus();
  });

  async function openBackupsModal({ focusProfile = null } = {}) {
    state.backupsFocusProfile = focusProfile || null;
    state.backupsFilter = 'all';
    document.querySelectorAll('.backups-filter').forEach((btn) => {
      btn.classList.toggle('active', btn.getAttribute('data-filter') === state.backupsFilter);
    });
    openModal('backupsModal');
    await withBusy(async () => {
      await refreshBackupsList();
    }, 'Loading backups…');
  }

  async function restoreBackupItem(item) {
    const focus = state.backupsFocusProfile;
    const scope =
      focus && item.kind === 'full'
        ? `only “${focus}” from this full backup`
        : focus
          ? `account “${focus}”`
          : item.kind === 'profile'
            ? `account “${item.profile}”`
            : 'all accounts in this zip';
    const body = { file: item.name };
    if (focus) {
      body.targetProfile = focus;
      body.profiles = [focus];
    } else if (item.kind === 'profile' && item.profile) {
      body.profiles = [item.profile];
    }

    // Look inside the zip first: what it holds, what it replaces, and whether it is intact.
    let preview = null;
    await withBusy(async () => {
      preview = await api('/api/backup-preview', {
        method: 'POST',
        body: JSON.stringify({ file: item.name })
      });
    }, 'Checking backup…');
    if (!preview) return;
    const ok = await showRestorePreview(item, preview, scope, body);
    if (!ok) return;

    await withBusy(async () => {
      const res = await api('/api/restore-backup', {
        method: 'POST',
        body: JSON.stringify(body)
      });
      toast(`Restored · ${(res.restored || []).join(', ') || 'done'}`);
      await refreshStatus(true);
      await refreshBackupsList();
    }, 'Restoring backup…');
  }

  function formatBytes(n) {
    if (typeof n !== 'number') return '?';
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
    return `${Math.round((n / (1024 * 1024)) * 10) / 10} MB`;
  }

  function showRestorePreview(item, preview, scope, body) {
    const box = $('previewBody');
    box.innerHTML = '';
    const when = item.mtime ? new Date(item.mtime).toLocaleString() : 'unknown date';

    const head = document.createElement('p');
    head.className = 'help';
    head.textContent = `Restore ${scope} from the backup made ${when} (${formatBytes(preview.zipBytes)}).`;
    box.appendChild(head);

    const integrity = document.createElement('div');
    integrity.className = 'health-item ' + (preview.valid ? 'ok' : 'error');
    integrity.innerHTML = `<strong>${preview.valid ? 'check passed' : 'problems'}</strong>`;
    integrity.appendChild(
      document.createTextNode(
        preview.valid
          ? 'Zip opens and every account has login data.'
          : (preview.problems || []).join(' · ')
      )
    );
    box.appendChild(integrity);

    // Only show the profiles that this restore will touch.
    const wanted = body.profiles ? new Set(body.profiles) : null;
    let rows = preview.profiles || [];
    if (wanted && !body.targetProfile) rows = rows.filter((r) => wanted.has(r.name));
    if (body.targetProfile && rows.length > 1) rows = rows.filter((r) => r.name === body.targetProfile);

    rows.forEach((r) => {
      const dest = body.targetProfile || r.name;
      const current = r.name === dest ? r.current : (findProfile(dest) ? { exists: true } : { exists: false });
      const el = document.createElement('div');
      el.className = 'preview-row';
      const title = document.createElement('div');
      title.className = 'preview-row-title';
      title.textContent = r.name === dest ? r.name : `${r.name} → ${dest}`;
      const meta = document.createElement('div');
      meta.className = 'backup-row-meta';
      meta.textContent = [
        r.email || r.label || null,
        `${r.files} files · ${formatBytes(r.bytes)}`,
        r.hasCodeCreds ? 'includes Claude Code login' : null
      ]
        .filter(Boolean)
        .join(' · ');
      const effect = document.createElement('div');
      effect.className = 'preview-effect' + (current.exists ? ' replace' : '');
      effect.textContent = current.exists
        ? `Replaces the current “${dest}”. A safety backup is made first.`
        : `Adds “${dest}” as a new account.`;
      el.append(title, meta, effect);
      const curEmail = current.email || (findProfile(dest) || {}).Email || null;
      if (current.exists && curEmail && r.email && curEmail.toLowerCase() !== r.email.toLowerCase()) {
        const diff = document.createElement('div');
        diff.className = 'preview-effect replace';
        diff.textContent = `Different account: “${dest}” is signed in as ${curEmail}, this backup is ${r.email}.`;
        el.appendChild(diff);
      }
      if (r.issues && r.issues.length) {
        const warn = document.createElement('div');
        warn.className = 'preview-effect replace';
        warn.textContent = `Warning: ${r.issues.join(', ')}`;
        el.appendChild(warn);
      }
      box.appendChild(el);
    });

    const note = document.createElement('p');
    note.className = 'help';
    note.textContent = 'Claude must be stopped.';
    box.appendChild(note);

    $('btnPreviewRestore').textContent = preview.valid ? 'Restore' : 'Restore anyway';
    openModal('previewModal');
    return new Promise((resolve) => {
      state.previewResolver = resolve;
    });
  }

  async function deleteBackupItem(item) {
    const ok = await askConfirm({
      title: 'Delete backup',
      text: `Delete “${item.name}”? This cannot be undone.`,
      okText: 'Delete'
    });
    if (!ok) return;
    await withBusy(async () => {
      await api('/api/delete-backup', {
        method: 'POST',
        body: JSON.stringify({ file: item.name })
      });
      toast('Backup deleted');
      await refreshBackupsList();
    }, 'Deleting…');
  }

  async function pickAndImportZip({ restore = false, profileName = null } = {}) {
    let zipPath = null;
    if (window.claudeSwitcher?.openZipDialog) {
      zipPath = await window.claudeSwitcher.openZipDialog();
    }
    if (!zipPath) {
      toast('Zip picker needs the desktop app');
      return;
    }
    await withBusy(async () => {
      const res = await withPackPassword((password) =>
        api('/api/import-backup', {
          method: 'POST',
          body: JSON.stringify({
            path: zipPath,
            restore,
            profileName: profileName || null,
            password: password || undefined
          })
        })
      );
      if (!res) return;
      if (restore) {
        toast(`Imported & restored · ${(res.restored || []).join(', ') || 'done'}`);
        await refreshStatus(true);
      } else {
        toast('Zip added to backups');
      }
      if ($('backupsModal') && !$('backupsModal').classList.contains('hidden')) {
        await refreshBackupsList();
      }
    }, restore ? 'Importing & restoring…' : 'Importing zip…');
  }

  $('btnBackup').addEventListener('click', () => openBackupsModal());

  function pctCell(n) {
    if (typeof n !== 'number') return '—';
    return `${Math.round(n)}%`;
  }

  const DAY_NAMES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const localDay = (key) => new Date(`${key}T12:00:00`);

  /** What one account's plan costs a week, and how much of that went unused. */
  function weeklyCost(p) {
    const acct = findProfile(p.name);
    const monthly = acct && typeof acct.PlanCost === 'number' ? acct.PlanCost : null;
    // Monthly price spread over a week; the 7-day peak is the share of the weekly limit used.
    const weekly = monthly === null ? null : (monthly * 12) / 52;
    const used = typeof p.peakSevenDay === 'number' ? Math.min(100, p.peakSevenDay) / 100 : null;
    return { acct, weekly, unused: weekly !== null && used !== null ? weekly * (1 - used) : null };
  }

  /** The one thing worth knowing about the week. */
  function weeklyInsight(data) {
    const known = (data.profiles || []).filter((p) => typeof p.peakSevenDay === 'number');
    const label = (p) => {
      const acct = findProfile(p.name);
      return acct ? nameOf(acct) : p.name;
    };
    const c = data.comparison;
    const span = data.current ? (c && c.daysCompared < 7 ? 'so far this week' : 'this week') : 'that week';
    const trend =
      c && c.changePct !== null && c.lastWeek > 0
        ? c.changePct === 0
          ? 'Overall usage was the same as the week before.'
          : `Overall you used ${Math.abs(c.changePct)}% ${c.changePct > 0 ? 'more' : 'less'} than ${c.daysCompared < 7 ? 'at this point the week before' : 'the week before'}.`
        : '';
    const byUse = known.slice().sort((a, b) => a.peakSevenDay - b.peakSevenDay);
    const low = byUse[0];
    const high = byUse[byUse.length - 1];
    if (known.length > 1 && low.peakSevenDay < 40) {
      const tip = data.current && high.peakSevenDay >= 70 ? ` Switch to it when ${label(high)} runs low.` : '';
      return [`${label(low)} was mostly unused ${span}.`, `You used ${Math.round(low.peakSevenDay)}% of its weekly limit.${tip}`];
    }
    if (high && high.peakSevenDay >= 90) {
      return [`${label(high)} ${high.peakSevenDay >= 100 ? 'reached' : 'nearly reached'} its weekly limit ${span}.`, ''];
    }
    const full = (data.profiles || [])
      .map((p) => ({ p, days: p.days.filter((d) => d.fiveHourMax >= 100).length }))
      .sort((a, b) => b.days - a.days)[0];
    if (full && full.days > 0) {
      return [`${label(full.p)} hit its 5h limit on ${full.days} day${full.days === 1 ? '' : 's'}.`, 'You had to wait for a reset or switch accounts.'];
    }
    return trend ? [trend, ''] : null;
  }

  const NEAR_LIMIT = 90;
  const longDay = (key) => localDay(key).toLocaleDateString([], { weekday: 'long' });
  const listOf = (items) => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`);

  /** One word for how the week went, with its colour. */
  function weekState(used, peakFive) {
    if (typeof used !== 'number') return ['No weekly data', 'muted'];
    if (used >= 100) return ['Limit reached', 'bad'];
    if (used >= NEAR_LIMIT) return ['Nearly full', 'warn'];
    if (peakFive >= 100) return ['Hit the 5h limit', 'warn'];
    if (used >= 70) return ['Well used', 'ok'];
    if (used >= 40) return ['Room to spare', 'ok'];
    return ['Mostly unused', 'muted'];
  }

  /** The four headline numbers. */
  function weeklyKpis(data, profiles, money, totals) {
    const label = (p) => {
      const acct = findProfile(p.name);
      return acct ? nameOf(acct) : p.name;
    };
    const known = profiles.filter((p) => typeof p.peakSevenDay === 'number');
    const avg = known.length ? known.reduce((a, p) => a + Math.min(100, p.peakSevenDay), 0) / known.length : null;
    let top = null;
    profiles.forEach((p) =>
      p.days.forEach((d) => {
        if (d.fiveHourMax > 0 && (!top || d.fiveHourMax > top.v)) top = { v: d.fiveHourMax, p, date: d.date };
      })
    );
    const c = data.comparison;
    const change = c && c.changePct !== null ? c.changePct : null;
    const tiles = [
      ['Weekly limit used', pctCell(avg), known.length > 1 ? `Average of ${known.length} accounts` : 'Highest point of the week'],
      ['Busiest day', top ? longDay(top.date) : '—', top ? `${label(top.p)} reached ${Math.round(top.v)}% of its 5h limit` : 'No usage recorded'],
      [
        'Total usage',
        change === null ? '—' : change === 0 ? 'Same' : `${Math.abs(change)}% ${change > 0 ? 'more' : 'less'}`,
        change === null ? 'Nothing recorded the week before' : change === 0 ? 'as the week before' : c.daysCompared < 7 ? 'than the same days the week before' : 'than the week before'
      ],
      [
        'Unused value',
        totals.costed ? money(totals.unused) : '—',
        !totals.costed
          ? 'Add plan prices to see this'
          : totals.costed < profiles.length
            ? `of ${money(totals.weekly)} · ${totals.costed} of ${profiles.length} accounts have a price`
            : `of ${money(totals.weekly)} for the week`
      ]
    ];
    const box = $('weeklyKpis');
    box.innerHTML = '';
    tiles.forEach(([name, value, note]) => {
      const el = document.createElement('div');
      el.className = 'kpi';
      el.innerHTML = '<span class="kpi-name"></span><strong></strong><span class="kpi-note"></span>';
      el.children[0].textContent = name;
      el.children[1].textContent = value;
      el.children[2].textContent = note;
      box.appendChild(el);
    });
  }

  function weeklyCard(p, data, money) {
    const { acct, weekly, unused } = weeklyCost(p);
    const name = acct ? nameOf(acct) : p.name;
    const used = typeof p.peakSevenDay === 'number' ? Math.round(p.peakSevenDay) : null;
    const before = typeof p.lastWeekPeakSevenDay === 'number' ? Math.round(p.lastWeekPeakSevenDay) : null;
    const [stateText, stateClass] = weekState(p.peakSevenDay, p.peakFiveHour);
    const now = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const today = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
    const max = typeof p.peakFiveHour === 'number' ? Math.round(p.peakFiveHour) : null;
    let labelled = false;
    const cols = p.days.map((d, i) => {
      const v = typeof d.fiveHourMax === 'number' ? Math.round(d.fiveHourMax) : null;
      const top = max > 0 && v === max && !labelled;
      if (top) labelled = true;
      const what = v !== null ? `${v}% of the 5h limit` : d.date > today ? 'still to come' : 'nothing recorded';
      const tip = `${localDay(d.date).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })}: ${what}`;
      return `<div class="week-day${d.date === today ? ' today' : ''}" tabindex="0" role="img" aria-label="${tip}" data-tip="${tip}"><span class="week-plot">${top ? `<b>${v}%</b>` : ''}<i style="height:${v ? Math.max(3, Math.min(100, v)) : 0}px"></i></span><span class="week-name">${d.date === today ? 'Today' : DAY_NAMES[i]}</span></div>`;
    });

    const card = document.createElement('article');
    card.className = 'card week-card';
    card.innerHTML = `
      <header class="week-head">
        <div class="list-text"><h3 class="list-title"></h3><span class="list-sub"></span></div>
        <span class="week-state ${stateClass}">${stateText}</span>
      </header>
      <div class="week-body">
        <div class="week-limit">
          <span class="week-cap">Weekly limit used</span>
          <strong>${pctCell(p.peakSevenDay)}</strong>
          <div class="week-meter ${stateClass}" aria-hidden="true"><i style="width:${Math.min(100, used || 0)}%"></i>${before === null ? '' : `<u style="left:${Math.min(100, before)}%"></u>`}</div>
          <span class="week-left"></span>
          <span class="week-before"></span>
        </div>
        <div class="week-chart">
          <span class="week-cap">Highest 5h usage each day</span>
          <div class="week-bars"><span class="week-line full"><em>Limit</em></span><span class="week-line half"><em>50%</em></span>${cols.join('')}</div>
        </div>
      </div>
      <footer class="week-foot"><p></p><span class="week-cost"></span></footer>`;
    card.querySelector('.week-head').prepend(letterEl(acct || { Name: p.name }, false));
    card.querySelector('.list-title').textContent = name;
    card.querySelector('.list-title').title = name;
    card.querySelector('.list-sub').textContent = acct
      ? acct.SubscriptionType
        ? `${acct.SubscriptionType[0].toUpperCase()}${acct.SubscriptionType.slice(1)} plan`
        : ''
      : 'Removed account';
    card.querySelector('.week-left').textContent = used === null ? 'Nothing recorded' : used >= 100 ? 'Nothing left at its highest point' : `${100 - used}% was left`;
    card.querySelector('.week-before').textContent = before === null ? '' : `Week before: ${before}%`;

    // The week in one or two sentences.
    const usedDays = p.days.filter((d) => d.fiveHourMax > 0);
    const near = usedDays.filter((d) => d.fiveHourMax >= NEAR_LIMIT).map((d) => longDay(d.date));
    const busiest = usedDays.find((d) => Math.round(d.fiveHourMax) === max);
    const say = [];
    if (!usedDays.length) say.push('Not used on any recorded day.');
    else {
      say.push(`Used on ${usedDays.length} day${usedDays.length === 1 ? '' : 's'}, most on ${longDay(busiest.date)}.`);
      say.push(near.length ? `Close to or at the 5h limit on ${listOf(near)}.` : 'Never close to the 5h limit.');
    }
    card.querySelector('.week-foot p').textContent = say.join(' ');
    const cost = card.querySelector('.week-cost');
    if (weekly !== null) {
      cost.textContent = unused === null ? `${money(weekly)} a week` : `${money(unused)} of ${money(weekly)} unused`;
    } else if (acct) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn-link';
      btn.textContent = 'Add plan price';
      btn.title = 'See how much of the price goes unused';
      btn.addEventListener('click', () => openAccountSettings(p.name));
      cost.appendChild(btn);
    }
    return card;
  }

  async function openWeeklyReport(week = '') {
    await withBusy(async () => {
      const data = await api(`/api/usage-report${week ? `?week=${week}` : ''}`);
      state.week = data.current ? '' : data.weekStart;
      // Accounts that were never sampled in this week have nothing to show.
      const profiles = (data.profiles || []).filter((p) => p.activeDays > 0);
      const short = { month: 'short', day: 'numeric' };
      $('weeklyRange').textContent = `${localDay(data.weekStart).toLocaleDateString([], short)} – ${localDay(data.weekEnd).toLocaleDateString([], { ...short, year: 'numeric' })}`;
      $('btnWeekPrev').disabled = !data.earliest || data.weekStart <= data.earliest;
      $('btnWeekNext').disabled = $('btnWeekNow').disabled = !!data.current;
      $('btnWeeklyCsv').disabled = $('btnWeeklyPdf').disabled = !profiles.length;

      // Read settings fresh: the cached status may predate a currency change.
      const freshSettings = await api('/api/settings').catch(() => null);
      const cur =
        (freshSettings && freshSettings.currencySymbol) ||
        (state.status && state.status.Settings && state.status.Settings.currencySymbol) ||
        '$';
      const money = (n) => (typeof n === 'number' ? `${cur}${n.toFixed(2)}` : '—');

      $('weeklyContent').classList.toggle('hidden', !profiles.length);
      $('weeklyEmpty').classList.toggle('hidden', !!profiles.length);
      $('weeklyEmpty').textContent = data.current
        ? 'No usage recorded yet this week. Keep Claude Switcher running and your days will show up here.'
        : 'No usage was recorded that week.';
      const insight = profiles.length ? weeklyInsight({ ...data, profiles }) : null;
      $('weeklyInsight').classList.toggle('hidden', !insight);
      if (insight) {
        $('weeklyInsightTitle').textContent = insight[0];
        $('weeklyInsightText').textContent = insight[1].trim();
      }

      const chart = $('weeklyChart');
      chart.innerHTML = '';
      const body = $('weeklyBody');
      body.innerHTML = '';
      let totalWeekly = 0;
      let totalUnused = 0;
      let costed = 0;
      profiles.forEach((p) => {
        chart.appendChild(weeklyCard(p, data, money));
        const { acct, weekly, unused } = weeklyCost(p);
        if (weekly !== null) {
          costed += 1;
          totalWeekly += weekly;
          if (unused !== null) totalUnused += unused;
        }
        const tr = document.createElement('tr');
        tr.innerHTML = `
          <td>${escapeHtml(acct ? nameOf(acct) : p.name)}</td>
          <td>${pctCell(p.peakFiveHour)}</td>
          <td>${pctCell(p.peakSevenDay)}</td>
          <td>${pctCell(p.avgFiveHour)}</td>
          <td>${p.activeDays || 0}/7</td>
          <td>${escapeHtml(money(weekly))}</td>
          <td>${escapeHtml(money(unused))}</td>
          <td>${changeCell(p.avgFiveHour, p.lastWeekAvgFiveHour)}</td>`;
        body.appendChild(tr);
      });
      state.weekly = { data: { ...data, profiles }, money, cur };
      weeklyKpis(data, profiles, money, { weekly: totalWeekly, unused: totalUnused, costed });
      openModal('weeklyModal');
    }, 'Loading weekly report…');
  }

  /** Move the report by whole weeks. */
  function shiftWeek(by) {
    const d = localDay(state.weekly.data.weekStart);
    d.setDate(d.getDate() + by * 7);
    const pad = (n) => String(n).padStart(2, '0');
    openWeeklyReport(`${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`);
  }
  $('btnWeeklyReport').addEventListener('click', () => openWeeklyReport());
  $('btnWeekPrev').addEventListener('click', () => shiftWeek(-1));
  $('btnWeekNext').addEventListener('click', () => shiftWeek(1));
  $('btnWeekNow').addEventListener('click', () => openWeeklyReport());

  function changeCell(now, before) {
    if (typeof now !== 'number' || typeof before !== 'number') return '<span class="muted">—</span>';
    const d = Math.round(now - before);
    if (d === 0) return '<span class="muted">±0</span>';
    return `<span class="${d > 0 ? 'delta-up' : 'delta-down'}">${d > 0 ? '▲' : '▼'} ${Math.abs(d)} pts</span>`;
  }

  function csvCell(v) {
    const t = v === null || v === undefined ? '' : String(v);
    return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
  }

  function weeklyCsv() {
    const w = state.weekly;
    if (!w) return '';
    const { data } = w;
    const round = (n) => (typeof n === 'number' ? Math.round(n) : '');
    const rows = [['Account', 'Week start', 'Peak 5h %', 'Peak 7d %', 'Avg 5h %', 'Active days', 'Plan / week', 'Unused value', 'Avg 5h % last week']];
    for (const p of data.profiles || []) {
      const { acct, weekly, unused } = weeklyCost(p);
      rows.push([
        acct ? acct.DisplayName || acct.Name : p.name,
        data.weekStart,
        round(p.peakFiveHour),
        round(p.peakSevenDay),
        round(p.avgFiveHour),
        p.activeDays || 0,
        weekly === null ? '' : weekly.toFixed(2),
        unused === null ? '' : unused.toFixed(2),
        round(p.lastWeekAvgFiveHour)
      ]);
    }
    rows.push([]);
    rows.push(['Day', 'Busiest account', 'Peak 5h %']);
    for (const d of data.calendar || []) rows.push([d.date, d.hottest ? d.hottest.name : '', d.hottest ? round(d.hottest.fiveHourMax) : '']);
    return rows.map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
  }

  $('btnWeeklyCsv').addEventListener('click', async () => {
    const csv = weeklyCsv();
    if (!csv) return;
    const name = `Claude-Switcher-week-${state.weekly.data.weekStart}.csv`;
    const d = window.claudeSwitcher;
    try {
      if (d?.saveFileDialog && d?.writeTextFile) {
        const file = await d.saveFileDialog({ title: 'Export weekly report', defaultName: name, filters: [{ name: 'CSV', extensions: ['csv'] }] });
        if (!file) return;
        await d.writeTextFile(file, '\uFEFF' + csv);
        toast('Weekly report exported');
      } else {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(new Blob(['\uFEFF' + csv], { type: 'text/csv' }));
        a.download = name;
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 2000);
      }
    } catch (err) {
      toast(err.message || String(err));
    }
  });

  $('btnWeeklyPdf').addEventListener('click', async () => {
    const d = window.claudeSwitcher;
    document.body.classList.add('print-weekly');
    const details = $('weeklyDetails');
    const wasOpen = details.open;
    details.open = true;
    try {
      if (d?.saveReportPdf) {
        const file = await d.saveReportPdf({ defaultName: `Claude-Switcher-week-${state.weekly ? state.weekly.data.weekStart : 'report'}.pdf` });
        if (file) toast('PDF saved');
      } else {
        window.print();
      }
    } catch (err) {
      toast(err.message || String(err));
    } finally {
      document.body.classList.remove('print-weekly');
      details.open = wasOpen;
    }
  });

  document.querySelectorAll('.backups-filter').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.backupsFilter = btn.getAttribute('data-filter') || 'all';
      document.querySelectorAll('.backups-filter').forEach((b) => {
        b.classList.toggle('active', b === btn);
      });
      renderBackupsList();
    });
  });

  $('btnBackupNow').addEventListener('click', async () => {
    const focus = state.backupsFocusProfile;
    await withBusy(async () => {
      const res = await api('/api/backup', {
        method: 'POST',
        body: JSON.stringify(focus ? { name: focus } : {})
      });
      const cloud = res.cloudPath ? ' · synced to cloud folder' : '';
      toast(`Backup saved · ${res.sizeMB || '?'} MB${cloud}`);
      formatBackupMeta({ lastBackupAt: res.lastBackupAt || new Date().toISOString() });
      await refreshBackupsList();
    }, 'Creating backup…');
  });

  // ---------------- Update banner ----------------
  function showUpdateBanner(u) {
    if (!u || !u.version) return;
    if (sessionStorage.getItem('cs-update-later') === u.version) return;
    state.pendingUpdate = u;
    $('updateBannerText').textContent = `Claude Switcher ${u.version} is downloaded and ready.`;
    $('btnUpdateNotes').classList.toggle('hidden', !(u.notes && u.notes.length));
    $('updateBanner').classList.remove('hidden');
  }

  $('btnUpdateLater').addEventListener('click', () => {
    if (state.pendingUpdate) sessionStorage.setItem('cs-update-later', state.pendingUpdate.version);
    $('updateBanner').classList.add('hidden');
  });

  $('btnUpdateNotes').addEventListener('click', async () => {
    const u = state.pendingUpdate;
    if (!u) return;
    const lines = (u.notes || []).map((n) => `• ${n}`).join('\n');
    const go = await askConfirm({
      title: `What's new in ${u.version}`,
      text: lines || 'See the release page on GitHub for details.',
      okText: 'Restart to update'
    });
    if (go) $('btnUpdateInstall').click();
  });

  $('btnUpdateInstall').addEventListener('click', async () => {
    const d = window.claudeSwitcher;
    if (!d?.installUpdate) return;
    try {
      setBusy(true, 'Starting the update…');
      await d.installUpdate();
    } catch (err) {
      setBusy(false);
      toast(err.message || String(err));
    }
  });

  // ---------------- Move to another computer ----------------
  $('btnMoveExport').addEventListener('click', async () => {
    const password = await askPrompt({
      title: 'Export everything',
      help: 'The file contains every account’s sign-in, so it is always encrypted. Choose a password (6+ characters) — you will need it on the new computer.',
      password: true,
      okText: 'Next'
    });
    if (password === null) return;
    if (password.length < 6) return toast('Use at least 6 characters');
    const again = await askPrompt({ title: 'Confirm password', help: 'Type the same password again.', password: true, okText: 'Export' });
    if (again === null) return;
    if (again !== password) return toast('The passwords don’t match');
    const d = window.claudeSwitcher;
    let dest = '';
    if (d?.saveFileDialog) {
      const stamp = new Date().toISOString().slice(0, 10);
      dest = await d.saveFileDialog({
        title: 'Save move file',
        defaultName: `Claude-Switcher-Move-${stamp}.cspack`,
        filters: [{ name: 'Claude Switcher move file', extensions: ['cspack'] }]
      });
      if (!dest) return;
    }
    await withBusy(async () => {
      const res = await api('/api/move-export', { method: 'POST', body: JSON.stringify({ password, dest }) });
      toast(`Saved ${res.sizeMB} MB move file`);
      if (d?.openPath) {
        const folder = res.path.replace(/[\\/][^\\/]*$/, '');
        d.openPath(folder).catch(() => {});
      }
    }, 'Exporting every account…');
  });

  $('btnMoveImport').addEventListener('click', async () => {
    const d = window.claudeSwitcher;
    if (!d?.openZipDialog) return toast('Import works in the desktop app');
    const file = await d.openZipDialog({ title: 'Choose a move file (.cspack)' });
    if (!file) return;
    const go = await askConfirm({
      title: 'Import everything?',
      text: 'Accounts in the file are added here. Accounts with the same name are replaced (a safety backup is made first). Your settings and rules are copied too. Quit Claude Desktop before you continue.',
      okText: 'Import'
    });
    if (!go) return;
    await withBusy(async () => {
      const res = await withPackPassword((password) =>
        api('/api/move-import', { method: 'POST', body: JSON.stringify({ path: file, password: password || '' }) })
      );
      if (!res) return;
      toast(res.note || 'Imported');
      await refreshStatus(true);
      if (!$('backupsModal').classList.contains('hidden')) await openBackupsModal().catch(() => {});
    }, 'Importing…');
  });

  $('btnImportZip').addEventListener('click', () => {
    pickAndImportZip({
      restore: false,
      profileName: state.backupsFocusProfile || null
    });
  });

  $('btnOpenBackupsFolder').addEventListener('click', async () => {
    const data = await api('/api/backups');
    if (data.dir && window.claudeSwitcher?.openPath) {
      await window.claudeSwitcher.openPath(data.dir);
    } else {
      toast(data.dir || 'Backups folder unavailable');
    }
  });

  $('btnSessions').addEventListener('click', async () => {
    openModal('sessionsModal');
    state.sessionPicked.clear();
    await withBusy(async () => {
      await refreshStatus();
      await refreshSessions();
    }, 'Loading sessions…');
  });

  $('sessionSearch').addEventListener('input', scheduleDeepSearch);
  $('selectAllSessions').addEventListener('click', () => {
    sessionRows().forEach((s) => state.sessionPicked.add(sessionKey(s)));
    state.sessionOpen = new Set(state.sessions.map((s) => String(s.Path || '')));
    renderSessions();
  });
  $('btnClearSessions').addEventListener('click', () => {
    state.sessionPicked.clear();
    renderSessions();
  });
  $('btnTransferSessions').addEventListener('click', async () => {
    const target = $('transferAccount').value;
    if (!target) {
      $('transferAccount').focus();
      return toast('Choose which account to copy to');
    }
    const ids = [...new Set([...state.sessionPicked].map((k) => k.split('|')[0]))];
    await withBusy(async () => {
      const res = await api('/api/transfer-sessions', {
        method: 'POST',
        body: JSON.stringify({ target, ids })
      });
      toast(res.note || `Copied ${res.transferred || 0}`);
      state.sessionPicked.clear();
      await refreshSessions();
    }, 'Copying conversations…');
  });

  $('btnPromptOk').addEventListener('click', () => {
    const value = $('promptInput').value;
    closeModal('promptModal');
    if (state.promptResolver) state.promptResolver(value);
    state.promptResolver = null;
  });
  $('btnConfirmOk').addEventListener('click', () => {
    closeModal('confirmModal');
    if (state.confirmResolver) state.confirmResolver(true);
    state.confirmResolver = null;
  });
  $('btnPreviewRestore').addEventListener('click', () => {
    closeModal('previewModal');
    if (state.previewResolver) state.previewResolver(true);
    state.previewResolver = null;
  });
  $('promptInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') $('btnPromptOk').click();
  });

  document.querySelectorAll('[data-close]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.getAttribute('data-close');
      closeModal(id);
      if (id === 'promptModal' && state.promptResolver) {
        state.promptResolver(null);
        state.promptResolver = null;
      }
      if (id === 'confirmModal' && state.confirmResolver) {
        state.confirmResolver(false);
        state.confirmResolver = null;
      }
      if (id === 'previewModal' && state.previewResolver) {
        state.previewResolver(false);
        state.previewResolver = null;
      }
    });
  });

  $('rowMenu').addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-act]');
    if (!btn || !state.menuProfile) return;
    const name = state.menuProfile;
    const act = btn.getAttribute('data-act');
    $('rowMenu').classList.add('hidden');
    state.menuProfile = null;

    if (act === 'start') return startInstance(name);
    if (act === 'stop') return stopClaude();
    if (act === 'cli') {
      return withBusy(async () => {
        await api('/api/launch-cli', { method: 'POST', body: JSON.stringify({ name }) });
        toast(`Opened Claude Code for ${name}`);
      }, 'Opening CLI…');
    }
    if (act === 'cli-folder') return openCliInFolder(name);
    if (act === 'account-settings') return openAccountSettings(name);
    if (act === 'pin') {
      const p = ((state.status && state.status.Profiles) || []).find((x) => x.Name === name);
      const pinned = !(p && p.Pinned);
      await withBusy(async () => {
        await api('/api/pin', { method: 'POST', body: JSON.stringify({ name, pinned }) });
        toast(pinned ? `Pinned ${name}` : `Unpinned ${name}`);
        await refreshStatus();
      });
      return;
    }
    if (act === 'export') {
      const ok = await askConfirm({
        title: 'Back up this account',
        text: `Save a lean zip of “${name}” (login/meta only). Does not change your live account.`
      });
      if (!ok) return;
      return withBusy(async () => {
        const res = await api('/api/export-profile', {
          method: 'POST',
          body: JSON.stringify({ name })
        });
        const cloud = res.cloudPath ? ' · synced to cloud folder' : '';
        toast(`Account backup saved · ${res.sizeMB || '?'} MB${cloud}`);
        await openBackupsModal({ focusProfile: name });
      }, 'Backing up account…');
    }
    if (act === 'share-pack') {
      const password = await askPrompt({
        title: 'Export share pack',
        help:
          `Creates a pack of “${name}” to move this account to another PC. It contains your sign-in, ` +
          'so set a password (6+ characters) to encrypt it — or leave empty for a plain .zip.',
        value: '',
        password: true,
        okText: 'Export'
      });
      if (password === null) return;
      if (password && password.length < 6) {
        toast('Password must be at least 6 characters');
        return;
      }
      if (password) {
        const again = await askPrompt({
          title: 'Confirm password',
          help: 'Type the password again. It cannot be recovered if you forget it.',
          value: '',
          password: true,
          okText: 'Export'
        });
        if (again === null) return;
        if (again !== password) {
          toast('Passwords do not match');
          return;
        }
      }
      return withBusy(async () => {
        const res = await api('/api/share-pack', {
          method: 'POST',
          body: JSON.stringify({ name, password: password || undefined })
        });
        if (res.path && window.claudeSwitcher?.openPath) {
          // Open the containing folder, not the file itself.
          await window.claudeSwitcher.openPath(res.path.replace(/[\\/][^\\/]+$/, ''));
        }
        const cloud = res.cloudPath ? ' · copied to cloud folder' : '';
        const kind = res.encrypted ? 'Encrypted share pack (.cspack)' : 'Share pack';
        toast(`${kind} ready · ${res.sizeMB || '?'} MB${cloud}`);
      }, password ? 'Encrypting share pack…' : 'Building share pack…');
    }
    if (act === 'restore-profile') {
      return openBackupsModal({ focusProfile: name });
    }
    if (act === 'label') {
      const p = ((state.status && state.status.Profiles) || []).find((x) => x.Name === name);
      const next = await askPrompt({
        title: 'Edit label',
        help: 'Shown under the account name (email, team, note…).',
        value: (p && p.Label) || ''
      });
      if (next === null) return;
      await withBusy(async () => {
        await api('/api/meta', { method: 'POST', body: JSON.stringify({ name, label: next }) });
        await refreshStatus();
      });
    }
    if (act === 'notes') {
      const p = ((state.status && state.status.Profiles) || []).find((x) => x.Name === name);
      const notes = await askPrompt({
        title: 'Notes',
        help: 'Short note for this account.',
        value: (p && p.Notes) || ''
      });
      if (notes === null) return;
      const tags = await askPrompt({
        title: 'Tags',
        help: 'Comma-separated tags (e.g. work, client, team).',
        value: ((p && p.Tags) || []).join(', ')
      });
      if (tags === null) return;
      await withBusy(async () => {
        await api('/api/meta', {
          method: 'POST',
          body: JSON.stringify({ name, notes, tags })
        });
        await refreshStatus();
      });
    }
    if (act === 'rename') {
      const next = await askPrompt({
        title: 'Rename account',
        help: 'Account folder name (letters, numbers, _ -).',
        value: name
      });
      if (!next || next === name) return;
      await withBusy(async () => {
        await api('/api/rename', {
          method: 'POST',
          body: JSON.stringify({ name, newName: next.trim() })
        });
        toast(`Renamed to ${next.trim()}`);
        await refreshStatus(true);
      }, 'Renaming…');
    }
    if (act === 'remove') {
      const ok = await askConfirm({
        title: 'Remove account',
        text: `Delete “${name}” permanently? This cannot be undone.`
      });
      if (!ok) return;
      await withBusy(async () => {
        await api('/api/remove', { method: 'POST', body: JSON.stringify({ name }) });
        toast(`Removed ${name}`);
        await refreshStatus();
      }, 'Removing…');
    }
  });

  async function openCliInFolder(name = '') {
    if (!window.claudeSwitcher?.openCliInFolder) {
      toast('Folder picker works in the desktop app.');
      return;
    }
    const res = await window.claudeSwitcher.openCliInFolder(name);
    if (res && res.profile) {
      toast(`Opened Claude Code for ${res.profile}${res.rule ? ` (rule ${res.rule.pattern})` : ''}`);
    }
  }

  function openAccountSettings(name) {
    const p = findProfile(name);
    if (!p) return;
    state.accountProfile = name;
    $('accountTitle').textContent = `Account settings · ${p.DisplayName || p.Name}`;
    $('acctSpare').checked = !!p.Spare;
    $('acctNoAuto').checked = !!p.NoAutoSwitch;
    $('acctPlanCost').value = typeof p.PlanCost === 'number' ? p.PlanCost : '';
    const cli = p.CliDefaults || {};
    $('acctCliCwd').value = cli.cwd || '';
    $('acctCliModel').value = cli.model || '';
    $('acctCliEnv').value = cli.env || '';
    $('acctRenewalDay').value = typeof p.RenewalDay === 'number' ? p.RenewalDay : '';
    $('acctCodeShare').checked = !p.CodeShareOff;
    $('acctLocked').checked = !!p.Locked;
    $('acctLocked').disabled = false;
    $('acctLockHelp').textContent = 'Locked accounts are never switched to automatically.';
    const d = window.claudeSwitcher;
    if (d?.lockAvailable) {
      d.lockAvailable()
        .then((av) => {
          if (av && av.available) {
            $('acctLockHelp').textContent = `Uses ${av.method}. Locked accounts are never switched to automatically.`;
          } else if (!p.Locked) {
            $('acctLocked').disabled = true;
            $('acctLockHelp').textContent = (av && av.reason) || 'Locking needs Windows Hello or Touch ID.';
          }
        })
        .catch(() => {});
    } else if (!p.Locked) {
      $('acctLocked').disabled = true;
      $('acctLockHelp').textContent = 'Locking works in the desktop app (Windows Hello or Touch ID).';
    }
    openModal('accountModal');
  }

  $('btnPickAcctCwd').addEventListener('click', async () => {
    if (!window.claudeSwitcher?.openDirectoryDialog) {
      toast('Folder picker works in the desktop app.');
      return;
    }
    const dir = await window.claudeSwitcher.openDirectoryDialog({ title: 'Claude Code start folder' });
    if (dir) $('acctCliCwd').value = dir;
  });

  $('btnAccountSave').addEventListener('click', async () => {
    const name = state.accountProfile;
    if (!name) return;
    const costRaw = String($('acctPlanCost').value || '').trim();
    if (costRaw && !(Number(costRaw) >= 0)) return toast('Plan cost must be a number');
    const dayRaw = String($('acctRenewalDay').value || '').trim();
    if (dayRaw && !(Number.isInteger(Number(dayRaw)) && Number(dayRaw) >= 1 && Number(dayRaw) <= 31)) {
      return toast('Renewal day must be a day of the month (1–31)');
    }
    await withBusy(async () => {
      await api('/api/meta', {
        method: 'POST',
        body: JSON.stringify({
          name,
          spare: $('acctSpare').checked,
          noAutoSwitch: $('acctNoAuto').checked,
          planCost: costRaw === '' ? null : Number(costRaw),
          renewalDay: dayRaw === '' ? null : Number(dayRaw),
          codeShareOff: !$('acctCodeShare').checked,
          locked: $('acctLocked').checked,
          cli: {
            cwd: ($('acctCliCwd').value || '').trim(),
            model: ($('acctCliModel').value || '').trim(),
            env: $('acctCliEnv').value || ''
          }
        })
      });
      closeModal('accountModal');
      toast('Account settings saved');
      await refreshStatus();
      if (window.claudeSwitcher?.refreshTray) await window.claudeSwitcher.refreshTray();
    }, 'Saving…');
  });

  $('btnCliFolder').addEventListener('click', () => openCliInFolder(''));

  document.addEventListener('click', (e) => {
    if (!$('rowMenu').classList.contains('hidden') && !$('rowMenu').contains(e.target)) {
      $('rowMenu').classList.add('hidden');
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      [
        'createModal',
        'aboutModal',
        'feedbackModal',
        'promptModal',
        'confirmModal',
        'accountModal',
        'previewModal'
      ].forEach(closeModal);
      // Settle any pending dialogs as "cancelled".
      if (state.promptResolver) state.promptResolver(null);
      if (state.confirmResolver) state.confirmResolver(false);
      if (state.previewResolver) state.previewResolver(false);
      state.promptResolver = state.confirmResolver = state.previewResolver = null;
      $('rowMenu').classList.add('hidden');
    }
  });

  // Desktop bridge
  const desktop = window.claudeSwitcher;
  if (desktop && desktop.isDesktop) {
    document.body.classList.add('is-desktop');
    if (desktop.platform === 'darwin') {
      document.body.classList.add('is-mac');
      document.querySelectorAll('[data-mac]').forEach((el) => {
        el.textContent = el.getAttribute('data-mac');
      });
      document.querySelectorAll('[data-mac-placeholder]').forEach((el) => {
        el.setAttribute('placeholder', el.getAttribute('data-mac-placeholder'));
      });
      document.querySelectorAll('[data-mac-title]').forEach((el) => {
        el.setAttribute('title', el.getAttribute('data-mac-title'));
      });
    } else {
      $('btnMin').addEventListener('click', () => desktop.minimize());
      $('btnMax').addEventListener('click', () => desktop.maximize());
      $('btnClose').addEventListener('click', () => desktop.close());
    }
    if (desktop.onRefresh) desktop.onRefresh(() => refreshStatus(true).catch(() => {}));
    if (desktop.onUpdateReady) desktop.onUpdateReady((u) => showUpdateBanner(u));
    if (desktop.pendingUpdate) desktop.pendingUpdate().then((u) => u && showUpdateBanner(u)).catch(() => {});
  }

  applyTheme(localStorage.getItem('cs-theme') === 'light' ? 'light' : 'dark');
  applySidebar();
  renderColorPicker();
  updateCreateHelp();
  setVersionLabel(null).catch(() => {});
  // Initial load: popover loading screen, then remove when ready.
  $('emptyState').classList.add('hidden');
  setBusy(true, 'Loading accounts…');
  refreshStatus(false)
    .then(() => {
      setBusy(false);
      refreshStatus(true).catch(() => {});
    })
    .catch((err) => {
      setBusy(false);
      toast(err.message || String(err));
    });

  setInterval(() => {
    if (!state.busy) refreshStatus(false).catch(() => {});
  }, 20000);
  setInterval(() => {
    if (!state.busy) refreshStatus(true).catch(() => {});
  }, 120000);
})();
