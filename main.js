'use strict';

const fs = require('fs');
const path = require('path');
const {
  app,
  BrowserWindow,
  Tray,
  Menu,
  nativeImage,
  ipcMain,
  shell,
  dialog,
  Notification,
  globalShortcut,
  systemPreferences
} = require('electron');

// Packaged Electron apps can launch with a stripped PATH; ensure System32 + PowerShell are findable.
(function ensureWindowsPath() {
  if (process.platform !== 'win32') return;
  const root = process.env.SystemRoot || process.env.WINDIR || 'C:\\Windows';
  const needed = [
    path.join(root, 'System32'),
    path.join(root, 'System32', 'WindowsPowerShell', 'v1.0'),
    path.join(root, 'System32', 'Wbem')
  ];
  const parts = String(process.env.PATH || '')
    .split(';')
    .map((p) => p.trim())
    .filter(Boolean);
  const lower = new Set(parts.map((p) => p.toLowerCase()));
  for (const dir of needed) {
    if (!lower.has(dir.toLowerCase())) parts.unshift(dir);
  }
  process.env.PATH = parts.join(';');
})();

process.env.CLAUDE_SWITCH_NO_OPEN = '1';
process.env.CLAUDE_SWITCH_PORT = process.env.CLAUDE_SWITCH_PORT || '47821';

const { startServer, PORT, APP_VERSION, readSettings, updateSettings, setAuthHook } = require('./server');
const { checkForUpdate, downloadFile, fetchReleaseNotes } = require('./lib/updater');
const { renderTrayBadgePng } = require('./lib/tray-badge');
const {
  pickBestAccount,
  formatDuration,
  parseSchedule,
  activeScheduleRule,
  scheduleRunStart
} = require('./lib/insights');
const { usageGaugeBitmap } = require('./lib/tray-gauge');
const { verifyUser, canVerifyUser } = require('./lib/verify-user');
const telemetry = require('./lib/telemetry');

let lastTelemetryAttempt = 0;
/** Anonymous install / activation / daily-active ping (see lib/telemetry.js). */
function maybeReportUsage(profiles, { force = false } = {}) {
  const now = Date.now();
  if (!force && now - lastTelemetryAttempt < 10 * 60 * 1000) return;
  lastTelemetryAttempt = now;
  const settings = readSettings();
  telemetry
    .report({
      appDir: __dirname,
      version: app.getVersion() || APP_VERSION,
      enabled: settings.telemetryEnabled !== false,
      isPackaged: app.isPackaged,
      accounts: (profiles || []).length,
      info: telemetry.buildInfo({
        settings,
        profiles,
        systemVersion: process.getSystemVersion(),
        locale: app.getLocale(),
        region: app.getLocaleCountryCode(),
        portable: !!process.env.PORTABLE_EXECUTABLE_FILE
      })
    })
    .catch(() => {});
}

const APP_NAME = 'Claude Switcher';
const iconIco = path.join(__dirname, 'assets', 'icon.ico');
const iconPng = path.join(__dirname, 'assets', 'icon.png');
const ICON_PATH = process.platform === 'win32' && fs.existsSync(iconIco) ? iconIco : iconPng;
const IS_MAC = process.platform === 'darwin';
// macOS menu bar icons are 18pt; tray-mac@2x.png is picked up automatically on Retina.
const TRAY_ICON_PATH = IS_MAC
  ? path.join(__dirname, 'assets', 'tray-mac.png')
  : path.join(__dirname, 'assets', 'icon-32.png');
const TRAY_PLACE = IS_MAC ? 'menu bar' : 'tray';

let mainWindow = null;
let tray = null;
let isQuitting = false;
let autoSwitchTimer = null;
let backupTimer = null;
let lastStatus = null;
const usageAlertState = new Map(); // name -> last alerted bucket
const limitedState = new Map(); // name -> { window: '5h'|'7d', resetsAt: ms|null }
const healthState = new Map(); // name -> last seen Health
const forecastAlerted = new Set(); // "name:resetsAt" already warned
let quickWindow = null;
const QUICK_ACCEL = 'CommandOrControl+Alt+K';

function getIcon() {
  return nativeImage.createFromPath(ICON_PATH);
}
function getTrayIcon() {
  const img = nativeImage.createFromPath(TRAY_ICON_PATH);
  return img.isEmpty() ? getIcon() : img;
}

function showMainWindow() {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function notify(title, body) {
  if (!Notification.isSupported()) return;
  const note = new Notification({ title, body, icon: getIcon() });
  note.on('click', () => showMainWindow());
  note.show();
}

async function api(pathname, options = {}) {
  const res = await fetch(`http://127.0.0.1:${PORT}${pathname}`, {
    headers: { 'Content-Type': 'application/json' },
    ...options
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

function displayName(p) {
  return (p && (p.DisplayName || p.Name)) || '';
}

function untilLabel(iso) {
  if (!iso) return '';
  const ms = Date.parse(iso) - Date.now();
  return ms > 0 ? formatDuration(ms) : '';
}

/** "5h 42% (1h 12m) · 7d 30%" — reset countdown shown when known. */
function usageSummary(usage) {
  if (!usage) return '';
  const parts = [];
  if (typeof usage.fiveHour === 'number') {
    const r = untilLabel(usage.fiveHourResetsAt);
    parts.push(`5h ${Math.round(usage.fiveHour)}%${r ? ` (${r})` : ''}`);
  }
  if (typeof usage.sevenDay === 'number') {
    const r = untilLabel(usage.sevenDayResetsAt);
    parts.push(`7d ${Math.round(usage.sevenDay)}%${r && usage.sevenDay >= 50 ? ` (${r})` : ''}`);
  }
  return parts.join(' · ');
}

async function switchTo(p, reason = '') {
  try {
    await api('/api/switch', { method: 'POST', body: JSON.stringify({ name: p.Name }) });
    notify(APP_NAME, reason || `Switched to ${displayName(p)}`);
    if (mainWindow) mainWindow.webContents.send('status:refresh');
    refreshTrayMenu();
    return true;
  } catch (err) {
    notify(APP_NAME, err.message || 'Switch failed');
    return false;
  }
}

/** Switch to whichever account has the most room left (Ctrl/Cmd+Alt+0). */
async function switchToBest() {
  try {
    lastStatus = await api('/api/status');
  } catch (_) {}
  const profiles = (lastStatus && lastStatus.Profiles) || [];
  const next = pickBestAccount(profiles, { fiveLimit: 100, sevenLimit: 100 });
  if (!next) {
    notify(APP_NAME, 'No other signed-in account has room left right now.');
    return;
  }
  await switchTo(next, `Switched to ${displayName(next)} — ${usageSummary(next.Usage) || 'usage unknown'}`);
}

async function refreshTrayMenu() {
  if (!tray) return;
  try {
    lastStatus = await api('/api/status');
  } catch {
    lastStatus = null;
  }
  buildTrayMenu();
  const profiles = (lastStatus && lastStatus.Profiles) || [];
  maybeUsageAlerts(profiles);
  maybeBackInAlerts(profiles);
  maybeExpiryAlerts(profiles);
  maybeForecastAlert(profiles);
  maybeRenewalReminders(profiles);
  if (lastStatus) maybeReportUsage(profiles);
}

/** Remind once before each plan renewal (Account settings → renews on day N). */
function maybeRenewalReminders(profiles) {
  const settings = readSettings();
  const ahead = Number(settings.renewalReminderDays);
  if (!(ahead > 0)) return;
  const sent = settings.renewalNotified && typeof settings.renewalNotified === 'object' ? { ...settings.renewalNotified } : {};
  let changed = false;
  for (const p of profiles || []) {
    const r = p.Renewal;
    if (!r || r.daysLeft > ahead) continue;
    if (sent[p.Name] === r.at) continue;
    sent[p.Name] = r.at;
    changed = true;
    const when = r.daysLeft === 0 ? 'today' : r.daysLeft === 1 ? 'tomorrow' : `in ${r.daysLeft} days`;
    const cost = typeof p.PlanCost === 'number' ? ` (${settings.currencySymbol || '$'}${p.PlanCost.toFixed(2)})` : '';
    notify(APP_NAME, `${displayName(p)}'s plan renews ${when}${cost}. Cancel or change it before then if you don't need it.`);
  }
  if (changed) updateSettings({ renewalNotified: sent });
}

/** Rebuilds the menu from the last status (cheap; keeps countdowns current). */
function buildTrayMenu() {
  if (!tray) return;
  const profiles = (lastStatus && lastStatus.Profiles) || [];
  const toItem = (p) => {
    const idx = profiles.indexOf(p);
    const usageLabel = usageSummary(p.Usage);
    const expired = p.Health === 'expired' || p.Health === 'needs-login';
    const pin = p.Pinned ? '★ ' : '';
    return {
      label: `${p.Active ? '✓ ' : ''}${pin}${p.Locked ? '🔒 ' : ''}${displayName(p)}${usageLabel ? ` · ${usageLabel}` : ''}${
        expired ? ' · sign-in needed' : ''
      }`,
      icon: gaugeIcon(p.Usage),
      accelerator: idx >= 0 && idx < 9 ? `CommandOrControl+Alt+${idx + 1}` : undefined,
      click: () => switchTo(p)
    };
  };
  const regular = profiles.filter((p) => !p.Spare).map(toItem);
  const spares = profiles.filter((p) => p.Spare).map(toItem);
  const best = pickBestAccount(profiles, { fiveLimit: 100, sevenLimit: 100 });

  const cap = lastStatus && lastStatus.Capacity;
  const capLabel =
    cap && typeof cap.room === 'number'
      ? `Room left: ${cap.room}% across ${cap.measured} account${cap.measured === 1 ? '' : 's'}${
          cap.nextFree ? ` · ${cap.nextFree.name} frees up in ${untilLabel(cap.nextFree.at) || 'a moment'}` : ''
        }`
      : null;

  const template = [
    ...(pendingUpdate
      ? [{ label: `Restart to update to v${pendingUpdate.version}`, click: () => installPendingUpdate() }, { type: 'separator' }]
      : []),
    { label: `Open ${APP_NAME}`, click: () => showMainWindow() },
    { label: 'Quick switch…', accelerator: QUICK_ACCEL, click: () => showQuickSwitcher() },
    { type: 'separator' },
    ...(regular.length
      ? [{ label: 'Accounts', enabled: false }, ...regular, ...(capLabel ? [{ label: capLabel, enabled: false }] : []), { type: 'separator' }]
      : []),
    ...(spares.length ? [{ label: 'Spare accounts', enabled: false }, ...spares, { type: 'separator' }] : []),
    {
      label: best ? `Switch to most room left (${displayName(best)})` : 'Switch to most room left',
      enabled: !!best,
      accelerator: 'CommandOrControl+Alt+0',
      click: () => switchToBest()
    },
    { label: 'Open Claude Code in folder…', click: () => launchCliInFolder() },
    { type: 'separator' },
    {
      label: 'Stop Claude Desktop',
      click: async () => {
        try {
          await api('/api/stop', { method: 'POST', body: '{}' });
          notify(APP_NAME, 'Claude Desktop stopped');
          if (mainWindow) mainWindow.webContents.send('status:refresh');
          refreshTrayMenu();
        } catch (err) {
          notify(APP_NAME, err.message);
        }
      }
    },
    { type: 'separator' },
    {
      label: 'Quit',
      click: () => {
        isQuitting = true;
        app.quit();
      }
    }
  ];

  tray.setContextMenu(Menu.buildFromTemplate(template));

  const active = profiles.find((p) => p.Active);
  updateMenuBarTitle(active);
  if (active && active.Usage) {
    const summary = usageSummary(active.Usage);
    tray.setToolTip(`${APP_NAME}\n${displayName(active)}${summary ? ` · ${summary}` : ''}`);
  } else {
    tray.setToolTip(APP_NAME);
  }

  updateTrayBadge(active);
}

const gaugeCache = new Map();
/** Small usage gauge shown next to each account in the tray menu. */
function gaugeIcon(usage) {
  const five = usage && typeof usage.fiveHour === 'number' ? Math.round(usage.fiveHour) : null;
  const seven = usage && typeof usage.sevenDay === 'number' ? Math.round(usage.sevenDay) : null;
  const key = `${five}:${seven}`;
  if (gaugeCache.has(key)) return gaugeCache.get(key);
  let img;
  try {
    const { buffer, width, height, scaleFactor } = usageGaugeBitmap(five, seven);
    img = nativeImage.createFromBitmap(buffer, { width, height, scaleFactor });
  } catch (_) {
    img = undefined;
  }
  gaugeCache.set(key, img);
  return img;
}

/** macOS: active account's 5h % as text beside the menu bar icon. */
function updateMenuBarTitle(active) {
  if (!tray || !IS_MAC) return;
  const settings = readSettings();
  const five = active && active.Usage && typeof active.Usage.fiveHour === 'number' ? Math.round(active.Usage.fiveHour) : null;
  tray.setTitle(settings.menuBarPercent !== false && five !== null ? ` ${five}%` : '');
}

function updateTrayBadge(active) {
  if (!tray) return;
  const settings = readSettings();
  // Tray % badge uses Windows GDI+ via PowerShell; keep default icon on macOS/Linux.
  if (process.platform !== 'win32' || !settings.trayUsageBadge) {
    tray.setImage(getTrayIcon());
    return;
  }
  const usage = active && active.Usage;
  const five = usage && typeof usage.fiveHour === 'number' ? usage.fiveHour : null;
  const seven = usage && typeof usage.sevenDay === 'number' ? usage.sevenDay : null;
  try {
    const png = renderTrayBadgePng({ fiveHour: five, sevenDay: seven });
    if (png) {
      const img = nativeImage.createFromPath(png);
      if (!img.isEmpty()) {
        tray.setImage(img);
        return;
      }
    }
  } catch (_) {}
  tray.setImage(getTrayIcon());
}

function maybeUsageAlerts(profiles) {
  const settings = readSettings();
  if (!settings.usageAlertEnabled) return;
  const threshold = Number(settings.usageAlertThreshold || 85);
  for (const p of profiles || []) {
    const usage = p.Usage;
    if (!usage) continue;
    const five = typeof usage.fiveHour === 'number' ? usage.fiveHour : 0;
    const seven = typeof usage.sevenDay === 'number' ? usage.sevenDay : 0;
    const hot = Math.max(five, seven);
    if (hot < threshold) {
      usageAlertState.delete(p.Name);
      continue;
    }
    const bucket = hot >= 95 ? 95 : hot >= 90 ? 90 : threshold;
    if (usageAlertState.get(p.Name) === bucket) continue;
    usageAlertState.set(p.Name, bucket);
    notify(
      APP_NAME,
      `${p.DisplayName || p.Name} usage high — 5h ${Math.round(five)}% · 7d ${Math.round(seven)}%`
    );
  }
}

/**
 * "Available again": once an account crossed the limit threshold, tell the
 * user when its window resets (reset time passed, or usage dropped a lot).
 */
function maybeBackInAlerts(profiles) {
  const settings = readSettings();
  if (settings.backInAlertEnabled === false) return;
  const limit = Number(settings.autoSwitchThreshold || 90);
  const sevenLimit = Number(settings.autoSwitchSevenDayThreshold || 95);
  const now = Date.now();
  for (const p of profiles || []) {
    const u = p.Usage;
    if (!u) continue;
    const five = typeof u.fiveHour === 'number' ? u.fiveHour : null;
    const seven = typeof u.sevenDay === 'number' ? u.sevenDay : null;
    const prev = limitedState.get(p.Name);

    const hitFive = five !== null && five >= limit;
    const hitSeven = seven !== null && seven >= sevenLimit;
    if (hitFive || hitSeven) {
      limitedState.set(p.Name, {
        window: hitSeven ? '7d' : '5h',
        resetsAt: Date.parse((hitSeven ? u.sevenDayResetsAt : u.fiveHourResetsAt) || '') || null
      });
      continue;
    }
    if (!prev) continue;

    const resetPassed = prev.resetsAt && now >= prev.resetsAt;
    const dropped = prev.window === '7d' ? seven !== null && seven < sevenLimit - 20 : five !== null && five < limit - 30;
    if (resetPassed || dropped) {
      limitedState.delete(p.Name);
      notify(
        APP_NAME,
        `${displayName(p)} is available again${usageSummary(u) ? ` — ${usageSummary(u)}` : ''}.`
      );
    }
  }
}

/** Precise "available again" at the reset moment, without waiting for a fetch. */
function checkResetTimers() {
  const settings = readSettings();
  if (settings.backInAlertEnabled === false) return;
  const now = Date.now();
  for (const [name, st] of limitedState) {
    if (!st.resetsAt || now < st.resetsAt) continue;
    limitedState.delete(name);
    const p = ((lastStatus && lastStatus.Profiles) || []).find((x) => x.Name === name);
    notify(APP_NAME, `${displayName(p) || name}'s ${st.window} limit has reset — it's available again.`);
  }
}

/** Notify once when an account's sign-in turns expired / needs login. */
function maybeExpiryAlerts(profiles) {
  const settings = readSettings();
  for (const p of profiles || []) {
    const bad = p.Health === 'expired' || p.Health === 'needs-login';
    const prev = healthState.get(p.Name);
    healthState.set(p.Name, p.Health);
    if (settings.expiryAlertEnabled === false) continue;
    // Only alert on a change we saw happen (not on first load for never-signed-in profiles).
    if (bad && prev && prev !== p.Health && prev === 'signed-in') {
      notify(
        APP_NAME,
        `${displayName(p)}: sign-in has expired. Switch to it and sign in again before you need it.`
      );
    }
  }
}

/** "At this pace you'll hit 100% in ~25 min" for the active account. */
function maybeForecastAlert(profiles) {
  const settings = readSettings();
  if (settings.forecastAlertEnabled === false) return;
  const active = (profiles || []).find((p) => p.Active);
  const f = active && active.Forecast;
  if (!f || f.resetsFirst) return;
  const within = Number(settings.forecastAlertMinutes || 30);
  if (f.minutesToFull > within) return;
  // One alert per 5h window.
  const key = `${active.Name}:${(active.Usage && active.Usage.fiveHourResetsAt) || 'window'}`;
  if (forecastAlerted.has(key)) return;
  forecastAlerted.add(key);
  const best = pickBestAccount(profiles, {
    excludeName: active.Name,
    fiveLimit: Number(settings.autoSwitchThreshold || 90),
    sevenLimit: Number(settings.autoSwitchSevenDayThreshold || 95)
  });
  notify(
    APP_NAME,
    `At this pace ${displayName(active)} hits its 5h limit in ~${formatDuration(f.minutesToFull * 60000)}.` +
      (best ? ` Best next: ${displayName(best)} (${usageSummary(best.Usage) || 'usage unknown'}).` : '')
  );
}

function applyStartupSetting(enabled) {
  if (IS_MAC) {
    app.setLoginItemSettings({
      openAtLogin: !!enabled,
      openAsHidden: !!readSettings().startMinimizedToTray
    });
    return;
  }
  app.setLoginItemSettings({
    openAtLogin: !!enabled,
    path: process.execPath,
    args: ['.'],
    openAsHidden: !!readSettings().startMinimizedToTray
  });
}

function wasOpenedAtLogin() {
  try {
    const info = app.getLoginItemSettings();
    // macOS 13+ no longer reports wasOpenedAtLogin reliably; fall back to the flag we pass.
    return !!(info.wasOpenedAtLogin || info.wasOpenedAsHidden || process.argv.includes('--hidden'));
  } catch {
    return false;
  }
}

function buildAppMenu() {
  if (!IS_MAC) return; // Windows keeps its existing (hidden) default menu.
  // Without an app menu, Cmd+C / Cmd+V / Cmd+Q do nothing on macOS.
  const template = [
    {
      label: APP_NAME,
      submenu: [
        {
          label: `About ${APP_NAME}`,
          click: () => {
            showMainWindow();
            if (mainWindow) mainWindow.webContents.executeJavaScript("document.getElementById('btnAbout')?.click()").catch(() => {});
          }
        },
        {
          label: 'Check for Updates…',
          click: () => {
            showMainWindow();
            if (mainWindow) mainWindow.webContents.executeJavaScript("document.getElementById('btnCheckUpdate')?.click()").catch(() => {});
          }
        },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        {
          label: `Quit ${APP_NAME}`,
          accelerator: 'Command+Q',
          click: () => {
            isQuitting = true;
            app.quit();
          }
        }
      ]
    },
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [{ role: 'reload' }, { role: 'toggleDevTools' }, { type: 'separator' }, { role: 'togglefullscreen' }]
    },
    { role: 'windowMenu' }
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function registerHotkeys() {
  globalShortcut.unregisterAll();
  const settings = readSettings();
  if (!settings.hotkeysEnabled) return;

  const register = (accel, fn) => {
    try {
      if (!globalShortcut.register(accel, fn)) {
        console.warn(`Hotkey ${accel} is taken by another app`);
      }
    } catch (_) {}
  };

  for (let i = 1; i <= 9; i += 1) {
    register(`CommandOrControl+Alt+${i}`, () => {
      const profiles = (lastStatus && lastStatus.Profiles) || [];
      const target = profiles[i - 1];
      if (target) switchTo(target);
    });
  }
  register('CommandOrControl+Alt+0', () => switchToBest());
  register(QUICK_ACCEL, () => showQuickSwitcher());
}

/** Small always-on-top launcher: type a few letters, Enter to switch. */
function showQuickSwitcher() {
  if (quickWindow && !quickWindow.isDestroyed()) {
    quickWindow.webContents.send('quick:reset');
    quickWindow.show();
    quickWindow.focus();
    return;
  }
  quickWindow = new BrowserWindow({
    width: 460,
    height: 380,
    frame: false,
    resizable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    show: false,
    center: true,
    backgroundColor: '#1a1a1a',
    title: `${APP_NAME} — Quick switch`,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });
  quickWindow.loadURL(`http://127.0.0.1:${PORT}/quick.html`);
  quickWindow.once('ready-to-show', () => {
    quickWindow.show();
    quickWindow.focus();
  });
  quickWindow.on('blur', () => {
    if (quickWindow && !quickWindow.isDestroyed()) quickWindow.hide();
  });
  quickWindow.on('closed', () => {
    quickWindow = null;
  });
}

/** Pick a folder, then open Claude Code with the account its project rule names. */
async function launchCliInFolder(preferredName = '') {
  const result = await dialog.showOpenDialog(mainWindow && mainWindow.isVisible() ? mainWindow : undefined, {
    title: 'Open Claude Code in folder',
    properties: ['openDirectory']
  });
  if (result.canceled || !result.filePaths || !result.filePaths[0]) return null;
  try {
    const res = await api('/api/launch-cli', {
      method: 'POST',
      body: JSON.stringify({ name: preferredName || '', folder: result.filePaths[0] })
    });
    const via = res.rule ? ` (rule: ${res.rule.pattern})` : '';
    notify(APP_NAME, `Claude Code opened for ${res.profile}${via}`);
    return res;
  } catch (err) {
    notify(APP_NAME, err.message || 'Could not open Claude Code');
    return null;
  }
}

// Remembered on disk so restarting the app does not re-apply a rule that already ran.
let lastScheduleKey = readSettings().lastScheduleKey || null;

function setScheduleKey(key) {
  if (key === lastScheduleKey) return;
  lastScheduleKey = key;
  updateSettings({ lastScheduleKey: key });
}
let scheduleNoticeKey = null;

function findByName(profiles, name) {
  const q = String(name || '').trim().toLowerCase();
  return (
    (profiles || []).find((p) => p.Name.toLowerCase() === q || String(p.DisplayName || '').toLowerCase() === q) || null
  );
}

/**
 * Schedules switch only when a rule starts (not every minute), so a manual or
 * auto switch in between is never undone until the next rule begins.
 */
async function applySchedule(status, settings) {
  if (!settings.scheduleEnabled) {
    setScheduleKey(null);
    return false;
  }
  const { rules } = parseSchedule(settings.scheduleText);
  const now = new Date();
  const rule = activeScheduleRule(rules, now);
  const key = rule ? `${rule.line}|${scheduleRunStart(rule, now).toDateString()}` : 'none';
  if (key === lastScheduleKey) return false;
  if (!rule) {
    setScheduleKey(key);
    return false;
  }
  const profiles = status.Profiles || [];
  const target = findByName(profiles, rule.profile);
  const notifyOnce = (msg) => {
    if (scheduleNoticeKey === key) return;
    scheduleNoticeKey = key;
    if (settings.autoSwitchNotify !== false) notify(APP_NAME, msg);
  };
  if (!target) {
    setScheduleKey(key);
    notifyOnce(`Schedule: no account named “${rule.profile}”. Check Settings → Schedule.`);
    return false;
  }
  if (target.Active) {
    setScheduleKey(key);
    return false;
  }
  if (target.Locked) {
    setScheduleKey(key);
    notifyOnce(`Schedule: “${displayName(target)}” is locked, so it is not switched to automatically.`);
    return false;
  }
  const running = !!status.ClaudeRunning;
  if (settings.autoSwitchOnlyWhenStopped !== false && running) {
    // Keep trying each minute until Claude is closed or the rule ends.
    notifyOnce(`Schedule: switching to ${displayName(target)} as soon as you quit Claude Desktop.`);
    return false;
  }
  setScheduleKey(key);
  try {
    await api('/api/switch', { method: 'POST', body: JSON.stringify({ name: target.Name, auto: true }) });
    if (settings.autoSwitchNotify !== false) notify(APP_NAME, `Schedule: switched to ${displayName(target)}.`);
    if (mainWindow) mainWindow.webContents.send('status:refresh');
    return true;
  } catch (err) {
    notify(APP_NAME, `Schedule: could not switch to ${displayName(target)} — ${err.message}`);
    return false;
  }
}

async function autoSwitchTick() {
  const settings = readSettings();
  if (!settings.autoSwitchEnabled && !settings.scheduleEnabled) return;
  const status = await api(settings.autoSwitchEnabled ? '/api/status?force=1' : '/api/status');
  lastStatus = status;
  const profiles = status.Profiles || [];
  maybeUsageAlerts(profiles);
  maybeBackInAlerts(profiles);
  maybeExpiryAlerts(profiles);
  maybeForecastAlert(profiles);
  buildTrayMenu();

  if (await applySchedule(status, settings)) {
    refreshTrayMenu();
    return;
  }
  if (!settings.autoSwitchEnabled) return;

  const fiveLimit = Number(settings.autoSwitchThreshold || 90);
  const sevenLimit = Number(settings.autoSwitchSevenDayThreshold || 95);
  const active = profiles.find((p) => p.Active);
  if (!active || !active.Usage) return;
  const five = typeof active.Usage.fiveHour === 'number' ? active.Usage.fiveHour : null;
  const seven = typeof active.Usage.sevenDay === 'number' ? active.Usage.sevenDay : null;
  const overFive = five !== null && five >= fiveLimit;
  const overSeven = seven !== null && seven >= sevenLimit;
  if (!overFive && !overSeven) return;

  // Spares last; skips "never auto-switch" and locked accounts.
  const next = pickBestAccount(profiles, {
    excludeName: active.Name,
    fiveLimit,
    sevenLimit,
    forAutoSwitch: true,
    strategy: settings.autoSwitchStrategy || 'most-room'
  });
  if (!next) return;
  const hitText = overSeven ? `hit ${Math.round(seven)}% of its 7-day limit` : `hit ${Math.round(five)}%`;

  // Safe mode: never force-switch while Claude Desktop is running (mid-session risk).
  const claudeRunning = !!status.ClaudeRunning || active.Status === 'Running';
  if (settings.autoSwitchOnlyWhenStopped !== false && claudeRunning) {
    if (settings.autoSwitchNotify) {
      const key = `suggest:${active.Name}:${next.Name}`;
      if (usageAlertState.get(key) !== 'sent') {
        usageAlertState.set(key, 'sent');
        notify(
          APP_NAME,
          `${displayName(active)} ${hitText}. Suggested next: ${displayName(next)} — ${usageSummary(next.Usage) || 'usage unknown'} (Claude is running — not auto-switched).`
        );
      }
    }
    return;
  }

  await api('/api/switch', { method: 'POST', body: JSON.stringify({ name: next.Name, auto: true }) });
  if (settings.autoSwitchNotify) {
    notify(
      APP_NAME,
      `${displayName(active)} ${hitText}. Switched to ${displayName(next)} — ${usageSummary(next.Usage) || 'usage unknown'}.`
    );
  }
  if (mainWindow) mainWindow.webContents.send('status:refresh');
  refreshTrayMenu();
}

function startAutoSwitchMonitor() {
  if (autoSwitchTimer) clearInterval(autoSwitchTimer);
  // Every minute: schedules need minute precision; usage is cached for 90s server-side.
  autoSwitchTimer = setInterval(() => {
    autoSwitchTick().catch(() => {});
  }, 60_000);
  setTimeout(() => autoSwitchTick().catch(() => {}), 8_000);
}

// ---------------------------------------------------------------------------
// Updates: check in the background, download quietly, offer "Restart to update".
// ---------------------------------------------------------------------------
let pendingUpdate = null; // { version, path, notes }
let updateDownloading = false;

function updateDest(check) {
  const url = check.downloadUrl;
  const urlName = decodeURIComponent(path.basename(new URL(url).pathname)) || '';
  const fallbackName = IS_MAC
    ? `Claude-Switcher-${check.remoteVersion}-mac.dmg`
    : `Claude-Switcher-Setup-${check.remoteVersion}.exe`;
  const safeName = /^[\w.\- ]+$/.test(urlName) ? urlName : fallbackName;
  return path.join(IS_MAC ? app.getPath('downloads') : app.getPath('temp'), safeName);
}

async function downloadUpdate(check, { onProgress = null } = {}) {
  const dest = updateDest(check);
  const partial = `${dest}.part`;
  try {
    if (fs.existsSync(partial)) fs.unlinkSync(partial);
  } catch (_) {}
  await downloadFile(check.downloadUrl, partial, onProgress || (() => {}));
  try {
    if (fs.existsSync(dest)) fs.unlinkSync(dest);
  } catch (_) {}
  fs.renameSync(partial, dest);
  return dest;
}

async function backgroundUpdateCheck() {
  const settings = readSettings();
  if (settings.autoDownloadUpdates === false || updateDownloading || pendingUpdate) return;
  let check;
  try {
    check = await checkForUpdate(app.getVersion() || APP_VERSION, __dirname);
  } catch (_) {
    return;
  }
  if (!check || !check.ok || !check.updateAvailable) return;
  updateDownloading = true;
  try {
    const dest = await downloadUpdate(check);
    const notes = await fetchReleaseNotes(check.remoteVersion, { rootDir: __dirname }).catch(() => null);
    pendingUpdate = { version: check.remoteVersion, path: dest, notes: notes ? notes.bullets : [] };
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('update:ready', pendingUpdate);
    buildTrayMenu();
    notify(APP_NAME, `Version ${check.remoteVersion} is ready. Restart Claude Switcher to update.`);
  } catch (_) {
    // Try again at the next check.
  } finally {
    updateDownloading = false;
  }
}

async function installPendingUpdate() {
  if (!pendingUpdate || !fs.existsSync(pendingUpdate.path)) {
    pendingUpdate = null;
    throw new Error('The downloaded update is gone. Use Check update to download it again.');
  }
  const openErr = await shell.openPath(pendingUpdate.path);
  if (openErr) throw new Error(openErr);
  if (IS_MAC) {
    notify(APP_NAME, 'Drag Claude Switcher into Applications (Replace), then open it again.');
  }
  // Quit so the installer can replace the app's files.
  setTimeout(() => {
    isQuitting = true;
    app.quit();
  }, 1200);
  return { ok: true };
}

function startUpdateChecker() {
  setTimeout(() => backgroundUpdateCheck(), 45_000);
  setInterval(() => backgroundUpdateCheck(), 6 * 60 * 60 * 1000);
}

// ---------------------------------------------------------------------------
// Command-line tool: put a `cswitch` launcher on the PATH.
// ---------------------------------------------------------------------------
function cliTargets() {
  const script = path.join(__dirname, 'cli', 'cswitch.js');
  const exe = process.execPath;
  if (process.platform === 'win32') {
    const dir = path.join(process.env.LOCALAPPDATA || app.getPath('home'), 'Microsoft', 'WindowsApps');
    return {
      dir,
      file: path.join(dir, 'cswitch.cmd'),
      // setlocal keeps ELECTRON_RUN_AS_NODE from leaking into the user's terminal session.
      body: `@echo off\r\nsetlocal\r\nset ELECTRON_RUN_AS_NODE=1\r\n"${exe}" "${script}" %*\r\nexit /b %ERRORLEVEL%\r\n`
    };
  }
  const dir = path.join(app.getPath('home'), '.local', 'bin');
  const q = (v) => `'${String(v).replace(/'/g, `'\\''`)}'`;
  return {
    dir,
    file: path.join(dir, 'cswitch'),
    body: `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec ${q(exe)} ${q(script)} "$@"\n`
  };
}

function cliStatus() {
  const t = cliTargets();
  const installed = fs.existsSync(t.file);
  const onPath = String(process.env.PATH || '')
    .split(path.delimiter)
    .some((p) => path.resolve(p || '.').toLowerCase() === path.resolve(t.dir).toLowerCase());
  return { installed, file: t.file, dir: t.dir, onPath };
}

function installCli() {
  const t = cliTargets();
  fs.mkdirSync(t.dir, { recursive: true });
  fs.writeFileSync(t.file, t.body, { encoding: 'utf8', mode: 0o755 });
  try {
    fs.chmodSync(t.file, 0o755);
  } catch (_) {}
  return cliStatus();
}

function uninstallCli() {
  const t = cliTargets();
  try {
    fs.unlinkSync(t.file);
  } catch (_) {}
  return cliStatus();
}

function startBackupScheduler() {
  if (backupTimer) clearInterval(backupTimer);
  backupTimer = setInterval(async () => {
    const settings = readSettings();
    const schedule = settings.backupSchedule || 'off';
    if (schedule === 'off') return;
    const last = settings.lastBackupAt ? Date.parse(settings.lastBackupAt) : 0;
    const dueMs = schedule === 'weekly' ? 7 * 24 * 60 * 60 * 1000 : 24 * 60 * 60 * 1000;
    if (last && Date.now() - last < dueMs) return;
    try {
      const res = await api('/api/backup', { method: 'POST', body: JSON.stringify({ auto: true }) });
      notify(APP_NAME, `Scheduled backup saved (${res.sizeMB || '?'} MB)`);
    } catch (err) {
      notify(APP_NAME, `Scheduled backup failed: ${err.message || err}`);
    }
  }, 30 * 60 * 1000);
}

function createWindow() {
  const settings = readSettings();
  const isMac = process.platform === 'darwin';
  mainWindow = new BrowserWindow({
    width: 1040,
    height: 780,
    minWidth: 780,
    minHeight: 640,
    title: APP_NAME,
    icon: getIcon(),
    show: false,
    backgroundColor: '#1a1a1a',
    autoHideMenuBar: true,
    frame: isMac ? true : false,
    titleBarStyle: isMac ? 'hiddenInset' : undefined,
    trafficLightPosition: isMac ? { x: 12, y: 12 } : undefined,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });

  mainWindow.loadURL(`http://127.0.0.1:${PORT}/`);

  mainWindow.once('ready-to-show', () => {
    if (settings.startMinimizedToTray && wasOpenedAtLogin()) {
      mainWindow.hide();
    } else {
      mainWindow.show();
    }
  });

  mainWindow.on('close', (event) => {
    if (!isQuitting) {
      event.preventDefault();
      mainWindow.hide();
      notify(APP_NAME, `Still running in the ${TRAY_PLACE}. Click the icon to open again.`);
    }
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });
}

function createTray() {
  tray = new Tray(getTrayIcon());
  if (IS_MAC) tray.setIgnoreDoubleClickEvents(true);
  tray.setToolTip(APP_NAME);
  tray.on('click', () => showMainWindow());
  tray.on('double-click', () => showMainWindow());
  refreshTrayMenu();
}

function wireIpc() {
  ipcMain.handle('window:minimize', () => mainWindow && mainWindow.minimize());
  ipcMain.handle('window:maximize', () => {
    if (!mainWindow) return;
    if (mainWindow.isMaximized()) mainWindow.unmaximize();
    else mainWindow.maximize();
  });
  ipcMain.handle('window:close', () => mainWindow && mainWindow.close());
  ipcMain.handle('app:getName', () => APP_NAME);
  ipcMain.handle('app:getVersion', () => app.getVersion() || APP_VERSION);
  ipcMain.handle('settings:applyStartup', (_e, enabled) => {
    applyStartupSetting(!!enabled);
    return true;
  });
  ipcMain.handle('settings:applyHotkeys', () => {
    registerHotkeys();
    return true;
  });
  ipcMain.handle('settings:refreshTray', () => {
    refreshTrayMenu();
    return true;
  });
  ipcMain.handle('shell:openPath', (_e, target) => shell.openPath(String(target || '')));
  ipcMain.handle('cli:openInFolder', (_e, name) => launchCliInFolder(String(name || '')));
  ipcMain.handle('quick:show', () => showQuickSwitcher());
  ipcMain.handle('telemetry:info', () => ({
    installId: telemetry.installId(),
    configured: !!telemetry.loadConfig(__dirname),
    devBuild: !app.isPackaged
  }));
  ipcMain.handle('telemetry:changed', async () => {
    // Just turned on (or setup finished): report right away with a fresh account count.
    try {
      lastStatus = await api('/api/status');
    } catch (_) {}
    maybeReportUsage((lastStatus && lastStatus.Profiles) || [], { force: true });
    return true;
  });
  ipcMain.handle('quick:hide', () => {
    if (quickWindow && !quickWindow.isDestroyed()) quickWindow.hide();
  });
  ipcMain.handle('quick:switched', () => {
    if (mainWindow) mainWindow.webContents.send('status:refresh');
    refreshTrayMenu();
  });
  ipcMain.handle('quick:openMain', () => {
    if (quickWindow && !quickWindow.isDestroyed()) quickWindow.hide();
    showMainWindow();
  });
  ipcMain.handle('dialog:openZip', async (_e, opts = {}) => {
    const result = await dialog.showOpenDialog(mainWindow || undefined, {
      title: opts.title || 'Import backup zip',
      filters: [{ name: 'Backup / share pack', extensions: ['zip', 'cspack'] }],
      properties: ['openFile']
    });
    if (result.canceled || !result.filePaths || !result.filePaths[0]) return null;
    return result.filePaths[0];
  });
  ipcMain.handle('dialog:openDirectory', async (_e, opts = {}) => {
    const result = await dialog.showOpenDialog(mainWindow || undefined, {
      title: opts.title || 'Choose folder',
      properties: ['openDirectory', 'createDirectory']
    });
    if (result.canceled || !result.filePaths || !result.filePaths[0]) return null;
    return result.filePaths[0];
  });

  ipcMain.handle('update:pending', () => pendingUpdate);
  ipcMain.handle('update:install', () => installPendingUpdate());
  ipcMain.handle('update:notes', (_e, version) =>
    fetchReleaseNotes(String(version || app.getVersion() || APP_VERSION), { rootDir: __dirname })
  );
  ipcMain.handle('cli:status', () => cliStatus());
  ipcMain.handle('cli:install', () => installCli());
  ipcMain.handle('cli:uninstall', () => uninstallCli());
  ipcMain.handle('lock:available', () => canVerifyUser());
  ipcMain.handle('dialog:saveFile', async (_e, opts = {}) => {
    const r = await dialog.showSaveDialog(mainWindow && mainWindow.isVisible() ? mainWindow : undefined, {
      title: String(opts.title || 'Save'),
      defaultPath: path.join(app.getPath('documents'), path.basename(String(opts.defaultName || 'file'))),
      filters: Array.isArray(opts.filters) ? opts.filters : undefined
    });
    return r.canceled ? null : r.filePath;
  });
  ipcMain.handle('report:pdf', async (_e, opts = {}) => {
    if (!mainWindow) throw new Error('Window not ready');
    const r = await dialog.showSaveDialog(mainWindow, {
      title: 'Save weekly report as PDF',
      defaultPath: path.join(app.getPath('documents'), path.basename(String(opts.defaultName || 'Claude-Switcher-weekly-report.pdf'))),
      filters: [{ name: 'PDF', extensions: ['pdf'] }]
    });
    if (r.canceled || !r.filePath) return null;
    const pdf = await mainWindow.webContents.printToPDF({
      printBackground: true,
      landscape: true,
      pageSize: 'A4',
      margins: { marginType: 'default' }
    });
    fs.writeFileSync(r.filePath, pdf);
    shell.showItemInFolder(r.filePath);
    return r.filePath;
  });
  ipcMain.handle('file:write', async (_e, filePath, text) => {
    const target = String(filePath || '');
    if (!target || !/\.(csv|txt)$/i.test(target)) throw new Error('Only .csv or .txt files can be written here');
    fs.writeFileSync(target, String(text || ''), 'utf8');
    shell.showItemInFolder(target);
    return target;
  });

  ipcMain.handle('update:check', async () => {
    try {
      return await checkForUpdate(app.getVersion() || APP_VERSION, __dirname);
    } catch (err) {
      return { ok: false, configured: true, error: err.message || String(err) };
    }
  });

  ipcMain.handle('update:downloadInstall', async (_e, downloadUrl) => {
    const url = String(downloadUrl || '');
    if (!url) throw new Error('Missing download URL');
    // Re-check against current feed so a stale UI cannot point at a random host.
    const check = await checkForUpdate(app.getVersion() || APP_VERSION, __dirname);
    if (!check.ok || !check.updateAvailable) {
      throw new Error(check.error || 'No update available');
    }
    if (check.downloadUrl !== url) {
      throw new Error('Download URL mismatch — refresh and try again');
    }

    const dest =
      pendingUpdate && pendingUpdate.version === check.remoteVersion && fs.existsSync(pendingUpdate.path)
        ? pendingUpdate.path
        : await downloadUpdate(check, {
            onProgress: (p) => {
              if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('update:progress', p);
            }
          });

    const openErr = await shell.openPath(dest);
    if (openErr) throw new Error(openErr);
    if (IS_MAC) {
      notify(
        APP_NAME,
        'Update downloaded. Quit Claude Switcher, drag the new app into Applications (Replace), then open it.'
      );
    } else {
      notify(APP_NAME, 'Installer opened. Finish setup to update, then relaunch.');
    }
    return { ok: true, path: dest, version: check.remoteVersion };
  });
}

app.setName(APP_NAME);
if (process.platform === 'win32') {
  app.setAppUserModelId('com.claudeswitcher.app');
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => showMainWindow());
  // macOS: clicking the Dock icon re-opens the hidden window.
  app.on('activate', () => showMainWindow());

  app.whenReady().then(async () => {
    buildAppMenu();
    wireIpc();
    setAuthHook((reason) => verifyUser(reason, { window: mainWindow }));
    await startServer({ openBrowser: false });
    const settings = readSettings();
    applyStartupSetting(!!settings.startWithWindows);
    createTray();
    createWindow();
    registerHotkeys();
    startAutoSwitchMonitor();
    startBackupScheduler();
    startUpdateChecker();
    // Fetch every 60s; rebuild the menu from cache every 15s so countdowns stay live.
    setInterval(() => refreshTrayMenu(), 60_000);
    setInterval(() => {
      buildTrayMenu();
      checkResetTimers();
    }, 15_000);
  });
}

app.on('will-quit', () => {
  globalShortcut.unregisterAll();
  if (autoSwitchTimer) clearInterval(autoSwitchTimer);
  if (backupTimer) clearInterval(backupTimer);
});

app.on('before-quit', () => {
  isQuitting = true;
});

app.on('window-all-closed', () => {});
