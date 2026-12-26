import { compileFunction } from 'node:vm'
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { workerSource } from './ego/worker.mjs'

// Use the same trusted, local command dispatcher as Ego. No page or user
// content is compiled. Each connection has its own references and tabs.
const createDispatch = compileFunction(workerSource + '\nreturn dispatch', [
  'profiles',
  'listTaskSpaces',
  'createTaskSpace',
])
let pool,
  closing = Promise.resolve(),
  serial = 0
export function moliPath() {
  const root = process.env.TELOS_APP_ROOT
  if (root && process.env.TELOS_SERVER_MODE === '1') {
    const bundled = join(root, 'runtime', process.platform + '-' + process.arch, 'moli')
    return existsSync(bundled) ? bundled : undefined
  }
  const dir =
    root && existsSync(join(root, '..', 'moli'))
      ? join(root, '..', 'moli')
      : join(root || process.cwd(), '.moli-runtime')
  const path = join(dir, process.platform === 'win32' ? 'moli.exe' : 'moli')
  return existsSync(path) ? path : undefined
}
export function moliRunning() {
  return !!pool?.alive
}
async function launch(home) {
  const { chromium } = await import('playwright-core')
  const dir = join(home, 'moli-profile')
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const executablePath = moliPath()
  if (!executablePath) throw Error('未找到内置 Moli')
  const context = await chromium.launchPersistentContext(dir, {
    executablePath,
    ignoreDefaultArgs: true,
    timeout: 12000,
    args: [
      'serve',
      '--remote-debugging-pipe',
      '--realtime',
      '--image',
      '--font',
      '--block-private-networks',
      '--screencast-interval-ms',
      '350',
      '--profile-dir',
      dir,
    ],
    handleSIGINT: false,
    handleSIGTERM: false,
    handleSIGHUP: false,
  })
  context.setDefaultTimeout(6000)
  context.setDefaultNavigationTimeout(18000)
  return context
}
// One persistent profile per Telos home. Never launch two writers on the same directory.
function acquire(home) {
  if (!pool) {
    const entry = (pool = { users: 0, alive: true })
    const dead = () => {
      entry.alive = false
      if (pool === entry) pool = undefined
    }
    entry.ready = closing
      .then(() => launch(home))
      .then(
        (ctx) => {
          ctx.once('close', dead)
          return ctx
        },
        (err) => {
          dead()
          throw err
        },
      )
  }
  pool.users++
  return pool
}
async function release(entry) {
  if (--entry.users || pool !== entry) return
  pool = undefined
  closing = entry.ready.then((ctx) => ctx.close()).catch(() => {})
  await closing
}
export async function testMoli(home) {
  const entry = acquire(home)
  try {
    const ctx = await entry.ready
    const p = await ctx.newPage()
    await p.close()
  } finally {
    await release(entry)
  }
}
async function adapt(page, label) {
  const session = await page.context().newCDPSession(page)
  let events = [],
    registry,
    counter = 0
  session.on('Page.screencastFrame', (params) => {
    // A stalled viewer only needs the latest image.
    const old = events.pop()
    if (old) void session.send('Page.screencastFrameAck', { sessionId: old.params.sessionId }).catch(() => {})
    events.push({ method: 'Page.screencastFrame', params })
  })
  page.on('framenavigated', (frame) => {
    if (frame === page.mainFrame()) registry = undefined
  })
  async function snapshot() {
    // Keep references in a private JSHandle, never in page attributes.
    registry ??= await page.evaluateHandle(() => ({ ids: new WeakMap(), nodes: new Map() }))
    const result = await registry.evaluate((r, start) => {
      r.nodes.clear()
      const lines = []
      for (const el of document.querySelectorAll(
        'a[href],button,input,select,textarea,[role],[contenteditable=true],[tabindex]',
      )) {
        if (!el.getClientRects().length || el.type === 'password' || el.autocomplete === 'one-time-code')
          continue
        if (!r.ids.has(el)) r.ids.set(el, ++start)
        const id = r.ids.get(el)
        r.nodes.set(id, el)
        const name =
          el.getAttribute('aria-label') || el.placeholder || el.innerText || el.title || el.name || ''
        lines.push(
          '[ref=' +
            id +
            '] ' +
            (el.getAttribute('role') || el.localName) +
            ' ' +
            JSON.stringify(name.slice(0, 150)),
        )
        if (lines.length >= 300) break
      }
      return { start, lines }
    }, counter)
    counter = result.start
    return result.lines.join('\n')
  }
  async function operate(method, target, ...args) {
    if (!target.startsWith('@')) {
      const loc = target.startsWith('text=')
        ? page.getByText(JSON.parse(target.slice(5)), { exact: true })
        : page.locator('css=' + target.slice('loc=css:'.length))
      return loc[method](...args)
    }
    if (!registry) throw Error('STALE_REF')
    const h = await registry.evaluateHandle((r, id) => r.nodes.get(id), Number(target.slice(1)))
    try {
      const el = h.asElement()
      if (!el) throw Error('STALE_REF')
      return await el[method](...args)
    } finally {
      await h.dispose()
    }
  }
  return {
    label,
    snapshot,
    mouse: page.mouse,
    keyboard: page.keyboard,
    ...Object.fromEntries(
      ['goto', 'url', 'close', 'evaluate', 'waitForLoadState', 'waitForFunction', 'reload', 'waitForEvent'].map(
        (k) => [k, page[k].bind(page)],
      ),
    ),
    ...Object.fromEntries(
      ['click', 'fill', 'selectOption', 'setInputFiles'].map((k) => [k, (...args) => operate(k, ...args)]),
    ),
    cdp: (method, params) => session.send(method, params),
    events: () => events.splice(0),
  }
}
export function connectMoli(home) {
  const entry = acquire(home),
    pages = new Map(),
    id = ++serial
  let name,
    ended,
    next = 0
  function close() {
    return (ended ??= (async () => {
      await Promise.allSettled([...pages.values()].map((p) => p.close()))
      pages.clear()
      await release(entry)
    })())
  }
  const dispatch = createDispatch(
    () => [{ id: '@moli', isDefault: true }],
    () => (ended ? [] : [{ id, name, profileId: '@moli', ownership: 'agent' }]),
    async (taskName) => {
      name = taskName
      const ctx = await entry.ready
      return {
        name,
        spaceId: id,
        finish: close,
        handOff: () => {
          throw Error('MOLI_HANDOFF')
        },
        tabs: () => [...pages.values()].map((p) => ({ label: p.label, url: p.url(), openedBy: 'agent' })),
        page: (key) => pages.get(key),
        async newPage() {
          const p = await ctx.newPage()
          try {
            const key = 'p' + ++next
            const view = await adapt(p, key)
            if (ended) throw Error('PAGE_CLOSED')
            pages.set(key, view)
            p.once('close', () => pages.delete(key))
            p.on('popup', (popup) => void popup.close().catch(() => {}))
            return view
          } catch (e) {
            await p.close().catch(() => {})
            throw e
          }
        },
      }
    },
  )
  let queue = Promise.resolve()
  return {
    get connected() {
      return entry.alive && !ended
    },
    close: () => {
      void close()
    },
    call(input) {
      const request = queue.then(async () => {
        if (ended) throw Error('PAGE_CLOSED')
        let timer
        try {
          return await Promise.race([
            dispatch(input),
            new Promise((_, reject) => {
              timer = setTimeout(() => {
                void close()
                reject(Error('MOLI_TIMEOUT'))
              }, 25000)
            }),
          ])
        } catch (e) {
          if (/^[A-Z_]{3,64}$/.test(e.message)) throw e
          throw Error('Moli 操作失败，请检查网络或刷新页面后重试')
        } finally {
          clearTimeout(timer)
        }
      })
      queue = request.catch(() => {})
      return request
    },
  }
}
