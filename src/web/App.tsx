import { useEffect, useRef } from 'react'
import type { ServerMsg, Session } from '../shared/protocol'
import { api } from './api'
import { useStore } from './store'
import { Aside } from './components/Aside'
import { ChatPanel } from './components/Chat'
import { SettingsDialog } from './components/SettingsDialog'
import { Sidebar } from './components/Sidebar'
import { StatusBar } from './components/StatusBar'
import { Toasts } from './components/Toasts'

function useSocket() {
  const hydrate = useStore((s) => s.hydrate)
  const apply = useStore((s) => s.apply)
  const setConnected = useStore((s) => s.setConnected)

  useEffect(() => {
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
  }, [hydrate, apply, setConnected])
}

export function App() {
  useSocket()
  const connected = useStore((s) => s.connected)
  const hydrated = useStore((s) => s.hydrated)
  const sessions = useStore((s) => s.sessions)
  const setActive = useStore((s) => s.setActive)
  const settingsOpen = useStore((s) => s.settingsOpen)
  const setSettingsOpen = useStore((s) => s.setSettingsOpen)
  const bootstrapped = useRef(false)

  useEffect(() => {
    // 必须等 ready 快照落下来再判断，否则 socket 刚连上、会话还没到，会凭空建一个空会话
    if (!connected || !hydrated || bootstrapped.current) return
    bootstrapped.current = true
    if (useStore.getState().sessions.length === 0) {
      void api<Session>('/api/sessions', { method: 'POST', body: JSON.stringify({}) }).then((s) => setActive(s.id))
    }
  }, [connected, hydrated, sessions, setActive])

  return (
    <div className="app">
      <Sidebar />
      <ChatPanel />
      <Aside />
      <StatusBar />
      <Toasts />
      {settingsOpen && <SettingsDialog onClose={() => setSettingsOpen(false)} />}
    </div>
  )
}
