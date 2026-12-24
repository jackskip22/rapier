
const CACHE_SCOPE = self.registration.scope || new URL('./', self.location).href;
const SHELL_CACHE_PREFIX = `rapier-shell:${CACHE_SCOPE}:`;
const SHELL_URLS = [
  './rapier.html',
  './manifest.json',
  './icon-192.png',
  './icon-512.png',
];
const SHELL_RELEASE_SHA256 = '3d93105f71a76ca78bbf9c97a86dfbd371e893be00571d790b0271af0caff0cb';
const SHELL_PAGE_SHA256 = '4598848d45d8e215d2063ab5067e07583b61d0dcdf82ae236825576b892453a8';
const SHELL_BOOT_ID = '645b05adecd72236180ccbe18e1abb790dbda25b7fc830e3468a5801aad3c86e';
const SHELL_DOOR_SHA256 = {"/":"c10e4951049efb4189fd714e428d5a03e1d6ec1c3ddb2f7b2af7dcdd0be8760c","/privacy":"817e6bfa4fd1e90d8fabb1398dd94c927f5f46f4837f7fd63db33ef80bdc5353","/commercial":"9d7e5af26cef0ef9faedaf4aa75363eed41a6dbc9e792428886257a7e73ead10","/notes":"dc739d72341ae5637805d41dd64dd8e6fdc98b7a0aa6c404f9002725af2341c3","/draw":"d9a00df92b6525eacdffc0cec36bae53fbc46c6ec19254b44eb2256e403aa5f6","/watercolor":"6533a83ed5e560cc71258f8569c99827eeb44448448763971025b56e78242652","/signature":"20bc345273fd8db0ffa316d8c6866e5d9f9b7b09c5668d621cdffa8b98d19b2e","/paint":"605785898c4f82c9fcb6b95282349eb353aeb530f10305604d64dfa86ded4503","/jxl":"433fa6196e60f7baa06a80f67c10f3754273e3781d76e02bea68d046c8aaf50e","/diff":"9e00576428b2692f847b3d7bf1ec595cf119d4d676ff9cd4960c507077400ea1","/convert":"35ab3ea74785819dc57cb184cf8e9828e9870be4d94ed4c6b16ae127e9303c98","/math":"1e67cca6906ea7001a2b3fe9526fd45b16b9858443788a44b1aa9a19618edba7","/markdown-to-pdf":"28af39e5944c7a0615616cdae19a6e9761fdfc41eb5e1557a9b01bab6dbf5920","/markdown-to-word":"866e49b0f30f3319ef47f91cca39c2bd579a22cfe5580c3aa7b595588c35d405","/word-to-markdown":"96eed0d4bb008eb17dbd041dd891417199d77665b833dcd79bea7a9e44646598","/pdf-to-markdown":"dcb133bab8f77c9aefad673fda51ec1e0d78408d41013eeb3700ef9e34b41aa9","/diagrams":"f989e1199ae7d3f5e5a66417a90b36e2b7b713e8c2907a52e3b81b37da4159bd"};
const SHELL_SITE_PAGES = ["/gallery","/svg"];
const SITE_PAGE_CACHE = `rapier-pages:${CACHE_SCOPE}:v1`;
const SHELL_PARTS = [{"id":"acorn","file":"rapier-acorn-b0a23b7c0f0f677d.txt","bytes":30336,"sri":"Uzm+EJJHjnRWW9OQItE7lbY8cBFAm0IPTPli1V5frsO2+8lEqTS6v0jcvR/18tZr","release":"1.3.15"},{"id":"structure","file":"rapier-structure-b4391717b1eb845e.txt","bytes":18705,"sri":"pq0L6kOYDwk6tDxK6yXzmzyPosVL4CFGobya4eUL2y5M0cro1jtn63VgMTPliydw","release":"1.3.15"},{"id":"sheets","file":"rapier-sheets-fe4fa884705e5dbc.txt","bytes":20598,"sri":"Y6EVrcp9qootXGfweuR6k0cCbNlut3TeqoZ1J7KbJfaolVllomPcFLUiSsdxc5wn","release":"1.3.15","needs":["partshared"]},{"id":"document","file":"rapier-document-035935c408a4a149.txt","bytes":909580,"sri":"5VQn/8UKiT4BagGbBcGxiXY+xhEgv5dFSWtcDJVkDQxGrpE92VLpMatSQ4mA7RhP","release":"1.3.15"},{"id":"tables","file":"rapier-tables-92de96610986cb76.txt","bytes":18428,"sri":"OzW5Yuxd+ZxjXhJI2yXkBnF1tBTduHFNIbCl7bSyA0XYxlPZjJGRRkatCqIz9Sei","release":"1.3.15"},{"id":"paste","file":"rapier-paste-9fbe45d179dda397.txt","bytes":17930,"sri":"worbrwUlDaWV0Lqj4Qyu51Ppp/+N/m/J05wUmi3/GOJxSK4aZj11WEIEl6bfkg3d","release":"1.3.15","needs":["tables"]},{"id":"imagetools","file":"rapier-imagetools-31bfc1278f4ca3eb.txt","bytes":12023,"sri":"5+77E3v/CXBEq416i1J2wyZgCHmjFrH/EjCgaKKJ22AyHbNhxJhCsusJHJEVPm/q","release":"1.3.15"},{"id":"zoom","file":"rapier-zoom-13b327b2fee9a551.txt","bytes":4843,"sri":"WAIi4hg/VTGLn5gH8EPQnsfTMKYeDmUNeDGbUR6MIORiHO0M9zTcY23NoB5SmS3I","release":"1.3.15"},{"id":"partshared","file":"rapier-partshared-2764a21d911f2b18.txt","bytes":63626,"sri":"4Q19v6l55tzx6CRko6FQzozQmSCE0XBJeE/fLBlZzmtdqWYJ+3gCBRk54Tcd95CM","release":"1.3.15"},{"id":"presets","file":"rapier-presets-4249fef92fc8492a.txt","bytes":252887,"sri":"pmkWnMTl/M6eBpv5CWRp6tp8PRiFleMeuXwcUvzXOhpgIGQgET+9Tp/2VfCRdfNt","release":"1.3.15","needs":["partshared"]},{"id":"pen","file":"rapier-pen-04392c4f4d279d2e.txt","bytes":11687,"sri":"mrOnnZ6+T4ZUtpZ38rhEfuawwfzB/qxnog/mWI9kPAsY/VO05A5EYjyLZAbv7QHm","release":"1.3.15","needs":["tables"]},{"id":"drawing","file":"rapier-drawing-3415bbab7296a76e.txt","bytes":488560,"sri":"LXaOLq+hw2HGgUDsN/1+Ww4VxcpYyvzSrNNB6D73ZcB7hVO64+nJpYGhwmQEaiSC","release":"1.3.15","needs":["partshared","sheets"]},{"id":"archive","file":"rapier-archive-d4b4b460026631fc.txt","bytes":10851,"sri":"rPzUGchyyVQkHzEbK1TsD9azPRpS//y+YFQvIAvEBE7M/dYLCnDW97bla9jda3xY","release":"1.3.15"},{"id":"largephoto","file":"rapier-largephoto-3378a40993ce9a3b.txt","bytes":17204,"sri":"14qVt738LsUzQFHZvPm52ijW2GdtbjN2947xlISkiulaUY+L52/exy6aWj2V5Q4n","release":"1.3.15"},{"id":"jxl","file":"rapier-jxl-bb2bc3782a3b18a1.txt","bytes":73473,"sri":"agsMRePpcn9+2lLso7tcvizR34biBm397wiz4u7Pf4yIqJKWowQidXTrRUv4G4hs","release":"1.3.15","needs":["archive","partshared","largephoto"]},{"id":"convert","file":"rapier-convert-2e5f890bfc65ad55.txt","bytes":10696,"sri":"Jy5lqxtF6J1HcZbebFzIF2hlcaGPvxRSpqb2QpOEmi92muWf8FSlbwW7LGCA8mEB","release":"1.3.15","needs":["tables"]},{"id":"diff","file":"rapier-diff-8c232f5bb2a1d46b.txt","bytes":20668,"sri":"jsheuim5IdhTWa8tdHZtAv/kKl/xLDhp2bd9N/bUUtLAqfXOueWyjxya7b1vg0h5","release":"1.3.15"},{"id":"review","file":"rapier-review-c432ede0168df7dc.txt","bytes":29299,"sri":"mme3eCBBtBjBQ9KG4Ugy2c8l5KBcV8c+KlPGnOaC1hzEvdMnTeYgNSY1giqu2P2t","release":"1.3.15","needs":["diff"]},{"id":"print","file":"rapier-print-2d1dce827298bfc2.txt","bytes":24119,"sri":"z8EmfU6lq/vAyv3roqCUP6SapWpY3xGUuwUcngyl62zq4xMErkZre3Njak6vBmzw","release":"1.3.15","needs":["partshared"]},{"id":"word","file":"rapier-word-2bb0d9b94760eed8.txt","bytes":99582,"sri":"IEiSdgqtCwBHcmUkvvPi6RDlD335YK0jLCovippCEVxCf1avPUi1HsYr9n+J2yvK","release":"1.3.15","needs":["archive","diff","tables","review","print"]},{"id":"pdf","file":"rapier-pdf-f4beae0bece5e194.txt","bytes":8741,"sri":"gBj/ps3qW8aSMp4VchA1VzptbLSwLXTwNk/Bx40BNFljpdvNQ9RAGkF6mes3Pnux","release":"1.3.15","needs":["tables","partshared"]},{"id":"ocr","file":"rapier-ocr-6a73bfb0068a1f5b.txt","bytes":35997,"sri":"QmuGCMKRk/rHI9kH6lf/8NTZ8oBfX+ZS0BzvQn8LoS7nBre8Rn5u1PbBZi0VFNd7","release":"1.3.15"},{"id":"trace","file":"rapier-trace-0349068c94d2660d.txt","bytes":30420,"sri":"DYviZnzcQUjp4Pm8DQ20hTTVMCLS7VoSPME0sB7NqFRVwpvYVQBROLgRO2qL7Pwp","release":"1.3.15"},{"id":"diagrams","file":"rapier-diagrams-aa538cbb15359551.txt","bytes":6849,"sri":"0viDiK/28MWAfdR6Fblaypiy1ytt7lRviE/LxfHCvtot3I06TUNCsuCYLvN3m2dP","release":"1.3.15"},{"id":"diagramtheme","file":"rapier-diagramtheme-27f5890e53f2629b.txt","bytes":7555,"sri":"7TBHJwV9YEX1QhY6v1uKKuO8AaPMS9WOaCtgQ/fa/y84fvYau7c3spwHTc5w6LPF","release":"1.3.15"},{"id":"jxlcomplete","file":"rapier-jxlcomplete-47be9977382f80b8.txt","bytes":994575,"sri":"YtdzkJCXtMcGbfM+HaRcFlJGWLTDC2EOPTO5mgMXbEtYV2Bo8sYOj4JVoLcmoqGq","release":"1.3.15"},{"id":"mediabunny","file":"rapier-mediabunny-db4952012b67cd31.txt","bytes":174110,"sri":"+pjv3XacTDq6RVJRTAtKg1mwT4AL/HIegCJcm0M5/cz+UajaBYD1dqJrq8B623JT","release":"1.3.15"},{"id":"jxlmax","file":"rapier-jxlmax-bb06e06b826f23b4.txt","bytes":864029,"sri":"Tzq4wwKZBLuQ7U2BEbyhqBbb6qyZYCgtSeHq6S2iSrUmHecTAr3Rm28gb5zGBrzQ","release":"1.3.15"},{"id":"jxlscene","file":"rapier-jxlscene-79a04f9498c4d043.txt","bytes":6107,"sri":"kHb+ezKAWib0xo8OLaYjktsr52rgrzPUXkPKoddWMT7P0M4Zyn/aA2VnhlmDbUMy","release":"1.3.15"},{"id":"jxlexample","file":"rapier-jxlexample-b5e3946b90186773.txt","bytes":2662278,"sri":"awc8pegbiH/ryuaJQCESKwoKWMkWWXE+FfDibbOUjIpkS5Ggb42mEbLjnXWsV3lz","release":"1.3.15"},{"id":"jxlclip","file":"rapier-jxlclip-d42595b47f322f18.txt","bytes":535608,"sri":"YMjfoWQNJThTSHEc21jQ2uh7zhWDrKKqnh5j38vIqwlE0VW6IM5OBDJAKrjC3yLP","release":"1.3.15"},{"id":"jxlglitch","file":"rapier-jxlglitch-6c1b47f99529ba7d.txt","bytes":314450,"sri":"ZmFLgJdUUl4fMkMihBZckno7sy9f3kc+qp0/nnr80dSJwgbkCy7X8Zdds+Yx5QZe","release":"1.3.15"},{"id":"jxlbig","file":"rapier-jxlbig-ce5e6a2c99daa0f0.txt","bytes":836633,"sri":"WM0PwhU20LQkkIOxqrtdQXzftbNBi7U7HXiUzemJByQiT8Fb5lqc8zf/v2c7hkyp","release":"1.3.15"},{"id":"mathview","file":"rapier-mathview-cef69979f66f1848.txt","bytes":5581,"sri":"W1/PU3cCKyYP23b0DKGKOOrpSlVaLhceJs2cHNfoz49fklrzdYJx17U/O6kVJuB4","release":"1.3.15"},{"id":"keystrips","file":"rapier-keystrips-16ab9cb0f116e116.txt","bytes":3485,"sri":"ESHKYJmepbQFA3mmcf4ONuLSxQyJLsSqayihNZObV4I0zDVFx0BgJ/vD81F5f+7w","release":"1.3.15"},{"id":"speech","file":"rapier-speech-7e01c4616cdd8f47.txt","bytes":2790,"sri":"J1SVB52q5odyc95fmMx8XflSS5R46mgMfA+q0JgQra7hQ/nryTjg4iq+GLYef2Eu","release":"1.3.15"},{"id":"find","file":"rapier-find-14104539d06e1f54.txt","bytes":11850,"sri":"nxKtgt3WtYCYY3Glg9vGkuhOMfGwnieQv9WyMwxFSX/jAKC7kARduzs/mXjEezH5","release":"1.3.15"},{"id":"fonts","file":"rapier-fonts-638511760fb18142.txt","bytes":73984,"sri":"hbZq/OVzet2rM0iqk3JAyPckE4aMQOvVhBcRVp1di0czl5Tl5AwZWtrhKjOPBXKF","release":"1.3.15"},{"id":"notes","file":"rapier-notes-942407354772cdf7.txt","bytes":558564,"sri":"qMCJryt45jQsc6/N18ti80EhIF3SZ2V37m9WqH/JqNrpouuMUQdoXb7SzZclF7sO","release":"1.3.15","needs":["archive","partshared"]},{"id":"agent","file":"rapier-agent-60880110cc3df760.txt","bytes":208205,"sri":"QsUOU2ZoHzg5fzYWSj0V2Fd4DuLm4p8NnXnm85tsLulWtMq156N/tHB1pyZfPFjT","release":"1.3.15","needs":["partshared","diff","review"]},{"id":"compare","file":"rapier-compare-811192b8df2552a8.txt","bytes":18713,"sri":"J/Uv7+UetH4MQgMAnMuHHjLTV//lYuN+4X/QfoFA6967E9lOQ+fL2Cydn6vokvPT","release":"1.3.15","needs":["diff"]},{"id":"share","file":"rapier-share-7fc24224131f403a.txt","bytes":55866,"sri":"iY8LryPT1i0vZ66NV1QkfR3rcJZhjOkabioNV/egAxYAO/LUJsTVtGUaXWF5S7q6","release":"1.3.15","needs":["partshared"]},{"id":"sourceview","file":"rapier-sourceview-6c9cbdba9c19ff0a.txt","bytes":9062,"sri":"n5VFn3PbElgNO2CsN8KEpfUy8gWVK6HxZ6ZEayS2DM818DVMTIgZxDHKjSdr583K","release":"1.3.15"},{"id":"embed","file":"rapier-embed-26e191c225a92f33.txt","bytes":18363,"sri":"epU53LT3CPz/XM9KTTGzSeULE01V9yXtUkRXP+D3letb5lJ5TQFVApIEqwC1Y+el","release":"1.3.15"},{"id":"navigator","file":"rapier-navigator-0040c2685a8e7b65.txt","bytes":15394,"sri":"w6gziFYECUI1z79N3o9qLYWIsBuA/E/8b7uyS+sSisYnptV9tG/v9H7AiZ+fPPBh","release":"1.3.15"},{"id":"signature","file":"rapier-signature-6bf709c9f0199f83.txt","bytes":76691,"sri":"n/pKoj4wK9GWA/bajgBjiNzpnzoVYAbXc93a7zHyUKllIU8lGAkx1CkA0lJMyTbR","release":"1.3.15","needs":["partshared","archive"]}];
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
