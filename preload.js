'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('claudeSwitcher', {
  minimize: () => ipcRenderer.invoke('window:minimize'),
  maximize: () => ipcRenderer.invoke('window:maximize'),
  close: () => ipcRenderer.invoke('window:close'),
  getName: () => ipcRenderer.invoke('app:getName'),
  getVersion: () => ipcRenderer.invoke('app:getVersion'),
  applyStartup: (enabled) => ipcRenderer.invoke('settings:applyStartup', enabled),
  applyHotkeys: () => ipcRenderer.invoke('settings:applyHotkeys'),
  refreshTray: () => ipcRenderer.invoke('settings:refreshTray'),
  openPath: (p) => ipcRenderer.invoke('shell:openPath', p),
  openCliInFolder: (name) => ipcRenderer.invoke('cli:openInFolder', name || ''),
  showQuickSwitcher: () => ipcRenderer.invoke('quick:show'),
  telemetryInfo: () => ipcRenderer.invoke('telemetry:info'),
  telemetryChanged: () => ipcRenderer.invoke('telemetry:changed'),
  quickHide: () => ipcRenderer.invoke('quick:hide'),
  quickSwitched: () => ipcRenderer.invoke('quick:switched'),
  quickOpenMain: () => ipcRenderer.invoke('quick:openMain'),
  onQuickReset: (cb) => {
    const handler = () => cb();
    ipcRenderer.on('quick:reset', handler);
    return () => ipcRenderer.removeListener('quick:reset', handler);
  },
  openZipDialog: (opts) => ipcRenderer.invoke('dialog:openZip', opts || {}),
  openDirectoryDialog: (opts) => ipcRenderer.invoke('dialog:openDirectory', opts || {}),
  checkUpdate: () => ipcRenderer.invoke('update:check'),
  pendingUpdate: () => ipcRenderer.invoke('update:pending'),
  installUpdate: () => ipcRenderer.invoke('update:install'),
  releaseNotes: (version) => ipcRenderer.invoke('update:notes', version || ''),
  onUpdateReady: (cb) => {
    const handler = (_e, data) => cb(data);
    ipcRenderer.on('update:ready', handler);
    return () => ipcRenderer.removeListener('update:ready', handler);
  },
  cliStatus: () => ipcRenderer.invoke('cli:status'),
  installCli: () => ipcRenderer.invoke('cli:install'),
  uninstallCli: () => ipcRenderer.invoke('cli:uninstall'),
  lockAvailable: () => ipcRenderer.invoke('lock:available'),
  saveFileDialog: (opts) => ipcRenderer.invoke('dialog:saveFile', opts || {}),
  writeTextFile: (filePath, text) => ipcRenderer.invoke('file:write', filePath, text),
  saveReportPdf: (opts) => ipcRenderer.invoke('report:pdf', opts || {}),
  downloadInstallUpdate: (url) => ipcRenderer.invoke('update:downloadInstall', url),
  onUpdateProgress: (cb) => {
    const handler = (_e, data) => cb(data);
    ipcRenderer.on('update:progress', handler);
    return () => ipcRenderer.removeListener('update:progress', handler);
  },
  onRefresh: (cb) => {
    const handler = () => cb();
    ipcRenderer.on('status:refresh', handler);
    return () => ipcRenderer.removeListener('status:refresh', handler);
  },
  isDesktop: true,
  platform: process.platform
});
