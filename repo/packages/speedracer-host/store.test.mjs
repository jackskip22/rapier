import assert from 'node:assert/strict';
import {test} from 'node:test';
import {memoryStore} from './host.js';

test('the store refuses a write that would pass its total cap', () => {
	const store = memoryStore();
	const big = new Blob([new Uint8Array(30 * 1024 * 1024)]);
	for (let index = 0; index < 8; index++) store.put({key: 'k' + index, value: big});
	assert.throws(() => store.put({key: 'k8', value: big}), error => error.rpc.data.reason === 'too_large');
	assert.equal(store.get({key: 'k8'}).version, 0);
	store.put({key: 'k0', value: 'small'});
	store.put({key: 'k8', value: big});
});
