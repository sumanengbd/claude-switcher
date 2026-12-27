(() => {
  const { until, headroom, isExpired } = window.CSFormat;
  const desktop = window.claudeSwitcher || {};
  const input = document.getElementById('quickInput');
  const list = document.getElementById('quickList');
  let profiles = [];
  let shown = [];
  let sel = 0;
  let busy = false;

  document.documentElement.setAttribute(
    'data-theme',
    localStorage.getItem('cs-theme') === 'light' ? 'light' : 'dark'
  );

  function hide() {
    if (desktop.quickHide) desktop.quickHide();
    else window.close();
  }

  function pct(n) {
    if (typeof n !== 'number') return '—';
    const v = Math.round(n);
    const cls = v >= 90 ? 'hot' : v >= 75 ? 'warn' : '';
    return `<span class="${cls}">${v}%</span>`;
  }

  /**
   * Fuzzy match: letters of the query in order, not necessarily together
   * ("wrk" finds "Work", "cl ac" finds "Client Acme"). Higher is better; 0 = no match.
   */
  function fuzzy(q, text) {
    const t = String(text || '').toLowerCase();
    if (!q || !t) return 0;
    if (t === q) return 100;
    if (t.startsWith(q)) return 80;
    const at = t.indexOf(q);
    if (at >= 0) return /[\s\-_.@]/.test(t[at - 1] || ' ') ? 70 : 60;
    const needle = q.replace(/\s+/g, '');
    let ti = 0;
    let run = 0;
    let points = 0;
    for (const ch of needle) {
      const found = t.indexOf(ch, ti);
      if (found < 0) return 0;
      run = found === ti ? run + 1 : 1;
      points += run + (found === 0 || /[\s\-_.@]/.test(t[found - 1]) ? 3 : 0);
      ti = found + 1;
    }
    return Math.min(50, 10 + points);
  }

  function score(p, q) {
    if (!q) return 1;
    const name = fuzzy(q, p.DisplayName || p.Name);
    const other = Math.max(fuzzy(q, p.Label), fuzzy(q, p.Email), ...(p.Tags || []).map((t) => fuzzy(q, t)), 0);
    return Math.max(name, other ? other - 5 : 0);
  }

  function render() {
    const q = input.value.trim().toLowerCase();
    shown = profiles
      .map((p, i) => ({ p, i, s: score(p, q) }))
      .filter((x) => x.s > 0)
      .sort((a, b) => b.s - a.s || a.i - b.i)
      .map((x) => x.p);
    if (sel >= shown.length) sel = Math.max(0, shown.length - 1);
    list.innerHTML = '';
    if (!shown.length) {
      list.innerHTML = '<div class="quick-empty">No matching account</div>';
      return;
    }
    shown.forEach((p, idx) => {
      const u = p.Usage || {};
      const reset = until(u.fiveHourResetsAt);
      const row = document.createElement('div');
      row.className = 'quick-item' + (idx === sel ? ' sel' : '');
      row.style.setProperty('--c', p.Color || '#9ca3af');
      row.innerHTML = `
        <span class="quick-dot"></span>
        <div style="min-width:0">
          <div class="quick-name"></div>
          <div class="quick-sub"></div>
        </div>
        <div class="quick-usage">5h ${pct(u.fiveHour)} · 7d ${pct(u.sevenDay)}<br>${reset ? `resets ${reset}` : ''}</div>`;
      const nameEl = row.querySelector('.quick-name');
      nameEl.textContent = p.DisplayName || p.Name;
      const addBadge = (text, bad) => {
        const b = document.createElement('span');
        b.className = 'quick-badge' + (bad ? ' bad' : '');
        b.textContent = text;
        nameEl.appendChild(b);
      };
      if (p.Active) addBadge('active');
      if (p.Spare) addBadge('spare');
      if (p.Locked) addBadge('locked');
      if (isExpired(p)) addBadge('sign-in needed', true);
      row.querySelector('.quick-sub').textContent = p.Subtitle || '';
      row.addEventListener('mouseenter', () => {
        sel = idx;
        list.querySelectorAll('.quick-item').forEach((el, i) => el.classList.toggle('sel', i === sel));
      });
      row.addEventListener('click', () => choose(p));
      list.appendChild(row);
    });
    const selected = list.querySelectorAll('.quick-item')[sel];
    if (selected) selected.scrollIntoView({ block: 'nearest' });
  }

  async function load() {
    try {
      const res = await fetch('/api/status');
      const data = await res.json();
      profiles = data.Profiles || [];
    } catch (_) {
      profiles = [];
    }
    // Default selection: the account with the most room left (not the active one).
    let best = -1;
    let bestRoom = -1;
    profiles.forEach((p, i) => {
      if (p.Active || isExpired(p)) return;
      const room = headroom(p.Usage);
      const r = room === null ? -0.5 : room - (p.Spare ? 100 : 0);
      if (r > bestRoom) {
        bestRoom = r;
        best = i;
      }
    });
    sel = best >= 0 ? best : 0;
    const hint = document.getElementById('quickBestHint');
    hint.textContent = best >= 0 ? `most room: ${profiles[best].DisplayName || profiles[best].Name}` : '';
    render();
  }

  async function choose(p) {
    if (!p || busy) return;
    if (p.Active) return hide();
    busy = true;
    input.disabled = true;
    list.innerHTML = `<div class="quick-empty">Switching to ${String(p.DisplayName || p.Name).replace(/</g, '&lt;')}…</div>`;
    try {
      const res = await fetch('/api/switch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: p.Name })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Switch failed');
      if (desktop.quickSwitched) await desktop.quickSwitched();
      hide();
    } catch (err) {
      list.innerHTML = '';
      const msg = document.createElement('div');
      msg.className = 'quick-empty';
      msg.textContent = err.message || String(err);
      list.appendChild(msg);
    } finally {
      busy = false;
      input.disabled = false;
    }
  }

  input.addEventListener('input', () => {
    sel = 0;
    render();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') return hide();
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      sel = Math.min(shown.length - 1, sel + 1);
      render();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      sel = Math.max(0, sel - 1);
      render();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      choose(shown[sel]);
    }
  });

  function reset() {
    input.value = '';
    input.focus();
    load();
  }
  if (desktop.onQuickReset) desktop.onQuickReset(reset);
  reset();
})();
