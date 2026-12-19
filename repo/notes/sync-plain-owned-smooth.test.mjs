// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {createFolder} from './folder.mjs';
import * as Model from './model.mjs';
import {memoryPlainStore} from './sync-plain.mjs';
import {createPlainSession} from './sync-plain-session.mjs';

const te = new TextEncoder(), td = new TextDecoder();

function memStore() {
	const map = new Map([['notes.json', te.encode(Model.serializeIndex(Model.emptyIndex()))]]);
	return {
		async read(k) { return map.get(k)?.slice() ?? null; },
		async write(k, v) { map.set(k, v.slice()); },
		async remove(k) { map.delete(k); },
		async list(prefix = '') {
			return [...map.keys()]
				.filter(k => prefix ? k.startsWith(prefix + '/') && !k.slice(prefix.length + 1).includes('/') : !k.includes('/'))
				.map(k => prefix ? k.slice(prefix.length + 1) : k).sort();
		},
	};
}

test('Sync keeps notes as plain Markdown and attachment files in the user-owned folder and background typing wakes smoothly without blocking', async () => {
	const local = memStore();
	const folder = createFolder({store: local, shared: false, namespace: () => 'plain-owned', clock: () => 1700000000000});
	const remote = memoryPlainStore();
	try {
		await folder.create('# Grocery List\n\nApples and oats.\n', 'Groceries.md');
		const png = Uint8Array.of(137, 80, 78, 71, 1, 2, 3, 4);
		await folder.createAttachment('Receipt.png', png, {exact: true});
		await folder.create('# Receipt\n\n![Receipt](attachments/Receipt.png)\n', 'Receipt.md');

		const session = createPlainSession({folder, store: remote.store, provider: 'webdav', place: 'Notes', device: 'this-device'});
		await session.connect();
		const first = await session.syncNow();
		assert.equal(first.state, 'synced');
		assert.equal(remote.app.read('Groceries.md'), '# Grocery List\n\nApples and oats.\n');
		assert.deepEqual((await remote.store.area('attachments').get('Receipt.png'))?.bytes, png);

		remote.app.write('Groceries.md', '# Grocery List\n\nApples, oats, and tea.\n');
		const second = await session.syncNow();
		assert.equal(second.state, 'synced');
		assert.equal(td.decode(await local.read('Groceries.md')), '# Grocery List\n\nApples, oats, and tea.\n');
	} finally { await folder.close(); }

	const ui = readFileSync(new URL('./sync-ui.js', import.meta.url), 'utf8');
	const chStart = ui.indexOf('\tfunction changed(kind) {');
	const chEnd = ui.indexOf('\n\t}', chStart);
	assert.ok(chStart > 0 && chEnd > chStart);
	assert.match(ui.slice(chStart, chEnd), /if \(kind !== 'settings'\)\s*\{\s*schedule\(1600\);\s*return;\s*\}/);
});
