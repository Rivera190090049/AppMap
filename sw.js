// Service worker: guarda o app inteiro para uso sem internet
// e os tiles dos mapas online que já foram vistos.
const CACHE = 'appmap-a24d8e972c';
const TILES = 'appmap-tiles-v1';
const MAX_TILES = 6000;
const FILES = ["./","./app.js","./banner.jpg","./bg.jpg","./emptyart.png","./icon-180.png","./icon-192.png","./icon-512.png","./leaflet.css","./logo.jpg","./manifest.webmanifest","./pdf.worker.min.mjs","./style.css","./index.html"];
const TILE_HOSTS = ['server.arcgisonline.com', 'tile.opentopomap.org', 'tile.openstreetmap.org'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE && k !== TILES).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

let puts = 0;
async function trimTiles(cache) {
  const keys = await cache.keys();
  for (let i = 0; i < keys.length - MAX_TILES; i++) await cache.delete(keys[i]);
}

async function tile(req) {
  const cache = await caches.open(TILES);
  const hit = await cache.match(req.url);
  if (hit) return hit;
  try {
    const res = await fetch(req);
    if (res.ok || res.type === 'opaque') {
      await cache.put(req.url, res.clone());
      if (++puts % 200 === 0) trimTiles(cache);
    }
    return res;
  } catch (e) {
    return new Response('', { status: 504 });
  }
}

self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  const url = new URL(e.request.url);
  if (TILE_HOSTS.some(h => url.hostname.endsWith(h))) { e.respondWith(tile(e.request)); return; }
  e.respondWith(caches.match(e.request, { ignoreSearch: true }).then(r => r || fetch(e.request).catch(() => caches.match('./index.html'))));
});
