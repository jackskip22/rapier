
const CACHE_SCOPE = self.registration.scope || new URL('./', self.location).href;
const SHELL_CACHE_PREFIX = `rapier-shell:${CACHE_SCOPE}:`;
const SHELL_URLS = [
  './rapier.html',
  './manifest.json',
  './icon-192.png',
  './icon-512.png',
];
const SHELL_RELEASE_SHA256 = 'd7968debe5b72fe76657aadf91b0b93435a274cf39f65194dcff14e49036b2db';
const SHELL_PAGE_SHA256 = 'a2e3217220ad33329fc7ec96d6b4e54e99653446d0f17c0a316af66563ae67f4';
const SHELL_BOOT_ID = '6bee89f4c6b3929db61a91479af45fa179b0720058c1eff3cd5bc868f0b854c6';
const SHELL_DOOR_SHA256 = {"/":"480634833dd91ce3502695db2b0a196f245265310c6ac47029a8e1e5b7a8b9c4","/privacy":"a1c60736fd05313b28a43441633207da3ed2fde4ea447a6cc615665949fce78b","/commercial":"f0280b0cd8f1b497923f78c88b08c207bbdf85412e6bdcea1de27b896b7ace7b","/notes":"b4089ef4c23f2f5460f41b90e13b739c57c649577d28c5d5be8aaf2fd2206520","/draw":"4217ca2829e511d11df9e8b331db5c93b39ed300a45d8ad0e50ce9a9f5d1ac16","/watercolor":"bde444518910de52421a150051f05a9c86267eae492db85b8017ac80cf1d6e7f","/signature":"7e1a16499b3c06b0be877121f37e25a3825bab145d7e885096c1ccf2bbbbdf5c","/paint":"f6e0a0fa085c3a337ea4327a45f2035f93272e36d2a884380770e98d9367314a","/jxl":"dee24ee0cdca4cf34758c99ba8054f831a347212d69d1d0c6b06abfe5f06467c","/diff":"ccaefdf939d6c80357254408417b11b1985e646d13345bb99988fac6514087cd","/convert":"c98f0a27c3f23cc8ab8ff1bb5541907e79da3986454a556b3b849c9067cff3b6","/math":"b6197114d31a9fbb0a8d1cb377c385c9787a812954b36af226496a13e09efc88","/markdown-to-pdf":"d953cd6ddc598a1dcc049afcdb7cc5761ed5eca9713ea6eb9f1f9f31e9db4f6a","/markdown-to-word":"dd95c2b67b007fdbacf55bd554745ab402e77563989c692153c47c7770628cbb","/word-to-markdown":"8741d04586b3d6fd1a4b015c2bdfde326112e4456752054dc3089e69e9396240","/pdf-to-markdown":"4c5235087f39186c249bf7492752d5e9febbc75c2469caa8740d590ffbdc8402","/diagrams":"c16bd1e5041f1ad8b3f7b7bd081ca13f30fa6c4880b9ea6730a31ce87051d05a"};
const SHELL_SITE_PAGES = ["/gallery","/svg"];
const SITE_PAGE_CACHE = `rapier-pages:${CACHE_SCOPE}:v1`;
const SHELL_PARTS = [{"id":"acorn","file":"rapier-acorn-b0a23b7c0f0f677d.txt","bytes":30336,"sri":"Uzm+EJJHjnRWW9OQItE7lbY8cBFAm0IPTPli1V5frsO2+8lEqTS6v0jcvR/18tZr","release":"1.3.14"},{"id":"structure","file":"rapier-structure-7eaed85bbf0099f2.txt","bytes":18635,"sri":"kSxEDiPXV6Bkyu/QuAYJq3O84PiBBTNBj5wjIV9k/8OQ2sCmcyfHawRniMiB+7+i","release":"1.3.14"},{"id":"sheets","file":"rapier-sheets-e8494eea58b8b284.txt","bytes":20584,"sri":"Ny4bkblraTR4TnUOqiT/sqRyQbhZxo22rM68nqE8j2Bc6Rv91GJEizpqEI3um/wN","release":"1.3.14","needs":["partshared"]},{"id":"document","file":"rapier-document-85c678b09400f4a9.txt","bytes":909149,"sri":"4XzQwc+YAljF/aMffpxDKYSdpQ8HBbj1phxV66qFQFTYNUEiHodWMQ4yOoc2EJNq","release":"1.3.14"},{"id":"tables","file":"rapier-tables-988ac7a16743cb47.txt","bytes":18407,"sri":"B86uxGzrEeNDIQnSC6iRnzzBQjRFBqX7fELs9TTgX18TofQqbFBP5Ylj1Azt3262","release":"1.3.14"},{"id":"paste","file":"rapier-paste-176a126bbeddef6a.txt","bytes":17909,"sri":"v5DLFBiW9J/07ApB8RUQ5zuN7s5IknMVibjQuCEyKb7Jb6+gTs+r5iGZqGxjLWuP","release":"1.3.14","needs":["tables"]},{"id":"imagetools","file":"rapier-imagetools-bb59b5865a230f2a.txt","bytes":11946,"sri":"/Lmsc6EANy01TQ6Pdwx3fk6UkrVDQLuX6IENYEYI2thRXdNrNNF3Zvnf4lIeyqe/","release":"1.3.14"},{"id":"zoom","file":"rapier-zoom-3551ef6194c787a8.txt","bytes":4847,"sri":"LqpLviNIWZzFodUaZdPCTy4LOeaa+7g0EZjAIDzhgU/4r5WQBdPJarMq3Rp0UqBI","release":"1.3.14"},{"id":"partshared","file":"rapier-partshared-17b146fb259fba8f.txt","bytes":63591,"sri":"RfGcpA4V9e+luIrj9+LaHBi/rqQ6J7OVWxnsOPmh1jQW/4nQ2AQYgF/5+Z+zyQpv","release":"1.3.14"},{"id":"presets","file":"rapier-presets-ebe23e74d0d9f6e5.txt","bytes":252950,"sri":"rZ9KvkG84L17tWhaN/5TsEkGD0p5npsVyoud/YttN5T15SPTNWcWHyGxqgKY4b0S","release":"1.3.14","needs":["partshared"]},{"id":"pen","file":"rapier-pen-61db484d8e72979b.txt","bytes":11645,"sri":"lRy60Q5F5hn1SMyiIFd3vqlkoRXTf/31BNAehxhFlqImT+vdoDT3XIg52Wupu94y","release":"1.3.14","needs":["tables"]},{"id":"drawing","file":"rapier-drawing-00c97187cda1d268.txt","bytes":488574,"sri":"k+EbEIwRhIVw+8cc981qmTSJ4jlgMH94bUCc8tUeHOPDpK9ZNe9ZVsW+ips2E3tR","release":"1.3.14","needs":["partshared","sheets"]},{"id":"archive","file":"rapier-archive-d4b4b460026631fc.txt","bytes":10851,"sri":"rPzUGchyyVQkHzEbK1TsD9azPRpS//y+YFQvIAvEBE7M/dYLCnDW97bla9jda3xY","release":"1.3.14"},{"id":"largephoto","file":"rapier-largephoto-794ea05c77a94de1.txt","bytes":18457,"sri":"eQgQcmK1DXxfNt8TrKhOsojiOlWFlQ3WejD2yfLTdOWOzw0+EG8k/ycfduU8NzRd","release":"1.3.14"},{"id":"jxl","file":"rapier-jxl-ecffa6b53a10cfc2.txt","bytes":68039,"sri":"IHZOB0eyeDASwqDQxRjA7A6H4IoAjPXrul4tAtsppDPU747Hd2hkOSRTKV7A+pFb","release":"1.3.14","needs":["archive","partshared","largephoto"]},{"id":"convert","file":"rapier-convert-e887b69536314e48.txt","bytes":10689,"sri":"i3wvDVRbeuOF0fLit0lpcNd5qi8OVfLZDQmnV1+diV1dgrPIfdJfE5gmpXnA+q2Q","release":"1.3.14","needs":["tables"]},{"id":"diff","file":"rapier-diff-ada1e366d7106f45.txt","bytes":20647,"sri":"UeUzurvOW0I4MDvffiDsnVXW1YTR4YqdWexWY3+mnDC9X0vjDc0EC4ipCNuYcz7q","release":"1.3.14"},{"id":"review","file":"rapier-review-568103e90f36327b.txt","bytes":29432,"sri":"cA6KT+aacMxrTvYo2R3arxuGVrcvjRHlU2S4FBrZ2UtQnYq1VWOvLjnyYxurLKx6","release":"1.3.14","needs":["diff"]},{"id":"print","file":"rapier-print-2eb15da11254b113.txt","bytes":24161,"sri":"6oXwGz8ZATGWkOI2yzr6D2qieEFc7T3q4m7VcPl74v5o9qFOAPuWyBTGXHhY7BkJ","release":"1.3.14","needs":["partshared"]},{"id":"word","file":"rapier-word-98d8d39d6d0d67fe.txt","bytes":99603,"sri":"w/K2SGDbbu2LNVH7vb2fEtOXTVCurFaRLTgPsHZnxeRkxuP+6Su9qIGsrK2DcrR5","release":"1.3.14","needs":["archive","diff","tables","review","print"]},{"id":"pdf","file":"rapier-pdf-0c8a7d5b47fd2f8f.txt","bytes":8741,"sri":"OUQjdfKxu9PxZecutrpng9cGqru2VhUzO/OmdFmffWAhaLKhmun0PjWGPc9H9XRK","release":"1.3.14","needs":["tables","partshared"]},{"id":"ocr","file":"rapier-ocr-2425325a240bf6d7.txt","bytes":35934,"sri":"M+FatYZIRO3C3EAiZ/yMwm2K4vo8huXzHbayD13yCrkhDqWkQDXbP6SXWOOlVgTU","release":"1.3.14"},{"id":"trace","file":"rapier-trace-8c3bee2bdaaae9c7.txt","bytes":30279,"sri":"nAiT5Jgn6pRJdWzmJhTtOwMBUIVpeRA4GLySv5cNqQmXUC8R4kHxstp5vr/Pz84F","release":"1.3.14"},{"id":"diagrams","file":"rapier-diagrams-90c0308033aec854.txt","bytes":6849,"sri":"b6g6XpFycGef/l4b74RUDxHbvh+h+enm1GN6Mjf0wgtEX4b/FVGs3MZQOCcTKm27","release":"1.3.14"},{"id":"diagramtheme","file":"rapier-diagramtheme-27f5890e53f2629b.txt","bytes":7555,"sri":"7TBHJwV9YEX1QhY6v1uKKuO8AaPMS9WOaCtgQ/fa/y84fvYau7c3spwHTc5w6LPF","release":"1.3.14"},{"id":"jxlcomplete","file":"rapier-jxlcomplete-7f83ef486fcdf030.txt","bytes":995296,"sri":"90V5aKhJlSYMuRzufY2aJ8erN2fMEKLqBPGG9Qr5XDmqXK4yiuGE9giFlY35srzt","release":"1.3.14"},{"id":"mediabunny","file":"rapier-mediabunny-db4952012b67cd31.txt","bytes":174110,"sri":"+pjv3XacTDq6RVJRTAtKg1mwT4AL/HIegCJcm0M5/cz+UajaBYD1dqJrq8B623JT","release":"1.3.14"},{"id":"jxlmax","file":"rapier-jxlmax-56b8120284b2d062.txt","bytes":863623,"sri":"cntRz/+hXyhaukN5qzwLodDqhkQ70BdRuGTBK91FIX5arrs4Snqauef6Yb0okLtG","release":"1.3.14"},{"id":"jxlscene","file":"rapier-jxlscene-cf358617cb3e3c23.txt","bytes":6107,"sri":"doO5I19v354HWgMLG1KL3MrWJ6Lem3C11oZFoKtU1Pe9ER9Dl8JajupdvsRA+O4c","release":"1.3.14"},{"id":"jxlexample","file":"rapier-jxlexample-b5e3946b90186773.txt","bytes":2662278,"sri":"awc8pegbiH/ryuaJQCESKwoKWMkWWXE+FfDibbOUjIpkS5Ggb42mEbLjnXWsV3lz","release":"1.3.14"},{"id":"jxlclip","file":"rapier-jxlclip-d42595b47f322f18.txt","bytes":535608,"sri":"YMjfoWQNJThTSHEc21jQ2uh7zhWDrKKqnh5j38vIqwlE0VW6IM5OBDJAKrjC3yLP","release":"1.3.14"},{"id":"jxlglitch","file":"rapier-jxlglitch-cccfd0b278c5a932.txt","bytes":314555,"sri":"B9W1VpaD4mLJutCk28hpchxpPGM/K9povHIsAdKjBCdJw47/RmLZqjETwTlc0Zq2","release":"1.3.14"},{"id":"jxlbig","file":"rapier-jxlbig-ce5e6a2c99daa0f0.txt","bytes":836633,"sri":"WM0PwhU20LQkkIOxqrtdQXzftbNBi7U7HXiUzemJByQiT8Fb5lqc8zf/v2c7hkyp","release":"1.3.14"},{"id":"mathview","file":"rapier-mathview-67cea6db7be0eb4f.txt","bytes":5581,"sri":"jWtVLk2V5OL0yOstTtKrg4NVzEXvzPXwbdF91kud8g7a9/9k18yRO7RFgSeZ+g2u","release":"1.3.14"},{"id":"keystrips","file":"rapier-keystrips-fc4060b0688d6aa6.txt","bytes":3485,"sri":"0G6RokwDI2mzcqz7SfKWCK9wGuySNAHkKRsqk8pk0iBpNZ0vWxCp5zIXVUeRcuKW","release":"1.3.14"},{"id":"speech","file":"rapier-speech-32ed0344df5aba93.txt","bytes":2790,"sri":"GgVLfuR8P5JALASwYOqhIDO6nYOfETpUZKCp1on9OQ5EtEu5B3OC+GR4aWhh/KFL","release":"1.3.14"},{"id":"find","file":"rapier-find-0e00875d9b749db6.txt","bytes":11892,"sri":"r90AyV/s5lphTXzhW9qSJtloDDWTz5H7wbx2i3Zgm9qAPR9AhQ0khpDfjVJVnDz0","release":"1.3.14"},{"id":"fonts","file":"rapier-fonts-cac8a35536c22f54.txt","bytes":73893,"sri":"CmfWPyHDm4HagMG389QyKmph+A1FOOk7OXN4Q0xP5BiRh4gvfenpRb/H3ifDLYw0","release":"1.3.14"},{"id":"notes","file":"rapier-notes-370ebfc8cfb6655c.txt","bytes":555939,"sri":"bjGdbVCr8LnfB0KsYoLwi+KY4Qp7YLxSurBuInaHRlL6YCK4Ho0XPKzZw8IEF/BZ","release":"1.3.14","needs":["archive","partshared"]},{"id":"agent","file":"rapier-agent-42fad6eece4a18f6.txt","bytes":207659,"sri":"j6lnDJvKrE/TejZXBHKI65mvmNNlS1xMUACIVdS3ZfgvH3LNbdDDOVTWH1X0JwTS","release":"1.3.14","needs":["partshared","diff","review"]},{"id":"compare","file":"rapier-compare-86aa9eb97656e766.txt","bytes":18720,"sri":"xMyziQK/wvyw7hGQAWsuWVwufKhJ7WB630kDVUp43bpmQKQ6VuZkG7DawAX91iNc","release":"1.3.14","needs":["diff"]},{"id":"share","file":"rapier-share-c5d461047e0acc64.txt","bytes":54529,"sri":"rndfFClu4ogcZ4KEoK2rdrx/PwSVbMesdTyLQJmBDWHvMIWBbRcF0Jx7JNZlFDfC","release":"1.3.14","needs":["partshared"]},{"id":"sourceview","file":"rapier-sourceview-7842fe0a30d0c2b5.txt","bytes":9076,"sri":"Z04Y1Mj3NdFdodLq+rkld8uhpeecYiBAKQeVYd7WYesXlNGnqt1nuZBvCLY2UuQM","release":"1.3.14"},{"id":"embed","file":"rapier-embed-4dc4a9b4d147c65d.txt","bytes":18412,"sri":"GcxHBLMRW3n+iDUG0gZURLsreqI63LDTCDLZT+xOsIlaMJFXm0dk84BcituBHwXt","release":"1.3.14"},{"id":"navigator","file":"rapier-navigator-3366053277e89109.txt","bytes":15387,"sri":"XmZ47Ix4sD13Tp9tVEdC5pz05YAxJjg2gmAe7RZWzsjZr0WLhySl75QcBoZ0GAQ3","release":"1.3.14"},{"id":"signature","file":"rapier-signature-6793a95f40158de7.txt","bytes":76369,"sri":"oBgHm7h91vJj9JbmS5fD07m9o7IdK1uD2R4ZYX0Es+2PLm29yvjaQe89keXepVwb","release":"1.3.14","needs":["partshared","archive"]}];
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
