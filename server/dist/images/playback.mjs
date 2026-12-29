// SPDX-License-Identifier: MIT
import {PICTURE_BYTES, PICTURE_EDGE, ASSET_PIXELS, PLAYBACK_PIXELS, PICTURE_BASE64_URL_CHARS} from './limits.mjs';
export function createMediaPlayback(win, inspectGIF) {
  const FRAMES = 3600, LOOP_MS = 3600000;
  const active = new Map(), encode = bytes => bytes.toBase64();
  const bytes = async url => {
    const text = url.slice(url.indexOf(',') + 1), slice = 1 << 20;
    const out = new Uint8Array(text.length / 4 * 3 - (text.endsWith('==') ? 2 : text.endsWith('=') ? 1 : 0));
    if (out.length > PICTURE_BYTES) throw new Error('Animation exceeds the byte budget');
    for (let i = 0, at = 0; i < text.length; i += slice) {
      if (i) await new Promise(resolve => win.setTimeout(resolve, 0));
      at += out.subarray(at).setFromBase64(text.slice(i, i + slice)).written;
    }
    return out;
  };
  function raster(url, canvas, changed = () => {}, dimensions = null) {
    if (url.length > PICTURE_BASE64_URL_CHARS || !/^data:image\/(gif|jxl);base64,/i.test(url) || (url.length - url.indexOf(',') - 1) % 4) throw new Error('Unsupported animation source');
    const type = url.slice(5, url.indexOf(';')).toLowerCase();
    let data = null, info = null, size = null, decoder = null, timer = 0, closed = false, paused = true, ticket = 0, next = 0, loops = 0, duration = 0, single = false, held = false, due = 0;
    const state = {animated: true, status: 'loading', first: '', frames: 0};
    const admitted = (async () => {
      const buffer = await bytes(url); info = type === 'image/gif' ? inspectGIF(buffer) : null;
      size = info || dimensions;
      if (!size || !Number.isInteger(size.width) || !Number.isInteger(size.height) || size.width < 1 || size.height < 1 ||
          size.width > PICTURE_EDGE || size.height > PICTURE_EDGE || size.width * size.height > PLAYBACK_PIXELS) throw new Error('Animation requires bounded inspected dimensions');
      data = buffer; state.animated = info?.animated ?? true; state.frames = info?.frames || 0;
      if (info) state.first = 'data:image/gif;base64,' + encode(info.first);
      if (!closed) changed(state);
    })();
    admitted.catch(error => {if (!closed) {state.status = 'admission-failed'; state.error = String(error.message).slice(0, 160); changed(state);}});
    let inflight = null;
    const closeDecoder = () => {ticket++; win.clearTimeout(timer); timer = 0; active.delete(canvas); const old = decoder; decoder = null; if (old) inflight ? inflight.then(() => old.close()) : old.close();};
    const settle = async promise => {
      let timeout;
      try {return await Promise.race([promise, new Promise((_, reject) => {timeout = win.setTimeout(() => reject(new Error('Animation decode timeout')), 5000);})]);}
      finally {win.clearTimeout(timeout);}
    };
    async function step() {
      if (closed || paused) return;
      const stamp = ticket;
      try {await admitted;} catch {return;}
      try {
        if (!win.ImageDecoder || !await win.ImageDecoder.isTypeSupported(type)) {
          state.status = 'playback-unavailable'; paused = true; changed(state); return;
        }
        if (closed || paused || stamp !== ticket) return;
        if (!decoder) {
          if (active.entries().reduce((sum, [other, pixels]) => sum + (other === canvas ? 0 : pixels), 0) + size.width * size.height > PLAYBACK_PIXELS || !active.has(canvas) && active.size >= 8) {
            state.status = 'playback-budget'; paused = true; changed(state); return;
          }
          active.set(canvas, size.width * size.height);
          next = 0; duration = 0; due = 0;
          const current = decoder = new win.ImageDecoder({data, type, preferAnimation: true});
          current.completed?.catch(() => {});
          const ready = current.tracks.ready;
          ready?.catch(() => {});
          const waiting = inflight = Promise.resolve(ready).then(() => {}, () => {}).then(() => {if (inflight === waiting) inflight = null;});
          await settle(ready);
          if (closed || paused || stamp !== ticket || decoder !== current) return;
          const track = current.tracks.selectedTrack;
          if (!track || track.frameCount < 1 || track.frameCount > FRAMES || info && track.frameCount !== info.frames) throw new Error('Animation frame budget or container mismatch');
          state.frames = track.frameCount; state.animated = track.animated;
        }
        const current = decoder, decoding = current.decode({frameIndex: next, completeFramesOnly: true});
        const prior = inflight, settled = inflight = (prior ? Promise.allSettled([prior, decoding]) : decoding.then(() => {}, () => {})).then(() => {if (inflight === settled) inflight = null;});
        decoding.then(result => {if (closed || stamp !== ticket) result.image.close();}, () => {});
        const result = await settle(decoding);
        const frame = result.image;
        try {
          if (closed || paused || stamp !== ticket || decoder !== current) return;
          const w = frame.displayWidth, h = frame.displayHeight;
          if (!result.complete || w !== size.width || h !== size.height) throw new Error('Decoded animation exceeds the image budget');
          if (canvas.width !== w) canvas.width = w;
          if (canvas.height !== h) canvas.height = h;
          const ctx = canvas.getContext('2d'); ctx.clearRect(0, 0, w, h); ctx.drawImage(frame, 0, 0);
          if (!state.first && next === 0) state.first = canvas.toDataURL('image/png');
          const delay = type !== 'image/gif' ? Math.max(8, frame.duration / 1000) : frame.duration > 10000 ? Math.max(20, frame.duration / 1000) : 100;
          duration += delay; if (duration > LOOP_MS) throw new Error('Animation exceeds the duration budget');
          state.status = 'ready'; state.frame = next; changed(state);
          if (single) {paused = true; closeDecoder(); return;}
          next++;
          if (next === state.frames) {
            next = 0; duration = 0; loops++;
            if (!state.animated || Number.isFinite(current.tracks.selectedTrack.repetitionCount) && loops > current.tracks.selectedTrack.repetitionCount) {paused = true; closeDecoder(); return;}
          }
          const now = win.performance.now(); due = due && now - due < 1000 ? due + delay : now + delay;
          timer = win.setTimeout(step, Math.max(0, due - now));
        } finally {frame.close();}
      } catch (error) {
        if (closed || stamp !== ticket) return;
        state.status = 'decode-failed'; state.error = String(error.message).slice(0, 160); paused = true; closeDecoder(); changed(state);
      }
    }
    return {state, play() {if (!closed && paused && !['decode-failed', 'admission-failed'].includes(state.status)) {paused = false; void step();}},
      async first() {if (!state.first && !closed) {single = true; next = 0; paused = false; try {await step();} finally {single = false; paused = true; closeDecoder(); if (held) {held = false; this.suspend();}}} return state.first;},
      pause() {paused = true; ticket++; win.clearTimeout(timer); timer = 0; due = 0;},
      suspend() {if (single) {held = true; return;} paused = true; closeDecoder(); canvas.width = canvas.height = 0; state.status = 'suspended'; changed(state);},
      close() {closed = true; paused = true; closeDecoder(); canvas.width = canvas.height = 0;},
      get paused() {return paused;}};
  }
  const limitsSource = 'const {PICTURE_BYTES,PICTURE_EDGE,ASSET_PIXELS,PLAYBACK_PIXELS,PICTURE_BASE64_URL_CHARS}=' + JSON.stringify({PICTURE_BYTES, PICTURE_EDGE, ASSET_PIXELS, PLAYBACK_PIXELS, PICTURE_BASE64_URL_CHARS}) + ';';
  return {raster, inspectGIF, encode, source: '(()=>{' + limitsSource + 'return (' + createMediaPlayback.toString() + ')(window, ' + inspectGIF.toString() + ');})()'};
}
