import { useState } from 'react'
import { useStore } from '../store'
import { IconTerminal } from './Icons'
import { SettingsDialog } from './SettingsDialog'

export function StatusBar() {
  const connected = useStore((s) => s.connected)
  const meta = useStore((s) => s.meta)
  const tasks = useStore((s) => s.tasks)
  const runs = useStore((s) => s.runs)
  const messages = useStore((s) => s.messages)
  const [configOpen, setConfigOpen] = useState(false)

  const running = Object.values(runs).filter((r) => r.status === 'running').length
  const blocked = Object.values(tasks).filter((t) => t.phase === 'blocked').length

  return (
    <footer className="statusbar">
      <span className={`status-item ${connected ? 'ok' : 'err'}`}>
        <span className={`dot ${connected ? 'dot-on' : 'dot-off'}`} />
        {connected ? 'daemon' : '断开'}
      </span>
      <span className="status-item">
        <IconTerminal size={12} />
        {meta?.provider ?? '—'} / {meta?.model ?? '—'}
      </span>
      <button className="status-btn" onClick={() => setConfigOpen(true)}>
        配置
      </button>
      <span className="status-item">批准策略 {meta?.approval === 'auto' ? 'auto' : 'ask'}</span>
      <span className="status-item">{running} 个运行中</span>
      {blocked > 0 && <span className="status-item err">{blocked} 个阻塞</span>}
      <span className="status-spacer" />
      <span className="status-item mono">
        {Object.keys(messages).length} 消息 · {Object.keys(tasks).length} 任务
      </span>
      <span className="status-item mono ws-path">{meta?.workspace ?? ''}</span>
      {configOpen && <SettingsDialog onClose={() => setConfigOpen(false)} />}
    </footer>
  )
}
