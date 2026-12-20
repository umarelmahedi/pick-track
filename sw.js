const V = 'pick-track-v39';
const A = ['./', 'index.html', 'styles.css', 'app.js', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png', 'apple-touch-icon.png', 'logo.png'];
// Install: always fetch fresh copies (bypass the browser HTTP cache) so files never mix versions.
self.addEventListener('install', e => {
  e.waitUntil(caches.open(V).then(c => Promise.all(A.map(u =>
    fetch(new Request(u, { cache: 'reload' })).then(r => { if (!r.ok) throw new Error(u + ' ' + r.status); return c.put(u, r); })))));
  self.skipWaiting();
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(k => Promise.all(k.filter(x => x !== V).map(x => caches.delete(x)))).then(() => self.clients.claim()));
});
// Fetch: network first (always the newest files when online), cache fallback after 4 s or when offline.
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  const fallback = () => caches.match(req, { ignoreSearch: true }).then(r => r || caches.match('index.html')).then(r => r || new Response('Offline', { status: 503 }));
  e.respondWith(new Promise(resolve => {
    let done = false;
    const finish = r => { if (!done) { done = true; resolve(r); } };
    const timer = setTimeout(() => fallback().then(finish), 4000);
    fetch(req).then(r => {
      clearTimeout(timer);
      if (r.ok) { const cp = r.clone(); caches.open(V).then(c => c.put(req, cp)); }
      finish(r);
    }).catch(() => { clearTimeout(timer); fallback().then(finish); });
  }));
});
