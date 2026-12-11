// SPDX-License-Identifier: MIT
// Offline cache for the rapier-embed try-it page and its same-origin editor frame. Registered with the scope /embed (embed.html),
// so it never replaces the site's root worker, and it deletes only its own older caches: the root worker's caches hold the
// editor's offline copy and a person's shared files (tools/embed-worker-custody.test.mjs).
const CACHE_PREFIX = 'rapier-embed-try-', CACHE = CACHE_PREFIX + 'v1';
const ASSETS = ['./embed.html', '/embed', '/embed/rapier.html'];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(async cache => {
    await Promise.all(ASSETS.map(url => cache.add(new Request(url, {credentials: 'omit'})).catch(() => {})));
    await self.skipWaiting();
  }));
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) if (key.startsWith(CACHE_PREFIX) && key !== CACHE) await caches.delete(key);
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const {request} = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    try {
      const fresh = await fetch(request);
      if (fresh && fresh.ok) await cache.put(request, fresh.clone());
      return fresh;
    } catch {
      const hit = await cache.match(request, {ignoreSearch: true});
      if (hit) return hit;
      if (request.mode === 'navigate') {
        const shell = (await cache.match('/embed')) || (await cache.match('./embed.html'));
        if (shell) return shell;
      }
      return Response.error();
    }
  })());
});
