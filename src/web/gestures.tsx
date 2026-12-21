import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { useStore, type AssistantMenuTab } from './store'

/** Apple UIKit UINavigationController / UISheetPresentationController spring curve */
export const IOS_SPRING = 'cubic-bezier(0.32, 0.72, 0, 1)'

const ASSISTANT_TABS: AssistantMenuTab[] = ['tasks', 'guard', 'browser', 'schedules', 'identity']

declare global {
  interface Window {
    webkit?: {
      messageHandlers?: {
        telosHaptic?: {
          postMessage: (style: string) => void
        }
        telosNav?: {
          postMessage: (payload: Record<string, string>) => void
        }
      }
    }
  }
}

export function triggerHaptic(style: 'light' | 'medium' | 'selection' = 'light'): void {
  try {
    const handler = window.webkit?.messageHandlers?.telosHaptic
    if (handler) {
      handler.postMessage(style)
      return
    }
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(style === 'medium' ? 12 : 6)
    }
  } catch {
    // ignore unsupported environments
  }
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v))
}

function isMobileViewport(): boolean {
  return typeof window !== 'undefined' && window.innerWidth <= 860
}

function hasOpenOverlayMask(): boolean {
  return Boolean(document.querySelector('.od-sheet-mask, .assistant-sheet-mask, .live-ws-mask, .pop-scrim'))
}

/**
 * 判断非边缘水平拖拽是否应让位于内部原生控件（输入框、横向滚动条、代码块、范围滑块等）。
 * 注意：屏幕左边缘 0..32px 始终优先响应 iOS 侧滑返回 / 抽屉手势。
 */
export function shouldIgnoreHorizontalPan(target: EventTarget | null, startX: number, dx: number): boolean {
  if (!(target instanceof Element)) return false
  if (target.closest('[data-no-swipe="true"], input[type="range"]')) return true
  if (startX <= 32) return false

  if (window.getSelection?.()?.toString()) return true
  if (target.closest('input, textarea, select, [contenteditable="true"], .live-canvas.is-interactive')) {
    return true
  }

  let el: Element | null = target
  while (el && el !== document.body) {
    if (el instanceof HTMLElement) {
      const style = window.getComputedStyle(el)
      const ox = style.overflowX
      if ((ox === 'auto' || ox === 'scroll') && el.scrollWidth > el.clientWidth + 4) {
        if (dx > 0 && el.scrollLeft > 1) return true
        if (dx < 0 && el.scrollLeft + el.clientWidth < el.scrollWidth - 1) return true
      }
    }
    el = el.parentElement
  }
  return false
}

interface PushLayerSnapshot {
  key: string
  depth: number
  baseKey: string
  node: ReactNode
}

/**
 * iOS 原生双层视差导航栈（对齐 UINavigationController interactivePopGestureRecognizer + iOS 18 全屏右滑返回）：
 * 1. 进入二级页时：顶层从右侧 100% 推入，底层保留挂载（滚动条位置不丢失）并产生 -28% 视差左移与暗化遮罩。
 * 2. 手势返回：支持从左边缘 (0..36px) 或页面内容区向右滑动 1:1 跟手拖拽，实时联动底层视差与阴影衰减；
 *    松手按位移 (>32% 屏宽) 或速度 (>0.45 px/ms) 判定提交返回或弹簧回弹。
 * 3. 同步保留退场快照（零卸载闪烁）：退场期间复用同一组件实例，保留滚动高度与表单状态直至完全滑出屏幕。
 * 4. 静止态自动清空顶层/底层 inline transform，确保内部 `position: fixed` 底弹层始终覆盖完整视口。
 */
export function IosPushStack({
  activeKey,
  depth,
  baseKey,
  base,
  detail,
  onPop,
}: {
  activeKey: string | null
  depth: number
  baseKey: string
  base: ReactNode
  detail: ReactNode
  onPop: () => void
}) {
  const containerRef = useRef<HTMLDivElement>(null)
  const baseRef = useRef<HTMLDivElement>(null)
  const dimRef = useRef<HTMLDivElement>(null)
  const topRef = useRef<HTMLDivElement>(null)
  const edgeZoneRef = useRef<HTMLDivElement>(null)

  const [, setExitTick] = useState(0)
  const retainedSnapRef = useRef<PushLayerSnapshot | null>(null)
  const prevActiveKeyRef = useRef<string | null>(null)
  const prevDepthRef = useRef<number>(0)
  const swipeCommitDxRef = useRef<number | null>(null)
  const animTimerRef = useRef<number | undefined>(undefined)

  const currentSnap: PushLayerSnapshot | null = activeKey
    ? { key: activeKey, depth, baseKey, node: detail }
    : null

  if (currentSnap) {
    retainedSnapRef.current = currentSnap
  } else if (retainedSnapRef.current) {
    // 若直接通过底部 Tab 栏切去了另一个不同的根空间，或处于桌面宽屏，立即释放旧二级页快照
    if (!isMobileViewport() || retainedSnapRef.current.baseKey !== baseKey) {
      retainedSnapRef.current = null
    }
  }

  const isExiting = !currentSnap && Boolean(retainedSnapRef.current)
  const shownDetail = currentSnap ?? retainedSnapRef.current

  useLayoutEffect(() => {
    const prevKey = prevActiveKeyRef.current
    const prevDepth = prevDepthRef.current
    prevActiveKeyRef.current = activeKey
    prevDepthRef.current = depth

    window.clearTimeout(animTimerRef.current)
    const topEl = topRef.current
    const baseEl = baseRef.current
    const dimEl = dimRef.current

    const resetRestStyles = () => {
      if (topRef.current) {
        topRef.current.style.transition = ''
        topRef.current.style.transform = ''
        topRef.current.style.opacity = ''
        topRef.current.style.boxShadow = ''
        topRef.current.style.willChange = ''
      }
      if (baseRef.current) {
        baseRef.current.style.transition = ''
        baseRef.current.style.transform = ''
        baseRef.current.style.willChange = ''
      }
      if (dimRef.current) {
        dimRef.current.style.transition = ''
        dimRef.current.style.opacity = '0'
      }
    }

    // 1. 推入新二级页（0 -> 1 或 1 -> 2，或同级切换）
    if (activeKey && (prevKey === null || depth > prevDepth || (activeKey !== prevKey && depth === prevDepth))) {
      swipeCommitDxRef.current = null
      if (!topEl || !baseEl || !dimEl) return

      const mobile = isMobileViewport()
      topEl.style.transition = 'none'
      baseEl.style.transition = 'none'
      dimEl.style.transition = 'none'
      topEl.style.willChange = 'transform'
      baseEl.style.willChange = 'transform'

      if (mobile) {
        topEl.style.transform = 'translate3d(100%, 0, 0)'
        topEl.style.boxShadow = '-14px 0 34px rgba(0, 0, 0, 0.16)'
        baseEl.style.transform = 'translate3d(0%, 0, 0)'
        dimEl.style.opacity = '0'
        void topEl.offsetWidth

        const dur = 300
        topEl.style.transition = `transform ${dur}ms ${IOS_SPRING}, box-shadow ${dur}ms ease`
        baseEl.style.transition = `transform ${dur}ms ${IOS_SPRING}`
        dimEl.style.transition = `opacity ${dur}ms ease`
        topEl.style.transform = 'translate3d(0px, 0, 0)'
        baseEl.style.transform = 'translate3d(-28%, 0, 0)'
        dimEl.style.opacity = '0.14'

        animTimerRef.current = window.setTimeout(resetRestStyles, dur + 24)
      } else {
        topEl.style.transform = 'translate3d(16px, 0, 0)'
        topEl.style.opacity = '0'
        void topEl.offsetWidth
        topEl.style.transition = `transform 170ms ${IOS_SPRING}, opacity 150ms ease`
        topEl.style.transform = 'translate3d(0px, 0, 0)'
        topEl.style.opacity = '1'
        animTimerRef.current = window.setTimeout(resetRestStyles, 190)
      }
      return
    }

    // 2. 二级页返回根页（1 -> 0）：复用同一 DOM 实例平滑向右滑出至 100%
    if (!activeKey && prevKey !== null) {
      if (!retainedSnapRef.current || !topEl || !baseEl || !dimEl) {
        retainedSnapRef.current = null
        swipeCommitDxRef.current = null
        resetRestStyles()
        return
      }

      const width = containerRef.current?.offsetWidth || window.innerWidth || 390
      const startDx = swipeCommitDxRef.current ?? 0
      swipeCommitDxRef.current = null
      const progress = clamp(startDx / Math.max(1, width), 0, 1)
      const startParallax = -28 * (1 - progress)
      const startDim = 0.14 * (1 - progress)
      const dur = Math.round(clamp((1 - progress) * 265, 130, 265))

      topEl.style.transition = 'none'
      baseEl.style.transition = 'none'
      dimEl.style.transition = 'none'
      topEl.style.willChange = 'transform'
      baseEl.style.willChange = 'transform'
      topEl.style.transform = `translate3d(${startDx}px, 0, 0)`
      topEl.style.boxShadow = `-12px 0 30px rgba(0, 0, 0, ${(0.16 * (1 - progress)).toFixed(3)})`
      baseEl.style.transform = `translate3d(${startParallax.toFixed(2)}%, 0, 0)`
      dimEl.style.opacity = startDim.toFixed(3)

      void topEl.offsetWidth

      topEl.style.transition = `transform ${dur}ms ${IOS_SPRING}, box-shadow ${dur}ms ease`
      baseEl.style.transition = `transform ${dur}ms ${IOS_SPRING}`
      dimEl.style.transition = `opacity ${dur}ms ease`
      topEl.style.transform = 'translate3d(100%, 0, 0)'
      topEl.style.boxShadow = '-12px 0 30px rgba(0, 0, 0, 0)'
      baseEl.style.transform = 'translate3d(0%, 0, 0)'
      dimEl.style.opacity = '0'

      animTimerRef.current = window.setTimeout(() => {
        retainedSnapRef.current = null
        resetRestStyles()
        setExitTick((n) => n + 1)
      }, dur + 20)
      return
    }

    // 3. 嵌套二级页退回一级子页（2 -> 1）
    if (activeKey && depth < prevDepth) {
      swipeCommitDxRef.current = null
      resetRestStyles()
    }
  }, [activeKey, depth, baseKey])

  // 左边缘 20px 防浏览器历史后退拦截带（Safari / WKWebView 专用）
  useEffect(() => {
    const zone = edgeZoneRef.current
    if (!zone || !activeKey || isExiting) return

    let startX = 0
    let startY = 0
    let moved = false

    const onZoneTouchStart = (e: TouchEvent) => {
      if (!isMobileViewport() || e.touches.length !== 1 || hasOpenOverlayMask()) return
      const t = e.touches[0]!
      startX = t.clientX
      startY = t.clientY
      moved = false
      e.preventDefault()
    }

    const onZoneTouchMove = (e: TouchEvent) => {
      if (e.touches.length !== 1) return
      const t = e.touches[0]!
      if (Math.hypot(t.clientX - startX, t.clientY - startY) > 6) {
        moved = true
      }
    }

    const onZoneTouchEnd = (e: TouchEvent) => {
      if (!moved && e.changedTouches.length === 1) {
        const t = e.changedTouches[0]!
        zone.style.pointerEvents = 'none'
        const hit = document.elementFromPoint(t.clientX, t.clientY)
        zone.style.pointerEvents = ''
        if (hit instanceof HTMLElement) {
          const clickable = hit.closest('button, a, input, select, textarea, label, [role="button"]')
          if (clickable instanceof HTMLElement) clickable.click()
        }
      }
    }

    zone.addEventListener('touchstart', onZoneTouchStart, { passive: false })
    zone.addEventListener('touchmove', onZoneTouchMove, { passive: true })
    zone.addEventListener('touchend', onZoneTouchEnd, { passive: true })
    return () => {
      zone.removeEventListener('touchstart', onZoneTouchStart)
      zone.removeEventListener('touchmove', onZoneTouchMove)
      zone.removeEventListener('touchend', onZoneTouchEnd)
    }
  }, [activeKey, isExiting])

  // 1:1 交互式侧滑返回手势（左边缘 + 全屏内容区右滑）
  const onPopRef = useRef(onPop)
  onPopRef.current = onPop

  useEffect(() => {
    const container = containerRef.current
    if (!container || !activeKey || isExiting) return

    let tracking = false
    let locked: 'none' | 'x' | 'y' = 'none'
    let startX = 0
    let startY = 0
    let lastX = 0
    let lastTime = 0
    let vx = 0
    let currentDx = 0
    let crossedHaptic = false
    let rawTarget: EventTarget | null = null

    const onTouchStart = (e: TouchEvent) => {
      if (!isMobileViewport() || e.touches.length !== 1 || hasOpenOverlayMask()) return
      const topEl = topRef.current
      if (!topEl || !topEl.contains(e.target as Node)) return

      const t = e.touches[0]!
      tracking = true
      locked = 'none'
      startX = t.clientX
      startY = t.clientY
      lastX = t.clientX
      lastTime = performance.now()
      vx = 0
      currentDx = 0
      crossedHaptic = false
      rawTarget = e.target
    }

    const onTouchMove = (e: TouchEvent) => {
      if (!tracking || e.touches.length !== 1) return
      const t = e.touches[0]!
      const dx = t.clientX - startX
      const dy = t.clientY - startY

      if (locked === 'none') {
        if (Math.hypot(dx, dy) < 8) return
        const ratio = startX <= 36 ? 1.05 : 1.32
        if (dx > 0 && Math.abs(dx) > Math.abs(dy) * ratio && !shouldIgnoreHorizontalPan(rawTarget, startX, dx)) {
          locked = 'x'
          window.clearTimeout(animTimerRef.current)
          const active = document.activeElement
          if (active instanceof HTMLElement && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA')) {
            active.blur()
          }
          if (topRef.current && baseRef.current && dimRef.current) {
            topRef.current.style.transition = 'none'
            baseRef.current.style.transition = 'none'
            dimRef.current.style.transition = 'none'
            topRef.current.style.willChange = 'transform'
            baseRef.current.style.willChange = 'transform'
          }
        } else {
          locked = 'y'
          tracking = false
          return
        }
      }

      if (locked !== 'x') return
      if (e.cancelable) e.preventDefault()

      const now = performance.now()
      const dt = now - lastTime
      if (dt > 0) {
        const instVx = (t.clientX - lastX) / dt
        vx = vx * 0.35 + instVx * 0.65
        lastX = t.clientX
        lastTime = now
      }

      const width = container.offsetWidth || window.innerWidth || 390
      currentDx = clamp(dx, 0, width)
      const progress = clamp(currentDx / width, 0, 1)

      if (!crossedHaptic && progress >= 0.33) {
        crossedHaptic = true
        triggerHaptic('selection')
      } else if (crossedHaptic && progress < 0.27) {
        crossedHaptic = false
      }

      if (topRef.current) {
        topRef.current.style.transform = `translate3d(${currentDx}px, 0, 0)`
        topRef.current.style.boxShadow = `-12px 0 30px rgba(0, 0, 0, ${(0.16 * (1 - progress)).toFixed(3)})`
      }
      if (baseRef.current) {
        baseRef.current.style.transform = `translate3d(${(-28 * (1 - progress)).toFixed(2)}%, 0, 0)`
      }
      if (dimRef.current) {
        dimRef.current.style.opacity = (0.14 * (1 - progress)).toFixed(3)
      }
    }

    const finishGesture = (cancelled: boolean) => {
      if (!tracking) return
      const wasLockedX = locked === 'x'
      tracking = false
      locked = 'none'
      if (!wasLockedX) return

      const width = container.offsetWidth || window.innerWidth || 390
      const progress = clamp(currentDx / width, 0, 1)
      const shouldCommit = !cancelled && (progress > 0.32 || vx > 0.45) && vx > -0.15

      if (shouldCommit && currentDx > 6) {
        triggerHaptic('light')
        swipeCommitDxRef.current = currentDx
        onPopRef.current()
        return
      }

      const topEl = topRef.current
      const baseEl = baseRef.current
      const dimEl = dimRef.current
      if (!topEl || !baseEl || !dimEl) return

      const dur = 230
      topEl.style.transition = `transform ${dur}ms ${IOS_SPRING}, box-shadow ${dur}ms ease`
      baseEl.style.transition = `transform ${dur}ms ${IOS_SPRING}`
      dimEl.style.transition = `opacity ${dur}ms ease`
      topEl.style.transform = 'translate3d(0px, 0, 0)'
      topEl.style.boxShadow = '-12px 0 30px rgba(0, 0, 0, 0.16)'
      baseEl.style.transform = 'translate3d(-28%, 0, 0)'
      dimEl.style.opacity = '0.14'

      animTimerRef.current = window.setTimeout(() => {
        if (topRef.current) {
          topRef.current.style.transition = ''
          topRef.current.style.transform = ''
          topRef.current.style.boxShadow = ''
          topRef.current.style.willChange = ''
        }
        if (baseRef.current) {
          baseRef.current.style.transition = ''
          baseRef.current.style.transform = ''
          baseRef.current.style.willChange = ''
        }
        if (dimRef.current) {
          dimRef.current.style.transition = ''
          dimRef.current.style.opacity = '0'
        }
      }, dur + 20)
    }

    const onTouchEnd = () => finishGesture(false)
    const onTouchCancel = () => finishGesture(true)

    container.addEventListener('touchstart', onTouchStart, { passive: true })
    container.addEventListener('touchmove', onTouchMove, { passive: false })
    container.addEventListener('touchend', onTouchEnd, { passive: true })
    container.addEventListener('touchcancel', onTouchCancel, { passive: true })
    return () => {
      container.removeEventListener('touchstart', onTouchStart)
      container.removeEventListener('touchmove', onTouchMove)
      container.removeEventListener('touchend', onTouchEnd)
      container.removeEventListener('touchcancel', onTouchCancel)
    }
  }, [activeKey, isExiting])

  return (
    <div ref={containerRef} className={`ios-push-stack${shownDetail ? ' has-subpage' : ''}`}>
      <div
        ref={baseRef}
        className="ios-stack-base"
        aria-hidden={Boolean(currentSnap) || undefined}
      >
        {base}
      </div>
      <div ref={dimRef} className="ios-stack-dim" aria-hidden="true" />
      {shownDetail && (
        <div
          key={shownDetail.key}
          ref={topRef}
          className={`ios-stack-top${isExiting ? ' is-exiting' : ''}`}
        >
          {!isExiting && <div ref={edgeZoneRef} className="ios-edge-back-zone" aria-hidden="true" />}
          {shownDetail.node}
        </div>
      )}
    </div>
  )
}

/**
 * 根页面左侧「对话抽屉」1:1 跟手呼出与左滑收起手势（对齐 iOS 侧栏抽屉交互）：
 * - 在根页面（无二级页）从屏幕左边缘向右滑（对话页支持左半屏向右滑）：实时跟手拉出 Sidebar + 背景渐暗 + 主舞台视差右移。
 * - 当抽屉打开时，在任意位置向左滑：实时跟手推回抽屉。
 */
export function useInteractiveDrawer(hasSubpage: boolean) {
  const [draggingDrawer, setDraggingDrawer] = useState(false)
  const edgeDrawerZoneRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const zone = edgeDrawerZoneRef.current
    if (!zone || hasSubpage) return

    let startX = 0
    let startY = 0
    let moved = false

    const onStart = (e: TouchEvent) => {
      if (!isMobileViewport() || e.touches.length !== 1 || hasOpenOverlayMask()) return
      if (useStore.getState().mobileDrawer !== 'none') return
      const t = e.touches[0]!
      startX = t.clientX
      startY = t.clientY
      moved = false
      e.preventDefault()
    }

    const onMove = (e: TouchEvent) => {
      if (e.touches.length !== 1) return
      const t = e.touches[0]!
      if (Math.hypot(t.clientX - startX, t.clientY - startY) > 6) moved = true
    }

    const onEnd = (e: TouchEvent) => {
      if (!moved && e.changedTouches.length === 1) {
        const t = e.changedTouches[0]!
        zone.style.pointerEvents = 'none'
        const hit = document.elementFromPoint(t.clientX, t.clientY)
        zone.style.pointerEvents = ''
        if (hit instanceof HTMLElement) {
          hit.closest<HTMLElement>('button, a, input, select, textarea, label, [role="button"]')?.click()
        }
      }
    }

    zone.addEventListener('touchstart', onStart, { passive: false })
    zone.addEventListener('touchmove', onMove, { passive: true })
    zone.addEventListener('touchend', onEnd, { passive: true })
    return () => {
      zone.removeEventListener('touchstart', onStart)
      zone.removeEventListener('touchmove', onMove)
      zone.removeEventListener('touchend', onEnd)
    }
  }, [hasSubpage])

  useEffect(() => {
    if (hasSubpage) return

    let mode: 'idle' | 'opening' | 'closing' | 'aborted' = 'idle'
    let startX = 0
    let startY = 0
    let lastX = 0
    let lastTime = 0
    let vx = 0
    let currentDx = 0
    let rawTarget: EventTarget | null = null

    const getElements = () => ({
      sidebar: document.querySelector('.sidebar.drawer-panel') as HTMLElement | null,
      stage: document.querySelector('.stage-column') as HTMLElement | null,
      backdrop: document.querySelector('.drawer-backdrop') as HTMLElement | null,
    })

    const clearInline = () => {
      const { sidebar, stage, backdrop } = getElements()
      if (sidebar) {
        sidebar.style.transition = ''
        sidebar.style.transform = ''
        sidebar.style.willChange = ''
      }
      if (stage) {
        stage.style.transition = ''
        stage.style.transform = ''
      }
      if (backdrop) {
        backdrop.style.transition = ''
        backdrop.style.opacity = ''
      }
    }

    const onTouchStart = (e: TouchEvent) => {
      if (!isMobileViewport() || e.touches.length !== 1 || hasOpenOverlayMask()) return
      const st = useStore.getState()
      const t = e.touches[0]!
      startX = t.clientX
      startY = t.clientY
      lastX = t.clientX
      lastTime = performance.now()
      vx = 0
      currentDx = 0
      rawTarget = e.target

      if (st.mobileDrawer === 'sidebar') {
        mode = 'closing'
      } else {
        const maxStart = st.activeSpace === 'chat' ? Math.min(148, window.innerWidth * 0.38) : 42
        mode = startX <= maxStart ? 'opening' : 'idle'
      }
    }

    const onTouchMove = (e: TouchEvent) => {
      if ((mode !== 'opening' && mode !== 'closing') || e.touches.length !== 1) return
      const t = e.touches[0]!
      const dx = t.clientX - startX
      const dy = t.clientY - startY

      const { sidebar, stage, backdrop } = getElements()
      if (!sidebar || !stage) return
      const drawerW = sidebar.offsetWidth || Math.min(window.innerWidth * 0.86, 336)

      if (currentDx === 0) {
        if (Math.hypot(dx, dy) < 8) return
        const validDir = mode === 'opening' ? dx > 0 : dx < 0
        if (!validDir || Math.abs(dx) <= Math.abs(dy) * 1.25 || shouldIgnoreHorizontalPan(rawTarget, startX, dx)) {
          mode = 'aborted'
          return
        }
        if (mode === 'opening') {
          setDraggingDrawer(true)
          const active = document.activeElement
          if (active instanceof HTMLElement && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA')) {
            active.blur()
          }
        }
        sidebar.style.transition = 'none'
        sidebar.style.willChange = 'transform'
        stage.style.transition = 'none'
      }

      if (e.cancelable) e.preventDefault()

      const now = performance.now()
      const dt = now - lastTime
      if (dt > 0) {
        vx = vx * 0.35 + ((t.clientX - lastX) / dt) * 0.65
        lastX = t.clientX
        lastTime = now
      }

      currentDx = dx
      const latestBackdrop = backdrop ?? (document.querySelector('.drawer-backdrop') as HTMLElement | null)
      if (mode === 'opening') {
        const clamped = dx <= drawerW ? Math.max(0, dx) : drawerW + (dx - drawerW) * 0.12
        const progress = clamp(clamped / drawerW, 0, 1)
        sidebar.style.transform = `translate3d(${clamped - drawerW}px, 0, 0)`
        stage.style.transform = `translate3d(${(progress * 44).toFixed(1)}px, 0, 0)`
        if (latestBackdrop) {
          latestBackdrop.style.transition = 'none'
          latestBackdrop.style.opacity = progress.toFixed(3)
        }
      } else {
        const clamped = clamp(dx, -drawerW, 0)
        const progress = 1 + clamped / drawerW
        sidebar.style.transform = `translate3d(${clamped}px, 0, 0)`
        stage.style.transform = `translate3d(${(progress * 44).toFixed(1)}px, 0, 0)`
        if (latestBackdrop) {
          latestBackdrop.style.transition = 'none'
          latestBackdrop.style.opacity = progress.toFixed(3)
        }
      }
    }

    const finish = (cancelled: boolean) => {
      if ((mode !== 'opening' && mode !== 'closing') || currentDx === 0) {
        mode = 'idle'
        return
      }
      const prevMode = mode
      mode = 'idle'

      const { sidebar, stage, backdrop } = getElements()
      if (!sidebar || !stage) {
        setDraggingDrawer(false)
        return
      }
      const drawerW = sidebar.offsetWidth || Math.min(window.innerWidth * 0.86, 336)
      const dur = 230

      sidebar.style.transition = `transform ${dur}ms ${IOS_SPRING}`
      stage.style.transition = `transform ${dur}ms ${IOS_SPRING}`
      if (backdrop) backdrop.style.transition = `opacity ${dur}ms ease`

      if (prevMode === 'opening') {
        const commit = !cancelled && (currentDx > drawerW * 0.28 || vx > 0.38) && vx > -0.15
        if (commit) {
          triggerHaptic('light')
          sidebar.style.transform = 'translate3d(0px, 0, 0)'
          stage.style.transform = 'translate3d(0px, 0, 0)'
          if (backdrop) backdrop.style.opacity = '1'
          useStore.getState().setMobileDrawer('sidebar')
          window.setTimeout(() => {
            setDraggingDrawer(false)
            clearInline()
          }, dur + 20)
        } else {
          sidebar.style.transform = 'translate3d(-104%, 0, 0)'
          stage.style.transform = 'translate3d(0px, 0, 0)'
          if (backdrop) backdrop.style.opacity = '0'
          window.setTimeout(() => {
            setDraggingDrawer(false)
            clearInline()
          }, dur + 20)
        }
      } else {
        const commit = !cancelled && (currentDx < -drawerW * 0.24 || vx < -0.35) && vx < 0.15
        if (commit) {
          triggerHaptic('light')
          sidebar.style.transform = 'translate3d(-104%, 0, 0)'
          stage.style.transform = 'translate3d(0px, 0, 0)'
          if (backdrop) backdrop.style.opacity = '0'
          window.setTimeout(() => {
            useStore.getState().setMobileDrawer('none')
            clearInline()
          }, dur)
        } else {
          sidebar.style.transform = 'translate3d(0px, 0, 0)'
          stage.style.transform = 'translate3d(0px, 0, 0)'
          if (backdrop) backdrop.style.opacity = '1'
          window.setTimeout(clearInline, dur + 20)
        }
      }
    }

    const onEnd = () => finish(false)
    const onCancel = () => finish(true)

    window.addEventListener('touchstart', onTouchStart, { passive: true })
    window.addEventListener('touchmove', onTouchMove, { passive: false })
    window.addEventListener('touchend', onEnd, { passive: true })
    window.addEventListener('touchcancel', onCancel, { passive: true })
    return () => {
      window.removeEventListener('touchstart', onTouchStart)
      window.removeEventListener('touchmove', onTouchMove)
      window.removeEventListener('touchend', onEnd)
      window.removeEventListener('touchcancel', onCancel)
    }
  }, [hasSubpage])

  return { draggingDrawer, edgeDrawerZoneRef }
}

/**
 * 全局 iOS 底弹层（UISheetPresentationController）手势引擎：
 * 1. 支持所有 `.assistant-sheet`、`.od-sheet-card`、`.live-workspace-modal` 及手机端 `.budget-popover`：
 *    - 在顶部把手/标题栏下拉，或在内部滚动区处于顶部 (`scrollTop <= 0`) 时继续下拉，1:1 跟手下移并淡出遮罩；
 *    - 向上提拉时提供 iOS 阻尼橡皮筋手感；
 *    - 松手超过阈值平滑滑出关闭，否则弹簧回弹。
 * 2. 在 `LiveWorkspace`（内置实时浏览器）左边缘向右滑：1:1 跟手滑出并返回 `AssistantSheet('browser')`。
 * 3. 在 `AssistantSheet` 底部舞台区左右滑动：平滑切换 5 个功能 Tab。
 */
export function useGlobalSheetGestures() {
  useEffect(() => {
    let gesture:
      | 'none'
      | 'sheet-y'
      | 'live-pop-x'
      | 'assistant-tab-x'
      | 'aborted' = 'none'
    let sheetEl: HTMLElement | null = null
    let maskEl: HTMLElement | null = null
    let scrollEl: HTMLElement | null = null
    let inHeader = false
    let closeDisabled = false
    let startX = 0
    let startY = 0
    let lastX = 0
    let lastY = 0
    let lastTime = 0
    let vx = 0
    let vy = 0
    let dx = 0
    let dy = 0

    const resetSheetStyles = (s: HTMLElement | null, m: HTMLElement | null) => {
      if (s) {
        s.style.transition = ''
        s.style.transform = ''
        s.style.willChange = ''
      }
      if (m) {
        m.style.transition = ''
        m.style.opacity = ''
      }
    }

    const onTouchStart = (e: TouchEvent) => {
      if (!isMobileViewport() || e.touches.length !== 1) return
      const target = e.target
      if (!(target instanceof Element)) return

      const foundSheet = target.closest(
        '.od-sheet-card, .assistant-sheet.is-assistant, .live-workspace-modal, .budget-popover',
      ) as HTMLElement | null
      if (!foundSheet) return

      const foundMask = (foundSheet.closest('.od-sheet-mask, .assistant-sheet-mask, .live-ws-mask') ??
        document.querySelector('.pop-scrim')) as HTMLElement | null

      sheetEl = foundSheet
      maskEl = foundMask
      scrollEl = target.closest('.od-sheet-body, .as-stage, .live-terminal-body') as HTMLElement | null
      inHeader = Boolean(
        target.closest('.sheet-grip, .od-sheet-head, .as-top-bar, .as-hero, .as-tabs, .live-ws-head, .budget-pop-note'),
      )

      const closeBtn = foundSheet.querySelector(
        '.od-sheet-head button[aria-label="关闭"], .as-close-btn',
      ) as HTMLButtonElement | null
      closeDisabled = Boolean(closeBtn?.disabled)

      const t = e.touches[0]!
      startX = t.clientX
      startY = t.clientY
      lastX = t.clientX
      lastY = t.clientY
      lastTime = performance.now()
      vx = 0
      vy = 0
      dx = 0
      dy = 0
      gesture = 'none'

      if (!inHeader && startX > 34 && target.closest('textarea, input[type="range"], .live-canvas.is-interactive')) {
        gesture = 'aborted'
      }
    }

    const onTouchMove = (e: TouchEvent) => {
      if (!sheetEl || gesture === 'aborted' || e.touches.length !== 1) return
      const t = e.touches[0]!
      dx = t.clientX - startX
      dy = t.clientY - startY

      if (gesture === 'none') {
        if (Math.hypot(dx, dy) < 8) return

        if (
          sheetEl.classList.contains('live-workspace-modal') &&
          startX <= 36 &&
          dx > 0 &&
          Math.abs(dx) > Math.abs(dy) * 1.15
        ) {
          gesture = 'live-pop-x'
          sheetEl.style.animation = 'none'
          sheetEl.style.transition = 'none'
          sheetEl.style.willChange = 'transform'
        } else if (
          sheetEl.classList.contains('assistant-sheet') &&
          !inHeader &&
          Math.abs(dx) > Math.abs(dy) * 1.35
        ) {
          gesture = 'assistant-tab-x'
        } else if (
          Math.abs(dy) > Math.abs(dx) * 1.12 &&
          (inHeader || (dy > 0 && (!scrollEl || scrollEl.scrollTop <= 0)))
        ) {
          gesture = 'sheet-y'
          sheetEl.style.animation = 'none'
          sheetEl.style.transition = 'none'
          sheetEl.style.willChange = 'transform'
        } else {
          gesture = 'aborted'
          return
        }
      }

      const now = performance.now()
      const dt = now - lastTime
      if (dt > 0) {
        vx = vx * 0.35 + ((t.clientX - lastX) / dt) * 0.65
        vy = vy * 0.35 + ((t.clientY - lastY) / dt) * 0.65
        lastX = t.clientX
        lastY = t.clientY
        lastTime = now
      }

      if (gesture === 'sheet-y') {
        if (!inHeader && scrollEl && scrollEl.scrollTop > 0 && dy < 0) {
          resetSheetStyles(sheetEl, maskEl)
          gesture = 'aborted'
          return
        }
        if (e.cancelable) e.preventDefault()

        const translateY = dy >= 0 ? dy : dy * 0.15
        const sheetH = sheetEl.offsetHeight || 520
        const progress = clamp(Math.max(0, dy) / sheetH, 0, 1)
        sheetEl.style.transform = `translate3d(0, ${translateY.toFixed(1)}px, 0)`
        if (maskEl) {
          maskEl.style.transition = 'none'
          maskEl.style.opacity = (1 - progress * 0.72).toFixed(3)
        }
      } else if (gesture === 'live-pop-x') {
        if (e.cancelable) e.preventDefault()
        const w = window.innerWidth || 390
        const clampedX = clamp(dx, 0, w)
        const progress = clamp(clampedX / w, 0, 1)
        sheetEl.style.transform = `translate3d(${clampedX.toFixed(1)}px, 0, 0)`
        if (maskEl) {
          maskEl.style.transition = 'none'
          maskEl.style.opacity = (1 - progress * 0.85).toFixed(3)
        }
      }
    }

    const finish = (cancelled: boolean) => {
      const s = sheetEl
      const m = maskEl
      const g = gesture
      sheetEl = null
      maskEl = null
      scrollEl = null
      gesture = 'none'

      if (!s || g === 'none' || g === 'aborted') return

      if (g === 'assistant-tab-x') {
        if (!cancelled && (Math.abs(dx) > 52 || Math.abs(vx) > 0.42)) {
          const st = useStore.getState()
          const idx = ASSISTANT_TABS.indexOf(st.assistantMenuTab)
          const nextIdx = dx < 0 ? idx + 1 : idx - 1
          if (nextIdx >= 0 && nextIdx < ASSISTANT_TABS.length) {
            triggerHaptic('selection')
            st.setAssistantMenuTab(ASSISTANT_TABS[nextIdx]!)
          }
        }
        return
      }

      if (g === 'live-pop-x') {
        const w = window.innerWidth || 390
        const commit = !cancelled && (dx > w * 0.3 || vx > 0.42) && vx > -0.15
        const dur = 220
        s.style.transition = `transform ${dur}ms ${IOS_SPRING}`
        if (m) m.style.transition = `opacity ${dur}ms ease`
        if (commit) {
          triggerHaptic('light')
          s.style.transform = 'translate3d(104%, 0, 0)'
          if (m) m.style.opacity = '0'
          window.setTimeout(() => {
            resetSheetStyles(s, m)
            const st = useStore.getState()
            st.setLiveWorkspaceOpen(false)
            st.openAssistantSheet('browser')
          }, dur)
        } else {
          s.style.transform = 'translate3d(0, 0, 0)'
          if (m) m.style.opacity = '1'
          window.setTimeout(() => resetSheetStyles(s, m), dur + 20)
        }
        return
      }

      if (g === 'sheet-y') {
        const sheetH = s.offsetHeight || 520
        const threshold = Math.min(115, sheetH * 0.2)
        const commit = !cancelled && !closeDisabled && (dy > threshold || vy > 0.48) && vy > -0.15
        const dur = 220
        s.style.transition = `transform ${dur}ms ${IOS_SPRING}`
        if (m) m.style.transition = `opacity ${dur}ms ease`

        if (commit) {
          triggerHaptic('light')
          s.style.transform = 'translate3d(0, 105%, 0)'
          if (m) m.style.opacity = '0'
          window.setTimeout(() => {
            resetSheetStyles(s, m)
            m?.click()
          }, dur)
        } else {
          s.style.transform = 'translate3d(0, 0, 0)'
          if (m) m.style.opacity = '1'
          window.setTimeout(() => resetSheetStyles(s, m), dur + 20)
        }
      }
    }

    const onEnd = () => finish(false)
    const onCancel = () => finish(true)

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      const topMask = document.querySelector('.od-sheet-mask, .pop-scrim') as HTMLElement | null
      if (topMask) {
        e.preventDefault()
        e.stopPropagation()
        topMask.click()
      }
    }

    window.addEventListener('touchstart', onTouchStart, { passive: true })
    window.addEventListener('touchmove', onTouchMove, { passive: false })
    window.addEventListener('touchend', onEnd, { passive: true })
    window.addEventListener('touchcancel', onCancel, { passive: true })
    window.addEventListener('keydown', onKeyDown, { capture: true })
    return () => {
      window.removeEventListener('touchstart', onTouchStart)
      window.removeEventListener('touchmove', onTouchMove)
      window.removeEventListener('touchend', onEnd)
      window.removeEventListener('touchcancel', onCancel)
      window.removeEventListener('keydown', onKeyDown, { capture: true })
    }
  }, [])
}

/**
 * 一级页面双分段（目标：事务 <-> 定时；能力：能力 <-> 记忆）左右横滑切换手势。
 * 左边缘 0..44px 留给拉出对话抽屉，中间区域横滑顺畅切换分段。
 */
export function useSegmentedSwipe({
  enabled,
  index,
  onSelectIndex,
}: {
  enabled: boolean
  index: 0 | 1
  onSelectIndex: (next: 0 | 1) => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  const cbRef = useRef(onSelectIndex)
  cbRef.current = onSelectIndex

  useEffect(() => {
    const el = ref.current
    if (!el || !enabled) return

    let active = false
    let startX = 0
    let startY = 0
    let lastX = 0
    let lastTime = 0
    let vx = 0
    let dx = 0
    let rawTarget: EventTarget | null = null

    const onStart = (e: TouchEvent) => {
      if (!isMobileViewport() || e.touches.length !== 1 || hasOpenOverlayMask()) return
      if (useStore.getState().mobileDrawer !== 'none') return
      const t = e.touches[0]!
      if (t.clientX <= 44) return
      active = true
      startX = t.clientX
      startY = t.clientY
      lastX = t.clientX
      lastTime = performance.now()
      vx = 0
      dx = 0
      rawTarget = e.target
    }

    const onMove = (e: TouchEvent) => {
      if (!active || e.touches.length !== 1) return
      const t = e.touches[0]!
      dx = t.clientX - startX
      const dy = t.clientY - startY
      if (Math.hypot(dx, dy) < 10) return
      if (Math.abs(dx) <= Math.abs(dy) * 1.4 || shouldIgnoreHorizontalPan(rawTarget, startX, dx)) {
        active = false
        return
      }
      const now = performance.now()
      const dt = now - lastTime
      if (dt > 0) {
        vx = vx * 0.35 + ((t.clientX - lastX) / dt) * 0.65
        lastX = t.clientX
        lastTime = now
      }
    }

    const onEnd = () => {
      if (!active) return
      active = false
      if ((dx < -56 || vx < -0.45) && index === 0) {
        triggerHaptic('selection')
        cbRef.current(1)
      } else if ((dx > 56 || vx > 0.45) && index === 1) {
        triggerHaptic('selection')
        cbRef.current(0)
      }
    }

    const onCancel = () => {
      active = false
    }

    el.addEventListener('touchstart', onStart, { passive: true })
    el.addEventListener('touchmove', onMove, { passive: true })
    el.addEventListener('touchend', onEnd, { passive: true })
    el.addEventListener('touchcancel', onCancel, { passive: true })
    return () => {
      el.removeEventListener('touchstart', onStart)
      el.removeEventListener('touchmove', onMove)
      el.removeEventListener('touchend', onEnd)
      el.removeEventListener('touchcancel', onCancel)
    }
  }, [enabled, index])

  return ref
}
