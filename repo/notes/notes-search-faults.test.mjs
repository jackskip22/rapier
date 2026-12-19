import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import '../agent/markdown-server.mjs';
import {
	buildSearchIndex, beginSearchIndex, hydrateSearchIndex,
	packSearchProjection, unpackSearchProjection, projectText,
	search, confirmSearch, snippetFor, switcherCatalogue, rankSwitcher,
	createSearchIndexRunner, createSearchQueryRunner, installSearchWorker,
	SEARCH_WORKER_CHARS,
} from './search.mjs';
import * as Links from './links.mjs';
import {declarations} from '../tools/check-satellite-support.mjs';

function makeWorkerPair() {
	const mainListeners = [];
	const workerListeners = [];
	const workerScope = {
		addEventListener(type, fn) {
			if (type === 'message') workerListeners.push(fn);
		},
		postMessage(data) {
			const copy = structuredClone(data);
			queueMicrotask(() => {
				for (const fn of mainListeners) fn({data: copy});
			});
		},
	};
	installSearchWorker(workerScope);
	return {
		set onmessage(fn) {
			mainListeners.length = 0;
			if (fn) mainListeners.push(fn);
		},
		get onmessage() {
			return mainListeners[0] || null;
		},
		onerror: null,
		onmessageerror: null,
		postMessage(data) {
			const copy = structuredClone(data);
			queueMicrotask(() => {
				for (const fn of workerListeners) fn({data: copy});
			});
		},
		terminate() {
			mainListeners.length = 0;
			workerListeners.length = 0;
		},
	};
}

test('Chinese, Japanese and Thai notes are found from the middle of a word, including in the search worker, while English results stay unchanged', async () => {
	const largePadding = '\n\n' + 'Plain filler paragraph for worker routing. '.repeat(Math.ceil(SEARCH_WORKER_CHARS / 40));
	const texts = new Map([
		['zh-prc.md', '# 中华人民共和国\n\n国家图书馆藏书目录\n'],
		['zh-ml.md', '# 机器学习与人工智能\n\n深度学习模型训练' + largePadding],
		['ja-tokyo.md', '# 東京タワーの夜景\n\n東海道新幹線で京都へ行く\n'],
		['ja-cg.md', '# コンピューターグラフィックス\n\nレンダリングパイプライン' + largePadding],
		['ja-kaki.md', '# かき\n\n秋にかきを食べる\n'],
		['th-bkk.md', '# กรุงเทพมหานคร\n\nมหาวิทยาลัยธรรมศาสตร์' + largePadding],
		['th-ice.md', '# น้ำแข็งใส\n\nของหวานเย็นชื่นใจ\n'],
		['en-mid.md', '# Concatenate strings\n\nScatter plots and educated guesses.\n'],
		['en-cat.md', '# Cat care\n\nCatalog of categories.\n'],
		['en-search.md', '# Search architecture\n\nFast indexing for plain markdown notes.\n'],
		['en-tax.md', '# Taxonomy\n\nTax rules.\n'],
	]);
	const sidecar = {
		notes: Object.fromEntries([...texts.keys()].map((file, i) => [file, {modified: 1000 - i}])),
		sections: [],
	};

	const englishChecks = [
		['cat', [{file: 'en-cat.md', score: 8, matched: ['title']}]],
		['cata', [{file: 'en-cat.md', score: 2, matched: ['title']}]],
		['catal', [{file: 'en-cat.md', score: 0.5, matched: ['body']}]],
		['concatenate', [{file: 'en-mid.md', score: 8, matched: ['title']}]],
		['serach', [{file: 'en-search.md', score: 2, matched: ['title']}]],
		['markdown notes', [{file: 'en-search.md', score: 2, matched: ['body']}]],
		['"plain markdown"', [{file: 'en-search.md', score: 4, matched: ['body']}]],
		['tax', [{file: 'en-tax.md', score: 4, matched: ['title']}]],
	];

	const index = buildSearchIndex(texts, sidecar);
	for (const [q, expected] of englishChecks) {
		const actual = confirmSearch(search(index, q), texts).results;
		assert.deepEqual(actual, expected, 'English query changed: ' + q);
	}

	const midWordQueries = [
		['华人', ['zh-prc.md']],
		['和国', ['zh-prc.md']],
		['人民共和国', ['zh-prc.md']],
		['书馆', ['zh-prc.md']],
		['器学', ['zh-ml.md']],
		['习模', ['zh-ml.md']],
		['タワー', ['ja-tokyo.md']],
		['タワ', ['ja-tokyo.md']],
		['海道新幹', ['ja-tokyo.md']],
		['幹線', ['ja-tokyo.md']],
		['ピュータ', ['ja-cg.md']],
		['グラフィ', ['ja-cg.md']],
		['リングパ', ['ja-cg.md']],
		['เทพ', ['th-bkk.md']],
		['มหานคร', ['th-bkk.md']],
		['วิทยาลัย', ['th-bkk.md']],
		['ศาสตร์', ['th-bkk.md']],
		['แข็ง', ['th-ice.md']],
	];

	for (const [q, expectedFiles] of midWordQueries) {
		const actual = confirmSearch(search(index, q), texts).results.map(r => r.file);
		assert.deepEqual(actual, expectedFiles, 'Mid-word query failed: ' + q);
	}

	assert.deepEqual(search(index, 'かぎ').results, []);
	assert.deepEqual(search(index, 'がぎ').results, []);
	assert.deepEqual(search(index, 'かき').results.map(r => r.file), ['ja-kaki.md']);

	const zhSnippet = snippetFor(index.notes.get('zh-prc.md'), '华人', texts.get('zh-prc.md'));
	assert.equal(zhSnippet.text.slice(zhSnippet.from, zhSnippet.to), '华人');
	const jaSnippet = snippetFor(index.notes.get('ja-tokyo.md'), 'タワ', texts.get('ja-tokyo.md'));
	assert.equal(jaSnippet.text.slice(jaSnippet.from, jaSnippet.to), 'タワ');
	const thSnippet = snippetFor(index.notes.get('th-bkk.md'), 'เทพ', texts.get('th-bkk.md'));
	assert.ok(thSnippet.to > thSnippet.from && thSnippet.text.slice(thSnippet.from, thSnippet.to).startsWith('เท'));

	const cat = switcherCatalogue(index);
	assert.deepEqual(rankSwitcher(cat, '华人').map(r => r.id), ['zh-prc.md']);
	assert.deepEqual(rankSwitcher(cat, 'タワー').map(r => r.id), ['ja-tokyo.md']);
	assert.deepEqual(rankSwitcher(cat, 'เทพ').map(r => r.id), ['th-bkk.md']);

	const packed = packSearchProjection(index.notes.get('zh-prc.md'));
	const unpacked = unpackSearchProjection(packed);
	assert.ok(unpacked);
	const hydrated = hydrateSearchIndex(beginSearchIndex(new Map(), sidecar), [{file: 'zh-prc.md', projection: {search: unpacked}}]).index;
	assert.deepEqual(search(hydrated, '华人').results.map(r => r.file), ['zh-prc.md']);

	const workerTexts = new Map(texts);
	for (let i = 0; i < 205; i++) workerTexts.set(`pad-${i}.md`, `# Pad ${i}\n\nFiller note ${i}.\n`);
	const workerSidecar = {
		notes: Object.fromEntries([...workerTexts.keys()].map((file, i) => [file, {modified: 5000 - i}])),
		sections: [],
	};

	let state = beginSearchIndex(workerTexts, workerSidecar);
	let links = Links.buildLinkIndex(new Map());
	let doneResolve;
	const donePromise = new Promise(resolve => { doneResolve = resolve; });
	let runner;
	let pumping = false;
	const pump = () => {
		if (pumping) return;
		pumping = true;
		queueMicrotask(() => {
			pumping = false;
			while (runner.step()) {}
			if (state.done && !runner.waiting && !runner.linksPending) doneResolve();
		});
	};
	runner = createSearchIndexRunner({
		getState: () => state,
		setState: next => { state = next; },
		getLinks: () => links,
		setLinks: next => { links = next; },
		createWorker: makeWorkerPair,
		wake: pump,
	});
	pump();
	await donePromise;
	runner.cancel();

	const queryRunner = createSearchQueryRunner({createWorker: makeWorkerPair});
	try {
		for (const [q, expectedFiles] of midWordQueries) {
			const full = await queryRunner.query(state.index, q);
			assert.deepEqual(full.results.map(r => r.file), expectedFiles, 'Worker full query failed: ' + q);
			const compact = await queryRunner.query(state.index, q, {compact: true});
			assert.deepEqual([...compact.found.keys()], expectedFiles, 'Worker compact query failed: ' + q);
		}
		for (const [q, expected] of englishChecks) {
			const full = await queryRunner.query(state.index, q);
			const confirmed = confirmSearch(full, workerTexts).results.map(({file, matched}) => ({file, matched}));
			assert.deepEqual(confirmed, expected.map(({file, matched}) => ({file, matched})), 'Worker English query changed: ' + q);
		}
	} finally {
		queryRunner.close();
	}
});

test('multi-word tags used in a note are offered by tag completion and inserted whole', async () => {
	const libSrc = readFileSync(new URL('./library.js', import.meta.url), 'utf8');
	const prog = declarations(libSrc, [
		'RAPIER_NOTES_PICKER_MAX',
		'_rapierNotesPickerCaret',
		'_rapierNotesTagChoices',
		'_rapierNotesPickerChoose',
	]);

	const texts = new Map([
		['Sprint.md', '# Sprint\n\nTracking #work in progress# and #work items.\n'],
		['Field.md', '---\ntags: [work in progress, field notes]\n---\n# Field\n\nObservations.\n'],
		['Trash.md', '# Old\n\n#secret plan#\n'],
	]);
	const sidecar = {
		notes: {
			'Sprint.md': {modified: 30},
			'Field.md': {modified: 20},
			'Trash.md': {modified: 10, trashed: true},
		},
		sections: [],
	};
	const sidx = buildSearchIndex(texts, sidecar);

	let currentText = '';
	let focusOffset = 0;
	const host = {isContentEditable: true, contains: node => node === textNode, closest: () => null, focus() {}};
	const textNode = {
		nodeType: 3,
		isConnected: true,
		get nodeValue() { return currentText; },
		set nodeValue(v) { currentText = v; },
		parentElement: {closest: sel => sel === '.block-edit' ? host : null},
	};
	let selectedRange = null;
	const pickerState = {el: {contains: () => false}};

	const ctx = vm.createContext({
		String, Math, Map, Set, Array, RegExp, Object,
		Node: {TEXT_NODE: 3},
		_rapierNotesLib: {picker: pickerState},
		_rapierNotes: {current: 'Sprint.md', index: sidecar, texts},
		_rapierNotesLibrarySearchIndex: () => sidx,
		_rapierNotesLinksModule: () => Links,
		_rapierNotesPickerClose() { pickerState.closed = true; },
		window: {
			getSelection: () => ({
				rangeCount: 1,
				isCollapsed: true,
				focusNode: textNode,
				get focusOffset() { return focusOffset; },
				removeAllRanges() { selectedRange = null; },
				addRange(r) { selectedRange = r; },
			}),
		},
		document: {
			activeElement: host,
			createRange: () => ({
				start: 0,
				end: 0,
				setStart(_node, start) { this.start = start; },
				setEnd(_node, end) { this.end = end; },
			}),
			execCommand(cmd, _ui, inserted) {
				assert.equal(cmd, 'insertText');
				assert.ok(selectedRange);
				currentText = currentText.slice(0, selectedRange.start) + inserted + currentText.slice(selectedRange.end);
				focusOffset = selectedRange.start + inserted.length;
				return true;
			},
		},
	});
	vm.runInContext(prog, ctx);

	const caretAt = text => {
		currentText = text;
		focusOffset = text.length;
		return ctx._rapierNotesPickerCaret();
	};

	const c1 = caretAt('Status: #w');
	assert.equal(c1?.tag, true);
	assert.equal(c1?.query, 'w');
	assert.equal(c1?.span, 2);

	const c2 = caretAt('Status: #work ');
	assert.equal(c2?.tag, true);
	assert.equal(c2?.query, 'work ');
	assert.equal(c2?.span, 6);

	const c3 = caretAt('Status: #work\u00a0in');
	assert.equal(c3?.tag, true);
	assert.equal(c3?.query, 'work in');
	assert.equal(c3?.span, 8);

	assert.equal(caretAt('# Heading'), null);
	assert.equal(caretAt('#work in progress# '), null);
	const afterClosed = caretAt('#work in progress# #f');
	assert.equal(afterClosed?.tag, true);
	assert.equal(afterClosed?.query, 'f');
	assert.equal(afterClosed?.span, 2);

	const choicesW = Array.from(ctx._rapierNotesTagChoices('w'), r => ({tag: r.tag, count: r.count}));
	assert.deepEqual(choicesW, [
		{tag: 'work in progress', count: 2},
		{tag: 'work', count: 1},
	]);
	const choicesWorkSpace = Array.from(ctx._rapierNotesTagChoices('work '), r => ({tag: r.tag, count: r.count}));
	assert.deepEqual(choicesWorkSpace, [{tag: 'work in progress', count: 2}]);
	const choicesWorkIn = Array.from(ctx._rapierNotesTagChoices('work in'), r => ({tag: r.tag, count: r.count}));
	assert.deepEqual(choicesWorkIn, [{tag: 'work in progress', count: 2}]);
	const choicesField = Array.from(ctx._rapierNotesTagChoices('field'), r => ({tag: r.tag, count: r.count}));
	assert.deepEqual(choicesField, [{tag: 'field notes', count: 1}]);
	assert.deepEqual(Array.from(ctx._rapierNotesTagChoices('secret')), []);

	currentText = 'Status: #work in rest';
	focusOffset = 'Status: #work in'.length;
	Object.assign(pickerState, {
		tags: ['work in progress'],
		rows: ['work in progress'],
		at: 0,
		host,
		closed: false,
	});
	await ctx._rapierNotesPickerChoose(0);
	assert.equal(currentText, 'Status: #work in progress#  rest');
	assert.equal(focusOffset, 'Status: #work in progress# '.length);
	assert.deepEqual(projectText(currentText).tags, ['work in progress']);

	currentText = 'Next: #wo';
	focusOffset = currentText.length;
	Object.assign(pickerState, {
		tags: ['work in progress', 'work'],
		rows: ['work in progress', 'work'],
		at: 1,
		host,
		closed: false,
	});
	await ctx._rapierNotesPickerChoose(1);
	assert.equal(currentText, 'Next: #work ');
	assert.deepEqual(projectText(currentText).tags, ['work']);
});
