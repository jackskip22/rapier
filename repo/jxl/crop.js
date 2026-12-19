// SPDX-License-Identifier: AGPL-3.0-only
(() => {
	const L = globalThis.RapierLargePhoto;
	const SVG_NS = 'http://www.w3.org/2000/svg';
	const PX_PER_DEG = 6;
	const make = (tag, cls, text) => {
		const node = document.createElement(tag);
		if (cls) node.className = cls;
		if (text !== undefined) node.textContent = text;
		return node;
	};
	function icon(paths) {
		const svg = document.createElementNS(SVG_NS, 'svg');
		svg.setAttribute('width', '22'); svg.setAttribute('height', '22'); svg.setAttribute('viewBox', '0 0 24 24');
		svg.setAttribute('fill', 'none'); svg.setAttribute('stroke', 'currentColor'); svg.setAttribute('stroke-width', '2');
		svg.setAttribute('stroke-linecap', 'round'); svg.setAttribute('stroke-linejoin', 'round'); svg.setAttribute('aria-hidden', 'true');
		for (const [tag, attrs] of paths) {
			const el = document.createElementNS(SVG_NS, tag);
			for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
			svg.append(el);
		}
		return svg;
	}

	async function loadSourceImage(file) {
		const url = URL.createObjectURL(file);
		try {
			const img = new Image();
			img.decoding = 'async';
			await new Promise((ok, fail) => { img.onload = ok; img.onerror = () => fail(new Error('unreadable')); img.src = url; });
			return {img, width: img.naturalWidth, height: img.naturalHeight, release: () => URL.revokeObjectURL(url)};
		} catch (err) {
			URL.revokeObjectURL(url);
			const heic = globalThis.RapierHeic;
			if (heic && file && typeof file.arrayBuffer === 'function') {
				const bytes = new Uint8Array(await file.arrayBuffer());
				if (heic.isHeic(bytes)) {
					const made = await heic.heicToBlobUrl(bytes);
					try {
						const img = new Image();
						img.decoding = 'async';
						await new Promise((ok, fail) => { img.onload = ok; img.onerror = () => fail(new Error('unreadable')); img.src = made.url; });
						return {img, width: img.naturalWidth, height: img.naturalHeight, release: made.revoke};
					} catch (e2) { made.revoke(); throw e2; }
				}
			}
			throw err;
		}
	}

	function renderPreviewBlob(img, box, imgW, imgH) {
		return new Promise(resolve => {
			const maxPreview = 960;
			const rawW = Math.max(1, Math.round(box.hw * 2)), rawH = Math.max(1, Math.round(box.hh * 2));
			const scale = Math.min(1, maxPreview / Math.max(rawW, rawH));
			const outW = Math.max(1, Math.round(rawW * scale)), outH = Math.max(1, Math.round(rawH * scale));
			const canvas = make('canvas');
			canvas.width = outW; canvas.height = outH;
			const ctx = canvas.getContext('2d');
			if (!ctx) { resolve(null); return; }
			ctx.save();
			ctx.scale(outW / (box.hw * 2), outH / (box.hh * 2));
			ctx.translate(box.hw - box.cx, box.hh - box.cy);
			ctx.rotate(box.angle * Math.PI / 180);
			ctx.drawImage(img, -imgW / 2, -imgH / 2, imgW, imgH);
			ctx.restore();
			canvas.toBlob(blob => { canvas.width = canvas.height = 0; resolve(blob); }, 'image/png');
		});
	}

	async function open(file, initialCrop = null, hostRoot = null) {
		let loaded;
		try { loaded = await loadSourceImage(file); }
		catch (_) { if (typeof showToast === 'function') showToast('This picture cannot be opened for cropping.', 'error'); return undefined; }
		const {img, width: imgW, height: imgH, release} = loaded;
		const startBox = L.denormalizeCrop(initialCrop, imgW, imgH);
		let box = {...startBox};
		let desiredBox = {...startBox};
		let dragging = false;

		return new Promise(resolve => {
			const root = make('div', 'rapier-jxl-view rapier-jxl-crop');
			root.setAttribute('role', 'dialog'); root.setAttribute('aria-modal', 'true'); root.setAttribute('aria-label', 'Crop and straighten');

			const stage = make('div', 'rapier-jxl-crop__stage');
			const canvas = make('canvas', 'rapier-jxl-crop__canvas');
			const frame = make('div', 'rapier-jxl-crop__box');
			const grid = make('div', 'rapier-jxl-crop__grid');
			grid.setAttribute('aria-hidden', 'true');
			for (let i = 0; i < 4; i++) grid.append(make('span'));
			frame.append(grid);
			for (const h of ['n', 's', 'w', 'e']) {
				const edge = make('div', 'rapier-jxl-crop__edge rapier-jxl-crop__edge--' + h);
				edge.dataset.handle = h;
				frame.append(edge);
			}
			for (const h of ['nw', 'ne', 'sw', 'se']) {
				const corner = make('div', 'rapier-jxl-crop__corner rapier-jxl-crop__corner--' + h);
				corner.dataset.handle = h;
				frame.append(corner);
			}
			stage.append(canvas, frame);

			const controls = make('div', 'rapier-jxl-crop__controls');
			const ruler = make('div', 'rapier-jxl-crop__ruler');
			ruler.tabIndex = 0;
			ruler.setAttribute('role', 'slider');
			ruler.setAttribute('aria-label', 'Straighten');
			ruler.setAttribute('aria-valuemin', '-45');
			ruler.setAttribute('aria-valuemax', '45');

			const angleOut = make('output', 'rapier-jxl-crop__angle', '0');
			angleOut.setAttribute('aria-hidden', 'true');
			const track = make('div', 'rapier-jxl-crop__track');
			const ticks = document.createElementNS(SVG_NS, 'svg');
			const tickSpan = 90 * PX_PER_DEG + 40, tickMid = tickSpan / 2;
			ticks.setAttribute('class', 'rapier-jxl-crop__ticks');
			ticks.setAttribute('width', String(tickSpan));
			ticks.setAttribute('height', '32');
			ticks.setAttribute('viewBox', '0 0 ' + tickSpan + ' 32');
			ticks.setAttribute('aria-hidden', 'true');
			for (let deg = -45; deg <= 45; deg++) {
				const x = tickMid + deg * PX_PER_DEG;
				const major = deg % 15 === 0, med = deg % 5 === 0;
				const h = deg === 0 ? 18 : major ? 14 : med ? 10 : 6;
				const line = document.createElementNS(SVG_NS, 'line');
				line.setAttribute('x1', String(x)); line.setAttribute('x2', String(x));
				line.setAttribute('y1', String(16 - h / 2)); line.setAttribute('y2', String(16 + h / 2));
				line.setAttribute('stroke', 'currentColor');
				line.setAttribute('stroke-width', deg === 0 ? '2' : major ? '1.5' : '1');
				line.setAttribute('opacity', major ? '0.9' : med ? '0.55' : '0.28');
				ticks.append(line);
			}
			const centerMark = make('span', 'rapier-jxl-crop__center');
			centerMark.setAttribute('aria-hidden', 'true');
			track.append(ticks, centerMark);
			ruler.append(angleOut, track);

			const bottom = make('div', 'rapier-jxl-crop__bar');
			const cancelBtn = make('button', 'rapier-jxl-crop__btn');
			cancelBtn.type = 'button'; cancelBtn.setAttribute('aria-label', 'Cancel');
			cancelBtn.append(icon([['line', {x1: '18', y1: '6', x2: '6', y2: '18'}], ['line', {x1: '6', y1: '6', x2: '18', y2: '18'}]]));
			const applyBtn = make('button', 'rapier-jxl-crop__btn rapier-jxl-crop__btn--apply');
			applyBtn.type = 'button'; applyBtn.setAttribute('aria-label', 'Apply');
			applyBtn.append(icon([['polyline', {points: '20 6 9 17 4 12'}]]));
			bottom.append(cancelBtn, applyBtn);
			controls.append(ruler, bottom);
			root.append(stage, controls);

			const isChanged = () => box.angle !== startBox.angle ||
				Math.abs(box.cx - startBox.cx) > 0.5 || Math.abs(box.cy - startBox.cy) > 0.5 ||
				Math.abs(box.hw - startBox.hw) > 0.5 || Math.abs(box.hh - startBox.hh) > 0.5;

			let viewScale = 1, stageW = 0, stageH = 0;
			function paint() {
				const rect = stage.getBoundingClientRect();
				stageW = Math.max(1, rect.width || window.innerWidth || 360);
				stageH = Math.max(1, rect.height || (window.innerHeight || 640) - 140);
				const pad = 24;
				viewScale = Math.min(Math.max(16, stageW - pad * 2) / imgW, Math.max(16, stageH - pad * 2) / imgH);
				const dpr = Math.min(3, window.devicePixelRatio || 1);
				const cw = Math.max(1, Math.round(stageW * dpr)), ch = Math.max(1, Math.round(stageH * dpr));
				if (canvas.width !== cw || canvas.height !== ch) { canvas.width = cw; canvas.height = ch; }
				const ctx = canvas.getContext('2d');
				if (ctx) {
					ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
					ctx.clearRect(0, 0, stageW, stageH);
					const midX = stageW / 2, midY = stageH / 2, rad = box.angle * Math.PI / 180;
					const drawPhoto = () => {
						ctx.save();
						ctx.translate(midX, midY);
						ctx.rotate(rad);
						ctx.scale(viewScale, viewScale);
						ctx.drawImage(img, -imgW / 2, -imgH / 2, imgW, imgH);
						ctx.restore();
					};
					drawPhoto();
					ctx.fillStyle = 'rgba(0, 0, 0, 0.62)';
					ctx.fillRect(0, 0, stageW, stageH);
					const bx = midX + (box.cx - box.hw) * viewScale, by = midY + (box.cy - box.hh) * viewScale;
					const bw = box.hw * 2 * viewScale, bh = box.hh * 2 * viewScale;
					ctx.save();
					ctx.beginPath();
					ctx.rect(bx, by, bw, bh);
					ctx.clip();
					drawPhoto();
					ctx.restore();
					Object.assign(frame.style, {
						left: bx + 'px', top: by + 'px', width: bw + 'px', height: bh + 'px',
					});
				}
				root.toggleAttribute('data-dragging', dragging);
				angleOut.textContent = String(box.angle);
				ruler.setAttribute('aria-valuenow', String(box.angle));
				ticks.style.setProperty('transform', 'translateX(' + (-box.angle * PX_PER_DEG) + 'px)');
				const dirty = isChanged();
				applyBtn.disabled = !dirty;
				applyBtn.toggleAttribute('data-ready', dirty);
			}

			function setAngle(next) {
				const clamped = Math.max(-45, Math.min(45, Math.round(next)));
				if (clamped === box.angle) return;
				box = L.fitCropToAngle(desiredBox, clamped, imgW, imgH, 32);
				paint();
			}

			let gesture = null;
			frame.addEventListener('pointerdown', event => {
				if (event.button && event.button !== 0) return;
				event.preventDefault(); event.stopPropagation();
				const handle = event.target.closest('[data-handle]')?.dataset.handle || 'move';
				gesture = {kind: handle, id: event.pointerId, x: event.clientX, y: event.clientY, start: {...box}};
				dragging = true;
				try { frame.setPointerCapture(event.pointerId); } catch (_) {}
				paint();
			});
			frame.addEventListener('pointermove', event => {
				if (!gesture || event.pointerId !== gesture.id) return;
				const dx = (event.clientX - gesture.x) / viewScale, dy = (event.clientY - gesture.y) / viewScale;
				const minPx = Math.max(24, 40 / viewScale);
				box = gesture.kind === 'move'
					? L.panCrop(gesture.start, dx, dy, imgW, imgH)
					: L.resizeCrop(gesture.start, gesture.kind, dx, dy, imgW, imgH, minPx);
				desiredBox = {...box};
				paint();
			});
			const endBoxDrag = event => {
				if (!gesture || event.pointerId !== gesture.id) return;
				gesture = null; dragging = false; paint();
			};
			for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture']) frame.addEventListener(ev, endBoxDrag);

			let rulerDrag = null;
			ruler.addEventListener('pointerdown', event => {
				if (event.button && event.button !== 0) return;
				event.preventDefault();
				rulerDrag = {id: event.pointerId, x: event.clientX, angle: box.angle};
				dragging = true;
				ruler.focus({preventScroll: true});
				try { ruler.setPointerCapture(event.pointerId); } catch (_) {}
				paint();
			});
			ruler.addEventListener('pointermove', event => {
				if (!rulerDrag || event.pointerId !== rulerDrag.id) return;
				const delta = -(event.clientX - rulerDrag.x) / PX_PER_DEG;
				setAngle(rulerDrag.angle + delta);
			});
			const endRulerDrag = event => {
				if (!rulerDrag || event.pointerId !== rulerDrag.id) return;
				rulerDrag = null; dragging = false; paint();
			};
			for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture']) ruler.addEventListener(ev, endRulerDrag);

			const priorFocus = document.activeElement;
			const wasInert = hostRoot ? !!hostRoot.inert : false;
			if (hostRoot) hostRoot.inert = true;
			const fenced = [];
			for (const child of document.body?.children || []) {
				if (child === root || child.id === 'toast-root' || child.id === 'confirm-overlay' || child.id === 'sr-live' || child.inert) continue;
				child.inert = true;
				fenced.push(child);
			}
			const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(() => paint()) : null;

			let closed = false;
			const finish = async applied => {
				if (closed) return;
				closed = true;
				observer?.disconnect();
				let payload = undefined;
				if (applied) {
					const crop = L.normalizeCrop(box, imgW, imgH);
					const preview = crop ? await renderPreviewBlob(img, box, imgW, imgH) : null;
					payload = {crop, preview};
				}
				canvas.width = canvas.height = 0;
				release();
				root.remove();
				for (const child of fenced) child.inert = false;
				if (hostRoot) hostRoot.inert = wasInert;
				try { priorFocus?.focus?.({preventScroll: true}); } catch (_) {}
				resolve(payload);
			};

			cancelBtn.addEventListener('click', () => void finish(false));
			applyBtn.addEventListener('click', () => { if (isChanged()) void finish(true); });
			root.addEventListener('keydown', event => {
				if (event.key === 'Tab') {
					const stops = [ruler, cancelBtn, applyBtn].filter(el => !el.disabled);
					const idx = stops.indexOf(document.activeElement);
					if (event.shiftKey && idx <= 0) { event.preventDefault(); stops[stops.length - 1].focus({preventScroll: true}); return; }
					if (!event.shiftKey && (idx === -1 || idx === stops.length - 1)) { event.preventDefault(); stops[0].focus({preventScroll: true}); return; }
				}
				if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); void finish(false); }
				else if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') { event.preventDefault(); event.stopPropagation(); setAngle(box.angle - 1); }
				else if (event.key === 'ArrowRight' || event.key === 'ArrowUp') { event.preventDefault(); event.stopPropagation(); setAngle(box.angle + 1); }
				else if (event.key === 'Enter' && document.activeElement === ruler && isChanged()) { event.preventDefault(); void finish(true); }
			});

			document.body.append(root);
			observer?.observe(stage);
			paint();
			ruler.focus({preventScroll: true});
		});
	}

	_rapierJxlCropPart = Object.freeze({open});
})();
