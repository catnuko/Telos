import { contextBridge, ipcRenderer } from 'electron'

contextBridge.exposeInMainWorld('telosDesktop', {
  installOpencode: () => ipcRenderer.invoke('telos:install-opencode'),
  chooseOpencode: () => ipcRenderer.invoke('telos:choose-opencode'),
})
