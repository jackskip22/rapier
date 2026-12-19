// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import {declarations} from './check-satellite-support.mjs';

const engine = readFileSync(new URL('../editor/engine.js', import.meta.url), 'utf8');
const context = vm.createContext({Intl});
vm.runInContext(declarations(engine, ['_rapierCountWords', '_readSegmentWords']), context);
const count = text => context._rapierCountWords(text);

test('links, reference definitions, math and shortcodes add no words', () => {
	assert.equal(count('See [the guide](https://example.com/a/b "A long title here") now.'), 4);
	assert.equal(count('[ref]: https://example.com/x "Ref title words"'), 0);
	assert.equal(count('Energy is $E = mc^2$ here.'), 3);
	assert.equal(count('$$\\int_0^1 x^2 dx$$'), 0);
	assert.equal(count('Hello :smile: world'), 2);
});

test('prices, times, pictures and plain words count as before', () => {
	assert.equal(count('It cost $5 and $10 today.'), 6);
	assert.equal(count('Meet at 10:30:45 sharp.'), 4);
	assert.equal(count('Look ![a cat](cat.png) here.'), 2);
	assert.equal(count('Hello there, world'), 3);
});
