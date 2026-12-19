// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile, mkdtemp, writeFile, rm} from 'node:fs/promises';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';

const SUITE_COMMIT = '4dcad30dc03c4728f23305fe60d8b626e922ab3a';
const SUITE_BLOB = '015471ce0b96167a35d5f371a20bc66bb0ae496d';
const gitBlob = bytes => createHash('sha1').update('blob ' + bytes.length + '\0').update(bytes).digest('hex');
const kind = process.env.RAPIER_SYNC_PROVIDER;
assert(['onedrive', 'dropbox', 'webdav', 's3', 'github', 'drive', 'icloud'].includes(kind), 'select an admitted provider');
assert(!process.env.RAPIER_SYNC_FIXTURE_ONLY, 'the provider matrix cannot skip core cases');
assert(process.env.RAPIER_SYNC_REPLICA && process.env.RAPIER_SYNC_SUITE, 'choose the pinned core and original suite');
const suite = await readFile(resolve(process.env.RAPIER_SYNC_SUITE)), source = suite.toString('utf8');
assert.equal(gitBlob(suite), SUITE_BLOB, 'only this reviewed fixture boundary is adapted');
const start = source.indexOf('function remoteFixture('), end = source.indexOf('\nconst onlyFault', start);
assert(start > 0 && end > start);
const outside = source.slice(0, start) + 'const remoteFixture = __providerFixture;\n' + source.slice(end);
const coreSites = [
	['const f = remoteFixture(), d = diskFixture();', 'const f = remoteFixture(undefined, true), d = diskFixture();'],
	["const wrong = remoteFixture('test:account-a:other-folder');", "const wrong = remoteFixture('test:account-a:other-folder', true);"],
];
let tagged = outside;
for (const [before, after] of coreSites) {
	assert.equal(tagged.split(before).length - 1, 1, 'one reviewed core fixture constructor');
	tagged = tagged.replace(before, after);
}
let calls = 0, edits = 0;
const adapted = tagged.replace(/remoteFixture\(([^)\n]*)\)/g, (_all, args) => {
	calls++; return '(await remoteFixture(' + args + '))';
}).replace(/^(\s*)(f|wrong)\.(seed|erase)\((.*)\);$/gm, (_all, indent, object, method, args) => {
	edits++; return indent + 'await ' + object + '.' + method + '(' + args + ');';
});
assert.equal(calls, 6, 'all fixture construction sites are asynchronous');
assert.equal(edits, 5, 'external edits complete before the next core action, as the original synchronous fixture did');
let restored = adapted.replace(/\(await remoteFixture\(([^)\n]*)\)\)/g, 'remoteFixture($1)')
	.replace(/^(\s*)await ((?:f|wrong)\.(?:seed|erase)\(.*\);)$/gm, '$1$2');
for (const [before, after] of coreSites) restored = restored.replace(after, before);
assert.equal(restored, outside, 'every byte outside the fixture and the required await syntax is unchanged');
assert.equal([...source.matchAll(/\btest\(/g)].length, 14, 'no test is dropped');
const worldURL = new URL('./witnesses/_sync-provider-world.mjs', import.meta.url).href;
const fixtureURL = new URL('./witnesses/_sync-provider-failure-fixture.mjs', import.meta.url).href;
const prefix = [
	"import {after as __after} from 'node:test';",
	'import {providerWorld as __world} from ' + JSON.stringify(worldURL) + ';',
	'import {providerFailureFixture as __fixture} from ' + JSON.stringify(fixtureURL) + ';',
	'const __provider = await __world(' + JSON.stringify(kind) + ');',
	'__after(() => __provider.close());',
	'const __providerFixture = async (_place, core = false) => __fixture(await __provider.store(), {reopen: __provider.reopen, control: !core});',
].join('\n') + '\n';
const core = resolve(process.env.RAPIER_SYNC_REPLICA);
console.log('MATRIX ' + JSON.stringify({provider: kind, suiteCommit: SUITE_COMMIT, suiteBlob: SUITE_BLOB,
	coreEntryBlob: gitBlob(await readFile(core)), providerBlob: gitBlob(await readFile(new URL('../notes/plain-' + kind + '.mjs', import.meta.url))),
	worldBlob: gitBlob(await readFile(new URL('./witnesses/_sync-provider-world.mjs', import.meta.url))),
	fixtureBlob: gitBlob(await readFile(new URL('./witnesses/_sync-provider-failure-fixture.mjs', import.meta.url))),
	tests: 14, fixtureAwaitSites: calls, externalAwaitSites: edits, coreFixtureTags: coreSites.length}));
const scratch = await mkdtemp(join(tmpdir(), 'rapier-shared-provider-suite-'));
try {
	const path = join(scratch, 'suite.test.mjs');
	await writeFile(path, prefix + adapted);
	const child = spawn(process.execPath, ['--test', path], {stdio: 'inherit',
		env: {...process.env, RAPIER_SYNC_REPLICA: core}});
	const [code, signal] = await once(child, 'exit');
	if (signal) throw new Error('provider matrix interrupted: ' + signal);
	process.exitCode = code;
} finally { await rm(scratch, {recursive: true, force: true}); }
