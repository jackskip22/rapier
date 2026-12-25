// SPDX-License-Identifier: AGPL-3.0-only
import {mergeText} from '../kit/ledger/text-merge.mjs';
import {isSigned} from './model.mjs';

const te = new TextEncoder(), td = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true});
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const same = (a, b) => a.length === b.length && a.every((byte, index) => byte === b[index]);
const fail = (code, name) => Object.assign(new Error(code), {code, file: name});
const queued = store => ['commitBatch', 'batchReceipts', 'batchRefusals', 'prepareOutbox', 'enqueue', 'enqueueBatch', 'outbox', 'receipts', 'acknowledgeOutbox']
	.some(key => typeof store[key] === 'function');

export async function reconcileCreated({store, state, change, guard, at, readBlob, blob, noteFacts, ready, device}) {
	if (queued(store) || state().batch) return;
	for (const [name, operation] of Object.entries(state().pending)) {
		const local = state().files[name], before = state().base[name], place = state().place;
		const [target, leaf] = at(name);
		if (name.includes('/') || !/\.md$/i.test(name) || !local || state().excluded[name] || state().holds[name] ||
			operation.kind !== 'put' || operation.attempted !== true || operation.ifAbsent !== true || operation.ifRev !== undefined ||
			operation.atomic || state().outcomes[operation.id] || state().moves.some(move => move.from === name || move.to === name) ||
			typeof target?.observeCreate !== 'function' || queued(target)) continue;
		const current = next => {
			if (next.place !== place || next.batch || next.excluded[name] || next.holds[name] || next.files[name] !== local ||
				!equal(next.base[name], before) || !equal(next.pending[name], operation) || next.outcomes[operation.id] ||
				next.moves.some(move => move.from === name || move.to === name)) throw fail('changed', name);
		};
		await guard();
		const original = await readBlob(operation.hash), ours = local === operation.hash ? original : await readBlob(local);
		await guard(); current(state());
		const observed = await target.observeCreate(leaf, original, {operationId: operation.id, after: operation.after});
		await guard(); current(state());
		if (!observed) continue;
		if (observed.operationId !== operation.id || !(observed.bytes instanceof Uint8Array) ||
			typeof observed.rev !== 'string' || !/^[\x20-\x7e]{1,256}$/.test(observed.rev)) throw fail('receipt', name);
		const bytes = observed.bytes.slice(), rev = observed.rev;
		if (same(original, bytes)) continue;
		const hash = await blob(bytes, name), facts = await noteFacts(name, hash, bytes);
		const origFacts = await noteFacts(name, operation.hash, original), ourFacts = local === operation.hash ? origFacts : await noteFacts(name, local, ours);
		const noteErr = facts.note?.error || origFacts.note?.error || ourFacts.note?.error;
		if (noteErr) {
			await change(async next => { await guard(); current(next); next.holds[name] = noteErr; next.last = 'waiting'; });
			continue;
		}
		if ([original, ours, bytes].some(value => isSigned(td.decode(value)))) {
			await change(async next => {
				await guard(); current(next);
				next.outcomes[operation.id] = {name, operation, receipt: {id: operation.id, reason: 'superseded'}, disposition: 'kept', acknowledged: true};
				delete next.pending[name]; next.base[name] = {hash: operation.hash, rev: 'made', size: original.length}; next.last = 'waiting';
			});
			continue;
		}
		let merged;
		try { merged = mergeText(td.decode(original), td.decode(ours), td.decode(bytes), {oursId: device, theirsId: 'files'}); }
		catch (error) {
			if (error?.code !== 'conflict') throw error;
			await change(async next => { await guard(); current(next); next.holds[name] = 'conflict'; next.last = 'waiting'; });
			continue;
		}
		const wanted = await blob(te.encode(merged.text), name);
		await ready(name, wanted);
		await guard();
		await change(async next => {
			await guard(); current(next);
			next.outcomes[operation.id] = {name, operation, receipt: {id: operation.id, reason: 'superseded'}, disposition: 'kept', acknowledged: true};
			delete next.pending[name];
			next.files[name] = wanted;
			next.base[name] = {hash, rev, size: bytes.length, ...facts};
			next.merges[name] = {hash: wanted, conflicts: merged.conflicts};
			next.last = 'waiting';
		});
	}
}
