// SPDX-License-Identifier: AGPL-3.0-only
(() => {
	const L = globalThis.RapierLargePhoto;
	const PREF = 'downsizeLargeImages';
	const make = (tag, cls, text) => {
		const node = document.createElement(tag);
		if (cls) node.className = cls;
		if (text !== undefined) node.textContent = text;
		return node;
	};
	const fmt = n => Number(n).toLocaleString('en-US');
	const dims = (w, h) => fmt(w) + ' × ' + fmt(h) + ' px';
	const readPref = () => {
		try { return typeof RapierPreferences === 'object' ? RapierPreferences.read(PREF) !== false : true; }
		catch (_) { return true; }
	};
	const writePref = value => {
		try { if (typeof RapierPreferences === 'object') RapierPreferences.write(PREF, !!value); }
		catch (_) {}
	};
	function closeIcon() {
		const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
		svg.setAttribute('width', '20'); svg.setAttribute('height', '20'); svg.setAttribute('viewBox', '0 0 24 24');
		svg.setAttribute('fill', 'none'); svg.setAttribute('stroke', 'currentColor'); svg.setAttribute('stroke-width', '2');
		svg.setAttribute('stroke-linecap', 'round'); svg.setAttribute('stroke-linejoin', 'round'); svg.setAttribute('aria-hidden', 'true');
		for (const [x1, y1, x2, y2] of [['18', '6', '6', '18'], ['6', '6', '18', '18']]) {
			const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
			line.setAttribute('x1', x1); line.setAttribute('y1', y1); line.setAttribute('x2', x2); line.setAttribute('y2', y2);
			svg.append(line);
		}
		return svg;
	}

	let serial = 0;
	function ask(items, hostRoot = null, signal = null) {
		const list = (Array.isArray(items) ? items : [items]).filter(it => it && L.isLargePhoto(it.width, it.height));
		if (!list.length) return Promise.resolve({downsize: readPref()});
		if (signal?.aborted) return Promise.resolve(null);
		return new Promise(resolve => {
			const id = ++serial, titleId = 'rapier-large-photo-title-' + id;
			const overlay = make('dialog', 'link-dialog__overlay');
			overlay.style.setProperty('z-index', '2150');
			overlay.setAttribute('role', 'dialog'); overlay.setAttribute('aria-labelledby', titleId);
			const dialog = make('div', 'link-dialog');

			const head = make('div');
			Object.assign(head.style, {display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px'});
			const title = make('div', 'link-dialog__title', list.length > 1 ? 'Large images' : 'Large image');
			title.id = titleId;
			const shut = make('button', 'navigator-close');
			shut.type = 'button'; shut.setAttribute('aria-label', 'Close');
			Object.assign(shut.style, {width: '40px', height: '40px', marginRight: '-8px'});
			shut.append(closeIcon());
			head.append(title, shut);

			const biggest = list.reduce((best, cur) => cur.width * cur.height > best.width * best.height ? cur : best, list[0]);
			const uniform = list.every(cur => cur.width === biggest.width && cur.height === biggest.height);
			const rec = L.recommendedSize(biggest.width, biggest.height);

			const sizeLine = make('p', 'link-dialog__description',
				list.length === 1 ? 'Image size: ' + dims(biggest.width, biggest.height)
				: uniform ? list.length + ' images · ' + dims(biggest.width, biggest.height)
				: list.length + ' large images · up to ' + dims(biggest.width, biggest.height));
			const recLine = make('p', 'link-dialog__description',
				list.length === 1 || uniform ? 'Recommended size: ' + dims(rec.width, rec.height)
				: 'Recommended size: ' + fmt(L.RECOMMENDED_SIDE) + ' px on the longer side (' + dims(rec.width, rec.height) + ')');

			const toggleLabel = make('label', 'link-dialog__toggle');
			const toggle = make('input');
			toggle.type = 'checkbox'; toggle.setAttribute('role', 'switch');
			toggle.checked = readPref();
			toggleLabel.append(toggle, make('span', '', 'Downsize large images'));

			const slowNote = make('p', 'link-dialog__description', 'A 12 MP photo can take about 50 seconds to encode.');
			slowNote.hidden = toggle.checked;
			toggle.addEventListener('change', () => {
				slowNote.hidden = toggle.checked;
				writePref(toggle.checked);
			});

			const actions = make('div', 'link-dialog__actions');
			const go = make('button', 'link-dialog__btn link-dialog__btn--primary', 'Continue');
			go.type = 'button';
			actions.append(make('span', 'link-dialog__spacer'), go);

			dialog.append(head, sizeLine, recLine, toggleLabel, slowNote, actions);
			overlay.append(dialog);

			const priorFocus = document.activeElement;
			let settled = false;
			const finish = answer => {
				if (settled) return;
				settled = true;
				signal?.removeEventListener('abort', onAbort);
				if (overlay.open) overlay.close?.();
				overlay.remove();
				try { priorFocus?.focus?.({preventScroll: true}); } catch (_) {}
				resolve(answer);
			};
			const onAbort = () => finish(null);
			signal?.addEventListener('abort', onAbort, {once: true});
			shut.addEventListener('click', () => finish(null));
			overlay.addEventListener('pointerdown', event => { if (event.target === overlay) finish(null); });
			overlay.addEventListener('cancel', event => { event.preventDefault(); finish(null); });
			go.addEventListener('click', () => { writePref(toggle.checked); finish({downsize: toggle.checked}); });
			document.body.append(overlay);
			overlay.showModal?.();
			go.focus({preventScroll: true});
		});
	}

	let pendingBatch = null;
	function askBatch(item, signal = null) {
		if (!pendingBatch) {
			const batch = {items: [], promise: null};
			pendingBatch = batch;
			batch.promise = Promise.resolve().then(() => {
				if (pendingBatch === batch) pendingBatch = null;
				return ask(batch.items, null, signal);
			});
		}
		pendingBatch.items.push(item);
		return pendingBatch.promise;
	}

	function trimBmffHead(head) {
		if (head.length < 16) return head;
		const view = new DataView(head.buffer, head.byteOffset, head.byteLength);
		let at = 0, seenMeta = false;
		while (at + 8 <= head.length) {
			let size = view.getUint32(at), hdr = 8;
			if (size === 1) { if (at + 16 > head.length || view.getUint32(at + 8)) break; size = view.getUint32(at + 12); hdr = 16; }
			else if (size === 0) size = head.length - at;
			if (size < hdr || at + size > head.length) return seenMeta ? head.subarray(0, at) : head;
			if (head[at + 4] === 0x6d && head[at + 5] === 0x65 && head[at + 6] === 0x74 && head[at + 7] === 0x61) seenMeta = true;
			at += size;
		}
		return seenMeta && at < head.length ? head.subarray(0, at) : head;
	}
	function trimPngHead(head) {
		if (head.length < 33 || head[0] !== 137 || head[1] !== 80 || head[2] !== 78 || head[3] !== 71) return null;
		const view = new DataView(head.buffer, head.byteOffset, head.byteLength);
		let at = 8;
		while (at + 12 <= head.length) {
			const len = view.getUint32(at);
			if (at + 12 + len > head.length) break;
			at += 12 + len;
		}
		if (at < 33) return null;
		const iend = Uint8Array.of(0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130);
		const out = new Uint8Array(at + 12);
		out.set(head.subarray(0, at), 0); out.set(iend, at);
		return out;
	}
	async function inspectLarge(file) {
		if (!file || !file.size || /^video\//.test(file.type || '') || /\.(?:mp4|m4v|mov|webm|ogv|mkv|avi|jxl|gif|svg)$/i.test(file.name || '')) return null;
		const assets = globalThis.RapierImageAssets;
		if (!assets) return null;
		const limits = {maximumPixels: L.PIXELS, maximumBytes: L.PIXELS * 8};
		try {
			const head = new Uint8Array(await file.slice(0, Math.min(file.size, 524288)).arrayBuffer());
			if (assets.isJxl(head)) return null;
			let info = null;
			try { info = assets.inspectRaster(head, limits); }
			catch (error) {
				if (error?.code === 'RASTER_SIGNATURE') info = assets.inspectHEIF(trimBmffHead(head), limits);
				else {
					const pngCut = trimPngHead(head);
					if (pngCut) info = assets.inspectRaster(pngCut, limits);
					else if (file.size > head.length && typeof file.arrayBuffer === 'function') {
						const full = new Uint8Array(await file.arrayBuffer());
						info = assets.inspectRaster(full, limits);
					}
				}
			}
			if (!info || info.type === 'image/gif' || info.animated || !L.isLargePhoto(info.width, info.height)) return null;
			const swap = info.orientation >= 5 && info.orientation <= 8;
			return {width: swap ? info.height : info.width, height: swap ? info.width : info.height};
		} catch (_) { return null; }
	}

	async function askFiles(files, hostRoot = null, signal = null) {
		const checks = await Promise.all(files.map(async file => {
			const info = await inspectLarge(file);
			return info ? {file, ...info} : null;
		}));
		const found = checks.filter(Boolean);
		if (!found.length) return undefined;
		const choice = await ask(found, hostRoot, signal);
		return choice ? choice.downsize : null;
	}

	_rapierLargePhotoPart = Object.freeze({
		LARGE_PIXELS: L.LARGE_PIXELS,
		RECOMMENDED_SIDE: L.RECOMMENDED_SIDE,
		isLargePhoto: L.isLargePhoto,
		recommendedSize: L.recommendedSize,
		inspectLarge,
		ask,
		askBatch,
		askFiles,
	});
})();
