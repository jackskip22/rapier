// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import test from 'node:test';
import {runSmoothScenario, generateLibrarySpec} from './sync-smooth.mjs';
import {createFolder} from '../notes/folder.mjs';
import {createByteStore} from '../notes/opfs.mjs';
import {parseIndex, serializeIndex} from '../notes/model.mjs';
import {createPlainSession} from '../notes/sync-plain-session.mjs';
import {memoryPlainStore} from '../notes/sync-plain.mjs';

const td = new TextDecoder('utf-8', {fatal: true, ignoreBOM: false});

test('a minute of typing into one note stays smooth and proportional from 100 to 2,000 notes (seed 20261205)', async () => {
	const spec100 = generateLibrarySpec(100, 20261205);
	const spec2000 = generateLibrarySpec(2000, 20261205);

	const u100Start = process.cpuUsage();
	const run100 = await runSmoothScenario({
		provider: 'webdav',
		noteCount: 100,
		profileId: '50ms',
		scenario: 'minute-of-typing',
		seed: 20261205,
		maxCpuMs: 35000,
		spec: spec100,
	});
	const u100 = process.cpuUsage(u100Start);
	const procCpu100Ms = (u100.user + u100.system) / 1000;

	const u2000Start = process.cpuUsage();
	const run2000 = await runSmoothScenario({
		provider: 'webdav',
		noteCount: 2000,
		profileId: '50ms',
		scenario: 'minute-of-typing',
		seed: 20261205,
		maxCpuMs: 35000,
		spec: spec2000,
	});
	const u2000 = process.cpuUsage(u2000Start);
	const procCpu2000Ms = (u2000.user + u2000.system) / 1000;

	for (const run of [run100, run2000]) {
		assert.equal(run.aborted, null, `${run.runId} aborted: ${run.aborted}`);
		assert.equal(run.converged, true, `${run.runId} did not converge`);
		assert.equal(run.stateTrace.finalState, 'synced', `${run.runId} ended in ${run.stateTrace.finalState}`);
		assert.equal(run.stateTrace.violations.syncedBeforeReadback.length, 0);
		assert.equal(run.stateTrace.violations.attentionWithoutPerson.length, 0);
		assert.equal(run.stateTrace.violations.unendedWaiting.length, 0);
	}

	assert.ok(procCpu100Ms < 8000, `expected n=100 process CPU < 8000ms, got ${procCpu100Ms.toFixed(0)}ms`);
	assert.ok(procCpu2000Ms < 16000, `expected n=2000 process CPU < 16000ms, got ${procCpu2000Ms.toFixed(0)}ms`);
	const readsPerHandoff100 = run100.localPhoneIO.reads / Math.max(1, run100.handoffCalls);
	const readsPerHandoff2000 = run2000.localPhoneIO.reads / Math.max(1, run2000.handoffCalls);
	assert.ok(
		readsPerHandoff2000 <= readsPerHandoff100 * 1.25 + 5,
		`expected local reads/handoff at n=2000 (${readsPerHandoff2000.toFixed(1)}) to match n=100 (${readsPerHandoff100.toFixed(1)})`,
	);
});

test('single-note saves and local sync handoffs preserve exact sidecar byte custody and detect outside arrivals', async () => {
	const memory = new Map();
	const store = createByteStore({memory});
	let now = 1700000000000;
	const folder = createFolder({store, shared: false, namespace: () => 'propdev', clock: () => (now += 1000)});
	const remote = memoryPlainStore();
	remote.store.place = 'mem:prop:Notes';
	const session = createPlainSession({folder, store: remote.store, provider: 'webdav', place: 'Notes', device: 'phone', now: () => now});
	try {
		const a = await folder.create('# Alpha\n\nInitial.\n', 'Alpha.md');
		await folder.create('# Beta\n\nUntouched.\n', 'Beta.md');
		const rawText = td.decode(memory.get('notes.json')).replace(
			'"Beta.md": {',
			'"Beta.md": {\n   "customMetric": 1.50,',
		);
		await store.write('notes.json', new TextEncoder().encode(rawText));

		await session.connect();
		await session.syncNow();

		let digest = a.digest;
		for (let step = 1; step <= 5; step++) {
			const saved = await folder.save({
				file: 'Alpha.md',
				id: a.id,
				expectedDigest: digest,
				text: `# Alpha\n\nTyped revision ${step}.\n`,
			});
			digest = saved.digest;
			await session.handoffLocal();
		}
		assert.equal((await session.syncNow()).state, 'synced');

		const sidecarText = td.decode(memory.get('notes.json'));
		assert.ok(sidecarText.includes('"customMetric": 1.50'), 'untouched note numeric literal must survive saves and sync checkpoints');
		assert.equal(serializeIndex(parseIndex(sidecarText)), sidecarText, 'cached sidecar serialization must match clean parse+serialize byte-for-byte');

		await store.write('Outside.md', new TextEncoder().encode('# Outside\n'));
		const reread = await folder.read();
		assert.ok(reread.index.notes['Outside.md']?.id, 'outside note arrival must be reconciled and assigned an identity');
	} finally {
		await session.pause();
		folder.close();
	}
});
