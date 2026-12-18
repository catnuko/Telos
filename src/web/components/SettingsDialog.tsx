import { useEffect, useMemo, useState } from 'react'
import type { EngineModelsBody, EnginePermission, SettingsPatch, SettingsState } from '../../shared/protocol'
import { api } from '../api'
import { getDesktopApi } from '../desktop'
import { useStore, type SettingsSection } from '../store'
import { IconDownload, IconTerminal, IconX } from './Icons'

/**
 * 设置面板：左侧分区，右侧是卡片。
 * 只有一套模型 —— 主控和执行者都跑在 opencode 上，所以这里没有"模型服务"分区，
 * 也没有 API Key：模型是执行内核自己报的列表里选一个。
 */

const PERMISSION_OPTIONS: Array<{ value: EnginePermission; label: string; hint: string }> = [
  { value: 'approve-reads', label: '只读自动，写操作问我', hint: '推荐：读文件不问，改文件/执行命令弹审批卡片' },
  { value: 'approve-all', label: '全部放行', hint: '不再弹卡片，风险自负' },
  { value: 'deny-all', label: '只读之外一律拒绝', hint: '最保守，只让它看，不让它动' },
]

type Section = SettingsSection

const SECTIONS: Array<{ id: Section; label: string; hint: string }> = [
  { id: 'engine', label: '执行内核', hint: 'opencode / 模型' },
  { id: 'workspace', label: '工作区与审批', hint: '它能碰什么' },
  { id: 'about', label: '关于', hint: '版本与路径' },
]

export function SettingsDialog({ onClose }: { onClose: () => void }) {
  const [state, setState] = useState<SettingsState | null>(null)
  const [section, setSection] = useState<Section>(useStore.getState().settingsSection)
  const [draft, setDraft] = useState<SettingsPatch>({})
  const [models, setModels] = useState<EngineModelsBody | null>(null)
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState<'save' | 'probe' | 'install' | 'choose' | 'models' | null>(null)
  const [installLog, setInstallLog] = useState('')
  const desktopApi = getDesktopApi()

  const load = async () => {
    try {
      const next = await api<SettingsState>('/api/settings')
      setState(next)
      useStore.getState().setSettings(next)
      setDraft({
        opencodeModel: next.engine.model,
        opencodeProxy: next.engine.proxy,
        enginePermission: next.engine.permission,
        approval: next.approval,
        maxSteps: next.maxSteps,
      })
    } catch (err) {
      setNote(err instanceof Error ? err.message : String(err))
    }
  }

  const loadModels = async (force = false) => {
    setBusy('models')
    try {
      const res = await api<EngineModelsBody>(force ? '/api/settings/models?force=1' : '/api/settings/models')
      setModels(res)
      if (res.error) setNote(`取模型列表失败：${res.error}`)
      else if (force) setNote(`执行内核报了 ${res.models.length} 个模型`)
    } catch (err) {
      setNote(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(null)
    }
  }

  useEffect(() => {
    void load()
    void loadModels()
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && busy === null) onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [busy, onClose])

  useEffect(() => {
    const off = desktopApi?.onOpencodeProgress?.(({ message, percent }) => {
      setNote(percent != null ? `${message} (${percent}%)` : message)
    })
    return () => off?.()
  }, [desktopApi])

  /** 下拉框的选项：内核报的清单打底，当前值不在里面也要能显示出来 */
  const options = useMemo(() => {
    const list = models?.models ?? []
    const current = draft.opencodeModel ?? state?.engine.model ?? ''
    if (current && !list.includes(current)) return [current, ...list]
    return list
  }, [models, draft.opencodeModel, state?.engine.model])

  const patchLocal = (patch: SettingsPatch) => setDraft((prev) => ({ ...prev, ...patch }))

  const save = async () => {
    setBusy('save')
    setNote('')
    try {
      const next = await api<SettingsState>('/api/settings', {
        method: 'POST',
        body: JSON.stringify(draft),
      })
      setState(next)
      useStore.getState().setSettings(next)
      const meta = useStore.getState().meta
      if (meta) {
        useStore.setState({
          meta: { ...meta, model: next.engine.model, approval: next.approval, ready: next.ready },
        })
      }
      setNote('已保存')
    } catch (err) {
      setNote(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(null)
    }
  }

  const probe = async () => {
    setBusy('probe')
    setNote('')
    try {
      const res = await api<{ installed: boolean; version: string | null; path: string | null }>(
        '/api/settings/engine/probe',
        { method: 'POST' },
      )
      setNote(res.installed ? `已找到 opencode ${res.version ?? ''}`.trim() : '没有找到 opencode')
      await load()
      await loadModels()
    } catch (err) {
      setNote(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(null)
    }
  }

  const install = async () => {
    setBusy('install')
    setNote(desktopApi ? '正在下载并安装 opencode…' : '正在安装 opencode（首次要下平台包，可能要几分钟）…')
    setInstallLog('')
    try {
      const res = desktopApi
        ? await desktopApi.installOpencode()
        : await api<{ ok: boolean; output: string; engine: { installed: boolean } }>(
            '/api/settings/engine/install',
            { method: 'POST' },
          )
      setInstallLog(res.output)
      if (res.ok) {
        setNote('opencode 已安装')
        await load()
        await loadModels()
      } else {
        setNote('安装没有完成，看下面的输出')
      }
    } catch (err) {
      setNote(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(null)
    }
  }

  const choose = async () => {
    if (!desktopApi) return
    setBusy('choose')
    setNote('请选择 opencode 可执行文件…')
    setInstallLog('')
    try {
      const res = await desktopApi.chooseOpencode()
      setInstallLog(res.output)
      if (res.ok) {
        setNote('已选择 opencode')
        await load()
        await loadModels()
      } else {
        setNote(res.output)
      }
    } catch (err) {
      setNote(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(null)
    }
  }

  const isDirty = Boolean(
    state &&
      ((draft.opencodeModel ?? state.engine.model) !== state.engine.model ||
        (draft.opencodeProxy ?? state.engine.proxy) !== state.engine.proxy ||
        (draft.enginePermission ?? state.engine.permission) !== state.engine.permission ||
        (draft.approval ?? state.approval) !== state.approval ||
        (draft.maxSteps ?? state.maxSteps) !== state.maxSteps),
  )

  return (
    <div className="settings-mask" onClick={onClose}>
      <div className="settings" onClick={(e) => e.stopPropagation()}>
        <header className="settings-head">
          <div className="settings-title">
            <h2>设置</h2>
            <span className={`badge ${state?.ready ? 'badge-ok' : 'badge-warn'}`}>
              {state?.ready ? '已就绪' : '未就绪'}
            </span>
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="关闭">
            <IconX size={16} />
          </button>
        </header>

        <div className="settings-body">
          <nav className="settings-rail">
            {SECTIONS.map((item) => (
              <button
                key={item.id}
                className={`rail-item ${section === item.id ? 'rail-on' : ''}`}
                onClick={() => setSection(item.id)}
              >
                <span className="rail-label">{item.label}</span>
                <span className="rail-hint">{item.hint}</span>
                {item.id === 'engine' && state && (
                  <span className={`rail-dot ${state.engine.ready ? 'ok' : 'warn'}`} />
                )}
              </button>
            ))}
          </nav>

          <div className="settings-pane">
            {!state && <div className="settings-loading">读取中…</div>}

            {state && section === 'engine' && (
              <>
                <p className="pane-lead">
                  执行内核是唯一的模型来源：主控在上面做调度，它派出的执行者也在上面干活。
                  Telos 通过 ACP 驱动本地 <span className="mono">opencode acp</span>，所以它必须先装上。
                </p>

                <div className="card">
                  <div className="card-head">
                    <span className="card-title">
                      <IconTerminal size={14} /> opencode
                    </span>
                    <span className={`badge ${state.engine.ready ? 'badge-ok' : 'badge-warn'}`}>
                      {state.engine.ready ? `已安装 ${state.engine.version ?? ''}` : '未安装'}
                    </span>
                  </div>
                  <div className="card-path mono">{state.engine.path ?? '—'}</div>
                  <div className="card-actions">
                    <button className="btn-ghost" onClick={probe} disabled={busy !== null}>
                      {busy === 'probe' ? '检测中…' : '检测'}
                    </button>
                    <button className="btn-primary" onClick={install} disabled={busy !== null}>
                      <IconDownload size={13} />
                      {busy === 'install' ? '安装中…' : state.engine.ready ? '重新安装' : '安装'}
                    </button>
                    {desktopApi && (
                      <button className="btn-ghost" onClick={choose} disabled={busy !== null}>
                        {busy === 'choose' ? '选择中…' : '选择文件'}
                      </button>
                    )}
                  </div>
                  {installLog && <pre className="card-log">{installLog}</pre>}
                </div>

                <label className="field">
                  <span>模型</span>
                  <div className="select-row">
                    <select
                      className="mono"
                      value={draft.opencodeModel ?? state.engine.model}
                      onChange={(e) => patchLocal({ opencodeModel: e.target.value })}
                      disabled={!options.length}
                    >
                      {!options.length && <option value={state.engine.model}>{state.engine.model}</option>}
                      {options.map((m) => (
                        <option key={m} value={m}>
                          {m}
                          {m.includes('-free') || m === 'opencode/big-pickle' ? '（免费）' : ''}
                        </option>
                      ))}
                    </select>
                    <button
                      className="btn-ghost"
                      onClick={() => loadModels(true)}
                      disabled={busy !== null}
                      title="重新向执行内核要一次模型清单"
                    >
                      {busy === 'models' ? '刷新中…' : '刷新'}
                    </button>
                  </div>
                  <em>
                    列表来自内核自己报的模型清单{options.length ? `（${options.length} 个）` : ''}。换模型只影响之后的任务。
                  </em>
                </label>

                <div className="field-row">
                  <label className="field">
                    <span>出网代理（可选）</span>
                    <input
                      className="mono"
                      value={draft.opencodeProxy ?? ''}
                      placeholder="http://127.0.0.1:7890"
                      onChange={(e) => patchLocal({ opencodeProxy: e.target.value })}
                    />
                  </label>
                  <label className="field">
                    <span>权限策略</span>
                    <select
                      value={draft.enginePermission ?? state.engine.permission}
                      onChange={(e) => patchLocal({ enginePermission: e.target.value })}
                    >
                      {PERMISSION_OPTIONS.map((o) => (
                        <option key={o.value} value={o.value}>
                          {o.label}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                <p className="pane-lead muted">
                  {PERMISSION_OPTIONS.find((o) => o.value === (draft.enginePermission ?? state.engine.permission))
                    ?.hint ?? ''}
                </p>
              </>
            )}

            {state && section === 'workspace' && (
              <>
                <p className="pane-lead">这里是它的活动范围。改动工作区需要重启 daemon（走环境变量）。</p>

                <label className="field">
                  <span>工作区</span>
                  <input className="mono" value={state.workspace} readOnly />
                  <em>执行内核的所有读写都发生在这个目录下。</em>
                </label>

                <fieldset className="fieldset">
                  <legend>Telos 工具的审批</legend>
                  <div className="segmented">
                    {(['ask', 'auto'] as const).map((v) => (
                      <button
                        key={v}
                        className={`seg ${(draft.approval ?? state.approval) === v ? 'seg-on' : ''}`}
                        onClick={() => patchLocal({ approval: v })}
                      >
                        {v === 'ask' ? '写操作问我' : '全部放行'}
                      </button>
                    ))}
                  </div>
                  <em>只管主控自己的调度工具；执行内核的权限由「执行内核 → 权限策略」单独控制。</em>
                </fieldset>

                <label className="field narrow">
                  <span>单轮最多几步</span>
                  <input
                    type="number"
                    min={1}
                    max={40}
                    value={draft.maxSteps ?? state.maxSteps}
                    onChange={(e) => patchLocal({ maxSteps: Number(e.target.value) })}
                  />
                </label>
              </>
            )}

            {state && section === 'about' && (
              <>
                <div className="about-grid">
                  <span>版本</span>
                  <span className="mono">{state.version}</span>
                  <span>数据目录</span>
                  <span className="mono">{state.home}</span>
                  <span>工作区</span>
                  <span className="mono">{state.workspace}</span>
                  <span>主控与执行者</span>
                  <span className="mono">opencode {state.engine.version ?? '—'} · {state.engine.model}</span>
                </div>
                <p className="pane-lead">
                  Telos 是一个本地优先的 agent harness：一个 daemon，多个终端。只有一套模型 ——
                  主控通过本地 MCP 调 Telos 的调度工具，执行能力来自 ACP 上的 opencode。
                </p>
                <div className="pane-actions">
                  <a className="link" href="https://github.com/catnuko/Telos" target="_blank" rel="noreferrer">
                    github.com/catnuko/Telos
                  </a>
                </div>
              </>
            )}
          </div>
        </div>

        <footer className="settings-foot">
          <span className="pane-status">
            {note || (isDirty ? '有未保存的修改' : '')}
          </span>
          <div className="foot-actions">
            <button className="btn-ghost" onClick={onClose}>
              关闭
            </button>
            <button className="btn-primary" onClick={save} disabled={busy !== null || !isDirty}>
              {busy === 'save' ? '保存中…' : '保存'}
            </button>
          </div>
        </footer>
      </div>
    </div>
  )
}
