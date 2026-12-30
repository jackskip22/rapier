
const CACHE_SCOPE = self.registration.scope || new URL('./', self.location).href;
const SHELL_CACHE_PREFIX = `rapier-shell:${CACHE_SCOPE}:`;
const SHELL_URLS = [
  './rapier.html',
  './manifest.json',
  './icon-192.png',
  './icon-512.png',
];
const SHELL_RELEASE_SHA256 = '31b2cfab4e41ec892d906739c4c562c159658f098e30ef2f98cb21fb0c1ae4d9';
const SHELL_PAGE_SHA256 = 'b52438965ffac5b7eaa591a71f36fea3f9d6d09499912770bc121eba6da2c3d4';
const SHELL_BOOT_ID = 'e0f51a5c02eff7a91f9c57f0000eb7b589733770d2bb6d26fb829e8016bcc63d';
const SHELL_DOOR_SHA256 = {"/":"e806edc4cee59e1304665c3cc65369f558133a71f9cc3945a0ec70d615940f2b","/privacy":"8edab73a0188eab786bcf03c26133a9010c35112da93e5d522c74e299d8137ad","/commercial":"a491028bdcc9661c86091d147898231d0a3f427414bb2f46ede33f5817c490b2","/notes":"724a8766f4a7a68299045b058cf9f1ba7cf25b02eb4eefb02765f7daad918f88","/draw":"1a387dec96ea8879930d1e38f3832c961fb38d7c6aaffae04397ffa27209f639","/watercolor":"c525c4061d5fffcdeb5b5079a95613223f6b42d886a70fe9f5e007885e8df004","/signature":"1c9a0402fa6fe2ff3a75649d6031bd5e469da3c606b3b1cfb9a874f11d35a9ba","/paint":"f89244a93ad45a0243e432f17bb6139248328019b444321d2a47f319bc5afee2","/jxl":"2673aa4fefa45b0491c68d5ea1374daba4da35771f945b651f2213a8d10e219d","/diff":"781c2caeb72b54eb73528d78b8f2c6403a9ec16a99b4a1e521f30ff92cb1868e","/convert":"a3345ec48005a4c904551c3a7b7680d6813ae2f004d6c063df469034d00391a1","/math":"62bf0286d65de197159a4ab641a224dccd03ae2ccc1752099c83a8951a6b5f55","/markdown-to-pdf":"a70f287c9cbde83fb33fd8856a6f2dac87387259af1b2cecfbcd9c7f808b5f27","/markdown-to-word":"659310572641dc1ae5448054b60b853b651baeaf50c8b7c50325ff5fe2ddd816","/word-to-markdown":"476faf21fd190917c308ed153b08806cbc5ab4996ec15caca60a78dc8c0c0143","/pdf-to-markdown":"15875576bd48458b8cfc8a7d924ab777382c5231ce726733b6f063b6d775c628","/diagrams":"013f0c3da2c5c608b2db43023f90238b6f2aa5bc4e36b5c65ddb59e9bde502ca"};
const SHELL_SITE_PAGES = ["/gallery","/svg","/gothic-web","/rapier-sans"];
const SITE_PAGE_CACHE = `rapier-pages:${CACHE_SCOPE}:v1`;
const SHELL_PARTS = [{"id":"acorn","file":"rapier-acorn-b0a23b7c0f0f677d.txt","bytes":30336,"sri":"Uzm+EJJHjnRWW9OQItE7lbY8cBFAm0IPTPli1V5frsO2+8lEqTS6v0jcvR/18tZr","release":"1.3.24"},{"id":"structure","file":"rapier-structure-0099c58063374a68.txt","bytes":18649,"sri":"7vGOLs6/MisCIgiezFKdG+YiXXRrREDUNU7PMpdQmIDIPzP8WPqS+a0wrIxXa8e9","release":"1.3.24"},{"id":"sheets","file":"rapier-sheets-0028acb778952032.txt","bytes":20689,"sri":"UgAbwr0NDlB6tPGrzyx+FaLzMhvUZy9plbDJmJw5t9lmMx4jE/YnWUHEMhjn9wH7","release":"1.3.24","needs":["partshared"]},{"id":"document","file":"rapier-document-d72eeff3c9f2ae97.txt","bytes":910073,"sri":"erecIOaqfqPZZ6BQYLpp1zY/OjhBUU5Q6GKxyOw4PuOQoSXJd4nh2Cs6fUW96cE6","release":"1.3.24"},{"id":"tables","file":"rapier-tables-06eaad9356dad75a.txt","bytes":20213,"sri":"B1Wl94HucJb2D1MIyqETJXfjq6+0Oz9wsUMWX2bkW9MmvbDTG7PLYmTpUnPxapym","release":"1.3.24"},{"id":"paste","file":"rapier-paste-6c74500d0e97def2.txt","bytes":18686,"sri":"Y/Qj0nww5P/AEi/umO+yWaIWfloj6bYSwBjOOZf9yRFsN1hN2aH0yAj2+84JZ5Xa","release":"1.3.24","needs":["tables"]},{"id":"imagetools","file":"rapier-imagetools-1e6c7b3c52694261.txt","bytes":12562,"sri":"npVwX9vUKfjDglfLb8DBituHmRAGB/CI9pBC9YWLSLWITz2FIfetUKwzKV3zb23L","release":"1.3.24","needs":["partshared"]},{"id":"zoom","file":"rapier-zoom-e9ffd935ea36aa7b.txt","bytes":4847,"sri":"teIuQAgTzj5Y6fkbwrqJjeIUdAForArzeMdiVdi2zB9034hKQHA6Jm5d2l8nOJXG","release":"1.3.24"},{"id":"partshared","file":"rapier-partshared-08ecae34b131db2b.txt","bytes":88001,"sri":"VZu+vBtAF6WQDjREiDKiZ4UOwe+K+ETSUN9usZuQWjQF9cYsVWYr6+Xevuh8fV32","release":"1.3.24"},{"id":"presets","file":"rapier-presets-50eafff5c60e086a.txt","bytes":253052,"sri":"n4B49coPBbH9o4dF3o9hEv5p+BekPRB5UefWIXzQuS0WIv5ZS1coqIWFvnKUGcRP","release":"1.3.24","needs":["partshared"]},{"id":"pen","file":"rapier-pen-11d92baaecd8b683.txt","bytes":11729,"sri":"zP9zu8VFsQoBA9ZXD7N28r129yc7IIWvJbTRDNuOwamBY38axhvRg15gxR3TD3sz","release":"1.3.24","needs":["tables"]},{"id":"drawing","file":"rapier-drawing-eff39748e332940c.txt","bytes":496653,"sri":"Lltm5k7vATPIaDKKr1YqsKFe2vm8ealqTySGoehueSWbneHkM/4+hCAUW7tl04xU","release":"1.3.24","needs":["partshared"]},{"id":"archive","file":"rapier-archive-8acf57d85b1caaa9.txt","bytes":22898,"sri":"Jif+OcxTWEr/asIyJwINV80jePHWiPF7b6KGkI+r7rhDxsL/anlK/KypoPuySU2t","release":"1.3.24"},{"id":"largephoto","file":"rapier-largephoto-68a1f4b87be985f7.txt","bytes":20865,"sri":"LfhMZxOqgyu9UZFCeMdjAmBlMzcWY+GR/Tk+R6F+aQgHyh8P0ppu1wFmny97izwV","release":"1.3.24","needs":["archive"]},{"id":"jxl","file":"rapier-jxl-42e4cc6878260577.txt","bytes":67626,"sri":"7/+RHCYlxse6vY3wEYV44pl3pqm4QAiMox0Ke8OwfzDr+QEyqzxogcJrwc4Fov64","release":"1.3.24","needs":["archive","partshared","largephoto"]},{"id":"convert","file":"rapier-convert-61ae640cc2341e13.txt","bytes":13048,"sri":"7xVekineDVMaou7aXiU/mZWWm/jfcZWKljt2CzPJ12t2KM1YJxYj1u66HuIFV/yd","release":"1.3.24","needs":["tables"]},{"id":"diff","file":"rapier-diff-2c0c5aab3635b91a.txt","bytes":20248,"sri":"E8kR1ycjvOQBKzaCxYfUpEmZhuBNq23iLKg9LJmRwFxVGlA20LkXztM0mx1Upu3X","release":"1.3.24"},{"id":"review","file":"rapier-review-ffc038ea439b13e9.txt","bytes":29789,"sri":"Uvg6BHdqr1OskYAMyByDi3tW0HmuCLKH8tXdothDQYMxK7LcAatAl64j43/rcClU","release":"1.3.24","needs":["diff"]},{"id":"print","file":"rapier-print-42121cfb595cdb7b.txt","bytes":24868,"sri":"2ekICl/DalR5+23K1914TeFvsfMFECIQJF2FE+QvMdXtUTcQYQNbJVRynpZnXtH5","release":"1.3.24","needs":["partshared"]},{"id":"word","file":"rapier-word-03387f74e12baa42.txt","bytes":124572,"sri":"AwkgtmED3nSWdNslODmnyDgia/c4khivCaXeuS71PCVx9bs/11Pm2fprqzLacgBJ","release":"1.3.24","needs":["archive","diff","tables","review","print","partshared"]},{"id":"pagelayout","file":"rapier-pagelayout-105b8fc9bc2ad39e.txt","bytes":12729,"sri":"qA9F4psHerOH0BFtirUAEuRw38SH0s8vJ08yEjjvBMagTcrTtba3Q9L4J/Or6bFQ","release":"1.3.24"},{"id":"words","file":"rapier-words-88904ed863592f20.txt","bytes":17133,"sri":"79VU5K1ofvQJigZvFHwn21UEqvKy92v46yIn9BCRrB+IkEUOLDalHVCAH/Qyb4rt","release":"1.3.24","needs":["pagelayout"]},{"id":"pdf","file":"rapier-pdf-890f63d7e3f2950e.txt","bytes":12822,"sri":"ZxIPydKIBeKU8q9PDYEWejrLoC5So/toiVD7V5Y8K0azevenSv/QOW3AwtfCmHGk","release":"1.3.24","needs":["tables","partshared","pagelayout"]},{"id":"ocr","file":"rapier-ocr-fa5e259be7da2f51.txt","bytes":41009,"sri":"/jU8I0spViGMcs7lo5HYeQ+rnLRWsfMsMnS7xGbhqk5gQJ/M9aFvUyFrTHWoBnSE","release":"1.3.24"},{"id":"trace","file":"rapier-trace-cdca01b279529c7f.txt","bytes":45516,"sri":"xFW1YmfCp/nvn/6lP+kJgjlRkiWvIYZ4zhC84P1K2VgySVYPyFTuPxZv6vdRuhYH","release":"1.3.24","needs":["archive"]},{"id":"diagrams","file":"rapier-diagrams-d5a4f4a954eac1d8.txt","bytes":6786,"sri":"zsI0NMqWThHDfw35lYJZXQBY2Zh2ItmT42kB8U6hlHeTnVw4zEusRXkmi0tLs+oy","release":"1.3.24"},{"id":"diagramtheme","file":"rapier-diagramtheme-27f5890e53f2629b.txt","bytes":7555,"sri":"7TBHJwV9YEX1QhY6v1uKKuO8AaPMS9WOaCtgQ/fa/y84fvYau7c3spwHTc5w6LPF","release":"1.3.24"},{"id":"jxlcomplete","file":"rapier-jxlcomplete-5df44435794130bb.txt","bytes":995170,"sri":"8Zos2PI+fO0J9AsPj4vtJMiHTxCQzogLZvrWuQ9bIlww4d9HWw3O3xQE8vtsSZbl","release":"1.3.24"},{"id":"mediabunny","file":"rapier-mediabunny-7202631a369e337d.txt","bytes":174327,"sri":"Q42GF55kz5x9i7BPrjbvXkGVZP37jFS+G8RTKNB+/1ari+QEcUVEHXkmjDQBbjFJ","release":"1.3.24"},{"id":"jxlmax","file":"rapier-jxlmax-0e2bd7181f1440c3.txt","bytes":864148,"sri":"QOjXoT8ibhaHZxqhAn4z1fXhD3C1h0xGGW92QEJyAbIRCluOqEnktFSdUnVeTWMv","release":"1.3.24"},{"id":"jxlscene","file":"rapier-jxlscene-8716872e09c5b6c3.txt","bytes":7283,"sri":"vvAYuFSHvoGhSUm3bt02lkSw45dcIBgqV1kaRxbB2oQ4IPI1V4xHC2z638x5iHs3","release":"1.3.24"},{"id":"jxlexample","file":"rapier-jxlexample-b5e3946b90186773.txt","bytes":2662278,"sri":"awc8pegbiH/ryuaJQCESKwoKWMkWWXE+FfDibbOUjIpkS5Ggb42mEbLjnXWsV3lz","release":"1.3.24"},{"id":"jxlclip","file":"rapier-jxlclip-d42595b47f322f18.txt","bytes":535608,"sri":"YMjfoWQNJThTSHEc21jQ2uh7zhWDrKKqnh5j38vIqwlE0VW6IM5OBDJAKrjC3yLP","release":"1.3.24"},{"id":"jxlglitch","file":"rapier-jxlglitch-4b66b744781aeb27.txt","bytes":314415,"sri":"1qHg6YdOYgJD/jVHZTAGjqMSXoU0+vIlPKaEvSU4a8WBd7321bZI3QKkh3m95jeX","release":"1.3.24"},{"id":"jxlbig","file":"rapier-jxlbig-ce5e6a2c99daa0f0.txt","bytes":836633,"sri":"WM0PwhU20LQkkIOxqrtdQXzftbNBi7U7HXiUzemJByQiT8Fb5lqc8zf/v2c7hkyp","release":"1.3.24"},{"id":"canvas","file":"rapier-canvas-a920ea16f161d57b.txt","bytes":388538,"sri":"tyeFUphpDHiYBFngNwpUILsEpURRSR6iS7aGLqpb6Lp+z1H4ij1ySZ25jmNvx+YP","release":"1.3.24"},{"id":"watercolorpage","file":"rapier-watercolorpage-e5f0ca6813916b42.txt","bytes":2397,"sri":"nBrqby+U+NttA0Ia7I1+XH2/zB8JzG/TR69QtY4txMKTNnTbOuiaRB+o7mzpa/S4","release":"1.3.24"},{"id":"mathview","file":"rapier-mathview-3f502492d900aa2a.txt","bytes":5567,"sri":"52cXdbg7vCFoTMBxs1ovi2m3J988KApB3EdI3AZy+EP/0GwH1OzFXD1M9Mln2cR/","release":"1.3.24"},{"id":"keystrips","file":"rapier-keystrips-56d12bfa21e63702.txt","bytes":3485,"sri":"0X+SiCFVVTQdIT4JzhOcJjL/vCewSyViCtJ5jvVLkcKQkt5BI3ehtnSir+1PDSUd","release":"1.3.24"},{"id":"speech","file":"rapier-speech-073ff8c536df7f0b.txt","bytes":2790,"sri":"jBn8OTm+6hmEacDn7q54nEPQPlf4C/gFcUXeMxhTV2X/CcymkeOe9UNkDO3CfmHF","release":"1.3.24"},{"id":"find","file":"rapier-find-fd92878be9622d32.txt","bytes":11892,"sri":"5KyFi7QLmQmpH8xuWbRhAuAyM9h1/qskwiRqSPACCgr+DN9gBEztH2hFA9PPAjhh","release":"1.3.24"},{"id":"fonts","file":"rapier-fonts-587ce735a397beb2.txt","bytes":73837,"sri":"3AJC+mRRY27FlhnMOE7/fIK/aPcy37GNmmuSY3nMs0CbRzbK9XBZ9D+/OsF2u72X","release":"1.3.24"},{"id":"listen","file":"rapier-listen-7dcc71ca17300ece.txt","bytes":4792,"sri":"QfeCQOdwGj5+9JNDhIGNcWEztAlSZ7tikZeXHPCi94nxSYncxkVWb63TP/FDbvIe","release":"1.3.24"},{"id":"notes","file":"rapier-notes-e66e8736ff4540e2.txt","bytes":622838,"sri":"NPOTWwFA0Br1gawwBEp/dDBpW0k7iwECidCDJxXLWxrkbjaESna3arf9finXUYkp","release":"1.3.24","needs":["archive","partshared","listen"]},{"id":"agent","file":"rapier-agent-1a49480af0332f23.txt","bytes":224823,"sri":"5Vc8Rpt5aOmv0oEEQWloF48ovNuFOFU4HqqvDgcGX3LPiWWH0L3JNspSdwkiC2MB","release":"1.3.24","needs":["partshared","diff","review"]},{"id":"compare","file":"rapier-compare-c04146efb3b75e4e.txt","bytes":18874,"sri":"YAQS115Zsg4tKLP84V6eI1FWTbU+DatyGiEpi6yD7P4Kipkn3Q2Ni+8ehrr8ycOg","release":"1.3.24","needs":["diff"]},{"id":"share","file":"rapier-share-3d06ad1e277fa6d8.txt","bytes":60668,"sri":"/OCuERnNfL6bajevloGsohv1ekvCvmWqetiNpva81kqsXG/GSIy3Ruf7osohkwRh","release":"1.3.24","needs":["partshared"]},{"id":"sourceview","file":"rapier-sourceview-24b5d22cbb4515e2.txt","bytes":8999,"sri":"Qjs+HA2woMmmhkGT84Foks/oCDHrLIcqBQNaH0PDIN5wSKPJEFjykHR1jLkGH9aZ","release":"1.3.24"},{"id":"embed","file":"rapier-embed-9387f21c35ae242f.txt","bytes":18384,"sri":"b5HFNN4Mg7Pfg4EiC8d8BiikU+UwU4bJXiUoMJ+XQUsl+1lIYyld5XYDKGwwE0X/","release":"1.3.24"},{"id":"navigator","file":"rapier-navigator-e93d9bfc644c6858.txt","bytes":15548,"sri":"32YVL8cUwIuGSeBvE+eV6HUPi5FPE9IDIZdGx/9+Ka3ydT3XIBLeR4ByVHKyMRrN","release":"1.3.24"},{"id":"signature","file":"rapier-signature-7d853c6a32ce1781.txt","bytes":127889,"sri":"ISWy+J+f6Q1B2KlA/1+ApFnBPqhqayCqZaxuRlIQE9nBIs5i8Cq1gqm1+QhuXu9z","release":"1.3.24","needs":["partshared","archive"]}];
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
const FONT_CACHE = `rapier-fonts:${CACHE_SCOPE}:v1`;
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

  if (/^\/(?:fonts\/(?:house|letters)|shell\/fonts\/carlito)\//.test(scopePath(url) || '')) {
    event.respondWith(caches.open(FONT_CACHE).then(async cache => {
      const copy = await cache.match(req);
      if (copy) return copy;
      const response = await fetch(req);
      if (response.ok) await cache.put(req, response.clone()).catch(() => {});
      return response;
    }));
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
      const bytes = await response.bytes();
      const sri = btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.digest('SHA-384', bytes))));
      if (bytes.byteLength !== pin.bytes || sri !== pin.sri) throw new Error('invalid part: ' + pin.file);
      const earlier = await Promise.all(keys.filter(key => key.startsWith(stem)).map(async key => [key, (await run('readonly', store => store.get(key)))?.release]));
      return {pin, bytes, earlier};
    }));
    const kept = fetched.filter(Boolean);
    const held = new Set(((await self.navigator?.locks?.query().catch(() => null))?.held || []).map(lock => lock.name));
    const order = (a, b) => a.localeCompare(b, undefined, {numeric: true});
    if (kept.length) await run('readwrite', store => {
      let last;
      for (const {pin, bytes, earlier} of kept) {
        const older = earlier.filter(([, release]) => release && order(release, pin.release) < 0).sort((a, b) => order(b[1], a[1]));
        for (const [key, release] of earlier) if (!release) store.delete(key);
        for (const [key, release] of older.slice(1)) if (!held.has('rapier-release:' + release)) store.delete(key);
        last = store.put({bytes, savedAt: Date.now(), format: PART_FORMAT, sri: pin.sri, size: pin.bytes, release: pin.release}, 'parts/' + pin.file);
      }
      return last;
    });
  } finally { db.close(); }
}

async function previousShell(names) {
  let unconfirmed = null;
  for (const name of names.toReversed()) {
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
  const url = URL.parse(String(value).trim());
  const href = url && /^(?:https?|mailto):$/.test(url.protocol) ? url.href : '';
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
