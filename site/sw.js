
const CACHE_SCOPE = self.registration.scope || new URL('./', self.location).href;
const SHELL_CACHE_PREFIX = `rapier-shell:${CACHE_SCOPE}:`;
const SHELL_URLS = [
  './rapier.html',
  './manifest.json',
  './icon-192.png',
  './icon-512.png',
];
const SHELL_RELEASE_SHA256 = 'b0dcad86e799199658c64a025e5cf5cde1ec36ad17a393a907fc9bf54591dc5b';
const SHELL_PAGE_SHA256 = '1975e31d0eff1cb394e5090ba9cc680127e599347db98eb2c24603407da8be31';
const SHELL_BOOT_ID = 'c816933be674513a1ef97b0ab4950f646f718595c230b45160e23cf2af6c74c1';
const SHELL_DOOR_SHA256 = {"/":"338d461acf6d5dd7bfc49aacc0d81cae25ab541ac75aea3e41afbafa228affcc","/privacy":"a9f83774d9e04eeb64fcc5d1d39a30b0915f19f2e020aa89d685bfee3c2d15f9","/commercial":"a745cefd72a791304408e5e6a5cc3bfde8ecb9ae71e91f0aea799cb7b1bad5c0","/notes":"b3da8f6306221a62b929450f29a973cc52bca567211e983fa8b8f3d3f9a4617b","/draw":"70b8ab8222f85307f88ba26dec5792de38fc48e0de4a84945b9b5cad29d634e9","/watercolor":"2d53fa45b4b1dac0a8156b612c875d0d0e616b7bcc257e55aa71de62ebbc4a7d","/signature":"1664171f4cd592ca9ab3cffd525db0165459d457bca586d45e591e501a2ac64f","/paint":"04f48f603acc9115e3cd12d302def6f1e1990b5c83175419a1bde3505815086c","/jxl":"e8dad72dfb713de751cd69b5cd54065c9ac9116fdee952818abc2a443e475827","/diff":"5a6165a0fc2a731e0d02fc84e9857750db4bfdde9c019215d3c685ba66eec87c","/convert":"46f465f50bacc2db71798a79690fec0a25e8ab8b3069f8f320ac8d529bfbef1c","/math":"059163d447accf5abcbcf3e76941067eb449d6ab7f2e050c6d5644c5941d2fda","/markdown-to-pdf":"b747f5dcbf06e12631638fa51c404aa177e4132b1429ff0fe3d8eb94ec544cbf","/markdown-to-word":"b45d04b65038a3513b82d8ae7e27e8c4391c2ac24c6b1d326706bac352d1a863","/word-to-markdown":"86b953420d359ce71cf9b7387d35c16ddfd02d60f602cf5ad2fc1ffc47e81498","/pdf-to-markdown":"b8ab76b3fe8fe6d3e3bfd27bf507b797fa131141e03d5028357865bbb070e171","/diagrams":"b8888999436cac419e02ddf2450ee68236a3e4d62e10353b9c01e680db68da5c"};
const SHELL_SITE_PAGES = ["/gallery","/svg","/gothic-web","/rapier-sans"];
const SITE_PAGE_CACHE = `rapier-pages:${CACHE_SCOPE}:v1`;
const SHELL_PARTS = [{"id":"acorn","file":"rapier-acorn-b0a23b7c0f0f677d.txt","bytes":30336,"sri":"Uzm+EJJHjnRWW9OQItE7lbY8cBFAm0IPTPli1V5frsO2+8lEqTS6v0jcvR/18tZr","release":"1.3.21"},{"id":"structure","file":"rapier-structure-557e67fd9c1f4491.txt","bytes":18698,"sri":"yTveNsvf/oHT3rSxCg9U/ewYigeGwmlc7cPKhrEewYag59ZnvBQIkSBF7w8J5ePG","release":"1.3.21"},{"id":"sheets","file":"rapier-sheets-472af2a6125335a1.txt","bytes":21557,"sri":"Tqyo99Bv0y++BWwo3nPCr0geQdqoM7AJkpslt35TGhwN/ULrsYm4jEjYjVQdYkij","release":"1.3.21","needs":["partshared"]},{"id":"document","file":"rapier-document-75eb2613a81b893b.txt","bytes":909289,"sri":"eBzDlSTwnL4K/MUWZ7BKWDGS3MrOT+vfIV4Y/1ODtH9W7jw5NpmOn5OlpuLosLs5","release":"1.3.21"},{"id":"tables","file":"rapier-tables-56817791eb4fcff7.txt","bytes":18855,"sri":"DgMRxWSnbKRi1C+Ooez0SibAR2nisvg7db2vOTUqIDsDIxb6Wzn7ecTrjzZOQLXz","release":"1.3.21"},{"id":"paste","file":"rapier-paste-8107891d5b527045.txt","bytes":18441,"sri":"b1XvRi5YZmabPqLF8DE9aRh3+iFsSS4/fk+EfNiqLCJeCtpCaOrq5StVO0vg9B6a","release":"1.3.21","needs":["tables"]},{"id":"imagetools","file":"rapier-imagetools-e5148d0b485c5578.txt","bytes":12520,"sri":"724STaSAwBxV/Onv4qozDUcc9D4cXt5MGetkU8BJtoA0bMXhZndK7qDjwVp8pymt","release":"1.3.21"},{"id":"zoom","file":"rapier-zoom-5c0255c40bc5ab60.txt","bytes":4833,"sri":"7rOlu41f+SVQ10uGhNh74XzUqfsiSSC1kW6ml8KnuisrlxffIBfXL+MAx2X/MHGV","release":"1.3.21"},{"id":"partshared","file":"rapier-partshared-5a9234397c4b6175.txt","bytes":78159,"sri":"Lfa0gW5vCa8kCxAqd/S6jziNx4igSIOZv8LWYydzUDDAx4S2TRIPWLF3FwqxTXm9","release":"1.3.21"},{"id":"presets","file":"rapier-presets-cff7a1484b575b52.txt","bytes":252957,"sri":"ItWf7JOTg2+l32H3ry1qXTc8PHyIM9WT1U93OP4/zbulwsu087Psf41YI5Et1fd7","release":"1.3.21","needs":["partshared"]},{"id":"pen","file":"rapier-pen-5fc066259e8cb884.txt","bytes":11673,"sri":"abVY2dnF0jA0up62D+7N+H5nD8MWUx/HJhXQX8RlArXSkuTLWJJYPIHb0cVqbX/s","release":"1.3.21","needs":["tables"]},{"id":"drawing","file":"rapier-drawing-8ec4e54d79079b9b.txt","bytes":490289,"sri":"aLQAX8/fGV3xos7dvSW5oMMdY4axJxM+yzhxlNvyRGWt0IT/ikYk6o4B0s/LnFqX","release":"1.3.21","needs":["partshared"]},{"id":"archive","file":"rapier-archive-c5ac3ab3b534f046.txt","bytes":21736,"sri":"Ddtzlwm5uGPY6anmovdwziX57XqKT4AnfLHk0tCkp9vnL8z4CxMLuAXZM1YcjgDG","release":"1.3.21"},{"id":"largephoto","file":"rapier-largephoto-e317d16e106c67fd.txt","bytes":17358,"sri":"UDlu/OwB9fzZBfrpg4zSP7jj9f8sivfr/guWTyH0iP/I4pJ51galAADKRv7CN2EE","release":"1.3.21","needs":["archive"]},{"id":"jxl","file":"rapier-jxl-49e13caa20d93bb6.txt","bytes":76784,"sri":"/Mc4HktLKLnDtwOc6r0YOSJ2CreQ9p3wGqq3zWDxBwU8OCsBpzZtm2u52z4S27N0","release":"1.3.21","needs":["archive","partshared","largephoto"]},{"id":"convert","file":"rapier-convert-d16b9f91087a0a3c.txt","bytes":12978,"sri":"hInrUT5h5uUu6GfkXF5kMz7KA5pgzn5jgFi3YvLycs3MOXRty7KjnFuNz1E5OFhM","release":"1.3.21","needs":["tables"]},{"id":"diff","file":"rapier-diff-15e83affb837ec8d.txt","bytes":20633,"sri":"t7ExQSyUZUecy2pY/pbjlVYOHD9/scbpd3yNcdXbFLcOWL0ugWAspoM6biQJK5gv","release":"1.3.21"},{"id":"review","file":"rapier-review-7f042fced1d3c257.txt","bytes":29761,"sri":"zO4KVCnfyXzlhHFCZdiBXf17f2BDpvMZQxsK5zLCaPsPNoSHNTXmSPPhXPdbeFS7","release":"1.3.21","needs":["diff"]},{"id":"print","file":"rapier-print-609aab33e67af4e2.txt","bytes":24189,"sri":"I+84ClojFNLOru9tceUzF9bZ01NOgGN0BIF++Mx7vSzwRG7jC2f5+I0vKb+MK0Yb","release":"1.3.21","needs":["partshared"]},{"id":"word","file":"rapier-word-8230812922874b7b.txt","bytes":119175,"sri":"T1M4hoBaYcxAw4jzyQhaAOqWF3HpV6EcvHq9kdjMFOU0nxP5VTRNnJBqB48I9a+B","release":"1.3.21","needs":["archive","diff","tables","review","print"]},{"id":"pdf","file":"rapier-pdf-7e7fd124a8c218e2.txt","bytes":12672,"sri":"LZNG7CbfS/pZYJ29uT3vqjp9kPCzB3yKJG2yaR6iwLif3KFWoeXJtBaqdP+m/SXx","release":"1.3.21","needs":["tables","partshared"]},{"id":"ocr","file":"rapier-ocr-a7de9c1d69c28751.txt","bytes":35934,"sri":"SkeRrILdp7gR/ONccO+9TtmLsfc9WKO9ORwysn1ZMhvp0zpIz4/v2Zatxnuj22iU","release":"1.3.21"},{"id":"trace","file":"rapier-trace-65e4a83df60254fe.txt","bytes":30399,"sri":"I5DPGZpbakpx80tidInBr/4RI3a0tgKOhUiqEOCdVga1lv2Z8V4xyZsNWq0YeEFC","release":"1.3.21","needs":["archive"]},{"id":"diagrams","file":"rapier-diagrams-7cbe5d9693a54b00.txt","bytes":6835,"sri":"RRHQbVzJ2ouG4Myi8fVj04Moh1s0Jz9b2qX4tyUrQLdrgPCZB7ABtxavQoQ0Sotr","release":"1.3.21"},{"id":"diagramtheme","file":"rapier-diagramtheme-27f5890e53f2629b.txt","bytes":7555,"sri":"7TBHJwV9YEX1QhY6v1uKKuO8AaPMS9WOaCtgQ/fa/y84fvYau7c3spwHTc5w6LPF","release":"1.3.21"},{"id":"jxlcomplete","file":"rapier-jxlcomplete-a0c8546656b5dc37.txt","bytes":995240,"sri":"75FQ3cVp1FDQq3VnPVW8HEyGBtj7rGq7KEiYXiNSlXsFua5wcQPy5lObtv5nint1","release":"1.3.21"},{"id":"mediabunny","file":"rapier-mediabunny-7202631a369e337d.txt","bytes":174327,"sri":"Q42GF55kz5x9i7BPrjbvXkGVZP37jFS+G8RTKNB+/1ari+QEcUVEHXkmjDQBbjFJ","release":"1.3.21"},{"id":"jxlmax","file":"rapier-jxlmax-bd7267648d350542.txt","bytes":863707,"sri":"PIaZDQ5O9kjbdtviyg1SVaInhmVl7KXweubAnCqscGuR7PyAMwLDCRSnKpZjb5x2","release":"1.3.21"},{"id":"jxlscene","file":"rapier-jxlscene-36ddf8cf7f1459fc.txt","bytes":6065,"sri":"owUguP5ANfG2m1iDurDA1YSQmiqqSoGKjlIK57x+5aJEB5YXkBc/V0+Mfql6HRb2","release":"1.3.21"},{"id":"jxlexample","file":"rapier-jxlexample-b5e3946b90186773.txt","bytes":2662278,"sri":"awc8pegbiH/ryuaJQCESKwoKWMkWWXE+FfDibbOUjIpkS5Ggb42mEbLjnXWsV3lz","release":"1.3.21"},{"id":"jxlclip","file":"rapier-jxlclip-d42595b47f322f18.txt","bytes":535608,"sri":"YMjfoWQNJThTSHEc21jQ2uh7zhWDrKKqnh5j38vIqwlE0VW6IM5OBDJAKrjC3yLP","release":"1.3.21"},{"id":"jxlglitch","file":"rapier-jxlglitch-950923686d95d976.txt","bytes":314625,"sri":"I89ffnSuN+C1Lh43wZNYbeOvXcVVpXvsIHjEDAXKFKl4/J4vTDED07TJOrl/5WXR","release":"1.3.21"},{"id":"jxlbig","file":"rapier-jxlbig-ce5e6a2c99daa0f0.txt","bytes":836633,"sri":"WM0PwhU20LQkkIOxqrtdQXzftbNBi7U7HXiUzemJByQiT8Fb5lqc8zf/v2c7hkyp","release":"1.3.21"},{"id":"canvas","file":"rapier-canvas-d3aa5ad4b64e084f.txt","bytes":386326,"sri":"bDsc5C+1VuikhNAWBkWASKS/sqD8Cd6+gifP7st5B+OMPf41srSfngaZPobFaD65","release":"1.3.21"},{"id":"watercolorpage","file":"rapier-watercolorpage-0542678236ed7d9d.txt","bytes":2334,"sri":"MPidA2F2jvzXflHT0JzyPL6mSGzQ3m+0H0Z8CiEmWiwRr5J8cZfMERuFg7DKdAni","release":"1.3.21"},{"id":"mathview","file":"rapier-mathview-f42b65d4dae6af96.txt","bytes":5567,"sri":"xH5FVFETNsk4ZHOt21tbLd8nobNcgWghmr2PcqbcMGiVmrZ5unjCq4jzufo2gaTZ","release":"1.3.21"},{"id":"keystrips","file":"rapier-keystrips-8fb5c5554facbbe7.txt","bytes":3485,"sri":"amKXVxvKARLA3lcvjmW8nppHxnohUscdWFtuJPjRepsYlAeaNHHOUUcfV5/UY8/X","release":"1.3.21"},{"id":"speech","file":"rapier-speech-2de3aaac7c607cef.txt","bytes":2797,"sri":"R3fHwuYgzkStwrTHCigHHyH1rR6xF73YLMVLwjSJXoExV6HS6hs0G8PsXIv1eA8G","release":"1.3.21"},{"id":"find","file":"rapier-find-a20c16c25167823f.txt","bytes":11906,"sri":"j1ma8DXnO84lB8rhrRyX69xCU00BWgBdX+D7h1iH9yQQlmMQQ7xC/+LSDNFzM8v4","release":"1.3.21"},{"id":"fonts","file":"rapier-fonts-7992a6734369f39d.txt","bytes":73837,"sri":"pqoLf2ftxShxL4sbCUIUsWBbFsQU8yRGVFMlNP5/d0p1oTma2kXT9CkCq535veMB","release":"1.3.21"},{"id":"listen","file":"rapier-listen-5e85fd6d956991e0.txt","bytes":4806,"sri":"CQ/WhWMjCPHcBd4YZfWvOXmQNYdgZUbjqufyNNG1MXWyUt1begFdP50Ug24HRxJo","release":"1.3.21"},{"id":"notes","file":"rapier-notes-d1fc0f04abc5effe.txt","bytes":616384,"sri":"RXGrkcKijQLn2kbbF1rwnngg2RA2v5b25FW+1HMVwkM/S5LsSEoTSEo/pkZFYStU","release":"1.3.21","needs":["archive","partshared","listen"]},{"id":"agent","file":"rapier-agent-4a8394d7a43db2ca.txt","bytes":224963,"sri":"jt+HL4Hq59tig/w8TYBbxSo3HTEb8n/fUAg5SwvlLXStfnC11Mnf3250Na5a5T1K","release":"1.3.21","needs":["partshared","diff","review"]},{"id":"compare","file":"rapier-compare-a7d922edde4a15df.txt","bytes":18846,"sri":"meNHBQtnQhjuU9iDkc9JqrdzClCDM/Ox3JKagkSAyfOHgSy9rL1yGJ1xwXRyTZRg","release":"1.3.21","needs":["diff"]},{"id":"share","file":"rapier-share-56d0a9c48ae8a8f1.txt","bytes":61200,"sri":"jLiQZo5O+f02Dk9xm+Ei24QEgzES2Ja7T84Gm9USoZPpj0JF4ikLdr/pzNDERzeK","release":"1.3.21","needs":["partshared"]},{"id":"sourceview","file":"rapier-sourceview-0c4082eb8e7c1569.txt","bytes":9055,"sri":"r8kAjdM4wTdhsLRKZGAuJrQPPOkXIs92eSi6jrGZIx6b9F1JvOxRFsdfk4QEE5uq","release":"1.3.21"},{"id":"embed","file":"rapier-embed-bcd107d0bed6a343.txt","bytes":18440,"sri":"dyt3+6dU5gcFh9nUN+exXnvAd4tlTXwObE2k+9T53ojWe3np6UvSKvEHAja+vn1x","release":"1.3.21"},{"id":"navigator","file":"rapier-navigator-4ef6f4424246e7e2.txt","bytes":15569,"sri":"r9QkWYRnUZKmSAzMOFsLhTdGS+N0h7ot1LZHN3IEzq6RSMR5lu8dMALiX+SVF/6j","release":"1.3.21"},{"id":"signature","file":"rapier-signature-1546c0c404881f6b.txt","bytes":126314,"sri":"VPmU0IC7TN5WLpfx5P+VCJDWyX+DmIGU30YO/BEISNuRIJ2BdGOUPaZTAiu5DOa4","release":"1.3.21","needs":["partshared","archive"]}];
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
      const bytes = new Uint8Array(await response.arrayBuffer());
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
