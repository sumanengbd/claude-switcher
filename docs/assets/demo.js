/* Interactive Claude Switcher demo for the landing page hero.
   Sample accounts only; nothing leaves the page. Mount: <div id="demo"></div>. */
(() => {
  const root = document.getElementById('demo');
  if (!root) return;

  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const ua = navigator.userAgent || '';
  const isMac = /Mac/i.test((navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform || '') || /Mac OS X/.test(ua);
  const isTouch = window.matchMedia('(hover: none)').matches;
  const MOD = isMac ? '⌘⌥' : 'Ctrl+Alt+';

  const ICON = {
    play: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M8 5.5v13l11-6.5L8 5.5Z"/></svg>',
    stop: '<svg viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="6" width="12" height="12" rx="1.5"/></svg>',
    more: '<svg viewBox="0 0 24 24" fill="currentColor"><circle cx="12" cy="5" r="1.7"/><circle cx="12" cy="12" r="1.7"/><circle cx="12" cy="19" r="1.7"/></svg>',
    plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>',
    box: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 8h16v11H4z"/><path d="M8 8V6.5A1.5 1.5 0 0 1 9.5 5h5A1.5 1.5 0 0 1 16 6.5V8"/><path d="M4 12h16"/></svg>',
    heart: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 21s-7-4.5-7-10a4 4 0 0 1 7-2.5A4 4 0 0 1 19 11c0 5.5-7 10-7 10Z"/></svg>',
    sync: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12a8 8 0 0 1 14.2-5"/><path d="M18 4v4h-4"/><path d="M20 12a8 8 0 0 1-14.2 5"/><path d="M6 20v-4h4"/></svg>',
    term: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="m7 10 3 2-3 2M13 15h4"/></svg>',
    folder: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7h6l2 2h10v10H3V7Z"/></svg>',
    gear: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19 12a7 7 0 0 0-.1-1.2l2-1.6-2-3.4-2.4 1a7 7 0 0 0-2-1.2L14 3h-4l-.5 2.6a7 7 0 0 0-2 1.2l-2.4-1-2 3.4 2 1.6A7 7 0 0 0 5 12c0 .4 0 .8.1 1.2l-2 1.6 2 3.4 2.4-1a7 7 0 0 0 2 1.2L10 21h4l.5-2.6a7 7 0 0 0 2-1.2l2.4 1 2-3.4-2-1.6c.1-.4.1-.8.1-1.2Z"/></svg>',
    pin: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m12 17 -5 4V5a2 2 0 0 1 2-2h6a2 2 0 0 1 2 2v16Z"/></svg>',
    edit: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20h4L19 9l-4-4L4 16v4Z"/></svg>',
    tag: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12V4h8l10 10-8 8L3 12Z"/><circle cx="7.5" cy="7.5" r="1.2"/></svg>',
    share: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v12M7 8l5-5 5 5"/><path d="M5 14v6h14v-6"/></svg>',
    restore: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/></svg>',
    trash: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg>'
  };

  const COLORS = ['#8b5cf6', '#22c55e', '#eab308', '#3b82f6', '#ec4899', '#14b8a6'];
  let accounts = [
    { id: 'work', name: 'Work', sub: 'Team plan · design team', c: COLORS[0], five: 72, seven: 46, reset: 42, base: 72 },
    { id: 'personal', name: 'Personal', sub: 'Pro plan', c: COLORS[1], five: 12, seven: 20, reset: 188, base: 12 },
    { id: 'client', name: 'Client', sub: 'Max plan · Acme project', c: COLORS[2], five: 4, seven: 9, reset: 251, base: 4, spare: true }
  ];
  let activeId = 'work';
  let running = true;
  let busy = null; // { from, to, phase }
  let query = '';
  let lastBackup = '2h ago';
  let version = '';
  let nextId = 1;
  const RATE = 1.6; // % of the 5-hour window used per simulated minute

  /* ---------- skeleton ---------- */
  root.className = 'demo' + (isMac ? ' is-mac' : '');
  root.dataset.theme = 'dark';
  root.setAttribute('role', 'region');
  root.setAttribute('aria-label', 'Interactive demo of Claude Switcher with sample accounts');
  root.innerHTML = `
    <div class="d-title">
      <div class="d-title-left"><img src="assets/favicon.png" alt="" /><span>Claude Switcher</span></div>
      <div class="d-win">
        <button type="button" data-act="min" title="Minimize" aria-label="Minimize">─</button>
        <button type="button" data-act="max" title="Maximize" aria-label="Maximize">□</button>
        <button type="button" class="close" data-act="tray" title="Close to tray" aria-label="Close to tray">✕</button>
      </div>
      <div class="d-lights" aria-hidden="true"><i data-act="tray"></i><i data-act="min"></i><i data-act="max"></i></div>
    </div>
    <div class="d-body">
      <div class="d-page">
        <div class="d-head">
          <div><h3>Your Claude instances</h3><p>Each instance has its own profile, session, color, and usage.</p></div>
          <div class="d-icons">
            <button type="button" class="d-icon" data-act="settings" title="Settings" aria-label="Settings">⚙</button>
            <button type="button" class="d-icon" data-act="theme" title="Toggle theme" aria-label="Toggle theme"><span class="d-theme-ico">☀</span></button>
          </div>
        </div>
        <div class="d-tools">
          <input class="d-search" type="search" placeholder="Search name, label, notes, tags…" aria-label="Search accounts" />
          <button type="button" class="d-btn" data-act="quick" title="Quick switch (${MOD}K)">Quick switch <span class="d-kbd">${MOD}K</span></button>
        </div>
        <div class="d-card">
          <div class="d-th"><span>Name</span><span>Usage</span><span>Status</span></div>
          <div class="d-list"></div>
        </div>
        <div class="d-toolbar">
          <button type="button" class="d-btn opt" data-act="backups">${ICON.box}Backups</button>
          <button type="button" class="d-btn opt" data-act="health">${ICON.heart}Health check</button>
          <button type="button" class="d-btn primary" data-act="new">${ICON.plus}New instance</button>
        </div>
      </div>
      <div class="d-foot">
        <span class="d-backup">Last backup ${lastBackup}</span>
        <span style="display:flex;gap:10px;align-items:center">
          <button type="button" class="d-link" data-act="update">${ICON.sync}<span>Check update</span></button>
          <span class="d-ver"></span>
        </span>
      </div>
    </div>
    <div class="d-tray-msg"><div>Claude Switcher is still running in the ${isMac ? 'menu bar' : 'tray'}.<br />Hotkeys keep working: try ${MOD}1.<br /><button type="button" class="d-btn primary" data-act="restore-win">Open Claude Switcher</button></div></div>
    <div class="d-toasts" aria-live="polite"></div>`;

  const $ = (s) => root.querySelector(s);
  const list = $('.d-list');
  const toasts = $('.d-toasts');
  const rows = new Map();

  /* ---------- helpers ---------- */
  const level = (v) => (v >= 90 ? 'hot' : v >= 70 ? 'warn' : '');
  const dur = (min) => {
    min = Math.max(0, Math.round(min));
    const h = Math.floor(min / 60);
    const m = min % 60;
    return h ? `${h}h ${m}m` : `${m}m`;
  };
  const byId = (id) => accounts.find((a) => a.id === id);
  const active = () => byId(activeId);
  const ordered = () => [...accounts].sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0));
  const visible = () => ordered().filter((a) => !query || `${a.name} ${a.sub}`.toLowerCase().includes(query));
  const wait = (ms) => new Promise((r) => setTimeout(r, reduced ? Math.min(ms, 120) : ms));

  function toast(html, kind = '', ms = 2600, undo) {
    const t = document.createElement('div');
    t.className = 'd-toast';
    t.innerHTML = `<span class="dot ${kind}"></span><span class="msg"></span>`;
    t.querySelector('.msg').innerHTML = html;
    if (undo) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'd-link';
      b.style.cssText = 'color:#e8916f;font-weight:600;pointer-events:auto;margin-left:6px';
      b.textContent = 'Undo';
      b.addEventListener('click', () => { undo(); close(); });
      t.append(b);
    }
    toasts.append(t);
    while (toasts.children.length > 2) toasts.firstElementChild.remove();
    let done = false;
    function close() {
      if (done) return;
      done = true;
      t.classList.add('out');
      setTimeout(() => t.remove(), 260);
    }
    setTimeout(close, ms);
    return t;
  }
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  /* ---------- rows ---------- */
  function makeRow(a, animate) {
    const row = document.createElement('div');
    row.className = 'd-row' + (animate ? ' enter' : '');
    row.dataset.id = a.id;
    row.innerHTML = `
      <div class="d-main">
        <span class="d-rail"></span>
        <div class="d-text">
          <div class="d-name-row"><span class="d-pin" hidden>★</span><span class="d-name"></span><span class="d-badge spare" hidden>Spare</span><span class="d-badge bad signin" hidden>Needs sign-in</span></div>
          <div class="d-sub"></div>
        </div>
      </div>
      <div class="d-usage"></div>
      <div class="d-right">
        <span class="d-status"></span>
        <button type="button" class="d-sq d-stop" title="Stop" aria-label="Stop Claude">${ICON.stop}</button>
        <button type="button" class="d-sq d-play" title="Start / Switch" aria-label="Start or switch to this account">${ICON.play}</button>
        <button type="button" class="d-sq d-more" title="More" aria-label="More actions" aria-haspopup="menu" aria-expanded="false">${ICON.more}</button>
      </div>`;
    row.querySelector('.d-play').addEventListener('click', (e) => { e.stopPropagation(); switchTo(a.id); });
    row.querySelector('.d-stop').addEventListener('click', (e) => { e.stopPropagation(); stopClaude(); });
    row.querySelector('.d-more').addEventListener('click', (e) => { e.stopPropagation(); toggleMenu(a.id, e.currentTarget); });
    row.addEventListener('dblclick', (e) => { if (!e.target.closest('button')) switchTo(a.id); });
    row.addEventListener('animationend', () => row.classList.remove('enter', 'flash'));
    return row;
  }

  function meter(label, v, reset) {
    const val = Math.max(0, Math.min(100, Math.round(v)));
    return `<div class="d-meter ${level(val)}"><div class="d-meter-head"><span class="d-meter-label">${label}</span><span class="d-meter-pct">${val}%${reset ? ` <span style="color:var(--d-muted);font-weight:500">· ${reset}</span>` : ''}</span></div><div class="d-track"><div class="d-fill" style="width:${val}%"></div></div></div>`;
  }

  function paintRow(row, a) {
    const isActive = a.id === activeId;
    row.classList.toggle('active', isActive);
    row.style.setProperty('--c', a.c);
    const nameEl = row.querySelector('.d-name');
    if (nameEl.getAttribute('contenteditable') !== 'true') nameEl.textContent = a.name;
    const subEl = row.querySelector('.d-sub');
    if (subEl.getAttribute('contenteditable') !== 'true') subEl.textContent = a.sub;
    row.querySelector('.d-pin').hidden = !a.pinned;
    row.querySelector('.spare').hidden = !a.spare;
    row.querySelector('.signin').hidden = !a.needsSignIn;

    // Usage: update fills in place so widths animate.
    const usage = row.querySelector('.d-usage');
    if (a.needsSignIn) {
      usage.innerHTML = '<span class="d-none">Sign in to see usage</span>';
    } else {
      const forecast = isActive && running && a.five >= 50 ? (100 - a.five) / RATE : null;
      const fc = forecast != null && forecast < a.reset ? `<div class="d-forecast ${forecast <= 30 ? 'hot' : ''}">5h full in ~${dur(forecast)} at this pace</div>` : '';
      const html = meter('5h', a.five, `resets ${dur(a.reset)}`) + meter('7d', a.seven) + fc;
      const meters = usage.querySelectorAll('.d-meter');
      if (meters.length === 2) {
        const vals = [a.five, a.seven];
        meters.forEach((m, i) => {
          const val = Math.round(vals[i]);
          m.className = 'd-meter ' + level(val);
          m.querySelector('.d-fill').style.width = val + '%';
          m.querySelector('.d-meter-pct').innerHTML = `${val}%${i === 0 ? ` <span style="color:var(--d-muted);font-weight:500">· resets ${dur(a.reset)}</span>` : ''}`;
        });
        const old = usage.querySelector('.d-forecast');
        if (old) old.remove();
        if (fc) usage.insertAdjacentHTML('beforeend', fc);
      } else {
        usage.innerHTML = html;
      }
    }

    // Status
    const st = row.querySelector('.d-status');
    let text = 'Stopped';
    let cls = '';
    if (busy && busy.to === a.id) { text = busy.phase === 'start' ? 'Starting…' : 'Waiting…'; cls = 'busy'; }
    else if (busy && busy.from === a.id && busy.phase === 'stop') { text = 'Stopping…'; cls = 'busy'; }
    else if (isActive && running) { text = 'Running'; cls = 'running'; }
    else if (isActive) { text = 'Active'; cls = 'busy'; }
    st.className = 'd-status ' + cls;
    st.innerHTML = cls === 'busy' && busy ? `<span class="d-spin"></span>${text}` : text;
    row.querySelector('.d-stop').hidden = !(isActive && running);
    row.querySelector('.d-play').disabled = !!busy;
    row.querySelector('.d-play').title = isActive && running ? 'Running' : 'Start / Switch';
  }

  function paint() {
    const vis = visible();
    for (const [id, row] of rows) {
      if (!byId(id)) { row.remove(); rows.delete(id); }
    }
    const empty = list.querySelector('.d-empty');
    if (empty) empty.remove();
    for (const a of ordered()) {
      let row = rows.get(a.id);
      if (!row) { row = makeRow(a, painted); rows.set(a.id, row); }
      row.hidden = !vis.includes(a);
      paintRow(row, a);
      list.append(row); // keeps order (pinned first)
    }
    if (!vis.length) {
      const e = document.createElement('div');
      e.className = 'd-empty';
      e.textContent = accounts.length ? 'No instances match your search.' : 'No instances yet. Create one with + New instance.';
      list.append(e);
    }
  }
  let painted = false;

  /* ---------- actions ---------- */
  async function switchTo(id, why) {
    const target = byId(id);
    if (!target || busy) return;
    closeMenu();
    if (target.needsSignIn) {
      toast(`<b>${esc(target.name)}</b> opens Claude so you can sign in once. After that it's one click.`, 'info', 3400);
      busy = { from: activeId, to: id, phase: 'stop' };
      paint(); await wait(450);
      busy.phase = 'start'; paint(); await wait(900);
      target.needsSignIn = false; target.five = 0; target.seven = 0; target.base = 0; target.reset = 300;
      activeId = id; running = true; busy = null;
      flash(id); paint();
      toast(`Signed in. <b>${esc(target.name)}</b> is ready.`);
      return;
    }
    if (id === activeId && running) {
      toast(`<b>${esc(target.name)}</b> is already running.`, 'info', 1800);
      flash(id);
      return;
    }
    const from = activeId;
    busy = { from, to: id, phase: running ? 'stop' : 'start' };
    paint();
    if (running) { await wait(500); busy.phase = 'start'; paint(); }
    await wait(850);
    activeId = id; running = true; busy = null;
    flash(id);
    paint();
    if (why) toast(why, 'warn', 3600);
    else toast(`<b>Switched to ${esc(target.name)}</b> · Claude restarted, already signed in.`);
  }

  async function stopClaude() {
    if (busy || !running) return;
    closeMenu();
    busy = { from: activeId, to: null, phase: 'stop' };
    paint();
    await wait(600);
    busy = null; running = false;
    paint();
    toast('Claude stopped. Press ▶ on any account to start it.', 'info');
  }

  function flash(id) {
    const r = rows.get(id);
    if (!r || reduced) return;
    r.classList.remove('flash');
    void r.offsetWidth;
    r.classList.add('flash');
  }

  function mostRoom(exclude) {
    return accounts.filter((a) => a.id !== exclude && !a.needsSignIn).sort((a, b) => a.five - b.five)[0];
  }

  function inlineEdit(id, field) {
    const row = rows.get(id);
    const a = byId(id);
    if (!row || !a) return;
    const el = row.querySelector(field === 'name' ? '.d-name' : '.d-sub');
    el.setAttribute('contenteditable', 'true');
    el.setAttribute('spellcheck', 'false');
    el.focus();
    const range = document.createRange();
    range.selectNodeContents(el);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    const finish = (save) => {
      el.removeEventListener('keydown', onKey);
      el.removeEventListener('blur', onBlur);
      el.removeAttribute('contenteditable');
      const v = el.textContent.replace(/\s+/g, ' ').trim().slice(0, field === 'name' ? 24 : 40);
      if (save && v) {
        a[field] = v;
        if (field === 'name') toast(`Renamed to <b>${esc(v)}</b>.`);
      }
      paint();
    };
    const onKey = (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') { e.preventDefault(); finish(true); }
      if (e.key === 'Escape') { e.preventDefault(); finish(false); }
    };
    const onBlur = () => finish(true);
    el.addEventListener('keydown', onKey);
    el.addEventListener('blur', onBlur);
  }

  function removeAccount(id) {
    const a = byId(id);
    if (!a) return;
    if (id === activeId) {
      toast('Switch to another account before removing this one.', 'warn');
      return;
    }
    const idx = accounts.indexOf(a);
    const row = rows.get(id);
    const doRemove = () => {
      accounts = accounts.filter((x) => x.id !== id);
      paint();
      toast(`Removed <b>${esc(a.name)}</b>.`, 'info', 4200, () => {
        accounts.splice(Math.min(idx, accounts.length), 0, a);
        painted = true;
        paint();
        flash(a.id);
      });
    };
    if (row && !reduced) { row.classList.add('leave'); setTimeout(doRemove, 280); } else doRemove();
  }

  function addAccount() {
    if (accounts.length >= 6) { toast('That’s plenty for a demo. The real app has no limit.', 'info'); return; }
    const id = 'new' + nextId++;
    const a = { id, name: 'New account', sub: 'Fresh sign-in', c: COLORS[accounts.length % COLORS.length], five: 0, seven: 0, reset: 300, base: 0, needsSignIn: true };
    accounts.push(a);
    query = '';
    $('.d-search').value = '';
    paint();
    toast('New instance created. Type a name, then press ▶ to sign in.', 'info', 3200);
    setTimeout(() => inlineEdit(id, 'name'), 60);
  }

  async function backupAll(single) {
    const label = single ? esc(byId(single).name) : `${accounts.length} profiles`;
    const t = toast(`<span class="d-spin" style="display:inline-block;vertical-align:-1px;margin-right:6px"></span>Backing up ${label}…`, 'info', 1400);
    await wait(1200);
    lastBackup = 'just now';
    $('.d-backup').textContent = `Last backup ${lastBackup}`;
    toast(`Backup saved · ${single ? '2.1' : (accounts.length * 2.1).toFixed(1)} MB, sign-ins and settings only.`);
    return t;
  }

  /* ---------- row menu ---------- */
  let menu = null;
  let menuFor = null;
  let armedRemove = null;

  function closeMenu() {
    if (!menu) return;
    menu.remove();
    menu = null;
    root.querySelectorAll('.d-sq.d-more[aria-expanded="true"]').forEach((b) => b.setAttribute('aria-expanded', 'false'));
    menuFor = null;
    armedRemove = null;
  }

  function toggleMenu(id, anchor) {
    if (menu && menuFor === id) return closeMenu();
    closeMenu();
    const a = byId(id);
    const isRun = id === activeId && running;
    menuFor = id;
    anchor.setAttribute('aria-expanded', 'true');
    menu = document.createElement('div');
    menu.className = 'd-menu';
    menu.setAttribute('role', 'menu');
    const items = [
      ['start', ICON.play, 'Start / Switch', isRun],
      ['stop', ICON.stop, 'Stop Claude', !isRun],
      ['cli', ICON.term, 'Open Claude Code CLI'],
      ['cli-folder', ICON.folder, 'Open Claude Code in folder…'],
      '-',
      ['settings', ICON.gear, 'Account settings…'],
      ['pin', ICON.pin, a.pinned ? 'Unpin' : 'Pin to top'],
      ['rename', ICON.edit, 'Rename…'],
      ['label', ICON.tag, 'Edit label…'],
      '-',
      ['export', ICON.box, 'Backup this profile…'],
      ['share', ICON.share, 'Export share pack…'],
      ['restore', ICON.restore, 'Restore this profile…'],
      '-',
      ['remove', ICON.trash, 'Remove', false, 'danger']
    ];
    for (const it of items) {
      if (it === '-') { const s = document.createElement('div'); s.className = 'd-sep'; menu.append(s); continue; }
      const [act, ico, label, disabled, cls] = it;
      const b = document.createElement('button');
      b.type = 'button';
      b.setAttribute('role', 'menuitem');
      b.dataset.menu = act;
      if (cls) b.className = cls;
      b.disabled = !!disabled;
      b.innerHTML = `<span class="ico">${ico}</span><span class="lbl"></span>`;
      b.querySelector('.lbl').textContent = label;
      menu.append(b);
    }
    menu.addEventListener('click', (e) => {
      const b = e.target.closest('button[data-menu]');
      if (!b || b.disabled) return;
      e.stopPropagation();
      menuAction(b.dataset.menu, id, b);
    });
    menu.addEventListener('keydown', (e) => {
      const btns = [...menu.querySelectorAll('button:not(:disabled)')];
      const i = btns.indexOf(document.activeElement);
      if (e.key === 'ArrowDown') { e.preventDefault(); btns[(i + 1) % btns.length].focus(); }
      if (e.key === 'ArrowUp') { e.preventDefault(); btns[(i - 1 + btns.length) % btns.length].focus(); }
      if (e.key === 'Escape') { e.preventDefault(); closeMenu(); anchor.focus(); }
    });
    root.append(menu);
    const r = anchor.getBoundingClientRect();
    const box = root.getBoundingClientRect();
    const mh = menu.offsetHeight;
    const mw = menu.offsetWidth;
    let top = r.bottom - box.top + 6;
    if (top + mh > box.height - 6 && r.top - box.top - mh - 6 > 4) { top = r.top - box.top - mh - 6; menu.classList.add('up'); }
    top = Math.max(4, Math.min(top, box.height - mh - 4));
    const left = Math.max(6, Math.min(r.right - box.left - mw, box.width - mw - 6));
    menu.style.top = top + 'px';
    menu.style.left = left + 'px';
    if (!isTouch) setTimeout(() => menu && menu.querySelector('button:not(:disabled)').focus({ preventScroll: true }), 10);
  }

  function menuAction(act, id, btn) {
    const a = byId(id);
    if (act === 'remove') {
      if (armedRemove !== id) {
        armedRemove = id;
        btn.querySelector('.lbl').textContent = 'Click again to remove';
        return;
      }
      closeMenu();
      removeAccount(id);
      return;
    }
    closeMenu();
    switch (act) {
      case 'start': switchTo(id); break;
      case 'stop': stopClaude(); break;
      case 'cli': toast(`Opening Claude Code signed in as <b>${esc(a.name)}</b>…`, 'info'); break;
      case 'cli-folder': toast(`Pick a folder and Claude Code opens there as <b>${esc(a.name)}</b>.`, 'info'); break;
      case 'settings': toast(`Account settings: plan cost, default folder, model and environment for <b>${esc(a.name)}</b>.`, 'info', 3400); break;
      case 'pin':
        a.pinned = !a.pinned;
        paint();
        flash(id);
        toast(a.pinned ? `<b>${esc(a.name)}</b> pinned to the top.` : `<b>${esc(a.name)}</b> unpinned.`);
        break;
      case 'rename': inlineEdit(id, 'name'); break;
      case 'label': inlineEdit(id, 'sub'); break;
      case 'export': backupAll(id); break;
      case 'share': toast('Share pack: a password-protected zip to move this account to another PC.', 'info', 3400); break;
      case 'restore': toast('Restore shows a preview of what changes before anything is overwritten.', 'info', 3400); break;
    }
  }

  /* ---------- quick switcher ---------- */
  let overlay = null;
  function openQuick() {
    if (overlay || root.classList.contains('tray')) return;
    closeMenu();
    overlay = document.createElement('div');
    overlay.className = 'd-overlay';
    overlay.innerHTML = `<div class="d-qs" role="dialog" aria-label="Quick switch"><input type="text" placeholder="Switch to account…" aria-label="Search accounts" /><div class="d-qs-list" role="listbox"></div><div class="d-qs-hint">↑↓ to choose · Enter to switch · Esc to close · ${MOD}0 picks the most room</div></div>`;
    root.append(overlay);
    const input = overlay.querySelector('input');
    const box = overlay.querySelector('.d-qs-list');
    let sel = 0;
    let items = [];
    const draw = () => {
      const q = input.value.toLowerCase().trim();
      items = ordered().filter((a) => !q || a.name.toLowerCase().includes(q));
      sel = Math.min(sel, Math.max(0, items.length - 1));
      box.innerHTML = '';
      if (!items.length) { box.innerHTML = '<div class="d-qs-item" style="color:var(--d-muted)">No matches</div>'; return; }
      items.forEach((a, i) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'd-qs-item' + (i === sel ? ' sel' : '');
        b.style.setProperty('--c', a.c);
        b.innerHTML = '<span class="dot"></span><span class="nm"></span><span class="meta"></span>';
        b.querySelector('.nm').textContent = a.name;
        b.querySelector('.meta').textContent = a.id === activeId && running ? 'Running' : a.needsSignIn ? 'Needs sign-in' : `5h ${Math.round(a.five)}% · ${MOD}${ordered().indexOf(a) + 1}`;
        b.addEventListener('mouseenter', () => { sel = i; box.querySelectorAll('.d-qs-item').forEach((x, j) => x.classList.toggle('sel', j === sel)); });
        b.addEventListener('click', () => { closeQuick(); switchTo(a.id); });
        box.append(b);
      });
    };
    input.addEventListener('input', () => { sel = 0; draw(); });
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'ArrowDown') { e.preventDefault(); sel = (sel + 1) % Math.max(1, items.length); draw(); }
      if (e.key === 'ArrowUp') { e.preventDefault(); sel = (sel - 1 + items.length) % Math.max(1, items.length); draw(); }
      if (e.key === 'Enter' && items[sel]) { e.preventDefault(); const id = items[sel].id; closeQuick(); switchTo(id); }
      if (e.key === 'Escape') { e.preventDefault(); closeQuick(); }
    });
    overlay.addEventListener('click', (e) => { if (e.target === overlay) closeQuick(); });
    draw();
    setTimeout(() => input.focus({ preventScroll: true }), 20);
  }
  function closeQuick() {
    if (!overlay) return;
    overlay.remove();
    overlay = null;
  }

  /* ---------- top-level controls ---------- */
  root.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    const act = b.dataset.act;
    switch (act) {
      case 'theme': {
        const dark = root.dataset.theme === 'dark';
        root.dataset.theme = dark ? 'light' : 'dark';
        $('.d-theme-ico').textContent = dark ? '☾' : '☀';
        break;
      }
      case 'settings': toast(`Settings: auto-switch at 90%, usage alerts, hotkeys, backups and more.`, 'info', 3200); break;
      case 'quick': openQuick(); break;
      case 'backups': backupAll(); break;
      case 'health': {
        await wait(400);
        const n = accounts.filter((a) => !a.needsSignIn).length;
        const bad = accounts.length - n;
        toast(`Health check: ${n} profile${n === 1 ? '' : 's'} OK${bad ? `, ${bad} need${bad === 1 ? 's' : ''} sign-in` : ''}.`, bad ? 'warn' : '');
        break;
      }
      case 'new': addAccount(); break;
      case 'update': {
        const lbl = b.querySelector('span');
        lbl.textContent = 'Checking…';
        b.disabled = true;
        await wait(1000);
        lbl.textContent = 'Check update';
        b.disabled = false;
        toast(`You're on the latest version${version ? ` (v${esc(version)})` : ''}.`);
        break;
      }
      case 'min':
      case 'tray':
        closeMenu(); closeQuick();
        root.classList.add('tray');
        break;
      case 'restore-win':
        root.classList.remove('tray');
        break;
      case 'max':
        toast('Already full size in this demo. The real window resizes freely.', 'info');
        break;
    }
  });

  $('.d-search').addEventListener('input', (e) => {
    query = e.target.value.toLowerCase().trim();
    paint();
  });
  $('.d-search').addEventListener('keydown', (e) => e.stopPropagation());

  document.addEventListener('click', (e) => {
    if (menu && !menu.contains(e.target)) closeMenu();
  });

  // Global hotkeys, same as the app: Ctrl+Alt+1..9 / ⌘⌥1..9, 0 = most room, K = quick switch.
  document.addEventListener('keydown', (e) => {
    const mod = isMac ? e.metaKey && e.altKey : e.ctrlKey && e.altKey;
    if (e.key === 'Escape') { closeMenu(); closeQuick(); }
    if (!mod) return;
    const t = e.target;
    if (t && (t.isContentEditable || (/INPUT|TEXTAREA|SELECT/.test(t.tagName) && !root.contains(t)))) return;
    const m = /^Digit(\d)$/.exec(e.code || '');
    if (e.code === 'KeyK') {
      e.preventDefault();
      root.classList.remove('tray');
      openQuick();
    } else if (m) {
      e.preventDefault();
      const n = Number(m[1]);
      const target = n === 0 ? mostRoom(running ? activeId : null) : ordered()[n - 1];
      if (target) {
        toast(`<b>${MOD}${n}</b> → ${esc(target.name)}`, 'info', 1400);
        switchTo(target.id);
      }
    }
  });

  /* ---------- live usage ---------- */
  let inView = true;
  if ('IntersectionObserver' in window) {
    new IntersectionObserver((ents) => { inView = ents[0].isIntersecting; }, { threshold: 0.25 }).observe(root);
  }
  let autoSwitched = 0;
  function tick() {
    if (document.hidden || !inView || busy || reduced) return;
    for (const a of accounts) {
      if (a.needsSignIn) continue;
      a.reset -= 1;
      if (a.reset <= 0) { a.five = 0; a.base = 0; a.reset = 300; }
      if (a.id === activeId && running) {
        a.five = Math.min(100, a.five + RATE);
        a.seven = Math.min(100, a.seven + RATE / 9);
      } else if (a.five > a.base) {
        a.five = Math.max(a.base, a.five - 0.6);
      }
    }
    const cur = active();
    if (cur && running && cur.five >= 90 && !menu && !overlay) {
      const to = mostRoom(cur.id);
      if (to && to.five < 70) {
        autoSwitched++;
        cur.base = Math.min(cur.five, 60); // its window keeps rolling down while unused
        switchTo(to.id, `<b>Auto-switched to ${esc(to.name)}</b>: ${esc(cur.name)} reached 90% of its 5-hour limit.`);
        return;
      }
    }
    paint();
  }
  setInterval(tick, 1800);

  /* ---------- public ---------- */
  window.csDemo = {
    setVersion(v) {
      version = String(v || '').replace(/^v/, '');
      $('.d-ver').textContent = version ? `v${version}` : '';
    }
  };

  paint();
  painted = true;
})();
