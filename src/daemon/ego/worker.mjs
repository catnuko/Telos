// Runs only inside ego-browser nodejs. The daemon supplies data, never executable code.
export const workerSource = String.raw`
let task,
  profile,
  label = 'p1',
  revision = 0,
  lastRefs = new Map(),
  refsOrigin,
  nextRef = 1
const fail = (message) => {
  throw Error(message)
}
function webURL(url) {
  if (!URL.canParse(url)) fail('INVALID_PAGE_URL')
  const u = new URL(url)
  if (!['https:', 'http:'].includes(u.protocol) || u.username || u.password) fail('INVALID_PAGE_URL')
  return u
}
async function own() {
  const entry = (await listTaskSpaces()).find(
    (s) => s.id === task.spaceId && s.name === task.name && s.profileId === profile,
  )
  if (entry?.ownership === 'agentDelegatedToUser') fail('EGO_TASK_SPACE_USER_IN_CONTROL')
  if (entry?.ownership !== 'agent') fail('EGO_TASK_SPACE_INACTIVE')
}
async function tabs() {
  await own()
  return (await task.tabs()).filter((t) => t.openedBy === 'agent' && /^p\d+$/.test(t.label))
}
async function current() {
  const t = (await tabs()).find((t) => t.label === label)
  if (!t) fail('PAGE_CLOSED')
  webURL(t.url)
  return task.page(label)
}
async function metadata(p) {
  const url = webURL(await p.url())
  const meta = await p.evaluate(() => {
    const el = document.activeElement
    const editable = el && (el.matches('textarea,input:not([type=hidden])') || el.isContentEditable)
    const hint = editable ? [el.type, el.autocomplete, el.placeholder, el.name].join(' ') : ''
    const inputType = /password/i.test(hint)
      ? 'password'
      : /otp|one-time-code|验证码/i.test(hint)
        ? 'otp'
        : ['text', 'email', 'tel', 'number', 'search', 'url'].includes(el?.type)
          ? el.type
          : 'text'
    const focusedInput = editable
      ? {
          tag: el.tagName.toLowerCase(),
          inputType,
          placeholder: (el.placeholder || '').slice(0, 70),
          domain: location.hostname,
        }
      : null
    if (!window.__telosViewCounter) {
      const counter = { n: 0 }
      new MutationObserver(() => counter.n++).observe(document, {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: true,
      })
      for (const event of ['input', 'change', 'scroll', 'load', 'focusin', 'focusout'])
        document.addEventListener(event, () => counter.n++, true)
      window.__telosViewCounter = counter
    }
    return {
      origin: location.origin,
      title: document.title.slice(0, 180),
      viewportWidth: innerWidth,
      viewportHeight: innerHeight,
      focusedInput,
      stamp: [performance.timeOrigin, window.__telosViewCounter.n, scrollX, scrollY, innerWidth, innerHeight].join(
        '/',
      ),
      login: !!Array.from(
        document.querySelectorAll('input[type=password],input[autocomplete=one-time-code]'),
      ).some((e) => e.getClientRects().length),
    }
  })
  if (meta.origin !== url.origin) fail('PAGE_CHANGED')
  return { ...meta, label, url: url.origin + url.pathname, stamp: label + '/' + revision + '/' + meta.stamp }
}
async function snapshot(page, reset = false) {
  const meta = await metadata(page)
  if (refsOrigin !== meta.origin) lastRefs.clear()
  refsOrigin = meta.origin
  if (meta.login) {
    lastRefs.clear()
    return { ...meta, summary: '网页需要登录或验证。请通知用户在实时浏览器接管或在主机上完成验证，等待交还。' }
  }
  const raw = String(await page.snapshot({ scope: 'full_page' }))
  const refs = new Map()
  const content = raw
    .split('\n')
    .filter((line) => !/password|one-time-code|密码|验证码/i.test(line))
    .join('\n')
    .slice(0, 16000)
    .replace(/, url=[^\]]*/g, '')
    .replace(/(\[ref=|^\s*@)(\d+)/gm, (_, prefix, id) => {
      const ref = reset ? undefined : lastRefs.get(id)
      const key = ref || 'e' + nextRef++
      refs.set(id, key)
      return prefix === '[ref=' ? '[@' + key : '@' + key
    })
  lastRefs = refs
  const body = await page.evaluate(() => document.body?.innerText?.slice(0, 9000) || '')
  if (webURL(await page.url()).origin !== meta.origin) {
    lastRefs.clear()
    fail('PAGE_CHANGED')
  }
  return {
    ...meta,
    nextRef,
    summary: '标题：' + meta.title + '\n地址：' + meta.url + '\n' + body + '\n\n' + content,
  }
}
function target(a) {
  if (a.ref) {
    const key = String(a.ref).replace(/^@/, '')
    const id = [...lastRefs].find(([id, ref]) => ref === key)?.[0]
    if (!id) fail('STALE_REF')
    return '@' + id
  }
  if (a.selector) return 'loc=css:' + a.selector
  if (a.text && ['click', 'click_text'].includes(a.action)) return 'text=' + JSON.stringify(a.text)
  fail('TARGET_REQUIRED')
}
async function screenshot(page, format, quality, maxWidth) {
  const clip = await page.evaluate(
    (w) => ({
      x: scrollX,
      y: scrollY,
      width: innerWidth,
      height: innerHeight,
      scale: Math.min(1, w / innerWidth) / devicePixelRatio,
    }),
    maxWidth,
  )
  const params = { format, clip, captureBeyondViewport: false, ...(format === 'jpeg' ? { quality } : {}) }
  const shot = await page.cdp('Page.captureScreenshot', params, { timeout: 850 }).catch(async (err) => {
    if ((err.code || err.error_code) !== 'EGO_CDP_REQUEST_TIMEOUT') throw err
    await own()
    await page.waitForLoadState('load', { timeout: 1800 })
    return page.cdp('Page.captureScreenshot', { ...params, optimizeForSpeed: true }, { timeout: 2500 })
  })
  await own()
  webURL(await page.url())
  return shot.data
}
async function operate(p, a) {
  switch (a.action) {
    case 'click':
    case 'click_text':
    case 'click_selector':
      await p.click(target(a))
      break
    case 'click_xy': {
      const { w, h } = await p.evaluate(() => ({ w: innerWidth, h: innerHeight }))
      if (![a.xRatio, a.yRatio].every((n) => Number.isFinite(n) && n >= 0 && n <= 1)) fail('INVALID_POINT')
      await p.mouse.click(Math.round(w * a.xRatio), Math.round(h * a.yRatio))
      break
    }
    case 'fill':
      await p.fill(target(a), String(a.text ?? ''))
      break
    case 'select':
      await p.selectOption(target(a), String(a.text))
      break
    case 'blur_active':
      await p.evaluate(() => document.activeElement?.blur())
      break
    case 'fill_active':
      if (
        !(await p.evaluate(
          () => document.activeElement?.matches('input,textarea') || document.activeElement?.isContentEditable,
        ))
      )
        fail('NO_FOCUSED_FIELD')
      await p.keyboard.press('ControlOrMeta+a')
      if (!a.text) {
        await p.keyboard.press('Backspace')
        break
      }
      await p.keyboard.insertText(String(a.text))
      break
    case 'type':
      await p.keyboard.insertText(String(a.text ?? ''))
      break
    case 'key':
      if (
        !/^(Enter|Tab|Escape|Backspace|Delete|Home|End|PageUp|PageDown|Arrow(Left|Right|Up|Down)|Space)$/.test(
          a.key,
        )
      )
        fail('INVALID_KEY')
      await p.keyboard.press(a.key)
      break
    case 'scroll':
      await p.mouse.move(100, 100)
      await p.mouse.wheel(0, Math.max(-2400, Math.min(2400, Number(a.deltaY) || 480)))
      break
    case 'wait': {
      const timeout = Math.min(6000, Math.max(200, Number(a.waitMs) || 1500))
      if (a.text) await p.waitForFunction((t) => document.body.innerText.includes(t), a.text, { timeout })
      else await p.waitForLoadState('load', { timeout })
      break
    }
    case 'reload':
      await p.reload()
      break
    case 'forward':
      await p.evaluate(() => history.forward())
      break
    case 'back':
      await p.evaluate(() => history.back())
      break
    case 'upload':
      await p.setInputFiles(target(a), [a.file])
      break
    case 'download': {
      const [download] = await Promise.all([p.waitForEvent('download', { timeout: 15000 }), p.click(target(a))])
      await download.saveAs(a.file)
      break
    }
    default:
      fail('INVALID_COMMAND')
  }
  if (a.submit && ['fill', 'fill_active', 'type'].includes(a.action)) await p.keyboard.press('Enter')
  revision++
}

// Page-scoped stream, bounded by the browser's frame acknowledgements.
// The first request after a pause can fall back to one viewport screenshot.
let cast,
  noStream = false,
  lastStill = 0
async function stopCast() {
  if (!cast) return
  const old = cast
  cast = undefined
  await old.page.cdp('Page.stopScreencast', {}, { timeout: 1200 })
  await old.page.events()
}
async function liveFrame(page, a) {
  if (!noStream) {
    try {
      const url = webURL(await page.url()).href
      if (cast && (cast.label !== label || cast.url !== url || Math.abs(cast.q - a.quality) >= 10))
        await stopCast()
      const first = !cast
      if (!cast) {
        await page.events()
        await page.cdp(
          'Page.startScreencast',
          { format: 'jpeg', quality: a.quality, maxWidth: a.width, maxHeight: a.width },
          { timeout: 1600 },
        )
        cast = { page, label, url, q: a.quality }
      }
      const until = Date.now() + (first ? 240 : 50)
      let data
      do {
        for (const e of await page.events()) {
          if (e.method !== 'Page.screencastFrame') continue
          await page.cdp('Page.screencastFrameAck', { sessionId: e.params.sessionId }, { timeout: 1100 })
          data = e.params.data
        }
        if (data) {
          await own()
          if (webURL(await page.url()).href !== url) fail('PAGE_CHANGED')
          return data
        }
        if (!first && !a.changed) return null
        await new Promise((r) => setTimeout(r, 16))
      } while (Date.now() < until)
      if (!first && !a.changed) return null
    } catch (error) {
      await own()
      webURL(await page.url())
      if (error.message === 'PAGE_CHANGED' || error.message === 'INVALID_PAGE_URL') throw error
      await stopCast().catch(() => {})
      noStream = true
    }
  }
  if (noStream && !a.changed && Date.now() - lastStill < 2500) return null
  lastStill = Date.now()
  return screenshot(page, 'jpeg', a.quality, a.width)
}
async function dispatch(a) {
  if (a.op === 'profiles' && !task) return (await profiles()).map(({ id, name, isDefault }) => ({ id, name, isDefault: !!isDefault }))
  if (a.op === 'resume' && !task) {
    const match = (await listTaskSpaces()).find(
      (s) => s.name === a.name && s.id === a.id && s.profileId === a.profile,
    )
    if (match?.ownership === 'agentDelegatedToUser') fail('EGO_TASK_SPACE_USER_IN_CONTROL')
    if (match?.ownership !== 'agent') fail('EGO_TASK_SPACE_INACTIVE')
    profile = a.profile
    task = await useTaskSpace(match.id)
    label = a.label
    nextRef = a.nextRef
    await own()
    return { id: task.spaceId }
  }
  if (a.op === 'start' && !task) {
    const matches = (await profiles()).filter((p) =>
      a.profile === '@default' ? p.isDefault : a.profile && p.id === a.profile,
    )
    if (matches.length !== 1) fail('PROFILE_UNAVAILABLE')
    profile = matches[0].id
    task = await createTaskSpace(a.name, { profileId: profile })
    await own()
    return { id: task.spaceId, profile }
  }
  if (!task) fail('NO_SPACE')
  await own()
  if (['stopCast', 'handoff', 'finish', 'open', 'switch', 'closeTab'].includes(a.op) || a.reset)
    await stopCast().catch(() => {})
  if (a.op === 'status' || a.op === 'stopCast') return true
  if (a.op === 'finish') return task.finish({ keep: [] })
  if (a.op === 'handoff') {
    await task.handOff()
    return true
  }
  if (a.op === 'tabs') return (await tabs()).map((t) => t.label)
  if (a.op === 'open') {
    webURL(a.url)
    let page
    const mine = await tabs()
    if (a.newTab || !mine.some((t) => t.label === label)) {
      if (mine.length >= 5) fail('TOO_MANY_TABS')
      page = await task.newPage()
      label = page.label
    } else page = task.page(label)
    lastRefs.clear()
    await page.goto(a.url, { timeout: 18000 })
    return a.remote ? metadata(page) : snapshot(page, true)
  }
  if (a.op === 'switch') {
    if (!(await tabs()).some((t) => t.label === a.label)) fail('NOT_OWNED')
    label = a.label
    lastRefs.clear()
  }
  const p = await current()
  if (a.op === 'closeTab') {
    const next = (await tabs()).find((t) => t.label !== label)
    if (!next) fail('LAST_TAB')
    await p.close()
    label = next.label
    return snapshot(await current(), true)
  }
  if (a.op === 'meta') return metadata(p)
  if (a.op === 'frame') return liveFrame(p, a)
  if (a.op === 'png') return screenshot(p, 'png', 0, a.width)
  if (a.op === 'act') {
    if (a.action === 'back' || a.action === 'forward' || a.action === 'reload') lastRefs.clear()
    if (!a.remote) {
      const old = lastRefs
      const refreshed = await snapshot(p)
      if (refreshed.login) return refreshed
      if (a.ref && ![...old.values()].includes(String(a.ref).replace(/^@/, ''))) fail('STALE_REF')
    }
    await operate(p, a)
    return a.remote ? metadata(p) : snapshot(p)
  }
  if (a.op === 'snapshot' || a.op === 'switch') return snapshot(p, !!a.reset || a.op === 'switch')
  fail('INVALID_COMMAND')
}
`
