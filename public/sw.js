// Keeps the app's screens on the device so it opens fast and shows a clear
// message when the internet is down. Shop data is never stored here.
// (Full offline mode is a later phase.)
const CACHE = 'br-shell-v6';
const SHELL = ['/', '/app.js', '/sales.js', '/orders.js', '/chains.js', '/rentals.js', '/app.css', '/pilot.css', '/img/logo.jpg', '/img/icon-192.png', '/manifest.webmanifest'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/')) return;
  // The page asks for its files as /app.js?v=<release>. They are saved without the
  // ?v=, so there is one copy of each, always the last one loaded.
  const page = e.request.mode === 'navigate';
  const key = page ? '/' : url.pathname;
  // Network first, so updates show up right away; fall back to the saved copy.
  e.respondWith(
    fetch(e.request).then(res => {
      if (res.ok && SHELL.includes(url.pathname)) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(url.pathname, copy)); }
      return res;
    }).catch(() => caches.match(key).then(r => r || Response.error()))
  );
});
