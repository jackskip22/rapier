
const CACHE_SCOPE = self.registration.scope || new URL('./', self.location).href;
const SHELL_CACHE_PREFIX = `rapier-shell:${CACHE_SCOPE}:`;
const SHELL_URLS = [
  './rapier.html',
  './manifest.json',
  './icon-192.png',
  './icon-512.png',
];
const SHELL_RELEASE_SHA256 = '06c031c6b11724098aeb6c781e54f57581133790116eb710ca2f5b232c788373';
const SHELL_PAGE_SHA256 = '0e663004f62674d58b9acf2bd5a092bd7e786b24a0dd99ad9c5425b8decc96ed';
const SHELL_BOOT_ID = 'ee474fb55b115a0b87baae1490509e46428753185f58eb5ded58495803b35d9c';
const SHELL_DOOR_SHA256 = {"/":"8054af8d59bc747ec56794886446f96a55f8889e794eea756da7420efaf5f1e1","/privacy":"1648388e5bd3fa94f73a57c9144a015fe7933aa4e627e7797c3359956d55f736","/commercial":"589b25faa9965ed3bf360e6189b9693ef851ca615550fff9347555abe8df72cb","/notes":"e9aacd97befdbb468ea7d888c2ccc88344726dbf6f837020429f32a0f9a50cf6","/draw":"bc98111169acba19c5eb07d86547e12da38e5accc782db8e146b3275957915a9","/watercolor":"7d7a97dc562f7da7a9a0831cf3c4d124fa77f242f3f57739bac8681c523b21be","/signature":"a463231e969b8682ed225d7fdad9852cd9d92c73b6750e1413bcff13d7aba3d2","/paint":"496e420c2079d4f640a8a5448e6194a15d2c36e8e6b418eac8dfad5f56b6553a","/jxl":"db65456b66ec7415ceed23a74278f2bb4c2a256092d9281bbd3181c137a1b39d","/diff":"bf192a3e3728e763e3536da09b3f09cac0d183225ac01c81c8027436298c350c","/convert":"b9b4ea5408cee826ae8b6d9958384ebc57e84a608c12d5c1f4f6e59fe9e49f44","/math":"9e477d276db937eb7270056b378397faa949efe9cbd95d8eec1439e9ae608915","/markdown-to-pdf":"4eaf05719320cb1a55bc27ef40d918a3e627b2527368f97cf92c7f335f976875","/markdown-to-word":"1a13fd9ead1fdf5253adcd0e2d17dc980792e24b0bf47dc73e38fb0fa5681e3f","/word-to-markdown":"03ff2543de3a71e04cb1cdcc13ccf007cf3411e4b09e58b7b8d8bce490a0bc61","/pdf-to-markdown":"954dadd7fbe9ec747ddcae6a6d08d7ea62db36914d477c63316251af7e7515d1","/diagrams":"85cd7a124072d6231571ec860ce96d01877d46f52a06df3aaff6f4f63666cc18"};
const SHELL_SITE_PAGES = ["/gallery","/svg"];
const SITE_PAGE_CACHE = `rapier-pages:${CACHE_SCOPE}:v1`;
const SHELL_PARTS = [{"id":"acorn","file":"rapier-acorn-b0a23b7c0f0f677d.txt","bytes":30336,"sri":"Uzm+EJJHjnRWW9OQItE7lbY8cBFAm0IPTPli1V5frsO2+8lEqTS6v0jcvR/18tZr","release":"1.3.12"},{"id":"structure","file":"rapier-structure-a21d967b5c1235eb.txt","bytes":18691,"sri":"T3+Hj0rg4iRqZkX0D4qciWt8kA7ODjSVUh2bvNRJ1tmny5aXfEAsOfVdh/8IF9Em","release":"1.3.12"},{"id":"sheets","file":"rapier-sheets-321bd949143fb294.txt","bytes":20738,"sri":"wTPxfGFxO+1XG0ombzWzeVDm/JIb+EYPhFJv8M66tLOhfA2dBCKnN0qm6ZwHKlrw","release":"1.3.12","needs":["partshared"]},{"id":"document","file":"rapier-document-a7a4990406bdd1cb.txt","bytes":905611,"sri":"kF3I43lovmZ31LnRW45I7KcN2Nh5lVPq4tLjozGOMUHa59TrdG++c7phM9gKkqi5","release":"1.3.12"},{"id":"tables","file":"rapier-tables-e0bad818f1b6375d.txt","bytes":18015,"sri":"BxB35FD8Tqn+BQVkqgPwjJUGcm/DSP79uCWu7w++QP4VESuqQU1Q2n7kDKhQ9No4","release":"1.3.12"},{"id":"paste","file":"rapier-paste-eeddc5f425a371eb.txt","bytes":17692,"sri":"3Uc8xvZNSLY84Q955+3rV2YhGjygfTfpOftJy1dM4PVznIhlwBxPSpm3Zq/Bb4cD","release":"1.3.12","needs":["tables"]},{"id":"imagetools","file":"rapier-imagetools-cafbd152c86db278.txt","bytes":11890,"sri":"CG07Dlz+7YZ76fgGEGzPlnc5d19Mrc4gahKbqyxyfu/i+xtCsiuvW1ydS6RJgRAY","release":"1.3.12"},{"id":"zoom","file":"rapier-zoom-23b82029685a667e.txt","bytes":4858,"sri":"c/G0znl6EIPErHXmRGx58tizNyuF8/P9YWxvonjhjRCOHGQW7naoszZLcdi2BZKU","release":"1.3.12"},{"id":"partshared","file":"rapier-partshared-500f4c254d748776.txt","bytes":45278,"sri":"d5e/Yz4kK6A0UQIHtjrT0E+2Y57rRfxV39Wxj0pzDtmZT2TRivXt3fI73MecUIjf","release":"1.3.12"},{"id":"presets","file":"rapier-presets-f3d36b6196c3fc2e.txt","bytes":252852,"sri":"IiyWs6InAEz4xDX3z17NHytzzbA6LYY2GAOHrgqW5hfdqe0lbJZvIRtmwaq9MPdV","release":"1.3.12","needs":["partshared"]},{"id":"pen","file":"rapier-pen-0f3591e6e38de6e4.txt","bytes":11442,"sri":"YCTKaGcqaUgmiLtu/E23cthX6TI4z6XTMAVgrCYUy4ee3wLOz77Yc9thbOGWTAR5","release":"1.3.12","needs":["tables"]},{"id":"drawing","file":"rapier-drawing-f54f01ad45ebd53c.txt","bytes":482771,"sri":"7lQsJfBOHt1gdz5WEsWu7TNXTEDJOFu7QFzY9OjV3PdTEli0qwUFOqFmHEU+NtyD","release":"1.3.12","needs":["partshared","sheets"]},{"id":"archive","file":"rapier-archive-ef183947910c5c22.txt","bytes":10823,"sri":"JHpn7WJm/rB2PXjJUwTByfQTrqUilr24Hao5AY/u6eB6f6RkGsB4T3peOt/HzgtN","release":"1.3.12"},{"id":"largephoto","file":"rapier-largephoto-19fb066306ca2da8.txt","bytes":17064,"sri":"RLfR6s/x6SbK6yhpW+EgjjZ8U9JjfSWS4NrQubK9hDImqT4a9Jpm4BeEVJ9lY0Hj","release":"1.3.12"},{"id":"jxl","file":"rapier-jxl-591b4595ca56549e.txt","bytes":68109,"sri":"IGL/DeSyX26+L94DLXtIWFhsQirE6nWuNMWqjp9Gf9jpk857Epx8mzRJWO/xzGY+","release":"1.3.12","needs":["archive","partshared","largephoto"]},{"id":"convert","file":"rapier-convert-09c9619239012254.txt","bytes":10689,"sri":"EBTENHSktrBX3T1Q6uFAlqlkxWnqXOLjLAyWGstlBfQn6o2C/61IWty+7M70Ss+W","release":"1.3.12","needs":["tables"]},{"id":"diff","file":"rapier-diff-db58628cb769df0e.txt","bytes":20626,"sri":"Z6y54JgHZwPS3E6XQcKgGg/nBkG9gi1YFtHCsbbUgI3zil7exzgXJKijN4FbjCtn","release":"1.3.12"},{"id":"review","file":"rapier-review-dcf5f44f8c348da4.txt","bytes":27871,"sri":"MGVRCJAsDfkiQMEOigXNqqCAVbF8MscJwflNkpAD52MCtXmd1IOpExF01Qx/nb6j","release":"1.3.12","needs":["diff"]},{"id":"print","file":"rapier-print-75617656f2071fa7.txt","bytes":21543,"sri":"nBXwc71eyZ7YgK2X5YfRz3M5HTYdCF14aGPynUpFzbLWf0AmlVxongxKJPLQYOlH","release":"1.3.12","needs":["partshared"]},{"id":"word","file":"rapier-word-a6d0acc3cb06160d.txt","bytes":96369,"sri":"KSHprxG+JJDw01Ih2iN8pdYGmUNYV/8zEHfvuSCINuAfU00wPir2VsTj4Flh59vN","release":"1.3.12","needs":["archive","diff","tables","review","print"]},{"id":"pdf","file":"rapier-pdf-b6eb2d414e308130.txt","bytes":8741,"sri":"bxi9dO07yoYfKZCptMtNC1Xed30gI9ln/mh3JiK/d/E0i5e1hn8L3hpV+s4Nmjns","release":"1.3.12","needs":["tables","partshared"]},{"id":"ocr","file":"rapier-ocr-9b94fc393fe56d0b.txt","bytes":35745,"sri":"tCxP7+Cwrx0wy5Wfo+yOPK2uzBN2ej/nlW7w7PJaRCkd/vIEtlxKhAQ4dLhIl5vU","release":"1.3.12"},{"id":"trace","file":"rapier-trace-70f90c0002363122.txt","bytes":30237,"sri":"chntLvQMyDMRIJU7qqyyrCbvcZkACtscig2FmqgyodX/5Jus8UsFOlAuN2WcndwL","release":"1.3.12"},{"id":"diagrams","file":"rapier-diagrams-b30342167670a6e9.txt","bytes":6849,"sri":"mh9/AjE0qVke0ihlVeaGufarQLNRBH49CEcRB/mkRRGqm/Sq8qSNCRJsTnccyH19","release":"1.3.12"},{"id":"diagramtheme","file":"rapier-diagramtheme-27f5890e53f2629b.txt","bytes":7555,"sri":"7TBHJwV9YEX1QhY6v1uKKuO8AaPMS9WOaCtgQ/fa/y84fvYau7c3spwHTc5w6LPF","release":"1.3.12"},{"id":"jxlcomplete","file":"rapier-jxlcomplete-964eb7c5b01d5e4a.txt","bytes":989416,"sri":"HDZaWRxIRh0X0YUUAz/JBJFKEeN7y32n4D5ref1EYAVDQFH7R9zzHwQuwduhnkwu","release":"1.3.12"},{"id":"mediabunny","file":"rapier-mediabunny-db4952012b67cd31.txt","bytes":174110,"sri":"+pjv3XacTDq6RVJRTAtKg1mwT4AL/HIegCJcm0M5/cz+UajaBYD1dqJrq8B623JT","release":"1.3.12"},{"id":"jxlmax","file":"rapier-jxlmax-5568f8e827ebe500.txt","bytes":853886,"sri":"qGYZDh9mciWSUTp1zIDwxI5p29lDH3sv0hXvVmn8bdPa/MYK1uVLnH4zUj+xu/FF","release":"1.3.12"},{"id":"jxlscene","file":"rapier-jxlscene-07294ee10300f387.txt","bytes":6107,"sri":"Bo2mAkkvdfYUCVT87oW6ll+ic7qsPhtueJ8sw5Ue9vR7TSOU5wUx7bX1AjhwVC8k","release":"1.3.12"},{"id":"jxlexample","file":"rapier-jxlexample-b5e3946b90186773.txt","bytes":2662278,"sri":"awc8pegbiH/ryuaJQCESKwoKWMkWWXE+FfDibbOUjIpkS5Ggb42mEbLjnXWsV3lz","release":"1.3.12"},{"id":"jxlclip","file":"rapier-jxlclip-d42595b47f322f18.txt","bytes":535608,"sri":"YMjfoWQNJThTSHEc21jQ2uh7zhWDrKKqnh5j38vIqwlE0VW6IM5OBDJAKrjC3yLP","release":"1.3.12"},{"id":"jxlglitch","file":"rapier-jxlglitch-b84fc7a09045530b.txt","bytes":314240,"sri":"IWzcmjHtmq6geZ6BBiy4hyaW+6P2DWYMSfCTMRGI23JLqjY11yQfd1nlrqhCV+ea","release":"1.3.12"},{"id":"jxlbig","file":"rapier-jxlbig-ce5e6a2c99daa0f0.txt","bytes":836633,"sri":"WM0PwhU20LQkkIOxqrtdQXzftbNBi7U7HXiUzemJByQiT8Fb5lqc8zf/v2c7hkyp","release":"1.3.12"},{"id":"mathview","file":"rapier-mathview-fa56b83292e62223.txt","bytes":5553,"sri":"05AmByEGgg2amYBixCHDEz5EyFnE+gV1iZMr7ikvytOlWoStfMgznj+gzOcplMKU","release":"1.3.12"},{"id":"keystrips","file":"rapier-keystrips-6b771baab16d25c6.txt","bytes":3485,"sri":"Bb/JdvRKC2mMQkxmm6QdFH2iNQQ1EftHyWVHFGGgKF0laYkG7F71QS6p5ylmVmnj","release":"1.3.12"},{"id":"speech","file":"rapier-speech-d9cd06c89bd67650.txt","bytes":2797,"sri":"S7A5nNuf4xs6iMIKSf7VEKPAnbX5Zzq79X5LdcTO9g/3se+NK04JWKlIQlCMz0Xp","release":"1.3.12"},{"id":"find","file":"rapier-find-15cf950f89394fb3.txt","bytes":11836,"sri":"koP5K5ZXcky7XkdyLh6vXmTbpUl+pR4urj9YaCjCf31mDx3ZiGS32BXqGfAZ7umc","release":"1.3.12"},{"id":"fonts","file":"rapier-fonts-83c4b083366a4d84.txt","bytes":73900,"sri":"Gb9BlR12K78YHddoMr4KaKhBvqpEjr1ElBuoGchDf1QpgipqIJh/XqJbYMwuJIGV","release":"1.3.12"},{"id":"notes","file":"rapier-notes-81329dda2408cb36.txt","bytes":540980,"sri":"W47fvVoqojSmDAPX1f65zW1038/dzveYeJXXvAVtTSU2wQaNPuZx4NcPozXsgs2Q","release":"1.3.12","needs":["archive","partshared"]},{"id":"agent","file":"rapier-agent-6ae2bcee2fe9c743.txt","bytes":197579,"sri":"sJsx2Cq/dunqTG3FZV7mHkAUTfePp88SyhgsL9GmnQ2ubWHtUDiMvbpBa7/i3RBd","release":"1.3.12","needs":["partshared","diff","review"]},{"id":"compare","file":"rapier-compare-65fbf21b4f662013.txt","bytes":18720,"sri":"JOYUKZHNz4zJcK5M4KZsEXfNSq9IYJS8tNG3ZkfMy525XOOV+WbR4SbiU3SWr/HG","release":"1.3.12","needs":["diff"]},{"id":"share","file":"rapier-share-e3669780815d20f3.txt","bytes":43360,"sri":"a8M21SVIXHqJGLnc+SArExUpDG65916Chculfy4cKaMGYxk8dqx8TlEz/LL516j3","release":"1.3.12","needs":["partshared"]},{"id":"sourceview","file":"rapier-sourceview-5b07e1ea37536f37.txt","bytes":9027,"sri":"9TeQSKcBhZvyiTFPcEaVlX2QMy4b2gDvHFTTrIfPcNz0/UsHOlD0RuxqrH8CbMS+","release":"1.3.12"},{"id":"embed","file":"rapier-embed-26b575709ca74a58.txt","bytes":18398,"sri":"3ogq6+9RbxMBxmAGS28shCAv2z3OAMVVo7z9dc5bviiZZ2NOh31zbnjgXDBBRKVc","release":"1.3.12"},{"id":"navigator","file":"rapier-navigator-e1dc82581de2ce47.txt","bytes":15415,"sri":"uF5w3W9EnLoVUP6SXH+3DBgz08C8LvgkP/VWVDENkrq1MUiTHauxxOghUx7z1N01","release":"1.3.12"},{"id":"signature","file":"rapier-signature-161e2e0526a48e97.txt","bytes":57993,"sri":"5qRt9lt+FMhzYBOi5g7RC1R2qXypdjkFjuGbicJdmN4byncjgCiYfJGlHhHSFxT/","release":"1.3.12","needs":["partshared"]}];
const PART_DIRECTORY = 'parts/';
const SHELL_GENERATION = SHELL_CACHE_PREFIX + SHELL_RELEASE_SHA256.slice(0, 32);
const SHELL_PAGE_URL = new URL('./rapier.html', self.location).href;
const SHELL_MEMBER_URLS = new Set(SHELL_URLS.map(relative => new URL(relative, self.location).href));
let shellConfirmedReady = false;
let verifiedPageMemo = null;
const SHELL_ROOT_URL = new URL('./', self.location).href;
const STARTUP_STATE_URL = new URL('./.rapier-startup', self.location).href;
const RETRY_FIRST_MS = 10 * 60 * 1000;
const RETRY_MOST_MS = 24 * 60 * 60 * 1000;

const SHARE_CACHE = `rapier-share:${CACHE_SCOPE}:v1`;
const MAX_SHARED_BYTES = 64 * 1024 * 1024;
const MAX_SHARED_REQUEST_BYTES = MAX_SHARED_BYTES + 1024 * 1024;
const MAX_SHARED_FILENAME_BYTES = 255;
const MAX_PENDING_SHARES = 4;
const MAX_SHARE_AGE_MS = 24 * 60 * 60 * 1000;
const MAX_SHARE_CLOCK_SKEW_MS = 5 * 60 * 1000;

const SHARE_TARGET_PATH = new URL('./share-target', self.location).pathname;
const SHARE_PAYLOAD_URL = new URL('./share-payload', self.location).href;

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const members = await Promise.all(SHELL_URLS.map(async relative => {
      const request = new Request(new URL(relative, self.location), { cache: 'reload' });
      const response = await fetch(request);
      if (!isCacheableShellMember(request, response)) {
        throw new Error(`invalid shell response: ${request.url}`);
      }
      return { request, response, body: await response.clone().arrayBuffer() };
    }));
    const releaseDigest = await shellGeneration(members);
    if (releaseDigest !== SHELL_RELEASE_SHA256) {
      throw new Error('shell bytes do not match this service worker release');
    }
    const predecessors = (await caches.keys()).filter(name =>
      name.startsWith(SHELL_CACHE_PREFIX) && name !== SHELL_GENERATION);
    await keepParts();
    const cache = await caches.open(SHELL_GENERATION);
    await Promise.all(members.map(member => cache.put(member.request, member.response)));
    if (!await startupState(cache)) {
      const previous = await previousShell(predecessors);
      await writeStartupState(cache, {release: SHELL_RELEASE_SHA256, page: SHELL_PAGE_SHA256,
        boot: SHELL_BOOT_ID, ready: false, rollback: false, failures: [], clients: {},
        previous, retire: predecessors});
    }
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    if (self.registration.navigationPreload) {
      try { await self.registration.navigationPreload.disable(); } catch (_) {}
    }
    await pruneShareCache(await caches.open(SHARE_CACHE));
    await self.clients.claim();
  })());
});

self.addEventListener('message', event => {
  if (event.data?.type === 'rapier:startup') {
    event.waitUntil(receiveStartup(event).catch(() => {}));
  }
});

self.addEventListener('push', event => {
  let id = '';
  try {
    const data = event.data ? event.data.json() : null;
    if (data && data.status === 'Signed' && typeof data.id === 'string') id = data.id;
  } catch (_) {}
  event.waitUntil((async () => {
    const allClients = await self.clients.matchAll({type: 'window', includeUncontrolled: true});
    for (const client of allClients) {
      try { client.postMessage({type: 'rapier:signature-push', status: 'Signed', id}); } catch (_) {}
    }
    if (self.registration && typeof self.registration.showNotification === 'function') {
      await self.registration.showNotification('Signed', {
        body: 'Document signed.',
        tag: id ? 'rapier-sig-' + id : 'rapier-sig',
        data: {id},
      });
    }
  })());
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const id = typeof event.notification?.data?.id === 'string' ? event.notification.data.id : '';
  const targetUrl = new URL('./signature', self.location).href;
  event.waitUntil((async () => {
    const allClients = await self.clients.matchAll({type: 'window', includeUncontrolled: true});
    for (const client of allClients) {
      if (client.url.includes('/signature') && typeof client.focus === 'function') {
        try { client.postMessage({type: 'rapier:signature-push-open', id}); } catch (_) {}
        return client.focus();
      }
    }
    if (typeof self.clients.openWindow === 'function') {
      return self.clients.openWindow(targetUrl);
    }
  })());
});


self.addEventListener('fetch', event => {
  const req = event.request;
  const url = new URL(req.url);

  if (req.method === 'POST' &&
      url.origin === self.location.origin &&
      url.pathname === SHARE_TARGET_PATH) {
    event.respondWith(handleShareTarget(req));
    return;
  }

  if (req.method !== 'GET') return;

  const isNavigation = req.mode === 'navigate';

  const tab = isNavigation ? /^\/jxl\/(animated|xr|glitch)$/.exec(scopePath(url) || '') : null;
  if (tab) {
    event.respondWith(Response.redirect(new URL('jxl' + url.search + '#' + tab[1], SHELL_ROOT_URL).href, 302));
    return;
  }

  if (isNavigation && isSitePage(url)) {
    event.respondWith(sitePageNavigation(req));
    return;
  }

  if (isNavigation) {
    event.respondWith((async () => {
      const state = await inspectStartup(event).catch(() => null);
      const selected = state?.rollback ? state.previous : null;
      const copy = await cachedNavigationResponse(req, selected).catch(() => null);
      if (copy) return rememberNavigation(event, copy);
      try {
        const response = await fetch(req, {cache: 'no-cache'});
        if (!response.ok || !response.body ||
            !/^text\/html(?:;|$)/i.test((response.headers.get('Content-Type') || '').trim())) return response;
        const body = await response.arrayBuffer();
        const headers = new Headers(response.headers);
        headers.delete('Content-Encoding');
        headers.delete('Content-Length');
        headers.delete('Transfer-Encoding');
        return rememberNavigation(event, new Response(body, {
          status: response.status, statusText: response.statusText, headers,
        }));
      } catch (_) {
        return new Response('Rapier is unavailable offline.', {
          status: 503, headers: {'Content-Type': 'text/plain; charset=utf-8'},
        });
      }
    })());
    return;
  }

  if (!SHELL_MEMBER_URLS.has(req.url)) return;
  event.respondWith(
    shellCache()
      .then(async cache => {
        const state = await startupState(cache).catch(() => null);
        const selected = state?.rollback && state.previous ? await caches.open(state.previous.cache) : cache;
        return selected.match(req);
      })
      .then(cached => cached || fetch(req))
  );
});

function isShellDoor(value) {
  const requested = new URL(value);
  const page = new URL(SHELL_PAGE_URL);
  const path = scopePath(requested);
  return requested.origin === page.origin &&
    (requested.pathname === page.pathname || path !== null && Object.hasOwn(SHELL_DOOR_SHA256, path));
}

function scopePath(url) {
  const root = new URL(SHELL_ROOT_URL);
  if (url.origin !== root.origin || !url.pathname.startsWith(root.pathname)) return null;
  return '/' + url.pathname.slice(root.pathname.length).replace(/\/+$/, '');
}

function isSitePage(url) {
  const path = scopePath(url);
  return path !== null && SHELL_SITE_PAGES.includes(path);
}

async function sitePageNavigation(request) {
  const cache = await caches.open(SITE_PAGE_CACHE);
  const key = new URL(request.url);
  key.search = '';
  key.pathname = key.pathname.replace(/\/+$/, '');
  try {
    const response = await fetch(request, {cache: 'no-cache'});
    if (response.ok && !response.redirected && new URL(response.url || request.url).pathname === key.pathname &&
        /^text\/html(?:;|$)/i.test((response.headers.get('Content-Type') || '').trim())) {
      await cache.put(key.href, response.clone()).catch(() => {});
    }
    return response;
  } catch (_) {
    const copy = await cache.match(key.href);
    if (copy) return copy;
    return new Response('Rapier is unavailable offline.', {
      status: 503, headers: {'Content-Type': 'text/plain; charset=utf-8'},
    });
  }
}

function matchesPage(url, digest) {
  if (!isShellDoor(url)) return false;
  const path = scopePath(new URL(url));
  return digest === SHELL_PAGE_SHA256 || digest === SHELL_DOOR_SHA256[path];
}

const checkedPages = new WeakMap();
async function cachedNavigationResponse(request, release = null) {
  if (!isShellDoor(request.url)) return null;
  const canonical = new URL(request.url);
  if (canonical.pathname !== new URL(SHELL_ROOT_URL).pathname && canonical.pathname.endsWith('/')) {
    canonical.pathname = canonical.pathname.slice(0, -1);
    return Response.redirect(canonical.href, 308);
  }
  const now = Date.now();
  if (!release && verifiedPageMemo && now - verifiedPageMemo.at < 15000) {
    const fast = new Response(verifiedPageMemo.bytes, {
      status: verifiedPageMemo.status, statusText: verifiedPageMemo.statusText, headers: verifiedPageMemo.headers,
    });
    checkedPages.set(fast, SHELL_PAGE_SHA256);
    return fast;
  }
  const cache = release ? await caches.open(release.cache) : await shellCache();
  const copy = (request.url === SHELL_PAGE_URL ? await cache.match(request) : null) || await cache.match(SHELL_PAGE_URL);
  if (!copy?.ok || !/^text\/html(?:;|$)/i.test((copy.headers.get('Content-Type') || '').trim())) return null;
  const bytes = await copy.arrayBuffer();
  const digest = toHex(await crypto.subtle.digest('SHA-256', bytes));
  if (digest !== (release?.page || SHELL_PAGE_SHA256)) return null;
  const headers = [...copy.headers.entries()];
  if (!release) verifiedPageMemo = {bytes, status: copy.status, statusText: copy.statusText, headers, at: now};
  const out = new Response(bytes, {status: copy.status, statusText: copy.statusText, headers});
  checkedPages.set(out, digest);
  return out;
}

const PART_FORMAT = 1;
async function keepParts() {
  const db = await new Promise((resolve, reject) => {
    const request = indexedDB.open('rapier:cache', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('files');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  const run = (mode, act) => new Promise((resolve, reject) => {
    const tx = db.transaction('files', mode), request = act(tx.objectStore('files'));
    tx.oncomplete = () => resolve(request.result);
    tx.onerror = tx.onabort = () => reject(tx.error || new Error('IndexedDB refused the parts'));
  });
  try {
    const keys = (await run('readonly', store => store.getAllKeys())).map(String);
    const used = new Set(SHELL_PARTS.filter(pin => keys.some(key => key.startsWith('parts/rapier-' + pin.id + '-') ||
      pin.id === 'diagramtheme' && key.startsWith('mermaid/'))).map(pin => pin.id));
    for (let grew = true; grew;) { grew = false; for (const pin of SHELL_PARTS) if (used.has(pin.id)) for (const id of pin.needs || []) if (!used.has(id)) { used.add(id); grew = true; } }
    const fetched = await Promise.all(SHELL_PARTS.map(async pin => {
      const stem = 'parts/rapier-' + pin.id + '-';
      if (keys.includes('parts/' + pin.file) || !used.has(pin.id)) return null;
      let response;
      try { response = await fetch(new Request(new URL(PART_DIRECTORY + pin.file, self.location), {cache: 'reload'})); }
      catch (_) { return null; }
      if (!response.ok) return null;
      const bytes = new Uint8Array(await response.arrayBuffer());
      const sri = btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.digest('SHA-384', bytes))));
      if (bytes.byteLength !== pin.bytes || sri !== pin.sri) throw new Error('invalid part: ' + pin.file);
      const earlier = await Promise.all(keys.filter(key => key.startsWith(stem)).map(async key => [key, (await run('readonly', store => store.get(key)))?.release]));
      return {pin, bytes, earlier};
    }));
    const kept = fetched.filter(Boolean);
    if (kept.length) await run('readwrite', store => {
      let last;
      for (const {pin, bytes, earlier} of kept) {
        for (const [key, release] of earlier) if (!release || release.localeCompare(pin.release, undefined, {numeric: true}) < 0) store.delete(key);
        last = store.put({bytes, savedAt: Date.now(), format: PART_FORMAT, sri: pin.sri, size: pin.bytes, release: pin.release}, 'parts/' + pin.file);
      }
      return last;
    });
  } finally { db.close(); }
}

async function previousShell(names) {
  let unconfirmed = null;
  for (const name of [...names].reverse()) {
    try {
      const cache = await caches.open(name);
      const members = await Promise.all(SHELL_URLS.map(async relative => {
        const response = await cache.match(new URL(relative, self.location).href);
        if (!response?.ok) throw new Error('incomplete cached release');
        return {body: await response.arrayBuffer()};
      }));
      const release = await shellGeneration(members);
      if (name !== SHELL_CACHE_PREFIX + release.slice(0, 32)) continue;
      const page = toHex(await crypto.subtle.digest('SHA-256', members[0].body));
      const receipt = await cache.match(STARTUP_STATE_URL);
      const state = receipt ? await receipt.json() : null;
      if (state?.failures?.length || state?.rollback) continue;
      const descriptor = {cache: name, release, page};
      if (state?.release === release && state.page === page && state.ready === true) return descriptor;
      unconfirmed ||= descriptor;
    } catch (_) {}
  }
  return unconfirmed;
}

async function startupState(cache) {
  const response = await cache.match(STARTUP_STATE_URL);
  if (!response) return null;
  const state = await response.json().catch(() => null);
  return state?.release === SHELL_RELEASE_SHA256 && state.page === SHELL_PAGE_SHA256 &&
    state.boot === SHELL_BOOT_ID && Array.isArray(state.failures) && state.clients &&
    Array.isArray(state.retire) ? state : null;
}

async function retireShells(names) {
  if (self.registration.installing || self.registration.waiting) return;
  const known = new Set([SHELL_GENERATION, ...names]);
  if ((await caches.keys()).some(name => name.startsWith(SHELL_CACHE_PREFIX) && !known.has(name))) return;
  await Promise.all(names.map(name => caches.delete(name)));
}

function writeStartupState(cache, state) {
  return cache.put(STARTUP_STATE_URL, new Response(JSON.stringify(state), {
    headers: {'Content-Type': 'application/json'},
  }));
}

let startupMutation = Promise.resolve();

function updateStartup(change) {
  const operation = startupMutation.then(async () => {
    const cache = await shellCache(), state = await startupState(cache);
    if (!state) return null;
    const result = await change(state);
    if (result?.changed) await writeStartupState(cache, state);
    if (result?.confirm) shellConfirmedReady = true;
    return result;
  });
  startupMutation = operation.catch(() => {});
  return operation;
}

function failStartup(state, client, attempt) {
  if (state.failures.length < 2 && !state.failures.some(failure => failure.client === client)) {
    state.failures.push({client, attempt});
  }
  if (!state.previous) return;
  state.rollback = true;
  state.failed = Math.min((Number(state.failed) || 0) + 1, 16);
  state.retryAt = Date.now() + Math.min(RETRY_MOST_MS, RETRY_FIRST_MS * 2 ** (state.failed - 1));
}

async function inspectStartup(event) {
  if (shellConfirmedReady) return {ready: true, rollback: false};
  const result = await updateStartup(async state => {
    let changed = false;
    if (state.rollback && !state.ready && !(Date.now() < state.retryAt)) {
      state.rollback = false;
      state.failures = [];
      state.clients = {};
      changed = true;
    }
    const entries = Object.entries(state.clients);
    if (!state.ready && entries.length) {
      const ready = new Set((await self.clients.matchAll({type: 'window', includeUncontrolled: true})).map(client => client.id));
      for (const [id, client] of entries) {
        if (id === event.replacesClientId || client.attempt && !ready.has(id)) {
          delete state.clients[id];
          changed = true;
        }
      }
    }
    return {changed, state, confirm: state.ready && !state.rollback};
  });
  return result?.state;
}

async function rememberNavigation(event, response) {
  if (shellConfirmedReady || !event.resultingClientId || !isShellDoor(event.request.url) || !response.ok ||
      !/^text\/html(?:;|$)/i.test((response.headers.get('Content-Type') || '').trim())) return response;
  const prechecked = checkedPages.get(response);
  const cloned = prechecked ? null : response.clone();
  event.waitUntil(updateStartup(async state => {
    if (state.ready) return state.rollback ? null : {confirm: true};
    if (state.rollback) return null;
    const page = prechecked || toHex(await crypto.subtle.digest('SHA-256', await cloned.arrayBuffer()));
    state.clients[event.resultingClientId] = {url: event.request.url, page, attempt: '', result: ''};
    return {changed: true};
  }).catch(() => {}));
  return response;
}

async function receiveStartup(event) {
  const message = event.data, source = event.source;
  if (message.release !== SHELL_BOOT_ID || typeof message.attempt !== 'string' ||
      !/^[0-9a-f-]{36}$/.test(message.attempt) || !['begin', 'ready', 'failed'].includes(message.state) ||
      source?.type !== 'window' || !['top-level', 'auxiliary'].includes(source.frameType) ||
      !isShellDoor(source.url)) return;
  const result = await updateStartup(async state => {
    if (!(await self.clients.get(source.id))) return null;
    if (state.ready) return null;
    const failed = state.failures.find(failure => failure.client === source.id);
    if (failed) return {fallback: state.rollback && message.state === 'failed' && failed.attempt === message.attempt};
    let client = state.clients[source.id];
    if (client && (!matchesPage(client.url, client.page) || client.attempt && client.attempt !== message.attempt)) return null;
    if (message.state === 'begin') {
      if (!client) client = state.clients[source.id] = {url: source.url, page: SHELL_PAGE_SHA256, result: ''};
      client.attempt = message.attempt;
      return {changed: true};
    }
    if (!client || client.attempt !== message.attempt) return null;
    if (client.result) return {fallback: state.rollback && client.result === 'failed'};
    client.result = message.state;
    if (message.state === 'ready') {
      if (state.rollback) return null;
      const retire = state.retire;
      state.ready = true;
      state.previous = null;
      state.retire = [];
      state.clients = {};
      state.failures = [];
      return {changed: true, retire, confirm: true};
    }
    failStartup(state, source.id, message.attempt);
    return {changed: true, fallback: state.rollback};
  });
  if (result?.retire) await retireShells(result.retire);
  if (result?.fallback) {
    const state = await startupState(await shellCache());
    if (state?.previous && await cachedNavigationResponse(new Request(source.url), state.previous)) {
      source.postMessage({type: 'rapier:startup-fallback', release: SHELL_BOOT_ID, attempt: message.attempt});
    }
  }
}

let shellCachePromise = null;

function shellCache() {
  return shellCachePromise || (shellCachePromise = caches.open(SHELL_GENERATION));
}

async function shellGeneration(members) {
  const rows = await Promise.all(members.map(async (member, index) =>
    `${SHELL_URLS[index]}\t${member.body.byteLength}\t${toHex(
      await crypto.subtle.digest('SHA-256', member.body))}`));
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(rows.join('\n')));
  return toHex(digest);
}

function toHex(buffer) {
  return Array.from(new Uint8Array(buffer), value => value.toString(16).padStart(2, '0')).join('');
}

function isCacheableShellMember(request, response) {
  if (!request || !response || !response.ok || response.redirected || !response.url ||
      response.url !== request.url || new URL(response.url).origin !== self.location.origin) {
    return false;
  }
  const contentType = (response.headers.get('Content-Type') || '').trim();
  if (request.url === SHELL_PAGE_URL) return /^text\/html(?:;|$)/i.test(contentType);
  if (request.url.endsWith('/manifest.json')) {
    return /^(?:application\/(?:manifest\+json|json)|text\/json)(?:;|$)/i.test(contentType);
  }
  return /^image\/png(?:;|$)/i.test(contentType);
}

function shareCacheKey(token) {
  const url = new URL(SHARE_PAYLOAD_URL);
  url.searchParams.set('token', token);
  return url.href;
}

function newShareToken() {
  return crypto.randomUUID();
}

function shareRedirect(token) {
  const url = new URL('./rapier.html', self.location);
  url.searchParams.set('share-target', token);
  return url.href;
}

function encodeSharedFilename(value, fallback) {
  let result = '';
  let bytes = 0;
  for (let character of String(value || fallback)) {
    if (character.length === 1) {
      const code = character.charCodeAt(0);
      if (code >= 0xd800 && code <= 0xdfff) character = '\ufffd';
    }
    const codePoint = character.codePointAt(0);
    const width = codePoint <= 0x7f ? 1 :
      (codePoint <= 0x7ff ? 2 : (codePoint <= 0xffff ? 3 : 4));
    if (bytes + width > MAX_SHARED_FILENAME_BYTES) break;
    result += character;
    bytes += width;
  }
  return encodeURIComponent(result || fallback);
}

const SHARED_AUTOLINK = /^[A-Za-z][A-Za-z0-9+.\-]{1,31}:[^\u0000-\u0020<>\u007f]*$/;
function sharedHeadingText(value) {
  return String(value).replace(/\s+/g, ' ').trim().replace(/[\\`*_[\]<>&!|~$#]/g, '\\$&');
}
function sharedLinkMarkdown(value) {
  let href = '';
  try {
    const url = new URL(String(value).trim());
    if (/^(?:https?|mailto):$/.test(url.protocol)) href = url.href;
  } catch (_) {}
  return SHARED_AUTOLINK.test(href) ? '<' + href + '>'
    : String(value).replace(/\s+/g, ' ').trim().replace(/[!-/:-@[-`{-~]/g, '\\$&');
}

let shareCacheMutation = Promise.resolve();

async function pruneShareCache(cache, now = Date.now()) {
  const stale = [];
  for (const request of await cache.keys()) {
    const response = await cache.match(request);
    const storedAt = Number(response && response.headers.get('X-Rapier-Shared-At'));
    if (Number.isFinite(storedAt) && storedAt > 0 &&
        (now - storedAt > MAX_SHARE_AGE_MS || storedAt - now > MAX_SHARE_CLOCK_SKEW_MS)) {
      stale.push(request);
    }
  }
  await Promise.all(stale.map(request => cache.delete(request)));
}

function storeShare(cache, key, response) {
  const operation = shareCacheMutation.then(async () => {
    await pruneShareCache(cache);
    const before = await cache.keys();
    const required = before.length - MAX_PENDING_SHARES + 1;
    if (required > 0) {
      await Promise.all(before.slice(0, required).map(oldest => cache.delete(oldest)));
    }
    await cache.put(key, response);
    const after = await cache.keys();
    const overflow = after.length - MAX_PENDING_SHARES;
    if (overflow > 0) {
      await Promise.all(after.slice(0, overflow).map(oldest => cache.delete(oldest)));
    }
  });
  shareCacheMutation = operation.catch(() => {});
  return operation;
}

function shareErrorResponse(code) {
  return new Response('', {
    headers: {
      'X-Share-Error': code,
      'X-Rapier-Shared-At': String(Date.now()),
      'Content-Type': 'text/plain; charset=utf-8',
    },
  });
}

async function readBoundedRequestBody(request, maximumBytes) {
  if (!request.body || typeof request.body.getReader !== 'function') {
    throw new Error('share request body is unavailable');
  }
  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!value || !ArrayBuffer.isView(value)) throw new Error('invalid share request chunk');
      const chunk = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
      total += chunk.byteLength;
      if (total > maximumBytes) {
        try { await reader.cancel('share request is too large'); } catch (_) {}
        return null;
      }
      chunks.push(chunk);
    }
  } finally {
    try { reader.releaseLock(); } catch (_) {}
  }
  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}

async function handleShareTarget(request) {
  const token = newShareToken();
  const cacheKey = shareCacheKey(token);
  let cache = null;

  try {
    cache = await caches.open(SHARE_CACHE);
    const declaredLength = Number(request.headers.get('Content-Length'));
    const contentType = String(request.headers.get('Content-Type') || '');
    let response;

    if (Number.isFinite(declaredLength) && declaredLength > MAX_SHARED_REQUEST_BYTES) {
      response = shareErrorResponse('too-large');
    } else if (!/^multipart\/form-data(?:;|$)/i.test(contentType.trim())) {
      response = shareErrorResponse('unreadable');
    } else {
      const body = await readBoundedRequestBody(request, MAX_SHARED_REQUEST_BYTES);
      if (!body) {
        response = shareErrorResponse('too-large');
      } else {
        const formData = await new Response(body, {
          headers: { 'Content-Type': contentType },
        }).formData();
        const file = formData.get('file');
        const title = formData.get('title') || '';
        const text = formData.get('text') || '';
        const sharedUrl = formData.get('url') || '';

        if (file && typeof file !== 'string') {
          response = file.size > MAX_SHARED_BYTES
            ? shareErrorResponse('too-large')
            : new Response(file, { headers: {
                'X-Rapier-Filename-Encoded': encodeSharedFilename(file.name, 'shared.md'),
                'X-Share-Kind': 'file',
                'X-Rapier-Shared-At': String(Date.now()),
                'Content-Type': file.type || 'application/octet-stream',
              } });
        } else if (text || title || sharedUrl) {
          const parts = [];
          if (title) parts.push('# ' + sharedHeadingText(title), '');
          if (text) parts.push(text, '');
          if (sharedUrl) parts.push(sharedLinkMarkdown(sharedUrl));
          const content = parts.join('\n');
          const filename = (title
            ? title.replace(/[^\w\-. ]+/g, '_').slice(0, 60)
            : 'shared') + '.md';
          response = new Blob([content]).size > MAX_SHARED_BYTES
            ? shareErrorResponse('too-large')
            : new Response(content, { headers: {
                'X-Rapier-Filename-Encoded': encodeSharedFilename(filename, 'shared.md'),
                'X-Share-Kind': 'text',
                'X-Rapier-Shared-At': String(Date.now()),
                'Content-Type': 'text/markdown; charset=utf-8',
              } });
        } else {
          response = shareErrorResponse('empty');
        }
      }
    }

    await storeShare(cache, cacheKey, response);
  } catch (error) {
    console.warn('[rapier] share-target intake failed', error);
    try {
      if (cache) await storeShare(cache, cacheKey, shareErrorResponse('unreadable'));
    } catch (storeError) {
      console.warn('[rapier] share-target error payload could not be stored', storeError);
    }
  }
  return Response.redirect(shareRedirect(token), 303);
}
