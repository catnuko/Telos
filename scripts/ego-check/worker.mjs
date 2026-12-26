// This code is passed as source to the installed, official ego-browser runtime.
// It has no general-purpose page, selector, URL or CDP input from the client.
export async function probeDispatch(input) {
  const state = (globalThis.telosProbe ??= { spaces: [] })
  if (input.op === 'finish') {
    for (const task of state.spaces.reverse()) {
      const mine = (await listTaskSpaces()).find((s) => s.id === task.spaceId && s.name === task.name)
      if (mine?.ownership === 'agent') await task.finish({ keep: [] })
    }
    return true
  }
  if (input.op === 'open') {
    const matches = (await profiles()).filter((p) =>
      input.profile === 'default' ? p.isDefault : p.id === input.profile,
    )
    if (matches.length !== 1) throw Error('PROFILE_UNAVAILABLE')
    const profileId = matches[0].id
    for (const role of ['fixture', 'task']) {
      const task = await createTaskSpace('Telos-check-' + role + '-' + input.suffix, { profileId })
      state.spaces.push(task)
      const entry = (await listTaskSpaces()).find((s) => s.id === task.spaceId && s.name === task.name)
      if (entry?.ownership !== 'agent' || entry.profileId !== profileId) throw Error('PROFILE_MISMATCH')
      const page = task.page('p1')
      await page.goto(input.site + '/' + role)
      if (role === 'task') {
        state.page = page
        state.task = task
        state.site = input.site
        await page.waitForSelector('#shared', { timeout: 3000 })
      }
    }
    return { shared: true, separate: state.spaces[0].spaceId !== state.task.spaceId }
  }
  const { page, task } = state
  const entry = (await listTaskSpaces()).find((s) => s.id === task.spaceId && s.name === task.name)
  if (entry?.ownership !== 'agent') throw Error('NOT_AGENT')
  const owned = (await task.tabs()).find((t) => t.label === 'p1' && t.openedBy === 'agent')
  if (!owned || owned.url !== state.site + '/task') throw Error('NOT_OWNED')
  switch (input.op) {
    case 'snapshot': {
      const snapshot = String(await page.snapshot())
      return { refs: /(?:@|\[ref=)\d+/.test(snapshot), ready: snapshot.includes('Telos') }
    }
    case 'frame': {
      await page.waitForLoadState('load')
      const clip = await page.evaluate(() => ({
        x: scrollX,
        y: scrollY,
        width: innerWidth,
        height: innerHeight,
        scale: 1 / devicePixelRatio,
      }))
      const shot = await page
        .cdp(
          'Page.captureScreenshot',
          { format: 'jpeg', quality: 65, clip, captureBeyondViewport: false },
          { timeout: 1400 },
        )
        .catch(async () => {
          await page.waitForLoadState('load')
          return page.cdp(
            'Page.captureScreenshot',
            { format: 'jpeg', quality: 65, clip, optimizeForSpeed: true },
            { timeout: 2200 },
          )
        })
      return shot.data
    }
    case 'click': {
      const { w, h } = await page.evaluate(() => ({ w: innerWidth, h: innerHeight }))
      await page.mouse.click(w * input.xRatio, h * input.yRatio)
      break
    }
    case 'type':
      await page.keyboard.insertText('远程输入测试')
      break
    case 'key':
      await page.keyboard.press('Enter')
      break
    case 'scroll':
      await page.mouse.move(100, 100)
      await page.mouse.wheel(0, 360)
      await page.waitForFunction(() => scrollY > 0, undefined, { timeout: 3000 })
      break
    case 'verify': {
      const ok = await page.evaluate(
        () =>
          document.querySelector('input').value === '远程输入测试' &&
          document.title === 'Telos SPA' &&
          scrollY > 0 &&
          document.querySelector('#shared') !== null,
      )
      if (!ok) throw Error('PAGE_CHANGED')
      const snapshot = String(await page.snapshot({ scope: 'full_page' }))
      return { resumed: true, refs: /(?:@|\[ref=)\d+/.test(snapshot) }
    }
    default:
      throw Error('INVALID_COMMAND')
  }
  return true
}
