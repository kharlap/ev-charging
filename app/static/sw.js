/* Service Worker: офлайн-оболочка и кэш последних данных.
   Работает и в корне, и в подпапке (например, /charge/): все URL строятся от scope. */
const CACHE = 'ev-charging-v12';
const SCOPE = self.registration.scope;
const at = p => new URL(p, SCOPE).href;
const pathOf = u => new URL(u).pathname;

const STATE_URL = at('api/state');
const STATE_PATH = pathOf(STATE_URL);
const API_PREFIX = pathOf(at('api/'));
const INDEX_URL = at('index.html');
const ROOT_URL = at('./');

const PRECACHE = [
  ROOT_URL,
  INDEX_URL,
  at('styles.css?v=12'),
  at('app.js?v=12'),
  at('manifest.webmanifest'),
  at('favicon.svg'),
  at('icons/icon-192.png'),
  at('icons/icon-512.png'),
  at('icons/icon-maskable-512.png'),
  at('icons/apple-touch-icon.png')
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
  if (url.pathname === STATE_PATH) {
    event.respondWith(
      fetch(req, { cache: 'no-store' })
        .then(res => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(CACHE).then(cache => cache.put(STATE_URL, copy));
          }
          return res;
        })
        .catch(() => caches.match(STATE_URL))
    );
    return;
  }

  // Остальные API-запросы (экспорт, изменения) не кэшируем
  if (url.pathname.startsWith(API_PREFIX)) return;

  // Навигация — сеть, офлайн — index.html
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req, { cache: 'no-cache' })
        .then(res => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(CACHE).then(cache => cache.put(INDEX_URL, copy));
          }
          return res;
        })
        .catch(async () => (await caches.match(INDEX_URL)) || (await caches.match(ROOT_URL)))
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
        return (await caches.match(INDEX_URL)) || Response.error();
      })
  );
});
