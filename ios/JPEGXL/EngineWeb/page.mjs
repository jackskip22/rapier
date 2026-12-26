// SPDX-License-Identifier: MIT

const FRAME_PIXELS = 80_000_000;
const PIXELS = 24_000_000;
const FPS = 30;
const LONG_SIDE = 1920;
const SHORT_LONG_SIDE = 480;
const SECONDS = 60;
const PIXEL_RATE = 16_000_000;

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

postToSwift({ type: 'page' });

const failWorker = (code, message) => {
  postToSwift({ type: 'error', id: null, code, message });
};

let worker = null;
let workerReady = false;
let activeWorkerJobId = null;
const pendingWorkerJobs = [];
let mediabunnyReaderPromise = null;
const pageJobs = new Map();

function pumpPendingWorkerJobs() {
  if (!worker || !workerReady || activeWorkerJobId !== null || pendingWorkerJobs.length === 0) {
    return;
  }
  const nextJob = pendingWorkerJobs.shift();
  activeWorkerJobId = typeof nextJob?.id === 'string' && nextJob.id.length > 0 ? nextJob.id : null;
  worker.postMessage(nextJob);
}

function bootWorker() {
  if (worker) {
    try {
      worker.terminate();
    } catch {}
  }
  workerReady = false;
  activeWorkerJobId = null;
  const currentWorker = new Worker(new URL('./encoder.mjs', location.href), { type: 'module' });
  worker = currentWorker;
  currentWorker.onmessage = ({ data }) => {
    if (worker !== currentWorker) return;
    if (data?.type === 'ready') {
      workerReady = true;
      postToSwift(data);
      pumpPendingWorkerJobs();
      return;
    }
    if ((data?.type === 'done' || data?.type === 'error') && typeof data?.id === 'string' && data.id === activeWorkerJobId) {
      activeWorkerJobId = null;
      postToSwift(data);
      pumpPendingWorkerJobs();
      return;
    }
    postToSwift(data);
  };
  currentWorker.onerror = (event) => {
    if (worker !== currentWorker) return;
    event?.preventDefault?.();
    const msg = event?.message || 'The rapier-jxl worker stopped unexpectedly.';
    const failedId = activeWorkerJobId;
    activeWorkerJobId = null;
    workerReady = false;
    try {
      currentWorker.terminate();
    } catch {}
    worker = null;
    if (failedId) {
      postToSwift({ type: 'error', id: failedId, code: 'JXL_WORKER', message: msg });
      bootWorker();
    } else {
      failWorker('JXL_WORKER', msg);
    }
  };
  currentWorker.onmessageerror = () => {
    if (worker !== currentWorker) return;
    const failedId = activeWorkerJobId;
    activeWorkerJobId = null;
    workerReady = false;
    try {
      currentWorker.terminate();
    } catch {}
    worker = null;
    const msg = 'The rapier-jxl worker reply could not be deserialized.';
    if (failedId) {
      postToSwift({ type: 'error', id: failedId, code: 'JXL_WORKER', message: msg });
      bootWorker();
    } else {
      failWorker('JXL_WORKER', msg);
    }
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

const STREAM_SOURCE_MAX_CACHE_BYTES = 4 * 1024 * 1024;

async function fetchByteRange(inputUrl, start, end, signal) {
  const expected = end - start;
  if (expected <= 0) return new Uint8Array(0);
  const res = await fetch(inputUrl, {
    headers: { Range: `bytes=${start}-${end - 1}` },
    signal,
  });
  if (!res || (!res.ok && res.status !== 206)) {
    throw Object.assign(new Error(`Could not read video input (${res?.status ?? 'network'}).`), {
      code: 'JXL_IO',
    });
  }
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (res.status === 206) {
    if (bytes.byteLength === expected) return bytes;
    if (bytes.byteLength > expected) return bytes.subarray(0, expected);
    throw Object.assign(
      new Error(`Short video range read (${bytes.byteLength} of ${expected} bytes).`),
      { code: 'JXL_IO' },
    );
  }
  if (bytes.byteLength < end) {
    throw Object.assign(
      new Error(`Short video read (${bytes.byteLength} of ${end} bytes).`),
      { code: 'JXL_IO' },
    );
  }
  return bytes.subarray(start, end);
}

async function resolveVideoInputSize(inputUrl, job, signal) {
  if (Number.isInteger(job?.byteCount) && job.byteCount > 0) {
    return job.byteCount;
  }
  try {
    const headRes = await fetch(inputUrl, { method: 'HEAD', signal });
    if (headRes?.ok) {
      const acceptRanges = String(headRes.headers?.get?.('accept-ranges') || '').toLowerCase();
      const rawLength = headRes.headers?.get?.('content-length');
      const parsed =
        rawLength != null && /^\d+$/.test(String(rawLength).trim())
          ? Number(String(rawLength).trim())
          : NaN;
      if (Number.isInteger(parsed) && parsed > 0 && (!acceptRanges || acceptRanges === 'bytes')) {
        return parsed;
      }
    }
  } catch (err) {
    if (signal.aborted || err?.name === 'AbortError') throw err;
  }
  return null;
}

async function openVideoInputFactory(id, job, M, signal) {
  const inputUrl = `./in/${id}`;
  if (typeof M?.StreamSource === 'function') {
    const totalSize = await resolveVideoInputSize(inputUrl, job, signal);
    if (totalSize !== null) {
      return () =>
        new M.StreamSource({
          getSize: () => totalSize,
          read: (start, end) => fetchByteRange(inputUrl, start, end, signal),
          maxCacheSize: STREAM_SOURCE_MAX_CACHE_BYTES,
          prefetchProfile: 'fileSystem',
        });
    }
  }
  const inRes = await fetch(inputUrl, { signal });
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
  return () => file;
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

    const makeSource = await openVideoInputFactory(id, job, reader.Mediabunny, signal);
    signal.throwIfAborted();

    if (op === 'probeVideo') {
      const info = await reader.probe(makeSource(), signal);
      let posterWidth = 0;
      let posterHeight = 0;
      if (job.includePoster) {
        try {
          const shot = await reader.read(
            makeSource(),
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
    let lastProgressPercent = -1;

    const out = await reader.read(
      makeSource(),
      {
        signal,
        say: () => {},
        progress: (fraction) => {
          if (Number.isFinite(fraction)) {
            const clamped = Math.max(0, Math.min(1, fraction));
            const pct = Math.floor(clamped * 100);
            if (pct !== lastProgressPercent) {
              lastProgressPercent = pct;
              postToSwift({ type: 'progress', id, fraction: clamped });
            }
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

function rasterizeSvgPlan(width, height, longerSide = 0, maxPixels = 268_435_456) {
  const w = Math.round(Number(width) || 0);
  const h = Math.round(Number(height) || 0);
  if (!(w > 0 && h > 0)) {
    throw Object.assign(new Error('Choose a valid SVG image.'), { code: 'JXL_INPUT' });
  }
  let outW = w;
  let outH = h;
  const side = Math.round(Number(longerSide) || 0);
  if (side > 0 && Math.max(w, h) > side) {
    if (w >= h) {
      outW = side;
      outH = Math.max(1, Math.round((h * side) / w));
    } else {
      outH = side;
      outW = Math.max(1, Math.round((w * side) / h));
    }
  }
  if (outW * outH > maxPixels) {
    throw Object.assign(new Error(`Over ${Math.round(maxPixels / 1e6)} megapixels.`), { code: 'JXL_DIMENSIONS' });
  }
  return { width: outW, height: outH };
}

async function runPageSvgJob(job) {
  const { id } = job;
  const controller = new AbortController();
  const { signal } = controller;
  pageJobs.set(id, controller);
  postToSwift({ type: 'started', id });

  try {
    const res = await fetch(`./in/${id}`, { signal });
    if (!res.ok) {
      throw Object.assign(new Error(`Could not read SVG input (${res.status}).`), { code: 'JXL_IO' });
    }
    const rawBlob = await res.blob();
    const svgBlob = new Blob([rawBlob], { type: 'image/svg+xml' });
    const img = new Image();
    const objUrl = URL.createObjectURL(svgBlob);
    img.decoding = 'async';
    img.src = objUrl;
    try {
      await img.decode();
    } catch {
      throw Object.assign(new Error('Choose a valid SVG image.'), { code: 'JXL_INPUT' });
    } finally {
      URL.revokeObjectURL(objUrl);
    }
    signal.throwIfAborted();
    const opts = job.options || {};
    const plan = rasterizeSvgPlan(
      img.naturalWidth || img.width,
      img.naturalHeight || img.height,
      opts.longerSide || 0,
      opts.maxPixels || 268_435_456,
    );
    const canvas = document.createElement('canvas');
    canvas.width = plan.width;
    canvas.height = plan.height;
    let rgba;
    try {
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(img, 0, 0, plan.width, plan.height);
      const imgData = ctx.getImageData(0, 0, plan.width, plan.height);
      rgba = new Uint8Array(imgData.data.buffer, imgData.data.byteOffset, imgData.data.byteLength);
    } finally {
      canvas.width = 0;
      canvas.height = 0;
      img.removeAttribute('src');
    }
    await postBinaryOutput(id, 'result', rgba, signal);
    postToSwift({
      type: 'done',
      id,
      meta: { width: plan.width, height: plan.height },
    });
  } catch (error) {
    if (signal.aborted || error?.name === 'AbortError') {
      postToSwift({ type: 'error', id, code: 'JXL_CANCELED', message: 'Canceled.' });
      return;
    }
    postToSwift({
      type: 'error',
      id,
      code: error?.code || 'JXL_INPUT',
      message: error?.message || 'Choose a valid SVG image.',
    });
  } finally {
    pageJobs.delete(id);
  }
}

globalThis.rapierJXL = Object.freeze({
  run(job) {
    if (job?.op === 'probeVideo' || job?.op === 'readVideo') {
      runPageVideoJob(job);
      return;
    }
    if (job?.op === 'rasterizeSvg') {
      runPageSvgJob(job);
      return;
    }
    if (!worker) bootWorker();
    pendingWorkerJobs.push(job);
    pumpPendingWorkerJobs();
  },
  cancel(id) {
    const ctrl = pageJobs.get(id);
    if (ctrl) {
      ctrl.abort();
      return;
    }
    const queuedIdx = pendingWorkerJobs.findIndex((job) => job?.id === id);
    if (queuedIdx >= 0) {
      pendingWorkerJobs.splice(queuedIdx, 1);
      postToSwift({ type: 'error', id, code: 'JXL_CANCELED', message: 'Canceled.' });
      return;
    }
    if (activeWorkerJobId === id) {
      const blockedWorker = worker;
      worker = null;
      workerReady = false;
      activeWorkerJobId = null;
      try {
        blockedWorker?.terminate();
      } catch {}
      postToSwift({ type: 'error', id, code: 'JXL_CANCELED', message: 'Canceled.' });
      bootWorker();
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
    while (pendingWorkerJobs.length > 0) {
      const dropped = pendingWorkerJobs.shift();
      if (dropped?.id) {
        postToSwift({ type: 'error', id: dropped.id, code: 'JXL_CANCELED', message: 'Canceled.' });
      }
    }
    if (activeWorkerJobId) {
      const canceledId = activeWorkerJobId;
      activeWorkerJobId = null;
      postToSwift({ type: 'error', id: canceledId, code: 'JXL_CANCELED', message: 'Canceled.' });
    }
    bootWorker();
  },
  isSecure() {
    return Boolean(globalThis.isSecureContext);
  },
  planSvg: rasterizeSvgPlan,
  hasLoadedMediabunny() {
    return mediabunnyReaderPromise !== null;
  },
});
