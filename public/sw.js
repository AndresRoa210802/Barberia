// Service worker — VillanosBarber
// Estrategia: red primero (así cada deploy nuevo se ve de inmediato) y caché
// solo como respaldo si no hay internet. La API nunca se cachea.
const CACHE = 'vb-v1';
const SHELL = [
  '/',
  '/index.html',
  '/js/app.js',
  '/manifest.json',
  '/img/logo.png',
  '/img/icon-192.png'
];

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(CACHE).then((c) =>
      Promise.all(SHELL.map((u) => c.add(u).catch(() => {})))
    ).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;            // otros dominios: normal
  if (url.pathname.startsWith('/api/')) return;               // API: siempre en vivo
  if (url.pathname.startsWith('/tarjeta/')) return;           // tarjeta pública: en vivo

  e.respondWith(
    fetch(req)
      .then((res) => {
        if (res && res.ok) {
          const copia = res.clone();
          caches.open(CACHE).then((c) => c.put(req, copia));
        }
        return res;
      })
      .catch(() =>
        caches.match(req).then((hit) => hit || (req.mode === 'navigate' ? caches.match('/index.html') : undefined))
      )
  );
});
