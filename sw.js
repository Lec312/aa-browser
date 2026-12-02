// The service worker pack.py ships, after a line that sets VERSION (this build) and FILES (the files it is made of).
// A file's name holds its hash, so a copy kept under that name is never out of date: it is served without asking
// the network. The page itself is asked for first, so data is never a visit behind; the last copy answers offline
// or when the network is slow.
addEventListener('install', e => e.waitUntil(
  caches.open(VERSION).then(cache => cache.addAll([...FILES, 'index.html'])).then(() => skipWaiting())));

addEventListener('activate', e => e.waitUntil(
  caches.keys().then(names => Promise.all(names.filter(name => name !== VERSION).map(name => caches.delete(name))))
    .then(() => clients.claim())));

addEventListener('fetch', e => {
  const { request } = e;
  if (request.method !== 'GET' || new URL(request.url).origin !== location.origin) return;
  if (request.mode === 'navigate') {
    e.respondWith(fetch(request, { signal: AbortSignal.timeout(4000) }).then(page => {
      if (page.ok) {
        const copy = page.clone();
        e.waitUntil(caches.open(VERSION).then(cache => cache.put('index.html', copy)));
      }
      return page;
    }).catch(() => caches.match('index.html').then(page => page ?? Response.error())));
  } else {
    e.respondWith(caches.match(request).then(hit => hit ?? fetch(request)));
  }
});
