// SPDX-License-Identifier: MIT
import { openVideoTrim } from './vendor/video-trim.mjs';

export const VIDEO_TRIM_CREDIT = Object.freeze({
  prefix: 'powered by ',
  label: 'shrinker.video',
  href: 'https://shrinker.video',
});

export const MAX_BLOB_HYDRATION_BYTES = 16 * 1024 * 1024;

const postToSwift = (payload) => {
  const handler = globalThis.webkit?.messageHandlers?.rapierVideoTrim;
  if (handler) {
    handler.postMessage(JSON.stringify(payload));
  }
};

let spoken = null;
let activeClose = null;
let activeSessionId = 0;
let opened = false;
let activeObjectUrls = [];

function revokeActiveObjectUrls(urlApi = globalThis.URL) {
  const list = activeObjectUrls;
  activeObjectUrls = [];
  for (const u of list) {
    try {
      urlApi?.revokeObjectURL?.(u);
    } catch {}
  }
}

function shouldHydrateCustomScheme(rawUrl, loc = globalThis.location) {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  if (rawUrl.startsWith('blob:') || rawUrl.startsWith('data:')) return false;
  if (rawUrl.startsWith('jxl-app:')) return true;
  return String(loc?.protocol || '').toLowerCase() === 'jxl-app:';
}

export async function hydrateMediaSource(
  rawUrl,
  mimeType,
  {
    fetchImpl = globalThis.fetch,
    urlApi = globalThis.URL,
    loc = globalThis.location,
    knownBytes = 0,
  } = {},
) {
  if (!rawUrl) return '';
  if (knownBytes > MAX_BLOB_HYDRATION_BYTES) return rawUrl;
  if (!shouldHydrateCustomScheme(rawUrl, loc)) return rawUrl;
  if (typeof fetchImpl !== 'function' || typeof urlApi?.createObjectURL !== 'function') {
    return rawUrl;
  }
  try {
    let resolvedUrl = rawUrl;
    if (!rawUrl.startsWith('jxl-app:') && loc?.href) {
      try {
        resolvedUrl = new urlApi(rawUrl, loc.href).href;
      } catch {
        resolvedUrl = rawUrl;
      }
    }
    const res =
      fetchImpl === globalThis.fetch
        ? await globalThis.fetch(resolvedUrl)
        : await fetchImpl(resolvedUrl);
    if (!res || !res.ok) return rawUrl;
    const rawContentLength = res.headers?.get?.('content-length');
    const declaredBytes =
      rawContentLength != null && /^\d+$/.test(String(rawContentLength).trim())
        ? Number(String(rawContentLength).trim())
        : 0;
    if (declaredBytes > MAX_BLOB_HYDRATION_BYTES) {
      res.body?.cancel?.().catch?.(() => {});
      return rawUrl;
    }
    const targetType = mimeType || res.headers?.get?.('content-type') || 'application/octet-stream';
    let blob;
    if (typeof res.blob === 'function') {
      const rawBlob = await res.blob();
      blob =
        rawBlob.type === targetType || typeof rawBlob.slice !== 'function'
          ? rawBlob
          : rawBlob.slice(0, rawBlob.size, targetType);
    } else {
      const buf = await res.arrayBuffer();
      blob = new Blob([buf], { type: targetType });
    }
    const objUrl = urlApi.createObjectURL(blob);
    activeObjectUrls.push(objUrl);
    return objUrl;
  } catch {
    return rawUrl;
  }
}

function waitForVideoFrameReady(video, timeoutMs = 1200) {
  if (!video || typeof video.addEventListener !== 'function') {
    return Promise.resolve();
  }
  if (Number(video.readyState) >= 2) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    let settled = false;
    let timer = null;
    const finish = () => {
      if (settled) return;
      settled = true;
      if (timer !== null) clearTimeout(timer);
      video.removeEventListener?.('loadeddata', finish);
      video.removeEventListener?.('canplay', finish);
      video.removeEventListener?.('error', finish);
      resolve();
    };
    video.addEventListener('loadeddata', finish);
    video.addEventListener('canplay', finish);
    video.addEventListener('error', finish);
    timer = setTimeout(finish, timeoutMs);
  });
}

export function speakWith(words, doc = globalThis.document) {
  if (!words || typeof words !== 'object' || typeof globalThis.MutationObserver !== 'function' || !doc?.body) return null;
  const say = (text) => {
    const said = Object.hasOwn(words, text) ? words[text] : text;
    return typeof said === 'string' ? said : text;
  };
  const visit = (node) => {
    if (node.nodeType === 3) {
      const said = say(node.data);
      if (said !== node.data) node.data = said;
      return;
    }
    const label = node.getAttribute?.('aria-label');
    if (label && say(label) !== label) node.setAttribute('aria-label', say(label));
    for (const child of node.childNodes ?? []) visit(child);
  };
  const observer = new globalThis.MutationObserver((changes) => {
    for (const change of changes) {
      if (change.type === 'childList') change.addedNodes.forEach(visit);
      else visit(change.target);
    }
  });
  if (typeof doc.title === 'string') doc.title = say(doc.title);
  observer.observe(doc.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['aria-label'] });
  visit(doc.body);
  return observer;
}

export async function runVideoTrimSession(
  config,
  {
    open = openVideoTrim,
    post = postToSwift,
    fetchImpl = globalThis.fetch,
    urlApi = globalThis.URL,
    loc = globalThis.location,
    frameReadyTimeoutMs = 1200,
  } = {},
) {
  if (activeClose) {
    try {
      activeClose();
    } catch {}
    activeClose = null;
  }
  opened = false;
  const sessionId = ++activeSessionId;
  revokeActiveObjectUrls(urlApi);

  const width = Math.max(2, Math.round(Number(config?.width) || 640));
  const height = Math.max(2, Math.round(Number(config?.height) || 360));
  const duration = Math.max(0.05, Number(config?.duration) || 0.05);

  const source = {
    async getPrimaryVideoTrack() {
      return {
        displayWidth: width,
        displayHeight: height,
        async computeDuration() {
          return duration;
        },
      };
    },
    async computeDuration() {
      return duration;
    },
  };

  try {
    const choice = await open(source, {
      ...(Number.isFinite(config?.initialStart) ? { initialStart: config.initialStart } : {}),
      ...(Number.isFinite(config?.initialEnd) ? { initialEnd: config.initialEnd } : {}),
      ...(config?.initialResolution !== undefined
        ? { initialResolution: config.initialResolution }
        : {}),
      credit: VIDEO_TRIM_CREDIT,
      onReady: (handle) => {
        activeClose = () => handle.sheet.close('dismiss');
        void (async () => {
          try {
            const video = handle?.ui?.trimVideo;
            if (video) {
              video.setAttribute?.('webkit-playsinline', '');
              video.setAttribute?.('playsinline', '');
              if (typeof config?.posterDataUrl === 'string' && config.posterDataUrl.startsWith('data:')) {
                video.poster = config.posterDataUrl;
              } else if (config?.posterUrl) {
                video.poster = await hydrateMediaSource(config.posterUrl, 'image/jpeg', {
                  fetchImpl,
                  urlApi,
                  loc,
                });
              }
              if (config?.videoUrl) {
                const hydratedVideoUrl = await hydrateMediaSource(
                  config.videoUrl,
                  config?.mime || 'video/mp4',
                  {
                    fetchImpl,
                    urlApi,
                    loc,
                    knownBytes: Number(config?.videoBytes) || 0,
                  },
                );
                if (Number.isFinite(config?.initialStart) && config.initialStart > 0) {
                  video.addEventListener?.(
                    'loadedmetadata',
                    () => {
                      try {
                        video.currentTime = config.initialStart;
                      } catch {}
                    },
                    { once: true },
                  );
                }
                const waitBlobFrame = String(hydratedVideoUrl).startsWith('blob:');
                const frameReady = waitBlobFrame
                  ? waitForVideoFrameReady(video, frameReadyTimeoutMs)
                  : Promise.resolve();
                video.src = hydratedVideoUrl;
                video.load?.();
                await frameReady;
              }
            }
          } finally {
            if (sessionId === activeSessionId && activeClose) {
              opened = true;
              post({ type: 'opened' });
            }
          }
        })();
      },
    });
    activeClose = null;
    opened = false;
    revokeActiveObjectUrls(urlApi);
    if (!choice) {
      post({ type: 'cancel' });
      return null;
    }
    post({ type: 'done', choice });
    return choice;
  } catch (error) {
    activeClose = null;
    opened = false;
    revokeActiveObjectUrls(urlApi);
    post({
      type: 'error',
      message: error?.message || 'Could not open video trim sheet.',
    });
    return null;
  }
}

globalThis.rapierVideoTrim = Object.freeze({
  open(config) {
    if (opened && activeClose) {
      postToSwift({ type: 'opened' });
      return;
    }
    spoken ??= speakWith(config?.words);
    void runVideoTrimSession(config);
  },
  isOpened() {
    return opened;
  },
  close() {
    const fn = activeClose;
    activeClose = null;
    opened = false;
    revokeActiveObjectUrls();
    fn?.();
  },
});

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('error', (event) => {
    if (!opened) {
      postToSwift({
        type: 'error',
        message: event?.message || 'Could not open video trim sheet.',
      });
    }
  });
  window.addEventListener('unhandledrejection', (event) => {
    if (!opened) {
      postToSwift({
        type: 'error',
        message: event?.reason?.message || String(event?.reason || 'Could not open video trim sheet.'),
      });
    }
  });
}

if (typeof document !== 'undefined') {
  postToSwift({ type: 'ready' });
}
