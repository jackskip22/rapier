// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import test from 'node:test';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

const checkerURL = process.env.RAPIER_SYNC_MODEL_CHECKER
	? pathToFileURL(resolve(process.env.RAPIER_SYNC_MODEL_CHECKER))
	: new URL('./sync-model-check.mjs', import.meta.url);
const {replayTrace, loadReplicaFactory} = await import(checkerURL.href);
const {replica} = await loadReplicaFactory(process.env.RAPIER_SYNC_REPLICA || new URL('../notes/sync-replica.mjs', import.meta.url).pathname);
const te = new TextEncoder();
const original = 'Line one [v1]\r\n';
const a = '{"setting":"[v0]"}\n', b = '{"setting":"[v1]"}\n', c = '{"setting":"[v2]"}\n';
const copyName = 'cfg (conflict 2026-12-02).json';
const renameTrace = [
	{op:'save',r:0,name:'A.md',text:original,token:'[v1]',kind:'markdown'},
	{op:'sync',r:0}, {op:'rename',r:0,from:'A.md',to:'B.md'},
	{op:'lostReply',r:0,nth:1,restart:false},
];
const codeTrace = [
	{op:'save',r:0,name:'cfg.json',text:a,token:'[v0]',kind:'code'},
	{op:'sync',r:0}, {op:'sync',r:1},
	{op:'save',r:0,name:'cfg.json',text:c,token:'[v2]',kind:'code'},
	{op:'save',r:1,name:'cfg.json',text:b,token:'[v1]',kind:'code'},
	{op:'sync',r:0}, {op:'lostReply',r:1,nth:1,restart:false},
];
function exactFiles(actual, expected) {
	assert.deepEqual(Object.keys(actual).sort(), Object.keys(expected).sort(), 'exact file names');
	for (const [name, text] of Object.entries(expected)) assert.deepEqual(actual[name], te.encode(text), 'exact bytes: ' + name);
}
function passed(result) {
	assert.equal(result.ok, true, `${result.invariant || ''}: ${result.detail || ''}`);
}
function rejected(result, invariant = 'no_double_publish') {
	assert.equal(result.ok, false);
	assert.equal(result.invariant, invariant);
}

test('recorded interrupted rename stays unsynced and reconnect leaves exactly its destination', async () => {
	const interrupted = await replayTrace(renameTrace, replica);
	passed(interrupted);
	assert.notEqual(interrupted.replicas[0].status().state, 'synced');
	assert.deepEqual(interrupted.replicas[0].snapshot().moves, [{from:'A.md',to:'B.md'}]);
	exactFiles(interrupted.world.storeFiles(), {'A.md':original,'B.md':original});
	const recovered = await replayTrace([...renameTrace,{op:'sync',r:0},{op:'sync',r:0}], replica);
	passed(recovered);
	exactFiles(recovered.world.storeFiles(), {'B.md':original});
	exactFiles(await recovered.replicas[0].files(), {'B.md':original});
	assert.equal(recovered.replicas[0].status().state, 'synced');
	assert.deepEqual(recovered.replicas[0].snapshot().moves, []);
});

test('recorded established code copy reconnects to local B original and remote C copy only', async () => {
	const interrupted = await replayTrace(codeTrace, replica);
	passed(interrupted);
	assert.equal(interrupted.replicas[1].status().state, 'attention');
	assert(interrupted.replicas[1].status().attention.some(row => row.reason === 'interrupted'));
	exactFiles(interrupted.world.storeFiles(), {'cfg.json':c,[copyName]:c});
	const recovered = await replayTrace([...codeTrace,{op:'sync',r:1},{op:'sync',r:0}], replica);
	passed(recovered);
	const expected = {'cfg.json':b,[copyName]:c};
	exactFiles(recovered.world.storeFiles(), expected);
	for (const rep of recovered.replicas) {
		exactFiles(await rep.files(), expected);
		assert.equal(rep.status().state, 'synced');
	}
});

function withoutJournalMarker(kind) {
	return async opts => {
		const rep = await replica(opts);
		return {...rep, snapshot() {
			const journal = rep.snapshot();
			if (kind === 'rename') journal.moves = [];
			if (kind === 'copy') journal.copies = {};
			if (kind === 'base') delete journal.base['cfg.json'];
			return journal;
		}};
	};
}
test('duplicate rename names without a durable move remain forbidden', async () => {
	rejected(await replayTrace(renameTrace, withoutJournalMarker('rename')));
});
test('duplicate code names without a durable copy marker remain forbidden', async () => {
	rejected(await replayTrace(codeTrace, withoutJournalMarker('copy')));
});
test('a code copy without an established original base gets no exemption', async () => {
	rejected(await replayTrace(codeTrace, withoutJournalMarker('base')));
});

const falselySynced = async opts => {
	const rep = await replica(opts);
	return {...rep, status() {
		const status = rep.status();
		return status.attention.some(row => row.reason === 'interrupted') ? {...status,state:'synced'} : status;
	}};
};
for (const [name, trace] of [['rename',renameTrace],['code copy',codeTrace]]) {
	test('an interrupted ' + name + ' claiming synced is still rejected', async () => {
		rejected(await replayTrace(trace, falselySynced), 'no_false_synced');
	});
}

test('a recorded rename cannot exempt an unrelated duplicate store name', async () => {
	const injectUnrelated = async opts => {
		const rep = await replica(opts);
		let injected = false;
		return {...rep, async sync() {
			const result = await rep.sync();
			if (!injected && rep.snapshot().moves.length && rep.status().attention.some(row => row.reason === 'interrupted')) {
				injected = true;
				await opts.store.put('Unrelated.md', te.encode(original), {ifAbsent:true});
			}
			return result;
		}};
	};
	const result = await replayTrace(renameTrace, injectUnrelated);
	rejected(result);
	assert.match(result.detail, /Unrelated\.md/);
});

test('the writer code-copy window cannot exempt an unsafe observer local duplicate', async () => {
	const constructed = [];
	const unsafeObserver = async opts => {
		const rep = await replica(opts), index = constructed.length;
		constructed.push(rep);
		if (index !== 0) return rep;
		return {...rep, async files() {
			const files = await rep.files(), writer = constructed[1], journal = writer?.snapshot();
			const pending = journal?.pending?.[copyName];
			if (writer?.status().attention.some(row => row.reason === 'interrupted') && pending?.kind === 'put' &&
				pending.attempted && pending.hash === journal.files[copyName] &&
				files['cfg.json'] && new TextDecoder().decode(files['cfg.json']) === c)
				return {...files, [copyName]:files['cfg.json'].slice()};
			return files;
		}};
	};
	const result = await replayTrace([...codeTrace,{op:'sync',r:0}], unsafeObserver);
	rejected(result);
	assert.equal(result.stepIndex, 7, 'the observer step is rejected after the allowed writer interruption');
	assert.match(result.detail, /same bytes kept in r0/);
});
