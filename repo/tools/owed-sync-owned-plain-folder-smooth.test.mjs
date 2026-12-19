// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {createFolderPlainStore} from '../notes/plain-folder.mjs';
import {createPlainSession} from '../notes/sync-plain-session.mjs';
import {owned} from './witnesses/_notes-rig.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const te = new TextEncoder(), td = new TextDecoder();

function fsDirectoryHandle(dirPath, name = 'OwnedNotes') {
	function makeDir(currentPath, dirName) {
		fs.mkdirSync(currentPath, {recursive: true});
		return {
			kind: 'directory',
			name: dirName,
			async queryPermission() { return 'granted'; },
			async requestPermission() { return 'granted'; },
			async getDirectoryHandle(child, opts = {}) {
				const p = join(currentPath, child);
				let exists = false;
				try { exists = fs.statSync(p).isDirectory(); } catch {}
				if (!exists && !opts.create) throw Object.assign(new Error('NotFoundError'), {name: 'NotFoundError'});
				return makeDir(p, child);
			},
			async getFileHandle(child, opts = {}) {
				const p = join(currentPath, child);
				let exists = false;
				try { exists = fs.statSync(p).isFile(); } catch {}
				if (!exists && !opts.create) throw Object.assign(new Error('NotFoundError'), {name: 'NotFoundError'});
				if (!exists) fs.writeFileSync(p, new Uint8Array(0));
				return {
					kind: 'file',
					name: child,
					async getFile() {
						const st = fs.statSync(p);
						const buf = fs.readFileSync(p);
						return {
							name: child,
							size: buf.byteLength,
							lastModified: Math.trunc(st.mtimeMs),
							async arrayBuffer() { return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength); },
							async text() { return td.decode(buf); },
						};
					},
					async createWritable() {
						const chunks = [];
						return {
							async write(data) { chunks.push(typeof data === 'string' ? te.encode(data) : new Uint8Array(data)); },
							async close() {
								const len = chunks.reduce((s, c) => s + c.byteLength, 0);
								const out = new Uint8Array(len);
								let off = 0;
								for (const c of chunks) { out.set(c, off); off += c.byteLength; }
								fs.writeFileSync(p, out);
							},
							async abort() {},
						};
					},
				};
			},
			async removeEntry(child, opts = {}) {
				const p = join(currentPath, child);
				try { fs.statSync(p); } catch { throw Object.assign(new Error('NotFoundError'), {name: 'NotFoundError'}); }
				if (opts.recursive) fs.rmSync(p, {recursive: true, force: true});
				else fs.unlinkSync(p);
			},
			async *entries() {
				for (const d of fs.readdirSync(currentPath, {withFileTypes: true})) {
					if (d.isDirectory()) yield [d.name, makeDir(join(currentPath, d.name), d.name)];
					else if (d.isFile()) yield [d.name, await this.getFileHandle(d.name)];
				}
			},
		};
	}
	return makeDir(dirPath, name);
}

test('Sync keeps notes as real plain Markdown files in a folder the person owns and schedules background typing smoothly at 1600ms without blocking edits', async () => {
	const dir = fs.mkdtempSync(join(tmpdir(), 'owed-sync-folder-'));
	const dev = owned('folder-owned');
	try {
		const handle = fsDirectoryHandle(dir, 'MyNotes');
		const store = createFolderPlainStore({handle});
		await store.destinationIdentity({create: true});
		await store.connect();

		await dev.folder.create('# Morning Pages\n\nWritten locally first.\n', 'Morning Pages.md');
		const session = createPlainSession({
			folder: dev.folder,
			store,
			provider: 'folder',
			place: 'MyNotes',
			device: 'desk-1',
		});
		await session.connect();
		assert.equal((await session.syncNow()).state, 'synced');

		const onDisk = fs.readFileSync(join(dir, 'Morning Pages.md'), 'utf8');
		assert.equal(onDisk, '# Morning Pages\n\nWritten locally first.\n');

		fs.writeFileSync(join(dir, 'Morning Pages.md'), '# Morning Pages\n\nEdited in another plain-text editor.\n', 'utf8');
		assert.equal((await session.syncNow()).state, 'synced');
		assert.equal(dev.text('Morning Pages.md'), '# Morning Pages\n\nEdited in another plain-text editor.\n');

		const syncUi = fs.readFileSync(resolve(repoRoot, 'notes/sync-ui.js'), 'utf8');
		const changedStart = syncUi.indexOf('\tfunction changed(kind) {');
		const changedEnd = syncUi.indexOf('\n\t}', changedStart);
		assert.ok(changedStart > 0 && changedEnd > changedStart);
		const changedFn = syncUi.slice(changedStart, changedEnd);
		assert.equal(/\bawait\b/.test(changedFn), false, 'changed() must never await I/O on the typing path');
		assert.ok(/schedule\(1600\)/.test(changedFn), 'note typing schedules background sync at 1600ms');
	} finally {
		await dev.folder.close();
		fs.rmSync(dir, {recursive: true, force: true});
	}
});
