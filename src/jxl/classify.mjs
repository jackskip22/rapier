// SPDX-License-Identifier: AGPL-3.0-only
export function classify(data, width, height) {
	const step = Math.max(1, Math.floor(Math.sqrt(width * height / 65536)));
	const counts = new Map();
	let n = 0;
	for (let y = 0; y < height; y += step) for (let x = 0; x < width; x += step) {
		const i = (y * width + x) * 4, key = data[i] << 16 | data[i + 1] << 8 | data[i + 2];
		counts.set(key, (counts.get(key) ?? 0) + 1); n++;
	}
	const sorted = [...counts.values()].sort((a, b) => b - a);
	let top = 0;
	for (let i = 0; i < Math.min(32, sorted.length); i++) top += sorted[i];
	const distinct = counts.size / n, topShare = top / n;
	const rowStep = Math.max(1, Math.floor(width * height / 500000));
	let soft = 0, pairs = 0;
	for (let y = 0; y < height; y += rowStep) for (let x = 0; x + 1 < width; x++) {
		const i = (y * width + x) * 4;
		const m = Math.max(Math.abs(data[i] - data[i + 4]), Math.abs(data[i + 1] - data[i + 5]), Math.abs(data[i + 2] - data[i + 6]));
		pairs++;
		if (m > 0 && m <= 6) soft++;
	}
	const texture = pairs ? soft / pairs : 0;
	return {look: distinct > 0.12 && topShare < 0.6 || texture > 0.35 ? 'photo' : 'screenshot', distinct, top: topShare, soft: texture};
}
