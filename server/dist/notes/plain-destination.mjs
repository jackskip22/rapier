// SPDX-License-Identifier: AGPL-3.0-only
const encoder = new TextEncoder(), decoder = new TextDecoder();
const markerID = /^[0-9a-f]{32}$/;
const hash = async value => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value))), byte => byte.toString(16).padStart(2, '0')).join('');
const fail = code => Object.assign(new Error(code === 'connection' ? 'the sync destination changed' : 'the sync cursor was not saved'), {code});
const equal = (a, b) => a instanceof Uint8Array && b instanceof Uint8Array && a.length === b.length && a.every((byte, i) => byte === b[i]);

export function createPlainDestination({disk, place, identity, read, write, stat}) {
	let expected = null, marker = null, revision = null, bound = null, prefix = null, pending = null, held = null, saved = null;
	let depth = 0, pass = null;
	if (place !== undefined && place !== null) {
		try { expected = JSON.parse(place); } catch { throw fail('connection'); }
		if (!Array.isArray(expected) || expected.length < 2 || !markerID.test(expected.at(-1))) throw fail('connection');
		marker = expected.at(-1);
	}
	const refuse = () => { throw held ||= fail('connection'); };
	function current() {
		if (held) throw held;
		const parts = identity();
		if (!Array.isArray(parts) || !parts.length) refuse();
		const value = JSON.stringify(parts);
		if (expected && value !== JSON.stringify(expected.slice(0, -1)) || prefix !== null && value !== prefix) refuse();
		return {parts, value};
	}
	function accept(row) {
		current();
		const bytes = row?.bytes;
		if (!(bytes instanceof Uint8Array) || bytes.length !== 33 || bytes[32] !== 10 || typeof row.rev !== 'string' || !row.rev) refuse();
		const id = decoder.decode(bytes.subarray(0, 32));
		if (!markerID.test(id) || marker !== null && marker !== id) refuse();
		marker = id; revision = row.rev;
		bound = JSON.stringify([...current().parts, marker]);
	}
	async function connect({create = false} = {}) {
		current();
		if (bound) return bound;
		if (pending) return pending;
		prefix = current().value;
		pending = (async () => {
			let row = await read(); current();
			if (!row && !expected && create) {
				const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
				try { await write(encoder.encode(id + '\n'), {ifAbsent: true}); }
				catch (error) { if (error?.code !== 'conflict') throw error; }
				current(); row = await read();
			}
			accept(row); return bound;
		})();
		try { return await pending; } finally { pending = null; }
	}
	function admitted() { if (!bound) throw fail('connection'); current(); return bound; }
	return Object.freeze({
		get marker() { return marker; },
		get place() { return admitted(); },
		connect,
		beginPass() { if (held) throw held; if (depth++ === 0) pass = {checked: false, pending: null}; },
		endPass() { if (depth && --depth === 0) pass = null; },
		async beforeWrite() {
			admitted();
			const scope = pass;
			if (scope?.checked) return;
			const check = async () => {
				if (typeof stat !== 'function') refuse();
				const row = await stat(); admitted();
				if (!row || row.rev !== revision) refuse();
				if (scope) scope.checked = true;
			};
			if (scope) {
				scope.pending ??= check().finally(() => { scope.pending = null; });
				await scope.pending;
			} else await check();
			admitted();
		},
		async check(row) {
			admitted();
			if (row?.rev !== revision) accept(await read());
		},
		async cursor() {
			const key = 'sync-cursor:' + admitted();
			if (!disk) return null;
			const bytes = await disk.get(key); admitted();
			if (!bytes) return null;
			let value;
			try { value = JSON.parse(decoder.decode(bytes)); } catch { return null; }
			if (value?.place !== bound || !value.snapshot || typeof value.snapshot !== 'object') return null;
			const payload = JSON.stringify({place: value.place, snapshot: value.snapshot});
			if (value.hash !== await hash(payload)) return null;
			admitted(); saved = payload;
			return value.snapshot;
		},
		async save(snapshot) {
			const key = 'sync-cursor:' + admitted();
			if (!disk) return;
			const value = JSON.stringify({place: bound, snapshot});
			if (value === saved) return;
			const bytes = encoder.encode('{"hash":"' + await hash(value) + '",' + value.slice(1));
			await disk.put(key, bytes.slice()); admitted();
			if (!equal(await disk.get(key), bytes)) throw fail('storage');
			admitted(); saved = value;
		},
	});
}
