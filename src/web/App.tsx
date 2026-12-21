import { useEffect, useMemo, useRef, useState } from 'react'
import type { AuthStatusBody, ServerMsg, Session, SettingsState } from '../shared/protocol'
import { api, setUnauthorizedHandler } from './api'
import { IosPushStack, useGlobalSheetGestures, useInteractiveDrawer } from './gestures'
import { splitMainAndSideSessions, useStore, type ActiveSpace } from './store'
import { AssistantSheet } from './components/AssistantSheet'
import { AuthGate } from './components/AuthGate'
import { ChatPanel } from './components/Chat'
import { IconAlert, IconChevron } from './components/Icons'
import { LiveWorkspace } from './components/LiveWorkspace'
import { MobileTabBar } from './components/MobileTabBar'
import { Sidebar } from './components/Sidebar'
import { SpaceCanvas, SpaceSubpageView } from './components/SpaceCanvas'
import { Toasts } from './components/Toasts'

function useSocket(enabled: boolean, reconnectSeed: number) {
  const hydrate = useStore((s) => s.hydrate)
  const apply = useStore((s) => s.apply)
  const setConnected = useStore((s) => s.setConnected)
  const setLiveBrowser = useStore((s) => s.setLiveBrowser)
  const setKickedReason = useStore((s) => s.setKickedReason)

  useEffect(() => {
    if (!enabled) {
      setConnected(false)
      return
    }
    let socket: WebSocket | null = null
    let retry: number | undefined
    let disposed = false
    let kicked = false

    const connect = () => {
      const proto = location.protocol === 'https:' ? 'wss' : 'ws'
      socket = new WebSocket(`${proto}://${location.host}/ws`)

      socket.onopen = () => {
        setKickedReason(null)
        setConnected(true)
      }
      socket.onclose = (ev) => {
        setConnected(false)
        if (ev.code === 4001) kicked = true
        if (!disposed && !kicked) retry = window.setTimeout(connect, 1500)
      }
      socket.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data as string) as ServerMsg
          if (msg.t === 'ready') hydrate(msg.state, msg.meta)
          else if (msg.t === 'event') apply(msg.event)
          else if (msg.t === 'browser') setLiveBrowser(msg.state)
          else if (msg.t === 'kicked') {
            kicked = true
            setKickedReason(msg.reason || '该设备连接已被主控端移除')
            socket?.close()
          }
        } catch {
          // ignore malformed frame
        }
      }
    }

    connect()
    const ping = window.setInterval(() => {
      if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ t: 'ping' }))
    }, 25_000)

    return () => {
      disposed = true
      window.clearInterval(ping)
      window.clearTimeout(retry)
      socket?.close()
    }
  }, [enabled, reconnectSeed, hydrate, apply, setConnected, setLiveBrowser, setKickedReason])
}

/**
 * 同步移动端真实可视高度与固定底部安全区：
 * 1. 在静止态采样并锁定 `--safe-bottom`，彻底消除 iOS WebKit 关闭键盘末尾 `env(safe-area-inset-bottom)` 从 0px 跳回 34px 导致的底栏高度闪烁。
 * 2. 仅依据真实视口收缩量（带非对称迟滞）判定 `is-keyboard-open`，不再依赖可能失步的 `composerFocused`，并配合动画尾帧兜底采样，确保收起键盘后底栏 100% 稳定恢复。
 */
function useVisualViewportHeight(): boolean {
  const [keyboardShrunk, setKeyboardShrunk] = useState(false)

  useEffect(() => {
    const root = document.documentElement
    const isNativeIosShell = /TelosMobile\//i.test(navigator.userAgent)
    let baselineHeight = Math.max(window.innerHeight, Math.round(window.visualViewport?.height ?? 0))
    let maxSafeBottom = 0
    let wasShrunk = false
    let settleTimers: number[] = []

    const clearSettleTimers = () => {
      for (const id of settleTimers) window.clearTimeout(id)
      settleTimers = []
    }

    const syncSafeBottom = (isCurrentlyShrunk: boolean) => {
      if (isCurrentlyShrunk) return
      const probe = document.querySelector('.safe-area-probe') as HTMLElement | null
      if (!probe) return
      const pb = Math.round(parseFloat(window.getComputedStyle(probe).paddingBottom) || 0)
      if (pb > maxSafeBottom) {
        maxSafeBottom = pb
        root.style.setProperty('--safe-bottom', `${maxSafeBottom}px`)
      }
    }

    const evaluate = () => {
      const vv = window.visualViewport
      const innerH = window.innerHeight
      const vvH = vv ? Math.round(vv.height) : innerH
      const visibleH = Math.min(innerH, vvH)
      const highestNow = Math.max(innerH, vvH)

      if (highestNow > baselineHeight) {
        baselineHeight = highestNow
      }

      const isNarrow = window.innerWidth <= 860
      const delta = baselineHeight - visibleH
      const nextShrunk = isNarrow && (wasShrunk ? delta > 36 : delta > 110)

      if (nextShrunk) {
        if (!isNativeIosShell) {
          root.style.setProperty('--app-height', `${visibleH}px`)
          if (window.scrollY !== 0) window.scrollTo(0, 0)
        } else {
          root.style.removeProperty('--app-height')
        }
      } else {
        root.style.removeProperty('--app-height')
      }

      syncSafeBottom(nextShrunk)

      if (wasShrunk && !nextShrunk) {
        useStore.getState().setComposerFocused(false)
        const active = document.activeElement
        if (active instanceof HTMLElement && (active.tagName === 'TEXTAREA' || active.tagName === 'INPUT')) {
          active.blur()
        }
      }

      if (wasShrunk !== nextShrunk) {
        wasShrunk = nextShrunk
        setKeyboardShrunk(nextShrunk)
      }
    }

    const scheduleSettle = () => {
      evaluate()
      clearSettleTimers()
      settleTimers = [
        window.setTimeout(evaluate, 80),
        window.setTimeout(evaluate, 200),
        window.setTimeout(evaluate, 380),
      ]
    }

    const onOrientationChange = () => {
      baselineHeight = 0
      maxSafeBottom = 0
      root.style.removeProperty('--safe-bottom')
      clearSettleTimers()
      settleTimers = [
        window.setTimeout(evaluate, 120),
        window.setTimeout(evaluate, 360),
      ]
    }

    evaluate()
    const raf = window.requestAnimationFrame(() => evaluate())

    const vv = window.visualViewport
    vv?.addEventListener('resize', scheduleSettle)
    vv?.addEventListener('scroll', evaluate)
    window.addEventListener('resize', scheduleSettle)
    window.addEventListener('focusin', scheduleSettle)
    window.addEventListener('focusout', scheduleSettle)
    window.addEventListener('touchend', scheduleSettle, { passive: true })
    window.addEventListener('orientationchange', onOrientationChange)

    return () => {
      window.cancelAnimationFrame(raf)
      clearSettleTimers()
      vv?.removeEventListener('resize', scheduleSettle)
      vv?.removeEventListener('scroll', evaluate)
      window.removeEventListener('resize', scheduleSettle)
      window.removeEventListener('focusin', scheduleSettle)
      window.removeEventListener('focusout', scheduleSettle)
      window.removeEventListener('touchend', scheduleSettle)
      window.removeEventListener('orientationchange', onOrientationChange)
    }
  }, [])

  return keyboardShrunk
}

function normalizeRootKey(space: ActiveSpace): string {
  if (space === 'automations') return 'goals'
  if (space === 'memory') return 'capabilities'
  return space
}

export function App() {
  const authStatus = useStore((s) => s.authStatus)
  const setAuth = useStore((s) => s.setAuth)
  const kickedReason = useStore((s) => s.kickedReason)
  const setKickedReason = useStore((s) => s.setKickedReason)
  const [reconnectSeed, setReconnectSeed] = useState(0)
  useSocket(authStatus === 'ok' && !kickedReason, reconnectSeed)

  const connected = useStore((s) => s.connected)
  const hydrated = useStore((s) => s.hydrated)
  const sessions = useStore((s) => s.sessions)
  const approvals = useStore((s) => s.approvals)
  const activeSpace = useStore((s) => s.activeSpace)
  const selectedGoalId = useStore((s) => s.selectedGoalId)
  const goalReturnSpace = useStore((s) => s.goalReturnSpace)
  const settingsSubKey = useStore((s) => s.settingsSubKey)
  const settingsReturnSpace = useStore((s) => s.settingsReturnSpace)
  const capGroup = useStore((s) => s.capGroup)
  const memSub = useStore((s) => s.memSub)
  const setActive = useStore((s) => s.setActive)
  const popMobileNav = useStore((s) => s.popMobileNav)
  const setSettings = useStore((s) => s.setSettings)
  const assistantSheetOpen = useStore((s) => s.assistantSheetOpen)
  const mobileDrawer = useStore((s) => s.mobileDrawer)
  const setMobileDrawer = useStore((s) => s.setMobileDrawer)
  const sidebarCollapsed = useStore((s) => s.sidebarCollapsed)
  const toggleSidebarCollapsed = useStore((s) => s.toggleSidebarCollapsed)
  const isKeyboardOpen = useVisualViewportHeight()
  const bootstrapped = useRef(false)

  // 计算当前是否处于推入二级页（Settings 子页 / 目标详情 / 能力分组 / 记忆档案）
  const activePushKey = settingsSubKey
    ? `settings:${settingsSubKey}`
    : selectedGoalId
      ? `goal:${selectedGoalId}`
      : activeSpace === 'capabilities' && capGroup
        ? `cap:${capGroup}`
        : activeSpace === 'memory' && memSub
          ? `mem:${memSub}`
          : null

  // 计算二级页下方的真实父级空间（例如从对话点「连接大脑」进入模型页，左滑返回时下方直接透出对话页！）
  const effectiveBaseSpace: ActiveSpace = settingsSubKey && settingsReturnSpace
    ? settingsReturnSpace
    : selectedGoalId && goalReturnSpace
      ? goalReturnSpace
      : activeSpace

  const pushDepth = settingsSubKey && settingsReturnSpace === 'capabilities' && capGroup
    ? 2
    : activePushKey
      ? 1
      : 0

  useGlobalSheetGestures()
  const { draggingDrawer, edgeDrawerZoneRef } = useInteractiveDrawer(Boolean(activePushKey))

  const pendingApprovals = useMemo(
    () =>
      Object.values(approvals)
        .filter((a) => a.status === 'pending')
        .sort((a, b) => b.createdAt - a.createdAt),
    [approvals],
  )

  useEffect(() => {
    setUnauthorizedHandler(() => setAuth('locked', true))
    return () => setUnauthorizedHandler(null)
  }, [setAuth])

  useEffect(() => {
    let active = true
    void api<AuthStatusBody>('/api/auth/status')
      .then((res) => {
        if (!active) return
        setAuth(res.required && !res.authenticated ? 'locked' : 'ok', res.required)
      })
      .catch(() => {
        if (active) setAuth('ok', false)
      })
    return () => {
      active = false
    }
  }, [setAuth])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (document.querySelector('.od-sheet-mask, .pop-scrim')) return
        const st = useStore.getState()
        if (st.assistantSheetOpen || st.liveWorkspaceOpen) return
        if (st.popMobileNav()) {
          e.preventDefault()
          return
        }
        if (st.activeSpace === 'chat') {
          const { mainSession } = splitMainAndSideSessions(st.sessions)
          if (mainSession && st.activeSessionId && st.activeSessionId !== mainSession.id) {
            e.preventDefault()
            setActive(mainSession.id)
          }
        }
        return
      }
      if (!(e.metaKey || e.ctrlKey) || e.altKey) return
      if (e.key === ',') {
        e.preventDefault()
        const st = useStore.getState()
        st.setActiveSpace(st.activeSpace === 'settings' && !st.settingsSubKey ? 'chat' : 'settings')
      } else if (e.key.toLowerCase() === 'b') {
        e.preventDefault()
        toggleSidebarCollapsed()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [setActive, toggleSidebarCollapsed])

  useEffect(() => {
    if (!connected || authStatus !== 'ok') return
    void api<SettingsState>('/api/settings')
      .then(setSettings)
      .catch(() => undefined)
  }, [connected, authStatus, setSettings])

  useEffect(() => {
    if (!connected || !hydrated || authStatus !== 'ok' || bootstrapped.current) return
    bootstrapped.current = true
    if (useStore.getState().sessions.length === 0) {
      void api<Session>('/api/sessions', {
        method: 'POST',
        body: JSON.stringify({ title: '主聊天' }),
      }).then((s) => setActive(s.id))
    }
  }, [connected, hydrated, authStatus, sessions, setActive])

  if (authStatus === 'checking') {
    return (
      <div className="auth-gate">
        <div className="auth-checking">正在唤醒 Telos…</div>
      </div>
    )
  }

  if (authStatus === 'locked') {
    return <AuthGate onUnlocked={(req = true) => setAuth('ok', req)} />
  }

  if (kickedReason) {
    return (
      <div className="auth-gate">
        <div className="auth-card" style={{ textAlign: 'center' }}>
          <h2 style={{ margin: '0 0 8px', fontSize: 19 }}>连接已断开</h2>
          <p style={{ margin: '0 0 18px', color: 'var(--muted)', fontSize: 14 }}>{kickedReason}</p>
          <button
            className="btn-primary auth-submit"
            onClick={() => {
              void api('/api/auth/login', { method: 'POST', body: JSON.stringify({}) })
                .then(() => {
                  setKickedReason(null)
                  setReconnectSeed((n) => n + 1)
                })
                .catch(() => setAuth('locked', true))
            }}
          >
            重新连接
          </button>
        </div>
      </div>
    )
  }

  const showGlobalInbox =
    pendingApprovals.length > 0 &&
    !assistantSheetOpen &&
    mobileDrawer === 'none' &&
    !(effectiveBaseSpace === 'chat' && pendingApprovals.some((a) => a.sessionId === useStore.getState().activeSessionId))

  function jumpToPendingApproval() {
    const first = pendingApprovals[0]
    if (!first) return
    if (first.sessionId) {
      setActive(first.sessionId)
    } else {
      useStore.getState().setActiveSpace('goals')
    }
  }

  // 当二级页是从「能力 -> 某分组」再推入「设置子页」时，底层保持渲染该能力分组二级页，支持连续两次右滑返回
  const baseLayerContent =
    pushDepth === 2 && capGroup ? (
      <SpaceSubpageView pushKey={`cap:${capGroup}`} />
    ) : (
      <>
        {effectiveBaseSpace === 'chat' ? <ChatPanel /> : <SpaceCanvas space={effectiveBaseSpace} />}
        {showGlobalInbox && (
          <button type="button" className="inbox-bar" onClick={jumpToPendingApproval}>
            <span className="inbox-ico">
              <IconAlert size={22} />
            </span>
            <span className="inbox-text">有 {pendingApprovals.length} 件事等你确认</span>
            <span className="inbox-go">
              <span>去处理</span>
              <IconChevron size={16} />
            </span>
          </button>
        )}
        <MobileTabBar baseSpace={effectiveBaseSpace} />
      </>
    )

  return (
    <div
      className={`app muse-shell${mobileDrawer !== 'none' ? ` mobile-drawer-${mobileDrawer}` : ''}${draggingDrawer ? ' is-dragging-drawer' : ''}${sidebarCollapsed ? ' is-sidebar-collapsed' : ''}${isKeyboardOpen ? ' is-keyboard-open' : ''}${selectedGoalId ? ' is-detail-open' : ''}`}
    >
      <Sidebar />
      <div className="stage-column">
        {!activePushKey && mobileDrawer === 'none' && (
          <div ref={edgeDrawerZoneRef} className="ios-edge-drawer-zone" aria-hidden="true" />
        )}
        <IosPushStack
          activeKey={activePushKey}
          depth={pushDepth}
          baseKey={normalizeRootKey(effectiveBaseSpace)}
          base={baseLayerContent}
          detail={activePushKey ? <SpaceSubpageView pushKey={activePushKey} /> : null}
          onPop={() => {
            popMobileNav()
          }}
        />
      </div>
      {(mobileDrawer !== 'none' || draggingDrawer) && (
        <div
          className={`drawer-backdrop${draggingDrawer ? ' is-dragging' : ''}`}
          onClick={() => setMobileDrawer('none')}
          aria-hidden="true"
        />
      )}
      <div className="safe-area-probe" aria-hidden="true" />
      <Toasts />
      <AssistantSheet />
      <LiveWorkspace />
    </div>
  )
}
