import { useEffect, useState } from 'react'
import { api } from '../api'

const url = '/api/notifications/web'
type Status = { publicKey: string; registered: boolean; problem?: string }
const errorMessage = (e: unknown) => e instanceof Error ? e.message : '请检查连接后重试'

export function WebPushSettings() {
  const [setup, setSetup] = useState<{ worker: ServiceWorkerRegistration; key: string }>()
  const [enabled, setEnabled] = useState(false)
  const [busy, setBusy] = useState(false)
  const [hint, setHint] = useState('')
  const supported = location.protocol === 'https:' && 'serviceWorker' in navigator &&
    'Notification' in window && 'PushManager' in window
  useEffect(() => {
    if (!supported) return
    let disposed = false
    void (async () => {
      const status = await api<Status>(url)
      await navigator.serviceWorker.register('/telos-push.js')
      const worker = await navigator.serviceWorker.ready
      const sub = await worker.pushManager.getSubscription()
      if (disposed) return
      setSetup({ worker, key: status.publicKey })
      setEnabled(status.registered && !!sub && Notification.permission === 'granted')
      if (Notification.permission === 'denied') setHint('请先在系统设置中允许此网页应用发送通知。')
      else if (status.problem) setHint(status.problem)
    })().catch(e => { if (!disposed) setHint(errorMessage(e)) })
    return () => { disposed = true }
  }, [supported])

  async function sendTest() {
    setBusy(true)
    try {
      await api(url + '/test', { method: 'POST' })
      setHint('推送服务已接收测试请求，请查看系统通知。')
    } catch (e) { setHint(errorMessage(e)) }
    finally { setBusy(false) }
  }

  async function toggle() {
    if (!setup || busy) return
    setBusy(true)
    setHint('')
    const manager = setup.worker.pushManager
    try {
      if (enabled) {
        await api(url, { method: 'DELETE' })
        setEnabled(false)
        await (await manager.getSubscription())?.unsubscribe()
        return
      }
      if (await Notification.requestPermission() !== 'granted') {
        setHint('尚未授权。请在系统设置中允许此网页应用发送通知。')
        return
      }
      const key = Uint8Array.from(atob(setup.key.replace(/-/g, '+').replace(/_/g, '/') + '='), c => c.charCodeAt(0))
      const old = await manager.getSubscription()
      const saved = old?.options.applicationServerKey
      const same = saved && saved.byteLength === key.length && new Uint8Array(saved).every((v, i) => key[i] === v)
      if (old && !same) await old.unsubscribe()
      const subscription = old && same ? old : await manager.subscribe({ userVisibleOnly: true, applicationServerKey: key })
      const status = await api<Status>(url, { method: 'POST', body: JSON.stringify({
        subscription, publicKey: setup.key, zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      }) })
      setEnabled(status.registered)
    } catch (e) { setHint(errorMessage(e)) }
    finally { setBusy(false) }
  }

  return <>
    <h3 className="section-label list-top">网页通知</h3>
    <div className="od-group">
      <div className="od-row row-static">
        <span className="row-main">
          <span className="row-title">{enabled ? '网页通知已开启' : '接收电脑消息与任务结果'}</span>
          <span className="row-sub">{hint || (!supported
            ? '请使用 HTTPS 地址。iPhone 需在 Safari 中选择“添加到主屏幕”，再从主屏幕打开。'
            : '提醒新回复、定时任务结果和待审批操作。锁屏隐藏正文。与原生 App 的通知开关相互独立。')}</span>
        </span>
        {enabled && <button type="button" className="chip-btn" disabled={busy} onClick={() => void sendTest()}>测试</button>}
        {setup && <button type="button" className="chip-btn" disabled={busy} onClick={() => void toggle()}>
          {busy ? '处理中…' : enabled ? '关闭' : '开启通知'}
        </button>}
      </div>
    </div>
  </>
}
