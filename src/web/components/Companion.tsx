import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { create } from 'zustand'
import { useStore } from '../store'

export type CompanionMood = 'idle' | 'thinking' | 'talking' | 'happy' | 'sleeping'

export const COMPANION_MOOD_LABEL: Record<CompanionMood, string> = {
  idle: '随时待命 · 点我打开助手主页',
  thinking: '正在思考并调配资源…',
  talking: '正在回应你…',
  happy: '好耶 · 随时准备下一件事',
  sleeping: '安静小憩中 · 点我唤醒',
}

export interface AssistantLiveActivity {
  label: string
  tone: 'neutral' | 'accent' | 'warn'
  opensBrowser: boolean
}

/**
 * 1:1 对齐 iOS `CompanionCenterHeaderBadge` 的实时状态胶囊文案：
 * 根据待确认审批、浏览器接管/验证、当前运行中的工具调用与流式输出，动态返回无术语中文状态。
 */
export function useAssistantLiveActivity(sessionId?: string | null): AssistantLiveActivity | null {
  const approvals = useStore((s) => s.approvals)
  const liveBrowser = useStore((s) => s.liveBrowser)
  const runs = useStore((s) => s.runs)
  const tools = useStore((s) => s.tools)
  const messages = useStore((s) => s.messages)

  return useMemo(() => {
    const pendingList = Object.values(approvals).filter((a) => a.status === 'pending')
    if (sessionId && pendingList.some((a) => a.sessionId === sessionId)) {
      return { label: '等待你确认', tone: 'warn', opensBrowser: false }
    }
    if (pendingList.length > 0) {
      return { label: '等待你确认', tone: 'warn', opensBrowser: false }
    }

    if (liveBrowser?.active) {
      if (liveBrowser.needsVerification || liveBrowser.controlMode === 'user') {
        return { label: '等待你操作浏览器', tone: 'warn', opensBrowser: true }
      }
    }

    const activeRun =
      (sessionId
        ? Object.values(runs).find((r) => r.sessionId === sessionId && r.status === 'running')
        : null) ??
      Object.values(runs).find((r) => r.status === 'running') ??
      null

    if (!activeRun) {
      if (liveBrowser?.active) {
        return { label: '正在查看浏览器', tone: 'accent', opensBrowser: true }
      }
      return null
    }

    const runningTools = Object.values(tools)
      .filter((t) => t.runId === activeRun.id && t.status === 'running')
      .sort((a, b) => b.startedAt - a.startedAt)

    const latestTool = runningTools[0]
    if (latestTool) {
      const n = latestTool.name.toLowerCase()
      if (n.includes('browser')) {
        const label =
          n.includes('fill') || n.includes('type')
            ? '正在填写网页'
            : n.includes('click') || n.includes('action')
              ? '正在操作浏览器'
              : '正在查看浏览器'
        return { label, tone: 'accent', opensBrowser: true }
      }
      if (n.includes('send_image') || n.includes('image')) return { label: '正在准备图片', tone: 'accent', opensBrowser: false }
      if (n.includes('web_fetch') || n.includes('read_url')) return { label: '正在读取文章', tone: 'accent', opensBrowser: false }
      if (n.includes('fs_read') || n.includes('fs_list') || n.includes('grep')) return { label: '正在查阅文件', tone: 'accent', opensBrowser: false }
      if (n.includes('fs_write') || n.includes('edit')) return { label: '正在编写文件', tone: 'accent', opensBrowser: false }
      if (n === 'bash' || n.includes('shell') || n.includes('exec')) return { label: '正在执行命令', tone: 'accent', opensBrowser: false }
      if (n.includes('persona') || n.includes('memory')) return { label: '正在整理记忆', tone: 'accent', opensBrowser: false }
      if (n.includes('space')) return { label: '正在构建空间', tone: 'accent', opensBrowser: false }
      if (n.includes('side_chat') || n.includes('session')) return { label: '正在创建旁聊', tone: 'accent', opensBrowser: false }
      if (n.includes('mcp') || n.includes('external')) return { label: '正在调用连接器', tone: 'accent', opensBrowser: false }
      if (n.includes('delegate') || n.includes('worker')) return { label: '正在并行处理', tone: 'accent', opensBrowser: false }
      if (n.includes('resource')) return { label: '正在调配资源', tone: 'accent', opensBrowser: false }
      if (n.includes('schedule')) return { label: '正在安排定时', tone: 'accent', opensBrowser: false }
      if (n.includes('task') || n.includes('follow_up')) return { label: '正在跟进事务', tone: 'accent', opensBrowser: false }
      return { label: '正在工作', tone: 'accent', opensBrowser: false }
    }

    const streaming = Object.values(messages).some(
      (m) => m.runId === activeRun.id && m.role === 'assistant' && !m.intermediate && m.text.trim().length > 0,
    )
    if (streaming) {
      return { label: '正在回复', tone: 'accent', opensBrowser: false }
    }
    return { label: '正在工作', tone: 'accent', opensBrowser: false }
  }, [approvals, liveBrowser, runs, tools, messages, sessionId])
}

interface CompanionUiState {
  happyUntil: number
  idleSleeping: boolean
  celebrate(ms?: number): void
  setIdleSleeping(v: boolean): void
}

const useCompanionUi = create<CompanionUiState>()((set) => ({
  happyUntil: 0,
  idleSleeping: false,
  celebrate(ms = 6000) {
    set({ happyUntil: Date.now() + ms, idleSleeping: false })
  },
  setIdleSleeping(v) {
    set({ idleSleeping: v })
  },
}))

const IDLE_SLEEP_MS = 180_000

export function useCompanionMood(): {
  mood: CompanionMood
  isCelebrating: boolean
  triggerHappy: () => void
} {
  const connected = useStore((s) => s.connected)
  const settings = useStore((s) => s.settings)
  const meta = useStore((s) => s.meta)
  const sessionId = useStore((s) => s.activeSessionId)
  const runs = useStore((s) => s.runs)
  const messages = useStore((s) => s.messages)

  const happyUntil = useCompanionUi((s) => s.happyUntil)
  const idleSleeping = useCompanionUi((s) => s.idleSleeping)
  const celebrate = useCompanionUi((s) => s.celebrate)
  const setIdleSleeping = useCompanionUi((s) => s.setIdleSleeping)

  const [now, setNow] = useState(() => Date.now())
  const prevRunningRef = useRef<Set<string>>(new Set())

  useEffect(() => {
    const currentRunning = new Set<string>()
    let finishedCompleted = false

    for (const r of Object.values(runs)) {
      if (r.agent !== 'dispatcher') continue
      if (r.status === 'running') {
        currentRunning.add(r.id)
      } else if (r.status === 'completed' && prevRunningRef.current.has(r.id)) {
        finishedCompleted = true
      }
    }
    prevRunningRef.current = currentRunning
    if (finishedCompleted) {
      celebrate(6000)
      setNow(Date.now())
    }
  }, [runs, celebrate])

  useEffect(() => {
    const remaining = happyUntil - Date.now()
    if (remaining <= 0) return
    setNow(Date.now())
    const timer = window.setTimeout(() => setNow(Date.now()), remaining + 40)
    return () => window.clearTimeout(timer)
  }, [happyUntil])

  useEffect(() => {
    let sleepTimer = window.setTimeout(() => setIdleSleeping(true), IDLE_SLEEP_MS)
    let lastReset = Date.now()

    const wake = () => {
      const t = Date.now()
      if (t - lastReset < 1200 && !useCompanionUi.getState().idleSleeping) return
      lastReset = t
      if (useCompanionUi.getState().idleSleeping) setIdleSleeping(false)
      window.clearTimeout(sleepTimer)
      sleepTimer = window.setTimeout(() => setIdleSleeping(true), IDLE_SLEEP_MS)
    }

    window.addEventListener('pointerdown', wake, { passive: true })
    window.addEventListener('pointermove', wake, { passive: true })
    window.addEventListener('keydown', wake, { passive: true })
    return () => {
      window.clearTimeout(sleepTimer)
      window.removeEventListener('pointerdown', wake)
      window.removeEventListener('pointermove', wake)
      window.removeEventListener('keydown', wake)
    }
  }, [setIdleSleeping])

  const activeRun = useMemo(() => {
    const sessionRuns = Object.values(runs).filter(
      (r) => r.sessionId === sessionId && r.agent === 'dispatcher' && r.status === 'running',
    )
    if (sessionRuns.length > 0) return sessionRuns[sessionRuns.length - 1]!
    const anyRunning = Object.values(runs).find((r) => r.status === 'running')
    return anyRunning ?? null
  }, [runs, sessionId])

  const isStreamingReply = useMemo(() => {
    if (!activeRun) return false
    return Object.values(messages).some(
      (m) => m.runId === activeRun.id && m.role === 'assistant' && !m.intermediate && m.text.trim().length > 0,
    )
  }, [activeRun, messages])

  const isCelebrating = happyUntil > now
  const needsSetup = Boolean((settings && !settings.ready) || (meta && !meta.ready))

  const mood: CompanionMood = (() => {
    if (isStreamingReply) return 'talking'
    if (activeRun) return 'thinking'
    if (isCelebrating) return 'happy'
    if (!connected || needsSetup || idleSleeping) return 'sleeping'
    return 'idle'
  })()

  const triggerHappy = useCallback(() => {
    celebrate(6000)
    setNow(Date.now())
  }, [celebrate])

  return { mood, isCelebrating, triggerHappy }
}

function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(() =>
    typeof window !== 'undefined' ? Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) : false,
  )
  useEffect(() => {
    const mq = window.matchMedia?.('(prefers-reduced-motion: reduce)')
    if (!mq) return
    const onChange = () => setReduced(mq.matches)
    mq.addEventListener?.('change', onChange)
    return () => mq.removeEventListener?.('change', onChange)
  }, [])
  return reduced
}

export interface TelosCompanionProps {
  mood?: CompanionMood
  size?: number
  shape?: 'circle' | 'squircle'
  interactive?: boolean
  onInteract?: () => void
  className?: string
  title?: string
}

/**
 * 双缓冲零闪烁 Muse 动态伴侣头像（同时支持自定义上传头像 `/api/persona/avatar`）：
 */
export function TelosCompanion({
  mood = 'idle',
  size = 40,
  shape = 'circle',
  interactive = false,
  onInteract,
  className,
  title,
}: TelosCompanionProps) {
  const reducedMotion = useReducedMotion()
  const avatarUpdatedAt = useStore((s) => s.avatarUpdatedAt)
  const [customFailed, setCustomFailed] = useState(false)
  const [displayedMood, setDisplayedMood] = useState<CompanionMood>(mood)
  const [incomingMood, setIncomingMood] = useState<CompanionMood | null>(null)
  const [incomingReady, setIncomingReady] = useState(false)
  const [baseReady, setBaseReady] = useState(false)

  useEffect(() => {
    setCustomFailed(false)
  }, [avatarUpdatedAt])

  useEffect(() => {
    if (mood === displayedMood) {
      setIncomingMood(null)
      setIncomingReady(false)
      return
    }
    setIncomingMood(mood)
    setIncomingReady(false)
  }, [mood, displayedMood])

  useEffect(() => {
    if (!incomingMood || !incomingReady) return
    const timer = window.setTimeout(() => {
      setDisplayedMood(incomingMood)
      setIncomingMood(null)
      setIncomingReady(false)
      setBaseReady(true)
    }, 220)
    return () => window.clearTimeout(timer)
  }, [incomingMood, incomingReady])

  const classes = [
    'telos-companion',
    `is-${shape}`,
    `mood-${mood}`,
    interactive ? 'is-interactive' : '',
    className ?? '',
  ]
    .filter(Boolean)
    .join(' ')

  const showCustomAvatar = Boolean(avatarUpdatedAt && !customFailed)

  const content = showCustomAvatar ? (
    <img
      src={`/api/persona/avatar?t=${avatarUpdatedAt}`}
      alt="Telos"
      width={size}
      height={size}
      draggable={false}
      onError={() => setCustomFailed(true)}
      className="telos-companion-poster"
    />
  ) : (
    <>
      <img
        src="/mascot/avatar.webp"
        alt="Telos"
        width={size}
        height={size}
        draggable={false}
        className="telos-companion-poster"
      />
      {!reducedMotion && (
        <video
          key={`base-${displayedMood}`}
          src={`/mascot/${displayedMood}.mp4`}
          muted
          loop
          playsInline
          autoPlay
          preload="auto"
          disablePictureInPicture
          onLoadedData={() => setBaseReady(true)}
          className={`telos-companion-video${baseReady ? ' is-ready' : ''}`}
        />
      )}
      {!reducedMotion && incomingMood && (
        <video
          key={`next-${incomingMood}`}
          src={`/mascot/${incomingMood}.mp4`}
          muted
          loop
          playsInline
          autoPlay
          preload="auto"
          disablePictureInPicture
          onLoadedData={() => setIncomingReady(true)}
          className={`telos-companion-video is-incoming${incomingReady ? ' is-ready' : ''}`}
        />
      )}
    </>
  )

  if (interactive) {
    return (
      <button
        type="button"
        className={classes}
        style={{ width: size, height: size }}
        onClick={onInteract}
        title={title ?? COMPANION_MOOD_LABEL[mood]}
        aria-label={title ?? COMPANION_MOOD_LABEL[mood]}
      >
        {content}
      </button>
    )
  }

  return (
    <span className={classes} style={{ width: size, height: size }} aria-hidden="true">
      {content}
    </span>
  )
}
