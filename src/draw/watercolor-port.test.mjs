// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

function port() {
	const context = vm.createContext({Date});
	context.globalThis = context;
	vm.runInContext(readFileSync(new URL('./watercolor-port.js', import.meta.url), 'utf8'), context);
	return context.RapierDocumentPort;
}

test('a stamp is current until the painting changes, and a new painting has a new authority', () => {
	const p = port(), first = p.stamp();
	assert.equal(p.stampIsCurrent(first), true);
	assert.ok(p.authority().startsWith('watercolor:'));
	assert.equal(p.commitSplices([{pos: 0, removed: '', inserted: '<svg/>'}]), true);
	assert.equal(p.sourceText(), '<svg/>');
	assert.equal(p.stampIsCurrent(first), false, 'the painting changed under the old stamp');
	assert.equal(p.stampIsCurrent(p.stamp()), true);
});

test('a splice that does not match the source writes nothing', () => {
	const p = port();
	p.commitSplices([{pos: 0, removed: '', inserted: 'abc'}]);
	const before = p.stamp();
	assert.equal(p.commitSplices([{pos: 0, removed: 'zzz', inserted: 'x'}]), false);
	assert.equal(p.sourceText(), 'abc');
	assert.equal(p.stampIsCurrent(before), true, 'a refused change leaves the edition alone');
});

test('the file name and kind a save names are applied with the text, as a ledger delta carries them', () => {
	const p = port();
	assert.equal(p.filename(), '');
	assert.equal(p.docKind(), 'svg');
	p.commitSplices([{pos: 0, removed: '', inserted: '<svg/>'}], {metadata: {filename: {before: '', after: 'Painting.svg'}, docKind: {before: 'svg', after: 'svg'}}});
	assert.equal(p.filename(), 'Painting.svg');
	assert.deepEqual({...p.metadata()}, {filename: 'Painting.svg', docKind: 'svg'});
});

test('it has no markdown blocks, no editor history and nothing that blocks a mutation', () => {
	const p = port();
	assert.deepEqual(JSON.parse(JSON.stringify(p.blocks())), []);
	assert.equal(p.mutationBlocked(), false);
	assert.equal(p.imageRecord('b', 0), null);
	assert.equal(p.imageInsertionTarget(), null);
	assert.deepEqual(JSON.parse(JSON.stringify(p.history())), {branch: [], cursor: 0, ledger: []});
	assert.equal('undo' in p && typeof p.undo === 'function', false, 'no editor undo: Drawing keeps the painting\'s own history');
});
