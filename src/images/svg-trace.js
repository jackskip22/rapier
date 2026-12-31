// SPDX-License-Identifier: MIT
(() => {
	const MAX_TRACE_SIDE = 1536;
	const IDLE_CLOSE_MS = 60000;
	let activeWorker = null, idleTimer = 0;

	function resetIdle() {
		if (idleTimer) clearTimeout(idleTimer);
		idleTimer = setTimeout(() => {
			idleTimer = 0;
			if (activeWorker && !activeWorker.busy()) {
				activeWorker.terminate();
				activeWorker = null;
			}
		}, IDLE_CLOSE_MS);
		idleTimer?.unref?.();
	}

	function createTraceWorker() {
		const mod = globalThis.RapierSvgTrace;
		if (!mod || typeof mod.svgTraceWorkerSource !== 'function') {
			throw new Error('SVG trace module is unavailable.');
		}
		let url = URL.createObjectURL(new Blob([globalThis.RapierTraceBodies.bodiesWorkerSource(mod.svgTraceWorkerSource())], {type: 'text/javascript'}));
		const release = () => { if (!url) return; const held = url; url = ''; URL.revokeObjectURL(held); };
		let worker;
		try { worker = new Worker(url, {name: 'rapier-svg-trace'}); }
		catch (error) { release(); throw error; }
		const waiting = new Map();
		let serial = 0, closed = null;

		const failAll = error => {
			release();
			closed = error;
			for (const [, entry] of waiting) {
				clearTimeout(entry.timer);
				entry.cleanup();
				entry.reject(error);
			}
			waiting.clear();
			worker.terminate();
			if (activeWorker === api) activeWorker = null;
		};

		worker.onmessage = event => {
			release();
			const data = event.data || {};
			const entry = waiting.get(data.id);
			if (!entry) return;
			if (typeof data.progress === 'number') {
				entry.onProgress?.(data.progress);
				return;
			}
			clearTimeout(entry.timer);
			entry.cleanup();
			waiting.delete(data.id);
			resetIdle();
			if (data.ok) entry.resolve(data);
			else entry.reject(new Error(data.error || 'SVG trace failed.'));
		};
		worker.onerror = event => {
			event.preventDefault?.();
			failAll(new Error(event.message || 'SVG trace worker stopped.'));
		};
		worker.onmessageerror = () => failAll(new Error('SVG trace worker returned an unreadable message.'));

		const api = {
			busy: () => waiting.size > 0,
			terminate: () => failAll(new Error('SVG trace canceled.')),
			run(rgba, width, height, options = {}, work = {}) {
				if (closed) return Promise.reject(closed);
				const signal = work.signal;
				if (signal?.aborted) {
					const abortErr = new Error('Canceled');
					abortErr.name = 'AbortError';
					return Promise.reject(abortErr);
				}
				const id = ++serial;
				const copy = new Uint8Array(rgba.length);
				copy.set(rgba);
				return new Promise((resolve, reject) => {
					const onAbort = () => {
						const abortErr = new Error('Canceled');
						abortErr.name = 'AbortError';
						clearTimeout(timer);
						waiting.delete(id);
						reject(abortErr);
						api.terminate();
					};
					const cleanup = () => { signal?.removeEventListener('abort', onAbort); };
					signal?.addEventListener('abort', onAbort, {once: true});
					const timer = setTimeout(() => failAll(new Error('SVG trace timed out.')), 120000);
					waiting.set(id, {resolve, reject, timer, cleanup, onProgress: work.progress});
					try {
						worker.postMessage({id, rgba: copy, width, height, options}, [copy.buffer]);
					} catch (error) {
						clearTimeout(timer);
						cleanup();
						waiting.delete(id);
						reject(error);
					}
				});
			},
		};
		resetIdle();
		return api;
	}

	function ensureWorker() {
		if (!activeWorker) activeWorker = createTraceWorker();
		return activeWorker;
	}

	function parseDataUrlToBlob(url) {
		const comma = url.indexOf(',');
		if (comma < 0) return null;
		const header = url.slice(5, comma), mime = header.split(';', 1)[0].toLowerCase(), body = url.slice(comma + 1);
		const bytes = /;base64(?:;|$)/i.test(header)
			? Uint8Array.fromBase64(body.includes('%') ? decodeURIComponent(body) : body)
			: new TextEncoder().encode(decodeURIComponent(body));
		return new Blob([bytes], {type: mime || 'application/octet-stream'});
	}

	async function decodeToRgba(source, {maxSide = MAX_TRACE_SIDE, signal} = {}) {
		signal?.throwIfAborted();
		let blob = source instanceof Blob ? source : null;
		if (!blob && typeof source === 'string') {
			if (/^data:image\//i.test(source)) blob = parseDataUrlToBlob(source);
			else if (/^blob:/i.test(source)) {
				const res = await fetch(source, {signal});
				if (!res.ok) throw new Error('Couldn’t read that picture.');
				blob = await res.blob();
			}
		}
		if (!blob) throw new Error('Couldn’t read that picture.');
		signal?.throwIfAborted();

		globalThis.RapierDamagedPicture.checkCanvas();
		await globalThis.RapierDamagedPicture.refuseBroken(blob);
		let decoded = null;
		const canvas = document.createElement('canvas');
		try {
			if (typeof globalThis._rapierDecodeRaster === 'function') {
				decoded = await globalThis._rapierDecodeRaster(blob);
			} else {
				const img = new Image();
				const objUrl = URL.createObjectURL(blob);
				img.decoding = 'async';
				img.src = objUrl;
				try {
					await img.decode();
					decoded = img;
				} catch (err) {
					if (!globalThis.RapierHeic && globalThis.RapierParts?.need) await globalThis.RapierParts.need('largephoto').catch(() => {});
					const raw = await blob.bytes();
					if (globalThis.RapierHeic?.isHeic(raw)) decoded = await globalThis.RapierHeic.heicToBitmap(raw, {signal});
					else throw err;
				} finally { URL.revokeObjectURL(objUrl); }
			}
			signal?.throwIfAborted();
			const rawW = decoded.naturalWidth || decoded.width, rawH = decoded.naturalHeight || decoded.height;
			if (!(rawW > 0 && rawH > 0)) throw new Error('Couldn’t read that picture.');
			const scale = maxSide > 0 ? Math.min(1, maxSide / Math.max(rawW, rawH)) : 1;
			const width = Math.max(1, Math.round(rawW * scale)), height = Math.max(1, Math.round(rawH * scale));
			canvas.width = width;
			canvas.height = height;
			const ctx = canvas.getContext('2d', {willReadFrequently: true});
			if (!ctx) throw new Error('Image canvas is unavailable.');
			if (scale < 1) {
				ctx.imageSmoothingEnabled = true;
				ctx.imageSmoothingQuality = 'high';
			}
			ctx.drawImage(decoded, 0, 0, width, height);
			const rgba = ctx.getImageData(0, 0, width, height).data;
			let seen = false;
			for (let at = 3; at < rgba.length && !seen; at += 4) seen = rgba[at] > 0;
			if (!seen) await globalThis.RapierDamagedPicture.refuseEmpty(blob);
			return {rgba, width, height, naturalWidth: rawW, naturalHeight: rawH};
		} finally {
			if (decoded?.close) decoded.close();
			if (decoded?.nodeName === 'CANVAS') { decoded.width = 0; decoded.height = 0; }
			else if (decoded?.nodeName === 'IMG') decoded.removeAttribute('src');
			canvas.width = 0;
			canvas.height = 0;
		}
	}

	async function traceRgba(rgba, width, height, options = {}, work = {}) {
		return ensureWorker().run(rgba, width, height, options, work);
	}

	async function traceSource(source, options = {}, work = {}) {
		work.progress?.(0.02);
		const pixels = await decodeToRgba(source, {maxSide: options.maxSide ?? MAX_TRACE_SIDE, signal: work.signal});
		work.signal?.throwIfAborted();
		const res = await traceRgba(pixels.rgba, pixels.width, pixels.height, options, {
			signal: work.signal,
			progress: p => work.progress?.(0.08 + 0.92 * p),
		});
		return {...res, naturalWidth: pixels.naturalWidth, naturalHeight: pixels.naturalHeight};
	}

	globalThis.RapierSvgTracePart = Object.freeze({
		traceRgba,
		traceSource,
		decodeToRgba,
		close() { if (activeWorker) { activeWorker.terminate(); activeWorker = null; } },
	});
})();
