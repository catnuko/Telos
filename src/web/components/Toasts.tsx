import { useEffect, useState } from 'react'
import { useStore } from '../store'
import { IconX } from './Icons'

const TOAST_TTL_MS = 5200

export function Toasts() {
  const toasts = useStore((s) => s.toasts)
  const dismiss = useStore((s) => s.dismissToast)
  const [paused, setPaused] = useState(false)

  useEffect(() => {
    if (!toasts.length || paused) return
    const now = Date.now()
    const timers = toasts.map((t) => {
      const remaining = Math.max(400, TOAST_TTL_MS - (now - t.at))
      return window.setTimeout(() => dismiss(t.id), remaining)
    })
    return () => timers.forEach((id) => window.clearTimeout(id))
  }, [toasts, dismiss, paused])

  if (!toasts.length) return null

  return (
    <div
      className="toasts"
      role="status"
      aria-live="polite"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
    >
      {toasts.map((t) => (
        <div key={t.id} className={`toast toast-${t.level}`}>
          <span>{t.text}</span>
          <button onClick={() => dismiss(t.id)} aria-label="关闭提示" title="关闭">
            <IconX size={11} />
          </button>
        </div>
      ))}
    </div>
  )
}
