// Deskbeacon service worker: shows notifications about your own
// requests. They are sent by the team's desktop app through the browser's
// push service, so they arrive even when the page is closed. No caching.
self.addEventListener('install', function () { self.skipWaiting(); });
self.addEventListener('activate', function (event) { event.waitUntil(self.clients.claim()); });

self.addEventListener('push', function (event) {
  var data = {};
  try { data = event.data ? event.data.json() : {}; } catch (e) { /* not ours */ }
  var title = String(data.title || 'Team queue');
  var options = {
    body: String(data.body || ''),
    icon: '/logo.png',
    badge: '/logo.png',
    tag: String(data.tag || 'queue-' + title), // same tag as the in-page alert: never shown twice
  };
  if (data.buzz) { // the team is calling this person over: insist
    options.vibrate = [400, 120, 400, 120, 400, 120, 800];
    options.requireInteraction = true;
    options.renotify = true;
  }
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', function (event) {
  event.notification.close();
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (list) {
      for (var i = 0; i < list.length; i++) if ('focus' in list[i]) return list[i].focus();
      return self.clients.openWindow('/');
    })
  );
});
