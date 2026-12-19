// SPDX-License-Identifier: MIT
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
