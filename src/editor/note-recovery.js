// SPDX-License-Identifier: AGPL-3.0-only
async function _rapierAllRecoveryRows() {
	const rows = [], owner = globalThis.RapierRecoveryWorker, own = _rapierRecoveryDbName(), dbName = 'rapier:recovery:6', snapshotName = 'rapier:recovery:snapshot:6';
	const changed = () => { throw new Error('You typed while it was locking. Try again. Your words are kept.'); };
	for (const key of Object.keys(localStorage)) if (key.startsWith(snapshotName) && !key.includes(':body:')) {
		const serial = localStorage.getItem(key); let header = null; try { header = JSON.parse(serial); } catch (_) {}
		if (header) rows.push({header, scope: key.slice(snapshotName.length), current: true, empty: Boolean(header.bodyKey) && localStorage.getItem(header.bodyKey) === null, body: async () => owner.parseRecoveryBody(localStorage.getItem(header.bodyKey)),
			drop: async () => { if (localStorage.getItem(key) !== serial) changed(); if (header.bodyKey) localStorage.removeItem(header.bodyKey); localStorage.removeItem(key); }});
	}
	const names = window.indexedDB?.databases ? (await indexedDB.databases()).map(row => row.name).filter(name => name?.startsWith(dbName)) : [own];
	for (const name of names) {
		const other = name !== own, open = () => other ? new Promise((resolve, reject) => { const asked = indexedDB.open(name); asked.onsuccess = () => resolve(asked.result); asked.onerror = () => reject(asked.error); }) : openRapierDB();
		const work = async (mode, act) => { const db = await open(); try { return await new Promise((resolve, reject) => {
			const tx = _rapierDbTransaction(db, ['meta', 'checkpoints'], mode, 'strict'), value = act(tx); tx.oncomplete = () => resolve(value); tx.onerror = tx.onabort = () => reject(tx.error); }); } finally { if (other) db.close(); } };
		const found = await work('readonly', tx => ['meta', 'checkpoints'].map(store => [store, tx.objectStore(store).getAll()]));
		for (const [store, asked] of found) for (const header of asked.result) {
			const key = store === 'meta' ? header.docId : header.slot;
			rows.push({header, scope: name.slice(dbName.length), current: key === RAPIER_DOC_ID, agent: key === RAPIER_AGENT_SLOT, aside: _rapierIsHeldSlot(key) || String(key).startsWith(RAPIER_DOWNLOAD_DRAFT_PREFIX), seen: key === RAPIER_SEEN_SLOT,
				body: async () => typeof header.canonicalText === 'string' ? {text: header.canonicalText, undo: header.undo} : owner.readRecoveryBody(header),
				drop: async () => { let same = true; await work('readwrite', tx => { const rows = tx.objectStore(store), asked = rows.get(key); asked.onsuccess = () => {
					const now = asked.result; if (now && (now.updatedAt !== header.updatedAt || now.generation !== header.generation)) same = false; else rows.delete(key); }; }); if (!same) changed(); },
				write: row => work('readwrite', tx => { tx.objectStore(store).put(row); })});
		}
	}
	const native = await _rapierReadNativeRecovery(), window_ = String(RapierStorage.recoveryDb).slice(dbName.length);
	for (const header of native?.headers || []) rows.push({header, scope: window_, native: true, current: header._nativeBody === native.manifest.current,
		aside: _rapierIsHeldSlot(header.slot) || String(header.slot || '').startsWith(RAPIER_DOWNLOAD_DRAFT_PREFIX), body: async () => owner.readRecoveryBody(await _rapierNativeRecoveryBody(header)), drop: async () => {
			await _rapierRetireParkedNativeRecovery(native, header);
			if ((await native.store.list()).some(name => name.startsWith(header._nativeBody + '.'))) throw new Error('Wait a moment and try again. Your words are kept.');
		}});
	return rows;
}
async function _rapierUnfinishedDrawings() {
	const native = window.RapierPlatform?.recovery?.binaryStore, texts = [];
	if (native) for (const name of await native.list()) { if (/^drawing-.*\.body$/.test(name)) texts.push(await (await native.read(name))?.text()); }
	else if ((await indexedDB.databases()).some(({name}) => name === 'rapier-draw')) {
		const db = await new Promise((resolve, reject) => { const asked = indexedDB.open('rapier-draw'); asked.onsuccess = () => resolve(asked.result); asked.onerror = () => reject(asked.error); });
		try { if (db.objectStoreNames.contains('pending')) texts.push(...await new Promise((resolve, reject) => { const asked = db.transaction('pending').objectStore('pending').getAll(); asked.onsuccess = () => resolve(asked.result); asked.onerror = () => reject(asked.error); })); } finally { db.close(); }
	}
	return texts.flatMap(text => { try { const {authority = '', filename = ''} = JSON.parse(text); return [{authority, filename}]; } catch (_) { return []; } });
}
const _rapierRowWithTail = (row, authority, text) => row.seen || row.aside ? null : _rapierPersistenceRuntime.typed?.tail(authority, text, (integrity, base) => _rapierIntegrityMatches(integrity, base)) ?? null;
async function _rapierForgetLockedNote(id, file, texts, otherFiles = [], {look = false, known = null, marked = null} = {}) {
	const unsaved = () => { throw new Error('The unfinished words are not in the saved note. They were kept for retry.'); };
	const plain = text => text.replace(/^\uFEFF/, ''), held = new Set(texts.map(plain)), roots = new Set([...held].filter(text => text.trim()).map(text => RapierLedger.textRoot(text)));
	const files = window.RapierPlatform?.files, kept = files?.keptNotes?.() || [], its = row => row.id ? row.id === id : row.file === file;
	const bound = kept.filter(its).map(row => row.authority), mine = new Set([...bound, ...known || []]), others = new Set(kept.filter(row => !its(row)).map(row => row.authority));
	const holds = (text, authority) => held.has(plain(text)) && (!!text.trim() || mine.has(authority));
	const base = file => file.slice(file.lastIndexOf('/') + 1), name = base(file), elsewhere = new Set(otherFiles.map(base)), named = value => value === name && !elsewhere.has(name);
	await _rapierPersistenceRuntime.chain;
	const open = String(rapier.identity.authority || ''), shown = _rapierSourceText();
	if (mine.has(open) || !open.startsWith('notes:') && !others.has(open) && holds(shown, open)) {
		if (_rapierWordsRefused() || _rapierIsDirty() && !holds(shown, open)) unsaved();
		if (!look) {
			await rapierLoad('', 'untitled.md');
			if (open === String(rapier.identity.authority || '')) throw new Error('Wait a moment and try again. Your words are kept.');
			await rapierFlushDirty({snapshot: true, durable: true});
			await _rapierSettleOutgoingBinding();
		} else await rapierFlushDirty({snapshot: true, durable: true});
		mine.add(open);
	}
	if (!mine.has(open) && !open.startsWith('notes:') && !others.has(open) && named(rapier.document.filename) && (_rapierWordsRefused() || _rapierIsDirty())) unsaved();
	const rows = await _rapierAllRecoveryRows(), readable = [], unread = [], spent = [];
	for (const row of rows) {
		if (row.agent) continue;
		row.authority = String(row.header.documentAuthority || ''); row.generation = Number(row.header.generation || 0); row.at = Number(row.header.updatedAt || row.header.ts || 0);
		if (row.header.note === id && row.authority) mine.add(row.authority);
		if (others.has(row.authority) || row.header.note && row.header.note !== id || elsewhere.has(row.header.filename) && row.header.filename !== name && !mine.has(row.authority)) continue;
		if (row.empty && !look) { if (marked?.has(row.authority)) spent.push(row); continue; }
		try {
			const {text, ledger, undo} = await row.body(), records = ledger?.records || undo?.ledger || [];
			const newest = _rapierRowWithTail(row, row.authority, text); row.newest = newest !== null; row.text = newest ?? text; row.root = RapierLedger.textRoot(plain(row.text));
			row.past = new Set([ledger?.start?.root || undo?.earliestHash, ...records.map(record => record.afterHash)]);
		} catch (error) { console.warn('[rapier] a recovery row could not be read and stays', error); unread.push(row); continue; }
		readable.push(row);
	}
	const same = readable.filter(row => holds(row.text, row.authority)); for (const row of same) if (row.authority && row.text.trim()) mine.add(row.authority);
	const passed = row => mine.has(row.authority) && (row.seen || !row.aside && !row.current && rows.some(next => next.current && next.scope === row.scope && Number(next.header.updatedAt || next.header.ts || 0) > row.at)) || same.some(next => next.authority === row.authority && (next.past.has(row.root) || !row.newest && !next.aside && !row.aside && next.scope === row.scope && next.native === row.native && row.generation <= next.generation));
	const older = readable.filter(row => !same.includes(row) && row.authority && passed(row));
	if (!known) for (const row of readable) if (!same.includes(row) && !older.includes(row)) {
		if (mine.has(row.authority)) unsaved();
		if (!row.seen && (named(row.header.filename) || [...row.past].some(root => roots.has(root))) && (row.aside || _rapierCandidateIsDirty(row.header))) unsaved();
	}
	if (!known) for (const {authority, filename} of await _rapierUnfinishedDrawings()) if (mine.has(authority) || !others.has(authority) && named(filename)) throw new Error('Finish this drawing first.');
	const typed = [];
	for (const key of Object.keys(localStorage)) if (key.startsWith('rapier:recovery:typed:')) {
		const serial = localStorage.getItem(key); let row = null; try { row = JSON.parse(serial); } catch (_) {}
		if (typeof row?.text !== 'string') continue;
		if (others.has(row.authority) || row.note && row.note !== id || elsewhere.has(row.filename) && row.filename !== name && !mine.has(row.authority) && row.note !== id) continue;
		if (holds(row.text, row.authority)) typed.push([key, serial]); else if (!known && (row.note === id || row.authority && mine.has(row.authority) || named(row.filename))) unsaved();
	}
	const own = String(RapierStorage.writerLease), lease = 'rapier:recovery:writer:v1';
	const alive = new Set(((await navigator.locks?.query?.())?.held || []).map(lock => lock.name)), going = [...older, ...same, ...spent];
	if (going.some(row => row.current && lease + row.scope !== own && alive.has(lease + row.scope))) throw new Error('Close this note in the other page before locking it. Its words were kept.');
	if (look) return {ids: [...new Set([...mine, ...going.map(row => row.authority)])].filter(authority => authority && !others.has(authority)),
		whole: !unread.some(row => mine.has(row.authority) || named(row.header.filename))};
	const agent = window.RapierAgentBrowser, gone = new Set([...mine, ...going.map(row => row.authority)].filter(authority => authority && !others.has(authority)));
	agent?.forgetDocuments?.(gone);
	for (const row of rows) if (row.agent && row.header.state) {
		const {state} = row.header, journal = Array.isArray(state.invocationJournal) ? state.invocationJournal : [];
		if (gone.has(state.documentId)) await row.drop(); else if (agent?.receiptsWithout && journal.length) await row.write({...row.header, state: {...state, invocationJournal: agent.receiptsWithout(journal, gone)}});
	}
	const left = rows.filter(row => !row.agent && !going.includes(row));
	const tells = value => [...gone].some(authority => value.includes(authority));
	const quotes = value => { const seen = []; try { JSON.parse(JSON.stringify(value), (_, part) => { if (typeof part === 'string' && part.trim().length > 3) seen.push(part); return part; }); } catch (_) {} return seen.some(part => texts.some(text => text.includes(part))); };
	for (const storage of [localStorage, sessionStorage]) for (const key of Object.keys(storage)) {
		if (!key.startsWith('rapier:recovery:') || key.startsWith('rapier:recovery:typed:') || key.startsWith('rapier:recovery:snapshot:')) continue;
		const value = storage.getItem(key) || '';
		if (key.startsWith('rapier:recovery:reading-points')) {
			try {
				const store = JSON.parse(value), points = Object.entries(store.points).filter(([at, point]) => (!at.startsWith(name + '\n') || left.some(row => row.authority && row.authority === point?.continuity?.documentAuthority)) && !tells(JSON.stringify(point)) && !quotes(point));
				if (points.length !== Object.keys(store.points).length) storage.setItem(key, JSON.stringify({...store, points: Object.fromEntries(points)}));
			} catch (_) { storage.removeItem(key); }
		} else if (key.startsWith('rapier:recovery:tab-drafts') && !key.endsWith(':shown')) {
			try { const tabs = JSON.parse(value), stay = Object.entries(tabs).filter(([slot, row]) => row?.name !== name || left.some(row => base(String(row.header.filename || '')) === name && row.scope === RAPIER_STORAGE_SCOPE + (Number(slot) > 1 ? '#t' + slot : ''))); if (stay.length !== Object.keys(tabs).length) storage.setItem(key, JSON.stringify(Object.fromEntries(stay))); } catch (_) {}
		} else if (key.startsWith('rapier:recovery:tail:')) {
			const authority = key.slice('rapier:recovery:tail:'.length); if (gone.has(authority) && !left.some(row => row.authority === authority)) storage.removeItem(key);
		} else if (tells(key) || tells(value)) storage.removeItem(key);
	}
	for (const row of older) await row.drop();
	for (const [key, serial] of typed) if (localStorage.getItem(key) === serial) localStorage.removeItem(key);
	for (const row of [...same, ...spent]) await row.drop();
	files?.forgetKept?.(bound);
}
let _rapierLockedForgotten = null;
function _rapierForgetLockedAtStart(again = false) {
	if (again) _rapierLockedForgotten = null;
	return _rapierLockedForgotten ||= (async () => {
		await window.RapierPlatform?.environment?.ready?.(); const {host} = window.RapierPlatform || {}; if (typeof host?.notesStore !== 'function' || host.lockedNotes === true) return;
		const sealed = async () => host.lockedNoteCards(), cards = await sealed().catch(() => null); if (cards && !cards.length) return;
		if (!_rapierNotesPart) { await RapierParts.check('notes').catch(() => {}); await RapierParts.need('notes'); }
		const {store} = _rapierNotesPart; await store.kind(); const locked = await store.folder.lockedNames(sealed, () => host.lockedNoteMarks()); if (!locked) return;
		const read = (storage, key) => { try { return JSON.parse(storage.getItem(key)); } catch (_) { return null; } }, seen = [], see = (authority, name, id = '', more = {}) => seen.push({authority: authority || '', name: String(name || '').split('/').pop(), id: id || '', ...more});
		for (const {authority, id, file} of window.RapierPlatform.files?.keptNotes?.() || []) see(authority, file, id);
		for (const row of await _rapierAllRecoveryRows()) see(row.header.documentAuthority, row.header.kept?.file || row.header.filename, row.header.note || row.header.kept?.id, {row, at: Number(row.header.updatedAt || row.header.ts || 0)});
		for (const storage of [localStorage, sessionStorage]) for (const key of Object.keys(storage)) {
			const value = /^rapier(?:-notes-(?:pending|opening):|:recovery:(?:typed|restore-cursor|reading-points))/.test(key) && read(storage, key); if (!value) continue;
			if (key.startsWith('rapier-notes-')) see('', value.file, value.id, {draft: key});
			else if (value.points) for (const [at, point] of Object.entries(value.points)) see(point?.continuity?.documentAuthority, at.split('\n')[0]);
			else see(value.documentAuthority || value.authority, value.filename, value.note, {words: value.text, at: Number(value.at || 0)});
		}
		const shut = new Map(); for (const {authority, id} of seen) for (const one of [authority, id]) { const at = await locked.when(one); if (at !== null) shut.set(one, at); }
		for (const {draft, id} of seen) if (draft && (shut.get(id) > 0 || await locked.drafted(id))) localStorage.removeItem(draft);
		const found = seen.filter(one => !one.draft && (shut.has(one.id) || shut.has(one.authority))), before = one => one.at <= Math.max(shut.get(one.id) ?? 0, shut.get(one.authority) ?? 0);
		for (const name of new Set(found.map(one => one.name))) try {
			const own = found.filter(one => one.name === name), texts = [];
			for (const one of own) if (before(one) && !one.row?.empty) { const text = one.row ? (await one.row.body()).text : one.words; texts.push(...[text, one.row && _rapierRowWithTail(one.row, one.authority, text)].filter(words => typeof words === 'string')); }
			await _rapierForgetLockedNote(own.find(one => shut.has(one.id))?.id || 'locked:' + name, name, texts, locked.others, {known: own.map(one => one.authority).filter(Boolean), marked: shut});
		} catch (error) { console.warn('[rapier] a recovery copy of a locked note stays until the next start', error); }
		void _rapierNotesPart.searchCache().then(async cache => { await cache?.keepOnly(locked.others); cache?.close(); });
	})().catch(error => { _rapierLockedForgotten = null; console.warn('[rapier] notes', error); });
}
