/* Service worker : met en cache l'interface pour un démarrage instantané / hors-ligne.
   Les playlists et les flux vidéo ne sont jamais mis en cache ici. */
const CACHE = 'xj-player-v5';
const SHELL = [
  './', 'index.html', 'styles.css', 'app.js', 'm3u.js', 'manifest.webmanifest',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png',
];
const CDN = [
  'https://cdn.jsdelivr.net/npm/hls.js@1/dist/hls.min.js',
  'https://cdn.jsdelivr.net/npm/mpegts.js@1/dist/mpegts.min.js',
];

self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    const c = await caches.open(CACHE);
    await c.addAll(SHELL);
    await Promise.all(CDN.map((u) => c.add(u).catch(() => {})));
    self.skipWaiting();
  })());
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k !== CACHE) await caches.delete(k);
    self.clients.claim();
  })());
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  const isShell = url.origin === location.origin && url.pathname.startsWith(new URL('./', location).pathname);
  const isCdn = CDN.includes(req.url);
  if (!isShell && !isCdn) return; // flux, playlists, API : réseau direct

  // Réseau d'abord pour l'interface (mises à jour immédiates), cache en secours
  e.respondWith((async () => {
    try {
      const res = await fetch(req, isShell ? { cache: 'no-cache' } : undefined);
      if (res.ok) (await caches.open(CACHE)).put(req, res.clone());
      return res;
    } catch {
      const hit = await caches.match(req);
      if (hit) return hit;
      if (req.mode === 'navigate') return (await caches.match('index.html')) || Response.error();
      return Response.error();
    }
  })());
});
