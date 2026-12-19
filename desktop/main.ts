import {
  app,
  BrowserWindow,
  dialog,
  Menu,
  nativeImage,
  shell,
  type MenuItemConstructorOptions,
  type NativeImage,
} from 'electron'
import { appendFileSync, existsSync, mkdirSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { DaemonController } from './daemon'
import { daemonUrl } from './desktop-helpers'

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
    if (!mainWindow && daemon) {
      createWindow(process.env.TELOS_DESKTOP_DEV === '1', Number(process.env.TELOS_PORT ?? 8787))
      return
    }
    if (!mainWindow) return
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.focus()
  })

  app.whenReady().then(async () => {
    debug('app ready')
    applyMacDockIcon(app.getAppPath())
    installAppMenu()
    const home = process.env.TELOS_HOME?.trim() || join(app.getPath('home'), '.telos')
    const workspace = process.env.TELOS_WORKSPACE?.trim() || join(app.getPath('documents'), 'Telos')
    const envFile = process.env.TELOS_ENV_FILE?.trim() || join(home, '.env')
    await Promise.all([mkdir(home, { recursive: true }), mkdir(workspace, { recursive: true })])

    const port = Number(process.env.TELOS_PORT ?? 8787)
    const dev = process.env.TELOS_DESKTOP_DEV === '1'
    daemon = new DaemonController({
      appRoot: app.getAppPath(),
      home,
      envFile,
      workspace,
      port,
      dev,
      onLog: (line) => process.stdout.write(line),
      onFailure: (error) => showFailure(error),
    })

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

  app.on('window-all-closed', () => {
    // macOS 下关闭主窗口保留后台守护进程与定时任务，点 Dock 可重新拉起窗口，⌘Q 才彻底退出
    if (process.platform !== 'darwin') app.quit()
  })
  app.on('before-quit', (event) => {
    if (quitting) return
    event.preventDefault()
    quitting = true
    void (daemon?.stop() ?? Promise.resolve()).finally(() => app.quit())
  })
}

function resolveIconImage(appRoot: string, candidates: string[]): NativeImage | undefined {
  for (const rel of candidates) {
    const full = join(appRoot, rel)
    if (!existsSync(full)) continue
    const image = nativeImage.createFromPath(full)
    if (!image.isEmpty()) return image
  }
  return undefined
}

function applyMacDockIcon(appRoot: string): void {
  if (process.platform !== 'darwin' || !app.dock) return
  const dockIcon = resolveIconImage(appRoot, [
    join('assets', 'icon-dock.png'),
    join('assets', 'icon.png'),
    join('public', 'mascot.png'),
    join('dist', 'web', 'mascot.png'),
  ])
  if (dockIcon) app.dock.setIcon(dockIcon)
}

function createWindow(dev: boolean, port: number): void {
  const windowIcon = resolveIconImage(
    app.getAppPath(),
    process.platform === 'win32'
      ? [join('assets', 'icon.ico'), join('assets', 'icon.png'), join('dist', 'web', 'mascot.png')]
      : [join('assets', 'icon.png'), join('assets', 'icon-dock.png'), join('dist', 'web', 'mascot.png')],
  )

  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 680,
    minHeight: 560,
    title: 'Telos',
    ...(windowIcon ? { icon: windowIcon } : {}),
    backgroundColor: '#f4f8fc',
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  mainWindow.webContents.on('will-navigate', (event, url) => {
    const allowed = dev ? url.startsWith(process.env.TELOS_RENDERER_URL ?? 'http://127.0.0.1:5173') : url.startsWith(daemonUrl(port))
    if (!allowed) {
      event.preventDefault()
      if (/^https?:\/\//i.test(url)) void shell.openExternal(url)
    }
  })
  mainWindow.on('closed', () => {
    mainWindow = null
  })

  const url = dev ? (process.env.TELOS_RENDERER_URL ?? 'http://127.0.0.1:5173') : daemonUrl(port)
  void mainWindow.loadURL(url)
}

function installAppMenu(): void {
  const template: MenuItemConstructorOptions[] = [
    ...(process.platform === 'darwin'
      ? [
          {
            label: app.name,
            submenu: [
              { role: 'about' as const },
              { type: 'separator' as const },
              { role: 'hide' as const },
              { role: 'hideOthers' as const },
              { role: 'unhide' as const },
              { type: 'separator' as const },
              { role: 'quit' as const },
            ],
          },
        ]
      : []),
    { role: 'editMenu' },
    { role: 'viewMenu' },
    { role: 'windowMenu' },
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

function showFailure(error: Error): void {
  if (failureShown) return
  failureShown = true
  dialog.showErrorBox('Telos 启动失败', error.message)
}
