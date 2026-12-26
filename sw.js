// Funciona sin internet: guarda la app (y transformers.js de jsDelivr) y sirve primero desde caché.
const CACHE = 'grabadora-ligera-v14';
const SHELL = ['./', 'index.html', 'clave.html', 'style.css', 'app.js', 'manifest.json', 'icon.svg', 'icon-192.png', 'icon-512.png',
  'lib/db.js', 'lib/recorder.js', 'lib/webm.js', 'lib/text.js', 'lib/ai.js', 'lib/graph.js', 'lib/mapview.js', 'lib/demo.js', 'fonts/atkinson-next.woff2', 'fonts/reloj.woff2', 'fonts/OFL.txt', 'lib/i18n.js'];

self.addEventListener('install', e => e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL.map(f => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(
  caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())));

self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || (u.origin !== location.origin && u.hostname !== 'cdn.jsdelivr.net')) return;
  e.respondWith(caches.match(e.request).then(hit => {
    const net = fetch(e.request).then(r => {
      if (r.ok) { const copy = r.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); }
      return r;
    }).catch(() => hit);
    return hit || net;
  }));
});
