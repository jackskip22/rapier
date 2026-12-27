
const CACHE_SCOPE = self.registration.scope || new URL('./', self.location).href;
const SHELL_CACHE_PREFIX = `rapier-shell:${CACHE_SCOPE}:`;
const SHELL_URLS = [
  './rapier.html',
  './manifest.json',
  './icon-192.png',
  './icon-512.png',
];
const SHELL_RELEASE_SHA256 = '350c8582e0888225febe193848f7746ab7b6c3f3978fad5b2441ecdca14563a6';
const SHELL_PAGE_SHA256 = '036fb580ea6eb19229100407cd75fba65d9151692712d9031575ceda0dea4c43';
const SHELL_BOOT_ID = '1858a2daf01a9a3e1b8946e32630959125c5a0bedd3dab1b5e00649ca5aef6d6';
const SHELL_DOOR_SHA256 = {"/":"7b42879ed40a08f9b502bc974e17194d4178329dfa1a564e9f1f0fa92e34e37b","/privacy":"477250d3b05d6e240e49179ff8fcae038545fc4d449d258e85d5f6949ae5449e","/commercial":"1889d48953af1902a137753446d24079256d489f5438a775b913bca778c8506a","/notes":"a68b47b77ed8b0ea216ed46db6cab2dd57841de636d73446513b6978c33b6400","/draw":"7b7dd7bb67db1f8e9584279ee77e4a4cd09e9f0540a424b950eba27efdb92cde","/watercolor":"b8c4491ecf473d590c1100f462110b1f3113f2a45fefd3b9281a56f9624056dd","/signature":"f7e8605dce8a56151fa5e95772d4a2c31a5aad4ef92679aa522bd0b4912b56d8","/paint":"fc0ccb92710fe0dc568622d4c4eef4456f99996f5e42ada8ee2d3de67abb0c72","/jxl":"44388ee2852302e7e2928b1edc6d878bb6b21e99d2be3575cdec3cf0a148a4b8","/diff":"2c22f0e3366fe03fcfbcb46ed9bdb9cdea81d3acef27408233b29f18f88929db","/convert":"016aede57c0aaaab81652759c1fdf3797fdd7b4d527cb0be1e06c34195c14c6c","/math":"250c1108909856952d6be185cd1b3aeafbf1d38a840bafe81b0c9fd0a812b884","/markdown-to-pdf":"2a9b468db7cca7ce9dd5f6ce846b8e2515a0f8bbbf944150a77c06f4f62756b4","/markdown-to-word":"d884656caf872404035966cd23758c628766b35cb612138a57b9692894be7bdd","/word-to-markdown":"550b1440abc9019b97f5777e5719d47c34adfe52a8548ed1af077dc09b9e57de","/pdf-to-markdown":"8fb50386038d1536abcb516915b46c1b81a227ec268b0394d45ff7766871be22","/diagrams":"c88376ec479fb559f942340219d164ea076878c4ea5a89ef14c23b807622a21f"};
const SHELL_SITE_PAGES = ["/gallery","/svg","/gothic-web","/rapier-sans"];
const SITE_PAGE_CACHE = `rapier-pages:${CACHE_SCOPE}:v1`;
const SHELL_PARTS = [{"id":"acorn","file":"rapier-acorn-b0a23b7c0f0f677d.txt","bytes":30336,"sri":"Uzm+EJJHjnRWW9OQItE7lbY8cBFAm0IPTPli1V5frsO2+8lEqTS6v0jcvR/18tZr","release":"1.3.20"},{"id":"structure","file":"rapier-structure-05955d263080cf24.txt","bytes":18705,"sri":"7sudezUI/AdzqPMLoSq7shBzFRBYY2zfhDezXGa/uCmAyPAyEapZLpjomJ7xnNfD","release":"1.3.20"},{"id":"sheets","file":"rapier-sheets-11554c81e5f0d881.txt","bytes":21592,"sri":"SaTLkoIKUTFt3Zrgjuc3GKjiaroujuPvACa7vz2ObwzZU3z89BzpgjVqcYx7qcZy","release":"1.3.20","needs":["partshared"]},{"id":"document","file":"rapier-document-8b73d434307bcfe4.txt","bytes":910150,"sri":"TcsgY4L9gEhwgtqvRdceSBBnjulU9QpWqzp7lhqRJgYumsVBXToEcL9P18+fbOcl","release":"1.3.20"},{"id":"tables","file":"rapier-tables-d7a779c5bd272054.txt","bytes":18820,"sri":"woMuskSLl0culqQR7+IpG5tYW1PvbaE9GLiX8mjf4ttfBQE0OyV/s21LhA2pOceP","release":"1.3.20"},{"id":"paste","file":"rapier-paste-5b9b2559b72f6e32.txt","bytes":18385,"sri":"7JGplg0+F5leT/q7nRb9PtN6XfE1jHXGi5OYcz3yj6VJ97Tm5jGZEWhMOZTrKCbW","release":"1.3.20","needs":["tables"]},{"id":"imagetools","file":"rapier-imagetools-0a8ad289d5c31527.txt","bytes":12401,"sri":"3P620Y7xAwcZSbveiyhuEhYxBNIeOqTL7lg7sYsCDL3ZR09msS8kQt2wg4EG/G6u","release":"1.3.20"},{"id":"zoom","file":"rapier-zoom-8def53e143cbd691.txt","bytes":4847,"sri":"REqK61WoBn+uRKHp1ZsOZP1ffaziwk0JAYIPI1+AS12v2fztE+MOfqi2o+pDn6Ah","release":"1.3.20"},{"id":"partshared","file":"rapier-partshared-bc9a64ed3a017ee6.txt","bytes":78152,"sri":"TYDHe7OcRkJpfNC5Ds/rKxtL60sdX2CAgBRlrhBFTP4gEmG25cr5xdeU0uL3eeZJ","release":"1.3.20"},{"id":"presets","file":"rapier-presets-66504ff7fb05cd7f.txt","bytes":253157,"sri":"g/38c+vQx3FShPGdRvokIndlDObqHD+xnPeOnKWl/H803HlHkR02BoMgwDYDSXMJ","release":"1.3.20","needs":["partshared"]},{"id":"pen","file":"rapier-pen-c9599fa7f60ea66e.txt","bytes":11687,"sri":"N2z4y30wyG938lYS5qI6yzk2mpuHNUHkb4KPN5wWtmAQJZZn62EFj6CNqfHYinLN","release":"1.3.20","needs":["tables"]},{"id":"drawing","file":"rapier-drawing-d144d90eb8d8d243.txt","bytes":490191,"sri":"WZ0YVKAnODGF73sv/79RKfkSJ7vTrSM577QHLxxFABDhVFh6zxvJ3P25Lr0lFRN4","release":"1.3.20","needs":["partshared"]},{"id":"archive","file":"rapier-archive-a54bd043e5188182.txt","bytes":21701,"sri":"jZ4F/Ky3C4tu0pd+Ap52DyomAbKNWZl+fVS6/XOmokr8r186hJ79U2+3TZsKIcNZ","release":"1.3.20"},{"id":"largephoto","file":"rapier-largephoto-bdd5bfbd520791d9.txt","bytes":17358,"sri":"Gk4HDBFhdpTXJkS1Ip99JBc1kEsl9e8IsnbFg9Ju2Q5L/pfBRvHKm378HAPKjiRD","release":"1.3.20","needs":["archive"]},{"id":"jxl","file":"rapier-jxl-1ba0de111fbb00ec.txt","bytes":76714,"sri":"GvwjH/jgR+r7YqLyySFC/7uclnLvjScju5RmeALlQHOAzHC5jrSVUuokQAXrQ51R","release":"1.3.20","needs":["archive","partshared","largephoto"]},{"id":"convert","file":"rapier-convert-ebad110f1046857c.txt","bytes":10962,"sri":"WzlFRoTBXRCG1SxXHLatSnGm5/pJjMXhm9g8Ipy/iEXqfZX1ZeBcSvqk0OtHcbEs","release":"1.3.20","needs":["tables"]},{"id":"diff","file":"rapier-diff-14d94dfc853d2424.txt","bytes":20696,"sri":"oATVMdxX4BukyPfKKUekEjQ/Su88A7B1C2bVXvuRfyVE8Uxtc/tRMTHugo8WrNDW","release":"1.3.20"},{"id":"review","file":"rapier-review-675f4a548b04e4aa.txt","bytes":29803,"sri":"Fi1I/MnxsbrDxyFbTKCwC7fPAt1JsC5NzVXq9NfivplqVxDvG6R+BoSZPoVKEarW","release":"1.3.20","needs":["diff"]},{"id":"print","file":"rapier-print-92babcf02271be7f.txt","bytes":24189,"sri":"UfkDnHHfqPqQvUeXnKTZNO6o0d3/Vw7SB4wvlwFTwrMeAWzwCv5gv2Cpi8SvYoSD","release":"1.3.20","needs":["partshared"]},{"id":"word","file":"rapier-word-137241b27bbc53be.txt","bytes":111125,"sri":"wG4dooL7BB4WBQCV/I8xogfsi1kFg3ecnWUug7fkpthPdb9i2yL8BtrDERVQvdhE","release":"1.3.20","needs":["archive","diff","tables","review","print"]},{"id":"pdf","file":"rapier-pdf-94a19cf26e25e9fe.txt","bytes":12339,"sri":"l89wxCY12LcidUjVJoLFXDTggVNN6bbbQjuCHc1YQJY42xyFKBKAOeRsmib5GKhs","release":"1.3.20","needs":["tables","partshared"]},{"id":"ocr","file":"rapier-ocr-d82c76acfe2d0d05.txt","bytes":35969,"sri":"XP73T51JcjXzRHWG6ZccRPzQUfMwMnaLcO2+m11BGZn8M+II9F8BD3w5V7nGVhMZ","release":"1.3.20"},{"id":"trace","file":"rapier-trace-65e4a83df60254fe.txt","bytes":30399,"sri":"I5DPGZpbakpx80tidInBr/4RI3a0tgKOhUiqEOCdVga1lv2Z8V4xyZsNWq0YeEFC","release":"1.3.20","needs":["archive"]},{"id":"diagrams","file":"rapier-diagrams-f89cf29bfd160f49.txt","bytes":6863,"sri":"CTJK3uxcD4fAXtotzsL+s5JXI6JSmSjnb/bspHt/bvKNJMMtdEM0PjsaSHwZhEKm","release":"1.3.20"},{"id":"diagramtheme","file":"rapier-diagramtheme-27f5890e53f2629b.txt","bytes":7555,"sri":"7TBHJwV9YEX1QhY6v1uKKuO8AaPMS9WOaCtgQ/fa/y84fvYau7c3spwHTc5w6LPF","release":"1.3.20"},{"id":"jxlcomplete","file":"rapier-jxlcomplete-03917a8ea35ede86.txt","bytes":994750,"sri":"c2MHn9XC7E4mZScs8gS3H6+UN1r5r7CMdDZmGvgbFi0wJPYEnuDJPWk04PI1hliE","release":"1.3.20"},{"id":"mediabunny","file":"rapier-mediabunny-7202631a369e337d.txt","bytes":174327,"sri":"Q42GF55kz5x9i7BPrjbvXkGVZP37jFS+G8RTKNB+/1ari+QEcUVEHXkmjDQBbjFJ","release":"1.3.20"},{"id":"jxlmax","file":"rapier-jxlmax-18fa5a3e37efa842.txt","bytes":864645,"sri":"zsvupgUW87jFXg3SCVFMtfR9JlqFmc1HveJL4U1W/ncDoiZQDoL1ZgSaECBxZjS6","release":"1.3.20"},{"id":"jxlscene","file":"rapier-jxlscene-abf0e152711a0ad2.txt","bytes":6065,"sri":"Oc2kpH6iI38UVC8g+CTYakGA65jXjL9YNP171+g/Jsch+M/8vzXYA4El6HvLqKdL","release":"1.3.20"},{"id":"jxlexample","file":"rapier-jxlexample-b5e3946b90186773.txt","bytes":2662278,"sri":"awc8pegbiH/ryuaJQCESKwoKWMkWWXE+FfDibbOUjIpkS5Ggb42mEbLjnXWsV3lz","release":"1.3.20"},{"id":"jxlclip","file":"rapier-jxlclip-d42595b47f322f18.txt","bytes":535608,"sri":"YMjfoWQNJThTSHEc21jQ2uh7zhWDrKKqnh5j38vIqwlE0VW6IM5OBDJAKrjC3yLP","release":"1.3.20"},{"id":"jxlglitch","file":"rapier-jxlglitch-d4cce3d6fcc72fd7.txt","bytes":314527,"sri":"OeBXaHZJrto9vcuQeVsaZ7GBRpGfCtoyORHgT+G6xJK+8N82ZRzQXdno84Cu1PaS","release":"1.3.20"},{"id":"jxlbig","file":"rapier-jxlbig-ce5e6a2c99daa0f0.txt","bytes":836633,"sri":"WM0PwhU20LQkkIOxqrtdQXzftbNBi7U7HXiUzemJByQiT8Fb5lqc8zf/v2c7hkyp","release":"1.3.20"},{"id":"canvas","file":"rapier-canvas-8875bc5dd95fcf7e.txt","bytes":379375,"sri":"c3T7mpC1FPzmfZTdppTxLYO0kJBjQm7I+zAqqrNYn1k+8Kk349jZAM9P8674CIVZ","release":"1.3.20"},{"id":"watercolorpage","file":"rapier-watercolorpage-31ab121914d85c73.txt","bytes":2327,"sri":"gSvHDgNYHqt3GCgqoGG1qZb1+7TvwXS5Y7zXnaW6D+LsFxW69z5QL+o52siYVCV7","release":"1.3.20"},{"id":"mathview","file":"rapier-mathview-5bc289e3d874d957.txt","bytes":5567,"sri":"dcgMiv0DYZR6JRR6S6tIX5EUzxuQvc9OsJZKkMq2yyefHWTnmpD8YnNpTTwojnAJ","release":"1.3.20"},{"id":"keystrips","file":"rapier-keystrips-591fa06170fa49be.txt","bytes":3485,"sri":"NQN0XsXnxPIBA9EaPPv93BQg3XGiFWu9RDFORZ3Ap6p65up6gdRnMjkS9Iii0Ds9","release":"1.3.20"},{"id":"speech","file":"rapier-speech-346a2ef786dd7035.txt","bytes":2797,"sri":"WPy+6gtAYZVkt1caHKA6IDSEGYl3sawqXQLdINylU5tW0g3m4oh81gOpVJq7hxgY","release":"1.3.20"},{"id":"find","file":"rapier-find-eded31e7cae7b40f.txt","bytes":11941,"sri":"/Oxd9bhVRg8zpIzbng9j3DeGjS9gmlkq+shLArdAu8eR2cBPIVeKya2mOTPiBjiK","release":"1.3.20"},{"id":"fonts","file":"rapier-fonts-35da6dcd33013b87.txt","bytes":73956,"sri":"4hMsiLiTsBXhHnVhkehY+g1wZekWLJe3l3+AzTR/tnXzpboYmzbH/wUdWgirs23M","release":"1.3.20"},{"id":"listen","file":"rapier-listen-b49f35cf803e1a8f.txt","bytes":4806,"sri":"dYjpIQN6ItG+5mI7Q9dOhuCiYabCBkgf08YiTmKYJRMyBigFCzqXGf+jy2AU080Z","release":"1.3.20"},{"id":"notes","file":"rapier-notes-5bf270c535c63144.txt","bytes":615390,"sri":"tevMW5/tSUcROSjkk5cRGlYSvTLuRcB1k0+23jGniSxXFcaAl+VxdHTn0aqFrOaE","release":"1.3.20","needs":["archive","partshared","listen"]},{"id":"agent","file":"rapier-agent-eb6e597c2f8a446d.txt","bytes":223731,"sri":"bT0uEU4hjXQl5eOAEMZmizQhCIhtsuHU4T7ldXFzDeOHu2t4RNXhMg6zCRSuYDTv","release":"1.3.20","needs":["partshared","diff","review"]},{"id":"compare","file":"rapier-compare-a53ad932c3355c76.txt","bytes":18888,"sri":"Icn++aEBtQD7IpR1xLSxt0EryzxI9Am/DuDZQN0kBuVHAN+IvTG7Nfw71MGX3Wr7","release":"1.3.20","needs":["diff"]},{"id":"share","file":"rapier-share-c3a1419932287614.txt","bytes":61263,"sri":"8kzT6M+llj7w4AT7JcbOSqKmUciqYoJKLEuK0Ytkdba56hiTIt4LmIo9S9Is6dsa","release":"1.3.20","needs":["partshared"]},{"id":"sourceview","file":"rapier-sourceview-411f5f8610c6b54f.txt","bytes":9076,"sri":"T1XOJdjJHGWxc7g/P7nV43sAY2HRjrtYNdin3/r7C4zsGPc1QZmtyUpes19njcfv","release":"1.3.20"},{"id":"embed","file":"rapier-embed-1188173bd8434586.txt","bytes":18406,"sri":"9wm2C6JHFedomFfM22RJw7eju0sIzyhbXDppr9KOXmBDXrHqIeaGwCOOpeo5/5Mo","release":"1.3.20"},{"id":"navigator","file":"rapier-navigator-9894bb1a1ff2487b.txt","bytes":15590,"sri":"3Ap9fzgJ6i2PnUoS00Wwh4TzTDS56EMDoLRoPFeEjXKxHn7YPH8gMFBNOHtdhjdw","release":"1.3.20"},{"id":"signature","file":"rapier-signature-96ce34602ff4013b.txt","bytes":126181,"sri":"TVPrVQv4vNxJgbkvfIvow+tuKWd+Lm5eH6mu0K9Z1ziLw062uXiWQIxmn571Q9Z5","release":"1.3.20","needs":["partshared","archive"]}];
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
