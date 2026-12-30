/*
 * Shared by every page of the website: finds the latest release, sets the right
 * button for the visitor's system, and runs the "Notify me for Mac" and
 * "What happens next" windows. No version is written here: it always comes from
 * GitHub, so publishing a release updates every page.
 */
window.CS = (() => {
  'use strict';
  const REPO = 'sumanengbd/claude-switcher';
  const RELEASES = `https://github.com/${REPO}/releases/latest`;
  const HOME = new URL('../', document.currentScript.src).pathname;
  // Public values: the anon key can only call the functions named here (nothing is readable with it).
  const SUPABASE_URL = 'https://aykljjpgwwllkkmqelyo.supabase.co';
  const ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImF5a2xqanBnd3dsbGtrbXFlbHlvIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTY5MjMxNTksImV4cCI6MjExMjQ5OTE1OX0.6L_UshJjT1z7QNWJIjQ7jAqD_WQ9dTqtJfkuexg7vSc';
  // Anonymous page counters. Turn on only after supabase/site-events.sql is installed.
  const COUNT_EVENTS = false;

  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const rpc = (name, body, extra) => fetch(`${SUPABASE_URL}/rest/v1/rpc/${name}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', apikey: ANON_KEY, Authorization: `Bearer ${ANON_KEY}` },
    body: JSON.stringify(body),
    ...extra
  });

  /* ---------- the visitor's system ---------- */
  const ua = navigator.userAgent || '';
  const plat = (navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform || '';
  const isAndroid = /Android/.test(ua);
  // iPads say they are Macs, but have a touch screen.
  const isIOS = /iPhone|iPad|iPod/.test(ua) || (/Mac/i.test(plat) && navigator.maxTouchPoints > 1);
  const os = isIOS || isAndroid ? 'mobile'
    : /Mac/i.test(plat) || /Mac OS X/.test(ua) ? 'mac'
      : /Win/i.test(plat) || /Windows/.test(ua) ? 'win' : 'other';
  const osLabel = { win: 'Windows', mac: 'macOS', mobile: isIOS ? 'iOS' : 'Android', other: plat || 'Other' }[os];

  /* ---------- latest release ---------- */
  const PATTERNS = { setup: /Setup.*\.exe$/i, portable: /Portable.*\.exe$/i, arm64: /mac-arm64\.dmg$/i, x64: /mac-x64\.dmg$/i };
  const mb = (b) => (b ? `${(b / 1048576).toFixed(0)} MB` : '');
  const niceDate = (iso) => (iso ? new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : '');
  const sha = (d) => (/^(sha256:)?[a-f0-9]{64}$/i.test(d || '') ? d.replace(/^sha256:/i, '').toLowerCase() : '');

  // A heading such as "New features", else "What's new" or "New look".
  const NEWS = [/^#+\s*new features/im, /^#+\s*(what.?s new|new\b)/im];
  const newsOf = (md) => NEWS.find((re) => re.test(md || ''));
  function parseNotes(md) {
    const lines = String(md || '').split(/\r?\n/);
    const re = newsOf(md);
    if (!re) return [];
    const out = [];
    for (let i = lines.findIndex((l) => re.test(l)) + 1; i < lines.length && out.length < 3; i++) {
      if (/^#/.test(lines[i]) && out.length) break;
      const m = /^\s*[-*]\s+(.*)$/.exec(lines[i]);
      if (m) out.push(m[1].replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/`/g, '').trim());
    }
    return out;
  }
  /** What a release without new features changed, e.g. "anonymous usage stats". */
  function otherChange(md) {
    const m = /^###\s+(?!downloads)(?:changed|fixed|improved)?:?\s*(.+)$/im.exec(md || '');
    return m ? m[1].trim() : '';
  }

  async function fromGitHubApi() {
    const res = await fetch(`https://api.github.com/repos/${REPO}/releases?per_page=10`, { headers: { Accept: 'application/vnd.github+json' } });
    if (!res.ok) throw new Error(`GitHub API ${res.status}`);
    const all = (await res.json()).filter((x) => !x.draft && !x.prerelease);
    const r = all[0];
    if (!r) throw new Error('no releases');
    // A small release may list no new features: then show the last one that did, and say so.
    const news = all.find((x) => newsOf(x.body)) || null;
    const files = {};
    for (const a of r.assets || []) {
      for (const [k, re] of Object.entries(PATTERNS)) {
        if (re.test(a.name)) files[k] = { url: a.browser_download_url, size: a.size, name: a.name, sha256: sha(a.digest) };
      }
    }
    return {
      version: String(r.tag_name || '').replace(/^v/, ''), date: r.published_at, url: r.html_url, files,
      notes: news ? parseNotes(news.body) : [], notesVersion: news ? news.tag_name : '', notesUrl: news ? news.html_url : '',
      also: news && news !== r ? otherChange(r.body) : ''
    };
  }

  // GitHub limits visitors who share an address. Fallback: the app's own update feed.
  async function fromFeed() {
    const res = await fetch(`https://raw.githubusercontent.com/${REPO}/main/release/version.json`, { cache: 'no-store' });
    if (!res.ok) throw new Error(`feed ${res.status}`);
    const m = await res.json();
    const d = m.downloads || {};
    const info = m.files || {};
    const files = {};
    const add = (key, url, extra) => { if (url) files[key] = { url, name: url.split('/').pop(), size: (extra || {}).size, sha256: sha((extra || {}).sha256) }; };
    add('setup', d['win32-x64'] || m.downloadUrl, info.setup);
    add('portable', info.portable && info.portable.url, info.portable);
    add('arm64', d['darwin-arm64']);
    add('x64', d['darwin-x64']);
    return { version: m.version, date: m.publishedAt, url: `https://github.com/${REPO}/releases/tag/v${m.version}`, files };
  }

  const KEY = 'cs-latest-4';
  async function load() {
    try {
      const c = JSON.parse(sessionStorage.getItem(KEY) || 'null');
      if (c && Date.now() - c.at < 10 * 60 * 1000) return c.data;
    } catch (_) {}
    let data;
    try { data = await fromGitHubApi(); } catch (_) { data = await fromFeed(); }
    try { sessionStorage.setItem(KEY, JSON.stringify({ at: Date.now(), data })); } catch (_) {}
    return data;
  }
  let version = '';
  const latest = load().then((rel) => { version = rel.version || ''; return rel; });

  /* ---------- anonymous counters (off until COUNT_EVENTS) ---------- */
  const slug = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9._-]+/g, '-').slice(0, 40);
  const visit = (() => {
    try {
      const saved = JSON.parse(sessionStorage.getItem('cs-visit') || 'null');
      if (saved) return saved;
    } catch (_) {}
    const q = new URLSearchParams(location.search);
    let ref = '';
    try { ref = new URL(document.referrer).hostname.replace(/^www\./, ''); } catch (_) {}
    // Only a broad label is kept, never the full address someone came from.
    const known = [[/google|bing|duckduckgo|yahoo|ecosia/, 'search'], [/github/, 'github'], [/reddit/, 'reddit'], [/youtube|youtu\.be/, 'youtube'],
      [/facebook|instagram|linkedin|t\.co$|twitter|x\.com$/, 'social'], [/chatgpt|openai|claude\.ai|perplexity|gemini/, 'ai']];
    const hit = known.find(([re]) => re.test(ref));
    const v = { source: slug(q.get('utm_source')) || (hit ? hit[1] : ref && ref !== location.hostname ? 'other' : 'direct'), campaign: slug(q.get('utm_campaign')), fresh: true };
    try { sessionStorage.setItem('cs-visit', JSON.stringify({ ...v, fresh: false })); } catch (_) {}
    return v;
  })();
  const noTrack = navigator.doNotTrack === '1' || navigator.globalPrivacyControl === true;
  function track(event, placement = '') {
    if (!COUNT_EVENTS || noTrack) return;
    rpc('cs_site_event', { p_event: event, p_source: visit.source, p_campaign: visit.campaign, p_os: os, p_placement: slug(placement), p_version: version }, { keepalive: true }).catch(() => {});
  }
  if (visit.fresh) track('visit', slug(location.pathname.replace(HOME, '')) || 'home');

  /* ---------- shared windows ---------- */
  const X = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>';
  const CHECK = '<div class="ok"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12 5 5L20 7"/></svg></div>';
  document.body.insertAdjacentHTML('beforeend', `
  <dialog id="notify" aria-labelledby="notify-title">
    <form class="dlg" id="notifyForm" novalidate>
      <div class="dlg-head">
        <div><h2 id="notify-title">Notify me for Mac</h2><p>The macOS version is coming soon. Leave your email and we’ll tell you when it’s ready.</p></div>
        <button class="x" type="button" data-close aria-label="Close">${X}</button>
      </div>
      <fieldset class="plain">
        <legend>Your Mac</legend>
        <div class="kinds three">
          <label><input type="radio" name="arch" value="Apple Silicon" /><span>Apple Silicon</span></label>
          <label><input type="radio" name="arch" value="Intel" /><span>Intel</span></label>
          <label><input type="radio" name="arch" value="(not sure which Mac)" /><span>Not sure</span></label>
        </div>
      </fieldset>
      <div class="field">
        <label for="nEmail">Email</label>
        <input id="nEmail" name="email" type="email" inputmode="email" maxlength="120" autocomplete="email" required aria-describedby="nMsg nPrivacy" />
      </div>
      <div class="field">
        <label for="nMessage">Message</label>
        <input id="nMessage" name="message" maxlength="300" />
      </div>
      <div class="hp" aria-hidden="true"><label for="nWebsite">Website</label><input id="nWebsite" name="website" tabindex="-1" autocomplete="off" /></div>
      <div class="form-msg" id="nMsg" role="alert"></div>
      <div class="dlg-foot">
        <small id="nPrivacy">Used only to tell you when the Mac version is ready. Only the maintainer can see it.</small>
        <button class="btn primary" type="submit" id="nSend">Notify me</button>
      </div>
    </form>
    <div class="dlg sent" id="notifySent" role="status" hidden>
      ${CHECK}<h2>You’re on the list</h2><p>We’ll email you when the Mac version is ready.</p>
      <button class="btn" type="button" data-close>Close</button>
    </div>
  </dialog>

  <dialog id="next" aria-labelledby="next-title">
    <div class="dlg">
      <div class="dlg-head">
        <div><h2 id="next-title">What happens next</h2><p>Your download is starting. <a id="nextRetry" href="${RELEASES}">Download again</a> if it doesn’t.</p></div>
        <button class="x" type="button" data-close aria-label="Close">${X}</button>
      </div>
      <ol class="next-steps">
        <li><div><b>Run the file you downloaded.</b> <span id="nextFile"></span></div></li>
        <li><div><b>If Windows shows a blue warning,</b> click <b>More info</b>, then <b>Run anyway</b>. The app isn’t code-signed yet. You can <a href="${HOME}#trust">check the file first</a>.</div></li>
        <li><div><b>Name your current account.</b> Your current Claude login becomes your first account, so keep Claude Desktop signed in.</div></li>
        <li><div><b>Add your second account</b> with <b>New account</b>. You sign in inside Claude itself, never in Claude Switcher.</div></li>
        <li><div><b>Make your first switch.</b> Click <b>Switch</b> next to the other account.</div></li>
      </ol>
      <p class="next-more">Then, if you like, turn on <a href="${HOME}guides/#tray">tray usage and startup</a>, <a href="${HOME}guides/#backup">automatic backup</a> or <a href="${HOME}guides/#auto-switch">auto-switch</a>.</p>
      <div class="dlg-foot">
        <small>Something not working? <a href="${HOME}#help">See common fixes</a></small>
        <button class="btn primary" type="button" data-close>Got it</button>
      </div>
    </div>
  </dialog>`);

  const $ = (id) => document.getElementById(id);
  let lastFocus = null;
  function open(dlg, focus) {
    lastFocus = document.activeElement;
    if (!dlg.open) dlg.showModal();
    if (focus) focus.focus();
  }
  document.querySelectorAll('#notify, #next').forEach((dlg) => {
    dlg.addEventListener('click', (e) => {
      if (e.target === dlg || e.target.closest('[data-close], a[href*="#"]')) dlg.close();
    });
    dlg.addEventListener('close', () => { if (lastFocus && lastFocus.isConnected) lastFocus.focus({ preventScroll: true }); });
  });

  /* ---------- Notify me for Mac ---------- */
  const form = $('notifyForm');
  const err = $('nMsg');
  let autoText = '';
  const say = (text, bad) => { err.textContent = text; err.className = `form-msg${bad ? ' err' : ''}`; $('nEmail').toggleAttribute('aria-invalid', !!bad && /email/i.test(text)); };
  // Keep the message in step with the chosen Mac, unless the visitor changed it.
  function fillMessage() {
    const arch = (form.querySelector('input[name="arch"]:checked') || {}).value;
    const text = `Notify me for macOS ${arch}`;
    if (!$('nMessage').value || $('nMessage').value === autoText) $('nMessage').value = text;
    autoText = text;
  }
  form.addEventListener('change', (e) => { if (e.target.name === 'arch') fillMessage(); });
  async function openNotify(arch, placement) {
    const pick = (value) => { form.querySelector(`input[name="arch"][value="${value}"]`).checked = true; fillMessage(); };
    form.hidden = false;
    $('notifySent').hidden = true;
    say('');
    if (arch) pick(arch);
    else if (!form.querySelector('input[name="arch"]:checked')) {
      pick('(not sure which Mac)');
      // Chrome and Edge can tell; Safari and Firefox cannot.
      if (os === 'mac' && navigator.userAgentData && navigator.userAgentData.getHighEntropyValues) {
        navigator.userAgentData.getHighEntropyValues(['architecture']).then((v) => {
          if (v.architecture) pick(v.architecture === 'arm' ? 'Apple Silicon' : 'Intel');
        }).catch(() => {});
      }
    }
    open($('notify'), $('nEmail'));
    track('notify_click', placement);
  }
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const email = $('nEmail').value.trim();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
      say(email ? 'That email doesn’t look right. Please check it.' : 'Please enter your email.', true);
      $('nEmail').focus();
      return;
    }
    fillMessage();
    // Always keep the Mac type, even if the text was changed.
    const note = $('nMessage').value.trim();
    const message = note === autoText ? note : `${autoText}\n\n${note}`;
    say('Sending…');
    $('nSend').disabled = true;
    try {
      const res = await rpc('cs_contact', {
        p_kind: 'other', p_name: '', p_email: email, p_message: message, p_app_version: '',
        p_os: osLabel, p_page: `${location.pathname}#notify-mac`, p_website: $('nWebsite').value
      });
      const body = await res.json().catch(() => null);
      if (!res.ok || !body || body.error) {
        const why = (body && (body.error || body.message)) || '';
        if (/too many/i.test(why)) {
          const mins = Math.max(1, Math.ceil((Number(body.retry_after) || 3600) / 60));
          say(`Too many requests right now. Please try again in about ${mins} minute${mins === 1 ? '' : 's'}.`, true);
        } else if (/email/i.test(why)) say('That email doesn’t look right. Please check it.', true);
        else say('That didn’t work, and you’re not on the list yet. Please try again.', true);
        return;
      }
      form.reset();
      autoText = '';
      say('');
      form.hidden = true;
      $('notifySent').hidden = false;
      $('notifySent').querySelector('button').focus();
      track('notify_sent');
    } catch (_) {
      say('Couldn’t reach the server. Check your connection and try again.', true);
    } finally {
      $('nSend').disabled = false;
    }
  });
  if (location.hash === '#notify-mac') openNotify('', 'link');

  /* ---------- the main button, on every page ---------- */
  const ICON = {
    down: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><path d="M5 21h14"/></svg>',
    bell: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9a6 6 0 0 1 12 0c0 6 2.5 7 2.5 7h-17S6 15 6 9z"/><path d="M10 20a2.2 2.2 0 0 0 4 0"/></svg>',
    win: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M4.5 3h6.7v8.2H3V4.5A1.5 1.5 0 0 1 4.5 3zM12.8 3h6.7A1.5 1.5 0 0 1 21 4.5v6.7h-8.2zM3 12.8h8.2V21H4.5A1.5 1.5 0 0 1 3 19.5zM12.8 12.8H21v6.7a1.5 1.5 0 0 1-1.5 1.5h-6.7z"/></svg>'
  };
  /**
   * <a data-cta="hero"> with .cta-label and, if wanted, .cta-sub: download for Windows
   * visitors, Notify me for Mac visitors. <a data-cta-alt> is the second choice, shown when the
   * system is unknown or a phone.
   */
  function setButtons(rel) {
    const f = (rel && rel.files) || {};
    const v = rel && rel.version ? `v${rel.version}` : '';
    const macFile = f.arm64 || f.x64;
    document.querySelectorAll('[data-cta]').forEach((a) => {
      const label = a.querySelector('.cta-label');
      const sub = a.querySelector('.cta-sub');
      const small = a.dataset.cta === 'nav';
      const icon = a.querySelector('svg');
      if (os === 'mac' && !macFile) {
        a.href = '#notify-mac';
        label.textContent = small ? 'Notify me' : 'Notify me for Mac';
        if (small) a.setAttribute('aria-label', 'Notify me for Mac');
        if (sub) sub.textContent = 'macOS version coming soon';
        icon.outerHTML = ICON.bell;
        return;
      }
      const file = os === 'mac' ? macFile : f.setup;
      a.href = file ? file.url : (rel && rel.url) || RELEASES;
      label.textContent = small ? 'Download' : os === 'mac' ? 'Download for Mac' : 'Download for Windows';
      if (sub) sub.textContent = [v || 'Latest version', file && mb(file.size), os === 'mobile' ? 'for your PC' : 'Free'].filter(Boolean).join(' · ');
    });
    document.querySelectorAll('[data-cta-alt]').forEach((a) => { a.hidden = !((os === 'other' || os === 'mobile') && !macFile); });
    document.querySelectorAll('[data-win-link]').forEach((a) => {
      // Mac visitors can still get the Windows file, for example for another computer.
      a.hidden = os !== 'mac';
      if (f.setup) a.href = f.setup.url;
    });
    document.querySelectorAll('[data-portable]').forEach((a) => { a.hidden = !f.portable; if (f.portable) a.href = f.portable.url; });
    document.querySelectorAll('[data-mac-soon]').forEach((n) => { n.hidden = !!macFile; });
  }
  setButtons(null);
  latest.then(setButtons, () => {});

  document.addEventListener('click', (e) => {
    const a = e.target.closest('a, button');
    if (!a) return;
    const placement = a.dataset.cta || a.dataset.place || '';
    if (a.dataset.notify !== undefined || a.getAttribute('href') === '#notify-mac') {
      e.preventDefault();
      openNotify(a.dataset.notify || '', placement);
      return;
    }
    const href = a.href || '';
    if (/\/releases\/download\/.+\.(exe|dmg)$/i.test(href)) {
      track('download', placement || 'link');
      if (/\.exe$/i.test(href) && a.id !== 'nextRetry') {
        const name = decodeURIComponent(href.split('/').pop());
        $('nextFile').textContent = `It’s called ${name}${os === 'win' ? '.' : ' and runs on a Windows 10 or 11 PC.'}`;
        $('nextRetry').href = href;
        setTimeout(() => open($('next'), $('next').querySelector('.btn.primary')), 350);
      }
    } else if (/^https:\/\/github\.com\//.test(href)) track('github', placement || 'link');
  });

  /* ---------- share ---------- */
  document.querySelectorAll('[data-share]').forEach((b) => {
    const text = b.querySelector('span') || b;
    const normal = text.textContent;
    b.addEventListener('click', async () => {
      const url = `${location.origin}${b.dataset.share === 'home' ? HOME : location.pathname}`;
      try {
        if (os === 'mobile' && navigator.share) { await navigator.share({ title: document.title, url }); return; }
        await navigator.clipboard.writeText(url);
        text.textContent = 'Link copied';
      } catch (ex) {
        if (ex && ex.name === 'AbortError') return;
        text.textContent = url;
      }
      setTimeout(() => { text.textContent = normal; }, 2500);
    });
  });

  return { REPO, RELEASES, HOME, os, osLabel, isIOS, reduced, latest, rpc, track, mb, niceDate, openNotify, ICON };
})();
