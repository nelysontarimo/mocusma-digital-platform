const CACHE_NAME = 'mocusma-fast-shell-v3';
const SHELL_ASSETS = ['/', '/index.html', '/js/app.js', '/images/mocusma-logo.png'];

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(SHELL_ASSETS).catch(() => {}))
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;

  // Network-first with fast 3.5s timeout fallback to cached shell for low-connectivity networks
  event.respondWith(
    Promise.race([
      fetch(req).then((networkRes) => {
        if (networkRes && networkRes.ok) {
          const copy = networkRes.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, copy)).catch(() => {});
        }
        return networkRes;
      }),
      new Promise((_, reject) => setTimeout(() => reject(new Error('slow-network')), 3500))
    ]).catch(() => caches.match(req).then((cached) => cached || caches.match('/index.html')))
  );
});
