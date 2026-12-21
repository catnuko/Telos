import { useEffect, useMemo, useRef, useState } from 'react'
import type {
  Approval,
  Attachment,
  BudgetPreset,
  Message,
  ModelProtocol,
  Run,
  Session,
  SettingsState,
  ToolCallRecord,
} from '../../shared/protocol'
import { api, clock } from '../api'
import { splitMainAndSideSessions, useStore } from '../store'
import { TelosCompanion, useCompanionMood } from './Companion'
import {
  IconAlert,
  IconArrowDown,
  IconBolt,
  IconCheck,
  IconCheckCircle,
  IconChevron,
  IconCopy,
  IconEqualMenu,
  IconPaperclip,
  IconSend,
  IconSpinner,
  IconStop,
  IconX,
  TelosOrb,
} from './Icons'
import { Markdown } from './Markdown'

const TOOL_LABELS: Record<string, string> = {
  memory_read: '查阅个人记忆',
  memory_write: '记住关键信息',
  memory_search: '检索记忆档案',
  skill_read: '查看已学流程',
  task_create: '建任务',
  task_update: '更新目标状态',
  task_list: '查看当前目标',
  resource_list: '查看设备与能力',
  spawn_subagents: '并行/跨设备子任务',
  delegate_task: '分配资源并执行',
  bash: '运行本机命令',
  shell_exec: '运行本机命令',
  fs_list: '浏览文件夹',
  fs_read: '读取文件',
  fs_write: '写入文件',
  web_fetch: '抓取网页',
  browser_open: '浏览器访问网页',
  browser_act: '浏览器页面交互',
  browser_screenshot: '网页截图',
  mcp_list_tools: '查看外部工具',
  mcp_call: '调用外部服务/设备',
  schedule_create: '创建定时任务',
  schedule_list: '查看定时任务',
  schedule_update: '更新定时任务',
  schedule_delete: '删除定时任务',
}

const BUDGET_PRESETS: Array<{ value: BudgetPreset; label: string; desc: string }> = [
  { value: 'saver', label: '省钱', desc: '优先用快档模型，步骤尽量少。' },
  { value: 'balanced', label: '均衡', desc: '按任务难度分配快档与强档模型。' },
  { value: 'max', label: '全力', desc: '优先用强档模型，效果最好，花费也最高。' },
]

const TIER_TEXT: Record<string, string> = {
  fast: '快档',
  balanced: '均衡档',
  strong: '强档',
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
  const meta = useStore((s) => s.meta)
  const assistantName = useStore((s) => s.assistantName)
  const setActive = useStore((s) => s.setActive)
  const openAssistantSheet = useStore((s) => s.openAssistantSheet)
  const openSettings = useStore((s) => s.openSettings)
  const toggleMobileDrawer = useStore((s) => s.toggleMobileDrawer)
  const toggleSidebarCollapsed = useStore((s) => s.toggleSidebarCollapsed)
  const liveBrowser = useStore((s) => s.liveBrowser)
  const setComposerFocused = useStore((s) => s.setComposerFocused)
  const notify = useStore((s) => s.notify)

  const [draft, setDraft] = useState('')
  const [pendingAttachments, setPendingAttachments] = useState<Attachment[]>([])
  const [uploadingCount, setUploadingCount] = useState(0)
  const [dragging, setDragging] = useState(false)
  const [error, setError] = useState('')
  const [sending, setSending] = useState(false)
  const [switchingBudget, setSwitchingBudget] = useState(false)
  const [budgetSheetOpen, setBudgetSheetOpen] = useState(false)
  const [showJump, setShowJump] = useState(false)
  const scroller = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const blurTimerRef = useRef<number | undefined>(undefined)
  const touchStartYRef = useRef<number | null>(null)
  const stickBottom = useRef(true)
  const { mood: companionMood, isCelebrating } = useCompanionMood()

  const { mainSession } = useMemo(() => splitMainAndSideSessions(sessions), [sessions])
  const session = sessions.find((s) => s.id === sessionId) ?? null
  const isSideChat = Boolean(session && mainSession && session.id !== mainSession.id)

  const pendingApprovalsCount = useMemo(
    () => Object.values(approvals).filter((a) => a.status === 'pending').length,
    [approvals],
  )

  const hasOtherThreadAlert = useMemo(() => {
    const otherPending = Object.values(approvals).some((a) => a.status === 'pending' && a.sessionId !== sessionId)
    const otherRunning = Object.values(runs).some(
      (r) => r.agent === 'dispatcher' && r.status === 'running' && r.sessionId !== sessionId,
    )
    return otherPending || otherRunning
  }, [approvals, runs, sessionId])

  const currentPreset: BudgetPreset = settings?.budgetPreset ?? meta?.budgetPreset ?? 'balanced'
  const currentPresetLabel = BUDGET_PRESETS.find((p) => p.value === currentPreset)?.label ?? '均衡'
  const needsSetup = Boolean(settings && !settings.ready)
  const isBrowserActive = Boolean(liveBrowser?.active)
  const isUserTakeover = liveBrowser?.controlMode === 'user'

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

  useEffect(
    () => () => {
      window.clearTimeout(blurTimerRef.current)
      setComposerFocused(false)
    },
    [setComposerFocused],
  )

  useEffect(() => {
    const el = scroller.current
    if (!el || !stickBottom.current) return
    el.scrollTo({ top: el.scrollHeight, behavior: rows.length > 1 && tailLength === 0 ? 'smooth' : 'auto' })
  }, [rows.length, tailLength, showThinking, sessionId])

  useEffect(() => {
    const el = inputRef.current
    if (!el) return
    el.style.height = 'auto'
    const cap = window.innerWidth <= 800 ? 132 : 200
    const floor = 36
    el.style.height = `${Math.min(cap, Math.max(floor, el.scrollHeight))}px`
  }, [draft])

  function jumpToBottom() {
    const el = scroller.current
    if (!el) return
    stickBottom.current = true
    setShowJump(false)
    el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' })
  }

  async function pickExample(id: string, text: string) {
    if (id === 'side') {
      try {
        const created = await api<Session>('/api/sessions', {
          method: 'POST',
          body: JSON.stringify({ title: '开源笔记同步调研' }),
        })
        setActive(created.id)
        setDraft('调研三款开源的笔记同步方案，对比优缺点')
        window.requestAnimationFrame(() => inputRef.current?.focus())
        return
      } catch {
        // fallback to draft
      }
    }
    setDraft(text)
    window.requestAnimationFrame(() => inputRef.current?.focus())
  }

  async function switchBudget(preset: BudgetPreset) {
    setBudgetSheetOpen(false)
    if (switchingBudget || preset === currentPreset) return
    setSwitchingBudget(true)
    try {
      const next = await api<SettingsState>('/api/settings', {
        method: 'POST',
        body: JSON.stringify({ budgetPreset: preset }),
      })
      useStore.getState().setSettings(next)
      const currentMeta = useStore.getState().meta
      if (currentMeta) {
        useStore.setState({ meta: { ...currentMeta, budgetPreset: next.budgetPreset } })
      }
      const label = BUDGET_PRESETS.find((p) => p.value === preset)?.label ?? preset
      notify('info', `预算档位：${label}`)
    } catch (err) {
      notify('error', err instanceof Error ? err.message : '切换档位失败')
    } finally {
      setSwitchingBudget(false)
    }
  }

  async function uploadFiles(fileList: FileList | File[]) {
    const files = Array.from(fileList)
    if (!files.length) return
    setUploadingCount((c) => c + files.length)
    setError('')
    try {
      for (const file of files) {
        if (file.size > 10 * 1024 * 1024) {
          notify('warn', `「${file.name}」超过 10 MB 上限，已跳过`)
          continue
        }
        const dataUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader()
          reader.onload = () => resolve(String(reader.result ?? ''))
          reader.onerror = () => reject(new Error(`读取文件失败：${file.name}`))
          reader.readAsDataURL(file)
        })
        const uploaded = await api<Attachment>('/api/attachments', {
          method: 'POST',
          body: JSON.stringify({
            name: file.name || `clipboard-${Date.now()}.png`,
            mimeType: file.type || 'application/octet-stream',
            dataBase64: dataUrl,
          }),
        })
        setPendingAttachments((prev) => [...prev, uploaded])
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '上传附件失败')
    } finally {
      setUploadingCount((c) => Math.max(0, c - files.length))
    }
  }

  async function send() {
    const text = draft.trim()
    if ((!text && pendingAttachments.length === 0) || !sessionId || sending || uploadingCount > 0 || activeRun || !connected) return
    if (needsSetup) {
      openSettings('models')
      return
    }
    setSending(true)
    setError('')
    try {
      await api(`/api/sessions/${sessionId}/messages`, {
        method: 'POST',
        body: JSON.stringify({
          text,
          ...(pendingAttachments.length > 0 ? { attachmentIds: pendingAttachments.map((a) => a.id) } : {}),
        }),
      })
      setDraft('')
      setPendingAttachments([])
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

  const canSend = Boolean((draft.trim() || pendingAttachments.length > 0) && !sending && uploadingCount === 0 && connected)

  function handleMenuClick() {
    if (window.innerWidth <= 860) {
      toggleMobileDrawer('sidebar')
    } else {
      toggleSidebarCollapsed()
    }
  }

  const dotClass = !connected || needsSetup
    ? 'is-off'
    : pendingApprovalsCount > 0 || isUserTakeover
      ? 'is-warn'
      : ''

  return (
    <main className="main chat-screen">
      {/* 对话顶栏：左菜单、正中小海豚、右侧对称留白（严格对齐 Open Design 原型） */}
      <header className="navbar-chat">
        <div className="navbar-lead">
          <button
            type="button"
            className="icon-btn"
            id="chat-menu"
            onClick={handleMenuClick}
            title="打开对话列表"
            aria-label="打开对话列表"
          >
            <IconEqualMenu size={22} />
            {hasOtherThreadAlert && <span className="menu-dot" />}
          </button>
        </div>

        <button
          type="button"
          className={`mascot muse-center-avatar mood-${companionMood}`}
          onClick={() => openAssistantSheet()}
          title={`${assistantName} · 打开助手面板`}
          aria-label={`${assistantName}，打开助手设置`}
        >
          <span className="mascot-ring muse-center-avatar-ring">
            <TelosCompanion mood={companionMood} size={50} />
            <span className={`mascot-dot ${dotClass}${isBrowserActive ? ' is-browser' : ''}`} />
          </span>
          <span className="mascot-name muse-center-name-pill">{assistantName}</span>
        </button>

        <div className="navbar-trail">
          {needsSetup ? (
            <button type="button" className="chip-btn is-accent" onClick={() => openSettings('models')}>
              连接大脑
            </button>
          ) : (
            <span className="icon-btn nav-pad" aria-hidden="true" />
          )}
        </div>
      </header>

      <div
        className="stream chat-scroll"
        ref={scroller}
        onTouchStart={(e) => {
          if (e.touches.length === 1) touchStartYRef.current = e.touches[0]!.clientY
        }}
        onTouchMove={(e) => {
          if (document.activeElement !== inputRef.current || touchStartYRef.current === null || e.touches.length !== 1) return
          const dy = e.touches[0]!.clientY - touchStartYRef.current
          if (dy > 32) {
            touchStartYRef.current = null
            inputRef.current?.blur()
          }
        }}
        onClick={(e) => {
          if (document.activeElement !== inputRef.current) return
          if (window.getSelection()?.toString()) return
          const target = e.target
          if (target instanceof Element && target.closest('a, button, input, textarea, select, summary, [role="button"]')) {
            return
          }
          inputRef.current?.blur()
        }}
        onScroll={(e) => {
          const el = e.currentTarget
          const gap = el.scrollHeight - el.scrollTop - el.clientHeight
          stickBottom.current = gap < 96
          setShowJump(gap > 180)
        }}
      >
        <div className="chat-container">
          {isSideChat && rows.length > 0 && (
            <div className="msg-meta-row">
              <span className="meta-chip">旁聊 · {session?.title ?? '新旁聊'}</span>
            </div>
          )}

          {rows.length === 0 && (
            <EmptyState
              isSideChat={isSideChat}
              needsSetup={needsSetup}
              assistantName={assistantName}
              onPick={(id, text) => void pickExample(id, text)}
              onConnect={(proto) => openSettings('models', proto)}
            />
          )}

          {rows.length > 0 && (
            <div className="timeline">
              {rows.map((row, idx) => {
                if (row.kind === 'message') {
                  const isLastRow = idx === rows.length - 1
                  const streaming = Boolean(
                    activeRun && row.message.role === 'assistant' && row.message.runId === activeRun.id && isLastRow,
                  )
                  const celebrateLatest = Boolean(
                    !activeRun && isCelebrating && row.message.role === 'assistant' && isLastRow,
                  )
                  return (
                    <MessageRow
                      key={row.key}
                      message={row.message}
                      streaming={streaming}
                      celebrating={celebrateLatest}
                      assistantName={assistantName}
                    />
                  )
                }
                if (row.kind === 'tool') return <ToolRow key={row.key} tool={row.tool} />
                return <ApprovalRow key={row.key} approval={row.approval} />
              })}
            </div>
          )}

          {showThinking && (
            <div className="thinking-row-wrap">
              <div className="thinking-row" aria-live="polite">
                <TelosCompanion mood="thinking" size={28} />
                <span>正在思考并规划资源</span>
                <span className="thinking-dots" aria-hidden="true">
                  <i />
                  <i />
                  <i />
                </span>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* 底部输入栏：严格还原设计稿圆角卡片、回形针、闪电档位芯片与圆形上箭头发送按钮 */}
      <footer className="composer-wrap">
        <div className="composer-container">
          {showJump && (
            <button type="button" className={`jump-bottom${activeRun ? ' is-live' : ''}`} onClick={jumpToBottom}>
              {activeRun && <span className="pulse" />}
              <IconArrowDown size={13} />
              <span>{activeRun ? '正在输出 · 回到底部' : '回到底部'}</span>
            </button>
          )}
          {!connected && (
            <div className="offline-banner" role="status">
              <span className="dot dot-off" />
              <span>本地服务暂时断开，正在自动重连…</span>
            </div>
          )}
          {needsSetup && rows.length > 0 && (
            <button type="button" className="setup-banner" onClick={() => openSettings('models')}>
              <span>还没有连接可用的模型。添加一个 OpenAI 或 Anthropic 兼容接口即可继续。</span>
              <span className="setup-go">去连接 →</span>
            </button>
          )}
          {error && <div className="composer-error">{error}</div>}

          {(pendingAttachments.length > 0 || uploadingCount > 0) && (
            <div className="attach-chips">
              {pendingAttachments.map((att) => (
                <div key={att.id} className="attach-chip">
                  {att.kind === 'image' ? (
                    <img src={att.url} alt={att.name} className="attach-thumb" />
                  ) : (
                    <IconPaperclip size={14} />
                  )}
                  <span className="attach-name">{att.name}</span>
                  <button
                    type="button"
                    className="attach-rm"
                    onClick={() => setPendingAttachments((prev) => prev.filter((x) => x.id !== att.id))}
                    aria-label="移除附件"
                  >
                    <IconX size={13} />
                  </button>
                </div>
              ))}
              {uploadingCount > 0 && <span className="attach-uploading">正在上传 {uploadingCount} 个附件…</span>}
            </div>
          )}

          <div
            className={`composer-box${dragging ? ' is-dragging' : ''}`}
            onDragOver={(e) => {
              e.preventDefault()
              if (!dragging) setDragging(true)
            }}
            onDragLeave={(e) => {
              if (e.currentTarget === e.target) setDragging(false)
            }}
            onDrop={(e) => {
              e.preventDefault()
              setDragging(false)
              if (e.dataTransfer.files?.length) void uploadFiles(e.dataTransfer.files)
            }}
          >
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept="image/*,.pdf,.txt,.md,.csv,.json,.xlsx,.docx,.py,.ts,.tsx,.js,.log,.yaml,.yml"
              style={{ display: 'none' }}
              onChange={(e) => {
                if (e.target.files?.length) void uploadFiles(e.target.files)
                e.target.value = ''
              }}
            />
            <textarea
              ref={inputRef}
              className="composer-input"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onFocus={() => {
                window.clearTimeout(blurTimerRef.current)
                setComposerFocused(true)
                if (stickBottom.current) {
                  window.setTimeout(() => {
                    scroller.current?.scrollTo({ top: scroller.current.scrollHeight })
                  }, 120)
                }
              }}
              onBlur={() => {
                window.clearTimeout(blurTimerRef.current)
                setComposerFocused(false)
              }}
              onPaste={(e) => {
                const items = Array.from(e.clipboardData?.items ?? [])
                const pastedFiles = items
                  .filter((it) => it.kind === 'file')
                  .map((it) => it.getAsFile())
                  .filter((f): f is File => f !== null)
                if (pastedFiles.length > 0) {
                  e.preventDefault()
                  void uploadFiles(pastedFiles)
                }
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) {
                  e.preventDefault()
                  void send()
                }
              }}
              placeholder={
                !connected
                  ? '先连接本地服务…'
                  : needsSetup
                    ? '先连接大脑，才能开始对话'
                    : isSideChat
                      ? '继续说，或补充一句'
                      : `把一件事交给${assistantName}`
              }
              rows={1}
            />
            <div className="composer-tools">
              <button
                type="button"
                className="icon-btn composer-icon-btn"
                onClick={() => fileInputRef.current?.click()}
                disabled={!connected || uploadingCount > 0}
                title="添加附件"
                aria-label="添加附件"
              >
                <IconPaperclip size={20} />
              </button>

              <div className="budget-pop-anchor">
                <button
                  type="button"
                  className="chip-btn"
                  onClick={() => setBudgetSheetOpen((v) => !v)}
                  disabled={!connected || switchingBudget}
                  aria-label={`预算档位：${currentPresetLabel}档，点按切换`}
                >
                  <IconBolt size={14} />
                  <span>{currentPresetLabel}</span>
                </button>
                {budgetSheetOpen && (
                  <>
                    <div className="pop-scrim" onClick={() => setBudgetSheetOpen(false)} />
                    <div className="budget-popover" role="radiogroup" aria-label="预算档位">
                      <div className="sheet-grip mobile-only-grip" aria-hidden="true" />
                      <p className="budget-pop-note">档位决定分配给每件事的模型能力与步数上限。</p>
                      <div className="od-group">
                        {BUDGET_PRESETS.map((b) => (
                          <button
                            key={b.value}
                            type="button"
                            role="radio"
                            aria-checked={currentPreset === b.value}
                            className="od-row row-button"
                            onClick={() => void switchBudget(b.value)}
                          >
                            <span className="row-main">
                              <span className="row-title is-strong">{b.label}档</span>
                              <span className="row-sub">{b.desc}</span>
                            </span>
                            {currentPreset === b.value && (
                              <span className="row-trail is-accent">
                                <IconCheck size={18} />
                              </span>
                            )}
                          </button>
                        ))}
                      </div>
                    </div>
                  </>
                )}
              </div>

              <span className="composer-spacer" />

              {activeRun ? (
                <button
                  type="button"
                  className="send-circle-btn is-stop"
                  onClick={() => void cancelRun()}
                  aria-label="停止生成"
                  title="停止生成"
                >
                  <IconStop size={15} />
                </button>
              ) : (
                <button
                  type="button"
                  className="send-circle-btn"
                  onClick={() => void send()}
                  disabled={!canSend}
                  aria-label="发送"
                  title="发送"
                >
                  <IconSend size={18} />
                </button>
              )}
            </div>
          </div>
        </div>
      </footer>
    </main>
  )
}

function EmptyState({
  isSideChat,
  needsSetup,
  assistantName,
  onPick,
  onConnect,
}: {
  isSideChat: boolean
  needsSetup: boolean
  assistantName: string
  onPick: (id: string, text: string) => void
  onConnect: (protocol: ModelProtocol) => void
}) {
  const examples = [
    { id: 'task', tag: '任务', text: '统计工作区里最近一周改过的文件，并生成摘要' },
    ...(!isSideChat ? [{ id: 'side', tag: '旁聊', text: '开个旁聊，调研三款开源的笔记同步方案' }] : []),
    { id: 'browser', tag: '浏览', text: '用浏览器打开 Hacker News 首页，挑出今天最值得看的 5 条技术讨论' },
    { id: 'schedule', tag: '定时', text: '创建一个每天早上 9 点的定时任务，汇总待办清单写成晨报' },
  ]

  return (
    <div className="empty is-chat">
      <div className="welcome">
        <h2 className="welcome-title">{isSideChat ? '这是一个旁聊' : '今天想把什么事交给我？'}</h2>
        <p className="welcome-text">
          {isSideChat
            ? '只聊这一件事。过程和结果都留在这里，不会挤进主聊天。'
            : `说出目标就行。涉及改动或超预算时，${assistantName}会先问你；想单独跟进一件事，点左上菜单开个「旁聊」就好。`}
        </p>
        {!needsSetup && (
          <div className="examples" role="group" aria-label="试试这样说">
            {examples.map((ex) => (
              <button
                key={ex.id}
                type="button"
                className="example"
                onClick={() => onPick(ex.id, ex.text)}
              >
                <span className="example-tag">{ex.tag}</span>
                <span className="example-text">{ex.text}</span>
              </button>
            ))}
          </div>
        )}
      </div>

      {needsSetup && (
        <div className="connect-card">
          <h3>先为 Telos 接上大脑</h3>
          <p>支持 OpenAI 兼容接口、Anthropic 兼容接口和本地 Ollama。密钥通过系统钥匙串加密保存在你自己的电脑上。</p>
          <div className="connect-card-actions">
            <button type="button" className="btn-primary btn-block" onClick={() => onConnect('openai')}>
              连接大脑
            </button>
            <button type="button" className="btn-secondary btn-block" onClick={() => onConnect('anthropic')}>
              连接 Anthropic 接口
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

function MessageRow({
  message,
  streaming,
  celebrating = false,
  assistantName,
}: {
  message: Message
  streaming: boolean
  celebrating?: boolean
  assistantName: string
}) {
  const [copied, setCopied] = useState(false)
  const isUser = message.role === 'user'
  const isWorker = message.agent === 'worker'

  async function copyText() {
    try {
      await navigator.clipboard.writeText(message.text)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1600)
    } catch {
      // ignore clipboard errors
    }
  }

  if (isUser) {
    return (
      <article className="msg msg-user">
        {message.attachments && message.attachments.length > 0 && (
          <div className="msg-attachments">
            {message.attachments.map((att) =>
              att.kind === 'image' ? (
                <a key={att.id} href={att.url} target="_blank" rel="noreferrer" className="msg-att-img" title={att.name}>
                  <img src={att.url} alt={att.name} loading="lazy" />
                </a>
              ) : (
                <a key={att.id} href={att.url} target="_blank" rel="noreferrer" className="msg-att-file" title={att.workspacePath}>
                  <span>{att.name}</span>
                  <em>{Math.max(1, Math.round(att.size / 1024))} KB</em>
                </a>
              ),
            )}
          </div>
        )}
        {message.text && <p className="plain">{message.text}</p>}
      </article>
    )
  }

  return (
    <article className={`msg msg-assistant${isWorker ? ' msg-worker' : ''}${streaming ? ' is-streaming' : ''}`}>
      <div className="msg-lead">
        {streaming ? (
          <TelosCompanion mood="talking" size={28} />
        ) : celebrating ? (
          <TelosCompanion mood="happy" size={28} />
        ) : (
          <TelosOrb size={28} />
        )}
      </div>
      <div className="msg-content">
        <div className="msg-head-line">
          <span className="msg-author">{isWorker ? '执行回报' : assistantName}</span>
          <span className="msg-time">{clock(message.createdAt)}</span>
          <button
            type="button"
            className={`msg-copy${copied ? ' is-copied' : ''}`}
            onClick={() => void copyText()}
            title={copied ? '已复制' : '复制内容'}
            aria-label={copied ? '已复制' : '复制内容'}
          >
            {copied ? <IconCheck size={12} /> : <IconCopy size={12} />}
            <span>{copied ? '已复制' : '复制'}</span>
          </button>
        </div>
        <div className="msg-body">
          {message.text && <Markdown text={message.text} />}
        </div>
      </div>
    </article>
  )
}

function ToolRow({ tool }: { tool: ToolCallRecord }) {
  const [open, setOpen] = useState(false)
  const setLiveWorkspaceOpen = useStore((s) => s.setLiveWorkspaceOpen)

  const args = (tool.args ?? {}) as Record<string, unknown>
  const isBrowserTool = tool.name === 'browser_open' || tool.name === 'browser_act' || tool.name === 'browser_screenshot'
  const summary = (() => {
    if (tool.name === 'delegate_task') {
      const parts: string[] = []
      if (typeof args.modelTier === 'string') parts.push(TIER_TEXT[args.modelTier] ?? args.modelTier)
      if (typeof args.maxSteps === 'number') parts.push(`上限 ${args.maxSteps} 步`)
      if (typeof args.rationale === 'string' && args.rationale) parts.push(args.rationale)
      else if (typeof args.objective === 'string') parts.push(args.objective)
      return parts.join(' · ')
    }
    return (
      (typeof args.objective === 'string' && args.objective) ||
      (typeof args.title === 'string' && args.title) ||
      (typeof args.command === 'string' && args.command) ||
      (typeof args.path === 'string' && args.path) ||
      (typeof args.url === 'string' && args.url) ||
      (typeof args.text === 'string' && args.text) ||
      (typeof args.id === 'string' && args.id) ||
      ''
    )
  })()

  return (
    <div className={`tool tool-${tool.status}`}>
      <div className="tool-head-wrap">
        <button type="button" className="tool-head" onClick={() => setOpen((v) => !v)}>
          <span className={`tool-ico is-${tool.status}`}>
            {tool.status === 'running' ? (
              <IconSpinner size={17} className="spin" />
            ) : tool.status === 'ok' ? (
              <IconCheckCircle size={17} />
            ) : (
              <IconAlert size={17} />
            )}
          </span>
          <span className="tool-name">{TOOL_LABELS[tool.name] ?? tool.name}</span>
          {summary && <span className="tool-summary">{String(summary).slice(0, 88)}</span>}
          {tool.durationMs != null && <span className="tool-ms">{tool.durationMs}ms</span>}
          <span className="tool-tail">
            <IconChevron size={14} className={open ? 'rot' : ''} />
          </span>
        </button>
        {isBrowserTool && (
          <button
            type="button"
            className="tool-live-link"
            onClick={() => setLiveWorkspaceOpen(true, 'browser')}
          >
            查看画面 →
          </button>
        )}
      </div>
      {open && (
        <div className="tool-detail">
          <div className="tool-block">
            <span className="tool-label">参数</span>
            <pre>{JSON.stringify(tool.args, null, 2)}</pre>
          </div>
          {(tool.result || tool.error) && (
            <div className="tool-block">
              <span className="tool-label">{tool.error ? '错误' : '结果'}</span>
              <pre>{tool.error ?? tool.result}</pre>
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

  const meta = (() => {
    if (approval.tool === 'resource_allocation') {
      return {
        badge: '超出预算先问你',
        approveLabel: '同意升级',
        denyLabel: '按原档位继续',
      }
    }
    if (approval.tool === 'bash' || approval.tool === 'shell_exec') {
      return { badge: '运行本机命令', approveLabel: '允许', denyLabel: '拒绝' }
    }
    if (approval.tool === 'fs_write') {
      return { badge: '写文件确认', approveLabel: '允许', denyLabel: '拒绝' }
    }
    return { badge: '等你确认', approveLabel: '允许', denyLabel: '拒绝' }
  })()

  return (
    <div className="approval-card">
      <div className="approval-tag">
        <IconAlert size={15} />
        <span>{meta.badge}</span>
      </div>
      <strong className="approval-title">{approval.title}</strong>
      {approval.detail && <pre className="approval-detail">{approval.detail}</pre>}
      <div className="approval-actions">
        <button type="button" className="btn-secondary" disabled={busy} onClick={() => void decide('denied')}>
          {meta.denyLabel}
        </button>
        <button type="button" className="btn-primary" disabled={busy} onClick={() => void decide('approved')}>
          {meta.approveLabel}
        </button>
      </div>
    </div>
  )
}

export function useRunLabel(run: Run | null): string {
  if (!run) return '空闲'
  return run.status
}
