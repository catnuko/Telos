import { contextBridge, ipcRenderer } from 'electron'

contextBridge.exposeInMainWorld('telosDesktop', {
  installOpencode: () => ipcRenderer.invoke('telos:install-opencode'),
  chooseOpencode: () => ipcRenderer.invoke('telos:choose-opencode'),
  onOpencodeProgress: (listener: (progress: { message: string; percent?: number }) => void) => {
    const wrapped = (_event: unknown, payload: { message: string; percent?: number }) => listener(payload)
    ipcRenderer.on('telos:opencode-progress', wrapped)
    return () => ipcRenderer.removeListener('telos:opencode-progress', wrapped)
  },
})
