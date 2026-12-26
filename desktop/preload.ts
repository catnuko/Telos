import { contextBridge, ipcRenderer } from 'electron'

contextBridge.exposeInMainWorld('telosDesktop', {
  platform: process.platform,
  setWindowTheme(pref: 'light' | 'dark' | 'system') {
    ipcRenderer.send('telos:set-theme', pref)
  },
  setBadgeCount(count: number) {
    ipcRenderer.send('telos:set-badge', count)
  },
  onCommand(callback: (cmd: string) => void): () => void {
    const handler = (_ev: unknown, cmd: unknown) => {
      if (typeof cmd === 'string') callback(cmd)
    }
    ipcRenderer.on('telos:command', handler)
    return () => ipcRenderer.removeListener('telos:command', handler)
  },
})
