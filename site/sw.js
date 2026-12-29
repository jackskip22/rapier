
const CACHE_SCOPE = self.registration.scope || new URL('./', self.location).href;
const SHELL_CACHE_PREFIX = `rapier-shell:${CACHE_SCOPE}:`;
const SHELL_URLS = [
  './rapier.html',
  './manifest.json',
  './icon-192.png',
  './icon-512.png',
];
const SHELL_RELEASE_SHA256 = 'cf94d5f7e1a2f9c955c4dab8485de3e3a43b553933b29a524a439ce2b677f25e';
const SHELL_PAGE_SHA256 = '3a875799548a2d9e114b4e8979953e01fbff0a81545149769aef17398e4f000d';
const SHELL_BOOT_ID = '6bd14ae0c9694fa506dbc1caaff8202f30e34f12909230612857681e63e43b3e';
const SHELL_DOOR_SHA256 = {"/":"a249368f2b49d7b6282177bbf93623ea69171969f2d8aac85e326f7dc66b45ed","/privacy":"b4a329061fce0e0c8e007b52a51cbbe52e0b5a20154dabc1a38fb5d4c0f58b0b","/commercial":"815bc0f1a4011b324c0f213cab92379debc06aedf2ba9b2677829a6531fdc68a","/notes":"9e1b4589d70827be9c5084a2e948c6f4317cc700c64787137d2f509c222a78ac","/draw":"43e41a34ccd1f2abada925cbf492eedef80ab94becf0f125440479b5c372baa4","/watercolor":"a65a9b925f832bd808110da86a364ac030eb53a64b3de52be065eddb197c6ddc","/signature":"04048da1db0b186bbd6cbfe4baba5c19c9b250a914ab2446cf7c07249d8b595c","/paint":"09cfdfdac5db5c25266fab71b5040a25e7f0d580f539a557ab26785445564593","/jxl":"182d21a611e6635e48924c33f8ed3ad9bfbfaa809b9619d4b19fd67bd0ad0c66","/diff":"080c453740930826140f28201536cc73dabcc8d397b698823fea40e9fb4b38c6","/convert":"d0e9d429784a4f2b2f744c2e25b4c1f718efde5a6de5651c44e604b0d7df26ce","/math":"232dad012cf16339f491a8050c39863c0431c96ed94576cb9fd13a4413e19c21","/markdown-to-pdf":"7962a9ce9c7c65af76e5bcd245893b200f81acd4b9b8aa1ba4ced858fe1cf476","/markdown-to-word":"6c75eb4ed54b092c168200b14aee7aae4466492763a5e077b4112ad33c3c9258","/word-to-markdown":"68504a17b9ccf43a3b89a128811427673b55ca58e444c514fa5e3ee9e98706a5","/pdf-to-markdown":"677931194317d786d9e700b47746172ee040446db7d6929e0a212e3d85510537","/diagrams":"575c6a865f05d4b6bfc35235d678d004aa3bca57a221f2531f8a8afb63db6f88"};
const SHELL_SITE_PAGES = ["/gallery","/svg","/gothic-web","/rapier-sans"];
const SITE_PAGE_CACHE = `rapier-pages:${CACHE_SCOPE}:v1`;
const SHELL_PARTS = [{"id":"acorn","file":"rapier-acorn-b0a23b7c0f0f677d.txt","bytes":30336,"sri":"Uzm+EJJHjnRWW9OQItE7lbY8cBFAm0IPTPli1V5frsO2+8lEqTS6v0jcvR/18tZr","release":"1.3.23"},{"id":"structure","file":"rapier-structure-9f59e0fbe3bcfe3b.txt","bytes":18775,"sri":"FnbT0taCZFUQ2JCCl4ZI13x7cLWRFVDXcqGSALmqyKSq1/IZg27sTD/Q0mkCz9I1","release":"1.3.23"},{"id":"sheets","file":"rapier-sheets-5978d65330a0017f.txt","bytes":21438,"sri":"mxIN13Mqy8oKUmmYjs/HKSldsk9gdgbCWXZJd+q/sMD7XHtb2KK9WR7SeOSW+pEF","release":"1.3.23","needs":["partshared"]},{"id":"document","file":"rapier-document-d72eeff3c9f2ae97.txt","bytes":910073,"sri":"erecIOaqfqPZZ6BQYLpp1zY/OjhBUU5Q6GKxyOw4PuOQoSXJd4nh2Cs6fUW96cE6","release":"1.3.23"},{"id":"tables","file":"rapier-tables-06eaad9356dad75a.txt","bytes":20213,"sri":"B1Wl94HucJb2D1MIyqETJXfjq6+0Oz9wsUMWX2bkW9MmvbDTG7PLYmTpUnPxapym","release":"1.3.23"},{"id":"paste","file":"rapier-paste-6c74500d0e97def2.txt","bytes":18686,"sri":"Y/Qj0nww5P/AEi/umO+yWaIWfloj6bYSwBjOOZf9yRFsN1hN2aH0yAj2+84JZ5Xa","release":"1.3.23","needs":["tables"]},{"id":"imagetools","file":"rapier-imagetools-a9d4c20f415daac2.txt","bytes":12569,"sri":"q3m2T90Yad7G+qs7bqtXQBV67dWlLbbuysSH10j2D/9E2S9c3RDco4fjmREJI2ax","release":"1.3.23","needs":["partshared"]},{"id":"zoom","file":"rapier-zoom-e9ffd935ea36aa7b.txt","bytes":4847,"sri":"teIuQAgTzj5Y6fkbwrqJjeIUdAForArzeMdiVdi2zB9034hKQHA6Jm5d2l8nOJXG","release":"1.3.23"},{"id":"partshared","file":"rapier-partshared-08ecae34b131db2b.txt","bytes":88001,"sri":"VZu+vBtAF6WQDjREiDKiZ4UOwe+K+ETSUN9usZuQWjQF9cYsVWYr6+Xevuh8fV32","release":"1.3.23"},{"id":"presets","file":"rapier-presets-50eafff5c60e086a.txt","bytes":253052,"sri":"n4B49coPBbH9o4dF3o9hEv5p+BekPRB5UefWIXzQuS0WIv5ZS1coqIWFvnKUGcRP","release":"1.3.23","needs":["partshared"]},{"id":"pen","file":"rapier-pen-11d92baaecd8b683.txt","bytes":11729,"sri":"zP9zu8VFsQoBA9ZXD7N28r129yc7IIWvJbTRDNuOwamBY38axhvRg15gxR3TD3sz","release":"1.3.23","needs":["tables"]},{"id":"drawing","file":"rapier-drawing-b6011a9986eae65f.txt","bytes":490793,"sri":"NDB2U57yzL0GBoa2h4FVquwopLvzlmfXbZDQgfY9iGaRqeSuERq1K0POj4yPdGHq","release":"1.3.23","needs":["partshared"]},{"id":"archive","file":"rapier-archive-8acf57d85b1caaa9.txt","bytes":22898,"sri":"Jif+OcxTWEr/asIyJwINV80jePHWiPF7b6KGkI+r7rhDxsL/anlK/KypoPuySU2t","release":"1.3.23"},{"id":"largephoto","file":"rapier-largephoto-68a1f4b87be985f7.txt","bytes":20865,"sri":"LfhMZxOqgyu9UZFCeMdjAmBlMzcWY+GR/Tk+R6F+aQgHyh8P0ppu1wFmny97izwV","release":"1.3.23","needs":["archive"]},{"id":"jxl","file":"rapier-jxl-b295a02576526e5f.txt","bytes":67437,"sri":"YylPwFL2B92gVJG02mBGYEuyEMKQw8AlNVhikJyzhOEHUG6RkKwmgDDy2e21FsdW","release":"1.3.23","needs":["archive","partshared","largephoto"]},{"id":"convert","file":"rapier-convert-61ae640cc2341e13.txt","bytes":13048,"sri":"7xVekineDVMaou7aXiU/mZWWm/jfcZWKljt2CzPJ12t2KM1YJxYj1u66HuIFV/yd","release":"1.3.23","needs":["tables"]},{"id":"diff","file":"rapier-diff-2c0c5aab3635b91a.txt","bytes":20248,"sri":"E8kR1ycjvOQBKzaCxYfUpEmZhuBNq23iLKg9LJmRwFxVGlA20LkXztM0mx1Upu3X","release":"1.3.23"},{"id":"review","file":"rapier-review-f711845df30ee596.txt","bytes":29824,"sri":"FDeTzhgD9oVa4/D6vD7AqNkwp59+BNM4/i8UHepxImJ5hfvOBxaTfT3NfSd9DQ6M","release":"1.3.23","needs":["diff"]},{"id":"print","file":"rapier-print-42121cfb595cdb7b.txt","bytes":24868,"sri":"2ekICl/DalR5+23K1914TeFvsfMFECIQJF2FE+QvMdXtUTcQYQNbJVRynpZnXtH5","release":"1.3.23","needs":["partshared"]},{"id":"word","file":"rapier-word-03387f74e12baa42.txt","bytes":124572,"sri":"AwkgtmED3nSWdNslODmnyDgia/c4khivCaXeuS71PCVx9bs/11Pm2fprqzLacgBJ","release":"1.3.23","needs":["archive","diff","tables","review","print","partshared"]},{"id":"pagelayout","file":"rapier-pagelayout-105b8fc9bc2ad39e.txt","bytes":12729,"sri":"qA9F4psHerOH0BFtirUAEuRw38SH0s8vJ08yEjjvBMagTcrTtba3Q9L4J/Or6bFQ","release":"1.3.23"},{"id":"words","file":"rapier-words-88904ed863592f20.txt","bytes":17133,"sri":"79VU5K1ofvQJigZvFHwn21UEqvKy92v46yIn9BCRrB+IkEUOLDalHVCAH/Qyb4rt","release":"1.3.23","needs":["pagelayout"]},{"id":"pdf","file":"rapier-pdf-890f63d7e3f2950e.txt","bytes":12822,"sri":"ZxIPydKIBeKU8q9PDYEWejrLoC5So/toiVD7V5Y8K0azevenSv/QOW3AwtfCmHGk","release":"1.3.23","needs":["tables","partshared","pagelayout"]},{"id":"ocr","file":"rapier-ocr-70d74ea207b52642.txt","bytes":40988,"sri":"S4N4P40jz74H/8C1Y6E/ESJ0OnsD8KXP9F3DkyyBj5MhZ2rqMF1npFJqQCnvai78","release":"1.3.23"},{"id":"trace","file":"rapier-trace-cdca01b279529c7f.txt","bytes":45516,"sri":"xFW1YmfCp/nvn/6lP+kJgjlRkiWvIYZ4zhC84P1K2VgySVYPyFTuPxZv6vdRuhYH","release":"1.3.23","needs":["archive"]},{"id":"diagrams","file":"rapier-diagrams-d5a4f4a954eac1d8.txt","bytes":6786,"sri":"zsI0NMqWThHDfw35lYJZXQBY2Zh2ItmT42kB8U6hlHeTnVw4zEusRXkmi0tLs+oy","release":"1.3.23"},{"id":"diagramtheme","file":"rapier-diagramtheme-27f5890e53f2629b.txt","bytes":7555,"sri":"7TBHJwV9YEX1QhY6v1uKKuO8AaPMS9WOaCtgQ/fa/y84fvYau7c3spwHTc5w6LPF","release":"1.3.23"},{"id":"jxlcomplete","file":"rapier-jxlcomplete-5df44435794130bb.txt","bytes":995170,"sri":"8Zos2PI+fO0J9AsPj4vtJMiHTxCQzogLZvrWuQ9bIlww4d9HWw3O3xQE8vtsSZbl","release":"1.3.23"},{"id":"mediabunny","file":"rapier-mediabunny-7202631a369e337d.txt","bytes":174327,"sri":"Q42GF55kz5x9i7BPrjbvXkGVZP37jFS+G8RTKNB+/1ari+QEcUVEHXkmjDQBbjFJ","release":"1.3.23"},{"id":"jxlmax","file":"rapier-jxlmax-0e2bd7181f1440c3.txt","bytes":864148,"sri":"QOjXoT8ibhaHZxqhAn4z1fXhD3C1h0xGGW92QEJyAbIRCluOqEnktFSdUnVeTWMv","release":"1.3.23"},{"id":"jxlscene","file":"rapier-jxlscene-55b5140be1fe4e7e.txt","bytes":7283,"sri":"jcjJ4ZixFxtbcYoZ48Ce6hu1OIHBNg2ShYwe+icc9iNqU/7fEcagULq6zdCcBARg","release":"1.3.23"},{"id":"jxlexample","file":"rapier-jxlexample-b5e3946b90186773.txt","bytes":2662278,"sri":"awc8pegbiH/ryuaJQCESKwoKWMkWWXE+FfDibbOUjIpkS5Ggb42mEbLjnXWsV3lz","release":"1.3.23"},{"id":"jxlclip","file":"rapier-jxlclip-d42595b47f322f18.txt","bytes":535608,"sri":"YMjfoWQNJThTSHEc21jQ2uh7zhWDrKKqnh5j38vIqwlE0VW6IM5OBDJAKrjC3yLP","release":"1.3.23"},{"id":"jxlglitch","file":"rapier-jxlglitch-4b66b744781aeb27.txt","bytes":314415,"sri":"1qHg6YdOYgJD/jVHZTAGjqMSXoU0+vIlPKaEvSU4a8WBd7321bZI3QKkh3m95jeX","release":"1.3.23"},{"id":"jxlbig","file":"rapier-jxlbig-ce5e6a2c99daa0f0.txt","bytes":836633,"sri":"WM0PwhU20LQkkIOxqrtdQXzftbNBi7U7HXiUzemJByQiT8Fb5lqc8zf/v2c7hkyp","release":"1.3.23"},{"id":"canvas","file":"rapier-canvas-485215b427817bf4.txt","bytes":388503,"sri":"QIpnExy74TiZmOVvkERGpsM4bTsVIvHGbPBZSd8zC3wE6DJY0C9nVgfaTDmq2FRA","release":"1.3.23"},{"id":"watercolorpage","file":"rapier-watercolorpage-e5f0ca6813916b42.txt","bytes":2397,"sri":"nBrqby+U+NttA0Ia7I1+XH2/zB8JzG/TR69QtY4txMKTNnTbOuiaRB+o7mzpa/S4","release":"1.3.23"},{"id":"mathview","file":"rapier-mathview-3f502492d900aa2a.txt","bytes":5567,"sri":"52cXdbg7vCFoTMBxs1ovi2m3J988KApB3EdI3AZy+EP/0GwH1OzFXD1M9Mln2cR/","release":"1.3.23"},{"id":"keystrips","file":"rapier-keystrips-56d12bfa21e63702.txt","bytes":3485,"sri":"0X+SiCFVVTQdIT4JzhOcJjL/vCewSyViCtJ5jvVLkcKQkt5BI3ehtnSir+1PDSUd","release":"1.3.23"},{"id":"speech","file":"rapier-speech-073ff8c536df7f0b.txt","bytes":2790,"sri":"jBn8OTm+6hmEacDn7q54nEPQPlf4C/gFcUXeMxhTV2X/CcymkeOe9UNkDO3CfmHF","release":"1.3.23"},{"id":"find","file":"rapier-find-38d1ad8c7ea3b046.txt","bytes":11892,"sri":"55sWLaXqZgYItICwJADhg+iYw/Dso+CpwBPIpJvpyWk7oRKCpxdLAqtX04FCPLTH","release":"1.3.23"},{"id":"fonts","file":"rapier-fonts-587ce735a397beb2.txt","bytes":73837,"sri":"3AJC+mRRY27FlhnMOE7/fIK/aPcy37GNmmuSY3nMs0CbRzbK9XBZ9D+/OsF2u72X","release":"1.3.23"},{"id":"listen","file":"rapier-listen-e151a8e6e90850ec.txt","bytes":4792,"sri":"QWm5k3pdnlFat2kEuNcKmTlhWNGPYmJQp/+0kJ+M5M8PJnp9syDTz5xhQFBJGVRm","release":"1.3.23"},{"id":"notes","file":"rapier-notes-5dd25ec8628620f9.txt","bytes":621004,"sri":"lNwt4YUUoEwU37I6znr77DLmNPjoaoaHZnU0CZA5TjXwIGo/oq4Ro4iowhyZG7P3","release":"1.3.23","needs":["archive","partshared","listen"]},{"id":"agent","file":"rapier-agent-9f8a4e728d8a9265.txt","bytes":224697,"sri":"qLQJeZ7POa/vvOFIGtJfcrGs/2gIwcdFoVQ/qzs05xtyF1W/Zj3R/8IdrbZ4LCpE","release":"1.3.23","needs":["partshared","diff","review"]},{"id":"compare","file":"rapier-compare-4564769ea6c29743.txt","bytes":18832,"sri":"jn9Gh6im7aUpkgFeeX7Xfd2TxJzXz5o10t6CdxZW84BZmtkIPUcsIRVgwCyVPGJZ","release":"1.3.23","needs":["diff"]},{"id":"share","file":"rapier-share-bc3229fc7ceb2e05.txt","bytes":60612,"sri":"1DXPD1UG2fsTSDA9DHL1mh/5VGrrc5GfFL5BTASDDLnnZ07z8c0M1gteEwRnSNwI","release":"1.3.23","needs":["partshared"]},{"id":"sourceview","file":"rapier-sourceview-7a0a49e9dd478781.txt","bytes":8992,"sri":"BaM7GeE8Lil9i26ZU5Cn9uiEJpBZrBDg50BqKCw1gLmYOfd+tRd+2oO47G+uhh9k","release":"1.3.23"},{"id":"embed","file":"rapier-embed-8278fe9d530b21a4.txt","bytes":18433,"sri":"M0yZBGpI2JbXFYl3sfQuAAGAcOipFu9x5dNVCZxMbXyEu2Zn+V+k4gDEGYANg3pN","release":"1.3.23"},{"id":"navigator","file":"rapier-navigator-4ff868c1e08986b9.txt","bytes":15562,"sri":"a2ORlWHqDu3OnjtHOP58lX7vILfPFbLZGIoK58HA4C30DDR+CZEFNl6hi0o4WMSX","release":"1.3.23"},{"id":"signature","file":"rapier-signature-53a80d7200da524a.txt","bytes":127980,"sri":"CdtqcYDhsoamMMTODTI3iIP8YP+iBCl1+9B614b96jyh7kcyy8+3N6equzj7UbkW","release":"1.3.23","needs":["partshared","archive"]}];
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
