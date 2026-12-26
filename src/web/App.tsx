import { useEffect, useMemo, useRef, useState } from 'react'
import type { Approval, AuthStatusBody, Message, ServerMsg, Session, SettingsState } from '../shared/protocol'
import { api, setUnauthorizedHandler } from './api'
import { getDesktopApi } from './desktop'
import { IosPushStack, useGlobalSheetGestures, useInteractiveDrawer } from './gestures'
import { splitMainAndSideSessions, useStore, type ActiveSpace } from './store'
import { AssistantSheet } from './components/AssistantSheet'
import { AuthGate } from './components/AuthGate'
import { ChatPanel } from './components/Chat'
import { IconAlert, IconChevron } from './components/Icons'
import { LiveWorkspace } from './components/LiveWorkspace'
import { MobileTabBar } from './components/MobileTabBar'
import { ResourceEditorModal } from './components/ResourceEditorModal'
import { isInQuietHours, loadDesktopNoticePrefs } from './components/SettingsExtras'
import { Sidebar } from './components/Sidebar'
import { SpaceCanvas, SpaceSubpageView } from './components/SpaceCanvas'
import { Toasts } from './components/Toasts'

function maybeTriggerBackgroundDesktopNotification(evType: string, payload: unknown): void {
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return
  if (!document.hidden && document.hasFocus()) return

  const prefs = loadDesktopNoticePrefs()
  if (!prefs.enabled) return
  const silent = isInQuietHours(prefs)
  const st = useStore.getState()
  const { mainSession } = splitMainAndSideSessions(st.sessions)

  if (evType === 'approval.requested') {
    const app = payload as Approval
    if (app.status !== 'pending' || !prefs.approvalRequested) return
    const n = new Notification(`${st.assistantName} 等待你批准`, {
      body: '有一项操作需要你确认后才能继续执行',
      silent,
    })
    n.onclick = () => {
      window.focus()
      if (app.sessionId) st.setActive(app.sessionId)
      else st.setActiveSpace('goals')
    }
    return
  }

  if (evType === 'message.upsert') {
    const msg = payload as Message
    if (msg.role !== 'assistant' || msg.intermediate || !msg.text.trim()) return
    if (st.messages[msg.id]) return // Only notify on brand-new final replies

    if (msg.scheduleId) {
      if (!prefs.scheduleDone) return
      const n = new Notification(`定时汇报 · ${msg.scheduleName || st.assistantName}`, {
        body: prefs.showPreview ? msg.text.replace(/\s+/g, ' ').slice(0, 100) : '已生成最新定时汇报',
        silent,
      })
      n.onclick = () => {
        window.focus()
        st.setActive(msg.sessionId)
      }
      return
    }

    const isMain = mainSession?.id === msg.sessionId
    if (isMain && !prefs.mainChatReply) return
    if (!isMain && !prefs.sideChatReply) return
    const sessionTitle = st.sessions.find((s) => s.id === msg.sessionId)?.title ?? '对话'
    const n = new Notification(isMain ? st.assistantName : `${st.assistantName} · ${sessionTitle}`, {
      body: prefs.showPreview ? msg.text.replace(/\s+/g, ' ').slice(0, 100) : '发来了一条新回复',
      silent,
    })
    n.onclick = () => {
      window.focus()
      st.setActive(msg.sessionId)
    }
  }
}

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
          else if (msg.t === 'event') {
            maybeTriggerBackgroundDesktopNotification(msg.event.type, msg.event.payload)
            apply(msg.event)
          } else if (msg.t === 'browser') setLiveBrowser(msg.state)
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
      settleTimers = [window.setTimeout(evaluate, 120), window.setTimeout(evaluate, 360)]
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
  if (space === 'memory' || space === 'capabilities') return 'settings'
  return space
}

export function App() {
  const authStatus = useStore((s) => s.authStatus)
  const setAuth = useStore((s) => s.setAuth)
  const kickedReason = useStore((s) => s.kickedReason)
  const setKickedReason = useStore((s) => s.setKickedReason)
  const [reconnectSeed, setReconnectSeed] = useState(0)
  const [isWideDesktop, setIsWideDesktop] = useState(() => (typeof window !== 'undefined' ? window.innerWidth > 860 : true))
  useSocket(authStatus === 'ok' && !kickedReason, reconnectSeed)

  const connected = useStore((s) => s.connected)
  const hydrated = useStore((s) => s.hydrated)
  const sessions = useStore((s) => s.sessions)
  const approvals = useStore((s) => s.approvals)
  const unreadBySession = useStore((s) => s.unreadBySession)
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

  useEffect(() => {
    const onResize = () => setIsWideDesktop(window.innerWidth > 860)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  // Desktop wide mode renders Settings in a 2-column split pane instead of pushing a mobile subpage
  const shouldPushSettings = Boolean(settingsSubKey && !isWideDesktop)

  const activePushKey = shouldPushSettings
    ? `settings:${settingsSubKey}`
    : selectedGoalId
      ? `goal:${selectedGoalId}`
      : activeSpace === 'capabilities' && capGroup
        ? `cap:${capGroup}`
        : activeSpace === 'memory' && memSub
          ? `mem:${memSub}`
          : null

  const effectiveBaseSpace: ActiveSpace = shouldPushSettings && settingsReturnSpace
    ? settingsReturnSpace
    : selectedGoalId && goalReturnSpace
      ? goalReturnSpace
      : activeSpace

  const pushDepth = shouldPushSettings && settingsReturnSpace === 'capabilities' && capGroup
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

  // Sync macOS / Windows Dock badge count with total unread replies + pending approvals
  useEffect(() => {
    const totalUnread = Object.values(unreadBySession).reduce((acc, n) => acc + n, 0)
    getDesktopApi()?.setBadgeCount?.(totalUnread + pendingApprovals.length)
  }, [unreadBySession, pendingApprovals.length])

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

  // Handle native Electron Application Menu commands & global keyboard shortcuts
  useEffect(() => {
    const runAppCommand = (cmd: string) => {
      const st = useStore.getState()
      if (cmd === 'toggle-sidebar') {
        st.toggleSidebarCollapsed()
      } else if (cmd === 'tab:chat') {
        const { mainSession } = splitMainAndSideSessions(st.sessions)
        if (!st.activeSessionId && mainSession) st.setActive(mainSession.id)
        else st.setActiveSpace('chat')
      } else if (cmd === 'go-main-chat') {
        const { mainSession } = splitMainAndSideSessions(st.sessions)
        if (mainSession) st.setActive(mainSession.id)
        else st.setActiveSpace('chat')
      } else if (cmd === 'tab:goals') {
        st.setActiveSpace('goals')
      } else if (cmd === 'tab:spaces') {
        st.setActiveSpace('spaces')
      } else if (cmd === 'tab:settings') {
        st.setActiveSpace('settings')
      } else if (cmd === 'new-side-chat') {
        void api<Session>('/api/sessions', {
          method: 'POST',
          body: JSON.stringify({ title: '新旁聊' }),
        })
          .then((s) => st.setActive(s.id))
          .catch((err) => st.notify('error', err instanceof Error ? err.message : '新建旁聊失败'))
      }
    }

    const offDesktop = getDesktopApi()?.onCommand?.(runAppCommand)

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (document.querySelector('.chat-image-lightbox, .od-sheet-mask, .pop-scrim')) return
        const st = useStore.getState()
        if (st.assistantSheetOpen || st.liveWorkspaceOpen || st.inspectingResourceId) {
          st.popMobileNav()
          return
        }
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
      } else if (e.key === '1') {
        e.preventDefault()
        runAppCommand('tab:chat')
      } else if (e.key === '2') {
        e.preventDefault()
        runAppCommand('tab:goals')
      } else if (e.key === '3') {
        e.preventDefault()
        runAppCommand('tab:spaces')
      } else if (e.key === '4') {
        e.preventDefault()
        runAppCommand('tab:settings')
      }
    }
    window.addEventListener('keydown', onKey)
    return () => {
      offDesktop?.()
      window.removeEventListener('keydown', onKey)
    }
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

  useEffect(() => {
    if (!('serviceWorker' in navigator)) return
    const openSession = () => {
      if (authStatus !== 'ok' || !connected || !hydrated || kickedReason) return
      const sid = new URLSearchParams(location.hash.slice(1)).get('telosSession')
      if (!sid || !sessions.some((s) => s.id === sid)) return
      setActive(sid)
      history.replaceState(history.state, '', location.pathname + location.search)
    }
    const onMessage = (e: MessageEvent) => {
      if (
        e.origin !== location.origin ||
        e.data?.type !== 'telos-notice' ||
        typeof e.data.hash !== 'string' ||
        !e.data.hash.startsWith('#telosSession=')
      ) {
        return
      }
      history.replaceState(history.state, '', e.data.hash)
      openSession()
    }
    openSession()
    navigator.serviceWorker.addEventListener('message', onMessage)
    return () => navigator.serviceWorker.removeEventListener('message', onMessage)
  }, [authStatus, connected, hydrated, kickedReason, sessions, setActive])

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
      <ResourceEditorModal />
    </div>
  )
}
