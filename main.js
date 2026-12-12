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
  globalShortcut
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

const { startServer, PORT, APP_VERSION, readSettings, updateSettings } = require('./server');
const { checkForUpdate, downloadFile } = require('./lib/updater');
const { renderTrayBadgePng } = require('./lib/tray-badge');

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

async function refreshTrayMenu() {
  if (!tray) return;
  try {
    lastStatus = await api('/api/status');
  } catch {
    lastStatus = null;
  }

  const profiles = (lastStatus && lastStatus.Profiles) || [];
  const accountItems = profiles.map((p, idx) => {
    const usage = p.Usage;
    const parts = [];
    if (usage && typeof usage.fiveHour === 'number') parts.push(`5h ${Math.round(usage.fiveHour)}%`);
    if (usage && typeof usage.sevenDay === 'number') parts.push(`7d ${Math.round(usage.sevenDay)}%`);
    const usageLabel = parts.length ? ` · ${parts.join(' · ')}` : '';
    const pin = p.Pinned ? '★ ' : '';
    return {
      label: `${p.Active ? '✓ ' : ''}${pin}${p.DisplayName || p.Name}${usageLabel}`,
      accelerator: idx < 9 ? `CommandOrControl+Alt+${idx + 1}` : undefined,
      click: async () => {
        try {
          await api('/api/switch', {
            method: 'POST',
            body: JSON.stringify({ name: p.Name })
          });
          notify(APP_NAME, `Switched to ${p.DisplayName || p.Name}`);
          if (mainWindow) mainWindow.webContents.send('status:refresh');
          refreshTrayMenu();
        } catch (err) {
          notify(APP_NAME, err.message || 'Switch failed');
        }
      }
    };
  });

  const template = [
    { label: `Open ${APP_NAME}`, click: () => showMainWindow() },
    { type: 'separator' },
    ...(accountItems.length
      ? [{ label: 'Accounts', enabled: false }, ...accountItems, { type: 'separator' }]
      : []),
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
  if (active && active.Usage) {
    const bits = [active.DisplayName || active.Name];
    if (typeof active.Usage.fiveHour === 'number') bits.push(`5h ${Math.round(active.Usage.fiveHour)}%`);
    if (typeof active.Usage.sevenDay === 'number') bits.push(`7d ${Math.round(active.Usage.sevenDay)}%`);
    tray.setToolTip(`${APP_NAME}\n${bits.join(' · ')}`);
  } else {
    tray.setToolTip(APP_NAME);
  }

  updateTrayBadge(active);
  maybeUsageAlerts(profiles);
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
        { role: 'about' },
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

  for (let i = 1; i <= 9; i += 1) {
    const accel = `CommandOrControl+Alt+${i}`;
    globalShortcut.register(accel, async () => {
      const profiles = (lastStatus && lastStatus.Profiles) || [];
      const target = profiles[i - 1];
      if (!target) return;
      try {
        await api('/api/switch', {
          method: 'POST',
          body: JSON.stringify({ name: target.Name })
        });
        notify(APP_NAME, `Switched to ${target.DisplayName || target.Name}`);
        if (mainWindow) mainWindow.webContents.send('status:refresh');
        refreshTrayMenu();
      } catch (err) {
        notify(APP_NAME, err.message);
      }
    });
  }
}

function startAutoSwitchMonitor() {
  if (autoSwitchTimer) clearInterval(autoSwitchTimer);
  autoSwitchTimer = setInterval(async () => {
    const settings = readSettings();
    if (!settings.autoSwitchEnabled) return;
    try {
      const status = await api('/api/status?force=1');
      lastStatus = status;
      maybeUsageAlerts(status.Profiles || []);
      const active = (status.Profiles || []).find((p) => p.Active);
      if (!active || !active.Usage || typeof active.Usage.fiveHour !== 'number') return;
      if (active.Usage.fiveHour < Number(settings.autoSwitchThreshold || 90)) return;

      const next = (status.Profiles || []).find((p) => {
        if (p.Name === active.Name) return false;
        if (p.Health === 'expired' || p.Health === 'needs-login') return false;
        const u = p.Usage && typeof p.Usage.fiveHour === 'number' ? p.Usage.fiveHour : 0;
        return u < Number(settings.autoSwitchThreshold || 90);
      });
      if (!next) return;

      // Safe mode: never force-switch while Claude Desktop is running (mid-session risk).
      const claudeRunning = !!status.ClaudeRunning || active.Status === 'Running';
      if (settings.autoSwitchOnlyWhenStopped !== false && claudeRunning) {
        if (settings.autoSwitchNotify) {
          const key = `suggest:${active.Name}:${next.Name}`;
          if (usageAlertState.get(key) !== 'sent') {
            usageAlertState.set(key, 'sent');
            notify(
              APP_NAME,
              `${active.DisplayName || active.Name} hit ${Math.round(active.Usage.fiveHour)}%. Suggested next: ${next.DisplayName || next.Name} (Claude is running — not auto-switched).`
            );
          }
        }
        return;
      }

      await api('/api/switch', {
        method: 'POST',
        body: JSON.stringify({ name: next.Name })
      });
      if (settings.autoSwitchNotify) {
        notify(
          APP_NAME,
          `${active.DisplayName || active.Name} hit ${Math.round(active.Usage.fiveHour)}%. Switched to ${next.DisplayName || next.Name}.`
        );
      }
      if (mainWindow) mainWindow.webContents.send('status:refresh');
      refreshTrayMenu();
    } catch (_) {
      // ignore monitor errors
    }
  }, 90_000);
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
      const res = await api('/api/backup', { method: 'POST', body: '{}' });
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
    width: 920,
    height: 760,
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
  ipcMain.handle('dialog:openZip', async (_e, opts = {}) => {
    const result = await dialog.showOpenDialog(mainWindow || undefined, {
      title: opts.title || 'Import backup zip',
      filters: [{ name: 'Backup / share pack zip', extensions: ['zip'] }],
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

    const urlName = decodeURIComponent(path.basename(new URL(url).pathname)) || '';
    const fallbackName = IS_MAC
      ? `Claude-Switcher-${check.remoteVersion}-mac.dmg`
      : `Claude-Switcher-Setup-${check.remoteVersion}.exe`;
    const safeName = /^[\w.\- ]+$/.test(urlName) ? urlName : fallbackName;
    const dest = path.join(IS_MAC ? app.getPath('downloads') : app.getPath('temp'), safeName);
    try {
      if (fs.existsSync(dest)) fs.unlinkSync(dest);
    } catch (_) {}

    await downloadFile(url, dest, (p) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('update:progress', p);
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
    await startServer({ openBrowser: false });
    const settings = readSettings();
    applyStartupSetting(!!settings.startWithWindows);
    createTray();
    createWindow();
    registerHotkeys();
    startAutoSwitchMonitor();
    startBackupScheduler();
    setInterval(() => refreshTrayMenu(), 60_000);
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
