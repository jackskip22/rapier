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
		let url = URL.createObjectURL(new Blob([mod.svgTraceWorkerSource()], {type: 'text/javascript'}));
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
			? RapierBundleIO.fromBase64(body.includes('%') ? decodeURIComponent(body) : body)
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
					const raw = new Uint8Array(await blob.arrayBuffer());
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

	function svgToDrawShapes(svgText) {
		if (typeof svgText !== 'string' || !svgText.includes('<svg')) return null;
		const parser = new DOMParser();
		const doc = parser.parseFromString(svgText, 'image/svg+xml');
		const root = doc.querySelector('svg');
		if (!root) return null;
		const vb = (root.getAttribute('viewBox') || '').trim().split(/[\s,]+/).map(Number);
		const width = vb.length === 4 && vb[2] > 0 ? vb[2] : Number(root.getAttribute('width')) || 512;
		const height = vb.length === 4 && vb[3] > 0 ? vb[3] : Number(root.getAttribute('height')) || 512;

		const gradColors = new Map();
		for (const grad of root.querySelectorAll('linearGradient, radialGradient')) {
			const id = grad.getAttribute('id');
			const stops = [...grad.querySelectorAll('stop')];
			if (id && stops.length) {
				const mid = stops[stops.length >> 1].getAttribute('stop-color') || stops[0].getAttribute('stop-color');
				if (mid && /^#[0-9a-f]{6}$/i.test(mid)) gradColors.set('url(#' + id + ')', mid.toLowerCase());
			}
		}
		const resolveInk = raw => {
			if (!raw) return '#121212';
			const trimmed = raw.trim();
			if (/^#[0-9a-f]{6}$/i.test(trimmed)) return trimmed.toLowerCase();
			return gradColors.get(trimmed) || '#121212';
		};

		const shapes = [];
		const strokes = [];
		let totalPoints = 0;
		for (const el of root.children) {
			const tag = el.tagName.toLowerCase();
			if (tag === 'defs' || tag === 'title' || tag === 'metadata' || tag === 'style') continue;
			const fillAttr = (el.getAttribute('fill') || '').trim();
			const strokeAttr = (el.getAttribute('stroke') || '').trim();
			const isStrokedOnly = fillAttr.toLowerCase() === 'none' && strokeAttr && strokeAttr.toLowerCase() !== 'none';
			const ink = resolveInk(isStrokedOnly ? strokeAttr : fillAttr);
			const opRaw = el.getAttribute(isStrokedOnly ? 'stroke-opacity' : 'fill-opacity') ?? el.getAttribute('opacity');
			const opacity = opRaw != null && Number.isFinite(Number(opRaw)) ? Math.max(0.05, Math.min(1, Number(opRaw))) : 1;
			const opField = opacity < 0.995 ? {opacity} : {};

			if (tag === 'rect') {
				const x = Number(el.getAttribute('x') || 0), y = Number(el.getAttribute('y') || 0);
				const rw = Number(el.getAttribute('width') || width), rh = Number(el.getAttribute('height') || height);
				if (rw > 0 && rh > 0) {
					shapes.push({recognized: 'rect', style: 'solid', ink, ...opField, geom: {cx: x + rw / 2, cy: y + rh / 2, w: rw, h: rh, rot: 0}});
				}
			} else if (tag === 'circle') {
				const cx = Number(el.getAttribute('cx') || 0), cy = Number(el.getAttribute('cy') || 0), r = Number(el.getAttribute('r') || 0);
				if (r > 0) shapes.push({recognized: 'circle', style: 'solid', ink, ...opField, geom: {cx, cy, r}});
			} else if (tag === 'ellipse') {
				const cx = Number(el.getAttribute('cx') || 0), cy = Number(el.getAttribute('cy') || 0);
				const rx = Number(el.getAttribute('rx') || 0), ry = Number(el.getAttribute('ry') || 0);
				if (rx > 0 && ry > 0) shapes.push({recognized: 'ellipse', style: 'solid', ink, ...opField, geom: {cx, cy, rx, ry, rot: 0}});
			} else if (tag === 'path') {
				const dAttr = el.getAttribute('d') || '';
				if (isStrokedOnly) {
					const sw = Math.max(0.5, Math.min(64, Number(el.getAttribute('stroke-width')) || 1.5));
					const polylines = parseSvgPathToPolylines(dAttr);
					for (const pts of polylines) {
						if (pts.length < 2 || totalPoints + pts.length > 240000) continue;
						const strokeIdx = strokes.length;
						strokes.push({pts});
						totalPoints += pts.length;
						shapes.push({recognized: 'ink', stroke: strokeIdx, ink, ...opField, cut: true, cutWidth: sw});
					}
				} else {
					const parsed = parseSvgPathToOrnament(dAttr);
					if (parsed) {
						shapes.push({
							recognized: 'ornament', ink, ...opField,
							geom: {cx: parsed.cx, cy: parsed.cy, w: parsed.bw, h: parsed.bh, rot: 0},
							ornament: {w: parsed.ow, h: parsed.oh, d: parsed.d},
						});
					}
				}
			}
		}
		return shapes.length ? {width, height, shapes, strokes} : null;
	}

	function parseSvgPathToPolylines(dAttr) {
		const tokens = dAttr.match(/[MLCZmlcz]|-?\d*\.?\d+/g);
		if (!tokens) return [];
		const polylines = [];
		let cur = null, x = 0, y = 0, sx = 0, sy = 0, i = 0, cmd = '';
		const pushPt = (px, py) => {
			if (!cur) return;
			const last = cur[cur.length - 1];
			if (!last || Math.hypot(px - last[0], py - last[1]) > 0.04) cur.push([px, py, 0]);
		};
		while (i < tokens.length) {
			if (/^[A-Za-z]$/.test(tokens[i])) cmd = tokens[i++];
			if (cmd === 'M' || cmd === 'm') {
				const nx = Number(tokens[i++]), ny = Number(tokens[i++]);
				x = cmd === 'm' ? x + nx : nx; y = cmd === 'm' ? y + ny : ny;
				sx = x; sy = y;
				cur = [[x, y, 0]];
				polylines.push(cur);
				cmd = cmd === 'm' ? 'l' : 'L';
			} else if ((cmd === 'L' || cmd === 'l') && cur) {
				const nx = Number(tokens[i++]), ny = Number(tokens[i++]);
				x = cmd === 'l' ? x + nx : nx; y = cmd === 'l' ? y + ny : ny;
				pushPt(x, y);
			} else if ((cmd === 'C' || cmd === 'c') && cur) {
				const x1 = Number(tokens[i++]), y1 = Number(tokens[i++]);
				const x2 = Number(tokens[i++]), y2 = Number(tokens[i++]);
				const x3 = Number(tokens[i++]), y3 = Number(tokens[i++]);
				const bx = cmd === 'c' ? x + x1 : x1, by = cmd === 'c' ? y + y1 : y1;
				const cx = cmd === 'c' ? x + x2 : x2, cy = cmd === 'c' ? y + y2 : y2;
				const ex = cmd === 'c' ? x + x3 : x3, ey = cmd === 'c' ? y + y3 : y3;
				const approx = Math.hypot(bx - x, by - y) + Math.hypot(cx - bx, cy - by) + Math.hypot(ex - cx, ey - cy);
				const steps = Math.max(1, Math.min(24, Math.ceil(approx / 2)));
				for (let s = 1; s <= steps; s++) {
					const t = s / steps, u = 1 - t;
					const qx = x * u * u * u + 3 * bx * u * u * t + 3 * cx * u * t * t + ex * t * t * t;
					const qy = y * u * u * u + 3 * by * u * u * t + 3 * cy * u * t * t + ey * t * t * t;
					pushPt(qx, qy);
				}
				x = ex; y = ey;
			} else if ((cmd === 'Z' || cmd === 'z') && cur) {
				pushPt(sx, sy);
				x = sx; y = sy; cmd = '';
			} else break;
		}
		return polylines.filter(p => p.length >= 2 && p.length <= 16384);
	}

	function parseSvgPathToOrnament(dAttr) {
		const tokens = dAttr.match(/[MLCZmlcz]|-?\d*\.?\d+/g);
		if (!tokens) return null;
		const subpaths = [];
		let cur = null, x = 0, y = 0, sx = 0, sy = 0, i = 0, cmd = '';
		let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
		const mark = (px, py) => {
			if (px < minX) minX = px;
			if (px > maxX) maxX = px;
			if (py < minY) minY = py;
			if (py > maxY) maxY = py;
		};
		while (i < tokens.length) {
			if (/^[A-Za-z]$/.test(tokens[i])) cmd = tokens[i++];
			if (cmd === 'M' || cmd === 'm') {
				const nx = Number(tokens[i++]), ny = Number(tokens[i++]);
				x = cmd === 'm' ? x + nx : nx; y = cmd === 'm' ? y + ny : ny;
				sx = x; sy = y; mark(x, y);
				cur = {start: [x, y], segs: []};
				subpaths.push(cur);
				cmd = cmd === 'm' ? 'l' : 'L';
			} else if ((cmd === 'L' || cmd === 'l') && cur) {
				const nx = Number(tokens[i++]), ny = Number(tokens[i++]);
				const ex = cmd === 'l' ? x + nx : nx, ey = cmd === 'l' ? y + ny : ny;
				mark(ex, ey);
				cur.segs.push({kind: 'l', pts: [ex, ey]});
				x = ex; y = ey;
			} else if ((cmd === 'C' || cmd === 'c') && cur) {
				const x1 = Number(tokens[i++]), y1 = Number(tokens[i++]);
				const x2 = Number(tokens[i++]), y2 = Number(tokens[i++]);
				const x3 = Number(tokens[i++]), y3 = Number(tokens[i++]);
				const bx = cmd === 'c' ? x + x1 : x1, by = cmd === 'c' ? y + y1 : y1;
				const cx = cmd === 'c' ? x + x2 : x2, cy = cmd === 'c' ? y + y2 : y2;
				const ex = cmd === 'c' ? x + x3 : x3, ey = cmd === 'c' ? y + y3 : y3;
				mark(bx, by); mark(cx, cy); mark(ex, ey);
				cur.segs.push({kind: 'c', pts: [bx, by, cx, cy, ex, ey]});
				x = ex; y = ey;
			} else if (cmd === 'Z' || cmd === 'z') {
				x = sx; y = sy; cmd = '';
			} else break;
		}
		if (!subpaths.length || !(maxX > minX && maxY > minY)) return null;
		const bw = Math.max(1, maxX - minX), bh = Math.max(1, maxY - minY);
		const scale = Math.max(1, Math.min(16, Math.floor(262144 / Math.max(bw, bh))));
		const ow = Math.max(1, Math.round(bw * scale)), oh = Math.max(1, Math.round(bh * scale));
		const join = list => list.map((v, idx) => (idx && v >= 0 ? ' ' : '') + v).join('');
		let out = '';
		for (const sp of subpaths) {
			let px = Math.round((sp.start[0] - minX) * scale), py = Math.round((sp.start[1] - minY) * scale);
			let body = '', last = '', count = 0;
			for (const seg of sp.segs) {
				if (seg.kind === 'l') {
					const ex = Math.round((seg.pts[0] - minX) * scale), ey = Math.round((seg.pts[1] - minY) * scale);
					if (ex === px && ey === py) continue;
					const nums = [ex - px, ey - py];
					body += (last === 'l' ? (nums[0] < 0 ? '' : ' ') : 'l') + join(nums);
					last = 'l'; px = ex; py = ey; count++;
				} else {
					const bx = Math.round((seg.pts[0] - minX) * scale), by = Math.round((seg.pts[1] - minY) * scale);
					const cx = Math.round((seg.pts[2] - minX) * scale), cy = Math.round((seg.pts[3] - minY) * scale);
					const ex = Math.round((seg.pts[4] - minX) * scale), ey = Math.round((seg.pts[5] - minY) * scale);
					if (bx === px && by === py && cx === px && cy === py && ex === px && ey === py) continue;
					const nums = [bx - px, by - py, cx - px, cy - py, ex - px, ey - py];
					body += (last === 'c' ? (nums[0] < 0 ? '' : ' ') : 'c') + join(nums);
					last = 'c'; px = ex; py = ey; count++;
				}
			}
			if (count > 0) {
				const sxInt = Math.round((sp.start[0] - minX) * scale), syInt = Math.round((sp.start[1] - minY) * scale);
				out += 'M' + join([sxInt, syInt]) + body + 'z';
			}
		}
		return out && out.length <= 950000 ? {cx: minX + bw / 2, cy: minY + bh / 2, bw, bh, ow, oh, d: out} : null;
	}

	globalThis.RapierSvgTracePart = Object.freeze({
		traceRgba,
		traceSource,
		decodeToRgba,
		svgToDrawShapes,
		close() { if (activeWorker) { activeWorker.terminate(); activeWorker = null; } },
	});
})();
