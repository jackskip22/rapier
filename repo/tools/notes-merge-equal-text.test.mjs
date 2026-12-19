// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import test from 'node:test';
import {createByteStore} from '../notes/opfs.mjs';
import {createFolder} from '../notes/folder.mjs';
import {writePlainNote} from '../notes/sync-plain-conflicts.mjs';
import {sha256, exactBytes} from '../notes/integrity.mjs';
import {manifestName, parseManifest, appendCanonical} from '../notes/history.mjs';

const human = {kind: 'human', id: 'device-a'};
const canonical = (requestId, now) => ({canonical: {author: human, principal: 'verified-owner', transport: 'platform', requestId, now}});

test('a window holding exactly the folder\'s merged words saves cleanly, and typing on saves', async () => {
	const data = new Map(), folder = createFolder({store: createByteStore({memory: data}), shared: false, namespace: () => 'merge-equal', clock: () => 1700000000000});
	const made = await folder.create('# Contested\n', 'Contested.md', {}, 'create', canonical('create', 1700000000001));
	const mine = await folder.save({file: made.file, id: made.id, expectedDigest: made.digest, expectedLedger: made.ledger.sha256, text: '# Contested\n\nfrom A\n'}, canonical('a-edit', 1700000000002));
	const savedManifest = data.get('history/' + manifestName(mine.id)).slice();
	const mergedText = '# Contested\n\nfrom A\n\nkept edit from B\n';
	await writePlainNote({folder, file: mine.file, id: mine.id, digest: await sha256(exactBytes(mine.text)), text: mergedText, conflicts: [], now: () => 1700000000003});
	const merged = await folder.readCanonical({file: mine.file, id: mine.id});
	const windowHistory = appendCanonical(parseManifest(savedManifest, {noteId: mine.id, now: 1700000000004}), {text: mergedText, author: human, now: 1700000000004});
	const settled = await folder.save({file: mine.file, id: mine.id, expectedDigest: [mine.digest], expectedLedger: [mine.ledger.sha256], text: mergedText, ledger: (await windowHistory).ledger});
	assert.equal(settled.text, mergedText); assert.equal(settled.unchanged, true); assert.equal(settled.copied, false);
	assert.equal(settled.ledger.sha256, merged.ledger.sha256, 'the window settles on the folder\'s own history');
	const files = [...data.keys()].filter(name => name.endsWith('.md') && !name.includes('/'));
	assert.deepEqual(files, ['Contested.md'], 'no kept copy: there was nothing to keep');
	const next = await folder.save({file: settled.file, id: settled.id, expectedDigest: settled.digest, expectedLedger: settled.ledger.sha256, text: mergedText + '\ntyped after\n'}, canonical('a-typing', 1700000000004));
	assert.equal(next.text, mergedText + '\ntyped after\n');
	folder.close();
});
