self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));

// Android "Share to Pulsefy" (manifest share_target). Only this one POST is handled;
// every other request goes to the network untouched (no caching).
self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'POST') return;
  const u = new URL(req.url);
  if (u.origin !== self.location.origin || u.pathname !== '/organizer/share-target') return;
  event.respondWith((async () => {
    try {
      const fd = await req.formData();
      const str = k => { const v = fd.get(k); return typeof v === 'string' ? v.slice(0, 2048) : ''; };
      const f = fd.get('poster');
      const ok = f && typeof f !== 'string' && /^image\//.test(f.type) && f.size <= 8 * 1024 * 1024;
      await caches.delete('pf-share');
      const cache = await caches.open('pf-share');
      if (ok) await cache.put('/__share/poster', new Response(f, { headers: { 'Content-Type': f.type } }));
      await cache.put('/__share/meta', new Response(JSON.stringify({
        title: str('title'), text: str('text'), url: str('url'),
        name: ok ? String(f.name || 'poster').slice(0, 100) : '', at: Date.now(),
      }), { headers: { 'Content-Type': 'application/json' } }));
    } catch (e) { /* the dashboard opens anyway; the organiser can upload by hand */ }
    return Response.redirect(new URL('/organizer?shared=1', self.location.origin).href, 303);
  })());
});

self.addEventListener('push', event => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch(e) {}
  event.waitUntil(
    self.registration.showNotification(data.title || 'Pulsify', {
      body:  data.body  || '',
      icon:  '/favicon.ico',
      badge: '/favicon.ico',
      tag:   data.tag   || 'pulsify',
      data:  { url: data.url || '/' },
    })
  );
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  event.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true }).then(wins => {
      const target = event.notification.data?.url || '/';
      const match  = wins.find(w => w.url.startsWith(self.location.origin));
      if (match) { match.focus(); match.navigate(target); }
      else        clients.openWindow(target);
    })
  );
});
