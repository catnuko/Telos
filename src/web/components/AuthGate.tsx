import { useState, type FormEvent } from 'react'
import { api } from '../api'
import { TelosCompanion } from './Companion'
import { IconLock } from './Icons'

export function AuthGate({ onUnlocked }: { onUnlocked: () => void }) {
  const [token, setToken] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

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
      onUnlocked()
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
            <p>已启用访问口令保护，验证后 30 天内免重复输入。</p>
          </div>
        </div>
        <form className="auth-form" onSubmit={(e) => void submit(e)}>
          <label className="field">
            <span>访问口令</span>
            <input
              type="password"
              autoFocus
              autoComplete="current-password"
              placeholder="输入 TELOS_ACCESS_TOKEN"
              value={token}
              onChange={(e) => setToken(e.target.value)}
            />
          </label>
          {error && <div className="form-error">{error}</div>}
          <button className="btn-primary auth-submit" type="submit" disabled={!token.trim() || busy}>
            <IconLock size={14} />
            {busy ? '验证中…' : '进入助手'}
          </button>
        </form>
        <p className="auth-tip">
          iPhone 用户可在 Safari 点击底部「分享 → 添加到主屏幕」，以全屏独立应用方式长期使用。
        </p>
      </div>
    </div>
  )
}
