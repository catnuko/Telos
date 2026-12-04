import { useEffect, useMemo, useRef, useState } from 'react'
import type {
  Approval,
  Message,
  Run,
  Task,
  ToolCallRecord,
} from '../../shared/protocol'
import { api, clock } from '../api'
import { useStore } from '../store'
import { IconCheck, IconChevron, IconSend, IconSpark, IconStop, IconX } from './Icons'
import { Markdown } from './Markdown'

const TOOL_LABELS: Record<string, string> = {
  task_create: '建任务',
  task_update: '更新任务',
  task_list: '读任务库',
  resource_list: '查资源',
  delegate_task: '派发执行',
  fs_list: '列目录',
  fs_read: '读文件',
  fs_write: '写文件',
  shell_exec: '执行命令',
  web_fetch: '抓网页',
  // 执行内核通过 ACP 上报的工具，按 ACP kind 归一
  read: '读文件',
  write: '写文件',
  edit: '改文件',
  execute: '执行命令',
  search: '搜索',
  fetch: '抓取',
  think: '思考',
  tool: '执行内核工具',
}

type Row =
  | { kind: 'message'; key: string; seq: number; message: Message }
  | { kind: 'tool'; key: string; seq: number; tool: ToolCallRecord }
  | { kind: 'approval'; key: string; seq: number; approval: Approval }

export function ChatPanel() {
  const sessionId = useStore((s) => s.activeSessionId)
  const sessions = useStore((s) => s.sessions)
  const messages = useStore((s) => s.messages)
  const tools = useStore((s) => s.tools)
  const approvals = useStore((s) => s.approvals)
  const runs = useStore((s) => s.runs)
  const settings = useStore((s) => s.settings)
  const openSettings = useStore((s) => s.openSettings)
  const [draft, setDraft] = useState('')
  const [error, setError] = useState('')
  const [sending, setSending] = useState(false)
  const scroller = useRef<HTMLDivElement>(null)

  const session = sessions.find((s) => s.id === sessionId) ?? null

  // 缺什么说什么：后端直接给 missing 列表，前端不再自己推断模式
  const setup = (() => {
    if (!settings) return null
    if (settings.ready) return null
    const missing = settings.missing ?? []
    const engineVersion = settings.engine.version ? `（opencode ${settings.engine.version}）` : ''
    if (missing.includes('engine') && missing.includes('planner')) {
      return {
        text: '还差两样：没有可用的执行内核，主控的模型服务也没配。',
        section: 'engine' as const,
      }
    }
    if (missing.includes('engine')) {
      return {
        text: '没有可用的执行内核。主控和 worker 都要跑在它上面，装上才能开工。',
        section: 'engine' as const,
      }
    }
    return {
      text: `执行内核没问题${engineVersion}，但双模型模式下主控还缺一个模型服务。也可以把模式切到「单模型」，一套 opencode 就够。`,
      section: 'planner' as const,
    }
  })()

  const activeRun = useMemo(() => {
    const list = Object.values(runs).filter(
      (r) => r.sessionId === sessionId && r.agent === 'dispatcher' && r.status === 'running',
    )
    return list[list.length - 1] ?? null
  }, [runs, sessionId])

  const rows = useMemo<Row[]>(() => {
    if (!sessionId) return []
    const list: Row[] = []
    for (const m of Object.values(messages)) {
      if (m.sessionId !== sessionId) continue
      if (m.role === 'assistant' && !m.text.trim()) continue
      list.push({ kind: 'message', key: `m-${m.id}`, seq: m.seq, message: m })
    }
    for (const t of Object.values(tools)) {
      if (t.sessionId !== sessionId) continue
      list.push({ kind: 'tool', key: `t-${t.callId}`, seq: t.seq, tool: t })
    }
    for (const a of Object.values(approvals)) {
      if (a.sessionId !== sessionId || a.status !== 'pending') continue
      list.push({ kind: 'approval', key: `a-${a.id}`, seq: a.seq, approval: a })
    }
    return list.sort((a, b) => a.seq - b.seq)
  }, [messages, tools, approvals, sessionId])

  useEffect(() => {
    const el = scroller.current
    if (!el) return
    el.scrollTo({ top: el.scrollHeight, behavior: rows.length > 1 ? 'smooth' : 'auto' })
  }, [rows.length, sessionId])

  async function send() {
    const text = draft.trim()
    if (!text || !sessionId || sending || activeRun) return
    setSending(true)
    setError('')
    try {
      await api(`/api/sessions/${sessionId}/messages`, { method: 'POST', body: JSON.stringify({ text }) })
      setDraft('')
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setSending(false)
    }
  }

  async function cancelRun() {
    if (!activeRun) return
    await api(`/api/runs/${activeRun.id}/cancel`, { method: 'POST' }).catch(() => undefined)
  }

  return (
    <main className="main">
      <header className="main-head">
        <div className="main-title">
          <h1>{session?.title ?? '未选择会话'}</h1>
          <div className="main-sub">
            {activeRun ? (
              <span className="run-chip is-live">
                <span className="pulse" /> {activeRun.title} · 第 {activeRun.stepCount || 1} 步
              </span>
            ) : (
              <span className="run-chip">空闲</span>
            )}
            <span className="sep">/</span>
            <span className="mono">{sessionId ?? '—'}</span>
          </div>
        </div>
        {activeRun && (
          <button className="ghost-btn" onClick={cancelRun}>
            <IconStop size={12} /> 停止
          </button>
        )}
      </header>

      <div className="stream" ref={scroller}>
        {rows.length === 0 && <EmptyState onPick={(t) => setDraft(t)} />}
        {rows.map((row) => {
          if (row.kind === 'message') return <MessageRow key={row.key} message={row.message} />
          if (row.kind === 'tool') return <ToolRow key={row.key} tool={row.tool} />
          return <ApprovalRow key={row.key} approval={row.approval} />
        })}
      </div>

      <div className="composer-wrap">
        {setup && (
          <button className="setup-banner" onClick={() => openSettings(setup.section)}>
            {setup.text}
            <span className="setup-go">去设置 →</span>
          </button>
        )}
        {error && <div className="composer-error">{error}</div>}
        <div className="composer">
          <textarea
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault()
                void send()
              }
            }}
            placeholder={activeRun ? '执行中…可以停止，或等这一轮结束' : '说清楚你要做什么。主控会建任务、选执行者，然后派下去。'}
            rows={3}
          />
          <div className="composer-foot">
            <span className="hint">Enter 发送 · Shift+Enter 换行</span>
            <button className="send-btn" onClick={() => void send()} disabled={!draft.trim() || sending || !!activeRun}>
              <IconSend size={15} />
              发送
            </button>
          </div>
        </div>
      </div>
    </main>
  )
}

function EmptyState({ onPick }: { onPick: (text: string) => void }) {
  const examples = [
    '看一下工作区里都有什么，整理成一份文件清单',
    '把 README 里的安装步骤改写成给新同事看的三步说明',
    '你好',
  ]
  return (
    <div className="empty">
      <div className="empty-mark">
        <IconSpark size={22} />
      </div>
      <h2>一个入口，任务化调度</h2>
      <p>
        你只在这里说话。主控负责分类、建任务、挑执行者；执行者拿到独立上下文去干活，回报结果，任务库同步更新。
      </p>
      <div className="examples">
        {examples.map((e) => (
          <button key={e} className="example" onClick={() => onPick(e)}>
            {e}
          </button>
        ))}
      </div>
    </div>
  )
}

function MessageRow({ message }: { message: Message }) {
  const isUser = message.role === 'user'
  const isWorker = message.agent === 'worker'
  return (
    <article className={`msg ${isUser ? 'msg-user' : 'msg-bot'}${isWorker ? ' msg-worker' : ''}`}>
      <div className="msg-meta">
        {isUser ? (
          <span>你</span>
        ) : (
          <>
            <span className="agent-mark">◈</span>
            <span>{isWorker ? '执行者' : '主控'}</span>
          </>
        )}
        <span className="msg-time">{clock(message.createdAt)}</span>
      </div>
      <div className="msg-body">
        {isUser ? <p className="plain">{message.text}</p> : <Markdown text={message.text} />}
      </div>
    </article>
  )
}

function ToolRow({ tool }: { tool: ToolCallRecord }) {
  const [open, setOpen] = useState(false)
  const [task, setTask] = useState<Task | null>(null)
  const tasks = useStore((s) => s.tasks)

  useEffect(() => {
    if (tool.name !== 'task_create' && tool.name !== 'task_update') return
    const id = String((tool.args as Record<string, unknown>)?.id ?? '')
    setTask(tasks[id] ?? null)
  }, [tool, tasks])

  const args = tool.args as Record<string, unknown>
  const summary =
    (typeof args.objective === 'string' && args.objective) ||
    (typeof args.title === 'string' && args.title) ||
    (typeof args.command === 'string' && args.command) ||
    (typeof args.path === 'string' && args.path) ||
    (typeof args.url === 'string' && args.url) ||
    (typeof args.id === 'string' && args.id) ||
    ''

  return (
    <div className={`tool tool-${tool.status}`}>
      <button className="tool-head" onClick={() => setOpen((v) => !v)}>
        <span className={`tool-dot tool-dot-${tool.status}`} />
        <span className="tool-name">{TOOL_LABELS[tool.name] ?? tool.name}</span>
        <span className="tool-code mono">{tool.name}</span>
        {summary && <span className="tool-summary">{String(summary).slice(0, 90)}</span>}
        <span className="tool-tail">
          {tool.durationMs != null && <span className="mono">{tool.durationMs}ms</span>}
          <IconChevron size={12} className={open ? 'rot' : ''} />
        </span>
      </button>
      {open && (
        <div className="tool-detail">
          <div className="tool-block">
            <span className="tool-label">入参</span>
            <pre>{JSON.stringify(tool.args, null, 2)}</pre>
          </div>
          {(tool.result || tool.error) && (
            <div className="tool-block">
              <span className="tool-label">{tool.error ? '错误' : '结果'}</span>
              <pre>{tool.error ?? tool.result}</pre>
            </div>
          )}
          {task && (
            <div className="tool-block">
              <span className="tool-label">关联任务</span>
              <span className="mono">
                {task.id} · {task.phase}
              </span>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

function ApprovalRow({ approval }: { approval: Approval }) {
  const [busy, setBusy] = useState(false)

  async function decide(decision: 'approved' | 'denied') {
    if (busy) return
    setBusy(true)
    try {
      await api(`/api/approvals/${approval.id}`, { method: 'POST', body: JSON.stringify({ decision }) })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="approval">
      <div className="approval-head">
        <span className="approval-badge">需要你的批准</span>
        <span className="approval-title">{approval.title}</span>
      </div>
      <pre className="approval-detail">{approval.detail}</pre>
      <div className="approval-actions">
        <button className="approve" disabled={busy} onClick={() => void decide('approved')}>
          <IconCheck size={13} /> 批准
        </button>
        <button className="deny" disabled={busy} onClick={() => void decide('denied')}>
          <IconX size={13} /> 拒绝
        </button>
      </div>
    </div>
  )
}

export function useRunLabel(run: Run | null): string {
  if (!run) return '空闲'
  return run.status
}
