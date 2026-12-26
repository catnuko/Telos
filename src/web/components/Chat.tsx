import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  Approval,
  Attachment,
  GenerativeUIPayload,
  Message,
  ModelProtocol,
  Run,
  ToolCallRecord,
} from '../../shared/protocol'
import { api, clock } from '../api'
import { MAIN_CHAT_APPEARANCE, splitMainAndSideSessions, useStore } from '../store'
import { ChatImagePreview } from './ChatImagePreview'
import { TelosCompanion, useAssistantLiveActivity, useCompanionMood } from './Companion'
import { GenerativeUICardView, InlineApprovalCard } from './GenerativeUICards'
import {
  IconArrowDown,
  IconArrowUpRight,
  IconCheck,
  IconClock,
  IconCopy,
  IconEqualMenu,
  IconFolder,
  IconGlobe,
  IconImage,
  IconPaperclip,
  IconPlus,
  IconSend,
  IconStop,
  IconX,
} from './Icons'
import { Markdown } from './Markdown'

type TimelineItem =
  | {
      kind: 'message'
      key: string
      seq: number
      message: Message
      genUICards: Array<{ key: string; payload: GenerativeUIPayload }>
    }
  | { kind: 'pending_cards'; key: string; seq: number; cards: Array<{ key: string; payload: GenerativeUIPayload }> }
  | { kind: 'approval'; key: string; seq: number; approval: Approval }

function collectRunGenUICards(runTools: ToolCallRecord[]): Array<{ key: string; payload: GenerativeUIPayload }> {
  const cards: Array<{ key: string; payload: GenerativeUIPayload }> = []
  const seenSpaceIndex = new Map<string, number>()

  for (const t of runTools) {
    if (!t.ui) continue
    // Suppress silent data-only updates just like iOS
    if (t.name === 'space_update_data') continue
    if (t.ui.kind === 'space_card' && t.ui.space?.id) {
      const spId = t.ui.space.id
      const existingIdx = seenSpaceIndex.get(spId)
      if (existingIdx !== undefined) {
        cards[existingIdx] = { key: `ui-${t.callId}`, payload: t.ui }
        continue
      }
      seenSpaceIndex.set(spId, cards.length)
    }
    cards.push({ key: `ui-${t.callId}`, payload: t.ui })
  }
  return cards
}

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
  const mainChatFontSize = useStore((s) => s.mainChatFontSize)
  const mainChatAvatarDiameter = useStore((s) => s.mainChatAvatarDiameter)
  const draftInjection = useStore((s) => s.draftInjection)
  const clearDraftInjection = useStore((s) => s.clearDraftInjection)
  const openAssistantSheet = useStore((s) => s.openAssistantSheet)
  const setLiveWorkspaceOpen = useStore((s) => s.setLiveWorkspaceOpen)
  const openSettings = useStore((s) => s.openSettings)
  const toggleMobileDrawer = useStore((s) => s.toggleMobileDrawer)
  const toggleSidebarCollapsed = useStore((s) => s.toggleSidebarCollapsed)
  const setComposerFocused = useStore((s) => s.setComposerFocused)
  const markSessionRead = useStore((s) => s.markSessionRead)
  const notify = useStore((s) => s.notify)

  const [draft, setDraft] = useState('')
  const [pendingAttachments, setPendingAttachments] = useState<Attachment[]>([])
  const [uploadingCount, setUploadingCount] = useState(0)
  const [dragging, setDragging] = useState(false)
  const [error, setError] = useState('')
  const [sending, setSending] = useState(false)
  const [showJump, setShowJump] = useState(false)
  const [plusMenuOpen, setPlusMenuOpen] = useState(false)
  const [previewImage, setPreviewImage] = useState<{ url: string; name?: string } | null>(null)

  const scroller = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const imageInputRef = useRef<HTMLInputElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const plusMenuRef = useRef<HTMLDivElement>(null)
  const blurTimerRef = useRef<number | undefined>(undefined)
  const touchStartYRef = useRef<number | null>(null)
  const stickBottom = useRef(true)

  const { mood: companionMood } = useCompanionMood()
  const liveActivity = useAssistantLiveActivity(sessionId)

  const { mainSession } = useMemo(() => splitMainAndSideSessions(sessions), [sessions])
  const session = sessions.find((s) => s.id === sessionId) ?? null
  const isSideChat = Boolean(session && mainSession && session.id !== mainSession.id)

  const avatarDiameter = isSideChat ? MAIN_CHAT_APPEARANCE.defaultAvatarDiameter : mainChatAvatarDiameter
  const effectiveFontSize = isSideChat ? MAIN_CHAT_APPEARANCE.defaultFontSize : mainChatFontSize

  const hasOtherThreadAlert = useMemo(() => {
    const otherPending = Object.values(approvals).some((a) => a.status === 'pending' && a.sessionId !== sessionId)
    const otherRunning = Object.values(runs).some(
      (r) => r.agent === 'dispatcher' && r.status === 'running' && r.sessionId !== sessionId,
    )
    return otherPending || otherRunning
  }, [approvals, runs, sessionId])

  const needsSetup = Boolean((settings && !settings.ready) || (!settings && meta && !meta.ready))

  const activeRun = useMemo(() => {
    const list = Object.values(runs).filter(
      (r) => r.sessionId === sessionId && r.agent === 'dispatcher' && r.status === 'running',
    )
    return list[list.length - 1] ?? null
  }, [runs, sessionId])

  const rows = useMemo<TimelineItem[]>(() => {
    if (!sessionId) return []

    const sessionMsgs = Object.values(messages)
      .filter((m) => {
        if (m.sessionId !== sessionId) return false
        if (m.intermediate) return false
        if (m.role === 'assistant' && !m.text.trim() && !m.attachments?.length) return false
        return true
      })
      .sort((a, b) => a.seq - b.seq)

    const toolsByRun = new Map<string, ToolCallRecord[]>()
    for (const t of Object.values(tools)) {
      if (t.sessionId !== sessionId || !t.runId) continue
      const arr = toolsByRun.get(t.runId) ?? []
      arr.push(t)
      toolsByRun.set(t.runId, arr)
    }
    for (const arr of toolsByRun.values()) arr.sort((a, b) => a.seq - b.seq)

    // Attach each run's Generative UI cards to the final visible assistant message of that run
    const lastAssistantMsgIdForRun = new Map<string, string>()
    for (const m of sessionMsgs) {
      if (m.role === 'assistant' && m.runId) {
        lastAssistantMsgIdForRun.set(m.runId, m.id)
      }
    }

    const attachedRuns = new Set<string>()
    const list: TimelineItem[] = []

    for (const m of sessionMsgs) {
      let genUICards: Array<{ key: string; payload: GenerativeUIPayload }> = []
      if (m.role === 'assistant' && m.runId && lastAssistantMsgIdForRun.get(m.runId) === m.id) {
        attachedRuns.add(m.runId)
        genUICards = collectRunGenUICards(toolsByRun.get(m.runId) ?? [])
      }
      list.push({
        kind: 'message',
        key: `m-${m.id}`,
        seq: m.seq,
        message: m,
        genUICards,
      })
    }

    // Any unattached Generative UI cards from runs that haven't emitted visible assistant text yet
    for (const [runId, runTools] of toolsByRun.entries()) {
      if (attachedRuns.has(runId)) continue
      const pendingCards = collectRunGenUICards(runTools)
      if (pendingCards.length > 0) {
        const maxSeq = runTools[runTools.length - 1]?.seq ?? 0
        list.push({
          kind: 'pending_cards',
          key: `pc-${runId}`,
          seq: maxSeq,
          cards: pendingCards,
        })
      }
    }

    for (const a of Object.values(approvals)) {
      if (a.sessionId !== sessionId || a.status !== 'pending') continue
      list.push({ kind: 'approval', key: `a-${a.id}`, seq: a.seq, approval: a })
    }

    return list.sort((a, b) => a.seq - b.seq)
  }, [messages, tools, approvals, sessionId])

  const lastReply = useMemo(() => {
    for (let i = rows.length - 1; i >= 0; i--) {
      const row = rows[i]!
      if (row.kind !== 'message') continue
      const m = row.message
      if (
        m.role === 'assistant' &&
        !m.intermediate &&
        m.text.trim() &&
        (!m.runId || runs[m.runId]?.status !== 'running')
      ) {
        return m.id
      }
    }
    return null
  }, [rows, runs])

  useEffect(() => {
    if (sessionId) markSessionRead(sessionId)
  }, [sessionId, markSessionRead])

  useEffect(() => {
    if (!lastReply || !connected || !sessionId) return
    let sent = false
    const el = scroller.current
    const mark = () => {
      if (
        sent ||
        !el?.getClientRects().length ||
        document.hidden ||
        !document.hasFocus() ||
        el.scrollHeight - el.scrollTop - el.clientHeight > 100
      ) {
        return
      }
      sent = true
      markSessionRead(sessionId)
      void api('/api/notifications/read', {
        method: 'POST',
        body: JSON.stringify({ messageId: lastReply }),
      }).catch(() => {
        sent = false
      })
    }
    const timer = window.setTimeout(mark, 300)
    el?.addEventListener('scroll', mark, { passive: true })
    window.addEventListener('focus', mark)
    document.addEventListener('visibilitychange', mark)
    return () => {
      window.clearTimeout(timer)
      el?.removeEventListener('scroll', mark)
      window.removeEventListener('focus', mark)
      document.removeEventListener('visibilitychange', mark)
    }
  }, [lastReply, connected, sessionId, markSessionRead])

  const sendTextDirect = useCallback(
    async (rawText: string, attachmentsToSend: Attachment[] = []) => {
      const text = rawText.trim()
      if ((!text && attachmentsToSend.length === 0) || !sessionId || sending || uploadingCount > 0 || !connected) return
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
            ...(attachmentsToSend.length > 0 ? { attachmentIds: attachmentsToSend.map((a) => a.id) } : {}),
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
    },
    [sessionId, sending, uploadingCount, connected, needsSetup, openSettings],
  )

  // Consume external draft injections (Spaces inspiration prompts, Space window.telos.openChat, Affairs "讨论", etc.)
  useEffect(() => {
    if (!draftInjection || !sessionId) return
    const payload = draftInjection
    clearDraftInjection()
    if (payload.autoSend && connected && !needsSetup) {
      void sendTextDirect(payload.text)
    } else {
      setDraft(payload.text)
      window.requestAnimationFrame(() => inputRef.current?.focus())
    }
  }, [draftInjection, sessionId, connected, needsSetup, clearDraftInjection, sendTextDirect])

  useEffect(() => {
    if (!plusMenuOpen) return
    const onDown = (e: MouseEvent) => {
      if (plusMenuRef.current && !plusMenuRef.current.contains(e.target as Node)) {
        setPlusMenuOpen(false)
      }
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [plusMenuOpen])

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
    const cap = window.innerWidth <= 800 ? 132 : 180
    const floor = 26
    el.style.height = `${Math.min(cap, Math.max(floor, el.scrollHeight))}px`
  }, [draft])

  function jumpToBottom() {
    const el = scroller.current
    if (!el) return
    stickBottom.current = true
    setShowJump(false)
    el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' })
  }

  function pickStarterPrompt(text: string) {
    setDraft(text)
    window.requestAnimationFrame(() => inputRef.current?.focus())
  }

  async function uploadFiles(fileList: FileList | File[]) {
    const files = Array.from(fileList)
    if (!files.length) return
    setPlusMenuOpen(false)
    setUploadingCount((c) => c + files.length)
    setError('')
    try {
      for (const file of files) {
        if (file.size > 15 * 1024 * 1024) {
          notify('warn', `「${file.name}」超过 15 MB 上限，已跳过`)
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
    await sendTextDirect(draft, pendingAttachments)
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

  function handleCompanionHeaderClick() {
    if (liveActivity?.opensBrowser) {
      setLiveWorkspaceOpen(true, 'browser')
      return
    }
    openAssistantSheet('activities')
  }

  const nameFontSize = Math.round((12.5 * avatarDiameter) / MAIN_CHAT_APPEARANCE.defaultAvatarDiameter * 10) / 10
  const chatFontStyle =
    !isSideChat && effectiveFontSize !== MAIN_CHAT_APPEARANCE.defaultFontSize
      ? ({ '--chat-font-size': `${effectiveFontSize}px` } as React.CSSProperties)
      : undefined

  return (
    <main className="main chat-screen liquid-ambient-stage" style={chatFontStyle}>
      {/* 1:1 对齐 iOS ChatFloatingTopBar：渐隐毛玻璃顶栏 + 零抖动中央伴侣头像与实时活动胶囊 */}
      <header className="navbar-chat ios-floating-chat-header" style={{ minHeight: avatarDiameter + 54 }}>
        <div className="navbar-lead">
          <button
            type="button"
            className="glass-circle-btn"
            id="chat-menu"
            onClick={handleMenuClick}
            title="打开旁聊列表 (⌘B)"
            aria-label="打开旁聊列表"
          >
            <IconEqualMenu size={20} />
            {hasOtherThreadAlert && <span className="menu-dot" />}
          </button>
        </div>

        <button
          type="button"
          className={`mascot muse-center-avatar mood-${companionMood}`}
          style={{ minHeight: avatarDiameter + 46 }}
          onClick={handleCompanionHeaderClick}
          title={
            liveActivity?.opensBrowser
              ? `${assistantName} · 点击打开实时浏览器视窗`
              : `${assistantName} · 打开助手主页`
          }
          aria-label={`${assistantName}，打开助手主页`}
        >
          <span className="mascot-ring muse-center-avatar-ring" style={{ width: avatarDiameter, height: avatarDiameter }}>
            <TelosCompanion mood={companionMood} size={avatarDiameter} />
          </span>

          <span className="companion-name-glass muse-center-name-pill">
            <span className="companion-pill-line1">
              <span className={`companion-conn-dot${connected && !needsSetup ? ' is-on' : ''}`} />
              <span className="companion-pill-name" style={{ fontSize: `${Math.max(11, Math.min(18, nameFontSize))}px` }}>
                {assistantName}
              </span>
            </span>
            {liveActivity && (
              <span className={`companion-pill-line2 is-${liveActivity.tone}`}>
                {liveActivity.opensBrowser && <IconGlobe size={11} className="pulse-soft" />}
                <span>{liveActivity.label}</span>
              </span>
            )}
          </span>
        </button>

        <div className="navbar-trail">
          {needsSetup ? (
            <button type="button" className="chip-btn is-accent" onClick={() => openSettings('models')}>
              连接大脑
            </button>
          ) : (
            <span className="glass-spacer-42" aria-hidden="true" />
          )}
        </div>
      </header>

      <div
        className="stream chat-scroll"
        ref={scroller}
        style={{ paddingTop: avatarDiameter + 62 }}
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
        onScroll={(e) => {
          const el = e.currentTarget
          const gap = el.scrollHeight - el.scrollTop - el.clientHeight
          stickBottom.current = gap < 96
          setShowJump(gap > 180)
        }}
      >
        <div className="chat-container">
          {isSideChat && (
            <div className="msg-meta-row">
              <span className="telos-glass-capsule side-chat-banner-pill">旁聊 · {session?.title ?? '新旁聊'}</span>
            </div>
          )}

          {rows.length === 0 && (
            <EmptyState
              isSideChat={isSideChat}
              needsSetup={needsSetup}
              assistantName={assistantName}
              onPick={pickStarterPrompt}
              onConnect={(proto) => openSettings('models', proto)}
            />
          )}

          {rows.length > 0 && (
            <div className="timeline ios-bubble-timeline">
              {rows.map((row, idx) => {
                if (row.kind === 'message') {
                  const isLastRow = idx === rows.length - 1
                  const streaming = Boolean(
                    activeRun && row.message.role === 'assistant' && row.message.runId === activeRun.id && isLastRow,
                  )
                  return (
                    <MessageRow
                      key={row.key}
                      message={row.message}
                      streaming={streaming}
                      genUICards={row.genUICards}
                      onPreviewImage={(url, name) => setPreviewImage({ url, name })}
                    />
                  )
                }
                if (row.kind === 'pending_cards') {
                  return (
                    <div key={row.key} className="genui-stack">
                      {row.cards.map((c) => (
                        <GenerativeUICardView key={c.key} payload={c.payload} sessionId={sessionId} />
                      ))}
                    </div>
                  )
                }
                return <InlineApprovalCard key={row.key} approval={row.approval} />
              })}
            </div>
          )}

          {showThinking && (
            <div className="thinking-row-wrap">
              <div className="thinking-row ios-typing-pill" aria-live="polite">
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

      <footer className="composer-wrap ios-composer-wrap">
        <div className="composer-container">
          {showJump && (
            <button
              type="button"
              className={`jump-bottom${activeRun ? ' is-live' : ''}`}
              onClick={jumpToBottom}
              aria-label="返回最新聊天记录"
            >
              {activeRun && <span className="pulse" />}
              <IconArrowDown size={14} />
              <span>{activeRun ? '正在回复' : '最新消息'}</span>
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
            <div className="staged-attach-strip">
              {pendingAttachments.map((att) => (
                <div key={att.id} className={`staged-attach-item${att.kind === 'image' ? ' is-img' : ' is-file'}`}>
                  {att.kind === 'image' ? (
                    <img src={att.url} alt={att.name} className="staged-attach-thumb" />
                  ) : (
                    <div className="staged-file-card">
                      <IconPaperclip size={15} />
                      <span className="od-truncate">{att.name}</span>
                    </div>
                  )}
                  <button
                    type="button"
                    className="staged-attach-rm"
                    onClick={() => setPendingAttachments((prev) => prev.filter((x) => x.id !== att.id))}
                    aria-label="移除附件"
                  >
                    <IconX size={11} />
                  </button>
                </div>
              ))}
              {uploadingCount > 0 && <span className="attach-uploading">正在上传 {uploadingCount} 个附件…</span>}
            </div>
          )}

          {/* 1:1 对齐 iOS NativeComposerBar：[+] [多行玻璃输入框（支持运行中随时插话）] [⏹ / ↑] */}
          <div
            className={`ios-composer-cluster${dragging ? ' is-dragging' : ''}`}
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
              ref={imageInputRef}
              type="file"
              multiple
              accept="image/*"
              style={{ display: 'none' }}
              onChange={(e) => {
                if (e.target.files?.length) void uploadFiles(e.target.files)
                e.target.value = ''
              }}
            />
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept="image/*,.pdf,.txt,.md,.csv,.json,.xlsx,.docx,.py,.ts,.tsx,.js,.log,.yaml,.yml,.zip"
              style={{ display: 'none' }}
              onChange={(e) => {
                if (e.target.files?.length) void uploadFiles(e.target.files)
                e.target.value = ''
              }}
            />

            <div className="composer-plus-wrap" ref={plusMenuRef}>
              <button
                type="button"
                className="glass-circle-btn is-40"
                disabled={!connected || uploadingCount > 0}
                onClick={() => setPlusMenuOpen((v) => !v)}
                title="添加图片或文件"
                aria-label="添加图片或文件"
              >
                <IconPlus size={19} />
              </button>

              {plusMenuOpen && (
                <div className="composer-plus-popover">
                  <button
                    type="button"
                    className="drow-pop-item"
                    onClick={() => {
                      setPlusMenuOpen(false)
                      imageInputRef.current?.click()
                    }}
                  >
                    <IconImage size={16} />
                    <span>选择图片</span>
                  </button>
                  <button
                    type="button"
                    className="drow-pop-item"
                    onClick={() => {
                      setPlusMenuOpen(false)
                      fileInputRef.current?.click()
                    }}
                  >
                    <IconFolder size={16} />
                    <span>上传文件</span>
                  </button>
                </div>
              )}
            </div>

            <div className="ios-composer-field">
              <textarea
                ref={inputRef}
                className="composer-input ios-composer-textarea"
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
                      ? '先连接模型接口，才能开始对话'
                      : activeRun
                        ? '随时插话补充或调整方向…'
                        : `发消息给 ${assistantName}…`
                }
                rows={1}
              />
            </div>

            {activeRun && (
              <button
                type="button"
                className="send-circle-btn is-stop"
                onClick={() => void cancelRun()}
                aria-label="停止生成"
                title="停止当前运行"
              >
                <IconStop size={15} />
              </button>
            )}

            {(!activeRun || canSend) && (
              <button
                type="button"
                className={`send-circle-btn${canSend ? ' is-ready' : ''}`}
                onClick={() => void send()}
                disabled={!canSend}
                aria-label={activeRun ? '发送插话' : '发送'}
                title={activeRun ? '随时插话补充或调整方向' : '发送 (Enter)'}
              >
                <IconSend size={18} />
              </button>
            )}
          </div>
        </div>
      </footer>

      {previewImage && (
        <ChatImagePreview
          url={previewImage.url}
          name={previewImage.name}
          onClose={() => setPreviewImage(null)}
        />
      )}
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
  onPick: (text: string) => void
  onConnect: (protocol: ModelProtocol) => void
}) {
  const starterPrompts = [
    '帮我看看当前项目最近改了哪些文件',
    '帮我梳理接下来要推进的事项并持续跟进',
    '总结一下今天的工作进展并整理待办',
  ]

  return (
    <div className="empty is-chat ios-empty-hero">
      <div className="welcome">
        <h2 className="welcome-title">{isSideChat ? '开启一段独立旁聊' : `直接跟 ${assistantName} 说`}</h2>
        <p className="welcome-text">
          {isSideChat
            ? '独立上下文跟进单一话题，过程与产出不会刷屏干扰主聊。'
            : '直接发消息调度电脑的文件、终端、浏览器与模型资源'}
        </p>

        {!needsSetup && (
          <div className="ios-starter-cards" role="group" aria-label="试试这样说">
            {starterPrompts.map((prompt) => (
              <button
                key={prompt}
                type="button"
                className="telos-glass-card ios-starter-card"
                onClick={() => onPick(prompt)}
              >
                <span className="ios-starter-text">{prompt}</span>
                <IconArrowUpRight size={15} className="ios-starter-arrow" />
              </button>
            ))}
          </div>
        )}
      </div>

      {needsSetup && (
        <div className="telos-glass-card connect-card">
          <h3>连接模型接口</h3>
          <p>支持 OpenAI 兼容接口、Anthropic 兼容接口与本地 Ollama。密钥加密保存在本机保险箱中。</p>
          <div className="connect-card-actions">
            <button type="button" className="btn-primary btn-block" onClick={() => onConnect('openai')}>
              添加 OpenAI 兼容接口
            </button>
            <button type="button" className="btn-secondary btn-block" onClick={() => onConnect('anthropic')}>
              添加 Anthropic 兼容接口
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
  genUICards,
  onPreviewImage,
}: {
  message: Message
  streaming: boolean
  genUICards: Array<{ key: string; payload: GenerativeUIPayload }>
  onPreviewImage: (url: string, name?: string) => void
}) {
  const [copied, setCopied] = useState(false)
  const isUser = message.role === 'user'

  async function copyText() {
    try {
      await navigator.clipboard.writeText(message.text)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1600)
    } catch {
      // ignore
    }
  }

  const attachments = message.attachments && message.attachments.length > 0 && (
    <div className={`msg-attachments${message.attachments.length > 1 ? ' is-multi' : ''}`}>
      {message.attachments.map((att) =>
        att.kind === 'image' ? (
          <button
            key={att.id}
            type="button"
            className="msg-att-img-btn"
            title={`查看图片：${att.name}`}
            onClick={() => onPreviewImage(att.url, att.name)}
          >
            <img src={att.url} alt={att.name} loading="lazy" />
          </button>
        ) : (
          <a key={att.id} href={att.url} target="_blank" rel="noreferrer" className="msg-att-file" title={att.workspacePath}>
            <IconPaperclip size={14} />
            <span className="od-truncate">{att.name}</span>
            <em>{Math.max(1, Math.round(att.size / 1024))} KB</em>
          </a>
        ),
      )}
    </div>
  )

  if (isUser) {
    return (
      <article className="msg msg-user ios-user-bubble">
        {attachments}
        {message.text && <p className="plain">{message.text}</p>}
      </article>
    )
  }

  return (
    <div className="ios-assistant-turn">
      {message.scheduleName && (
        <div className="scheduled-report-pill">
          <IconClock size={13} />
          <span>定时汇报 · {message.scheduleName}</span>
        </div>
      )}

      {(message.text.trim().length > 0 || (message.attachments && message.attachments.length > 0)) && (
        <article className={`msg msg-assistant ios-assistant-bubble${streaming ? ' is-streaming' : ''}`}>
          <div className="msg-body">
            {attachments}
            {message.text && <Markdown text={message.text} sessionId={message.sessionId} />}
          </div>
          <div className="ios-bubble-meta">
            <span className="msg-time">{clock(message.createdAt)}</span>
            {message.text && (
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
            )}
          </div>
        </article>
      )}

      {genUICards.length > 0 && (
        <div className="genui-stack">
          {genUICards.map((c) => (
            <GenerativeUICardView key={c.key} payload={c.payload} sessionId={message.sessionId} />
          ))}
        </div>
      )}
    </div>
  )
}

export function useRunLabel(run: Run | null): string {
  if (!run) return '空闲'
  return run.status
}
