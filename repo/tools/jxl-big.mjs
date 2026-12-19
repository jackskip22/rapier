// SPDX-License-Identifier: AGPL-3.0-only
import {readFile, writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';

const [whole, eighth, quarter, from] = process.argv.slice(2);
if (!whole || !eighth || !quarter || !(Number(from) > 0)) { console.error('usage: node tools/jxl-big.mjs <progressive.jxl> <1to8.jxl> <1to4.jxl> <eighthFrom>'); process.exit(2); }
const [file, e, q] = await Promise.all([whole, eighth, quarter].map(path => readFile(path)));
for (const [path, bytes] of [[whole, file], [eighth, e], [quarter, q]])
	if (!(bytes[0] === 0xff && bytes[1] === 0x0a) && bytes.subarray(0, 12).toString('hex') !== '0000000c4a584c200d0a870a') throw new Error('not a JPEG XL: ' + path);

function patchOps(base, target) {
	const W = 16, index = new Map();
	for (let i = 0; i + W <= base.length; i += W) {
		const key = base.subarray(i, i + W).toString('latin1');
		const list = index.get(key);
		if (list) list.push(i); else index.set(key, [i]);
	}
	const ops = [];
	let litStart = 0, pos = 0;
	const flushLit = end => {
		if (end > litStart) ops.push(target.subarray(litStart, end).toString('base64'));
	};
	while (pos + W <= target.length) {
		let bestSrc = -1, bestStart = pos, bestLen = 0;
		const key = target.subarray(pos, pos + W).toString('latin1');
		const hits = index.get(key);
		if (hits) {
			for (const src of hits) {
				let back = 0;
				while (back < pos - litStart && back < src && target[pos - 1 - back] === base[src - 1 - back]) back++;
				let fwd = W;
				while (pos + fwd < target.length && src + fwd < base.length && target[pos + fwd] === base[src + fwd]) fwd++;
				const len = back + fwd;
				if (len > bestLen) { bestLen = len; bestStart = pos - back; bestSrc = src - back; }
			}
		}
		if (bestLen >= 32) {
			flushLit(bestStart);
			ops.push([bestSrc, bestLen]);
			pos = bestStart + bestLen;
			litStart = pos;
		} else pos++;
	}
	flushLit(target.length);
	return ops;
}

const applyOps = (base, ops) => {
	const raw = base.toString('latin1');
	let out = '';
	for (const op of ops) out += typeof op === 'string' ? Buffer.from(op, 'base64').toString('latin1') : raw.slice(op[0], op[0] + op[1]);
	return Buffer.from(out, 'latin1');
};

const eighthOps = patchOps(file, e);
const quarterOps = patchOps(file, q);
if (!applyOps(file, eighthOps).equals(e)) throw new Error('internal error: EIGHTH patch mismatch');
if (!applyOps(file, quarterOps).equals(q)) throw new Error('internal error: QUARTER patch mismatch');

const slack = Number(from) - e.length, at = [Number(from), q.length + slack, file.length];
if (!(at[0] < at[1] && at[1] < at[2])) throw new Error('passes out of order: ' + at.join(', '));
const out = `// SPDX-License-Identifier: AGPL-3.0-only
// jxl/convert.mjs). JPEG XL sha256 ${createHash('sha256').update(file).digest('hex')}.
export const AT = Object.freeze([${at.join(', ')}]);
export const JXL = '${file.toString('base64')}';
const raw = atob(JXL);
const cut = ops => {
	let out = '';
	for (const op of ops) out += typeof op === 'string' ? atob(op) : raw.slice(op[0], op[0] + op[1]);
	return btoa(out);
};
export const EIGHTH = cut(${JSON.stringify(eighthOps)});
export const QUARTER = cut(${JSON.stringify(quarterOps)});
`;
await writeFile(fileURLToPath(new URL('../jxl/big.mjs', import.meta.url)), out);
console.log('jxl/big.mjs: JPEG XL ' + file.length + ' B, passes at ' + at.join(', ') + ', eighth ops ' + eighthOps.length + ', quarter ops ' + quarterOps.length + ', module ' + out.length + ' B');
