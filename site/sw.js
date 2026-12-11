
const CACHE_SCOPE = self.registration.scope || new URL('./', self.location).href;
const SHELL_CACHE_PREFIX = `rapier-shell:${CACHE_SCOPE}:`;
const SHELL_URLS = [
  './rapier.html',
  './manifest.json',
  './icon-192.png',
  './icon-512.png',
];
const SHELL_RELEASE_SHA256 = '7d3f1e004664284cafb73dec341277dcdc70861d324009011264b877d4d5c9db';
const SHELL_PAGE_SHA256 = 'a81b20510d4b26655ab82ace7f6176ec7b4dbe8cd73dd0388ab69056279cc941';
const SHELL_BOOT_ID = '87257fb7367c483fb1bc0235942bd403e3efd787be4b121f9b652087104302b7';
const SHELL_DOOR_SHA256 = {"/":"ab67f3201cfe2465823d3166e5bb8422135f47ac349e5232dc49706bd6259d3d","/privacy":"060ec59f50a496183cda36cb70eacd769219f21d69da840ab170d15392742b90","/commercial":"410f4e38a68e81371184921427fbfdc1f10828350b8f67a85e3a5a1f1e5073e7","/notes":"7c316234da54558e886b2e56cfbde487a3fd8e6ed160a279cd0fef2f23ab3d91","/draw":"72f90a54c045535bb9d0280b258654aa1932fed614eb03e6bece9eff2d10acf1","/watercolor":"b88d7701dbae314c01d765827a187a58b58842f624cad112c84c31edca261ad9","/signature":"629eccd64a3b9f0894c2585b1b7cbcafc56c8806d6dfc68b3da6413a478a3118","/paint":"3ac7433fd50807d0895cdcc60e513740bb4add1edf0a6612394af06ce8be376c","/jxl":"200efab99e2d9d9392a776e4aad605b5dfc177580ddf2b8e3c11463624e4ad33","/diff":"b0a00d2a655ac824cdb3665c3035faa19d762f162846c4d6c2a07503ddb71014","/convert":"1e8cf5f602ba97dc0c42f6ceaff9846d6b01ea3eb2c4bfafd9d8c26a5c7a5394","/math":"cae4f678bb9779bb569557833c81a46765c0d9178f17be30b5c84dc6a98fed0a","/markdown-to-pdf":"2f6d54d13306b018fe8b8ce8b5cde1a4423e2395e98ce57f08a68e648f8ba0a3","/markdown-to-word":"c59c9c2ea0a706382ce65cfce0a4bbca6d3a17f37a9fd98cec575bc63a5bb2cc","/word-to-markdown":"b42b7db46ca65f3d62a4a8a8eb177cbe585f1067472abdaf5fe04c8989c4e4b4","/pdf-to-markdown":"9bdbe0c5222878e7ff8756e328c7f564908f5e9a832a9e8526b30c0407548185","/diagrams":"1b3dfec4c7483d76e6d3ea5b0c090a45eaf68a76dfb478b7d66d996b8d7ab3dd"};
const SHELL_SITE_PAGES = ["/gallery","/svg"];
const SITE_PAGE_CACHE = `rapier-pages:${CACHE_SCOPE}:v1`;
const SHELL_PARTS = [{"id":"acorn","file":"rapier-acorn-b0a23b7c0f0f677d.txt","bytes":30336,"sri":"Uzm+EJJHjnRWW9OQItE7lbY8cBFAm0IPTPli1V5frsO2+8lEqTS6v0jcvR/18tZr","release":"1.3.1"},{"id":"structure","file":"rapier-structure-572acd244c3073f9.txt","bytes":18684,"sri":"7rkpcmhZwc8kuHfWzwCs4UwPSJZh3gRoiH17uHWo4n5eyTgoNu3S5N4D/iHO1fjq","release":"1.3.1"},{"id":"sheets","file":"rapier-sheets-edb3c2cb9c945c7b.txt","bytes":22383,"sri":"91KH7/cqV9qY8CwbXabmBG6Zjr/Iie4pFU5oCfz8OUL1ZIh4VP9hX09n/m9Wn9SR","release":"1.3.1"},{"id":"document","file":"rapier-document-b405787ba7ce5912.txt","bytes":905583,"sri":"zPl856uQEizN3FyNaEAgkP+vZZd2z93QKizW7Xl3lHnwwnFQnDtRN6JVBMSzY3df","release":"1.3.1"},{"id":"tables","file":"rapier-tables-b9e86889ccfd8108.txt","bytes":17840,"sri":"7RVzG+zcWv9q0DY6xUeTIqOJ+tHUdtN0y+LX2SYwpjOraS3gF/vvvrn8hXoMGDbN","release":"1.3.1"},{"id":"paste","file":"rapier-paste-95e046c90523a99e.txt","bytes":17314,"sri":"nbsUjIuDrPJS+YmpRLuOjYsIKxGXAxlmYHJwaL2qmle8BPrYl8SgUZBL2dE+4TDB","release":"1.3.1","needs":["tables"]},{"id":"imagetools","file":"rapier-imagetools-0b0610ee744f79cd.txt","bytes":11617,"sri":"0lAUaVtbxn6Fy5nyyqk3pyrJRNfuB07W6Iu7kFJcjJatx/wa0dXdWGf/XWPclHZh","release":"1.3.1"},{"id":"zoom","file":"rapier-zoom-51e21777cdc160ea.txt","bytes":4903,"sri":"kbtGKAS90oEDHsDeXlWXAJSh0tuZkirQkfxrhHylcSBzKCFIyZHj/wICTEDxslcT","release":"1.3.1"},{"id":"partshared","file":"rapier-partshared-9d9e06833527452d.txt","bytes":40894,"sri":"frq68blYQ4E3WEukzvhqw3uOgoCZzmDSn6zmXmZDazbGLlSYtcnC/ij8k18Nd/Iy","release":"1.3.1"},{"id":"presets","file":"rapier-presets-0d2a444d25956e8a.txt","bytes":253307,"sri":"Hvbeqb6rn8ERKnW/M1MwZYtHSFlOwV/PPCTGTdeQ0nWdDdzGGk5V8qGwnhNKmqLJ","release":"1.3.1","needs":["partshared"]},{"id":"pen","file":"rapier-pen-c7ddc0df6cfa8851.txt","bytes":11512,"sri":"wivLwVL3MhJO5fb+6ZkooRIt65Q4Mwj1FDr3pw2DXMSn5QELGDRetP1SKHRVwl+V","release":"1.3.1","needs":["tables"]},{"id":"drawing","file":"rapier-drawing-89cc6bdb6e564890.txt","bytes":813034,"sri":"jAXbfhviCPX1e8u76WoRWVym0izaROAv1NCornr2gmmE2i3VORlSY8vJ0imH2Amm","release":"1.3.1","needs":["partshared","sheets"]},{"id":"archive","file":"rapier-archive-fa6ab08ce919fae5.txt","bytes":10802,"sri":"4sXcreDc8uy8dqLsljmZgEt45da1WRDNaZBKU5m9u3hy8W9++KAg6NOQ8rBoaCW8","release":"1.3.1"},{"id":"largephoto","file":"rapier-largephoto-9f67f4ed174da702.txt","bytes":6663,"sri":"ZPz2ErKPGjrHEH7QCZ09yeGpwvAk9MQRBjmDo22rKRXEO6jp4ercNqn+NCq6246o","release":"1.3.1"},{"id":"jxl","file":"rapier-jxl-f4aaee8597e961ed.txt","bytes":56033,"sri":"bdW6FXoI7VL/rYXXQ9TJwlPdCgZsn603bPr6vplEtBwCADiaMYN7NoYZjmcPTU9i","release":"1.3.1","needs":["archive","partshared","largephoto"]},{"id":"convert","file":"rapier-convert-b0372e48c0a2f5b3.txt","bytes":10535,"sri":"W5d6geWXxoEOCBzRIolU39kLqqcRZsCksS8Vd0sgaOPLvm2mUdBcQtRLaZrh8eh8","release":"1.3.1","needs":["tables"]},{"id":"diff","file":"rapier-diff-d511f45ef5f4ead7.txt","bytes":20549,"sri":"vddOAv8iaTru1eM2KIjCsvg8AkvgLyZhGFeWy/wMlhO+Sg0ahsqR9Wo+SVrtIqPt","release":"1.3.1"},{"id":"review","file":"rapier-review-2cc617fca273c8ae.txt","bytes":27598,"sri":"L3SiVqCWW00wemi88qr9FO3pEJPOVUUfTZ6mrOhMytFWwICApB590CFR0PN6J8CC","release":"1.3.1","needs":["diff"]},{"id":"word","file":"rapier-word-a1e4efc622ebef08.txt","bytes":91021,"sri":"R2B6RhDmYwZU3ZrBjzG2w+btOEn6qNEWd7Ijc/wfEWsGC8OcGUa3tehCUD7OazLo","release":"1.3.1","needs":["archive","diff","tables","review"]},{"id":"pdf","file":"rapier-pdf-7ee90ff40137c9a8.txt","bytes":10002,"sri":"+32+bNJ5fTNh/D+Uq0aKaX0w88rHvx7zw0Wr0NsW3DVDG4X0j2vgGXTlem9dIt9n","release":"1.3.1","needs":["tables"]},{"id":"ocr","file":"rapier-ocr-aedccca39731d592.txt","bytes":11371,"sri":"7Ne5jXN1P6/kxstOetUf+mhsJl8b54av6tdz4pJiyFmUuV1l6NcEdIGXBQQV1cgQ","release":"1.3.1"},{"id":"trace","file":"rapier-trace-35878dccfdcddfc6.txt","bytes":16587,"sri":"sMcacy4WCokTBNStijpIT50olNWwcPcOsbozfCBDT+k+hlt0m1z/kdDc1u2aiOEE","release":"1.3.1"},{"id":"diagrams","file":"rapier-diagrams-a462ad7fabcd700c.txt","bytes":6695,"sri":"TxPSZvFSJ4g8ePHLv9KZuCNJLmxzVLGZcE40JqXO55W7FlOX+BLzZz2THKlSIrpW","release":"1.3.1"},{"id":"diagramtheme","file":"rapier-diagramtheme-27f5890e53f2629b.txt","bytes":7555,"sri":"7TBHJwV9YEX1QhY6v1uKKuO8AaPMS9WOaCtgQ/fa/y84fvYau7c3spwHTc5w6LPF","release":"1.3.1"},{"id":"jxlcomplete","file":"rapier-jxlcomplete-e072e88547017820.txt","bytes":821213,"sri":"gylmlOuV+X9+sennBZqaxUdgqNeuTfj7FTTtPQcVDr7flnAOudAxTN8Unc9PDMvr","release":"1.3.1"},{"id":"mediabunny","file":"rapier-mediabunny-9657c4bb7f9c1714.txt","bytes":174173,"sri":"GmFO1uJryxeEihK4Ra1kaQhiwyMRgXlqx5zD43BaDmPTO+l+Fhgr4DZdtHJVmrxj","release":"1.3.1"},{"id":"jxlmax","file":"rapier-jxlmax-adc8397db54a465d.txt","bytes":660203,"sri":"RZxXRiLk+4+siS3w3dtdPKNSmxKktPg5+Jgip4M4KdsiqYM4HnLSw1Tl8teU/+KO","release":"1.3.1"},{"id":"jxlscene","file":"rapier-jxlscene-8f4085161b44653e.txt","bytes":6107,"sri":"AYFPPvYDbGC8r00M8FvAt0JlhTvE6NjzJ/0rkdKyu3LWQFToo5DQt7hBzL1TJDn7","release":"1.3.1"},{"id":"jxlexample","file":"rapier-jxlexample-b5e3946b90186773.txt","bytes":2662278,"sri":"awc8pegbiH/ryuaJQCESKwoKWMkWWXE+FfDibbOUjIpkS5Ggb42mEbLjnXWsV3lz","release":"1.3.1"},{"id":"jxlclip","file":"rapier-jxlclip-d42595b47f322f18.txt","bytes":535608,"sri":"YMjfoWQNJThTSHEc21jQ2uh7zhWDrKKqnh5j38vIqwlE0VW6IM5OBDJAKrjC3yLP","release":"1.3.1"},{"id":"jxlglitch","file":"rapier-jxlglitch-164b0b678aede263.txt","bytes":314093,"sri":"Rwe3a8vbD1FiZhr0sIpj0VNBqArz0R0/Bac/tFy+PVC7iban3NqWs140BGZLdGR3","release":"1.3.1"},{"id":"jxlbig","file":"rapier-jxlbig-2652bce39f43e652.txt","bytes":1246390,"sri":"vxH8pcK2BWdDY4smUZqTP19b/AyG2hcgIegiPKXwsqx/CcyjCCMM/zhusLPzFKft","release":"1.3.1"},{"id":"mathview","file":"rapier-mathview-38f0db51ba0853c7.txt","bytes":5385,"sri":"f7KDoiljy7Q8TyHhT60MzYfFfvUVpJVZv75wdippoR+Ws4pj3M2Qc0oS0kgkff5m","release":"1.3.1"},{"id":"keystrips","file":"rapier-keystrips-44b7454071ac5b2c.txt","bytes":3485,"sri":"6+hSREexc4i7iKHQNNALklH21j2a8gCQBVlBogcUnIqXgTFwvFLdey9n9Zj75oXt","release":"1.3.1"},{"id":"speech","file":"rapier-speech-08f3f91b180731a4.txt","bytes":2874,"sri":"1BtEjK6wWULJM2Ej6iPTtPGw+sSK2hlUlfrZyjCpX3mBKlYuNb83PeLP+d141vfr","release":"1.3.1"},{"id":"find","file":"rapier-find-91cbeebf06c4f3a1.txt","bytes":11899,"sri":"FaVwTLMrEnMIRqffjx6otL21cZW7bkSeAD1wmHFXMiB7sEtJBkt4eAlvMQm6QkxN","release":"1.3.1"},{"id":"fonts","file":"rapier-fonts-9bd0c31f5f2ffade.txt","bytes":73788,"sri":"RgnLCLPIYE56vbHH7lZYQsIE+BQMpSa8N/2VvG75nJdnuOJjmE9jL+LE54jOoeW/","release":"1.3.1"},{"id":"notes","file":"rapier-notes-83cb9ff40b219aed.txt","bytes":524628,"sri":"ew5u0+f0kD5o3cVcFGo5x3UcOeRjwpRrDKH8rqciX+68iIIeLTsb27Zn+ieirtlk","release":"1.3.1","needs":["archive","partshared"]},{"id":"agent","file":"rapier-agent-5d49eda07078a46f.txt","bytes":193358,"sri":"PeIhsuyvUtY+LyYwYhe5/NGCq+rNGW09z6gC2/cMSwU5qCFUzNyxVZdq065RNv0D","release":"1.3.1","needs":["partshared","diff","review"]},{"id":"compare","file":"rapier-compare-042fb10bb09098d6.txt","bytes":18517,"sri":"8D55uxkx4pcxNRu02zQKUBPO1bYT9cjcLkgy7ZHcxx2zrxdRHzMboM8/rzmm50cC","release":"1.3.1","needs":["diff"]},{"id":"share","file":"rapier-share-bc3c570f25a9730a.txt","bytes":43241,"sri":"XrgFOuW1wszfgq6G78UYacXfd56TtqX/6Cm/vPALGlgwu7pDat24IoQwlBF0tgqh","release":"1.3.1","needs":["partshared"]},{"id":"sourceview","file":"rapier-sourceview-de11194476cc0ffd.txt","bytes":9083,"sri":"tvi0HkQEM569TAP/uK5fJGcSolkxzNNYG0C1+bAs49hYkkcaPuKU+WwBWIsfKLO3","release":"1.3.1"},{"id":"embed","file":"rapier-embed-5ee8d991d716f791.txt","bytes":18440,"sri":"vvyFFMMu8R6lbe56qxdJvX5VQoF0HXt2q0ne7ADaLeZoW14PDlAIiDCs+eK2OecQ","release":"1.3.1"},{"id":"navigator","file":"rapier-navigator-bba6981e9322b65b.txt","bytes":15485,"sri":"kHVuvqfws+PJfaMbq2yH3C7uw6jCD7Fov9MXR6wEcNjXrrCH1YCRlwptwbPAb0Lm","release":"1.3.1"},{"id":"signature","file":"rapier-signature-8129911ef017fa2f.txt","bytes":56082,"sri":"qfgC6eEIQZtC+ZhwbFyr6R8A+cfyDSgErhDCur2hvFc3bTG67R/LBQRzIRBz7azo","release":"1.3.1","needs":["partshared"]}];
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
