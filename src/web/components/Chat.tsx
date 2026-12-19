import { useEffect, useMemo, useRef, useState } from 'react'
import type {
  Approval,
  Attachment,
  BudgetPreset,
  Message,
  ModelProtocol,
  Run,
  SettingsState,
  ToolCallRecord,
} from '../../shared/protocol'
import { api, clock } from '../api'
import { useStore } from '../store'
import { COMPANION_MOOD_LABEL, TelosCompanion, useCompanionMood, type CompanionMood } from './Companion'
import {
  IconArrowDown,
  IconCheck,
  IconChevron,
  IconCopy,
  IconMenu,
  IconPaperclip,
  IconSend,
  IconSettings,
  IconStop,
  IconTerminal,
  IconX,
  TelosOrb,
} from './Icons'
import { LiveWorkspace } from './LiveWorkspace'
import { Markdown } from './Markdown'

const TOOL_LABELS: Record<string, string> = {
  skill_read: '查看已学流程',
  task_create: '记录新事务',
  task_update: '更新事务状态',
  task_list: '查看当前事务',
  resource_list: '盘点可用能力',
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

const BUDGET_PRESETS: Array<{ value: BudgetPreset; label: string; hint: string }> = [
  { value: 'saver', label: '省钱', hint: '优先快速低成本模型，最多 6 步' },
  { value: 'balanced', label: '均衡', hint: '日常推荐，均衡模型，最多 12 步' },
  { value: 'max', label: '全力', hint: '允许直接调用强力模型，最多 24 步' },
]

const TIER_TEXT: Record<string, string> = {
  fast: '快速档',
  balanced: '均衡档',
  strong: '强力档',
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
  const openSettings = useStore((s) => s.openSettings)
  const setActiveSpace = useStore((s) => s.setActiveSpace)
  const toggleMobileDrawer = useStore((s) => s.toggleMobileDrawer)
  const liveBrowser = useStore((s) => s.liveBrowser)
  const liveWorkspaceOpen = useStore((s) => s.liveWorkspaceOpen)
  const toggleLiveWorkspace = useStore((s) => s.toggleLiveWorkspace)
  const setComposerFocused = useStore((s) => s.setComposerFocused)
  const notify = useStore((s) => s.notify)

  const [draft, setDraft] = useState('')
  const [pendingAttachments, setPendingAttachments] = useState<Attachment[]>([])
  const [uploadingCount, setUploadingCount] = useState(0)
  const [dragging, setDragging] = useState(false)
  const [error, setError] = useState('')
  const [sending, setSending] = useState(false)
  const [switchingBudget, setSwitchingBudget] = useState(false)
  const [showJump, setShowJump] = useState(false)
  const scroller = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const blurTimerRef = useRef<number | undefined>(undefined)
  const stickBottom = useRef(true)
  const { mood: companionMood, isCelebrating, triggerHappy } = useCompanionMood()

  const session = sessions.find((s) => s.id === sessionId) ?? null
  const pendingApprovals = useMemo(
    () => Object.values(approvals).filter((a) => a.status === 'pending').length,
    [approvals],
  )
  const currentPreset: BudgetPreset = settings?.budgetPreset ?? meta?.budgetPreset ?? 'balanced'
  const needsSetup = Boolean(settings && !settings.ready)
  const isBrowserActive = Boolean(liveBrowser?.active)
  const isUserTakeover = liveBrowser?.controlMode === 'user'

  const activeRun = useMemo(() => {
    const list = Object.values(runs).filter(
      (r) => r.sessionId === sessionId && r.agent === 'dispatcher' && r.status === 'running',
    )
    return list[list.length - 1] ?? null
  }, [runs, sessionId])

  const runningToolLabel = useMemo(() => {
    const activeTools = Object.values(tools)
      .filter((t) => t.sessionId === sessionId && t.status === 'running')
      .sort((a, b) => b.seq - a.seq)
    const top = activeTools[0]
    if (!top) return ''
    return TOOL_LABELS[top.name] ?? top.name
  }, [tools, sessionId])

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
    const cap = window.innerWidth <= 800 ? 116 : 220
    const floor = window.innerWidth <= 800 ? 48 : 64
    el.style.height = `${Math.min(cap, Math.max(floor, el.scrollHeight))}px`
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

  async function switchBudget(preset: BudgetPreset) {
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
      notify('info', `已切换为「${label}」资源档位`)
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

  const companionSubtitle = useMemo(() => {
    if (isUserTakeover) return '你已接管实时浏览器，操作完点右侧可交还给我'
    if (runningToolLabel) return `正在执行：${runningToolLabel}…`
    if (activeRun) return `正在推进目标 · 第 ${activeRun.stepCount || 1} 步`
    if (isBrowserActive && liveBrowser?.url) {
      try {
        return `浏览器在线 · ${new URL(liveBrowser.url).host}`
      } catch {
        return '实时浏览器已就绪'
      }
    }
    if (needsSetup) return '点击右侧设置连接模型大脑即可启程'
    return '随时陪伴在侧 · 轻点小海豚可互动'
  }, [isUserTakeover, runningToolLabel, activeRun, isBrowserActive, liveBrowser?.url, needsSetup])

  return (
    <main className="main">
      <header className="main-head">
        <button
          className="mobile-nav-btn mobile-nav-left"
          onClick={() => toggleMobileDrawer('sidebar')}
          title="切换对话线程"
          aria-label="切换对话线程"
        >
          <IconMenu size={16} />
        </button>
        <div className="main-title">
          <h1>{session?.title ?? '新对话'}</h1>
          <div className="main-sub">
            {activeRun ? (
              <span className="run-chip is-live">
                <span className="pulse" /> 正在推进目标 · 第 {activeRun.stepCount || 1} 步
              </span>
            ) : (
              <span className="run-chip">{needsSetup ? '等待接入大脑' : '随时待命'}</span>
            )}
          </div>
        </div>
        <div className="main-head-actions">
          {pendingApprovals > 0 && (
            <button className="approval-pill-btn" onClick={() => setActiveSpace('goals')}>
              待你确认 · {pendingApprovals}
            </button>
          )}
          {activeRun && (
            <button className="ghost-btn" onClick={cancelRun}>
              <IconStop size={12} /> 停止
            </button>
          )}
          <button
            className={`status-pill-btn${liveWorkspaceOpen || isUserTakeover ? ' is-live-ws' : ''}`}
            onClick={() => toggleLiveWorkspace()}
            title="打开或收起本机实时浏览器与终端视窗"
          >
            <span className={`live-ws-dot${isBrowserActive ? (isUserTakeover ? ' is-user' : ' is-on') : ''}`} />
            <IconTerminal size={13} />
            <span className="hide-mobile">
              {isUserTakeover ? '接管中' : liveWorkspaceOpen ? '收起视窗' : '本机视窗'}
            </span>
          </button>
          <button
            className={`status-pill-btn${needsSetup ? ' is-attn' : ''}`}
            onClick={() => openSettings('models')}
            title="打开设置（⌘,）"
          >
            <IconSettings size={14} />
            <span className="hide-mobile">{needsSetup ? '连接模型' : '设置'}</span>
          </button>
        </div>
      </header>

      <div className={`chat-stage${liveWorkspaceOpen ? ' has-live-ws' : ''}`}>
        <div className="chat-main-col">
          {rows.length > 0 && (
            <div className="companion-dock-wrap">
              <div className={`companion-dock mood-${companionMood}`}>
                <div className={`companion-dock-avatar mood-${companionMood}`}>
                  <TelosCompanion mood={companionMood} size={50} interactive onInteract={triggerHappy} />
                </div>
                <div className="companion-dock-info">
                  <div className="companion-dock-title">
                    <strong>Telos</strong>
                    <span className={`companion-mood-tag mood-${companionMood}`}>
                      <i className={`companion-mood-dot mood-${companionMood}`} />
                      {COMPANION_MOOD_LABEL[companionMood]}
                    </span>
                  </div>
                  <p className="companion-dock-sub">{companionSubtitle}</p>
                </div>
                <button
                  type="button"
                  className={`companion-ws-btn${liveWorkspaceOpen || isBrowserActive ? ' is-active' : ''}`}
                  onClick={() => toggleLiveWorkspace('browser')}
                >
                  <span className={`live-ws-dot${isBrowserActive ? (isUserTakeover ? ' is-user' : ' is-on') : ''}`} />
                  <span>{isUserTakeover ? '浏览器接管中' : liveWorkspaceOpen ? '隐藏浏览器' : '实时浏览器'}</span>
                </button>
              </div>
            </div>
          )}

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
            {rows.length === 0 && (
              <EmptyState
                needsSetup={needsSetup}
                mood={companionMood}
                onInteract={triggerHappy}
                onPick={pickExample}
                onConnect={(proto) => openSettings('models', proto)}
              />
            )}
            {rows.map((row, idx) => {
              if (row.kind === 'message') {
                const isLastRow = idx === rows.length - 1
                const streaming = Boolean(
                  activeRun && row.message.role === 'assistant' && row.message.runId === activeRun.id && isLastRow,
                )
                const celebrateLatest = Boolean(!activeRun && isCelebrating && row.message.role === 'assistant' && isLastRow)
                return (
                  <MessageRow
                    key={row.key}
                    message={row.message}
                    streaming={streaming}
                    celebrating={celebrateLatest}
                  />
                )
              }
              if (row.kind === 'tool') return <ToolRow key={row.key} tool={row.tool} />
              return <ApprovalRow key={row.key} approval={row.approval} />
            })}
            {showThinking && (
              <div className="thinking-row-wrap">
                <div className="thinking-row" aria-live="polite">
                  <TelosCompanion mood="thinking" size={30} />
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
                <span>本地服务暂时断开，正在自动重连…</span>
              </div>
            )}
            {needsSetup && rows.length > 0 && (
              <button className="setup-banner" onClick={() => openSettings('models')}>
                <span>还没有连接可用的模型。添加一个 OpenAI 或 Anthropic 兼容接口即可继续。</span>
                <span className="setup-go">去连接 →</span>
              </button>
            )}
            {error && <div className="composer-error">{error}</div>}
            <div
              className={`composer${dragging ? ' is-dragging' : ''}`}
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
              {(pendingAttachments.length > 0 || uploadingCount > 0) && (
                <div className="attach-strip">
                  {pendingAttachments.map((att) => (
                    <div key={att.id} className={`attach-chip${att.kind === 'image' ? ' is-img' : ''}`}>
                      {att.kind === 'image' ? (
                        <img src={att.url} alt={att.name} className="attach-thumb" />
                      ) : (
                        <span className="attach-file-icon">📄</span>
                      )}
                      <span className="attach-meta">
                        <strong title={att.name}>{att.name}</strong>
                        <em>{Math.max(1, Math.round(att.size / 1024))} KB</em>
                      </span>
                      <button
                        className="attach-rm"
                        onClick={() => setPendingAttachments((prev) => prev.filter((x) => x.id !== att.id))}
                        title="移除附件"
                        aria-label="移除附件"
                      >
                        <IconX size={12} />
                      </button>
                    </div>
                  ))}
                  {uploadingCount > 0 && <span className="attach-uploading">正在上传 {uploadingCount} 个文件…</span>}
                </div>
              )}
              <textarea
                ref={inputRef}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onFocus={() => {
                  window.clearTimeout(blurTimerRef.current)
                  setComposerFocused(true)
                  if (stickBottom.current) {
                    window.setTimeout(() => {
                      scroller.current?.scrollTo({ top: scroller.current.scrollHeight })
                    }, 120)
                    window.setTimeout(() => {
                      scroller.current?.scrollTo({ top: scroller.current.scrollHeight })
                    }, 340)
                  }
                }}
                onBlur={() => {
                  blurTimerRef.current = window.setTimeout(() => setComposerFocused(false), 120)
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
                    ? '等待重新连接本地服务…'
                    : needsSetup
                      ? '先点击上方连接一个模型接口，然后在这里交代任务…'
                      : activeRun
                        ? '助手正在处理中…可随时点右上角停止'
                        : '直接告诉我你想办什么事——支持拖入/粘贴截图与文档，复杂任务自动分配模型与工具。'
                }
                rows={2}
              />
              <div className="composer-foot">
                <div className="composer-left">
                  <button
                    className="attach-btn"
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    disabled={!connected || uploadingCount > 0}
                    title="上传图片或文件（支持拖拽与粘贴截图）"
                    aria-label="上传图片或文件"
                  >
                    <IconPaperclip size={15} />
                    <span className="hide-mobile">附件</span>
                  </button>
                  <div className="budget-pills" role="group" aria-label="资源预算档位">
                    {BUDGET_PRESETS.map((p) => (
                      <button
                        key={p.value}
                        className={`budget-pill${currentPreset === p.value ? ' is-on' : ''}`}
                        onClick={() => void switchBudget(p.value)}
                        disabled={switchingBudget || !connected}
                        title={p.hint}
                      >
                        {p.label}
                      </button>
                    ))}
                  </div>
                  <span className="hint hide-mobile">Enter 发送 · ⌘, 设置</span>
                </div>
                <button
                  className="send-btn"
                  onClick={() => void send()}
                  disabled={(!draft.trim() && pendingAttachments.length === 0) || sending || uploadingCount > 0 || !!activeRun || !connected}
                >
                  <IconSend size={15} />
                  发送
                </button>
              </div>
            </div>
          </div>
        </div>

        <LiveWorkspace />
      </div>
    </main>
  )
}

function EmptyState({
  needsSetup,
  mood,
  onInteract,
  onPick,
  onConnect,
}: {
  needsSetup: boolean
  mood: CompanionMood
  onInteract: () => void
  onPick: (text: string) => void
  onConnect: (protocol: ModelProtocol) => void
}) {
  const [hoverMood, setHoverMood] = useState<CompanionMood | null>(null)
  const stageMood: CompanionMood = hoverMood ?? mood
  const starters = [
    {
      icon: '🗂',
      title: '整理工作区文件',
      desc: '扫描目录结构、归类文档并给出整理方案',
      prompt: '帮我整理工作区里的文件，按类型和最近修改时间列一份清晰清单并给出整理建议',
    },
    {
      icon: '⚡',
      title: '运行脚本分析数据',
      desc: '交给极简 Bash 执行者自动统计与提炼重点',
      prompt: '写个简短脚本统计工作区里最近改动过的文件，并总结核心变化',
    },
    {
      icon: '🌐',
      title: '可视化网页浏览与接管',
      desc: '调用实时浏览器打开网页，你可随时在右侧视窗接管操作',
      prompt: '用浏览器打开 Hacker News 首页，帮我挑出今天最值得看的 5 条技术讨论',
    },
    {
      icon: '⏰',
      title: '设置后台定时早报',
      desc: '关掉应用也能按 Cron 周期自动在后台运行',
      prompt: '帮我创建一个每天早上 9 点的定时任务：检查工作区待办清单并给我生成一份简洁晨报',
    },
  ]
  return (
    <div className="empty muse-welcome">
      <div className="welcome-companion-stage">
        <div className={`welcome-orb-wrap mood-${stageMood}`}>
          <TelosCompanion mood={stageMood} size={138} interactive onInteract={onInteract} />
        </div>
        <button type="button" className="companion-mood-pill" onClick={onInteract}>
          <span className={`companion-mood-dot mood-${stageMood}`} />
          <span>{needsSetup && stageMood === 'sleeping' ? '等待接入大脑 · 点我唤醒' : COMPANION_MOOD_LABEL[stageMood]}</span>
        </button>
      </div>
      <h2>嗨，今天想把什么事交给我？</h2>
      <p>
        说出你的目标就行——数据 100% 留在你自己的电脑上。简单问题秒回，复杂事务我会自己分配合适的模型与工具去跑，涉及改动或超预算前一定会先问你。
      </p>

      {needsSetup ? (
        <div className="onboarding-card">
          <div className="onboarding-head">
            <span className="badge badge-warn">首次启程 · 1 分钟接通</span>
            <strong>先为 Telos 接上大脑</strong>
          </div>
          <p className="onboarding-desc">
            支持任意 OpenAI 兼容接口（OpenAI / DeepSeek / OpenRouter / 本地 Ollama）与 Anthropic 兼容接口，密钥通过系统钥匙串加密保存。你可以同时放入快/强多档模型，由 Telos 按任务难度自动调度。
          </p>
          <div className="onboarding-actions">
            <button className="btn-primary" onClick={() => onConnect('openai')}>
              + 连接 OpenAI 兼容接口
            </button>
            <button className="btn-ghost" onClick={() => onConnect('anthropic')}>
              + 连接 Anthropic 兼容接口
            </button>
          </div>
        </div>
      ) : (
        <div
          className="starter-grid"
          onMouseEnter={() => {
            if (mood === 'idle') setHoverMood('happy')
          }}
          onMouseLeave={() => setHoverMood(null)}
        >
          {starters.map((item) => (
            <button key={item.title} className="starter-card" onClick={() => onPick(item.prompt)}>
              <span className="starter-icon">{item.icon}</span>
              <span className="starter-body">
                <strong>{item.title}</strong>
                <em>{item.desc}</em>
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

function MessageRow({
  message,
  streaming,
  celebrating = false,
}: {
  message: Message
  streaming: boolean
  celebrating?: boolean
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
            {streaming ? (
              <TelosCompanion mood="talking" size={26} />
            ) : celebrating ? (
              <TelosCompanion mood="happy" size={26} />
            ) : (
              <TelosOrb size={24} />
            )}
            <span>{isWorker ? '执行回报' : 'Telos'}</span>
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
        {message.attachments && message.attachments.length > 0 && (
          <div className="msg-attachments">
            {message.attachments.map((att) =>
              att.kind === 'image' ? (
                <a key={att.id} href={att.url} target="_blank" rel="noreferrer" className="msg-att-img" title={att.name}>
                  <img src={att.url} alt={att.name} loading="lazy" />
                  <span>{att.name}</span>
                </a>
              ) : (
                <a key={att.id} href={att.url} target="_blank" rel="noreferrer" className="msg-att-file" title={att.workspacePath}>
                  <span>📄 {att.name}</span>
                  <em>{Math.max(1, Math.round(att.size / 1024))} KB</em>
                </a>
              ),
            )}
          </div>
        )}
        {message.text && (isUser ? <p className="plain">{message.text}</p> : <Markdown text={message.text} />)}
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
        <button className="tool-head" onClick={() => setOpen((v) => !v)}>
          <span className={`tool-dot tool-dot-${tool.status}`} />
          <span className="tool-name">{TOOL_LABELS[tool.name] ?? tool.name}</span>
          {summary && <span className="tool-summary">{String(summary).slice(0, 96)}</span>}
          <span className="tool-tail">
            <IconChevron size={12} className={open ? 'rot' : ''} />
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
        kind: 'is-budget',
        badge: '资源升级确认',
        hint: '任务较复杂，助手申请超出当前预算档位的算力或步数：',
        approveLabel: '同意升级',
        denyLabel: '按原档位继续',
      }
    }
    if (approval.tool === 'bash' || approval.tool === 'shell_exec') {
      return {
        kind: '',
        badge: '运行本机命令',
        hint: '助手准备在你的工作区内运行以下命令，请确认安全后再放行：',
        approveLabel: '允许运行',
        denyLabel: '拒绝',
      }
    }
    if (approval.tool === 'fs_write') {
      return {
        kind: '',
        badge: '修改工作区文件',
        hint: '助手准备写入或覆盖以下文件：',
        approveLabel: '允许写入',
        denyLabel: '拒绝',
      }
    }
    if (approval.tool === 'mcp_call') {
      return {
        kind: '',
        badge: '调用外部服务 / 远程设备',
        hint: '助手准备通过 MCP 调用以下外部能力，请确认参数与目标：',
        approveLabel: '允许调用',
        denyLabel: '拒绝',
      }
    }
    if (approval.tool === 'browser_act') {
      return {
        kind: '',
        badge: '浏览器页面交互',
        hint: '助手准备在实时浏览器中点击或输入（你也可以在右侧视窗直接接管操作）：',
        approveLabel: '允许操作',
        denyLabel: '拒绝',
      }
    }
    if (approval.tool === 'browser_screenshot') {
      return {
        kind: '',
        badge: '保存网页截图',
        hint: '助手准备使用无头浏览器打开网页并将截图保存到工作区：',
        approveLabel: '允许截图',
        denyLabel: '拒绝',
      }
    }
    return {
      kind: '',
      badge: '需要你的批准',
      hint: '',
      approveLabel: '同意',
      denyLabel: '拒绝',
    }
  })()

  return (
    <div className={`approval ${meta.kind}`}>
      <div className="approval-head">
        <span className="approval-badge">{meta.badge}</span>
        <span className="approval-title">{approval.title}</span>
      </div>
      {meta.hint && <p className="approval-hint">{meta.hint}</p>}
      <pre className="approval-detail">{approval.detail}</pre>
      <div className="approval-actions">
        <button className="approve" disabled={busy} onClick={() => void decide('approved')}>
          <IconCheck size={13} /> {meta.approveLabel}
        </button>
        <button className="deny" disabled={busy} onClick={() => void decide('denied')}>
          <IconX size={13} /> {meta.denyLabel}
        </button>
      </div>
    </div>
  )
}

export function useRunLabel(run: Run | null): string {
  if (!run) return '空闲'
  return run.status
}
