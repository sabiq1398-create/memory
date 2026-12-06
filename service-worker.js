const CACHE_NAME = 'memori-shell-v6';
const APP_SHELL = [
  './',
  './index.html',
  './style.css',
  './manifest.json',
  './assets/nahla-icon.svg',
  './assets/nahla-icon-maskable.svg',
  './assets/nahla-icon-180.png',
  './assets/nahla-icon-192.png',
  './assets/nahla-icon-512.png',
  './assets/nahla-icon-maskable-512.png',
  './assets/nahla-mark.png',
  './assets/nahla-word.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_SHELL))
  );
});

self.addEventListener('message', (event) => {
  if (event.data?.type === 'SKIP_WAITING') {
    event.waitUntil(self.skipWaiting());
  }
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith('memori-shell-') && key !== CACHE_NAME)
            .map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;

  if (request.mode === 'navigate') {
    event.respondWith(
      (async () => {
        try {
          const response = await fetch(request);
          if (response.ok) {
            const cache = await caches.open(CACHE_NAME);
            await cache.put('./index.html', response.clone());
          }
          return response;
        } catch {
          const cachedPage = await caches.match('./index.html');
          if (cachedPage) return cachedPage;
          return new Response('NAHLA sedang offline. Hubungkan ke internet lalu coba lagi.', {
            status: 503,
            headers: { 'Content-Type': 'text/plain; charset=utf-8' },
          });
        }
      })()
    );
    return;
  }

  // Network-first with cache fallback for all same-origin assets (including Vite bundles)
  event.respondWith(
    (async () => {
      try {
        const response = await fetch(request);
        if (response.ok && !url.searchParams.has('memori-update-check')) {
          const cache = await caches.open(CACHE_NAME);
          await cache.put(request, response.clone());
        }
        return response;
      } catch (error) {
        const cached = await caches.match(request);
        if (cached) return cached;
        throw error;
      }
    })()
  );
});
