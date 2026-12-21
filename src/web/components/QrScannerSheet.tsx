import jsQR from 'jsqr'
import { useEffect, useRef, useState } from 'react'
import { triggerHaptic } from '../gestures'
import { IconQr, IconX } from './Icons'

export function hasNativeTelosNavBridge(): boolean {
  return Boolean(window.webkit?.messageHandlers?.telosNav)
}

export function isNativeTelosShell(): boolean {
  return /TelosMobile\//i.test(navigator.userAgent)
}

export interface NativeActiveRoute {
  kind: string
  label: string
  url: string
  priority?: number
}

export function getNativeActiveRoute(): NativeActiveRoute | null {
  const w = window as Window & { __TELOS_ACTIVE_ROUTE__?: NativeActiveRoute }
  return w.__TELOS_ACTIVE_ROUTE__ ?? null
}

export function requestNativeDisconnect(): void {
  window.webkit?.messageHandlers?.telosNav?.postMessage({ action: 'disconnect' })
}

export function requestNativeReprobe(): void {
  window.webkit?.messageHandlers?.telosNav?.postMessage({ action: 'reprobe' })
}

/**
 * 优先唤起原生 iOS 客户端内置摄像头扫码器；若在浏览器 / PWA 或旧版壳内，则打开 Web 扫码底弹层。
 */
export function launchQrScanner(openWebScanner: () => void): void {
  const nav = window.webkit?.messageHandlers?.telosNav
  if (nav) {
    triggerHaptic('light')
    nav.postMessage({ action: 'scan' })
    return
  }
  openWebScanner()
}

function normalizeScannedTarget(raw: string): string | null {
  let trimmed = raw.trim()
  if (!trimmed) return null
  if (trimmed.startsWith('telos://')) {
    try {
      const u = new URL(trimmed)
      const inner = u.searchParams.get('url')
      if (inner) trimmed = inner.trim()
    } catch {
      return null
    }
  }
  if (!/^https?:\/\//i.test(trimmed)) {
    if (/^[a-zA-Z0-9.-]+(:\d+)?(\/.*)?$/.test(trimmed)) {
      trimmed = `http://${trimmed}`
    } else {
      return null
    }
  }
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
    return parsed.toString()
  } catch {
    return null
  }
}

export function applyScannedPairUrl(targetUrl: string): void {
  triggerHaptic('medium')
  const nav = window.webkit?.messageHandlers?.telosNav
  if (nav) {
    nav.postMessage({ action: 'connect', url: targetUrl })
    return
  }
  window.location.assign(targetUrl)
}

export function QrScannerSheet({
  open,
  onClose,
}: {
  open: boolean
  onClose: () => void
}) {
  const videoRef = useRef<HTMLVideoElement>(null)
  const cameraFileRef = useRef<HTMLInputElement>(null)
  const albumFileRef = useRef<HTMLInputElement>(null)

  const [cameraState, setCameraState] = useState<'starting' | 'live' | 'unavailable'>('starting')
  const [cameraHint, setCameraHint] = useState('')
  const [manualUrl, setManualUrl] = useState('')
  const [error, setError] = useState('')

  useEffect(() => {
    if (!open) return
    setError('')
    setManualUrl('')

    const canLiveStream =
      typeof navigator !== 'undefined' &&
      Boolean(navigator.mediaDevices?.getUserMedia) &&
      window.isSecureContext

    if (!canLiveStream) {
      setCameraState('unavailable')
      setCameraHint('当前为局域网 HTTP 环境，浏览器限制实时取景，请点下方「拍照识别二维码」直接拍电脑屏幕即可连接。')
      return
    }

    let disposed = false
    let stream: MediaStream | null = null
    let timer: number | undefined
    const canvas = document.createElement('canvas')
    const ctx = canvas.getContext('2d', { willReadFrequently: true })

    setCameraState('starting')
    setCameraHint('')

    navigator.mediaDevices
      .getUserMedia({
        video: {
          facingMode: { ideal: 'environment' },
          width: { ideal: 1280 },
          height: { ideal: 720 },
        },
        audio: false,
      })
      .then((media) => {
        if (disposed) {
          media.getTracks().forEach((t) => t.stop())
          return
        }
        stream = media
        const video = videoRef.current
        if (!video) return
        video.srcObject = media
        void video.play().catch(() => undefined)
        setCameraState('live')

        timer = window.setInterval(() => {
          if (disposed || !video || video.readyState < 2 || !ctx) return
          const vw = video.videoWidth
          const vh = video.videoHeight
          if (!vw || !vh) return
          const scale = Math.min(1, 640 / Math.max(vw, vh))
          const cw = Math.max(1, Math.round(vw * scale))
          const ch = Math.max(1, Math.round(vh * scale))
          canvas.width = cw
          canvas.height = ch
          ctx.drawImage(video, 0, 0, cw, ch)
          const img = ctx.getImageData(0, 0, cw, ch)
          const hit = jsQR(img.data, cw, ch, { inversionAttempts: 'attemptBoth' })
          if (hit?.data) {
            const valid = normalizeScannedTarget(hit.data)
            if (valid) {
              disposed = true
              window.clearInterval(timer)
              stream?.getTracks().forEach((t) => t.stop())
              onClose()
              applyScannedPairUrl(valid)
            }
          }
        }, 150)
      })
      .catch(() => {
        if (disposed) return
        setCameraState('unavailable')
        setCameraHint('未开启实时相机权限，可直接点击下方「拍照识别二维码」或从相册选图识别。')
      })

    return () => {
      disposed = true
      window.clearInterval(timer)
      stream?.getTracks().forEach((t) => t.stop())
    }
  }, [open, onClose])

  if (!open) return null

  async function decodeImageFile(file: File) {
    setError('')
    try {
      const bitmapUrl = URL.createObjectURL(file)
      try {
        const img = await new Promise<HTMLImageElement>((resolve, reject) => {
          const el = new Image()
          el.onload = () => resolve(el)
          el.onerror = () => reject(new Error('图片加载失败'))
          el.src = bitmapUrl
        })
        const scale = Math.min(1, 1280 / Math.max(img.naturalWidth || 1, img.naturalHeight || 1))
        const w = Math.max(1, Math.round((img.naturalWidth || 640) * scale))
        const h = Math.max(1, Math.round((img.naturalHeight || 640) * scale))
        const canvas = document.createElement('canvas')
        canvas.width = w
        canvas.height = h
        const ctx = canvas.getContext('2d', { willReadFrequently: true })
        if (!ctx) throw new Error('无法初始化图像识别画布')
        ctx.drawImage(img, 0, 0, w, h)
        const imageData = ctx.getImageData(0, 0, w, h)
        const hit = jsQR(imageData.data, w, h, { inversionAttempts: 'attemptBoth' })
        if (!hit?.data) {
          setError('未在照片中识别到二维码，请对准电脑端「设置 → 移动端连接」的二维码重试')
          return
        }
        const valid = normalizeScannedTarget(hit.data)
        if (!valid) {
          setError('二维码内容不是有效的 Telos 配对地址')
          return
        }
        onClose()
        applyScannedPairUrl(valid)
      } finally {
        URL.revokeObjectURL(bitmapUrl)
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '识别二维码失败')
    }
  }

  function submitManual(e: React.FormEvent) {
    e.preventDefault()
    const valid = normalizeScannedTarget(manualUrl)
    if (!valid) {
      setError('请输入有效的配对链接或服务端地址（如 https://... 或 http://192.168.x.x:8787）')
      return
    }
    onClose()
    applyScannedPairUrl(valid)
  }

  return (
    <div className="od-sheet-mask" onClick={onClose}>
      <section className="od-sheet-card" onClick={(e) => e.stopPropagation()} aria-label="扫码连接电脑端">
        <div className="sheet-grip" aria-hidden="true" />
        <div className="od-sheet-head">
          <h2 className="od-sheet-title">扫码连接电脑端</h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="关闭">
            <IconX size={20} />
          </button>
        </div>

        <div className="od-sheet-body form-stack">
          <p className="sheet-text">
            在电脑端打开 Telos「设置 → 移动端连接」，对准屏幕上的二维码即可一键免密配对（支持局域网 Wi-Fi 与 5G 远程隧道）。
          </p>

          {cameraState !== 'unavailable' ? (
            <div className="qr-scan-viewport">
              <video ref={videoRef} className="qr-scan-video" playsInline muted autoPlay />
              <div className="qr-scan-reticle" aria-hidden="true" />
              <span className="qr-scan-badge">
                {cameraState === 'starting' ? '正在打开摄像头…' : '对准电脑屏幕二维码自动识别'}
              </span>
            </div>
          ) : (
            <div className="qr-scan-fallback-box">
              <IconQr size={34} />
              <p>{cameraHint}</p>
            </div>
          )}

          <input
            ref={cameraFileRef}
            type="file"
            accept="image/*"
            capture="environment"
            style={{ display: 'none' }}
            onChange={(e) => {
              const f = e.target.files?.[0]
              if (f) void decodeImageFile(f)
              e.target.value = ''
            }}
          />
          <input
            ref={albumFileRef}
            type="file"
            accept="image/*"
            style={{ display: 'none' }}
            onChange={(e) => {
              const f = e.target.files?.[0]
              if (f) void decodeImageFile(f)
              e.target.value = ''
            }}
          />

          <div className="od-sheet-foot cols-2" style={{ padding: 0, borderTop: 0 }}>
            <button type="button" className="btn-primary" onClick={() => cameraFileRef.current?.click()}>
              拍照识别二维码
            </button>
            <button type="button" className="btn-secondary" onClick={() => albumFileRef.current?.click()}>
              从相册选图
            </button>
          </div>

          {error && <p className="form-error">{error}</p>}

          <form className="field" onSubmit={submitManual} style={{ marginTop: 4 }}>
            <span className="field-label">或粘贴电脑端复制的单次配对链接</span>
            <div className="model-discover-row">
              <input
                className="input-text mono"
                value={manualUrl}
                onChange={(e) => setManualUrl(e.target.value)}
                placeholder="https://.../pair?code=..."
                autoComplete="off"
                spellCheck={false}
              />
              <button type="submit" className="btn-secondary is-sm" disabled={!manualUrl.trim()}>
                前往
              </button>
            </div>
          </form>
        </div>
      </section>
    </div>
  )
}
