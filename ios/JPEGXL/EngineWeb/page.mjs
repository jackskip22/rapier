// SPDX-License-Identifier: MIT
// Relays control messages between Swift's WKScriptMessageHandler (`rapierJXL`) and the dedicated
// Web Worker (`encoder.mjs`), and lazily loads Mediabunny 1.66.5 + `mediabunny-reader.mjs` on the
// page only when a non-AVFoundation video container (`probeVideo` / `readVideo`) is opened.
// Binary image and video payloads never cross the JSON control channel:
// inputs stream from `GET ./in/<id>` and outputs post to `POST ./out/<id>/<kind>`.

const FRAME_PIXELS = 80_000_000;
const PIXELS = 24_000_000;
const FPS = 30;
const LONG_SIDE = 1920;
const SHORT_LONG_SIDE = 480;
const SECONDS = 60;
const PIXEL_RATE = 16_000_000;

// Exact match for `repo/jxl/frames.mjs` `videoPlan`.
export function videoPlan(
  width,
  height,
  seconds,
  { fps = FPS, longSide = LONG_SIDE, width: chosenWidth = 0, height: chosenHeight = 0, budget = FRAME_PIXELS } = {},
) {
  const rate = Math.min(FPS, Math.max(1, fps));
  const span = Math.min(Number.isFinite(seconds) && seconds > 0 ? seconds : SECONDS, SECONDS);
  let size;
  if (chosenWidth > 0 && chosenHeight > 0) {
    const fit = Math.min(1, Math.sqrt(PIXELS / (chosenWidth * chosenHeight)));
    const even = (value) => Math.max(2, Math.floor((value * fit) / 2) * 2);
    size = { width: even(chosenWidth), height: even(chosenHeight) };
  } else {
    const side = Math.min(LONG_SIDE, Math.max(16, longSide));
    const long = Math.max(width, height);
    const frames = Math.ceil(span * rate);
    const floor = Math.min(1, Math.min(SHORT_LONG_SIDE, side) / long) ** 2 * width * height;
    const most = Math.max(
      floor,
      Math.min(Math.min(1, side / long) ** 2 * width * height, PIXEL_RATE / rate, budget / frames),
    );
    const scale = Math.min(1, Math.sqrt(most / (width * height)));
    const even = (value) => Math.max(2, Math.floor((value * scale) / 2) * 2);
    size = scale < 1 ? { width: even(width), height: even(height) } : { width, height };
  }
  const limit = Math.min(span, Math.floor(((budget / (size.width * size.height) / rate) * 10)) / 10);
  return {
    ...size,
    fps: rate,
    seconds: limit,
    cut: limit < (Number.isFinite(seconds) ? seconds : Infinity) - 1e-3,
    scaled: size.width !== width || size.height !== height,
  };
}

const postToSwift = (payload) => {
  const handler = globalThis.webkit?.messageHandlers?.rapierJXL;
  if (handler) {
    handler.postMessage(JSON.stringify(payload));
  }
};

const failWorker = (code, message) => {
  postToSwift({ type: 'error', id: null, code, message });
};

let worker = null;
let mediabunnyReaderPromise = null;
const pageJobs = new Map();

function bootWorker() {
  if (worker) {
    try {
      worker.terminate();
    } catch {}
  }
  worker = new Worker(new URL('./encoder.mjs', location.href), { type: 'module' });
  worker.onmessage = ({ data }) => {
    postToSwift(data);
  };
  worker.onerror = (event) => {
    event.preventDefault();
    const msg = event?.message || 'The rapier-jxl worker stopped unexpectedly.';
    try {
      worker.terminate();
    } catch {}
    worker = null;
    failWorker('JXL_WORKER', msg);
  };
  worker.onmessageerror = () => {
    try {
      worker.terminate();
    } catch {}
    worker = null;
    failWorker('JXL_WORKER', 'The rapier-jxl worker reply could not be deserialized.');
  };
}

function loadClassicScriptOnce(srcUrl) {
  if (globalThis.Mediabunny) return Promise.resolve(globalThis.Mediabunny);
  return new Promise((resolveScript, rejectScript) => {
    const script = document.createElement('script');
    script.src = srcUrl;
    script.async = true;
    script.onload = () => {
      if (globalThis.Mediabunny) {
        resolveScript(globalThis.Mediabunny);
      } else {
        rejectScript(new Error('Mediabunny script loaded without exposing global Mediabunny.'));
      }
    };
    script.onerror = () => {
      script.remove();
      rejectScript(new Error('Could not load Mediabunny 1.66.5 bundle.'));
    };
    (document.head || document.documentElement).append(script);
  });
}

async function ensureMediabunnyReader() {
  if (!mediabunnyReaderPromise) {
    mediabunnyReaderPromise = (async () => {
      const vendorURL = new URL('./vendor/mediabunny-1.66.5.min.js', location.href).href;
      const M = globalThis.Mediabunny || (await loadClassicScriptOnce(vendorURL));
      const { createMediabunnyReader } = await import(
        new URL('./vendor/mediabunny-reader.mjs', location.href).href
      );
      return createMediabunnyReader(M);
    })().catch((err) => {
      mediabunnyReaderPromise = null;
      throw err;
    });
  }
  return mediabunnyReaderPromise;
}

function normalizeVideoErrorMessage(rawMessage) {
  if (rawMessage === 'This browser cannot play this video.') {
    return 'This video cannot be played.';
  }
  return rawMessage || 'Could not read video frames.';
}

async function postBinaryOutput(id, kind, bytes, signal) {
  const res = await fetch(`./out/${id}/${kind}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream' },
    body: bytes,
    signal,
  });
  if (!res.ok) {
    throw Object.assign(new Error(`Loopback output POST failed (${res.status}).`), {
      code: 'JXL_IO',
    });
  }
}

async function runPageVideoJob(job) {
  const { id, op } = job;
  const controller = new AbortController();
  const { signal } = controller;
  pageJobs.set(id, controller);
  postToSwift({ type: 'started', id });

  try {
    const reader = await ensureMediabunnyReader();
    signal.throwIfAborted();

    const inRes = await fetch(`./in/${id}`, { signal });
    if (!inRes.ok) {
      throw Object.assign(new Error(`Could not read video input (${inRes.status}).`), {
        code: 'JXL_IO',
      });
    }
    const blob = await inRes.blob();
    const file =
      typeof File === 'function'
        ? new File([blob], job.fileName || 'video', { type: job.mime || '' })
        : blob;

    if (op === 'probeVideo') {
      const info = await reader.probe(file, signal);
      let posterWidth = 0;
      let posterHeight = 0;
      if (job.includePoster) {
        try {
          const shot = await reader.read(
            file,
            {
              signal,
              say: () => {},
              progress: () => {},
              start: 0,
              end: Math.min(info.duration, 0.05),
              fps: 1,
              longSide: 480,
              budget: 480 * 480,
            },
            videoPlan,
          );
          if (shot.frames.length > 0) {
            await postBinaryOutput(id, 'poster', shot.frames[0].data, signal);
            posterWidth = shot.width;
            posterHeight = shot.height;
          }
        } catch (posterErr) {
          if (signal.aborted || posterErr?.name === 'AbortError') throw posterErr;
        }
      }
      postToSwift({
        type: 'done',
        id,
        meta: {
          width: info.width,
          height: info.height,
          origin: info.origin,
          duration: info.duration,
          sound: Boolean(info.sound),
          posterWidth,
          posterHeight,
          mediabunnyVersion: reader.version,
        },
      });
      return;
    }

    const opts = job.options || {};
    const start = Number.isFinite(opts.start) ? Math.max(0, opts.start) : 0;
    const end = Number.isFinite(opts.end) && opts.end > 0 ? opts.end : Infinity;
    const fps = Number.isFinite(opts.fps) ? opts.fps : FPS;
    const longSide = Number.isFinite(opts.longSide) ? opts.longSide : LONG_SIDE;
    const width = Number.isFinite(opts.width) && opts.width > 0 ? opts.width : 0;
    const height = Number.isFinite(opts.height) && opts.height > 0 ? opts.height : 0;
    const budget = Number.isFinite(opts.budget) && opts.budget > 0 ? opts.budget : FRAME_PIXELS;

    const out = await reader.read(
      file,
      {
        signal,
        say: () => {},
        progress: (fraction) => {
          if (Number.isFinite(fraction)) {
            postToSwift({ type: 'progress', id, fraction: Math.max(0, Math.min(1, fraction)) });
          }
        },
        start,
        end,
        fps,
        longSide,
        width,
        height,
        budget,
      },
      videoPlan,
    );

    const frameBytes = out.width * out.height * 4;
    const packed = new Uint8Array(frameBytes * out.frames.length);
    const durations = new Array(out.frames.length);
    for (let i = 0; i < out.frames.length; i++) {
      packed.set(out.frames[i].data, i * frameBytes);
      durations[i] = Math.max(1, Math.round(out.frames[i].duration));
      out.frames[i].data = null;
    }
    out.frames.length = 0;

    await postBinaryOutput(id, 'result', packed, signal);
    postToSwift({
      type: 'done',
      id,
      meta: {
        width: out.width,
        height: out.height,
        fps: out.fps,
        seconds: out.seconds,
        frameCount: durations.length,
        durations,
        cut: Boolean(out.cut),
        scaled: Boolean(out.scaled),
        sound: Boolean(out.sound),
      },
    });
  } catch (error) {
    if (signal.aborted || error?.name === 'AbortError') {
      postToSwift({ type: 'error', id, code: 'JXL_CANCELED', message: 'Video reading canceled.' });
      return;
    }
    const code = error?.code || (error?.shown ? 'JXL_MEMORY' : 'JXL_INPUT');
    postToSwift({
      type: 'error',
      id,
      code,
      message: normalizeVideoErrorMessage(error?.message),
    });
  } finally {
    pageJobs.delete(id);
  }
}

if (typeof Worker === 'function' && typeof location === 'object') {
  bootWorker();
}

globalThis.rapierJXL = Object.freeze({
  run(job) {
    if (job?.op === 'probeVideo' || job?.op === 'readVideo') {
      runPageVideoJob(job);
      return;
    }
    if (!worker) bootWorker();
    worker.postMessage(job);
  },
  cancel(id) {
    const ctrl = pageJobs.get(id);
    if (ctrl) {
      ctrl.abort();
      return;
    }
    worker?.postMessage({ type: 'cancel', id });
  },
  recycle() {
    for (const ctrl of pageJobs.values()) {
      try {
        ctrl.abort();
      } catch {}
    }
    pageJobs.clear();
    bootWorker();
  },
  isSecure() {
    return Boolean(globalThis.isSecureContext);
  },
  hasLoadedMediabunny() {
    return mediabunnyReaderPromise !== null;
  },
});
