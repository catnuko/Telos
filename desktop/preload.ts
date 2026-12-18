import { contextBridge } from 'electron'

contextBridge.exposeInMainWorld('telosDesktop', {
  platform: process.platform,
})
