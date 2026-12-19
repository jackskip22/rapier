// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import test from 'node:test';
import {choose, remembered, resume} from '../notes/original-folder/index.mjs';

const web = {environment: {id: 'web'}};
const kept = () => { let value = null; return {get: async () => value, set: async handle => { value = handle; }, clear: async () => { value = null; }}; };
const directory = (now = 'granted', after = 'granted') => ({kind: 'directory', name: 'Writing', asked: [],
	async queryPermission({mode}) { this.asked.push('query ' + mode); return now; },
	async requestPermission({mode}) { this.asked.push('request ' + mode); now = after; return after; },
	async *values() {}, async *entries() {}});

test('a chosen folder is kept on this device and its name is offered on reload', async t => {
	const handles = kept(), picked = directory();
	globalThis.showDirectoryPicker = async () => picked;
	t.after(() => { delete globalThis.showDirectoryPicker; });
	assert.equal(await remembered({handles}), null, 'nothing kept before a choice');
	const result = await choose(web, {handles});
	assert.equal(result.status, 'selected');
	assert.equal(await handles.get(), picked);
	assert.equal(await remembered({handles}), 'Writing');
});

test('reopening asks the browser once for read and write, and a refusal opens nothing', async () => {
	const prompt = directory('prompt', 'granted'), handles = kept(); await handles.set(prompt);
	const opened = await resume(web, {handles});
	assert.equal(opened.status, 'selected'); assert.ok(opened.folder);
	assert.deepEqual(prompt.asked.slice(0, 2), ['query readwrite', 'request readwrite']);
	const refused = directory('prompt', 'denied'), refusing = kept(); await refusing.set(refused);
	assert.deepEqual(await resume(web, {handles: refusing}), {status: 'denied'});
	const granted = directory('granted'), quiet = kept(); await quiet.set(granted);
	assert.equal((await resume(web, {handles: quiet})).status, 'selected');
	assert.ok(!granted.asked.includes('request readwrite'), 'a granted folder opens without a prompt');
	assert.deepEqual(await resume(web, {handles: kept()}), {status: 'none'});
	assert.deepEqual(await resume({environment: {id: 'android'}}, {handles: quiet}), {status: 'none'}, 'web only');
});
