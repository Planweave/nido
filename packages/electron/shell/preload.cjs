const { contextBridge, ipcRenderer } = require('electron')
if (process.isMainFrame) {
  contextBridge.exposeInMainWorld('nidoDesktop', {
    postMessage: request => ipcRenderer.invoke('nido:panel', request),
  })
}
