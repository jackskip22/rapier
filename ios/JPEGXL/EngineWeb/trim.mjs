// SPDX-License-Identifier: MIT
// Thin WKWebView host for Video Shrinker's shared trim sheet and resolution bar
// (`vendor/video-trim.mjs`, staged directly from `repo/family/video-trim.mjs`).
import { openVideoTrim } from './vendor/video-trim.mjs';

export const VIDEO_TRIM_CREDIT = Object.freeze({
  prefix: 'powered by ',
  label: 'shrinker.video',
  href: 'https://shrinker.video',
});

const postToSwift = (payload) => {
  const handler = globalThis.webkit?.messageHandlers?.rapierVideoTrim;
  if (handler) {
    handler.postMessage(JSON.stringify(payload));
  }
};

let activeClose = null;

export async function runVideoTrimSession(
  config,
  { open = openVideoTrim, post = postToSwift } = {},
) {
  if (activeClose) {
    try {
      activeClose();
    } catch {}
    activeClose = null;
  }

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
        const video = handle?.ui?.trimVideo;
        if (video) {
          video.setAttribute?.('webkit-playsinline', '');
          if (config?.posterUrl) {
            video.poster = config.posterUrl;
          }
          if (config?.videoUrl) {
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
            video.src = config.videoUrl;
            video.load?.();
          }
        }
        post({ type: 'opened' });
      },
    });
    activeClose = null;
    if (!choice) {
      post({ type: 'cancel' });
      return null;
    }
    post({ type: 'done', choice });
    return choice;
  } catch (error) {
    activeClose = null;
    post({
      type: 'error',
      message: error?.message || 'Could not open video trim sheet.',
    });
    return null;
  }
}

globalThis.rapierVideoTrim = Object.freeze({
  open(config) {
    void runVideoTrimSession(config);
  },
  close() {
    const fn = activeClose;
    activeClose = null;
    fn?.();
  },
});

if (typeof document !== 'undefined') {
  postToSwift({ type: 'ready' });
}
