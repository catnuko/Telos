import { useEffect, useState } from 'react'
import { IconDownload, IconX } from './Icons'

export function ChatImagePreview({
  url,
  name,
  onClose,
}: {
  url: string
  name?: string
  onClose: () => void
}) {
  const [scale, setScale] = useState(1)
  const [offset, setOffset] = useState({ x: 0, y: 0 })
  const [dragging, setDragging] = useState(false)
  const [dragStart, setDragStart] = useState({ x: 0, y: 0 })

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        onClose()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose])

  function adjustZoom(next: number) {
    const clamped = Math.min(8, Math.max(1, Number(next.toFixed(2))))
    setScale(clamped)
    if (clamped <= 1.01) setOffset({ x: 0, y: 0 })
  }

  return (
    <div
      className="chat-image-lightbox"
      role="dialog"
      aria-modal="true"
      aria-label={name || '图片预览'}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
      onWheel={(e) => {
        e.preventDefault()
        const delta = e.deltaY < 0 ? 0.25 : -0.25
        adjustZoom(scale + delta)
      }}
    >
      <div className="lightbox-top-bar">
        <span className="lightbox-filename od-truncate">{name || '图片预览'}</span>
        <div className="lightbox-top-actions">
          <a
            href={url}
            download={name || 'telos-image'}
            className="lightbox-circle-btn"
            title="保存到本地"
            aria-label="保存到本地"
            onClick={(e) => e.stopPropagation()}
          >
            <IconDownload size={18} />
          </a>
          <button
            type="button"
            className="lightbox-circle-btn"
            onClick={onClose}
            title="关闭图片 (Esc)"
            aria-label="关闭图片"
          >
            <IconX size={19} />
          </button>
        </div>
      </div>

      <div
        className="lightbox-stage"
        onClick={(e) => {
          if (e.target === e.currentTarget) onClose()
        }}
        onMouseDown={(e) => {
          if (scale <= 1) return
          e.preventDefault()
          setDragging(true)
          setDragStart({ x: e.clientX - offset.x, y: e.clientY - offset.y })
        }}
        onMouseMove={(e) => {
          if (!dragging) return
          setOffset({ x: e.clientX - dragStart.x, y: e.clientY - dragStart.y })
        }}
        onMouseUp={() => setDragging(false)}
        onMouseLeave={() => setDragging(false)}
        onDoubleClick={() => {
          if (scale > 1.05) {
            adjustZoom(1)
          } else {
            adjustZoom(2.5)
          }
        }}
      >
        <img
          src={url}
          alt={name || '预览图片'}
          draggable={false}
          className="lightbox-img"
          style={{
            transform: `translate3d(${offset.x}px, ${offset.y}px, 0) scale(${scale})`,
            cursor: scale > 1 ? (dragging ? 'grabbing' : 'grab') : 'zoom-in',
          }}
        />
      </div>

      <div className="lightbox-zoom-pill" onClick={(e) => e.stopPropagation()}>
        <button type="button" onClick={() => adjustZoom(scale - 0.5)} disabled={scale <= 1} aria-label="缩小">
          −
        </button>
        <button type="button" className="mono" onClick={() => adjustZoom(1)} aria-label="重置缩放">
          {Math.round(scale * 100)}%
        </button>
        <button type="button" onClick={() => adjustZoom(scale + 0.5)} disabled={scale >= 8} aria-label="放大">
          +
        </button>
      </div>
    </div>
  )
}
