import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  LiveBrowserState,
  PairCodeResult,
  PersonaSnapshot,
  Run,
  ToolCallRecord,
} from '../../shared/protocol'
import { api, clock, timeAgo } from '../api'
import { useStore, type AssistantMenuTab } from '../store'
import { TelosCompanion, useCompanionMood } from './Companion'
import { formatShortDateTime, InlineApprovalCard } from './GenerativeUICards'
import {
  IconBell,
  IconChat,
  IconCheck,
  IconChevron,
  IconClock,
  IconCopy,
  IconEditPen,
  IconFingerprint,
  IconGlobe,
  IconHeart,
  IconImage,
  IconListBullet,
  IconMonitor,
  IconQr,
  IconRefresh,
  IconShare,
  IconShieldCheck,
  IconSpark,
  IconSpinner,
  IconStop,
  IconTerminal,
  IconTrash,
  IconUser,
  IconX,
} from './Icons'
import { QrCode } from './QrCode'

const TOOL_FRIENDLY_NAME: Record<string, string> = {
  memory_read: '查阅个人记忆',
  memory_write: '写入记忆档案',
  memory_search: '检索历史记忆',
  persona_read: '读取人格档案',
  persona_write: '更新人格档案',
  skill_read: '读取工作流技能',
  task_create: '登记跟进事务',
  task_update: '更新事务进展',
  task_list: '检查当前事务',
  follow_up: '安排主动跟进',
  resource_create: '沉淀个人资源',
  resource_update: '更新个人资源',
  resource_list: '检查可用资源',
  space_upsert: '构建交互空间',
  space_update_data: '更新空间数据',
  side_chat_create: '开启独立旁聊',
  spawn_subagents: '并行调度子任务',
  delegate_task: '分配执行者任务',
  bash: '执行终端命令',
  shell_exec: '执行终端命令',
  fs_list: '浏览目录文件',
  fs_read: '读取文件内容',
  fs_write: '编写本地文件',
  send_image: '准备并发送图片',
  web_fetch: '抓取网页正文',
  browser_open: '打开浏览器页面',
  browser_act: '操作浏览器元素',
  browser_screenshot: '截取网页画面',
  mcp_list_tools: '同步连接器工具',
  mcp_call: '调用外部连接器',
  schedule_create: '创建周期定时任务',
  schedule_list: '检查定时任务',
  schedule_update: '更新定时任务',
  schedule_delete: '移除定时任务',
}

interface MemoryCardMeta {
  key: string
  title: string
  subtitle: string
  gradient: string
  icon: React.ReactNode
}

const CORE_MEMORY_CARDS: MemoryCardMeta[] = [
  {
    key: 'SOUL.md',
    title: '人设',
    subtitle: '请谨慎访问',
    gradient: 'linear-gradient(140deg, #1d4e5f 0%, #0f2936 100%)',
    icon: <IconHeart size={36} />,
  },
  {
    key: 'MEMORY.md',
    title: '记忆',
    subtitle: '请谨慎访问',
    gradient: 'linear-gradient(140deg, #1a4b8c 0%, #102a52 100%)',
    icon: <IconChat size={36} />,
  },
  {
    key: 'USER.md',
    title: '画像',
    subtitle: '主人习惯与偏好',
    gradient: 'linear-gradient(140deg, #43389b 0%, #231c58 100%)',
    icon: <IconUser size={36} />,
  },
  {
    key: 'IDENTITY.md',
    title: '身份',
    subtitle: '名字与角色设定',
    gradient: 'linear-gradient(140deg, #0e7490 0%, #134e4a 100%)',
    icon: <IconSpark size={36} />,
  },
  {
    key: 'AGENTS.md',
    title: '公约',
    subtitle: '工作区实操备忘',
    gradient: 'linear-gradient(140deg, #784b2a 0%, #3e2513 100%)',
    icon: <IconTerminal size={36} />,
  },
  {
    key: 'PROACTIVE_PREFERENCES.md',
    title: '提醒偏好',
    subtitle: '主动服务边界',
    gradient: 'linear-gradient(140deg, #1d6b48 0%, #0e3826 100%)',
    icon: <IconBell size={36} />,
  },
]

function formatCardDate(ts?: number): string {
  if (!ts) return '—'
  const d = new Date(ts)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${pad(d.getMonth() + 1)}.${pad(d.getDate())}.${String(d.getFullYear()).slice(-2)}`
}

function formatDayBucket(ts: number): string {
  const d = new Date(ts)
  const now = new Date()
  const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const startYesterday = startToday - 86_400_000
  if (ts >= startToday) return '今天'
  if (ts >= startYesterday) return '昨天'
  return `${d.getMonth() + 1}月${d.getDate()}日`
}

function stripMarkdownPreview(raw: string): string {
  return raw
    .replace(/```[\s\S]*?```/g, '[卡片/代码]')
    .replace(/[#>*_`~-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

async function cropImageToSquareBase64(file: File): Promise<string> {
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result ?? ''))
    reader.onerror = () => reject(new Error('读取图片失败'))
    reader.readAsDataURL(file)
  })
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image()
    el.onload = () => resolve(el)
    el.onerror = () => reject(new Error('解析图片失败'))
    el.src = dataUrl
  })
  const side = Math.min(img.width, img.height)
  const sx = Math.floor((img.width - side) / 2)
  const sy = Math.floor((img.height - side) / 2)
  const canvas = document.createElement('canvas')
  canvas.width = 512
  canvas.height = 512
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('无法初始化图像画布')
  ctx.drawImage(img, sx, sy, side, side, 0, 0, 512, 512)
  return canvas.toDataURL('image/jpeg', 0.88)
}

export function AssistantSheet() {
  const open = useStore((s) => s.assistantSheetOpen)
  const close = useStore((s) => s.closeAssistantSheet)
  const tab = useStore((s) => s.assistantMenuTab)
  const setTab = useStore((s) => s.setAssistantMenuTab)
  const assistantName = useStore((s) => s.assistantName)
  const avatarUpdatedAt = useStore((s) => s.avatarUpdatedAt)
  const setAssistantName = useStore((s) => s.setAssistantName)
  const setAvatarUpdatedAt = useStore((s) => s.setAvatarUpdatedAt)
  const connected = useStore((s) => s.connected)
  const settings = useStore((s) => s.settings)
  const meta = useStore((s) => s.meta)
  const runsMap = useStore((s) => s.runs)
  const messagesMap = useStore((s) => s.messages)
  const toolsMap = useStore((s) => s.tools)
  const approvalsMap = useStore((s) => s.approvals)
  const liveBrowser = useStore((s) => s.liveBrowser)
  const setLiveBrowser = useStore((s) => s.setLiveBrowser)
  const setLiveWorkspaceOpen = useStore((s) => s.setLiveWorkspaceOpen)
  const notify = useStore((s) => s.notify)

  const { mood, triggerHappy } = useCompanionMood()

  const [editMenuOpen, setEditMenuOpen] = useState(false)
  const [editingName, setEditingName] = useState(false)
  const [nameDraft, setNameDraft] = useState(assistantName)
  const [persona, setPersona] = useState<PersonaSnapshot | null>(null)
  const [editingDoc, setEditingDoc] = useState<{ target: string; title: string; subtitle: string; content: string } | null>(null)
  const [savingDoc, setSavingDoc] = useState(false)
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null)
  const [browserQuickUrl, setBrowserQuickUrl] = useState('')
  const [browserPreviewFrame, setBrowserPreviewFrame] = useState<string | null>(null)
  const [browserBusy, setBrowserBusy] = useState(false)
  const [pairModalOpen, setPairModalOpen] = useState(false)
  const [pairCode, setPairCode] = useState<PairCodeResult | null>(null)
  const [pairLoading, setPairLoading] = useState(false)

  const avatarFileRef = useRef<HTMLInputElement>(null)
  const editMenuRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    setNameDraft(assistantName)
  }, [assistantName])

  // Load initial persona avatar timestamp even before opening sheet so main chat reflects custom avatar
  const refreshPersona = useCallback(async () => {
    try {
      const snap = await api<PersonaSnapshot>('/api/persona')
      setPersona(snap)
      setAvatarUpdatedAt(snap.avatarUpdatedAt ?? null)
      if (snap.assistantName?.trim()) setAssistantName(snap.assistantName.trim())
    } catch {
      // ignore
    }
  }, [setAvatarUpdatedAt, setAssistantName])

  useEffect(() => {
    if (connected) void refreshPersona()
  }, [connected, refreshPersona])

  useEffect(() => {
    if (!open) {
      setEditingName(false)
      setEditMenuOpen(false)
      setSelectedRunId(null)
      setEditingDoc(null)
      setPairModalOpen(false)
      return
    }
    void refreshPersona()
    void api<LiveBrowserState>('/api/live/browser')
      .then((st) => {
        setLiveBrowser(st)
        if (st.url && st.url !== 'about:blank') setBrowserQuickUrl(st.url)
      })
      .catch(() => undefined)
  }, [open, tab, refreshPersona, setLiveBrowser])

  // Live preview frame when on browser tab and browser is active
  useEffect(() => {
    if (!open || tab !== 'browser' || !liveBrowser?.active || !liveBrowser.taskId) {
      setBrowserPreviewFrame(null)
      return
    }
    let active = true
    let objectUrl = ''
    const fetchOnce = async () => {
      try {
        const res = await fetch(`/api/live/browser/frame?taskId=${liveBrowser.taskId}&clientSeq=-1`, {
          cache: 'no-store',
        })
        if (res.status === 200 && active) {
          const blob = await res.blob()
          if (!active) return
          if (objectUrl) URL.revokeObjectURL(objectUrl)
          objectUrl = URL.createObjectURL(blob)
          setBrowserPreviewFrame(objectUrl)
        }
      } catch {
        // ignore
      }
    }
    void fetchOnce()
    const timer = window.setInterval(() => void fetchOnce(), 1500)
    return () => {
      active = false
      window.clearInterval(timer)
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [open, tab, liveBrowser?.active, liveBrowser?.taskId])

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (editingDoc) setEditingDoc(null)
        else if (selectedRunId) setSelectedRunId(null)
        else if (pairModalOpen) setPairModalOpen(false)
        else close()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, editingDoc, selectedRunId, pairModalOpen, close])

  useEffect(() => {
    if (!editMenuOpen) return
    const onDown = (e: MouseEvent) => {
      if (editMenuRef.current && !editMenuRef.current.contains(e.target as Node)) {
        setEditMenuOpen(false)
      }
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [editMenuOpen])

  const dispatcherRuns = useMemo(
    () =>
      Object.values(runsMap)
        .filter((r) => r.agent === 'dispatcher')
        .sort((a, b) => b.startedAt - a.startedAt),
    [runsMap],
  )

  const groupedRuns = useMemo(() => {
    const groups: Array<{ bucket: string; runs: Run[] }> = []
    for (const r of dispatcherRuns.slice(0, 40)) {
      const bucket = formatDayBucket(r.startedAt)
      const last = groups[groups.length - 1]
      if (last && last.bucket === bucket) last.runs.push(r)
      else groups.push({ bucket, runs: [r] })
    }
    return groups
  }, [dispatcherRuns])

  const hasActiveRun = useMemo(() => dispatcherRuns.some((r) => r.status === 'running'), [dispatcherRuns])

  const pendingApprovals = useMemo(
    () =>
      Object.values(approvalsMap)
        .filter((a) => a.status === 'pending')
        .sort((a, b) => b.createdAt - a.createdAt),
    [approvalsMap],
  )

  const auditRecords = useMemo(() => {
    const resolvedApprovals = Object.values(approvalsMap)
      .filter((a) => a.status !== 'pending')
      .map((a) => ({
        id: `app-${a.id}`,
        ts: a.createdAt,
        tool: a.tool,
        title: a.title,
        statusLabel: a.status === 'approved' ? '已允许' : '已拒绝',
        tone: a.status === 'approved' ? 'ok' : 'bad',
      }))

    const auditedTools = Object.values(toolsMap)
      .slice()
      .sort((a, b) => b.startedAt - a.startedAt)
      .slice(0, 40)
      .map((t) => ({
        id: `tool-${t.callId}`,
        ts: t.startedAt,
        tool: t.name,
        title: TOOL_FRIENDLY_NAME[t.name] ?? t.name,
        statusLabel:
          t.status === 'running'
            ? '执行中'
            : t.status === 'ok'
              ? '已放行'
              : t.status === 'denied'
                ? '已拦截'
                : '执行异常',
        tone: t.status === 'ok' ? 'ok' : t.status === 'running' ? 'run' : 'bad',
      }))

    return [...resolvedApprovals, ...auditedTools].sort((a, b) => b.ts - a.ts).slice(0, 50)
  }, [approvalsMap, toolsMap])

  if (!open) return null

  const isReady = Boolean(connected && (settings?.ready ?? meta?.ready ?? true))
  const isBrowserActive = Boolean(liveBrowser?.active)
  const isUserTakeover = liveBrowser?.controlMode === 'user' && !liveBrowser.macControl

  const menuTabs: Array<{ id: AssistantMenuTab; label: string; icon: React.ReactNode; dotTone?: 'green' | 'orange' }> = [
    {
      id: 'activities',
      label: '处理的事情',
      icon: <IconListBullet size={19} />,
      ...(hasActiveRun ? { dotTone: 'green' as const } : {}),
    },
    {
      id: 'approvals',
      label: '审批的记录',
      icon: <IconShieldCheck size={19} />,
      ...(pendingApprovals.length > 0 ? { dotTone: 'orange' as const } : {}),
    },
    {
      id: 'browser',
      label: '浏览器界面',
      icon: <IconMonitor size={19} />,
      ...(isBrowserActive ? { dotTone: 'green' as const } : {}),
    },
    {
      id: 'memory',
      label: '助手的记忆',
      icon: <IconFingerprint size={19} />,
    },
  ]

  function saveName() {
    const clean = nameDraft.trim().slice(0, 18) || '小海豚'
    setAssistantName(clean)
    setEditingName(false)
    void api<{ ok: boolean; assistantName: string }>('/api/persona/name', {
      method: 'POST',
      body: JSON.stringify({ name: clean }),
    }).catch(() => undefined)
    notify('info', `已将昵称更新为「${clean}」`)
  }

  async function handleAvatarUpload(file: File) {
    try {
      const base64Jpeg = await cropImageToSquareBase64(file)
      const res = await api<{ ok: boolean; avatarUpdatedAt: number }>('/api/persona/avatar', {
        method: 'POST',
        body: JSON.stringify({ dataBase64: base64Jpeg }),
      })
      setAvatarUpdatedAt(res.avatarUpdatedAt)
      notify('info', '已更新助手自定义形象')
    } catch (err) {
      notify('error', err instanceof Error ? err.message : '上传形象失败')
    }
  }

  async function resetDefaultAvatar() {
    setEditMenuOpen(false)
    try {
      await api('/api/persona/avatar', { method: 'DELETE' })
      setAvatarUpdatedAt(null)
      notify('info', '已恢复默认动态小海豚形象')
    } catch (err) {
      notify('error', err instanceof Error ? err.message : '恢复默认形象失败')
    }
  }

  async function openPairModal() {
    setPairModalOpen(true)
    setPairLoading(true)
    try {
      const res = await api<PairCodeResult>('/api/auth/pair-code', { method: 'POST' })
      setPairCode(res)
    } catch (err) {
      notify('error', err instanceof Error ? err.message : '生成配对二维码失败')
    } finally {
      setPairLoading(false)
    }
  }

  async function savePersonaDoc() {
    if (!editingDoc || savingDoc) return
    setSavingDoc(true)
    try {
      const updated = await api<PersonaSnapshot>('/api/persona', {
        method: 'PUT',
        body: JSON.stringify({
          target: editingDoc.target,
          content: editingDoc.content,
          mode: 'replace',
        }),
      })
      setPersona(updated)
      setEditingDoc(null)
      notify('info', `已保存「${editingDoc.title}」`)
    } catch (err) {
      notify('error', err instanceof Error ? err.message : '保存档案失败')
    } finally {
      setSavingDoc(false)
    }
  }

  async function dispatchBrowserAction(action: 'open' | 'takeover' | 'handback', url?: string) {
    if (browserBusy) return
    setBrowserBusy(true)
    try {
      const next = await api<LiveBrowserState>('/api/live/browser/action', {
        method: 'POST',
        body: JSON.stringify(action === 'open' ? { action: 'open', url } : { action }),
      })
      setLiveBrowser(next)
    } catch (err) {
      notify('error', err instanceof Error ? err.message : '浏览器操作失败')
    } finally {
      setBrowserBusy(false)
    }
  }

  const selectedRun = selectedRunId ? (runsMap[selectedRunId] ?? null) : null

  return (
    <div className="assistant-sheet-mask" onClick={close}>
      <section
        className="assistant-sheet is-assistant ios-profile-hub"
        onClick={(e) => e.stopPropagation()}
        aria-label="助手主页"
      >
        <div className="sheet-grip" aria-hidden="true" />

        <div className="as-top-bar ios-hub-topbar">
          <button type="button" className="glass-circle-btn is-38" onClick={close} aria-label="关闭助手主页">
            <IconX size={18} />
          </button>
          <button
            type="button"
            className="glass-circle-btn is-38"
            onClick={() => void openPairModal()}
            title="分享与配对二维码"
            aria-label="分享与配对二维码"
          >
            <IconShare size={17} />
          </button>
        </div>

        {/* Hero 区：100px 头像 + 铅笔菜单（修改昵称 / 修改形象）+ 连接状态 */}
        <div className="as-hero ios-hub-hero">
          <input
            ref={avatarFileRef}
            type="file"
            accept="image/*"
            style={{ display: 'none' }}
            onChange={(e) => {
              const f = e.target.files?.[0]
              if (f) void handleAvatarUpload(f)
              e.target.value = ''
            }}
          />

          <div className="as-avatar-box" ref={editMenuRef}>
            <span className="as-avatar-ring" style={{ width: 98, height: 98 }}>
              <TelosCompanion mood={mood} size={98} interactive onInteract={triggerHappy} />
            </span>
            <button
              type="button"
              className="as-edit-badge"
              onClick={() => setEditMenuOpen((v) => !v)}
              title="修改昵称或形象"
              aria-label="修改昵称或形象"
            >
              <IconEditPen size={14} />
            </button>

            {editMenuOpen && (
              <div className="drow-popover avatar-edit-popover">
                <button
                  type="button"
                  className="drow-pop-item"
                  onClick={() => {
                    setEditMenuOpen(false)
                    setEditingName(true)
                  }}
                >
                  <IconEditPen size={14} />
                  <span>修改昵称</span>
                </button>
                <button
                  type="button"
                  className="drow-pop-item"
                  onClick={() => {
                    setEditMenuOpen(false)
                    avatarFileRef.current?.click()
                  }}
                >
                  <IconImage size={14} />
                  <span>修改形象</span>
                </button>
                {avatarUpdatedAt && (
                  <button
                    type="button"
                    className="drow-pop-item is-danger"
                    onClick={() => void resetDefaultAvatar()}
                  >
                    <IconTrash size={14} />
                    <span>恢复默认形象</span>
                  </button>
                )}
              </div>
            )}
          </div>

          {editingName ? (
            <form
              className="as-name-form"
              onSubmit={(e) => {
                e.preventDefault()
                saveName()
              }}
            >
              <input
                className="as-name-input"
                value={nameDraft}
                onChange={(e) => setNameDraft(e.target.value)}
                maxLength={18}
                autoFocus
                aria-label="助手昵称"
              />
              <button type="submit" className="as-name-save">
                保存
              </button>
            </form>
          ) : (
            <button
              type="button"
              className="as-name-btn"
              onClick={() => setEditingName(true)}
              title="点按修改昵称"
            >
              {assistantName}
            </button>
          )}

          <span className="as-state">
            <span className={`dot ${connected && isReady ? 'dot-ok' : 'dot-off'}`} />
            <span>{!connected ? '重连中…' : isReady ? '已连接' : '待配置模型'}</span>
          </span>
        </div>

        {/* 1:1 对齐 iOS 四栏 Liquid Glass 胶囊 TabBar */}
        <nav className="assistant-menu-bar as-tabs ios-hub-tabs" role="tablist" aria-label="助手功能菜单">
          {menuTabs.map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={tab === item.id}
              aria-label={item.label}
              title={item.label}
              className={`as-tab${tab === item.id ? ' is-on' : ''}`}
              onClick={() => setTab(item.id)}
            >
              <span className="as-tab-ico">
                {item.icon}
                {item.dotTone && <i className={`as-tab-dot is-${item.dotTone}`} />}
              </span>
              <span className="as-tab-label">{item.label}</span>
            </button>
          ))}
        </nav>

        <div className="as-stage ios-hub-stage">
          {/* Tab 1: 处理的事情 (Activities) */}
          {tab === 'activities' && (
            groupedRuns.length === 0 ? (
              <div className="empty-sm">
                <span className="empty-ico">
                  <IconListBullet size={28} />
                </span>
                <p className="empty-title">暂无处理记录</p>
                <p className="empty-text">在对话里交办的事情与定时汇报都会按时间汇总在这里。</p>
              </div>
            ) : (
              <div className="hub-activity-groups">
                {groupedRuns.map((grp) => (
                  <div key={grp.bucket} className="hub-day-group">
                    <h4 className="section-label">{grp.bucket}</h4>
                    <div className="od-group">
                      {grp.runs.map((r) => {
                        const reply = Object.values(messagesMap)
                          .filter((m) => m.runId === r.id && m.role === 'assistant' && !m.intermediate && m.text.trim())
                          .sort((a, b) => b.seq - a.seq)[0]
                        const preview = reply
                          ? stripMarkdownPreview(reply.text).slice(0, 96)
                          : r.error || (r.status === 'running' ? '正在执行步骤…' : '已完成工具调度')
                        return (
                          <button
                            key={r.id}
                            type="button"
                            className="od-row row-button hub-run-row"
                            onClick={() => setSelectedRunId(r.id)}
                          >
                            <span className={`hub-run-badge is-${r.status}`}>
                              {r.status === 'running' ? (
                                <IconSpinner size={18} className="spin" />
                              ) : r.scheduleId ? (
                                <IconClock size={18} />
                              ) : (
                                <IconSpark size={17} />
                              )}
                            </span>
                            <div className="row-main">
                              <div className="hub-run-title-line">
                                <span className="row-title is-strong od-truncate">
                                  {r.scheduleName ? `定时 · ${r.scheduleName}` : r.title || '对话处理'}
                                </span>
                                <span className="hub-run-time">{clock(r.startedAt)}</span>
                              </div>
                              <span className="row-sub hub-2line">{preview}</span>
                            </div>
                            <IconChevron size={15} className="muted-ico" />
                          </button>
                        )
                      })}
                    </div>
                  </div>
                ))}
              </div>
            )
          )}

          {/* Tab 2: 审批的记录 (Approvals & Audit Trail) */}
          {tab === 'approvals' && (
            <div className="hub-approvals-pane">
              {pendingApprovals.length > 0 && (
                <div style={{ marginBottom: 16 }}>
                  <h4 className="section-label">待确认审批 ({pendingApprovals.length})</h4>
                  <div className="affairs-stack">
                    {pendingApprovals.map((a) => (
                      <InlineApprovalCard key={a.id} approval={a} />
                    ))}
                  </div>
                </div>
              )}

              <h4 className="section-label">批准记录</h4>
              {auditRecords.length === 0 ? (
                <div className="empty-sm">
                  <span className="empty-ico">
                    <IconShieldCheck size={28} />
                  </span>
                  <p className="empty-title">暂无审批与审计记录</p>
                  <p className="empty-text">所有命令执行、文件写入与连接器调用都会在此留存透明记录。</p>
                </div>
              ) : (
                <div className="od-group">
                  {auditRecords.map((rec) => {
                    const isTerminal = rec.tool === 'bash' || rec.tool === 'shell_exec'
                    const isWeb = rec.tool.includes('browser') || rec.tool === 'web_fetch'
                    const isMcp = rec.tool.startsWith('mcp')
                    return (
                      <div key={rec.id} className="od-row row-static">
                        <span
                          className={`audit-squircle-ico ${
                            isMcp ? 'is-orange' : isTerminal ? 'is-indigo' : isWeb ? 'is-blue' : 'is-teal'
                          }`}
                        >
                          {isTerminal ? (
                            <IconTerminal size={17} />
                          ) : isWeb ? (
                            <IconGlobe size={17} />
                          ) : (
                            <IconShieldCheck size={17} />
                          )}
                        </span>
                        <div className="row-main">
                          <span className="row-title od-truncate">{rec.title}</span>
                          <span className="row-sub">
                            {rec.tool} · {timeAgo(rec.ts)}
                          </span>
                        </div>
                        <span className={`audit-status-pill is-${rec.tone}`}>{rec.statusLabel}</span>
                      </div>
                    )
                  })}
                </div>
              )}
            </div>
          )}

          {/* Tab 3: 浏览器界面 (macOS Window Preview Card + Quick Controls) */}
          {tab === 'browser' && (
            <div className="hub-browser-pane">
              <div className="hub-browser-status-row">
                <span className={`phase-pill ${isUserTakeover ? 'is-blocked' : isBrowserActive ? 'is-running' : 'is-cancelled'}`}>
                  {isUserTakeover ? '你已接管画面' : isBrowserActive ? '助手正在浏览' : '待命就绪'}
                </span>
                {liveBrowser?.lastAction && <span className="genui-meta-text od-truncate">{liveBrowser.lastAction}</span>}
              </div>

              <button
                type="button"
                className="macos-browser-preview-card"
                onClick={() => setLiveWorkspaceOpen(true, 'browser')}
              >
                <div className="macos-window-bar">
                  <div className="macos-traffic-lights" aria-hidden="true">
                    <i className="is-red" />
                    <i className="is-yellow" />
                    <i className="is-green" />
                  </div>
                  <span className="macos-url-pill mono od-truncate">
                    {liveBrowser?.url && liveBrowser.url !== 'about:blank' ? liveBrowser.url : '实时浏览器视窗'}
                  </span>
                </div>
                <div className="macos-window-body">
                  {browserPreviewFrame ? (
                    <img src={browserPreviewFrame} alt="实时浏览器预览" className="macos-preview-img" />
                  ) : (
                    <div className="macos-preview-placeholder">
                      <IconGlobe size={28} />
                      <span>
                        {liveBrowser?.available === false
                          ? '当前浏览器未启用，前往「设置 → 浏览器」配置'
                          : isBrowserActive
                            ? '点击查看并交互实时页面'
                            : '点击打开浏览器视窗，或输入网址立即启动'}
                      </span>
                    </div>
                  )}
                </div>
              </button>

              <form
                className="hub-quick-url-row"
                onSubmit={(e) => {
                  e.preventDefault()
                  if (!browserQuickUrl.trim()) return
                  void dispatchBrowserAction('open', browserQuickUrl.trim()).then(() =>
                    setLiveWorkspaceOpen(true, 'browser'),
                  )
                }}
              >
                <input
                  type="text"
                  className="od-input mono"
                  placeholder="输入网址（如 https://news.ycombinator.com）"
                  value={browserQuickUrl}
                  onChange={(e) => setBrowserQuickUrl(e.target.value)}
                />
                <button type="submit" className="btn-secondary" disabled={browserBusy || !browserQuickUrl.trim()}>
                  前往
                </button>
              </form>

              <div className="hub-browser-actions">
                <button
                  type="button"
                  className="btn-primary btn-block"
                  onClick={() => setLiveWorkspaceOpen(true, 'browser')}
                >
                  打开浏览器
                </button>
                {isBrowserActive && (
                  <button
                    type="button"
                    className="btn-secondary btn-block"
                    disabled={browserBusy}
                    onClick={() => void dispatchBrowserAction(isUserTakeover ? 'handback' : 'takeover')}
                  >
                    {isUserTakeover ? '交还给助手' : '接管操作'}
                  </button>
                )}
              </div>
            </div>
          )}

          {/* Tab 4: 助手的记忆 (2-Column Rich Gradient Card Grid) */}
          {tab === 'memory' && (
            <div className="hub-memory-pane">
              <div className="hub-memory-head">
                <strong>{assistantName} 的记忆档案</strong>
                <button
                  type="button"
                  className="telos-glass-capsule hub-edit-prompt-btn"
                  onClick={() => {
                    const customFile = persona?.files.find((f) => f.key === 'CUSTOM_PROMPT.md')
                    setEditingDoc({
                      target: 'CUSTOM_PROMPT.md',
                      title: '编辑专属助手指令',
                      subtitle: '每次对话固定生效的个性化约定',
                      content: customFile?.content ?? '',
                    })
                  }}
                >
                  <IconEditPen size={13} />
                  <span>编辑专属助手指令</span>
                </button>
              </div>

              <div className="memory-gradient-grid">
                {CORE_MEMORY_CARDS.map((card) => {
                  const file = persona?.files.find((f) => f.key === card.key)
                  return (
                    <button
                      key={card.key}
                      type="button"
                      className="memory-gradient-card"
                      style={{ background: card.gradient }}
                      onClick={() =>
                        setEditingDoc({
                          target: card.key,
                          title: card.title,
                          subtitle: card.subtitle,
                          content: file?.content ?? '',
                        })
                      }
                    >
                      <div className="memory-card-top">
                        <strong>{card.title}</strong>
                        <span>{card.subtitle}</span>
                      </div>
                      <div className="memory-card-bottom">
                        <em className="mono">{formatCardDate(file?.updatedAt)}</em>
                        <span className="memory-card-watermark">{card.icon}</span>
                      </div>
                    </button>
                  )
                })}

                {(persona?.relationships ?? []).map((rel) => (
                  <button
                    key={rel.target}
                    type="button"
                    className="memory-gradient-card"
                    style={{ background: 'linear-gradient(140deg, #334e68 0%, #1b2a38 100%)' }}
                    onClick={() =>
                      setEditingDoc({
                        target: rel.target,
                        title: rel.title,
                        subtitle: rel.kind === 'group' ? '协作群组档案' : '联系人档案',
                        content: rel.content,
                      })
                    }
                  >
                    <div className="memory-card-top">
                      <strong>{rel.title}</strong>
                      <span>{rel.kind === 'group' ? '协作群组档案' : '联系人档案'}</span>
                    </div>
                    <div className="memory-card-bottom">
                      <em className="mono">{formatCardDate(rel.updatedAt)}</em>
                      <span className="memory-card-watermark">
                        <IconUser size={34} />
                      </span>
                    </div>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      </section>

      {/* 运行详情弹窗（含垂直点线执行步骤时间线，1:1 对齐 iOS ActivityRunDetailBottomSheet） */}
      {selectedRun && (
        <ActivityRunDetailModal
          run={selectedRun}
          tools={Object.values(toolsMap)
            .filter((t) => t.runId === selectedRun.id)
            .sort((a, b) => a.seq - b.seq)}
          outputText={
            Object.values(messagesMap)
              .filter((m) => m.runId === selectedRun.id && m.role === 'assistant' && !m.intermediate && m.text.trim())
              .sort((a, b) => b.seq - a.seq)[0]?.text ?? ''
          }
          onClose={() => setSelectedRunId(null)}
        />
      )}

      {/* Markdown 记忆档案编辑器弹窗 */}
      {editingDoc && (
        <div className="od-sheet-mask is-nested" onClick={() => setEditingDoc(null)}>
          <div className="od-sheet persona-editor-modal" onClick={(e) => e.stopPropagation()}>
            <div className="od-sheet-head">
              <div>
                <h3 className="od-sheet-title">{editingDoc.title}</h3>
                <p className="od-sheet-sub">
                  {editingDoc.subtitle} · <code className="mono">{editingDoc.target}</code>
                </p>
              </div>
              <button type="button" className="icon-btn" onClick={() => setEditingDoc(null)} aria-label="关闭">
                <IconX size={19} />
              </button>
            </div>
            <div className="od-sheet-body">
              <textarea
                className="od-textarea mono persona-editor-textarea"
                rows={15}
                value={editingDoc.content}
                onChange={(e) => setEditingDoc((prev) => (prev ? { ...prev, content: e.target.value } : null))}
                placeholder="输入 Markdown 内容…"
              />
            </div>
            <div className="od-sheet-foot">
              <button type="button" className="btn-secondary" onClick={() => setEditingDoc(null)}>
                取消
              </button>
              <button type="button" className="btn-primary" disabled={savingDoc} onClick={() => void savePersonaDoc()}>
                {savingDoc ? '保存中…' : '保存修改'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 手机扫码配对弹窗 */}
      {pairModalOpen && (
        <div className="od-sheet-mask is-nested" onClick={() => setPairModalOpen(false)}>
          <div className="od-sheet confirm-modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="od-sheet-head">
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <IconQr size={18} />
                <h3 className="od-sheet-title">手机扫码配对</h3>
              </div>
              <button type="button" className="icon-btn" onClick={() => setPairModalOpen(false)} aria-label="关闭">
                <IconX size={18} />
              </button>
            </div>
            <div className="od-sheet-body" style={{ textAlign: 'center' }}>
              {pairLoading ? (
                <div style={{ padding: '32px 0' }}>
                  <IconSpinner size={24} className="spin" />
                </div>
              ) : pairCode ? (
                <div className="pair-qr-box">
                  <div className="pair-qr-frame">
                    <QrCode value={pairCode.universalPairUrl} size={210} />
                  </div>
                  <p className="confirm-modal-text" style={{ marginTop: 12 }}>
                    使用 Telos iOS 客户端在「设置 → 主机与连接」中扫描二维码（5 分钟内单次有效）
                  </p>
                </div>
              ) : (
                <p className="confirm-modal-text">请先在「设置 → 主机与连接」开启局域网或远程通道。</p>
              )}
            </div>
            <div className="od-sheet-foot">
              <button type="button" className="btn-secondary" onClick={() => void openPairModal()}>
                <IconRefresh size={14} />
                <span>刷新二维码</span>
              </button>
              <button type="button" className="btn-primary" onClick={() => setPairModalOpen(false)}>
                完成
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

function ActivityRunDetailModal({
  run,
  tools,
  outputText,
  onClose,
}: {
  run: Run
  tools: ToolCallRecord[]
  outputText: string
  onClose: () => void
}) {
  const notify = useStore((s) => s.notify)
  const [expandedCallId, setExpandedCallId] = useState<string | null>(null)
  const [copiedId, setCopiedId] = useState<string | null>(null)

  const statusLabel =
    run.status === 'running'
      ? '进行中'
      : run.status === 'completed'
        ? '已完成'
        : run.status === 'cancelled'
          ? '已取消'
          : '失败'

  async function stopRun() {
    try {
      await api(`/api/runs/${run.id}/cancel`, { method: 'POST' })
      notify('info', '已停止运行')
    } catch {
      // ignore
    }
  }

  async function copyStep(id: string, text: string) {
    try {
      await navigator.clipboard.writeText(text)
      setCopiedId(id)
      window.setTimeout(() => setCopiedId((cur) => (cur === id ? null : cur)), 1500)
    } catch {
      // ignore
    }
  }

  return (
    <div className="od-sheet-mask is-nested" onClick={onClose}>
      <div className="od-sheet run-detail-modal" onClick={(e) => e.stopPropagation()}>
        <div className="od-sheet-head">
          <div>
            <div className="genui-kicker-row">
              <span
                className={`phase-pill ${
                  run.status === 'running'
                    ? 'is-running'
                    : run.status === 'completed'
                      ? 'is-completed'
                      : 'is-blocked'
                }`}
              >
                {statusLabel}
              </span>
              {run.model && <span className="genui-mono-tag">{run.model}</span>}
              <span className="genui-meta-text">{formatShortDateTime(run.startedAt)}</span>
            </div>
            <h3 className="od-sheet-title" style={{ marginTop: 4 }}>
              {run.scheduleName ? `定时汇报 · ${run.scheduleName}` : run.title || '处理详情'}
            </h3>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            {run.status === 'running' && (
              <button type="button" className="btn-danger is-compact" onClick={() => void stopRun()}>
                <IconStop size={12} />
                <span>终止</span>
              </button>
            )}
            <button type="button" className="icon-btn" onClick={onClose} aria-label="关闭">
              <IconX size={19} />
            </button>
          </div>
        </div>

        <div className="od-sheet-body">
          {run.error && (
            <div className="blocker" style={{ marginBottom: 12 }}>
              <span>{run.error}</span>
            </div>
          )}

          {outputText && (
            <div className="run-output-summary-box">
              <p>{outputText}</p>
            </div>
          )}

          <h4 className="section-label" style={{ marginTop: 14 }}>
            {run.scheduleId ? 'SCHEDULE 执行步骤' : 'MAIN 执行步骤'} ({tools.length})
          </h4>

          {tools.length === 0 ? (
            <p className="parallel-empty-hint">本次回复直接由模型生成，未调用外部工具。</p>
          ) : (
            <div className="run-steps-timeline">
              {tools.map((t, idx) => {
                const isExpanded = expandedCallId === t.callId
                const argsStr = JSON.stringify(t.args ?? {}, null, 2)
                const outStr = t.error ?? t.result ?? ''
                return (
                  <div key={t.callId} className="timeline-step-item">
                    <div className="timeline-rail">
                      <span className={`timeline-dot is-${t.status}`} />
                      {idx < tools.length - 1 && <span className="timeline-dotted-line" />}
                    </div>

                    <div className="timeline-step-card">
                      <button
                        type="button"
                        className="timeline-step-head"
                        onClick={() => setExpandedCallId(isExpanded ? null : t.callId)}
                      >
                        <span className="timeline-step-title">{TOOL_FRIENDLY_NAME[t.name] ?? t.name}</span>
                        <span className="mono muted-text">{t.name}</span>
                        <span className="composer-spacer" />
                        {t.durationMs != null && <span className="mono muted-text">{t.durationMs}ms</span>}
                        <IconChevron size={13} className={isExpanded ? 'rot' : ''} />
                      </button>

                      {isExpanded && (
                        <div className="timeline-step-detail">
                          <div className="timeline-code-section">
                            <div className="timeline-code-bar">
                              <span>参数</span>
                              <button
                                type="button"
                                className="rich-code-copy"
                                onClick={() => void copyStep(`${t.callId}-args`, argsStr)}
                              >
                                {copiedId === `${t.callId}-args` ? <IconCheck size={11} /> : <IconCopy size={11} />}
                                <span>复制</span>
                              </button>
                            </div>
                            <pre className="genui-code-preview">{argsStr}</pre>
                          </div>

                          {outStr && (
                            <div className="timeline-code-section">
                              <div className="timeline-code-bar">
                                <span>{t.error ? '错误' : '输出'}</span>
                                <button
                                  type="button"
                                  className="rich-code-copy"
                                  onClick={() => void copyStep(`${t.callId}-out`, outStr)}
                                >
                                  {copiedId === `${t.callId}-out` ? <IconCheck size={11} /> : <IconCopy size={11} />}
                                  <span>复制</span>
                                </button>
                              </div>
                              <pre className="genui-code-preview">{outStr.slice(0, 3000)}</pre>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
