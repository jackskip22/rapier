// Will: what an agent leaves alone in a document. SPDX-License-Identifier: MIT.
const OPENER = /^<!-- will\/1 (keep|append|edit)(?:: ((?:(?!-->).)*))? -->$/s;
const CLOSER = '<!-- /will -->';
const LINES = /(^|[\r\n])(?:(<!-- (?:will\/1|\/will) [^\r\n]*)|( {0,3})(`{3,}(?=[^`\r\n]*(?:[\r\n]|$))|~{3,})([^\r\n]*))/g;

export function willMarkerOf(line) {
	const content = String(line ?? ''), opener = OPENER.exec(content);
	return opener ? {kind: 'open', law: opener[1], intent: opener[2] || null, content} : content === CLOSER ? {kind: 'close', law: '', intent: null, content} : null;
}

function marksIn(source) {
	const marks = [];
	let code = null;
	for (const {index, 1: before, 2: content, 3: indent, 4: fence, 5: rest} of source.matchAll(LINES)) {
		const mark = content && willMarkerOf(content);
		if (mark) marks.push({...mark, start: index + before.length, contentEnd: index + before.length + content.length});
		else if (!fence) continue;
		else if (!code) { if (!indent) code = {fence, from: marks.length}; }
		else if (fence.startsWith(code.fence) && !rest.trim()) { marks.length = code.from; code = null; }
	}
	return marks;
}
export const hasWillMarkers = text => marksIn(String(text ?? '')).length > 0;

export function parseWill(text) {
	const source = String(text ?? ''), will = {present: false, fault: '', faults: [], blocks: [], markers: [], regions: [], text: source};
	let open = null, line = 0, counted = 0;
	const fault = at => will.faults.push({mode: 'unpaired_marker', line: at.line, start: at.start, end: at.end});
	for (const mark of marksIn(source)) {
		const {start, contentEnd} = mark, end = contentEnd + /^(?:\r\n|\r|\n)?/.exec(source.slice(contentEnd, contentEnd + 2))[0].length;
		if (mark.kind === 'close' && !open) continue;
		line += (source.slice(counted, start).match(/\r\n|\r|\n/g) || []).length;
		counted = start;
		const marker = {...mark, line, end};
		will.present = true;
		will.blocks.push({start, end});
		if (mark.kind === 'close') {
			will.markers.push(open, marker);
			will.regions.push({index: will.regions.length, law: open.law, intent: open.intent,
				openerStart: open.start, openerEnd: open.end, openerContentEnd: open.contentEnd,
				closerStart: start, closerEnd: end, start: open.end, end: start});
			open = null;
		} else if (open) fault(marker);
		else open = marker;
	}
	if (open) fault(open);
	will.faults.sort((a, b) => a.start - b.start);
	will.fault = will.faults[0]?.mode || '';
	return will;
}

export const stripOneTerminator = text => text.replace(/(?:\r\n|\r|\n)$/, '');
const adds = (was, now) => stripOneTerminator(now).startsWith(stripOneTerminator(was));
const overlaps = (start, end, from, to) => start === end ? start > from && start < to : start < to && from < end;

export function willRegionsIn(will, start, end) {
	return will.regions.filter(region => start === end ? start >= region.start && start <= region.end : overlaps(start, end, region.start, region.end));
}

export function willSpliceRefusal(will, start, end, inserted) {
	if (will.faults.length) return {law: 'keep', rule: 'before_faulted', faults: will.faults.slice(0, 4).map(({mode, line}) => ({mode, line}))};
	const marked = will.regions.find(region => overlaps(start, end, region.openerStart, region.openerEnd) || overlaps(start, end, region.closerStart, region.closerEnd));
	if (marked) return {law: marked.law, rule: 'marker_span_touched', region: marked.index};
	for (const region of willRegionsIn(will, start, end)) {
		if (region.law === 'edit') continue;
		if (region.law === 'append' && start >= region.start && end <= region.end &&
			adds(will.text.slice(region.start, region.end), will.text.slice(region.start, start) + inserted + will.text.slice(end, region.end))) continue;
		return {law: region.law, rule: 'law_violated', region: region.index};
	}
	return null;
}

export function willGovern(will, start, end) {
	if (will.faults.length || willSpliceRefusal(will, start, end, '')?.rule === 'marker_span_touched') return 'keep';
	const laws = willRegionsIn(will, start, end).map(region => region.law);
	return laws.includes('keep') ? 'keep' : laws.includes('append') ? 'append' : 'edit';
}

export function willOffsetBefore(rows, offset) {
	for (let index = rows.length - 1; index >= 0 && offset >= 0; index--) {
		const {pos, removed, inserted} = rows[index];
		if (offset >= pos) offset = offset >= pos + inserted.length ? offset - inserted.length + removed.length : -1;
	}
	return offset;
}

function applied(text, rows) {
	for (const {pos, removed, inserted} of rows) {
		if (!Number.isSafeInteger(pos) || pos < 0 || typeof inserted !== 'string' || typeof removed !== 'string' ||
			text.slice(pos, pos + removed.length) !== removed || pos + removed.length > text.length) return null;
		text = text.slice(0, pos) + inserted + text.slice(pos + removed.length);
	}
	return text;
}

function takesBack(restores, beforeText, region, now) {
	if (typeof restores?.initialSource !== 'string' || !Array.isArray(restores.records)) return false;
	const undone = new Set(restores.selected), roots = new Map(), steps = [];
	let text = restores.initialSource;
	for (const record of restores.records) {
		const act = record.transaction || record, after = applied(text, record.splices);
		if (after === null) return false;
		roots.set(act.id, roots.get(act.reverts || act.reapplies || act.sourceTransactionId) || act.id);
		steps.push({by: roots.get(act.id), rows: record.splices, before: text});
		text = after;
	}
	if (text !== beforeText) return false;
	const past = [{text: beforeText.slice(region.start, region.end)}];
	let from = region.start, to = region.end;
	for (const {by, rows, before} of steps.reverse()) {
		from = willOffsetBefore(rows, from - 1) + 1;
		to = willOffsetBefore(rows, to);
		if (!from || to < from) break;
		const was = before.slice(from, to);
		if (was === past[0].text) continue;
		past[0].by = by;
		past.unshift({text: was});
	}
	let writers = Array(past[0].text.length).fill('');
	for (let index = 1; index < past.length; index++) {
		const was = past[index - 1].text, {text: is, by} = past[index], most = Math.min(was.length, is.length);
		let head = 0, tail = 0;
		if (adds(was, is)) head = stripOneTerminator(was).length;
		else {
			while (head < most && was[head] === is[head]) head++;
			while (tail < most - head && was.at(-1 - tail) === is.at(-1 - tail)) tail++;
		}
		writers = [...writers.slice(0, head), ...Array(is.length - head - tail).fill(by), ...writers.slice(was.length - tail)];
	}
	const body = past.at(-1).text;
	return adds(now, body) && writers.slice(body.startsWith(now) ? now.length : stripOneTerminator(now).length, stripOneTerminator(body).length).every(by => undone.has(by));
}

export function willTransition(beforeText, afterText, splices, markerSplices = splices, {restores = null, restored = null} = {}) {
	const before = parseWill(beforeText), after = parseWill(afterText);
	if (!before.present && !after.present) return null;
	const whole = {start: 0, end: beforeText.length}, faults = will => will.faults.slice(0, 4).map(({mode, line}) => ({mode, line}));
	if (before.faults.length) return {law: 'keep', rule: 'before_faulted', faults: faults(before), ...whole};
	const refuse = (region, rule, extra) => ({law: region.law, rule, region: region.index, ...extra, start: region.start, end: region.end});
	const marks = before.regions.flatMap(region => [[region, region.openerStart, region.openerEnd], [region, region.closerStart, region.closerEnd]]);
	for (const mark of marks) for (const [index, {pos, removed, inserted}] of splices.entries()) {
		const end = pos + removed.length, shift = inserted.length - removed.length;
		if (overlaps(pos, end, mark[1], mark[2])) return refuse(mark[0], 'marker_span_touched', {editIndex: index});
		if (end <= mark[1]) { mark[1] += shift; mark[2] += shift; }
	}
	if (after.faults.length) return {law: 'keep', rule: 'result_faulted', faults: faults(after), ...whole};
	if (before.markers.length !== after.markers.length || before.markers.some((marker, index) => {
		const next = after.markers[index];
		return beforeText.slice(marker.start, marker.end) !== afterText.slice(next.start, next.end) ||
			willOffsetBefore(markerSplices, next.start) !== marker.start || willOffsetBefore(markerSplices, next.end - 1) !== marker.end - 1;
	})) return {law: 'keep', rule: 'marker_sequence_mismatch', ...whole};
	for (const region of before.regions) {
		const next = after.regions[region.index], was = beforeText.slice(region.start, region.end), now = afterText.slice(next.start, next.end);
		if (region.law === 'edit' || was === now || region.law === 'append' && adds(was, now)) continue;
		if (region.law !== 'append' || !takesBack(restores, beforeText, region, now)) return refuse(region, 'law_violated');
		restored?.set(region.index, stripOneTerminator(now).length);
	}
	return null;
}

export function evaluateWill(beforeText, splices, options) {
	const afterText = typeof beforeText === 'string' && Array.isArray(splices) ? applied(beforeText, splices) : null;
	if (afterText === null || !beforeText.isWellFormed() || !afterText.isWellFormed()) return {outcome: 'invalid', reason: 'precondition'};
	const refusal = splices.length && willTransition(beforeText, afterText, splices, splices, options);
	return refusal ? {outcome: 'refused', reason: 'document_law', ...refusal} : {outcome: 'applied'};
}
