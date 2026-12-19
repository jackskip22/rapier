// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync, existsSync} from 'node:fs';
import {dirname, relative, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import acorn from '../agent/vendor/acorn.mjs';
import * as parts from './parts.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const absent = () => parts.PAGE_ABSENT || [];
function carried(id) {
	const part = parts.PARTS.find(row => row.id === id), seen = new Set(), stack = Object.values(part.globals);
	while (stack.length) {
		const file = stack.pop();
		if (seen.has(file)) continue;
		seen.add(file);
		if (absent().includes(file)) continue;
		const source = readFileSync(resolve(root, file), 'utf8');
		for (const m of source.matchAll(/(?:import|export)\s[^'"]*?from\s*['"](\.{1,2}\/[^'"]+)['"]|import\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*\)/g)) {
			const target = relative(root, resolve(root, dirname(file), m[1] || m[2]));
			if (existsSync(resolve(root, target))) stack.push(target);
		}
	}
	return [...seen].filter(file => !absent().includes(file));
}
async function stubbed(path) {
	const source = parts.pageAbsentStub(path, acorn.parse(readFileSync(resolve(root, path), 'utf8'), {ecmaVersion: 'latest', sourceType: 'module'}));
	return import('data:text/javascript,' + encodeURIComponent(source));
}

test('the Notes part carries the live 1.3.0 stores (including OneDrive and iCloud), leaves Drive and Dropbox out, and stubs refuse as coming soon', async () => {
	const stores = ['notes/plain-drive.mjs', 'notes/plain-dropbox.mjs'];
	const notes = carried('notes');
	for (const path of stores) assert.ok(!notes.includes(path), path + ' is carried');
	for (const path of stores) {
		const real = await import('../' + path), stub = await stubbed(path);
		assert.deepEqual(Object.keys(stub).sort(), Object.keys(real).sort(), path + ' keeps its export names');
		for (const name of Object.keys(stub)) assert.throws(() => stub[name]({}), error => error.code === 'unavailable', path + ' ' + name);
	}
	for (const path of [
		'notes/plain-onedrive.mjs',
		'notes/plain-icloud.mjs',
		'notes/plain-github.mjs',
		'notes/plain-folder.mjs',
		'notes/plain-webdav.mjs',
		'notes/plain-s3.mjs',
		'notes/plain-cloudflare.mjs',
		'notes/sync-providers.mjs',
		'notes/sync-windows.mjs',
		'notes/drive-oauth.mjs',
		'notes/drive-picker.mjs',
	]) assert.ok(notes.includes(path), path);
});

test('the Notes part carries no Workspace sign-in path, and keeps the workspace host and the Cloudflare address rule', async () => {
	const notes = carried('notes');
	for (const path of ['notes/workspace-credential-session.mjs', 'notes/workspace-oauth.mjs', 'notes/plain-workspace.mjs'])
		assert.ok(!notes.includes(path), path + ' is carried');
	assert.ok(notes.includes('notes/workspace-store.mjs'));
	const {workspaceOrigin} = await import('../notes/plain-cloudflare.mjs'), oauth = await import('../notes/workspace-oauth.mjs');
	assert.equal(workspaceOrigin('https://rapier-sync.example.workers.dev/'), 'https://rapier-sync.example.workers.dev');
	assert.throws(() => workspaceOrigin('http://rapier-sync.example.workers.dev/'), error => error.code === 'workspace-address');
	assert.equal(oauth.workspaceOrigin, workspaceOrigin, 'one address rule');
	const api = await import('../notes/sync-api.mjs');
	assert.equal(api.workspaceSignInAvailability, undefined, 'the sheet reads the Workspace sign-in as not ready');
});

test('the Drawing part omits draw/paint-layer-encoder.mjs and its JXL encoder closure in browser builds', async () => {
	const drawing = carried('drawing');
	for (const path of ['draw/paint-layer-encoder.mjs', 'images/jxl/effort-job.mjs', 'images/jxl/v7/bands.mjs', 'images/jxl/v7/band-recode.mjs', 'images/jxl/v7/kernels-ready.mjs'])
		assert.ok(!drawing.includes(path), path + ' is carried');
	const real = await import('../draw/paint-layer-encoder.mjs'), stub = await stubbed('draw/paint-layer-encoder.mjs');
	assert.deepEqual(Object.keys(stub).sort(), Object.keys(real).sort(), 'paint-layer-encoder.mjs keeps its export names');
	for (const name of Object.keys(stub)) assert.throws(() => stub[name]({}), error => error.code === 'unavailable', name);
});
