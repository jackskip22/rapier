// SPDX-License-Identifier: AGPL-3.0-only
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createPicture} from '../jxl/preview.mjs';

function display(t, nativeImage = async () => {}) {
	const saved = {images: globalThis.RapierEmbeddedImages, create: URL.createObjectURL, revoke: URL.revokeObjectURL};
	const live = new Set(), shown = [], blobs = new Map();
	let next = 0;
	URL.createObjectURL = blob => { const url = 'blob:picture-' + ++next; live.add(url); blobs.set(url, blob); return url; };
	URL.revokeObjectURL = url => { assert.ok(live.delete(url), 'URL released once'); };
	globalThis.RapierEmbeddedImages = {whenJxlDisplayKnown: async () => true, nativeImage};
	t.after(() => { globalThis.RapierEmbeddedImages = saved.images; URL.createObjectURL = saved.create; URL.revokeObjectURL = saved.revoke; });
	return {live, shown, blobs, picture: createPicture(value => shown.push(value))};
}
const source = () => new File([new Uint8Array([1, 2])], 'photo.png', {type: 'image/png'});
const result = () => new Blob([new Uint8Array([8, 9])], {type: 'image/jxl'});
const deferred = () => { let resolve; const promise = new Promise(yes => { resolve = yes; }); return {promise, resolve}; };

test('a source immediately followed by the result never publishes the superseded picture', async t => {
	const {picture, live, shown, blobs} = display(t);
	const reading = picture.source(source()), output = result(), final = picture.finish(output);
	await Promise.all([reading, final]);
	assert.equal(shown.length, 1);
	assert.equal(blobs.get(shown[0].url), output);
	picture.close(); assert.equal(live.size, 0);
});

test('row source and finished file share one live URL and close is idempotent', async t => {
	const {picture, live, shown, blobs} = display(t);
	const input = source(); await picture.source(input);
	assert.equal(live.size, 1); assert.equal(blobs.get(shown.at(-1).url), input);
	const output = result(); await picture.finish(output);
	assert.equal(live.size, 1);
	assert.equal(blobs.get(shown.at(-1).url), output, 'original output Blob is displayed');
	picture.close(); picture.close();
	assert.equal(shown.at(-1), null); assert.equal(live.size, 0);
	const count = shown.length;
	await picture.finish(result()); await picture.source(source());
	assert.equal(shown.length, count); assert.equal(live.size, 0);
});

test('a newer finished file supersedes a pending source and releases its image URL', {timeout: 2000}, async t => {
	const pending = [], entered = deferred(), replacement = deferred();
	const {picture, live, shown} = display(t, (url, {signal}) => new Promise((resolve, reject) => {
		pending.push({url, resolve}); (pending.length === 1 ? entered : replacement).resolve();
		signal.addEventListener('abort', () => reject(signal.reason), {once: true});
	}));
	const first = picture.source(source()); await entered.promise;
	const second = picture.finish(result()); await first; await replacement.promise;
	assert.equal(pending.length, 2); assert.equal(live.size, 1, 'superseded URL released before its replacement is shown');
	assert.equal(shown.length, 0);
	pending[1].resolve(); await second;
	assert.equal(shown.length, 1); assert.equal(shown[0].url, pending[1].url);
	picture.close(); assert.equal(live.size, 0);
});

test('closing a row suppresses a host completion that did not acknowledge cancellation', async t => {
	const entered = deferred(), release = deferred();
	const {picture, live, shown} = display(t, () => { entered.resolve(); return release.promise; });
	const pending = picture.source(source()); await entered.promise;
	picture.close(); release.resolve(); await pending;
	assert.deepEqual(shown, [null]); assert.equal(live.size, 0);
	await picture.finish(result()); await picture.source(source());
	assert.equal(shown.length, 1); assert.equal(live.size, 0);
});

test('a failed finished-file display keeps the source and does not prevent a later result', async t => {
	let fail = false;
	const {picture, live, shown, blobs} = display(t, async () => { if (fail) throw new Error('decode refused'); });
	const input = source(); await picture.source(input); fail = true;
	await picture.finish(result());
	assert.equal(shown.length, 1); assert.equal(live.size, 1);
	assert.equal(blobs.get(shown[0].url), input);
	fail = false; const output = result(); await picture.finish(output);
	assert.equal(shown.length, 2); assert.equal(live.size, 1);
	assert.equal(blobs.get(shown[1].url), output);
	picture.close(); assert.equal(live.size, 0);
});

test('stopping an active display keeps the last usable picture for a fresh result', {timeout: 2000}, async t => {
	const entered = deferred(); let calls = 0;
	const {picture, live, shown} = display(t, (url, {signal}) => {
		if (++calls !== 2) return Promise.resolve();
		entered.resolve();
		return new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), {once: true}));
	});
	t.after(() => picture.close());
	await picture.source(source()); const original = shown.at(-1);
	const pending = picture.finish(result()); await entered.promise;
	assert.equal(live.size, 2);
	picture.stop(); await pending;
	assert.equal(live.size, 1); assert.equal(shown.at(-1), original);
	await picture.finish(result());
	assert.notEqual(shown.at(-1), original); assert.equal(live.size, 1);
	picture.close(); assert.equal(live.size, 0);
});

test('a superseded queued final settles promptly and only the newest final is displayed', {timeout: 2000}, async t => {
	const entered = deferred(), release = deferred(); let calls = 0;
	const {picture, live, shown, blobs} = display(t, () => {
		if (++calls !== 1) return Promise.resolve();
		entered.resolve(); return release.promise;
	});
	t.after(() => { release.resolve(); picture.close(); });
	const reading = picture.source(source()); await entered.promise;
	const superseded = picture.finish(result()), output = result(), final = picture.finish(output);
	await superseded;
	assert.equal(calls, 1, 'a superseded waiter settles while the old host operation is still active');
	release.resolve(); await Promise.all([reading, final]);
	assert.equal(shown.length, 1); assert.equal(blobs.get(shown[0].url), output);
	assert.equal(live.size, 1); picture.close(); assert.equal(live.size, 0);
});
