
const CACHE_SCOPE = self.registration.scope || new URL('./', self.location).href;
const SHELL_CACHE_PREFIX = `rapier-shell:${CACHE_SCOPE}:`;
const SHELL_URLS = [
  './rapier.html',
  './manifest.json',
  './icon-192.png',
  './icon-512.png',
];
const SHELL_RELEASE_SHA256 = 'd95a2818ecc26ee3c00d331203cf6d52d5f85298b9f1b2825bd61a681320aff7';
const SHELL_PAGE_SHA256 = '113a9d8e29cd0709d419f0c36d0782b0cfe323da46fe5d6dcd70915bcf8db97c';
const SHELL_BOOT_ID = '90ff53cd77810ef9c6c693ee50b31a3f399d589668a5e7c9eb1ac2de0cdf3dc8';
const SHELL_DOOR_SHA256 = {"/":"4de6fd736961e5f28c60348338723394c4945bcb80dddf7703131ed66ad17c17","/privacy":"7bcdf944145d6a27231667b16f5416dbba6db0216bb40786e39f659986f5b8ce","/commercial":"446990e1c0087d0c0e1b80f5e28321ec41c804df58e193b326bbbd7c61919eff","/notes":"41b1a9ddafcfb3f158ffe71d8885afc0f703f9334a3e1d6eb2cefe0575cff09f","/draw":"7e5e7c8b45be4d45bfed175df9a19a0c5f512570e164d9845052640838b652fc","/watercolor":"29e1168355354cbf32390ba395b932b13b9a85c8f0609c63a5122cf0d858b588","/signature":"9985c5d3b3e143f366f591a5293f17582da8c91e653d01d72468bd936bb8e63a","/paint":"56fe0ca6d6c9a202f1c90b043ae55c5f637ba6cd9630fd831ce31fb770b62a68","/jxl":"54d1790c774c839072fcb24cbd82a7b3685f74c0eb8ed1279a77ad2704f78161","/diff":"cd03546e0bd5f9295f569f5eb235a22c8e4e20e02b129d268cb217a7b29e649c","/convert":"c52c0aebc2b9d5f6928bd51980bdf6a0daf1ab4c2510aa3fdbde36f3eea2284e","/math":"a33800729e6fad749cab4002808309d22fe35258b2f1431e81867a51b50dd07e","/markdown-to-pdf":"85c2a14ad69099e67d038a2dba38f930535c80158b8d9f79f929466a9f947132","/markdown-to-word":"8b7b6134ddc84200d1196285d48a2a7e8db645c3d5dd46690153909474547837","/word-to-markdown":"f7bbd92b6f6abf17152de17c292b9c03ecc79119c883f776c73349e359c05850","/pdf-to-markdown":"462e339210b6e28254f24af241ed96a475014a2a9a8e973d354f54f083e921e7","/diagrams":"9d0fd38212fa049b64b094108891f32f61d1a0dfbe7654a45557dcbafacadada"};
const SHELL_SITE_PAGES = ["/gallery","/svg"];
const SITE_PAGE_CACHE = `rapier-pages:${CACHE_SCOPE}:v1`;
const SHELL_PARTS = [{"id":"acorn","file":"rapier-acorn-b0a23b7c0f0f677d.txt","bytes":30336,"sri":"Uzm+EJJHjnRWW9OQItE7lbY8cBFAm0IPTPli1V5frsO2+8lEqTS6v0jcvR/18tZr","release":"1.3.16"},{"id":"structure","file":"rapier-structure-80ae78fb93b52848.txt","bytes":18691,"sri":"H6i5bvIp6+Cy0NF09E83vFSvRxDcI4T+pM2SMLrr9yPR9P+vbWlu4hfjE+tC4gdN","release":"1.3.16"},{"id":"sheets","file":"rapier-sheets-cb4cd2a2541f4845.txt","bytes":20654,"sri":"8+h0gvVqByHbDwqDoWBQST+tSYY/1EM0QAd9MKW5v9pJn4evt845X2FxBP/klQLE","release":"1.3.16","needs":["partshared"]},{"id":"document","file":"rapier-document-5a58407a7a93783e.txt","bytes":910017,"sri":"Y8BGXseP5bCC1YwSrPH63LJAh37l5zUsTSbynijscSFgU6p37L4d1qfJa24yf+nq","release":"1.3.16"},{"id":"tables","file":"rapier-tables-b03222e159989798.txt","bytes":18792,"sri":"4XtpRE7v2bZ65LZ4LtP1+9YAxu++MszlHEfULrLYhkPQsHsJ9w3Sbp5jH78N3/1h","release":"1.3.16"},{"id":"paste","file":"rapier-paste-93dfe06ddbdfd31d.txt","bytes":18329,"sri":"ZNL0Hu0Qu9r/X3k3hKKy2ygoVWHR6azEX8gSw5tFBDlyVH7ziqD7DeL63HV1+aK3","release":"1.3.16","needs":["tables"]},{"id":"imagetools","file":"rapier-imagetools-8e2f200db26857e0.txt","bytes":12408,"sri":"ShwupPgMba7Hc0VppYJ67/1bblwAwCA+YSso5cNV/Wi6c7IaU2HriscG4U8M7jv+","release":"1.3.16"},{"id":"zoom","file":"rapier-zoom-e940d6b5a3792f04.txt","bytes":4844,"sri":"+X9QosrAOO3MNMzyQaHrD+lvS/fI0s2ztYPCDLa6Sv2DSaX8bziLp6EPfUO1inuX","release":"1.3.16"},{"id":"partshared","file":"rapier-partshared-b78d51cfd5c994e8.txt","bytes":62625,"sri":"yDR0Xd+YEh3nWfR3RU5vqlt8vfeCXAJnjbDdSzYYceJsqiHaKe7V3X6lgNQzQtZb","release":"1.3.16"},{"id":"presets","file":"rapier-presets-8d8040c4e1482861.txt","bytes":252971,"sri":"mQIG1K0hdrvWEqtmBefAV2BxgNkIs1bxQ4sHjK/O8odkGwhUSZ3xBBOHuWO7MsA+","release":"1.3.16","needs":["partshared"]},{"id":"pen","file":"rapier-pen-d8c3efd9fb095f35.txt","bytes":11673,"sri":"/yta2o/50Pl1QeB+Pce/xkTCNY9Hc3XtuV46cU3RCrQLsZVq7JNtO3+6EAmF1D+t","release":"1.3.16","needs":["tables"]},{"id":"drawing","file":"rapier-drawing-e298e2b565dd868a.txt","bytes":489330,"sri":"qU0GD3ew8yw5iB+48yhAh1L6l5BtpdwyavUuRVApbDyuiX/V49u9rnbWiJfkwfiA","release":"1.3.16","needs":["partshared","sheets"]},{"id":"archive","file":"rapier-archive-d4b4b460026631fc.txt","bytes":10851,"sri":"rPzUGchyyVQkHzEbK1TsD9azPRpS//y+YFQvIAvEBE7M/dYLCnDW97bla9jda3xY","release":"1.3.16"},{"id":"largephoto","file":"rapier-largephoto-a6901ba2c68c57d2.txt","bytes":17246,"sri":"gbTNT/EziD/nm5ahk5/ip8qbJ457mVJ+huafhq702mU7ITqHndmScQnol0QlpjjC","release":"1.3.16"},{"id":"jxl","file":"rapier-jxl-0dd485eabdb594e8.txt","bytes":75237,"sri":"QBiFJS3xO8x8i6lUbVKxEnRKLM04kWr6SiGR6EhUDPI2Z+0MwtkGu3trULeFYCF+","release":"1.3.16","needs":["archive","partshared","largephoto"]},{"id":"convert","file":"rapier-convert-0e54dda47e35b48f.txt","bytes":10682,"sri":"d26R2jks1MjVDpAaMd+j8CsfxMZgchA1IHY+KIiwhweIl9Nsjl8PenFWBt4W0L8P","release":"1.3.16","needs":["tables"]},{"id":"diff","file":"rapier-diff-064806d18f414eb6.txt","bytes":20647,"sri":"qGPvMcy5jQX9RrkS1TWH8zfkYXeGeyledId0QrilTw4IXvPMEe2GuFit7wYykeqe","release":"1.3.16"},{"id":"review","file":"rapier-review-fc80813eaa295ab3.txt","bytes":29670,"sri":"YpbHA5aiMdk0ow29Y18Rg8hVumyWPXB2L0YJ5OmGbs5jp5uSKAzYu09BXdiSQheg","release":"1.3.16","needs":["diff"]},{"id":"print","file":"rapier-print-cd8355f5532c4b19.txt","bytes":24175,"sri":"4+VApWsccWnunKWQCaUSi6uovTSy77orTqhsDrHmnO2TKgiFgF+ui68QQqQudfnj","release":"1.3.16","needs":["partshared"]},{"id":"word","file":"rapier-word-1d47bdfe739bf4f4.txt","bytes":100492,"sri":"gjYNuseSSNN0sHoo6ioijTT3QLK/Nq9twzIStQnK2fV8+RDgE1qgis0vhGbxsvX8","release":"1.3.16","needs":["archive","diff","tables","review","print"]},{"id":"pdf","file":"rapier-pdf-eb43b05f74eabcd7.txt","bytes":8741,"sri":"rPw7pitaxWPnjh9rshMkAfJdjBf+G45dQM+UdWY2ULkkNjwg6yKrQGs2bSsnvLMC","release":"1.3.16","needs":["tables","partshared"]},{"id":"ocr","file":"rapier-ocr-c1d3a380d45359c9.txt","bytes":35997,"sri":"7VTFHlBHBtVrqX9TBMDAy9mZyF2Ub4h4xDSC39prNrCCOGWDzYyErQlr2YVipZSa","release":"1.3.16"},{"id":"trace","file":"rapier-trace-0349068c94d2660d.txt","bytes":30420,"sri":"DYviZnzcQUjp4Pm8DQ20hTTVMCLS7VoSPME0sB7NqFRVwpvYVQBROLgRO2qL7Pwp","release":"1.3.16"},{"id":"diagrams","file":"rapier-diagrams-0fbd2f88a7e0a294.txt","bytes":6863,"sri":"Y9rc1wjjFCLJPZp7fr9C1YApgGstGZwpvLzcjIFC98EVLyGdsQHbOmMZ7386W1cr","release":"1.3.16"},{"id":"diagramtheme","file":"rapier-diagramtheme-27f5890e53f2629b.txt","bytes":7555,"sri":"7TBHJwV9YEX1QhY6v1uKKuO8AaPMS9WOaCtgQ/fa/y84fvYau7c3spwHTc5w6LPF","release":"1.3.16"},{"id":"jxlcomplete","file":"rapier-jxlcomplete-6ee2334ff6628bee.txt","bytes":995079,"sri":"hxkc4ezpugvj7defOVLHboPwsKgINQhGgbGfIX1aCx5NkfXr83uWLP3B1XBX2Z3I","release":"1.3.16"},{"id":"mediabunny","file":"rapier-mediabunny-db4952012b67cd31.txt","bytes":174110,"sri":"+pjv3XacTDq6RVJRTAtKg1mwT4AL/HIegCJcm0M5/cz+UajaBYD1dqJrq8B623JT","release":"1.3.16"},{"id":"jxlmax","file":"rapier-jxlmax-f2ec6e2db3c2f2df.txt","bytes":863966,"sri":"IB5Jpcq/IYpYCPxdQ4OIGmfb0gflI2gKQCfLFzumdO4O/bR6xXKrrRxX8WHF1XIB","release":"1.3.16"},{"id":"jxlscene","file":"rapier-jxlscene-c3b44a32f533caa9.txt","bytes":6100,"sri":"LLD5IGtHDohYKVTdZiY/dCVh1AKDrFKHiGYn3du3rcyf4467rowH0o5xVvtn9Ahh","release":"1.3.16"},{"id":"jxlexample","file":"rapier-jxlexample-b5e3946b90186773.txt","bytes":2662278,"sri":"awc8pegbiH/ryuaJQCESKwoKWMkWWXE+FfDibbOUjIpkS5Ggb42mEbLjnXWsV3lz","release":"1.3.16"},{"id":"jxlclip","file":"rapier-jxlclip-d42595b47f322f18.txt","bytes":535608,"sri":"YMjfoWQNJThTSHEc21jQ2uh7zhWDrKKqnh5j38vIqwlE0VW6IM5OBDJAKrjC3yLP","release":"1.3.16"},{"id":"jxlglitch","file":"rapier-jxlglitch-70cb055c615509f9.txt","bytes":314681,"sri":"iyTxbKQ22+Sn7keXupC404p503+DIVACFsv4AzkKd1nHy9U820/+Iz7t9BMs9p85","release":"1.3.16"},{"id":"jxlbig","file":"rapier-jxlbig-ce5e6a2c99daa0f0.txt","bytes":836633,"sri":"WM0PwhU20LQkkIOxqrtdQXzftbNBi7U7HXiUzemJByQiT8Fb5lqc8zf/v2c7hkyp","release":"1.3.16"},{"id":"mathview","file":"rapier-mathview-220efabec163acff.txt","bytes":5588,"sri":"JdqF/DMgvH46ZiY0JTazc3TSEyv2DQkEcneHv16vD7Ldk1mSUfynyc6euPmWkbQU","release":"1.3.16"},{"id":"keystrips","file":"rapier-keystrips-bce89870fd992ad7.txt","bytes":3485,"sri":"psftn88ubbgjs0C+TsdDNgJI2ZBE5TKa6CcCe3+lXN49jEzSStlq2iB2eQcJiW4P","release":"1.3.16"},{"id":"speech","file":"rapier-speech-ba213fe77a613d54.txt","bytes":2790,"sri":"bfTVYlAK4wXxAx1aTOa7KD96Q/EEI+h2ScbxYPhwdVMdnpjgOLUT1UU7HqLl/s1O","release":"1.3.16"},{"id":"find","file":"rapier-find-ab87ae6d8eff2a3d.txt","bytes":11885,"sri":"MNVt7h7n7UsbzNusUnYvf0ieU2vGWgIR868n5p2zMf1+FbfP+DA40KOasZ588HiQ","release":"1.3.16"},{"id":"fonts","file":"rapier-fonts-49760f990126dcf5.txt","bytes":73865,"sri":"GFf2B3/b4sg4zl2UXyqo0yxKkpF8GYDTtqS/A8ol3i15tqdUqTnZes/OEhl7FLzx","release":"1.3.16"},{"id":"notes","file":"rapier-notes-80240c02a1581260.txt","bytes":571304,"sri":"5EISjdX7deJOAVvTvzaiST+ZcQfVoPpg0C9NXIPs0lt40JF4FcYcBCGo/jpmMPyH","release":"1.3.16","needs":["archive","partshared"]},{"id":"agent","file":"rapier-agent-53ecaddc90fc7509.txt","bytes":209129,"sri":"QMukkveQ/OWOY7hzBCMKvzZb9RhvZsSa1sIyonZtkRWzLwpLPcVvpWobknWldEQU","release":"1.3.16","needs":["partshared","diff","review"]},{"id":"compare","file":"rapier-compare-a2bc21168737c909.txt","bytes":18874,"sri":"jvA/URYtExgSHXxkfSfNeeDdhfP9enM125svqVzncBmE5fiy2pRZ7FYZuGeTZQXG","release":"1.3.16","needs":["diff"]},{"id":"share","file":"rapier-share-620e33599112469a.txt","bytes":56307,"sri":"l5zOZzZ1eAjNKvBIpWwx4a19Y709PwQx2TIC3nRzdKbNpqbQGiR5pUuuPDEbpmm0","release":"1.3.16","needs":["partshared"]},{"id":"sourceview","file":"rapier-sourceview-73d03dc14abf21a6.txt","bytes":9069,"sri":"PAKK32838sWFEfQbGtaqHCyZ+xi2QlsWjDOEbyEJ8dgKQFfAdzWC7YRtGm10hSpe","release":"1.3.16"},{"id":"embed","file":"rapier-embed-8db3183b7b6d94b9.txt","bytes":18398,"sri":"wlUJB+Ykp/86RINvJNFDfeOKki+6V1sgH7jNaH5mh6RONmvhNOP9R/JZB5HX2CMO","release":"1.3.16"},{"id":"navigator","file":"rapier-navigator-5ae6209334e3dae1.txt","bytes":15611,"sri":"YTnyeKwnImWAISUat9fttJhV+AI5k4Y05KKvGTO0Zp8wgOnmazqXbMkOBxc4zqVl","release":"1.3.16"},{"id":"signature","file":"rapier-signature-82508f21ce6a28f7.txt","bytes":89718,"sri":"LiQyf6DgDHQ43D+y0Cwbwoudr2+1XrMXct27WL29+OFwVWXUCareZqDVcUSt8CXY","release":"1.3.16","needs":["partshared","archive"]}];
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
