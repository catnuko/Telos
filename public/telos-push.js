// Web Push must always produce a visible notification. Read receipts suppress jobs before delivery.
self.addEventListener('push', event => {
  let data
  try { data = event.data?.json() } catch { /* a visible fallback is still required */ }
  const session = typeof data?.session === 'string' ? data.session : ''
  event.waitUntil(self.registration.showNotification('Telos', {
    body: data?.aps?.alert?.body || '你有一条新通知',
    icon: '/icon-192.png',
    tag: data?.approval || data?.message || undefined,
    data: { session },
    silent: !data?.aps?.sound,
  }))
})

self.addEventListener('notificationclick', event => {
  event.notification.close()
  const id = event.notification.data?.session
  const hash = typeof id === 'string' && id ? '#telosSession=' + encodeURIComponent(id) : ''
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
    const existing = windows.find(client => new URL(client.url).pathname === '/')
    if (existing) {
      await existing.focus()
      existing.postMessage({ type: 'telos-notice', hash })
    } else {
      await self.clients.openWindow('/' + hash)
    }
  })())
})
