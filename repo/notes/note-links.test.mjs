import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import * as Links from './links.mjs';
import * as Model from './model.mjs';
import * as Search from './search.mjs';
import {declarations} from '../tools/check-satellite-support.mjs';

function makeHarness(texts, current = 'Home.md') {
	const libSrc = readFileSync(new URL('./library.js', import.meta.url), 'utf8');
	const engineSrc = readFileSync(new URL('../editor/engine.js', import.meta.url), 'utf8');
	const prog = declarations(libSrc, [
		'RAPIER_NOTES_LIB_MENTION_MIN', '_rapierNotesLib', '_rapierNotesSearchModule', '_rapierNotesLinksModule',
		'_rapierNotesLibraryFresh', '_rapierNotesLibraryLinkIndex', '_rapierNotesLibrarySearchIndex',
		'_rapierNotesLibraryLinksReady', '_rapierNotesLibraryTitle', '_rapierNotesLibraryConnections',
		'_rapierNotesJumpToAnchor', '_rapierNotesFollowLink',
	]) + '\n' + declarations(engineSrc, ['_rapierOpenExternalLink']);
	const notes = Object.fromEntries([...texts.keys()].map(file => [file, {id: 'd:' + file, revision: 'r1', trashed: false}]));
	const state = {
		current,
		index: {notes, sections: []},
		texts: new Map(texts),
		titles: new Map(),
		noteTrail: [],
		notePlaces: [],
		loadGen: 1,
		readOnly: false,
	};
	const opened = [], external = [], originalFollowed = [], played = [], attachments = [], toasts = [];
	let relativeCandidate = () => false;
	const ctx = vm.createContext({
		Set, Map, Object, Array, String, Number, Promise, Date, URL, RegExp, encodeURIComponent, decodeURIComponent,
		RapierNotesLinks: Links,
		RapierNotesSearch: Search,
		_rapierNotes: state,
		_rapierNotesModel: () => Model,
		_rapierNotesCurrentFile: () => state.current,
		_rapierNotesReadRow: f => ({key: f, revision: 'r1', bytes: (state.texts.get(f) || '').length}),
		_rapierNotesTextsComplete: () => true,
		_rapierNotesLibraryChange: () => false,
		_rapierNotesStore: {bytes: {}},
		_rapierNotesPlaceFirst: () => ({}),
		_rapierCaptureViewContinuity: () => ({scroll: 0}),
		_rapierSourceText: () => state.texts.get(state.current),
		_rapierJumpToHash: () => true,
		_rapierNotesOpenNote: async file => { opened.push(file); state.current = file; return true; },
		_rapierNotesWriteNew: async (_text, wanted) => wanted,
		_rapierNotesAdmit: () => {},
		_rapierRecorderPlayAt: href => href.endsWith('#t=5') ? (played.push(href), true) : false,
		_rapierAttachmentsOpen: async name => { attachments.push(name); },
		_rapierRenderModule: () => ({_rapierLinkDestinationToConfirm: () => ''}),
		showToast: (msg, kind) => toasts.push({msg, kind}),
		rapier: {access: {readOnly: false}},
		RapierOriginalFolder: {follow: async href => { originalFollowed.push(href); }},
		RapierPlatform: {
			files: {relativeCandidate: href => relativeCandidate(href)},
			host: {externalOpen: async url => { external.push(url); }},
		},
		window: {},
		globalThis: {},
	});
	ctx.globalThis = ctx;
	ctx.window = ctx;
	vm.runInContext(prog, ctx);
	const lib = vm.runInContext('_rapierNotesLib', ctx);
	lib.from = state.texts;
	lib.generation = state.loadGen;
	lib.lidx = Links.buildLinkIndex(state.texts);
	lib.sidx = Search.buildSearchIndex(state.texts, state.index);
	lib.build = {done: true, pending: new Set(), index: lib.sidx};
	return {
		ctx, state, lib, opened, external, originalFollowed, played, attachments, toasts,
		setRelativeCandidate(fn) { relativeCandidate = fn; },
		async tap(href, label = 'link', from = current) {
			state.current = from;
			const handled = ctx._rapierNotesFollowLink(href);
			if (!handled && !ctx._rapierOpenExternalLink(href, label)) toasts.push({msg: 'This link can’t open here.', kind: 'info'});
			await new Promise(r => setTimeout(r, 0));
			return handled;
		},
	};
}

test('Markdown links open notes without .md, by alias, in folders, and with encoded spaces while keeping web and non-note links unchanged', async () => {
	const texts = new Map([
		['Home.md', [
			'# Home',
			'',
			'[a](Plan) [b](Plan.md) [c](brainstorm) [d](Folder/Plan) [e](Q3%20plan)',
			'[web](https://example.com/docs) [file](attachments/spec.pdf) [audio](audio/clip.m4a#t=5)',
		].join('\n')],
		['Plan.md', '# Plan\n\nMain plan.\n'],
		['Ideas.md', '---\naliases: [brainstorm]\n---\n# Ideas\n\nFresh thoughts.\n'],
		['Folder/Plan.md', '# Folder Plan\n\nNested plan.\n'],
		['Q3 plan.md', '# Q3 plan\n\nQuarter goals.\n'],
		['Sub/Other.md', '# Other\n\n[a](Ideas) [c](brainstorm) [d](Folder/Plan) [e](Q3%20plan)\n'],
	]);
	const h = makeHarness(texts);

	assert.equal(await h.tap('Plan', 'a'), true);
	assert.equal(h.opened.at(-1), 'Plan.md');

	assert.equal(await h.tap('Plan.md', 'b'), true);
	assert.equal(h.opened.at(-1), 'Plan.md');

	assert.equal(await h.tap('brainstorm', 'c'), true);
	assert.equal(h.opened.at(-1), 'Ideas.md');

	assert.equal(await h.tap('Folder/Plan', 'd'), true);
	assert.equal(h.opened.at(-1), 'Folder/Plan.md');

	assert.equal(await h.tap('Q3%20plan', 'e'), true);
	assert.equal(h.opened.at(-1), 'Q3 plan.md');

	assert.equal(await h.tap('Ideas', 'a', 'Sub/Other.md'), true);
	assert.equal(h.opened.at(-1), 'Ideas.md');

	assert.equal(await h.tap('brainstorm', 'c', 'Sub/Other.md'), true);
	assert.equal(h.opened.at(-1), 'Ideas.md');

	assert.equal(await h.tap('Folder/Plan', 'd', 'Sub/Other.md'), true);
	assert.equal(h.opened.at(-1), 'Folder/Plan.md');

	const openedCount = h.opened.length;
	assert.equal(await h.tap('https://example.com/docs', 'web'), false);
	assert.equal(h.opened.length, openedCount);
	assert.deepEqual(h.external, ['https://example.com/docs']);

	assert.equal(await h.tap('attachments/spec.pdf', 'file'), false);
	assert.equal(h.opened.length, openedCount);

	assert.equal(await h.tap('audio/clip.m4a#t=5', 'audio'), true);
	assert.deepEqual(h.played, ['audio/clip.m4a#t=5']);

	h.setRelativeCandidate(href => href === 'sibling.pdf');
	assert.equal(await h.tap('sibling.pdf', 'sibling'), true);
	assert.deepEqual(h.originalFollowed, ['sibling.pdf']);
	h.setRelativeCandidate(() => false);

	assert.equal(await h.tap('?rapier-wiki=spec.pdf', 'spec'), true);
	assert.deepEqual(h.attachments, ['spec.pdf']);
});

test('backlinks and unlinked mentions count bare-name, encoded-space, folder, and alias Markdown links once', () => {
	const texts = new Map([
		['Plan.md', '# Plan\n\nBody.\n'],
		['Ideas.md', '---\naliases: [brainstorm]\n---\n# Ideas\n\nBody.\n'],
		['Folder/Plan.md', '# Roadmap\n\nBody.\n'],
		['Q3 plan.md', '# Q3 plan\n\nBody.\n'],
		['Alpha.md', '# Alpha\n\nSee [Plan](Plan), [Ideas](brainstorm), [Roadmap](Folder/Plan), and [Q3 plan](Q3%20plan).\n'],
		['Beta.md', '# Beta\n\nSee [explicit](Plan.md) and [ref][p], plus unlinked Plan and Ideas.\n\n[p]: Plan\n'],
	]);
	const index = Links.buildLinkIndex(texts);

	assert.deepEqual((index.in.get('Plan.md') || []).map(r => r.from), ['Alpha.md', 'Beta.md', 'Beta.md']);
	assert.deepEqual((index.in.get('Ideas.md') || []).map(r => r.from), ['Alpha.md']);
	assert.deepEqual((index.in.get('Folder/Plan.md') || []).map(r => r.from), ['Alpha.md']);
	assert.deepEqual((index.in.get('Q3 plan.md') || []).map(r => r.from), ['Alpha.md']);

	let streamed = Links.buildLinkIndex(new Map());
	for (const [file, text] of texts) streamed = Links.updateLinkIndex(streamed, file, text, {stream: true});
	let step = Links.stageLinkIndex(streamed), cur = step.next();
	while (!cur.done) cur = step.next();
	assert.deepEqual(cur.value, index);

	const planMentions = Links.unlinkedMentions(index, texts, 'Plan.md', {titles: ['Plan']});
	assert.equal(planMentions.length, 1);
	assert.equal(planMentions[0].file, 'Beta.md');

	const ideasMentions = Links.unlinkedMentions(index, texts, 'Ideas.md', {titles: ['Ideas']});
	assert.equal(ideasMentions.length, 1);
	assert.equal(ideasMentions[0].file, 'Beta.md');

	const h = makeHarness(texts, 'Plan.md');
	const planConn = h.ctx._rapierNotesLibraryConnections('Plan.md');
	assert.deepEqual([...planConn.back], ['Alpha.md', 'Beta.md']);
	assert.equal(planConn.mentions.length, 1);
	assert.equal(planConn.mentions[0].file, 'Beta.md');

	const ideasConn = h.ctx._rapierNotesLibraryConnections('Ideas.md');
	assert.deepEqual([...ideasConn.back], ['Alpha.md']);
	assert.equal(ideasConn.mentions.length, 1);
	assert.equal(ideasConn.mentions[0].file, 'Beta.md');
});
