// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import test from 'node:test';
import {
	STORES,
	PROFILES,
	SCENARIOS,
	generateLibrarySpec,
	runSmoothScenario,
	buildMatrixCells,
	formatSmoothMarkdown,
	createSmoothClock,
} from './sync-smooth.mjs';

test('deterministic library generator builds notes, JXL pictures and WebM recordings reproducibly from seed', () => {
	const a = generateLibrarySpec(100, 20261205);
	const b = generateLibrarySpec(100, 20261205);
	const c = generateLibrarySpec(100, 99999999);
	assert.equal(a.noteCount, 100);
	assert.equal(a.pictureCount, 5);
	assert.equal(a.recordingCount, 2);
	assert.equal(a.notes.length, 100);
	assert.equal(a.media.length, 7);
	assert.deepEqual(a.notes.map(n => n.hash), b.notes.map(n => n.hash));
	assert.deepEqual(a.media.map(m => m.hash), b.media.map(m => m.hash));
	assert.notDeepEqual(a.notes.map(n => n.hash), c.notes.map(n => n.hash));
	assert.ok(a.media.some(m => m.area === 'attachments' && m.name.endsWith('.jxl')));
	assert.ok(a.media.some(m => m.area === 'audio' && m.name.endsWith('.webm')));
});

test('matrix builder covers all five stores, three library sizes, four profiles and five scenarios', () => {
	const cells = buildMatrixCells({matrix: 'default'});
	for (const store of STORES) assert.ok(cells.some(c => c.store === store), `missing store ${store}`);
	for (const size of [100, 2000, 10000]) assert.ok(cells.some(c => c.size === size), `missing size ${size}`);
	for (const profile of Object.keys(PROFILES)) assert.ok(cells.some(c => c.profile === profile), `missing profile ${profile}`);
	for (const scenario of SCENARIOS) assert.ok(cells.some(c => c.scenario === scenario), `missing scenario ${scenario}`);
});

test('all five scenarios converge with verified readback and report latency, bytes, memory, wake-ups and state traces', async () => {
	const spec = generateLibrarySpec(20, 20261205);
	const rows = [];
	for (const scenario of SCENARIOS) {
		const row = await runSmoothScenario({
			provider: 'webdav',
			noteCount: 20,
			profileId: '50ms',
			scenario,
			seed: 20261205,
			spec,
		});
		assert.equal(row.converged, true, `${scenario} did not converge`);
		assert.equal(row.stateTrace.finalState, 'synced', `${scenario} did not finish synced`);
		assert.equal(row.stateTrace.violations.syncedBeforeReadback.length, 0, `${scenario} showed synced before readback`);
		assert.equal(row.stateTrace.violations.unendedWaiting.length, 0, `${scenario} left waiting unended`);
		assert.ok(row.total >= 1);
		assert.ok(row.peakRssMiB > 0);
		rows.push(row);
	}
	const md = formatSmoothMarkdown(rows);
	assert.match(md, /webdav\/50ms\/n=20\/first-join\/seed=20261205/);
});

test('latency profiles scale request transit time and throttling store records HTTP 429 + state trace', async () => {
	const spec = generateLibrarySpec(20, 20261205);
	const fast = await runSmoothScenario({provider: 's3', noteCount: 20, profileId: '50ms', scenario: 'one-changed-note', seed: 20261205, spec});
	const medium = await runSmoothScenario({provider: 's3', noteCount: 20, profileId: '300ms', scenario: 'one-changed-note', seed: 20261205, spec});
	const slow = await runSmoothScenario({provider: 's3', noteCount: 20, profileId: '1500ms', scenario: 'one-changed-note', seed: 20261205, spec});
	assert.ok(medium.simulatedWaitMs > fast.simulatedWaitMs, '300ms profile must add more network wait than 50ms');
	assert.ok(slow.simulatedWaitMs > medium.simulatedWaitMs, '1500ms profile must add more network wait than 300ms');

	const throttled = await runSmoothScenario({provider: 'dropbox', noteCount: 20, profileId: 'throttle', scenario: 'first-join', seed: 20261205, spec});
	assert.equal(throttled.converged, true);
	assert.ok(throttled.throttled429 > 0, 'throttling store must issue HTTP 429 responses under burst load');
	assert.ok(throttled.timerWakeUps > 0, 'throttling store recovery must record Retry-After timer wake-ups');
});

test('cpuMs counts process CPU time, not wall clock: an idle real wait adds almost nothing', async () => {
	const clock = createSmoothClock();
	const before = clock.snapshot(clock.now());
	await new Promise(resolve => setTimeout(resolve, 120));
	const after = clock.snapshot(before.nowMs);
	assert.ok(after.elapsedMs >= 100, 'wall time still moves the simulated clock, got ' + after.elapsedMs);
	assert.ok(after.cpuMs - before.cpuMs < 40, 'an idle wait is not CPU, got ' + (after.cpuMs - before.cpuMs) + ' ms');
});
