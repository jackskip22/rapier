// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {
	wikiLink, markdownLink, headingSlug, headingAnchors, blockAnchors, extractWikiEmbed, scanLinks, resolveLink,
	buildLinkIndex, updateLinkIndex, stageLinkIndex, renameLinks, renameFiles, rankTargets, pickerCandidates,
} from '../notes/links.mjs';
import * as Links from '../notes/links.mjs';
import * as Model from '../notes/model.mjs';
import {attachmentFromHref, attachmentsOf, rewriteAttachmentNames} from '../notes/attachments.mjs';
import {memoryPlainStore} from '../notes/sync-plain.mjs';
import {createPlainSession} from '../notes/sync-plain-session.mjs';
import {createByteStore, createDirectoryByteStore} from '../notes/opfs.mjs';
import {createFolder} from '../notes/folder.mjs';
import {declarations} from './check-satellite-support.mjs';
import {owned, contentHash} from './witnesses/_notes-rig.mjs';

test('wikiLink authors Obsidian wikilinks and falls back to null when unrepresentable', () => {
	assert.equal(wikiLink('Topic.md'), '[[Topic]]');
	assert.equal(wikiLink('Topic.md', 'Topic'), '[[Topic]]');
	assert.equal(wikiLink('Topic.md', 'shown text'), '[[Topic|shown text]]');
	assert.equal(wikiLink('Topic.md', '', 'Heading'), '[[Topic#Heading]]');
	assert.equal(wikiLink('Topic.md', 'Topic#Heading', 'Heading'), '[[Topic#Heading]]');
	assert.equal(wikiLink('Topic.md', 'shown text', 'Heading'), '[[Topic#Heading|shown text]]');
	assert.equal(wikiLink('', '', 'Heading'), '[[#Heading]]');
	assert.equal(wikiLink('', 'Jump', 'Heading'), '[[#Heading|Jump]]');
	assert.equal(wikiLink('script.js', 'script.js'), '[[script.js]]');
	assert.equal(wikiLink('Spring 2026.md', 'Spring: 2026'), '[[Spring 2026|Spring: 2026]]');
	assert.equal(wikiLink('A B.md', 'A | B'), '[[A B|A | B]]');
	assert.equal(wikiLink('QA draft x.md', 'Q&A (draft) [x]'), null);
	assert.equal(wikiLink('bad[name].md', 'bad'), null);
	assert.equal(wikiLink('bad|name.md', 'bad'), null);
	assert.equal(wikiLink('https://example.com', 'example'), null);
	assert.equal(wikiLink('/abs/Topic.md', 'Topic'), null);
	assert.equal(wikiLink('', ''), null);
	assert.equal(markdownLink('Q&A (draft) [x]', 'QA draft x.md'), '[Q\\&A (draft) \\[x\\]](QA%20draft%20x.md)');
});

test('scanLinks and resolveLink handle Obsidian forms and multi-folder vaults', () => {
	const text = [
		'See [[Topic]], [[Topic#My Heading]], [[Topic|shown text]], [[Topic#My Heading|jump]],',
		'[[#Local Heading]], ![[picture.png]], ![[picture.png|300]], ![[SubNote]], and [md](Topic.md).',
		'```md',
		'[[InCodeFence]]',
		'```',
		'Inline `[[InInlineCode]]` stays literal.',
	].join('\n');
	const links = scanLinks(text);
	assert.deepEqual(
		links.map(l => ({kind: l.kind, dest: l.dest, anchor: l.anchor, alias: l.alias, image: l.image})),
		[
			{kind: 'wikilink', dest: 'Topic', anchor: '', alias: '', image: false},
			{kind: 'wikilink', dest: 'Topic', anchor: 'My Heading', alias: '', image: false},
			{kind: 'wikilink', dest: 'Topic', anchor: '', alias: 'shown text', image: false},
			{kind: 'wikilink', dest: 'Topic', anchor: 'My Heading', alias: 'jump', image: false},
			{kind: 'wikilink', dest: '', anchor: 'Local Heading', alias: '', image: false},
			{kind: 'embed', dest: 'picture.png', anchor: '', alias: '', image: true},
			{kind: 'embed', dest: 'picture.png', anchor: '', alias: '300', image: true},
			{kind: 'embed', dest: 'SubNote', anchor: '', alias: '', image: true},
			{kind: 'inline', dest: 'Topic.md', anchor: '', alias: '', image: false},
		]
	);

	const vault = new Set(['notes/Home.md', 'Topic.md', 'deep/SubNote.md', 'assets/picture.png', 'a/Dup.md', 'b/Dup.md']);
	assert.deepEqual(resolveLink(links[0], {from: 'notes/Home.md', files: vault}), {file: 'Topic.md', anchor: ''});
	assert.deepEqual(resolveLink(links[1], {from: 'notes/Home.md', files: vault}), {file: 'Topic.md', anchor: 'My Heading'});
	assert.deepEqual(resolveLink(links[2], {from: 'notes/Home.md', files: vault}), {file: 'Topic.md', anchor: ''});
	assert.deepEqual(resolveLink(links[4], {from: 'notes/Home.md', files: vault}), {file: 'notes/Home.md', anchor: 'Local Heading'});
	assert.deepEqual(resolveLink(links[5], {from: 'notes/Home.md', files: vault, sourceFiles: true}), {file: 'assets/picture.png', anchor: ''});
	assert.deepEqual(resolveLink(links[5], {from: 'notes/Home.md', files: vault, sourceFiles: false}), {unresolved: 'notNote'});
	assert.deepEqual(resolveLink(links[7], {from: 'notes/Home.md', files: vault}), {file: 'deep/SubNote.md', anchor: ''});
	assert.deepEqual(resolveLink(scanLinks('[[deep/SubNote]]')[0], {from: 'notes/Home.md', files: vault}), {file: 'deep/SubNote.md', anchor: ''});
	assert.deepEqual(resolveLink(scanLinks('[[Dup]]')[0], {from: 'notes/Home.md', files: vault}), {unresolved: 'ambiguous'});
	assert.deepEqual(resolveLink(scanLinks('[[Dup]]')[0], {from: 'a/Other.md', files: vault}), {file: 'a/Dup.md', anchor: ''});
	assert.deepEqual(resolveLink(scanLinks('[[b/Dup]]')[0], {from: 'a/Other.md', files: vault}), {file: 'b/Dup.md', anchor: ''});
});

test('buildLinkIndex, stageLinkIndex and Connections include wikilinks and Markdown links alike', () => {
	const texts = new Map([
		['Topic.md', '---\naliases: [Subject]\n---\n# Topic\n\n## My Heading\n'],
		['WikiLinker.md', '# Wiki\n\nRead [[Topic]] and [[Topic|custom]] and [[Topic#My Heading]] and [[Subject]].\n'],
		['MdLinker.md', '# Markdown\n\nRead [Topic](Topic.md) too.\n'],
		['Sub/Nested.md', '# Nested\n\nFrom subfolder: [[Topic]].\n'],
	]);
	const index = buildLinkIndex(texts);
	const incoming = new Set((index.in.get('Topic.md') || []).map(r => r.from));
	assert.deepEqual([...incoming].sort(), ['MdLinker.md', 'Sub/Nested.md', 'WikiLinker.md']);
	assert.equal((index.in.get('Topic.md') || []).length, 6);

	let streamed = buildLinkIndex(new Map());
	for (const [file, text] of texts) streamed = updateLinkIndex(streamed, file, text, {stream: true});
	const gen = stageLinkIndex(streamed);
	let step = gen.next();
	while (!step.done) step = gen.next();
	assert.deepEqual(step.value, index);

	assert.equal(headingSlug('My Heading!'), 'my-heading');
	assert.deepEqual(headingAnchors('# Notes on [[Topic|the topic]]\n').map(h => ({slug: h.slug, text: h.text})), [
		{slug: 'notes-on-the-topic', text: 'Notes on the topic'},
	]);
	const {candidates} = pickerCandidates(null, new Map([
		['Ref.md', '# See [[Topic|Main Topic]]\n'],
		['Other.md', '# Other\n'],
	]), {current: 'Other.md'});
	assert.equal(candidates[0].title, 'See Main Topic');
});

test('renameLinks rewrites wikilinks, aliases, anchors, embeds, and Markdown links in one step', () => {
	const texts = new Map([
		['Old.md', '---\naliases: [Nickname]\n---\n# Old\n\nSelf: [[Old#Part]]\n'],
		['Caller.md', '\uFEFF# Caller\r\n\r\n[[Old]], [[Old|shown]], [[Old#Part]], [[Old#Part|jump]], ![[Old]], [[Old.md]], [[Nickname]], [plain](Old.md#part).\r\n`[[Old]]`\r\n'],
	]);
	const index = buildLinkIndex(texts);
	const patches = renameLinks(index, texts, 'Old.md', 'New name.md');
	const byFile = new Map(patches.map(p => [p.file, p.text]));
	assert.equal(
		byFile.get('Caller.md'),
		'\uFEFF# Caller\r\n\r\n[[New name]], [[New name|shown]], [[New name#Part]], [[New name#Part|jump]], ![[New name]], [[New name.md]], [[Nickname]], [plain](New%20name.md#part).\r\n`[[Old]]`\r\n'
	);
	assert.equal(byFile.get('Old.md'), '---\naliases: [Nickname]\n---\n# Old\n\nSelf: [[New name#Part]]\n');
});

test('folder.rename atomically rewrites wikilinks and Markdown links across notes and updates ledgers', async () => {
	const row = owned('wiki-rename');
	const {folder, data, text} = row;
	try {
		await folder.create('# Topic\n\nSelf [[Topic#Details]].\n\n## Details\n', 'Topic.md');
		await folder.create('# First\n\nLinks: [[Topic]], [[Topic|the topic]], [[Topic#Details]], and [md](Topic.md).\n', 'First.md');
		await folder.create('# Unrelated\n\nNo links here.\n', 'Unrelated.md');
		const before = await folder.read();
		const id = before.index.notes['Topic.md'].id;
		const digest = await contentHash('# Topic\n\nSelf [[Topic#Details]].\n\n## Details\n');

		const result = await folder.rename({file: 'Topic.md', id, expectedDigest: digest, wanted: 'New name.md'});
		assert.equal(result.file, 'New name.md');
		assert.equal(result.written, 1);
		assert.equal(result.dropped, 0);
		assert.deepEqual(result.patchedFiles, [{
			file: 'First.md',
			text: '# First\n\nLinks: [[New name]], [[New name|the topic]], [[New name#Details]], and [md](New%20name.md).\n',
		}]);
		assert.equal(result.selfText, '# Topic\n\nSelf [[New name#Details]].\n\n## Details\n');

		assert.equal(data.has('Topic.md'), false);
		assert.equal(text('New name.md'), '# Topic\n\nSelf [[New name#Details]].\n\n## Details\n');
		assert.equal(text('First.md'), '# First\n\nLinks: [[New name]], [[New name|the topic]], [[New name#Details]], and [md](New%20name.md).\n');
		assert.equal(text('Unrelated.md'), '# Unrelated\n\nNo links here.\n');

		const inv = await folder.historyInventory();
		assert.equal(inv.unreadable.length, 0);
		const renamedManifest = inv.list.find(m => m.noteId === id);
		assert.equal(renamedManifest.canonical.head.metadata.filename, 'New name.md');
		const firstId = result.index.notes['First.md'].id;
		const firstManifest = inv.list.find(m => m.noteId === firstId);
		assert.equal(firstManifest.canonical.sha256, result.index.notes['First.md'].canonicalHistory);
	} finally {
		await folder.close();
	}
});

test('Notes picture resolver handles Obsidian ![[picture.png]] and rejects path escapes', () => {
	const notesSrc = readFileSync(new URL('../notes/notes.js', import.meta.url), 'utf8');
	const prog = declarations(notesSrc, ['RAPIER_NOTES_PICTURE_TYPES', '_rapierNotesPictureName']);
	const ctx = vm.createContext({
		Object,
		_rapierNotesCurrentFile: () => 'Home.md',
		_rapierNotesModel: () => Model,
		globalThis: {RapierNotesAttachments: {attachmentFromHref}},
	});
	ctx.globalThis = ctx;
	ctx.RapierNotesAttachments = {attachmentFromHref};
	vm.runInContext(prog, ctx);
	assert.equal(ctx._rapierNotesPictureName('?rapier-wiki=picture.png'), 'picture.png');
	assert.equal(ctx._rapierNotesPictureName('?rapier-wiki=attachments%2Fpicture.png'), 'picture.png');
	assert.equal(ctx._rapierNotesPictureName('?rapier-wiki=My%20Photo.webp#anchor'), 'My Photo.webp');
	assert.equal(ctx._rapierNotesPictureName('?rapier-wiki=diagram.svg'), 'diagram.svg');
	assert.equal(ctx._rapierNotesPictureName('attachments/picture.png'), 'picture.png');
	assert.equal(ctx._rapierNotesPictureName('?rapier-wiki=..%2Fsecret.png'), null);
	assert.equal(ctx._rapierNotesPictureName('?rapier-wiki=Topic'), null);
	assert.equal(ctx._rapierNotesPictureName('?rapier-wiki=doc.pdf'), null);
});

test('Notes followLink resolves wikilinks, jumps to headings, and creates missing notes on first tap', async () => {
	const libSrc = readFileSync(new URL('../notes/library.js', import.meta.url), 'utf8');
	const prog = declarations(libSrc, ['_rapierNotesJumpToAnchor', '_rapierNotesFollowLink', '_rapierNotesLibraryLinkMention']);
	const opened = [], jumped = [], created = [], toasts = [], admitted = [];
	const state = {
		current: 'Home.md',
		index: {notes: {
			'Home.md': {id: 'd:1'},
			'Existing.md': {id: 'd:2'},
			'Binned.md': {id: 'd:3', trashed: true},
		}},
		texts: new Map([
			['Home.md', '# Home\n\n[[Existing#My Heading]] [[NewTopic]] [[#Local Head]] [[Binned]]\n'],
			['Existing.md', '# Existing\n\n## My Heading\n'],
			['Binned.md', '# Binned\n'],
		]),
		noteTrail: [],
		notePlaces: [],
		loadGen: 1,
		readOnly: false,
	};
	const lib = {lidx: buildLinkIndex(state.texts), wikiCreating: false, from: state.texts, generation: 1};
	const ctx = vm.createContext({
		Set, Map, Object, Array, String, Promise, Date,
		_rapierNotes: state,
		_rapierNotesLib: lib,
		_rapierNotesLinksModule: () => Links,
		_rapierNotesModel: () => Model,
		_rapierNotesCurrentFile: () => state.current,
		_rapierNotesLibraryLinkIndex: () => lib.lidx,
		_rapierNotesLibraryLinksReady: () => true,
		_rapierNotesReadRow: () => ({revision: 'r1', bytes: 10}),
		_rapierNotesLibraryRefit: (text, spans) => spans.reduce((s, sp) => s.slice(0, sp.start) + sp.now + s.slice(sp.end), text),
		_rapierNotesLibraryTouch() {},
		_rapierNotesOpenSheet() {},
		_rapierNotesWriteIndex: async () => {},
		_rapierNotesStore: {bytes: {}, async write(f, t) { state.texts.set(f, t); }},
		_rapierNotesPlaceFirst: () => ({}),
		_rapierCaptureViewContinuity: () => ({scroll: 0}),
		_rapierSourceText: () => state.texts.get(state.current),
		_rapierJumpToHash: hash => { jumped.push(hash); return hash === '#my-heading' || hash === '#local-head'; },
		_rapierNotesOpenNote: async file => { opened.push(file); state.current = file; return true; },
		_rapierNotesWriteNew: async (text, wanted) => {
			created.push({text, wanted});
			state.index.notes[wanted] = {id: 'd:99'};
			return wanted;
		},
		_rapierNotesAdmit: (file, text) => { admitted.push({file, text}); state.texts.set(file, text); },
		showToast: (msg, kind) => toasts.push({msg, kind}),
		rapier: {access: {readOnly: false}},
		globalThis: {},
	});
	ctx.globalThis = ctx;
	vm.runInContext(prog, ctx);

	assert.equal(ctx._rapierNotesFollowLink('?rapier-wiki=#Local%20Head'), true);
	assert.equal(jumped.at(-1), '#local-head');

	assert.equal(ctx._rapierNotesFollowLink('?rapier-wiki=Existing#My%20Heading'), true);
	await new Promise(r => setTimeout(r, 0));
	assert.equal(opened.at(-1), 'Existing.md');
	assert.equal(jumped.at(-1), '#my-heading');
	state.current = 'Home.md';

	assert.equal(ctx._rapierNotesFollowLink('?rapier-wiki=Binned'), true);
	assert.equal(toasts.at(-1)?.msg, 'That note is in the recycle bin.');

	assert.equal(ctx._rapierNotesFollowLink('?rapier-wiki=NewTopic'), true);
	assert.equal(ctx._rapierNotesFollowLink('?rapier-wiki=NewTopic'), true);
	await new Promise(r => setTimeout(r, 10));
	assert.deepEqual(created, [{text: '# NewTopic\n', wanted: 'NewTopic.md'}]);
	assert.deepEqual(admitted, [{file: 'NewTopic.md', text: '# NewTopic\n'}]);
	assert.equal(opened.at(-1), 'NewTopic.md');
	assert.equal(toasts.some(t => t.kind === 'error'), false);

	state.current = 'Existing.md';
	state.texts.set('Mentioner.md', '# Mentioner\n\nSee Existing and also custom.\n');
	await ctx._rapierNotesLibraryLinkMention('Existing.md', {file: 'Mentioner.md', start: 17, end: 25, was: 'Existing', revision: 'r1', bytes: 10, generation: 1});
	assert.equal(state.texts.get('Mentioner.md'), '# Mentioner\n\nSee [[Existing]] and also custom.\n');
	await ctx._rapierNotesLibraryLinkMention('Existing.md', {file: 'Mentioner.md', start: 39, end: 45, was: 'custom', revision: 'r1', bytes: 10, generation: 1});
	assert.equal(state.texts.get('Mentioner.md'), '# Mentioner\n\nSee [[Existing]] and also [[Existing|custom]].\n');
});

test('Notes picker writes [[Title]], [[target|alias]], and falls back to Markdown for bracketed titles', async () => {
	const libSrc = readFileSync(new URL('../notes/library.js', import.meta.url), 'utf8');
	const prog = declarations(libSrc, ['_rapierNotesPickerChoose']);
	async function pick({file, title, alias = null, sourceEdit = false}) {
		const insertedHtml = [], insertedText = [];
		const node = {isConnected: true, nodeValue: 'See [[x', parentElement: {closest: sel => sel === '.block-edit' ? {} : sourceEdit && sel === '.block-wrapper--source-edit' ? {} : null}};
		const caret = {node, offset: 7, span: 3, query: 'x'};
		const host = {isContentEditable: true, contains: () => true, closest: () => null, focus() {}};
		const picker = {rows: [file], aliases: [alias], at: 0, create: null, host, caret, el: {contains: () => false}};
		const ctx = vm.createContext({
			String, Math, encodeURIComponent,
			_rapierNotesLib: {picker},
			_rapierNotes: {current: 'Home.md', texts: new Map([[file, '# ' + title + '\n']]), index: {notes: {}}},
			_rapierNotesLinksModule: () => Links,
			_rapierNotesLibraryTitle: () => title,
			_rapierNotesPickerCaret: () => caret,
			_rapierNotesPickerClose() {},
			_rapierHoldTypingCompletion: () => fn => fn(),
			_rangeInsertHTML: html => insertedHtml.push(html),
			window: {getSelection: () => ({removeAllRanges() {}, addRange() {}})},
			document: {activeElement: host, createRange: () => ({setStart() {}, setEnd() {}}), execCommand: (_cmd, _ui, text) => { insertedText.push(text); return true; }},
		});
		vm.runInContext(prog, ctx);
		await ctx._rapierNotesPickerChoose(0);
		return {insertedHtml, insertedText};
	}

	const plain = await pick({file: 'Garden plan.md', title: 'Garden plan'});
	assert.equal(plain.insertedHtml.length, 1);
	assert.match(plain.insertedHtml[0], /data-rapier-source="%5B%5BGarden%20plan%5D%5D"/);
	assert.match(plain.insertedHtml[0], /href="\?rapier-wiki=Garden%20plan">Garden plan<\/a>/);

	const aliased = await pick({file: 'Garden plan.md', title: 'Garden plan', alias: 'Yard'});
	assert.match(aliased.insertedHtml[0], /data-rapier-source="%5B%5BGarden%20plan%7CYard%5D%5D"/);
	assert.match(aliased.insertedHtml[0], /href="\?rapier-wiki=Garden%20plan">Yard<\/a>/);

	const bracketed = await pick({file: 'QA draft x.md', title: 'Q&A (draft) [x]'});
	assert.match(bracketed.insertedHtml[0], /^<a href="QA%20draft%20x\.md">Q&amp;A \(draft\) \[x\]<\/a>$/);

	const rawWiki = await pick({file: 'Garden plan.md', title: 'Garden plan', sourceEdit: true});
	assert.deepEqual(rawWiki.insertedText, ['[[Garden plan]]']);

	const rawAlias = await pick({file: 'Garden plan.md', title: 'Garden plan', alias: 'Yard', sourceEdit: true});
	assert.deepEqual(rawAlias.insertedText, ['[[Garden plan|Yard]]']);
});

test('Obsidian cross-folder wikilinks, shortest unique stems, batch renameFiles, folder rankTargets, and folder create-on-tap', async () => {
	const vaultFiles = ['Index.md', 'Projects/Roadmap.md', 'Work/Meeting.md', 'Home/Meeting.md'];
	assert.equal(wikiLink('Projects/Roadmap.md', 'Roadmap', '', {files: vaultFiles}), '[[Roadmap]]');
	assert.equal(wikiLink('Projects/Roadmap.md', '2026 Plan', '', {files: vaultFiles}), '[[Roadmap|2026 Plan]]');
	assert.equal(wikiLink('Work/Meeting.md', 'Meeting', '', {files: vaultFiles}), '[[Work/Meeting|Meeting]]');
	assert.equal(wikiLink('Work/Meeting.md', '', '', {files: vaultFiles}), '[[Work/Meeting]]');

	const texts = new Map([
		['Index.md', '# Index\n\nSee [[Roadmap]] and [[Work/Meeting|Work sync]].\n'],
		['Projects/Specs/Architecture.md', '# Architecture\n\nParent [[Roadmap]], explicit [[Projects/Roadmap]], relative [[../Roadmap]], and [md](../Roadmap.md).\n'],
		['Projects/Roadmap.md', '# Roadmap\n\nSee [arch](Specs/Architecture.md) and [[Architecture]].\n'],
		['Work/Meeting.md', '# Meeting\n\nNotes.\n'],
		['Home/Meeting.md', '# Meeting\n\nFamily.\n'],
	]);
	const idx = buildLinkIndex(texts);
	const single = renameLinks(idx, texts, 'Projects/Roadmap.md', 'Projects/Masterplan.md');
	const singleMap = new Map(single.map(p => [p.file, p.text]));
	assert.equal(singleMap.get('Index.md'), '# Index\n\nSee [[Masterplan]] and [[Work/Meeting|Work sync]].\n');
	assert.equal(
		singleMap.get('Projects/Specs/Architecture.md'),
		'# Architecture\n\nParent [[Masterplan]], explicit [[Projects/Masterplan]], relative [[../Masterplan]], and [md](../Masterplan.md).\n'
	);

	const collide = renameLinks(idx, texts, 'Projects/Roadmap.md', 'Projects/Meeting.md');
	const collideMap = new Map(collide.map(p => [p.file, p.text]));
	assert.equal(collideMap.get('Index.md'), '# Index\n\nSee [[Projects/Meeting]] and [[Work/Meeting|Work sync]].\n');

	const batch = renameFiles(idx, texts, [
		['Work/Meeting.md', 'Office/Meeting.md'],
		['Projects/Roadmap.md', 'Archive/Roadmap.md'],
	]);
	const batchMap = new Map(batch.map(p => [p.file, p.text]));
	assert.equal(batchMap.get('Index.md'), '# Index\n\nSee [[Roadmap]] and [[Office/Meeting|Work sync]].\n');
	assert.equal(
		batchMap.get('Projects/Specs/Architecture.md'),
		'# Architecture\n\nParent [[Roadmap]], explicit [[Archive/Roadmap]], relative [[../../Archive/Roadmap]], and [md](../../Archive/Roadmap.md).\n'
	);
	assert.equal(batchMap.get('Projects/Roadmap.md'), '# Roadmap\n\nSee [arch](../Projects/Specs/Architecture.md) and [[Architecture]].\n');

	const {candidates} = pickerCandidates(idx, texts, {current: 'Index.md'});
	assert.equal(rankTargets('Work/Meet', candidates)[0]?.file, 'Work/Meeting.md');

	const libSrc = readFileSync(new URL('../notes/library.js', import.meta.url), 'utf8');
	const prog = declarations(libSrc, ['_rapierNotesJumpToAnchor', '_rapierNotesFollowLink']);
	const created = [];
	const state = {
		current: 'Index.md',
		index: {notes: {'Index.md': {id: 'd:1'}}},
		texts: new Map([['Index.md', '# Index\n\n[[Projects/New Spec]]\n']]),
		noteTrail: [], notePlaces: [], loadGen: 1, readOnly: false,
	};
	const ctx = vm.createContext({
		Set, Map, Object, Array, String, Promise, Date,
		_rapierNotes: state,
		_rapierNotesLib: {lidx: buildLinkIndex(state.texts), wikiCreating: false},
		_rapierNotesLinksModule: () => Links,
		_rapierNotesModel: () => Model,
		_rapierNotesCurrentFile: () => state.current,
		_rapierNotesLibraryLinkIndex: () => buildLinkIndex(state.texts),
		_rapierNotesStore: {bytes: {}},
		_rapierNotesPlaceFirst: () => ({}),
		_rapierCaptureViewContinuity: () => ({}),
		_rapierSourceText: () => state.texts.get(state.current),
		_rapierJumpToHash: () => false,
		_rapierNotesOpenNote: async file => { state.current = file; return true; },
		_rapierNotesWriteNew: async (text, wanted, place) => {
			created.push({text, wanted, place: JSON.parse(JSON.stringify(place))});
			state.index.notes[wanted] = {id: 'd:2'};
			return wanted;
		},
		_rapierNotesAdmit: (file, text) => { state.texts.set(file, text); },
		showToast() {},
		rapier: {access: {readOnly: false}},
		globalThis: {},
	});
	ctx.globalThis = ctx;
	vm.runInContext(prog, ctx);
	assert.equal(ctx._rapierNotesFollowLink('?rapier-wiki=Projects%2FNew%20Spec'), true);
	await new Promise(r => setTimeout(r, 10));
	assert.deepEqual(created, [{text: '# New Spec\n', wanted: 'Projects/New Spec.md', place: {category: 'Projects'}}]);
});

test('Obsidian #^block anchors, Unicode/hierarchical heading jumps, and ![[note]] / ![[note#heading]] / ![[note#^block]] embeds', () => {
	const src = [
		'---',
		'aliases: [Garden]',
		'tags: [home, plants]',
		'---',
		'# Summer Garden Plan',
		'',
		'Mix compost and perlite evenly. ^soil-mix',
		'',
		'- Water deeply at dawn ^watering-rule',
		'- Mulch around roots',
		'',
		'| Bed | Crop |',
		'| --- | --- |',
		'| North | Tomatoes |',
		'^crop-table',
		'',
		'## Événements clés',
		'',
		'### 🚦 Preflight',
		'',
		'Check frost dates.',
		'',
		'## Harvest',
		'',
		'Pick basil weekly.',
	].join('\n');

	assert.deepEqual(blockAnchors(src).map(b => b.id), ['soil-mix', 'watering-rule', 'crop-table']);
	assert.equal(extractWikiEmbed(src, '^soil-mix'), 'Mix compost and perlite evenly.\n');
	assert.equal(extractWikiEmbed(src, '^watering-rule'), '- Water deeply at dawn\n');
	assert.equal(extractWikiEmbed(src, '^crop-table'), '| Bed | Crop |\n| --- | --- |\n| North | Tomatoes |\n');
	assert.equal(extractWikiEmbed(src, 'Événements clés'), '## Événements clés\n\n### 🚦 Preflight\n\nCheck frost dates.\n');
	assert.equal(extractWikiEmbed(src, 'Événements clés#🚦 Preflight'), '### 🚦 Preflight\n\nCheck frost dates.\n');
	assert.equal(extractWikiEmbed(src, '').startsWith('# Summer Garden Plan\n'), true);

	const libSrc = readFileSync(new URL('../notes/library.js', import.meta.url), 'utf8');
	const prog = declarations(libSrc, ['_rapierNotesAsciiHeadingSlug', '_rapierNotesJumpToAnchor']);
	const jumped = [];
	const h2 = {tagName: 'H2', id: 'vnements-cls', textContent: 'Événements clés'};
	const h3 = {tagName: 'H3', id: 'preflight', textContent: '🚦 Preflight'};
	const pBlock = {id: '', textContent: 'Mix compost and perlite evenly. ^soil-mix', classList: {contains: () => true}};
	const host = {
		querySelector: () => null,
		querySelectorAll: sel => sel.includes('h1') ? [h2, h3] : [pBlock],
	};
	const ctx = vm.createContext({
		String, Number, RegExp, encodeURIComponent, decodeURIComponent,
		_rapierNotesLinksModule: () => Links,
		_rapierJumpToHash: hash => { jumped.push(hash); return hash === '#vnements-cls' || hash === '#preflight' || hash === '#%5Esoil-mix'; },
		document: {getElementById: id => id === 'editor-blocks' ? host : null},
	});
	vm.runInContext(prog, ctx);
	assert.equal(ctx._rapierNotesJumpToAnchor('^soil-mix'), true);
	assert.equal(pBlock.id, '^soil-mix');
	assert.equal(jumped.at(-1), '#%5Esoil-mix');
	assert.equal(ctx._rapierNotesJumpToAnchor('Événements clés'), true);
	assert.equal(jumped.at(-1), '#vnements-cls');
	assert.equal(ctx._rapierNotesJumpToAnchor('Événements clés#🚦 Preflight'), true);
	assert.equal(jumped.at(-1), '#preflight');
});

test('Obsidian media wikilinks and embeds (PDF, audio, pictures) work in Notes attachments and Plain Sync', async t => {
	const md = '# Media\n\nSee [[Reference.pdf]], ![[Voice.mp3]], ![[diagram.png]], and [rel](../attachments/Reference.pdf).\n';
	const found = attachmentsOf(md);
	assert.deepEqual(found.map(r => r.name), ['Reference.pdf', 'Voice.mp3', 'diagram.png', 'Reference.pdf']);
	assert.equal(attachmentFromHref('?rapier-wiki=Reference.pdf'), 'Reference.pdf');
	assert.equal(attachmentFromHref('../attachments/Reference.pdf'), 'Reference.pdf');
	const renamed = rewriteAttachmentNames(md, new Map([['Reference.pdf', 'Reference 2.pdf'], ['diagram.png', 'diagram 2.png']]));
	assert.equal(
		renamed,
		'# Media\n\nSee [[Reference 2.pdf]], ![[Voice.mp3]], ![[diagram 2.png]], and [rel](attachments/Reference%202.pdf).\n'
	);

	const remote = memoryPlainStore();
	const dev = owned('wiki-media-sync');
	t.after(() => dev.folder.close());
	const png = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);
	await dev.folder.createAttachment('diagram.png', png, {exact: true});
	await dev.folder.create('# Index\n\n![[diagram.png]] and ![[attachments/diagram.png]]\n', 'Index.md');
	const session = createPlainSession({
		folder: dev.folder, store: remote.store, provider: 'webdav', place: 'Notes',
		device: 'wiki-m1', destination: 'c'.repeat(64), binding: {storePlace: remote.store.place}, media: true, cards: true,
	});
	await session.connect();
	let settled;
	for (let i = 0; i < 4; i++) { settled = await session.syncNow(); if (settled.state === 'synced') break; }
	assert.equal(settled.state, 'synced');
	assert.equal(remote.app.read('Index.md'), '# Index\n\n![[diagram.png]] and ![[attachments/diagram.png]]\n');
});

test('Nested Obsidian folders work in Notes folder.create/moveFiles and Plain Sync without touching .obsidian', async t => {
	assert.equal(Model.isMarkdownNote('Projects/Roadmap.md'), true);
	assert.equal(Model.isMarkdownNote('Projects/Specs/Architecture.md'), true);
	assert.equal(Model.isMarkdownNote('.obsidian/app.json'), false);
	assert.equal(Model.isMarkdownNote('attachments/Fake.md'), false);
	assert.equal(Model.isMarkdownNote('../Escape.md'), false);

	const row = owned('nested-vault');
	const peer = owned('nested-vault-peer');
	t.after(() => row.folder.close());
	t.after(() => peer.folder.close());
	const {folder, data, text} = row;

	await folder.create('# Index\n\nSee [[Roadmap]], [[Work/Meeting]], and [[Home/Meeting]].\n', 'Index.md');
	await folder.create('# Roadmap\n\nSee [arch](Specs/Architecture.md).\n', 'Projects/Roadmap.md');
	await folder.create('# Architecture\n\nBack to [[Roadmap]].\n', 'Projects/Specs/Architecture.md');
	await folder.create('# Meeting\n\nWork agenda.\n', 'Work/Meeting.md');
	await folder.create('# Meeting\n\nHome chores.\n', 'Home/Meeting.md');

	const snap = await folder.read();
	assert.equal(snap.index.notes['Projects/Roadmap.md'].category, 'Projects');
	assert.equal(snap.index.notes['Work/Meeting.md'].category, 'Work');

	const moved = await folder.moveFiles([
		['Work/Meeting.md', 'Office/Meeting.md'],
		['Projects/Roadmap.md', 'Archive/Roadmap.md'],
	]);
	assert.equal(data.has('Work/Meeting.md'), false);
	assert.equal(data.has('Office/Meeting.md'), true);
	assert.equal(data.has('Archive/Roadmap.md'), true);
	assert.equal(text('Index.md'), '# Index\n\nSee [[Roadmap]], [[Office/Meeting]], and [[Home/Meeting]].\n');
	assert.equal(text('Archive/Roadmap.md'), '# Roadmap\n\nSee [arch](../Projects/Specs/Architecture.md).\n');
	assert.equal(moved.index.notes['Office/Meeting.md'].category, 'Office');

	const remote = memoryPlainStore();
	const s1 = createPlainSession({folder, store: remote.store, provider: 'webdav', place: 'Vault', device: 'n1', destination: 'd'.repeat(64), binding: {storePlace: remote.store.place}, media: true, cards: true});
	const s2 = createPlainSession({folder: peer.folder, store: remote.store, provider: 'webdav', place: 'Vault', device: 'n2', destination: 'd'.repeat(64), binding: {storePlace: remote.store.place}, media: true, cards: true});
	await s1.connect();
	for (let i = 0; i < 4; i++) if ((await s1.syncNow()).state === 'synced') break;
	await s2.connect();
	for (let i = 0; i < 4; i++) if ((await s2.syncNow()).state === 'synced') break;
	assert.equal(peer.text('Archive/Roadmap.md'), '# Roadmap\n\nSee [arch](../Projects/Specs/Architecture.md).\n');
	assert.equal(peer.text('Office/Meeting.md'), '# Meeting\n\nWork agenda.\n');
	assert.equal(peer.text('Projects/Specs/Architecture.md'), '# Architecture\n\nBack to [[Roadmap]].\n');
});

test('createDirectoryByteStore mounts an external Obsidian vault without polluting it with Rapier sidecars', async () => {
	const diskFiles = new Map([
		['.obsidian/app.json', new TextEncoder().encode('{"strictLineBreaks":false}')],
		['Board.canvas', new TextEncoder().encode('{"nodes":[]}')],
		['Index.md', new TextEncoder().encode('# Index\n\nHello [[Sunset Notice]].\n')],
		['Sunset Notice.md', new TextEncoder().encode('# Sunset Notice\n\nRetiring legacy API.\n')],
	]);
	function makeDirHandle(prefix = '') {
		return {
			kind: 'directory',
			name: prefix ? prefix.split('/').at(-1) : 'vault',
			async getDirectoryHandle(name, opts = {}) {
				const full = prefix ? prefix + '/' + name : name;
				const exists = [...diskFiles.keys()].some(k => k.startsWith(full + '/')) || diskFiles.has(full + '/.dir');
				if (!exists && !opts.create) throw Object.assign(new Error('NotFound'), {name: 'NotFoundError'});
				if (!exists && opts.create) diskFiles.set(full + '/.dir', new Uint8Array());
				return makeDirHandle(full);
			},
			async getFileHandle(name, opts = {}) {
				const full = prefix ? prefix + '/' + name : name;
				if (!diskFiles.has(full) && !opts.create) throw Object.assign(new Error('NotFound'), {name: 'NotFoundError'});
				if (!diskFiles.has(full) && opts.create) diskFiles.set(full, new Uint8Array());
				return {
					kind: 'file', name,
					async getFile() {
						const b = diskFiles.get(full);
						if (!b) throw Object.assign(new Error('NotFound'), {name: 'NotFoundError'});
						return new File([b], name, {lastModified: 1700000000000});
					},
					async createWritable() {
						const chunks = [];
						return {
							async write(c) { chunks.push(c instanceof Uint8Array ? c : new Uint8Array(await new Blob([c]).arrayBuffer())); },
							async close() {
								const out = new Uint8Array(chunks.reduce((n, x) => n + x.length, 0));
								let at = 0; for (const x of chunks) { out.set(x, at); at += x.length; }
								diskFiles.set(full, out);
							},
						};
					},
				};
			},
			async removeEntry(name) {
				const full = prefix ? prefix + '/' + name : name;
				diskFiles.delete(full);
				diskFiles.delete(full + '/.dir');
			},
			async *[Symbol.asyncIterator]() {
				const seenDirs = new Set();
				for (const key of [...diskFiles.keys()]) {
					if (prefix && !key.startsWith(prefix + '/')) continue;
					const rest = prefix ? key.slice(prefix.length + 1) : key;
					if (rest === '.dir') continue;
					if (!rest.includes('/')) yield [rest, await this.getFileHandle(rest)];
					else {
						const childDir = rest.slice(0, rest.indexOf('/'));
						if (!seenDirs.has(childDir)) { seenDirs.add(childDir); yield [childDir, makeDirHandle(prefix ? prefix + '/' + childDir : childDir)]; }
					}
				}
			},
		};
	}

	const privateMem = new Map();
	const privateStore = createByteStore({memory: privateMem});
	const vaultStore = createDirectoryByteStore({handle: makeDirHandle(''), privateStore});
	const locks = {
		async request(_name, optsOrFn, maybeFn) {
			const fn = typeof optsOrFn === 'function' ? optsOrFn : maybeFn;
			return fn({name: 'lock'});
		},
	};
	const folder = createFolder({store: vaultStore, locks, shared: false, scope: 'vault-unit'});
	try {
		const snap = await folder.read();
		assert.deepEqual(Object.keys(snap.index.notes).sort(), ['Index.md', 'Sunset Notice.md']);

		await folder.create('# Roadmap\n\nPlan.\n', 'Projects/Roadmap.md');
		assert.equal(diskFiles.has('Projects/Roadmap.md'), true);
		for (const k of diskFiles.keys()) {
			assert.equal(k === 'notes.json' || k.startsWith('history/') || k.startsWith('.rapier'), false, 'sidecar leaked into vault: ' + k);
		}
		assert.equal(new TextDecoder().decode(diskFiles.get('.obsidian/app.json')), '{"strictLineBreaks":false}');
		assert.equal(new TextDecoder().decode(diskFiles.get('Board.canvas')), '{"nodes":[]}');

		const cur = await folder.read();
		const snId = cur.index.notes['Sunset Notice.md'].id;
		await folder.readCanonical({file: 'Sunset Notice.md', id: snId});
		await folder.controls({file: 'Sunset Notice.md', id: snId, fields: {trashed: true}});
		assert.equal(diskFiles.has('Sunset Notice.md'), false, 'trashed note must be removed from vault disk');
		assert.equal(new TextDecoder().decode(diskFiles.get('Index.md')), '# Index\n\nHello [[Sunset Notice]].\n');
	} finally {
		await folder.close();
	}
});
