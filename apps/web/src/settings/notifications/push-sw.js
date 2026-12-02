// The service worker of Web Push: shows what the server sends, and opens or focuses the app on a click.
// It caches nothing and answers no request. Payload: packages/push/src/payload.ts (title, body, icon,
// badge, url). It is emitted as an asset by Vite, so its scope is /assets/, which is enough for push.
self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = {};
  }
  event.waitUntil(
    self.registration.showNotification(data.title || 'Plimail', {
      body: data.body || '',
      icon: data.icon,
      badge: data.badge,
      data: { url: typeof data.url === 'string' && data.url.startsWith('/') ? data.url : '/mail' },
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = new URL(event.notification.data?.url || '/mail', self.location.origin).href;
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windows) => {
      const open = windows.find((w) => new URL(w.url).origin === self.location.origin);
      if (open) return open.focus().then(() => ('navigate' in open ? open.navigate(url) : undefined));
      return self.clients.openWindow(url);
    }),
  );
});
