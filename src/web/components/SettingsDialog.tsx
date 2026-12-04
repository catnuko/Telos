import { useEffect, useMemo, useState } from 'react'
import type { EnginePermission, PlannerKind, SettingsPatch, SettingsState } from '../../shared/protocol'
import { api } from '../api'
import { useStore, type SettingsSection } from '../store'
import { IconCheck, IconDownload, IconTerminal, IconX } from './Icons'

/**
 * 设置面板：左侧分区，右侧是卡片。
 * 参考 OpenBot 的设置页——每个外部依赖都显示"装没装、连没连"，没装就给出安装入口，
 * 而不是给一堆输入框让人猜为什么发不出消息。
 */

const PLANNER_PRESETS: Array<{
  kind: PlannerKind
  name: string
  tagline: string
  baseUrl: string
  model: string
  keyHint: string
  needsKey: boolean
}> = [
  {
    kind: 'deepseek',
    name: 'DeepSeek',
    tagline: '便宜、稳定，工具调用够用',
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
    keyHint: 'sk-…',
    needsKey: true,
  },
  {
    kind: 'openai',
    name: 'OpenAI',
    tagline: '官方端点，模型选择最多',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
    keyHint: 'sk-…',
    needsKey: true,
  },
  {
    kind: 'ollama',
    name: 'Ollama 本地',
    tagline: '完全离线，不需要 Key',
    baseUrl: 'http://127.0.0.1:11434/v1',
    model: 'qwen2.5:7b',
    keyHint: '本地服务可留空',
    needsKey: false,
  },
  {
    kind: 'custom',
    name: '自定义端点',
    tagline: '任意 OpenAI 兼容网关 / vLLM',
    baseUrl: '',
    model: '',
    keyHint: '按服务商要求填写',
    needsKey: true,
  },
]

const PERMISSION_OPTIONS: Array<{ value: EnginePermission; label: string; hint: string }> = [
  { value: 'approve-reads', label: '只读自动，写操作问我', hint: '推荐：读文件不问，改文件/执行命令弹审批卡片' },
  { value: 'approve-all', label: '全部放行', hint: '不再弹卡片，风险自负' },
  { value: 'deny-all', label: '只读之外一律拒绝', hint: '最保守，只让它看，不让它动' },
]

type Section = SettingsSection

const SECTIONS: Array<{ id: Section; label: string; hint: string }> = [
  { id: 'planner', label: '模型', hint: '一套还是两套' },
  { id: 'engine', label: '执行内核', hint: 'opencode / ACP' },
  { id: 'workspace', label: '工作区与审批', hint: '它能碰什么' },
  { id: 'about', label: '关于', hint: '版本与路径' },
]

const MODES: Array<{
  value: 'single' | 'split'
  name: string
  tagline: string
  detail: string
}> = [
  {
    value: 'single',
    name: '单模型',
    tagline: '一套 opencode，主控也在里面',
    detail: '主控和执行者用同一个模型。主控靠 MCP 调 Telos 的建任务 / 派活工具，所以只需要配执行内核。',
  },
  {
    value: 'split',
    name: '双模型',
    tagline: '主控单独配一个端点',
    detail: '主控走 OpenAI 兼容接口（DeepSeek / OpenAI / 本地 Ollama），执行者走 opencode。要配两套。',
  },
]

export function SettingsDialog({ onClose }: { onClose: () => void }) {
  const [state, setState] = useState<SettingsState | null>(null)
  const [section, setSection] = useState<Section>(useStore.getState().settingsSection)
  const [draft, setDraft] = useState<SettingsPatch>({})
  const [key, setKey] = useState('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState<'save' | 'test' | 'probe' | 'install' | null>(null)
  const [installLog, setInstallLog] = useState('')

  const load = async () => {
    try {
      const next = await api<SettingsState>('/api/settings')
      setState(next)
      useStore.getState().setSettings(next)
      setDraft({
        mode: next.mode,
        plannerKind: next.planner.kind,
        baseUrl: next.planner.baseUrl,
        model: next.planner.model,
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

  useEffect(() => {
    void load()
  }, [])

  const preset = useMemo(
    () => PLANNER_PRESETS.find((p) => p.kind === draft.plannerKind) ?? PLANNER_PRESETS[0],
    [draft.plannerKind],
  )

  const patchLocal = (patch: SettingsPatch) => setDraft((prev) => ({ ...prev, ...patch }))

  const plan = (): SettingsPatch => ({ ...draft, ...(key.trim() ? { apiKey: key.trim() } : {}) })

  const save = async (then?: () => Promise<void>) => {
    setBusy(then ? 'test' : 'save')
    setNote('')
    try {
      const next = await api<SettingsState>('/api/settings', {
        method: 'POST',
        body: JSON.stringify(plan()),
      })
      setState(next)
      useStore.getState().setSettings(next)
      setKey('')
      const meta = useStore.getState().meta
      if (meta) {
        useStore.setState({
          meta: {
            ...meta,
            provider: next.mode === 'single' ? 'opencode' : next.planner.ready ? 'planner' : '未配置',
            model: next.mode === 'single' ? next.engine.model : next.planner.model,
            ready: next.ready,
          },
        })
      }
      setNote('已保存')
      if (then) await then()
    } catch (err) {
      setNote(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(null)
    }
  }

  const test = () =>
    save(async () => {
      try {
        const res = await api<{ ok: boolean; error?: string; model?: string }>('/api/settings/test', {
          method: 'POST',
        })
        setNote(res.ok ? `连接正常：${res.model}` : `连接失败：${res.error ?? '未知错误'}`)
      } catch (err) {
        setNote(`连接失败：${err instanceof Error ? err.message : String(err)}`)
      }
    })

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
    } catch (err) {
      setNote(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(null)
    }
  }

  const install = async () => {
    setBusy('install')
    setNote('正在安装 opencode（首次要下平台包，可能要几分钟）…')
    setInstallLog('')
    try {
      const res = await api<{ ok: boolean; output: string; engine: { installed: boolean } }>(
        '/api/settings/engine/install',
        { method: 'POST' },
      )
      setInstallLog(res.output)
      setNote(res.ok && res.engine.installed ? 'opencode 已安装' : '安装没有完成，看下面的输出')
      await load()
    } catch (err) {
      setNote(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(null)
    }
  }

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
                {item.id === 'planner' && state && (
                  <span
                    className={`rail-dot ${
                      state.mode === 'single' ? (state.engine.ready ? 'ok' : 'warn') : state.planner.ready ? 'ok' : 'warn'
                    }`}
                  />
                )}
                {item.id === 'engine' && state && (
                  <span className={`rail-dot ${state.engine.ready ? 'ok' : 'warn'}`} />
                )}
              </button>
            ))}
          </nav>

          <div className="settings-pane">
            {!state && <div className="settings-loading">读取中…</div>}

            {state && section === 'planner' && (() => {
              const mode = (draft.mode ?? state.mode) as 'single' | 'split'
              return (
                <>
                  <p className="pane-lead">
                    先决定用几套模型。单模型只配执行内核，主控通过 MCP 借用它的模型；双模型是主控单独挂一个
                    <span className="mono"> /chat/completions</span>。
                  </p>

                  <div className="preset-grid mode-grid">
                    {MODES.map((m) => {
                      const active = mode === m.value
                      return (
                        <button
                          key={m.value}
                          className={`preset ${active ? 'preset-on' : ''}`}
                          onClick={() => patchLocal({ mode: m.value })}
                        >
                          <span className="preset-name">{m.name}</span>
                          <span className="preset-tagline">{m.tagline}</span>
                          <span className="preset-detail">{m.detail}</span>
                          <span className="preset-foot">
                            {m.value === 'single' ? '只需执行内核' : '需要额外 Key'}
                            {active && <IconCheck size={12} />}
                          </span>
                        </button>
                      )
                    })}
                  </div>

                  {mode === 'single' ? (
                    <>
                      <div className="card">
                        <div className="card-head">
                          <span className="card-title">主控使用的模型</span>
                          <span className={`badge ${state.engine.ready ? 'badge-ok' : 'badge-warn'}`}>
                            {state.engine.ready ? `opencode ${state.engine.version ?? ''}` : '执行内核未安装'}
                          </span>
                        </div>
                        <div className="card-path mono">{state.engine.model}</div>
                        <div className="card-actions">
                          <button className="btn-ghost" onClick={() => setSection('engine')}>
                            去执行内核改模型
                          </button>
                        </div>
                        <p className="card-note">
                          主控拿到的是 Telos 的六个调度工具（建任务 / 列任务 / 派活 / 读技能），
                          通过本地 MCP 桥调用；它自己没有读写文件的能力，动手的永远是它派出去的执行者。
                        </p>
                      </div>
                      <p className="pane-lead muted">
                        单模型下不需要 API Key。执行内核的模型是免费的 <span className="mono">opencode/</span>
                        系列时，整套跑下来不花钱。
                      </p>
                    </>
                  ) : (
                    <>
                      <div className="preset-grid">
                        {PLANNER_PRESETS.map((p) => {
                          const active = draft.plannerKind === p.kind
                          return (
                            <button
                              key={p.kind}
                              className={`preset ${active ? 'preset-on' : ''}`}
                              onClick={() => {
                                const untouched = !draft.baseUrl || !draft.model
                                patchLocal({
                                  plannerKind: p.kind,
                                  ...(p.kind === 'custom' || untouched
                                    ? { baseUrl: p.baseUrl, model: p.model }
                                    : {}),
                                })
                              }}
                            >
                              <span className="preset-name">{p.name}</span>
                              <span className="preset-tagline">{p.tagline}</span>
                              <span className="preset-foot">
                                {p.needsKey ? '需要 Key' : '无需 Key'}
                                {active && <IconCheck size={12} />}
                              </span>
                            </button>
                          )
                        })}
                      </div>

                      <div className="field-row">
                        <label className="field">
                          <span>端点</span>
                          <input
                            className="mono"
                            value={draft.baseUrl ?? ''}
                            placeholder={preset.baseUrl || 'https://your-gateway/v1'}
                            onChange={(e) => patchLocal({ baseUrl: e.target.value })}
                          />
                        </label>
                        <label className="field">
                          <span>模型</span>
                          <input
                            className="mono"
                            value={draft.model ?? ''}
                            placeholder={preset.model || 'model-name'}
                            onChange={(e) => patchLocal({ model: e.target.value })}
                          />
                        </label>
                      </div>

                      <label className="field">
                        <span>API Key</span>
                        <input
                          type="password"
                          value={key}
                          placeholder={state.planner.hasKey ? '已保存，留空表示不修改' : preset.keyHint}
                          onChange={(e) => setKey(e.target.value)}
                        />
                        <em>只存在本机 ~/.telos/settings.json，接口不会回传明文。</em>
                      </label>

                      <div className="pane-actions">
                        <button className="btn-ghost" onClick={test} disabled={busy !== null}>
                          {busy === 'test' ? '测试中…' : '测试连接'}
                        </button>
                        <span className="pane-status">
                          {state.planner.ready ? `当前 ${state.planner.model}` : '还没配好，发消息会被拒绝'}
                        </span>
                      </div>
                    </>
                  )}
                </>
              )
            })()}

            {state && section === 'engine' && (
              <>
                <p className="pane-lead">
                  执行内核负责真的动手：读写文件、跑命令。Telos 通过 ACP 驱动本地
                  <span className="mono"> opencode acp</span>，所以它必须先装上。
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
                  </div>
                  {installLog && <pre className="card-log">{installLog}</pre>}
                </div>

                <div className="field-row">
                  <label className="field">
                    <span>模型</span>
                    <input
                      className="mono"
                      value={draft.opencodeModel ?? ''}
                      placeholder="opencode/big-pickle"
                      onChange={(e) => patchLocal({ opencodeModel: e.target.value })}
                    />
                    <em>免费的是 opencode/ 开头的几个。换模型只影响之后的任务。</em>
                  </label>
                  <label className="field">
                    <span>出网代理（可选）</span>
                    <input
                      className="mono"
                      value={draft.opencodeProxy ?? ''}
                      placeholder="http://127.0.0.1:7890"
                      onChange={(e) => patchLocal({ opencodeProxy: e.target.value })}
                    />
                  </label>
                </div>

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
                  <em>
                    {PERMISSION_OPTIONS.find((o) => o.value === (draft.enginePermission ?? state.engine.permission))?.hint}
                  </em>
                </label>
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
                        className={`seg ${((draft.approval ?? state.approval) === v) ? 'seg-on' : ''}`}
                        onClick={() => patchLocal({ approval: v })}
                      >
                        {v === 'ask' ? '写操作问我' : '全部放行'}
                      </button>
                    ))}
                  </div>
                  <em>只管主控自己的工具；执行内核的权限由上面「权限策略」单独控制。</em>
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
                  <span>模式</span>
                  <span className="mono">{state.mode === 'single' ? '单模型（都走 opencode）' : '双模型（主控另配）'}</span>
                  <span>主控</span>
                  <span className="mono">
                    {state.mode === 'single'
                      ? `opencode · ${state.engine.model}`
                      : `${state.planner.kind} · ${state.planner.model}`}
                  </span>
                  <span>执行内核</span>
                  <span className="mono">
                    opencode {state.engine.version ?? '—'} · {state.engine.permission}
                  </span>
                </div>
                <p className="pane-lead">
                  Telos 是一个本地优先的 agent harness：一个 daemon，多个终端。执行能力来自 ACP
                  协议上的 opencode，而不是自己拼命令行。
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
          <span className="pane-status">{note}</span>
          <div className="foot-actions">
            <button className="btn-ghost" onClick={onClose}>
              关闭
            </button>
            <button className="btn-primary" onClick={() => save()} disabled={busy !== null}>
              {busy === 'save' ? '保存中…' : '保存'}
            </button>
          </div>
        </footer>
      </div>
    </div>
  )
}
