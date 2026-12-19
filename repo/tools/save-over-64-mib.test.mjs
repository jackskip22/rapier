import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import acorn from '../agent/vendor/acorn.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function walk(node, visit) {
	if (!node || typeof node !== 'object') return;
	visit(node);
	for (const k of Object.keys(node)) {
		const v = node[k];
		if (Array.isArray(v)) v.forEach(c => walk(c, visit));
		else if (v && typeof v.type === 'string') walk(v, visit);
	}
}

test('portable save writer tags 64 MiB refusals with document_too_large', () => {
	const shareSource = readFileSync(resolve(ROOT, 'editor/share.js'), 'utf8');
	const ast = acorn.parse(shareSource, { ecmaVersion: 'latest', sourceType: 'script' });
	let writeArrow = null;
	walk(ast, n => {
		if (n.type === 'ArrowFunctionExpression' && shareSource.slice(n.start, n.end).includes('This portable editor file exceeds 64 MiB.')) {
			writeArrow = n;
		}
	});
	assert.ok(writeArrow);
	const ctx = vm.createContext({
		Blob, Error, Map, Object, String,
		RapierTextCodec: { maxDocumentBytes: 32 },
		RapierPortablePage: { wrap: () => 'x'.repeat(128) },
		captured: { carried: 'none', canonical: 'hello', ledger: null, comparisonBase: '', metadata: { docKind: 'markdown', filename: 'note.rapier.html' } },
		carriedParts: new Map(),
		text: 'hello',
		carrierName: 'note.md',
		theme: 'light',
		readable: '<p>hello</p>',
		linkedWords: '',
		portable: { choices: [], assemble: () => '', missingParts: () => [], missingWords: () => '' },
		_rapierLedgerParts: () => ({}),
		_rapierEditablePageFilename: name => name,
	});
	ctx.globalThis = ctx;
	const writeFn = vm.runInContext('(' + shareSource.slice(writeArrow.start, writeArrow.end) + ')', ctx);
	assert.throws(() => writeFn(new Set()), err => err.code === 'document_too_large' && err.message === 'This portable editor file exceeds 64 MiB.');
});

test('save catch branch reports why when a save exceeds 64 MiB', async () => {
	const engineSource = readFileSync(resolve(ROOT, 'editor/engine.js'), 'utf8');
	const ast = acorn.parse(engineSource, { ecmaVersion: 'latest', sourceType: 'script' });
	let tryNode = null;
	walk(ast, n => {
		if (n.type === 'TryStatement' && n.handler && engineSource.slice(n.handler.start, n.handler.end).includes('Try Save As.') && engineSource.slice(n.handler.start, n.handler.end).includes('no_file_chooser')) {
			tryNode = n;
		}
	});
	assert.ok(tryNode);
	const handlerBody = engineSource.slice(tryNode.handler.body.start, tryNode.handler.body.end);
	for (const [err, expected] of [
		[Object.assign(new Error('This portable editor file exceeds 64 MiB.'), { code: 'document_too_large' }), 'This portable editor file exceeds 64 MiB.'],
		[Object.assign(new Error('Oversized'), { code: 'too_large' }), 'Too large to save (64 MiB max).'],
		[Object.assign(new Error('Oversized'), { code: 'document_too_large' }), 'Too large to save (64 MiB max).'],
	]) {
		const toasts = [];
		const ctx = vm.createContext({
			error: err, options: {}, metadata: { saveName: 'a.md' },
			nativeTerminalResult: null, nativeAcknowledgement: null, nativeApplied: false,
			console: { warn() {} }, String, RegExp,
			settle: (s, ok, extra) => ({ s, ok, ...extra }),
			showToast: m => toasts.push(m),
			_rapierReportSaveFailed: () => {}, _rapierCopyName: x => x, rapierSave: () => {},
		});
		await vm.runInContext('(async function(){' + handlerBody + '})()', ctx);
		assert.deepEqual(toasts, [expected]);
	}
});
