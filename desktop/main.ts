import { app, BrowserWindow, dialog, ipcMain } from 'electron'
import { appendFileSync, mkdirSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { DaemonController } from './daemon'
import { daemonUrl } from './desktop-helpers'
import { chooseOpencode, installOpencode } from './opencode-installer'

app.setName('Telos')

const LOG_FILE = join(app.getPath('userData'), 'telos-desktop.log')
mkdirSync(dirname(LOG_FILE), { recursive: true })
function debug(message: string): void {
  appendFileSync(LOG_FILE, `${new Date().toISOString()} ${message}\n`)
}

debug('main loaded')
let mainWindow: BrowserWindow | null = null
let daemon: DaemonController | null = null
let quitting = false
let failureShown = false

const hasLock = app.requestSingleInstanceLock()
debug(`single instance lock: ${hasLock}`)
if (!hasLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.focus()
  })

  app.whenReady().then(async () => {
    debug('app ready')
    const userData = app.getPath('userData')
    const home = join(userData, 'data')
    const workspace = join(app.getPath('documents'), 'Telos')
    const envFile = join(userData, '.env')
    const opencodeBin = join(userData, 'bin', process.platform === 'win32' ? 'opencode.exe' : 'opencode')
    await Promise.all([mkdir(home, { recursive: true }), mkdir(workspace, { recursive: true })])

    const port = Number(process.env.TELOS_PORT ?? 8787)
    const dev = process.env.TELOS_DESKTOP_DEV === '1'
    daemon = new DaemonController({
      appRoot: app.getAppPath(),
      home,
      envFile,
      workspace,
      opencodeBin,
      port,
      dev,
      onLog: (line) => process.stdout.write(line),
      onFailure: (error) => showFailure(error),
    })

    ipcMain.handle('telos:install-opencode', async (event) => {
      const result = await installOpencode((message, percent) => {
        event.sender.send('telos:opencode-progress', { message, percent })
      })
      return result
    })
    ipcMain.handle('telos:choose-opencode', async () => chooseOpencode())

    try {
      debug(`starting daemon dev=${dev} port=${port} root=${app.getAppPath()}`)
      await daemon.start()
      debug('daemon ready')
      createWindow(dev, port)
      debug('window created')
    } catch (error) {
      debug(`startup failed: ${error instanceof Error ? error.stack ?? error.message : String(error)}`)
      showFailure(error instanceof Error ? error : new Error(String(error)))
      app.quit()
    }
  })

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0 && daemon) {
      const dev = process.env.TELOS_DESKTOP_DEV === '1'
      createWindow(dev, Number(process.env.TELOS_PORT ?? 8787))
    }
  })

  app.on('window-all-closed', () => app.quit())
  app.on('before-quit', (event) => {
    if (quitting) return
    event.preventDefault()
    quitting = true
    void (daemon?.stop() ?? Promise.resolve()).finally(() => app.quit())
  })
}

function createWindow(dev: boolean, port: number): void {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1080,
    minHeight: 700,
    title: 'Telos',
    backgroundColor: '#0b0e13',
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })

  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  mainWindow.webContents.on('will-navigate', (event, url) => {
    const allowed = dev ? url.startsWith(process.env.TELOS_RENDERER_URL ?? 'http://127.0.0.1:5173') : url.startsWith(daemonUrl(port))
    if (!allowed) event.preventDefault()
  })
  mainWindow.on('closed', () => {
    mainWindow = null
  })

  const url = dev ? (process.env.TELOS_RENDERER_URL ?? 'http://127.0.0.1:5173') : daemonUrl(port)
  void mainWindow.loadURL(url)
}

function showFailure(error: Error): void {
  if (failureShown) return
  failureShown = true
  dialog.showErrorBox('Telos 启动失败', error.message)
}
