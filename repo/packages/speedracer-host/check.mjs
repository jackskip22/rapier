#!/usr/bin/env node
// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import {serve} from './serve.mjs';

import {frameCsp} from './host.js';

const [appPath, executablePath = process.env.CHROME] = process.argv.slice(2);
assert.ok(!frameCsp({csp: {connectDomains: ["https://a.example; script-src 'unsafe-eval'"]}}).includes("'unsafe-eval'"),
	'a descriptor cannot inject a directive');
const {chromium} = await import(process.env.PLAYWRIGHT_CORE || 'playwright-core');
const running = await serve(appPath, 8730 + Math.floor(Math.random() * 1000) * 2);
const browser = await chromium.launch({executablePath, headless: true});
const results = [];
const frameEnding = async (page, suffix) => {
	for (let tries = 0; tries < 100; tries++) {
		const found = page.frames().find(item => item.url().endsWith(suffix));
		if (found) return found;
		await page.waitForTimeout(100);
	}
	throw new Error('no frame at ' + suffix);
};
const step = (name, value) => { results.push(name); console.log('ok', name, value === undefined ? '' : JSON.stringify(value)); };
try {
	const page = await browser.newPage();
	page.on('pageerror', error => console.log('dashboard error', error.message));
	await page.goto(running.dashboard);
	const host = (script, arg) => page.evaluate(script, arg);
	const reply = result => result.structuredContent;

	await page.waitForFunction(() => globalThis.host);
	await host(() => Promise.race([globalThis.host.ready,
		new Promise((_, reject) => setTimeout(() => reject(new Error('the app never completed ui/initialize')), 30000))]));
	step('handshake');
	const booted = async () => {
		for (let tries = 0; tries < 200; tries++) {
			const listed = await host(() => globalThis.host.tools());
			if (listed.length) return listed;
			await page.waitForTimeout(100);
		}
		return [];
	};
	const tools = await booted();
	step('tools/list', tools.map(tool => tool.name));
	assert.deepEqual(tools.map(tool => tool.name).sort(), ['edit', 'export', 'open', 'read', 'show', 'undo']);

	const original = '﻿# Exact\r\n\r\nHéllo 東京 😀\r\nline two\r\n';
	const fileId = await host(text => globalThis.host.files.add('exact.md', 'text/markdown', new Blob([text])), original);
	await host(id => { globalThis.pick = async ({purpose}) => purpose === 'open' ? id : null; }, fileId);
	const shown = reply(await host(() => globalThis.host.call('show', {target: 'file'}, {agent: 'checker'})));
	step('show file asks the person', shown.receipt?.status);
	await page.frameLocator('iframe[name="speedracer"]').getByRole('button', {name: /open a file/i}).click();
	let read;
	for (let tries = 0; tries < 100; tries++) {
		read = reply(await host(() => globalThis.host.call('read', {})));
		if (typeof read.text === 'string' && read.text.includes('line two')) break;
		await page.waitForTimeout(100);
	}
	const status = await host(() => globalThis.host.status);
	step('read opened file', {revision: read.revision, title: status.title, keys: Object.keys(read)});
	assert.equal(status.title, 'exact.md', 'the app reports its document title to the host');

	const edited = reply(await host(revision => globalThis.host.call('edit', {revision, changes: [{old: 'line two', new: 'line 2'}]}, {agent: 'checker'}), read.revision));
	step('edit', edited.outcome);
	assert.ok(['applied', 'rebased'].includes(edited.outcome));
	const saved = reply(await host(() => globalThis.host.call('export', {to: 'save'}, {agent: 'checker'})));
	step('save', saved.outcome);
	const bytes = async () => host(async id => {
		const file = globalThis.host.files.files.get(id);
		return Array.from(new Uint8Array(await file.content.arrayBuffer()));
	}, fileId);
	const expected = Array.from(new TextEncoder().encode(original.replace('line two', 'line 2')));
	assert.deepEqual(await bytes(), expected, 'the saved file is the original bytes with only the agent edit');
	step('saved bytes exact', expected.length);

	const undone = reply(await host(act => globalThis.host.call('undo', {act}, {agent: 'checker'}), edited.act));
	step('undo', undone.outcome);
	const after = reply(await host(() => globalThis.host.call('read', {})));
	assert.equal(after.text.replace(/\r\n/g, '\n').includes('line two'), true, 'Undo restores the agent edit');
	step('undo restores text');

	await host(() => new Promise(done => {
		const sibling = document.createElement('iframe');
		sibling.srcdoc = '<script>parent.frames[0].postMessage({jsonrpc:"2.0",id:"forged",method:"tools/call",params:{name:"edit",arguments:{revision:0,changes:[{text:"FORGED"}]}}},"*")<\/script>';
		sibling.onload = () => setTimeout(done, 500);
		document.body.append(sibling);
	}));
	const untouched = reply(await host(() => globalThis.host.call('read', {})));
	assert.ok(!String(untouched.text).includes('FORGED'), 'a frame that is not the host cannot call a tool');
	step('foreign frame refused');

	await host(revision => globalThis.host.call('edit', {revision, changes: [{old: 'Héllo', new: 'Hello again'}]}), untouched.revision);
	const store = await host(async () => { await globalThis.host.teardown(); return [...globalThis.host.store.records.keys()]; });
	step('teardown answered', store);
	assert.ok(store.includes('recovery'));
	const kept = await host(async () => {
		const bytes = new Uint8Array(await globalThis.host.store.records.get('recovery').value.arrayBuffer());
		return JSON.parse(new TextDecoder().decode(bytes.subarray(8, 8 + new DataView(bytes.buffer).getUint32(4, true)))).snapshot;
	});
	assert.equal(kept.bom, true, 'the recovery record keeps the byte order mark');
	await host(() => import('./host.js').then(({mount}) => {
		const previous = globalThis.host;
		globalThis.host = Object.assign(mount({container: document.getElementById('app'), url: previous.frame.src,
			descriptor: {uses: ['store', 'files'], permissions: {}}, store: previous.store, files: previous.files}), {store: previous.store, files: previous.files});
		return globalThis.host.ready;
	}));
	await booted();
	let restored;
	for (let tries = 0; tries < 100; tries++) {
		restored = reply(await host(() => globalThis.host.call('read', {})));
		if (String(restored.text).includes('Hello again')) break;
		await page.waitForTimeout(100);
	}
	assert.ok(String(restored.text).includes('Hello again'), 'recovery restored the unsaved edit');
	step('recovered after teardown', restored.filename);
	const resaved = reply(await host(() => globalThis.host.call('export', {to: 'save'}, {agent: 'checker'})));
	step('save after recovery', resaved?.outcome);
	assert.deepEqual(await bytes(), Array.from(new TextEncoder().encode(original.replace('Héllo', 'Hello again'))),
		'a recovered edit saves in place with the original byte order mark');

	const probe = await host(async url => {
		const {mount} = await import('./host.js');
		mount({container: document.body, url, descriptor: {uses: ['store', 'files'], permissions: {}},
			store: globalThis.host.store, files: globalThis.host.files});
	}, running.dashboard + 'probe');
	const frame = await frameEnding(page, '/probe');
	await frame.waitForLoadState();
	const heard = await frame.evaluate(async () => {
		const ask = (method, params, id) => new Promise(done => {
			addEventListener('message', event => { if (event.data?.id === id) done(event.data); });
			parent.postMessage({jsonrpc: '2.0', id, method, params}, '*');
		});
		const early = await ask('speedracer/store/get', {key: 'recovery'}, 'p1');
		await ask('ui/initialize', {protocolVersion: '2026-01-26', appInfo: {name: 'probe', version: '1'}, appCapabilities: {}}, 'p2');
		parent.postMessage({jsonrpc: '2.0', method: 'ui/notifications/initialized', params: {}}, '*');
		return {early, link: await ask('ui/open-link', {url: '/admin'}, 'p3')};
	});
	step('probe', heard);
	assert.equal(heard.early.error?.data?.reason, 'denied', 'the host refuses store before the handshake');
	assert.ok(heard.early.error?.code > -32000 || heard.early.error?.code < -32768, 'a refusal code is outside the reserved range');
	assert.equal(heard.link.error?.data?.reason, 'denied', 'the host opens only absolute http(s) links');

	const outsider = await (await browser.newContext()).newPage();
	await outsider.goto(running.dashboard + 'app.json');
	await outsider.evaluate(url => {
		globalThis.seen = [];
		for (const name of ['silent', 'ungranted']) {
			const frame = Object.assign(document.createElement('iframe'), {name: 'speedracer', src: url + '?' + name});
			frame.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-forms allow-modals allow-popups');
			addEventListener('message', event => {
				if (event.source !== frame.contentWindow) return;
				globalThis.seen.push([name, event.data.method || event.data.id]);
				if (name === 'ungranted' && event.data.method === 'ui/initialize') {
					frame.contentWindow.postMessage({jsonrpc: '2.0', id: event.data.id, result: {protocolVersion: '2026-01-26', hostCapabilities: {}}}, '*');
					setTimeout(() => frame.contentWindow.postMessage({jsonrpc: '2.0', id: 'listed', method: 'tools/list', params: {}}, '*'), 500);
				}
			});
			document.body.append(frame);
		}
	}, running.appUrl);
	const silent = await frameEnding(outsider, '?silent');
	await silent.waitForFunction(() => document.body?.matches('.rapier-first-ready, .rapier-boot-failed'), null, {timeout: 90000});
	const alone = await silent.evaluate(() => document.body.matches('.rapier-first-ready'));
	const seen = await outsider.evaluate(() => globalThis.seen);
	step('outside parents', {alone, seen});
	assert.ok(alone, 'a parent that never answers ui/initialize does not hold the editor');
	assert.ok(!seen.some(([name, what]) => name === 'ungranted' && what === 'listed'), 'no tools before the grant');
	console.log('PASS ' + results.length + ' steps');
} finally {
	await browser.close();
	await running.close();
}
