const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('writeeDesktop', {
  platform: process.platform,
  hasCustomTitleBar: process.platform === 'win32',
  savePdf: (suggestedName) => ipcRenderer.invoke('writee:save-pdf', suggestedName),
  setTitleBarTheme: (theme) => ipcRenderer.invoke('writee:set-titlebar-theme', theme),
  getUpdateState: () => ipcRenderer.invoke('writee:updater-state'),
  checkForUpdates: (opts) => ipcRenderer.invoke('writee:updater-check', opts),
  downloadUpdate: () => ipcRenderer.invoke('writee:updater-download'),
  installUpdate: () => ipcRenderer.invoke('writee:updater-install'),
  openReleasePage: () => ipcRenderer.invoke('writee:updater-open-release'),
  onUpdateState: (listener) => {
    if (typeof listener !== 'function') return () => {}
    const handler = (_event, state) => listener(state)
    ipcRenderer.on('writee:updater-state', handler)
    return () => ipcRenderer.removeListener('writee:updater-state', handler)
  },
})
