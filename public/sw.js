// Service worker: shows "your turn" push alerts and opens the game when tapped.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));

self.addEventListener('push', e => {
  let data = {};
  try { data = e.data ? e.data.json() : {}; } catch {}
  e.waitUntil(self.registration.showNotification(data.title || "It's your turn!", {
    body: data.body || 'Place a piece in your puzzle.', icon: '/icon-192.png', badge: '/icon-192.png',
    data: { url: data.url || '/' }, tag: 'turn', renotify: true
  }));
});

self.addEventListener('notificationclick', e => {
  e.notification.close();
  const url = e.notification.data && e.notification.data.url || '/';
  e.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const path = new URL(url, self.location.origin).pathname;
    for (const c of all) if (new URL(c.url).pathname === path && 'focus' in c) return c.focus();
    return self.clients.openWindow(url);
  })());
});
