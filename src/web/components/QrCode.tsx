import { useMemo } from 'react'
import { encodeQrMatrix } from '../qr'

function shrinkPairUrlFallback(raw: string): string | null {
  try {
    const u = new URL(raw)
    if (!u.searchParams.has('r') && !u.searchParams.has('n')) return null
    u.searchParams.delete('r')
    return u.toString()
  } catch {
    return null
  }
}

export function QrCode({ value, size = 168 }: { value: string; size?: number }) {
  const { modules, path } = useMemo(() => {
    let grid: boolean[][] | null = null
    try {
      grid = encodeQrMatrix(value)
    } catch {
      const shorter = shrinkPairUrlFallback(value)
      if (shorter) {
        try {
          grid = encodeQrMatrix(shorter)
        } catch {
          grid = null
        }
      }
    }
    if (!grid) return { modules: 0, path: '' }
    const n = grid.length
    const quiet = 3
    const parts: string[] = []
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        if (grid[r]![c]) parts.push(`M${c + quiet},${r + quiet}h1v1h-1z`)
      }
    }
    return { modules: n + quiet * 2, path: parts.join('') }
  }, [value])

  if (modules === 0) {
    return (
      <div
        className="qr-fallback"
        style={{
          width: size,
          height: size,
          display: 'grid',
          placeItems: 'center',
          padding: 12,
          textAlign: 'center',
          fontSize: 12,
          color: 'var(--text-3)',
        }}
      >
        链接较长，请点击下方「复制链接」配对
      </div>
    )
  }

  return (
    <svg
      className="qr-svg"
      width={size}
      height={size}
      viewBox={`0 0 ${modules} ${modules}`}
      role="img"
      aria-label="手机扫码配对二维码"
      shapeRendering="crispEdges"
    >
      <rect width={modules} height={modules} fill="#ffffff" rx="2" />
      <path d={path} fill="#0b0e13" />
    </svg>
  )
}
