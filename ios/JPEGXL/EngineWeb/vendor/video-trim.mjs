// SPDX-License-Identifier: AGPL-3.0-only
// Video Shrinker's trim sheet and resolution bar, shared everywhere video is trimmed and resized.

export const VIDEO_RESOLUTIONS = Object.freeze([360, 480, 720, 1080, 0]);
export const VIDEO_TRIM_STEPS = Object.freeze([0.25, 0.5, 1, 5, 15]);
export const VIDEO_TRIM_STEP_LABELS = Object.freeze(['250 ms', '500 ms', '1 s', '5 s', '15 s']);

export const VIDEO_TRIM_CSS = '.trim-preview{width:min(100%,256px);max-height:144px;aspect-ratio:16/9;margin:0 auto 10px}'
  + '.settings-segment.resolution-bar{width:min(100%,380px);margin:10px auto 0;grid-template-columns:repeat(5,minmax(0,1fr))}'
  + '.settings-segment.resolution-bar button{height:44px;padding:0 2px;font-size:10px;letter-spacing:.04em}'
  + '.trim-body{padding:4px 14px max(24px,env(safe-area-inset-bottom));overflow-y:auto;overscroll-behavior:contain}'
  + '.trim-times{display:grid;grid-template-columns:minmax(0,1fr) 60px minmax(0,1fr);align-items:end;gap:2px}'
  + '.time-side{display:grid;grid-template-columns:1fr 1fr;align-items:center;gap:0}'
  + '.nudge{width:100%;height:42px;background:transparent;font:400 26px/1 var(--sans);cursor:pointer;touch-action:none;user-select:none;-webkit-user-select:none}'
  + '.time-input{grid-column:1/-1;grid-row:1;width:100%;min-width:0;height:44px;border:0;background:var(--surface-2);text-align:center;font:600 12px/1 var(--mono);font-variant-numeric:tabular-nums;padding:0 3px}'
  + '.step-button{align-self:end;min-width:0;height:42px;padding:0;border:0;background:transparent;font:600 24px/1 var(--sans);letter-spacing:-.04em;cursor:pointer;white-space:nowrap}'
  + '.timeline-stack{display:grid;gap:4px;margin:12px 8px 2px}'
  + '.timeline-rail{position:relative;height:42px;touch-action:none}'
  + '.rail-track,.rail-fill{position:absolute;left:0;top:20px;height:2px}'
  + '.rail-track{right:0;background:var(--surface-2)}'
  + '.rail-fill{background:var(--text)}'
  + '.seek-rail{cursor:ew-resize}'
  + '.trim-rail{cursor:default}'
  + '.trim-handle{position:absolute;z-index:2;top:0;width:44px;height:42px;margin-left:-22px;background:transparent;touch-action:none;cursor:ew-resize}'
  + '.trim-handle::before{content:"";position:absolute;left:21px;top:0;width:2px;height:42px;background:var(--text);border-radius:2px}'
  + '.trim-playhead{position:absolute;z-index:2;top:4px;width:34px;height:34px;margin-left:-17px;background:transparent;display:grid;place-items:center;touch-action:none;cursor:ew-resize}'
  + '.trim-playhead span{width:22px;height:22px;border:1.7px solid var(--text);border-radius:50%;background:var(--surface);transition:background 70ms linear}'
  + '.trim-playhead.dragging span{background:var(--text)}'
  + '.trim-current{height:18px;text-align:center;color:var(--muted);font:600 11px/18px var(--mono);font-variant-numeric:tabular-nums}'
  + '.playback-controls{display:grid;grid-template-columns:64px 100px 64px;align-items:center;justify-content:center;gap:12px;margin:6px auto 0}'
  + '.play-button{width:100px;height:96px;margin:0;display:grid;place-items:center;background:transparent;color:var(--text);border:0;cursor:pointer}'
  + '.play-button svg{width:54px;height:54px;fill:none}'
  + '.play-button.tap-pressed .play-shape,.play-button:active .play-shape{fill:currentColor;stroke:currentColor}'
  + '.scan-button{width:64px;height:64px;display:grid;place-items:center;background:transparent;color:var(--text);border:0;cursor:pointer;touch-action:none;user-select:none}'
  + '.scan-button svg{width:30px;height:30px;fill:none}'
  + '.scan-button.tap-pressed .scan-shape,.scan-button.scanning .scan-shape{fill:currentColor;stroke:currentColor}';

const scopeHostCss = css => css.replace(/([^{}]+)\{/g, (_m, sel) => `${sel.split(',').map(s => `.video-trim-host ${s.trim()}`).join(',')}{`);

export const VIDEO_TRIM_HOST_CSS = '.video-trim-host{--surface:var(--color-bg,var(--background-primary,#111));--surface-2:var(--color-surface-2,var(--background-secondary,#1c1c1c));--text:var(--color-text,var(--text-normal,#f5f5f3));--muted:var(--color-text-muted,var(--text-muted,#8b8b87));--scrim:rgba(0,0,0,.52);--danger:var(--text-error,#ffb4ab);--sans:var(--font-sans,var(--font-interface,system-ui,sans-serif));--mono:var(--font-mono,var(--font-monospace,monospace));--ease:cubic-bezier(.2,.8,.2,1);--target:48px;position:fixed;inset:0;z-index:1000;background:var(--scrim);opacity:0;pointer-events:none;visibility:hidden;transition:opacity .2s ease,visibility 0s linear .2s;font-family:var(--sans);color:var(--text);box-sizing:border-box}'
  + '.video-trim-host *,.video-trim-host *::before,.video-trim-host *::after{box-sizing:border-box}'
  + '.video-trim-host.open{opacity:1;pointer-events:auto;visibility:visible;transition-delay:0s}'
  + '.video-trim-host button,.video-trim-host input{margin:0;padding:0;border:0;border-radius:0;box-shadow:none;font:inherit;color:inherit}'
  + '.video-trim-host button{touch-action:manipulation}'
  + '.video-trim-host button:focus-visible,.video-trim-host input:focus-visible{outline:none;text-decoration:underline;text-underline-offset:3px}'
  + '.video-trim-host .sheet{position:absolute;left:0;right:0;bottom:0;width:min(100%,560px);max-height:min(92svh,760px);margin:auto;background:var(--surface);color:var(--text);transform:translateY(100%);transition:transform .3s var(--ease);display:flex;flex-direction:column;overflow:hidden;border:0;border-radius:0;box-shadow:none}'
  + '.video-trim-host .sheet:focus{outline:none}'
  + '.video-trim-host .sheet.dragging{transition:none}'
  + '.video-trim-host.open .sheet{transform:translateY(0)}'
  + '.video-trim-host .sheet-head{flex-shrink:0;min-height:58px;display:flex;align-items:center;padding:6px 10px 6px 20px;touch-action:none}'
  + '.video-trim-host .sheet-title{margin:0 auto 0 0;font-size:18px;font-weight:620;letter-spacing:-.035em;text-transform:lowercase}'
  + '.video-trim-host .sheet-action{min-height:44px;padding:0 10px;background:transparent;font:620 17px/1 var(--sans);letter-spacing:-.025em;cursor:pointer}'
  + '.video-trim-host .video-preview{background:var(--surface-2);object-fit:contain;display:block}'
  + '.video-trim-host .settings-segment{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));background:var(--surface-2)}'
  + '.video-trim-host .settings-segment button{height:44px;background:transparent;font:650 10px/1.15 var(--sans);letter-spacing:.04em;text-transform:uppercase;cursor:pointer;padding:0 2px}'
  + '.video-trim-host .settings-segment button[data-active=true]{background:var(--text);color:var(--surface)}'
  + '.video-trim-host .settings-segment button:disabled{opacity:.28;cursor:default}'
  + scopeHostCss(VIDEO_TRIM_CSS)
  + '.video-trim-host .sheet-note{margin:0;color:var(--muted);font:500 11px/1.55 var(--sans);text-align:center;overflow-wrap:anywhere}'
  + '.video-trim-host .sheet-note:empty{display:none}'
  + '.video-trim-host .error-note{color:var(--danger);padding:0 0 8px}'
  + '.video-trim-host .video-trim-credit{margin-top:10px}'
  + '.video-trim-host .video-trim-credit a{color:inherit;text-decoration:underline;text-underline-offset:3px}'
  + '@media(max-width:430px){.video-trim-host .trim-times{gap:0}.video-trim-host .step-button{font-size:21px}}';

export const VIDEO_RESOLUTION_BAR_HTML = `<div class="settings-segment resolution-bar" id="resolution-bar" role="group" aria-label="Resolution">
        <button type="button" data-resolution="360">360p</button>
        <button type="button" data-resolution="480">480p</button>
        <button type="button" data-resolution="720" data-active="true" aria-pressed="true">720p</button>
        <button type="button" data-resolution="1080">1080p</button>
        <button type="button" data-resolution="0">Original</button>
      </div>`;

export const VIDEO_TRIM_SHEET_HTML = `<div class="overlay" id="trim-overlay" aria-hidden="true"><aside class="sheet" id="trim-panel" role="dialog" aria-modal="true" aria-labelledby="trim-title" tabindex="-1">
  <div class="sheet-head"><h2 class="sheet-title" id="trim-title">trim</h2><button class="sheet-action" id="trim-done" type="button">Done</button></div>
  <div class="trim-body">
    <video class="video-preview trim-preview" id="trim-video" playsinline preload="auto" aria-label="Trim preview"></video>
    <div class="trim-times">
      <div class="time-side"><button class="nudge" type="button" data-nudge="start:-1" aria-label="Move start earlier">−</button><input class="time-input" id="trim-start" aria-label="Trim start"><button class="nudge" type="button" data-nudge="start:1" aria-label="Move start later">+</button></div>
      <button class="step-button" id="trim-step" type="button" aria-label="Change trim step">1 s</button>
      <div class="time-side"><button class="nudge" type="button" data-nudge="end:-1" aria-label="Move end earlier">−</button><input class="time-input" id="trim-end" aria-label="Trim end"><button class="nudge" type="button" data-nudge="end:1" aria-label="Move end later">+</button></div>
    </div>
    <div class="timeline-stack">
      <div class="timeline-rail seek-rail" id="seek-rail" aria-label="Playback position"><div class="rail-track"></div><div class="rail-fill" id="seek-fill"></div><button class="trim-playhead" id="trim-playhead" type="button" role="slider" aria-label="Playback position"><span></span></button></div>
      <div class="trim-current" id="trim-current">00:00:00.000</div>
      <div class="timeline-rail trim-rail" id="trim-rail" aria-label="Trim range"><div class="rail-track"></div><div class="rail-fill" id="trim-fill"></div><button class="trim-handle" id="trim-start-handle" data-handle="start" type="button" role="slider" aria-label="Trim start"></button><button class="trim-handle" id="trim-end-handle" data-handle="end" type="button" role="slider" aria-label="Trim end"></button></div>
    </div>
    <div class="playback-controls">
      <button class="scan-button tap-fill" id="trim-rewind" type="button" aria-label="Step back"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path class="scan-shape" d="m11 19-9-7 9-7v14Zm11 0-9-7 9-7v14Z"/></svg></button>
      <button class="play-button tap-fill" id="trim-play" type="button" aria-label="Play selection"><svg id="trim-play-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path class="play-shape" d="m8 5 11 7-11 7V5Z"/></svg></button>
      <button class="scan-button tap-fill" id="trim-forward" type="button" aria-label="Step forward"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path class="scan-shape" d="m2 5 9 7-9 7V5Zm11 0 9 7-9 7V5Z"/></svg></button>
    </div>
    <p class="sheet-note error-note" id="trim-status" role="status"></p>
  </div>
</aside></div>`;

export function clampTrim(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

export function defaultVideoResolution(meta) {
  const shortEdge = Math.min(Number(meta?.width) || 0, Number(meta?.height) || 0);
  return shortEdge > 720 ? 720 : 0;
}

export function videoDimensions(meta, resolution = 720) {
  const srcW = Math.max(2, Math.round(Number(meta?.width) || 640));
  const srcH = Math.max(2, Math.round(Number(meta?.height) || 360));
  const evenSrcW = Math.max(2, Math.floor(srcW / 2) * 2);
  const evenSrcH = Math.max(2, Math.floor(srcH / 2) * 2);
  const target = Number(resolution) || 0;
  if (target <= 0) return { width: evenSrcW, height: evenSrcH };
  const landscape = srcW >= srcH;
  const maxW = landscape ? Math.ceil((target * 16) / 18) * 2 : target;
  const maxH = landscape ? target : Math.ceil((target * 16) / 18) * 2;
  const ratio = Math.min(1, maxW / srcW, maxH / srcH);
  return {
    width: Math.max(2, Math.min(evenSrcW, Math.round((srcW * ratio) / 2) * 2)),
    height: Math.max(2, Math.min(evenSrcH, Math.round((srcH * ratio) / 2) * 2)),
  };
}

export function formatTrimTimeMs(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) seconds = 0;
  let ms = Math.round(seconds * 1000);
  const h = Math.floor(ms / 3600000); ms -= h * 3600000;
  const m = Math.floor(ms / 60000); ms -= m * 60000;
  const s = Math.floor(ms / 1000); ms -= s * 1000;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(ms).padStart(3, '0')}`;
}

export function parseTrimTime(value) {
  const text = String(value || '').trim();
  if (!/^\d+(?::\d{1,2}){0,2}(?:\.\d+)?$/.test(text)) return null;
  const parts = text.split(':').map(Number);
  if (parts.length > 1 && parts.slice(1).some(p => p >= 60)) return null;
  const seconds = parts.reduce((acc, p) => acc * 60 + p, 0);
  return Number.isFinite(seconds) && seconds >= 0 ? seconds : null;
}

export function trimStepSpeech(seconds) {
  return seconds < 1 ? `${seconds * 1000} milliseconds` : `${seconds} second${seconds === 1 ? '' : 's'}`;
}

export function setTrimPlayIcon(doc, playButton, playIcon, playing) {
  playButton.setAttribute('aria-label', playing ? 'Pause selection' : 'Play selection');
  const svgNs = 'http://www.w3.org/2000/svg';
  const path = typeof doc?.createElementNS === 'function'
    ? doc.createElementNS(svgNs, 'path')
    : doc.createElement('path');
  if (playing) {
    path.setAttribute('d', 'M8 6h3v12H8zM13 6h3v12h-3z');
    path.setAttribute('fill', 'currentColor');
    path.setAttribute('stroke', 'none');
  } else {
    path.setAttribute('class', 'play-shape');
    path.setAttribute('d', 'm8 5 11 7-11 7V5Z');
  }
  playIcon.replaceChildren(path);
}

export function bindTrimTapFill(buttons) {
  for (const btn of buttons) {
    if (!btn) continue;
    btn.addEventListener('pointerdown', () => btn.classList.add('tap-pressed'));
    for (const t of ['pointerup', 'pointercancel', 'pointerleave']) {
      btn.addEventListener(t, () => btn.classList.remove('tap-pressed'));
    }
  }
}

export function bindSheetSwipeDown(panel, onClose) {
  const head = panel?.querySelector('.sheet-head');
  if (!head) return;
  let startY = 0;
  let curY = 0;
  let active = false;
  head.addEventListener('pointerdown', e => {
    if (e.target?.closest?.('button')) return;
    startY = curY = e.clientY;
    active = true;
    panel.classList.add('dragging');
    try { head.setPointerCapture(e.pointerId); } catch {}
  });
  head.addEventListener('pointermove', e => {
    if (!active) return;
    curY = e.clientY;
    panel.style.transform = `translateY(${Math.min(Math.max(0, curY - startY), panel.offsetHeight || 600)}px)`;
  });
  const endSwipe = e => {
    if (!active) return;
    active = false;
    const dy = curY - startY;
    panel.classList.remove('dragging');
    panel.style.transform = '';
    if (e.type !== 'pointercancel' && dy > 72) onClose();
  };
  head.addEventListener('pointerup', endSwipe);
  head.addEventListener('pointercancel', endSwipe);
}

export function mountVideoResolutionBar(bar, options = {}) {
  const buttons = Array.from(bar?.querySelectorAll('[data-resolution]') || []);
  let current = Number(options.initialResolution ?? 720);
  for (const btn of buttons) {
    btn.addEventListener('click', () => {
      if (btn.disabled) return;
      current = Number(btn.dataset.resolution);
      options.onSelect?.(current);
    });
  }
  function sync({ resolution = current, meta = null, disabled = false } = {}) {
    current = Number(resolution);
    const shortEdge = meta ? Math.min(Number(meta.width) || 0, Number(meta.height) || 0) : 0;
    for (const btn of buttons) {
      const r = Number(btn.dataset.resolution);
      const active = String(r) === String(current);
      btn.dataset.active = String(active);
      btn.setAttribute('aria-pressed', String(active));
      if (disabled) {
        btn.disabled = true;
      } else if (meta) {
        btn.disabled = r > 0 && r > shortEdge && current !== r;
      } else {
        btn.disabled = false;
      }
    }
  }
  return Object.freeze({
    sync,
    getResolution: () => current,
  });
}

export function mountVideoTrimSheet(ui, options = {}) {
  const doc = options.document || globalThis.document;
  const raf = options.requestAnimationFrame || globalThis.requestAnimationFrame || (fn => setTimeout(fn, 16));
  const caf = options.cancelAnimationFrame || globalThis.cancelAnimationFrame || clearTimeout;
  const state = options.state || {
    meta: null,
    trimStart: 0,
    trimEnd: 0,
    trimStepIndex: 2,
    previewPosition: 0,
    previewPlaying: false,
    previewRaf: 0,
    draggingPlayhead: false,
    activeTrimHandle: null,
    trimPointerId: null,
    trimDragOffset: 0,
  };

  let seekPending = false;
  let queuedSeekTime = null;

  function syncVideoTime(targetTime) {
    if (options.onSeekFrame) options.onSeekFrame(targetTime);
    if (!ui.trimVideo?.src && !ui.trimVideo?.getAttribute?.('src')) return;
    if (seekPending) {
      queuedSeekTime = targetTime;
      return;
    }
    seekPending = true;
    try {
      ui.trimVideo.currentTime = targetTime;
    } catch {
      seekPending = false;
    }
  }

  ui.trimVideo?.addEventListener('seeked', () => {
    seekPending = false;
    if (queuedSeekTime !== null) {
      const next = queuedSeekTime;
      queuedSeekTime = null;
      syncVideoTime(next);
    }
  });

  ui.trimVideo?.addEventListener('loadeddata', () => {
    if (ui.trimVideo.paused && ui.trimVideo.currentTime === 0 && ui.trimVideo.duration > 0.05) {
      try { ui.trimVideo.currentTime = 0.001; } catch {}
    }
  });

  function renderStep() {
    const idx = state.trimStepIndex ?? 2;
    const seconds = VIDEO_TRIM_STEPS[idx];
    ui.trimStep.textContent = VIDEO_TRIM_STEP_LABELS[idx];
    ui.trimStep.setAttribute('aria-label', `Change trim step. Current step ${trimStepSpeech(seconds)}.`);
  }

  function render() {
    if (!state.meta) return;
    const dur = Math.max(0.001, state.meta.duration);
    state.previewPosition = clampTrim(state.previewPosition, state.trimStart, state.trimEnd);
    const startPct = clampTrim((state.trimStart / dur) * 100, 0, 100);
    const endPct = clampTrim((state.trimEnd / dur) * 100, 0, 100);
    const playPct = clampTrim((state.previewPosition / dur) * 100, startPct, endPct);
    if (doc.activeElement !== ui.trimStart) ui.trimStart.value = formatTrimTimeMs(state.trimStart);
    if (doc.activeElement !== ui.trimEnd) ui.trimEnd.value = formatTrimTimeMs(state.trimEnd);
    ui.trimStartHandle.style.left = `${startPct}%`;
    ui.trimEndHandle.style.left = `${endPct}%`;
    ui.trimPlayhead.style.left = `${playPct}%`;
    for (const fill of [ui.seekFill, ui.trimFill]) {
      fill.style.left = `${startPct}%`;
      fill.style.width = `${Math.max(0, endPct - startPct)}%`;
    }
    for (const [handle, min, max, val] of [
      [ui.trimStartHandle, 0, state.trimEnd, state.trimStart],
      [ui.trimEndHandle, state.trimStart, dur, state.trimEnd],
      [ui.trimPlayhead, state.trimStart, state.trimEnd, state.previewPosition],
    ]) {
      handle.setAttribute('aria-valuemin', String(min));
      handle.setAttribute('aria-valuemax', String(max));
      handle.setAttribute('aria-valuenow', String(val));
      handle.setAttribute('aria-valuetext', formatTrimTimeMs(val));
    }
    renderStep();
    ui.trimCurrent.textContent = formatTrimTimeMs(state.previewPosition);
  }

  function stopPlayback() {
    if (state.previewRaf) {
      caf(state.previewRaf);
      state.previewRaf = 0;
    }
    if (ui.trimVideo && !ui.trimVideo.paused) ui.trimVideo.pause();
    state.previewPlaying = false;
    setTrimPlayIcon(doc, ui.trimPlay, ui.trimPlayIcon, false);
  }

  function tickPlayback() {
    if (!state.previewPlaying) return;
    state.previewPosition = ui.trimVideo.currentTime;
    if (state.previewPosition >= state.trimEnd - 0.01 || ui.trimVideo.ended) {
      state.previewPosition = state.trimEnd;
      stopPlayback();
      render();
      return;
    }
    render();
    state.previewRaf = raf(tickPlayback);
  }

  async function togglePlayback() {
    if (!state.meta) return;
    if (state.previewPlaying) {
      stopPlayback();
      return;
    }
    if (state.previewPosition >= state.trimEnd - 0.02 || state.previewPosition < state.trimStart) {
      state.previewPosition = state.trimStart;
    }
    ui.trimVideo.currentTime = state.previewPosition;
    try {
      await ui.trimVideo.play();
      state.previewPlaying = true;
      setTrimPlayIcon(doc, ui.trimPlay, ui.trimPlayIcon, true);
      state.previewRaf = raf(tickPlayback);
    } catch (err) {
      ui.trimStatus.textContent = err?.message || 'Preview playback unavailable.';
    }
  }

  function setEdge(which, value) {
    if (!state.meta || !Number.isFinite(value)) return;
    stopPlayback();
    const dur = state.meta.duration;
    const minGap = Math.min(0.05, dur);
    if (which === 'start') {
      state.trimStart = clampTrim(value, 0, Math.max(0, state.trimEnd - minGap));
      state.previewPosition = state.trimStart;
    } else {
      state.trimEnd = clampTrim(value, Math.min(dur, state.trimStart + minGap), dur);
      state.previewPosition = Math.max(state.trimStart, state.trimEnd - Math.min(2, state.trimEnd - state.trimStart));
    }
    syncVideoTime(state.previewPosition);
    options.onEdgeChange?.(state.trimStart, state.trimEnd);
    render();
    options.onChange?.(state.trimStart, state.trimEnd);
  }

  function seekTo(value) {
    if (!state.meta || !Number.isFinite(value)) return;
    state.previewPosition = clampTrim(value, state.trimStart, state.trimEnd);
    syncVideoTime(state.previewPosition);
    render();
  }

  function railTime(event, rail) {
    const rect = rail.getBoundingClientRect();
    return rect.width > 0 ? clampTrim((event.clientX - rect.left) / rect.width, 0, 1) * state.meta.duration : state.previewPosition;
  }

  function open() {
    if (!state.meta) return;
    ui.trimStatus.textContent = '';
    if (state.previewPosition < state.trimStart || state.previewPosition > state.trimEnd) {
      state.previewPosition = state.trimStart;
    }
    syncVideoTime(state.previewPosition);
    render();
    if (options.openOverlay) {
      options.openOverlay(ui.trimOverlay, ui.trimPanel);
    } else {
      ui.trimOverlay.classList.add('open');
      ui.trimOverlay.setAttribute('aria-hidden', 'false');
      ui.trimDone.focus({ preventScroll: true });
    }
  }

  function close(reason = 'done') {
    if (!ui.trimOverlay.classList.contains('open')) return false;
    if (doc.activeElement === ui.trimStart || doc.activeElement === ui.trimEnd) {
      doc.activeElement.blur();
    }
    stopPlayback();
    state.draggingPlayhead = false;
    state.activeTrimHandle = null;
    state.trimPointerId = null;
    ui.trimPlayhead.classList.remove('dragging');
    options.onChange?.(state.trimStart, state.trimEnd);
    if (options.closeOverlay) {
      options.closeOverlay(ui.trimOverlay);
    } else {
      ui.trimOverlay.classList.remove('open');
      ui.trimOverlay.setAttribute('aria-hidden', 'true');
    }
    options.onClose?.(reason, { start: state.trimStart, end: state.trimEnd });
    return true;
  }

  ui.trimDone.addEventListener('click', () => close('done'));
  ui.trimOverlay.addEventListener('click', e => {
    if (e.target === ui.trimOverlay && options.cancelable !== false) close('dismiss');
  });
  ui.trimStep.addEventListener('click', () => {
    state.trimStepIndex = ((state.trimStepIndex ?? 2) + 1) % VIDEO_TRIM_STEPS.length;
    render();
  });

  const nudgeButtons = Array.from(ui.trimPanel?.querySelectorAll('[data-nudge]') || []);
  for (const btn of nudgeButtons) {
    btn.addEventListener('click', () => {
      const [which, dir] = btn.dataset.nudge.split(':');
      const base = which === 'start' ? state.trimStart : state.trimEnd;
      setEdge(which, base + Number(dir) * VIDEO_TRIM_STEPS[state.trimStepIndex ?? 2]);
    });
  }

  ui.trimStart.addEventListener('change', () => {
    const val = parseTrimTime(ui.trimStart.value);
    if (val === null) ui.trimStatus.textContent = 'Enter seconds or hh:mm:ss.mmm.';
    else { ui.trimStatus.textContent = ''; setEdge('start', val); }
    ui.trimStart.value = formatTrimTimeMs(state.trimStart);
  });
  ui.trimEnd.addEventListener('change', () => {
    const val = parseTrimTime(ui.trimEnd.value);
    if (val === null) ui.trimStatus.textContent = 'Enter seconds or hh:mm:ss.mmm.';
    else { ui.trimStatus.textContent = ''; setEdge('end', val); }
    ui.trimEnd.value = formatTrimTimeMs(state.trimEnd);
  });

  ui.seekRail.addEventListener('pointerdown', e => {
    if (!state.meta || (e.pointerType === 'mouse' && e.button !== 0)) return;
    e.preventDefault();
    stopPlayback();
    state.trimPointerId = e.pointerId;
    state.draggingPlayhead = true;
    ui.trimPlayhead.classList.add('dragging');
    try { ui.seekRail.setPointerCapture(e.pointerId); } catch {}
    seekTo(railTime(e, ui.seekRail));
  });
  ui.seekRail.addEventListener('pointermove', e => {
    if (!state.draggingPlayhead || e.pointerId !== state.trimPointerId) return;
    e.preventDefault();
    seekTo(railTime(e, ui.seekRail));
  });
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    ui.seekRail.addEventListener(type, e => {
      if (!state.draggingPlayhead || (e.pointerId !== undefined && e.pointerId !== state.trimPointerId)) return;
      state.draggingPlayhead = false;
      state.trimPointerId = null;
      ui.trimPlayhead.classList.remove('dragging');
    });
  }

  ui.trimRail.addEventListener('pointerdown', e => {
    if (!state.meta || (e.pointerType === 'mouse' && e.button !== 0)) return;
    const handle = e.target?.closest?.('.trim-handle');
    if (!handle) return;
    e.preventDefault();
    stopPlayback();
    state.trimPointerId = e.pointerId;
    const pos = railTime(e, ui.trimRail);
    const rect = ui.trimRail.getBoundingClientRect();
    const overlaps = ((state.trimEnd - state.trimStart) / state.meta.duration) * rect.width < 44;
    state.activeTrimHandle = overlaps ? (pos < (state.trimStart + state.trimEnd) / 2 ? 'start' : 'end') : handle.dataset.handle;
    const edge = state.activeTrimHandle === 'start' ? state.trimStart : state.trimEnd;
    state.trimDragOffset = edge - pos;
    try { ui.trimRail.setPointerCapture(e.pointerId); } catch {}
  });
  ui.trimRail.addEventListener('pointermove', e => {
    if (!state.activeTrimHandle || e.pointerId !== state.trimPointerId) return;
    e.preventDefault();
    setEdge(state.activeTrimHandle, railTime(e, ui.trimRail) + state.trimDragOffset);
  });
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    ui.trimRail.addEventListener(type, e => {
      if (!state.activeTrimHandle || (e.pointerId !== undefined && e.pointerId !== state.trimPointerId)) return;
      state.activeTrimHandle = null;
      state.trimPointerId = null;
    });
  }

  for (const [handle, kind] of [
    [ui.trimStartHandle, 'start'],
    [ui.trimEndHandle, 'end'],
    [ui.trimPlayhead, 'play'],
  ]) {
    handle.addEventListener('keydown', e => {
      if (!state.meta || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) return;
      e.preventDefault();
      const cur = kind === 'start' ? state.trimStart : kind === 'end' ? state.trimEnd : state.previewPosition;
      const next = e.key === 'Home' ? 0 : e.key === 'End' ? state.meta.duration
        : cur + (['ArrowLeft', 'ArrowDown'].includes(e.key) ? -1 : 1) * VIDEO_TRIM_STEPS[state.trimStepIndex ?? 2] * (e.shiftKey ? 5 : 1);
      if (kind === 'play') seekTo(next);
      else setEdge(kind, next);
    });
  }

  ui.trimPlay.addEventListener('click', () => void togglePlayback());
  ui.trimRewind.addEventListener('click', () => seekTo(state.previewPosition - VIDEO_TRIM_STEPS[state.trimStepIndex ?? 2]));
  ui.trimForward.addEventListener('click', () => seekTo(state.previewPosition + VIDEO_TRIM_STEPS[state.trimStepIndex ?? 2]));

  if (options.swipeDown !== false) {
    bindSheetSwipeDown(ui.trimPanel, () => {
      if (options.cancelable !== false) close('dismiss');
    });
  }
  if (options.tapFill !== false) {
    bindTrimTapFill([ui.trimPlay, ui.trimRewind, ui.trimForward]);
  }

  return Object.freeze({
    state,
    open,
    close,
    render,
    renderStep,
    setStepIndex(index) {
      state.trimStepIndex = ((Number(index) % VIDEO_TRIM_STEPS.length) + VIDEO_TRIM_STEPS.length) % VIDEO_TRIM_STEPS.length;
      renderStep();
    },
    stopPlayback,
    togglePlayback,
    setEdge,
    seekTo,
    syncVideoTime,
  });
}

export function createVideoTrimElements(doc, options = {}) {
  const svgNs = 'http://www.w3.org/2000/svg';
  const el = (tag, cls, attrs = {}) => {
    const node = doc.createElement(tag);
    if (cls) node.className = cls;
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
    return node;
  };
  const svgEl = (attrs, pathClass, pathD) => {
    const s = typeof doc.createElementNS === 'function' ? doc.createElementNS(svgNs, 'svg') : doc.createElement('svg');
    for (const [k, v] of Object.entries({
      viewBox: '0 0 24 24',
      fill: 'none',
      stroke: 'currentColor',
      'stroke-width': '1.8',
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
      'aria-hidden': 'true',
      ...attrs,
    })) s.setAttribute(k, v);
    const p = typeof doc.createElementNS === 'function' ? doc.createElementNS(svgNs, 'path') : doc.createElement('path');
    p.setAttribute('class', pathClass);
    p.setAttribute('d', pathD);
    s.appendChild(p);
    return s;
  };

  const trimOverlay = el('div', 'overlay video-trim-host', { id: 'trim-overlay', 'aria-hidden': 'true' });
  const trimPanel = el('aside', 'sheet', { id: 'trim-panel', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'trim-title', tabindex: '-1' });
  const head = el('div', 'sheet-head');
  const title = el('h2', 'sheet-title', { id: 'trim-title' });
  title.textContent = 'trim';
  const trimDone = el('button', 'sheet-action', { id: 'trim-done', type: 'button' });
  trimDone.textContent = 'Done';
  head.append(title, trimDone);

  const body = el('div', 'trim-body');
  const trimVideo = el('video', 'video-preview trim-preview', { id: 'trim-video', playsinline: '', preload: 'auto', 'aria-label': 'Trim preview' });

  const times = el('div', 'trim-times');
  const makeSide = (which, label) => {
    const side = el('div', 'time-side');
    const minus = el('button', 'nudge', { type: 'button', 'data-nudge': `${which}:-1`, 'aria-label': `Move ${which} earlier` });
    minus.textContent = '−';
    const input = el('input', 'time-input', { id: `trim-${which}`, 'aria-label': label });
    const plus = el('button', 'nudge', { type: 'button', 'data-nudge': `${which}:1`, 'aria-label': `Move ${which} later` });
    plus.textContent = '+';
    side.append(minus, input, plus);
    return { side, input };
  };
  const startSide = makeSide('start', 'Trim start');
  const endSide = makeSide('end', 'Trim end');
  const trimStep = el('button', 'step-button', { id: 'trim-step', type: 'button', 'aria-label': 'Change trim step' });
  trimStep.textContent = '1 s';
  times.append(startSide.side, trimStep, endSide.side);

  const stack = el('div', 'timeline-stack');
  const seekRail = el('div', 'timeline-rail seek-rail', { id: 'seek-rail', 'aria-label': 'Playback position' });
  const seekTrack = el('div', 'rail-track');
  const seekFill = el('div', 'rail-fill', { id: 'seek-fill' });
  const trimPlayhead = el('button', 'trim-playhead', { id: 'trim-playhead', type: 'button', role: 'slider', 'aria-label': 'Playback position' });
  trimPlayhead.appendChild(el('span', ''));
  seekRail.append(seekTrack, seekFill, trimPlayhead);

  const trimCurrent = el('div', 'trim-current', { id: 'trim-current' });
  trimCurrent.textContent = '00:00:00.000';

  const trimRail = el('div', 'timeline-rail trim-rail', { id: 'trim-rail', 'aria-label': 'Trim range' });
  const trimTrack = el('div', 'rail-track');
  const trimFill = el('div', 'rail-fill', { id: 'trim-fill' });
  const trimStartHandle = el('button', 'trim-handle', { id: 'trim-start-handle', 'data-handle': 'start', type: 'button', role: 'slider', 'aria-label': 'Trim start' });
  const trimEndHandle = el('button', 'trim-handle', { id: 'trim-end-handle', 'data-handle': 'end', type: 'button', role: 'slider', 'aria-label': 'Trim end' });
  trimRail.append(trimTrack, trimFill, trimStartHandle, trimEndHandle);
  stack.append(seekRail, trimCurrent, trimRail);

  const controls = el('div', 'playback-controls');
  const trimRewind = el('button', 'scan-button tap-fill', { id: 'trim-rewind', type: 'button', 'aria-label': 'Step back' });
  trimRewind.appendChild(svgEl({}, 'scan-shape', 'm11 19-9-7 9-7v14Zm11 0-9-7 9-7v14Z'));
  const trimPlay = el('button', 'play-button tap-fill', { id: 'trim-play', type: 'button', 'aria-label': 'Play selection' });
  const trimPlayIcon = svgEl({ id: 'trim-play-icon' }, 'play-shape', 'm8 5 11 7-11 7V5Z');
  trimPlay.appendChild(trimPlayIcon);
  const trimForward = el('button', 'scan-button tap-fill', { id: 'trim-forward', type: 'button', 'aria-label': 'Step forward' });
  trimForward.appendChild(svgEl({}, 'scan-shape', 'm2 5 9 7-9 7V5Zm11 0 9 7-9 7V5Z'));
  controls.append(trimRewind, trimPlay, trimForward);

  const resolutionBar = el('div', 'settings-segment resolution-bar', { id: 'resolution-bar', role: 'group', 'aria-label': 'Resolution' });
  for (const r of VIDEO_RESOLUTIONS) {
    const b = el('button', '', {
      type: 'button',
      'data-resolution': String(r),
      'data-active': r === 720 ? 'true' : 'false',
      'aria-pressed': r === 720 ? 'true' : 'false',
    });
    b.textContent = r === 0 ? 'Original' : `${r}p`;
    resolutionBar.appendChild(b);
  }

  const trimStatus = el('p', 'sheet-note error-note', { id: 'trim-status', role: 'status' });
  body.append(trimVideo, times, stack, controls, resolutionBar, trimStatus);

  if (options.credit) {
    const credit = el('p', 'sheet-note video-trim-credit');
    if (options.credit.prefix) credit.append(options.credit.prefix);
    const link = el('a', '', {
      href: options.credit.href,
      target: '_blank',
      rel: 'noopener noreferrer',
    });
    link.textContent = options.credit.label;
    credit.appendChild(link);
    if (options.credit.suffix) credit.append(options.credit.suffix);
    body.appendChild(credit);
  }

  trimPanel.append(head, body);
  trimOverlay.appendChild(trimPanel);

  return {
    trimOverlay,
    trimPanel,
    trimDone,
    trimVideo,
    trimStart: startSide.input,
    trimEnd: endSide.input,
    trimStep,
    seekRail,
    seekFill,
    trimPlayhead,
    trimCurrent,
    trimRail,
    trimFill,
    trimStartHandle,
    trimEndHandle,
    trimRewind,
    trimPlay,
    trimPlayIcon,
    trimForward,
    trimStatus,
    resolutionBar,
  };
}

export async function inspectVideoSource(source, options = {}) {
  const M = options.mediabunny || globalThis.Mediabunny || null;
  const isMediabunnyInput = Boolean(source && typeof source === 'object' && typeof source.getPrimaryVideoTrack === 'function');
  const blob = isMediabunnyInput
    ? (options.file || options.blob || null)
    : (source instanceof Blob ? source : (source?.file instanceof Blob ? source.file : (source?.bytes ? new Blob([source.bytes], { type: source.mimeType || 'video/mp4' }) : null)));

  let ownedInput = null;
  const input = isMediabunnyInput
    ? source
    : (source?.input && typeof source.input.getPrimaryVideoTrack === 'function' ? source.input : null);

  try {
    let mbInput = input;
    if (!mbInput && M && blob && typeof M.Input === 'function' && typeof M.BlobSource === 'function') {
      ownedInput = new M.Input({ source: new M.BlobSource(blob), formats: M.ALL_FORMATS });
      mbInput = ownedInput;
    }
    if (mbInput) {
      const track = await mbInput.getPrimaryVideoTrack();
      if (!track) throw new Error('This file has no video track.');
      const rawDuration = await track.computeDuration();
      const duration = Number.isFinite(rawDuration) && rawDuration > 0
        ? rawDuration
        : Math.max(0.05, Number(await mbInput.computeDuration?.()) || 0.05);
      const width = Math.max(2, Math.round(Number(track.displayWidth || track.codedWidth) || 640));
      const height = Math.max(2, Math.round(Number(track.displayHeight || track.codedHeight) || 360));
      return { duration, width, height, blob };
    }
  } finally {
    ownedInput?.dispose?.();
  }

  const doc = options.document || globalThis.document;
  if (!blob || !doc || typeof URL?.createObjectURL !== 'function') {
    throw new Error('Provide a video File or a Mediabunny Input.');
  }
  const url = URL.createObjectURL(blob);
  const probe = doc.createElement('video');
  probe.preload = 'metadata';
  try {
    await new Promise((resolve, reject) => {
      probe.onloadedmetadata = () => resolve();
      probe.onerror = () => reject(new Error('Could not read this video file.'));
      probe.src = url;
    });
    return {
      duration: Math.max(0.05, Number(probe.duration) || 0.05),
      width: Math.max(2, Math.round(Number(probe.videoWidth) || 640)),
      height: Math.max(2, Math.round(Number(probe.videoHeight) || 360)),
      blob,
    };
  } finally {
    probe.removeAttribute('src');
    probe.load?.();
    URL.revokeObjectURL(url);
  }
}

function ensureHostStyles(doc) {
  if (!doc?.head || doc.getElementById('rapier-video-trim-style')) return;
  const style = doc.createElement('style');
  style.id = 'rapier-video-trim-style';
  style.textContent = VIDEO_TRIM_HOST_CSS;
  doc.head.appendChild(style);
}

export async function openVideoTrim(source, options = {}) {
  const meta = await inspectVideoSource(source, options);
  const minGap = Math.min(0.05, meta.duration);
  const initialStart = clampTrim(Number(options.initialStart ?? 0) || 0, 0, Math.max(0, meta.duration - minGap));
  const initialEnd = clampTrim(
    options.initialEnd == null ? meta.duration : Number(options.initialEnd),
    Math.min(meta.duration, initialStart + minGap),
    meta.duration
  );
  const defaultRes = options.initialResolution !== undefined && VIDEO_RESOLUTIONS.includes(Number(options.initialResolution))
    ? Number(options.initialResolution)
    : defaultVideoResolution(meta);

  if (options.choice) {
    const chosenRes = options.choice.resolution !== undefined && VIDEO_RESOLUTIONS.includes(Number(options.choice.resolution))
      ? Number(options.choice.resolution)
      : defaultRes;
    const start = clampTrim(Number(options.choice.start ?? initialStart), 0, Math.max(0, meta.duration - minGap));
    const end = clampTrim(Number(options.choice.end ?? initialEnd), Math.min(meta.duration, start + minGap), meta.duration);
    const size = videoDimensions(meta, chosenRes);
    return {
      start,
      end,
      resolution: chosenRes,
      width: size.width,
      height: size.height,
      duration: meta.duration,
      sourceWidth: meta.width,
      sourceHeight: meta.height,
    };
  }

  const doc = options.document || globalThis.document;
  ensureHostStyles(doc);
  const ui = createVideoTrimElements(doc, options);
  const container = options.container || doc.body;
  const previousFocus = doc.activeElement;

  let objectUrl = null;
  if (meta.blob && typeof URL?.createObjectURL === 'function') {
    objectUrl = URL.createObjectURL(meta.blob);
    ui.trimVideo.src = objectUrl;
  }

  let resolution = defaultRes;
  const state = {
    meta,
    trimStart: initialStart,
    trimEnd: initialEnd,
    trimStepIndex: 2,
    previewPosition: initialStart,
    previewPlaying: false,
    previewRaf: 0,
    draggingPlayhead: false,
    activeTrimHandle: null,
    trimPointerId: null,
    trimDragOffset: 0,
  };

  const resBar = mountVideoResolutionBar(ui.resolutionBar, {
    initialResolution: resolution,
    onSelect(next) {
      resolution = next;
      resBar.sync({ resolution, meta });
    },
  });
  resBar.sync({ resolution, meta });

  return await new Promise(resolve => {
    let settled = false;
    const finish = reason => {
      if (settled) return;
      settled = true;
      doc.removeEventListener('keydown', onKeydown, true);
      ui.trimVideo.pause?.();
      ui.trimVideo.removeAttribute('src');
      ui.trimVideo.load?.();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      ui.trimOverlay.remove();
      if (previousFocus && typeof previousFocus.focus === 'function') {
        try { previousFocus.focus({ preventScroll: true }); } catch {}
      }
      if (reason !== 'done' && options.cancelable !== false) {
        resolve(null);
        return;
      }
      const size = videoDimensions(meta, resolution);
      resolve({
        start: state.trimStart,
        end: state.trimEnd,
        resolution,
        width: size.width,
        height: size.height,
        duration: meta.duration,
        sourceWidth: meta.width,
        sourceHeight: meta.height,
      });
    };

    const sheet = mountVideoTrimSheet(ui, {
      document: doc,
      state,
      cancelable: options.cancelable !== false,
      onClose: reason => finish(reason),
    });

    function onKeydown(event) {
      if (event.defaultPrevented || event.isComposing) return;
      if (event.key === 'Escape') {
        if (options.cancelable !== false) {
          event.preventDefault();
          event.stopPropagation();
          sheet.close('dismiss');
        }
        return;
      }
      if (event.key !== 'Tab') return;
      const focusable = Array.from(ui.trimOverlay.querySelectorAll('button,input,a[href],[tabindex]'))
        .filter(node => !node.disabled && node.tabIndex >= 0);
      const first = focusable[0];
      const last = focusable.at(-1);
      if (!first) return;
      if (!focusable.includes(doc.activeElement)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus({ preventScroll: true });
      } else if (event.shiftKey && doc.activeElement === first) {
        event.preventDefault();
        last.focus({ preventScroll: true });
      } else if (!event.shiftKey && doc.activeElement === last) {
        event.preventDefault();
        first.focus({ preventScroll: true });
      }
    }

    doc.addEventListener('keydown', onKeydown, true);
    container.appendChild(ui.trimOverlay);
    sheet.open();
    options.onReady?.({ ui, sheet, resBar, setResolution(r) { resolution = r; resBar.sync({ resolution, meta }); } });
  });
}

export function videoTrimSource({ includeTrimSheet = true } = {}) {
  const constants = {
    VIDEO_RESOLUTIONS,
    VIDEO_TRIM_STEPS,
    VIDEO_TRIM_STEP_LABELS,
  };
  const functions = includeTrimSheet
    ? [
      clampTrim,
      defaultVideoResolution,
      videoDimensions,
      formatTrimTimeMs,
      parseTrimTime,
      trimStepSpeech,
      setTrimPlayIcon,
      bindTrimTapFill,
      bindSheetSwipeDown,
      mountVideoResolutionBar,
      mountVideoTrimSheet,
    ]
    : [
      clampTrim,
      defaultVideoResolution,
      videoDimensions,
      formatTrimTimeMs,
      trimStepSpeech,
      bindTrimTapFill,
      bindSheetSwipeDown,
      mountVideoResolutionBar,
    ];
  return 'globalThis.RapierVideoTrim = (() => {'
    + Object.entries(constants).map(([name, value]) => `const ${name} = Object.freeze(${JSON.stringify(value)});`).join('')
    + functions.map(fn => fn.toString()).join('\n')
    + `return Object.freeze({${[...Object.keys(constants), ...functions.map(fn => fn.name)].join(',')}});})();`;
}
