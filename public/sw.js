// MeshHub service worker: lets the installed app open without a connection.
// App files: network first (so updates show at once), cached copy when offline.
// Styling/icons from CDNs: cached after first use. API calls: library list is cached for offline
// browsing; everything else (search, printer) needs the server and is never cached.
const VERSION = 'meshhub-v2';
const SHELL = ['/', '/index.html', '/app.js', '/shared.js', '/manifest.webmanifest', '/icons/icon-192.png', '/icons/icon-512.png'];
const CDN = ['https://cdn.tailwindcss.com', 'https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.5.1/css/all.min.css'];

self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    const c = await caches.open(VERSION);
    await c.addAll(SHELL);
    await Promise.all(CDN.map((u) => fetch(u, { mode: 'no-cors' }).then((r) => c.put(u, r)).catch(() => {})));
    await self.skipWaiting();
  })());
});
self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k !== VERSION) await caches.delete(k);
    await self.clients.claim();
  })());
});

async function networkFirst(req, cacheKey) {
  const c = await caches.open(VERSION);
  try {
    const res = await fetch(req);
    if (res.ok) c.put(cacheKey || req, res.clone());
    return res;
  } catch (err) {
    const hit = await c.match(cacheKey || req, { ignoreSearch: !cacheKey });
    if (hit) return hit;
    throw err;
  }
}
async function cacheFirst(req) {
  const c = await caches.open(VERSION);
  const hit = await c.match(req); if (hit) return hit;
  const res = await fetch(req);
  if (res.ok || res.type === 'opaque') c.put(req, res.clone());
  return res;
}

self.addEventListener('fetch', (e) => {
  const req = e.request; if (req.method !== 'GET') return;
  const u = new URL(req.url);
  if (u.origin === self.location.origin) {
    if (u.pathname === '/api/library' && !u.search) return e.respondWith(networkFirst(req));
    if (u.pathname.startsWith('/api/')) return; // live data only
    if (req.mode === 'navigate') return e.respondWith(networkFirst(req, '/'));
    return e.respondWith(networkFirst(req));
  }
  if (/cdn\.tailwindcss\.com|cdnjs\.cloudflare\.com/.test(u.host)) e.respondWith(cacheFirst(req));
});
