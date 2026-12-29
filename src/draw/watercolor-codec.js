// SPDX-License-Identifier: AGPL-3.0-only
(() => {
	const JXL_PROBE = '/woAELASCAgQAJwCSxibnHGEAziAAzggSsA5BQEAIESACBABIkDk/5F7+h5aZ1dVVVUlSZIQUHd3d3d3////v1VvZmZmBv7fv+e/h8acc661z71JkiQEVFVVVVVV////z72vu7u7G/7fv+e/h8acc661z71JkiQEVFVVVVVV////z72vu7u7G/7fv+e/h8acc661z71JkiQEVFVVVVVV////z72vu7u7+wIiAHhAelzgYWg=';
	let jxlReadable = false;
	const jxlProbed = (async () => {
		if (typeof Image !== 'function') return;
		try {
			const image = new Image();
			await new Promise((ok, no) => {
				image.onload = ok;
				image.onerror = () => no(new Error('no decoder'));
				image.src = 'data:image/jxl;base64,' + JXL_PROBE;
			});
			jxlReadable = image.naturalWidth === 1 && image.naturalHeight === 1;
		} catch (_) { jxlReadable = false; }
	})();
	function jxlDisplayable() { return jxlReadable || globalThis.__rapierJxlReadableTest === true; }
	function whenJxlDisplayKnown() { return jxlProbed.then(() => jxlDisplayable()); }

	const MODULE_FILES = Object.freeze({
		'rapier-jxl': {client: ['rapier.browser.mjs', 'index.browser.mjs'], file: ['rapier.mjs', 'index.mjs'], role: {'rapier.mjs': 'rapier-jxl/rapier worker'}},
		'rapier-jxl/decode': {client: 'decode.browser.mjs', file: 'decode.mjs', part: 'jxlcomplete'},
		'rapier-jxl/jpeg': {client: 'jpeg.browser.mjs', file: 'jpeg.mjs'},
		'rapier-jxl/animation': {client: 'animation.browser.mjs', file: 'animation.mjs', part: 'jxlcomplete'},
	});
	const moduleFileSources = [];
	let pageFiles = null, queue = Promise.resolve(), hdrModule = null;
	const codecs = new Map();

	function provideModuleFiles(source) { if (typeof source === 'function') moduleFileSources.push(source); }
	async function pageFile(name) {
		pageFiles ||= _rapierWhenRuntime('rapier-jxl-worker').then(() => _rapierInflateVendor('rapier-jxl-worker'));
		pageFiles.catch(() => { pageFiles = null; });
		return (await pageFiles).find(row => row.name === name)?.source ?? null;
	}
	async function moduleFile(name) {
		for (const source of moduleFileSources) {
			const file = source(name);
			if (typeof file === 'string') return file;
			if (typeof file === 'function') return file(pageFile);
		}
		return null;
	}
	async function loadClient(source) {
		const url = URL.createObjectURL(new Blob([source], {type: 'text/javascript'}));
		try { return await import(url); } finally { URL.revokeObjectURL(url); }
	}
	function closeCodec(name) {
		const held = codecs.get(name);
		if (!held) return;
		codecs.delete(name);
		clearTimeout(held.idle);
		held.codec.close().catch(() => {}).finally(() => URL.revokeObjectURL(held.url));
	}
	function idleCodec(name, held) {
		if (codecs.get(name) !== held || held.jobs) return;
		clearTimeout(held.idle);
		held.idle = setTimeout(() => { if (codecs.get(name) === held && !held.jobs) closeCodec(name); }, 30000);
	}
	async function openCodec(name) {
		const ready = codecs.get(name);
		if (ready) { clearTimeout(ready.idle); return ready; }
		const spec = MODULE_FILES[name];
		if (!spec) throw Object.assign(new Error('Unknown JPEG XL module: ' + name), {code: 'JXL_UNAVAILABLE'});
		if (spec.part) await RapierParts.need(spec.part);
		const readOne = spec.part ? moduleFile : pageFile;
		let fileName = null;
		const read = async (names, isFile) => {
			for (const each of [].concat(names)) {
				const found = await readOne(each);
				if (found) { if (isFile) fileName = each; return found; }
			}
			return null;
		};
		const [source, clientSource] = await Promise.all([read(spec.file, true), read(spec.client, false)]);
		if (!source || !clientSource) throw new Error('The bundled JPEG XL codec is missing');
		const client = await loadClient(clientSource);
		if (codecs.has(name)) return codecs.get(name);
		const classic = typeof location !== 'undefined' && (location.protocol === 'file:' || globalThis.origin === 'null')
			? '(function () {"use strict";\n' + source.replaceAll('import.meta.url', 'self.location.href').replace(/\bexport\s*\{[^{}]*\};?/, '') + '\n}).call(undefined);' : null;
		const type = classic && !classic.includes('import.meta') ? 'classic' : 'module';
		const unseen = globalThis.navigator?.gpu ? '' : "Object.defineProperty(self.navigator, 'gpu', {value: undefined});\n";
		const url = URL.createObjectURL(new Blob([unseen, type === 'classic' ? classic : source], {type: 'text/javascript'}));
		const room = name === 'rapier-jxl' ? {maxPixels: 268435456, maxPendingBytes: 268435456 * 4} : {};
		client.configure({...room, workerFactory: () => new Worker(url, {type, name: spec.role?.[fileName] || name + ' worker'})});
		const held = {codec: client, url, idle: 0, jobs: 0};
		codecs.set(name, held);
		return held;
	}
	function moduleJob(name, operation, input, options, {signal, progress, optional = false} = {}) {
		const run = async () => {
			signal?.throwIfAborted();
			const held = await openCodec(name);
			if (signal?.aborted) { idleCodec(name, held); signal.throwIfAborted(); }
			clearTimeout(held.idle); held.idle = 0;
			const megapixels = Math.ceil((input?.width * input?.height * (input?.frames?.length || 1) || 0) / 1e6);
			const controller = new AbortController(), abort = () => controller.abort(signal.reason);
			signal?.addEventListener('abort', abort, {once: true});
			let timer = 0;
			const watch = () => { clearTimeout(timer); timer = setTimeout(() => controller.abort(new Error('Image processing took too long')), 45000 + megapixels * 15000); };
			const onProgress = fraction => { if (!controller.signal.aborted) watch(); try { progress?.(fraction); } catch (_) {} };
			held.jobs++;
			watch();
			try {
				const value = await held.codec[operation](input, {...options, signal: controller.signal, onProgress});
				if (operation === 'decode') return value;
				const record = operation === 'variants' ? value?.[0] : value;
				if (!(record?.bytes instanceof Uint8Array)) throw Object.assign(new Error(record?.reason?.message || 'No JPEG XL output'), {code: record?.reason?.code || 'JXL_TARGET'});
				return record.bytes;
			} finally {
				held.jobs--;
				input = null;
				clearTimeout(timer); signal?.removeEventListener('abort', abort);
				if (codecs.get(name) === held && !held.jobs) {
					if (operation === 'encode' && !optional) closeCodec(name);
					else idleCodec(name, held);
				}
			}
		};
		const job = queue.then(run, run);
		queue = job.catch(() => {});
		return job;
	}
	async function readHdr(bytes, options, {signal} = {}) {
		hdrModule ||= RapierParts.need('jxlcomplete').then(async () => {
			const source = await moduleFile('hdr.mjs');
			if (!source) throw Object.assign(new Error('This copy cannot read HDR files'), {code: 'JXL_UNAVAILABLE'});
			return loadClient(source);
		});
		hdrModule.catch(() => { hdrModule = null; });
		const module = await hdrModule;
		signal?.throwIfAborted();
		return module.read(bytes, options);
	}
	function codec(operation, input, options = {}, work = {}) {
		if (operation === 'encode' && Array.isArray(input?.frames)) return moduleJob('rapier-jxl/animation', 'encode', input, options, work);
		if (operation === 'encode') return moduleJob('rapier-jxl', operation, input, options, work);
		if (operation === 'read-hdr') return readHdr(input, options, work);
		if (operation === 'recompress' || operation === 'restore') return moduleJob('rapier-jxl/jpeg', operation, input, options, work);
		if (operation === 'decode') return moduleJob('rapier-jxl/decode', 'decode', input, options, work);
		return Promise.reject(Object.assign(new Error('Unknown JPEG XL operation: ' + operation), {code: 'JXL_OPTIONS'}));
	}
	function nativeImage(url, {signal} = {}) {
		return new Promise((resolve, reject) => {
			signal?.throwIfAborted();
			const image = new Image();
			const abort = () => finish(signal.reason);
			const timer = setTimeout(() => finish(new Error('Image display timed out')), 15000);
			const finish = error => {
				clearTimeout(timer); signal?.removeEventListener('abort', abort); image.onload = null; image.onerror = null;
				if (error) { image.removeAttribute('src'); reject(error); } else resolve(image);
			};
			signal?.addEventListener('abort', abort, {once: true});
			image.onload = () => finish();
			image.onerror = () => finish(new Error('Image failed to display'));
			image.src = url;
		});
	}
	globalThis.RapierImageInspection?.configurePaintRasterDecoder(async (bytes, {signal} = {}) => {
		try { return await codec('decode', bytes.slice(), {format: 'uint8', colorSpace: 'srgb', unpremultiplyAlpha: true, partial: false, maxPixels: 12000000}, {signal}); }
		catch (cause) {
			signal?.throwIfAborted();
			if (cause?.name === 'AbortError') throw cause;
			throw Object.assign(new Error('This browser cannot verify this painting JPEG XL.', {cause}),
				{code: ['JXL_DECODE', 'JXL_INPUT'].includes(cause?.code) ? 'paint_raster_damaged' : 'paint_raster_decoder_unavailable'});
		}
	});
	globalThis.RapierEmbeddedImages = Object.freeze({codec, provideModuleFiles, jxlDisplayable, whenJxlDisplayKnown, nativeImage, retheme() {}});
})();
