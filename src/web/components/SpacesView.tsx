import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { SpaceBundle, SpaceContextPayload, SpaceSnapshotMeta, SpaceSummary } from '../../shared/protocol'
import { api } from '../api'
import { triggerHaptic } from '../gestures'
import { spaceList, useStore } from '../store'
import { getTheme } from '../theme'
import { formatShortDateTime, resolveAccentHex } from './GenerativeUICards'
import {
  IconArrowUpRight,
  IconCheckCircle,
  IconChevronLeft,
  IconClock,
  IconEqualMenu,
  IconHistory,
  IconMore,
  IconRefresh,
  IconSearch,
  IconSpaces,
  IconSpark,
  IconSpinner,
  IconTrash,
  IconWand,
  IconX,
  TelosSemanticIcon,
} from './Icons'

const INSPIRATION_PROMPTS = [
  {
    icon: 'server',
    color: '#0071e3',
    title: '个人资源与截止日台账',
    subtitle: '统一追踪服务器、订阅、试用账号与临近截止告警，支持搜索筛选和每日自动刷新',
    prompt:
      '帮我在空间里创建一个「个人资源与截止日台账」小应用：顶部显示资源总数、更新时间和「立即刷新」按钮，支持关键词搜索和分类筛选标签（服务器与域名、订阅与节点、账号与试用、收藏网站、交付文件、草稿与清单），高亮展示「临近截止」提醒卡片，下面按分类列出状态，并配置每天早 8 点自动刷新。',
  },
  {
    icon: 'creditcard',
    color: '#ea580c',
    title: '订阅与账单到期雷达',
    subtitle: '按月统计固定开销，自动提前 3 天标橙提醒即将续费或需取消的试用',
    prompt:
      '帮我在空间里创建一个「订阅与账单到期雷达」应用：统计每月与每年总支出，顶部突出展示 7 天内即将续费/到期的服务，支持我点击卡片直接跳回主聊让你跟进取消或续费。',
  },
  {
    icon: 'checklist',
    color: '#16a34a',
    title: '每日习惯与复盘打卡',
    subtitle: '轻量即时响应的每日打卡板，点击即保存进度并展示连续天数',
    prompt:
      '帮我在空间里创建一个「每日习惯与复盘打卡」应用：支持直接点击打卡并自动通过 window.telos.setData 持久化，展示今日完成进度条、连续打卡天数和一句简短复盘记录。',
  },
] as const

const SECRET_KEY_RE = /(secret|token|password|passwd|api[_-]?key|authorization|cookie|private[_-]?key)/i

function sanitizeValue(val: unknown): unknown {
  if (val === null || val === undefined) return val
  if (typeof val === 'string') {
    return val.replace(/\b(sk-[A-Za-z0-9_-]{12,}|Bearer\s+[A-Za-z0-9._-]{12,})\b/g, '[REDACTED]')
  }
  if (Array.isArray(val)) return val.map(sanitizeValue)
  if (typeof val === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      if (SECRET_KEY_RE.test(k)) continue
      out[k] = sanitizeValue(v)
    }
    return out
  }
  return val
}

function buildSandboxedSpaceSrcDoc(
  bundle: SpaceBundle,
  channelToken: string,
  theme: 'light' | 'dark',
): string {
  const strictCsp = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' blob: data:; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none';">`

  const tokensCss = `<style id="telos-design-tokens">
:root {
  color-scheme: ${theme};
  --telos-bg: ${theme === 'dark' ? '#0b111a' : '#f4f6fa'};
  --telos-surface: ${theme === 'dark' ? '#141d2b' : '#ffffff'};
  --telos-surface-2: ${theme === 'dark' ? '#1c283b' : '#eef2f7'};
  --telos-border: ${theme === 'dark' ? 'rgba(148, 163, 184, 0.16)' : 'rgba(15, 23, 42, 0.09)'};
  --telos-text: ${theme === 'dark' ? '#f1f5f9' : '#0f172a'};
  --telos-muted: ${theme === 'dark' ? '#94a3b8' : '#64748b'};
  --telos-accent: ${theme === 'dark' ? '#60a5fa' : '#2563eb'};
  --telos-accent-soft: ${theme === 'dark' ? 'rgba(96, 165, 250, 0.18)' : 'rgba(37, 99, 235, 0.14)'};
  --telos-green: ${theme === 'dark' ? '#4ade80' : '#16a34a'};
  --telos-orange: ${theme === 'dark' ? '#fb923c' : '#ea580c'};
  --telos-red: ${theme === 'dark' ? '#f87171' : '#dc2626'};
  --telos-radius: 16px;
  --telos-font: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Helvetica Neue", sans-serif;
}
*, *::before, *::after { box-sizing: border-box; -webkit-tap-highlight-color: transparent; }
html, body {
  margin: 0;
  padding: 0;
  background: var(--telos-bg);
  color: var(--telos-text);
  font-family: var(--telos-font);
  -webkit-font-smoothing: antialiased;
  min-height: 100%;
}
body { padding-bottom: 28px; }
</style>`

  const metaObj = {
    id: bundle.space.id,
    name: bundle.space.name,
    version: bundle.space.version,
    updatedAt: bundle.space.updatedAt,
    dataUpdatedAt: bundle.space.dataUpdatedAt,
    autoRefreshCron: bundle.space.autoRefreshCron ?? null,
    isPaired: true,
  }
  const safeMetaJson = JSON.stringify(metaObj).replace(/</g, '\\u003c')
  const safeInitialData = JSON.stringify(bundle.data ?? {}).replace(/</g, '\\u003c')
  const safeToken = JSON.stringify(channelToken)

  const bridgeJs = `<script>
(function() {
  if (window.telos && window.telos.__installed) return;
  var TOKEN = ${safeToken};
  var cachedData = ${safeInitialData};
  var pending = {};
  var seq = 1;

  function invoke(method, params) {
    return new Promise(function(resolve, reject) {
      var id = 'req_' + (seq++);
      pending[id] = { resolve: resolve, reject: reject };
      try {
        window.parent.postMessage({
          __telosSpaceBridge: true,
          token: TOKEN,
          id: id,
          method: method,
          params: params || {}
        }, '*');
      } catch (err) {
        delete pending[id];
        reject(err);
      }
    });
  }

  window.addEventListener('message', function(ev) {
    var msg = ev.data;
    if (!msg || msg.__telosSpaceHost !== true || msg.token !== TOKEN) return;
    if (msg.type === 'resolve') {
      var p = pending[msg.id];
      if (!p) return;
      delete pending[msg.id];
      if (msg.ok) {
        if (msg.method === 'setData' && msg.value && typeof msg.value === 'object') {
          cachedData = msg.value;
        }
        p.resolve(msg.value);
      } else {
        p.reject(new Error(typeof msg.value === 'string' ? msg.value : 'Bridge error'));
      }
    } else if (msg.type === 'dataUpdated') {
      cachedData = msg.data || {};
      if (msg.meta && typeof msg.meta === 'object') {
        window.telos.space = Object.assign({}, window.telos.space, msg.meta);
      }
      window.dispatchEvent(new CustomEvent('telos:dataUpdated', { detail: cachedData }));
    }
  });

  window.telos = {
    __installed: true,
    space: ${safeMetaJson},
    getData: function() { return invoke('getData', {}); },
    setData: function(data, opts) {
      var o = opts || {};
      return invoke('setData', {
        data: data || {},
        mode: o.mode === 'replace' || o.replace === true ? 'replace' : 'merge',
        summary: typeof o.summary === 'string' ? o.summary : null,
        badge: typeof o.badge === 'string' ? o.badge : null
      });
    },
    queryContext: function(scope) {
      return invoke('queryContext', { scope: typeof scope === 'string' ? scope : 'all' });
    },
    runAction: function(action, payload) {
      return invoke('runAction', {
        action: typeof action === 'string' && action.trim() ? action.trim() : 'refresh',
        payload: payload && typeof payload === 'object' ? payload : null
      });
    },
    openChat: function(prompt, opts) {
      var o = opts || {};
      return invoke('openChat', {
        prompt: String(prompt || ''),
        autoSend: o.autoSend !== false
      });
    },
    toast: function(text, level) {
      return invoke('toast', { text: String(text || ''), level: typeof level === 'string' ? level : 'info' });
    },
    haptic: function(style) {
      return invoke('haptic', { style: typeof style === 'string' ? style : 'light' });
    }
  };
})();
</script>`

  const rawHtml =
    bundle.html?.trim() ||
    `<!doctype html><html><body><div style="padding:32px;text-align:center;color:var(--telos-muted);">该空间暂无页面内容</div></body></html>`

  const headSnippet = `\n${strictCsp}\n${tokensCss}\n${bridgeJs}\n`
  if (/<head[^>]*>/i.test(rawHtml)) {
    return rawHtml.replace(/<head[^>]*>/i, (m) => `${m}${headSnippet}`)
  }
  if (/<html[^>]*>/i.test(rawHtml)) {
    return rawHtml.replace(/<html[^>]*>/i, (m) => `${m}<head>${headSnippet}</head>`)
  }
  return `<!doctype html><html><head>${headSnippet}</head><body>${rawHtml}</body></html>`
}

export function SpacesView() {
  const spacesMap = useStore((s) => s.spaces)
  const activeSpaceAppId = useStore((s) => s.activeSpaceAppId)
  const refreshingSpaceIds = useStore((s) => s.refreshingSpaceIds)
  const assistantName = useStore((s) => s.assistantName)
  const openSpaceApp = useStore((s) => s.openSpaceApp)
  const setSpaceRefreshing = useStore((s) => s.setSpaceRefreshing)
  const upsertSpaceLocal = useStore((s) => s.upsertSpaceLocal)
  const removeSpaceLocal = useStore((s) => s.removeSpaceLocal)
  const injectChatDraft = useStore((s) => s.injectChatDraft)
  const toggleMobileDrawer = useStore((s) => s.toggleMobileDrawer)
  const toggleSidebarCollapsed = useStore((s) => s.toggleSidebarCollapsed)
  const notify = useStore((s) => s.notify)

  const [searchText, setSearchText] = useState('')
  const [syncingList, setSyncingList] = useState(false)
  const [menuSpaceId, setMenuSpaceId] = useState<string | null>(null)
  const [pendingDelete, setPendingDelete] = useState<SpaceSummary | null>(null)
  const [deleting, setDeleting] = useState(false)

  const orderedSpaces = useMemo(() => spaceList(spacesMap), [spacesMap])

  const refreshSpacesList = useCallback(async () => {
    setSyncingList(true)
    try {
      const latest = await api<SpaceSummary[]>('/api/spaces')
      for (const sp of latest) upsertSpaceLocal(sp)
    } catch {
      // ignore offline
    } finally {
      setSyncingList(false)
    }
  }, [upsertSpaceLocal])

  useEffect(() => {
    void refreshSpacesList()
  }, [refreshSpacesList])

  useEffect(() => {
    if (!menuSpaceId) return
    const close = () => setMenuSpaceId(null)
    document.addEventListener('mousedown', close)
    return () => document.removeEventListener('mousedown', close)
  }, [menuSpaceId])

  const filteredSpaces = useMemo(() => {
    const q = searchText.trim().toLowerCase()
    if (!q) return orderedSpaces
    return orderedSpaces.filter(
      (sp) =>
        sp.name.toLowerCase().includes(q) ||
        sp.description.toLowerCase().includes(q) ||
        (sp.summary?.toLowerCase().includes(q) ?? false) ||
        (sp.badge?.toLowerCase().includes(q) ?? false),
    )
  }, [orderedSpaces, searchText])

  async function triggerSpaceRefresh(sp: SpaceSummary) {
    if (refreshingSpaceIds[sp.id]) return
    setSpaceRefreshing(sp.id, true)
    try {
      await api(`/api/spaces/${sp.id}/action`, {
        method: 'POST',
        body: JSON.stringify({ action: 'refresh' }),
      })
      notify('info', `正在让 ${assistantName} 刷新「${sp.name}」数据…`)
    } catch (err) {
      notify('error', err instanceof Error ? err.message : '触发空间刷新失败')
    } finally {
      window.setTimeout(() => setSpaceRefreshing(sp.id, false), 1200)
    }
  }

  async function confirmDeleteSpace() {
    if (!pendingDelete || deleting) return
    setDeleting(true)
    try {
      await api(`/api/spaces/${pendingDelete.id}`, { method: 'DELETE' })
      removeSpaceLocal(pendingDelete.id)
      notify('info', `已删除空间「${pendingDelete.name}」`)
      setPendingDelete(null)
    } catch (err) {
      notify('error', err instanceof Error ? err.message : '删除空间失败')
    } finally {
      setDeleting(false)
    }
  }

  function handleMenuClick() {
    if (window.innerWidth <= 860) toggleMobileDrawer('sidebar')
    else toggleSidebarCollapsed()
  }

  if (activeSpaceAppId) {
    return (
      <SpaceRunnerView
        spaceId={activeSpaceAppId}
        onBack={() => openSpaceApp(null)}
        onTriggerRefresh={triggerSpaceRefresh}
      />
    )
  }

  return (
    <main className="main space-canvas liquid-ambient-stage">
      <header className="screen-top">
        <div className="navbar is-root">
          <button
            type="button"
            className="icon-btn mobile-only-menu"
            onClick={handleMenuClick}
            aria-label="打开对话列表"
          >
            <IconEqualMenu size={21} />
          </button>
          <div className="navbar-main">
            <h1 className="navbar-title">空间</h1>
            <p className="navbar-sub">
              {orderedSpaces.length > 0
                ? `${orderedSpaces.length} 个由对话生成的个人交互小应用`
                : `由 ${assistantName} 为你按需构建的个人工具面板`}
            </p>
          </div>
          <div className="navbar-trail">
            <button
              type="button"
              className="glass-circle-btn is-38"
              disabled={syncingList}
              onClick={() => void refreshSpacesList()}
              title="同步空间列表"
              aria-label="同步空间列表"
            >
              <IconRefresh size={16} className={syncingList ? 'spin' : ''} />
            </button>
          </div>
        </div>
      </header>

      <div className="space-scroll">
        <div className="space-inner is-wide-desktop">
          {orderedSpaces.length === 0 ? (
            <div className="spaces-onboarding">
              <div className="telos-glass-card spaces-hero-card">
                <span className="spaces-hero-ico">
                  <IconSpark size={34} />
                </span>
                <h2 className="spaces-hero-title">让 {assistantName} 为你打造专属应用</h2>
                <p className="spaces-hero-desc">
                  这里专门存放由对话生成的个人 Web 小应用。无论是资源台账、订阅到期雷达、服务器状态面板还是习惯打卡，直接告诉 {assistantName} 即可即时生成并随时打开。
                </p>
              </div>

              <div className="spaces-inspiration-block">
                <h3 className="section-label">试试对 {assistantName} 说</h3>
                <div className="spaces-inspiration-grid">
                  {INSPIRATION_PROMPTS.map((item) => (
                    <button
                      key={item.title}
                      type="button"
                      className="telos-glass-card space-inspire-card"
                      onClick={() => injectChatDraft(item.prompt, { autoSend: false })}
                    >
                      <span
                        className="genui-icon-badge"
                        style={{ '--genui-accent': item.color } as React.CSSProperties}
                      >
                        <TelosSemanticIcon name={item.icon} size={19} />
                      </span>
                      <div className="space-inspire-body">
                        <strong className="space-inspire-title">{item.title}</strong>
                        <p className="space-inspire-sub">{item.subtitle}</p>
                      </div>
                      <IconArrowUpRight size={15} className="ios-starter-arrow" />
                    </button>
                  ))}
                </div>
              </div>
            </div>
          ) : (
            <>
              {(orderedSpaces.length >= 3 || searchText) && (
                <div className="telos-glass-card spaces-search-bar">
                  <IconSearch size={16} className="glass-search-ico" />
                  <input
                    type="search"
                    value={searchText}
                    onChange={(e) => setSearchText(e.target.value)}
                    placeholder="搜索空间名称或摘要…"
                    className="spaces-search-input"
                  />
                  {searchText && (
                    <button
                      type="button"
                      className="glass-search-clear"
                      onClick={() => setSearchText('')}
                      aria-label="清空搜索"
                    >
                      <IconX size={14} />
                    </button>
                  )}
                </div>
              )}

              {filteredSpaces.length === 0 ? (
                <div className="empty-sm">
                  <p className="empty-title">没有匹配「{searchText}」的空间</p>
                </div>
              ) : (
                <div className="spaces-card-grid">
                  {filteredSpaces.map((sp) => {
                    const accentHex = resolveAccentHex(sp.accent)
                    const isRefreshing = Boolean(refreshingSpaceIds[sp.id])
                    const menuOpen = menuSpaceId === sp.id

                    return (
                      <div
                        key={sp.id}
                        className="telos-glass-card space-app-card"
                        style={{ '--space-accent': accentHex } as React.CSSProperties}
                        onClick={() => openSpaceApp(sp.id)}
                      >
                        <div className="space-card-top">
                          <span
                            className="space-card-icon"
                            style={{ '--genui-accent': accentHex } as React.CSSProperties}
                          >
                            <TelosSemanticIcon name={sp.icon} size={21} />
                          </span>

                          <div className="space-card-titles">
                            <div className="space-card-name-row">
                              <strong className="space-card-name od-truncate">{sp.name}</strong>
                              {sp.badge && (
                                <span className="space-card-badge" style={{ color: accentHex }}>
                                  {sp.badge}
                                </span>
                              )}
                            </div>
                            {sp.summary ? (
                              <p className="space-card-summary">{sp.summary}</p>
                            ) : (
                              sp.description && <p className="space-card-desc">{sp.description}</p>
                            )}
                          </div>

                          <div
                            className="drow-actions"
                            onClick={(e) => e.stopPropagation()}
                            onMouseDown={(e) => e.stopPropagation()}
                          >
                            <button
                              type="button"
                              className="icon-btn parallel-more-btn"
                              aria-label={`空间操作 ${sp.name}`}
                              onClick={() => setMenuSpaceId(menuOpen ? null : sp.id)}
                            >
                              <IconMore size={17} />
                            </button>
                            {menuOpen && (
                              <div className="drow-popover">
                                <button
                                  type="button"
                                  className="drow-pop-item"
                                  onClick={() => {
                                    setMenuSpaceId(null)
                                    openSpaceApp(sp.id)
                                  }}
                                >
                                  <IconArrowUpRight size={15} />
                                  <span>打开空间</span>
                                </button>
                                <button
                                  type="button"
                                  className="drow-pop-item"
                                  onClick={() => {
                                    setMenuSpaceId(null)
                                    void triggerSpaceRefresh(sp)
                                  }}
                                >
                                  <IconRefresh size={15} />
                                  <span>立即刷新数据</span>
                                </button>
                                <button
                                  type="button"
                                  className="drow-pop-item"
                                  onClick={() => {
                                    setMenuSpaceId(null)
                                    injectChatDraft(`请帮我调整空间「${sp.name}」（id: ${sp.id}）：`, {
                                      autoSend: false,
                                    })
                                  }}
                                >
                                  <IconWand size={15} />
                                  <span>让助手修改</span>
                                </button>
                                <button
                                  type="button"
                                  className="drow-pop-item is-danger"
                                  onClick={() => {
                                    setMenuSpaceId(null)
                                    setPendingDelete(sp)
                                  }}
                                >
                                  <IconTrash size={15} />
                                  <span>删除空间</span>
                                </button>
                              </div>
                            )}
                          </div>
                        </div>

                        {sp.summary && sp.description && <p className="space-card-desc">{sp.description}</p>}

                        <div className="space-card-foot" onClick={(e) => e.stopPropagation()}>
                          <span className="space-foot-meta">
                            <IconClock size={12} />
                            <span>更新于 {formatShortDateTime(sp.dataUpdatedAt)}</span>
                          </span>
                          {sp.autoRefreshCron && <span className="space-foot-meta">· 自动刷新</span>}
                          <span className="composer-spacer" />
                          <button
                            type="button"
                            className="space-refresh-pill"
                            style={{ color: accentHex }}
                            disabled={isRefreshing}
                            onClick={() => void triggerSpaceRefresh(sp)}
                          >
                            {isRefreshing ? (
                              <IconSpinner size={12} className="spin" />
                            ) : (
                              <IconRefresh size={12} />
                            )}
                            <span>{isRefreshing ? '刷新中' : '刷新'}</span>
                          </button>
                        </div>
                      </div>
                    )
                  })}
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {pendingDelete && (
        <div className="od-sheet-mask" onClick={() => setPendingDelete(null)}>
          <div className="od-sheet confirm-modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="od-sheet-head">
              <h3 className="od-sheet-title">确认删除该空间？</h3>
            </div>
            <div className="od-sheet-body">
              <p className="confirm-modal-text">
                删除「{pendingDelete.name}」后将同时清理其数据与关联的自动刷新定时任务。
              </p>
            </div>
            <div className="od-sheet-foot">
              <button type="button" className="btn-secondary" onClick={() => setPendingDelete(null)}>
                取消
              </button>
              <button
                type="button"
                className="btn-danger"
                disabled={deleting}
                onClick={() => void confirmDeleteSpace()}
              >
                {deleting ? '删除中…' : '删除'}
              </button>
            </div>
          </div>
        </div>
      )}
    </main>
  )
}

function SpaceRunnerView({
  spaceId,
  onBack,
  onTriggerRefresh,
}: {
  spaceId: string
  onBack: () => void
  onTriggerRefresh: (sp: SpaceSummary) => Promise<void>
}) {
  const liveSummary = useStore((s) => s.spaces[spaceId])
  const spaceDataRevision = useStore((s) => s.spaceDataRevision)
  const refreshingSpaceIds = useStore((s) => s.refreshingSpaceIds)
  const upsertSpaceLocal = useStore((s) => s.upsertSpaceLocal)
  const removeSpaceLocal = useStore((s) => s.removeSpaceLocal)
  const injectChatDraft = useStore((s) => s.injectChatDraft)
  const notify = useStore((s) => s.notify)

  const [bundle, setBundle] = useState<SpaceBundle | null>(null)
  const [loading, setLoading] = useState(true)
  const [theme, setTheme] = useState<'light' | 'dark'>(() => getTheme())
  const [menuOpen, setMenuOpen] = useState(false)
  const [snapshotsOpen, setSnapshotsOpen] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [busyRollback, setBusyRollback] = useState<number | null>(null)

  const iframeRef = useRef<HTMLIFrameElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const bundleRef = useRef<SpaceBundle | null>(null)
  const channelToken = useMemo(() => `sp_${Math.random().toString(36).slice(2)}_${Date.now()}`, [spaceId])

  useEffect(() => {
    bundleRef.current = bundle
  }, [bundle])

  useEffect(() => {
    const onThemeChange = () => setTheme(getTheme())
    window.addEventListener('telos:themeChanged', onThemeChange)
    return () => window.removeEventListener('telos:themeChanged', onThemeChange)
  }, [])

  useEffect(() => {
    if (!menuOpen) return
    const onDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenuOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [menuOpen])

  // Initial load of Space HTML + Data bundle
  useEffect(() => {
    let active = true
    setLoading(true)
    void api<SpaceBundle>(`/api/spaces/${spaceId}`)
      .then((res) => {
        if (!active) return
        setBundle(res)
        upsertSpaceLocal(res.space)
      })
      .catch(() => {
        if (active) setBundle(null)
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [spaceId, upsertSpaceLocal])

  // Push live data updates into iframe without reloading HTML when only data changes; reload srcDoc if version changed
  useEffect(() => {
    if (!bundleRef.current) return
    let active = true
    void api<SpaceBundle>(`/api/spaces/${spaceId}`)
      .then((latest) => {
        if (!active) return
        const prevVersion = bundleRef.current?.space.version
        bundleRef.current = latest
        if (prevVersion !== latest.space.version) {
          setBundle(latest)
          return
        }
        // Push data update event directly into running iframe
        iframeRef.current?.contentWindow?.postMessage(
          {
            __telosSpaceHost: true,
            token: channelToken,
            type: 'dataUpdated',
            data: latest.data ?? {},
            meta: {
              version: latest.space.version,
              updatedAt: latest.space.updatedAt,
              dataUpdatedAt: latest.space.dataUpdatedAt,
              autoRefreshCron: latest.space.autoRefreshCron ?? null,
            },
          },
          '*',
        )
      })
      .catch(() => undefined)
    return () => {
      active = false
    }
  }, [spaceDataRevision, spaceId, channelToken])

  // Sandboxed window.telos postMessage RPC Bridge
  useEffect(() => {
    const onMessage = async (ev: MessageEvent) => {
      if (ev.source !== iframeRef.current?.contentWindow) return
      const msg = ev.data as
        | {
            __telosSpaceBridge?: boolean
            token?: string
            id?: string
            method?: string
            params?: Record<string, unknown>
          }
        | undefined
      if (!msg || msg.__telosSpaceBridge !== true || msg.token !== channelToken || !msg.id || !msg.method) {
        return
      }

      const reply = (ok: boolean, value: unknown) => {
        iframeRef.current?.contentWindow?.postMessage(
          {
            __telosSpaceHost: true,
            token: channelToken,
            type: 'resolve',
            id: msg.id,
            method: msg.method,
            ok,
            value,
          },
          '*',
        )
      }

      const params = msg.params ?? {}
      try {
        switch (msg.method) {
          case 'getData': {
            const latest = await api<SpaceBundle>(`/api/spaces/${spaceId}`).catch(() => bundleRef.current)
            if (latest) bundleRef.current = latest
            reply(true, latest?.data ?? {})
            break
          }
          case 'setData': {
            const rawData = params.data
            if (!rawData || typeof rawData !== 'object' || Array.isArray(rawData)) {
              reply(false, 'data 必须是 JSON 对象')
              return
            }
            const updated = await api<SpaceBundle>(`/api/spaces/${spaceId}/data`, {
              method: 'PATCH',
              body: JSON.stringify({
                data: rawData,
                mode: params.mode === 'replace' ? 'replace' : 'merge',
                ...(typeof params.summary === 'string' ? { summary: params.summary } : {}),
                ...(typeof params.badge === 'string' ? { badge: params.badge } : {}),
              }),
            })
            bundleRef.current = updated
            upsertSpaceLocal(updated.space)
            reply(true, updated.data)
            break
          }
          case 'queryContext': {
            const scope = typeof params.scope === 'string' ? params.scope : 'all'
            const ctx = await api<SpaceContextPayload>(`/api/spaces/context?scope=${encodeURIComponent(scope)}`)
            reply(true, sanitizeValue(ctx))
            break
          }
          case 'runAction': {
            const action = typeof params.action === 'string' && params.action.trim() ? params.action.trim() : 'refresh'
            const payload =
              params.payload && typeof params.payload === 'object' && !Array.isArray(params.payload)
                ? params.payload
                : undefined
            await api(`/api/spaces/${spaceId}/action`, {
              method: 'POST',
              body: JSON.stringify({ action, ...(payload ? { payload } : {}) }),
            })
            reply(true, { ok: true, message: '已触发后台空间任务' })
            break
          }
          case 'openChat': {
            const prompt = typeof params.prompt === 'string' ? params.prompt.trim() : ''
            const autoSend = params.autoSend !== false
            if (prompt) {
              injectChatDraft(prompt, { autoSend })
            }
            reply(true, { ok: true })
            break
          }
          case 'toast': {
            const text = typeof params.text === 'string' ? params.text.trim() : ''
            const levelRaw = typeof params.level === 'string' ? params.level : 'info'
            const level = levelRaw === 'error' || levelRaw === 'warn' ? levelRaw : 'info'
            if (text) notify(level, text)
            reply(true, { ok: true })
            break
          }
          case 'haptic': {
            triggerHaptic('light')
            reply(true, { ok: true })
            break
          }
          default:
            reply(false, `不支持的 Bridge 方法：${msg.method}`)
        }
      } catch (err) {
        reply(false, err instanceof Error ? err.message : '空间调用失败')
      }
    }

    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [channelToken, spaceId, upsertSpaceLocal, injectChatDraft, notify])

  const summary = liveSummary ?? bundle?.space
  const isRefreshing = Boolean(refreshingSpaceIds[spaceId])

  const srcDoc = useMemo(() => {
    if (!bundle) return ''
    return buildSandboxedSpaceSrcDoc(bundle, channelToken, theme)
  }, [bundle, channelToken, theme])

  async function handleRollback(version: number) {
    if (busyRollback !== null) return
    setBusyRollback(version)
    try {
      const restored = await api<SpaceBundle>(`/api/spaces/${spaceId}/rollback`, {
        method: 'POST',
        body: JSON.stringify({ version }),
      })
      setBundle(restored)
      upsertSpaceLocal(restored.space)
      setSnapshotsOpen(false)
      notify('info', `已恢复到版本 v${restored.space.version}`)
    } catch (err) {
      notify('error', err instanceof Error ? err.message : '回滚失败')
    } finally {
      setBusyRollback(null)
    }
  }

  async function handleDelete() {
    try {
      await api(`/api/spaces/${spaceId}`, { method: 'DELETE' })
      removeSpaceLocal(spaceId)
      notify('info', '已删除空间')
      onBack()
    } catch (err) {
      notify('error', err instanceof Error ? err.message : '删除失败')
    }
  }

  return (
    <main className="main space-runner-screen">
      <header className="navbar space-runner-navbar">
        <div className="navbar-lead">
          <button type="button" className="glass-circle-btn is-38" onClick={onBack} aria-label="返回空间列表">
            <IconChevronLeft size={20} />
          </button>
        </div>

        <div className="navbar-main space-runner-title-wrap">
          <div className="space-runner-title-row">
            <h1 className="navbar-title od-truncate">{summary?.name ?? '空间'}</h1>
            {summary && <span className="genui-mono-tag">v{summary.version}</span>}
          </div>
        </div>

        <div className="navbar-trail" ref={menuRef}>
          {summary && (
            <button
              type="button"
              className="chip-btn"
              disabled={isRefreshing}
              onClick={() => void onTriggerRefresh(summary)}
            >
              {isRefreshing ? <IconSpinner size={13} className="spin" /> : <IconRefresh size={13} />}
              <span>{isRefreshing ? '刷新中' : '刷新数据'}</span>
            </button>
          )}

          {summary && (
            <div className="drow-actions">
              <button
                type="button"
                className="glass-circle-btn is-38"
                onClick={() => setMenuOpen((v) => !v)}
                aria-label="更多空间操作"
              >
                <IconMore size={18} />
              </button>

              {menuOpen && (
                <div className="drow-popover space-runner-popover">
                  <button
                    type="button"
                    className="drow-pop-item"
                    onClick={() => {
                      setMenuOpen(false)
                      void onTriggerRefresh(summary)
                    }}
                  >
                    <IconRefresh size={15} />
                    <span>立即让助手刷新数据</span>
                  </button>
                  <button
                    type="button"
                    className="drow-pop-item"
                    onClick={() => {
                      setMenuOpen(false)
                      injectChatDraft(`请帮我调整空间「${summary.name}」（id: ${summary.id}）：`, {
                        autoSend: false,
                      })
                    }}
                  >
                    <IconWand size={15} />
                    <span>让助手修改这个空间</span>
                  </button>
                  <button
                    type="button"
                    className="drow-pop-item"
                    onClick={() => {
                      setMenuOpen(false)
                      setSnapshotsOpen(true)
                    }}
                  >
                    <IconHistory size={15} />
                    <span>历史版本与回滚（v{summary.version}）</span>
                  </button>
                  <button
                    type="button"
                    className="drow-pop-item is-danger"
                    onClick={() => {
                      setMenuOpen(false)
                      setConfirmDelete(true)
                    }}
                  >
                    <IconTrash size={15} />
                    <span>删除空间</span>
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </header>

      <div className="space-runner-viewport">
        {loading ? (
          <div className="empty-sm">
            <IconSpinner size={24} className="spin" />
            <p className="empty-text">正在加载空间…</p>
          </div>
        ) : !bundle ? (
          <div className="empty-sm">
            <span className="empty-ico">
              <IconSpaces size={30} />
            </span>
            <p className="empty-title">空间未找到</p>
            <p className="empty-text">该空间可能已被移除。</p>
            <button type="button" className="btn-secondary" onClick={onBack}>
              返回空间列表
            </button>
          </div>
        ) : (
          <iframe
            key={`${spaceId}-v${bundle.space.version}-${theme}`}
            ref={iframeRef}
            title={summary?.name ?? '空间应用'}
            sandbox="allow-scripts"
            srcDoc={srcDoc}
            className="space-sandbox-iframe"
          />
        )}
      </div>

      {snapshotsOpen && (
        <SpaceSnapshotsModal
          currentVersion={summary?.version ?? 1}
          snapshots={bundle?.snapshots ?? []}
          busyVersion={busyRollback}
          onRollback={(ver) => void handleRollback(ver)}
          onClose={() => setSnapshotsOpen(false)}
        />
      )}

      {confirmDelete && (
        <div className="od-sheet-mask" onClick={() => setConfirmDelete(false)}>
          <div className="od-sheet confirm-modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="od-sheet-head">
              <h3 className="od-sheet-title">确认删除该空间？</h3>
            </div>
            <div className="od-sheet-body">
              <p className="confirm-modal-text">
                删除后将移除该空间的页面与数据，以及它关联的自动刷新定时任务。
              </p>
            </div>
            <div className="od-sheet-foot">
              <button type="button" className="btn-secondary" onClick={() => setConfirmDelete(false)}>
                取消
              </button>
              <button type="button" className="btn-danger" onClick={() => void handleDelete()}>
                删除
              </button>
            </div>
          </div>
        </div>
      )}
    </main>
  )
}

function SpaceSnapshotsModal({
  currentVersion,
  snapshots,
  busyVersion,
  onRollback,
  onClose,
}: {
  currentVersion: number
  snapshots: SpaceSnapshotMeta[]
  busyVersion: number | null
  onRollback: (version: number) => void
  onClose: () => void
}) {
  return (
    <div className="od-sheet-mask" onClick={onClose}>
      <div className="od-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="od-sheet-head">
          <h3 className="od-sheet-title">历史版本</h3>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="关闭">
            <IconX size={19} />
          </button>
        </div>

        <div className="od-sheet-body">
          <div className="od-group">
            <div className="od-row row-static">
              <span className="row-lead is-accent">
                <IconCheckCircle size={19} />
              </span>
              <span className="row-main">
                <span className="row-title">当前线上版本</span>
              </span>
              <span className="mono">v{currentVersion}</span>
            </div>
          </div>

          <h4 className="section-label" style={{ marginTop: 16 }}>
            可回滚的历史快照
          </h4>
          {snapshots.length === 0 ? (
            <p className="parallel-empty-hint">
              每次助手修改此空间页面时会自动保留上一版快照，目前尚无历史备份。
            </p>
          ) : (
            <div className="od-group">
              {snapshots.map((snap) => (
                <div key={snap.version} className="od-row row-static">
                  <div className="row-main">
                    <span className="row-title is-strong">版本 v{snap.version}</span>
                    <span className="row-sub">
                      {snap.note || '更新前自动备份'} · {formatShortDateTime(snap.createdAt)}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="btn-secondary is-compact"
                    disabled={busyVersion !== null}
                    onClick={() => onRollback(snap.version)}
                  >
                    {busyVersion === snap.version ? '恢复中…' : '恢复此版'}
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
