import type { BudgetPreset } from '../../shared/protocol'
import { useStore } from '../store'
import { IconTerminal } from './Icons'

const PRESET_LABEL: Record<BudgetPreset, string> = {
  saver: '省钱',
  balanced: '均衡',
  max: '全力',
}

export function StatusBar() {
  const connected = useStore((s) => s.connected)
  const meta = useStore((s) => s.meta)
  const tasks = useStore((s) => s.tasks)
  const runs = useStore((s) => s.runs)
  const messages = useStore((s) => s.messages)
  const openSettings = useStore((s) => s.openSettings)
  const viewMode = useStore((s) => s.viewMode)
  const toggleViewMode = useStore((s) => s.toggleViewMode)
  const ready = useStore((s) => s.meta?.ready ?? false)

  const isDev = viewMode === 'developer'
  const running = Object.values(runs).filter((r) => r.status === 'running').length
  const blocked = Object.values(tasks).filter((t) => t.phase === 'blocked').length

  return (
    <footer className="statusbar">
      <span className={`status-item ${connected ? 'ok' : 'err'}`}>
        <span className={`dot ${connected ? 'dot-on' : 'dot-off'}`} />
        {connected ? (isDev ? 'daemon' : '本机运行中') : '断开'}
      </span>
      {isDev && (
        <span className="status-item">
          <IconTerminal size={12} />
          {meta?.provider ?? '—'} / {meta?.model ?? '—'}
        </span>
      )}
      <button className={`status-btn ${ready ? '' : 'status-btn-attn'}`} onClick={() => openSettings('models')}>
        {!ready && <span className="status-dot-warn" />}
        {ready ? '设置' : '连接模型'}
      </button>
      <span className="status-item">预算 {meta?.budgetPreset ? PRESET_LABEL[meta.budgetPreset] : '均衡'}</span>
      {isDev && <span className="status-item">批准 {meta?.approval === 'auto' ? 'auto' : 'ask'}</span>}
      {running > 0 && <span className="status-item">{running} 项进行中</span>}
      {blocked > 0 && <span className="status-item err">{blocked} 项需处理</span>}
      <span className="status-spacer" />
      <button
        className={`mode-toggle${isDev ? ' is-dev' : ''}`}
        onClick={toggleViewMode}
        title="切换大众助手视图与开发者视图"
      >
        {isDev ? '开发者视图' : '助手视图'}
      </button>
      {isDev && (
        <span className="status-item mono">
          {Object.keys(messages).length} 消息 · {Object.keys(tasks).length} 任务
        </span>
      )}
      <span className="status-item mono ws-path" dir="ltr" title={meta?.workspace ?? ''}>
        {meta?.workspace ?? ''}
      </span>
    </footer>
  )
}
