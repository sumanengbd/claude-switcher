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

  function openModal(id) { $(id).classList.remove('hidden'); }
  function closeModal(id) { $(id).classList.add('hidden'); }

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
        'Clones your currently logged-in Claude Desktop data into this new instance (same account copy).';
      $('btnCreateSubmit').textContent = 'Clone';
    } else if (zipMode) {
      $('createHelp').textContent =
        'Creates this instance from a backup or share-pack zip (this PC or another laptop), restores login data into it, then switches so you can keep working. Stop Claude first if it is running.';
      $('btnCreateSubmit').textContent = 'Create from zip';
    } else {
      $('createHelp').textContent =
        'Creates an empty profile and opens Claude so you can sign in with another account.';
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

  function formatBackupMeta(settings) {
    const el = $('backupMeta');
    if (!el) return;
    const at = settings && settings.lastBackupAt;
    if (!at) {
      el.textContent = 'No backup yet';
      return;
    }
    const d = new Date(at);
    el.textContent = `Last backup · ${d.toLocaleString()}`;
  }

  function updateHealthChip(summary) {
    const el = $('healthChip');
    if (!el) return;
    let text = $('healthChipText') || el.querySelector('.health-chip-text');
    if (!text) {
      text = document.createElement('span');
      text.className = 'health-chip-text';
      el.appendChild(text);
    }
    if (!summary) {
      text.textContent = 'Health · —';
      el.className = 'health-chip';
      return;
    }
    if (summary.ok && !summary.issueCount) {
      text.textContent = 'Health · OK';
      el.className = 'health-chip ok';
    } else if (summary.ok) {
      text.textContent = `Health · ${summary.issueCount} warn`;
      el.className = 'health-chip warn';
    } else {
      text.textContent = `Health · ${summary.issueCount} issue${summary.issueCount === 1 ? '' : 's'}`;
      el.className = 'health-chip bad';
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

  function renderInstances() {
    const list = $('instanceList');
    const empty = $('emptyState');
    list.querySelectorAll('.instance-row').forEach((n) => n.remove());
    const allProfiles = (state.status && state.status.Profiles) || [];
    const profiles = filteredProfiles();
    if (!allProfiles.length) {
      empty.classList.remove('hidden');
      empty.innerHTML =
        'No instances yet. Create one with <strong>+ New instance</strong> or finish the first-run wizard.';
      return;
    }
    if (!profiles.length) {
      empty.classList.remove('hidden');
      empty.textContent = state.tagFilter
        ? 'No instances match this filter.'
        : 'No instances match your search.';
      return;
    }
    empty.classList.add('hidden');

    profiles.forEach((p) => {
      const row = document.createElement('div');
      row.className = 'instance-row' + (p.Active ? ' active' : '') + (p.Pinned ? ' pinned' : '');
      row.dataset.name = p.Name;
      row.draggable = true;
      row.style.setProperty('--row-color', p.Color || '#9ca3af');

      const statusClass =
        p.Status === 'Running' ? 'running' : p.Status === 'Active' ? 'active' : '';
      const tagsHtml = (p.Tags || [])
        .slice(0, 3)
        .map((t) => `<span class="tag-chip"></span>`)
        .join('');

      row.innerHTML = `
        <div class="instance-main">
          <span class="color-rail" aria-hidden="true"></span>
          <div class="instance-text">
            <div class="instance-name-row">
              ${p.Pinned ? '<span class="pin-mark" title="Pinned">★</span>' : ''}
              <div class="instance-name"></div>
              ${isExpired(p) ? `<span class="state-badge bad" title="${p.Health === 'expired' ? 'Sign-in expired' : 'Not signed in yet'}">${p.Health === 'expired' ? 'Sign-in expired' : 'Needs sign-in'}</span>` : ''}
              ${p.Spare ? '<span class="state-badge" title="Used last by auto-switch">Spare</span>' : ''}
              ${p.NoAutoSwitch ? '<span class="state-badge muted" title="Auto-switch never picks this account">No auto</span>' : ''}
            </div>
            <div class="instance-sub"></div>
            <div class="tag-row">${tagsHtml}</div>
          </div>
        </div>
        <div class="instance-usage">
          ${usagePills(p.Usage)}
          ${forecastLine(p)}
          ${sparkline(p.UsageHistory)}
        </div>
        <div class="instance-right">
          <span class="status-text ${statusClass}"></span>
          <div class="row-actions">
            ${p.Status === 'Running' ? '<button class="sq-btn stop" type="button" title="Stop" aria-label="Stop"><svg viewBox="0 0 24 24" width="12" height="12" fill="currentColor" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="1.5"/></svg></button>' : ''}
            <button class="sq-btn play" type="button" title="Start / Switch" aria-label="Start"><svg viewBox="0 0 24 24" width="12" height="12" fill="currentColor" aria-hidden="true"><path d="M8 5.5v13l11-6.5L8 5.5Z"/></svg></button>
            <button class="sq-btn more" type="button" title="More" aria-label="More"><svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor" aria-hidden="true"><circle cx="12" cy="5" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="12" cy="19" r="1.6"/></svg></button>
          </div>
        </div>
      `;

      row.querySelector('.instance-name').textContent = p.DisplayName || p.Name;
      row.querySelector('.instance-sub').textContent = p.Subtitle || '';
      row.querySelectorAll('.tag-chip').forEach((el, i) => {
        el.textContent = (p.Tags || [])[i] || '';
      });
      row.querySelector('.status-text').textContent = p.Status || 'Stopped';

      row.querySelector('.play').addEventListener('click', (e) => {
        e.stopPropagation();
        startInstance(p.Name);
      });
      const stopBtn = row.querySelector('.stop');
      if (stopBtn) {
        stopBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          stopClaude();
        });
      }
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
        const names = allProfiles.map((x) => x.Name);
        const from = names.indexOf(state.dragName);
        const to = names.indexOf(p.Name);
        if (from < 0 || to < 0) return;
        names.splice(to, 0, names.splice(from, 1)[0]);
        await api('/api/reorder', { method: 'POST', body: JSON.stringify({ order: names }) });
        await refreshStatus();
      });

      list.appendChild(row);
    });
  }

  function fillTransferAccounts() {
    const sel = $('transferAccount');
    const current = sel.value;
    sel.innerHTML = '<option value="">Select an account…</option>';
    ((state.status && state.status.Profiles) || []).forEach((p) => {
      const opt = document.createElement('option');
      opt.value = p.Name;
      opt.textContent = p.DisplayName || p.Name;
      sel.appendChild(opt);
    });
    if (current) sel.value = current;
  }

  function renderSessions() {
    const q = ($('sessionSearch').value || '').toLowerCase().trim();
    const body = $('sessionsBody');
    body.innerHTML = '';
    let rows = state.sessions.slice();
    if (state.hideCompacted) rows = rows.filter((s) => !s.Compacted);
    if (q) {
      rows = rows.filter(
        (s) =>
          String(s.Title || '').toLowerCase().includes(q) ||
          String(s.Path || '').toLowerCase().includes(q)
      );
    }
    if (!rows.length) {
      body.innerHTML =
        '<tr><td colspan="6" style="color:var(--muted);padding:24px;text-align:center;">No sessions found.</td></tr>';
      return;
    }
    rows.forEach((s) => {
      const tr = document.createElement('tr');
      tr.innerHTML = `
        <td class="col-check"><input type="checkbox" data-id="${s.Id || ''}" /></td>
        <td>
          <div class="session-title"></div>
          <div class="session-path"></div>
        </td>
        <td><span class="badge"></span></td>
        <td></td>
        <td></td>
        <td></td>`;
      const title = tr.querySelector('.session-title');
      title.textContent = s.Title || s.Id;
      if (s.Compacted) {
        const tag = document.createElement('span');
        tag.className = 'tag';
        tag.textContent = 'Compacted';
        title.appendChild(tag);
      }
      tr.querySelector('.session-path').textContent = s.Path || '';
      tr.querySelector('.badge').textContent = s.Source || 'Desktop';
      tr.children[3].textContent = s.Account || 'Unknown';
      tr.children[4].textContent = s.Instance || '—';
      tr.children[5].textContent = s.Date || '';
      body.appendChild(tr);
    });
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
      $('busyText').textContent = 'Launching profile…';
      toast(`Switched to ${name}`);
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
          'Sends a random install ID, app version, OS and the number of accounts — once a day at most. Never emails, account names, usage or sign-in data.';
        $('telemetryHelp').textContent = `${base} Your anonymous ID: ${String(info.installId || '').slice(0, 8)}…`;
      } catch (_) {}
    }
    $('setProjectRules').value = (Array.isArray(s.projectRules) ? s.projectRules : [])
      .map((r) => `${r.pattern} => ${r.profile}`)
      .join('\n');
    $('setBackupSchedule').value = s.backupSchedule || 'off';
    $('setBackupKeep').value = s.backupKeep || 5;
    $('setBackupCloudDir').value = s.backupCloudDir || '';
    let ver = (state.status && state.status.Version) || '';
    if (window.claudeSwitcher?.getVersion) {
      try {
        ver = (await window.claudeSwitcher.getVersion()) || ver;
      } catch (_) {}
    }
    const last = s.lastBackupAt ? new Date(s.lastBackupAt).toLocaleString() : 'never';
    $('settingsAbout').textContent = `Claude Switcher v${String(ver).replace(/^v/i, '') || '?'} · Unofficial · Last backup: ${last}`;
  }

  // Events
  $('themeToggle').addEventListener('click', () => {
    const next = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
    applyTheme(next);
  });

  $('btnSettings').addEventListener('click', async () => {
    await loadSettingsForm();
    openModal('settingsModal');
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

  $('btnSettingsSave').addEventListener('click', async () => {
    let projectRules;
    try {
      projectRules = parseProjectRules($('setProjectRules').value);
    } catch (err) {
      toast(err.message);
      return;
    }
    await withBusy(async () => {
      const payload = {
        autoSwitchSevenDayThreshold: Number($('setSevenThreshold').value || 95),
        backInAlertEnabled: $('setBackInAlert').checked,
        forecastAlertEnabled: $('setForecastAlert').checked,
        forecastAlertMinutes: Number($('setForecastMinutes').value || 30),
        expiryAlertEnabled: $('setExpiryAlert').checked,
        currencySymbol: ($('setCurrency').value || '$').trim() || '$',
        telemetryEnabled: $('setTelemetry').checked,
        projectRules,
        startWithWindows: $('setStartWindows').checked,
        startMinimizedToTray: $('setStartMinimized').checked,
        hotkeysEnabled: $('setHotkeys').checked,
        usageAlertEnabled: $('setUsageAlert').checked,
        trayUsageBadge: $('setTrayBadge').checked,
        usageAlertThreshold: Number($('setAlertThreshold').value || 85),
        autoSwitchEnabled: $('setAutoSwitch').checked,
        autoSwitchThreshold: Number($('setThreshold').value || 90),
        autoSwitchOnlyWhenStopped: $('setAutoOnlyStopped').checked,
        autoSwitchNotify: $('setAutoNotify').checked,
        backupSchedule: $('setBackupSchedule').value || 'off',
        backupKeep: Number($('setBackupKeep').value || 5),
        backupCloudDir: ($('setBackupCloudDir').value || '').trim()
      };
      await api('/api/settings', { method: 'POST', body: JSON.stringify(payload) });
      if (window.claudeSwitcher?.applyStartup) {
        await window.claudeSwitcher.applyStartup(payload.startWithWindows);
      }
      if (window.claudeSwitcher?.applyHotkeys) {
        await window.claudeSwitcher.applyHotkeys();
      }
      if (window.claudeSwitcher?.refreshTray) {
        await window.claudeSwitcher.refreshTray();
      }
      if (payload.telemetryEnabled && window.claudeSwitcher?.telemetryChanged) {
        window.claudeSwitcher.telemetryChanged().catch(() => {});
      }
      toast('Settings saved');
      closeModal('settingsModal');
    }, 'Saving settings…');
  });

  $('btnPickCloudDir').addEventListener('click', async () => {
    if (!window.claudeSwitcher?.openDirectoryDialog) {
      toast('Folder picker works in the desktop app.');
      return;
    }
    const dir = await window.claudeSwitcher.openDirectoryDialog({
      title: 'Cloud backup folder (OneDrive / Google Drive / …)'
    });
    if (dir) $('setBackupCloudDir').value = dir;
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
            ? 'Download the new .dmg now? Your profiles stay on this Mac.'
            : 'Download and open the installer now? Your profiles stay on this PC.')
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

  $('btnNew').addEventListener('click', () => {
    $('createTitle').textContent = 'Create a new instance';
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
    renderInstances();
  });

  $('btnHealth').addEventListener('click', async () => {
    await withBusy(async () => {
      const summary = await api('/api/health');
      updateHealthChip(summary);
      const body = $('healthBody');
      if (!summary.issues || !summary.issues.length) {
        body.innerHTML = '<div class="health-ok">All checks passed.</div>';
      } else {
        body.innerHTML = summary.issues
          .map(
            (i) =>
              `<div class="health-item ${i.level}"><strong>${i.level}</strong> ${escapeHtml(i.message)}</div>`
          )
          .join('');
      }
      openModal('healthModal');
    }, 'Running health check…');
  });

  $('healthChip').addEventListener('click', () => $('btnHealth').click());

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
          : 'Instance created'
      );
      await refreshStatus(true);
    }, fromZip ? 'Creating from zip…' : 'Creating instance…');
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
    renderBackupsList();
  }

  function renderBackupsList() {
    const box = $('backupsList');
    if (!box) return;
    let items = state.backups.slice();
    if (state.backupsFocusProfile) {
      items = items.filter(
        (b) =>
          b.kind === 'full' ||
          (b.kind === 'profile' && b.profile === state.backupsFocusProfile) ||
          b.kind === 'other'
      );
    }
    if (state.backupsFilter === 'full') items = items.filter((b) => b.kind === 'full');
    if (state.backupsFilter === 'profile') {
      items = items.filter((b) => b.kind === 'profile' || b.kind === 'other');
    }

    if (!items.length) {
      box.innerHTML = `<div class="backup-empty">${
        state.backupsFocusProfile
          ? `No backups yet for “${state.backupsFocusProfile}”. Create one or import a zip.`
          : 'No backups yet. Create a full backup or import a zip.'
      }</div>`;
      return;
    }

    box.innerHTML = '';
    items.forEach((b) => {
      const row = document.createElement('div');
      row.className = 'backup-row';
      const when = b.mtime ? new Date(b.mtime).toLocaleString() : 'Unknown date';
      const focus = state.backupsFocusProfile;
      const kindIco =
        b.kind === 'full'
          ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 8h16v11H4z"/><path d="M8 8V6.5A1.5 1.5 0 0 1 9.5 5h5A1.5 1.5 0 0 1 16 6.5V8"/><path d="M4 12h16"/></svg>'
          : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="8" r="3.2"/><path d="M5 19a7 7 0 0 1 14 0"/></svg>';
      row.innerHTML = `
        <div class="backup-row-main">
          <div class="backup-row-title"><span class="btn-ico" aria-hidden="true">${kindIco}</span>${when}</div>
          <div class="backup-row-meta">${b.label || b.kind} · ${b.sizeMB || '?'} MB · ${b.name}</div>
        </div>
        <div class="backup-row-actions">
          <button type="button" class="btn btn-primary btn-sm" data-backup-act="restore"><span class="btn-ico" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 21V11"/><path d="m8 15 4-4 4 4"/><path d="M5 7h14"/></svg></span>${
            focus ? 'Restore profile' : 'Restore'
          }</button>
          <button type="button" class="btn btn-ghost btn-sm" data-backup-act="delete"><span class="btn-ico" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M5 7h14"/><path d="M10 11v6M14 11v6"/><path d="M8 7l1-3h6l1 3"/><path d="M6 7v12a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1V7"/></svg></span>Delete</button>
        </div>`;
      row.querySelector('[data-backup-act="restore"]').addEventListener('click', () => {
        restoreBackupItem(b);
      });
      row.querySelector('[data-backup-act="delete"]').addEventListener('click', () => {
        deleteBackupItem(b);
      });
      box.appendChild(row);
    });
  }

  async function openBackupsModal({ focusProfile = null } = {}) {
    state.backupsFocusProfile = focusProfile || null;
    state.backupsFilter = focusProfile ? 'profile' : 'all';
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
          ? `profile “${focus}”`
          : item.kind === 'profile'
            ? `profile “${item.profile}”`
            : 'all profiles in this zip';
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
          ? 'Zip opens and every profile has login data.'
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
        : `Adds “${dest}” as a new profile.`;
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
      text: `Delete “${item.name}”? This cannot be undone.`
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

  function usageLevelClass(n) {
    if (typeof n !== 'number') return 'lvl-none';
    if (n >= 90) return 'lvl-hot';
    if (n >= 75) return 'lvl-warm';
    return 'lvl-ok';
  }

  async function openWeeklyReport() {
    await withBusy(async () => {
      const data = await api('/api/usage-report');
      $('weeklyRange').textContent = data.note
        ? data.note
        : `Week ${data.weekStart} → ${data.weekEnd} · peak 5h / 7d % while Claude Switcher was running.`;

      const cal = $('weeklyCalendar');
      cal.innerHTML = '';
      (data.calendar || []).forEach((day) => {
        const el = document.createElement('div');
        el.className = 'weekly-day';
        const hot = day.hottest;
        const pct = hot ? hot.fiveHourMax : null;
        el.classList.add(usageLevelClass(pct));
        const label = document.createElement('div');
        label.className = 'weekly-day-date';
        label.textContent = String(day.date || '').slice(5);
        const name = document.createElement('div');
        name.className = 'weekly-day-name';
        name.textContent = hot ? hot.name : '—';
        const val = document.createElement('div');
        val.className = 'weekly-day-pct';
        val.textContent = pctCell(pct);
        el.appendChild(label);
        el.appendChild(name);
        el.appendChild(val);
        cal.appendChild(el);
      });

      const body = $('weeklyBody');
      body.innerHTML = '';
      const profiles = data.profiles || [];
      // Read settings fresh: the cached status may predate a currency change.
      const freshSettings = await api('/api/settings').catch(() => null);
      const cur =
        (freshSettings && freshSettings.currencySymbol) ||
        (state.status && state.status.Settings && state.status.Settings.currencySymbol) ||
        '$';
      const money = (n) => (typeof n === 'number' ? `${cur}${n.toFixed(2)}` : '—');
      let totalWeekly = 0;
      let totalUnused = 0;
      let costed = 0;
      if (!profiles.length) {
        const tr = document.createElement('tr');
        tr.innerHTML = '<td colspan="7" class="muted">No samples yet this week.</td>';
        body.appendChild(tr);
      } else {
        profiles.forEach((p) => {
          const acct = findProfile(p.name);
          const monthly = acct && typeof acct.PlanCost === 'number' ? acct.PlanCost : null;
          // Monthly price spread over a week; the 7-day peak is the share of the weekly limit used.
          const weekly = monthly === null ? null : (monthly * 12) / 52;
          const used = typeof p.peakSevenDay === 'number' ? Math.min(100, p.peakSevenDay) / 100 : null;
          const unused = weekly !== null && used !== null ? weekly * (1 - used) : null;
          if (weekly !== null) {
            costed += 1;
            totalWeekly += weekly;
            if (unused !== null) totalUnused += unused;
          }
          const tr = document.createElement('tr');
          tr.innerHTML = `
            <td>${escapeHtml(acct ? acct.DisplayName || acct.Name : p.name)}</td>
            <td>${pctCell(p.peakFiveHour)}</td>
            <td>${pctCell(p.peakSevenDay)}</td>
            <td>${pctCell(p.avgFiveHour)}</td>
            <td>${p.activeDays || 0}/7</td>
            <td>${money(weekly)}</td>
            <td class="${unused !== null && weekly && unused / weekly > 0.6 ? 'cost-idle' : ''}">${money(unused)}</td>`;
          body.appendChild(tr);
        });
      }
      $('weeklyCostNote').textContent = costed
        ? `Plans cost ${money(totalWeekly)} a week in total; about ${money(totalUnused)} of that went unused (by peak 7-day usage). Highlighted accounts used less than 40% of their weekly limit.`
        : 'Add a monthly plan cost under ⋯ → Account settings to see cost and unused value per account.';
      openModal('weeklyModal');
    }, 'Loading weekly report…');
  }

  $('btnWeeklyReport').addEventListener('click', () => openWeeklyReport());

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
    await withBusy(async () => {
      await refreshStatus();
      await refreshSessions();
    }, 'Loading sessions…');
  });

  $('sessionSearch').addEventListener('input', renderSessions);
  $('btnHideCompacted').addEventListener('click', () => {
    state.hideCompacted = !state.hideCompacted;
    $('btnHideCompacted').textContent = state.hideCompacted ? '🙉 Show compacted' : '🙈 Hide compacted';
    renderSessions();
  });
  $('selectAllSessions').addEventListener('change', (e) => {
    document.querySelectorAll('#sessionsBody input[type="checkbox"]').forEach((cb) => {
      cb.checked = e.target.checked;
    });
  });
  $('btnTransferSessions').addEventListener('click', async () => {
    const target = $('transferAccount').value;
    if (!target) return toast('Select a target account');
    const ids = [...document.querySelectorAll('#sessionsBody input[type="checkbox"]:checked')]
      .map((cb) => cb.getAttribute('data-id'))
      .filter(Boolean);
    if (!ids.length) return toast('Select at least one session');
    await withBusy(async () => {
      const res = await api('/api/transfer-sessions', {
        method: 'POST',
        body: JSON.stringify({ target, ids })
      });
      toast(res.note || `Transferred ${res.transferred || 0}`);
    }, 'Transferring sessions…');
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
        title: 'Backup this profile',
        text: `Save a lean zip of “${name}” (login/meta only). Does not change your live profile.`
      });
      if (!ok) return;
      return withBusy(async () => {
        const res = await api('/api/export-profile', {
          method: 'POST',
          body: JSON.stringify({ name })
        });
        const cloud = res.cloudPath ? ' · synced to cloud folder' : '';
        toast(`Profile backup saved · ${res.sizeMB || '?'} MB${cloud}`);
        await openBackupsModal({ focusProfile: name });
      }, 'Backing up profile…');
    }
    if (act === 'share-pack') {
      const password = await askPrompt({
        title: 'Export share pack',
        help:
          `Creates a pack of “${name}” to move this profile to another PC. It contains your sign-in, ` +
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
        help: 'Shown under the instance name (email, team, note…).',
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
        title: 'Rename instance',
        help: 'Profile folder name (letters, numbers, _ -).',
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
        title: 'Remove instance',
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
    await withBusy(async () => {
      await api('/api/meta', {
        method: 'POST',
        body: JSON.stringify({
          name,
          spare: $('acctSpare').checked,
          noAutoSwitch: $('acctNoAuto').checked,
          planCost: costRaw === '' ? null : Number(costRaw),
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

  $('btnQuickSwitch').addEventListener('click', () => {
    // Desktop: the same launcher window as the global hotkey. Browser preview: inline prompt.
    if (window.claudeSwitcher?.showQuickSwitcher) window.claudeSwitcher.showQuickSwitcher();
    else openQuickInline();
  });

  /** In-window quick switch: reuse the prompt with type-ahead over account names. */
  async function openQuickInline() {
    const profiles = (state.status && state.status.Profiles) || [];
    if (!profiles.length) return;
    const hint = profiles
      .map((p, i) => `${i < 9 ? `${i + 1}. ` : ''}${p.DisplayName || p.Name}${p.Active ? ' (active)' : ''}`)
      .join(' · ');
    const typed = await askPrompt({
      title: 'Quick switch',
      help: `Type a name or number. ${hint}`,
      value: '',
      okText: 'Switch'
    });
    if (!typed) return;
    const q = typed.trim().toLowerCase();
    const byNum = /^\d$/.test(q) ? profiles[Number(q) - 1] : null;
    const match =
      byNum ||
      profiles.find((p) => String(p.DisplayName || p.Name).toLowerCase() === q) ||
      profiles.find((p) => String(p.DisplayName || p.Name).toLowerCase().startsWith(q)) ||
      profiles.find((p) => String(p.DisplayName || p.Name).toLowerCase().includes(q));
    if (!match) return toast(`No account matches “${typed}”`);
    if (match.Active) return toast(`${match.DisplayName || match.Name} is already active`);
    startInstance(match.Name);
  }

  document.addEventListener('click', (e) => {
    if (!$('rowMenu').classList.contains('hidden') && !$('rowMenu').contains(e.target)) {
      $('rowMenu').classList.add('hidden');
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      [
        'createModal',
        'sessionsModal',
        'settingsModal',
        'promptModal',
        'confirmModal',
        'healthModal',
        'backupsModal',
        'weeklyModal',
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
  }

  applyTheme(localStorage.getItem('cs-theme') === 'light' ? 'light' : 'dark');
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
