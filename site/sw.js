
const CACHE_SCOPE = self.registration.scope || new URL('./', self.location).href;
const SHELL_CACHE_PREFIX = `rapier-shell:${CACHE_SCOPE}:`;
const SHELL_URLS = [
  './rapier.html',
  './manifest.json',
  './icon-192.png',
  './icon-512.png',
];
const SHELL_RELEASE_SHA256 = 'eb1eb5dcf5620743f44e8813401c15882230ccbe71f7641032522467bfdd9709';
const SHELL_PAGE_SHA256 = '36160f4e25f3b49cd1fab62b8e9f9b1b60ca0cee56c7266bb4aabe0101c7aca3';
const SHELL_BOOT_ID = 'f7b03d1fe05e57bc64aa82378e257eae43d8ec9c6fca673a57c182d01b75d951';
const SHELL_DOOR_SHA256 = {"/":"ce5cd28b08c9031b49eb061ac93103b85a867fcee2c32cc1e4b2596395c5aac9","/privacy":"f2e96de1f126bb1db67aecceb5f0bda3e0d816afad893b78bdfd879b27fcb263","/commercial":"5914c5ecd594b4271055c099909b0e85152f45d45438db60bcc22a42bed2cb01","/notes":"c96e9cdcf88b09459cf7b72a67c79636878a2ae1b31a8f2a10d054a2fdc96b91","/draw":"fb0c9bce52d69a61536bd4bf8d7c4cf847313f46dcceee6de857e9477de24217","/watercolor":"e754214e04955bab1251df1b2caf00d8d42bf3b073eef5095fd5743d80b75b60","/signature":"ca844a730e993ce3cddd88060b132847b1c884cbbd997848d5d8f25186cc8d8a","/paint":"c55f658b93c27eac16403ab605338931c678da3a1032c1a29c97bd3f95e680c1","/jxl":"c6a5e2c9d70e9dbdb09ad84273fa1149210966c9b5da594bded7d114305effcf","/diff":"523223e49474fed8947e91581b99f7c336cc96dac0b008a9fc5541ad0a43400e","/convert":"35aa037dd6ceaa2b2ea270d4f013d55aed6702d7d789aeda866b744bf297b413","/math":"167890ec64fa78cdd902095e72d8a4d2b6af28840858bdc8a5fbe9a975199afb","/markdown-to-pdf":"70427b9d084dee5d46228f182d9fb13097b68c33cb603b4cc5ab813bda562884","/markdown-to-word":"c8589a6b33fb28b3df5712c0bd798d8d90ab5804364b1dc6ca6ccf5a15c95005","/word-to-markdown":"56b426a8453a332858c8468b713d29e20df02177156b9e7c9f0abd573269a642","/pdf-to-markdown":"4d5fee3e293a6f962a0b3cb42d1a1d2db4685d89a1ff32d35edbaaa44c562c4f","/diagrams":"e0e4bd720ed591444fbb30f50ca97b5de351ab129927beb83bef7b6cca8dd9f7"};
const SHELL_SITE_PAGES = ["/gallery","/svg"];
const SITE_PAGE_CACHE = `rapier-pages:${CACHE_SCOPE}:v1`;
const SHELL_PARTS = [{"id":"acorn","file":"rapier-acorn-b0a23b7c0f0f677d.txt","bytes":30336,"sri":"Uzm+EJJHjnRWW9OQItE7lbY8cBFAm0IPTPli1V5frsO2+8lEqTS6v0jcvR/18tZr","release":"1.3.5"},{"id":"structure","file":"rapier-structure-258245a9d9334175.txt","bytes":18670,"sri":"UzPTQ2JErXR2LID1b618IuHku2/DxAtzvCaGjMCRqgvZ055wP1s6y5bKdt75+AJz","release":"1.3.5"},{"id":"sheets","file":"rapier-sheets-9a057bce6440049f.txt","bytes":20430,"sri":"Eor1FPCcjAfJOq+UbgNDfUnqY51F2717g5/GQ4ZVEE+98pJo78eSG4BHOZImuyUi","release":"1.3.5","needs":["partshared"]},{"id":"document","file":"rapier-document-af47cd2077924931.txt","bytes":905593,"sri":"IwmBy2aXLi1esyaUHgkh6YKSDP9xuUIZ4SsgWteJY42lPtIWboSJ4MHMaXYaIxDh","release":"1.3.5"},{"id":"tables","file":"rapier-tables-c92033a9cf40a434.txt","bytes":17854,"sri":"Y7X1RmQRG6sDCYP5w1Af7cdWGkIQzalbJ0v28j/ETdyDFLrvP0+uuv5R4PxIW0mS","release":"1.3.5"},{"id":"paste","file":"rapier-paste-b86047f27b2e6545.txt","bytes":17307,"sri":"cPGLqPtBk4NDTuF65lYakDLth5aL2/FQ7YGBpjxv67x16ZacVMc+3Mp91VGdMpxX","release":"1.3.5","needs":["tables"]},{"id":"imagetools","file":"rapier-imagetools-9ef9fc2e89cc380e.txt","bytes":11652,"sri":"gsYe6SRUE7IaY1nxu4sS/1vkTRhEJBTPlV6XEK6js28mzsXfK4kvAri84V/zhCEP","release":"1.3.5"},{"id":"zoom","file":"rapier-zoom-d48108966b4f8c3e.txt","bytes":4885,"sri":"6Fs2hZkRUwRiA3BM4HQ5spddPkZhZqWD2HqWaxdRsjQQIjXhkNPCfbLXsdDt3qZ9","release":"1.3.5"},{"id":"partshared","file":"rapier-partshared-f9260f3eba1ce7ac.txt","bytes":43521,"sri":"FntLjZpdC3UgC0WpPWBUcqgEVI4EBAesVEQGtB5k5mDjZKqc5bEPf/+ebQi0+lXx","release":"1.3.5"},{"id":"presets","file":"rapier-presets-72a406632bd1bfc4.txt","bytes":253349,"sri":"YGzrANEHckIC2muqNtQ+7uLoVIN8xrtYuicNnkFqQWZLxBsCnLCdxJ2tp3yD5AJj","release":"1.3.5","needs":["partshared"]},{"id":"pen","file":"rapier-pen-33cb27d2b0a57e93.txt","bytes":11575,"sri":"V6qFZVnnBKdc+9j1Ansuo0ARZH2T62zLPT8IZb8zc5/kT67ol6dUIEvswm+mipM2","release":"1.3.5","needs":["tables"]},{"id":"drawing","file":"rapier-drawing-8447acec5bf9a679.txt","bytes":813342,"sri":"jrtUj/VLAxU2B/ZyJRHelxel8P+7tmUk2N8j/Rfi2bkw0q8QivHVuslMNWt6BVmO","release":"1.3.5","needs":["partshared","sheets"]},{"id":"archive","file":"rapier-archive-fa6ab08ce919fae5.txt","bytes":10802,"sri":"4sXcreDc8uy8dqLsljmZgEt45da1WRDNaZBKU5m9u3hy8W9++KAg6NOQ8rBoaCW8","release":"1.3.5"},{"id":"largephoto","file":"rapier-largephoto-c79a570ad0c74578.txt","bytes":6670,"sri":"JGKLg1+8bIcBCtKMaNtopn/4CMl35FJybFLgmywd/pKiVmai7uYGt9lRUA854PBJ","release":"1.3.5"},{"id":"jxl","file":"rapier-jxl-9179bd0891143629.txt","bytes":64021,"sri":"TDk+fDgrf5LvSjCG0tiFUJo2F+QxfMYxiJc10kfg1HOw8azWK9BI64/fe1ALLmuL","release":"1.3.5","needs":["archive","partshared","largephoto"]},{"id":"convert","file":"rapier-convert-cecc32bb9ac8930a.txt","bytes":10535,"sri":"fRDu5tCHjoW1GA0yNhx8i484Brb9b3MZGsGkpwSdWnm+xQuQyEFdyrLkoOkmiJhr","release":"1.3.5","needs":["tables"]},{"id":"diff","file":"rapier-diff-c33fa0ae2853bbcd.txt","bytes":20514,"sri":"HTE7APiUehm8g9av9YOqsHRi1jBImZKMb4b81AO8mO+NqFGZwotmUQkdlsCakZPd","release":"1.3.5"},{"id":"review","file":"rapier-review-a2037f798d665fda.txt","bytes":27633,"sri":"Ys6ro+UfgcasAFMCOreehsRu/F4qFBhARu5Sz/gmJRY1SFVEOk7gSz3MqoriQd1p","release":"1.3.5","needs":["diff"]},{"id":"word","file":"rapier-word-82e5ecd484cfe108.txt","bytes":91000,"sri":"PZPd+2R+TTEUJxHdC+XRB/0Qy8SqGiAL3kAGfIkKTsButrq9N9reRY3KVmbAji5Q","release":"1.3.5","needs":["archive","diff","tables","review"]},{"id":"pdf","file":"rapier-pdf-f27f02515f7b1b5b.txt","bytes":10002,"sri":"L7koiN5pi2ojBUQ+cjbfai/hFhxGw1sP4nZB6rMoXldNu7bsxsEiOYqjJNyxmS6c","release":"1.3.5","needs":["tables"]},{"id":"ocr","file":"rapier-ocr-b7c14c52a3790e40.txt","bytes":11364,"sri":"dp7lrQ6qJhYBwxI8VkoOEwDdVtmSqnwDEsl+yK1fIGNcsmfzwObfgXtQc0LCy4vi","release":"1.3.5"},{"id":"trace","file":"rapier-trace-f6a7bc5186b5605a.txt","bytes":20024,"sri":"eJaiJy3bZGmF3FCH8VwBKH9DVw2e4cjKIpX5Zi4D+4SN/boT8WSOloqNz8L5L+Md","release":"1.3.5"},{"id":"diagrams","file":"rapier-diagrams-52c2888e9f39985a.txt","bytes":6695,"sri":"ps21O/nk/uHQphOHYiSr32VYuUrOnXkgYEjhgGqcOH1XX/9H2R+8vDBdIMuXLArC","release":"1.3.5"},{"id":"diagramtheme","file":"rapier-diagramtheme-27f5890e53f2629b.txt","bytes":7555,"sri":"7TBHJwV9YEX1QhY6v1uKKuO8AaPMS9WOaCtgQ/fa/y84fvYau7c3spwHTc5w6LPF","release":"1.3.5"},{"id":"jxlcomplete","file":"rapier-jxlcomplete-b0662d0f0f8a19e9.txt","bytes":820779,"sri":"LBz78griE0GQqEFANaRIdNofo5S4xQfKQnl9pDZ4A8XdDn3aQ30iKhrjWmik+gJS","release":"1.3.5"},{"id":"mediabunny","file":"rapier-mediabunny-9657c4bb7f9c1714.txt","bytes":174173,"sri":"GmFO1uJryxeEihK4Ra1kaQhiwyMRgXlqx5zD43BaDmPTO+l+Fhgr4DZdtHJVmrxj","release":"1.3.5"},{"id":"jxlmax","file":"rapier-jxlmax-dcd65ef562a5d9e1.txt","bytes":660203,"sri":"5eOG/Qc3/oSFmlrWx1f+fCWt9FH5+gnK0hG8l+WDplb8ZW948QWGVljcJdax6UDi","release":"1.3.5"},{"id":"jxlscene","file":"rapier-jxlscene-e0dfcc6fb2da24f0.txt","bytes":6107,"sri":"0hipzueI38vi31JbL8YWuHlAD7zg8F71hhatk6htYeKNixtSnQcWe8NqaGdwikjp","release":"1.3.5"},{"id":"jxlexample","file":"rapier-jxlexample-b5e3946b90186773.txt","bytes":2662278,"sri":"awc8pegbiH/ryuaJQCESKwoKWMkWWXE+FfDibbOUjIpkS5Ggb42mEbLjnXWsV3lz","release":"1.3.5"},{"id":"jxlclip","file":"rapier-jxlclip-d42595b47f322f18.txt","bytes":535608,"sri":"YMjfoWQNJThTSHEc21jQ2uh7zhWDrKKqnh5j38vIqwlE0VW6IM5OBDJAKrjC3yLP","release":"1.3.5"},{"id":"jxlglitch","file":"rapier-jxlglitch-b90ab841297e15ec.txt","bytes":314373,"sri":"mDrWKNFThdhOTZKg0iSb7JvijGR3M+ttLM41hh/MlxS+xAyf4OQ1qsS4Y37EhvBF","release":"1.3.5"},{"id":"jxlbig","file":"rapier-jxlbig-2652bce39f43e652.txt","bytes":1246390,"sri":"vxH8pcK2BWdDY4smUZqTP19b/AyG2hcgIegiPKXwsqx/CcyjCCMM/zhusLPzFKft","release":"1.3.5"},{"id":"mathview","file":"rapier-mathview-ecf4a9ba3936e745.txt","bytes":5385,"sri":"CRWpx4Kg8rJWTGHwR+AF7LhCgJQG1HvkSnROESd89gArty+ykAPW8J12IiZs9J2G","release":"1.3.5"},{"id":"keystrips","file":"rapier-keystrips-c488c4eb2c39c5b1.txt","bytes":3492,"sri":"ok+F90XEsS/o3i+YaCKvckCAhmJjMzJ0rm8nnUgWinTsJacQjDo6N/MzWQramFK3","release":"1.3.5"},{"id":"speech","file":"rapier-speech-583837b247372e53.txt","bytes":2860,"sri":"ZrSGMS5aWVH7JxnYumacpALgypnQdddP1kP0ZnayUw5NIonAAH+zwo9pEA3DQSnY","release":"1.3.5"},{"id":"find","file":"rapier-find-ccb4c08f258a2fcc.txt","bytes":11878,"sri":"F7zCfk2kksbCee5g5KCTFPmXxE0CjHU3FIF6oWd8Y+2m5Ud3G+0B+LaalJRyvN6q","release":"1.3.5"},{"id":"fonts","file":"rapier-fonts-2fb87aeebb00bf61.txt","bytes":73935,"sri":"b7Tv8mV6OWS/d2EwhWr3jLdta0F4siNWtjSweUrjUysxoPP2QNSzmUTnd4whcshZ","release":"1.3.5"},{"id":"notes","file":"rapier-notes-ef77dcb1d3667e2d.txt","bytes":524698,"sri":"x5y5YYRDRYT4rOTMwD/xNSQC1ahiMG6/IPhi2u0tTTMbzG7Y+TayR5+XXKHGXnZT","release":"1.3.5","needs":["archive","partshared"]},{"id":"agent","file":"rapier-agent-1c0d6ab32e7ba959.txt","bytes":194149,"sri":"kgPRrFGdMWYHWvn8FvGKd0qkHKX4fy7Py5Sg3MnFwU2vVPWiTEBPbBhw7nXO/1ed","release":"1.3.5","needs":["partshared","diff","review"]},{"id":"compare","file":"rapier-compare-120210ea552b8e41.txt","bytes":18545,"sri":"Qcr922yBQrXO1KGpAnJiqZZbdbgrUCU9EJ75X/sHnb/zkcM3R5H1qF7hVN8k09Gg","release":"1.3.5","needs":["diff"]},{"id":"share","file":"rapier-share-dd1f63ee0f9e3314.txt","bytes":43290,"sri":"Ipw1gxtEaVY3xBik0hRxBfhQbx9aSkH1lv+Ao2+kO9RLlRuHlikf3gYyS6f/Etvt","release":"1.3.5","needs":["partshared"]},{"id":"sourceview","file":"rapier-sourceview-4203f05bdd212101.txt","bytes":9083,"sri":"mZ82v1ntg1nHjP0eXre6ExgwUEalA5ydo/9815XTt64SMFmzz1WS80W3d+xSagTV","release":"1.3.5"},{"id":"embed","file":"rapier-embed-1a93626bf48555db.txt","bytes":18370,"sri":"hzM80rjLmM819EEZ+kpBVggcpbtlwplUQS7d3v2SMmPE55jGwzs/nSMVlTm5VdFE","release":"1.3.5"},{"id":"navigator","file":"rapier-navigator-beff36c0f3d2a6f5.txt","bytes":15436,"sri":"pHTITYztGe4J8rl4/OZszfVENBgmfmH2eB1nuayPNQGKEkd5ReZvrw70PeI+JKG+","release":"1.3.5"},{"id":"signature","file":"rapier-signature-7b9a9b8a68178195.txt","bytes":56068,"sri":"6FBBDfcsBxtCI9+8QR4ocnyd4pKQWonDDjJvXTDWKLRpMARYCcOUc4sCK6erNm1A","release":"1.3.5","needs":["partshared"]}];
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
