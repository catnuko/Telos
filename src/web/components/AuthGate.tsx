import { useEffect, useState, type FormEvent } from 'react'
import type { AuthStatusBody } from '../../shared/protocol'
import { api } from '../api'
import { getDesktopApi } from '../desktop'
import { TelosCompanion } from './Companion'
import { IconLock, IconQr } from './Icons'
import {
  hasNativeTelosNavBridge,
  isNativeTelosShell,
  launchQrScanner,
  QrScannerSheet,
  requestNativeDisconnect,
} from './QrScannerSheet'

export function AuthGate({ onUnlocked }: { onUnlocked: (required?: boolean) => void }) {
  const [token, setToken] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [scannerOpen, setScannerOpen] = useState(false)

  const isDesktopLayout =
    Boolean(getDesktopApi()) ||
    (typeof window !== 'undefined' && window.innerWidth > 860 && !isNativeTelosShell())

  // 若守护进程热更新或本机免密策略就绪，自动感知并直接解锁进入
  useEffect(() => {
    let active = true
    const check = () => {
      void api<AuthStatusBody>('/api/auth/status')
        .then((res) => {
          if (!active) return
          if (!res.required || res.authenticated) {
            onUnlocked(res.required)
          }
        })
        .catch(() => undefined)
    }
    check()
    const timer = window.setInterval(check, 2000)
    window.addEventListener('focus', check)
    return () => {
      active = false
      window.clearInterval(timer)
      window.removeEventListener('focus', check)
    }
  }, [onUnlocked])

  async function submit(e: FormEvent) {
    e.preventDefault()
    const clean = token.trim()
    if (!clean || busy) return
    setBusy(true)
    setError('')
    try {
      await api<{ ok: boolean }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ token: clean }),
      })
      onUnlocked(true)
    } catch (err) {
      setError(err instanceof Error ? err.message : '口令验证失败')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="auth-gate">
      <div className="auth-card">
        <div className="auth-brand">
          <span className="brand-orb">
            <TelosCompanion mood="sleeping" size={56} />
          </span>
          <div>
            <h1>解锁 Telos</h1>
            <p>
              {isDesktopLayout
                ? '当前通过远程或局域网访问，请输入访问口令解锁（30 天内免重复验证）。'
                : '支持手机扫码一键免密配对，或输入口令解锁（30 天内免重复验证）。'}
            </p>
          </div>
        </div>

        {!isDesktopLayout && (
          <>
            <button
              type="button"
              className="btn-primary auth-submit auth-qr-btn"
              onClick={() => launchQrScanner(() => setScannerOpen(true))}
            >
              <IconQr size={17} />
              <span>扫码连接电脑端（免输口令）</span>
            </button>

            <div className="auth-divider">
              <span>或输入访问口令</span>
            </div>
          </>
        )}

        <form className="auth-form" onSubmit={(e) => void submit(e)}>
          <label className="field">
            <span>访问口令</span>
            <input
              type="password"
              autoFocus={isDesktopLayout}
              autoComplete="current-password"
              placeholder="输入访问口令"
              value={token}
              onChange={(e) => setToken(e.target.value)}
            />
          </label>
          {error && <div className="form-error">{error}</div>}
          <button
            className={`${isDesktopLayout ? 'btn-primary' : 'btn-secondary'} auth-submit`}
            type="submit"
            disabled={!token.trim() || busy}
          >
            <IconLock size={14} />
            {busy ? '验证中…' : '口令验证进入'}
          </button>
        </form>

        {hasNativeTelosNavBridge() ? (
          <button type="button" className="auth-switch-host" onClick={requestNativeDisconnect}>
            更换连接的电脑地址 →
          </button>
        ) : (
          <p className="auth-tip">
            {isDesktopLayout
              ? '提示：在运行 Telos 的电脑本机打开桌面端无需口令，可直接进入。'
              : '电脑端打开「设置 → 移动端连接」即可看到配对二维码；也可用 iPhone 系统相机直接扫码打开。'}
          </p>
        )}
      </div>

      <QrScannerSheet open={scannerOpen} onClose={() => setScannerOpen(false)} />
    </div>
  )
}
