const CACHE_NAME = 'uniquiz-shell-v6';
const PRECACHE_URLS = [
  './',
  './index.html',
  './css/styles.css',
  './manifest.json',
  './icon.svg',
  './js/app.js',
  './js/config.js',
  './js/firebase.js',
  './js/state.js',
  './js/parser.js',
  './js/local-ocr-engine.js',
  './js/quiz-engine.js',
  './js/learner-ui.js',
  './js/admin-ui.js'
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then(cache => cache.addAll(PRECACHE_URLS))
      .catch(() => {})
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches
      .keys()
      .then(keys =>
        Promise.all(
          keys
            .filter(key => key.startsWith('uniquiz-shell-') && key !== CACHE_NAME)
            .map(key => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // Network-first + bypass HTTP cache để bản cập nhật trên GitHub Pages luôn lấy bản mới ngay
  event.respondWith(
    fetch(req, { cache: 'no-store' })
      .then(networkResp => {
        if (networkResp && networkResp.status === 200 && networkResp.type === 'basic') {
          const copy = networkResp.clone();
          caches.open(CACHE_NAME).then(cache => cache.put(req, copy)).catch(() => {});
        }
        return networkResp;
      })
      .catch(async () => {
        const cached = await caches.match(req);
        if (cached) return cached;
        if (req.mode === 'navigate') {
          return caches.match('./index.html');
        }
        return Response.error();
      })
  );
});
