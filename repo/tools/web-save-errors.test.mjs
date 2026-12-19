// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {chmodSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import vm from 'node:vm';

function extractFunction(source, name) {
	const mark = source.search(new RegExp('(?:async\\s+)?function ' + name + '\\('));
	if (mark < 0) return '';
	let end = source.indexOf('{', mark), depth = 0, quote = '', i = end;
	for (; i < source.length; i++) {
		const ch = source[i];
		if (quote) { if (ch === '\\') { i++; continue; } if (ch === quote) quote = ''; continue; }
		if (ch === '"' || ch === "'" || ch === '`') { quote = ch; continue; }
		if (ch === '/' && source[i + 1] === '/') { const nl = source.indexOf('\n', i); i = nl < 0 ? source.length : nl; continue; }
		if (ch === '/' && source[i + 1] === '*') { const close = source.indexOf('*/', i + 2); i = close < 0 ? source.length : close + 1; continue; }
		if (ch === '{') depth++;
		else if (ch === '}' && --depth === 0) return source.slice(mark, i + 1);
	}
	throw new Error(name + ' did not close');
}

function loadWriteToHandle() {
	const source = readFileSync(new URL('../shell/platform.js', import.meta.url), 'utf8');
	const ctx = vm.createContext({
		crypto: globalThis.crypto,
		Uint8Array, Array, Error, DOMException, Blob, String, Object,
		RapierStorage: {webGenerationPrefix: 'web:'},
		_rapierDocumentNameIsAdmissible: name => Boolean(name),
	});
	const fnNames = ['_saveResult', '_blobFingerprint', '_webGenerationFromFingerprint', '_webFileGeneration',
		'_externalFileChangedError', '_saveVerificationError', '_classifyWebWriteError', '_writeToHandle']
		.filter(n => source.includes('function ' + n + '('));
	vm.runInContext(fnNames.map(n => extractFunction(source, n)).join('\n') + '\nglobalThis.__writeToHandle = _writeToHandle;', ctx);
	return ctx.__writeToHandle;
}

test('_writeToHandle maps real read-only (0444 EACCES -> NoModificationAllowedError), missing, and quota DOMExceptions to engine error codes', async () => {
	const writeToHandle = loadWriteToHandle();
	const dir = mkdtempSync(join(tmpdir(), 'rapier-ro-save-'));
	try {
		const roFile = join(dir, 'readonly.md');
		writeFileSync(roFile, '# Read-only\n');
		chmodSync(roFile, 0o444);

		const roHandle = {
			name: 'readonly.md',
			async createWritable() {
				try { openSync(roFile, 'w'); }
				catch (err) {
					if (err.code === 'EACCES' || err.code === 'EPERM') throw new DOMException(err.message, 'NoModificationAllowedError');
					throw err;
				}
			},
		};
		await assert.rejects(() => writeToHandle(roHandle, new Blob(['updated'])), err => err?.code === 'read_only');

		const closeRoHandle = {
			name: 'locked.md',
			async createWritable() {
				return {
					async write() {},
					async close() { throw new DOMException('Swap refused on read-only target', 'NotAllowedError'); },
					async abort() {},
				};
			},
		};
		await assert.rejects(() => writeToHandle(closeRoHandle, new Blob(['updated'])), err => err?.code === 'read_only');

		const missingHandle = {
			name: 'gone.md',
			async createWritable() { throw new DOMException('Gone', 'NotFoundError'); },
		};
		await assert.rejects(() => writeToHandle(missingHandle, new Blob(['updated'])), err => err?.code === 'file_missing');

		const fullHandle = {
			name: 'full.md',
			async createWritable() {
				return {
					async write() { throw new DOMException('Disk full', 'QuotaExceededError'); },
					async close() {},
					async abort() {},
				};
			},
		};
		await assert.rejects(() => writeToHandle(fullHandle, new Blob(['updated'])), err => err?.code === 'disk_full');
	} finally {
		chmodSync(join(dir, 'readonly.md'), 0o644);
		rmSync(dir, {recursive: true, force: true});
	}
});
