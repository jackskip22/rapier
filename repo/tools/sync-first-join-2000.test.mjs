// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import test from 'node:test';
import {runSmoothScenario, generateLibrarySpec} from './sync-smooth.mjs';

test('first-join with 2,000 notes across both devices converges and stays synced on WebDAV and Dropbox (seed 20261205)', async () => {
	const spec = generateLibrarySpec(2000, 20261205);

	for (const provider of ['webdav', 'dropbox']) {
		const cpuStart = process.cpuUsage();
		const run = await runSmoothScenario({
			provider,
			noteCount: 2000,
			profileId: '50ms',
			scenario: 'first-join',
			seed: 20261205,
			maxCpuMs: 120000,
			spec,
		});
		const cpuUsed = process.cpuUsage(cpuStart);
		const procCpuMs = (cpuUsed.user + cpuUsed.system) / 1000;

		assert.equal(run.aborted, null, `${run.runId} aborted: ${run.aborted}`);
		assert.equal(run.converged, true, `${run.runId} did not converge`);
		assert.equal(run.stateTrace.finalState, 'synced', `${run.runId} ended in ${run.stateTrace.finalState}`);
		assert.equal(run.stateTrace.violations.syncedBeforeReadback.length, 0);
		assert.equal(run.stateTrace.violations.attentionWithoutPerson.length, 0);
		assert.equal(run.stateTrace.violations.unendedWaiting.length, 0);
		assert.ok(
			procCpuMs < 25000,
			`expected < 25,000 ms process CPU for 2,000-note first join on ${provider}, got ${procCpuMs.toFixed(1)} ms`,
		);
		assert.ok(
			run.localPhoneIO.checkpointWrites < 90,
			`expected batched checkpoints (< 90) during 2,000-note first join on ${provider}, got ${run.localPhoneIO.checkpointWrites}`,
		);
	}
});
