/* LWH Load Photos service worker: app-shell cache only (photos and data always come fresh from the network). */
const CACHE = 'lwh-lp-v1.0.0';
const SHELL = ['./', 'index.html', 'assets/css/theme.css?v=1.0.0', 'assets/css/app.css?v=1.0.0', 'assets/js/app.js?v=1.0.0', 'assets/img/logo.png',
  'assets/icons/lp-192.png', 'assets/icons/lp-favicon.png', 'manifest.webmanifest',
  'assets/fonts/oswald-latin-500-normal.woff2', 'assets/fonts/oswald-latin-600-normal.woff2', 'assets/fonts/oswald-latin-700-normal.woff2',
  'assets/fonts/inter-latin-400-normal.woff2', 'assets/fonts/inter-latin-600-normal.woff2', 'assets/fonts/inter-latin-700-normal.woff2'];
self.addEventListener('install', (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return;   // Supabase + photos: never cached
  e.respondWith(fetch(e.request).then((r) => { const c = r.clone(); caches.open(CACHE).then((x) => x.put(e.request, c)); return r; }).catch(() => caches.match(e.request, { ignoreSearch: false }).then((r) => r || caches.match('index.html'))));
});
