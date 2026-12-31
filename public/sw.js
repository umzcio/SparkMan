// Shows what SparkMan tells a phone, also while it is closed there. It keeps no pages: SparkMan always comes from the host.
self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()))

self.addEventListener('push', (e) => {
  const { title, body, path, about, quiet = false } = e.data.json()
  // a later one about the same thing takes the place of the one before
  e.waitUntil(self.registration.showNotification(title, { body, tag: about, renotify: !quiet, silent: quiet, icon: '/icon-512.png', data: { path } }))
})

self.addEventListener('notificationclick', (e) => {
  e.notification.close()
  const to = new URL(e.notification.data.path, self.location.origin)
  if (to.origin !== self.location.origin) return
  const go = async () => {
    const [open] = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
    if (!open) return self.clients.openWindow(to.href)
    // the page goes there itself, so that a message somebody is writing stays
    open.postMessage({ open: to.pathname + to.search })
    return open.focus()
  }
  e.waitUntil(go())
})
