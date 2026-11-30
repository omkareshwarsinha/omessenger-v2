/* OmessengeR 2.0 service worker — Web Push display + tap-to-open. */
self.addEventListener('install', function (e) { self.skipWaiting(); });
self.addEventListener('activate', function (e) { e.waitUntil(self.clients.claim()); });

self.addEventListener('push', function (event) {
  var data = {};
  try { data = event.data ? event.data.json() : {}; } catch (e) { data = { body: event.data ? event.data.text() : '' }; }
  var title = String(data.title || 'OmessengeR').slice(0, 120);
  var options = {
    body: String(data.body || 'New message').slice(0, 240),
    tag: String(data.tag || 'om-message').slice(0, 120),
    icon: 'assets/icons/icon-192.png',
    badge: 'assets/icons/icon-192.png',
    data: { url: String(data.url || 'app.html').slice(0, 200) },
  };
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', function (event) {
  event.notification.close();
  var url = (event.notification.data && event.notification.data.url) || 'app.html';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (clients) {
      for (var i = 0; i < clients.length; i++) {
        if (new URL(clients[i].url).pathname === new URL(url, self.location.href).pathname) {
          return clients[i].focus();
        }
      }
      return self.clients.openWindow(url);
    })
  );
});
