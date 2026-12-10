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
    searchQuery: ''
  };

  const $ = (id) => document.getElementById(id);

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
    if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
    if (data && data.ok === false) throw new Error(data.error || 'Action failed');
    return data;
  }

  function applyTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem('cs-theme', theme);
    $('themeIcon').textContent = theme === 'dark' ? '☀' : '☾';
  }

  function openModal(id) { $(id).classList.remove('hidden'); }
  function closeModal(id) { $(id).classList.add('hidden'); }

  function askPrompt({ title, help, value }) {
    return new Promise((resolve) => {
      state.promptResolver = resolve;
      $('promptTitle').textContent = title || 'Edit';
      $('promptHelp').textContent = help || '';
      $('promptInput').value = value || '';
      openModal('promptModal');
      setTimeout(() => $('promptInput').focus(), 50);
    });
  }

  function askConfirm({ title, text }) {
    return new Promise((resolve) => {
      state.confirmResolver = resolve;
      $('confirmTitle').textContent = title || 'Confirm';
      $('confirmText').textContent = text || '';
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
    $('createHelp').textContent =
      source === 'import'
        ? 'Clones your currently logged-in Claude Desktop data into this new instance (same account copy).'
        : 'Creates an empty profile and opens Claude so you can sign in with another account.';
    $('btnCreateSubmit').textContent = source === 'import' ? 'Clone' : 'Create';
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
    if (!summary) {
      el.textContent = 'Health · —';
      el.className = 'health-chip';
      return;
    }
    if (summary.ok && !summary.issueCount) {
      el.textContent = 'Health · OK';
      el.className = 'health-chip ok';
    } else if (summary.ok) {
      el.textContent = `Health · ${summary.issueCount} warn`;
      el.className = 'health-chip warn';
    } else {
      el.textContent = `Health · ${summary.issueCount} issue${summary.issueCount === 1 ? '' : 's'}`;
      el.className = 'health-chip bad';
    }
  }

  function usageLevel(pct) {
    if (pct >= 90) return 'hot';
    if (pct >= 75) return 'warn';
    return '';
  }

  function usageMeter(label, pct) {
    const value = Math.max(0, Math.min(100, Math.round(pct)));
    const cls = usageLevel(value);
    return `
      <div class="usage-meter ${cls}" title="${label} ${value}%">
        <div class="usage-meter-head">
          <span class="usage-meter-label">${label}</span>
          <span class="usage-meter-pct">${value}%</span>
        </div>
        <div class="usage-meter-track">
          <div class="usage-meter-fill" style="width:${value}%"></div>
        </div>
      </div>
    `;
  }

  function usagePills(usage) {
    if (!usage) return '';
    const meters = [];
    if (typeof usage.fiveHour === 'number') meters.push(usageMeter('5h', usage.fiveHour));
    if (typeof usage.sevenDay === 'number') meters.push(usageMeter('7d', usage.sevenDay));
    if (!meters.length) return '';
    return `<div class="usage-bar">${meters.join('')}</div>`;
  }

  function filteredProfiles() {
    const profiles = (state.status && state.status.Profiles) || [];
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
      empty.textContent = 'No instances match your search.';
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
            </div>
            <div class="instance-sub"></div>
            <div class="tag-row">${tagsHtml}</div>
          </div>
        </div>
        <div class="instance-usage">
          ${usagePills(p.Usage)}
          ${sparkline(p.UsageHistory)}
        </div>
        <div class="instance-right">
          <span class="status-text ${statusClass}"></span>
          <div class="row-actions">
            ${p.Status === 'Running' ? '<button class="sq-btn stop" type="button" title="Stop">■</button>' : ''}
            <button class="sq-btn play" type="button" title="Start / Switch">▶</button>
            <button class="sq-btn more" type="button" title="More">⋮</button>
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

  async function refreshStatus(force = false) {
    const data = await api('/api/status' + (force ? '?force=1' : ''));
    state.status = data;
    $('versionLabel').textContent = `v${data.Version || '1.2.1'}`;
    updateHealthChip(data.HealthSummary);
    formatBackupMeta(data.Settings);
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
    menu.classList.remove('hidden');
    menu.style.left = `${Math.min(window.innerWidth - 220, rect.left)}px`;
    menu.style.top = `${rect.bottom + 6}px`;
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
    $('setAlertThreshold').value = s.usageAlertThreshold || 85;
    $('setAutoSwitch').checked = !!s.autoSwitchEnabled;
    $('setThreshold').value = s.autoSwitchThreshold || 90;
    $('setAutoOnlyStopped').checked = s.autoSwitchOnlyWhenStopped !== false;
    $('setAutoNotify').checked = s.autoSwitchNotify !== false;
    $('setBackupSchedule').value = s.backupSchedule || 'off';
    $('setBackupKeep').value = s.backupKeep || 5;
    $('setUpdateUrl').value = s.updateManifestUrl || '';
    const ver = window.claudeSwitcher?.getVersion
      ? await window.claudeSwitcher.getVersion()
      : (state.status && state.status.Version) || '1.2.1';
    const last = s.lastBackupAt ? new Date(s.lastBackupAt).toLocaleString() : 'never';
    $('settingsAbout').textContent = `Claude Switcher v${ver} · Unofficial · Last backup: ${last}`;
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

  $('btnSettingsSave').addEventListener('click', async () => {
    await withBusy(async () => {
      const payload = {
        startWithWindows: $('setStartWindows').checked,
        startMinimizedToTray: $('setStartMinimized').checked,
        hotkeysEnabled: $('setHotkeys').checked,
        usageAlertEnabled: $('setUsageAlert').checked,
        usageAlertThreshold: Number($('setAlertThreshold').value || 85),
        autoSwitchEnabled: $('setAutoSwitch').checked,
        autoSwitchThreshold: Number($('setThreshold').value || 90),
        autoSwitchOnlyWhenStopped: $('setAutoOnlyStopped').checked,
        autoSwitchNotify: $('setAutoNotify').checked,
        backupSchedule: $('setBackupSchedule').value || 'off',
        backupKeep: Number($('setBackupKeep').value || 5),
        updateManifestUrl: ($('setUpdateUrl').value || '').trim()
      };
      await api('/api/settings', { method: 'POST', body: JSON.stringify(payload) });
      if (window.claudeSwitcher?.applyStartup) {
        await window.claudeSwitcher.applyStartup(payload.startWithWindows);
      }
      if (window.claudeSwitcher?.applyHotkeys) {
        await window.claudeSwitcher.applyHotkeys();
      }
      toast('Settings saved');
      closeModal('settingsModal');
    }, 'Saving settings…');
  });

  async function runUpdateCheck() {
    const desktop = window.claudeSwitcher;
    if (!desktop?.checkUpdate) {
      toast('Updates work in the desktop app (.exe), not the browser preview.');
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
          `Download and open the installer now? Your profiles stay on this PC.`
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
    updateCreateHelp();
    renderColorPicker();
    openModal('createModal');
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
    await withBusy(async () => {
      await api('/api/create', {
        method: 'POST',
        body: JSON.stringify({
          name,
          source: $('createSource').value,
          color: state.selectedColor,
          includeCode: $('includeCode').checked
        })
      });
      closeModal('createModal');
      $('createName').value = '';
      toast('Instance created');
      await refreshStatus(true);
    }, 'Creating instance…');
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
    }, 'Adopting current login…');
  });

  $('btnWizardSkip').addEventListener('click', async () => {
    await api('/api/wizard-complete', { method: 'POST', body: '{}' });
    closeModal('wizardModal');
  });

  $('btnBackup').addEventListener('click', async () => {
    await withBusy(async () => {
      const res = await api('/api/backup', { method: 'POST', body: '{}' });
      toast(`Backup saved · ${res.sizeMB || '?'} MB`);
      formatBackupMeta({ lastBackupAt: res.lastBackupAt || new Date().toISOString() });
      if (res.path && window.claudeSwitcher?.openPath) {
        const folder = res.path.replace(/\\[^\\]+$/, '');
        window.claudeSwitcher.openPath(folder);
      }
    }, 'Creating backup…');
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
        title: 'Export profile',
        text: `Create a lean zip of “${name}” (caches excluded). Does not modify your live profile.`
      });
      if (!ok) return;
      return withBusy(async () => {
        const res = await api('/api/export-profile', {
          method: 'POST',
          body: JSON.stringify({ name })
        });
        toast(`Exported · ${res.sizeMB || '?'} MB`);
        if (res.path && window.claudeSwitcher?.openPath) {
          const folder = res.path.replace(/\\[^\\]+$/, '');
          window.claudeSwitcher.openPath(folder);
        }
      }, 'Exporting profile…');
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

  document.addEventListener('click', (e) => {
    if (!$('rowMenu').classList.contains('hidden') && !$('rowMenu').contains(e.target)) {
      $('rowMenu').classList.add('hidden');
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      ['createModal', 'sessionsModal', 'settingsModal', 'promptModal', 'confirmModal', 'healthModal'].forEach(closeModal);
      $('rowMenu').classList.add('hidden');
    }
  });

  // Desktop bridge
  const desktop = window.claudeSwitcher;
  if (desktop && desktop.isDesktop) {
    document.body.classList.add('is-desktop');
    $('btnMin').addEventListener('click', () => desktop.minimize());
    $('btnMax').addEventListener('click', () => desktop.maximize());
    $('btnClose').addEventListener('click', () => desktop.close());
    if (desktop.onRefresh) desktop.onRefresh(() => refreshStatus(true).catch(() => {}));
  }

  applyTheme(localStorage.getItem('cs-theme') === 'light' ? 'light' : 'dark');
  renderColorPicker();
  updateCreateHelp();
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
