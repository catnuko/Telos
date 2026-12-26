import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  nativeTheme,
  screen,
  shell,
  type MenuItemConstructorOptions,
  type NativeImage,
} from 'electron'
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { DaemonController } from './daemon'
import { daemonUrl } from './desktop-helpers'

app.setName('Telos')

const LOG_FILE = join(app.getPath('userData'), 'telos-desktop.log')
const BOUNDS_FILE = join(app.getPath('userData'), 'window-bounds.json')
mkdirSync(dirname(LOG_FILE), { recursive: true })
function debug(message: string): void {
  appendFileSync(LOG_FILE, `${new Date().toISOString()} ${message}\n`)
}

interface SavedWindowBounds {
  x?: number
  y?: number
  width: number
  height: number
  maximized?: boolean
}

function loadSavedBounds(): SavedWindowBounds {
  try {
    if (!existsSync(BOUNDS_FILE)) return { width: 1360, height: 880 }
    const raw = JSON.parse(readFileSync(BOUNDS_FILE, 'utf8')) as Partial<SavedWindowBounds>
    const width = typeof raw.width === 'number' && raw.width >= 720 ? raw.width : 1360
    const height = typeof raw.height === 'number' && raw.height >= 560 ? raw.height : 880
    if (typeof raw.x === 'number' && typeof raw.y === 'number') {
      const visible = screen.getAllDisplays().some((d) => {
        const b = d.workArea
        return (
          raw.x! + width > b.x + 80 &&
          raw.x! < b.x + b.width - 80 &&
          raw.y! + height > b.y + 60 &&
          raw.y! < b.y + b.height - 60
        )
      })
      if (visible) return { x: raw.x, y: raw.y, width, height, maximized: Boolean(raw.maximized) }
    }
    return { width, height, maximized: Boolean(raw.maximized) }
  } catch {
    return { width: 1360, height: 880 }
  }
}

function saveWindowBounds(win: BrowserWindow): void {
  try {
    const maximized = win.isMaximized()
    const bounds = maximized ? win.getNormalBounds() : win.getBounds()
    writeFileSync(
      BOUNDS_FILE,
      JSON.stringify({
        x: bounds.x,
        y: bounds.y,
        width: bounds.width,
        height: bounds.height,
        maximized,
      }),
    )
  } catch {
    // ignore disk persistence failures
  }
}

function windowBgColor(): string {
  return nativeTheme.shouldUseDarkColors ? '#0c1118' : '#f2f5fa'
}

function dispatchRendererCommand(cmd: string): void {
  if (!mainWindow || mainWindow.isDestroyed()) return
  mainWindow.webContents.send('telos:command', cmd)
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

  ipcMain.on('telos:set-theme', (_ev, pref: unknown) => {
    if (pref === 'light' || pref === 'dark' || pref === 'system') {
      nativeTheme.themeSource = pref
    }
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.setBackgroundColor(windowBgColor())
    }
  })

  ipcMain.on('telos:set-badge', (_ev, count: unknown) => {
    const n = typeof count === 'number' && Number.isFinite(count) && count > 0 ? Math.floor(count) : 0
    if (process.platform === 'darwin' && app.dock) {
      app.dock.setBadge(n > 0 ? String(n) : '')
    } else {
      app.setBadgeCount(n)
    }
  })

  nativeTheme.on('updated', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.setBackgroundColor(windowBgColor())
    }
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

  const saved = loadSavedBounds()
  const isMac = process.platform === 'darwin'

  mainWindow = new BrowserWindow({
    width: saved.width,
    height: saved.height,
    ...(saved.x !== undefined && saved.y !== undefined ? { x: saved.x, y: saved.y } : {}),
    minWidth: 720,
    minHeight: 560,
    title: 'Telos',
    ...(windowIcon ? { icon: windowIcon } : {}),
    ...(isMac
      ? {
          titleBarStyle: 'hiddenInset' as const,
          trafficLightPosition: { x: 18, y: 16 },
        }
      : {}),
    backgroundColor: windowBgColor(),
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })

  if (saved.maximized) {
    mainWindow.maximize()
  }

  let boundsTimer: ReturnType<typeof setTimeout> | null = null
  const scheduleBoundsSave = () => {
    if (boundsTimer) clearTimeout(boundsTimer)
    boundsTimer = setTimeout(() => {
      if (mainWindow && !mainWindow.isDestroyed()) saveWindowBounds(mainWindow)
    }, 250)
  }
  mainWindow.on('resize', scheduleBoundsSave)
  mainWindow.on('move', scheduleBoundsSave)
  mainWindow.on('close', () => {
    if (mainWindow && !mainWindow.isDestroyed()) saveWindowBounds(mainWindow)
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
              {
                label: '设置…',
                accelerator: 'CmdOrCtrl+,',
                click: () => dispatchRendererCommand('tab:settings'),
              },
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
    {
      label: '对话',
      submenu: [
        {
          label: '新建旁聊',
          accelerator: 'CmdOrCtrl+N',
          click: () => dispatchRendererCommand('new-side-chat'),
        },
        {
          label: '回到主聊',
          accelerator: 'CmdOrCtrl+Shift+M',
          click: () => dispatchRendererCommand('go-main-chat'),
        },
      ],
    },
    { role: 'editMenu' },
    {
      label: '视图',
      submenu: [
        {
          label: '切换侧边栏',
          accelerator: 'CmdOrCtrl+B',
          click: () => dispatchRendererCommand('toggle-sidebar'),
        },
        { type: 'separator' },
        {
          label: '主聊',
          accelerator: 'CmdOrCtrl+1',
          click: () => dispatchRendererCommand('tab:chat'),
        },
        {
          label: '事务',
          accelerator: 'CmdOrCtrl+2',
          click: () => dispatchRendererCommand('tab:goals'),
        },
        {
          label: '空间',
          accelerator: 'CmdOrCtrl+3',
          click: () => dispatchRendererCommand('tab:spaces'),
        },
        {
          label: '设置',
          accelerator: 'CmdOrCtrl+4',
          click: () => dispatchRendererCommand('tab:settings'),
        },
        { type: 'separator' },
        { role: 'reload' },
        { role: 'forceReload' },
        { role: 'toggleDevTools' },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    { role: 'windowMenu' },
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

function showFailure(error: Error): void {
  if (failureShown) return
  failureShown = true
  dialog.showErrorBox('Telos 启动失败', error.message)
}
