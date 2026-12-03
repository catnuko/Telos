import { useEffect } from 'react'
import { useStore } from '../store'
import { IconX } from './Icons'

export function Toasts() {
  const toasts = useStore((s) => s.toasts)
  const dismiss = useStore((s) => s.dismissToast)

  useEffect(() => {
    if (!toasts.length) return
    const timers = toasts.map((t) => window.setTimeout(() => dismiss(t.id), 5200))
    return () => timers.forEach((id) => window.clearTimeout(id))
  }, [toasts, dismiss])

  if (!toasts.length) return null

  return (
    <div className="toasts">
      {toasts.map((t) => (
        <div key={t.id} className={`toast toast-${t.level}`}>
          <span>{t.text}</span>
          <button onClick={() => dismiss(t.id)}>
            <IconX size={11} />
          </button>
        </div>
      ))}
    </div>
  )
}
