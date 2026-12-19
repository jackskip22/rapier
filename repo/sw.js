
const CACHE_SCOPE = self.registration.scope || new URL('./', self.location).href;
const SHELL_CACHE_PREFIX = `rapier-shell:${CACHE_SCOPE}:`;
const SHELL_URLS = [
  './rapier.html',
  './manifest.json',
  './icon-192.png',
  './icon-512.png',
];
const SHELL_RELEASE_SHA256 = 'b3f911b3713b615edcdda55b7817b733d115e735ed3fbd5a95d2cee8b8ca76a8';
const SHELL_PAGE_SHA256 = 'a6c820d1574a2f10cf22701f68f843e81c3d3e77f4a4f21eb1345d910617a8aa';
const SHELL_BOOT_ID = '49f881ba129d073bfeb19199a869f8e8e6ac776ae2430093a88bf17f76ce711d';
const SHELL_DOOR_SHA256 = {"/":"fbe97be1e69b922e6904f32e677662f8416da3ab57db35df2e5b16f58f5dd8f9","/privacy":"a4bb6ae6c61123967ffa227c2a23f1f1b672c447004e87b8fb128539e2ca265e","/commercial":"e8ff7a355de069dd74f6d2758f78ed9fb1027a0ee98273de5fcf25b5254f3aac","/notes":"ae2681212091a839c88ede48e1915a42ad05ee4060a31556ebc4d282f999e90f","/draw":"3101b0304ed16c583e648b50972d64293aec712cc8110a1541c208c1d465b409","/watercolor":"e3a2bfdb520c52eed63e6f2596e283adf1d0ef986e2fecf86132287c42101240","/signature":"637757219430ff09b2abf8fceb27d74be7c3c369f47cd1b5752caf7c67f36e77","/paint":"64e4e451b8f53e3189d0c98746b5a0ce16cf3b03a670a481aa5fda9ac6ecaed1","/jxl":"e195a3643b00f1958164d1f0046b113e2842fcab4ec9740e78644a739965ccc4","/diff":"acc656a3f27302a828896e0f3bbca969801978c86461c9d30ce46bebcdf79ec2","/convert":"66bd4a61a4d8273ed0337216ef6c5719a56f9601abec279d62415d060db0f7be","/math":"87c54776a8350c1c5f40eae81a721c6961a732c37faf161f929e72d0a18dd411","/markdown-to-pdf":"0cc60226534786545d1416958f259b388691abe753ff79fe476126ec09dbd0b0","/markdown-to-word":"7e69faf4ccca295b566070922450a7e671530bb496070e175aa858fd6208ac0a","/word-to-markdown":"4a30b049450001beca6f47be327feec52897a9880df84962755bd162f1d1930a","/pdf-to-markdown":"8aab9aac0b91ce4b5af3bb5bb3e03964fee3a23d78d8b66820dc9f63d348077b","/diagrams":"e1bc17e7bd5201e1a6643ff66ddf8b5b9d52f66062c493135757096b7d204b74"};
const SHELL_SITE_PAGES = ["/gallery","/svg"];
const SITE_PAGE_CACHE = `rapier-pages:${CACHE_SCOPE}:v1`;
const SHELL_PARTS = [{"id":"acorn","file":"rapier-acorn-b0a23b7c0f0f677d.txt","bytes":30336,"sri":"Uzm+EJJHjnRWW9OQItE7lbY8cBFAm0IPTPli1V5frsO2+8lEqTS6v0jcvR/18tZr","release":"1.3.13"},{"id":"structure","file":"rapier-structure-29599c10203508e5.txt","bytes":18677,"sri":"jFUr8QBWd6bd9gf1RJT0W+XzDbza7/NMYvPbSLj4HosDfhibDdbuqDr4rQZ8ZZ5W","release":"1.3.13"},{"id":"sheets","file":"rapier-sheets-ec0b17af19ef1053.txt","bytes":20563,"sri":"yc2FTQKww74eLM9Be7CYk8sAkrbjtU5MAE4ekXH7AVG6+FozxCyErB3LdTtKUkbw","release":"1.3.13","needs":["partshared"]},{"id":"document","file":"rapier-document-cca7f71d9d399e24.txt","bytes":910017,"sri":"FUnPwI99N8EQ/WX9UfI24HRMNTvL+GToqwfJWYiD7xmvQOvNH6g1lnAVZKWQM7vS","release":"1.3.13"},{"id":"tables","file":"rapier-tables-04b9e6b4f1a6565a.txt","bytes":18400,"sri":"8g7DPxlcv7HHGKegaOwEhegXbBzbA+cacwSCMXVQaKlBfS2pKGidO4FEPdQMoWCb","release":"1.3.13"},{"id":"paste","file":"rapier-paste-4142b0d15b7ef852.txt","bytes":17902,"sri":"qnpr/DNXnQi5ntfyEdtC27E/69j/rPGNpZfetSCnZXrOxiXwfk3/Xs2S+LorIz4R","release":"1.3.13","needs":["tables"]},{"id":"imagetools","file":"rapier-imagetools-5d552bb372c6370b.txt","bytes":11967,"sri":"dKgKXN3IkZpXrVM4pTm/4VqU/2RrODt8p7lhYYXuwdCYWtjbMrPUtXHsVrAdkQoR","release":"1.3.13"},{"id":"zoom","file":"rapier-zoom-cf999237f7572b35.txt","bytes":4843,"sri":"1T3xt8WW5ifgeNFfAC7dA7Urah8it+7znc2eMCUR6+QQE29WYmsDHrfG6FkGbSoK","release":"1.3.13"},{"id":"partshared","file":"rapier-partshared-a23fe8f52832d398.txt","bytes":62968,"sri":"r94pgRC2mI1L3N5xofLsJtzQTVAAT6fyOhDJuIK5wjgZO+tXHKmACx4OqzAgrJko","release":"1.3.13"},{"id":"presets","file":"rapier-presets-b2f240bf1a7a16be.txt","bytes":252901,"sri":"QziKy2awkkNKwSzYgHfjDeBXWOFwfz135z/KR0mv5LhgG3X+gUV9VBnyH63ri77S","release":"1.3.13","needs":["partshared"]},{"id":"pen","file":"rapier-pen-181241c6ea59f602.txt","bytes":11708,"sri":"kP3sSnGEKVVmPDAbWGglf3lK3k+Gcc+KCTzvEN55vFfQeKvlIzUKm/MU5IQb8jiS","release":"1.3.13","needs":["tables"]},{"id":"drawing","file":"rapier-drawing-9d996f212bc84165.txt","bytes":487741,"sri":"WjV1m40lYxPN8+1fO+i6GSe7q+aK+7Rou0eHk9CAVhkJbGrWTDHYWm9c98A0SxRo","release":"1.3.13","needs":["partshared","sheets"]},{"id":"archive","file":"rapier-archive-ef183947910c5c22.txt","bytes":10823,"sri":"JHpn7WJm/rB2PXjJUwTByfQTrqUilr24Hao5AY/u6eB6f6RkGsB4T3peOt/HzgtN","release":"1.3.13"},{"id":"largephoto","file":"rapier-largephoto-b40d6686a955b17f.txt","bytes":17064,"sri":"/igvlXwu1KcweUoIZg/DVdnwaMagGIyRybBAJQyR+8U2GnyN8QLiCm5rddr9aa2U","release":"1.3.13"},{"id":"jxl","file":"rapier-jxl-f298c55da12bf3db.txt","bytes":68214,"sri":"JIunRgHu7df/EX04feYffDJHnHz0OlnI0qZOPCz0P45BWKK6PhAxmg6dXVReF8Fq","release":"1.3.13","needs":["archive","partshared","largephoto"]},{"id":"convert","file":"rapier-convert-3ef6c028045ade4b.txt","bytes":10696,"sri":"FqbBb5oHzMH2NIwoEn914RiNItqV8gHYRBkG/Cz9lwgQaHojk2cFJRcU0e0bZkYi","release":"1.3.13","needs":["tables"]},{"id":"diff","file":"rapier-diff-b3d561c35ff54d51.txt","bytes":20633,"sri":"x9Qgh3RjPeEVb/4ISbzKTZhfDrozz945Ykj6stxBzMeQwtqftmAsu6AiUvT9voey","release":"1.3.13"},{"id":"review","file":"rapier-review-b75e45ee5f638ad9.txt","bytes":29425,"sri":"7Cvya5ZfzCSqG30lRSD3wfIWlMIc9wBfHByO7c/RlYAfgj9fIBWZVIm9wTu0Mcdv","release":"1.3.13","needs":["diff"]},{"id":"print","file":"rapier-print-b8e203ab911cafd8.txt","bytes":21823,"sri":"gWFzia34P7giHEf1P5IvNrPJCz/zcFMg7QuACfikqkHS5zhMGpQnGxEXO5fkE8YF","release":"1.3.13","needs":["partshared"]},{"id":"word","file":"rapier-word-bf09b770435a5af0.txt","bytes":98175,"sri":"gGdbNJ/YKndgcsODSFLQ8kxWWBSOKd7RP33QE0rTsTxql2KKBr6ClI9KpREYR8KM","release":"1.3.13","needs":["archive","diff","tables","review","print"]},{"id":"pdf","file":"rapier-pdf-8548264ab0f6e8b1.txt","bytes":8741,"sri":"z+XL2pCPmXGZ1JEj3AgZcfFP3M41IkM8a0LU6A6eJpEgavkM3/VENJvM23GW/nm4","release":"1.3.13","needs":["tables","partshared"]},{"id":"ocr","file":"rapier-ocr-a5da7209241ea3cf.txt","bytes":35955,"sri":"Z4p3OyvnlGPziyqmumWT8wBdRDCvz+t6FvnNuTro/jwVAo4W/4Oo+wu6i0fDEDhG","release":"1.3.13"},{"id":"trace","file":"rapier-trace-8c3bee2bdaaae9c7.txt","bytes":30279,"sri":"nAiT5Jgn6pRJdWzmJhTtOwMBUIVpeRA4GLySv5cNqQmXUC8R4kHxstp5vr/Pz84F","release":"1.3.13"},{"id":"diagrams","file":"rapier-diagrams-94910a6c2dd96515.txt","bytes":6842,"sri":"MIjSp9I4jFisd2oJf01hjGtrLAf8PWx6tY7ZpKxd8nriZEGk4SgJpG5OQRX5pFVz","release":"1.3.13"},{"id":"diagramtheme","file":"rapier-diagramtheme-27f5890e53f2629b.txt","bytes":7555,"sri":"7TBHJwV9YEX1QhY6v1uKKuO8AaPMS9WOaCtgQ/fa/y84fvYau7c3spwHTc5w6LPF","release":"1.3.13"},{"id":"jxlcomplete","file":"rapier-jxlcomplete-0538cd8e4becd06c.txt","bytes":994974,"sri":"h1Txitl4mcRWE25i2aDBjafDP92ydwVVApE54W+PlWIsvTVTa8bGvtMlCn6bQF3X","release":"1.3.13"},{"id":"mediabunny","file":"rapier-mediabunny-db4952012b67cd31.txt","bytes":174110,"sri":"+pjv3XacTDq6RVJRTAtKg1mwT4AL/HIegCJcm0M5/cz+UajaBYD1dqJrq8B623JT","release":"1.3.13"},{"id":"jxlmax","file":"rapier-jxlmax-f8e8a93ece2dcfc5.txt","bytes":863931,"sri":"rJqdysKAHEM2RuZHN+sEWJboqHHo6hGheQ/e7G9opY8CTFXKtcATIXV0IWSbOTUu","release":"1.3.13"},{"id":"jxlscene","file":"rapier-jxlscene-f5f6f4e9dc079b98.txt","bytes":6107,"sri":"ozlTaEljYVvz/BYdiSQTe/fIb2YcrolliLTdCX2yQJFykAa50O9Ud8K/H4s5G4sx","release":"1.3.13"},{"id":"jxlexample","file":"rapier-jxlexample-b5e3946b90186773.txt","bytes":2662278,"sri":"awc8pegbiH/ryuaJQCESKwoKWMkWWXE+FfDibbOUjIpkS5Ggb42mEbLjnXWsV3lz","release":"1.3.13"},{"id":"jxlclip","file":"rapier-jxlclip-d42595b47f322f18.txt","bytes":535608,"sri":"YMjfoWQNJThTSHEc21jQ2uh7zhWDrKKqnh5j38vIqwlE0VW6IM5OBDJAKrjC3yLP","release":"1.3.13"},{"id":"jxlglitch","file":"rapier-jxlglitch-36dc5ac774582141.txt","bytes":314422,"sri":"VPyKCWYMbLLFpBRxfHRrEbDPSDGe8Colghz7Jk+FCvH4zGrYFzn2V/BUV4koVHRq","release":"1.3.13"},{"id":"jxlbig","file":"rapier-jxlbig-ce5e6a2c99daa0f0.txt","bytes":836633,"sri":"WM0PwhU20LQkkIOxqrtdQXzftbNBi7U7HXiUzemJByQiT8Fb5lqc8zf/v2c7hkyp","release":"1.3.13"},{"id":"mathview","file":"rapier-mathview-5dfb2b7056b879e9.txt","bytes":5581,"sri":"IBDZ3Pm2N9/RbZuzg4D0ridHroGuAvYhEUGfCsSNsQ/bpIhOkYJxOExWk9E6WouI","release":"1.3.13"},{"id":"keystrips","file":"rapier-keystrips-f93b578bf6d47977.txt","bytes":3485,"sri":"kN9JziOEaMu3YTSaR8DsbHbJby9mblRO/gYmCkZtO8xnw9/GWSZEDsdzok36cDWy","release":"1.3.13"},{"id":"speech","file":"rapier-speech-e833d6b0b3095fa7.txt","bytes":2790,"sri":"vJuOopI1XwG3ONj7eqc0O85/HBf1ds+KvU/kFtpTcgWbsSLuNw9lMRBdsxGeM7yF","release":"1.3.13"},{"id":"find","file":"rapier-find-1811e0edbf916e5b.txt","bytes":11906,"sri":"PpUPAcUPHHMMYqBUED3qsyMdWDzpT5O3u5rLjitFJyzXGDmqHweEDNfuZAypKVx6","release":"1.3.13"},{"id":"fonts","file":"rapier-fonts-35a988d7af806266.txt","bytes":73851,"sri":"7XXR5ZHetaUmGYjp6l86UQuEyFrfxl9gRfeh3muEaNk1Kfec0rv34OO6JjRlwmfa","release":"1.3.13"},{"id":"notes","file":"rapier-notes-8a57bda9f56d7f53.txt","bytes":538670,"sri":"btyBcxeo2N3E1geY5xP0MYoNdCXB1N7gM/5V5EKqdpDEaW0Vji1FX6hCDwBNjbNE","release":"1.3.13","needs":["archive","partshared"]},{"id":"agent","file":"rapier-agent-d0b5dceb24279eab.txt","bytes":201807,"sri":"MRbI7xRk+b+hHN8lttFbSnaymtE9JHtiSSeqG94BX8gSY8EL1ZwirCOns62aHEyr","release":"1.3.13","needs":["partshared","diff","review"]},{"id":"compare","file":"rapier-compare-931e3a1533877c98.txt","bytes":18727,"sri":"jZo7QR5KUBf0lug+0hcadjL+vWwDk+2WIkvUVXaAdy1TzBYVrsUhPt/kEZRSjf7T","release":"1.3.13","needs":["diff"]},{"id":"share","file":"rapier-share-48408dec5a8fc3af.txt","bytes":43549,"sri":"fwPxHzpL2mCBBCfIHDrG/hPwtsScTAZ+X6Oq5zMaWXMtdMIHcqMXLMTci9jZzjJP","release":"1.3.13","needs":["partshared"]},{"id":"sourceview","file":"rapier-sourceview-4858b24b3cff0e38.txt","bytes":9055,"sri":"q2SafzQAFSnjvsSFnJlSQmrNVY4/9epRovmP8HksnLUPNmGi/4D8/nEaRXItjghn","release":"1.3.13"},{"id":"embed","file":"rapier-embed-fbe06f50eb89c2aa.txt","bytes":18419,"sri":"8HkXRROP9L7BN8Zvx4VAXS3f9ukEnEXLDyNxWmWAx+UCsdxvMxYEccUtSPAPsFsz","release":"1.3.13"},{"id":"navigator","file":"rapier-navigator-8a6978f7138cb660.txt","bytes":15401,"sri":"RSSBD+gEBFXEjvbKOfhJhf+k1Ob5DFFvTZEIDq9YXOw1E2OUjTSMOhzWPxijmIy7","release":"1.3.13"},{"id":"signature","file":"rapier-signature-76c583a76a29468d.txt","bytes":74689,"sri":"f49QUk69A6wmQNuNnQIjflYmHA60hVaq5aLHh84AKsaK3t2FljjfbUNX0zi3kdmG","release":"1.3.13","needs":["partshared","archive"]}];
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
