// SPDX-License-Identifier: AGPL-3.0-only
const color565 = v => { const r = v >> 11, g = v >> 5 & 63, b = v & 31; return [r << 3 | r >> 2, g << 2 | g >> 4, b << 3 | b >> 2]; };

function colors(b, at, out, alone) {
	const c0 = b[at] | b[at + 1] << 8, c1 = b[at + 2] | b[at + 3] << 8, p = [color565(c0), color565(c1)], three = alone && c0 <= c1;
	p.push(p[0].map((v, i) => three ? v + p[1][i] >> 1 : (2 * v + p[1][i]) / 3 | 0), three ? [0, 0, 0] : p[0].map((v, i) => (v + 2 * p[1][i]) / 3 | 0));
	for (let i = 0; i < 16; i++) {
		const n = b[at + 4 + (i >> 2)] >> (i & 3) * 2 & 3;
		out[i * 4] = p[n][0]; out[i * 4 + 1] = p[n][1]; out[i * 4 + 2] = p[n][2]; out[i * 4 + 3] = three && n === 3 ? 0 : 255;
	}
}

function channel(b, at, out, to) {
	const a = b[at], z = b[at + 1], v = [a, z];
	if (a > z) for (let i = 1; i < 7; i++) v.push(((7 - i) * a + i * z) / 7 | 0);
	else { for (let i = 1; i < 5; i++) v.push(((5 - i) * a + i * z) / 5 | 0); v.push(0, 255); }
	const low = b[at + 2] | b[at + 3] << 8 | b[at + 4] << 16, high = b[at + 5] | b[at + 6] << 8 | b[at + 7] << 16;
	for (let i = 0; i < 16; i++) out[i * 4 + to] = v[(i < 8 ? low >> i * 3 : high >> (i - 8) * 3) & 7];
}

const MODES = ['3400401030', '2600600130', '3600500020', '2600701020', '1021560023', '1020780022', '1000771040', '2600551020'].map(mode => [...mode].map(Number));
const TWO = 'cccc8888eeeeecc8c880feecfec8ec80c800ffecfe80e800ffe8ff00fff0f000f710008e710008ce008c731031008cce088c31106666366c17e80ff0718e399caaaaf0f05a5a33cc3c3c55aa9696a55a73ce13c8324c3bdc6996c33c99660660027204e44e402720c936936c39c6639c93369cc6817ee718ccf00fcc7744ee22', THREE = 'aa6850506a5a50405a5a42005450a0a8a5a50000a0a050505555a0a05a5a5050aa550000aa555500aaaa55009090909094949494a4a4a4a4a9a594502a0a4250a59450400a425054a5a5a50055a0a0a0a8a854546a6a4040a4a450001a1a05000050a4a4aaa590901469691469691400a08585a0aa82141450a4a4506a5a0200a9a580005090a0a8a8a090502424242400aa5500249249242449922450a50a50500aa550aaaa444466660000a5a0a5a050a050a06928692844aaaa4466666600aa44444454a854a89580958096969600a85454a880959580aa14141496960000aaaa1414a05050a0a0a5a5a09600000040804080a9a8a9a8aaaaaa442a4a5254';
const ANCHOR = 'fffffffffffffffff282288f28228822ff6828ff28222ff66268ff22fffff22f', SECOND = '33ff83ff88666533338f336a588685ff8f356a8ff3f5ffff3f55585a5a8dfc33', THIRD = 'f883ff38fffffff8f8f3f8f83f6affa8f3faa89a6f8f3668f3ffffffffff3ff8';
const WEIGHTS = {2: [0, 21, 43, 64], 3: [0, 9, 18, 27, 37, 46, 55, 64], 4: [0, 4, 9, 13, 17, 21, 26, 30, 34, 38, 43, 47, 51, 55, 60, 64]};

function bc7(b, at, out) {
	let bit = 0;
	const take = n => { let v = 0; for (let i = 0; i < n; i++, bit++) v |= (b[at + (bit >> 3)] >> (bit & 7) & 1) << i; return v; };
	let mode = 0;
	while (mode < 8 && !take(1)) mode++;
	if (mode === 8) return out.fill(0);
	const [subsets, partitionBits, rotationBits, choiceBits, colorBits, alphaBits, endBit, subsetBit, first, second] = MODES[mode];
	const partition = take(partitionBits), rotation = take(rotationBits), choice = take(choiceBits);
	const ends = Array.from({length: subsets * 2}, () => [0, 0, 0, 255]);
	for (let c = 0; c < 4; c++) for (const end of ends) if (c < 3 || alphaBits) end[c] = take(c < 3 ? colorBits : alphaBits);
	let bits = colorBits, alpha = alphaBits;
	if (endBit || subsetBit) {
		bits++;
		if (alpha) alpha++;
		let low = 0;
		ends.forEach((end, n) => {
			if (endBit || !(n & 1)) low = take(1);
			for (let c = 0; c < (alphaBits ? 4 : 3); c++) end[c] = end[c] << 1 | low;
		});
	}
	for (const end of ends) for (let c = 0; c < 4; c++) { const n = c < 3 ? bits : alpha; if (n) end[c] = end[c] << 8 - n | end[c] << 8 - n >> n; }
	const two = parseInt(TWO.slice(partition * 4, partition * 4 + 4), 16), three = parseInt(THREE.slice(partition * 8, partition * 8 + 8), 16);
	const anchors = subsets === 1 ? [0] : subsets === 2 ? [0, parseInt(ANCHOR[partition], 16)] : [0, parseInt(SECOND[partition], 16), parseInt(THIRD[partition], 16)];
	const indices = Array.from({length: 16}, (_, i) => take(first - anchors.includes(i)));
	const others = second ? Array.from({length: 16}, (_, i) => take(second - !i)) : indices;
	for (let i = 0; i < 16; i++) {
		const s = subsets === 1 ? 0 : subsets === 2 ? two >> i & 1 : three >>> i * 2 & 3;
		let w = WEIGHTS[first][indices[i]], wa = WEIGHTS[second || first][others[i]];
		if (choice) [w, wa] = [wa, w];
		for (let c = 0; c < 4; c++) { const t = c < 3 ? w : wa; out[i * 4 + c] = (64 - t) * ends[s * 2][c] + t * ends[s * 2 + 1][c] + 32 >> 6; }
		if (rotation) [out[i * 4 + rotation - 1], out[i * 4 + 3]] = [out[i * 4 + 3], out[i * 4 + rotation - 1]];
	}
}

export const BLOCKS = {
	bc1: [8, (b, at, out) => colors(b, at, out, true)],
	bc2: [16, (b, at, out) => { colors(b, at + 8, out); for (let i = 0; i < 16; i++) out[i * 4 + 3] = (b[at + (i >> 1)] >> (i & 1) * 4 & 15) * 17; }],
	bc3: [16, (b, at, out) => { colors(b, at + 8, out); channel(b, at, out, 3); }],
	bc4: [8, (b, at, out) => { out.fill(255); for (let c = 0; c < 3; c++) channel(b, at, out, c); }],
	bc5: [16, (b, at, out) => { for (let i = 0; i < 16; i++) { out[i * 4 + 2] = 0; out[i * 4 + 3] = 255; } channel(b, at, out, 0); channel(b, at + 8, out, 1); }],
	bc7: [16, bc7],
};
