
const CACHE_SCOPE = self.registration.scope || new URL('./', self.location).href;
const SHELL_CACHE_PREFIX = `rapier-shell:${CACHE_SCOPE}:`;
const SHELL_URLS = [
  './rapier.html',
  './manifest.json',
  './icon-192.png',
  './icon-512.png',
];
const SHELL_RELEASE_SHA256 = 'fc29ca83aa2cab793eb93f1e9ff7d07193d2b43339e78d269c4d3a7f99eef610';
const SHELL_PAGE_SHA256 = '98be153004004b2d59ca80e19313bed160c97604bb2836591e39ff18ddae95f1';
const SHELL_BOOT_ID = '43ec7f3abd7455432b7ab4803923b68c2cbc8b4adae8c0dc58f95c4554eb7167';
const SHELL_DOOR_SHA256 = {"/":"84c37bbcb1ca646e2563046620b46e3927650bd78de5a57a500c7718e81ff0e4","/privacy":"8da82687dc5cf5dc935d356c77bcebe85900062cadceb6263ca2875965a0f60f","/commercial":"f7a6531d27ce349b7cb13d783cbfae03b2598a3f80b0dcc9b5d1ff19bb0ca7f3","/notes":"992d094537c219a0087dab3cbd8a229f5e3ee56099144b83bbef3cd03b429c8b","/draw":"bb06fda569b1a564571338459a45df963baf74440526d4f4b673375a438774a8","/watercolor":"fe4cb7d877092dc86b5f109432affad33850ff020ecd58d3accfa6f137148dd6","/signature":"3b2584c638e711ec27a164df96fc7161f04c89dd5a10427610d96e4ff626add7","/paint":"04a0044f9b764041a1cb30b5d8580a1eb43036106af65277cb2229b51dba473b","/jxl":"6d3ab64a5e168ee8362ff1fb3ff38ca8f9ac56b9f1c0a90cfa184bbed9c87b7e","/diff":"a09130373f1ccf3956f4c273a35380b82a950061fb6d131a060fb2a5901c4eed","/convert":"0c633b90b693ed21f6c385c9be067e145641baff430055665befa9a2b1481bbc","/math":"1edfc0f74ab6ebf86c7070822596011f940aa7931128e4ca3f764348f1ca2a88","/markdown-to-pdf":"8eb00da087664d0d3a7727c34b2dce279e80defcc6875bbbf3fb01ab2e4002e1","/markdown-to-word":"4f98004497b1124787b70428cb478b7d03a4f1c898dd47a5716cc1a3fa90559a","/word-to-markdown":"b0ab42144e9ca60285b7b7495be9f6d2bb6a46eb0518782a9771416215b1ac61","/pdf-to-markdown":"8d0416f415e8d9d85babf8a57372f39874ac8b67783d481b7383922aa098fd05","/diagrams":"e2c62b8c76e8c9c2670d643e7db75e5ee8c0da9f0cfc69166aed667551410e36"};
const SHELL_SITE_PAGES = ["/gallery","/svg","/gothic-web","/rapier-sans"];
const SITE_PAGE_CACHE = `rapier-pages:${CACHE_SCOPE}:v1`;
const SHELL_PARTS = [{"id":"acorn","file":"rapier-acorn-b0a23b7c0f0f677d.txt","bytes":30336,"sri":"Uzm+EJJHjnRWW9OQItE7lbY8cBFAm0IPTPli1V5frsO2+8lEqTS6v0jcvR/18tZr","release":"1.3.26"},{"id":"structure","file":"rapier-structure-275ad5ca9b8e3f6f.txt","bytes":18733,"sri":"YHIryF4avGTJtV8pH14Xp54V6jk9AFhIRSru3E3wf7vd5a02EWjs6BwRbvx+sxm/","release":"1.3.26"},{"id":"sheets","file":"rapier-sheets-5660291cd313d512.txt","bytes":20738,"sri":"c28bPGL0KY+I+DCXXnLk//ighlUnxunreVcx7gNLuD6IvAOXPgh+09rFVk2Cdhf0","release":"1.3.26","needs":["partshared"]},{"id":"document","file":"rapier-document-3e61be7687eca321.txt","bytes":910115,"sri":"FBVlCqTrsNDvcBNtTe0bvOgx5Q6eUIKg/i8v4QUyGb4GlTWz74zpRXnBe6ZcTTjG","release":"1.3.26"},{"id":"tables","file":"rapier-tables-5d4ec7c03bb8f874.txt","bytes":20269,"sri":"zcJew6y/Y9RzONpKozVy++9Ka7az2Xe4dnTAyiextT5hQ1mfxPztbK8BXTP8S/86","release":"1.3.26"},{"id":"paste","file":"rapier-paste-921f528eac3ccd62.txt","bytes":18882,"sri":"gcRELs23vlh7ifBgkVzM9Jo8MjdCYf3tK3f2qZuQurK1TbWaJHzs7Q98kK5DYOfT","release":"1.3.26","needs":["tables"]},{"id":"imagetools","file":"rapier-imagetools-c7025e6c05314439.txt","bytes":12422,"sri":"Q5lBY1SktkbW5sm1PIxaw7TXBM4lU53ZVJryocktzhVmm/rQse20ZWImVcmsv4nu","release":"1.3.26","needs":["partshared"]},{"id":"zoom","file":"rapier-zoom-27df4e6406a60751.txt","bytes":4843,"sri":"/jM6aAi1zzeBkisHVjEj9OmNdUs4SAClOe35V8VXt/btswTCOGnltT1M2v/U0NoI","release":"1.3.26"},{"id":"partshared","file":"rapier-partshared-aec7849f990f2a4f.txt","bytes":102050,"sri":"aLY/rgx8jZX/WMHhv42ItkSAyG2CrIz1F1LxMLn1K7j1J4MHzTiwp3KdzvkIdSYZ","release":"1.3.26"},{"id":"presets","file":"rapier-presets-c65dc8f8fb3f6dce.txt","bytes":252887,"sri":"zLbJF+hUy7N42s/ewe3Vpd//g2WJE1REsM+Rq7Uf5zyWkN9ANlBcHTiCIbmdfbVT","release":"1.3.26","needs":["partshared"]},{"id":"pen","file":"rapier-pen-165b15c9697faa7a.txt","bytes":11715,"sri":"O1fnnPgnc/usxiPu053zMuuL+MsHyFuYrNGigTPP/ypzdkihnIy2BYI/vY71bUCT","release":"1.3.26","needs":["tables"]},{"id":"drawing","file":"rapier-drawing-9670304621cb12af.txt","bytes":498809,"sri":"hJIf7IEfwtJN1vv0Mf4uG1aOfNeskXDRz0rbTuLNd752AybYyLf2/V+Fw6hIwOOl","release":"1.3.26","needs":["partshared"]},{"id":"archive","file":"rapier-archive-9ab2b47af4b813c7.txt","bytes":23014,"sri":"kvnQ2HwgMlhZpgVNhqqy4NBx6Ja/puftbcnIIDodjzz59BEiyaibz6K9+M6vd8r5","release":"1.3.26"},{"id":"largephoto","file":"rapier-largephoto-a40c46616c54373d.txt","bytes":17134,"sri":"ebKI5wTPJHXoFgxJaYmSPrt6Cnc8R9yXhCXewEORnVjLQjiE1bs0yqvRhDfEY9Ze","release":"1.3.26","needs":["archive","partshared"]},{"id":"jxl","file":"rapier-jxl-2d7031e750e848c0.txt","bytes":80900,"sri":"reU2WZvSBcP5BrWbSMRLIvMYyAddjBwWrg21j8RRvE1ge14kNOY4mhO6cJW/FOoX","release":"1.3.26","needs":["archive","partshared","largephoto"]},{"id":"convert","file":"rapier-convert-26d0696f539edcd2.txt","bytes":13076,"sri":"yAVRV141S9piDJgLMESHwqIJWE6OB+t9Ni+l1n1VVkkxjXSLmquxgg/FPxCq8acF","release":"1.3.26","needs":["tables"]},{"id":"diff","file":"rapier-diff-d672664739c67731.txt","bytes":20199,"sri":"IljM1T5dZ7q2oueKnY25j0Pjn9No2IKqpCWouCh4+2z9cynPdl7iyfOgJF9ONcOw","release":"1.3.26"},{"id":"review","file":"rapier-review-f90fb1f73224ab4c.txt","bytes":29684,"sri":"zGyBry7PEr1g5ykwctA7YMGumbd0tfTyV9VaaJ4Z0eNMuwCy39XuCDgRygtvXox8","release":"1.3.26","needs":["diff"]},{"id":"print","file":"rapier-print-38a69ee04f1f3b2c.txt","bytes":18218,"sri":"Mal1lkwx0bGUZBcPNuqOVeYI44jf8GqgvKA/THtXY8nWqeX4y9AOxYgmz5/A08TT","release":"1.3.26","needs":["partshared"]},{"id":"word","file":"rapier-word-8e0edf8089646706.txt","bytes":126231,"sri":"C6rYgBSte7HLiRS/p4AJDu/BXuKQ7BkDGMMnc8qTSFUDk4/Kj4scfr0JQwjiCPNC","release":"1.3.26","needs":["archive","diff","tables","review","print","partshared"]},{"id":"pagelayout","file":"rapier-pagelayout-d0d239d7d2937de4.txt","bytes":19519,"sri":"xqJkcZdT4YyGWPCE8OBlWWEzkkhfw2pNUmUGj1O+ThRkCmU9uPzwaFvVEEO9vOQs","release":"1.3.26"},{"id":"words","file":"rapier-words-261a160046157346.txt","bytes":17315,"sri":"ksrYIizy28YuKrWdwMcJv7DTKRaJ20kauTwXYU/DRAFq7FyIfCn5T9gCDMNfcN30","release":"1.3.26","needs":["pagelayout"]},{"id":"pdf","file":"rapier-pdf-d485b70b76242dcf.txt","bytes":12959,"sri":"NnvZisxu7Ny5dDpT1LnW1yIrhFo4cwYpDAmAXppfC94sVjzs9ubefda+FQebDp6V","release":"1.3.26","needs":["tables","partshared","pagelayout"]},{"id":"ocr","file":"rapier-ocr-694e5a14348d13a6.txt","bytes":41205,"sri":"af3z1HQrlZhxtKL71rqoSmg6vMd2kMgCEEWSLheQkueW6NC74U9X8AWG8ldktVtM","release":"1.3.26"},{"id":"trace","file":"rapier-trace-bd8e46409cbdd2af.txt","bytes":43674,"sri":"YA2ssRYXkL7J3ZMyNVlKiW2ppk/qluFRxU3YvzoyNvSPftrCJlEpBYwLNbd9jvsa","release":"1.3.26","needs":["archive"]},{"id":"diagrams","file":"rapier-diagrams-d4d412071c08462d.txt","bytes":6828,"sri":"/18dlE5zw5R88YLDJbPglJlb1KinkS0G4UySkO9BS0e9sSmq7RI4YMmlatbxJRVW","release":"1.3.26"},{"id":"diagramtheme","file":"rapier-diagramtheme-27f5890e53f2629b.txt","bytes":7555,"sri":"7TBHJwV9YEX1QhY6v1uKKuO8AaPMS9WOaCtgQ/fa/y84fvYau7c3spwHTc5w6LPF","release":"1.3.26"},{"id":"jxlcomplete","file":"rapier-jxlcomplete-420d489e88f4f504.txt","bytes":995282,"sri":"6EDlFI4J/4Y3H0qiSotPLl/A/Hd7DQ+thzDBmv0iHxLPH7ztbj6QxpfxL9Zs4BY1","release":"1.3.26"},{"id":"openjpeg","file":"rapier-openjpeg-89b61c29ad82d918.txt","bytes":107385,"sri":"sMXy9ZnAI2JeWbaqtqf8orDi2Zt2iTxee4pdq6Q4cYnMF50oJWEZUrb1r18Ehi11","release":"1.3.26"},{"id":"mediabunny","file":"rapier-mediabunny-7202631a369e337d.txt","bytes":174327,"sri":"Q42GF55kz5x9i7BPrjbvXkGVZP37jFS+G8RTKNB+/1ari+QEcUVEHXkmjDQBbjFJ","release":"1.3.26"},{"id":"jxlmax","file":"rapier-jxlmax-8d09ccbef1a343c6.txt","bytes":864022,"sri":"bYnuzL3GEtzDs9dGOh7rM1MbaZPzVoP4Me5NVywselUWAETS7WPNSUpn+6W4tjhF","release":"1.3.26"},{"id":"jxlscene","file":"rapier-jxlscene-918c55343046e387.txt","bytes":7290,"sri":"+Ej+SVCQA40cDLsvkkgZdj8b8ufJkPB341zeAskrOjNJeymksi4My14Jq0vkcBnd","release":"1.3.26"},{"id":"jxlexample","file":"rapier-jxlexample-b5e3946b90186773.txt","bytes":2662278,"sri":"awc8pegbiH/ryuaJQCESKwoKWMkWWXE+FfDibbOUjIpkS5Ggb42mEbLjnXWsV3lz","release":"1.3.26"},{"id":"jxlclip","file":"rapier-jxlclip-d42595b47f322f18.txt","bytes":535608,"sri":"YMjfoWQNJThTSHEc21jQ2uh7zhWDrKKqnh5j38vIqwlE0VW6IM5OBDJAKrjC3yLP","release":"1.3.26"},{"id":"jxlglitch","file":"rapier-jxlglitch-c5cecdb78e62e6c9.txt","bytes":314471,"sri":"0vM3yt//XelX7T/9Me4UUjxBbHikQ/YT99BAejBti1E1vxs9+HfRql3+FLHpXe9P","release":"1.3.26"},{"id":"jxlbig","file":"rapier-jxlbig-ce5e6a2c99daa0f0.txt","bytes":836633,"sri":"WM0PwhU20LQkkIOxqrtdQXzftbNBi7U7HXiUzemJByQiT8Fb5lqc8zf/v2c7hkyp","release":"1.3.26"},{"id":"canvas","file":"rapier-canvas-df988a9788a4d7b3.txt","bytes":393235,"sri":"Qw+Dziv6BSonx/wkCWYM7NoVahcEx/Lh7FQsWDq12uv/OQdT/WSHxFWLzbBlSt+2","release":"1.3.26"},{"id":"watercolorpage","file":"rapier-watercolorpage-77312861aa8f89f6.txt","bytes":2376,"sri":"5lDYmZ68f9WMTLUqg1t7KUY42JHwAlRcoAac7vQ5ZvAMFTeiVRZaLwPh4LAx7owx","release":"1.3.26"},{"id":"mathview","file":"rapier-mathview-5576c9147c4ba93e.txt","bytes":5532,"sri":"A86Jmac8/vLF9C4FIV9YFyeVxRATWMpmXi1JAvP3F94mn0Lgd/Bs1fqPETOd4suC","release":"1.3.26"},{"id":"keystrips","file":"rapier-keystrips-a1d4d07787759a31.txt","bytes":3506,"sri":"TIEpJdxmxiCUOgZmSWpfdAfacC+V4h0Z6ZndK4ABEvQojHOpsaGRCOEhZDddugpX","release":"1.3.26"},{"id":"speech","file":"rapier-speech-35bc151479bc20eb.txt","bytes":2797,"sri":"ypDvrNV+BMsTuCLAWD6kqGzunA7PxA+NwyBRIOFkFA3K3kc6bX/b01H9uy1c8YRc","release":"1.3.26"},{"id":"find","file":"rapier-find-d523dec9c22d0c1a.txt","bytes":11871,"sri":"RdJqqjqMHRu/6yiAWPXSqK745I6Z3UNrlQD144HhDEqajDif6TcrEYOYxIhbBGgh","release":"1.3.26"},{"id":"fonts","file":"rapier-fonts-4e95ee3cd2c8f340.txt","bytes":74033,"sri":"oBD27X6lHP06jNveX5LE7whiLK/PZrK30g+6OnqF594DGmPqgkLzNeBXWq69BqAA","release":"1.3.26"},{"id":"listen","file":"rapier-listen-08c6f0b0ce3da06a.txt","bytes":4799,"sri":"5AJoCgjKbOZZvgub30Z06p3OTZCM8sYley5MFoIKPod4VxRN9PE9dRffnN9aKcjN","release":"1.3.26"},{"id":"notes","file":"rapier-notes-a1a9f98fabb565fd.txt","bytes":606416,"sri":"fkn/auT3qkR7dUw6KRnRHWmx0ILotAK5ziuDsl4FP6pPjTiokePo/FwIR0niA/SY","release":"1.3.26","needs":["archive","partshared","listen"]},{"id":"agent","file":"rapier-agent-10f734d74439cf1a.txt","bytes":224956,"sri":"srlAzYrZD2JMEd0X6dONdeycswRksnTUXM9RQrwVPY6SJoP+ui2CtjBtqx58lKFM","release":"1.3.26","needs":["partshared","diff","review"]},{"id":"compare","file":"rapier-compare-25998884f467c4e4.txt","bytes":18804,"sri":"+A5BUP0jMUj39Wql+DygarcH1OWl839aBNPFpGTFMM91eBZhGw3puncutQ0D91Rt","release":"1.3.26","needs":["diff"]},{"id":"share","file":"rapier-share-59ef25d1b9739f74.txt","bytes":53563,"sri":"b6Pf+5Q1fKYmEaNPbskNRT6Tdft6RXSIQFkLnZyxZPYtdcNAU+UgLZy7Zr6mT4GX","release":"1.3.26","needs":["partshared"]},{"id":"sourceview","file":"rapier-sourceview-7b5178d96e20a4f2.txt","bytes":9027,"sri":"/qlUrdZy28hg0nHUi6SWW5HvkX7gP9edV351lOp3eQraEeQj0R1FfkObm7E684xu","release":"1.3.26"},{"id":"embed","file":"rapier-embed-bb28a740d62c4ee7.txt","bytes":18426,"sri":"gYt1uPh45IGMJycr2/BWXLD/KRXT5gAlXj+nxzicpPcyzElTx6c4jG/YljzGbGv8","release":"1.3.26"},{"id":"navigator","file":"rapier-navigator-e783f2b45e69432f.txt","bytes":15555,"sri":"oq9ul9CHMy+HlznzSPvkf28HU3lOQZb8UkyConBJk36/BO72aKP59ZO+mOCFfswc","release":"1.3.26"},{"id":"signature","file":"rapier-signature-b446f412b59513f1.txt","bytes":128260,"sri":"Gk8442iGc+MNIO39+JA1vSHd51QbUxRssLa01NJDZJfUXo6oE5OjpcPPiFRMJbXR","release":"1.3.26","needs":["partshared","archive"]}];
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
    await keepParts().catch(error => { if (!/^invalid part: /.test(error?.message)) return; throw error; });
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
    const timer = globalThis.setTimeout?.(() => reject(new Error('The parts database did not answer')), 5000);
    const request = indexedDB.open('rapier:cache', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('files');
    request.onsuccess = () => { globalThis.clearTimeout?.(timer); resolve(request.result); };
    request.onerror = () => { globalThis.clearTimeout?.(timer); reject(request.error); };
    request.onblocked = () => { globalThis.clearTimeout?.(timer); reject(new Error('The parts database is held')); };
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
    if (state.rollback && !state.ready && !(state.retryAt - Date.now() > 0 && state.retryAt - Date.now() <= RETRY_MOST_MS)) {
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
