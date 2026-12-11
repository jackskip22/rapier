export function createPaintPNGCodec() {
	const pixelLimit = 12000000;
	const table = new Uint32Array(256);
	for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ c >>> 1 : c >>> 1; table[n] = c; }
	const crc = bytes => { let c = -1; for (let i = 0; i < bytes.length; i++) c = table[(c ^ bytes[i]) & 255] ^ c >>> 8; return (c ^ -1) >>> 0; };
	const join = parts => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let at = 0; for (const p of parts) { out.set(p, at); at += p.length; } return out; };
	const chunk = (tag, bytes) => { const out = new Uint8Array(12 + bytes.length), view = new DataView(out.buffer); view.setUint32(0, bytes.length); for (let i = 0; i < 4; i++) out[i + 4] = tag.charCodeAt(i); out.set(bytes, 8); view.setUint32(8 + bytes.length, crc(out.subarray(4, 8 + bytes.length))); return out; };
	const rows = px => { if (!Number.isInteger(px.width) || !Number.isInteger(px.height) || px.width < 1 || px.height < 1 || px.width * px.height > pixelLimit || px.data.length !== px.width * px.height * 4) throw new Error('Invalid painting pixels'); const stride = px.width * 4, out = new Uint8Array((stride + 1) * px.height); for (let y = 0; y < px.height; y++) out.set(px.data.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1); return out; };
	const png = (px, compressed, colour = 6) => { const h = new Uint8Array(13), v = new DataView(h.buffer); v.setUint32(0, px.width); v.setUint32(4, px.height); h[8] = 8; h[9] = colour; return join([new Uint8Array([137,80,78,71,13,10,26,10]), chunk('IHDR', h), chunk('IDAT', compressed), chunk('IEND', new Uint8Array())]); };
	const url = bytes => { if (typeof bytes.toBase64 === 'function') return 'data:image/png;base64,' + bytes.toBase64(); let s = ''; for (let i = 0; i < bytes.length; i += 16384) s += String.fromCharCode(...bytes.subarray(i, i + 16384)); return 'data:image/png;base64,' + btoa(s); };
	function stored(raw) {
		const count = Math.ceil(raw.length / 65535), out = new Uint8Array(raw.length + 6 + count * 5); out.set([120, 1]); let at = 2, a = 1, b = 0;
		for (let offset = 0; offset < raw.length; offset += 65535) { const n = Math.min(65535, raw.length - offset); out.set([offset + n === raw.length ? 1 : 0, n & 255, n >>> 8, ~n & 255, ~n >>> 8 & 255], at); at += 5; out.set(raw.subarray(offset, offset + n), at); at += n; }
		for (let i = 0; i < raw.length;) { const end = Math.min(i + 5552, raw.length); for (; i < end; i++) { a += raw[i]; b += a; } a %= 65521; b %= 65521; }
		new DataView(out.buffer).setUint32(at, ((b << 16) | a) >>> 0); return out;
	}
	const encodeBytes = (px, deflate = stored) => png(px, new Uint8Array(deflate(rows(px))));
	const encode = px => url(encodeBytes(px));
	async function compressedBytes(px) {
		const {width, height, data} = px, stride = width * 4;
		if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width * height > pixelLimit || data.length !== stride * height) throw new Error('Invalid painting pixels');
		let y = 0;
		const cost = new Float64Array(5), paeth = (a, b, c) => { const p = a + b - c, x = Math.abs(p - a), z = Math.abs(p - c), v = Math.abs(p - b); return x <= v && x <= z ? a : v <= z ? b : c; };
		const size = v => (v &= 255) < 128 ? v : 256 - v;
		const stream = new ReadableStream({async pull(controller) {
			if (y === height) { controller.close(); return; }
			const at = y * stride, row = new Uint8Array(stride + 1); cost.fill(0);
			for (let x = 0; x < stride; x++) {
				const v = data[at + x], a = x >= 4 ? data[at + x - 4] : 0, b = y ? data[at + x - stride] : 0, c = y && x >= 4 ? data[at + x - stride - 4] : 0;
				cost[0] += size(v); cost[1] += size(v - a); cost[2] += size(v - b); cost[3] += size(v - ((a + b) >> 1)); cost[4] += size(v - paeth(a, b, c));
			}
			let filter = 0; for (let f = 1; f < 5; f++) if (cost[f] < cost[filter]) filter = f;
			row[0] = filter;
			for (let x = 0; x < stride; x++) {
				const a = x >= 4 ? data[at + x - 4] : 0, b = y ? data[at + x - stride] : 0, c = y && x >= 4 ? data[at + x - stride - 4] : 0;
				row[x + 1] = data[at + x] - (filter === 0 ? 0 : filter === 1 ? a : filter === 2 ? b : filter === 3 ? (a + b) >> 1 : paeth(a, b, c));
			}
			y++; controller.enqueue(row);
		}}).pipeThrough(new CompressionStream('deflate'));
		return png(px, new Uint8Array(await new Response(stream).arrayBuffer()));
	}
	async function compressed(px) { return url(await compressedBytes(px)); }
	function restoreRow(row, current, previous, channels) {
		const filter = row[0], size = current.length;
		if (filter === 0 || !previous && filter === 2) { current.set(row.subarray(1)); return; }
		if (filter === 1 || !previous && filter === 4) {
			current.set(row.subarray(1, channels + 1));
			for (let x = channels; x < size; x++) current[x] = (row[x + 1] + current[x - channels]) & 255;
		} else if (filter === 2) {
			for (let x = 0; x < size; x++) current[x] = (row[x + 1] + previous[x]) & 255;
		} else if (filter === 3) {
			for (let x = 0; x < channels; x++) current[x] = (row[x + 1] + ((previous?.[x] || 0) >> 1)) & 255;
			for (let x = channels; x < size; x++) current[x] = (row[x + 1] + ((current[x - channels] + (previous?.[x] || 0)) >> 1)) & 255;
		} else {
			for (let x = 0; x < channels; x++) current[x] = (row[x + 1] + previous[x]) & 255;
			for (let x = channels; x < size; x++) {
				const a = current[x - channels], b = previous[x], c = previous[x - channels], p = a + b - c;
				const da = Math.abs(p - a), db = Math.abs(p - b), dc = Math.abs(p - c);
				current[x] = (row[x + 1] + (da <= db && da <= dc ? a : db <= dc ? b : c)) & 255;
			}
		}
	}
	async function decode(raster, expected = null) {
		if (typeof raster === 'string' && !raster.startsWith('data:image/png;base64,')) return null;
		let bytes = raster;
		if (typeof raster === 'string') {
			const binary = atob(raster.slice(22)); bytes = new Uint8Array(binary.length);
			for (let at = 0; at < binary.length; at++) bytes[at] = binary.charCodeAt(at);
		}
		const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
		if (bytes.length < 57 || v.getUint32(0) !== 0x89504e47 || v.getUint32(4) !== 0x0d0a1a0a) throw new Error('Invalid painting PNG');
		const width = v.getUint32(16), height = v.getUint32(20);
		const colour = bytes[25], channels = {0: 1, 2: 3, 4: 2, 6: 4}[colour];
		if (bytes[24] !== 8 || !channels || bytes[26] !== 0 || bytes[27] !== 0 || bytes[28] !== 0) return null;
		if (!width || !height || width * height > pixelLimit) throw new Error('Painting PNG is too large');
		const parts = []; let profiled = false, transparent = null, ended = false;
		for (let at = 8; at + 12 <= bytes.length;) {
			const n = v.getUint32(at);
			if (at + n + 12 > bytes.length || crc(bytes.subarray(at + 4, at + n + 8)) !== v.getUint32(at + n + 8)) throw new Error('Damaged painting PNG');
			const tag = v.getUint32(at + 4);
			if (tag === 0x49454e44) { if (n || at + 12 !== bytes.length) throw new Error('Damaged painting PNG'); ended = true; }
			if ([0x69434350,0x67414d41,0x6348524d,0x65584966].includes(tag) || tag === 0x63494350 && v.getUint32(at + 8) !== 0x010d0001) profiled = true;
			if (tag === 0x74524e53) {
				if ((colour !== 0 && colour !== 2) || n !== channels * 2 || transparent) throw new Error('Invalid painting PNG transparency');
				transparent = Array.from({length: channels}, (_, channel) => v.getUint16(at + 8 + channel * 2) & 255);
			}
			if (tag === 0x49444154) parts.push(bytes.subarray(at + 8, at + 8 + n));
			at += n + 12;
		}
		if (!ended) throw new Error('Damaged painting PNG');
		if (profiled) return null;
		const reader = new ReadableStream({start(c) { for (const p of parts) c.enqueue(p); c.close(); }}).pipeThrough(new DecompressionStream('deflate')).getReader();
		if (expected) {
			const stride = width * 4, row = new Uint8Array(stride + 1);
			let previous = new Uint8Array(stride), current = new Uint8Array(stride), used = 0, y = 0;
			try {
				if (colour !== 6 || width !== expected.width || height !== expected.height || expected.data.length !== stride * height) return false;
				for (;;) {
					const {done, value} = await reader.read(); if (done) break;
					for (let at = 0; at < value.length;) {
						const n = Math.min(row.length - used, value.length - at); row.set(value.subarray(at, at + n), used); used += n; at += n;
						if (used !== row.length) continue;
						if (y >= height || row[0] > 4) return false;
						restoreRow(row, current, y ? previous : null, 4);
						for (let x = 0; x < stride; x++) if (current[x] !== expected.data[y * stride + x]) return false;
						[previous, current] = [current, previous]; used = 0; y++;
					}
				}
				return !used && y === height;
			} finally { await reader.cancel(); }
		}
		const stride = width * channels, data = new Uint8ClampedArray(stride * height);
		const row = new Uint8Array(stride + 1); let used = 0, y = 0;
		try {
			for (;;) {
				const {done, value} = await reader.read(); if (done) break;
				for (let offset = 0; offset < value.length;) {
					const n = Math.min(row.length - used, value.length - offset); row.set(value.subarray(offset, offset + n), used); used += n; offset += n;
					if (used !== row.length) continue;
					if (y >= height) throw new Error('Invalid painting PNG size');
					const filter = row[0]; if (filter > 4) throw new Error('Invalid painting PNG filter');
					const at = y * stride;
					restoreRow(row, data.subarray(at, at + stride), y ? data.subarray(at - stride, at) : null, channels);
					y++; used = 0;
				}
			}
		} finally { await reader.cancel(); }
		if (used || y !== height) throw new Error('Truncated painting PNG');
		if (colour === 6) return {width, height, data};
		const rgba = new Uint8ClampedArray(width * height * 4);
		for (let p = 0, q = 0; p < data.length; p += channels, q += 4) {
			rgba[q] = data[p]; rgba[q + 1] = colour === 2 ? data[p + 1] : data[p]; rgba[q + 2] = colour === 2 ? data[p + 2] : data[p]; rgba[q + 3] = colour === 4 ? data[p + 1] : 255;
			if (transparent && data[p] === transparent[0] && (colour === 0 || data[p + 1] === transparent[1] && data[p + 2] === transparent[2])) rgba[q + 3] = 0;
		}
		return {width, height, data: rgba};
	}
	function isOwn(raster) {
		if (typeof raster !== 'string' || !raster.startsWith('data:image/png;base64,')) return false;
		let bytes;
		try { const binary = atob(raster.slice(22)); bytes = new Uint8Array(binary.length); for (let at = 0; at < binary.length; at++) bytes[at] = binary.charCodeAt(at); } catch (_) { return false; }
		const v = new DataView(bytes.buffer);
		if (bytes.length < 57 || v.getUint32(0) !== 0x89504e47 || v.getUint32(4) !== 0x0d0a1a0a || v.getUint32(8) !== 13 || v.getUint32(12) !== 0x49484452) return false;
		if (bytes[24] !== 8 || bytes[25] !== 6 || bytes[26] !== 0 || bytes[27] !== 0 || bytes[28] !== 0) return false;
		const order = [];
		for (let at = 33; at + 12 <= bytes.length;) { const n = v.getUint32(at); order.push(v.getUint32(at + 4)); at += n + 12; if (at === bytes.length) return order.join() === [0x49444154, 0x49454e44].join(); }
		return false;
	}
	function isStored(raster) {
		if (!raster.startsWith('data:image/png;base64,')) return false;
		let head;
		try { head = atob(raster.slice(22, 86)); } catch (_) { return false; }
		return head.length === 48 && head.slice(37, 41) === 'IDAT' && head.charCodeAt(41) === 0x78 && head.charCodeAt(42) === 0x01 && (head.charCodeAt(43) & 6) === 0;
	}
	async function verifiedBytes(px) {
		const bytes = await compressedBytes(px);
		if (!await decode(bytes, px)) throw new Error('The PNG did not keep the painting exactly.');
		return bytes;
	}
	return {encode, encodeBytes, compressed, compressedBytes, verifiedBytes, decode, isStored, isOwn, pixelLimit, wrap: png, stored, url};
}
