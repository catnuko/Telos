import { useEffect, useRef } from 'react'
import type { AuthStatusBody, ServerMsg, Session, SettingsState } from '../shared/protocol'
import { api, setUnauthorizedHandler } from './api'
import { useStore } from './store'
import { AuthGate } from './components/AuthGate'
import { ChatPanel } from './components/Chat'
import { MobileTabBar } from './components/MobileTabBar'
import { SettingsDialog } from './components/SettingsDialog'
import { Sidebar } from './components/Sidebar'
import { SpaceCanvas } from './components/SpaceCanvas'
import { Toasts } from './components/Toasts'

function useSocket(enabled: boolean) {
  const hydrate = useStore((s) => s.hydrate)
  const apply = useStore((s) => s.apply)
  const setConnected = useStore((s) => s.setConnected)

  useEffect(() => {
    if (!enabled) {
      setConnected(false)
      return
    }
    let socket: WebSocket | null = null
    let retry: number | undefined
    let disposed = false

    const connect = () => {
      const proto = location.protocol === 'https:' ? 'wss' : 'ws'
      socket = new WebSocket(`${proto}://${location.host}/ws`)

      socket.onopen = () => setConnected(true)
      socket.onclose = () => {
        setConnected(false)
        if (!disposed) retry = window.setTimeout(connect, 1500)
      }
      socket.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data as string) as ServerMsg
          if (msg.t === 'ready') hydrate(msg.state, msg.meta)
          else if (msg.t === 'event') apply(msg.event)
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
  }, [enabled, hydrate, apply, setConnected])
}

export function App() {
  const authStatus = useStore((s) => s.authStatus)
  const setAuth = useStore((s) => s.setAuth)
  useSocket(authStatus === 'ok')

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

  return (
    <div className={`app muse-shell${mobileDrawer !== 'none' ? ` mobile-drawer-${mobileDrawer}` : ''}`}>
      <Sidebar />
      {activeSpace === 'chat' ? <ChatPanel /> : <SpaceCanvas />}
      {mobileDrawer !== 'none' && (
        <div className="drawer-backdrop" onClick={() => setMobileDrawer('none')} aria-hidden="true" />
      )}
      <MobileTabBar />
      <Toasts />
      {settingsOpen && <SettingsDialog onClose={() => setSettingsOpen(false)} />}
    </div>
  )
}
