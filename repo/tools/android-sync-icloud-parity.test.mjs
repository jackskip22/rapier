// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createServer} from 'node:http';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {createICloudPlainStore, DEFAULT_ZONE_NAME, CHUNK_BYTES, chunkName, recordNameForPath} from '../notes/plain-icloud.mjs';
import {createICloudFake, ICLOUD_FIXTURE_REGISTRATION} from './witnesses/_icloud-cloudkit-fake.mjs';
import {compileCompanion} from './witnesses/android-sync-companion.mjs';
import {resolveKotlinc, resolveJava, resolveOrgJson} from './kotlinc.mjs';

const te = new TextEncoder();
const td = new TextDecoder();
const FOLDER = 'Parity';

function bridge(cloudkit) {
	const server = createServer(async (req, res) => {
		const chunks = [];
		for await (const chunk of req) chunks.push(chunk);
		const headers = {};
		for (const [key, value] of Object.entries(req.headers)) {
			if (key.startsWith('x-parity-header-')) headers[key.slice('x-parity-header-'.length)] = value;
		}
		const body = Buffer.concat(chunks);
		const answer = await cloudkit.fetch(req.headers['x-parity-origin'] + req.url, {
			method: req.method,
			headers,
			body: body.length ? new Uint8Array(body) : undefined,
		});
		const bytes = Buffer.from(await answer.arrayBuffer());
		const out = {};
		answer.headers.forEach((value, key) => { if (key !== 'content-length' && key !== 'content-encoding') out[key] = value; });
		res.writeHead(answer.status, out);
		res.end(bytes);
	});
	return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server)));
}

function runPhone(java, classpath, args) {
	return new Promise((resolve, reject) => {
		const child = spawn(java, ['-cp', classpath, 'app.rapier.sync.ICloudParityWitnessKt', ...args], {stdio: ['ignore', 'pipe', 'pipe']});
		let err = '';
		child.stderr.on('data', data => { err += data; });
		child.on('error', reject);
		child.on('close', code => code === 0 ? resolve() : reject(new Error('the phone witness stopped (' + code + '): ' + err)));
	});
}

const pattern = (length, seed) => new Uint8Array(length).map((_, i) => (i * seed + 11) & 0xff);
const headShape = rec => Object.fromEntries(Object.entries(rec.fields).map(([key, field]) => [key, field.type]));

test('the website reads what the phone writes and the phone reads what the website writes, in one record format', {timeout: 900000}, async t => {
	let kotlinc, java, json;
	try { kotlinc = await resolveKotlinc(); java = await resolveJava(); json = await resolveOrgJson(); }
	catch (error) { return t.skip('no Kotlin toolchain on this host: ' + String(error?.message || error)); }
	const work = await mkdtemp(join(tmpdir(), 'rapier-icloud-parity-'));
	const cloudkit = createICloudFake();
	const token = cloudkit.mintSession();
	const server = await bridge(cloudkit);
	try {
		const {classpath} = await compileCompanion(work, {kotlinc, java, json});
		const web = createICloudPlainStore({...ICLOUD_FIXTURE_REGISTRATION, token, folder: FOLDER, fetch: cloudkit.fetch});
		await web.destinationIdentity({create: true});

		const webNote = te.encode('# Written on the website\n');
		const webAudio = pattern(CHUNK_BYTES * 2 + 33, 13);
		await web.put('FromWeb.md', webNote, {ifAbsent: true});
		await web.area('audio').put('Web.m4a', webAudio, {ifAbsent: true});

		const phoneNote = te.encode('# Written on the phone\n');
		const phoneAudio = pattern(CHUNK_BYTES * 3 + 5, 31);
		const phoneShrunk = pattern(CHUNK_BYTES + 7, 17);
		const file = name => join(work, name);
		await writeFile(file('phone-note'), phoneNote);
		await writeFile(file('phone-audio'), phoneAudio);
		await writeFile(file('phone-shrunk'), phoneShrunk);
		const steps = [
			{op: 'connect'},
			{op: 'get', name: 'FromWeb.md', file: file('got-web-note')},
			{op: 'get', area: 'audio', name: 'Web.m4a', file: file('got-web-audio')},
			{op: 'put', name: 'FromPhone.md', file: file('phone-note')},
			{op: 'put', area: 'audio', name: 'Phone.m4a', file: file('phone-audio')},
			{op: 'put', area: 'audio', name: 'Phone.m4a', file: file('phone-shrunk'), ifRevOf: 4},
			{op: 'put', area: 'audio', name: 'Phone.m4a', file: file('phone-audio'), ifRevOf: 4},
			{op: 'remove', area: 'audio', name: 'Web.m4a', ifRevOf: 2},
			{op: 'list', area: 'audio'},
		];
		await writeFile(file('steps.json'), JSON.stringify(steps));
		await runPhone(java, classpath, [String(server.address().port), token, FOLDER, file('steps.json'), file('answers.json')]);
		const answers = JSON.parse(await readFile(file('answers.json'), 'utf8'));
		assert.deepEqual(answers.filter(row => row.refused && row.refused !== 'CONFLICT'), [], 'the phone was refused nothing but the stale write');
		assert.deepEqual(await readFile(file('got-web-note')), Buffer.from(webNote), 'the phone reads the website\'s note');
		assert.deepEqual(await readFile(file('got-web-audio')), Buffer.from(webAudio), 'the phone reads the website\'s chunked recording');
		assert.equal(answers[6].refused, 'CONFLICT', 'a stale replace from the phone is a conflict');
		assert.equal(answers[7].removed, true);
		assert.deepEqual(answers[8].names, ['Phone.m4a']);

		const zone = cloudkit.zoneState(DEFAULT_ZONE_NAME);
		assert.deepEqual((await web.get('FromPhone.md')).bytes, phoneNote);
		const gotAudio = await web.area('audio').get('Phone.m4a');
		assert.deepEqual(gotAudio.bytes, phoneShrunk);
		assert.equal(gotAudio.rev, answers[5].rev);
		assert.equal(await web.area('audio').get('Web.m4a'), null);

		const webHead = zone.records.get(await recordNameForPath(FOLDER + '/FromWeb.md'));
		const phoneHead = zone.records.get(await recordNameForPath(FOLDER + '/FromPhone.md'));
		assert.deepEqual(headShape(phoneHead), headShape(webHead));
		assert.deepEqual(headShape(phoneHead), {path: 'STRING', hash: 'STRING', size: 'INT64', mtime: 'TIMESTAMP', data: 'BYTES'});
		const audioName = await recordNameForPath(FOLDER + '/audio/Phone.m4a');
		const oldHash = (await import('node:crypto')).createHash('sha256').update(phoneAudio).digest('hex');
		for (let i = 1; i <= 3; i++) assert.ok(zone.records.get(chunkName(audioName, oldHash, i))?.deleted, 'the replaced version\'s chunk ' + i + ' is gone');
		const webAudioName = await recordNameForPath(FOLDER + '/audio/Web.m4a');
		const live = [...zone.records.values()].filter(rec => !rec.deleted);
		assert.deepEqual(live.filter(rec => rec.recordName.includes(webAudioName.slice(3))), [], 'the removed recording\'s head and chunks are gone');
		assert.deepEqual(live.filter(rec => rec.recordName.startsWith('rc_')).map(rec => rec.recordName),
			[chunkName(audioName, gotAudio && (await import('node:crypto')).createHash('sha256').update(phoneShrunk).digest('hex'), 1)]);

		const webAgain = pattern(CHUNK_BYTES * 2 + 1, 5);
		const replaced = await web.area('audio').put('Phone.m4a', webAgain, {ifRev: gotAudio.rev});
		await web.remove('FromPhone.md', {ifRev: (await web.get('FromPhone.md')).rev});
		await writeFile(file('steps.json'), JSON.stringify([
			{op: 'get', area: 'audio', name: 'Phone.m4a', file: file('got-again')},
			{op: 'get', name: 'FromPhone.md', file: file('got-removed')},
		]));
		await runPhone(java, classpath, [String(server.address().port), token, FOLDER, file('steps.json'), file('answers.json')]);
		const again = JSON.parse(await readFile(file('answers.json'), 'utf8'));
		assert.equal(again[0].rev, replaced.rev);
		assert.deepEqual(await readFile(file('got-again')), Buffer.from(webAgain));
		assert.equal(again[1].missing, true);
		assert.equal(td.decode(webNote), '# Written on the website\n');
	} finally {
		server.close();
		await rm(work, {recursive: true, force: true});
	}
});
