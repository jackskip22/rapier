// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import test from 'node:test';
import {createDropboxPlainStore} from '../notes/plain-dropbox.mjs';

const te = new TextEncoder(), td = new TextDecoder();
const asciiJson = value => JSON.stringify(value).replace(/[^\x20-\x7e]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));

function realHeaderDropbox() {
	const files = new Map([['/rapier notes', {id: 'id:root', folder: true, name: 'Rapier Notes', path: '/rapier notes'}]]);
	let seq = 0, cursorSeq = 0;
	const cursors = new Map();
	const rowJson = row => row.folder
		? {'.tag': 'folder', name: row.name, path_lower: row.path, id: row.id}
		: {'.tag': 'file', name: row.name, path_lower: row.path, id: row.id, size: row.bytes.length, rev: row.rev};
	const keyOf = raw => {
		const m = /^(id:[A-Za-z0-9_-]+)(\/.*)?$/.exec(String(raw));
		const full = m ? '/rapier notes' + (m[2] || '') : String(raw);
		return full.normalize('NFC').toLowerCase();
	};
	return {
		files,
		fetch: async (input, init = {}) => {
			const url = new URL(input);
			const headers = new Headers(init.headers);
			const op = url.pathname.replace(/^\/2\//, '');
			let args;
			if (url.hostname === 'content.dropboxapi.com') {
				const rawHeader = headers.get('dropbox-api-arg') || '';
				if (/[^\x20-\x7e]/.test(rawHeader)) {
					return new Response('Error in call to API function "' + op + '": HTTP header "Dropbox-API-Arg": non-ASCII character', {status: 400});
				}
				args = JSON.parse(rawHeader);
			} else {
				args = JSON.parse(td.decode(init.body instanceof Uint8Array ? init.body : te.encode(String(init.body || '{}'))));
			}
			const body = init.body instanceof Uint8Array ? init.body : new Uint8Array();
			if (op === 'files/get_metadata') {
				const row = files.get(keyOf(args.path));
				return row ? Response.json(rowJson(row)) : Response.json({error_summary: 'path/not_found/', error: {'.tag': 'path', path: {'.tag': 'not_found'}}}, {status: 409});
			}
			if (op === 'files/create_folder_v2') {
				const path = keyOf(args.path);
				if (files.has(path)) return Response.json({error_summary: 'path/conflict/folder/', error: {'.tag': 'path', path: {'.tag': 'conflict'}}}, {status: 409});
				const row = {id: 'id:dir' + (++seq), folder: true, name: args.path.split('/').pop().normalize('NFC'), path};
				files.set(path, row);
				return Response.json({metadata: rowJson(row)});
			}
			if (op === 'files/upload') {
				const path = keyOf(args.path), existing = files.get(path);
				if (args.mode === 'add' && existing) return Response.json({error_summary: 'path/conflict/file/', error: {'.tag': 'path', path: {'.tag': 'conflict'}}}, {status: 409});
				if (args.mode !== 'add' && (!existing || existing.rev !== args.mode.update)) return Response.json({error_summary: 'path/conflict/file/', error: {'.tag': 'path', path: {'.tag': 'conflict'}}}, {status: 409});
				const row = {id: existing?.id || 'id:file' + (++seq), name: (existing?.name || args.path.split('/').pop()).normalize('NFC'), path, bytes: body.slice(), rev: (0x100000000 + (++seq)).toString(16)};
				files.set(path, row);
				return Response.json(rowJson(row));
			}
			if (op === 'files/download') {
				const row = files.get(keyOf(args.path));
				if (!row?.bytes) return Response.json({error_summary: 'path/not_found/', error: {'.tag': 'path', path: {'.tag': 'not_found'}}}, {status: 409});
				return new Response(row.bytes, {status: 200, headers: {'dropbox-api-result': asciiJson(rowJson(row)), 'content-length': String(row.bytes.length)}});
			}
			if (op === 'files/delete_v2') {
				const path = keyOf(args.path), row = files.get(path);
				if (!row) return Response.json({error_summary: 'path_lookup/not_found/', error: {'.tag': 'path_lookup', path_lookup: {'.tag': 'not_found'}}}, {status: 409});
				if (row.rev !== args.parent_rev) return Response.json({error_summary: 'path_write/conflict/', error: {'.tag': 'path_write', path_write: {'.tag': 'conflict'}}}, {status: 409});
				files.delete(path);
				return Response.json({metadata: rowJson(row)});
			}
			if (op === 'files/list_folder' || op === 'files/list_folder/continue') {
				const base = op.endsWith('/continue') ? cursors.get(args.cursor) : keyOf(args.path) + '/';
				const entries = [...files.values()].filter(row => row.path.startsWith(base) && (args.recursive || !row.path.slice(base.length).includes('/'))).map(rowJson);
				const cursor = 'cur-' + (++cursorSeq);
				cursors.set(cursor, base);
				return Response.json({entries, has_more: false, cursor});
			}
			throw new Error('unexpected op: ' + op);
		},
	};
}

test('Dropbox plain store escapes non-ASCII filenames in Dropbox-API-Arg so Unicode notes and pictures upload and download', async () => {
	const server = realHeaderDropbox();
	const store = createDropboxPlainStore({fetch: server.fetch, token: {provider: 'dropbox', tokenType: 'Bearer', accessToken: 'dbx-valid-token'}, folder: '/Rapier Notes', wait: async () => {}});
	await store.destinationIdentity({create: true});
	await store.connect();

	for (const name of ['Project — Q4.md', '会議メモ.md', 'Café.md', '📋 Tasks.md']) {
		const body = te.encode('# ' + name + '\n\nEvery word arrives.\n');
		const receipt = await store.put(name, body, {ifAbsent: true});
		assert.ok(receipt.rev);
		const got = await store.get(name);
		assert.deepEqual(got?.bytes, body);
	}
	const pic = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
	const attachments = store.area('attachments');
	const picReceipt = await attachments.put('スクリーンショット — 1.png', pic, {ifAbsent: true});
	assert.ok(picReceipt.rev);
	assert.deepEqual((await attachments.get('スクリーンショット — 1.png'))?.bytes, pic);
});
