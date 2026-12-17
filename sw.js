// Service worker: guarda o app inteiro para uso sem internet.
const CACHE = 'appmap-8c04274f2a';
const FILES = ["./","./app.js","./banner.jpg","./bg.jpg","./emptyart.png","./icon-180.png","./icon-192.png","./icon-512.png","./leaflet.css","./logo.jpg","./manifest.webmanifest","./pdf.worker.min.mjs","./style.css","./index.html"];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  e.respondWith(caches.match(e.request, { ignoreSearch: true }).then(r => r || fetch(e.request).catch(() => caches.match('./index.html'))));
});
