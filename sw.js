/* OmessengeR 2.0 service worker — offline shell + Web Push.
 * SECURITY: only public static assets are cached. No API responses, tokens,
 * private keys, recovery phrases or user data are ever stored in Cache Storage.
 */
const SHELL = 'omessenger-shell-v3';
const SHELL_FILES = [
  './', './index.html', './app.html', './404.html', './legal.css', './manifest.json',
  './assets/js/om-config.js', './assets/js/om-push.js',
  './assets/omcrypto_v2.js', './assets/om_v2_glue.js', './assets/om_realtime.js',
  './assets/supabase.js', './assets/icons/icon-192.png',
];
self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(SHELL).then((c) => c.addAll(SHELL_FILES)).then(() => self.skipWaiting()).catch(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== SHELL).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;              // never touch API/Supabase
  if (url.pathname.indexOf('/functions/') !== -1) return;
  if (url.pathname.indexOf('/rest/') !== -1) return;
  if (url.search && url.searchParams.has('action')) return;      // never cache API calls
  const isHtml = req.mode === 'navigate' || (req.headers.get('accept') || '').includes('text/html');
  if (isHtml) {
    // Network-first for pages so updates actually reach the user. Cache is
    // only the offline fallback.
    e.respondWith(
      fetch(req).then((res) => {
        if (res && res.ok) { const copy = res.clone(); caches.open(SHELL).then((c) => c.put(req, copy)); }
        return res;
      }).catch(() => caches.match(req).then((c) => c || caches.match('./index.html')))
    );
    return;
  }
  e.respondWith(
    caches.match(req).then((cached) => {
      const network = fetch(req).then((res) => {
        if (res && res.ok && res.type === 'basic') {
          const copy = res.clone();
          caches.open(SHELL).then((c) => c.put(req, copy));
        }
        return res;
      }).catch(() => cached || caches.match('./index.html'));
      return cached || network;
    })
  );
});
self.addEventListener('push', (event) => {
  var data = {};
  try { data = event.data ? event.data.json() : {}; } catch (e) { data = { body: event.data ? event.data.text() : '' }; }
  event.waitUntil(self.registration.showNotification(String(data.title || 'OmessengeR').slice(0, 120), {
    body: String(data.body || 'New message').slice(0, 240),
    tag: String(data.tag || 'om-message').slice(0, 120),
    icon: 'assets/icons/icon-192.png',
    data: { url: String(data.url || 'app.html').slice(0, 200) },
  }));
});
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  var url = (event.notification.data && event.notification.data.url) || 'app.html';
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
    for (var i = 0; i < clients.length; i++) if (new URL(clients[i].url).pathname === new URL(url, self.location.href).pathname) return clients[i].focus();
    return self.clients.openWindow(url);
  }));
});
