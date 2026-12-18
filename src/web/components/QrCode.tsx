import { useMemo } from 'react'
import { encodeQrMatrix } from '../qr'

export function QrCode({ value, size = 168 }: { value: string; size?: number }) {
  const { modules, path } = useMemo(() => {
    const grid = encodeQrMatrix(value)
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
