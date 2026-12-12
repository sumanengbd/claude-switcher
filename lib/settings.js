'use strict';

const fs = require('fs');
const path = require('path');

const SETTINGS_PATH = path.join(
  process.env.USERPROFILE || process.env.HOME || '',
  '.claude-switch',
  'settings.json'
);

const DEFAULTS = {
  version: 1,
  startWithWindows: false,
  startMinimizedToTray: false,
  autoSwitchEnabled: false,
  autoSwitchThreshold: 90,
  autoSwitchNotify: true,
  /** When Claude Desktop is running, only notify — never force-switch mid-session. */
  autoSwitchOnlyWhenStopped: true,
  usageAlertEnabled: true,
  usageAlertThreshold: 85,
  hotkeysEnabled: true,
  profileOrder: [],
  pinnedProfiles: [],
  wizardCompleted: false,
  lastBackupAt: null,
  backupSchedule: 'off', // off | daily | weekly
  backupKeep: 5,
  /** Copy new backups into this folder (OneDrive/Google Drive/etc). Empty = off. */
  backupCloudDir: '',
  /** Show live 5h % on the Windows tray icon (notification area). */
  trayUsageBadge: true,
  /**
   * Optional custom GitHub raw version.json URL.
   * Empty = bundled GitHub Releases feed. Legacy Supabase URLs are ignored.
   */
  updateManifestUrl: ''
};

function ensureDir() {
  fs.mkdirSync(path.dirname(SETTINGS_PATH), { recursive: true });
}

function readSettings() {
  ensureDir();
  if (!fs.existsSync(SETTINGS_PATH)) {
    writeSettings(DEFAULTS);
    return { ...DEFAULTS };
  }
  try {
    const raw = JSON.parse(fs.readFileSync(SETTINGS_PATH, 'utf8'));
    return { ...DEFAULTS, ...raw };
  } catch {
    return { ...DEFAULTS };
  }
}

function writeSettings(next) {
  ensureDir();
  const merged = { ...DEFAULTS, ...next, version: 1 };
  fs.writeFileSync(SETTINGS_PATH, JSON.stringify(merged, null, 2), 'utf8');
  return merged;
}

function updateSettings(patch) {
  const current = readSettings();
  return writeSettings({ ...current, ...patch });
}

module.exports = {
  SETTINGS_PATH,
  DEFAULTS,
  readSettings,
  writeSettings,
  updateSettings
};
