/* Service Worker: офлайн-оболочка и кэш последних данных */
const CACHE = 'ev-charging-v11';
const PRECACHE = [
  '/',
  '/index.html',
  '/styles.css?v=11',
  '/app.js?v=11',
  '/manifest.webmanifest',
  '/favicon.svg',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/icon-maskable-512.png',
  '/icons/apple-touch-icon.png'
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE)
      .then(cache => cache.addAll(PRECACHE.map(u => new Request(u, { cache: 'reload' }))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // Последнее состояние — сеть в приоритете, при офлайне кэш
  if (url.pathname === '/api/state') {
    event.respondWith(
      fetch(req, { cache: 'no-store' })
        .then(res => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(CACHE).then(cache => cache.put('/api/state', copy));
          }
          return res;
        })
        .catch(() => caches.match('/api/state'))
    );
    return;
  }

  // Остальные API-запросы (экспорт, изменения) не кэшируем
  if (url.pathname.startsWith('/api/')) return;

  // Навигация — сеть, офлайн — index.html
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req, { cache: 'no-cache' })
        .then(res => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(CACHE).then(cache => cache.put('/index.html', copy));
          }
          return res;
        })
        .catch(async () => (await caches.match('/index.html')) || (await caches.match('/')))
    );
    return;
  }

  // Статика — сеть в приоритете, при офлайне из кэша
  event.respondWith(
    fetch(req, { cache: 'no-cache' })
      .then(res => {
        if (res && res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then(cache => cache.put(req, copy));
        }
        return res;
      })
      .catch(async () => {
        const cached = await caches.match(req);
        if (cached) return cached;
        if (/\.(css|js)$/.test(url.pathname)) {
          const ctype = url.pathname.endsWith('.css') ? 'text/css; charset=utf-8' : 'application/javascript; charset=utf-8';
          return new Response('', { status: 504, headers: { 'Content-Type': ctype } });
        }
        return (await caches.match('/index.html')) || Response.error();
      })
  );
});
