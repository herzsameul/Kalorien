// Service Worker: App-Shell offline verfügbar machen, Produktbilder zwischenspeichern.
const VERSION = 'v3.14.1';
const SHELL = `kalorien-shell-${VERSION}`;
const IMAGES = 'kalorien-images';
const ASSETS = [
  './', 'index.html', 'styles.css', 'app.js', 'foods.js', 'voice.js', 'config.js', 'manifest.webmanifest',
  'lib/zxing-reader.js', 'lib/zxing_reader.wasm',
  'icons/icon-192.png?v=2', 'icons/icon-512.png?v=2', 'icons/apple-touch-icon.png?v=2',
];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(SHELL).then(c => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k.startsWith('kalorien-shell-') && k !== SHELL).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // Eigene Dateien: zuerst aus dem Netz (damit Updates sofort ankommen), offline aus dem Cache
  if (url.origin === location.origin) {
    e.respondWith(
      // no-cache: immer beim Server nachfragen (sonst hält der Browser alte Dateien bis zu 10 Min.)
      fetch(url.href, { cache: 'no-cache', credentials: 'same-origin' }).then(res => {
        if (res.ok) { const copy = res.clone(); caches.open(SHELL).then(c => c.put(req, copy)); }
        return res;
      }).catch(async () => {
        const cache = await caches.open(SHELL);
        return (await cache.match(req, { ignoreSearch: true })) ||
          (req.mode === 'navigate' ? await cache.match('index.html') : Response.error());
      })
    );
    return;
  }

  // Produktbilder von Open Food Facts zwischenspeichern
  if (/(^|\.)openfoodfacts\.org$/.test(url.hostname) && url.pathname.startsWith('/images/')) {
    e.respondWith(
      caches.open(IMAGES).then(async cache => {
        const cached = await cache.match(req);
        if (cached) return cached;
        try {
          const res = await fetch(req);
          if (res.ok || res.type === 'opaque') cache.put(req, res.clone());
          return res;
        } catch {
          return Response.error();
        }
      })
    );
  }
  // API-Aufrufe gehen direkt ans Netz (die App behandelt Offline-Fälle selbst)
});
