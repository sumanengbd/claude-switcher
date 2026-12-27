'use strict';

const fs = require('fs');
const path = require('path');
const { storeRoot } = require('./paths');

const SETTINGS_PATH = path.join(storeRoot(), 'settings.json');

const DEFAULTS = {
  version: 1,
  startWithWindows: false,
  startMinimizedToTray: false,
  autoSwitchEnabled: false,
  autoSwitchThreshold: 90,
  autoSwitchNotify: true,
  /** When Claude Desktop is running, only notify — never force-switch mid-session. */
  autoSwitchOnlyWhenStopped: true,
  /** Also switch away when the 7-day limit passes this %. */
  autoSwitchSevenDayThreshold: 95,
  /** Notify when an account that hit its limit is available again. */
  backInAlertEnabled: true,
  /** Notify when the active account will hit its 5h limit soon at the current pace. */
  forecastAlertEnabled: true,
  forecastAlertMinutes: 30,
  /** Warn when an account's sign-in expires. */
  expiryAlertEnabled: true,
  /** Anonymous install / activation / daily-active pings (see lib/telemetry.js). */
  telemetryEnabled: true,
  /** Currency symbol for plan cost in the weekly report. */
  currencySymbol: '$',
  /**
   * Project → account rules for "Open Claude Code in folder…".
   * [{ pattern: "C:\\clients\\*", profile: "Work" }]
   */
  projectRules: [],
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
  /** macOS: show the active account's 5h % as text next to the menu bar icon. */
  menuBarPercent: true,
  /** Auto-switch target: 'most-room' or 'resets-soonest' (spend capacity that resets first). */
  autoSwitchStrategy: 'most-room',
  /** Time-based account schedule ("Mon-Fri 09:00-18:00 => Work", one per line). */
  scheduleEnabled: false,
  scheduleText: '',
  /** Last schedule rule that already ran (so a restart does not undo a manual switch). */
  lastScheduleKey: null,
  /** Remind this many days before a plan renews (0 = off). */
  renewalReminderDays: 2,
  /** Encrypt the backup copies written to the cloud folder with this password (empty = plain zip). */
  backupCloudPassword: '',
  /** Download updates in the background and offer "Restart to update". */
  autoDownloadUpdates: true,
  /**
   * Copy the normal ~/.claude setup into every account's Claude Code folder when it opens.
   * { claudeMd, settings, mcp, extras } — all off by default.
   */
  codeShare: { claudeMd: false, settings: false, mcp: false, extras: false },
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
