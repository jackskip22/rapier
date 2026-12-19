// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict'
import test from 'node:test'
import {
	runDirectCoreFirstPicture,
	runOverlappingSaveAndSync,
	runFlushTriggeredHandoffDuringSync,
	runExtraLiveNoteComparison,
} from './sync-first-picture.mjs'

for (const provider of ['webdav', 's3', 'dropbox']) {
	test(provider + ': direct Core A and real store driver syncs first picture note to synced state', async () => {
		const res = await runDirectCoreFirstPicture(provider)
		assert.equal(res.state, 'synced')
		assert.equal(res.coreLast, 'synced')
		assert.deepEqual(res.pending, [])
		assert.equal(res.outcomesCount, 0)
		assert.ok(res.postConnectRequests > 0)
		assert.deepEqual(res.baseShapes, ['.rapier-cards.json', 'Sync-proof-<24-hex>.md'])
		assert.deepEqual(res.remoteShapes, ['.rapier-cards.json', 'Sync-proof-<24-hex>.md'])
	})
}

for (const provider of ['webdav', 's3']) {
	test(provider + ': key session reports busy during local handoff and never returns notes_sync_unconfirmed', async () => {
		const res = await runOverlappingSaveAndSync(provider)
		assert.equal(res.duringHandoff.sessionHasBusyField, true)
		assert.equal(res.duringHandoff.sessionBusy, true)
		assert.equal(res.duringHandoff.uiBusy, true)
		assert.equal(res.duringHandoff.snapshotBusy, true)
		assert.notEqual(res.syncAnswer?.reason, 'notes_sync_unconfirmed')
		assert.equal(res.syncAnswer?.reason, 'notes_sync_busy')
		assert.equal(res.syncAnswer?.synced, false)
	})
}

for (const provider of ['webdav', 's3', 'dropbox']) {
	test(provider + ': explicit syncNow awaits local handoff started during editor flush and completes sync', async () => {
		const res = await runFlushTriggeredHandoffDuringSync(provider)
		assert.equal(res.syncAnswer?.synced, true)
		assert.equal(res.syncAnswer?.complete, true)
		assert.equal(res.afterSync.coreState, 'synced')
		assert.equal(res.afterSync.coreSettled, true)
		assert.ok(res.postConnectRequests > 0)
		assert.deepEqual(res.afterSync.baseShapes, ['.rapier-cards.json', 'Sync-proof-<24-hex>.md'])
	})
}

test('extra live note checkpoints show zero blank notes, one clean note, and a kept second note in storage on rewound ledger', async () => {
	const res = await runExtraLiveNoteComparison()
	assert.deepEqual(res.beforeConnect, {count: 0, shapes: []})
	assert.deepEqual(res.afterConnect, {count: 0, shapes: []})
	assert.deepEqual(res.storageAfterConnect, {count: 2, shapes: ['.rapier-cards.json', '.rapier-sync']})
	assert.deepEqual(res.afterCleanPicture, {count: 1, shapes: ['Sync-proof-<24-hex>.md']})
	assert.equal(res.keptCopyTriggered, true)
	assert.equal(res.keptCopyShape, 'Sync-proof-<24-hex> kept.md')
	assert.deepEqual(res.afterUntouchedEdgeCut, {
		count: 2,
		shapes: ['Sync-proof-<24-hex> kept.md', 'Sync-proof-<24-hex>.md'],
	})
	assert.deepEqual(res.storageAfterSync, {
		count: 4,
		shapes: ['.rapier-cards.json', '.rapier-sync', 'Sync-proof-<24-hex> kept.md', 'Sync-proof-<24-hex>.md'],
	})
	assert.deepEqual(res.profileBAfterSync, {
		count: 2,
		shapes: ['Sync-proof-<24-hex> kept.md', 'Sync-proof-<24-hex>.md'],
	})
})
