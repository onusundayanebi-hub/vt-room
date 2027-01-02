// VT-Room service worker: makes the app installable and lets the shell open offline.
// Live video and every API call always go straight to the network and are never cached.
const V = 'vt-room-v2';
const SHELL = ['/', 'logo.svg', 'favicon.svg', 'logo-192.png', 'logo-512.png', 'cam1.jpg', 'cam2.jpg', 'cam3.jpg', 'manifest.webmanifest'];
self.addEventListener('install', (e) => { e.waitUntil(caches.open(V).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', (e) => { e.waitUntil(caches.keys().then((k) => Promise.all(k.filter((x) => x !== V).map((x) => caches.delete(x)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', (e) => {
  const r = e.request, u = new URL(r.url);
  if (r.method !== 'GET' || u.origin !== location.origin || u.pathname.startsWith('/api/') || u.pathname.startsWith('/.netlify/')) return;
  e.respondWith(fetch(r).then((res) => { if (res.ok) { const cp = res.clone(); caches.open(V).then((c) => c.put(r.mode === 'navigate' ? '/' : r, cp)); } return res; }).catch(() => caches.match(r.mode === 'navigate' ? '/' : r)));
});
