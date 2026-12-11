
const CACHE_SCOPE = self.registration.scope || new URL('./', self.location).href;
const SHELL_CACHE_PREFIX = `rapier-shell:${CACHE_SCOPE}:`;
const SHELL_URLS = [
  './rapier.html',
  './manifest.json',
  './icon-192.png',
  './icon-512.png',
];
const SHELL_RELEASE_SHA256 = '971a94bd2bf66bbcecb3a21c83e9338ac50219cacac977a78d7f26dab2278151';
const SHELL_PAGE_SHA256 = 'ac79230740758bbd3e953a20633969f12b3d4bae43b916bc3e1e8ace1a11c7f1';
const SHELL_BOOT_ID = 'b4eacf229690c1de34d4a8bba6e9d23680ac3f7c8c1dd0ff666565170707f70d';
const SHELL_DOOR_SHA256 = {"/":"12723aa5cca5313eec71a57d517ad81ae88c8fcc064874dbca41cde69600f621","/privacy":"3bd5b5a7b78ec6a3f0c7646f65876828b05294564274d5478e0918f9f43adc7a","/commercial":"62626ac877d594f2515a4ba56a797ea35898af049c576138617661baeaf66e75","/notes":"162e346500caa6b86086f1717cfaaef152659d0212ac30ca8a06a89bd5aa6d05","/draw":"e6aa43bc453789be26b402e83a2b6e825ddc814bda72a2cca04dbb0c6f3059cc","/watercolor":"d9850fabde7538c67f25b847deab6aa02c235fe27bd41e450d50052fcbd07e62","/signature":"7128a71c1836d32b05da2e9f2708828c856f65c69d15eaf7108ecfd6291baf2a","/paint":"6dad1588e79b4c970532f413e6c94aa629316395119969ca366cde81fb9f5c3d","/jxl":"1150a1b324dc9e5de82d8c7ae13ab5e783af77bf3e69144bafe34ccf8f83184c","/diff":"57e07d28ef375d94c40fdf9e16ed13ab42d90e0b691ce309df65ea8748dd5dbc","/convert":"68fd6dd609c6560a0f5fbcd0ec2ab66f48559283be8c513da2fbec7a3dc107f9","/math":"fb77123d93e659480792279b5eb5a7331b0c5fed28c0ddcc8c36552168503c5d","/markdown-to-pdf":"5487bfb78e59da2f056ddbd2fd9740abbdb8c399ed737b67da5e11e3298fdc1e","/markdown-to-word":"ba92680f133f521583761e11e70ba2237a02822caa8acc81ef89f5d02340a7e9","/word-to-markdown":"fbb3149eef6f7f1e63b6adc8fcf12bee5e77e61efb06ad7f3e02091224f6f9ac","/pdf-to-markdown":"9906144f0048b015d456922192c33e0c1b4ba46e5b9fd1cdb7e34665695be290","/diagrams":"2629e57c633931a0df66a7daa0777cde0d76022f72b901e3fa7ce87a41ed96b2"};
const SHELL_SITE_PAGES = ["/gallery","/svg"];
const SITE_PAGE_CACHE = `rapier-pages:${CACHE_SCOPE}:v1`;
const SHELL_PARTS = [{"id":"acorn","file":"rapier-acorn-b0a23b7c0f0f677d.txt","bytes":30336,"sri":"Uzm+EJJHjnRWW9OQItE7lbY8cBFAm0IPTPli1V5frsO2+8lEqTS6v0jcvR/18tZr","release":"1.3.2"},{"id":"structure","file":"rapier-structure-fe6c9d3936075182.txt","bytes":18684,"sri":"T5U+L6llyxlrPtOOEXq5fzH7zqKqspoX8qkKsJP3TJ9omdSvvMuosbhLv9bvxvjV","release":"1.3.2"},{"id":"sheets","file":"rapier-sheets-6faf22d30eedb8e7.txt","bytes":20220,"sri":"WSFYpIBBnAv9HIzs+MbWTWup4Ub0SQtp0Ir0qR0YQ/SRA7y3w+FnrxNfk7hzEgeA","release":"1.3.2","needs":["partshared"]},{"id":"document","file":"rapier-document-fc28a84018f1d27a.txt","bytes":904571,"sri":"gc8SSSz3u53i36tr1WmTbrbp7qwgV8hD62iBnN99KMpIDYkdi9QPAJkDyYKD+4SL","release":"1.3.2"},{"id":"tables","file":"rapier-tables-75f139d44a65c5c5.txt","bytes":17861,"sri":"hmG/RbgWrGoZH/xNGBOyMHvcq31/JbegzjOH19kcZ4cdYun/ccJbvKyp1prl285Y","release":"1.3.2"},{"id":"paste","file":"rapier-paste-3226a4cf3ef70912.txt","bytes":17307,"sri":"K2XJNe2e5bctOQqfAQERUZ+jv2sufSQqJroHOwF9pwo7a1koJXIZDIgbYIgdB/bY","release":"1.3.2","needs":["tables"]},{"id":"imagetools","file":"rapier-imagetools-60eedd0a4846dd47.txt","bytes":11610,"sri":"70I4RYS6Ax6fKHgQcN2Kcdm562hm6oSlFQocNuVHPSypGVDCa68S5X+JcsnICOJz","release":"1.3.2"},{"id":"zoom","file":"rapier-zoom-c8a0a608ad0127a8.txt","bytes":4892,"sri":"QMJqd36bm66lOOQ5VG+uzJS1U4+kIDR+1c2fewRv3+wQw85u4XDGtOU/tcWhpWpD","release":"1.3.2"},{"id":"partshared","file":"rapier-partshared-4217b7e26f423fe9.txt","bytes":43486,"sri":"CANIlyNX54PLScGGy5yR04r+qNunDF/1EAsk1hEprrRC9qitFxk3Eyzngl0q8oRw","release":"1.3.2"},{"id":"presets","file":"rapier-presets-c30a5d6eecf51183.txt","bytes":253405,"sri":"5DMg9NmFlKFGvZa2tjKbQ93Bn8webstuqJY7+35hvuvtO7h/9AIa7wmmLGZrEc0U","release":"1.3.2","needs":["partshared"]},{"id":"pen","file":"rapier-pen-aedf087a6de2214f.txt","bytes":11533,"sri":"MsGaVyV5XuQilFFUDdbWdqdvV7ExZ3Ve1G2pL52H0ujJik+K99N2S6zlS9Lso1mA","release":"1.3.2","needs":["tables"]},{"id":"drawing","file":"rapier-drawing-607e489605f2297e.txt","bytes":813685,"sri":"J+CBe3KWuo4o8nHsOXurdbP/n9+2pp03rJWe7wU2tBHl/15V+CxxS9VLol53hxe5","release":"1.3.2","needs":["partshared","sheets"]},{"id":"archive","file":"rapier-archive-fa6ab08ce919fae5.txt","bytes":10802,"sri":"4sXcreDc8uy8dqLsljmZgEt45da1WRDNaZBKU5m9u3hy8W9++KAg6NOQ8rBoaCW8","release":"1.3.2"},{"id":"largephoto","file":"rapier-largephoto-868a31a6c885c2bd.txt","bytes":6663,"sri":"rkJPBTJ/uufKQM8ds4QitKsY36fKKn6pMsuyDYQsO0rsxugHp0cAUM85BgwclO/A","release":"1.3.2"},{"id":"jxl","file":"rapier-jxl-1b8e79127942d758.txt","bytes":63503,"sri":"9J2rhrG+XuyEKePu/JirgmtFfE2cYoDcH2CXXiwKYiSctlux3VWs182M9Nau96+x","release":"1.3.2","needs":["archive","partshared","largephoto"]},{"id":"convert","file":"rapier-convert-c40275892729439e.txt","bytes":10535,"sri":"LZ47/3xayuwGLvJqQpGs2AZizfWDMpY3EtWIvhbgS/XOr5frrDpl8sEZhNtK1JD1","release":"1.3.2","needs":["tables"]},{"id":"diff","file":"rapier-diff-df986e67012dd872.txt","bytes":20563,"sri":"hCN9MVYG5v+2fTWJcgEXTxNJXtPTkxob//wXB9qCOhDKsT9YhxV/HleqYzUxb3le","release":"1.3.2"},{"id":"review","file":"rapier-review-80fd3fdd5b7433cc.txt","bytes":27668,"sri":"IvheiSDjQGm/PiTaQVwvC9Sx/3uKB5dp0M3uUxwQ8CV2tk9TYMAxQup2YIWxuja2","release":"1.3.2","needs":["diff"]},{"id":"word","file":"rapier-word-f4e90703e63a309c.txt","bytes":91007,"sri":"1uaM38fx0MrZOGrP9Xu9Fr3LPv2u4/hXxRFx0F7mCkgvfW7Jq73RCTp2FfAEwrZR","release":"1.3.2","needs":["archive","diff","tables","review"]},{"id":"pdf","file":"rapier-pdf-56e6008aca9c0046.txt","bytes":10002,"sri":"HwHrxkg9nwi4ws5lPS+oYjEyzmH1HbIBAHBx/BPPDCOD9lYSxSQDEqybjWkfmSXA","release":"1.3.2","needs":["tables"]},{"id":"ocr","file":"rapier-ocr-cfae13ecf6c15428.txt","bytes":11364,"sri":"gAPxOnM4rB0ivwgUJZoyxQTCsdrvBYpAEw+NXhbS/0/IKMBUK3wm89ZO39A/Uudm","release":"1.3.2"},{"id":"trace","file":"rapier-trace-f6a7bc5186b5605a.txt","bytes":20024,"sri":"eJaiJy3bZGmF3FCH8VwBKH9DVw2e4cjKIpX5Zi4D+4SN/boT8WSOloqNz8L5L+Md","release":"1.3.2"},{"id":"diagrams","file":"rapier-diagrams-a986f49cdf075330.txt","bytes":6695,"sri":"p5MkrVZxOox1adgpG9wRlT1z7gJlT3j4mDfsMJHCygF8wnrVpKzfOahwqNy0NUWl","release":"1.3.2"},{"id":"diagramtheme","file":"rapier-diagramtheme-27f5890e53f2629b.txt","bytes":7555,"sri":"7TBHJwV9YEX1QhY6v1uKKuO8AaPMS9WOaCtgQ/fa/y84fvYau7c3spwHTc5w6LPF","release":"1.3.2"},{"id":"jxlcomplete","file":"rapier-jxlcomplete-206ca0ddb16f64c3.txt","bytes":820933,"sri":"c/MKjBjcI6eGtL/hV/O/ppoIAEyT7kOb/I+p21+imLgDZD9BmzE47fkAgOENJ8uu","release":"1.3.2"},{"id":"mediabunny","file":"rapier-mediabunny-9657c4bb7f9c1714.txt","bytes":174173,"sri":"GmFO1uJryxeEihK4Ra1kaQhiwyMRgXlqx5zD43BaDmPTO+l+Fhgr4DZdtHJVmrxj","release":"1.3.2"},{"id":"jxlmax","file":"rapier-jxlmax-658f59b1eae34de5.txt","bytes":660203,"sri":"6/eGEVoMADAt6aQGtU1IzRXNZl9YuXHlnfuaR8RmuTxd0xFOGGF3RIPvsy1GG/pP","release":"1.3.2"},{"id":"jxlscene","file":"rapier-jxlscene-3ba2528735d17114.txt","bytes":6114,"sri":"I+ovr2GB+358griaV9o1kWDqJ/qVX92JzYz0DG9Bwn5s7GuFhqPUh+0LqVzm3iZ2","release":"1.3.2"},{"id":"jxlexample","file":"rapier-jxlexample-b5e3946b90186773.txt","bytes":2662278,"sri":"awc8pegbiH/ryuaJQCESKwoKWMkWWXE+FfDibbOUjIpkS5Ggb42mEbLjnXWsV3lz","release":"1.3.2"},{"id":"jxlclip","file":"rapier-jxlclip-d42595b47f322f18.txt","bytes":535608,"sri":"YMjfoWQNJThTSHEc21jQ2uh7zhWDrKKqnh5j38vIqwlE0VW6IM5OBDJAKrjC3yLP","release":"1.3.2"},{"id":"jxlglitch","file":"rapier-jxlglitch-356cb46ca30b0632.txt","bytes":314051,"sri":"WJWvAYxaoK3tyfX5yqPwGeuHjoU0bLtwzTRxBfTqoB9PqwOaUHqD+SHOq4wTGe8M","release":"1.3.2"},{"id":"jxlbig","file":"rapier-jxlbig-2652bce39f43e652.txt","bytes":1246390,"sri":"vxH8pcK2BWdDY4smUZqTP19b/AyG2hcgIegiPKXwsqx/CcyjCCMM/zhusLPzFKft","release":"1.3.2"},{"id":"mathview","file":"rapier-mathview-95227c5251bcf3ec.txt","bytes":5378,"sri":"W7cUcpzhk3mfwEy9tJq3E5CyGV3ocgPLyHI1rskquZhtLyovQIXFj6QfhsHqEZ7y","release":"1.3.2"},{"id":"keystrips","file":"rapier-keystrips-e4c318306dc09cac.txt","bytes":3492,"sri":"e4nfIwEF6aNgqxMPv1xSIzjAUGhURDfPW62os7lUrZzHHUeZvUhLVRtxnqTK+fsq","release":"1.3.2"},{"id":"speech","file":"rapier-speech-9d6a69e343b15fe5.txt","bytes":2867,"sri":"rE5L3rYtB0MGNZRMcIpxBaKCcAkvB1G/eatjlX3XCxMYYXU7AqpfHVUlnpn7tPXd","release":"1.3.2"},{"id":"find","file":"rapier-find-28e8b8df5116ddbc.txt","bytes":11892,"sri":"0v4j+f/Gyu4JPZcEVxzgIjum5eGi3NKuF0NDCgzh3Ax5+Lv5zxiZMY9YHXlEfoaI","release":"1.3.2"},{"id":"fonts","file":"rapier-fonts-2b2ae2c94c74c190.txt","bytes":73816,"sri":"z0Zw/lfoSdLqm+GHGHw+N/5kFWedW4dwwcKa1HzTLdQRi9j+k8j4KyySQhR0XW60","release":"1.3.2"},{"id":"notes","file":"rapier-notes-41e867394086feea.txt","bytes":524502,"sri":"T2qJfRqLeQGaH5NNiYmYiLzGOIynZYZWK7Q2ZYf65+RjTRrD6mfUb+0qzjVFmXpt","release":"1.3.2","needs":["archive","partshared"]},{"id":"agent","file":"rapier-agent-0df5d5bb3362fa44.txt","bytes":194002,"sri":"qyYTOX+ps+WEnQfCJ7j1gtv2WMJIZjo4k0Q0zGZo3xLOfUaM4nnC/Z+IDr3RlfSP","release":"1.3.2","needs":["partshared","diff","review"]},{"id":"compare","file":"rapier-compare-8cb956838b6c2701.txt","bytes":18531,"sri":"j046X9CzdX8KSLSVsNOZ+7oWDNVsC2VMEmmxcla4zEssJlNNivjWTZSH+qpGF2oa","release":"1.3.2","needs":["diff"]},{"id":"share","file":"rapier-share-27e0bf97855a3fa4.txt","bytes":43234,"sri":"YjDWFlPThBuorpUjrvnJ3fJeRDXsgZd1uNFwVrbZLjrvALqfCUTa3jxPwb09X5oF","release":"1.3.2","needs":["partshared"]},{"id":"sourceview","file":"rapier-sourceview-09e0580e4a92c811.txt","bytes":9097,"sri":"SZcAaUAgVk8KfhRFEOJ+ZQXMMLKbDUDzkbUCZcLUvaov9XVZGR5sbbBcpWkUTXNz","release":"1.3.2"},{"id":"embed","file":"rapier-embed-c88e9821d8cc0149.txt","bytes":18398,"sri":"brpUSskjn2NfQcvTUWXMz3zgMznpEj5ofSz16QcfRRgSwUmMXP92+5rYcVtBucA7","release":"1.3.2"},{"id":"navigator","file":"rapier-navigator-c9d3df4f059bfd95.txt","bytes":15492,"sri":"gvZmbpA/sVjUKYmFjqrFNMKpER3NFJ4VL2u6NSKmekXqgw9RIYU5HiVyfEALoBWO","release":"1.3.2"},{"id":"signature","file":"rapier-signature-c4a5bb1353fce8d7.txt","bytes":56110,"sri":"kMjblbx67pCIIDAVEQtQlii4L/tW1VZq5OKFTe6e3dID36D0cJpCL7x/u5DKXes8","release":"1.3.2","needs":["partshared"]}];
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

self.addEventListener('push', event => {
  let id = '';
  try {
    const data = event.data ? event.data.json() : null;
    if (data && data.status === 'Signed' && typeof data.id === 'string') id = data.id;
  } catch (_) {}
  event.waitUntil((async () => {
    const allClients = await self.clients.matchAll({type: 'window', includeUncontrolled: true});
    for (const client of allClients) {
      try { client.postMessage({type: 'rapier:signature-push', status: 'Signed', id}); } catch (_) {}
    }
    if (self.registration && typeof self.registration.showNotification === 'function') {
      await self.registration.showNotification('Signed', {
        body: 'Document signed.',
        tag: id ? 'rapier-sig-' + id : 'rapier-sig',
        data: {id},
      });
    }
  })());
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const id = typeof event.notification?.data?.id === 'string' ? event.notification.data.id : '';
  const targetUrl = new URL('./signature', self.location).href;
  event.waitUntil((async () => {
    const allClients = await self.clients.matchAll({type: 'window', includeUncontrolled: true});
    for (const client of allClients) {
      if (client.url.includes('/signature') && typeof client.focus === 'function') {
        try { client.postMessage({type: 'rapier:signature-push-open', id}); } catch (_) {}
        return client.focus();
      }
    }
    if (typeof self.clients.openWindow === 'function') {
      return self.clients.openWindow(targetUrl);
    }
  })());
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
