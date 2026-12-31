const RAPIER_NOTES_LIB_RECENT = 8, RAPIER_NOTES_LIB_MENTION_MIN = 4;
const _rapierNotesLib = {
	sidx: null, lidx: null, from: null, generation: null, sidecar: null, query: null, results: null, build: null, slice: null, runner: null, queryWorker: null, hydrate: null, partial: null, painted: 0, job: null, snips: null,
	chips: null, bar: null, picker: null, connections: null, secs: null, trustedPaint: false,
	run: null, runs: 0, hit: false, said: null,
};
function _rapierNotesSearchModule() { return globalThis.RapierNotesSearch; }
function _rapierNotesLinksModule() { return globalThis.RapierNotesLinks; }

function _rapierNotesLibrarySearchList(texts, index, query) {
	const S = _rapierNotesSearchModule();
	if (!S) return null;
	const built = S.buildSearchIndex(texts, index, {pictures: typeof _rapierOcrWords === 'function' ? _rapierOcrWords() : null});
	const found = S.confirmSearch(S.search(built, query, {limit: Object.keys(index.notes).length}), texts);
	return found.confirm.length ? null : new Set(found.results.map(row => row.file));
}

function _rapierNotesLibraryTextsComplete() {
	const lib = _rapierNotesLib, L = _rapierNotesLinksModule();
	if (lib.lidx && L && lib.from === _rapierNotes.texts) _rapierNotesLibraryRunner().resolve();
	lib.results = null; lib.query = null;
}
function _rapierNotesLibraryBegin() {
	_rapierNotesLibrarySearchIndex(); _rapierNotesLibraryLinkIndex();
	const state = _rapierNotes, plan = state.cachePlan;
	if (!plan || !plan.reuse?.length) return Promise.resolve(true);
	const S = _rapierNotesSearchModule(), L = _rapierNotesLinksModule(), lib = _rapierNotesLib;
	if (!lib.build || !lib.lidx || typeof S?.hydrateSearchIndex !== 'function' || typeof L?.hydrateLinkIndex !== 'function' || typeof state.searchCache?.take !== 'function') {
		state.cachePlan = null;
		return Promise.resolve(true);
	}
	if (lib.hydrate?.plan === plan) return lib.hydrate.promise;
	lib.hydrate?.stop();
	const from = state.texts, gen = state.loadGen, large = plan.total > 200;
	const task = {plan, cancel: null, stop: null, promise: null};
	let at = 0, settled = false;
	const {promise, resolve} = Promise.withResolvers();
	task.promise = promise;
	const finish = ok => {
		if (settled) return; settled = true;
		task.cancel?.(); task.cancel = null;
		if (ok) {
			const notes = state.index?.notes || {};
			for (const file of plan.ready) if (!notes[file]) plan.ready.delete(file);
			plan.reused = plan.ready.size;
			plan.reread = Object.keys(notes).filter(file => !plan.ready.has(file));
		} else plan.ready.clear();
		plan.reuse = [];
		if (lib.hydrate === task) lib.hydrate = null;
		resolve(ok);
	};
	task.stop = () => finish(false);
	lib.hydrate = task; plan.reused = 0; plan.ready = new Set();
	const live = () => lib.hydrate === task && lib.from === from && state.texts === from && state.loadGen === gen;
	const arm = () => { task.cancel = _rapierNotesLibraryIdle(run); };
	const run = deadline => {
		if (!live()) { finish(false); return; }
		task.cancel = null;
		if (large && typeof _rapierNotesBackgroundBlocked === 'function' && _rapierNotesBackgroundBlocked()) { arm(); return; }
		const started = globalThis.performance?.now() ?? Date.now();
		let taken = 0;
		try {
			do {
				const row = plan.reuse[at]; plan.reuse[at++] = null;
				const present = !!state.index?.notes?.[row.file];
				const projection = present && state.searchCache.take(row);
				if (projection) {
					const admitted = [{...row, projection}];
					lib.build = S.hydrateSearchIndex(lib.build, admitted, {own: true});
					lib.sidx = lib.build.index;
					lib.lidx = L.hydrateLinkIndex(lib.lidx, admitted, {stream: true, pending: lib.build.pending});
					plan.ready.add(row.file); plan.reused++;
				} else if (present) plan.reread.push(row.file);
				taken++;
			} while (at < plan.reuse.length && (!large || taken < 64 &&
				(globalThis.performance?.now() ?? Date.now()) - started < 4 &&
				(!deadline || deadline.timeRemaining() > 1) &&
				!(typeof _rapierNotesBackgroundBlocked === 'function' && _rapierNotesBackgroundBlocked())));
		} catch (_) {
			state.cachePlan = null; finish(true); lib.from = null;
			_rapierNotesLibrarySearchIndex(); _rapierNotesLibraryLinkIndex();
			return;
		}
		lib.results = null; lib.query = null;
		if (state.open && state.query && Date.now() - lib.painted > 250 &&
			!(typeof _rapierNotesBackgroundBlocked === 'function' && _rapierNotesBackgroundBlocked())) {
			lib.painted = Date.now(); lib.trustedPaint = true;
			try { _rapierNotesRender(); } finally { lib.trustedPaint = false; }
		}
		if (at < plan.reuse.length) arm(); else { finish(true); if (typeof _rapierNotesFieldsSettle === 'function') _rapierNotesFieldsSettle(); }
	};
	if (large) arm(); else run(null);
	return task.promise;
}
function _rapierNotesLibraryTaken(file) {
	const lib = _rapierNotesLib;
	return lib.from === _rapierNotes.texts && !!lib.build && !!lib.lidx && !lib.build.pending.has(file) && lib.lidx.out.has(file);
}
function _rapierNotesLibraryBacklog() { const b = _rapierNotesLib.build; return b && !b.done ? b.pending.size : 0; }
function _rapierNotesLibraryFresh() {
	const state = _rapierNotes, lib = _rapierNotesLib;
	if (lib.from === state.texts && lib.generation === state.loadGen) return true;
	lib.slice?.cancel?.(); lib.runner?.cancel(); lib.queryWorker?.close(); lib.queryWorker = null; lib.hydrate?.stop();
	lib.from = state.texts; lib.generation = state.loadGen; lib.sidecar = null; lib.slice = null; lib.runner = null; lib.sidx = null; lib.lidx = null; lib.build = null; lib.partial = null; lib.results = null; lib.query = null; lib.job = null; lib.snips = null; lib.secs = null;
	return false;
}
function _rapierNotesLibraryIdle(run) {
	if (typeof requestIdleCallback === 'function') { const id = requestIdleCallback(run, {timeout: 100}); return () => globalThis.cancelIdleCallback?.(id); }
	const id = setTimeout(() => run(null), 0); return () => clearTimeout(id);
}
function _rapierNotesLibrarySearchIndex() {
	const S = _rapierNotesSearchModule(), state = _rapierNotes, lib = _rapierNotesLib;
	if (!S || !state.index) return null;
	_rapierNotesLibraryFresh();
	if (!lib.build) { lib.build = S.beginSearchIndex(state.texts, state.index, {pictures: typeof _rapierOcrWords === 'function' ? _rapierOcrWords() : null}); if (!lib.build.done) _rapierNotesLibraryScheduleSlice(); }
	lib.sidx = lib.build.index;
	lib.sidx.sidecar = state.index; lib.sidx.sections = state.index.sections || [];
	return lib.sidx;
}
function _rapierNotesLibraryWorker() {
	const S = _rapierNotesSearchModule();
	if (typeof S?.workerSource !== 'function' || !globalThis.RapierWorkerExecution?.createWorkerExecution) throw new Error('Search worker is unavailable');
	return globalThis.RapierWorkerExecution.createWorkerExecution({source: S.workerSource, name: 'rapier-notes-search'});
}
function _rapierNotesLibraryRunner() {
	const lib = _rapierNotesLib, state = _rapierNotes, from = state.texts, gen = state.loadGen;
	if (!lib.runner) lib.runner = _rapierNotesSearchModule().createSearchIndexRunner({
		getState: () => lib.build,
		setState: build => { lib.build = build; lib.sidx = build.index; lib.results = null; lib.query = null; },
		getLinks: () => lib.lidx,
		setLinks: index => { lib.lidx = index; lib.results = null; },
		createWorker: _rapierNotesLibraryWorker,
		live: () => lib.from === from && state.texts === from && state.loadGen === gen,
		wake: _rapierNotesLibraryScheduleSlice,
		streaming: () => typeof _rapierNotesTextsComplete === 'function' && !_rapierNotesTextsComplete(),
		completed: (file, prepared) => {
			if (prepared) { state.titles?.set(file, prepared.title); state.readFailed?.delete(file); }
			_rapierNotesLibraryRemember(file, prepared);
			if (typeof _rapierNotesLetGo === 'function') _rapierNotesLetGo(file);
		},
		unreadable: file => {
			if (typeof _rapierNotesHold === 'function') _rapierNotesHold(file, '');
			state.unreadable?.add(file);
		},
	});
	return lib.runner;
}
function _rapierNotesLibraryChange(file, text, entry) {
	const lib = _rapierNotesLib, S = _rapierNotesSearchModule(), old = lib.build.index.notes.get(file);
	const size = typeof text === 'string' ? text.length : text?.searchText?.length || 0;
	const words = old?.bag ? Object.values(old.bag).reduce((sum, field) => sum + field.size, 0) : 0;
	const links = lib.lidx?.out.get(file)?.length || 0;
	const deferred = lib.build.pending.has(file) || lib.runner?.owns(file) || size > S.SEARCH_WORKER_CHARS || words > S.SEARCH_WORKER_WORDS || links > S.SEARCH_WORKER_LINKS;
	if (!deferred) {
		lib.build = S.updateSearchIndex(lib.build, file, text, entry, {own: true}); lib.sidx = lib.build.index;
	} else _rapierNotesLibraryRunner().queue(file, text, entry);
	if (!lib.build.done) _rapierNotesLibraryScheduleSlice();
	return deferred;
}
function _rapierNotesLibraryScheduleSlice() {
	const lib = _rapierNotesLib, state = _rapierNotes, from = state.texts, gen = state.loadGen;
	if (lib.slice) return;
	const task = lib.slice = {cancel: null};
	const run = deadline => {
		if (lib.slice !== task || lib.from !== from || state.loadGen !== gen) return;
		lib.slice = null;
		if (!lib.build) return;
		if (typeof _rapierNotesBackgroundBlocked === 'function' && _rapierNotesBackgroundBlocked()) { _rapierNotesLibraryScheduleSlice(); return; }
		const runner = _rapierNotesLibraryRunner(), large = state.sizes?.size > 200, began = globalThis.performance?.now() ?? Date.now();
		const timed = !!deadline && typeof deadline.timeRemaining === 'function';
		const young = () => (globalThis.performance?.now() ?? Date.now()) - began < 4 && !(typeof _rapierNotesBackgroundBlocked === 'function' && _rapierNotesBackgroundBlocked());
		let more = runner.step(), kind;
		for (let steps = 1; more && (kind = runner.cheap) && steps < (timed || large ? 256 : 16); steps++) {
			const bounded = large || kind === 'short';
			if (timed ? (bounded || steps % 16 === 0) && !(deadline.timeRemaining() > (large ? 1 : 8) && (!bounded || young())) : bounded && !young()) break;
			more = runner.step();
		}
		if (more) _rapierNotesLibraryScheduleSlice();
		else if (lib.build.done && large && !state.query && (!state.reading || state.reading.complete) && globalThis.RapierWorkerExecution?.createWorkerExecution &&
			typeof _rapierNotesSearchModule().createSearchQueryRunner === 'function') {
			if (!lib.queryWorker) lib.queryWorker = _rapierNotesSearchModule().createSearchQueryRunner({createWorker: _rapierNotesLibraryWorker});
			void lib.queryWorker.prepare(lib.build.index).catch(() => {});
		}
		const now = Date.now();
		if (lib.build.done && typeof _rapierNotesFieldsSettle === 'function') _rapierNotesFieldsSettle();
		if (state.open && state.query && ((lib.build.done && (!state.reading || state.reading.complete)) || now - lib.painted > 250) &&
			!(typeof _rapierNotesBackgroundBlocked === 'function' && _rapierNotesBackgroundBlocked())) { lib.painted = now; lib.trustedPaint = true; try { _rapierNotesRender(); } finally { lib.trustedPaint = false; } }
	};
	task.cancel = _rapierNotesLibraryIdle(run);
}
function _rapierNotesLibrarySortedSection(id) {
	const lib = _rapierNotesLib, state = _rapierNotes;
	if (lib.trustedPaint && lib.secs && lib.secs.of === state.index) {
		const cached = lib.secs.by.get(id);
		if (cached) return cached;
	}
	const files = _rapierNotesModel().sortedSection(state.index, id);
	if (!lib.secs || lib.secs.of !== state.index) lib.secs = {of: state.index, by: new Map()};
	lib.secs.by.set(id, files);
	return files;
}
function _rapierNotesLibraryRead(file, text = _rapierNotes.texts.get(file)) {
	const lib = _rapierNotesLib, state = _rapierNotes;
	if (lib.from !== state.texts || text == null) return false;
	const S = _rapierNotesSearchModule(), L = _rapierNotesLinksModule(), entry = (state.index && state.index.notes[file]) || {};
	let changed = false;
	const deferred = lib.runner?.owns(file);
	if (lib.build && S && !lib.build.index.notes.has(file)) {
		if (deferred) lib.runner.queue(file, text, entry);
		else lib.build = S.updateSearchIndex(lib.build, file, text, entry, {queue: true, own: true});
		lib.sidx = lib.build.index; if (!lib.build.done) _rapierNotesLibraryScheduleSlice(); changed = true;
	}
	const large = deferred || !!text?.searchBytes || (typeof text === 'string' ? text.length : text.searchText.length) > S.SEARCH_WORKER_CHARS;
	if (lib.lidx && L && !lib.lidx.out.has(file) && !large) { lib.lidx = L.updateLinkIndex(lib.lidx, file, typeof text === 'string' ? text : text.searchText, {stream: !_rapierNotesTextsComplete(), mapLink: text.mapLink}); changed = true; }
	if (changed) lib.results = null;
	if (changed && typeof _rapierOcrJoined === 'function') _rapierOcrJoined(file);
	return !!lib.build && !!lib.lidx;
}
function _rapierNotesLibraryRemember(file, prepared) {
	const state = _rapierNotes, lib = _rapierNotesLib, cache = state.searchCache;
	if (!cache || !state.readBracket) return;
	const bracket = state.readBracket.get(file);
	if (!bracket) return;
	state.readBracket.delete(file);
	const search = lib.build?.index?.notes?.get(file);
	if (!search || !lib.lidx?.files?.has(file)) return;
	try {
		cache.remember(file, {...(prepared?.encoded ? {encoded: prepared.encoded} : {search, links: {out: lib.lidx.out.get(file), aliases: lib.lidx.aliases.get(file)}}),
			...(state.titles?.has(file) ? {title: state.titles.get(file)} : {})},
			bracket.before, bracket.after, bracket.observedAt);
	} catch (_) {   }
}
function _rapierNotesLibraryPartial() { return _rapierNotesLib.partial; }
function _rapierNotesLibraryNoticeFacts() {
	const lib = _rapierNotesLib, state = _rapierNotes;
	const query = String(state.query || '').trim();
	if (!query || !state.index || !lib.query || lib.query !== query) return null;
	const total = lib.sidecar === state.index ? lib.total : Object.keys(state.index.notes).length;
	if (!total) return null;
	const job = lib.job, found = job ? job.found : lib.results;
	if (!found) return null;
	const coverage = job ? job.coverage : lib.partial;
	const uncovered = coverage ? Math.max(0, coverage.total - coverage.done) : 0;
	const outstanding = job ? new Set(job.answers.flatMap(a => a.confirm)).size : 0;
	const waiting = (job ? job.confirm.size : 0) + (coverage && !coverage.unread ? uncovered : 0);
	const unread = outstanding - (job ? job.confirm.size : 0) + (coverage?.unread ? uncovered : 0);
	const done = Math.max(0, total - waiting - unread);
	const stage = waiting ? lib.hit ? 'first-hit' : 'searching' : unread ? 'incomplete' : 'complete';
	return {id: lib.run || 'search', stage, done, total, confirmed: found.size, unread};
}
function _rapierNotesLibraryNotice() {
	const T = globalThis.RapierTransientLifecycle, lib = _rapierNotesLib, state = _rapierNotes;
	if (!T || typeof T.searchNotice !== 'function') return null;
	const job = lib.job, found = job ? job.found : lib.results;
	const sign = lib.run + '|' + lib.query + '|' + String(state.query || '').trim() + '|' + (lib.hit ? 1 : 0) +
		'|' + (job ? job.confirm.size : -1) + '|' + (found ? found.size : -1) +
		'|' + (lib.partial ? lib.partial.done + '/' + lib.partial.total + (lib.partial.unread ? 'u' : '') : '');
	if (lib.said && lib.said.sign === sign) return lib.said.notice;
	const facts = _rapierNotesLibraryNoticeFacts();
	let notice = null;
	if (facts) { try { notice = T.searchNotice(facts); } catch (_) { notice = null; } }
	lib.said = {sign, notice};
	return notice;
}
function _rapierNotesLibraryVisible() {
	const state = _rapierNotes;
	if (!state.surface) return [];
	return [...state.surface.querySelectorAll('.rapier-notes-card[data-notes-file]')].map(el => el.dataset.notesFile);
}
function _rapierNotesLibraryLinkIndex() {
	const L = _rapierNotesLinksModule(), lib = _rapierNotesLib;
	if (!L) return null;
	_rapierNotesLibraryFresh();
	if (!lib.lidx) lib.lidx = L.buildLinkIndex(typeof _rapierNotesTextsComplete === 'function' && !_rapierNotesTextsComplete() ? new Map() :
		new Map([..._rapierNotes.texts].filter(([file, text]) => !_rapierNotesModel().isCodeFile(file) && text.length <= _rapierNotesSearchModule().SEARCH_WORKER_CHARS)));
	return lib.lidx;
}
function _rapierNotesLibraryTouch(file, gone) {
	if (typeof _rapierSwitcherForget === 'function') _rapierSwitcherForget();
	const lib = _rapierNotesLib, state = _rapierNotes;
	if (lib.from !== state.texts) return;
	const text = gone ? null : state.texts.get(file);
	if (text == null && !gone) return;
	const S = _rapierNotesSearchModule(), L = _rapierNotesLinksModule();
	const deferred = lib.build && S && _rapierNotesLibraryChange(file, text, (state.index && state.index.notes[file]) || {});
	if (lib.lidx && L && !_rapierNotesModel().isCodeFile(file) && !deferred) lib.lidx = L.updateLinkIndex(lib.lidx, file, text);
	lib.results = null; lib.job = null; if (lib.snips) lib.snips.delete(file);
	if (typeof _rapierOcrTouched === 'function') _rapierOcrTouched(file, gone);
}
function _rapierNotesLibraryPictures(file, words, paint = true) {
	const lib = _rapierNotesLib, S = _rapierNotesSearchModule(), state = _rapierNotes;
	if (!lib.build || !S || typeof S.updateSearchPictures !== 'function' || lib.from !== state.texts) return;
	if (!lib.build.index.pictures && typeof _rapierOcrWords === 'function' && _rapierOcrWords()) lib.build.index.pictures = _rapierOcrWords();
	if (lib.build.pending.has(file)) _rapierNotesLibraryRunner().queue(file, lib.build.pending.get(file), state.index.notes?.[file]);
	lib.build = S.updateSearchPictures(lib.build, file, words, {own: true});
	lib.sidx = lib.build.index;
	lib.results = null; lib.job = null; if (lib.snips) lib.snips.delete(file);
	if (paint && state.open && state.query) { lib.trustedPaint = true; try { _rapierNotesRender(); } finally { lib.trustedPaint = false; } }
}

function _rapierNotesLibraryRun() {
	_rapierNotesLibraryFresh();
	const state = _rapierNotes, S = _rapierNotesSearchModule(), lib = _rapierNotesLib;
	const query = String(state.query || '').trim();
	if (lib.sidecar !== state.index) {
		lib.sidecar = state.index; lib.total = Object.keys(state.index.notes).length;
		lib.results = null; lib.job = null; lib.snips = null;
	}
	if (lib.results && lib.query === query) return lib.results;
	if (lib.job && lib.query === query && lib.job.query === query) return lib.job.found;
	if (lib.query !== query) lib.snips = null;
	lib.query = query; lib.job = null; lib.hit = false; lib.run = 'q' + (++lib.runs) + ':' + state.loadGen;
	if (!query) { lib.results = null; lib.partial = null; lib.run = null; return null; }
	const sidx = _rapierNotesLibrarySearchIndex();
	if (!sidx) { lib.results = null; return null; }
	const total = lib.total;
	if (total > 200 && globalThis.RapierWorkerExecution?.createWorkerExecution && typeof S.createSearchQueryRunner === 'function')
		return _rapierNotesLibraryQueryWorker(sidx, query, total);
	const answers = [S.search(sidx, query, {limit: total, candidateOrder: true, includeArchivedTrash: true, near: true})];
	return _rapierNotesLibraryAnswer(answers, query, total, sidx);
}
function _rapierNotesLibraryAnswer(answers, query, total, sidx, found = _rapierNotesLibraryCompose(answers), confirm = new Set(answers.flatMap(a => a.confirm))) {
	const lib = _rapierNotesLib, state = _rapierNotes;
	lib.partial = state.reading && (!state.reading.complete || sidx.notes.size < total) ? {done: sidx.notes.size, total, ...(state.reading.complete && (lib.build.done || sidx.progress?.unread) ? {unread: true} : {})} : answers[0].partial ? answers[0].progress : null;
	lib.hit = found.size > 0;
	if (confirm.size && (!lib.partial || lib.partial.unread)) {
		const job = lib.job = {query, id: lib.run, gen: state.loadGen, answers, confirm, total: confirm.size, found, coverage: lib.partial,
			visible: _rapierNotesLibraryVisible()};
		lib.partial = job.coverage || {done: 0, total: job.total};
		void _rapierNotesLibraryConfirm(job);
		return found;
	}
	lib.results = found;
	return found;
}
function _rapierNotesLibraryQueryWorker(sidx, query, total) {
	const lib = _rapierNotesLib, state = _rapierNotes, S = _rapierNotesSearchModule();
	if (!lib.queryWorker) lib.queryWorker = S.createSearchQueryRunner({createWorker: _rapierNotesLibraryWorker});
	const job = lib.job = {query, id: lib.run, gen: state.loadGen, sidecar: state.index, found: new Map(),
		answers: [], confirm: new Set(), coverage: {done: 0, total}, awaiting: true};
	const live = () => lib.job === job && lib.query === query && String(state.query || '').trim() === query &&
		state.index === job.sidecar && state.loadGen === job.gen && lib.from === state.texts;
	const pause = () => new Promise(resolve => _rapierNotesLibraryIdle(resolve));
	lib.partial = sidx.partial ? {...sidx.progress} : {done: 0, total};
	void (async () => {
		let answer;
		try {answer = await lib.queryWorker.query(sidx, query, {limit: total, candidateOrder: true, includeArchivedTrash: true, near: true, compact: true});}
		catch (_) {
			await pause(); if (!live()) return;
			answer = S.search(sidx, query, {limit: total, candidateOrder: true, includeArchivedTrash: true, near: true});
		}
		if (!answer || !live()) return;
		const found = answer.found || new Map(), confirm = new Set();
		for (const [rows, add] of [[answer.results || [], row => found.set(row.file, {...row, rank: found.size})], [answer.confirm, file => confirm.add(file)]]) {
			let at = 0;
			while (at < rows.length) {
				const started = performance.now();
				do {add(rows[at++]);} while (at < rows.length && performance.now() - started < 4);
				if (at < rows.length) {await pause(); if (!live()) return;}
			}
		}
		if (!live()) return;
		lib.job = null; _rapierNotesLibraryAnswer([answer], query, total, sidx, found, confirm);
		if (state.open) {lib.trustedPaint = true; try {_rapierNotesRender();} finally {lib.trustedPaint = false;}}
	})();
	return job.found;
}
function _rapierNotesLibraryCompose(answers) {
	const found = new Map();
	for (const answer of answers) for (const row of answer.results) if (!found.has(row.file)) found.set(row.file, {...row, rank: found.size});
	return found;
}
function _rapierNotesLibraryBatch(job) {
	const state = _rapierNotes, pass = state.reads?.read;
	const pending = [...job.confirm];
	if (typeof pass?.plan !== 'function' || typeof _rapierNotesReadRow !== 'function') return pending.slice(0, 16);
	const candidates = new Set(job.answers.flatMap(answer => answer.candidates || []));
	const ordered = [...candidates].filter(file => job.confirm.has(file)).concat(pending.filter(file => !candidates.has(file)));
	try {
		const rows = ordered.map(file => ({..._rapierNotesReadRow(file), priority: candidates.has(file)}));
		const arrived = pending.filter(file => state.texts.has(file));
		const plan = pass.plan(rows, {visible: job.visible || [], arrived, limit: 16});
		const order = plan.map(row => row.key);
		for (const file of pending) { if (order.length === 16) break; if (!order.includes(file)) order.push(file); }
		return order;
	} catch (_) { return pending.slice(0, 16); }
}
async function _rapierNotesLibraryConfirm(job) {
	const state = _rapierNotes, S = _rapierNotesSearchModule(), lib = _rapierNotesLib;
	const live = () => lib.job === job && lib.sidecar === state.index && String(state.query || '').trim() === job.query && lib.from === state.texts && state.loadGen === job.gen;
	while (job.confirm.size && live()) {
		const batch = _rapierNotesLibraryBatch(job);
		const texts = await _rapierNotesTexts(batch, {hold: false});
		if (!live()) return;
		job.answers = job.answers.map(a => S.confirmSearch(a, texts));
		for (const f of batch) job.confirm.delete(f);
		const before = job.found.size;
		job.found = _rapierNotesLibraryCompose(job.answers);
		if (!lib.hit && job.found.size > before) lib.hit = true;
		const unresolved = new Set(job.answers.flatMap(a => a.confirm)).size;
		lib.partial = job.coverage ? {...job.coverage, done: job.coverage.done - unresolved} : unresolved ? {done: job.total - unresolved, total: job.total, ...(!job.confirm.size ? {unread: true} : {})} : null;
		if (!job.confirm.size) { lib.results = job.found; lib.job = null; }
		if (state.open) { lib.trustedPaint = true; try { _rapierNotesRender(); } finally { lib.trustedPaint = false; } }
	}
}
function _rapierNotesLibraryMatches(file) {
	const found = _rapierNotesLibraryRun();
	return !found || found.has(file);
}
function _rapierNotesLibraryAsked(query) {
	const S = _rapierNotesSearchModule(), sidx = _rapierNotesLib.sidx;
	return S.parseQuery(query, sidx && S.fieldNames(sidx));
}
function _rapierNotesLibraryWordy() {
	const S = _rapierNotesSearchModule(), query = String(_rapierNotes.query || '').trim();
	if (!S || !query) return false;
	const q = _rapierNotesLibraryAsked(query);
	return !!(q.words.length || q.phrases.length);
}
function _rapierNotesLibraryRanked(files) {
	const found = _rapierNotesLibraryRun();
	if (!found || !_rapierNotesLibraryWordy()) return files;
	if (typeof found.ranked === 'function') return found.ranked(files);
	return files.toSorted((a, b) => (found.get(a)?.rank ?? 1e9) - (found.get(b)?.rank ?? 1e9));
}
function _rapierNotesLibraryHit(file) {
	const found = _rapierNotesLibraryRun();
	if (!found || !found.has(file) || !_rapierNotesLibraryWordy()) return null;
	const lib = _rapierNotesLib, S = _rapierNotesSearchModule(), text = _rapierNotes.texts.get(file), note = lib.sidx && lib.sidx.notes.get(file);
	if (typeof text !== 'string' || !note) return null;
	if (!lib.snips) lib.snips = new Map();
	let snip = lib.snips.get(file);
	if (snip === undefined) { snip = S.snippetFor(note, _rapierNotesLibraryAsked(lib.query), text); if (lib.snips.size >= 64) lib.snips.delete(lib.snips.keys().next().value); lib.snips.set(file, snip); }
	return snip && snip.text ? snip : null;
}
function _rapierNotesLibraryPlain(s, head, tail) {
	const words = String(s).replace(/&(nbsp|lt|gt|quot|#39|amp);/g, (_, name) => ({nbsp: ' ', lt: '<', gt: '>', quot: '"', '#39': "'", amp: '&'})[name]);
	let text = words.replace(/(^|\n)[ \t]*(?:[-*]|\d+[.)])[ \t]+(?:\[[ xX]\][ \t]*)?/g, (marker, lead) => lead || head ? lead : marker)
		.replace(/[ \t]*\n[ \t\n]*/g, ' \u00b7 ').replace(/[ \t]+/g, ' ');
	if (head) text = text.replace(/^ ?\u00b7 /, '');
	if (tail) text = text.replace(/ \u00b7 ?$/, '');
	return text;
}
function _rapierNotesLibrarySnippet(file) {
	const snip = _rapierNotesLibraryHit(file);
	if (!snip) return null;
	if (snip.text.trim() === _rapierNotesLibraryTitle(file).trim()) return null;
	const p = _rapierNotesEl('p', 'rapier-notes-snippet' + (snip.picture ? ' rapier-notes-snippet--picture' : ''));
	if (snip.picture) { const pdf = _rapierNotesPdfHit(file, _rapierNotesLib.query), glyph = _rapierNotesGlyph(pdf ? 'page' : 'image'); glyph.setAttribute('aria-hidden', 'true'); p.appendChild(glyph); p.setAttribute('aria-label', (pdf ? '' : 'in a picture: ') + snip.text); }
	const to = Math.max(snip.from, Math.min(snip.to, snip.text.length));
	p.append(_rapierNotesLibraryPlain(snip.text.slice(0, snip.from), true, false));
	if (to > snip.from) p.appendChild(_rapierNotesEl('mark', '', snip.text.slice(snip.from, to)));
	p.append(_rapierNotesLibraryPlain(snip.text.slice(to), false, true));
	return p;
}
function _rapierNotesLibraryMarkTitle(el, file) {
	const snip = _rapierNotesLibraryHit(file);
	if (!snip || snip.to <= snip.from) return;
	const words = snip.text.slice(snip.from, snip.to), title = el.textContent;
	const at = title.toLowerCase().indexOf(words.toLowerCase());
	if (at < 0) return;
	if (el.querySelector('span.rapier-ink-mark')) {
		const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT), nodes = [];
		for (let node = walker.nextNode(); node; node = walker.nextNode()) nodes.push(node);
		let offset = 0;
		for (const node of nodes) {
			const length = node.nodeValue.length, from = Math.max(0, at - offset), to = Math.min(length, at + words.length - offset);
			offset += length;
			if (to <= from) continue;
			if (to < length) node.splitText(to);
			const hit = from ? node.splitText(from) : node, mark = _rapierNotesEl('mark');
			hit.replaceWith(mark); mark.appendChild(hit);
		}
		return;
	}
	el.textContent = '';
	el.append(title.slice(0, at));
	el.appendChild(_rapierNotesEl('mark', '', title.slice(at, at + words.length)));
	el.append(title.slice(at + words.length));
}

function _rapierNotesLibraryTerms(text) {
	const s = String(text || ''), out = [];
	let i = 0;
	while (i < s.length) {
		while (s[i] === ' ' || s[i] === '\t') i++;
		if (i >= s.length) break;
		let j = i, quoted = false;
		while (j < s.length && (quoted || (s[j] !== ' ' && s[j] !== '\t'))) {
			if (quoted && s[j] === '\\' && (s[j + 1] === '"' || s[j + 1] === '\\')) { j += 2; continue; }
			if (s[j] === '"') quoted = !quoted; j++;
		}
		out.push(s.slice(i, j));
		i = j;
	}
	return out;
}
function _rapierNotesLibraryChipTerm(term) {
	const state = _rapierNotes, terms = _rapierNotesLibraryTerms(state.search ? state.search.value : state.query);
	const want = term.toLowerCase();
	const kept = terms.filter(t => t.toLowerCase() !== want);
	if (kept.length === terms.length) kept.push(term);
	const next = kept.join(' ');
	if (state.search) state.search.value = next;
	state.query = next;
	_rapierNotesRender();
	if (state.search) state.search.focus({preventScroll: true});
}
function _rapierNotesLibraryChipsEl() {
	const state = _rapierNotes, lib = _rapierNotesLib;
	if (lib.chips && lib.chips.isConnected) return lib.chips;
	if (!state.surface || !state.find) return null;
	const el = _rapierNotesEl('div', 'rapier-notes-filters');
	el.id = 'rapier-notes-filters';
	el.hidden = true;
	state.surface.insertBefore(el, state.find.nextSibling);
	lib.chips = el;
	return el;
}
function _rapierNotesLibraryChips() {
	const state = _rapierNotes, el = _rapierNotesLibraryChipsEl();
	if (!el) return;
	const open = !!state.find && !state.find.hidden, focused = el.contains(document.activeElement), keepFocus = _rapierNotesKeepFocus(el);
	el.hidden = !open;
	if (!open) { el.replaceChildren(); if (focused) state.surface.querySelector('[data-notes-act="search"]')?.focus({preventScroll: true}); return; }
	_rapierNotesLibrarySearchIndex();
	const M = _rapierNotesModel(), on = new Set(_rapierNotesLibraryTerms(state.search ? state.search.value : state.query).map(t => t.toLowerCase()));
	const chip = (term, word, className) => {
		const b = _rapierNotesEl('button', 'rapier-notes-chip' + (className || '') + (on.has(term.toLowerCase()) ? ' rapier-notes-chip--worn' : ''));
		b.type = 'button';
		b.dataset.notesTerm = term;
		b.setAttribute('aria-pressed', String(on.has(term.toLowerCase())));
		if (word != null) b.textContent = word;
		b.onclick = () => _rapierNotesLibraryChipTerm(term);
		return b;
	};
	const kinds = _rapierNotesEl('div', 'rapier-notes-filter-row rapier-notes-filter-row--kinds');
	for (const [term, word] of [['has:remind', 'Reminders'], ['has:list', 'Lists'], ['has:picture', 'Pictures'], ['has:drawing', 'Drawings']]) {
		if (term !== 'has:remind' || _rapierNotesIsApp()) kinds.appendChild(chip(term, word));
	}
	const own = _rapierNotesEl('div', 'rapier-notes-filter-row');
	for (const section of (state.index && state.index.sections) || []) {
		const name = section.name;
		own.appendChild(chip('in:' + (/[\s"]/.test(name) ? '"' + name.replace(/"/g, '') + '"' : name), name));
	}
	const colours = _rapierNotesEl('div', 'rapier-notes-filter-row rapier-notes-filter-row--colours');
	for (const colour of (M && M.NOTE_COLOURS) || []) {
		if (!colour) continue;
		const b = chip('colour:' + colour, null, ' rapier-notes-swatch-chip rapier-notes-tint-' + colour);
		b.setAttribute('aria-label', globalThis.RapierWords?.say(colour) ?? colour);
		colours.appendChild(b);
	}
	const rows = [kinds, own.childElementCount ? own : null, colours, _rapierNotesLibraryPicturesRow()].filter(Boolean);
	if (rows.length !== el.children.length || rows.some((row, i) => !row.isEqualNode(el.children[i]))) el.replaceChildren(...rows);
	keepFocus();
}

function _rapierNotesLibraryPicturesRow() {
	const state = _rapierNotes;
	if (typeof _rapierOcrToggleEl !== 'function') return null;
	const row = _rapierNotesEl('div', 'rapier-notes-filter-row rapier-notes-filter-row--toggle');
	const toggle = _rapierOcrToggleEl(!!state.searchPictures, () => _rapierNotesLibraryPicturesToggle());
	toggle.id = 'rapier-notes-pictures-toggle';
	row.appendChild(toggle);
	return row;
}
function _rapierNotesLibraryPicturesSet(on) {
	const state = _rapierNotes, lib = _rapierNotesLib;
	state.searchPictures = !!on; state.picturesWanted = false;
	_rapierOcrPicturesAsked();
	lib.results = null; lib.job = null; lib.snips = null;
	_rapierNotesLibraryChips();
	if (state.query) _rapierNotesRender();
}
function _rapierNotesLibraryPicturesToggle() {
	const state = _rapierNotes;
	if (state.searchPictures) { _rapierNotesLibraryPicturesSet(false); return; }
	if (_rapierOcrLive()) { _rapierNotesLibraryPicturesSet(true); return; }
	state.picturesWanted = true;
	if (typeof _rapierOcrRequest === 'function') _rapierOcrRequest(true);
}
window.addEventListener('rapier:ocrplugin', event => {
	if (event.detail?.status === 'ready' && _rapierNotes.picturesWanted) _rapierNotesLibraryPicturesSet(true);
});

function _rapierNotesLibraryBarEl() {
	const state = _rapierNotes, lib = _rapierNotesLib;
	if (lib.bar && lib.bar.isConnected) return lib.bar;
	if (!state.surface) return null;
	const head = state.surface.querySelector('.rapier-notes-head');
	if (!head) return null;
	const bar = _rapierNotesEl('div', 'rapier-notes-selbar');
	bar.id = 'rapier-notes-selbar'; bar.hidden = true;
	bar.setAttribute('role', 'group'); bar.setAttribute('aria-label', 'selected notes');
	const close = _rapierNotesEl('button', 'rapier-notes-btn'); close.type = 'button'; close.dataset.notesAct = 'select-clear';
	close.setAttribute('aria-label', 'clear the selection');
	close.appendChild(_rapierNotesGlyph('close'));
	const count = _rapierNotesEl('div', 'rapier-notes-selcount', ''); count.setAttribute('role', 'status');
	bar.append(close, count);
	for (const [act, label, glyph] of [['pin', 'pin', 'pin'], ['remind-face', 'remind', 'bell'], ['colour', 'color', 'palette'], ['section-face', 'section', 'folder'], ['sheet-actions', 'more', 'kebab']]) {
		const b = _rapierNotesEl('button', 'rapier-notes-btn'); b.type = 'button'; b.dataset.notesAct = act;
		b.setAttribute('aria-label', label); b.appendChild(_rapierNotesGlyph(glyph));
		if (act !== 'pin') { b.setAttribute('aria-haspopup', 'dialog'); b.setAttribute('aria-controls', 'rapier-notes-sheet'); b.setAttribute('aria-expanded', 'false'); }
		bar.appendChild(b);
	}
	head.parentElement.insertBefore(bar, head.nextSibling);
	lib.bar = bar;
	return bar;
}
function _rapierNotesLibraryBarPaint() {
	const state = _rapierNotes;
	const bar = _rapierNotesLibraryBarEl();
	if (!bar) return;
	const n = state.open && !state.compose ? state.selected.size : 0;
	bar.hidden = !n;
	const bell = bar.querySelector('[data-notes-act="remind-face"]'); if (bell) bell.hidden = !_rapierNotesIsApp();
	const head = state.surface.querySelector('.rapier-notes-head');
	if (head) { head.inert = !!n; _rapierIsolationFence([head], !!n); }
	for (const button of bar.querySelectorAll('[aria-controls="rapier-notes-sheet"]')) {
		const face = {'remind-face': 'remind', colour: 'colour', 'section-face': 'section', 'sheet-actions': 'actions'}[button.dataset.notesAct];
		button.setAttribute('aria-expanded', String(!!state.sheetRelease && state.sheetMode === face));
	}
	if (!n) return;
	const count = bar.querySelector('.rapier-notes-selcount'); count.textContent = String(n);
	count.appendChild(_rapierNotesEl('span', 'sr-only', n === 1 ? ' note selected' : ' notes selected'));
	const pin = bar.querySelector('[data-notes-act="pin"]');
	const entries = [...state.selected].map(f => state.index && state.index.notes[f]).filter(Boolean);
	const pinned = entries.length && entries.every(e => e.pinned);
	if (pin) { pin.setAttribute('aria-pressed', String(!!pinned)); pin.setAttribute('aria-label', pinned ? 'unpin' : 'pin'); if (pinned) pin.dataset.active = 'true'; else delete pin.dataset.active; }
}

function _rapierNotesLibraryLinksReady() {
	const lib = _rapierNotesLib;
	return lib.from === _rapierNotes.texts && lib.generation === _rapierNotes.loadGen &&
		!lib.runner?.linksPending && !lib.build?.pending.size;
}
function _rapierNotesLibraryRefit(text, changed) {
	let next = String(text);
	for (const span of changed) {
		if (next.slice(span.start, span.end) !== span.was) return null;
		next = next.slice(0, span.start) + span.now + next.slice(span.end);
	}
	return next;
}
function _rapierNotesLibraryTitle(file) {
	const M = _rapierNotesModel(), state = _rapierNotes;
	const plain = String(file).replace(/\.md$/i, '');
	const kept = state.titles?.has(file) ? state.titles.get(file) : null;
	if (kept == null && !M) return plain;
	const title = kept == null ? M.projectCard(file, state.texts.get(file) || '').title || '' : kept;
	const text = state.texts?.get(file);
	return title.replace(/!?\[\[([^\]|\n]+)(?:\|([^\]\n]*))?\]\]/g, (_, target, alias) => alias || target)
		.replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').trim() || (text != null && M ? M.noteTitle(text) : '') || plain;
}
async function _rapierNotesLibraryPrepareConnections(file) {
	const state = _rapierNotes, lib = _rapierNotesLib, S = _rapierNotesSearchModule(), index = _rapierNotesLibraryLinkIndex();
	lib.connectionTexts = null;
	if (!index || typeof _rapierNotesTexts !== 'function') return;
	const needed = new Set();
	for (const rec of index.in.get(file) || []) if (rec.from && rec.from !== file && !state.index?.notes[rec.from]?.trashed && !state.texts.has(rec.from)) needed.add(rec.from);
	const title = _rapierNotesLibraryTitle(file);
	if (title && title.length >= RAPIER_NOTES_LIB_MENTION_MIN) {
		const sidx = _rapierNotesLibrarySearchIndex(), total = Object.keys(state.index?.notes || {}).length;
		let candidates = null;
		if (S && sidx && !sidx.partial) {
			try {
				const ans = S.search(sidx, '"' + title.replace(/"/g, ' ') + '"', {limit: total, candidateOrder: true, includeArchivedTrash: true});
				candidates = [...(ans.results || []).map(r => r.file), ...(ans.confirm || [])];
			} catch (_) { candidates = null; }
		}
		for (const f of candidates || Object.keys(state.index?.notes || {})) {
			if (f !== file && !state.index?.notes[f]?.trashed && !state.texts.has(f)) needed.add(f);
		}
	}
	if (needed.size) lib.connectionTexts = await _rapierNotesTexts([...needed], {hold: false});
}
function _rapierNotesLibraryLinked(file) {
	const index = _rapierNotesLibraryLinkIndex(), other = to => Boolean(to) && to !== file && !_rapierNotes.index?.notes[to]?.trashed;
	return !index || (index.out.get(file) || []).some(link => other(link.resolved?.file)) || (index.in.get(file) || []).some(link => other(link.from));
}
function _rapierNotesLibraryConnections(file) {
	const L = _rapierNotesLinksModule(), index = _rapierNotesLibraryLinkIndex(), extra = _rapierNotesLib.connectionTexts;
	if (!L || !index) return null;
	const out = [], seen = new Set();
	for (const link of index.out.get(file) || []) {
		const to = link.resolved && link.resolved.file;
		if (!to || to === file || seen.has(to) || _rapierNotes.index?.notes[to]?.trashed) continue;
		seen.add(to); out.push(to);
	}
	const back = [], spans = [], from = new Set();
	for (const rec of index.in.get(file) || []) {
		if (rec.from === file || from.has(rec.from) || _rapierNotes.index?.notes[rec.from]?.trashed) continue;
		from.add(rec.from); back.push(rec.from); spans.push(rec);
	}
	let mentions = [];
	try { if (_rapierNotesLibraryLinksReady()) {
		const title = _rapierNotesLibraryTitle(file), liveTexts = new Map();
		for (const [k, v] of _rapierNotes.texts || []) if (!_rapierNotes.index?.notes[k]?.trashed) liveTexts.set(k, v);
		for (const [k, v] of extra || []) if (!liveTexts.has(k) && !_rapierNotes.index?.notes[k]?.trashed) liveTexts.set(k, v);
		mentions = L.unlinkedMentions(index, liveTexts, file, {titles: [title], minLength: RAPIER_NOTES_LIB_MENTION_MIN})
			.slice(0, 20).map(hit => { const row = _rapierNotesReadRow(hit.file); return {...hit, was: title, revision: row.revision, bytes: row.bytes, generation: _rapierNotes.loadGen}; });
	} }
	catch (_) { mentions = []; }
	return {file, out, back, spans, mentions: mentions.slice(0, 20), incomplete: !!_rapierNotesLib.runner?.linksPending || !!_rapierNotesLib.build?.pending.size};
}
function _rapierNotesLibraryContext(file, start, end, linked) {
	const text = _rapierNotes.texts?.get(file) ?? _rapierNotesLib.connectionTexts?.get(file);
	if (text == null || !(end > start)) return null;
	const words = s => _rapierNotesModel().readWords(s).replace(/\s*\|\s*/g, ' \u00b7 ').replace(/\s+/g, ' ');
	const a = text.lastIndexOf('\n', start - 1) + 1, b = (n => n < 0 ? text.length : n)(text.indexOf('\n', end));
	let before = words(text.slice(a, start).replace(/^\s*(?:#{1,6}\s+|>\s*|\|\s*|\[\^[^\]\s]+\]:\s*|[-*+]\s+|\d+[.)]\s+)*(?:\[[ xX]\]\s+)?/, '')).trimStart(), after = words(text.slice(end, b)).trimEnd();
	if (before.length > 40) before = '\u2026' + before.slice(-40).replace(/^\S*\s/, '');
	if (after.length > 40) after = after.slice(0, 40).replace(/\s\S*$/, '') + '\u2026';
	const line = _rapierNotesEl('span', 'rapier-notes-conn-context', before);
	line.append(_rapierNotesEl(linked ? 'u' : 'span', '', words(text.slice(start, end))), after);
	return line;
}
function _rapierNotesLibraryConnectionsFace(sheet, file) {
	const lib = _rapierNotesLib, found = _rapierNotesLibraryConnections(file);
	lib.connections = found;
	if (!found) { sheet.appendChild(_rapierNotesEl('div', 'rapier-notes-remind-label', 'Connections need the notes library, which this build did not load.')); return; }
	const title = word => _rapierNotesEl('div', 'rapier-notes-popup-title', word);
	const row = (to, extra) => {
		const b = _rapierNotesEl('button', 'rapier-notes-btn'); b.type = 'button'; b.dataset.notesConn = 'open'; b.dataset.notesConnFile = to;
		b.appendChild(_rapierNotesEl('span', 'rapier-notes-conn-title', _rapierNotesLibraryTitle(to)));
		if (extra) b.appendChild(extra);
		b.onclick = () => { _rapierNotesCloseSheet(); void _rapierNotesOpenNote(to); };
		return b;
	};
	sheet.appendChild(title('links to'));
	if (found.out.length) for (const to of found.out) sheet.appendChild(row(to));
	else if (found.incomplete) sheet.appendChild(_rapierNotesEl('div', 'rapier-notes-conn-none', 'Some links have not been read back yet. Open Notes again to retry.'));
	sheet.appendChild(title('linked from'));
	if (found.back.length) found.back.forEach((to, i) => sheet.appendChild(row(to, _rapierNotesLibraryContext(to, found.spans[i].start, found.spans[i].end, true))));
	else if (found.incomplete) sheet.appendChild(_rapierNotesEl('div', 'rapier-notes-conn-none', 'Some backlinks have not been read back yet. Open Notes again to retry.'));
	if (found.mentions.length) {
		sheet.appendChild(title('mentioned in'));
		for (const hit of found.mentions) {
			const line = _rapierNotesEl('div', 'rapier-notes-conn-row');
			const open = row(hit.file, _rapierNotesLibraryContext(hit.file, hit.start, hit.end, false));
			const link = _rapierNotesEl('button', 'rapier-notes-btn rapier-notes-btn--accent', 'link it');
			link.type = 'button'; link.dataset.notesConn = 'link'; link.dataset.notesConnFile = hit.file;
			link.setAttribute('aria-label', 'Link it: ' + _rapierNotesLibraryTitle(hit.file));
			link.onclick = () => { void _rapierNotesLibraryLinkMention(file, hit); };
			line.append(open, link);
			sheet.appendChild(line);
		}
	}
}
function _rapierNotesRenderedHeadingSlug(text) {
	return String(text == null ? '' : text).normalize('NFC').trim().toLowerCase()
		.replace(/[^\p{L}\p{M}\p{N}_\s-]/gu, '').replace(/\s+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '') || 'heading';
}
function _rapierNotesJumpToAnchor(anchor) {
	if (!anchor || typeof _rapierJumpToHash !== 'function') return false;
	let decoded = String(anchor);
	try { decoded = decodeURIComponent(decoded); } catch (_) {}
	const host = typeof document !== 'undefined' ? document.getElementById('editor-blocks') : null;
	if (decoded.startsWith('^')) {
		const id = decoded.slice(1).trim();
		if (!id) return false;
		if (host) {
			const escapedRe = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
			const reInline = new RegExp('(?:^|\\s)\\^' + escapedRe + '\\s*$');
			const reStandalone = new RegExp('^\\s*\\^' + escapedRe + '\\s*$');
			const candidates = [...host.querySelectorAll('.block-wrapper li, .block-wrapper')];
			const byId = document.getElementById('^' + id);
			let target = byId && host.contains(byId) ? byId : null;
			if (!target) {
				for (let i = 0; i < candidates.length; i++) {
					const el = candidates[i], txt = String(el.textContent || '').trim();
					if (reStandalone.test(txt) && el.classList?.contains('block-wrapper') && i > 0) { target = candidates[i - 1]; break; }
					if (reInline.test(txt)) { target = el; break; }
				}
			}
			if (target && !target.id) target.id = '^' + id;
		}
		return !!_rapierJumpToHash('#' + encodeURIComponent('^' + id));
	}
	if (!decoded.includes('#')) {
		if (_rapierJumpToHash('#' + encodeURIComponent(decoded))) return true;
		const L = _rapierNotesLinksModule();
		const slug = typeof L?.headingSlug === 'function' ? L.headingSlug(decoded) : '';
		if (slug && slug !== decoded && _rapierJumpToHash('#' + slug)) return true;
		const ascii = _rapierNotesRenderedHeadingSlug(decoded);
		if (ascii && ascii !== slug && _rapierJumpToHash('#' + ascii)) return true;
	}
	if (host) {
		const L = _rapierNotesLinksModule();
		const parts = decoded.split('#').map(p => p.trim()).filter(Boolean);
		const heads = [...host.querySelectorAll('h1, h2, h3, h4, h5, h6')];
		let idx = -1, minLevel = 0;
		for (const part of parts) {
			const want = part.normalize('NFC').toLowerCase();
			const wantSlug = typeof L?.headingSlug === 'function' ? L.headingSlug(part) : '';
			const wantAscii = _rapierNotesRenderedHeadingSlug(part);
			const nextIdx = heads.findIndex((h, k) => {
				const level = Number(h.tagName.slice(1)) || 6;
				if (k <= idx || (minLevel > 0 && level <= minLevel)) return false;
				const text = String(h.textContent || '').trim().normalize('NFC').toLowerCase();
				return text === want || (wantSlug && (h.id === wantSlug || L.headingSlug(text) === wantSlug)) || (wantAscii && h.id === wantAscii);
			});
			if (nextIdx < 0) return false;
			idx = nextIdx;
			minLevel = Number(heads[idx].tagName.slice(1)) || 6;
		}
		if (idx >= 0) {
			const target = heads[idx];
			if (!target.id) target.id = _rapierNotesRenderedHeadingSlug(target.textContent);
			return !!_rapierJumpToHash('#' + encodeURIComponent(target.id));
		}
	}
	return false;
}
function _rapierNotesFollowLink(href) {
	if (globalThis.RapierPlatform?.files.relativeCandidate(href)) {
		void globalThis.RapierOriginalFolder.follow(href).catch(error => window.dispatchEvent(new CustomEvent('rapier:original-file-result',
			{detail: {status: 'refused', reason: error.code || 'original_unavailable', recoveryChoices: ['keep-editing']}})));
		return true;
	}
	if (typeof _rapierRecorderPlayAt === 'function' && _rapierRecorderPlayAt(href)) return true;
	const state = _rapierNotes, L = _rapierNotesLinksModule(), current = _rapierNotesCurrentFile();
	if (!L || !current) return false;
	const rawHref = String(href || ''), isWiki = rawHref.startsWith('?rapier-wiki=');
	let link = null;
	if (isWiki) {
		const body = rawHref.slice('?rapier-wiki='.length), hash = body.indexOf('#');
		let dest = hash < 0 ? body : body.slice(0, hash), anchor = hash < 0 ? '' : body.slice(hash + 1);
		try { dest = decodeURIComponent(dest); } catch (_) {}
		try { anchor = decodeURIComponent(anchor); } catch (_) {}
		link = {kind: 'wikilink', dest: dest.trim(), anchor};
	} else {
		link = L.scanLinks('[x](' + rawHref.replace(/[()\s<>]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')) + ')')[0];
	}
	if (!link) return false;
	const index = _rapierNotesLibraryLinkIndex();
	const allFiles = Object.keys(state.index?.notes || {});
	const liveFiles = allFiles.filter(f => !state.index.notes[f]?.trashed);
	const resolve = files => L.resolveLink(link, {from: current, files: new Set(files), aliases: index?.aliases});
	let found = resolve(liveFiles);
	if (!found?.file && found?.unresolved !== 'ambiguous') {
		const any = resolve(allFiles);
		if (any?.file) found = any;
	}
	const followOpen = (file, anchor) => {
		const trail = state.noteTrail || [], places = (state.notePlaces || []).slice(0, trail.length);
		let place = null; try { place = {view: _rapierCaptureViewContinuity(), text: _rapierSourceText()}; } catch (_) {}
		state.noteTrail = [...trail, current]; state.notePlaces = [...places, place]; state.trailKeep = true;
		void _rapierNotesOpenNote(file).then(opened => {
			if (opened === true) { if (anchor) { _rapierNotesJumpToAnchor(anchor); _rapierTravelClear(); } }
			else if (state.current === current) state.noteTrail = trail;
		}, () => { state.noteTrail = trail; });
	};
	if (found?.file) {
		if (state.index.notes[found.file]?.trashed) { showToast('That note is in the recycle bin.', 'info'); return true; }
		if (found.file === current) { if (found.anchor) _rapierNotesJumpToAnchor(found.anchor); return true; }
		followOpen(found.file, found.anchor);
		return true;
	}
	if (!isWiki) return false;
	if (found?.unresolved === 'ambiguous') { showToast('More than one note has that name.', 'info'); return true; }
	const path = found?.unresolved === 'notNote' ? _rapierNotesFileAt('?rapier-wiki=' + encodeURIComponent(link.dest), current) : null;
	if (path && typeof _rapierAttachmentsOpen === 'function') {
		void _rapierAttachmentsOpen(path);
		return true;
	}
	const cleanDest = link.dest.replace(/\\/g, '/').replace(/\.md$/i, '').trim();
	const parts = cleanDest ? cleanDest.split('/') : [];
	if (found?.unresolved !== 'missing' || !parts.length || parts.length > 16 ||
		parts.some(p => !p || p === '.' || p === '..' || p.startsWith('.')) ||
		(parts.length > 1 && /^(?:audio|attachments|thumbs|imports|history)$/i.test(parts[0]))) return true;
	if (rapier.access?.readOnly || state.readOnly) { showToast('This folder is read-only.', 'info'); return true; }
	if (_rapierNotesLib.wikiCreating) return true;
	_rapierNotesLib.wikiCreating = true;
	const folderPrefix = parts.length > 1 ? parts.slice(0, -1).join('/') : '';
	const wantedTitle = parts[parts.length - 1];
	const text = '# ' + wantedTitle + '\n';
	const siblingFiles = folderPrefix
		? allFiles.filter(f => f.startsWith(folderPrefix + '/')).map(f => f.slice(folderPrefix.length + 1))
		: allFiles.filter(f => !f.includes('/'));
	const leafFile = _rapierNotesModel().noteFileName(text, siblingFiles, {ascii: !!_rapierNotesStore.bytes?.ascii});
	const wantedFile = folderPrefix ? folderPrefix + '/' + leafFile : leafFile;
	const place = folderPrefix ? {..._rapierNotesPlaceFirst(), category: folderPrefix} : _rapierNotesPlaceFirst();
	void _rapierNotesWriteNew(text, wantedFile, place).then(file => {
		_rapierNotesAdmit(file, text);
		if (state.current === current) followOpen(file, link.anchor);
	}, error => {
		showToast('Couldn’t create the note.', 'error', null, error);
	}).finally(() => { _rapierNotesLib.wikiCreating = false; });
	return true;
}
async function _rapierNotesLibraryLinkMention(target, hit) {
	const state = _rapierNotes, L = _rapierNotesLinksModule();
	if (!L || typeof L.markdownLink !== 'function' || state.index?.notes[hit.file]?.trashed) return;
	const text = state.texts.get(hit.file) ?? (typeof _rapierNotesTexts === 'function' ? (await _rapierNotesTexts([hit.file], {hold: false})).get(hit.file) : null);
	if (text == null) return;
	const row = _rapierNotesReadRow(hit.file);
	if (!_rapierNotesLibraryLinksReady() || state.loadGen !== hit.generation || row.revision !== hit.revision || row.bytes !== hit.bytes || text.slice(hit.start, hit.end) !== hit.was) return;
	const was = hit.was;
	const liveFiles = Object.keys((state.index && state.index.notes) || {}).filter(f => !state.index.notes[f]?.trashed);
	const now = (typeof L.wikiLink === 'function' && L.wikiLink(target, was, '', {files: liveFiles})) || L.markdownLink(was, target);
	const next = _rapierNotesLibraryRefit(text, [{start: hit.start, end: hit.end, was, now}]);
	if (next == null) { if (typeof showToast === 'function') showToast('Mention changed. Nothing written.', 'info'); return; }
	if (hit.file === state.current) { if (typeof showToast === 'function') showToast('Close that note to link it.', 'info'); return; }
	const folder = typeof _rapierNotesStore === 'object' ? _rapierNotesStore?.folder : null;
	const entry = state.index && state.index.notes[hit.file];
	if (folder && typeof folder.readCanonical === 'function' && typeof folder.save === 'function' && entry?.id) {
		try {
			const opened = await folder.readCanonical({file: hit.file, id: entry.id});
			if (opened.file !== hit.file || opened.text !== text || opened.text.slice(hit.start, hit.end) !== hit.was) {
				if (typeof _rapierNotesFolderChanged === 'function') await _rapierNotesFolderChanged();
				if (typeof showToast === 'function') showToast('Mention changed. Nothing written.', 'info');
				return;
			}
			const saved = await folder.save({file: hit.file, id: entry.id, expectedDigest: opened.digest, expectedLedger: opened.ledger.sha256, text: next},
				{reason: 'save', canonical: {author: {kind: 'human', id: opened.index?.folderDeviceId || 'notes'}, operation: 'notes.links.mention', principal: 'notes', transport: 'page'}});
			state.texts.set(saved.file, saved.text);
			if (state.index?.notes && saved.index?.notes?.[saved.file]) state.index.notes[saved.file] = saved.index.notes[saved.file];
			_rapierNotesLibraryTouch(saved.file);
			if (typeof _rapierNotesFolderChanged === 'function') await _rapierNotesFolderChanged();
		} catch (error) {
			if (error?.code === 'notes_changed') {
				if (typeof _rapierNotesFolderChanged === 'function') await _rapierNotesFolderChanged();
				if (typeof showToast === 'function') showToast('Mention changed. Nothing written.', 'info');
				return;
			}
			if (typeof showToast === 'function') showToast('Couldn’t save the link.', 'error', null, error);
			return;
		}
		_rapierNotesOpenSheet(null, 'connections');
		return;
	}
	try { await _rapierNotesStore.write(hit.file, next); }
	catch (error) { if (typeof showToast === 'function') showToast('Couldn’t save the link.', 'error', null, error); return; }
	state.texts.set(hit.file, next);
	if (entry) entry.modified = Date.now();
	_rapierNotesLibraryTouch(hit.file);
	try { await _rapierNotesWriteIndex(); } catch (_) {}
	_rapierNotesOpenSheet(null, 'connections');
}

const RAPIER_NOTES_PICKER_MAX = 6;
function _rapierNotesPickerCaret() {
	const sel = window.getSelection();
	if (!sel || !sel.rangeCount || !sel.isCollapsed) return null;
	const node = sel.focusNode;
	if (!node || node.nodeType !== Node.TEXT_NODE) return null;
	const host = node.parentElement && node.parentElement.closest ? node.parentElement.closest('.block-edit') : null;
	if (!host || !host.isContentEditable) return null;
	const before = String(node.nodeValue || '').slice(0, sel.focusOffset);
	const m = /\[\[([^[\]|\n]*)$/.exec(before);
	const wiki = m && before[m.index - 1] !== '!' ? m : null;
	const sign = !wiki && /(?:^|[\s(])(\u00a7[ \u00a0]?([^\u00a7[\]\n]{0,60}))$/.exec(before);
	if (sign) return {node, offset: sel.focusOffset, query: sign[2].replace(/\u00a0/g, ' '), span: sign[1].length, sign: true};
	const tag = !wiki && /(?:^|\s)#([\p{L}\p{M}\p{N}_/-]+(?:[ \u00a0][\p{L}\p{M}\p{N}_/-]+)*[ \u00a0]?)$/u.exec(before);
	if (tag) return {node, offset: sel.focusOffset, query: tag[1].replace(/\u00a0/g, ' '), span: tag[1].length + 1, tag: true};
	if (!wiki) return null;
	return {node, offset: sel.focusOffset, query: wiki[1], span: wiki[0].length};
}
function _rapierNotesTagChoices(query, max = RAPIER_NOTES_PICKER_MAX) {
	const sidx = _rapierNotesLibrarySearchIndex(), counts = new Map(), q = String(query).toLowerCase();
	for (const [file, note] of sidx?.notes || []) {
		if (_rapierNotes.index?.notes[file]?.trashed) continue;
		for (const tag of note.tags || []) {
			const key = tag.toLowerCase();
			if (key.startsWith(q) && !/[#\r\n]/.test(key) && (/\s/.test(key) || key !== q)) { const row = counts.get(key); if (row) row.count++; else counts.set(key, {tag, count: 1}); }
		}
	}
	return [...counts.values()].sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag)).slice(0, max);
}
function _rapierNotesPickerCandidates(current) {
	const state = _rapierNotes, files = Object.keys((state.index && state.index.notes) || {}).filter(f => f !== current && !state.index.notes[f].trashed);
	const stamp = f => Number(state.index.notes[f].modified || state.index.notes[f].created || 0);
	const recent = files.toSorted((a, b) => stamp(b) - stamp(a)).slice(0, RAPIER_NOTES_LIB_RECENT);
	_rapierNotesLibraryFresh();
	return _rapierNotesLinksModule().pickerCandidates({files, aliases: _rapierNotesLib.lidx?.aliases}, state.texts, {current, recent, titles: state.titles});
}
function _rapierNotesLinkChoices(query, max = RAPIER_NOTES_PICKER_MAX) {
	const L = _rapierNotesLinksModule(), current = _rapierNotesCurrentFile();
	if (!L || !current || typeof L.rankTargets !== 'function') return null;
	const {candidates, recent} = _rapierNotesPickerCandidates(current);
	return L.rankTargets(String(query || ''), candidates, {recent}).slice(0, max).map(row => ({
		file: row.file,
		title: _rapierNotesLibraryTitle(row.file),
		dest: typeof L.linkDest === 'function' ? L.linkDest(row.file) : row.file,
		sections: _rapierNotesSectionsOf(row.file),
	}));
}
function _rapierNotesHeadings(file) {
	const note = _rapierNotesLibrarySearchIndex()?.notes.get(file), held = note ? null : _rapierNotes.texts.get(file), used = Object.create(null);
	const title = note ? note.title : _rapierNotesLibraryTitle(file), slug = text => _rapierNextHeadingSlug(_rapierHeadingSlugBase(text), used);
	const heads = note ? note.headings : held ? _rapierNotesLinksModule().headingAnchors(held).filter(head => head.text && head.text !== title) : [];
	if (heads.length && title) slug(title);
	return heads.map(({text, level}) => ({text, level, slug: slug(text)}));
}
function _rapierNotesSectionsOf(file) {
	return _rapierNotesHeadings(file).length ? () => _rapierNotesHeadings(file).map(head => _rapierNotesSectionLink(file, head)) : null;
}
function _rapierNotesSectionLink(file, {text, slug}) {
	const L = _rapierNotesLinksModule(), name = _rapierNotesLibraryTitle(file), title = name + ' \u00a7 ' + text, dest = L.linkDest(file) + '#' + slug;
	const stem = file.replace(/^.*\//, '').replace(/\.md$/i, ''), files = Object.keys(_rapierNotes.index?.notes || {}).filter(f => !_rapierNotes.index.notes[f].trashed);
	const wiki = slug === _rapierHeadingSlugBase(text) && !/[#^]/.test(text) ? L.wikiLink(file, name === stem ? '' : title, text, {files}) : null;
	return {title, dest, wiki, markdown: wiki || L.markdownLink(title, file).slice(0, -1) + '#' + slug + ')'};
}
function _rapierNotesPastedSection(id, slug) {
	const state = _rapierNotes, L = _rapierNotesLinksModule(), file = Object.keys(state.index?.notes || {}).find(f => state.index.notes[f].id === id && !state.index.notes[f].trashed);
	if (!L || !file || !_rapierNotesCurrentFile()) return null;
	const head = _rapierNotesHeadings(file).find(row => row.slug === slug), title = _rapierNotesLibraryTitle(file);
	if (head) return _rapierNotesSectionLink(file, head);
	return _rapierHeadingSlugBase(title) === slug ? {dest: L.linkDest(file), markdown: L.wikiLink(file, title) || L.markdownLink(title, file)} : null;
}
function _rapierNotesLinkReaches(link, from, file = from) {
	const files = new Set(Object.keys(_rapierNotes.index?.notes || {}));
	return _rapierNotesLinksModule().resolveLink(link, {from, files, aliases: _rapierNotesLib.lidx?.aliases}).file === file;
}
let _rapierNotesHeadingsTask = Promise.resolve();
function _rapierNotesHeadingsMoved(moves) {
	const file = _rapierNotesCurrentFile(), L = _rapierNotesLinksModule(), folder = _rapierNotesStore?.folder, id = file && _rapierNotes.index?.notes[file]?.id;
	if (!file || !id || !L || !folder?.readCanonical) return _rapierNotesHeadingsTask;
	return _rapierNotesHeadingsTask = _rapierNotesHeadingsTask.then(async () => {
		for (let waits = 0; waits < 480 && _rapierNotesStore?.folder === folder; waits++) {
			_rapierNotesLibraryLinkIndex();
			if (_rapierNotesLibraryLinksReady() && !(_rapierNotes.reading && !_rapierNotes.reading.complete)) break;
			await new Promise(done => setTimeout(done, 250));
		}
		if (_rapierNotesStore?.folder !== folder) return;
		const {notes} = _rapierNotes.index, now = Object.keys(notes).find(name => notes[name].id === id);
		const from = new Set((now && _rapierNotesLibraryLinkIndex()?.in.get(now) || []).map(row => row.from).filter(name => name !== now && notes[name] && !notes[name].trashed));
		for (const name of from) for (let tries = 0; tries < 2; tries++) {
			try {
				const at = {file: name, id: notes[name].id}, opened = await folder.readCanonical(at);
				const edits = L.renameAnchors(opened.text, moves, link => !!link.dest && _rapierNotesLinkReaches(link, name, now));
				if (edits.length) {
					const saved = _rapierNotesTake(await folder.save({...at, expectedDigest: opened.digest, expectedLedger: opened.ledger.sha256, text: L.applyEdits(opened.text, edits)},
						{reason: 'save', canonical: {author: {kind: 'human', id: opened.index?.folderDeviceId || 'notes'}, operation: 'notes.links.heading', principal: 'notes', transport: 'page'}}));
					_rapierNotesHold(saved.file, saved.text); _rapierNotesLibraryTouch(saved.file);
				}
				break;
			} catch (error) { if (error?.code !== 'notes_changed' || tries) { console.warn('[rapier] a link kept the old heading', error); break; } }
		}
	});
}
function _rapierNotesPickerEl() {
	const lib = _rapierNotesLib;
	if (lib.picker && lib.picker.el.isConnected) return lib.picker;
	const el = _rapierNotesEl('div', 'rapier-notes-picker');
	el.id = 'rapier-notes-picker'; el.popover = 'auto';
	el.setAttribute('role', 'listbox'); el.setAttribute('aria-label', 'link a note');
	el.addEventListener('toggle', evt => { if (evt.newState === 'closed' && lib.picker?.host) _rapierNotesPickerClose(); });
	document.body.appendChild(el);
	const status = _rapierNotesEl('div', 'sr-only');
	status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite'); status.setAttribute('aria-atomic', 'true');
	document.body.appendChild(status);
	lib.picker = {el, status, rows: [], at: 0, caret: null};
	return lib.picker;
}
function _rapierNotesPickerReleaseHost(picker) {
	if (picker.host) for (const [name, value] of picker.hostAttributes || []) {
		if (value == null) picker.host.removeAttribute(name); else picker.host.setAttribute(name, value);
	}
	picker.host = null; picker.hostAttributes = null;
}
function _rapierNotesPickerClose() {
	const lib = _rapierNotesLib;
	if (!lib.picker) return;
	const {host, el} = lib.picker, focused = el.contains(document.activeElement);
	_rapierNotesPickerReleaseHost(lib.picker);
	if (el.matches?.(':popover-open')) try { el.hidePopover?.(); } catch (_) {}
	lib.picker.status.textContent = '';
	lib.picker.el.replaceChildren();
	lib.picker.rows = []; lib.picker.caret = null; lib.picker.within = null;
	if (focused && host?.isConnected && !host.closest('[inert]') && host.getClientRects().length) host.focus({preventScroll: true});
}
function _rapierNotesPickerOpen() {
	const L = _rapierNotesLinksModule(), current = _rapierNotesCurrentFile();
	if (!L || !current) { _rapierNotesPickerClose(); return; }
	const caret = _rapierNotesPickerCaret();
	const tags = caret?.tag ? _rapierNotesTagChoices(caret.query) : null;
	if (!caret || tags && !tags.length) { _rapierNotesPickerClose(); return; }
	const {candidates, recent} = tags ? {candidates: []} : _rapierNotesPickerCandidates(current);
	const [noteName, ...rest] = tags || caret.sign ? [caret.query] : caret.query.split('#'), part = rest.join('#').trim().toLocaleLowerCase();
	let ranked = tags ? [] : L.rankTargets(noteName, candidates, {recent}).slice(0, RAPIER_NOTES_PICKER_MAX), heads = tags || rest.length ? [] : _rapierSectionChoices(noteName);
	if (caret.sign && noteName.trim()) ranked = ranked.filter(row => /exact|prefix|^alias$/.test(row.why));
	if (rest.length) {
		const at = noteName && ranked.find(row => row.why === 'exact' || row.why === 'alias');
		heads = !noteName ? _rapierSectionChoices(part) : !at ? [] : _rapierNotesHeadings(at.file).filter(head => head.text.toLocaleLowerCase().includes(part)).map(head => _rapierNotesSectionLink(at.file, head));
		ranked = [];
	}
	let within = _rapierNotesLib.picker?.within;
	if (within && (tags || within.query !== caret.query)) within = _rapierNotesLib.picker.within = null;
	if (within) { heads = within.sections(); ranked = ranked.filter(row => row.file === within.file); }
	if (caret.sign && !heads.length && !ranked.length) { _rapierNotesPickerClose(); return; }
	const picker = _rapierNotesPickerEl(), active = document.activeElement;
	const host = active?.isContentEditable && active.contains(caret.node) ? active
		: picker.el.contains(active) && picker.host?.isContentEditable && picker.host.contains(caret.node) ? picker.host : null;
	if (!host) { _rapierNotesPickerClose(); return; }
	if (picker.host !== host) {
		_rapierNotesPickerReleaseHost(picker); picker.host = host;
		picker.hostAttributes = ['role', 'aria-label', 'aria-labelledby', 'aria-multiline', 'aria-controls', 'aria-expanded', 'aria-autocomplete', 'aria-haspopup', 'aria-activedescendant'].map(name => [name, host.getAttribute(name)]);
	}
	host.removeAttribute('aria-labelledby');
	host.setAttribute('aria-label', tags ? 'Choose a tag' : 'Link a note');
	host.removeAttribute('aria-multiline');
	host.setAttribute('role', 'combobox'); host.setAttribute('aria-controls', picker.el.id); host.setAttribute('aria-expanded', 'true'); host.setAttribute('aria-autocomplete', 'list'); host.setAttribute('aria-haspopup', 'listbox');
	picker.caret = caret;
	picker.tags = tags && tags.map(row => row.tag);
	picker.el.setAttribute('aria-label', tags ? 'tags' : 'link a note');
	if (tags) {
		picker.rows = picker.tags; picker.aliases = []; picker.create = null; picker.at = 0;
		picker.el.replaceChildren(...tags.map((row, i) => {
			const b = _rapierNotesEl('button', 'rapier-notes-btn'); b.type = 'button'; b.id = 'rapier-notes-pick-' + i; b.tabIndex = -1;
			b.setAttribute('role', 'option'); b.setAttribute('aria-selected', String(i === 0));
			const name = _rapierNotesEl('span', '');
			name.append(_rapierNotesEl('b', '', '#' + row.tag.slice(0, caret.query.length)), row.tag.slice(caret.query.length));
			name.append(' ' + row.count);
			b.append(name);
			b.onmousedown = evt => evt.preventDefault();
			b.onclick = evt => { evt.preventDefault(); _rapierNotesPickerChoose(i); };
			return b;
		}));
		if (!picker.el.matches?.(':popover-open')) try { picker.el.showPopover?.(); } catch (_) {}
		_rapierNotesPickerPlace(picker);
		_rapierNotesPickerAnnounce(picker);
		return;
	}
	const name = caret.sign || rest.length || within ? '' : caret.query.trim();
	picker.create = name && !ranked.some(r => r.why === 'exact' || r.why === 'alias') ? name : null;
	const notes = picker.create ? ranked.some(r => /prefix/.test(r.why)) ? [...ranked, null] : [null, ...ranked] : ranked;
	const rows = within ? [...notes, ...heads] : [...heads, ...notes];
	picker.rows = rows.map(r => r && (r.file || r));
	picker.aliases = rows.map(r => r?.alias || null);
	picker.at = caret.sign ? -1 : 0;
	picker.el.replaceChildren();
	if (!rows.length) {
		const empty = _rapierNotesEl('div', 'rapier-notes-picker-empty', candidates.length ? 'No note by that name' : 'No other note to link yet');
		empty.setAttribute('role', 'option'); empty.setAttribute('aria-disabled', 'true'); picker.el.appendChild(empty);
	} else {
		const titleCounts = new Map();
		for (const c of candidates) {
			const key = _rapierNotesLibraryTitle(c.file).normalize('NFC').toLowerCase();
			titleCounts.set(key, (titleCounts.get(key) || 0) + 1);
		}
		rows.forEach((row, i) => {
			const b = _rapierNotesEl('button', 'rapier-notes-btn', row ? '' : 'New note “' + picker.create + '”'); b.type = 'button';
			b.id = 'rapier-notes-pick-' + i; b.tabIndex = -1;
			if (row?.file) b.dataset.notesPick = row.file;
			b.setAttribute('role', 'option'); b.setAttribute('aria-selected', String(i === picker.at));
			const rowTitle = row ? row.file ? _rapierNotesLibraryTitle(row.file) : row.title : '';
			if (row) b.appendChild(_rapierNotesEl('span', '', rowTitle));
			const sub = row?.alias || (row?.file?.includes('/') && (titleCounts.get(rowTitle.normalize('NFC').toLowerCase()) || 0) > 1 ? row.file.slice(0, row.file.lastIndexOf('/')) : '');
			if (sub) b.appendChild(_rapierNotesEl('span', 'rapier-notes-picker-alias', sub));
			b.onmousedown = evt => evt.preventDefault();
			b.onclick = evt => { evt.preventDefault(); _rapierNotesPickerChoose(i); };
			const sections = row?.file && _rapierNotesSectionsOf(row.file);
			picker.el.appendChild(_rapierLinkRow(b, rowTitle, sections && (() => { picker.within = picker.within ? null : {file: row.file, query: caret.query, sections}; _rapierNotesPickerOpen(); })));
		});
	}
	if (!picker.el.matches?.(':popover-open')) try { picker.el.showPopover?.(); } catch (_) {}
	_rapierNotesPickerPlace(picker);
	_rapierNotesPickerAnnounce(picker);
}
function _rapierNotesPickerPlace(picker) {
	const sel = window.getSelection();
	if (!sel || !sel.rangeCount) return;
	const rect = sel.getRangeAt(0).getBoundingClientRect();
	const box = picker.el.getBoundingClientRect();
	const width = box.width || 240, height = box.height || 44;
	const left = Math.max(8, Math.min(window.innerWidth - width - 8, (rect.left || 8) - 8));
	const below = (rect.bottom || 0) + 6;
	const room = window.innerHeight - below - 8;
	picker.el.style.left = Math.round(left) + 'px';
	picker.el.style.top = Math.round(room >= height ? below : Math.max(8, (rect.top || 0) - height - 6)) + 'px';
}
function _rapierNotesPickerAnnounce(picker) {
	const file = picker.rows[picker.at], option = picker.el.querySelector('[aria-selected="true"]');
	if (picker.host) { if (option?.id) picker.host.setAttribute('aria-activedescendant', option.id); else picker.host.removeAttribute('aria-activedescendant'); }
	const alias = picker.aliases?.[picker.at];
	const message = file?.title ? 'Link to ' + file.title + '. ' + (picker.at + 1) + ' of ' + picker.rows.length + '.' : picker.tags ? '#' + file + '. ' + (picker.at + 1) + ' of ' + picker.rows.length + '.' : file || picker.create ? (file ? 'Link to ' + _rapierNotesLibraryTitle(file) + (alias ? ', as ' + alias : '') : 'New note ' + picker.create) + '. ' + (picker.at + 1) + ' of ' + picker.rows.length + '.'
		: picker.at < 0 ? '' : picker.el.firstChild?.textContent || '';
	if (picker.status.textContent !== message) picker.status.textContent = message;
}
function _rapierNotesPickerMove(step) {
	const picker = _rapierNotesPickerEl();
	if (!picker.rows.length) return;
	picker.at = picker.at < 0 ? step > 0 ? 0 : picker.rows.length - 1 : (picker.at + step + picker.rows.length) % picker.rows.length;
	const focused = picker.el.contains(document.activeElement);
	picker.el.querySelectorAll('[role="option"]').forEach((row, i) => { row.setAttribute('aria-selected', String(i === picker.at)); if (i === picker.at) { row.scrollIntoView({block: 'nearest'}); if (focused) row.focus({preventScroll: true}); } });
	_rapierNotesPickerAnnounce(picker);
}
function _rapierNotesWikiHtml(wiki, shown, address) {
	return '<span class="rapier-source-token rapier-source-token--wiki" contenteditable="false" spellcheck="false" data-rapier-source="' + encodeURIComponent(wiki) +
		'" data-rapier-visible="' + encodeURIComponent(shown) + '"><a href="?rapier-wiki=' + address + '">' + _escHtml(shown) + '</a></span>';
}
async function _rapierNotesPickerChoose(index) {
	const lib = _rapierNotesLib, L = _rapierNotesLinksModule();
	const picker = lib.picker;
	if (!picker || !L || typeof L.markdownLink !== 'function') return;
	const at = index == null ? picker.at : index, alias = picker.aliases?.[at] || null, name = picker.rows[at] === null ? picker.create : null;
	if (picker.tags) {
		const caret = _rapierNotesPickerCaret(), host = picker.host, tag = picker.tags[at];
		_rapierNotesPickerClose();
		if (!caret?.tag || !tag || !host?.isContentEditable || !host.contains(caret.node) || host.closest('[inert]')) return;
		const range = document.createRange(), sel = window.getSelection();
		range.setStart(caret.node, caret.offset - caret.span); range.setEnd(caret.node, caret.offset);
		sel.removeAllRanges(); sel.addRange(range);
		document.execCommand('insertText', false, '#' + tag + (/\s/.test(tag) ? '# ' : ' '));
		return;
	}
	const caret = _rapierNotesPickerCaret() || picker.caret;
	const edit = caret?.node.parentElement?.closest('.block-edit');
	const complete = edit && _rapierHoldTypingCompletion(edit);
	if (!complete) return;
	let file = picker.rows[at];
	if (name) {
		if (picker.creating) return;
		const state = _rapierNotes, text = '# ' + name + '\n', from = state.current;
		picker.creating = true;
		try { file = await _rapierNotesWriteNew(text, _rapierNotesModel().noteFileName(text, Object.keys(state.index.notes)), _rapierNotesPlaceFirst()); }
		catch (error) { showToast('Couldn’t save the note.', 'error', null, error); return; }
		finally { picker.creating = false; }
		_rapierNotesAdmit(file, text);
		if (lib.picker !== picker || picker.rows[at] !== null || picker.create !== name || state.current !== from) return;
	}
	if (typeof file === 'string' && !alias && !_rapierNotes.texts.has(file)) {
		try { await _rapierNotesTexts([file]); } catch (_) {   }
		if (lib.picker !== picker || picker.rows[at] !== file) return;
	}
	if (!file || !caret || !caret.node.isConnected) { _rapierNotesPickerClose(); return; }
	const currentCaret = _rapierNotesPickerCaret();
	if (currentCaret ? currentCaret.node !== caret.node || currentCaret.offset !== caret.offset || currentCaret.span !== caret.span
			: !picker.el.contains(document.activeElement)) return;
	const host = picker.host?.isContentEditable && picker.host.contains(caret.node) ? picker.host : null;
	if (!host || host.closest('[inert]')) { _rapierNotesPickerClose(); return; }
	complete(() => {
		if (document.activeElement !== host) host.focus({preventScroll: true});
		const range = document.createRange();
		const start = Math.max(0, caret.offset - caret.span);
		range.setStart(caret.node, start);
		range.setEnd(caret.node, Math.min(caret.offset, String(caret.node.nodeValue || '').length));
		const sel = window.getSelection();
		sel.removeAllRanges(); sel.addRange(range);
		_rapierNotesPickerClose();
		if (file.title) {
			if (caret.node.parentElement?.closest('.block-wrapper--source-edit')) document.execCommand('insertText', false, file.markdown);
			else if (file.wiki) {
				const [target, shown = L.wikiWords(target)] = file.wiki.slice(2, -2).split('|'), [path, head] = target.split('#');
				_rangeInsertHTML(_rapierNotesWikiHtml(file.wiki, shown, encodeURIComponent(path) + '#' + encodeURIComponent(head)));
			} else _rangeInsertHTML('<a href="' + _escAttr(file.dest) + '">' + _escHtml(file.title) + '</a>');
			return;
		}
		const title = String(alias || _rapierNotesLibraryTitle(file) || '').trim();
		const target = String(file || '').replace(/\.md$/i, '').trim();
		const shown = title || target;
		const liveFiles = Object.keys((_rapierNotes.index && _rapierNotes.index.notes) || {}).filter(f => !_rapierNotes.index.notes[f]?.trashed);
		const wiki = typeof L.wikiLink === 'function' ? L.wikiLink(file, shown, '', {files: liveFiles.length ? liveFiles : null}) : null;
		const wikiTarget = wiki ? wiki.slice(2, -2).split('|')[0].split('#')[0] : target;
		const dest = typeof L.linkDest === 'function' ? L.linkDest(file) : file;
		const escape = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
		if (typeof _rangeInsertHTML === 'function' && !caret.node.parentElement?.closest('.block-wrapper--source-edit')) {
			if (wiki) {
				_rangeInsertHTML(_rapierNotesWikiHtml(wiki, shown, encodeURIComponent(wikiTarget)));
			} else {
				_rangeInsertHTML('<a href="' + escape(dest) + '">' + escape(shown) + '</a>');
			}
		} else document.execCommand('insertText', false, wiki || L.markdownLink(shown, file));
	});
}
function _rapierNotesPickerKey(evt) {
	if (evt.isComposing || evt.keyCode === 229) return;
	const lib = _rapierNotesLib;
	if (!lib.picker || !lib.picker.el.matches(':popover-open')) return;
	if (evt.target !== lib.picker.host && !lib.picker.el.contains(evt.target)) { _rapierNotesPickerClose(); return; }
	if (evt.ctrlKey || evt.metaKey || evt.altKey) return;
	if (!lib.picker.rows.length) { if (evt.key === 'Enter') _rapierNotesPickerClose(); return; }
	if (evt.key === 'ArrowDown' || evt.key === 'ArrowUp') { evt.preventDefault(); evt.stopPropagation(); _rapierNotesPickerMove(evt.key === 'ArrowDown' ? 1 : -1); return; }
	if (lib.picker.at < 0 && (evt.key === 'Enter' || evt.key === 'Tab')) { _rapierNotesPickerClose(); return; }
	if (evt.key === 'Enter' || evt.key === 'Tab') { evt.preventDefault(); evt.stopPropagation(); _rapierNotesPickerChoose(); }
}
function _rapierNotesPickerInstall() {
	_rapierNotesPickerEl();
	let composing = false;
	const refresh = () => { if (!composing && _rapierNotesCurrentFile()) _rapierNotesPickerOpen(); else _rapierNotesPickerClose(); };
	document.addEventListener('compositionstart', () => { composing = true; _rapierNotesPickerClose(); }, true);
	document.addEventListener('compositionend', () => { composing = false; queueMicrotask(refresh); }, true);
	document.addEventListener('input', evt => { if (evt.isComposing) _rapierNotesPickerClose(); else refresh(); }, true);
	window.addEventListener('keydown', _rapierNotesPickerKey, true);
	document.addEventListener('focusin', evt => { const picker = _rapierNotesLib.picker; if (picker?.host && evt.target !== picker.host && !picker.el.contains(evt.target)) _rapierNotesPickerClose(); }, true);
	document.addEventListener('focusout', evt => { const picker = _rapierNotesLib.picker; if (picker?.host && evt.target === picker.host && !picker.el.contains(evt.relatedTarget)) _rapierNotesPickerClose(); }, true);
	window.addEventListener('resize', () => { if (_rapierNotesLib.picker?.host) _rapierNotesPickerOpen(); });
}

function _rapierNotesLibraryFacts() {
	const lib = _rapierNotesLib, found = lib.results;
	return {
		query: _rapierNotes.query || '',
		partial: lib.partial || (_rapierNotes.reading && !_rapierNotes.reading.complete ? {reading: true} : null),
		notice: _rapierNotesLibraryNotice(), run: lib.run, hit: lib.hit,
		built: lib.build ? lib.build.done : null,
		held: _rapierNotes.texts.size, titles: _rapierNotes.titles ? _rapierNotes.titles.size : null, backlog: _rapierNotesLibraryBacklog(),
		results: found ? [...found.keys()] : null,
		ranked: found ? [...found.entries()].sort((a, b) => a[1].rank - b[1].rank).map(([f]) => f) : null,
		indexed: lib.sidx ? lib.sidx.notes.size : 0,
		links: lib.lidx ? lib.lidx.files.size : 0,
		connections: lib.connections,
		picker: lib.picker?.el.matches(':popover-open') ? lib.picker.rows : null,
	};
}
async function _rapierNotesHydrateWikiEmbeds() {
	const current = _rapierNotesCurrentFile(), L = _rapierNotesLinksModule();
	const host = typeof document !== 'undefined' ? document.getElementById('editor-blocks') : null;
	if (!current || !L?.extractWikiEmbed || !host) return;
	const spans = [...host.querySelectorAll('.rapier-source-token--wiki-embed:not([data-notes-embedded])')];
	if (!spans.length) return;
	const state = _rapierNotes, index = _rapierNotesLibraryLinkIndex();
	const liveFiles = Object.keys(state.index?.notes || {}).filter(f => !state.index.notes[f]?.trashed);
	for (const span of spans) {
		if (span.closest('.block-wrapper--editing')) continue;
		const a = span.querySelector('a[href^="?rapier-wiki="]');
		if (!a) continue;
		const rawHref = a.getAttribute('href') || '', body = rawHref.slice('?rapier-wiki='.length), hash = body.indexOf('#');
		let dest = hash < 0 ? body : body.slice(0, hash), anchor = hash < 0 ? '' : body.slice(hash + 1);
		try { dest = decodeURIComponent(dest); } catch (_) {}
		try { anchor = decodeURIComponent(anchor); } catch (_) {}
		const found = L.resolveLink({kind: 'embed', dest: dest.trim(), anchor, image: true}, {from: current, files: new Set(liveFiles), aliases: index?.aliases});
		if (!found?.file || found.file === current && !anchor) continue;
		let targetText = state.texts.get(found.file);
		if (targetText == null && typeof _rapierNotesTexts === 'function') {
			try { await _rapierNotesTexts([found.file]); targetText = state.texts.get(found.file); } catch (_) {}
		}
		if (targetText == null || !span.isConnected) continue;
		const excerpt = L.extractWikiEmbed(targetText, found.anchor);
		if (excerpt == null) continue;
		span.setAttribute('data-notes-embedded', found.file);
		const wrap = _rapierNotesEl('a', 'rapier-wiki-embed-card');
		wrap.href = rawHref;
		const renderMod = typeof _rapierRenderModule === 'function' ? _rapierRenderModule('render-markdown') : null;
		if (typeof renderMod?._rapierRenderSemanticRootAsync === 'function') {
			try { wrap.appendChild(await renderMod._rapierRenderSemanticRootAsync(excerpt, {docKind: 'markdown'}, {wikiEmbedding: true, parseWork: true})); }
			catch (_) { wrap.textContent = excerpt.trim(); }
		} else if (typeof _rapierRenderSemanticRoot === 'function') {
			try { wrap.appendChild(_rapierRenderSemanticRoot(excerpt, {wikiEmbedding: true})); }
			catch (_) { wrap.textContent = excerpt.trim(); }
		} else wrap.textContent = excerpt.trim();
		span.replaceChildren(wrap);
		span.setAttribute('data-rapier-visible', encodeURIComponent(span.textContent || ''));
	}
}
function _rapierNotesWikiEmbedsInstall() {
	const host = typeof document !== 'undefined' ? document.getElementById('editor-blocks') : null;
	if (!host) return;
	let scheduled = false;
	const obs = new MutationObserver(() => {
		if (scheduled || !_rapierNotesCurrentFile()) return;
		scheduled = true;
		queueMicrotask(() => { scheduled = false; void _rapierNotesHydrateWikiEmbeds(); });
	});
	obs.observe(host, {childList: true, subtree: true});
	void _rapierNotesHydrateWikiEmbeds();
}
_rapierBootFactsPublished.then(() => { _rapierNotesPickerInstall(); _rapierNotesWikiEmbedsInstall(); });

const _rapierOriginalFolderView = {folder: null, handle: null, cancel: null, choosing: 0, remembered: null};
globalThis.RapierOriginalFolder = Object.freeze({
  async choose({resume = false} = {}) {
    const turn = ++_rapierOriginalFolderView.choosing;
    const core = globalThis.RapierOriginalFolderCore;
    const result = resume ? await core.resume() : await core.choose();
    if (turn !== _rapierOriginalFolderView.choosing) { await result.folder?.revoke(); return {status: 'cancelled'}; }
    if (result.status === 'selected') {
      globalThis.RapierOriginalFolder.leaveView();
      await _rapierOriginalFolderView.folder?.revoke();
      _rapierOriginalFolderView.folder = result.folder;
      _rapierOriginalFolderView.handle = result.handle || null;
      void _rapierOriginalFolderRemember();
    }
    return result;
  },
  async list(path, {limit = 64, signal} = {}) {
    const folder = _rapierOriginalFolderView.folder;
    if (!folder) throw Object.assign(new Error('folder_not_selected'), {code: 'folder_not_selected'});
    const held = path ? await folder.lookup(path, {signal}) : folder.root;
    globalThis.RapierOriginalFolder.leaveView();
    const cancel = _rapierOriginalFolderView.cancel = new AbortController();
    const lifetime = signal ? AbortSignal.any([signal, cancel.signal]) : cancel.signal;
    const iterator = folder.list(held, {limit, signal: lifetime});
    let released = false;
    const release = () => { if (!released) { released = true; void folder.release(held).catch(() => {}); } };
    lifetime.addEventListener('abort', release, {once: true});
    return Object.freeze({
      [Symbol.asyncIterator]() { return this; },
      async next() { try { const result = await iterator.next(); if (result.done) release(); return result; } catch (error) { release(); throw error; } },
      async return() { cancel.abort(); try { return await iterator.return(); } finally { release(); } },
    });
  },
  async open(path, {signal} = {}) {
    const folder = _rapierOriginalFolderView.folder;
    if (!folder) return false;
    const entry = await folder.lookup(path, {signal});
    let prepared;
    try { prepared = await globalThis.RapierOriginalFolderCore.prepare(folder, entry, globalThis.RapierPlatform.files, {signal}); }
    finally { await folder.release(entry); }
    let opened = false;
    try {
      if (!await _rapierNotesEditor({opening: true})) return false;
      opened = await rapierOpenPlatformPayload(prepared.payload, {signal});
      return opened;
    } finally { if (!opened) await prepared.release(); }
  },
  async follow(href, {signal} = {}) {
    const authority = String(rapier.identity.authority || '');
    const expectedMutationStamp = Object.freeze(_rapierMutationStamp());
    const original = globalThis.RapierPlatform?.files.original(authority);
    if (!original) return false;
    const prepared = await original.follow(href, {signal});
    let opened = false;
    try {
      opened = await rapierOpenPlatformPayload(prepared.payload, {signal, expectedMutationStamp});
      if (opened && href.includes('#')) _rapierNotesJumpToAnchor(href.slice(href.indexOf('#') + 1));
      return opened;
    } finally { if (!opened) await prepared.release(); }
  },
  hasRename: () => !!globalThis.RapierPlatform?.files.original(String(rapier.identity.authority || ''))?.rename,
  inFolder: () => !!_rapierOriginalFolderView.folder && !!globalThis.RapierOriginalFolderCore.currentOriginal(),
  async rename(name, {signal} = {}) {
    const original = globalThis.RapierPlatform?.files.original(String(rapier.identity.authority || ''));
    if (!original?.rename || name === original.name) return false;
    if (_rapierMutationBarrierActive() || _rapierIsDirty()) { showToast('Save before renaming.', 'info'); return true; }
    const expectedMutationStamp = Object.freeze(_rapierMutationStamp());
    let prepared;
    try { prepared = await original.rename(name, {signal}); }
    catch (error) {
      const code = String(error?.code || '');
      if (/unavailable$|^unknown_operation$/.test(code)) return false;
      showToast(code === 'destination_exists' ? name + ' already exists' : 'Couldn’t rename the file.', 'error');
      return true;
    }
    let opened = false;
    try { opened = await rapierOpenPlatformPayload(prepared.payload, {signal, expectedMutationStamp}); }
    finally { if (!opened) await prepared.release(); }
    return true;
  },
  async create({signal} = {}) {
    const folder = _rapierOriginalFolderView.folder, original = globalThis.RapierPlatform?.files.original(String(rapier.identity.authority || ''));
    if (!folder || !original || !globalThis.RapierOriginalFolderCore.currentOriginal()) return false;
    const path = String(original.displayPath || ''), parent = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
    const directory = parent ? await folder.lookup(parent, {signal}) : folder.root;
    let entry = null;
    try {
      for (let n = 1; n < 1000 && !entry; n++) {
        try { entry = await folder.create(directory, n === 1 ? 'Note.md' : 'Note ' + n + '.md', {signal}); }
        catch (error) { if (error?.code === 'destination_exists') continue; if (/unavailable$|^unknown_operation$/.test(String(error?.code))) return false; throw error; }
      }
      if (!entry) throw new Error('name_limit');
      const expectedMutationStamp = Object.freeze(_rapierMutationStamp());
      const prepared = await globalThis.RapierOriginalFolderCore.prepare(folder, entry, globalThis.RapierPlatform.files, {signal});
      let opened = false;
      try { opened = await rapierOpenPlatformPayload(prepared.payload, {signal, expectedMutationStamp}); return true; }
      finally { if (!opened) await prepared.release(); }
    } catch (error) { showToast('Couldn’t create the note.', 'error'); return true; }
    finally { if (entry) await folder.release(entry); if (directory !== folder.root) await folder.release(directory); }
  },
  leaveView() { _rapierOriginalFolderView.cancel?.abort(); _rapierOriginalFolderView.cancel = null; },
  async close() {
    ++_rapierOriginalFolderView.choosing;
    globalThis.RapierOriginalFolder.leaveView();
    const folder = _rapierOriginalFolderView.folder; _rapierOriginalFolderView.folder = null;
    await folder?.revoke();
  },
});
window.addEventListener('pagehide', () => { void globalThis.RapierOriginalFolder.close(); });
for (const event of ['rapier:original-file-ready', 'rapier:original-file-closed'])
	window.addEventListener(event, () => { try { _rapierRerenderBlocks(rapier.document.blocks || [], block => String(block.raw || '').includes('[[')); } catch (_) {} });
function _rapierOriginalFolderAvailable() {
	return typeof globalThis.showDirectoryPicker === 'function' && globalThis.RapierPlatform?.environment?.id === 'web' || !!globalThis.RapierPlatform?.host?.originalFolder;
}
async function _rapierOriginalFolderOpen({resume = false} = {}) {
	let result;
	try { result = await globalThis.RapierOriginalFolder.choose({resume}); }
	catch (_) {
		if (resume) { await _rapierOriginalFolderOpen(); return; }
		showToast('Couldn’t open that folder.', 'error'); return;
	}
	if (result?.status === 'unavailable') { showToast('Folders open in Chrome or Edge on a computer.', 'info'); return; }
	if (resume && (result?.status === 'denied' || result?.status === 'none')) { await _rapierOriginalFolderOpen(); return; }
	if (result?.status === 'selected') {
		if (result.handle && typeof _rapierNotesMountDirectory === 'function') { await _rapierNotesMountDirectory(result.handle); return; }
		await _rapierOriginalFolderShow(null, []);
	}
}
async function _rapierOriginalFolderRemember() {
	try { _rapierOriginalFolderView.remembered = await globalThis.RapierOriginalFolderCore?.remembered?.() || null; }
	catch (_) { _rapierOriginalFolderView.remembered = null; }
}
const _rapierOriginalFolderRemembered = () => _rapierOriginalFolderView.remembered;
if (globalThis.RapierPlatform?.environment?.id === 'web' || typeof globalThis.showDirectoryPicker === 'function') void _rapierOriginalFolderRemember();
function _rapierOriginalFolderRow(name, meta, act) {
	const row = _rapierNotesEl('span', 'rapier-attachment-row'), details = _rapierNotesEl('span', 'rapier-attachment-details');
	details.append(_rapierNotesEl('strong', 'rapier-attachment-name', name), _rapierNotesEl('span', 'rapier-attachment-meta', meta));
	row.appendChild(details); row.setAttribute('role', 'button'); row.tabIndex = 0;
	const go = event => { event.preventDefault(); event.stopPropagation(); void Promise.resolve(act()).catch(() => showToast('Couldn’t open that.', 'error')); };
	row.addEventListener('click', go);
	row.addEventListener('keydown', event => { if (event.key === 'Enter' || event.key === ' ') go(event); });
	return row;
}
async function _rapierOriginalFolderShow(path, trail) {
	const d = _rapierAttachmentsDialog(path ? path.split('/').at(-1) : 'Folder');
	if (trail.length) d.appendChild(_rapierAttachmentsButton('Back', () => { d.close(); return _rapierOriginalFolderShow(trail.at(-1), trail.slice(0, -1)); }));
	const status = _rapierNotesEl('p', '', 'Reading the folder'); d.appendChild(status);
	let pages;
	try { pages = await globalThis.RapierOriginalFolder.list(path); }
	catch (_) { status.textContent = 'This folder could not be read.'; return; }
	const more = _rapierAttachmentsButton('Show more', () => page()); more.hidden = true; d.appendChild(more);
	d.addEventListener('close', () => { void pages.return?.(); }, {once: true});
	const entries = [];
	for await (const {entries: some} of pages) { if (!d.open) return; entries.push(...some.filter(e => e.kind === 'directory' || /\.(?:md|markdown)$/i.test(e.name))); }
	entries.sort((a, b) => (a.kind === 'directory' ? 0 : 1) - (b.kind === 'directory' ? 0 : 1) || a.name.localeCompare(b.name, undefined, {numeric: true}));
	const page = () => {
		for (const entry of entries.splice(0, 64)) d.insertBefore(entry.kind === 'directory'
			? _rapierOriginalFolderRow(entry.name, 'Folder', () => { d.close(); return _rapierOriginalFolderShow(entry.displayPath, [...trail, path]); })
			: _rapierOriginalFolderRow(entry.name, 'Markdown', async () => { d.close(); if (!await globalThis.RapierOriginalFolder.open(entry.displayPath)) showToast('Couldn’t open that file.', 'error'); }), more);
		more.hidden = !entries.length;
	};
	status.textContent = entries.length ? '' : 'No Markdown files here.';
	status.hidden = !status.textContent;
	page();
}
window.addEventListener('rapier:original-file-result', event => {
	const detail = event.detail || {};
	if (detail.status === 'retained-draft' && detail.copyVerified && detail.destinationName)
		showToast('File changed elsewhere. Yours saved as ' + detail.destinationName, 'info');
	else if (detail.status === 'retained-draft') showToast('File changed elsewhere. Save again to keep yours.', 'warning');
	else if (detail.status === 'refused') showToast('Couldn’t open that file.', 'error');
});
