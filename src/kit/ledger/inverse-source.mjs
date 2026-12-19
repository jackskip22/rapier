// SPDX-License-Identifier: MIT
import {_rapierTransformSplices, _rapierHistoryEffects} from './journal-records.mjs';
import {HistorySource} from './source.mjs';
import {authoredPlacements} from './authored-origin.mjs';
import {canonicalJSON} from './data.mjs';
import {diff} from '../../packages/rapier-diff/index.mjs';

const historyFailure = reason => ({ok: false, reason});
let historyGraphemes;
const historyClusterStart = (source, at) => {
	if (at <= 0 || at >= source.length) return at;
	if (source.charCodeAt(at - 1) === 0x0D && source.charCodeAt(at) === 0x0A) return at - 1;
	if ((source.charCodeAt(at - 1) & 0xFC00) === 0xD800 && (source.charCodeAt(at) & 0xFC00) === 0xDC00) return at - 1;
	if (source.charCodeAt(at - 1) < 0x80 && source.charCodeAt(at) < 0x80) return at;
	const lo = Math.max(0, at - 32), hi = Math.min(source.length, at + 32);
	const hit = (historyGraphemes ||= new Intl.Segmenter(undefined, {granularity: 'grapheme'})).segment(source.slice(lo, hi)).containing(at - lo);
	return hit && lo + hit.index < at ? lo + hit.index : at;
};
const historyClusterEnd = (source, at) => {
	if (at <= 0 || at >= source.length) return at;
	if (source.charCodeAt(at - 1) === 0x0D && source.charCodeAt(at) === 0x0A) return at + 1;
	if ((source.charCodeAt(at - 1) & 0xFC00) === 0xD800 && (source.charCodeAt(at) & 0xFC00) === 0xDC00) return at + 1;
	if (source.charCodeAt(at - 1) < 0x80 && source.charCodeAt(at) < 0x80) return at;
	const lo = Math.max(0, at - 32), hi = Math.min(source.length, at + 32);
	const hit = (historyGraphemes ||= new Intl.Segmenter(undefined, {granularity: 'grapheme'})).segment(source.slice(lo, hi)).containing(at - lo);
	return hit && lo + hit.index < at ? lo + hit.index + hit.segment.length : at;
};

export function minimalHistorySplice(before, after, pos = 0) {
	const aLen = before.length, bLen = after.length, minLen = Math.min(aLen, bLen), chunk = 12288;
	let first = 0;
	while (first + chunk <= minLen && before.startsWith(after.substring(first, first + chunk), first)) first += chunk;
	while (first < minLen && before.charCodeAt(first) === after.charCodeAt(first)) first++;
	for (let i = 0; i < 3 && first > 0; i++) {
		const next = Math.min(historyClusterStart(before, first), historyClusterStart(after, first));
		if (next === first) break;
		first = next;
	}
	const room = minLen - first;
	let tail = 0;
	while (tail + chunk <= room && before.endsWith(after.substring(bLen - tail - chunk, bLen - tail), aLen - tail)) tail += chunk;
	while (tail < room && before.charCodeAt(aLen - 1 - tail) === after.charCodeAt(bLen - 1 - tail)) tail++;
	for (let i = 0; i < 3 && tail > 0; i++) {
		const a = aLen - tail, b = bLen - tail;
		const drop = Math.min(tail, Math.max(historyClusterEnd(before, a) - a, historyClusterEnd(after, b) - b));
		if (!drop) break;
		tail -= drop;
	}
	return {pos: pos + first, removed: before.slice(first, aLen - tail), inserted: after.slice(first, bLen - tail)};
}

function historyHunks(row) {
	if (row.removed === row.inserted) return [];
	if (!row.removed || !row.inserted) return [{...row}];
	const size = row.removed.length + row.inserted.length;
	const edits = size <= 1024 * 1024 ? diff(row.removed, row.inserted,
		{_unit: size <= 16384 ? 'word' : 'line', limit: 1000000}).edits : null;
	if (!edits || edits.length > 64 || edits.some(edit => edit.coarse))
		return [minimalHistorySplice(row.removed, row.inserted, row.pos)];
	return edits.map(edit => ({pos: row.pos + edit.before[0], removed: row.removed.slice(...edit.before),
		inserted: row.inserted.slice(...edit.after)})).reverse();
}


const differentActors = (a, b) => !!a && !!b && (a.kind !== b.kind || a.id !== b.id);

export function projectInverseSource(prepared, selected, projectedEffects, options = {}) {
	const records = prepared.records || prepared.rows.map(({record, splices}) => record.splices === splices ? record : {...record, splices});
	if (!options.origins && !records.some(record => !prepared.effects.references.get(record.transaction.id)?.length &&
		prepared.effects.active.has(record.transaction.id) !== projectedEffects.active.has(record.transaction.id)))
		return {ok: true, splices: [], after: prepared.source, superseded: [], overlaps: []};
	try {
		let pieces = prepared.initialSource ? [{text: prepared.initialSource, owner: null, lineage: []}] : [];
		const all = [], byId = new Map(), byAct = new Map(), processed = [], keptInverseAncestors = new Set();
		const actorOf = new Map(records.map(record => [record.transaction.id, record.transaction.actor]));
		const recordsForCover = prepared.records || prepared.rows.map(({record, splices}) => record.splices === splices ? record : {...record, splices});
		const coverGroups = new Map();
		let coverOrigins = null;
		if (typeof prepared.initialSource === 'string' && recordsForCover.some(record => record.authored?.splices?.some(row => row.removed.length))) {
			try { coverOrigins = authoredPlacements(prepared.initialSource, recordsForCover); } catch { coverOrigins = null; }
		}
		const coverIdsFor = id => {
			const origin = coverOrigins?.get(id);
			if (!origin?.splices.some(row => row.removed.length)) return null;
			const key = canonicalJSON({basis: origin.basis, splices: origin.splices});
			if (!coverGroups.has(key)) coverGroups.set(key, []);
			const ids = coverGroups.get(key);
			if (!ids.includes(id)) ids.push(id);
			return ids;
		};
		const coverHeld = hunk => hunk.coverIds?.length > 1 && hunk.coverIds.some(id => projectedEffects.active.has(id));
		const texts = rows => rows.map(row => row.text || '');
		const textOf = rows => texts(rows).join('');
		const lengthOf = (rows, to = rows.length) => { let size = 0; for (let i = 0; i < to; i++) size += rows[i].text?.length || 0; return size; };
		const sourceOf = rows => HistorySource.fromParts(texts(rows));
		const replays = (before, after, splices) => sourceOf(before).apply(splices)?.sameParts(texts(after)) === true;
		const boundary = pos => {
			let offset = 0;
			for (let index = 0; index < pieces.length; index++) {
				const row = pieces[index];
				if (!row.text) continue;
				const end = offset + row.text.length;
				if (pos > offset && pos < end) {
					const at = pos - offset;
					pieces.splice(index, 1, {...row, text: row.text.slice(0, at)}, {...row, text: row.text.slice(at)});
				break;
				}
				offset = end;
			}
			offset = 0;
			let first = pieces.length, last = pieces.length;
			for (let index = 0; index < pieces.length; index++) {
				if (offset === pos) { first = index; last = index; while (last < pieces.length && !pieces[last].text) last++; return {first, last}; }
				offset += pieces[index].text?.length || 0;
			}
			if (offset !== pos) throw Error('range');
			return {first, last};
		};
		const owns = (piece, hunk) => piece === hunk.marker || piece.owner === hunk.id ||
			piece.restoredBy?.includes(hunk.id) || hunk.restoredMarkers?.has(piece);
		const effectiveBefore = (hunk, effects) => {
			const active = new Set([hunk.id]), pending = [{hunk, at: 0, parts: []}];
			while (pending.length) {
				const frame = pending.at(-1);
				if (frame.at === frame.hunk.before.length) {
					const text = frame.parts.join(''); pending.pop(); active.delete(frame.hunk.id);
					if (!pending.length) return text;
					pending.at(-1).parts.push(text); continue;
				}
				const piece = frame.hunk.before[frame.at++];
				if (!piece.text) continue;
				const owner = byId.get(piece.owner);
				if (owner && !effects.active.has(owner.actId) && !owner.kept) {
					if (piece.text !== owner.inserted || active.has(owner.id)) return null;
					active.add(owner.id); pending.push({hunk: owner, at: 0, parts: []});
				} else frame.parts.push(piece.text);
			}
			return null;
		};
		const restoreHunk = hunk => {
			if (!pieces.includes(hunk.marker)) throw Error('reactivation');
			for (let at = pieces.length - 1; at >= 0; at--)
				if (pieces[at] !== hunk.marker && owns(pieces[at], hunk)) pieces.splice(at, 1);
			pieces.splice(pieces.indexOf(hunk.marker), 1, ...hunk.before);
			for (const piece of hunk.before) if (piece.mark) { piece.mark.active = true; delete piece.mark.undoneBy; }
		};
		const laterSource = (hunk, effects) => [...hunk.supersededBy].some(id => {
			const next = byId.get(id);
			return next && effects.active.has(next.actId) && !prepared.effects.references.get(next.actId)?.length;
		});
		const reactivate = (actIds, effects) => {
			const wanted = new Set(actIds);
			for (const id of actIds) for (const hunk of all) {
				if (hunk.reversedHunk || hunk.derived || !hunk.coverIds?.includes(id) || wanted.has(hunk.actId)) continue;
				if (hunk.coverIds.some(cover => effects.active.has(cover))) wanted.add(hunk.actId);
			}
			for (const hunk of all) {
				if (!wanted.has(hunk.actId) || hunk.derived || prepared.effects.references.get(hunk.actId)?.length) continue;
				if (keptInverseAncestors.has(hunk.id)) continue;
				if (laterSource(hunk, effects) || pieces.some(piece => piece.text && piece.owner === hunk.id) ||
					(!hunk.inserted && hunk.active)) continue;
				const marker = pieces.indexOf(hunk.marker);
				if (marker < 0) {
					const inverse = all.findLast(prior => prior.reversedHunk === hunk.id && pieces.includes(prior.marker));
					if (!inverse) throw Error('reactivation');
					const runs = all.filter(prior => prior.actId === inverse.actId && prior.reversedHunk === hunk.id && pieces.includes(prior.marker));
					if (runs.some(prior => laterSource(prior, effects))) continue;
					for (const prior of runs) { restoreHunk(prior); prior.active = false; }
					hunk.active = true; delete hunk.undoneBy;
					continue;
				}
				const pos = lengthOf(pieces, marker);
				const removed = effectiveBefore(hunk, effects);
				if (removed === null || !sourceOf(pieces).matches(pos, removed)) throw Error('reactivation');
				boundary(pos + removed.length);
				const start = boundary(pos), end = boundary(pos + removed.length);
				const at = start.last, count = Math.max(0, end.first - at);
				if (textOf(pieces.slice(at, at + count)) !== removed) throw Error('reactivation');
				const replacedOwners = new Set(pieces.slice(at, at + count).map(piece => piece.owner).filter(Boolean));
				pieces.splice(at, count, ...(hunk.inserted ? [{text: hunk.inserted, owner: hunk.id, lineage: hunk.lineage.slice()}] : []));
				for (const owner of replacedOwners) if (owner !== hunk.id && !pieces.some(piece => piece.text && piece.owner === owner)) {
					const prior = byId.get(owner); if (prior) prior.active = false;
				}
				hunk.active = true; delete hunk.undoneBy;
			}
		};
		const pictureInsertions = new Map(records.filter(record => prepared.effects.pictures.has(record.transaction.id))
			.map(record => [prepared.effects.pictures.get(record.transaction.id), record.splices.map(row => row.removed)]));
		for (const {record, splices, sourceIndices} of prepared.rows) {
			const tx = record.transaction, references = new Set(prepared.effects.references.get(tx.id) || []);
			const actSource = options.keepHunk && selected.has(tx.id) ? textOf(pieces) : null;
			processed.push(record);
			const picture = prepared.effects.pictures.get(tx.id);
			if (picture) {
				for (const row of splices) {
					boundary(row.pos + row.removed.length);
					const start = boundary(row.pos), end = boundary(row.pos + row.removed.length);
					const removed = pieces.slice(start.last, end.first), owner = removed[0]?.owner, hunk = byId.get(owner);
					if (!hunk || hunk.actId !== picture || removed.some(piece => !piece.text || piece.owner !== owner) || textOf(removed) !== row.removed)
						throw Error('picture_ownership');
					const at = hunk.inserted.indexOf(row.removed);
					if (at < 0 || hunk.inserted.indexOf(row.removed, at + 1) >= 0) throw Error('picture_ownership');
					hunk.inserted = hunk.inserted.slice(0, at) + row.inserted + hunk.inserted.slice(at + row.removed.length);
					pieces.splice(start.last, end.first - start.last, {text: row.inserted, owner, lineage: hunk.lineage.slice()});
				}
				continue;
			}
			if (references.size) {
				const invert = targets => {
					const restored = pieces.slice(), inverses = [], priorSplices = options.keepHunk ? [] : null;
					for (let index = targets.length - 1; index >= 0; index--) {
						const target = targets[index], first = restored.indexOf(target.marker);
						if (first < 0) return null;
						const runs = [];
						for (let at = first; at < restored.length; at++) if (owns(restored[at], target))
							if (runs.at(-1)?.[1] === at) runs.at(-1)[1]++; else runs.push([at, at + 1]);
						for (let run = runs.length - 1; run >= 0; run--) {
							const [from, to] = runs[run], before = restored.slice(from, to), pos = lengthOf(restored, from);
							const replacement = run ? [] : target.before;
							const id = tx.id + '#inverse:' + index + (run ? '.' + run : ''), lineage = new Set([id]);
							for (const piece of before) for (const parent of piece.lineage || piece.mark?.lineage || []) lineage.add(parent);
							const hunk = {id, actId: tx.id, removed: textOf(before), inserted: textOf(replacement), before, reversedHunk: target.id,
								chosen: selected.has(tx.id), lineage: [...lineage], supersededBy: new Set(), active: true,
								restoredMarkers: new Set(replacement.filter(piece => !piece.text))};
							if (hunk.chosen && options.keepHunk) {
								const spliceIndex = splices.findIndex(row => row.pos <= pos && row.pos + row.removed.length >= pos);
								const keep = options.keepHunk({actId: tx.id, spliceIndex: Math.max(0, spliceIndex), hunkIndex: index,
									splice: {pos, removed: hunk.removed, inserted: hunk.inserted}, beforeSource: textOf(restored), actSource, priorSplices});
								if (typeof keep !== 'boolean') throw Error('hunk_selection');
								hunk.chosen = !keep;
							}
							hunk.kept = selected.has(tx.id) && !hunk.chosen;
							if (hunk.kept) for (let prior = target; prior; prior = byId.get(prior.reversedHunk)) keptInverseAncestors.add(prior.id);
							hunk.marker = {mark: hunk};
							const insertion = replacement.map(piece => piece.text ? {...piece,
								lineage: [...new Set([...(piece.lineage || []), id])],
								restoredBy: [...(piece.restoredBy || []), id]} : piece);
							restored.splice(from, to - from, hunk.marker, ...insertion);
							inverses.push(hunk); priorSplices?.push({pos, removed: hunk.removed, inserted: hunk.inserted});
						}
					}
					return replays(pieces, restored, splices) ? {restored, inverses} : null;
				};
				const direct = all.filter(hunk => hunk.active && references.has(hunk.actId));
				const targets = direct.length ? direct : all.filter(hunk => hunk.active && !hunk.reversedHunk && !hunk.derived &&
					hunk.coverIds?.some(id => references.has(id)));
				const free = targets.filter(hunk => ![...hunk.supersededBy].some(id => byId.get(id)?.active));
				let found = targets.length ? invert(targets) : null, survivors = [];
				if (!found && free.length && free.length < targets.length && (found = invert(free)))
					survivors = targets.filter(hunk => !free.includes(hunk));
				if (found) {
					pieces = found.restored;
					for (const target of targets) if (survivors.includes(target)) target.survived = true;
					else { target.active = false; target.undoneBy = tx.id; }
					for (const piece of pieces) if (piece.mark) {
						piece.mark.active = true; delete piece.mark.undoneBy;
					}
					for (const hunk of found.inverses) { all.push(hunk); byId.set(hunk.id, hunk); }
					byAct.set(tx.id, found.inverses);
					continue;
				}
			}

			if (references.size) {
				const previous = _rapierHistoryEffects(processed.slice(0, -1)), current = _rapierHistoryEffects(processed);
				const activated = new Set(current.effectiveActIds.filter(id => !previous.active.has(id) &&
					id !== tx.id && !current.references.get(id)?.length));
				if (activated.size) {
					const before = pieces, priorStates = all.map(hunk => [hunk, hunk.active, hunk.undoneBy]); pieces = pieces.slice();
					try {
						reactivate(activated, current);
						if (replays(before, pieces, splices)) continue;
					} catch (_) {}
					pieces = before;
					for (const [hunk, active, undoneBy] of priorStates) { hunk.active = active; hunk.undoneBy = undoneBy; }
				}
			}
			if (!references.size) coverIdsFor(tx.id);
			const priorSplices = options.keepHunk ? [] : null;
			const hunks = row => pictureInsertions.get(tx.id)?.some(text => row.inserted.includes(text)) ? [{...row}] : historyHunks(row);
			for (let rowIndex = 0; rowIndex < splices.length; rowIndex++) {
				const original = splices[rowIndex];
				let rows;
				if (options.splitSplice) {
					const beforeSource = textOf(pieces), parts = options.splitSplice({actId: tx.id, beforeSource, splice: original});
					if (!Array.isArray(parts) || _rapierTransformSplices(beforeSource, parts) !== _rapierTransformSplices(beforeSource, [original]))
						throw Error('hunk_projection');
					rows = parts.flatMap(hunks);
				} else rows = hunks(original);
				for (let index = 0; index < rows.length; index++) {
					const row = rows[index];
					const derived = (sourceIndices?.[rowIndex] ?? rowIndex) === record.derivedCommentIndex;
					let chosen = selected.has(tx.id) && !derived;
					boundary(row.pos + row.removed.length);
					const start = boundary(row.pos), end = boundary(row.pos + row.removed.length);
					let at = start.last, count = Math.max(0, end.first - at);
					if (!row.removed.length) {
						const run = pieces.slice(start.first, start.last), next = pieces[start.last];
						let before = start.first - 1; while (before >= 0 && !pieces[before].text) before--;
						const leftAct = before >= 0 ? byId.get(pieces[before].owner)?.actId : undefined;
						const sameAct = leftAct !== undefined && run.some(item => item.mark?.actId === leftAct);
						const marker = run.findIndex(item => item.mark?.inserted.length && (next && owns(next, item.mark) || !sameAct));
						at = marker < 0 ? start.last : start.first + marker; count = 0;
					}
					const removed = pieces.slice(at, at + count);
					if (textOf(removed) !== row.removed) throw Error('replay');
					if (chosen && options.keepHunk) {
						const keep = options.keepHunk({actId: tx.id, spliceIndex: rowIndex, hunkIndex: index,
							splice: {pos: row.pos, removed: row.removed, inserted: row.inserted}, beforeSource: textOf(pieces), actSource, priorSplices});
						if (typeof keep !== 'boolean') throw Error('hunk_selection');
						chosen = !keep;
					}
					const id = tx.id + '#' + rowIndex + ':' + index;
					const lineage = new Set([id]);
					for (const piece of removed) for (const parent of piece.lineage || piece.mark?.lineage || []) lineage.add(parent);
					if (!row.removed.length && !count && at > 0 && /[\p{L}\p{N}\p{M}]/u.test(row.inserted)) {
						const left = pieces[at - 1], right = pieces[at];
						const inner = left?.text && right?.text && left.owner === right.owner ? byId.get(left.owner) : null;
						if (inner && inner.actId !== tx.id && inner.removed && differentActors(actorOf.get(inner.actId), tx.actor) && /[\p{L}\p{N}\p{M}]$/u.test(left.text) && /^[\p{L}\p{N}\p{M}]/u.test(right.text))
							for (const parent of [inner.id, ...(left.lineage || [])]) lineage.add(parent);
					}
					const hunk = {id, actId: tx.id, removed: row.removed, inserted: row.inserted, before: removed, derived,
						chosen, kept: selected.has(tx.id) && !chosen, lineage: [...lineage], supersededBy: new Set(), active: true,
						...(coverIdsFor(tx.id) ? {coverIds: coverIdsFor(tx.id)} : {})};
					hunk.marker = {mark: hunk};
					all.push(hunk); byId.set(id, hunk);
					if (!byAct.has(tx.id)) byAct.set(tx.id, []);
					byAct.get(tx.id).push(hunk);
					for (const parent of lineage) {
						const earlier = byId.get(parent);
						if (earlier && earlier !== hunk) earlier.supersededBy.add(id);
					}
					pieces.splice(at, count, hunk.marker, ...(row.inserted ? [{text: row.inserted, owner: id, lineage: [...lineage]}] : []));
					priorSplices?.push({pos: row.pos, removed: row.removed, inserted: row.inserted});
				}
			}
		}
		if (!new HistorySource(prepared.source).sameParts(texts(pieces))) throw Error('head');
		if (options.origins) {
			let at = 0;
			return {ok: true, origins: pieces.filter(piece => piece.text).map(piece => {
				const from = at; at += piece.text.length;
				return [from, at, byId.get(piece.owner)?.actId ?? null];
			})};
		}
		const origins = new Map();
		let offset = 0;
		for (const piece of pieces) if (piece.text) { origins.set(piece, offset); offset += piece.text.length; }
		const superseded = [];
		for (const hunk of all) if (hunk.survived) {
			const covered = [...hunk.supersededBy].some(id => {
				const next = byId.get(id);
				return next?.active && projectedEffects.active.has(next.actId) && !prepared.effects.references.get(next.actId)?.length;
			});
			const owners = hunk.coverIds?.length ? hunk.coverIds : [hunk.actId];
			if (!covered && owners.some(id => prepared.effects.active.has(id)) && !owners.some(id => projectedEffects.active.has(id))) hunk.survived = false;
		}
		for (let index = all.length - 1; index >= 0; index--) {
			const hunk = all[index];
			if (coverHeld(hunk)) continue;
			const inheritedInactive = !hunk.derived && !hunk.kept && !hunk.survived && !keptInverseAncestors.has(hunk.id) && !projectedEffects.active.has(hunk.actId) &&
				!prepared.effects.references.get(hunk.actId)?.length;
			if (!hunk.chosen && !inheritedInactive) continue;
			hunk.active = prepared.effects.active.has(hunk.actId);
			const laterActIds = [...new Set([...hunk.supersededBy].filter(id =>
				(byId.get(id)?.kept || byId.get(id)?.active && projectedEffects.active.has(byId.get(id)?.actId))).map(id => byId.get(id).actId))];
			const marker = pieces.indexOf(hunk.marker);
			if ((!hunk.active && !inheritedInactive) || laterActIds.length || marker < 0) {
				if (hunk.chosen) superseded.push({actId: hunk.actId, hunk: hunk.id, laterActIds: hunk.undoneBy ? [hunk.undoneBy] : laterActIds,
					reason: hunk.active ? 'later_edit' : 'already_undone'});
				continue;
			}
			restoreHunk(hunk);
		}
		const reactivated = new Set(records.filter(record => !prepared.effects.active.has(record.transaction.id) &&
			projectedEffects.active.has(record.transaction.id)).map(record => record.transaction.id));
		for (const hunk of all) if (!hunk.reversedHunk && !hunk.derived && hunk.coverIds?.length > 1 &&
			hunk.coverIds.some(id => projectedEffects.active.has(id))) reactivated.add(hunk.actId);
		reactivate(reactivated, projectedEffects);
		const after = textOf(pieces), changes = [];
		let cursor = 0, inserted = '';
		for (const piece of pieces) {
			if (!piece.text) continue;
			const origin = origins.get(piece);
			if (origin == null) { inserted += piece.text; continue; }
			if (origin < cursor) throw Error('source_order');
			const removed = prepared.source.slice(cursor, origin);
			if (removed !== inserted) changes.push(minimalHistorySplice(removed, inserted, cursor));
			inserted = ''; cursor = origin + piece.text.length;
		}
		const removed = prepared.source.slice(cursor);
		if (removed !== inserted) changes.push(minimalHistorySplice(removed, inserted, cursor));
		const splices = changes.length <= 64 ? changes.reverse() : [minimalHistorySplice(prepared.source, after)];
		if (!new HistorySource(prepared.source).apply(splices)?.sameParts([after])) throw Error('plan');
		return {ok: true, splices, after, superseded, overlaps: superseded.filter(row => row.reason === 'later_edit')};
	} catch (_) { return historyFailure('history_invalid'); }
}
