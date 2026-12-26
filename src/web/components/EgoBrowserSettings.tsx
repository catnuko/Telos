import { useEffect, useState } from 'react'
import { api } from '../api'
import type { BrowserPrefs } from '../../daemon/ego/settings'
type Status = {
  supported?: boolean
  available: boolean
  version: string
  running: boolean
  profiles: { id: string; name: string }[]
  prefs: BrowserPrefs
}

export function EgoBrowserSettings() {
  const [status, setStatus] = useState<Status>()
  const [prefs, setPrefs] = useState<BrowserPrefs>()
  const [profiles, setProfiles] = useState<Status['profiles']>([])
  const [busy, setBusy] = useState(false)
  const [info, setInfo] = useState('')
  async function request(mode: 'load' | 'save' | 'test') {
    setBusy(true)
    try {
      const result = await api<Status>('/api/settings/browser' + (mode === 'test' ? '/test' : ''), {
        method: mode === 'load' ? 'GET' : 'POST',
        body: mode === 'save' ? JSON.stringify(prefs) : undefined,
      })
      setStatus(result)
      if (mode === 'test') {
        setProfiles(result.profiles)
        setInfo(result.prefs.profile === '@moli' ? 'Moli 连接成功' : '连接成功，切换 Profile 后请保存')
      } else {
        const { profile, autoStart, idleMinutes, quality } = result.prefs
        setPrefs({ profile, autoStart, idleMinutes, quality })
        setInfo(mode === 'save' ? '已保存' : '')
      }
    } catch (e) {
      setInfo(String(e))
    } finally {
      setBusy(false)
    }
  }
  useEffect(() => {
    void request('load')
  }, [])
  return (
    <div className="od-group" style={{ padding: 20, display: 'grid', gap: 14 }}>
      <strong>
        {status?.prefs.profile === '@moli' ? 'Moli' : status?.prefs.profile ? 'Ego Lite' : '浏览器'}{' '}
        {status?.version}
      </strong>
      <span>
        {!status
          ? ''
          : !status.prefs.profile
            ? '已停用'
            : !status.available
              ? status.supported === false
                ? '当前主机暂不支持实时浏览器'
                : '主机未检测到所选浏览器'
              : status.running
                ? '浏览器运行中'
                : '浏览器未运行'}
      </span>
      {status?.prefs.profile && status.prefs.profile !== '@moli' && (
        <a href="https://www.egolite.ai/document/zh/docs/product-introduce" target="_blank" rel="noreferrer">
          安装与配置指引
        </a>
      )}
      <button
        className="btn-ghost"
        disabled={busy || !status?.available || prefs?.profile !== status.prefs.profile}
        onClick={() => void request('test')}
      >
        {status?.prefs.profile === '@moli' ? '测试连接' : '测试连接并列出 Profile'}
      </button>
      {prefs && (
        <>
          <label>
            浏览器模式　
            <select value={prefs.profile} onChange={(e) => setPrefs({ ...prefs, profile: e.target.value })}>
              <option value="@moli">助手专用 · Moli（内置）</option>
              <option value="@default">个人协作 · Ego Lite 默认 Profile</option>
              <option value="">停用浏览器</option>
              {prefs.profile &&
                prefs.profile !== '@default' &&
                prefs.profile !== '@moli' &&
                !profiles.some((p) => p.id === prefs.profile) && (
                  <option value={prefs.profile}>{prefs.profile}</option>
                )}
              {profiles.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} · {p.id}
                </option>
              ))}
            </select>
          </label>
          {prefs.profile === '@moli' && (
            <small>
              独立保存助手登录状态，不读取个人浏览器数据。可在实时浏览器中接管。网页内容可能发送给模型。
            </small>
          )}
          {prefs.profile && prefs.profile !== '@moli' && (
            <>
              <small>
                助手可使用所选 Ego Lite Profile 的登录状态。网页内容可能发送给模型。保存后可测试连接并选择其他
                Profile。
              </small>
              <label>
                <input
                  type="checkbox"
                  checked={prefs.autoStart}
                  onChange={(e) => setPrefs({ ...prefs, autoStart: e.target.checked })}
                />{' '}
                按需启动 Ego Lite
              </label>
            </>
          )}
          <label>
            闲置回收（分钟）{' '}
            <input
              type="number"
              min={1}
              max={120}
              value={prefs.idleMinutes}
              onChange={(e) => setPrefs({ ...prefs, idleMinutes: Number(e.target.value) })}
            />
          </label>
          <label>
            实时画质上限 {prefs.quality}{' '}
            <input
              type="range"
              min={30}
              max={90}
              step={5}
              value={prefs.quality}
              onChange={(e) => setPrefs({ ...prefs, quality: Number(e.target.value) })}
            />
          </label>
          <button className="btn-primary" disabled={busy} onClick={() => void request('save')}>
            保存浏览器设置
          </button>
        </>
      )}
      <span role="status">{info}</span>
    </div>
  )
}
