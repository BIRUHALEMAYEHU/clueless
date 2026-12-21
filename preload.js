const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('app', { onMsg: (fn) => ipcRenderer.on('msg', (_e, m) => fn(m)) });
