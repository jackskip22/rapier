// Rapier Will/1 grammar and range laws. SPDX-License-Identifier: MIT.
const _RAPIER_WILL_INTENT_LIMIT = 512;

const _RAPIER_WILL_LAWS = Object.freeze({ edit: true, append: true, keep: true });
const _RAPIER_WILL_OPENER_PREFIX = '<!-- will/';
const _RAPIER_WILL_CLOSER_PREFIX = '<!-- /will';
const _RAPIER_WILL_CLOSER_EXACT = '<!-- /will -->';
const _RAPIER_WILL_CLOSE_SUFFIX = ' -->';
const _RAPIER_WILL_UNSPACED_OPENER = '<!--will/';
const _RAPIER_WILL_UNSPACED_CLOSER = '<!--/will';

function hasWillMarkers(text) {
	return /(?:^|[\r\n])<!-- ?(?:will\/|\/will)/.test(String(text == null ? '' : text));
}

function _rapierWillMarkerOf(content) {
	const line = String(content == null ? '' : content);
	if (line.startsWith(_RAPIER_WILL_CLOSER_PREFIX)) {
		if (line !== _RAPIER_WILL_CLOSER_EXACT) {
			return { kind: 'near', fault: 'malformed_marker', law: '', intent: null, content: line };
		}
		return { kind: 'close', law: '', intent: null, content: line };
	}
	if (!line.startsWith(_RAPIER_WILL_OPENER_PREFIX)) {
		if (line.startsWith(_RAPIER_WILL_UNSPACED_OPENER) || line.startsWith(_RAPIER_WILL_UNSPACED_CLOSER)) {
			return { kind: 'near', fault: 'malformed_marker', law: '', intent: null, content: line };
		}
		return null;
	}
	const near = fault => ({ kind: 'near', fault, law: '', intent: null, content: line });
	const afterPrefix = line.slice(_RAPIER_WILL_OPENER_PREFIX.length);
	const versionGap = afterPrefix.indexOf(' ');
	if ((versionGap < 0 ? afterPrefix : afterPrefix.slice(0, versionGap)) !== '1') return near('unknown_version');
	if (!line.endsWith(_RAPIER_WILL_CLOSE_SUFFIX)) return near('malformed_marker');
	const middle = line.slice(_RAPIER_WILL_OPENER_PREFIX.length,
		line.length - _RAPIER_WILL_CLOSE_SUFFIX.length);
	const gap = middle.indexOf(' ');
	if (gap < 0) return near('malformed_marker');
	const rest = middle.slice(gap + 1);
	const word = (/^[^:\s]*/.exec(rest))[0];
	if (!word) return near('malformed_marker');
	let intent;
	if (rest === word) intent = null;
	else if (rest.startsWith(word + ': ')) intent = rest.slice(word.length + 2);
	else return near('malformed_marker');
	if (!Object.hasOwn(_RAPIER_WILL_LAWS, word)) return near('unknown_law');
	if (intent !== null) {
		if (!intent.length || intent.indexOf('--') >= 0) return near('malformed_marker');
		if ([...intent].length > _RAPIER_WILL_INTENT_LIMIT) return near('intent_over_bound');
	}
	return { kind: 'open', law: word, intent, content: line };
}

function _rapierWillParse(text) {
	const source = String(text == null ? '' : text);
	const will = {
		present: false, fault: '', faults: [], blocks: [], markers: [], regions: [], text: source,
	};
	if (!hasWillMarkers(source)) return will;
	let open = null;
	for (let index = 0, start = 0; start <= source.length; index++) {
		let contentEnd = start;
		while (contentEnd < source.length && source.charCodeAt(contentEnd) !== 13 && source.charCodeAt(contentEnd) !== 10) contentEnd++;
		let lineEnd = contentEnd;
		if (lineEnd < source.length) {
			lineEnd++;
			if (source.charCodeAt(contentEnd) === 13 && source.charCodeAt(lineEnd) === 10) lineEnd++;
		}
		const row = { start, contentEnd, lineEnd };
		start = contentEnd < source.length ? lineEnd : source.length + 1;
		const marker = _rapierWillMarkerOf(source.slice(row.start, row.contentEnd));
		if (!marker) continue;
		will.present = true;
		will.blocks.push({ start: row.start, end: row.lineEnd });
		const stamped = {
			...marker, line: index, start: row.start, end: row.lineEnd, contentEnd: row.contentEnd,
		};
		if (marker.kind === 'near') {
			will.faults.push({ mode: marker.fault, line: index, start: row.start, end: row.lineEnd });
			continue;
		}
		if (marker.kind === 'close') {
			if (!open) {
				will.faults.push({ mode: 'unpaired_marker', line: index, start: row.start, end: row.lineEnd });
				continue;
			}
			will.markers.push(open, stamped);
			will.regions.push({
				index: will.regions.length, law: open.law, intent: open.intent,
				openerLine: open.line, openerStart: open.start, openerEnd: open.end,
				openerContentEnd: open.contentEnd,
				closerLine: index, closerStart: stamped.start, closerEnd: stamped.end,
				start: open.end, end: stamped.start,
			});
			open = null;
			continue;
		}
		if (open) {
			will.faults.push({ mode: 'unpaired_marker', line: index, start: row.start, end: row.lineEnd });
			continue;
		}
		open = stamped;
	}
	if (open) will.faults.push({ mode: 'unpaired_marker', line: open.line, start: open.start, end: open.end });
	will.faults.sort((a, b) => a.start - b.start);
	will.fault = will.faults.length ? will.faults[0].mode : '';
	return will;
}

function _rapierWillRegionsIn(will, start, end) {
	const found = [];
	for (const region of will.regions) {
		const touches = start === end
			? start >= region.start && start <= region.end
			: start < region.end && region.start < end;
		if (touches) found.push(region);
	}
	return found;
}

function _rapierWillTouchesMarker(will, start, end) {
	const touches = (from, to) => start === end
		? start > from && start < to
		: start < to && from < end;
	for (const region of will.regions) {
		if (touches(region.openerStart, region.openerEnd) ||
				touches(region.closerStart, region.closerEnd)) return region;
	}
	for (const block of will.blocks) if (touches(block.start, block.end)) return { law: 'keep' };
	return null;
}

function _rapierWillGovern(will, start, end) {
	if (will.faults.length) return 'keep';
	if (_rapierWillTouchesMarker(will, start, end)) return 'keep';
	let law = 'edit';
	for (const region of _rapierWillRegionsIn(will, start, end)) {
		if (region.law === 'keep') return 'keep';
		if (region.law === 'append') law = 'append';
	}
	return law;
}

function _rapierWillIntentOf(will, start, end) {
	if (!will.present || will.faults.length) return '';
	const found = _rapierWillRegionsIn(will, start, end);
	if (found.length !== 1) return '';
	const region = found[0];
	return region.intent && start >= region.start && end <= region.end ? region.intent : '';
}

function _rapierWillTerminatorWidth(last, prior) {
	if (last === 10) return prior === 13 ? 2 : 1;
	if (last === 13) return 1;
	return 0;
}

function _rapierWillStripOneTerminator(text) {
	const end = text.length;
	return end ? text.slice(0, end - _rapierWillTerminatorWidth(
		text.charCodeAt(end - 1), end >= 2 ? text.charCodeAt(end - 2) : -1)) : text;
}

export function willOffsetBefore(rows, offset) {
	for (let index = rows.length - 1; index >= 0 && offset >= 0; index--) {
		const {pos, removed, inserted} = rows[index];
		if (offset >= pos) offset = offset >= pos + inserted.length ? offset - inserted.length + removed.length : -1;
	}
	return offset;
}

function _rapierWillApply(source, rows) {
	if (typeof source !== 'string' || !Array.isArray(rows)) return null;
	let text = source;
	for (const row of rows) {
		if (!row || !Number.isSafeInteger(row.pos) || row.pos < 0 || Object.is(row.pos, -0) ||
			typeof row.removed !== 'string' || typeof row.inserted !== 'string') return null;
		const end = row.pos + row.removed.length;
		if (end > text.length || text.slice(row.pos, end) !== row.removed) return null;
		text = text.slice(0, row.pos) + row.inserted + text.slice(end);
	}
	return text;
}

function _rapierWillDecomposeSplice(row) {
	if (row.removed === row.inserted) return [];
	if (!row.removed || !row.inserted) return [row];
	const left = row.removed.match(/[^\r\n]+|\r\n|\r|\n/g) || [];
	const right = row.inserted.match(/[^\r\n]+|\r\n|\r|\n/g) || [];
	let head = 0, lEnd = left.length, rEnd = right.length, leadChars = 0;
	while (head < lEnd && head < rEnd && left[head] === right[head]) { leadChars += left[head].length; head++; }
	while (lEnd > head && rEnd > head && left[lEnd - 1] === right[rEnd - 1]) { lEnd--; rEnd--; }
	const a = left.slice(head, lEnd), b = right.slice(head, rEnd);
	if (a.length > 128 || b.length > 128) {
		const removed = a.join(''), inserted = b.join('');
		return removed === inserted ? [] : [{pos: row.pos + leadChars, removed, inserted}];
	}
	const dp = Array.from({length: a.length + 1}, () => new Int32Array(b.length + 1));
	for (let i = a.length - 1; i >= 0; i--) {
		for (let j = b.length - 1; j >= 0; j--) {
			dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
		}
	}
	const edits = [];
	let i = 0, j = 0, at = row.pos + leadChars, rem = '', ins = '';
	const flush = () => {
		if (rem !== ins) edits.push({pos: at, removed: rem, inserted: ins});
		at += ins.length;
		rem = ''; ins = '';
	};
	while (i < a.length || j < b.length) {
		if (i < a.length && j < b.length && a[i] === b[j]) {
			flush();
			at += a[i].length;
			i++; j++;
		} else if (j < b.length && (i === a.length || dp[i][j + 1] >= dp[i + 1][j])) {
			ins += b[j++];
		} else {
			rem += a[i++];
		}
	}
	flush();
	return edits;
}

function _rapierWillDecomposeSplices(rows) {
	const out = [];
	for (const row of rows) out.push(..._rapierWillDecomposeSplice(row));
	return out;
}

function _rapierWillJournal(restores, beforeText) {
	if (!restores || typeof restores !== 'object' || Array.isArray(restores)) return null;
	const {initialSource, records, selected: rawSelected} = restores;
	if (typeof initialSource !== 'string' || !Array.isArray(records) ||
		!rawSelected || typeof rawSelected[Symbol.iterator] !== 'function') return null;
	const selected = new Set(rawSelected);
	if (!selected.size || [...selected].some(id => typeof id !== 'string' || !id)) return null;
	const byId = new Map(), pictures = new Set(), lastUndo = new Map(), steps = [];
	const activeAt = count => {
		const blockers = new Map(), active = new Set();
		for (let index = count - 1; index >= 0; index--) {
			const step = steps[index], on = !(blockers.get(step.id) > 0);
			if (on) for (const ref of step.refs) blockers.set(ref, (blockers.get(ref) || 0) + 1);
			if (on && !pictures.has(step.id)) active.add(step.id);
		}
		return active;
	};
	let current = initialSource;
	for (let index = 0; index < records.length; index++) {
		const record = records[index], tx = record?.transaction || record, id = tx?.id, rows = record?.splices;
		if (typeof id !== 'string' || !id || byId.has(id) || !Array.isArray(rows) || (tx.reverts && tx.reapplies)) return null;
		const supplied = tx.sourceTransactionIds || (tx.sourceTransactionId ? [tx.sourceTransactionId] : []);
		if (!Array.isArray(supplied) || new Set(supplied).size !== supplied.length) return null;
		let refs = supplied;
		if (tx.operation === 'document.finish-picture' && tx.sourceTransactionId) {
			if (!byId.has(tx.sourceTransactionId)) return null;
			pictures.add(id);
			refs = [];
		} else if (tx.reverts) {
			if (!byId.has(tx.reverts) || (supplied.length && (supplied.length !== 1 || supplied[0] !== tx.reverts))) return null;
			refs = [tx.reverts];
		} else if (tx.reapplies) {
			if (!byId.has(tx.reapplies) || (supplied.length && (supplied.length !== 1 || supplied[0] !== tx.reapplies))) return null;
			const live = activeAt(steps.length);
			const undo = (lastUndo.get(tx.reapplies) || []).findLast(candidate => live.has(candidate));
			if (!undo) return null;
			refs = [undo];
		}
		if (refs.some(ref => typeof ref !== 'string' || !byId.has(ref) || pictures.has(ref))) return null;
		const after = _rapierWillApply(current, rows);
		if (after === null) return null;
		byId.set(id, index);
		if (tx.reverts) {
			if (!lastUndo.has(tx.reverts)) lastUndo.set(tx.reverts, []);
			lastUndo.get(tx.reverts).push(id);
		}
		steps.push({id, rows, refs, before: current, after});
		current = after;
	}
	if (current !== beforeText) return null;
	const activeWith = extra => {
		const blockers = new Map(), active = new Set();
		for (const ref of extra) blockers.set(ref, (blockers.get(ref) || 0) + 1);
		for (let index = steps.length - 1; index >= 0; index--) {
			const step = steps[index], on = !(blockers.get(step.id) > 0);
			if (on) for (const ref of step.refs) blockers.set(ref, (blockers.get(ref) || 0) + 1);
			if (on && !pictures.has(step.id)) active.add(step.id);
		}
		return active;
	};
	const activeBefore = activeWith([]);
	if ([...selected].some(id => !byId.has(id) || !activeBefore.has(id))) return null;
	const activeAfter = activeWith(selected);
	const undone = new Set();
	for (let index = 0; index < steps.length; index++) {
		if (activeBefore.has(steps[index].id) && !activeAfter.has(steps[index].id)) undone.add(index);
	}
	return undone.size ? {initialSource, steps, undone} : null;
}

function _rapierWillSplitPiece(piece, at) {
	const leftText = piece.text.slice(0, at), rightText = piece.text.slice(at);
	const rightOwnsPrior = Boolean(piece.prior) && rightText.endsWith(piece.prior);
	return [
		{text: leftText, step: piece.step, prior: rightOwnsPrior ? '' : piece.prior},
		{text: rightText, step: piece.step, prior: rightOwnsPrior ? piece.prior : ''},
	];
}

function _rapierWillSplicePieces(pieces, pos, removedLen, inserted, step, undone) {
	let offset = 0;
	for (let index = 0; index < pieces.length; index++) {
		const row = pieces[index];
		if (!row.text.length) continue;
		const end = offset + row.text.length;
		if (pos > offset && pos < end) {
			pieces.splice(index, 1, ..._rapierWillSplitPiece(row, pos - offset));
			break;
		}
		offset = end;
	}
	const targetEnd = pos + removedLen;
	offset = 0;
	for (let index = 0; index < pieces.length; index++) {
		const row = pieces[index];
		if (!row.text.length) continue;
		const end = offset + row.text.length;
		if (targetEnd > offset && targetEnd < end) {
			pieces.splice(index, 1, ..._rapierWillSplitPiece(row, targetEnd - offset));
			break;
		}
		offset = end;
	}
	offset = 0;
	let first = pieces.length, last = pieces.length;
	for (let index = 0; index < pieces.length; index++) {
		const row = pieces[index], end = offset + row.text.length;
		if (removedLen === 0) {
			if (offset === pos) { first = last = index; break; }
		} else {
			if (first === pieces.length && (row.text.length ? offset >= pos : offset > pos)) first = index;
			if (row.text.length ? end <= targetEnd : offset < targetEnd) last = index + 1;
		}
		offset = end;
	}
	if (first > last) last = first;
	let prior = '';
	for (let index = first; index < last; index++) {
		const row = pieces[index];
		prior += undone.has(row.step) ? row.prior : row.text;
	}
	const isUndone = undone.has(step);
	const next = inserted.length || (isUndone && prior.length)
		? [{text: inserted, step, prior: isUndone ? prior : ''}] : [];
	pieces.splice(first, last - first, ...next);
}

function _rapierWillCanonicalStepRows(step, beforeSpan, afterSpan) {
	if (!beforeSpan.marked || !afterSpan.marked) return _rapierWillDecomposeSplices(step.rows);
	const was = step.before.slice(beforeSpan.from, beforeSpan.to);
	const now = step.after.slice(afterSpan.from, afterSpan.to);
	const kept = _rapierWillStripOneTerminator(was);
	if (was === now || !_rapierWillStripOneTerminator(now).startsWith(kept)) return _rapierWillDecomposeSplices(step.rows);
	const beforeRows = [], afterRows = [];
	let curOpStart = beforeSpan.opStart, curFrom = beforeSpan.from, curTo = beforeSpan.to, curClEnd = beforeSpan.clEnd;
	for (const row of step.rows) {
		const end = row.pos + row.removed.length, delta = row.inserted.length - row.removed.length;
		if (end <= curOpStart) {
			beforeRows.push(row);
			curOpStart += delta; curFrom += delta; curTo += delta; curClEnd += delta;
		} else if (row.pos >= curClEnd) {
			afterRows.push(row);
		} else if (row.pos >= curFrom && end <= curTo) {
			curTo += delta; curClEnd += delta;
		} else {
			return _rapierWillDecomposeSplices(step.rows);
		}
	}
	const appendRow = {pos: afterSpan.from + kept.length, removed: was.slice(kept.length), inserted: now.slice(kept.length)};
	return [...beforeRows, appendRow, ...afterRows];
}

function _rapierWillRestores(journal, region, next, beforeText, afterText) {
	if (!journal || region.law !== 'append') return null;
	const {initialSource, steps, undone} = journal;
	const spans = new Array(steps.length + 1);
	spans[steps.length] = {
		opStart: region.openerStart, from: region.start, to: region.end, clEnd: region.closerEnd, marked: true,
	};
	for (let index = steps.length - 1; index >= 0; index--) {
		const step = steps[index], cur = spans[index + 1];
		if (cur.marked) {
			const o0 = willOffsetBefore(step.rows, cur.opStart), o1 = willOffsetBefore(step.rows, cur.from - 1) + 1;
			const c0 = willOffsetBefore(step.rows, cur.to), c1 = willOffsetBefore(step.rows, cur.clEnd - 1) + 1;
			if (cur.from > cur.opStart && cur.clEnd > cur.to && o0 >= 0 && o1 - o0 === cur.from - cur.opStart &&
				c0 >= o1 && c1 - c0 === cur.clEnd - cur.to &&
				step.before.slice(o0, o1) === step.after.slice(cur.opStart, cur.from) &&
				step.before.slice(c0, c1) === step.after.slice(cur.to, cur.clEnd)) {
				spans[index] = {opStart: o0, from: o1, to: c0, clEnd: c1, marked: true};
				continue;
			}
			if (undone.has(index)) return null;
		}
		const rows = _rapierWillDecomposeSplices(step.rows);
		let from = cur.from, to = cur.to;
		for (let at = rows.length - 1; at >= 0; at--) {
			const s = rows[at], sStart = s.pos, sEnd = s.pos + s.inserted.length, delta = s.inserted.length - s.removed.length;
			if (sEnd <= from) { from -= delta; to -= delta; }
			else if (sStart < to) {
				from = Math.min(from, sStart);
				to = Math.max(sStart + s.removed.length, to - delta);
			}
		}
		spans[index] = {opStart: from, from, to, clEnd: to, marked: false};
	}
	const pieces = initialSource.length ? [{text: initialSource, step: -1, prior: ''}] : [];
	for (let index = 0; index < steps.length; index++) {
		const rows = _rapierWillCanonicalStepRows(steps[index], spans[index], spans[index + 1]);
		for (const row of rows) _rapierWillSplicePieces(pieces, row.pos, row.removed.length, row.inserted, index, undone);
	}
	let offset = 0;
	for (let index = 0; index < pieces.length; index++) {
		const row = pieces[index];
		if (!row.text.length) continue;
		const end = offset + row.text.length;
		if (region.start > offset && region.start < end) {
			pieces.splice(index, 1, ..._rapierWillSplitPiece(row, region.start - offset));
			break;
		}
		offset = end;
	}
	offset = 0;
	for (let index = 0; index < pieces.length; index++) {
		const row = pieces[index];
		if (!row.text.length) continue;
		const end = offset + row.text.length;
		if (region.end > offset && region.end < end) {
			pieces.splice(index, 1, ..._rapierWillSplitPiece(row, region.end - offset));
			break;
		}
		offset = end;
	}
	offset = 0;
	let openerEndIdx = -1, closerStartIdx = pieces.length;
	for (let index = 0; index < pieces.length; index++) {
		const row = pieces[index], end = offset + row.text.length;
		if (row.text.length && end === region.start) openerEndIdx = index + 1;
		if (row.text.length && offset === region.end && closerStartIdx === pieces.length) closerStartIdx = index;
		offset = end;
	}
	if (openerEndIdx < 0 || closerStartIdx < openerEndIdx) return null;
	const regionPieces = pieces.slice(openerEndIdx, closerStartIdx);
	const was = beforeText.slice(region.start, region.end), now = afterText.slice(next.start, next.end);
	const bodyLen = _rapierWillStripOneTerminator(was).length;
	let localOffset = 0, firstUndoneOffset = null, expectedNow = '';
	for (const row of regionPieces) {
		const isUndone = undone.has(row.step);
		if (isUndone && firstUndoneOffset === null && (row.text.length || row.prior.length)) firstUndoneOffset = localOffset;
		if (firstUndoneOffset !== null && !isUndone && row.text.length) {
			const overlapEnd = Math.min(localOffset + row.text.length, bodyLen);
			if (overlapEnd > localOffset) return null;
		}
		expectedNow += isUndone ? row.prior : row.text;
		localOffset += row.text.length;
	}
	if (firstUndoneOffset === null || localOffset !== was.length || now !== expectedNow) return null;
	return [{
		pos: region.start + firstUndoneOffset,
		removed: was.slice(firstUndoneOffset),
		inserted: now.slice(firstUndoneOffset),
	}];
}

export function willTransition(beforeText, afterText, splices, markerSplices = splices, {restores = null, restored = null} = {}) {
	const before = _rapierWillParse(beforeText), after = _rapierWillParse(afterText);
	if (!before.present && !after.present) return null;
	const bounds = region => ({start: region.start, end: region.end});
	const faults = will => will.faults.slice(0, 4).map(({mode, line}) => ({mode, line}));
	if (before.faults.length) return {law: 'keep', rule: 'before_faulted', faults: faults(before), start: 0, end: beforeText.length};
	for (const region of before.regions) {
		const markers = [[region.openerStart, region.openerEnd], [region.closerStart, region.closerEnd]];
		for (let index = 0; index < splices.length; index++) {
			const row = splices[index], end = row.pos + row.removed.length;
			for (const marker of markers) {
				if (row.removed.length ? row.pos < marker[1] && marker[0] < end : row.pos > marker[0] && row.pos < marker[1])
					return {law: region.law, rule: 'marker_span_touched', editIndex: index, region: region.index, ...bounds(region)};
				if (end <= marker[0]) { const shift = row.inserted.length - row.removed.length; marker[0] += shift; marker[1] += shift; }
			}
		}
	}
	if (after.faults.length) return {law: 'keep', rule: 'result_faulted', faults: faults(after), start: 0, end: beforeText.length};
	if (before.markers.length !== after.markers.length || before.markers.some((marker, index) => {
		const next = after.markers[index];
		return marker.kind !== next.kind || beforeText.slice(marker.start, marker.end) !== afterText.slice(next.start, next.end) ||
			willOffsetBefore(markerSplices, next.start) !== marker.start || willOffsetBefore(markerSplices, next.end - 1) !== marker.end - 1;
	})) return {law: 'keep', rule: 'marker_sequence_mismatch', start: 0, end: beforeText.length};
	let journal;
	for (const region of before.regions) {
		const was = beforeText.slice(region.start, region.end), next = after.regions[region.index], now = afterText.slice(next.start, next.end);
		if (region.law === 'keep' && was !== now)
			return {law: region.law, rule: 'law_violated', region: region.index, ...bounds(region)};
		if (region.law !== 'append' || _rapierWillStripOneTerminator(now).startsWith(_rapierWillStripOneTerminator(was))) continue;
		if (journal === undefined) {
			journal = _rapierWillApply(beforeText, markerSplices) === afterText ? _rapierWillJournal(restores, beforeText) : null;
		}
		const reaching = _rapierWillRestores(journal, region, next, beforeText, afterText);
		if (!reaching) return {law: region.law, rule: 'law_violated', region: region.index, ...bounds(region)};
		restored?.set(region.index, reaching);
	}
	return null;
}

export function evaluateWill(beforeText, splices, {restores = null} = {}) {
	const invalid = rule => ({outcome: 'invalid', reason: 'precondition', rule});
	if (typeof beforeText !== 'string' || !beforeText.isWellFormed()) return invalid('invalid_unicode');
	if (!Array.isArray(splices)) return invalid('malformed_splice');
	const boundary = (text, at) => !(at > 0 && at < text.length &&
		(text.charCodeAt(at - 1) & 0xfc00) === 0xd800 && (text.charCodeAt(at) & 0xfc00) === 0xdc00);
	let afterText = beforeText;
	for (const row of splices) {
		if (!row || !Number.isSafeInteger(row.pos) || row.pos < 0 || Object.is(row.pos, -0) ||
			typeof row.removed !== 'string' || typeof row.inserted !== 'string' ||
			!row.removed.isWellFormed() || !row.inserted.isWellFormed()) return invalid('malformed_splice');
		const end = row.pos + row.removed.length;
		if (end > afterText.length || !boundary(afterText, row.pos) || !boundary(afterText, end)) return invalid('out_of_range_splice');
		if (afterText.slice(row.pos, end) !== row.removed) return invalid('source_mismatch');
		afterText = afterText.slice(0, row.pos) + row.inserted + afterText.slice(end);
	}
	const refusal = splices.length && willTransition(beforeText, afterText, splices, splices, {restores});
	return refusal ? {outcome: 'refused', reason: 'document_law', ...refusal} : {outcome: 'applied'};
}

export { hasWillMarkers, _rapierWillParse as parseWill, _rapierWillMarkerOf as willMarkerOf, _rapierWillRegionsIn as willRegionsIn, _rapierWillTouchesMarker as willTouchesMarker, _rapierWillGovern as willGovern, _rapierWillIntentOf as willIntentOf, _rapierWillStripOneTerminator as stripOneTerminator, _rapierWillTerminatorWidth as terminatorWidth };
