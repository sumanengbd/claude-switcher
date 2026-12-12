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
  openZipDialog: (opts) => ipcRenderer.invoke('dialog:openZip', opts || {}),
  openDirectoryDialog: (opts) => ipcRenderer.invoke('dialog:openDirectory', opts || {}),
  checkUpdate: () => ipcRenderer.invoke('update:check'),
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
