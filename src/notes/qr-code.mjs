// SPDX-License-Identifier: AGPL-3.0-only
const te = new TextEncoder(), td = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true});

const ECC_L = [
	null,
	[26, 7, 1, 19, 0, 0],
	[44, 10, 1, 34, 0, 0],
	[70, 15, 1, 55, 0, 0],
	[100, 20, 1, 80, 0, 0],
	[134, 26, 1, 108, 0, 0],
	[172, 18, 2, 68, 0, 0],
	[196, 20, 2, 78, 0, 0],
	[242, 24, 2, 97, 0, 0],
	[292, 30, 2, 116, 0, 0],
	[346, 18, 2, 68, 2, 69],
	[404, 20, 4, 81, 0, 0],
	[466, 24, 2, 92, 2, 93],
	[532, 26, 4, 107, 0, 0],
	[581, 30, 3, 115, 1, 116],
	[655, 22, 5, 87, 1, 88],
	[733, 24, 5, 98, 1, 99],
];
const ALIGN = [
	null, [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34],
	[6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50], [6, 30, 54],
	[6, 32, 58], [6, 34, 62], [6, 26, 46, 66], [6, 26, 48, 70], [6, 26, 50, 74],
];

const EXP = new Uint8Array(512), LOG = new Uint8Array(256);
for (let i = 0, x = 1; i < 255; i++) {
	EXP[i] = EXP[i + 255] = x;
	LOG[x] = i;
	x <<= 1;
	if (x & 0x100) x ^= 0x11d;
}
const gfMul = (a, b) => (a && b ? EXP[LOG[a] + LOG[b]] : 0);

function rsEncode(data, ecLen) {
	let gen = Uint8Array.of(1);
	for (let i = 0; i < ecLen; i++) {
		const next = new Uint8Array(gen.length + 1);
		for (let j = 0; j < gen.length; j++) {
			next[j] ^= gen[j];
			next[j + 1] ^= gfMul(gen[j], EXP[i]);
		}
		gen = next;
	}
	const rem = new Uint8Array(ecLen);
	for (const byte of data) {
		const factor = byte ^ rem[0];
		rem.copyWithin(0, 1);
		rem[ecLen - 1] = 0;
		for (let j = 0; j < ecLen; j++) rem[j] ^= gfMul(gen[j + 1], factor);
	}
	return rem;
}

function buildCodewords(bytes) {
	let ver = 1;
	while (ver <= 16) {
		const [, , b1, d1, b2, d2] = ECC_L[ver];
		const cap = b1 * d1 + b2 * d2;
		const headerBits = 4 + (ver < 10 ? 8 : 16);
		if (Math.ceil((headerBits + bytes.length * 8) / 8) <= cap) break;
		ver++;
	}
	if (ver > 16) throw Object.assign(new Error('join link is too long for a qr code.'), {code: 'too_large'});
	const [totalCw, ecLen, b1, d1, b2, d2] = ECC_L[ver];
	const dataCap = b1 * d1 + b2 * d2;
	const bits = [];
	const pushBits = (val, len) => { for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1); };
	pushBits(0b0100, 4);
	pushBits(bytes.length, ver < 10 ? 8 : 16);
	for (const b of bytes) pushBits(b, 8);
	pushBits(0, Math.min(4, dataCap * 8 - bits.length));
	while (bits.length % 8) bits.push(0);
	const data = new Uint8Array(dataCap);
	for (let i = 0; i < bits.length / 8; i++) {
		let v = 0;
		for (let b = 0; b < 8; b++) v = (v << 1) | bits[i * 8 + b];
		data[i] = v;
	}
	for (let i = bits.length / 8, p = 0; i < dataCap; i++, p ^= 1) data[i] = p ? 0x11 : 0xec;
	const blocks = [], ecs = [];
	let off = 0;
	for (let i = 0; i < b1 + b2; i++) {
		const len = i < b1 ? d1 : d2;
		const slice = data.subarray(off, off + len);
		off += len;
		blocks.push(slice);
		ecs.push(rsEncode(slice, ecLen));
	}
	const out = new Uint8Array(totalCw);
	let pos = 0, maxD = Math.max(d1, d2);
	for (let c = 0; c < maxD; c++) for (const blk of blocks) if (c < blk.length) out[pos++] = blk[c];
	for (let c = 0; c < ecLen; c++) for (const ec of ecs) out[pos++] = ec[c];
	return {ver, codewords: out};
}

function maskBit(mask, r, c) {
	switch (mask) {
		case 0: return (r + c) % 2 === 0;
		case 1: return r % 2 === 0;
		case 2: return c % 3 === 0;
		case 3: return (r + c) % 3 === 0;
		case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
		case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
		case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
		default: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
	}
}

function formatBits(mask) {
	const data = (0b01 << 3) | mask;
	let rem = data << 10;
	for (let i = 14; i >= 10; i--) if ((rem >>> i) & 1) rem ^= 0x537 << (i - 10);
	return ((data << 10) | rem) ^ 0x5412;
}

function versionBits(ver) {
	let rem = ver << 12;
	for (let i = 17; i >= 12; i--) if ((rem >>> i) & 1) rem ^= 0x1f25 << (i - 12);
	return (ver << 12) | rem;
}

function penalty(grid, n) {
	let score = 0, dark = 0;
	const linePenalty = get => {
		for (let i = 0; i < n; i++) {
			let runColor = get(i, 0), runLen = 1, h = 0;
			for (let j = 0; j < n; j++) {
				const v = get(i, j);
				if (j > 0) {
					if (v === runColor) { runLen++; if (runLen === 5) score += 3; else if (runLen > 5) score += 1; }
					else { runColor = v; runLen = 1; }
				}
				h = ((h << 1) | (v ? 1 : 0)) & 0x7ff;
				if (j >= 10 && (h === 0b10111010000 || h === 0b00001011101)) score += 40;
			}
		}
	};
	linePenalty((r, c) => grid[r * n + c]);
	linePenalty((c, r) => grid[r * n + c]);
	for (let r = 0; r < n - 1; r++) for (let c = 0; c < n - 1; c++) {
		const v = grid[r * n + c];
		if (v === grid[r * n + c + 1] && v === grid[(r + 1) * n + c] && v === grid[(r + 1) * n + c + 1]) score += 3;
	}
	for (let i = 0; i < n * n; i++) if (grid[i]) dark++;
	score += Math.floor(Math.abs((dark * 20) / (n * n) - 10)) * 10;
	return score;
}

export function qrMatrix(text) {
	const {ver, codewords} = buildCodewords(te.encode(String(text)));
	const n = ver * 4 + 17;
	const base = new Uint8Array(n * n), fn = new Uint8Array(n * n);
	const setFn = (r, c, dark) => {
		if (r < 0 || c < 0 || r >= n || c >= n) return;
		fn[r * n + c] = 1;
		base[r * n + c] = dark ? 1 : 0;
	};
	const finder = (r0, c0) => {
		for (let dr = -1; dr <= 7; dr++) for (let dc = -1; dc <= 7; dc++) {
			const in7 = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
			const dark = in7 && (dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4));
			setFn(r0 + dr, c0 + dc, dark);
		}
	};
	finder(0, 0); finder(0, n - 7); finder(n - 7, 0);
	for (let i = 8; i < n - 8; i++) { setFn(6, i, i % 2 === 0); setFn(i, 6, i % 2 === 0); }
	const pts = ALIGN[ver];
	for (let i = 0; i < pts.length; i++) for (let j = 0; j < pts.length; j++) {
		if ((i === 0 && j === 0) || (i === 0 && j === pts.length - 1) || (i === pts.length - 1 && j === 0)) continue;
		const cr = pts[i], cc = pts[j];
		for (let dr = -2; dr <= 2; dr++) for (let dc = -2; dc <= 2; dc++) {
			setFn(cr + dr, cc + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1);
		}
	}
	setFn(4 * ver + 9, 8, true);
	for (let i = 0; i < 9; i++) { if (i !== 6) { fn[8 * n + i] = 1; fn[i * n + 8] = 1; } }
	for (let i = 0; i < 8; i++) { fn[8 * n + (n - 1 - i)] = 1; fn[(n - 1 - i) * n + 8] = 1; }
	if (ver >= 7) {
		const vb = versionBits(ver);
		for (let i = 0; i < 18; i++) {
			const bit = ((vb >>> i) & 1) === 1, r = Math.floor(i / 3), c = n - 11 + (i % 3);
			setFn(r, c, bit); setFn(c, r, bit);
		}
	}
	let bitIdx = 0, upward = true;
	for (let right = n - 1; right >= 1; right -= 2) {
		if (right === 6) right = 5;
		for (let step = 0; step < n; step++) {
			const r = upward ? n - 1 - step : step;
			for (let dc = 0; dc < 2; dc++) {
				const c = right - dc;
				if (fn[r * n + c]) continue;
				const byteIdx = bitIdx >>> 3;
				const dark = byteIdx < codewords.length ? ((codewords[byteIdx] >>> (7 - (bitIdx & 7))) & 1) : 0;
				base[r * n + c] = dark;
				bitIdx++;
			}
		}
		upward = !upward;
	}
	const stampFormat = (grid, mask) => {
		const fb = formatBits(mask);
		for (let i = 0; i <= 5; i++) grid[8 * n + i] = (fb >>> (14 - i)) & 1;
		grid[8 * n + 7] = (fb >>> 8) & 1;
		grid[8 * n + 8] = (fb >>> 7) & 1;
		grid[7 * n + 8] = (fb >>> 6) & 1;
		for (let i = 9; i < 15; i++) grid[(14 - i) * n + 8] = (fb >>> (14 - i)) & 1;
		for (let i = 0; i < 8; i++) grid[8 * n + (n - 1 - i)] = (fb >>> i) & 1;
		for (let i = 8; i < 15; i++) grid[(n - 15 + i) * n + 8] = (fb >>> i) & 1;
	};
	let best = null, bestScore = Infinity;
	for (let m = 0; m < 8; m++) {
		const cand = base.slice();
		for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (!fn[r * n + c] && maskBit(m, r, c)) cand[r * n + c] ^= 1;
		stampFormat(cand, m);
		const sc = penalty(cand, n);
		if (sc < bestScore) { bestScore = sc; best = cand; }
	}
	return {size: n, version: ver, get: (r, c) => best[r * n + c] === 1};
}

export function qrSvg(text, {margin = 3} = {}) {
	const m = qrMatrix(text), span = m.size + margin * 2;
	let d = '';
	for (let r = 0; r < m.size; r++) for (let c = 0; c < m.size; c++) {
		if (m.get(r, c)) d += `M${c + margin} ${r + margin}h1v1h-1z`;
	}
	return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${span} ${span}" shape-rendering="crispEdges" role="img" aria-label="QR code"><rect width="${span}" height="${span}" fill="#fff"/><path d="${d}" fill="#000"/></svg>`;
}

const B64_ENC = bytes => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
function b64Dec(token) {
	if (!/^[A-Za-z0-9_-]{4,2048}$/.test(token)) return null;
	const padded = token.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((token.length + 3) % 4);
	try {
		const bin = atob(padded), out = new Uint8Array(bin.length);
		for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
		return out;
	} catch { return null; }
}

const ALLOWED_JOIN_KEYS = new Set(['v', 'p', 'f', 's', 'e', 'srv', 'a', 'b', 'r', 'u']);
function cleanHttpsUrl(raw) {
	if (typeof raw !== 'string' || !raw.trim() || raw.length > 512) return '';
	let url;
	try { url = new URL(raw.trim()); } catch { return ''; }
	if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) return '';
	return url.href;
}

export function encodeJoinPayload({provider, place, settings = {}, origin = 'https://rapier.website'} = {}) {
	if (!['webdav', 's3'].includes(provider)) throw Object.assign(new Error('only webdav and s3 support join links.'), {code: 'config'});
	const folder = String(place || '').replace(/[\x00-\x1f\x7f]/g, '').trim();
	if (!folder || folder.length > 256) throw Object.assign(new Error('choose the folder first.'), {code: 'config'});
	const payload = {v: 1, p: provider, f: folder};
	if (typeof settings.preset === 'string' && ['other', 'nextcloud', 'owncloud', 'r2', 'aws', 'tigris'].includes(settings.preset)) payload.s = settings.preset;
	const ep = cleanHttpsUrl(settings.endpoint);
	if (ep) payload.e = ep;
	if (provider === 'webdav') {
		const srv = cleanHttpsUrl(settings.server);
		if (srv) payload.srv = srv;
		if (typeof settings.username === 'string' && settings.username.trim() && settings.username.trim().length <= 128) payload.u = settings.username.trim();
	} else {
		if (typeof settings.accountId === 'string' && /^[a-z0-9][a-z0-9.-]{0,63}$/i.test(settings.accountId.trim())) payload.a = settings.accountId.trim().toLowerCase();
		if (typeof settings.bucket === 'string' && settings.bucket.trim() && settings.bucket.trim().length <= 128) payload.b = settings.bucket.trim();
		if (typeof settings.region === 'string' && settings.region.trim() && settings.region.trim().length <= 64) payload.r = settings.region.trim();
	}
	const token = B64_ENC(te.encode(JSON.stringify(payload)));
	return String(origin || 'https://rapier.website').replace(/\/+$/, '') + '/#join=' + token;
}

export function decodeJoinPayload(input) {
	if (typeof input !== 'string' || !input.trim() || input.length > 4096) return null;
	let token = input.trim();
	const idx = token.indexOf('#join=');
	if (idx >= 0) token = token.slice(idx + 6);
	else if (token.startsWith('join=')) token = token.slice(5);
	const amp = token.indexOf('&');
	if (amp >= 0) token = token.slice(0, amp);
	const rawBytes = b64Dec(token);
	if (!rawBytes) return null;
	let obj;
	try { obj = JSON.parse(td.decode(rawBytes)); } catch { return null; }
	if (!obj || Array.isArray(obj) || typeof obj !== 'object' || obj.v !== 1) return null;
	for (const k of Object.keys(obj)) if (!ALLOWED_JOIN_KEYS.has(k)) return null;
	if (!['webdav', 's3'].includes(obj.p) || typeof obj.f !== 'string' || !obj.f.trim() || obj.f.length > 256 || /[\x00-\x1f\x7f]/.test(obj.f)) return null;
	const draft = {};
	if (obj.s !== undefined) {
		if (!['other', 'nextcloud', 'owncloud', 'r2', 'aws', 'tigris'].includes(obj.s)) return null;
		draft.preset = obj.s;
	}
	if (obj.e !== undefined) {
		const ep = cleanHttpsUrl(obj.e);
		if (!ep) return null;
		draft.endpoint = ep;
	}
	if (obj.srv !== undefined) {
		const srv = cleanHttpsUrl(obj.srv);
		if (!srv) return null;
		draft.server = srv.replace(/\/+$/, '');
	}
	if (obj.p === 'webdav') {
		if (obj.u !== undefined) {
			if (typeof obj.u !== 'string' || !obj.u.trim() || obj.u.length > 128) return null;
			draft.username = obj.u.trim();
		}
		if (!draft.endpoint && !draft.server) return null;
	} else {
		if (obj.a !== undefined) {
			if (typeof obj.a !== 'string' || !/^[a-z0-9][a-z0-9.-]{0,63}$/i.test(obj.a)) return null;
			draft.accountId = obj.a.toLowerCase();
		}
		if (obj.b !== undefined) {
			if (typeof obj.b !== 'string' || !obj.b.trim() || obj.b.length > 128) return null;
			draft.bucket = obj.b.trim();
		}
		if (obj.r !== undefined) {
			if (typeof obj.r !== 'string' || !obj.r.trim() || obj.r.length > 64) return null;
			draft.region = obj.r.trim();
		}
		if (!draft.endpoint && !draft.accountId && !draft.bucket) return null;
	}
	return {provider: obj.p, place: obj.f.trim(), draft};
}
