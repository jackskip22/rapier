import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import acorn from '../agent/vendor/acorn.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function pickDeclarations(source, names, optionalNames = []) {
	const ast = acorn.parse(source, { ecmaVersion: 'latest', sourceType: 'script' });
	const wanted = new Set(names);
	const optional = new Set(optionalNames);
	const slices = [];
	const walk = node => {
		if (!node || typeof node !== 'object') return;
		if (node.type === 'FunctionDeclaration' && (wanted.has(node.id?.name) || optional.has(node.id?.name))) {
			slices.push(source.slice(node.start, node.end));
			wanted.delete(node.id.name);
			optional.delete(node.id.name);
			return;
		}
		if (node.type === 'VariableDeclaration' && node.declarations.some(d => wanted.has(d.id?.name) || optional.has(d.id?.name))) {
			slices.push(source.slice(node.start, node.end));
			node.declarations.forEach(d => { wanted.delete(d.id?.name); optional.delete(d.id?.name); });
			return;
		}
		for (const k of Object.keys(node)) {
			const v = node[k];
			if (Array.isArray(v)) v.forEach(walk);
			else if (v && typeof v.type === 'string') walk(v);
		}
	};
	walk(ast);
	assert.equal(wanted.size, 0, 'Missing declarations: ' + [...wanted].join(', '));
	return slices.join('\n');
}

test('command and toolbar block-range commits record specific human undo labels instead of block change', () => {
	const engineSource = readFileSync(resolve(ROOT, 'editor/engine.js'), 'utf8');
	const commits = [];
	const ctx = vm.createContext({
		Object, String, Number, Boolean, Set, Map, Array, Date,
		rapier: { composition: {}, view: { mode: 'edit' }, document: { blocks: [] }, autosave: { dirty: new Set() }, undo: { cursor: 0 } },
		_rapierNotesPart: null,
		_rapierCommandRecents: new Map(),
		_rapierSettleInput: () => {},
		_rapierMutationBarrierActive: () => false,
		_rapierCommandAvailable: () => true,
		_rapierRestoreToolbarSelection: () => {},
		_activeBlockEditContext: () => null,
		_rapierCollapseSelectionEscapedOpenBlock: () => {},
		_rapierUserMutationBlocked: () => false,
		_rapierJournalBlockRangeSplice: () => ({ offset: 0, deleteCount: 1, insertText: '## H' }),
		_rapierHistoryBlock: row => ({ ...row }),
		_rapierCommitSplices: (_splices, options) => { const entry = { transaction: { operation: options.operation }, changeSet: options.changeSet }; commits.push(entry); return entry; },
		rapierApplyColor: () => ctx._rapierCommitBlockRangeReceipt(0, [{ id: 1, raw: 'a' }], [{ id: 1, raw: 'b' }]),
		_rapierCommandList: () => [{ id: 'block.heading-2', label: 'Heading 2', group: 'format', mutates: true, run: () => ctx._rapierCommitBlockRangeReceipt(0, [{ id: 1, raw: 'a' }], [{ id: 1, raw: '## a' }]) }],
		showToast: () => {},
	});
	ctx.globalThis = ctx;
	vm.runInContext(pickDeclarations(engineSource, ['_rapierCommandRuntime', '_rapierHistoryActionLabel', '_rapierCommitBlockRangeReceipt', 'rapierTextColor', 'rapierRunCommand'], ['_rapierInitCommandRuntime']), ctx);
	assert.equal(ctx.rapierRunCommand('block.heading-2'), true);
	assert.equal(ctx._rapierHistoryActionLabel(commits[0], 'edit'), 'heading 2');
	assert.equal(commits[0].changeSet?.kind, undefined);
	ctx.rapierTextColor('#aa0000');
	assert.equal(ctx._rapierHistoryActionLabel(commits[1], 'edit'), 'text color');
	assert.equal(ctx._rapierHistoryActionLabel({transaction: {operation: 'document.replace-block-range'}}, 'edit'), 'change');
});
