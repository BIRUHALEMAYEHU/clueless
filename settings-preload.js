const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('settings', {
  call: (name, arg) => ipcRenderer.invoke('settings', name, arg),
  onState: (fn) => ipcRenderer.on('state', (_e, s) => fn(s)),
});
