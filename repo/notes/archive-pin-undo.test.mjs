import test from 'node:test';
import assert from 'node:assert/strict';
import * as M from './model.mjs';
import * as T from './trash.mjs';
import {propertiesOf} from './frontmatter.mjs';
import * as Life from '../layout/transient-lifecycle.mjs';
import * as Occlusion from '../layout/occlusion.mjs';
import * as Surfaces from '../layout/bottom-surfaces.mjs';
import {fixture, shell, text, tick, withHistory} from '../tools/witnesses/_notes-folder-fixture.mjs';

function wireDom(h) {
	const make = (tag = 'div') => {
		const attrs = new Map(), children = [], styles = new Map();
		const node = {
			tagName: String(tag).toUpperCase(),
			hidden: false,
			inert: false,
			isConnected: true,
			offsetWidth: 280,
			offsetHeight: 48,
			children,
			parentElement: null,
			textContent: '',
			className: '',
			dataset: {},
			style: {
				setProperty(k, v) { styles.set(k, String(v)); },
				getPropertyValue(k) { return styles.get(k) || ''; },
			},
			classList: {
				set: new Set(),
				add(...names) { for (const n of names) this.set.add(n); },
				remove(...names) { for (const n of names) this.set.delete(n); },
				toggle(n, force) {
					const on = force === undefined ? !this.set.has(n) : Boolean(force);
					if (on) this.set.add(n); else this.set.delete(n);
					return on;
				},
				contains(n) { return this.set.has(n); },
			},
			setAttribute(k, v) { attrs.set(k, String(v)); },
			getAttribute(k) { return attrs.get(k) ?? null; },
			removeAttribute(k) { attrs.delete(k); },
			hasAttribute(k) { return attrs.has(k); },
			addEventListener() {},
			removeEventListener() {},
			append(...items) { for (const item of items) if (item && typeof item === 'object') this.appendChild(item); },
			appendChild(child) {
				child.parentElement = this;
				child.isConnected = this.isConnected;
				children.push(child);
				return child;
			},
			insertBefore(child) { return this.appendChild(child); },
			replaceChildren(...items) {
				children.length = 0;
				for (const item of items) this.appendChild(item);
			},
			remove() {
				this.isConnected = false;
				if (this.parentElement) {
					const idx = this.parentElement.children.indexOf(this);
					if (idx >= 0) this.parentElement.children.splice(idx, 1);
					this.parentElement = null;
				}
			},
			contains(other) { return other === this || children.some(c => c.contains?.(other)); },
			closest() { return null; },
			getBoundingClientRect() {
				if (this === h.state.surface) return {left: 0, top: 0, right: 400, bottom: 800, width: 400, height: 800};
				return {left: 20, top: 736, right: 300, bottom: 784, width: 280, height: 48};
			},
			getClientRects() { return [this.getBoundingClientRect()]; },
			querySelector(sel) {
				const m = /^\[data-notes-act="([^"]+)"\]$/.exec(sel);
				if (m) {
					const find = el => {
						if (el.dataset?.notesAct === m[1]) return el;
						for (const c of el.children || []) { const hit = find(c); if (hit) return hit; }
						return null;
					};
					return find(this);
				}
				if (sel === 'span') return children.find(c => c.tagName === 'SPAN') || null;
				return null;
			},
			querySelectorAll() { return []; },
			focus() { h.document.activeElement = this; },
		};
		return node;
	};
	h.document.createElement = make;
	h.document.elementFromPoint = () => {
		const snackEl = h.state.snack?.el;
		if (!snackEl?.isConnected) return h.state.surface;
		return snackEl.querySelector('[data-notes-act="undo"]') || snackEl;
	};
	h.context.performance = performance;
	h.context.matchMedia = () => ({matches: true});
	h.context.CSS = {escape: s => String(s)};
	h.context.getComputedStyle = () => ({bottom: '16px', left: '20px', display: 'block', visibility: 'visible', pointerEvents: 'auto', opacity: '1'});
	h.context.RapierTransientLifecycle = Life;
	h.context.RapierOcclusion = Occlusion;
	h.context.RapierBottomSurfaces = Surfaces;
	h.context.RapierNotesTrash = T;
	h.context._rapierNoticeSwipe = () => {};
	h.context._rapierNoticeExit = (_el, _dir, done) => done?.();
	h.context._rapierNotesOpenSheet = () => {};
	h.state.surface = make('div');
}

async function openFixture(notesSpec) {
	const bodies = {};
	for (const [file, spec] of Object.entries(notesSpec)) bodies[file] = spec.body;
	const index = M.reconcile(M.emptyIndex(), Object.keys(bodies)).index;
	for (const [file, spec] of Object.entries(notesSpec)) Object.assign(index.notes[file], spec.entry);
	const env = fixture(await withHistory({bodies, index}));
	const h = await shell(env);
	wireDom(h);
	return {env, h};
}

test('a pinned note dragged to Archive comes back pinned and not archived after Undo', async t => {
	const {env, h} = await openFixture({
		'Pinned.md': {
			body: '---\npin: true\n---\n# Pinned\n\nKeep this pinned.\n',
			entry: {pinned: true, archived: false, skill: false, order: '00000002'},
		},
		'First.md': {
			body: '---\npin: true\n---\n# First\n\nAhead in Pinned.\n',
			entry: {pinned: true, archived: false, skill: false, order: '00000001'},
		},
		'Old.md': {
			body: '---\narchive: true\n---\n# Old\n\nAlready archived.\n',
			entry: {pinned: false, archived: true, skill: false, order: '00000001'},
		},
	});
	t.after(async () => { await h.close(); });

	const beforeGen = env.index().folderGeneration;
	await h.context._rapierNotesDropSection('Pinned.md', 'archive', 0, 0, 100);
	await tick();

	const afterDrop = env.index();
	assert.equal(afterDrop.notes['Pinned.md'].pinned, false);
	assert.equal(afterDrop.notes['Pinned.md'].archived, true);
	assert.equal(M.sectionOf(afterDrop.notes['Pinned.md'], afterDrop.sections), 'archive');
	assert.equal(h.state.snack?.kind, 'undo');
	assert.equal(h.state.snack?.message, 'Archived');

	await h.context._rapierNotesAct('undo');
	await tick();

	const afterUndo = env.index();
	assert.equal(h.state.index.notes['Pinned.md'].archived, false, 'live entry is not archived after Undo');
	assert.equal(h.state.index.notes['Pinned.md'].pinned, true, 'live entry is pinned again after Undo');
	assert.equal(afterUndo.notes['Pinned.md'].archived, false, 'stored entry is not archived after Undo');
	assert.equal(afterUndo.notes['Pinned.md'].pinned, true, 'stored entry is pinned again after Undo');
	assert.equal(afterDrop.folderGeneration, beforeGen + 1, 'drag to Archive commits as one folder transaction');
	assert.equal(M.sectionOf(afterUndo.notes['Pinned.md'], afterUndo.sections), 'pinned');
	assert.deepEqual(M.sortedSection(afterUndo, 'pinned'), ['First.md', 'Pinned.md']);
	const fm = propertiesOf(text(env.data.get('Pinned.md')));
	assert.equal(fm.get('pin'), true, 'YAML front matter restores pin: true');
	assert.equal(fm.get('archive'), undefined, 'YAML front matter clears archive');

	await h.load();
	assert.equal(h.state.index.notes['Pinned.md'].pinned, true, 'pinned survives reload after Undo');
	assert.equal(h.state.index.notes['Pinned.md'].archived, false, 'not archived survives reload after Undo');
});

test('a pinned note dragged to Skills comes back pinned and not in Skills after Undo', async t => {
	const {env, h} = await openFixture({
		'Pinned.md': {
			body: '---\npin: true\n---\n# Pinned\n\nKeep this pinned.\n',
			entry: {pinned: true, archived: false, skill: false, order: '00000002'},
		},
		'First.md': {
			body: '---\npin: true\n---\n# First\n\nAhead in Pinned.\n',
			entry: {pinned: true, archived: false, skill: false, order: '00000001'},
		},
	});
	t.after(async () => { await h.close(); });

	const beforeGen = env.index().folderGeneration;
	await h.context._rapierNotesDropSection('Pinned.md', 'skills', 0, 0, 100);
	await tick();

	const afterDrop = env.index();
	assert.equal(afterDrop.notes['Pinned.md'].pinned, false);
	assert.equal(afterDrop.notes['Pinned.md'].skill, true);
	assert.equal(M.sectionOf(afterDrop.notes['Pinned.md'], afterDrop.sections), 'skills');
	assert.equal(h.state.snack?.kind, 'undo', 'drag to Skills raises an Undo snackbar');

	await h.context._rapierNotesAct('undo');
	await tick();

	const afterUndo = env.index();
	assert.equal(h.state.index.notes['Pinned.md'].skill, false, 'live entry leaves Skills after Undo');
	assert.equal(h.state.index.notes['Pinned.md'].pinned, true, 'live entry is pinned again after Undo');
	assert.equal(afterUndo.notes['Pinned.md'].skill, false, 'stored entry leaves Skills after Undo');
	assert.equal(afterUndo.notes['Pinned.md'].pinned, true, 'stored entry is pinned again after Undo');
	assert.equal(afterDrop.folderGeneration, beforeGen + 1, 'drag to Skills commits as one folder transaction');
	assert.equal(M.sectionOf(afterUndo.notes['Pinned.md'], afterUndo.sections), 'pinned');
	assert.deepEqual(M.sortedSection(afterUndo, 'pinned'), ['First.md', 'Pinned.md']);
	const fm = propertiesOf(text(env.data.get('Pinned.md')));
	assert.equal(fm.get('pin'), true, 'YAML front matter restores pin: true');

	await h.load();
	assert.equal(h.state.index.notes['Pinned.md'].pinned, true, 'pinned survives reload after Undo');
	assert.equal(h.state.index.notes['Pinned.md'].skill, false, 'skill false survives reload after Undo');
});

test('drag Undo restores only fields the drag changed so newer edits survive and refused drops roll back', async t => {
	const {env, h} = await openFixture({
		'Plain.md': {
			body: '# Plain\n\nStarts unpinned.\n',
			entry: {pinned: false, archived: false, skill: false, order: '00000001'},
		},
		'Pinned.md': {
			body: '---\npin: true\n---\n# Pinned\n\nStarts pinned.\n',
			entry: {pinned: true, archived: false, skill: false, order: '00000002'},
		},
	});
	t.after(async () => { await h.close(); });

	await h.context._rapierNotesDropSection('Plain.md', 'archive', 0, 0, 100);
	await tick();
	h.state.index.notes['Plain.md'].pinned = true;
	h.state.index.notes['Plain.md'].skill = true;
	await h.context._rapierNotesWriteIndex(h.state.index, h.state.indexBase, [{id: h.state.index.notes['Plain.md'].id, groups: ['pinned']}], {writeFrontMatter: true});

	await h.context._rapierNotesAct('undo');
	await tick();
	assert.equal(env.index().notes['Plain.md'].archived, false, 'Undo unarchives Plain.md');
	assert.equal(env.index().notes['Plain.md'].pinned, true, 'newer pin edit on Plain.md survives Undo');
	assert.equal(env.index().notes['Plain.md'].skill, true, 'newer skill edit on Plain.md survives Undo');
	assert.equal(h.state.snack, null);

	env.fault = async (op, name) => {
		if (op === 'read' && name === 'notes.json') throw new Error('the sidecar refused this drop');
	};
	await h.context._rapierNotesDropSection('Pinned.md', 'archive', 0, 0, 100);
	env.fault = null;
	assert.equal(h.state.index.notes['Pinned.md'].pinned, true, 'refused drop keeps Pinned.md pinned in memory');
	assert.equal(h.state.index.notes['Pinned.md'].archived, false, 'refused drop keeps Pinned.md unarchived in memory');
	assert.equal(env.index().notes['Pinned.md'].pinned, true, 'refused drop keeps Pinned.md pinned on disk');
	assert.equal(h.state.snack, null, 'refused drop raises no Undo snackbar');
});
