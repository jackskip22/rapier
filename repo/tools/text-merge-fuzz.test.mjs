// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {mergeText, inspectTextConflicts, resolveTextConflict, willMergeConflict} from '../kit/ledger/text-merge.mjs';

const DEFAULT_TRIALS = Number(process.env.RAPIER_MERGE_FUZZ_TRIALS || 20000);
const IDS = {oursId: 'phone', theirsId: 'laptop'};
const SWAPPED_IDS = {oursId: 'laptop', theirsId: 'phone'};
const FIXED_IDS = {oursId: 'a', theirsId: 'b'};

const WORDS = [
	'cafe\u0301', 'na\u0069\u0308ve', 're\u0301sume\u0301', 'co\u0308operate', 'Zu\u0308rich',
	'😀', '🚀', '🟢', '🔴', '👩‍💻', '🏳️‍🌈', '👍🏽', '日本語', '한국어', 'अ\u0902क', 'ش\u0651مس',
	'alpha', 'bravo', 'charlie', 'delta', 'echo', 'foxtrot', 'granite', 'harbor', 'island', 'journal',
];

export function createRng(seed) {
	let s = seed >>> 0;
	const next = () => {
		s = (s + 0x6d2b79f5) >>> 0;
		let t = Math.imul(s ^ (s >>> 15), 1 | s);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
	const int = n => Math.floor(next() * n);
	const pick = list => list[int(list.length)];
	const chance = p => next() < p;
	return {next, int, pick, chance};
}

export function generateMarkdownAncestor(rng, id) {
	const eol = rng.chance(0.35) ? '\r\n' : '\n';
	const trailingEol = rng.chance(0.82);
	const bom = rng.chance(0.05) ? '\ufeff' : '';
	const blocks = [];
	let seq = 0;
	const uid = () => `u${id}_${++seq}`;
	const word = () => rng.pick(WORDS);

	if (rng.chance(0.3)) {
		const fm = [
			'---',
			`title: Note ${uid()} ${word()}`,
			`author: Writer ${uid()}`,
			`status: draft-${uid()}`,
			`tags: [sync, ${word()}-${uid()}]`,
		];
		if (rng.chance(0.4)) fm.push(`aliases: [alias-${uid()}]`);
		fm.push('---');
		blocks.push({kind: 'frontmatter', lines: fm});
	}

	const count = 2 + rng.int(6);
	for (let b = 0; b < count; b++) {
		const kind = rng.pick([
			'heading', 'setext', 'list', 'checklist', 'table',
			'fence', 'paragraph', 'longpara', 'links', 'blockquote',
		]);
		if (kind === 'heading') {
			blocks.push({kind, lines: [`${'#'.repeat(1 + rng.int(4))} Heading ${uid()} ${word()}`]});
		} else if (kind === 'setext') {
			blocks.push({kind, lines: [`Section ${uid()} ${word()}`, rng.chance(0.5) ? '===' : '---']});
		} else if (kind === 'list') {
			const n = 2 + rng.int(4);
			const ordered = rng.chance(0.35);
			const bullet = rng.pick(['-', '*', '+']);
			const lines = [];
			for (let i = 0; i < n; i++) {
				lines.push(`${ordered ? `${i + 1}.` : bullet} Item ${uid()} ${word()} and ${word()}`);
				if (rng.chance(0.22)) lines.push(`  detail ${uid()} ${word()}`);
			}
			blocks.push({kind, lines});
		} else if (kind === 'checklist') {
			const n = 2 + rng.int(4);
			const lines = [];
			for (let i = 0; i < n; i++) {
				lines.push(`- [${rng.pick([' ', 'x', 'X'])}] Task ${uid()} ${word()} ${word()}`);
			}
			blocks.push({kind, lines});
		} else if (kind === 'table') {
			const rows = 2 + rng.int(3);
			const lines = [`| Name ${uid()} | Qty | Note |`, '| :--- | ---: | :---: |'];
			for (let r = 0; r < rows; r++) {
				lines.push(`| Row ${uid()} | ${(r + 1) * 10} | ${word()} ${uid()} |`);
			}
			blocks.push({kind, lines});
		} else if (kind === 'fence') {
			const fence = rng.chance(0.7) ? '```' : '~~~';
			const lang = rng.pick(['js', 'py', 'md', '']);
			const n = 2 + rng.int(2);
			const lines = [`${fence}${lang}`];
			for (let i = 0; i < n; i++) lines.push(`const v_${uid()} = "${word()}";`);
			lines.push(fence);
			blocks.push({kind, lines});
		} else if (kind === 'longpara') {
			const parts = Array.from({length: 18}, (_, k) => `seg${k}_${uid()}_${word()}`);
			blocks.push({
				kind,
				lines: rng.chance(0.5)
					? [parts.join(' ')]
					: [parts.slice(0, 6).join(' '), parts.slice(6, 12).join(' '), parts.slice(12).join(' ')],
			});
		} else if (kind === 'links') {
			blocks.push({
				kind,
				lines: [`Read [guide ${uid()}](https://rapier.website/${uid()}) and ![diagram ${uid()}](attachments/pic-${uid()}.png).`],
			});
		} else if (kind === 'blockquote') {
			blocks.push({kind, lines: [`> Quote ${uid()} ${word()}`, `> Follow ${uid()} ${word()}`]});
		} else {
			const n = 1 + rng.int(2);
			blocks.push({
				kind: 'paragraph',
				lines: Array.from({length: n}, () => `Sentence ${uid()} with ${word()} and ${word()} in prose.`),
			});
		}
	}

	const lines = [];
	const lineBlock = [];
	for (let b = 0; b < blocks.length; b++) {
		if (b > 0 && (blocks[b - 1].kind === 'frontmatter' || blocks[b].kind === 'setext' || rng.chance(0.85))) {
			lines.push('');
			lineBlock.push(-1);
		}
		for (const l of blocks[b].lines) {
			lines.push(l);
			lineBlock.push(b);
		}
	}
	if (lines.length && bom) lines[0] = bom + lines[0];
	const text = lines.join(eol) + (trailingEol ? eol : '');
	return {text, lines, lineBlock, blocks, eol, trailingEol, bom};
}

const isStructuralDelimiter = line => /^(-{3,}|={3,}|`{3,}|~{3,})/.test(line.replace(/^\ufeff/, '')) || /^\|[ :|-]+\|$/.test(line);

function applyEditScript(rng, anc, tag, trial, allowReorder = false) {
	const n = anc.lines.length;
	if (allowReorder && !anc.bom && anc.blocks.every(b => b.kind === 'paragraph' && b.lines.length === 1) && anc.blocks.length >= 3) {
		const paras = anc.blocks.map(b => b.lines[0]);
		const perm = paras.slice();
		const i = rng.int(perm.length);
		let j = rng.int(perm.length);
		if (i === j) j = (j + 1) % perm.length;
		const [moved] = perm.splice(i, 1);
		perm.splice(j, 0, moved);
		const text = perm.join(anc.eol + anc.eol) + (anc.trailingEol ? anc.eol : '');
		if (text !== anc.text) {
			return {
				text,
				touched: new Set(anc.lines.map((_, idx) => idx)),
				touchedBlocks: new Set(anc.blocks.map((_, b) => b)),
				insertPoints: new Set(),
				addedLines: [],
				addedTokens: [],
				removedLines: [],
				reorderedOnly: true,
			};
		}
	}

	const before = Array.from({length: n + 1}, () => []);
	const slots = anc.lines.map(l => [l]);
	const touched = new Set();
	const touchedBlocks = new Set();
	const insertPoints = new Set();
	const addedLines = [];
	const addedTokens = [];
	const removedLines = [];
	let trailingEol = anc.trailingEol;

	const ops = 1 + rng.int(3);
	for (let step = 0; step < ops; step++) {
		const tok = `tok${tag}_${trial}_${step}_${rng.pick(['cafe\u0301', '🚀', 'word'])}`;
		const op = rng.pick(['insert', 'remove', 'modify', 'append_cont', 'toggle_eol']);
		if (op === 'insert') {
			let at = rng.int(n + 1);
			if (at > 0 && at < n) {
				const prevKind = anc.blocks[anc.lineBlock[at - 1]]?.kind;
				const nextKind = anc.blocks[anc.lineBlock[at]]?.kind;
				if (prevKind === 'frontmatter' || nextKind === 'frontmatter' || prevKind === 'fence' || nextKind === 'fence' || nextKind === 'setext') {
					at = n;
				}
			}
			const style = rng.pick(['bullet', 'check', 'para', 'heading']);
			const line = style === 'bullet' ? `- Added ${tok} item`
				: style === 'check' ? `- [ ] Check ${tok} item`
				: style === 'heading' ? `### Subheading ${tok}`
				: `Added paragraph ${tok}.`;
			before[at].push(line);
			insertPoints.add(at);
			if (at < n && anc.lineBlock[at] >= 0) touchedBlocks.add(anc.lineBlock[at]);
			if (at > 0 && anc.lineBlock[at - 1] >= 0) touchedBlocks.add(anc.lineBlock[at - 1]);
			addedLines.push(line);
			addedTokens.push(tok);
		} else if (op === 'remove' && n > 2) {
			const idx = rng.int(n);
			const orig = anc.lines[idx];
			if (touched.has(idx) || orig === '' || isStructuralDelimiter(orig)) continue;
			if (idx + 1 < n && /^(={3,}|-{3,})$/.test(anc.lines[idx + 1])) continue;
			if (idx + 1 < n && /^\|[ :|-]+\|$/.test(anc.lines[idx + 1])) continue;
			if (idx + 1 < n && /^  \S/.test(anc.lines[idx + 1])) continue;
			slots[idx] = [];
			touched.add(idx);
			if (anc.lineBlock[idx] >= 0) touchedBlocks.add(anc.lineBlock[idx]);
			removedLines.push({idx, line: orig});
		} else if (op === 'modify') {
			const idx = rng.int(n);
			const orig = anc.lines[idx];
			if (touched.has(idx) || orig === '' || isStructuralDelimiter(orig)) continue;
			let nextLine;
			if (/^- \[[ xX]\] /.test(orig) && rng.chance(0.5)) {
				nextLine = orig.replace(/^- \[([ xX])\] /, (_, m) => `- [${m === ' ' ? 'x' : ' '}] `);
			} else if (/^(tags|aliases):\s*\[/.test(orig)) {
				nextLine = orig.replace(/\]$/, `, ${tok}]`);
				addedTokens.push(tok);
			} else if (orig.startsWith('|')) {
				const cells = orig.split('|');
				cells[1] = ` ${cells[1].trim()} ${tok} `;
				nextLine = cells.join('|');
				addedTokens.push(tok);
			} else {
				const words = orig.split(' ');
				if (words.length >= 3 && rng.chance(0.6)) {
					const wi = 1 + rng.int(words.length - 1);
					words[wi] = rng.chance(0.5) ? `${words[wi]}_${tok}` : tok;
					nextLine = words.join(' ');
				} else if (rng.chance(0.5)) {
					nextLine = `${orig} - ${tok}`;
				} else {
					const clean = orig.replace(/^\ufeff/, '');
					nextLine = (orig.startsWith('\ufeff') ? '\ufeff' : '') + `Prefix ${tok} ${clean}`;
				}
				addedTokens.push(tok);
			}
			if (nextLine !== orig) {
				slots[idx] = [nextLine];
				touched.add(idx);
				if (anc.lineBlock[idx] >= 0) touchedBlocks.add(anc.lineBlock[idx]);
			}
		} else if (op === 'append_cont') {
			const idx = rng.int(n);
			const orig = anc.lines[idx];
			const bKind = anc.blocks[anc.lineBlock[idx]]?.kind;
			if (touched.has(idx) || orig === '' || isStructuralDelimiter(orig) || bKind === 'table' || bKind === 'frontmatter' || bKind === 'heading' || bKind === 'setext') continue;
			const cont = `  continuation ${tok}`;
			slots[idx] = [orig, cont];
			touched.add(idx);
			if (anc.lineBlock[idx] >= 0) touchedBlocks.add(anc.lineBlock[idx]);
			addedLines.push(cont);
			addedTokens.push(tok);
		} else if (op === 'toggle_eol' && rng.chance(0.25)) {
			trailingEol = !trailingEol;
		}
	}

	const out = [];
	for (let i = 0; i < n; i++) out.push(...before[i], ...slots[i]);
	out.push(...before[n]);
	const text = out.length === 0 ? '' : out.join(anc.eol) + (trailingEol ? anc.eol : '');
	return {
		text,
		touched,
		touchedBlocks,
		insertPoints,
		addedLines,
		addedTokens,
		removedLines,
		reorderedOnly: false,
	};
}

const splitLines = text => text.split(/\r\n|\r|\n/);
const countOccurrences = (lines, target) => lines.filter(l => l === target).length;

function resolveAllConflicts(text, device) {
	let current = text;
	while (true) {
		const blocks = inspectTextConflicts(current);
		if (!blocks.length) return current;
		const first = blocks[0];
		const choice = first.variants.findIndex(v => v.device === device);
		current = resolveTextConflict(current, first, choice >= 0 ? choice : 0);
	}
}

function stripConflictsToPlaceholders(text) {
	const blocks = inspectTextConflicts(text);
	let out = '';
	let at = 0;
	for (let i = 0; i < blocks.length; i++) {
		out += text.slice(at, blocks[i].start) + `<<CONFLICT_${i}>>\n`;
		at = blocks[i].end;
	}
	return out + text.slice(at);
}

function isAnchoredUnchangedInOther(anc, idx, A, B) {
	if (A.reorderedOnly || B.reorderedOnly) return false;
	const n = anc.lines.length;
	let lo = idx;
	while (lo > 0 && (A.touched.has(lo - 1) || anc.lines[lo - 1] === '')) lo--;
	let hi = idx + 1;
	while (hi < n && (A.touched.has(hi) || anc.lines[hi] === '')) hi++;
	for (let k = lo; k < hi; k++) {
		if (B.touched.has(k)) return false;
		const bIdx = anc.lineBlock[k];
		if (bIdx >= 0 && B.touchedBlocks.has(bIdx)) return false;
	}
	for (let p = lo; p <= hi; p++) {
		if (B.insertPoints.has(p)) return false;
	}
	return true;
}

function scriptsDisjoint(anc, A, B) {
	if (A.reorderedOnly || B.reorderedOnly) return false;
	for (const bA of A.touchedBlocks) {
		if (B.touchedBlocks.has(bA)) return false;
		for (const bB of B.touchedBlocks) {
			if (Math.abs(bA - bB) === 1) {
				const first = Math.min(bA, bB);
				const lastLineOfFirst = anc.lineBlock.lastIndexOf(first);
				if (anc.lines[lastLineOfFirst + 1] !== '') return false;
			}
		}
	}
	for (const pA of A.insertPoints) {
		for (const pB of B.insertPoints) {
			if (Math.abs(pA - pB) <= 1) return false;
		}
	}
	return true;
}

export function shrinkScenario(base, ours, theirs, predicate) {
	let b = base;
	let o = ours;
	let t = theirs;
	const eol = b.includes('\r\n') ? '\r\n' : '\n';
	let progress = true;
	while (progress) {
		progress = false;
		const bl = b.split(eol);
		for (let i = 0; i < bl.length && bl.length > 1; i++) {
			const line = bl[i];
			const ol = o.split(eol);
			const tl = t.split(eol);
			const oi = ol.indexOf(line);
			const ti = tl.indexOf(line);
			if (oi >= 0 && ti >= 0) {
				const nb = [...bl.slice(0, i), ...bl.slice(i + 1)].join(eol);
				const no = [...ol.slice(0, oi), ...ol.slice(oi + 1)].join(eol);
				const nt = [...tl.slice(0, ti), ...tl.slice(ti + 1)].join(eol);
				try {
					if (predicate(nb, no, nt)) {
						b = nb;
						o = no;
						t = nt;
						progress = true;
						break;
					}
				} catch {}
			}
		}
	}
	return {base: b, ours: o, theirs: t};
}

function checkTrial(trial) {
	const rng = createRng(20261202 + trial * 7919);
	let anc;
	if (trial % 12 === 0) {
		const eol = rng.chance(0.35) ? '\r\n' : '\n';
		const trailingEol = rng.chance(0.75);
		const k = 3 + rng.int(4);
		const blocks = Array.from({length: k}, (_, i) => ({
			kind: 'paragraph',
			lines: [`Paragraph u${trial}_${i} with ${rng.pick(WORDS)} and ${rng.pick(WORDS)} text.`],
		}));
		const lines = [];
		const lineBlock = [];
		for (let b = 0; b < k; b++) {
			if (b > 0) { lines.push(''); lineBlock.push(-1); }
			lines.push(blocks[b].lines[0]);
			lineBlock.push(b);
		}
		anc = {text: lines.join(eol) + (trailingEol ? eol : ''), lines, lineBlock, blocks, eol, trailingEol, bom: ''};
	} else {
		anc = generateMarkdownAncestor(rng, trial);
	}

	const A = applyEditScript(rng, anc, 'A', trial, trial % 12 === 0);
	const B = applyEditScript(rng, anc, 'B', trial, false);
	const base = anc.text;
	const ours = A.text;
	const theirs = B.text;
	const baseLines = splitLines(base);

	for (const side of [ours, theirs]) {
		assert.equal(mergeText(base, side, side, IDS).text, side, `trial ${trial}: self merge with base altered text`);
		assert.equal(mergeText(null, side, side, IDS).text, side, `trial ${trial}: self merge without base altered text`);
		if (!willMergeConflict(base, base, side)) {
			assert.equal(mergeText(base, base, side, IDS).text, side, `trial ${trial}: merge(base, base, side) altered side`);
			assert.equal(mergeText(base, side, base, IDS).text, side, `trial ${trial}: merge(base, side, base) altered side`);
		}
	}

	const r1 = mergeText(base, ours, theirs, IDS);
	const r2 = mergeText(base, theirs, ours, SWAPPED_IDS);

	const inspected = inspectTextConflicts(r1.text);
	const nonAdvisory = r1.conflicts.filter(c => !c.advisory);
	assert.equal(inspected.length, nonAdvisory.length, `trial ${trial}: inspectTextConflicts count mismatch`);

	if (r1.text !== r2.text || r1.clean !== r2.clean) {
		const shrunk = shrinkScenario(base, ours, theirs, (b, o, t) => mergeText(b, o, t, IDS).text !== mergeText(b, t, o, SWAPPED_IDS).text);
		assert.fail(`trial ${trial} failed device-paired swap symmetry.\nShrunk: ${JSON.stringify(shrunk)}`);
	}
	const f1 = mergeText(base, ours, theirs, FIXED_IDS);
	const f2 = mergeText(base, theirs, ours, FIXED_IDS);
	if (f1.clean !== f2.clean || f1.conflicts.length !== f2.conflicts.length) {
		const shrunk = shrinkScenario(base, ours, theirs, (b, o, t) => mergeText(b, o, t, FIXED_IDS).clean !== mergeText(b, t, o, FIXED_IDS).clean);
		assert.fail(`trial ${trial} failed fixed-id swap clean symmetry.\nShrunk: ${JSON.stringify(shrunk)}`);
	}
	if (f1.conflicts.length > 0) {
		const c1 = inspectTextConflicts(f1.text);
		const c2 = inspectTextConflicts(f2.text);
		assert.equal(c1.length, c2.length, `trial ${trial}: swapped conflict block count differs`);
		for (let k = 0; k < c1.length; k++) {
			const v1 = c1[k].variants.map(v => v.text).sort();
			const v2 = c2[k].variants.map(v => v.text).sort();
			assert.deepEqual(v1, v2, `trial ${trial}: conflict block ${k} variants differ under swap`);
		}
		const sharedGap = !A.reorderedOnly && !B.reorderedOnly && [...A.insertPoints].some(p =>
			[...B.insertPoints].some(q => Math.abs(p - q) <= 1));
		if (!sharedGap) {
			assert.equal(stripConflictsToPlaceholders(f1.text), stripConflictsToPlaceholders(f2.text),
				`trial ${trial}: text outside conflict blocks differs under swap`);
		}
	}

	const resLines = splitLines(r1.text);

	for (const line of [...A.addedLines, ...B.addedLines]) {
		const count = countOccurrences(resLines, line);
		if (count !== 1) {
			const shrunk = shrinkScenario(base, ours, theirs, (b, o, t) =>
				(o.includes(line) || t.includes(line)) && !b.includes(line) && countOccurrences(splitLines(mergeText(b, o, t, IDS).text), line) !== 1);
			assert.fail(`trial ${trial}: added line ${JSON.stringify(line)} appeared ${count} times.\nShrunk: ${JSON.stringify(shrunk)}`);
		}
	}
	for (const tok of [...A.addedTokens, ...B.addedTokens]) {
		if (!r1.text.includes(tok)) {
			const shrunk = shrinkScenario(base, ours, theirs, (b, o, t) =>
				(o.includes(tok) || t.includes(tok)) && !b.includes(tok) && !mergeText(b, o, t, IDS).text.includes(tok));
			assert.fail(`trial ${trial}: added token ${tok} lost.\nShrunk: ${JSON.stringify(shrunk)}`);
		}
	}

	for (let i = 0; i < anc.lines.length; i++) {
		const line = anc.lines[i];
		if (!line || A.touched.has(i) || B.touched.has(i)) continue;
		if (!resLines.includes(line)) {
			const shrunk = shrinkScenario(base, ours, theirs, (b, o, t) =>
				b.includes(line) && o.includes(line) && t.includes(line) && !splitLines(mergeText(b, o, t, IDS).text).includes(line));
			assert.fail(`trial ${trial}: kept line ${JSON.stringify(line)} lost.\nShrunk: ${JSON.stringify(shrunk)}`);
		}
	}

	for (const [removed, remover, other, removerDevice] of [
		[A.removedLines, A, B, 'phone'],
		[B.removedLines, B, A, 'laptop'],
	]) {
		for (const {idx, line} of removed) {
			if (other.touched.has(idx) || countOccurrences(baseLines, line) !== 1) continue;
			const resolved = splitLines(resolveAllConflicts(r1.text, removerDevice));
			assert(!resolved.includes(line), `trial ${trial}: removed line ${JSON.stringify(line)} survived in ${removerDevice}`);
			if (r1.clean || isAnchoredUnchangedInOther(anc, idx, remover, other)) {
				if (resLines.includes(line)) {
					const shrunk = shrinkScenario(base, ours, theirs, (b, o, t) =>
						countOccurrences(splitLines(b), line) === 1 && (!o.includes(line) !== !t.includes(line)) && splitLines(mergeText(b, o, t, IDS).text).includes(line));
					assert.fail(`trial ${trial}: non-overlapping removed line ${JSON.stringify(line)} not gone.\nShrunk: ${JSON.stringify(shrunk)}`);
				}
			}
		}
	}

	if (scriptsDisjoint(anc, A, B)) {
		if (!r1.clean || r1.conflicts.length > 0) {
			const shrunk = shrinkScenario(base, ours, theirs, (b, o, t) => !mergeText(b, o, t, IDS).clean);
			assert.fail(`trial ${trial}: conflict block appeared for disjoint edits.\nShrunk: ${JSON.stringify(shrunk)}`);
		}
	} else if (!A.reorderedOnly && !B.reorderedOnly && r1.conflicts.length > 0 && r1.conflicts.every(c => c.kind === 'text')) {
		const outsideLines = splitLines(stripConflictsToPlaceholders(r1.text));
		for (let b = 0; b < anc.blocks.length; b++) {
			const nearTouched = [b - 1, b, b + 1].some(x => A.touchedBlocks.has(x) || B.touchedBlocks.has(x));
			if (nearTouched) continue;
			for (const line of anc.blocks[b].lines) {
				if (line && countOccurrences(baseLines, line) === 1) {
					assert(outsideLines.includes(line),
						`trial ${trial}: untouched block line ${JSON.stringify(line)} was swallowed into a conflict block`);
				}
			}
		}
	}
}

test(`property fuzzer: ${DEFAULT_TRIALS} seeded Markdown 3-way merges`, () => {
	for (let trial = 1; trial <= DEFAULT_TRIALS; trial++) {
		checkTrial(trial);
	}
});

test('shrunk fault 1: deletion beside replacement sharing base substring preserves replacement', () => {
	const base = 'Keep\n# Title\n';
	const ours = 'Keep\n';
	const theirs = 'Keep\n\nPrefix # Title\n';
	const result = mergeText(base, ours, theirs, IDS);
	assert(result.text.includes('Prefix # Title\n'), 'replacement line must remain whole');
	assert.equal(result.text, mergeText(base, theirs, ours, SWAPPED_IDS).text);
});

test('shrunk fault 2: deleting an item while the other side adds a continuation line conflicts cleanly', () => {
	const base = '- item one\n- item two\n';
	const ours = '- item two\n';
	const theirs = '- item one\n  continued detail\n- item two\n';
	const result = mergeText(base, ours, theirs, IDS);
	assert.equal(result.clean, false, 'continuation attached to deleted item must not be left orphaned');
	assert(result.text.includes('- item one\n  continued detail\n'));
	assert.equal(result.text, mergeText(base, theirs, ours, SWAPPED_IDS).text);
});

test('shrunk fault 3: inserting a line before a removed heading keeps line breaks intact', () => {
	const base = 'Para 1\n\n#### Heading\n\nPara 2\n';
	const ours = 'Para 1\n\nAdded paragraph.\n#### Heading\n\nPara 2\n';
	const theirs = 'Para 1\n\n\nPara 2\n';
	const result = mergeText(base, ours, theirs, IDS);
	assert.equal(result.clean, true);
	assert(!result.text.includes('#### Heading'));
	assert(splitLines(result.text).includes('Added paragraph.'));
	assert(splitLines(result.text).includes('Para 2'));
	assert.equal(result.text, mergeText(base, theirs, ours, SWAPPED_IDS).text);
});

test('shrunk fault 4: list-append refinement checks each side independently when trailing newline is absent', () => {
	const base = 'Sentence.\n';
	const ours = 'Sentence.\n  continuation\n- item A\n';
	const theirs = 'Sentence.\n- item B';
	const r1 = mergeText(base, ours, theirs, IDS);
	const r2 = mergeText(base, theirs, ours, SWAPPED_IDS);
	assert.equal(r1.clean, r2.clean);
	assert.equal(r1.text, r2.text);
	const f1 = mergeText(base, ours, theirs, FIXED_IDS);
	const f2 = mergeText(base, theirs, ours, FIXED_IDS);
	assert.equal(f1.clean, f2.clean);
});

test('shrunk fault 5: inline dash edit without trailing CRLF never splits onto a new line or mixes LF', () => {
	const base = '- [x] Task 1\r\n- [ ] Task 2';
	const ours = '  extra\r\n- [x] Task 1\r\n- [ ] Task 2 - tokA';
	const theirs = '- [x] Task 1\r\n- [ ] Task 2\r\n';
	const r1 = mergeText(base, ours, theirs, IDS);
	const r2 = mergeText(base, theirs, ours, SWAPPED_IDS);
	assert.equal(r1.clean, true);
	assert.equal(r1.text, '  extra\r\n- [x] Task 1\r\n- [ ] Task 2 - tokA\r\n');
	assert.equal(r1.text, r2.text);
	assert(!/(?<!\r)\n/.test(r1.text), 'CRLF note must not gain bare LF');
});

test('shrunk fault 6: removing trailing newline on one side while appending a line on the other keeps separate lines', () => {
	const base = '#### Heading\r\n- Item\r\n';
	const ours = '#### Heading\r\n- Item';
	const theirs = '| Cell 1 |\r\n- Item\r\n| Cell 2 |\r\n';
	const r1 = mergeText(base, ours, theirs, IDS);
	const r2 = mergeText(base, theirs, ours, SWAPPED_IDS);
	assert.equal(r1.clean, true);
	assert.equal(r1.text, r2.text);
	const lines = splitLines(r1.text);
	assert(lines.includes('| Cell 1 |'));
	assert(lines.includes('- Item'));
	assert(lines.includes('| Cell 2 |'));
});

test('shrunk fault 7: reordering items or paragraphs without trailing newline keeps edits on their own target', () => {
	const base = 'Paragraph 0.\n\nParagraph 1.\n\nParagraph 2.';
	const ours = 'Paragraph 0.\n\nParagraph 2.\n\nParagraph 1.';
	const theirs = 'Paragraph 0.\n\nParagraph 1.\n\nParagraph 2. EDITED';
	const r1 = mergeText(base, ours, theirs, IDS);
	const r2 = mergeText(base, theirs, ours, SWAPPED_IDS);
	assert.equal(r1.clean, true);
	assert.equal(r1.text, 'Paragraph 0.\n\nParagraph 2. EDITED\n\nParagraph 1.');
	assert.equal(r1.text, r2.text);
});

test('shrunk fault 8: moved paragraph or line beside multi-edit never grafts word edits onto the moved unit', () => {
	const base = 'Line 0 shared words.\nLine 1 shared words.\nLine 2 shared words.\nLine 3 shared words.\nLine 4 shared words.\n';
	const ours = 'Line 4 shared words.\nLine 1 shared words.\nLine 2 shared words.\nLine 3 shared words.\nLine 0 shared words.\n';
	const theirs = 'Line 0 shared words. EDIT0\nLine 1 shared words. EDIT1\nLine 2 shared words.\nLine 3 shared words.\nLine 4 shared words.\n';
	const result = mergeText(base, ours, theirs, IDS);
	assert(!result.text.includes('Line 4 shared words. EDIT0'), 'edit to Line 0 must never graft onto moved Line 4');
	assert(splitLines(result.text).includes('Line 4 shared words.'));
});

test('shrunk fault 9: whole-line replacement never merges at word level or absorbs another item tick', () => {
	const baseA = 'Read [guide](https://rapier.website) now.\n';
	const oursA = 'Prefix Read [guide](https://rapier.website) now.\n';
	const theirsA = '- Added replacement item';
	const resA = mergeText(baseA, oursA, theirsA, IDS);
	assert.equal(resA.clean, false);
	assert(splitLines(resA.text).includes('- Added replacement item'));

	const baseB = '- [ ] Original task 🟢';
	const oursB = '- [x] Original task 🟢';
	const theirsB = '- [ ] Unrelated new item 🚀';
	const resB = mergeText(baseB, oursB, theirsB, IDS);
	assert.equal(resB.clean, false);
	assert(!resB.text.includes('- [x] Unrelated new item 🚀'), 'tick must never land on unrelated replacement item');
	assert(splitLines(resB.text).includes('- [ ] Unrelated new item 🚀'));
});

test('shrunk fault 10: combining marks count as distinct words and non-overlapping deletions beside conflicts take effect', () => {
	const base = 'Read intro.\r\n> Quote anchor';
	const ours = 'Read intro.\r\n> Quote anchor\r\n  continuation A';
	const theirs = '- [ ] Replacement check\r\n> Quote anchor\r\nAdded paragraph B.';
	const res = mergeText(base, ours, theirs, IDS);
	assert(!splitLines(res.text).includes('Read intro.'), 'line deleted on one side and untouched on the other must be gone');
	assert(splitLines(res.text).includes('- [ ] Replacement check'));
	assert(splitLines(res.text).includes('> Quote anchor'));

	const baseF = 'author: Writer\n```js\nconst v = "granite";\n```\n';
	const oursF = 'author: Writer\n```js\n```\n';
	const theirsF = '```js\nconst v = "changed";\n```\n';
	const resF = mergeText(baseF, oursF, theirsF, IDS);
	assert(!splitLines(resF.text).includes('author: Writer'));
	assert.equal(inspectTextConflicts(resF.text).length, 1);

	const baseU = 'cafe and tea\n';
	const oursU = 'cafe\u0301 and tea\n';
	const theirsU = 'cafe and coffee\n';
	assert.equal(mergeText(baseU, oursU, theirsU, IDS).text, 'cafe\u0301 and coffee\n');
});

test('fewer needless conflicts: edits to different list items, table rows, front matter keys and paragraphs merge cleanly', () => {
	const looseBase = '- [ ] first\n\n- [ ] second\n';
	const looseA = '- [ ] first\n\n- [ ] second\n\n- [ ] added phone\n';
	const looseB = '- [ ] first\n\n- [ ] second\n\n- [ ] added laptop\n';
	const looseMerged = mergeText(looseBase, looseA, looseB, IDS);
	assert.equal(looseMerged.clean, true);
	assert(looseMerged.text.includes('- [ ] added laptop\n\n- [ ] added phone\n'));

	const dupListBase = '- [ ] milk\n- [ ] milk\n- [ ] bread\n- [ ] cheese\n';
	const dupListA = '- [ ] milk\n- [ ] bread\n- [ ] cheese\n';
	const dupListB = '- [ ] milk\n- [ ] milk\n- [ ] bread\n- [x] cheese\n';
	const dupListMerged = mergeText(dupListBase, dupListA, dupListB, IDS);
	assert.equal(dupListMerged.clean, true);
	assert.equal(dupListMerged.text, '- [ ] milk\n- [ ] bread\n- [x] cheese\n');

	const tableBase = 'Intro line\n| Item | Qty |\n| :--- | ---: |\n| Same | 1 |\n| Same | 1 |\n| Anchor | 2 |\n| Target | 3 |\n';
	const tableA = 'Intro line\n| Item | Qty |\n| :--- | ---: |\n| Same | 1 |\n| Anchor | 2 |\n| Target | 3 |\n| Added A | 4 |\n';
	const tableB = 'Intro line EDITED\n| Item | Qty |\n| :--- | ---: |\n| Same | 1 |\n| Same | 1 |\n| Anchor | 2 |\n| Target | 30 |\n| Added B | 5 |\n';
	const tableMerged = mergeText(tableBase, tableA, tableB, IDS);
	assert.equal(tableMerged.clean, true);
	assert(tableMerged.text.includes('Intro line EDITED\n'));
	assert(tableMerged.text.includes('| Target | 30 |\n'));
	assert(tableMerged.text.includes('| Added B | 5 |\n'));
	assert(tableMerged.text.includes('| Added A | 4 |\n'));

	const fmBase = '---\ntitle: Plan\nitems:\n  - one\n  - two\nstatus: draft\n---\n\nBody.\n';
	const fmA = '---\ntitle: Plan\nitems:\n  - one\nstatus: draft\ncolor: blue\n---\n\nBody.\n';
	const fmB = '---\ntitle: Plan\nitems:\n  - one\n  - two\nstatus: live\npinned: true\n---\n\nBody.\n';
	const fmMerged = mergeText(fmBase, fmA, fmB, IDS);
	assert.equal(fmMerged.clean, true);
	assert(!fmMerged.text.includes('  - two\n'));
	assert(fmMerged.text.includes('status: live\n'));
	assert(fmMerged.text.includes('color: blue\n'));
	assert(fmMerged.text.includes('pinned: true\n'));

	const fmSameKey = mergeText(
		'---\ntitle: Plan\n---\n',
		'---\ntitle: Plan\ncolor: blue\n---\n',
		'---\ntitle: Plan\ncolor: red\n---\n',
		IDS,
	);
	assert.equal(fmSameKey.clean, false, 'same front matter key added with different values must still conflict');

	const paraBase = 'Repeated note.\n\nRepeated note.\n\nMiddle anchor.\n\nClosing paragraph.';
	const paraA = 'Repeated note.\n\nMiddle anchor.\n\nClosing paragraph.';
	const paraB = 'Repeated note.\n\nRepeated note.\n\nMiddle anchor.\n\nClosing paragraph updated.';
	const paraMerged = mergeText(paraBase, paraA, paraB, IDS);
	assert.equal(paraMerged.clean, true);
	assert.equal(paraMerged.text, 'Repeated note.\n\nMiddle anchor.\n\nClosing paragraph updated.');
});
