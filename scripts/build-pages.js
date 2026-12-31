'use strict';
// Writes the website's guide pages, sitemap.xml, robots.txt and llms.txt into docs/.
// Edit the text here, then run: node scripts/build-pages.js
// Versions and file sizes are never written here: docs/assets/site.js adds them live.

const fs = require('fs');
const path = require('path');

const DOCS = path.join(__dirname, '..', 'docs');
const SITE = 'https://sumanengbd.github.io/claude-switcher/';
const REPO = 'https://github.com/sumanengbd/claude-switcher';
const UPDATED = '2026-12-31'; // change when the text changes

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
const icon = (p) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${p}</svg>`;
const DOWN = icon('<path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><path d="M5 21h14"/>');

/* ---------- one feature each, on guides/index.html ---------- */
const FEATURES = [
  { id: 'auto-switch', title: 'Switch automatically at a limit', short: 'Auto-switch at a limit',
    problem: 'You run out in the middle of a task and have to work out which account still has room.',
    steps: ['Open <b>Settings → Auto-switch</b> and turn on <b>Switch accounts automatically</b>.',
      'Set the percentages that count as nearly full. They start at 90% for the 5-hour limit and 95% for the 7-day limit.',
      'Choose which account is next: the one with the <b>most room left</b>, or the one that <b>resets soonest</b>.'],
    notes: ['It didn’t switch? By default it only switches <b>while Claude is closed</b>, so your work isn’t interrupted. While Claude is open, it suggests the next account instead. Turn off <b>Only while Claude is closed</b> to change that.',
      'Locked accounts and accounts marked “never auto-switch” are skipped. Spare accounts are used last.'],
    shot: ['auto-switch.jpg', 'Auto-switch settings, shown with sample accounts'] },
  { id: 'timers', title: 'See your 5-hour and 7-day reset times', short: '5-hour and 7-day timers',
    problem: 'Claude has a 5-hour limit and a 7-day limit, and it’s hard to remember when each account is free again.',
    steps: ['Open the <b>Accounts</b> page. Every account shows how much of both limits is used.',
      'Look under each bar for the time until it resets.',
      'To be told when an account is free again, turn on <b>Tell me when a limited account is available again</b> in <b>Settings → Alerts</b>.'],
    notes: ['No numbers for an account? Its sign-in may have expired. Switch to it, sign in once inside Claude, then come back.'],
    shot: ['accounts.jpg', 'Usage and reset times, shown with sample accounts'] },
  { id: 'tray', title: 'Start with your computer and show usage in the tray', short: 'Startup and tray usage',
    problem: 'You want to see how much is left without opening a window.',
    steps: ['In <b>Settings → General</b>, turn on <b>Start with Windows</b>.',
      'Turn on <b>Start minimized to tray</b> if you don’t want the window to open each time.',
      'Turn on <b>Show 5h usage on the tray icon</b>.'],
    notes: ['Can’t see the icon? Windows may hide it. Click the <b>^</b> arrow near the clock and drag Claude Switcher onto the taskbar.'] },
  { id: 'backup', title: 'Back up and restore automatically', short: 'Automatic backup',
    problem: 'If something goes wrong with a profile, you don’t want to set up every account again.',
    steps: ['Open <b>Backups</b> and set <b>Automatic backup</b> to every day or every week.',
      'If you like, choose a cloud folder and a password in <b>Settings → Backups</b>. With a password, the cloud copy is encrypted.',
      'To go back, quit Claude Desktop, pick a backup and click <b>Restore</b>. A safety backup is made first.'],
    notes: ['Backups contain sign-ins, so keep them private. The copy on your computer is not encrypted.',
      'Caches and Claude Code conversations are not included.'],
    shot: ['backups.jpg', 'The Backups page, shown with sample accounts'] },
  { id: 'folder-rules', title: 'Use the right account for each project', short: 'Folder rules',
    problem: 'You open a client’s project in Claude Code and only later notice you used your own account.',
    steps: ['Open <b>Settings → Claude Code</b> and find <b>Which account to use for each folder</b>.',
      'Write one rule per line, such as <code>C:\\clients\\* =&gt; Client</code>, then click <b>Save</b>.',
      'Open projects with <b>Code in folder…</b>. The matching account is chosen for you.'],
    notes: ['Wrong account? The most specific rule wins, and rules for a git address, such as <code>git:github.com/acme/* =&gt; Client</code>, win over folder rules.',
      'Rules apply when you open Claude Code from Claude Switcher or with <code>cswitch code</code>, not when you type <code>claude</code> yourself.'],
    shot: ['folder.jpg', 'Code in folder, shown with sample accounts'] },
  { id: 'claude-code', title: 'Give each account its own Claude Code settings', short: 'Claude Code per account',
    problem: 'Work and personal projects need different models, folders or environment variables.',
    steps: ['On the <b>Accounts</b> page, open <b>⋯ → Account settings</b>.',
      'Set a <b>Start folder</b>, <b>Model</b> and <b>Environment variables</b>. Leave any of them empty to use the default.',
      'Open Claude Code for that account from Claude Switcher.'],
    notes: ['Want the same CLAUDE.md, MCP servers or skills everywhere? Turn on <b>Use the same setup in every account</b> in <b>Settings → Claude Code</b>.',
      '“claude” not found? Install Claude Code first, then try again.'] },
  { id: 'second-pc', title: 'Take an account to a second PC', short: 'Second PC',
    problem: 'You have a laptop too and don’t want to rebuild your accounts by hand.',
    steps: ['On the first PC, choose <b>⋯ → Export share pack…</b> for one account. For everything, use <b>Backups → Moving to a new computer? → Export</b>.',
      'Copy the file to the second PC yourself, for example on a USB stick, and install Claude Switcher there.',
      'For a share pack, choose <b>New account → From backup / share pack (.zip)</b>. For everything, use <b>Import</b> on the Backups page.'],
    notes: ['Asked to sign in? Windows protects some sign-ins for the PC they were made on, so you may need to sign in once per account.',
      'These files can contain sign-ins. Only use them for your own computers, and never post or email them.'] },
  { id: 'hotkeys', title: 'Switch from the keyboard', short: 'Quick switch hotkey',
    problem: 'Opening a window for something you do ten times a day is slow.',
    steps: ['Make sure <b>Keyboard shortcuts</b> is on in <b>Settings → General</b>.',
      'Press <kbd class="kbd">Ctrl</kbd> <kbd class="kbd">Alt</kbd> <kbd class="kbd">K</kbd> to open quick switch from anywhere.',
      'Or press <kbd class="kbd">Ctrl</kbd> <kbd class="kbd">Alt</kbd> <kbd class="kbd">1</kbd> to <kbd class="kbd">9</kbd> for an account, or <kbd class="kbd">0</kbd> for the one with the most room.'],
    notes: ['Nothing happens? Claude Switcher must be running, and another app may already use the same keys.',
      'Switching closes and reopens Claude Desktop, so finish what you’re typing first.'] }
];

/* ---------- one question per page ---------- */
const STEPS = `<ol>
<li>Install Claude Desktop and sign in, if you haven’t already.</li>
<li>Install Claude Switcher and name your current account. <b>Your current Claude login becomes your first account.</b></li>
<li>Click <b>New account</b>, choose <b>Fresh sign-in</b> and sign in to the second account inside Claude. Your password never goes into Claude Switcher.</li>
<li>Click <b>Switch</b> next to an account. Claude Desktop closes and opens again with that account.</li>
</ol>`;
const RESPECT = '<p class="tip">Use accounts that are yours or that you’re allowed to use, and follow Anthropic’s terms for each one.</p>';

const PAGES = [
  { slug: 'multiple-claude-accounts-one-pc', nav: 'Multiple Claude accounts on one PC',
    title: 'How to use multiple Claude accounts on one PC',
    desc: 'Claude Desktop keeps one account signed in at a time. Here is how to use two or more on the same Windows PC, by hand or with a free app.',
    body: `<p class="lead">Claude Desktop keeps one account signed in at a time. To use two on the same PC, you can sign out and in again, use a browser for the second one, or keep each account in its own profile.</p>
<h2>Without any extra app</h2>
<ul>
<li><b>Sign out and in.</b> It works, but you wait for a sign-in email or browser step every time.</li>
<li><b>Use the browser for the second account.</b> Open claude.ai in another browser profile. This is a good choice if you only need chat there. You won’t have Claude Desktop’s own features for that account.</li>
<li><b>Use a second Windows user.</b> The accounts are fully separate, but so are your files and apps.</li>
</ul>
<h2>With Claude Switcher</h2>
<p>Claude Switcher is a free app for Windows and Mac that keeps every account in its own profile. You sign in to each one once.</p>
${STEPS}`,
    shot: ['accounts.jpg', 'Four sample accounts in Claude Switcher'],
    faq: [['Can two accounts be open in Claude Desktop at the same time?', 'Not with Claude Switcher. It changes which account Claude Desktop uses. For two at once, use Claude Desktop for one and a browser for the other.'],
      ['Do I lose my chats when I switch?', 'No. Your chats belong to your Claude account, and they’re there when you switch back.'],
      ['How many accounts can I add?', 'There is no set limit in the app. Shortcuts cover the first nine.']] },
  { slug: 'multiple-claude-code-logins', nav: 'Multiple Claude Code logins',
    title: 'How to use multiple Claude Code logins on one computer',
    desc: 'Give each Claude Code account its own config folder so you don’t have to run /login again. Manual setup with CLAUDE_CONFIG_DIR, or a free app.',
    body: `<p class="lead">Claude Code keeps its sign-in in a config folder. Give each account its own folder and you can use both on one computer, without running <code>/login</code> each time.</p>
<h2>By hand, with CLAUDE_CONFIG_DIR</h2>
<p>In PowerShell, set the folder before you start Claude Code. Use a different folder for each account:</p>
<pre><code>$env:CLAUDE_CONFIG_DIR = "$HOME\\.claude-work"
claude</code></pre>
<p>The first time, sign in with <code>/login</code>. The setting lasts until you close that window. Each folder also has its own settings, MCP servers and conversations, so you have to copy anything you want in both.</p>
<h2>With Claude Switcher</h2>
<p>Claude Switcher does the same thing for you and handles Claude Desktop too.</p>
<ol>
<li>Add your accounts on the <b>Accounts</b> page.</li>
<li>Open Claude Code for an account, or use <b>Code in folder…</b> to start in a project.</li>
<li>Add folder rules such as <code>C:\\clients\\* =&gt; Client</code>, so each project opens with the right account.</li>
</ol>
<p>From a terminal, install the <code>cswitch</code> command in <b>Settings → Terminal command</b>, then run <code>cswitch code . -a work</code>.</p>`,
    shot: ['folder.jpg', 'Opening a project with a chosen account, shown with sample accounts'],
    faq: [['Can I run two Claude Code accounts at the same time?', 'Yes. Each window uses its own config folder, so one terminal can use Work while another uses Personal.'],
      ['Can both accounts share the same CLAUDE.md and MCP servers?', 'Yes. Turn on “Use the same setup in every account” in Settings. Sign-ins are never copied.'],
      ['Does it install Claude Code?', 'No. Install Claude Code first. Claude Switcher opens the copy you already have.']] },
  { slug: 'switch-claude-accounts-without-signing-out', nav: 'Switch without signing out',
    title: 'How to switch Claude accounts without signing out',
    desc: 'Claude Desktop asks you to sign in again each time you change accounts. Keep each sign-in in its own profile and switch with one click instead.',
    body: `<p class="lead">You can’t keep two sign-ins inside one Claude Desktop profile. You can keep one profile per account and swap between them, so nobody has to sign out.</p>
<h2>By hand</h2>
<p>Claude Desktop on Windows usually keeps its sign-in in <code>%APPDATA%\\Claude</code>. Some people quit Claude, rename that folder and start again with an empty one. It can work, but Claude must be fully closed, including in the tray. A wrong rename can leave you with a missing sign-in, so make a copy first.</p>
<h2>With Claude Switcher</h2>
<p>Claude Switcher does the folder change safely and restarts Claude for you.</p>
${STEPS}
<p>After that, switch from the window, the tray, or with <kbd class="kbd">Ctrl</kbd> <kbd class="kbd">Alt</kbd> <kbd class="kbd">1</kbd> to <kbd class="kbd">9</kbd>.</p>`,
    shot: ['accounts.jpg', 'Click Switch next to any account. Sample accounts shown'],
    faq: [['Why does Claude close when I switch?', 'Claude Desktop reads its sign-in when it starts, so it has to restart to use another account.'],
      ['Will I ever have to sign in again?', 'Sometimes. Claude’s own sign-ins can expire. Claude Switcher tells you when that happens, and you sign in once inside Claude.'],
      ['Does Claude Switcher see my password?', 'No. You sign in on Claude’s own screen or in your browser.']] },
  { slug: 'claude-usage-limit-switch-account', nav: 'When you reach a usage limit',
    title: 'Claude usage limit reached? See your options',
    desc: 'What to do when you reach Claude’s 5-hour or 7-day limit: wait for the reset, use less, change your plan, or move to another account you already have.',
    body: `<p class="lead">Claude plans have a limit that resets about every 5 hours, and a longer 7-day limit. When you reach one, you can wait, change how you use it, or continue in another account you already have.</p>
<h2>Try these first</h2>
<ul>
<li><b>Check when it resets.</b> Look at the usage page in Claude’s settings. It may only be a few minutes.</li>
<li><b>Use less per message.</b> Start a new chat for a new topic, and choose a smaller model for simple work. Long chats use more.</li>
<li><b>Change your plan</b> if you reach the limit most days.</li>
</ul>
<h2>If you already have another account</h2>
<p>Many people have one account from work and one of their own. Claude Switcher shows both limits and reset times for every account, so you can see which one has room and switch with one click.</p>
<ol>
<li>Add each account once.</li>
<li>Check the <b>5h</b> and <b>7d</b> bars on the <b>Accounts</b> page.</li>
<li>Click <b>Switch</b>, or turn on <a href="./#auto-switch">auto-switch</a> to do it when an account is nearly full.</li>
</ol>
${RESPECT}`,
    shot: ['auto-switch.jpg', 'Auto-switch settings, shown with sample accounts'],
    faq: [['Does Claude Switcher raise or remove limits?', 'No. Every account keeps the limits of its own plan.'],
      ['Does my chat move to the other account?', 'No. Each account has its own chats. Copy over what you need to continue.'],
      ['Will it switch while I’m working?', 'Not by default. Auto-switch waits until Claude is closed and only sends a suggestion while it’s open.']] },
  { slug: 'work-personal-client-claude-accounts', nav: 'Work, personal and client accounts',
    title: 'Keep work, personal and client Claude accounts separate',
    desc: 'Simple ways to stop mixing work, personal and client Claude accounts on one PC, with names, colours, locks, folder rules and schedules.',
    body: `<p class="lead">Mixing accounts means client work in your personal history, or personal chats on a company plan. The fix is one clearly marked profile per account and a rule for when to use it.</p>
<h2>Without any extra app</h2>
<p>Use one browser profile per account, each with its own colour and name. For Claude Code, use a separate <a href="multiple-claude-code-logins.html">config folder per account</a>. This works well if you don’t need Claude Desktop for all of them.</p>
<h2>With Claude Switcher</h2>
<ol>
<li><b>Name and colour each account,</b> such as Work, Personal and Client. Add tags if you have many.</li>
<li><b>Lock the sensitive ones.</b> A locked account asks for Windows Hello before you switch to it, open it or export it.</li>
<li><b>Match projects to accounts</b> with <a href="./#folder-rules">folder rules</a>, so a client’s project always opens with the client’s account.</li>
<li><b>Add a schedule,</b> such as <code>Mon-Fri 09:00-18:00 =&gt; Work</code>, in <b>Settings → Schedule</b>.</li>
</ol>
${RESPECT}`,
    shot: ['accounts.jpg', 'Work, Personal and Client as sample accounts, one of them locked'],
    faq: [['Can my employer see my personal account?', 'Claude Switcher doesn’t connect your accounts to each other. If your company manages the PC, it may still see what is on it.'],
      ['What does a lock protect?', 'It stops switching to, opening or exporting that account in Claude Switcher without Windows Hello. It doesn’t encrypt the files on your PC.'],
      ['Can I see how much each account was used?', 'Yes. The weekly report shows every account day by day, and you can save it as CSV or PDF.']] },
  { slug: 'claude-code-settings-per-account', nav: 'Claude Code settings per account',
    title: 'Use different Claude Code settings for each account',
    desc: 'Set a different model, start folder and environment variables for each Claude Code account, by hand with separate config folders or in a free app.',
    body: `<p class="lead">Claude Code reads its settings from a config folder and from the project you’re in. To have different settings per account, give each account its own config folder.</p>
<h2>By hand</h2>
<ol>
<li>Make a folder for each account and point <code>CLAUDE_CONFIG_DIR</code> to it before you start <code>claude</code>.</li>
<li>Put that account’s <code>settings.json</code> and <code>CLAUDE.md</code> in the folder.</li>
<li>Choose a model with <code>claude --model</code> and set any environment variables in the same window.</li>
</ol>
<p>A small PowerShell script per account saves typing. Settings that belong to a project should stay in the project’s own <code>.claude</code> folder.</p>
<h2>With Claude Switcher</h2>
<ol>
<li>Open <b>⋯ → Account settings</b> for an account.</li>
<li>Fill in <b>Start folder</b>, <b>Model</b> and <b>Environment variables</b>.</li>
<li>Open Claude Code for that account. Your settings are applied each time.</li>
</ol>
<p>To keep some things the same everywhere, turn on <b>Use the same setup in every account</b> and pick CLAUDE.md, settings.json, MCP servers, or agents, commands and skills.</p>`,
    faq: [['Do these settings change Claude Desktop?', 'No. They’re used only when you open Claude Code from Claude Switcher or with cswitch.'],
      ['What if a project needs a different account?', 'Add a folder rule. It chooses the account when you use Code in folder.'],
      ['Are my sign-ins copied when I share a setup?', 'No. Only the setup you choose is copied.']] },
  { slug: 'backup-restore-claude-profiles', nav: 'Back up and restore profiles',
    title: 'Back up and restore Claude account profiles',
    desc: 'What is saved in a Claude Desktop profile, how to copy it by hand on Windows, and how to make automatic backups you can restore.',
    body: `<p class="lead">Your chats are saved in your Claude account online. A profile backup is for the other part: the sign-in and settings on your PC, so you don’t have to set up each account again.</p>
<h2>By hand</h2>
<ol>
<li>Quit Claude Desktop fully, including from the tray.</li>
<li>Copy <code>%APPDATA%\\Claude</code> to a safe place. It can be large because it includes caches.</li>
<li>To restore, quit Claude again and put the copy back.</li>
</ol>
<p>Keep the copy private, because it contains your sign-in.</p>
<h2>With Claude Switcher</h2>
<ol>
<li>Open <b>Backups</b> and click <b>Back up now</b>, or set <b>Automatic backup</b> to every day or every week.</li>
<li>Choose how many to keep, and a cloud folder if you want a second copy. Add a password to encrypt the cloud copy.</li>
<li>To restore, quit Claude, choose a backup and check the preview. A safety backup of the current state is made first.</li>
</ol>`,
    shot: ['backups.jpg', 'The Backups page, shown with sample accounts'],
    faq: [['Can I restore on another computer?', 'Yes, but Windows protects some sign-ins for the PC they were made on. You may need to sign in once per account.'],
      ['Are Claude Code conversations in the backup?', 'No. Backups leave out caches and conversations to stay small. Copy your Claude Code folder yourself if you need them.'],
      ['Where are backups saved?', 'In the .claude-switch folder in your Windows user folder. Click Open folder on the Backups page to see them.']] }
];

/* ---------- shared parts ---------- */
const figure = (s) => (s ? `<figure class="shot"><img src="../assets/shots/${s[0]}" alt="${esc(s[1])}" width="1370" height="914" loading="lazy" /><figcaption>${s[1]}</figcaption></figure>` : '');

const CTA = `<aside class="get" aria-labelledby="get-title">
        <h2 id="get-title">Get Claude Switcher</h2>
        <p>Free for Windows 10 and 11, and for macOS 11 or later.</p>
        <div class="cta">
          <a class="btn primary big two-line" data-dl="win" data-place="guide" href="${REPO}/releases/latest"><svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M4.5 3h6.7v8.2H3V4.5A1.5 1.5 0 0 1 4.5 3zM12.8 3h6.7A1.5 1.5 0 0 1 21 4.5v6.7h-8.2zM3 12.8h8.2V21H4.5A1.5 1.5 0 0 1 3 19.5zM12.8 12.8H21v6.7a1.5 1.5 0 0 1-1.5 1.5h-6.7z"/></svg><span class="dl-main"><span class="dl-label">Download for Windows</span><small class="dl-sub">Windows 10 / 11</small></span></a>
          <a class="btn big two-line" data-dl="mac" data-place="guide" href="${REPO}/releases/latest"><svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M16.4 12.6c0-2.6 2.1-3.8 2.2-3.9-1.2-1.8-3.1-2-3.7-2-1.6-.2-3.1.9-3.9.9-.8 0-2-.9-3.4-.9-1.7 0-3.3 1-4.2 2.6-1.8 3.1-.5 7.7 1.3 10.2.9 1.2 1.9 2.6 3.2 2.6 1.3-.1 1.8-.8 3.3-.8 1.6 0 2 .8 3.4.8 1.4 0 2.3-1.3 3.1-2.5 1-1.4 1.4-2.8 1.4-2.9 0 0-2.7-1-2.7-4.1zM13.9 4.9c.7-.9 1.2-2 1-3.2-1 .1-2.3.7-3 1.6-.7.8-1.2 2-1.1 3.1 1.2.1 2.3-.6 3.1-1.5z"/></svg><span class="dl-main"><span class="dl-label">Download for Mac</span><small class="dl-sub">macOS 11 or later</small></span></a>
          <button class="btn big" type="button" data-share="page"><span>Copy link</span></button>
        </div>
        <div class="cta-meta"><a href="../app/">Try the live preview</a><a href="https://youtu.be/xgNLRF_CWqw" rel="noopener">Watch the video</a><a href="../#trust">Before you install</a><a data-mac-other data-place="guide" href="${REPO}/releases/latest" hidden>Intel Mac version</a></div>
      </aside>
      <p class="disclaimer">Claude Switcher is an unofficial tool. It is not made by or affiliated with Anthropic. “Claude” is a trademark of Anthropic.</p>`;

function page({ url, title, desc, main, schema }) {
  const full = SITE + url;
  return `<!DOCTYPE html>
<!-- Made by scripts/build-pages.js. Edit the text there. -->
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${esc(title)} | Claude Switcher</title>
  <meta name="description" content="${esc(desc)}" />
  <link rel="canonical" href="${full}" />
  <meta name="theme-color" content="#111214" media="(prefers-color-scheme: dark)" />
  <meta name="theme-color" content="#faf9f7" media="(prefers-color-scheme: light)" />
  <meta property="og:site_name" content="Claude Switcher" />
  <meta property="og:type" content="article" />
  <meta property="og:title" content="${esc(title)}" />
  <meta property="og:description" content="${esc(desc)}" />
  <meta property="og:url" content="${full}" />
  <meta property="og:image" content="${SITE}assets/share.png" />
  <meta property="og:image:width" content="1200" />
  <meta property="og:image:height" content="630" />
  <meta name="twitter:card" content="summary_large_image" />
  <meta name="twitter:title" content="${esc(title)}" />
  <meta name="twitter:description" content="${esc(desc)}" />
  <meta name="twitter:image" content="${SITE}assets/share.png" />
  <link rel="icon" href="../assets/favicon.png" type="image/png" />
  <link rel="stylesheet" href="../assets/site.css?v=mac2" />
  <script type="application/ld+json">${JSON.stringify({ '@context': 'https://schema.org', ...schema, url: full }).replace(/</g, '\\u003c')}</script>
</head>
<body>
  <header class="nav scrolled">
    <div class="wrap">
      <a class="logo" href="../" aria-label="Claude Switcher home"><img src="../assets/favicon.png" alt="" width="30" height="30" /><span>Claude Switcher</span></a>
      <nav class="nav-links" aria-label="Main">
        <a href="../#features">Features</a>
        <a href="./">Guides</a>
        <a href="../#faq">FAQ</a>
        <span class="nav-get">Download</span>
        <a class="btn primary nav-dl" data-dl="win" data-place="nav" href="${REPO}/releases/latest" aria-label="Download for Windows"><svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M4.5 3h6.7v8.2H3V4.5A1.5 1.5 0 0 1 4.5 3zM12.8 3h6.7A1.5 1.5 0 0 1 21 4.5v6.7h-8.2zM3 12.8h8.2V21H4.5A1.5 1.5 0 0 1 3 19.5zM12.8 12.8H21v6.7a1.5 1.5 0 0 1-1.5 1.5h-6.7z"/></svg><span class="dl-label">Windows</span></a>
        <a class="btn nav-dl" data-dl="mac" data-place="nav" href="${REPO}/releases/latest" aria-label="Download for Mac"><svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M16.4 12.6c0-2.6 2.1-3.8 2.2-3.9-1.2-1.8-3.1-2-3.7-2-1.6-.2-3.1.9-3.9.9-.8 0-2-.9-3.4-.9-1.7 0-3.3 1-4.2 2.6-1.8 3.1-.5 7.7 1.3 10.2.9 1.2 1.9 2.6 3.2 2.6 1.3-.1 1.8-.8 3.3-.8 1.6 0 2 .8 3.4.8 1.4 0 2.3-1.3 3.1-2.5 1-1.4 1.4-2.8 1.4-2.9 0 0-2.7-1-2.7-4.1zM13.9 4.9c.7-.9 1.2-2 1-3.2-1 .1-2.3.7-3 1.6-.7.8-1.2 2-1.1 3.1 1.2.1 2.3-.6 3.1-1.5z"/></svg><span class="dl-label">Mac</span></a>
      </nav>
    </div>
  </header>
  <main class="page">
${main}
      ${CTA}
  </main>
  <script src="../assets/site.js?v=mac2"></script>
</body>
</html>
`;
}

function buildIndex() {
  const main = `      <p class="crumbs"><a href="../">Claude Switcher</a> / Guides</p>
      <h1>Guides</h1>
      <p class="lead">Short steps for each feature, and answers to common questions about using more than one Claude account.</p>
      <h2 id="questions">Common questions</h2>
      <ul class="toc">
${PAGES.map((p) => `        <li><a href="${p.slug}.html">${p.nav}</a></li>`).join('\n')}
      </ul>
      <h2 id="features">Set up a feature</h2>
      <ul class="toc">
${FEATURES.map((f) => `        <li><a href="#${f.id}">${f.short}</a></li>`).join('\n')}
      </ul>
${FEATURES.map((f) => `
      <section id="${f.id}" class="guide" aria-labelledby="${f.id}-title">
        <h2 id="${f.id}-title">${f.title}</h2>
        <p>${f.problem}</p>
        <ol>
${f.steps.map((s) => `          <li>${s}</li>`).join('\n')}
        </ol>
        ${figure(f.shot)}
        <div class="tip"><b>If it doesn’t work as expected</b><ul>${f.notes.map((n) => `<li>${n}</li>`).join('')}</ul></div>
      </section>`).join('\n')}
      <p>Still stuck, or missing something? <a href="../#contact">Send a message</a> or open an issue on <a href="${REPO}/issues" rel="noopener">GitHub</a>.</p>`;
  return page({ url: 'guides/', title: 'Guides for using multiple Claude accounts',
    desc: 'Set up auto-switch, usage timers, backups, folder rules, Claude Code settings and hotkeys in Claude Switcher, three steps each.',
    main, schema: { '@type': 'CollectionPage', name: 'Claude Switcher guides', dateModified: UPDATED } });
}

function buildArticle(p) {
  const others = PAGES.filter((o) => o !== p).slice(0, 4);
  const main = `      <article>
      <p class="crumbs"><a href="../">Claude Switcher</a> / <a href="./">Guides</a></p>
      <h1>${p.title}</h1>
${p.body}
${figure(p.shot)}
      <h2>Questions</h2>
      <div class="faq">
${p.faq.map(([q, a]) => `        <details><summary>${q}</summary><div class="ans"><p>${a}</p></div></details>`).join('\n')}
      </div>
      <h2>Related</h2>
      <ul class="toc">
${others.map((o) => `        <li><a href="${o.slug}.html">${o.nav}</a></li>`).join('\n')}
      </ul>
      </article>`;
  return page({ url: `guides/${p.slug}.html`, title: p.title, desc: p.desc, main,
    schema: { '@type': 'Article', headline: p.title, description: p.desc, dateModified: UPDATED, image: `${SITE}assets/share.png`,
      author: { '@type': 'Person', name: 'Suman Ali', url: 'https://github.com/sumanengbd' } } });
}

function buildAll() {
  const dir = path.join(DOCS, 'guides');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'index.html'), buildIndex());
  for (const p of PAGES) fs.writeFileSync(path.join(dir, `${p.slug}.html`), buildArticle(p));

  // Only pages meant for the public. The maintainer's page is left out on purpose.
  const urls = ['', 'guides/', ...PAGES.map((p) => `guides/${p.slug}.html`)];
  fs.writeFileSync(path.join(DOCS, 'sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.map((u) => `  <url><loc>${SITE}${u}</loc><lastmod>${UPDATED}</lastmod></url>`).join('\n')}
</urlset>
`);
  fs.writeFileSync(path.join(DOCS, 'robots.txt'), `User-agent: *\nAllow: /\n\nSitemap: ${SITE}sitemap.xml\n`);
  fs.writeFileSync(path.join(DOCS, 'llms.txt'), `# Claude Switcher

> Free, unofficial Windows and Mac app for switching between multiple Claude accounts in Claude Desktop and Claude Code without signing out. Not made by or affiliated with Anthropic.

- Platforms: Windows 10 and 11 (64-bit), and macOS 11 or later (separate files for Apple Silicon and Intel).
- Price: free. The source code is public on GitHub.
- Needs: Claude Desktop, signed in once. Claude Code is optional.
- The installer is not code-signed yet, so Windows SmartScreen may show a warning. On a Mac, the first launch needs System Settings → Privacy & Security → Open Anyway.
- Sign-ins stay on the user's computer. The app sends anonymous usage stats that can be turned off in Settings.
- It does not raise or remove Claude's usage limits. Each account keeps its own plan's limits.

## Main pages

- [Website](${SITE}): features, live preview, download, FAQ
- [Latest release](${REPO}/releases/latest): always the newest Windows and Mac downloads, with release notes
- [Source code](${REPO})

## Guides

- [Feature guides](${SITE}guides/): ${FEATURES.map((f) => f.short.toLowerCase()).join(', ')}
${PAGES.map((p) => `- [${p.title}](${SITE}guides/${p.slug}.html): ${p.desc}`).join('\n')}
`);
  return urls.length;
}

module.exports = { buildAll };
if (require.main === module) console.log(`Wrote ${buildAll() - 1} guide pages, sitemap.xml, robots.txt and llms.txt`);
