// SPDX-License-Identifier: MIT
import { createHash } from 'node:crypto';
import { deflateSync, inflateRawSync, inflateSync } from 'node:zlib';

export const DNG_TAGS = Object.freeze({
	NewSubfileType: 254,
	ImageWidth: 256,
	ImageLength: 257,
	BitsPerSample: 258,
	Compression: 259,
	PhotometricInterpretation: 262,
	FillOrder: 266,
	Make: 271,
	Model: 272,
	StripOffsets: 273,
	Orientation: 274,
	SamplesPerPixel: 277,
	RowsPerStrip: 278,
	StripByteCounts: 279,
	PlanarConfiguration: 284,
	Software: 305,
	DateTime: 306,
	Predictor: 317,
	TileWidth: 322,
	TileLength: 323,
	TileOffsets: 324,
	TileByteCounts: 325,
	SubIFDs: 330,
	SampleFormat: 339,
	JPEGInterchangeFormat: 513,
	JPEGInterchangeFormatLength: 514,
	XMP: 700,
	IPTC: 33723,
	ExifOffset: 34665,
	GPSInfo: 34853,
	MakerNote: 37500,
	InteroperabilityOffset: 40965,
	DNGVersion: 50706,
	DNGBackwardVersion: 50707,
	UniqueCameraModel: 50708,
	LinearizationTable: 50712,
	BlackLevelRepeatDim: 50713,
	BlackLevel: 50714,
	WhiteLevel: 50717,
	DefaultScale: 50718,
	DefaultCropOrigin: 50719,
	DefaultCropSize: 50720,
	ColorMatrix1: 50721,
	ColorMatrix2: 50722,
	CameraCalibration1: 50723,
	CameraCalibration2: 50724,
	AnalogBalance: 50727,
	AsShotNeutral: 50728,
	BaselineExposure: 50730,
	MakerNoteSafety: 50741,
	CalibrationIlluminant1: 50778,
	CalibrationIlluminant2: 50779,
	ActiveArea: 50829,
	ProfileName: 50936,
	ProfileEmbedPolicy: 50941,
	ForwardMatrix1: 50964,
	ForwardMatrix2: 50965,
	RawImageDigest: 50972,
	RowInterleaveFactor: 50975,
	OpcodeList1: 51008,
	OpcodeList2: 51009,
	OpcodeList3: 51022,
	NoiseProfile: 51041,
	NewRawImageDigest: 51111,
	ProfileGainTableMap: 52525,
	SemanticName: 52526,
	ProfileGainTableMap2: 52544,
	JXLDistance: 52553,
	JXLEffort: 52554,
	JXLDecodeSpeed: 52555,
});

export const TAG_NAMES = Object.freeze(
	Object.fromEntries([
		...Object.entries(DNG_TAGS).map(([k, v]) => [v, k]),
		[0, 'GPSVersionID'],
		[1, 'GPSLatitudeRef'],
		[2, 'GPSLatitude'],
		[3, 'GPSLongitudeRef'],
		[4, 'GPSLongitude'],
		[5, 'GPSAltitudeRef'],
		[6, 'GPSAltitude'],
		[33434, 'ExposureTime'],
		[33437, 'FNumber'],
		[34855, 'ISOSpeedRatings'],
		[36864, 'ExifVersion'],
		[36867, 'DateTimeOriginal'],
		[37386, 'FocalLength'],
		[42035, 'LensMake'],
		[42036, 'LensModel'],
	]),
);

const refusal = (code, message) => Object.assign(new Error(message), { code });


function buildCanonicalHuffmanFromCounts(counts, symbols) {
	const minCode = new Int32Array(17).fill(-1);
	const maxCode = new Int32Array(17).fill(-1);
	const valPtr = new Int32Array(17);
	const fastLookup = new Uint16Array(256);
	let code = 0;
	let idx = 0;
	for (let bits = 1; bits <= 16; bits++) {
		const n = counts[bits - 1];
		if (n > 0) {
			minCode[bits] = code;
			valPtr[bits] = idx;
			for (let k = 0; k < n; k++) {
				const sym = symbols[idx + k];
				if (sym > 16) throw refusal('JXL_DECODE', `Invalid lossless JPEG Huffman symbol ${sym}.`);
				if (bits <= 8) {
					const shift = 8 - bits;
					const base = code << shift;
					const span = 1 << shift;
					const packed = (bits << 8) | sym;
					for (let p = 0; p < span; p++) fastLookup[base + p] = packed;
				}
				code++;
			}
			maxCode[bits] = code - 1;
			idx += n;
		}
		if (code > (1 << bits)) throw refusal('JXL_DECODE', 'Oversubscribed SOF3 Huffman table.');
		code <<= 1;
	}
	return { minCode, maxCode, valPtr, symbols, fastLookup };
}

function buildLengthLimitedHuffman16(freqs) {
	const active = [];
	for (let s = 0; s <= 16; s++) {
		if (freqs[s] > 0) active.push({ sym: s, freq: freqs[s] });
	}
	if (active.length === 0) active.push({ sym: 0, freq: 1 });

	let nodes = active.map((a) => ({ freq: a.freq, syms: [a.sym] }));
	nodes.push({ freq: 0, syms: [17] });
	const rawLen = new Uint8Array(18);
	while (nodes.length > 1) {
		nodes.sort((a, b) => a.freq - b.freq || Math.max(...b.syms) - Math.max(...a.syms));
		const left = nodes.shift();
		const right = nodes.shift();
		for (const s of left.syms) rawLen[s]++;
		for (const s of right.syms) rawLen[s]++;
		nodes.push({ freq: left.freq + right.freq, syms: [...left.syms, ...right.syms] });
	}

	const counts = new Int32Array(33);
	let maxLen = 0;
	for (const a of active) {
		counts[rawLen[a.sym]]++;
		if (rawLen[a.sym] > maxLen) maxLen = rawLen[a.sym];
	}
	counts[rawLen[17]]++;
	if (rawLen[17] > maxLen) maxLen = rawLen[17];

	while (maxLen > 16) {
		let j = maxLen - 1;
		while (j > 0 && counts[j] === 0) j--;
		counts[maxLen] -= 2;
		counts[maxLen - 1] += 1;
		counts[j + 1] += 2;
		counts[j] -= 1;
		while (maxLen > 0 && counts[maxLen] === 0) maxLen--;
	}
	while (maxLen > 0 && counts[maxLen] === 0) maxLen--;
	if (maxLen > 0) counts[maxLen] -= 1;

	active.sort((a, b) => b.freq - a.freq || a.sym - b.sym);
	const outCounts = new Uint8Array(16);
	const outSymbols = new Uint8Array(active.length);
	const codes = new Int32Array(17);
	const lengths = new Uint8Array(17);
	let ptr = 0;
	for (let bits = 1; bits <= 16; bits++) {
		outCounts[bits - 1] = counts[bits];
		for (let k = 0; k < counts[bits]; k++) {
			outSymbols[ptr++] = active[ptr - 1]?.sym ?? 0;
		}
	}
	ptr = 0;
	for (let bits = 1; bits <= 16; bits++) {
		for (let k = 0; k < outCounts[bits - 1]; k++) {
			outSymbols[ptr] = active[ptr].sym;
			lengths[active[ptr].sym] = bits;
			ptr++;
		}
	}
	let code = 0;
	ptr = 0;
	for (let bits = 1; bits <= 16; bits++) {
		for (let k = 0; k < outCounts[bits - 1]; k++) {
			codes[outSymbols[ptr++]] = code++;
		}
		code <<= 1;
	}
	return { counts: outCounts, symbols: outSymbols, codes, lengths };
}

export function decodeLosslessJPEG(bytes, expectedSamples = null) {
	if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
		throw refusal('JXL_DECODE', 'Lossless JPEG stream missing SOI.');
	}
	let pos = 2;
	const tables = new Map();
	let restartInterval = 0;
	let precision = 0;
	let height = 0;
	let width = 0;
	let compIDs = [];
	let sosTables = [];
	let predictor = 1;
	let pointTransform = 0;
	let foundSOF3 = false;
	let foundSOS = false;

	const r16 = (p) => {
		if (p + 2 > bytes.length) throw refusal('JXL_DECODE', 'Truncated SOF3 marker.');
		return (bytes[p] << 8) | bytes[p + 1];
	};

	while (pos < bytes.length && !foundSOS) {
		while (pos < bytes.length && bytes[pos] !== 0xff) pos++;
		while (pos < bytes.length && bytes[pos] === 0xff) pos++;
		if (pos >= bytes.length) break;
		const marker = bytes[pos++];
		if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
		if (marker === 0xd9) break;

		const segLen = r16(pos);
		const segEnd = pos + segLen;
		if (segLen < 2 || segEnd > bytes.length) throw refusal('JXL_DECODE', 'Invalid SOF3 segment length.');
		let cur = pos + 2;

		if (marker === 0xc4) {
			while (cur < segEnd) {
				const tcTh = bytes[cur++];
				const tc = (tcTh >>> 4) & 0x0f;
				const th = tcTh & 0x0f;
				if (tc !== 0 || th > 3 || cur + 16 > segEnd) throw refusal('JXL_DECODE', 'Invalid DHT in SOF3.');
				const counts = new Int32Array(16);
				let total = 0;
				for (let i = 0; i < 16; i++) {
					counts[i] = bytes[cur + i];
					total += counts[i];
				}
				cur += 16;
				if (cur + total > segEnd) throw refusal('JXL_DECODE', 'Truncated DHT symbols in SOF3.');
				const syms = bytes.subarray(cur, cur + total);
				cur += total;
				tables.set(th, buildCanonicalHuffmanFromCounts(counts, syms));
			}
		} else if (marker === 0xdd) {
			restartInterval = r16(cur);
		} else if (marker === 0xc3) {
			precision = bytes[cur];
			height = r16(cur + 1);
			width = r16(cur + 3);
			const nf = bytes[cur + 5];
			cur += 6;
			compIDs = [];
			for (let i = 0; i < nf; i++) {
				compIDs.push(bytes[cur]);
				const hv = bytes[cur + 1];
				if (hv !== 0x11) throw refusal('JXL_UNSUPPORTED', 'Subsampled SOF3 is unsupported.');
				cur += 3;
			}
			foundSOF3 = true;
		} else if (marker === 0xda) {
			const ns = bytes[cur++];
			sosTables = new Array(ns).fill(0);
			for (let j = 0; j < ns; j++) {
				const cs = bytes[cur];
				const td = (bytes[cur + 1] >>> 4) & 0x0f;
				const cIdx = compIDs.indexOf(cs);
				sosTables[cIdx >= 0 ? cIdx : j] = td;
				cur += 2;
			}
			predictor = bytes[cur];
			pointTransform = bytes[cur + 2] & 0x0f;
			foundSOS = true;
		}
		pos = segEnd;
	}

	if (!foundSOF3 || !foundSOS) throw refusal('JXL_DECODE', 'Incomplete SOF3 stream.');
	const comps = compIDs.length;
	const totalSamples = width * height * comps;
	if (expectedSamples !== null && totalSamples !== expectedSamples) {
		throw refusal('JXL_DECODE', `SOF3 samples (${totalSamples}) != expected (${expectedSamples}).`);
	}
	const orderedTables = sosTables.map((id) => {
		const t = tables.get(id);
		if (!t) throw refusal('JXL_DECODE', `Missing SOF3 Huffman table ${id}.`);
		return t;
	});

	let bitBuf = 0;
	let bitCount = 0;
	let paddedBits = 0;
	let hitMarker = 0;

	const fillBits = (need) => {
		while (bitCount < need) {
			if (hitMarker !== 0 || pos >= bytes.length) {
				bitBuf = (bitBuf << 8) >>> 0;
				bitCount += 8;
				paddedBits += 8;
				continue;
			}
			const b = bytes[pos++];
			if (b === 0xff) {
				if (pos >= bytes.length) {
					hitMarker = 0xd9;
					bitBuf = (bitBuf << 8) >>> 0;
					bitCount += 8;
					paddedBits += 8;
					continue;
				}
				let next = bytes[pos];
				if (next === 0x00) {
					pos++;
					bitBuf = ((bitBuf << 8) | 0xff) >>> 0;
					bitCount += 8;
				} else {
					while (next === 0xff && pos + 1 < bytes.length) {
						pos++;
						next = bytes[pos];
					}
					if (next === 0x00) {
						pos++;
						bitBuf = ((bitBuf << 8) | 0xff) >>> 0;
						bitCount += 8;
					} else {
						hitMarker = next;
						bitBuf = (bitBuf << 8) >>> 0;
						bitCount += 8;
						paddedBits += 8;
					}
				}
			} else {
				bitBuf = ((bitBuf << 8) | b) >>> 0;
				bitCount += 8;
			}
		}
	};

	const readBits = (n) => {
		if (n === 0) return 0;
		fillBits(n);
		if (bitCount - n < paddedBits) throw refusal('JXL_DECODE', 'Truncated SOF3 lossless JPEG entropy stream.');
		const shift = bitCount - n;
		const val = (bitBuf >>> shift) & ((1 << n) - 1);
		bitCount = shift;
		bitBuf = shift === 0 ? 0 : (bitBuf & ((1 << shift) - 1));
		return val;
	};

	const decodeSym = (tbl) => {
		fillBits(16);
		const peek8 = (bitBuf >>> (bitCount - 8)) & 0xff;
		const fast = tbl.fastLookup[peek8];
		if (fast !== 0) {
			const len = fast >>> 8;
			if (bitCount - len < paddedBits) throw refusal('JXL_DECODE', 'Truncated SOF3 lossless JPEG entropy stream.');
			bitCount -= len;
			bitBuf = bitCount === 0 ? 0 : (bitBuf & ((1 << bitCount) - 1));
			return fast & 0xff;
		}
		let code = 0;
		for (let len = 1; len <= 16; len++) {
			code = (code << 1) | ((bitBuf >>> (bitCount - len)) & 1);
			if (tbl.maxCode[len] >= 0 && code <= tbl.maxCode[len]) {
				if (bitCount - len < paddedBits) throw refusal('JXL_DECODE', 'Truncated SOF3 lossless JPEG entropy stream.');
				const idx = tbl.valPtr[len] + (code - tbl.minCode[len]);
				bitCount -= len;
				bitBuf = bitCount === 0 ? 0 : (bitBuf & ((1 << bitCount) - 1));
				return tbl.symbols[idx];
			}
		}
		throw refusal('JXL_DECODE', 'Invalid Huffman code in SOF3.');
	};

	const consumeRestart = () => {
		bitBuf = 0;
		bitCount = 0;
		paddedBits = 0;
		if (hitMarker !== 0) {
			if (hitMarker >= 0xd0 && hitMarker <= 0xd7) {
				pos++;
				hitMarker = 0;
				return;
			}
			throw refusal('JXL_DECODE', 'Missing restart marker in SOF3.');
		}
		while (pos < bytes.length && bytes[pos] !== 0xff) pos++;
		while (pos < bytes.length && bytes[pos] === 0xff) pos++;
		if (pos >= bytes.length || bytes[pos] < 0xd0 || bytes[pos] > 0xd7) {
			throw refusal('JXL_DECODE', 'Truncated restart interval in SOF3.');
		}
		pos++;
	};

	const decoded16 = new Uint16Array(totalSamples);
	const initialPred = 1 << (precision - pointTransform - 1);
	const mask = (1 << precision) - 1;
	const rowStride = width * comps;
	let mcusSinceRestart = 0;
	let rowsSinceRestart = 0;

	for (let y = 0; y < height; y++) {
		const rowBase = y * rowStride;
		for (let x = 0; x < width; x++) {
			if (restartInterval > 0 && mcusSinceRestart === restartInterval) {
				consumeRestart();
				mcusSinceRestart = 0;
				rowsSinceRestart = 0;
			}
			const pxOff = rowBase + x * comps;
			for (let c = 0; c < comps; c++) {
				const ssss = decodeSym(orderedTables[c]);
				let diff;
				if (ssss === 0) diff = 0;
				else if (ssss === 16) diff = 32768;
				else {
					const v = readBits(ssss);
					diff = (v & (1 << (ssss - 1))) === 0 ? v - ((1 << ssss) - 1) : v;
				}
				let px;
				if (rowsSinceRestart === 0 && x === 0) px = initialPred;
				else if (rowsSinceRestart === 0) px = decoded16[pxOff - comps + c] >>> pointTransform;
				else if (x === 0) px = decoded16[pxOff - rowStride + c] >>> pointTransform;
				else {
					const ra = decoded16[pxOff - comps + c] >>> pointTransform;
					const rb = decoded16[pxOff - rowStride + c] >>> pointTransform;
					const rc = decoded16[pxOff - rowStride - comps + c] >>> pointTransform;
					switch (predictor) {
						case 1: px = ra; break;
						case 2: px = rb; break;
						case 3: px = rc; break;
						case 4: px = ra + rb - rc; break;
						case 5: px = ra + ((rb - rc) >> 1); break;
						case 6: px = rb + ((ra - rc) >> 1); break;
						case 7: px = (ra + rb) >> 1; break;
						default: px = ra;
					}
				}
				decoded16[pxOff + c] = (((px + diff) & 0xffff) << pointTransform) & mask;
			}
			mcusSinceRestart++;
		}
		rowsSinceRestart++;
	}

	if (precision <= 8) {
		const out8 = new Uint8Array(totalSamples);
		for (let i = 0; i < totalSamples; i++) out8[i] = decoded16[i] & 0xff;
		return { width, height, components: comps, precision, predictor, sampleBytes: out8 };
	}
	return {
		width,
		height,
		components: comps,
		precision,
		predictor,
		sampleBytes: new Uint8Array(decoded16.buffer, decoded16.byteOffset, decoded16.byteLength),
	};
}

export function encodeLosslessJPEG(sampleBytes, { width, height, components = 3, precision = 12, predictor = 7, restartInterval = 0 }) {
	const totalSamples = width * height * components;
	const samples = precision <= 8
		? sampleBytes
		: new Uint16Array(sampleBytes.buffer, sampleBytes.byteOffset, totalSamples);
	const initialPred = 1 << (precision - 1);
	const rowStride = width * components;

	const diffs = new Int32Array(totalSamples);
	const freqs = new Uint32Array(17);
	let mcus = 0;
	let rowsAfterRst = 0;

	for (let y = 0; y < height; y++) {
		const rowBase = y * rowStride;
		for (let x = 0; x < width; x++) {
			if (restartInterval > 0 && mcus === restartInterval) {
				mcus = 0;
				rowsAfterRst = 0;
			}
			const pxOff = rowBase + x * components;
			for (let c = 0; c < components; c++) {
				let px;
				if (rowsAfterRst === 0 && x === 0) px = initialPred;
				else if (rowsAfterRst === 0) px = samples[pxOff - components + c];
				else if (x === 0) px = samples[pxOff - rowStride + c];
				else {
					const ra = samples[pxOff - components + c];
					const rb = samples[pxOff - rowStride + c];
					const rc = samples[pxOff - rowStride - compsSafe(components) + c];
					switch (predictor) {
						case 1: px = ra; break;
						case 2: px = rb; break;
						case 3: px = rc; break;
						case 4: px = ra + rb - rc; break;
						case 5: px = ra + ((rb - rc) >> 1); break;
						case 6: px = rb + ((ra - rc) >> 1); break;
						case 7: px = (ra + rb) >> 1; break;
						default: px = ra;
					}
				}
				const mod16 = (samples[pxOff + c] - px) & 0xffff;
				const d = mod16 >= 32768 ? mod16 - 65536 : mod16;
				diffs[pxOff + c] = d;
				const ssss = d === 0 ? 0 : (d === -32768 ? 16 : 32 - Math.clz32(Math.abs(d)));
				freqs[ssss]++;
			}
			mcus++;
		}
		rowsAfterRst++;
	}

	const huff = buildLengthLimitedHuffman16(freqs);
	const out = [];
	const putU16 = (v) => { out.push((v >>> 8) & 0xff, v & 0xff); };

	out.push(0xff, 0xd8);
	out.push(0xff, 0xc4);
	putU16(2 + 1 + 16 + huff.symbols.length);
	out.push(0x00, ...huff.counts, ...huff.symbols);

	if (restartInterval > 0) {
		out.push(0xff, 0xdd);
		putU16(4);
		putU16(restartInterval);
	}

	out.push(0xff, 0xc3);
	putU16(8 + components * 3);
	out.push(precision);
	putU16(height);
	putU16(width);
	out.push(components);
	for (let c = 1; c <= components; c++) out.push(c, 0x11, 0x00);

	out.push(0xff, 0xda);
	putU16(6 + components * 2);
	out.push(components);
	for (let c = 1; c <= components; c++) out.push(c, 0x00);
	out.push(predictor, 0x00, 0x00);

	let bitAcc = 0;
	let bitCnt = 0;
	const emitBits = (val, nbits) => {
		if (nbits === 0) return;
		bitAcc = (bitAcc << nbits) | (val & ((1 << nbits) - 1));
		bitCnt += nbits;
		while (bitCnt >= 8) {
			bitCnt -= 8;
			const b = (bitAcc >>> bitCnt) & 0xff;
			out.push(b);
			if (b === 0xff) out.push(0x00);
			bitAcc = bitCnt === 0 ? 0 : (bitAcc & ((1 << bitCnt) - 1));
		}
	};
	const flushBits = () => {
		if (bitCnt > 0) {
			const pad = 8 - bitCnt;
			const b = ((bitAcc << pad) | ((1 << pad) - 1)) & 0xff;
			out.push(b);
			if (b === 0xff) out.push(0x00);
			bitAcc = 0;
			bitCnt = 0;
		}
	};

	mcus = 0;
	let rstIdx = 0;
	for (let y = 0; y < height; y++) {
		const rowBase = y * rowStride;
		for (let x = 0; x < width; x++) {
			if (restartInterval > 0 && mcus === restartInterval) {
				flushBits();
				out.push(0xff, 0xd0 + (rstIdx & 7));
				rstIdx++;
				mcus = 0;
			}
			const pxOff = rowBase + x * components;
			for (let c = 0; c < components; c++) {
				const d = diffs[pxOff + c];
				if (d === 0) {
					emitBits(huff.codes[0], huff.lengths[0]);
				} else if (d === -32768) {
					emitBits(huff.codes[16], huff.lengths[16]);
				} else {
					const ssss = 32 - Math.clz32(Math.abs(d));
					emitBits(huff.codes[ssss], huff.lengths[ssss]);
					const v = d > 0 ? d : d + (1 << ssss) - 1;
					emitBits(v, ssss);
				}
			}
			mcus++;
		}
	}
	flushBits();
	out.push(0xff, 0xd9);
	return Uint8Array.from(out);
}

function compsSafe(c) { return c; }


function float16BitsToFloat32Bits(h) {
	const sign = ((h & 0x8000) << 16) >>> 0;
	const exp = (h >>> 10) & 0x1f;
	const mant = h & 0x03ff;
	if (exp === 0) {
		if (mant === 0) return sign;
		let m = mant;
		let e = -14;
		while ((m & 0x0400) === 0) { m <<= 1; e--; }
		m &= 0x03ff;
		return (sign | (((e + 127) & 0xff) << 23) | (m << 13)) >>> 0;
	}
	if (exp === 31) return (sign | 0x7f800000 | (mant << 13)) >>> 0;
	return (sign | ((exp + 112) << 23) | (mant << 13)) >>> 0;
}

export function computeNewRawImageDigest(sampleBytes, { width, height, planes, bitsPerSample, sampleFormat = 1 }) {
	const cellW = Math.min(256, width);
	const cellH = Math.min(256, height);
	const outer = createHash('md5');
	for (let r0 = 0; r0 < height; r0 += cellH) {
		const r1 = Math.min(r0 + cellH, height);
		const curH = r1 - r0;
		for (let c0 = 0; c0 < width; c0 += cellW) {
			const c1 = Math.min(c0 + cellW, width);
			const curW = c1 - c0;
			const cell = createHash('md5');
			if (sampleFormat === 3) {
				const buf = Buffer.allocUnsafe(curW * curH * 4);
				for (let p = 0; p < planes; p++) {
					let dst = 0;
					for (let y = r0; y < r1; y++) {
						for (let x = c0; x < c1; x++) {
							const off = ((y * width + x) * planes + p) * 2;
							const h = sampleBytes[off] | (sampleBytes[off + 1] << 8);
							buf.writeUInt32LE(float16BitsToFloat32Bits(h), dst);
							dst += 4;
						}
					}
					cell.update(buf);
				}
			} else if (bitsPerSample <= 8) {
				const buf = Buffer.allocUnsafe(curW * curH);
				for (let p = 0; p < planes; p++) {
					let dst = 0;
					for (let y = r0; y < r1; y++) {
						for (let x = c0; x < c1; x++) {
							buf[dst++] = sampleBytes[(y * width + x) * planes + p];
						}
					}
					cell.update(buf);
				}
			} else {
				const buf = Buffer.allocUnsafe(curW * curH * 2);
				for (let p = 0; p < planes; p++) {
					let dst = 0;
					for (let y = r0; y < r1; y++) {
						for (let x = c0; x < c1; x++) {
							const off = ((y * width + x) * planes + p) * 2;
							buf[dst++] = sampleBytes[off];
							buf[dst++] = sampleBytes[off + 1];
						}
					}
					cell.update(buf);
				}
			}
			outer.update(cell.digest());
		}
	}
	return new Uint8Array(outer.digest());
}

export function computeRawImageDigest(sampleBytes, { width, height, planes, bitsPerSample, sampleFormat = 1 }) {
	const total = width * height * planes;
	const md5 = createHash('md5');
	if (sampleFormat === 3) {
		const buf = Buffer.allocUnsafe(total * 4);
		for (let i = 0; i < total; i++) {
			const h = sampleBytes[i * 2] | (sampleBytes[i * 2 + 1] << 8);
			buf.writeUInt32LE(float16BitsToFloat32Bits(h), i * 4);
		}
		md5.update(buf);
	} else if (bitsPerSample <= 8) {
		const buf = Buffer.allocUnsafe(total * 2);
		for (let i = 0; i < total; i++) {
			buf[i * 2] = sampleBytes[i];
			buf[i * 2 + 1] = 0;
		}
		md5.update(buf);
	} else {
		md5.update(sampleBytes.subarray(0, total * 2));
	}
	return new Uint8Array(md5.digest());
}


const TYPE_UNIT = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8, 13: 4 };

export const MAX_IFD_COUNT = 64;
export const MAX_IFD_DEPTH = 8;
export const MAX_IFD_ENTRY_COUNT = 4096;
export const MAX_CHUNKS_PER_IFD = 65536;
export const MAX_COPIED_PAYLOAD_BYTES = 1073741824;

export const DNG_LIMITS = { maxIFDCount: MAX_IFD_COUNT, maxChunksPerIFD: MAX_CHUNKS_PER_IFD };

function decodeUIntArray(rec, le) {
	const dv = new DataView(rec.valueBytes.buffer, rec.valueBytes.byteOffset, rec.valueBytes.byteLength);
	const out = [];
	for (let i = 0; i < rec.count; i++) {
		if (rec.type === 1 || rec.type === 6 || rec.type === 7) out.push(rec.valueBytes[i]);
		else if (rec.type === 3 || rec.type === 8) out.push(dv.getUint16(i * 2, le));
		else if (rec.type === 4 || rec.type === 9 || rec.type === 13) out.push(dv.getUint32(i * 4, le));
		else throw refusal('JXL_INPUT', `Unexpected integer tag type ${rec.type} for tag ${rec.code}.`);
	}
	return out;
}

function makeShortTag(code, values, le) {
	const b = new Uint8Array(values.length * 2);
	const dv = new DataView(b.buffer);
	values.forEach((v, i) => dv.setUint16(i * 2, v, le));
	return { code, type: 3, count: values.length, valueBytes: b };
}

function makeLongTag(code, values, le, type = 4) {
	const b = new Uint8Array(values.length * 4);
	const dv = new DataView(b.buffer);
	values.forEach((v, i) => dv.setUint32(i * 4, v >>> 0, le));
	return { code, type, count: values.length, valueBytes: b };
}

function makeFloatTag(code, val, le) {
	const b = new Uint8Array(4);
	new DataView(b.buffer).setFloat32(0, val, le);
	return { code, type: 11, count: 1, valueBytes: b };
}

export function parseDNG(dngBytes) {
	const bytes = dngBytes instanceof Uint8Array
		? dngBytes
		: new Uint8Array(dngBytes.buffer, dngBytes.byteOffset, dngBytes.byteLength);
	if (bytes.byteLength < 16) throw refusal('JXL_INPUT', 'DNG buffer too short.');
	const le = bytes[0] === 0x49 && bytes[1] === 0x49 && bytes[2] === 0x2a && bytes[3] === 0x00;
	const be = bytes[0] === 0x4d && bytes[1] === 0x4d && bytes[2] === 0x00 && bytes[3] === 0x2a;
	if (!le && !be) throw refusal('JXL_INPUT', 'Invalid TIFF/DNG byte-order header.');

	const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const visited = new Set();
	let copiedPayloadBytes = 0;
	const payloadCeiling = Math.min(MAX_COPIED_PAYLOAD_BYTES, Math.max(bytes.byteLength * 4, 16 * 1048576));
	const accountPayloadBytes = (len) => {
		copiedPayloadBytes += len;
		if (copiedPayloadBytes > payloadCeiling) {
			throw refusal('JXL_INPUT', 'DNG out-of-line tag and chunk payloads exceed safe amplification bound.');
		}
	};

	function parseChain(startOff, basePath, allowNested, depth) {
		if (depth > MAX_IFD_DEPTH) throw refusal('JXL_INPUT', `DNG IFD nesting depth exceeds ${MAX_IFD_DEPTH}.`);
		const chain = [];
		let off = startOff;
		let idx = 0;
		while (off !== 0) {
			if (off < 8 || off > bytes.byteLength - 6) throw refusal('JXL_INPUT', `Invalid IFD offset ${off}.`);
			if (visited.has(off)) throw refusal('JXL_INPUT', `Circular IFD pointer at ${off}.`);
			if (visited.size >= MAX_IFD_COUNT) throw refusal('JXL_INPUT', `DNG exceeds maximum IFD count (${MAX_IFD_COUNT}).`);
			visited.add(off);
			const count = dv.getUint16(off, le);
			if (count < 1 || count > MAX_IFD_ENTRY_COUNT) {
				throw refusal('JXL_INPUT', `Invalid IFD entry count (${count}) at offset ${off}.`);
			}
			const tableEnd = off + 2 + count * 12;
			if (tableEnd > bytes.byteLength - 4) throw refusal('JXL_INPUT', 'Truncated IFD directory.');
			const tags = [];
			for (let i = 0; i < count; i++) {
				const eOff = off + 2 + i * 12;
				const code = dv.getUint16(eOff, le);
				const type = dv.getUint16(eOff + 2, le);
				const cnt = dv.getUint32(eOff + 4, le);
				const unit = TYPE_UNIT[type];
				if (!unit) throw refusal('JXL_INPUT', `Unsupported TIFF field type ${type}.`);
				const len = cnt * unit;
				if (len > bytes.byteLength) throw refusal('JXL_INPUT', `Tag ${code} value length (${len}) exceeds DNG size.`);
				let valueBytes;
				if (len <= 4) {
					valueBytes = bytes.slice(eOff + 8, eOff + 8 + len);
				} else {
					const vOff = dv.getUint32(eOff + 8, le);
					if (vOff < 8 || len > bytes.byteLength - vOff) throw refusal('JXL_INPUT', `Tag ${code} extent out of bounds.`);
					accountPayloadBytes(len);
					valueBytes = bytes.slice(vOff, vOff + len);
				}
				tags.push({ code, type, count: cnt, valueBytes });
			}
			const path = idx === 0 ? basePath : `${basePath}[${idx}]`;
			const node = {
				path,
				tags,
				subIFDChains: [],
				exifIFD: null,
				gpsIFD: null,
				interopIFD: null,
				chunkKind: 'none',
				imageChunks: [],
				jpegInterchangeChunk: null,
				getTag(c) { return this.tags.find((t) => t.code === c) || null; },
				setTag(rec) {
					const ix = this.tags.findIndex((t) => t.code === rec.code);
					if (ix >= 0) this.tags[ix] = rec;
					else this.tags.push(rec);
					this.tags.sort((a, b) => a.code - b.code);
				},
				removeTag(c) { this.tags = this.tags.filter((t) => t.code !== c); },
			};

			const tOff = node.getTag(DNG_TAGS.TileOffsets);
			const tCnt = node.getTag(DNG_TAGS.TileByteCounts);
			const sOff = node.getTag(DNG_TAGS.StripOffsets);
			const sCnt = node.getTag(DNG_TAGS.StripByteCounts);
			const hasTile = Boolean(tOff || tCnt);
			const hasStrip = Boolean(sOff || sCnt);
			if (hasTile && hasStrip) throw refusal('JXL_INPUT', `IFD ${path} mixes tile and strip storage tags.`);
			if (hasTile) {
				if (!tOff || !tCnt) throw refusal('JXL_INPUT', `IFD ${path} is missing paired TileOffsets or TileByteCounts.`);
				const offs = decodeUIntArray(tOff, le);
				const cnts = decodeUIntArray(tCnt, le);
				if (offs.length > MAX_CHUNKS_PER_IFD) throw refusal('JXL_INPUT', `Tile chunk count (${offs.length}) exceeds maximum (${MAX_CHUNKS_PER_IFD}).`);
				if (offs.length === 0 || offs.length !== cnts.length) {
					throw refusal('JXL_INPUT', `Invalid TileOffsets/TileByteCounts count (${offs.length} vs ${cnts.length}).`);
				}
				node.chunkKind = 'tiles';
				node.imageChunks = offs.map((o, k) => {
					const c = cnts[k];
					if (o < 8 || c <= 0 || c > bytes.byteLength - o) {
						throw refusal('JXL_INPUT', `Tile ${k} extent (${o}..+${c}) out of bounds or empty.`);
					}
					accountPayloadBytes(c);
					return bytes.slice(o, o + c);
				});
			} else if (hasStrip) {
				if (!sOff || !sCnt) throw refusal('JXL_INPUT', `IFD ${path} is missing paired StripOffsets or StripByteCounts.`);
				const offs = decodeUIntArray(sOff, le);
				const cnts = decodeUIntArray(sCnt, le);
				if (offs.length > MAX_CHUNKS_PER_IFD) throw refusal('JXL_INPUT', `Strip chunk count (${offs.length}) exceeds maximum (${MAX_CHUNKS_PER_IFD}).`);
				if (offs.length === 0 || offs.length !== cnts.length) {
					throw refusal('JXL_INPUT', `Invalid StripOffsets/StripByteCounts count (${offs.length} vs ${cnts.length}).`);
				}
				node.chunkKind = 'strips';
				node.imageChunks = offs.map((o, k) => {
					const c = cnts[k];
					if (o < 8 || c <= 0 || c > bytes.byteLength - o) {
						throw refusal('JXL_INPUT', `Strip ${k} extent (${o}..+${c}) out of bounds or empty.`);
					}
					accountPayloadBytes(c);
					return bytes.slice(o, o + c);
				});
			}

			const jOff = node.getTag(DNG_TAGS.JPEGInterchangeFormat);
			const jLen = node.getTag(DNG_TAGS.JPEGInterchangeFormatLength);
			if (jOff || jLen) {
				if (!jOff || !jLen) throw refusal('JXL_INPUT', `IFD ${path} is missing paired JPEGInterchangeFormat tags.`);
				const offs = decodeUIntArray(jOff, le);
				const lens = decodeUIntArray(jLen, le);
				if (offs.length === 0 || lens.length === 0) throw refusal('JXL_INPUT', `Empty JPEGInterchangeFormat tag in ${path}.`);
				const o = offs[0];
				const l = lens[0];
				if (o > 0 || l > 0) {
					if (o < 8 || l <= 0 || l > bytes.byteLength - o) {
						throw refusal('JXL_INPUT', 'JPEGInterchangeFormat extent out of bounds.');
					}
					accountPayloadBytes(l);
					node.jpegInterchangeChunk = bytes.slice(o, o + l);
				}
			}

			if (allowNested) {
				const subTag = node.getTag(DNG_TAGS.SubIFDs);
				if (subTag) {
					const subOffs = decodeUIntArray(subTag, le);
					if (subOffs.length > MAX_IFD_COUNT) throw refusal('JXL_INPUT', `SubIFDs pointer count (${subOffs.length}) exceeds ${MAX_IFD_COUNT}.`);
					subOffs.forEach((so, sIdx) => {
						if (so > 0) node.subIFDChains.push(parseChain(so, `${path}.SubIFD[${sIdx}]`, true, depth + 1));
					});
				}
				const exifTag = node.getTag(DNG_TAGS.ExifOffset);
				if (exifTag) {
					const eo = decodeUIntArray(exifTag, le)[0];
					if (eo > 0) {
						node.exifIFD = parseChain(eo, `${path}.Exif`, false, depth + 1)[0] || null;
						const interopTag = node.exifIFD?.getTag(DNG_TAGS.InteroperabilityOffset);
						if (interopTag) {
							const io = decodeUIntArray(interopTag, le)[0];
							if (io > 0) node.exifIFD.interopIFD = parseChain(io, `${path}.Exif.Interop`, false, depth + 2)[0] || null;
						}
					}
				}
				const gpsTag = node.getTag(DNG_TAGS.GPSInfo);
				if (gpsTag) {
					const go = decodeUIntArray(gpsTag, le)[0];
					if (go > 0 && go + 2 <= bytes.byteLength && dv.getUint16(go, le) === 0) node.removeTag(DNG_TAGS.GPSInfo);
					else if (go > 0) node.gpsIFD = parseChain(go, `${path}.GPS`, false, depth + 1)[0] || null;
				}
			}

			chain.push(node);
			off = dv.getUint32(tableEnd, le);
			idx++;
		}
		return chain;
	}

	const ifd0Off = dv.getUint32(4, le);
	if (ifd0Off < 8 || ifd0Off > bytes.byteLength - 6) throw refusal('JXL_INPUT', `Invalid IFD0 offset (${ifd0Off}).`);
	const topIFDs = parseChain(ifd0Off, 'IFD0', true, 0);
	topIFDs.forEach((n, i) => { if (i > 0) n.path = `IFD${i}`; });
	if (!topIFDs[0]?.getTag(DNG_TAGS.DNGVersion)) {
		throw refusal('JXL_INPUT', 'Missing DNGVersion (50706) in IFD0.');
	}

	const validPhoto = new Set([34892, 32803, 1, 2, 0]);
	const matchesRaw = (n) => {
		const sub = n.getTag(DNG_TAGS.NewSubfileType) ? decodeUIntArray(n.getTag(DNG_TAGS.NewSubfileType), le)[0] : 0;
		if (sub !== 0) return false;
		const photo = n.getTag(DNG_TAGS.PhotometricInterpretation)
			? decodeUIntArray(n.getTag(DNG_TAGS.PhotometricInterpretation), le)[0]
			: -1;
		return validPhoto.has(photo) && n.imageChunks.length > 0;
	};

	let rawIFD = null;
	for (const top of topIFDs) {
		if (matchesRaw(top)) { rawIFD = top; break; }
		for (const chain of top.subIFDChains) {
			const found = chain.find(matchesRaw);
			if (found) { rawIFD = found; break; }
		}
		if (rawIFD) break;
	}
	if (!rawIFD) throw refusal('JXL_INPUT', 'No main raw IFD (NewSubfileType == 0) found in DNG.');

	return { isLittleEndian: le, topIFDs, rawIFD };
}

function hasAppleBrandPrefix(text) {
	const lower = text.trim().toLowerCase();
	return lower === 'apple' || lower.startsWith('apple ') || lower.startsWith('apple\t') || lower.startsWith('apple,') || lower.startsWith('apple.');
}

function decodeASCIITag(rec) {
	if (!rec || (rec.type !== 2 && rec.type !== 1 && rec.type !== 7) || !rec.valueBytes || rec.valueBytes.byteLength === 0) {
		return null;
	}
	let nul = rec.valueBytes.indexOf(0);
	if (nul < 0) nul = rec.valueBytes.byteLength;
	const str = new TextDecoder('utf-8', { fatal: false }).decode(rec.valueBytes.subarray(0, nul)).trim();
	return str.length > 0 ? str : null;
}

export function isAppleProRAWDNG(dngBytes) {
	try {
		const parsed = parseDNG(dngBytes);
		const meta = getRawMeta(parsed.rawIFD, parsed.isLittleEndian);
		if (![1, 7, 8, 32946, 52546].includes(meta.compression)) return false;
		if (meta.photometric !== 34892 || meta.samplesPerPixel !== 3) return false;
		if (meta.sampleFormat === 3) {
			if (meta.bitsPerSample !== 16) return false;
		} else if (meta.sampleFormat === 1) {
			if (![8, 10, 12, 16].includes(meta.bitsPerSample)) return false;
		} else {
			return false;
		}

		const ifd0 = parsed.topIFDs[0];
		const rawIFD = parsed.rawIFD;
		const exif = ifd0.exifIFD || rawIFD.exifIFD;

		const makeVal = decodeASCIITag(ifd0.getTag(DNG_TAGS.Make)) ?? decodeASCIITag(rawIFD.getTag(DNG_TAGS.Make));
		if (makeVal && !hasAppleBrandPrefix(makeVal)) return false;

		const uniqueModelVal = decodeASCIITag(ifd0.getTag(DNG_TAGS.UniqueCameraModel)) ?? decodeASCIITag(rawIFD.getTag(DNG_TAGS.UniqueCameraModel));
		if (uniqueModelVal) {
			const lower = uniqueModelVal.toLowerCase();
			if (!hasAppleBrandPrefix(lower) && !lower.startsWith('iphone') && !lower.startsWith('ipad')) return false;
		}

		const hasAppleMake = Boolean(makeVal && hasAppleBrandPrefix(makeVal));
		const hasAppleUniqueModel = Boolean(uniqueModelVal && (
			hasAppleBrandPrefix(uniqueModelVal) ||
			uniqueModelVal.toLowerCase().startsWith('iphone') ||
			uniqueModelVal.toLowerCase().startsWith('ipad')
		));
		const profileVal = decodeASCIITag(ifd0.getTag(DNG_TAGS.ProfileName)) ?? decodeASCIITag(rawIFD.getTag(DNG_TAGS.ProfileName));
		const hasAppleProfile = Boolean(profileVal && profileVal.toLowerCase().includes('apple proraw'));
		const makerBytes = exif?.getTag(DNG_TAGS.MakerNote)?.valueBytes
			|| ifd0.getTag(DNG_TAGS.MakerNote)?.valueBytes
			|| rawIFD.getTag(DNG_TAGS.MakerNote)?.valueBytes;
		const appleHeader = [0x41, 0x70, 0x70, 0x6c, 0x65, 0x20, 0x69, 0x4f, 0x53];
		const hasAppleMakerNote = Boolean(
			makerBytes &&
			makerBytes.byteLength >= appleHeader.length &&
			appleHeader.every((b, idx) => makerBytes[idx] === b),
		);

		return hasAppleMake || hasAppleUniqueModel || hasAppleProfile || hasAppleMakerNote;
	} catch {
		return false;
	}
}

export function canConvertAsProRAWDNG(dngBytes, switchEnabled = true) {
	if (!switchEnabled) return false;
	return isAppleProRAWDNG(dngBytes);
}

function bytesEqual(a, b) {
	if (!a && !b) return true;
	if (!a || !b || a.byteLength !== b.byteLength) return false;
	for (let i = 0; i < a.byteLength; i++) {
		if (a[i] !== b[i]) return false;
	}
	return true;
}

export function verifyLosslessArchiveMetadata(
	originalBytes,
	archivedBytes,
	{ expectedNewRawImageDigest = null, expectedRawImageDigest = null } = {},
) {
	const original = parseDNG(originalBytes);
	const converted = parseDNG(archivedBytes);
	if (converted.isLittleEndian !== original.isLittleEndian) {
		throw refusal('JXL_VERIFICATION', 'Archived DNG byte order differs from source DNG.');
	}
	const le = converted.isLittleEndian;
	const origMeta = getRawMeta(original.rawIFD, original.isLittleEndian);
	const convMeta = getRawMeta(converted.rawIFD, le);
	const expectedSpatialUnits = origMeta.tilesAcross * origMeta.tilesDown;

	if (
		convMeta.compression !== 52546 ||
		convMeta.width !== origMeta.width ||
		convMeta.height !== origMeta.height ||
		convMeta.samplesPerPixel !== origMeta.samplesPerPixel ||
		convMeta.bitsPerSample !== origMeta.bitsPerSample ||
		convMeta.sampleFormat !== origMeta.sampleFormat ||
		convMeta.photometric !== origMeta.photometric ||
		convMeta.isTiled !== origMeta.isTiled ||
		convMeta.tileWidth !== origMeta.tileWidth ||
		convMeta.tileHeight !== origMeta.tileHeight ||
		converted.rawIFD.path !== original.rawIFD.path ||
		converted.rawIFD.imageChunks.length !== expectedSpatialUnits
	) {
		throw refusal('JXL_VERIFICATION', 'Archived DNG raw geometry or layout differs from source DNG.');
	}

	const origIFD0 = original.topIFDs[0];
	const convIFD0 = converted.topIFDs[0];
	const origVer = origIFD0.getTag(DNG_TAGS.DNGVersion)?.valueBytes?.subarray(0, 4) || Uint8Array.of(1, 4, 0, 0);
	const origBack = origIFD0.getTag(DNG_TAGS.DNGBackwardVersion)?.valueBytes?.subarray(0, 4) || Uint8Array.of(1, 4, 0, 0);
	const expectedVer = Uint8Array.from(maxVersion(Array.from(origVer), [1, 7, 0, 0]));
	const expectedBack = Uint8Array.from(maxVersion(Array.from(origBack), [1, 7, 0, 0]));
	const verTag = convIFD0.getTag(DNG_TAGS.DNGVersion);
	const backTag = convIFD0.getTag(DNG_TAGS.DNGBackwardVersion);
	if (
		!verTag || verTag.type !== 1 || verTag.count !== 4 || !bytesEqual(verTag.valueBytes, expectedVer) ||
		!backTag || backTag.type !== 1 || backTag.count !== 4 || !bytesEqual(backTag.valueBytes, expectedBack)
	) {
		throw refusal('JXL_VERIFICATION', 'Archived DNG version tags do not match DNG 1.7 requirements.');
	}

	const origRaw = original.rawIFD;
	const convRaw = converted.rawIFD;
	if (convRaw.getTag(DNG_TAGS.Predictor)) {
		throw refusal('JXL_VERIFICATION', 'Archived DNG raw IFD retained Predictor tag.');
	}
	if (origRaw.getTag(DNG_TAGS.PlanarConfiguration) || origMeta.planarConfiguration === 2) {
		const pTag = convRaw.getTag(DNG_TAGS.PlanarConfiguration);
		if (!pTag || decodeUIntArray(pTag, le)[0] !== 1) {
			throw refusal('JXL_VERIFICATION', 'Archived DNG raw IFD PlanarConfiguration is invalid.');
		}
	} else if (convRaw.getTag(DNG_TAGS.PlanarConfiguration)) {
		throw refusal('JXL_VERIFICATION', 'Archived DNG raw IFD added unexpected PlanarConfiguration tag.');
	}

	const distTag = convRaw.getTag(DNG_TAGS.JXLDistance);
	if (!distTag || distTag.type !== 11 || distTag.valueBytes.byteLength < 4) {
		throw refusal('JXL_VERIFICATION', 'Archived DNG raw IFD is missing JXLDistance tag.');
	}
	const dist = new DataView(distTag.valueBytes.buffer, distTag.valueBytes.byteOffset, distTag.valueBytes.byteLength).getFloat32(0, le);
	if (!Number.isFinite(dist) || dist !== 0) {
		throw refusal('JXL_VERIFICATION', `Lossless DNG archive has non-zero JXLDistance (${dist}).`);
	}
	const effTag = convRaw.getTag(DNG_TAGS.JXLEffort);
	const effVal = effTag ? decodeUIntArray(effTag, le)[0] : 0;
	if (!effTag || effVal < 1 || effVal > 9) {
		throw refusal('JXL_VERIFICATION', 'Archived DNG raw IFD is missing a valid JXLEffort tag.');
	}

	if (convRaw.chunkKind === 'tiles') {
		if (
			convRaw.getTag(DNG_TAGS.TileOffsets)?.count !== expectedSpatialUnits ||
			convRaw.getTag(DNG_TAGS.TileByteCounts)?.count !== expectedSpatialUnits ||
			convRaw.getTag(DNG_TAGS.StripOffsets) ||
			convRaw.getTag(DNG_TAGS.StripByteCounts)
		) {
			throw refusal('JXL_VERIFICATION', 'Archived DNG raw tile offset/count tags do not match tile grid.');
		}
	} else if (
		convRaw.getTag(DNG_TAGS.StripOffsets)?.count !== expectedSpatialUnits ||
		convRaw.getTag(DNG_TAGS.StripByteCounts)?.count !== expectedSpatialUnits ||
		convRaw.getTag(DNG_TAGS.TileOffsets) ||
		convRaw.getTag(DNG_TAGS.TileByteCounts)
	) {
		throw refusal('JXL_VERIFICATION', 'Archived DNG raw strip offset/count tags do not match strip count.');
	}

	const pointerCodes = new Set([
		DNG_TAGS.SubIFDs,
		DNG_TAGS.ExifOffset,
		DNG_TAGS.GPSInfo,
		DNG_TAGS.InteroperabilityOffset,
		DNG_TAGS.StripOffsets,
		DNG_TAGS.TileOffsets,
		DNG_TAGS.JPEGInterchangeFormat,
	]);
	const nonRawLengthCodes = new Set([
		DNG_TAGS.StripByteCounts,
		DNG_TAGS.TileByteCounts,
		DNG_TAGS.JPEGInterchangeFormatLength,
	]);
	const rawSpecialCodes = new Set([
		DNG_TAGS.Compression,
		DNG_TAGS.Predictor,
		DNG_TAGS.PlanarConfiguration,
		DNG_TAGS.JXLDistance,
		DNG_TAGS.JXLEffort,
		DNG_TAGS.JXLDecodeSpeed,
		DNG_TAGS.TileOffsets,
		DNG_TAGS.TileByteCounts,
		DNG_TAGS.StripOffsets,
		DNG_TAGS.StripByteCounts,
	]);

	const verifyDigestTag = (code, oNode, cNode, expected) => {
		const oTag = oNode.getTag(code);
		const cTag = cNode.getTag(code);
		if (Boolean(oTag) !== Boolean(cTag)) {
			throw refusal('JXL_VERIFICATION', `Archived DNG raw digest tag ${code} presence changed in ${cNode.path}.`);
		}
		if (oTag && cTag) {
			if (cTag.type !== 1 || cTag.count !== 16 || cTag.valueBytes.byteLength !== 16) {
				throw refusal('JXL_VERIFICATION', `Archived DNG raw digest tag ${code} is malformed in ${cNode.path}.`);
			}
			const target = expected || oTag.valueBytes;
			if (!bytesEqual(cTag.valueBytes, target)) {
				throw refusal('JXL_VERIFICATION', `Archived DNG raw digest tag ${code} differs from source in ${cNode.path}.`);
			}
		}
	};

	const compareNode = (oNode, cNode) => {
		if (cNode.path !== oNode.path) {
			throw refusal('JXL_VERIFICATION', `Archived DNG IFD path '${cNode.path}' != '${oNode.path}'.`);
		}
		for (let i = 1; i < cNode.tags.length; i++) {
			if (!(cNode.tags[i - 1].code < cNode.tags[i].code)) {
				throw refusal('JXL_VERIFICATION', `Archived DNG tags in ${cNode.path} are not sorted strictly ascending.`);
			}
		}
		if (cNode.chunkKind !== oNode.chunkKind || !bytesEqual(cNode.jpegInterchangeChunk, oNode.jpegInterchangeChunk)) {
			throw refusal('JXL_VERIFICATION', `Archived DNG chunk storage differs in ${cNode.path}.`);
		}
		const isRawNode = oNode === origRaw;
		if (!isRawNode) {
			if (
				cNode.imageChunks.length !== oNode.imageChunks.length ||
				cNode.imageChunks.some((chunk, idx) => !bytesEqual(chunk, oNode.imageChunks[idx]))
			) {
				throw refusal('JXL_VERIFICATION', `Archived DNG preview or auxiliary mask chunk bytes changed in ${cNode.path}.`);
			}
		}
		const isRootIFD0 = oNode === origIFD0;
		if (isRootIFD0 || isRawNode) {
			verifyDigestTag(DNG_TAGS.NewRawImageDigest, oNode, cNode, expectedNewRawImageDigest);
			verifyDigestTag(DNG_TAGS.RawImageDigest, oNode, cNode, expectedRawImageDigest);
		}

		const allCodes = new Set([...oNode.tags.map((t) => t.code), ...cNode.tags.map((t) => t.code)]);
		for (const code of allCodes) {
			if (isRootIFD0 && (code === DNG_TAGS.DNGVersion || code === DNG_TAGS.DNGBackwardVersion)) continue;
			if (isRawNode && rawSpecialCodes.has(code)) continue;
			if ((isRootIFD0 || isRawNode) && (code === DNG_TAGS.NewRawImageDigest || code === DNG_TAGS.RawImageDigest)) continue;
			const oTag = oNode.getTag(code);
			const cTag = cNode.getTag(code);
			if (pointerCodes.has(code)) {
				if (!oTag || !cTag || oTag.count !== cTag.count) {
					throw refusal('JXL_VERIFICATION', `Archived DNG pointer tag ${code} changed in ${cNode.path}.`);
				}
				continue;
			}
			if (!isRawNode && nonRawLengthCodes.has(code)) {
				if (!oTag || !cTag) {
					throw refusal('JXL_VERIFICATION', `Archived DNG auxiliary byte-count tag ${code} changed in ${cNode.path}.`);
				}
				const oLens = decodeUIntArray(oTag, le);
				const cLens = decodeUIntArray(cTag, le);
				if (oLens.length !== cLens.length || oLens.some((v, idx) => v !== cLens[idx])) {
					throw refusal('JXL_VERIFICATION', `Archived DNG auxiliary byte-count tag ${code} changed in ${cNode.path}.`);
				}
				continue;
			}
			if (!oTag || !cTag || oTag.type !== cTag.type || oTag.count !== cTag.count || !bytesEqual(oTag.valueBytes, cTag.valueBytes)) {
				throw refusal('JXL_VERIFICATION', `Archived DNG metadata tag ${code} differs from source in ${cNode.path}.`);
			}
		}

		if (cNode.subIFDChains.length !== oNode.subIFDChains.length) {
			throw refusal('JXL_VERIFICATION', `Archived DNG SubIFD count changed in ${cNode.path}.`);
		}
		for (let i = 0; i < oNode.subIFDChains.length; i++) {
			if (cNode.subIFDChains[i].length !== oNode.subIFDChains[i].length) {
				throw refusal('JXL_VERIFICATION', `Archived DNG SubIFD chain length changed in ${cNode.path}.`);
			}
			for (let j = 0; j < oNode.subIFDChains[i].length; j++) {
				compareNode(oNode.subIFDChains[i][j], cNode.subIFDChains[i][j]);
			}
		}
		if (Boolean(cNode.exifIFD) !== Boolean(oNode.exifIFD)) {
			throw refusal('JXL_VERIFICATION', `Archived DNG Exif IFD presence changed in ${cNode.path}.`);
		}
		if (oNode.exifIFD && cNode.exifIFD) compareNode(oNode.exifIFD, cNode.exifIFD);
		if (Boolean(cNode.interopIFD) !== Boolean(oNode.interopIFD)) {
			throw refusal('JXL_VERIFICATION', `Archived DNG Interoperability IFD presence changed in ${cNode.path}.`);
		}
		if (oNode.interopIFD && cNode.interopIFD) compareNode(oNode.interopIFD, cNode.interopIFD);
		if (Boolean(cNode.gpsIFD) !== Boolean(oNode.gpsIFD)) {
			throw refusal('JXL_VERIFICATION', `Archived DNG GPS IFD presence changed in ${cNode.path}.`);
		}
		if (oNode.gpsIFD && cNode.gpsIFD) compareNode(oNode.gpsIFD, cNode.gpsIFD);
	};

	if (converted.topIFDs.length !== original.topIFDs.length) {
		throw refusal('JXL_VERIFICATION', 'Archived DNG top-level IFD count differs from source DNG.');
	}
	for (let i = 0; i < original.topIFDs.length; i++) {
		compareNode(original.topIFDs[i], converted.topIFDs[i]);
	}
	return true;
}

export function inspectDNG(dngBytes) {
	const parsed = parseDNG(dngBytes);
	const le = parsed.isLittleEndian;
	const ifd0 = parsed.topIFDs[0];
	const raw = parsed.rawIFD;
	const meta = getRawMeta(raw, le);

	const ifds = [];
	const walk = (n) => {
		ifds.push({
			path: n.path,
			newSubfileType: n.getTag(DNG_TAGS.NewSubfileType) ? decodeUIntArray(n.getTag(DNG_TAGS.NewSubfileType), le)[0] : null,
			width: n.getTag(DNG_TAGS.ImageWidth) ? decodeUIntArray(n.getTag(DNG_TAGS.ImageWidth), le)[0] : null,
			height: n.getTag(DNG_TAGS.ImageLength) ? decodeUIntArray(n.getTag(DNG_TAGS.ImageLength), le)[0] : null,
			compression: n.getTag(DNG_TAGS.Compression) ? decodeUIntArray(n.getTag(DNG_TAGS.Compression), le)[0] : null,
			photometricInterpretation: n.getTag(DNG_TAGS.PhotometricInterpretation)
				? decodeUIntArray(n.getTag(DNG_TAGS.PhotometricInterpretation), le)[0]
				: null,
			samplesPerPixel: n.getTag(DNG_TAGS.SamplesPerPixel) ? decodeUIntArray(n.getTag(DNG_TAGS.SamplesPerPixel), le)[0] : null,
			bitsPerSample: n.getTag(DNG_TAGS.BitsPerSample) ? decodeUIntArray(n.getTag(DNG_TAGS.BitsPerSample), le) : [],
			tags: n.tags.map((t) => ({ ...t, name: TAG_NAMES[t.code] || `Tag${t.code}` })),
		});
		for (const ch of n.subIFDChains) for (const sub of ch) walk(sub);
		if (n.exifIFD) {
			walk(n.exifIFD);
			if (n.exifIFD.interopIFD) walk(n.exifIFD.interopIFD);
		}
		if (n.gpsIFD) walk(n.gpsIFD);
	};
	for (const top of parsed.topIFDs) walk(top);

	const distTag = raw.getTag(DNG_TAGS.JXLDistance) || ifd0.getTag(DNG_TAGS.JXLDistance);
	const effTag = raw.getTag(DNG_TAGS.JXLEffort) || ifd0.getTag(DNG_TAGS.JXLEffort);
	const jxlDistance = distTag
		? new DataView(distTag.valueBytes.buffer, distTag.valueBytes.byteOffset, distTag.valueBytes.byteLength).getFloat32(0, le)
		: null;
	const jxlEffort = effTag ? decodeUIntArray(effTag, le)[0] : null;

	return {
		isLittleEndian: le,
		dngVersion: Array.from(ifd0.getTag(DNG_TAGS.DNGVersion).valueBytes.subarray(0, 4)),
		dngBackwardVersion: ifd0.getTag(DNG_TAGS.DNGBackwardVersion)
			? Array.from(ifd0.getTag(DNG_TAGS.DNGBackwardVersion).valueBytes.subarray(0, 4))
			: [1, 4, 0, 0],
		rawIFDPath: raw.path,
		width: meta.width,
		height: meta.height,
		samplesPerPixel: meta.samplesPerPixel,
		bitsPerSample: meta.bitsPerSample,
		sampleFormat: meta.sampleFormat,
		compression: meta.compression,
		photometricInterpretation: meta.photometric,
		isTiled: meta.isTiled,
		tileWidth: meta.tileWidth,
		tileHeight: meta.tileHeight,
		tileCount: raw.imageChunks.length,
		jxlDistance,
		jxlEffort,
		hasExif: Boolean(ifd0.exifIFD),
		hasGPS: Boolean(ifd0.gpsIFD),
		hasMakerNote: Boolean(ifd0.exifIFD?.getTag(DNG_TAGS.MakerNote)),
		hasXMP: Boolean(ifd0.getTag(DNG_TAGS.XMP) || raw.getTag(DNG_TAGS.XMP)),
		hasProfileGainTableMap: Boolean(raw.getTag(DNG_TAGS.ProfileGainTableMap) || ifd0.getTag(DNG_TAGS.ProfileGainTableMap)),
		opcodeList1Bytes: raw.getTag(DNG_TAGS.OpcodeList1)?.valueBytes.byteLength ?? 0,
		opcodeList2Bytes: raw.getTag(DNG_TAGS.OpcodeList2)?.valueBytes.byteLength ?? 0,
		opcodeList3Bytes: raw.getTag(DNG_TAGS.OpcodeList3)?.valueBytes.byteLength ?? 0,
		ifds,
	};
}

function getRawMeta(node, le) {
	const wTag = node.getTag(DNG_TAGS.ImageWidth);
	const hTag = node.getTag(DNG_TAGS.ImageLength);
	if (!wTag || !hTag) throw refusal('JXL_DIMENSIONS', 'Raw IFD is missing ImageWidth or ImageLength.');
	const width = decodeUIntArray(wTag, le)[0];
	const height = decodeUIntArray(hTag, le)[0];
	if (!(width > 0 && height > 0) || width * height > 268435456) {
		throw refusal('JXL_DIMENSIONS', `Invalid raw image dimensions (${width}x${height}).`);
	}
	const samplesPerPixel = node.getTag(DNG_TAGS.SamplesPerPixel)
		? decodeUIntArray(node.getTag(DNG_TAGS.SamplesPerPixel), le)[0]
		: 1;
	if (samplesPerPixel !== 1 && samplesPerPixel !== 3) {
		throw refusal('JXL_UNSUPPORTED', `Unsupported SamplesPerPixel ${samplesPerPixel}.`);
	}
	const bpsArr = node.getTag(DNG_TAGS.BitsPerSample) ? decodeUIntArray(node.getTag(DNG_TAGS.BitsPerSample), le) : [16];
	const bitsPerSample = bpsArr[0];
	if (!bpsArr.every((b) => b === bitsPerSample)) {
		throw refusal('JXL_UNSUPPORTED', 'Heterogeneous BitsPerSample is not supported.');
	}
	const sampleFormat = node.getTag(DNG_TAGS.SampleFormat)
		? decodeUIntArray(node.getTag(DNG_TAGS.SampleFormat), le)[0]
		: 1;
	if (sampleFormat === 3) {
		if (bitsPerSample !== 16) throw refusal('JXL_UNSUPPORTED', `Float DNG requires 16-bit samples (got ${bitsPerSample}).`);
	} else if (sampleFormat === 1) {
		if (![8, 10, 12, 16].includes(bitsPerSample)) {
			throw refusal('JXL_UNSUPPORTED', `Integer DNG requires 8, 10, 12, or 16 BitsPerSample (got ${bitsPerSample}).`);
		}
	} else {
		throw refusal('JXL_UNSUPPORTED', `Unsupported SampleFormat ${sampleFormat}.`);
	}
	const compression = node.getTag(DNG_TAGS.Compression)
		? decodeUIntArray(node.getTag(DNG_TAGS.Compression), le)[0]
		: 1;
	const photometric = decodeUIntArray(node.getTag(DNG_TAGS.PhotometricInterpretation), le)[0];
	const planarConfiguration = node.getTag(DNG_TAGS.PlanarConfiguration)
		? decodeUIntArray(node.getTag(DNG_TAGS.PlanarConfiguration), le)[0]
		: 1;
	if (planarConfiguration !== 1 && planarConfiguration !== 2) {
		throw refusal('JXL_UNSUPPORTED', `Unsupported PlanarConfiguration ${planarConfiguration}.`);
	}
	const predictor = node.getTag(DNG_TAGS.Predictor)
		? decodeUIntArray(node.getTag(DNG_TAGS.Predictor), le)[0]
		: 1;
	const fillOrder = node.getTag(DNG_TAGS.FillOrder)
		? decodeUIntArray(node.getTag(DNG_TAGS.FillOrder), le)[0]
		: 1;

	if (node.chunkKind === 'tiles') {
		const twTag = node.getTag(DNG_TAGS.TileWidth);
		const thTag = node.getTag(DNG_TAGS.TileLength);
		if (!twTag || !thTag) throw refusal('JXL_INPUT', 'Tiled DNG IFD is missing TileWidth or TileLength.');
		const tileWidth = decodeUIntArray(twTag, le)[0];
		const tileHeight = decodeUIntArray(thTag, le)[0];
		if (!(tileWidth > 0 && tileHeight > 0) || tileWidth * tileHeight > 268435456) {
			throw refusal('JXL_DIMENSIONS', `Invalid tile dimensions (${tileWidth}x${tileHeight}).`);
		}
		const tilesAcross = Math.ceil(width / tileWidth);
		const tilesDown = Math.ceil(height / tileHeight);
		const expectedChunks = tilesAcross * tilesDown * (planarConfiguration === 2 ? samplesPerPixel : 1);
		if (node.imageChunks.length !== expectedChunks) {
			throw refusal('JXL_INPUT', `Tile count (${node.imageChunks.length}) != expected (${expectedChunks}).`);
		}
		return {
			width, height, samplesPerPixel, bitsPerSample, sampleFormat, compression,
			photometric, planarConfiguration, predictor, fillOrder,
			isTiled: true, tileWidth, tileHeight, tilesAcross, tilesDown, rowsPerStrip: tileHeight,
		};
	}
	const rawRPS = node.getTag(DNG_TAGS.RowsPerStrip)
		? decodeUIntArray(node.getTag(DNG_TAGS.RowsPerStrip), le)[0]
		: height;
	const rowsPerStrip = rawRPS === 0 || rawRPS > height ? height : rawRPS;
	const stripsDown = Math.ceil(height / rowsPerStrip);
	const expectedChunks = stripsDown * (planarConfiguration === 2 ? samplesPerPixel : 1);
	if (node.imageChunks.length !== expectedChunks) {
		throw refusal('JXL_INPUT', `Strip count (${node.imageChunks.length}) != expected (${expectedChunks}).`);
	}
	return {
		width, height, samplesPerPixel, bitsPerSample, sampleFormat, compression,
		photometric, planarConfiguration, predictor, fillOrder,
		isTiled: false, tileWidth: width, tileHeight: rowsPerStrip, tilesAcross: 1, tilesDown: stripsDown, rowsPerStrip,
	};
}

function unpackUncompressed(chunk, totalSamples, bitsPerSample, isLittleEndian) {
	if (bitsPerSample === 8) {
		if (chunk.length < totalSamples) throw refusal('JXL_INPUT', 'Truncated 8-bit uncompressed DNG tile.');
		return chunk.slice(0, totalSamples);
	}
	if (bitsPerSample === 16) {
		if (chunk.length < totalSamples * 2) throw refusal('JXL_INPUT', 'Truncated 16-bit uncompressed DNG tile.');
		if (isLittleEndian) return chunk.slice(0, totalSamples * 2);
		const out = new Uint8Array(totalSamples * 2);
		for (let i = 0; i < totalSamples; i++) {
			out[i * 2] = chunk[i * 2 + 1];
			out[i * 2 + 1] = chunk[i * 2];
		}
		return out;
	}
	const neededBytes = Math.ceil((totalSamples * bitsPerSample) / 8);
	if (chunk.length < neededBytes) throw refusal('JXL_INPUT', `Truncated ${bitsPerSample}-bit packed uncompressed DNG tile.`);
	const out = new Uint8Array(totalSamples * 2);
	const mask = (1 << bitsPerSample) - 1;
	let bitBuf = 0;
	let bitsIn = 0;
	let byteIdx = 0;
	for (let i = 0; i < totalSamples; i++) {
		while (bitsIn < bitsPerSample) {
			bitBuf = (bitBuf << 8) | (byteIdx < chunk.length ? chunk[byteIdx++] : 0);
			bitsIn += 8;
		}
		bitsIn -= bitsPerSample;
		const val = (bitBuf >>> bitsIn) & mask;
		bitBuf = bitsIn === 0 ? 0 : (bitBuf & ((1 << bitsIn) - 1));
		out[i * 2] = val & 0xff;
		out[i * 2 + 1] = (val >>> 8) & 0xff;
	}
	return out;
}

function inflateChunk(chunk) {
	try {
		return new Uint8Array(inflateSync(chunk));
	} catch {
		return new Uint8Array(inflateRawSync(chunk));
	}
}

function unpackDeflate(inflated, uW, uH, ch, bps, predictor, le) {
	const total = uW * uH * ch;
	const raw = unpackUncompressed(inflated, total, bps, le);
	if (predictor === 1) return raw;
	if (predictor === 2 || predictor === 34892 || predictor === 34893) {
		const xFactor = predictor === 34892 ? 2 : (predictor === 34893 ? 4 : 1);
		const step = ch * xFactor;
		if (bps === 8) {
			const rowBytes = uW * ch;
			for (let y = 0; y < uH; y++) {
				const base = y * rowBytes;
				for (let i = step; i < rowBytes; i++) raw[base + i] = (raw[base + i] + raw[base + i - step]) & 0xff;
			}
		} else {
			const modMask = (1 << bps) - 1;
			const u16 = new Uint16Array(raw.buffer, raw.byteOffset, total);
			const rowSamples = uW * ch;
			for (let y = 0; y < uH; y++) {
				const base = y * rowSamples;
				for (let i = step; i < rowSamples; i++) u16[base + i] = (u16[base + i] + u16[base + i - step]) & modMask;
			}
		}
		return raw;
	}
	if ((predictor === 3 || predictor === 34894 || predictor === 34895) && bps === 16) {
		if (inflated.length < total * 2) throw refusal('JXL_DECODE', 'Truncated FP-predicted Deflate stream in DNG.');
		const xFactor = predictor === 34894 ? 2 : (predictor === 34895 ? 4 : 1);
		const byteStep = ch * xFactor;
		const src = inflated.slice(0, total * 2);
		const rowSamples = uW * ch;
		const rowBytes = rowSamples * 2;
		const out = new Uint8Array(total * 2);
		for (let y = 0; y < uH; y++) {
			const rOff = y * rowBytes;
			for (let i = byteStep; i < rowBytes; i++) src[rOff + i] = (src[rOff + i] + src[rOff + i - byteStep]) & 0xff;
			for (let k = 0; k < rowSamples; k++) {
				out[(y * rowSamples + k) * 2] = src[rOff + rowSamples + k];
				out[(y * rowSamples + k) * 2 + 1] = src[rOff + k];
			}
		}
		return out;
	}
	throw refusal('JXL_UNSUPPORTED', `Unsupported Deflate predictor ${predictor}.`);
}

async function unpackRawUnits(rawIFD, meta, le, decodeJXLTile) {
	const units = [];
	const count = meta.tilesAcross * meta.tilesDown;
	for (let idx = 0; idx < count; idx++) {
		const uW = meta.isTiled ? meta.tileWidth : meta.width;
		const uH = meta.isTiled ? meta.tileHeight : Math.min(meta.rowsPerStrip, meta.height - idx * meta.rowsPerStrip);
		const chunk = rawIFD.imageChunks[idx];
		const total = uW * uH * meta.samplesPerPixel;
		let samples;
		if (meta.compression === 1) {
			samples = unpackUncompressed(chunk, total, meta.bitsPerSample, le);
		} else if (meta.compression === 7) {
			samples = decodeLosslessJPEG(chunk, total).sampleBytes;
		} else if (meta.compression === 8 || meta.compression === 32946) {
			samples = unpackDeflate(inflateChunk(chunk), uW, uH, meta.samplesPerPixel, meta.bitsPerSample, meta.predictor, le);
		} else if (meta.compression === 52546) {
			samples = await decodeJXLTile(chunk, {
				expectedWidth: uW,
				expectedHeight: uH,
				expectedChannels: meta.samplesPerPixel,
				bitDepth: meta.bitsPerSample,
				sampleFormat: meta.sampleFormat === 3 ? 'float16' : 'uint',
			});
		} else {
			throw refusal('JXL_UNSUPPORTED', `Unsupported raw DNG Compression ${meta.compression}.`);
		}
		const expectedBytes = total * (meta.bitsPerSample <= 8 ? 1 : 2);
		if (!samples || samples.byteLength !== expectedBytes) {
			throw refusal('JXL_INPUT', `DNG raw data is ${samples?.byteLength ?? 0} bytes where its tags promise ${expectedBytes}.`);
		}
		units.push({ width: uW, height: uH, samples });
	}
	return units;
}

function assembleActivePixels(units, meta) {
	const bpsBytes = meta.bitsPerSample <= 8 ? 1 : 2;
	const pxStride = meta.samplesPerPixel * bpsBytes;
	const dstRow = meta.width * pxStride;
	const out = new Uint8Array(dstRow * meta.height);
	if (meta.isTiled) {
		for (let ty = 0; ty < meta.tilesDown; ty++) {
			for (let tx = 0; tx < meta.tilesAcross; tx++) {
				const u = units[ty * meta.tilesAcross + tx];
				const x0 = tx * meta.tileWidth;
				const y0 = ty * meta.tileHeight;
				const cW = Math.min(meta.tileWidth, meta.width - x0);
				const cH = Math.min(meta.tileHeight, meta.height - y0);
				const srcRow = u.width * pxStride;
				for (let r = 0; r < cH; r++) {
					out.set(u.samples.subarray(r * srcRow, r * srcRow + cW * pxStride), (y0 + r) * dstRow + x0 * pxStride);
				}
			}
		}
	} else {
		let y0 = 0;
		for (const u of units) {
			const cH = Math.min(u.height, meta.height - y0);
			out.set(u.samples.subarray(0, cH * dstRow), y0 * dstRow);
			y0 += cH;
		}
	}
	return out;
}

function maxVersion(a, b) {
	for (let i = 0; i < 4; i++) {
		if (a[i] !== b[i]) return a[i] > b[i] ? a : b;
	}
	return a;
}

export function serializeDNG(parsed) {
	const le = parsed.isLittleEndian;
	const allNodes = [];

	const prepare = (node) => {
		allNodes.push(node);
		if (node.subIFDChains.length > 0) {
			const t = node.getTag(DNG_TAGS.SubIFDs)?.type === 13 ? 13 : 4;
			node.setTag(makeLongTag(DNG_TAGS.SubIFDs, new Array(node.subIFDChains.length).fill(0), le, t));
		}
		if (node.exifIFD) node.setTag(makeLongTag(DNG_TAGS.ExifOffset, [0], le));
		if (node.gpsIFD) node.setTag(makeLongTag(DNG_TAGS.GPSInfo, [0], le));
		if (node.interopIFD) node.setTag(makeLongTag(DNG_TAGS.InteroperabilityOffset, [0], le));

		if (node.chunkKind === 'tiles') {
			node.setTag(makeLongTag(DNG_TAGS.TileOffsets, new Array(node.imageChunks.length).fill(0), le));
			node.setTag(makeLongTag(DNG_TAGS.TileByteCounts, node.imageChunks.map((c) => c.byteLength), le));
		} else if (node.chunkKind === 'strips') {
			node.setTag(makeLongTag(DNG_TAGS.StripOffsets, new Array(node.imageChunks.length).fill(0), le));
			node.setTag(makeLongTag(DNG_TAGS.StripByteCounts, node.imageChunks.map((c) => c.byteLength), le));
		}
		if (node.jpegInterchangeChunk) {
			node.setTag(makeLongTag(DNG_TAGS.JPEGInterchangeFormat, [0], le));
			node.setTag(makeLongTag(DNG_TAGS.JPEGInterchangeFormatLength, [node.jpegInterchangeChunk.byteLength], le));
		}
		node.tags.sort((a, b) => a.code - b.code);
		for (const ch of node.subIFDChains) for (const sub of ch) prepare(sub);
		if (node.exifIFD) {
			prepare(node.exifIFD);
			if (node.exifIFD.interopIFD) prepare(node.exifIFD.interopIFD);
		}
		if (node.gpsIFD) prepare(node.gpsIFD);
	};
	for (const top of parsed.topIFDs) prepare(top);

	const nextSibling = new Map();
	for (let i = 0; i + 1 < parsed.topIFDs.length; i++) nextSibling.set(parsed.topIFDs[i], parsed.topIFDs[i + 1]);
	for (const n of allNodes) {
		for (const ch of n.subIFDChains) {
			for (let i = 0; i + 1 < ch.length; i++) nextSibling.set(ch[i], ch[i + 1]);
		}
	}

	let cursor = 8;
	const ifdOffsets = new Map();
	for (const n of allNodes) {
		if (cursor & 1) cursor++;
		ifdOffsets.set(n, cursor);
		let ext = 0;
		for (const t of n.tags) if (t.valueBytes.byteLength > 4) ext += (t.valueBytes.byteLength + 1) & ~1;
		cursor += 2 + n.tags.length * 12 + 4 + ext;
	}

	const chunkOffsets = new Map();
	const jpegOffsets = new Map();
	for (const n of allNodes) {
		if (n.imageChunks.length > 0) {
			const offs = [];
			for (const c of n.imageChunks) {
				if (cursor & 1) cursor++;
				offs.push(cursor);
				cursor += c.byteLength;
			}
			chunkOffsets.set(n, offs);
		}
		if (n.jpegInterchangeChunk) {
			if (cursor & 1) cursor++;
			jpegOffsets.set(n, cursor);
			cursor += n.jpegInterchangeChunk.byteLength;
		}
	}

	for (const n of allNodes) {
		if (n.subIFDChains.length > 0) {
			const t = n.getTag(DNG_TAGS.SubIFDs)?.type === 13 ? 13 : 4;
			n.setTag(makeLongTag(DNG_TAGS.SubIFDs, n.subIFDChains.map((ch) => ifdOffsets.get(ch[0])), le, t));
		}
		if (n.exifIFD) n.setTag(makeLongTag(DNG_TAGS.ExifOffset, [ifdOffsets.get(n.exifIFD)], le));
		if (n.gpsIFD) n.setTag(makeLongTag(DNG_TAGS.GPSInfo, [ifdOffsets.get(n.gpsIFD)], le));
		if (n.interopIFD) n.setTag(makeLongTag(DNG_TAGS.InteroperabilityOffset, [ifdOffsets.get(n.interopIFD)], le));
		if (chunkOffsets.has(n)) {
			const code = n.chunkKind === 'tiles' ? DNG_TAGS.TileOffsets : DNG_TAGS.StripOffsets;
			n.setTag(makeLongTag(code, chunkOffsets.get(n), le));
		}
		if (jpegOffsets.has(n)) {
			n.setTag(makeLongTag(DNG_TAGS.JPEGInterchangeFormat, [jpegOffsets.get(n)], le));
		}
	}

	const out = new Uint8Array(cursor);
	const dv = new DataView(out.buffer);
	out[0] = le ? 0x49 : 0x4d;
	out[1] = le ? 0x49 : 0x4d;
	dv.setUint16(2, 42, le);
	dv.setUint32(4, ifdOffsets.get(parsed.topIFDs[0]), le);

	let pos = 8;
	for (const n of allNodes) {
		if (pos & 1) pos++;
		dv.setUint16(pos, n.tags.length, le);
		let extPos = pos + 2 + n.tags.length * 12 + 4;
		pos += 2;
		for (const t of n.tags) {
			dv.setUint16(pos, t.code, le);
			dv.setUint16(pos + 2, t.type, le);
			dv.setUint32(pos + 4, t.count, le);
			if (t.valueBytes.byteLength <= 4) {
				out.set(t.valueBytes, pos + 8);
			} else {
				dv.setUint32(pos + 8, extPos, le);
				out.set(t.valueBytes, extPos);
				extPos += (t.valueBytes.byteLength + 1) & ~1;
			}
			pos += 12;
		}
		const nxt = nextSibling.has(n) ? ifdOffsets.get(nextSibling.get(n)) : 0;
		dv.setUint32(pos, nxt, le);
		pos = extPos;
	}

	for (const n of allNodes) {
		for (const c of n.imageChunks) {
			if (pos & 1) pos++;
			out.set(c, pos);
			pos += c.byteLength;
		}
		if (n.jpegInterchangeChunk) {
			if (pos & 1) pos++;
			out.set(n.jpegInterchangeChunk, pos);
			pos += n.jpegInterchangeChunk.byteLength;
		}
	}
	return out;
}

export async function convertProRAWDNGToJXL(dngBytes, options, workerBridge) {
	const parsed = parseDNG(dngBytes);
	const le = parsed.isLittleEndian;
	const rawIFD = parsed.rawIFD;
	const meta = getRawMeta(rawIFD, le);
	const sampleFormat = meta.sampleFormat === 3 ? 'float16' : 'uint';

	const units = await unpackRawUnits(rawIFD, meta, le, (chunk, opts) => workerBridge.decodeRawTile(chunk, opts));
	const jxlChunks = [];
	let resolvedDistance = 0;
	let kept = 'pixels';

	for (const unit of units) {
		const res = await workerBridge.encodeRawTile(unit.samples, {
			width: unit.width,
			height: unit.height,
			channels: meta.samplesPerPixel,
			bitDepth: meta.bitsPerSample,
			sampleFormat,
		}, options);
		jxlChunks.push(res.bytes);
		if ((res.meta.distance ?? 0) > resolvedDistance) resolvedDistance = res.meta.distance;
	}
	kept = resolvedDistance === 0 ? 'pixels' : 'lossy';

	const ifd0 = parsed.topIFDs[0];
	const curVer = Array.from(ifd0.getTag(DNG_TAGS.DNGVersion).valueBytes.subarray(0, 4));
	ifd0.setTag({ code: DNG_TAGS.DNGVersion, type: 1, count: 4, valueBytes: Uint8Array.from(maxVersion(curVer, [1, 7, 0, 0])) });

	const curBack = ifd0.getTag(DNG_TAGS.DNGBackwardVersion)
		? Array.from(ifd0.getTag(DNG_TAGS.DNGBackwardVersion).valueBytes.subarray(0, 4))
		: [1, 4, 0, 0];
	ifd0.setTag({ code: DNG_TAGS.DNGBackwardVersion, type: 1, count: 4, valueBytes: Uint8Array.from(maxVersion(curBack, [1, 7, 0, 0])) });

	rawIFD.setTag(makeShortTag(DNG_TAGS.Compression, [52546], le));
	if (rawIFD.getTag(DNG_TAGS.PlanarConfiguration)) {
		rawIFD.setTag(makeShortTag(DNG_TAGS.PlanarConfiguration, [1], le));
	}
	rawIFD.removeTag(DNG_TAGS.Predictor);
	rawIFD.setTag(makeFloatTag(DNG_TAGS.JXLDistance, resolvedDistance, le));
	rawIFD.setTag(makeLongTag(DNG_TAGS.JXLEffort, [Math.min(9, Math.max(1, options.effort ?? 7))], le));
	rawIFD.imageChunks = jxlChunks;

	const hasNewDigest = Boolean(ifd0.getTag(DNG_TAGS.NewRawImageDigest) || rawIFD.getTag(DNG_TAGS.NewRawImageDigest));
	const hasOldDigest = Boolean(ifd0.getTag(DNG_TAGS.RawImageDigest) || rawIFD.getTag(DNG_TAGS.RawImageDigest));
	if (hasNewDigest || hasOldDigest) {
		let finalUnits = units;
		if (resolvedDistance !== 0) {
			finalUnits = [];
			for (let i = 0; i < jxlChunks.length; i++) {
				const s = await workerBridge.decodeRawTile(jxlChunks[i], {
					expectedWidth: units[i].width,
					expectedHeight: units[i].height,
					expectedChannels: meta.samplesPerPixel,
					bitDepth: meta.bitsPerSample,
					sampleFormat,
				});
				finalUnits.push({ width: units[i].width, height: units[i].height, samples: s });
			}
		}
		const active = assembleActivePixels(finalUnits, meta);
		if (hasNewDigest) {
			const d = computeNewRawImageDigest(active, {
				width: meta.width, height: meta.height, planes: meta.samplesPerPixel,
				bitsPerSample: meta.bitsPerSample, sampleFormat: meta.sampleFormat,
			});
			const rec = { code: DNG_TAGS.NewRawImageDigest, type: 1, count: 16, valueBytes: d };
			if (ifd0.getTag(DNG_TAGS.NewRawImageDigest)) ifd0.setTag(rec);
			if (rawIFD.getTag(DNG_TAGS.NewRawImageDigest)) rawIFD.setTag(rec);
		}
		if (hasOldDigest) {
			const d = computeRawImageDigest(active, {
				width: meta.width, height: meta.height, planes: meta.samplesPerPixel,
				bitsPerSample: meta.bitsPerSample, sampleFormat: meta.sampleFormat,
			});
			const rec = { code: DNG_TAGS.RawImageDigest, type: 1, count: 16, valueBytes: d };
			if (ifd0.getTag(DNG_TAGS.RawImageDigest)) ifd0.setTag(rec);
			if (rawIFD.getTag(DNG_TAGS.RawImageDigest)) rawIFD.setTag(rec);
		}
	}

	const outputBytes = serializeDNG(parsed);
	return { bytes: outputBytes, kept, distance: resolvedDistance, inspection: inspectDNG(outputBytes) };
}

export async function decodeProRAWDNG(dngBytes, workerBridge) {
	const parsed = parseDNG(dngBytes);
	const meta = getRawMeta(parsed.rawIFD, parsed.isLittleEndian);
	const units = await unpackRawUnits(parsed.rawIFD, meta, parsed.isLittleEndian, (chunk, opts) =>
		workerBridge.decodeRawTile(chunk, opts),
	);
	const sampleBytes = assembleActivePixels(units, meta);
	return {
		sampleBytes,
		width: meta.width,
		height: meta.height,
		samplesPerPixel: meta.samplesPerPixel,
		bitsPerSample: meta.bitsPerSample,
		sampleFormat: meta.sampleFormat,
		computedNewRawImageDigest: computeNewRawImageDigest(sampleBytes, {
			width: meta.width, height: meta.height, planes: meta.samplesPerPixel,
			bitsPerSample: meta.bitsPerSample, sampleFormat: meta.sampleFormat,
		}),
		computedRawImageDigest: computeRawImageDigest(sampleBytes, {
			width: meta.width, height: meta.height, planes: meta.samplesPerPixel,
			bitsPerSample: meta.bitsPerSample, sampleFormat: meta.sampleFormat,
		}),
		inspection: inspectDNG(dngBytes),
	};
}


export function buildSyntheticProRAWDNG({
	rgb8,
	width,
	height,
	tileWidth = 512,
	tileHeight = 512,
	previewJPEG = null,
	predictor = 7,
}) {
	const linLut = new Float64Array(256);
	for (let v = 0; v < 256; v++) {
		const s = v / 255;
		linLut[v] = s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
	}
	const linTable4096 = new Array(4096);
	for (let i = 0; i < 4096; i++) {
		const u = i / 4095;
		const lin = u <= 0.04045 ? u / 12.92 : ((u + 0.055) / 1.055) ** 2.4;
		linTable4096[i] = Math.min(65535, Math.max(0, Math.round(lin * 65535)));
	}

	const active16 = new Uint16Array(width * height * 3);
	for (let y = 0; y < height; y++) {
		const yNext = Math.min(height - 1, y + 1);
		for (let x = 0; x < width; x++) {
			const xNext = Math.min(width - 1, x + 1);
			const p = (y * width + x) * 3;
			const pR = (y * width + xNext) * 3;
			const pD = (yNext * width + x) * 3;
			for (let c = 0; c < 3; c++) {
				const l = 0.72 * linLut[rgb8[p + c]] + 0.14 * linLut[rgb8[pR + c]] + 0.14 * linLut[rgb8[pD + c]];
				const companded = l <= 0.0031308 ? 12.92 * l : 1.055 * (l ** (1 / 2.4)) - 0.055;
				active16[p + c] = Math.max(0, Math.min(4095, Math.round(companded * 4095)));
			}
		}
	}
	const activeBytes = new Uint8Array(active16.buffer, active16.byteOffset, active16.byteLength);

	const tilesAcross = Math.ceil(width / tileWidth);
	const tilesDown = Math.ceil(height / tileHeight);
	const rawTiles = [];
	for (let ty = 0; ty < tilesDown; ty++) {
		for (let tx = 0; tx < tilesAcross; tx++) {
			const tile16 = new Uint16Array(tileWidth * tileHeight * 3);
			for (let r = 0; r < tileHeight; r++) {
				const sy = Math.min(height - 1, ty * tileHeight + r);
				for (let c = 0; c < tileWidth; c++) {
					const sx = Math.min(width - 1, tx * tileWidth + c);
					const sOff = (sy * width + sx) * 3;
					const dOff = (r * tileWidth + c) * 3;
					tile16[dOff] = active16[sOff];
					tile16[dOff + 1] = active16[sOff + 1];
					tile16[dOff + 2] = active16[sOff + 2];
				}
			}
			const tileBytes = new Uint8Array(tile16.buffer, tile16.byteOffset, tile16.byteLength);
			rawTiles.push(encodeLosslessJPEG(tileBytes, {
				width: tileWidth,
				height: tileHeight,
				components: 3,
				precision: 12,
				predictor,
			}));
		}
	}

	const preview = previewJPEG || Uint8Array.from([
		0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0xff, 0xd9,
	]);

	const maskW = Math.max(1, width >>> 1);
	const maskH = Math.max(1, height >>> 1);
	const maskRaw = new Uint8Array(maskW * maskH);
	for (let y = 0; y < maskH; y++) {
		for (let x = 0; x < maskW; x++) {
			maskRaw[y * maskW + x] = y < (maskH >>> 1) ? Math.min(255, 255 - Math.floor((y * 255) / Math.max(1, maskH >>> 1))) : 0;
		}
	}
	const maskDeflated = new Uint8Array(deflateSync(maskRaw));

	const opcode1 = Uint8Array.from([0, 0, 0, 1, 0, 0, 0, 4, 1, 3, 0, 0, 0, 0, 0, 0, 0, 0, 0, 4, 0x3f, 0x80, 0x00, 0x00]);
	const opcode2 = Uint8Array.from([0, 0, 0, 1, 0, 0, 0, 3, 1, 3, 0, 0, 0, 0, 0, 1, 0, 0, 0, 8, 0, 0, 0, 0, 0, 0, 0, 0]);
	const opcode3 = Uint8Array.from([0, 0, 0, 1, 0, 0, 0, 9, 1, 3, 0, 0, 0, 0, 0, 0, 0, 0, 0, 12, 0, 0, 0, 1, 0, 0, 0, 1, 0x3f, 0x80, 0x00, 0x00]);
	const gainTableMap = new Uint8Array(16384);
	for (let i = 0; i < gainTableMap.length; i++) gainTableMap[i] = (i * 31 + 11) & 0xff;

	const makerNote = new TextEncoder().encode('Apple iOS\0\x00\x01MM\x00\x02\x00\x03\x00\x03\x00\x00\x00\x01\x00\x08\x00\x00\x00\x14\x00\x04\x00\x00\x00\x01\x00\x00\x00\x03\x00\x00\x00\x00');
	const xmpBytes = new TextEncoder().encode(
		'<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?>' +
		'<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">' +
		'<rdf:Description rdf:about="" xmlns:apple-fi="http://ns.apple.com/faceinfo/1.0/" xmlns:hdrgm="http://ns.adobe.com/hdr-gain-map/1.0/" hdrgm:Version="1.0"/>' +
		'</rdf:RDF></x:xmpmeta><?xpacket end="w"?>',
	);

	const newDigest = computeNewRawImageDigest(activeBytes, {
		width, height, planes: 3, bitsPerSample: 12, sampleFormat: 1,
	});
	const rawDigest = computeRawImageDigest(activeBytes, {
		width, height, planes: 3, bitsPerSample: 12, sampleFormat: 1,
	});

	const asciiTag = (code, str) => {
		const b = new TextEncoder().encode(str + '\0');
		return { code, type: 2, count: b.length, valueBytes: b };
	};
	const uRatTag = (code, pairs) => {
		const b = new Uint8Array(pairs.length * 8);
		const dv = new DataView(b.buffer);
		pairs.forEach(([n, d], i) => {
			dv.setUint32(i * 8, n >>> 0, true);
			dv.setUint32(i * 8 + 4, d >>> 0, true);
		});
		return { code, type: 5, count: pairs.length, valueBytes: b };
	};
	const sRatTag = (code, pairs) => {
		const b = new Uint8Array(pairs.length * 8);
		const dv = new DataView(b.buffer);
		pairs.forEach(([n, d], i) => {
			dv.setInt32(i * 8, n, true);
			dv.setInt32(i * 8 + 4, d, true);
		});
		return { code, type: 10, count: pairs.length, valueBytes: b };
	};
	const doubleTag = (code, vals) => {
		const b = new Uint8Array(vals.length * 8);
		const dv = new DataView(b.buffer);
		vals.forEach((v, i) => dv.setFloat64(i * 8, v, true));
		return { code, type: 12, count: vals.length, valueBytes: b };
	};
	const makeNode = (path, tags, extra = {}) => ({
		path,
		tags,
		subIFDChains: [],
		exifIFD: null,
		gpsIFD: null,
		interopIFD: null,
		chunkKind: 'none',
		imageChunks: [],
		jpegInterchangeChunk: null,
		getTag(c) { return this.tags.find((t) => t.code === c) || null; },
		setTag(rec) {
			const ix = this.tags.findIndex((t) => t.code === rec.code);
			if (ix >= 0) this.tags[ix] = rec;
			else this.tags.push(rec);
			this.tags.sort((a, b) => a.code - b.code);
		},
		removeTag(c) { this.tags = this.tags.filter((t) => t.code !== c); },
		...extra,
	});

	const exifNode = makeNode('IFD0.Exif', [
		uRatTag(33434, [[1, 125]]),
		uRatTag(33437, [[178, 100]]),
		makeShortTag(34855, [64], true),
		{ code: 36864, type: 7, count: 4, valueBytes: new TextEncoder().encode('0232') },
		asciiTag(36867, '2026:11:29 12:30:00'),
		uRatTag(37386, [[6765, 1000]]),
		{ code: 37500, type: 7, count: makerNote.length, valueBytes: makerNote },
		asciiTag(42035, 'Apple'),
		asciiTag(42036, 'iPhone 16 Pro back triple camera 6.765mm f/1.78'),
	]);

	const gpsNode = makeNode('IFD0.GPS', [
		{ code: 0, type: 1, count: 4, valueBytes: Uint8Array.of(2, 3, 0, 0) },
		asciiTag(1, 'S'),
		uRatTag(2, [[31, 1], [57, 1], [180, 100]]),
		asciiTag(3, 'E'),
		uRatTag(4, [[115, 1], [51, 1], [378, 100]]),
		{ code: 5, type: 1, count: 1, valueBytes: Uint8Array.of(0) },
		uRatTag(6, [[18, 1]]),
	]);

	const rawNode = makeNode('IFD0.SubIFD[0]', [
		makeLongTag(DNG_TAGS.NewSubfileType, [0], true),
		makeLongTag(DNG_TAGS.ImageWidth, [width], true),
		makeLongTag(DNG_TAGS.ImageLength, [height], true),
		makeShortTag(DNG_TAGS.BitsPerSample, [12, 12, 12], true),
		makeShortTag(DNG_TAGS.Compression, [7], true),
		makeShortTag(DNG_TAGS.PhotometricInterpretation, [34892], true),
		makeShortTag(DNG_TAGS.SamplesPerPixel, [3], true),
		makeShortTag(DNG_TAGS.PlanarConfiguration, [1], true),
		makeLongTag(DNG_TAGS.TileWidth, [tileWidth], true),
		makeLongTag(DNG_TAGS.TileLength, [tileHeight], true),
		makeShortTag(DNG_TAGS.SampleFormat, [1, 1, 1], true),
		makeShortTag(DNG_TAGS.LinearizationTable, linTable4096, true),
		makeShortTag(DNG_TAGS.BlackLevelRepeatDim, [1, 1], true),
		makeShortTag(DNG_TAGS.BlackLevel, [0, 0, 0], true),
		makeLongTag(DNG_TAGS.WhiteLevel, [65535, 65535, 65535], true),
		uRatTag(DNG_TAGS.DefaultScale, [[1, 1], [1, 1]]),
		makeLongTag(DNG_TAGS.DefaultCropOrigin, [0, 0], true),
		makeLongTag(DNG_TAGS.DefaultCropSize, [width, height], true),
		makeLongTag(DNG_TAGS.ActiveArea, [0, 0, height, width], true),
		{ code: DNG_TAGS.OpcodeList1, type: 7, count: opcode1.length, valueBytes: opcode1 },
		{ code: DNG_TAGS.OpcodeList2, type: 7, count: opcode2.length, valueBytes: opcode2 },
		{ code: DNG_TAGS.OpcodeList3, type: 7, count: opcode3.length, valueBytes: opcode3 },
		doubleTag(DNG_TAGS.NoiseProfile, [0.000042, 0.0000018, 0.000042, 0.0000018, 0.000042, 0.0000018]),
		{ code: DNG_TAGS.ProfileGainTableMap, type: 7, count: gainTableMap.length, valueBytes: gainTableMap },
	], {
		chunkKind: 'tiles',
		imageChunks: rawTiles,
	});

	const maskNode = makeNode('IFD0.SubIFD[1]', [
		makeLongTag(DNG_TAGS.NewSubfileType, [0x10004], true),
		makeLongTag(DNG_TAGS.ImageWidth, [maskW], true),
		makeLongTag(DNG_TAGS.ImageLength, [maskH], true),
		makeShortTag(DNG_TAGS.BitsPerSample, [8], true),
		makeShortTag(DNG_TAGS.Compression, [8], true),
		makeShortTag(DNG_TAGS.PhotometricInterpretation, [52527], true),
		makeShortTag(DNG_TAGS.SamplesPerPixel, [1], true),
		makeLongTag(DNG_TAGS.RowsPerStrip, [maskH], true),
		asciiTag(DNG_TAGS.SemanticName, 'sky'),
	], {
		chunkKind: 'strips',
		imageChunks: [maskDeflated],
	});

	const colorMat1 = [[12240, 10000], [-5412, 10000], [-1189, 10000], [-3056, 10000], [11423, 10000], [1891, 10000], [-421, 10000], [1402, 10000], [6185, 10000]];
	const colorMat2 = [[10412, 10000], [-4128, 10000], [-980, 10000], [-2890, 10000], [11105, 10000], [2010, 10000], [-310, 10000], [1215, 10000], [5890, 10000]];
	const identMat = [[10000, 10000], [0, 10000], [0, 10000], [0, 10000], [10000, 10000], [0, 10000], [0, 10000], [0, 10000], [10000, 10000]];
	const fwdMat1 = [[4389, 10000], [3792, 10000], [1461, 10000], [2188, 10000], [7204, 10000], [608, 10000], [184, 10000], [812, 10000], [7253, 10000]];
	const fwdMat2 = [[4124, 10000], [3576, 10000], [1805, 10000], [2126, 10000], [7152, 10000], [722, 10000], [193, 10000], [1192, 10000], [9505, 10000]];

	const ifd0Node = makeNode('IFD0', [
		makeLongTag(DNG_TAGS.NewSubfileType, [1], true),
		makeLongTag(DNG_TAGS.ImageWidth, [Math.max(1, width >>> 1)], true),
		makeLongTag(DNG_TAGS.ImageLength, [Math.max(1, height >>> 1)], true),
		makeShortTag(DNG_TAGS.BitsPerSample, [8, 8, 8], true),
		makeShortTag(DNG_TAGS.Compression, [7], true),
		makeShortTag(DNG_TAGS.PhotometricInterpretation, [6], true),
		asciiTag(DNG_TAGS.Make, 'Apple'),
		asciiTag(DNG_TAGS.Model, 'iPhone 16 Pro'),
		makeShortTag(DNG_TAGS.Orientation, [1], true),
		makeShortTag(DNG_TAGS.SamplesPerPixel, [3], true),
		makeLongTag(DNG_TAGS.RowsPerStrip, [Math.max(1, height >>> 1)], true),
		asciiTag(DNG_TAGS.Software, '18.1'),
		asciiTag(DNG_TAGS.DateTime, '2026:11:29 12:30:00'),
		{ code: DNG_TAGS.XMP, type: 1, count: xmpBytes.length, valueBytes: xmpBytes },
		{ code: DNG_TAGS.DNGVersion, type: 1, count: 4, valueBytes: Uint8Array.of(1, 6, 0, 0) },
		{ code: DNG_TAGS.DNGBackwardVersion, type: 1, count: 4, valueBytes: Uint8Array.of(1, 4, 0, 0) },
		asciiTag(DNG_TAGS.UniqueCameraModel, 'Apple iPhone 16 Pro'),
		sRatTag(DNG_TAGS.ColorMatrix1, colorMat1),
		sRatTag(DNG_TAGS.ColorMatrix2, colorMat2),
		sRatTag(DNG_TAGS.CameraCalibration1, identMat),
		sRatTag(DNG_TAGS.CameraCalibration2, identMat),
		uRatTag(DNG_TAGS.AnalogBalance, [[1, 1], [1, 1], [1, 1]]),
		uRatTag(DNG_TAGS.AsShotNeutral, [[5120, 10000], [10000, 10000], [6280, 10000]]),
		sRatTag(DNG_TAGS.BaselineExposure, [[125, 100]]),
		makeShortTag(DNG_TAGS.MakerNoteSafety, [1], true),
		makeShortTag(DNG_TAGS.CalibrationIlluminant1, [17], true),
		makeShortTag(DNG_TAGS.CalibrationIlluminant2, [21], true),
		asciiTag(DNG_TAGS.ProfileName, 'Apple ProRAW'),
		makeLongTag(DNG_TAGS.ProfileEmbedPolicy, [3], true),
		sRatTag(DNG_TAGS.ForwardMatrix1, fwdMat1),
		sRatTag(DNG_TAGS.ForwardMatrix2, fwdMat2),
		{ code: DNG_TAGS.RawImageDigest, type: 1, count: 16, valueBytes: rawDigest },
		{ code: DNG_TAGS.NewRawImageDigest, type: 1, count: 16, valueBytes: newDigest },
	], {
		subIFDChains: [[rawNode], [maskNode]],
		exifIFD: exifNode,
		gpsIFD: gpsNode,
		chunkKind: 'strips',
		imageChunks: [preview],
	});

	const dngBytes = serializeDNG({ isLittleEndian: true, topIFDs: [ifd0Node], rawIFD: rawNode });
	return { dngBytes, activeBytes };
}
