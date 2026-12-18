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
import { IconArrowDown, IconCheck, IconChevron, IconCopy, IconSend, IconSpark, IconStop, IconX } from './Icons'
import { Markdown } from './Markdown'

const TOOL_LABELS: Record<string, string> = {
  skill_read: '读技能',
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
  const connected = useStore((s) => s.connected)
  const settings = useStore((s) => s.settings)
  const openSettings = useStore((s) => s.openSettings)
  const [draft, setDraft] = useState('')
  const [error, setError] = useState('')
  const [sending, setSending] = useState(false)
  const [showJump, setShowJump] = useState(false)
  const scroller = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const stickBottom = useRef(true)

  const session = sessions.find((s) => s.id === sessionId) ?? null

  // 只有一件事会让它开不了工：执行内核没装
  const setup = (() => {
    if (!settings || settings.ready) return null
    return {
      text: '没有可用的执行内核。主控和执行者都跑在它上面，装上才能开工。',
      section: 'engine' as const,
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

  const tailLength = useMemo(() => {
    const last = rows[rows.length - 1]
    return last?.kind === 'message' ? last.message.text.length : 0
  }, [rows])

  const showThinking = useMemo(() => {
    if (!activeRun) return false
    const last = rows[rows.length - 1]
    if (!last) return true
    if (last.kind === 'approval') return false
    return !(last.kind === 'message' && last.message.role === 'assistant' && last.message.runId === activeRun.id)
  }, [activeRun, rows])

  useEffect(() => {
    stickBottom.current = true
    setShowJump(false)
  }, [sessionId])

  useEffect(() => {
    const el = scroller.current
    if (!el || !stickBottom.current) return
    el.scrollTo({ top: el.scrollHeight, behavior: rows.length > 1 && tailLength === 0 ? 'smooth' : 'auto' })
  }, [rows.length, tailLength, showThinking, sessionId])

  // 自动增高输入框（68px ~ 220px），兼顾单行利落与多行舒适编辑
  useEffect(() => {
    const el = inputRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(220, Math.max(68, el.scrollHeight))}px`
  }, [draft])

  function jumpToBottom() {
    const el = scroller.current
    if (!el) return
    stickBottom.current = true
    setShowJump(false)
    el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' })
  }

  function pickExample(text: string) {
    setDraft(text)
    window.requestAnimationFrame(() => inputRef.current?.focus())
  }

  async function send() {
    const text = draft.trim()
    if (!text || !sessionId || sending || activeRun || !connected) return
    setSending(true)
    setError('')
    try {
      await api(`/api/sessions/${sessionId}/messages`, { method: 'POST', body: JSON.stringify({ text }) })
      setDraft('')
      stickBottom.current = true
      setShowJump(false)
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

      <div
        className="stream"
        ref={scroller}
        onScroll={(e) => {
          const el = e.currentTarget
          const gap = el.scrollHeight - el.scrollTop - el.clientHeight
          stickBottom.current = gap < 96
          setShowJump(gap > 180)
        }}
      >
        {rows.length === 0 && <EmptyState onPick={pickExample} />}
        {rows.map((row) => {
          if (row.kind === 'message') {
            const streaming = Boolean(
              activeRun && row.message.role === 'assistant' && row.message.runId === activeRun.id && row === rows[rows.length - 1],
            )
            return <MessageRow key={row.key} message={row.message} streaming={streaming} />
          }
          if (row.kind === 'tool') return <ToolRow key={row.key} tool={row.tool} />
          return <ApprovalRow key={row.key} approval={row.approval} />
        })}
        {showThinking && (
          <div className="thinking-row" aria-live="polite">
            <span className="agent-mark">◈</span>
            <span>主控正在调度</span>
            <span className="thinking-dots" aria-hidden="true">
              <i />
              <i />
              <i />
            </span>
          </div>
        )}
      </div>

      <div className="composer-wrap">
        {showJump && (
          <button className={`jump-bottom${activeRun ? ' is-live' : ''}`} onClick={jumpToBottom}>
            {activeRun && <span className="pulse" />}
            <IconArrowDown size={13} />
            <span>{activeRun ? '正在输出 · 回到底部' : '回到底部'}</span>
          </button>
        )}
        {!connected && (
          <div className="offline-banner" role="status">
            <span className="dot dot-off" />
            <span>与守护进程断开连接，正在自动重连…</span>
          </div>
        )}
        {setup && (
          <button className="setup-banner" onClick={() => openSettings(setup.section)}>
            <span>{setup.text}</span>
            <span className="setup-go">去设置 →</span>
          </button>
        )}
        {error && <div className="composer-error">{error}</div>}
        <div className="composer">
          <textarea
            ref={inputRef}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) {
                e.preventDefault()
                void send()
              }
            }}
            placeholder={
              !connected
                ? '等待重新连接守护进程…'
                : activeRun
                  ? '执行中…可以停止，或等这一轮结束'
                  : '说清楚你要做什么。主控会建任务、选执行者，然后派下去。'
            }
            rows={2}
          />
          <div className="composer-foot">
            <span className="hint">Enter 发送 · Shift+Enter 换行 · ⌘, 设置</span>
            <button
              className="send-btn"
              onClick={() => void send()}
              disabled={!draft.trim() || sending || !!activeRun || !connected}
            >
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

function MessageRow({ message, streaming }: { message: Message; streaming: boolean }) {
  const [copied, setCopied] = useState(false)
  const isUser = message.role === 'user'
  const isWorker = message.agent === 'worker'

  async function copyText() {
    try {
      await navigator.clipboard.writeText(message.text)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1600)
    } catch {
      // 非安全上下文下剪贴板可能不可用
    }
  }

  return (
    <article className={`msg ${isUser ? 'msg-user' : 'msg-bot'}${isWorker ? ' msg-worker' : ''}${streaming ? ' is-streaming' : ''}`}>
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
        <button
          className={`msg-copy${copied ? ' is-copied' : ''}`}
          onClick={() => void copyText()}
          title={copied ? '已复制' : '复制内容'}
          aria-label={copied ? '已复制' : '复制内容'}
        >
          {copied ? <IconCheck size={11} /> : <IconCopy size={11} />}
          <span>{copied ? '已复制' : '复制'}</span>
        </button>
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
  const notify = useStore((s) => s.notify)

  async function decide(decision: 'approved' | 'denied') {
    if (busy) return
    setBusy(true)
    try {
      await api(`/api/approvals/${approval.id}`, { method: 'POST', body: JSON.stringify({ decision }) })
    } catch (err) {
      notify('error', err instanceof Error ? err.message : '审批提交失败')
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
