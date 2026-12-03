import { useEffect, useState } from 'react'
import { api } from '../api'
import { useStore } from '../store'

interface Settings {
  engine: 'mock' | 'opencode'
  opencodeModel: string
  opencodeProxy: string
  baseUrl: string
  llmModel: string
  hasKey: boolean
  provider: string
  model: string
}

const EMPTY: Settings = {
  engine: 'mock',
  opencodeModel: 'opencode/big-pickle',
  opencodeProxy: '',
  baseUrl: 'https://api.deepseek.com/v1',
  llmModel: 'deepseek-chat',
  hasKey: false,
  provider: 'mock',
  model: 'mock-dispatcher',
}

/** 运行时配置：换内核、填模型端点。改完立刻生效，不需要重启 daemon。 */
export function SettingsDialog({ onClose }: { onClose: () => void }) {
  const [form, setForm] = useState<Settings>(EMPTY)
  const [key, setKey] = useState('')
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')

  useEffect(() => {
    void api<Settings>('/api/settings').then(setForm).catch(() => setNote('读取配置失败'))
  }, [])

  const save = async () => {
    setBusy(true)
    setNote('')
    try {
      const next = await api<Settings>('/api/settings', {
        method: 'POST',
        body: JSON.stringify({
          engine: form.engine,
          opencodeModel: form.opencodeModel,
          opencodeProxy: form.opencodeProxy,
          baseUrl: form.baseUrl,
          llmModel: form.llmModel,
          ...(key.trim() ? { apiKey: key.trim() } : {}),
        }),
      })
      setForm(next)
      setKey('')
      const meta = useStore.getState().meta
      if (meta) useStore.setState({ meta: { ...meta, provider: next.provider, model: next.model } })
      setNote('已保存，下一条消息生效')
    } catch (err) {
      setNote(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="modal-mask" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <header className="modal-head">
          <h3>运行配置</h3>
          <button className="icon-btn" onClick={onClose} aria-label="关闭">
            ✕
          </button>
        </header>

        <label className="field">
          <span>worker 执行内核</span>
          <select
            value={form.engine}
            onChange={(e) => setForm({ ...form, engine: e.target.value as Settings['engine'] })}
          >
            <option value="mock">内置循环（离线可用，用于验证链路）</option>
            <option value="opencode">opencode CLI（真实执行）</option>
          </select>
          <em>mock 只跑通「建任务 → 派发 → 回填」；opencode 才真的动手改文件。</em>
        </label>

        <label className="field">
          <span>opencode 模型</span>
          <input
            value={form.opencodeModel}
            onChange={(e) => setForm({ ...form, opencodeModel: e.target.value })}
            placeholder="opencode/big-pickle"
          />
          <em>格式 provider/model。本地装了 opencode 时用它自己的模型列表。</em>
        </label>

        <label className="field">
          <span>opencode 代理（可选）</span>
          <input
            value={form.opencodeProxy}
            onChange={(e) => setForm({ ...form, opencodeProxy: e.target.value })}
            placeholder="http://127.0.0.1:7890"
          />
        </label>

        <div className="modal-sep">主控 planner（可选）</div>

        <label className="field">
          <span>OpenAI 兼容端点</span>
          <input
            value={form.baseUrl}
            onChange={(e) => setForm({ ...form, baseUrl: e.target.value })}
            placeholder="https://api.deepseek.com/v1"
          />
        </label>

        <label className="field">
          <span>模型</span>
          <input
            value={form.llmModel}
            onChange={(e) => setForm({ ...form, llmModel: e.target.value })}
            placeholder="deepseek-chat"
          />
        </label>

        <label className="field">
          <span>API Key</span>
          <input
            type="password"
            value={key}
            onChange={(e) => setKey(e.target.value)}
            placeholder={form.hasKey ? '已配置，留空则不修改' : 'sk-...'}
          />
          <em>不填也能用：主控会退化成本地确定性调度，只把活派给 worker。</em>
        </label>

        <footer className="modal-foot">
          <span className="modal-note">{note}</span>
          <button className="btn-primary" onClick={save} disabled={busy}>
            {busy ? '保存中…' : '保存'}
          </button>
        </footer>
      </div>
    </div>
  )
}
