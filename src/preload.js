const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('board', {
  getState: () => ipcRenderer.invoke('state:get'),
  getDisplays: () => ipcRenderer.invoke('displays:get'),
  action: (action) => ipcRenderer.invoke('action', action),
  onState: (cb) => ipcRenderer.on('state', (_e, state) => cb(state)),
  getRemote: () => ipcRenderer.invoke('remote:get'),
  onRemote: (cb) => ipcRenderer.on('remote', (_e, status) => cb(status)),
  getMirrorSources: () => ipcRenderer.invoke('mirror:sources'),
  mirrorFailed: (message) => ipcRenderer.invoke('mirror:failed', message),
  onInk: (cb) => ipcRenderer.on('ink', (_e, event) => cb(event)),
  getBrand: () => ipcRenderer.invoke('brand:get'),
  onBrand: (cb) => ipcRenderer.on('brand', (_e, brand) => cb(brand)),
  pickLogo: () => ipcRenderer.invoke('brand:pickLogo'),
  setLogo: (payload) => ipcRenderer.invoke('brand:setLogo', payload),
  getConsole: () => ipcRenderer.invoke('console:get'),
  consoleFullScreen: () => ipcRenderer.invoke('console:fullscreen'),
  consoleHide: () => ipcRenderer.invoke('console:hide'),
  onConsole: (cb) => ipcRenderer.on('console', (_e, s) => cb(s)),
  onIncoming: (cb) => ipcRenderer.on('incoming', (_e, id, kind) => cb(id, kind)),
  onDisplays: (cb) => ipcRenderer.on('displays', (_e, info) => cb(info)),
});
