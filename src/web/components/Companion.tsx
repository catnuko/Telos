import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { create } from 'zustand'
import { useStore } from '../store'

export type CompanionMood = 'idle' | 'thinking' | 'talking' | 'happy' | 'sleeping'

export const COMPANION_MOOD_LABEL: Record<CompanionMood, string> = {
  idle: '随时待命 · 点我互动',
  thinking: '正在思考并调配资源…',
  talking: '正在回应你…',
  happy: '好耶 · 随时准备下一件事',
  sleeping: '安静小憩中 · 点我唤醒',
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

/**
 * 仿照 Muse 的全局伴侣情绪状态机：
 * - talking：正在流式输出回复文本
 * - thinking：正在规划资源或执行工具
 * - happy：刚完成一轮任务后的 6 秒欢跃，或用户主动点击互动
 * - sleeping：服务断开、尚未连接模型、或连续 3 分钟无操作自动小憩
 * - idle：日常平静悬浮待命
 */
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

  // 监测本轮运行从 running -> completed 时自动触发 6 秒 happy 庆祝动画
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

  // happy 倒计时到期自动切回常态
  useEffect(() => {
    const remaining = happyUntil - Date.now()
    if (remaining <= 0) return
    setNow(Date.now())
    const timer = window.setTimeout(() => setNow(Date.now()), remaining + 40)
    return () => window.clearTimeout(timer)
  }, [happyUntil])

  // 3 分钟无交互自动进入安静小憩，一动鼠标/键盘立即自然苏醒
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
      (m) => m.runId === activeRun.id && m.role === 'assistant' && m.text.trim().length > 0,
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
 * 双缓冲零闪烁 Muse 动态伴侣头像：
 * 切换情绪视频时保留上一状态画面直至新视频首帧就绪，平滑交叉淡入，不闪黑屏也不抢系统音频焦点。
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
  const [displayedMood, setDisplayedMood] = useState<CompanionMood>(mood)
  const [incomingMood, setIncomingMood] = useState<CompanionMood | null>(null)
  const [incomingReady, setIncomingReady] = useState(false)
  const [baseReady, setBaseReady] = useState(false)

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

  const content = (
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
