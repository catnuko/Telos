import { useEffect, useRef, useState } from 'react'
import type { AuthStatusBody, ServerMsg, Session, SettingsState } from '../shared/protocol'
import { api, setUnauthorizedHandler } from './api'
import { useStore } from './store'
import { AssistantSheet } from './components/AssistantSheet'
import { AuthGate } from './components/AuthGate'
import { ChatPanel } from './components/Chat'
import { LiveWorkspace } from './components/LiveWorkspace'
import { MobileTabBar } from './components/MobileTabBar'
import { SettingsDialog } from './components/SettingsDialog'
import { Sidebar } from './components/Sidebar'
import { SpaceCanvas } from './components/SpaceCanvas'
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
          // 忽略非法帧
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

/** 同步移动端 visualViewport 真实可视高度，防止 iOS 软键盘遮挡底部聊天输入框。 */
function useVisualViewportHeight(composerFocused: boolean): boolean {
  const [keyboardShrunk, setKeyboardShrunk] = useState(false)

  useEffect(() => {
    let baselineHeight = window.innerHeight
    const update = () => {
      const vv = window.visualViewport
      const visibleH = Math.round(vv ? vv.height : window.innerHeight)
      if (!composerFocused && visibleH > baselineHeight) {
        baselineHeight = visibleH
      }
      document.documentElement.style.setProperty('--app-height', `${visibleH}px`)
      const isNarrow = window.innerWidth <= 860
      const shrunk = isNarrow && (baselineHeight - visibleH > 110 || (composerFocused && visibleH < 560))
      setKeyboardShrunk(shrunk)
    }

    update()
    const vv = window.visualViewport
    vv?.addEventListener('resize', update)
    vv?.addEventListener('scroll', update)
    window.addEventListener('resize', update)
    window.addEventListener('orientationchange', () => {
      baselineHeight = window.innerHeight
      setTimeout(update, 120)
    })
    return () => {
      vv?.removeEventListener('resize', update)
      vv?.removeEventListener('scroll', update)
      window.removeEventListener('resize', update)
    }
  }, [composerFocused])

  return keyboardShrunk || (composerFocused && typeof window !== 'undefined' && window.innerWidth <= 800)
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
  const activeSpace = useStore((s) => s.activeSpace)
  const setActive = useStore((s) => s.setActive)
  const settingsOpen = useStore((s) => s.settingsOpen)
  const setSettingsOpen = useStore((s) => s.setSettingsOpen)
  const setSettings = useStore((s) => s.setSettings)
  const mobileDrawer = useStore((s) => s.mobileDrawer)
  const setMobileDrawer = useStore((s) => s.setMobileDrawer)
  const composerFocused = useStore((s) => s.composerFocused)
  const isKeyboardOpen = useVisualViewportHeight(composerFocused)
  const bootstrapped = useRef(false)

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
      if (e.key === 'Escape' && useStore.getState().mobileDrawer !== 'none') {
        setMobileDrawer('none')
        return
      }
      if (!(e.metaKey || e.ctrlKey) || e.altKey) return
      if (e.key === ',') {
        e.preventDefault()
        setSettingsOpen(!useStore.getState().settingsOpen)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [setSettingsOpen, setMobileDrawer])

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
      void api<Session>('/api/sessions', { method: 'POST', body: JSON.stringify({}) }).then((s) => setActive(s.id))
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
    return <AuthGate onUnlocked={() => setAuth('ok', true)} />
  }

  if (kickedReason) {
    return (
      <div className="auth-gate">
        <div className="auth-card" style={{ textAlign: 'center' }}>
          <h2 style={{ margin: '0 0 8px', fontSize: 17 }}>连接已断开</h2>
          <p style={{ margin: '0 0 16px', color: 'var(--muted)', fontSize: 13 }}>{kickedReason}</p>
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

  return (
    <div
      className={`app muse-shell${mobileDrawer !== 'none' ? ` mobile-drawer-${mobileDrawer}` : ''}${isKeyboardOpen ? ' is-keyboard-open' : ''}`}
    >
      <Sidebar />
      {activeSpace === 'chat' ? <ChatPanel /> : <SpaceCanvas />}
      {mobileDrawer !== 'none' && (
        <div className="drawer-backdrop" onClick={() => setMobileDrawer('none')} aria-hidden="true" />
      )}
      <MobileTabBar />
      <Toasts />
      <AssistantSheet />
      <LiveWorkspace />
      {settingsOpen && <SettingsDialog onClose={() => setSettingsOpen(false)} />}
    </div>
  )
}
