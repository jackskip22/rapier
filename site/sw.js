
const CACHE_SCOPE = self.registration.scope || new URL('./', self.location).href;
const SHELL_CACHE_PREFIX = `rapier-shell:${CACHE_SCOPE}:`;
const SHELL_URLS = [
  './rapier.html',
  './manifest.json',
  './icon-192.png',
  './icon-512.png',
];
const SHELL_RELEASE_SHA256 = '06b8e4f459be584898d27deef3324855ccba967f7dfb808c1ff81d51a1a7668f';
const SHELL_PAGE_SHA256 = 'a7b5f080599217908b200e8ec72a21f9a7bd3dc3686b8bd897dccda90c79494c';
const SHELL_BOOT_ID = 'ed3a9551d6046349111caecb3f52c847a1c195719347104f705e099ead362da6';
const SHELL_DOOR_SHA256 = {"/":"7085198ac2f152babac4afd044d1a6be45b24bf3b4c442b512a31be814d1375a","/privacy":"41758011139692e1c329696350381c1527c7d8a3d4f1b14fc24cf845742de71a","/commercial":"213ccbfb673c4e868fd7008693719babe7a8d525e147c0d4dafcd8ff15eab5f2","/notes":"900da9d1fd367c4a681bc29465dc8c64e00010a7a40cac442cbd2aea88acd9d9","/draw":"ee829131ef8e0251755a51e54a9d5f7ad35e002dd2c1aa9e0f9f4b8c10629227","/watercolor":"cbeb15faef2aaa299d6042cfc73b832071b9b8fb96eb447e5b3473573fbf42c9","/signature":"0e4f7d5fd9553c17d79847f50306a6485c2692bcc6decc47179d56d36ac4c57a","/paint":"27e47d11aca41abbae0f47fdc463139064cdc0e8a858fa64c7f072d7b2aa7d6c","/jxl":"c095540678569a34dbd1d8fe981a4a41bc009bdaccb1d8ade7fe1b94d2733303","/diff":"b2981196633ea7041219a41efeb1a4b3d5f3d99e266ade64cef26536dc305282","/convert":"fe3b20fba276cc7a27b61a3566304b3b5a10c07113fc9a7901fd002874ec852a","/math":"7f3d411bad661ba4d6601c1cb602e6d1d270c92e117a8c4d6810e75b6caa1f2d","/markdown-to-pdf":"422e08a6ee78d45fd257ba89f30f3965f30d0865bb2ac9e5c176d0c9d77d14e9","/markdown-to-word":"557667012f3b3d455880163d960de911ac356ba862d8e70fccc5c07ee22139cb","/word-to-markdown":"d3bba539b6bfde2e62b22bc5399df00dd10c68605860df733e1b2ddde76a4f65","/pdf-to-markdown":"d9856729985d31ab7716b0fd089c0aae0fd1301c1d0798b15201cd2b0184fc84","/diagrams":"0fc9aad8b84c2ebb07fd726f3f3532a46752edb8f62b2d94a27f2a76fc702f00"};
const SHELL_SITE_PAGES = ["/gallery","/svg","/gothic-web","/rapier-sans"];
const SITE_PAGE_CACHE = `rapier-pages:${CACHE_SCOPE}:v1`;
const SHELL_PARTS = [{"id":"acorn","file":"rapier-acorn-b0a23b7c0f0f677d.txt","bytes":30336,"sri":"Uzm+EJJHjnRWW9OQItE7lbY8cBFAm0IPTPli1V5frsO2+8lEqTS6v0jcvR/18tZr","release":"1.3.18"},{"id":"structure","file":"rapier-structure-a1eea8fce95df024.txt","bytes":18740,"sri":"Xn2/Uon90mCv9QUp0TJc23Qzl2KH2NhvbIa78PiXcqWVHGjCb3L7XoQA/tUAi3u+","release":"1.3.18"},{"id":"sheets","file":"rapier-sheets-bc218c714f41032c.txt","bytes":20626,"sri":"Z8uwVAW0hit2JGsKj1LPyCBRTaMI1SpQmpp5m104iBWy2ulLqFqQQcz7Lc+k1imh","release":"1.3.18","needs":["partshared"]},{"id":"document","file":"rapier-document-73b9249ded9075f9.txt","bytes":910087,"sri":"Uf33kwceQFGMX6+IN/HjC+7HbSyP1kh3fwHVMKZvoDNfyWjXGgCW84CYTuZQ64fb","release":"1.3.18"},{"id":"tables","file":"rapier-tables-23ead0923b6af30d.txt","bytes":18806,"sri":"8BZXuUTR6w3+eRsI07Ntb/GvH4LdDB/P5fThXhZHhi8Z3CbjD3iesaTIOEaNaoiP","release":"1.3.18"},{"id":"paste","file":"rapier-paste-6fe9575e1641f27b.txt","bytes":18399,"sri":"JrtWDs27/Q+rvNXNpjo91DmrE7EMPrvmcfGfQLEuqqH6iU0XWXGdPqfPWPpPygFK","release":"1.3.18","needs":["tables"]},{"id":"imagetools","file":"rapier-imagetools-bd4ea5d673d2129d.txt","bytes":12401,"sri":"OeEqwycUWx5TaR6f7TxxeXD5VAAtbuJRIS1lgmcc/MUsUAd3vEdAAkk7rW3Mgh15","release":"1.3.18"},{"id":"zoom","file":"rapier-zoom-a8c36650c60131fa.txt","bytes":4851,"sri":"JcS69jtWc9n6Gljl7HcFEM8thNt+cvmh2GWUpUg7b2eu41BS1agLtzVdwW+xEvlu","release":"1.3.18"},{"id":"partshared","file":"rapier-partshared-6db5387dee1854e7.txt","bytes":75982,"sri":"MwrI45vmfVWO5ysqdPAg4zPwaR5/znBmupEjEuvBkZ7rk3B6fwz+Z2CpngckGZOC","release":"1.3.18"},{"id":"presets","file":"rapier-presets-de6083996a8c51ae.txt","bytes":252922,"sri":"1TEq1OgpCZ/QORQaTN/icGD+qilbXKjxTwdDSaHtD0psW/lRQNbKdmak/7WLH4BK","release":"1.3.18","needs":["partshared"]},{"id":"pen","file":"rapier-pen-34a13de378689b99.txt","bytes":11659,"sri":"wl38l5MtInMPfRS2+oJ7g0PY8Khgr4kYLpZu8Gq3kqNl9n95t2gCj24Ah+hvwAPa","release":"1.3.18","needs":["tables"]},{"id":"drawing","file":"rapier-drawing-94fccb54a12dfa6f.txt","bytes":489722,"sri":"dmyxsRAGKOkkAVPmrwBfeyCRNfm0c4hG+GQXkgIh08UvOCW1coCrn8kt4C55FjHM","release":"1.3.18","needs":["partshared"]},{"id":"archive","file":"rapier-archive-f989626b52a28136.txt","bytes":21673,"sri":"jz292UPNMZ+buER1ZqzqkhYFv2hMCLlZSktdDnBdnOZp4b29r07vVaA1KXcMHrX8","release":"1.3.18"},{"id":"largephoto","file":"rapier-largephoto-aea3d9f28d01673f.txt","bytes":17183,"sri":"8sk4CMj8D1BtNPR8Chp+/OOFhmn1W20KxmmRq+6QWCOYAJpZFRW+wz13tMQH2Jz3","release":"1.3.18","needs":["archive"]},{"id":"jxl","file":"rapier-jxl-79e98a8a73937060.txt","bytes":75958,"sri":"sf3yKOBpZIubinhStISWza+55b8PTKKIEGYSTTSZ5i6h41VCO1I5zShhMrk2u0w1","release":"1.3.18","needs":["archive","partshared","largephoto"]},{"id":"convert","file":"rapier-convert-80b230c2d47ad220.txt","bytes":10913,"sri":"2SdUhcEx1fHwrvzTnTpZFOiu97ovlYY/7idxZsICjVDYcP+YyFe8Jyf51OTMLHW1","release":"1.3.18","needs":["tables"]},{"id":"diff","file":"rapier-diff-9763cd9da3a66a72.txt","bytes":20661,"sri":"vJAOLx2umhG8BVP3vnh8jGIpdBnOKdhhX5HUQ2ht9qQQMCQv89r2rhQgas2bp5+o","release":"1.3.18"},{"id":"review","file":"rapier-review-ad6722082047c69c.txt","bytes":29901,"sri":"JmXlJofF54Jp7qkZcfmrZBGg7hwT+dneuRI1GIL/siJPHcw1FKk6Udrt+6rFAJim","release":"1.3.18","needs":["diff"]},{"id":"print","file":"rapier-print-b324aaf57108e4e2.txt","bytes":24196,"sri":"kMknE3aaSkwYtbI3PFrjXseWaf4UNR4oOx/WeU3jKfdN1Igg10R5TjucJ6d2hBwZ","release":"1.3.18","needs":["partshared"]},{"id":"word","file":"rapier-word-7aa9e4413b1ad839.txt","bytes":101472,"sri":"+zzQJl/RUENwIzRvthhOpGTuFtz/K4f5D0z2WCAEbEt33kKAitnl4mB/akwcS0fZ","release":"1.3.18","needs":["archive","diff","tables","review","print"]},{"id":"pdf","file":"rapier-pdf-123a16eedaa9b94e.txt","bytes":12332,"sri":"Q4gqPFE8ZPv0oYg4avVK1bq9etB0ZlZM3CwbB/gkDHxurfgTx7ryjUJu2d5NLCvs","release":"1.3.18","needs":["tables","partshared"]},{"id":"ocr","file":"rapier-ocr-bd81bf61209c933a.txt","bytes":35920,"sri":"CsXDpxj7raxKbUOQ5QdWFYhRhxwhHkZyicZXsq408gvphFg3lp0pHoLu07NXmLwv","release":"1.3.18"},{"id":"trace","file":"rapier-trace-65e4a83df60254fe.txt","bytes":30399,"sri":"I5DPGZpbakpx80tidInBr/4RI3a0tgKOhUiqEOCdVga1lv2Z8V4xyZsNWq0YeEFC","release":"1.3.18","needs":["archive"]},{"id":"diagrams","file":"rapier-diagrams-c680cedc6d47f44e.txt","bytes":6863,"sri":"EL7pDPn/oI09kBCsEn9ltD2Bl0MbrPeQeiO4Pmex4uVY+MzoW/6wzUJ+Q3nHVytP","release":"1.3.18"},{"id":"diagramtheme","file":"rapier-diagramtheme-27f5890e53f2629b.txt","bytes":7555,"sri":"7TBHJwV9YEX1QhY6v1uKKuO8AaPMS9WOaCtgQ/fa/y84fvYau7c3spwHTc5w6LPF","release":"1.3.18"},{"id":"jxlcomplete","file":"rapier-jxlcomplete-41ef212ec5566648.txt","bytes":995184,"sri":"5Q79xpSnA2uNNevMFYK/+DhREW6PE91f91ySD3ndQ3F+IyHuBd84Z30ak1m2PSl7","release":"1.3.18"},{"id":"mediabunny","file":"rapier-mediabunny-7202631a369e337d.txt","bytes":174327,"sri":"Q42GF55kz5x9i7BPrjbvXkGVZP37jFS+G8RTKNB+/1ari+QEcUVEHXkmjDQBbjFJ","release":"1.3.18"},{"id":"jxlmax","file":"rapier-jxlmax-78f0e9719d714074.txt","bytes":864141,"sri":"4TLIXrzRyYYz+MERSyapIb7kVs44iJtSIVNwd/X25n1jFyLI/SnieOEsCTN/a3q1","release":"1.3.18"},{"id":"jxlscene","file":"rapier-jxlscene-5df507c3bb54fc3a.txt","bytes":6065,"sri":"EkosvgkT9yLvqcJoNKnD2jppZgsm6GNvZjravE8/sER7rnPcKUicPPBdN35BkvKT","release":"1.3.18"},{"id":"jxlexample","file":"rapier-jxlexample-b5e3946b90186773.txt","bytes":2662278,"sri":"awc8pegbiH/ryuaJQCESKwoKWMkWWXE+FfDibbOUjIpkS5Ggb42mEbLjnXWsV3lz","release":"1.3.18"},{"id":"jxlclip","file":"rapier-jxlclip-d42595b47f322f18.txt","bytes":535608,"sri":"YMjfoWQNJThTSHEc21jQ2uh7zhWDrKKqnh5j38vIqwlE0VW6IM5OBDJAKrjC3yLP","release":"1.3.18"},{"id":"jxlglitch","file":"rapier-jxlglitch-94fce761daeec747.txt","bytes":314520,"sri":"bvykb1oZFAl0xI13OmyFTy4iMKCIESMf95B0PLPfvokH1Y1Bm17DS/nrWwxCpZfB","release":"1.3.18"},{"id":"jxlbig","file":"rapier-jxlbig-ce5e6a2c99daa0f0.txt","bytes":836633,"sri":"WM0PwhU20LQkkIOxqrtdQXzftbNBi7U7HXiUzemJByQiT8Fb5lqc8zf/v2c7hkyp","release":"1.3.18"},{"id":"canvas","file":"rapier-canvas-ed2cbb755204acff.txt","bytes":372249,"sri":"FJAIIlkwV+IvaURcPZYJ6tdrsYClS15dfYXi28Hg5pHWrskaEhrSfBXPoBCxJDi9","release":"1.3.18"},{"id":"watercolorpage","file":"rapier-watercolorpage-32b3c4eaedabe7db.txt","bytes":2327,"sri":"F86w2wGxskgCfpEvzVwTIEWoRpgBLa4WCsE9US64U5pah1lVLUotXeo68hVD0paD","release":"1.3.18"},{"id":"mathview","file":"rapier-mathview-db7025ab6fdd283d.txt","bytes":5574,"sri":"EZKlbi3JwtzmLsx+gkrj58/nyNw9KWiq/tvuOSHnou2imAkPHEe6pY+zeG7xCzly","release":"1.3.18"},{"id":"keystrips","file":"rapier-keystrips-888e8ad377938e2d.txt","bytes":3485,"sri":"xsUSlS8i6NS/ur0uYAd/Z/vOniHQMYWerPvhFSQ5d1/HtLu5EmgFBFiJR9D74Tkj","release":"1.3.18"},{"id":"speech","file":"rapier-speech-b492d2cb88150675.txt","bytes":2797,"sri":"SeKZ5rrWwhdshjlJQryQBWl9iNhQfmNcoM56QkmQ8XPgopwXF5EEAH7CRqGwPuxF","release":"1.3.18"},{"id":"find","file":"rapier-find-bfe30f24bf3232e6.txt","bytes":11892,"sri":"FQmJiGE8Rectk9dZPEn++svBXuxorkmHeTcIy8qRi0hjDwHgtJ1N1Vrwjm05jhRO","release":"1.3.18"},{"id":"fonts","file":"rapier-fonts-e6292149dd0f4fb8.txt","bytes":73830,"sri":"FgP+1KAgBwYY9UddzbUZs/ro2ms2a5GMLK+1SqwHfK4Md2R14PM99pGTWTznBF/s","release":"1.3.18"},{"id":"listen","file":"rapier-listen-fcde8fffe63fa914.txt","bytes":4806,"sri":"Cts7/jHQGfZPOTWYsZgUyZvDlXUCD5PRGSHipGcRVeEK/gSxQqmApHCGkvZgUSHc","release":"1.3.18"},{"id":"notes","file":"rapier-notes-1b3ef11fe4bfc023.txt","bytes":601985,"sri":"kMvlE/JTyPKSj9EVEfJhiA24QQvjl6GIbqAvLB4dmTyMK9EBUJXFsBTWoG/aHNil","release":"1.3.18","needs":["archive","partshared","listen"]},{"id":"agent","file":"rapier-agent-dba3552fc93f36e2.txt","bytes":212762,"sri":"5UwC6k/zksARxYSoPHiIvfg3vk9WJNNXrnVwQ27mP0dXzr3KV2J4Lm4TpBjA9Xmi","release":"1.3.18","needs":["partshared","diff","review"]},{"id":"compare","file":"rapier-compare-fb8e6746559e10ae.txt","bytes":18902,"sri":"+qNyc3w7GW/3kuzGujO3qx54UWGLpXcc5D7VKpnwYRJxpKWdDy5YIuu2JeMmc2Jg","release":"1.3.18","needs":["diff"]},{"id":"share","file":"rapier-share-c3ffd7f3cd523e01.txt","bytes":57091,"sri":"6D+5AuvavSsdTxM2Oj7l/g0DO5wU7Lca0ZneHWz9FHDuegL9MPqe0ljIkl/aLWuo","release":"1.3.18","needs":["partshared"]},{"id":"sourceview","file":"rapier-sourceview-6b80b39a2f787f89.txt","bytes":9055,"sri":"2kgXlz84rk1DzBPefGaVztjmwpPhqqhpMmDhd6sL8zFRwBw+U6MP6g7THo9cP5kx","release":"1.3.18"},{"id":"embed","file":"rapier-embed-8110f462d5a95bce.txt","bytes":18419,"sri":"Ik763DmfBRWKHm8C6tu66WzujC/alW4+Kyr+6l8LgWNca+bYsLlbpGNE7FzZ8sRH","release":"1.3.18"},{"id":"navigator","file":"rapier-navigator-9b8cdd66bc95c9a5.txt","bytes":15583,"sri":"oaO3wRXLs2j4ELG8rviZxo3EyTsnk+3azuowQmZbRGi8W1q7SfMtM614XpJo8Z+4","release":"1.3.18"},{"id":"signature","file":"rapier-signature-15d44a8f8d9e84e9.txt","bytes":120133,"sri":"cqshUKoEus0KkMqIQ8PBv6NqVmfoU5ICUU8EW1fiUxrXBmesyKyW/LBGo9sitQc1","release":"1.3.18","needs":["partshared","archive"]}];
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
