// SPDX-License-Identifier: AGPL-3.0-only
import {isNestedFile, isNestedRootNote} from './opfs-paths.mjs';
const fail = (code, file) => Object.assign(new Error(code), {code, file});
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const fold = s => s.normalize('NFC').toLowerCase();
const caseOnly = (from, to) => from !== to && fold(from) === fold(to);
const whole = name => isNestedFile(name) || isNestedRootNote(name);
const area = name => whole(name) ? 'files' : (name.includes('/') ? name.slice(0, name.lastIndexOf('/')) : '');
const full = (name, leaf) => !whole(name) && area(name) ? area(name) + '/' + leaf : leaf;

export async function reconcileCaseNames({store, state, change, guard, get, at, remote, refused, incomplete, moveCards, readBlob, failed}) {
	if (!store.caseInsensitive) return;
	const hold = (names, error) => change(next => {
		for (const name of new Set([...names, error.file].filter(Boolean))) next.holds[name] = error.code || 'rename';
		if (next.files['.rapier-cards.json']) next.holds['.rapier-cards.json'] = 'rename';
		next.last = 'waiting';
	});
	for (const planned of state().moves.filter(move => move.native || fold(move.from) === fold(move.to))) {
		const from = planned.native?.from || planned.from, to = planned.native?.to || planned.to;
		if (!planned.native && from === to) { await change(next => { next.moves = next.moves.filter(move => !equal(move, planned)); }); continue; }
		try {
			const old = state().base[from], [target, sourceName] = at(from), [, finalName] = at(to);
			if (!old?.id || typeof target?.locate !== 'function' || typeof target?.move !== 'function' || !caseOnly(from, to) || area(from) !== area(to)) throw fail('rename', to);
			const native = planned.native || {from, to, id: old.id, operationId: crypto.randomUUID().replaceAll('-', '')};
			if (native.id !== old.id || !/^[0-9a-f]{32}$/.test(native.operationId)) throw fail('rename', to);
			const current = (next = state()) => {
				const move = next.moves.find(row => row.from === from && equal(row.native, native));
				if (!move || !equal(next.base[from], old) || !next.files[move.to] || next.files[from] && move.to !== from ||
					move.to !== to && next.files[to] || [from, to, move.to].some(name => next.excluded[name]) ||
					[from, to, move.to].some(name => next.pending[name]) || next.base[to]) throw fail('changed', to);
				return move;
			};
			await guard(); await readBlob(old.hash);
			const temporary = (whole(from) ? from.slice(0, from.lastIndexOf('/') + 1) : '') + '.rapier-case-' + native.operationId;
			let seen = await target.locate(native.id, native);
			await guard();
			if (!planned.native && (seen?.id !== native.id || ![sourceName, finalName].includes(seen.name))) throw fail('rename', to);
			if (!planned.native) await change(next => {
				const move = next.moves.find(row => equal(row, planned));
				if (!move) throw fail('changed', to);
				move.native = native;
				current(next);
			});
			await guard(); current();
			for (let hop = 0; hop < 2 && seen?.name !== finalName; hop++) {
				if (!seen || seen.id !== native.id || ![sourceName, temporary].includes(seen.name) || seen.name === temporary && !target.caseRenameTemp) throw fail('rename', to);
				const destination = target.caseRenameTemp && seen.name === sourceName ? temporary : finalName;
				await guard(); current();
				await target.move(seen.name, destination, {...native, ifRev: seen.rev});
				await guard(); current();
				seen = await target.locate(native.id, native);
				await guard(); current();
			}
			if (seen?.id !== native.id || seen.name !== finalName) throw fail('rename', to);
			const back = await get(to);
			await guard(); current();
			if (back?.id !== native.id) throw fail('readback', to);
			await change(async next => {
				await guard();
				const move = current(next);
				next.base[to] = {...old}; delete next.base[from];
				if (move.to === to) next.moves = next.moves.filter(row => row !== move);
				else { move.from = to; delete move.native; }
				delete next.holds[full(from, temporary)];
			});
			remote.delete(from);
			refused.delete(full(from, temporary));
			if (![...refused.keys()].some(name => area(name) === area(from))) incomplete.delete(area(from));
		} catch (error) {
			if (error.code === 'crash' || failed()) throw error;
			await hold([from, to, planned.to], error);
		}
	}
	const moved = new Set(state().moves.flatMap(move => [move.from, move.to]));
	for (const [from, old] of Object.entries(state().base)) {
		if (!old.id || remote.has(from) && state().files[from] === old.hash || moved.has(from) || state().holds[from] || state().excluded[from]) continue;
		let to;
		try {
			const [target] = at(from);
			if (typeof target?.locate !== 'function') throw fail('rename', from);
			await guard();
			const located = await target.locate(old.id);
			await guard();
			if (!located) continue;
			to = full(from, located.name);
			if (to !== from && !caseOnly(from, to)) continue;
			const row = await get(to);
			await guard();
			if (row?.id !== old.id) throw fail('rename', from);
			if (to === from) continue;
			await change(async next => {
				const pending = next.pending[from];
				const unsent = pending?.kind === 'put' && !pending.attempted && !pending.atomic && !pending.after && !pending.retry && !next.batch && !next.outcomes[pending.id] &&
					!['commitBatch', 'batchReceipts', 'receipts', 'acknowledgeOutbox', 'enqueue', 'enqueueBatch', 'outbox'].some(key => typeof store[key] === 'function');
				if (!equal(next.base[from], old) || pending && !unsent || next.pending[to] || next.excluded[from] || next.excluded[to] ||
					next.files[to] || next.base[to] || next.moves.some(move => [from, to].some(name => move.from === name || move.to === name))) throw fail('taken', to);
				await moveCards(next, from, to);
				if (pending) {
					await readBlob(pending.hash);
					next.pending[to] = pending; delete next.pending[from];
				}
				if (next.files[from]) { next.files[to] = next.files[from]; delete next.files[from]; }
				if (next.merges[from]) { next.merges[to] = next.merges[from]; delete next.merges[from]; }
				next.base[to] = next.base[from]; delete next.base[from];
				await guard();
			});
			remote.delete(from);
		} catch (error) {
			if (error.code === 'crash' || failed()) throw error;
			await hold([from, to], error);
		}
	}
}
