
const CACHE_SCOPE = self.registration.scope || new URL('./', self.location).href;
const SHELL_CACHE_PREFIX = `rapier-shell:${CACHE_SCOPE}:`;
const SHELL_URLS = [
  './rapier.html',
  './manifest.json',
  './icon-192.png',
  './icon-512.png',
];
const SHELL_RELEASE_SHA256 = 'a8fc01e3b8e92c4dee88828101d92d1cf70e01b7e393aaecde48ebd7042d5324';
const SHELL_PAGE_SHA256 = '68899f89c11f712fdf40e9f03830828a84157cd6923586d94f5040f4dbd310e9';
const SHELL_BOOT_ID = 'a07a2c390501898f52fb9c32cfb3527d833d5ac754111550995c6100b18a44df';
const SHELL_DOOR_SHA256 = {"/":"5ead0d9f0873b19359ff8c765a246e41e64f5fd5e7cfe80d49594c0418fc31e6","/privacy":"51c7cf184ca6ef0e8b59eeff67279c18a8ca756c1d51bc9d8e3a4df3e40db3bb","/commercial":"29918e02b751027b7837d8216dca788f3091b3b5efa9bbf190eae688bc1888fe","/notes":"0b4c2a19454d2327a6677e83354fafeafec0e729cff57e407887934c4da784eb","/draw":"cad85786507e6307097fb89691ed370eb405aceefbf5228ed5ce6fcb95fb69c8","/watercolor":"df542c57ca244126489dbcbf1c95d13e6135ddd331e400c167942db9e783ae4a","/signature":"54280d8277f9120c325c496a9ea3355967938aecf05dffb5c72f644ff0b3d6ca","/paint":"4bf6c27f2974d98d1fe2c76a50de1128dd91b698406c1d0959e2b5149cd7b6cb","/jxl":"43dfc5bcf997f4980f62bd8c4f82934e101d8a523f52cb06e8ac987fea44b175","/diff":"d4857ea1415a0d1c5782dc1fcd88c58d52e8cc28744225407385545763be6a71","/convert":"97ec239644082dd73cb73399f434c8b1162ebdb88ae712a55b83d4a35183f978","/math":"1e4e1fb4dda96b7f9d9926beea8b718c5855b6d68dbac36570dc641d3e9868b4","/markdown-to-pdf":"6c81f905dcc4b8dedc19c902d89cb466e2601c38bfa89d548030b4629ae3c541","/markdown-to-word":"ad7cd69ef68516c431409700579a5327f0eb6b198f2e2cb709dfaec1c76a5ee0","/word-to-markdown":"50080f6efd99fc4a7d3566ee3c4a39f209ef6daaaf9fb3b77bc94b44381dd764","/pdf-to-markdown":"7d0dbcf73e6799d06e38440374440468a0fb968e8c3df3637c422c76ad20a47a","/diagrams":"0c723ff246383f78c20e49434917b0b8e8048391259f1e694ee4e4f03cd256e5"};
const SHELL_SITE_PAGES = ["/gallery","/svg","/gothic-web","/rapier-sans"];
const SITE_PAGE_CACHE = `rapier-pages:${CACHE_SCOPE}:v1`;
const SHELL_PARTS = [{"id":"acorn","file":"rapier-acorn-b0a23b7c0f0f677d.txt","bytes":30336,"sri":"Uzm+EJJHjnRWW9OQItE7lbY8cBFAm0IPTPli1V5frsO2+8lEqTS6v0jcvR/18tZr","release":"1.3.19"},{"id":"structure","file":"rapier-structure-7b81585501867a12.txt","bytes":18670,"sri":"uaNMERqaKq5rmiiNd5rxletx7UcL0fk6Wjd+4J70euSZSEif8nXQjl39lwdOZr0r","release":"1.3.19"},{"id":"sheets","file":"rapier-sheets-75b756ddc7824b39.txt","bytes":21256,"sri":"Nf4VHIXERR3MaexuNnJDRbAF89vyGpxWzmktgoip+n8Pk+y5Eyr2ZSz+CrwIobJP","release":"1.3.19","needs":["partshared"]},{"id":"document","file":"rapier-document-0845817266f73f1e.txt","bytes":910164,"sri":"49gMwGmgDnGe60LwHLEuZNgwQKALSRY6NBu9Nkyc3iu5qRIzdNI9LeCPCDryycWo","release":"1.3.19"},{"id":"tables","file":"rapier-tables-d7b87aedcf35b349.txt","bytes":18834,"sri":"JAVChNObVSWrOJGkNWzYH/TN8rUMGei+efGrhNnX9EKMzNW0HG6myFIwhMzXt6p9","release":"1.3.19"},{"id":"paste","file":"rapier-paste-bfdff7b9ec32511f.txt","bytes":18441,"sri":"ZMlg/xs12jfo+fDl4W9VKDfFMFSIhDzTZFJdmNCcmxnvj7OTfoS0I6JtyhXCtMOH","release":"1.3.19","needs":["tables"]},{"id":"imagetools","file":"rapier-imagetools-f526d3f66cd74163.txt","bytes":12401,"sri":"TXx47Xz/WvGXPg/UdcxFdTknDjFH0APQtSlPEOsmIb4WNJHwZQ5ZrlC31pOwRRx6","release":"1.3.19"},{"id":"zoom","file":"rapier-zoom-b9556674672769af.txt","bytes":4822,"sri":"WC242qsp00itB8/HaRbEaO+Zlog6ttjRcj7pZt8D978ky7+k7PUvdztWXOaaJgMD","release":"1.3.19"},{"id":"partshared","file":"rapier-partshared-25ede2e946fdd295.txt","bytes":76584,"sri":"ZacesW18ycmKuSEePuRJ+CMhqBIl5bprv9q0z49HfeujbF3yIM7o8GCjKT+QcLq4","release":"1.3.19"},{"id":"presets","file":"rapier-presets-f6ef76bc18588958.txt","bytes":252943,"sri":"YsrWnQLPAIfYBn2S+XfdLMZSVWy1Y5kVmftupMAsg8swgK9kSf/4cjX+6+RER2iU","release":"1.3.19","needs":["partshared"]},{"id":"pen","file":"rapier-pen-8d5856ac2cb0363e.txt","bytes":11666,"sri":"lOFWrR+T92uP5K6sWuxHVoytQLnaH/HfohpLaSwnIORuGshReQc8p0sg5UzJqAfO","release":"1.3.19","needs":["tables"]},{"id":"drawing","file":"rapier-drawing-6321d37d03f95d87.txt","bytes":489736,"sri":"cUebt3qtzSEg5fzmQdjDjY1jcqf1zPNoBA+eqtc3dKGMAQtjHGjw5P4VrO37OO6c","release":"1.3.19","needs":["partshared"]},{"id":"archive","file":"rapier-archive-f989626b52a28136.txt","bytes":21673,"sri":"jz292UPNMZ+buER1ZqzqkhYFv2hMCLlZSktdDnBdnOZp4b29r07vVaA1KXcMHrX8","release":"1.3.19"},{"id":"largephoto","file":"rapier-largephoto-48b1f79cc98a2074.txt","bytes":17253,"sri":"gXyyS1Txsxq1zOIngjhsKvRYIDbLjYdNCKDBco01Nx4sabUI4NcONK+j3vUVZUMR","release":"1.3.19","needs":["archive"]},{"id":"jxl","file":"rapier-jxl-d633a308d8433593.txt","bytes":76665,"sri":"kGY0jah+B6vcaRbvAQnOXZTmC5Ok6s8S4P9jPLxKy/UnAT6HRr6wWMPGIz1iZh5r","release":"1.3.19","needs":["archive","partshared","largephoto"]},{"id":"convert","file":"rapier-convert-9ac37f4bf70c443a.txt","bytes":10913,"sri":"0yV45YhkOg9IWCZQpAHQ+QNJQcZ4UJs3C5QIVAQc3L3Vw83N5ozplZWrkt5EEgrG","release":"1.3.19","needs":["tables"]},{"id":"diff","file":"rapier-diff-d2e3f0af8093b911.txt","bytes":20661,"sri":"uXz14mC8SlOhEnr32BovReBC9da/YrQJkDKHODBHHSI89uEjC9THZLJct4kULEsY","release":"1.3.19"},{"id":"review","file":"rapier-review-968001df44b50eb1.txt","bytes":29761,"sri":"whAEZ+1Gu5x4h9tzqVKRUjKgX4R0VUngO2WlWKbSC3c0JJ7RLzslAKNxEUh/vbWn","release":"1.3.19","needs":["diff"]},{"id":"print","file":"rapier-print-5454884387546abe.txt","bytes":24203,"sri":"gMnLSTPUreR95f0G6ey+XE2wFZligd9Xs8LzgdfN2YfrZcwxNNEHgoUnzcvj/0T2","release":"1.3.19","needs":["partshared"]},{"id":"word","file":"rapier-word-ab437b37dc9ce5ed.txt","bytes":101542,"sri":"7b2wthUoe8aR2RTFslXgiDsRUIR7Nd8dVmWXMBLkJQuFJKkdmqyI0B7xLD8vtirX","release":"1.3.19","needs":["archive","diff","tables","review","print"]},{"id":"pdf","file":"rapier-pdf-7a325c9f8feff2ba.txt","bytes":12332,"sri":"NId5s7A6O3nAmabb9SosOftwkPmeaZ239BjBcMXc8cmBb8zuBJLW9tlmfHc8gkKu","release":"1.3.19","needs":["tables","partshared"]},{"id":"ocr","file":"rapier-ocr-9c79674dde37a48e.txt","bytes":35927,"sri":"HT7t/r9Cw8tvmFJ+o0OKIwVMAGOF+LIMQ8rXczPkSO/l86ADR+I0B8bTRYaV4LJM","release":"1.3.19"},{"id":"trace","file":"rapier-trace-65e4a83df60254fe.txt","bytes":30399,"sri":"I5DPGZpbakpx80tidInBr/4RI3a0tgKOhUiqEOCdVga1lv2Z8V4xyZsNWq0YeEFC","release":"1.3.19","needs":["archive"]},{"id":"diagrams","file":"rapier-diagrams-9845d97b0ad4e692.txt","bytes":6863,"sri":"JA5wtA4q3kLK30tY4FrRXxSffOrYWsv1sv8vCZU6o/Cu8ZDNyc8du120oxFCATmK","release":"1.3.19"},{"id":"diagramtheme","file":"rapier-diagramtheme-27f5890e53f2629b.txt","bytes":7555,"sri":"7TBHJwV9YEX1QhY6v1uKKuO8AaPMS9WOaCtgQ/fa/y84fvYau7c3spwHTc5w6LPF","release":"1.3.19"},{"id":"jxlcomplete","file":"rapier-jxlcomplete-412c17d622d329b0.txt","bytes":995170,"sri":"WRn/Aq8onj8KCo0QSkQBNtVB3M+cpMFLES9q7YCdB3qVBu9q1fJXoLp+F7l42rjd","release":"1.3.19"},{"id":"mediabunny","file":"rapier-mediabunny-7202631a369e337d.txt","bytes":174327,"sri":"Q42GF55kz5x9i7BPrjbvXkGVZP37jFS+G8RTKNB+/1ari+QEcUVEHXkmjDQBbjFJ","release":"1.3.19"},{"id":"jxlmax","file":"rapier-jxlmax-4b8df48655c7adc9.txt","bytes":864008,"sri":"ZCsTTIxqHFXZd+dv3DyuHSpnbLh6w7Z6RJJ0UP8izz9kEGjJWLofebCDHKoyNEHM","release":"1.3.19"},{"id":"jxlscene","file":"rapier-jxlscene-8b1268861e508920.txt","bytes":6065,"sri":"DRcbKfuXPt2Y3ueWMKazkOeiIbhC3v0dcC1AIsBD9KA8liAxrO1xBX63tU/1XMJ6","release":"1.3.19"},{"id":"jxlexample","file":"rapier-jxlexample-b5e3946b90186773.txt","bytes":2662278,"sri":"awc8pegbiH/ryuaJQCESKwoKWMkWWXE+FfDibbOUjIpkS5Ggb42mEbLjnXWsV3lz","release":"1.3.19"},{"id":"jxlclip","file":"rapier-jxlclip-d42595b47f322f18.txt","bytes":535608,"sri":"YMjfoWQNJThTSHEc21jQ2uh7zhWDrKKqnh5j38vIqwlE0VW6IM5OBDJAKrjC3yLP","release":"1.3.19"},{"id":"jxlglitch","file":"rapier-jxlglitch-9dae4c5bfd2d9f97.txt","bytes":314457,"sri":"AkZI/tFOol3C1wRTK9jDQS4WjWY24sOk48woyI30Q4G5LdM+N+RZ7I8PpEHrjsc/","release":"1.3.19"},{"id":"jxlbig","file":"rapier-jxlbig-ce5e6a2c99daa0f0.txt","bytes":836633,"sri":"WM0PwhU20LQkkIOxqrtdQXzftbNBi7U7HXiUzemJByQiT8Fb5lqc8zf/v2c7hkyp","release":"1.3.19"},{"id":"canvas","file":"rapier-canvas-00f9c8bc529d5278.txt","bytes":376687,"sri":"KPh2zvVlf0lS16WemmEK6dGZ/FiZ2DKaXNobgHaknBe0PuUbz9tgBE+SRfbZyiKS","release":"1.3.19"},{"id":"watercolorpage","file":"rapier-watercolorpage-f89e4bae2137bdf0.txt","bytes":2327,"sri":"iQRvtiUsDvcEoLgNB6gFXbhg1EOt0OIXwkZCFx9pMf701TEFvE+sWVE04lFEUU9S","release":"1.3.19"},{"id":"mathview","file":"rapier-mathview-a1037f5071cd1f4d.txt","bytes":5567,"sri":"iBCQqNjvjkSB22NIfz8yhk5PKUVDmJd0GYnq6vhI3J2F2B19dTfHOIMq7tm+YXnl","release":"1.3.19"},{"id":"keystrips","file":"rapier-keystrips-d33fc3425910cc0b.txt","bytes":3485,"sri":"+Yqbn0oed/1WJTUfl+92JaeL3TwLsSP3QtN2Czsf3B/EOIElILxLbR1aR2DBzfG/","release":"1.3.19"},{"id":"speech","file":"rapier-speech-323e9aa4d90eafa7.txt","bytes":2790,"sri":"86q8Hy10YoQKRQQeH+4GBa0EbUHsXS68TKnMSe0XeKGqy0FClXba3PrN6ynIJhtM","release":"1.3.19"},{"id":"find","file":"rapier-find-397700add1629451.txt","bytes":11899,"sri":"6Xqo0Atpso76r+Xo1iCczXp42pU94ucySVC3ArOMtKkbr3ONPg+U2liZq+oiWcMK","release":"1.3.19"},{"id":"fonts","file":"rapier-fonts-c9c1b79f5c3579c4.txt","bytes":74005,"sri":"wQCjjNAJAyFfOxlfbG55WFAein3vljlOXYoxCpSFn36VartYQwttBy5SxSQM5sBT","release":"1.3.19"},{"id":"listen","file":"rapier-listen-3f646bce12c77b63.txt","bytes":4813,"sri":"vFAwqLI+lmdvlizE9xnERmSxDMeBCS0x2UvJCslpC/hAqU6ub2mpJukqkjtqDL7l","release":"1.3.19"},{"id":"notes","file":"rapier-notes-f8be68edae94dc54.txt","bytes":610287,"sri":"mxHRmSxAKhcfnkot1k+sq8kuNHJ2Oe8RrnhrWdkUjEGMBqbRZmjTHuSGC05A2d53","release":"1.3.19","needs":["archive","partshared","listen"]},{"id":"agent","file":"rapier-agent-66780d279b8b0fe4.txt","bytes":214617,"sri":"ZUuhlJnkrw18K8qCBvUuSgYK/VSKQOLYfyfXTShhlgBKIN5L68funEnwb3drpCHN","release":"1.3.19","needs":["partshared","diff","review"]},{"id":"compare","file":"rapier-compare-c73e0be7f56ce79f.txt","bytes":18888,"sri":"6g+64dM2U43nZlzBzebsKJkW7ECwU7ZQYxmb8JjtV9KDhL+Pk91i0/jIZ8iPyWjU","release":"1.3.19","needs":["diff"]},{"id":"share","file":"rapier-share-3f78f8ddbf499063.txt","bytes":57154,"sri":"xXKja/7VSNy7tvQcc6vs62YaWfpAGFR+q3XX6hND/Wz4FCSOntfacfVQEQLfZ8+b","release":"1.3.19","needs":["partshared"]},{"id":"sourceview","file":"rapier-sourceview-6340db203ed10ee9.txt","bytes":9090,"sri":"Pd25MkwERe3zQssyEvGg5dGzzS1NFtGgt3Fr/zbI7/lbRSiNGEVqe2uBRSYNsUS4","release":"1.3.19"},{"id":"embed","file":"rapier-embed-1a746d6625fcb605.txt","bytes":18489,"sri":"tpwwye37GW6Ah1OyC26hnIb6VWOo4f/+VYm5ocIYZ2+QpfS0Bt/Bo83T1AiCXVNe","release":"1.3.19"},{"id":"navigator","file":"rapier-navigator-a973b9065fad81d7.txt","bytes":15576,"sri":"/5vWOmgKsKvlKCsTpulj66o+eGJaXUhMmXwRbhBUYk8HOSK6XPb+1XFCf+iPLQjj","release":"1.3.19"},{"id":"signature","file":"rapier-signature-f17abe5cf844e9e8.txt","bytes":124074,"sri":"9LQ6pnklmNh5c86CR/PpCv1A5iC466zvpn57K9C+9slWHPjYSSDVuhxrtyRvROfQ","release":"1.3.19","needs":["partshared","archive"]}];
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
