// SPDX-License-Identifier: AGPL-3.0-only

const RAPIER_NOTES_URL_AT_BIRTH = (() => { try { return String(location.hash || ''); } catch (_) { return ''; } })();
const RAPIER_NOTES_DOOR_AT_BIRTH = (() => { try {
	if (document.getElementById('rapier-document')?.dataset.view === 'notes') return true;
	if (/^#v\/notes\/?$/.test(RAPIER_NOTES_URL_AT_BIRTH)) { history.replaceState(history.state, '', location.pathname + location.search); return true; }
	return /^\/notes\/?$/.test(String(location.pathname || ''));
} catch (_) { return false; } })();
function _rapierNotesStartClass(on) {
	try { document.documentElement.classList.toggle('rapier-notes-start', on === true); } catch (_) {}
}
function _rapierNotesSyncReachable() {
	const environment = globalThis.RapierPlatform?.environment;
	return environment?.android === true || environment?.network !== false;
}
function _rapierSyncOffHere() { return globalThis.RapierPlatform?.environment?.android === true; }
function _rapierSyncGrey(button) {
	if (!button || !_rapierSyncOffHere()) return;
	button.disabled = true; button.setAttribute('aria-disabled', 'true'); button.style.opacity = '.45';
}
globalThis._rapierSyncGrey = _rapierSyncGrey;
globalThis._rapierSyncOffHere = _rapierSyncOffHere;
let _rapierNotesDoorsShown = false;
function _rapierNotesShowDoors() {
	if (!_rapierPartAvailable('notes')) {
		const section = document.getElementById('settings-notes-section');
		if (section) section.hidden = true;
		return;
	}
	_rapierNotesDoorsShown = true;
	const android = globalThis.RapierPlatform?.environment?.android === true, reachable = _rapierNotesSyncReachable();
	const sync = document.getElementById('notes-sync-btn'); if (sync) sync.hidden = !reachable;
	if (sync && globalThis.RapierPlatform?.environment?.native !== true) sync.style.opacity = '.45';
	const extra = (!android && globalThis.RapierPlatform?.environment?.native === true) || !reachable;
	const apple = document.getElementById('notes-sync-apple-btn'); if (apple) apple.hidden = extra;
	const microsoft = document.getElementById('notes-sync-microsoft-btn'); if (microsoft) microsoft.hidden = extra;
	const other = document.getElementById('notes-sync-other-btn'); if (other) other.hidden = extra;
	for (const button of [sync, apple, microsoft, other]) _rapierSyncGrey(button);
}
if (typeof window !== 'undefined') window.addEventListener('rapier:platform-state', () => { if (_rapierNotesDoorsShown) _rapierNotesShowDoors(); });
const _rapierNotesDoor = (() => {
	if (!_rapierPartAvailable('notes') || globalThis.RapierBenchSession?.active === true) return;
	let born = false;
	try { born = RAPIER_NOTES_URL_AT_BIRTH.startsWith('#n/') || RAPIER_NOTES_DOOR_AT_BIRTH || (_rapierBareLaunch() && RapierPreferences.read('lastMode') === 'notes'); } catch (_) {}
	if (born) {
		_rapierNotesStartClass(true);
		_rapierPartWait('notes').catch(error => {
			_rapierNotesStartClass(false);
			document.querySelector('[data-rapier-early-part="notes"]')?.remove();
			showToast('Couldn’t open Notes.', 'error', null, error);
		});
	}
	for (const name of ['rapierNotesStart', 'rapierNotesWidgetOpen', 'rapierNotesReceiveShares', 'rapierNotesReceiveReminderActions']) {
		const entry = (...args) => _rapierPartWait('notes').then(() => {
			if (globalThis[name] === entry) throw new Error('The Notes part did not answer ' + name);
			return globalThis[name](...args);
		});
		globalThis[name] = entry;
	}
	_rapierBootFactsPublished.then(() => {
		_rapierNotesShowDoors();
		const beside = document.getElementById('notes-beside-btn');
		if (beside) beside.hidden = !_rapierPartAvailable('notes') || !['web', 'linux', 'windows'].includes(globalThis.RapierPlatform?.environment.id) || window.self !== window.top;
	});
	document.addEventListener('click', evt => {
		if (_rapierNotesPart) return;
		const open = evt.target.closest?.('[data-action="notes-open"]'), sync = evt.target.closest?.('[data-action="notes-sync"]'),
			apple = evt.target.closest?.('[data-action="notes-sync-apple"]'),
			microsoft = evt.target.closest?.('[data-action="notes-sync-microsoft"]'),
			other = evt.target.closest?.('[data-action="notes-sync-other"]');
		if (!open && !sync && !apple && !microsoft && !other) return;
		if (!open && _rapierSyncOffHere()) return;
		try { const overlay = _rapierUi?.refs?.settingsOverlay; if (overlay) closeDialog(overlay); } catch (_) {}
		const options = other ? {others: true} : apple ? {provider: 'icloud'} : microsoft ? {provider: 'onedrive'} : {};
		void _rapierPartReady('notes').then(done => { if (done) void (open ? _rapierNotesPart.open() : _rapierNotesPart.syncPress(options)); });
	});
	document.addEventListener('click', evt => {
		if (!evt.target.closest?.('[data-action="notes-beside"]')) return;
		try { const overlay = _rapierUi?.refs?.settingsOverlay; if (overlay) closeDialog(overlay); } catch (_) {}
		_rapierNotesBeside();
	});
	return Object.freeze({born});
})();
function _rapierNotesBeside(on, now = false) {
	const frame = document.getElementById('rapier-notes-beside');
	on ??= !frame;
	const away = !on && !now && frame?.contentWindow?.RapierNotesBeside;
	if (away) return void away.leave();
	if (on && !frame) {
		const made = document.createElement('iframe');
		made.id = 'rapier-notes-beside'; made.title = 'notes';
		made.src = location.pathname + location.search + '#v/notes';
		document.documentElement.append(made);
	}
	if (!on) frame?.remove();
	document.body.classList.toggle('rapier-notes-beside', on);
	document.getElementById('notes-beside-btn')?.setAttribute('aria-pressed', String(on));
}
function _rapierNotesBesideHost() { try { return window.frameElement?.id === 'rapier-notes-beside' ? parent.RapierNotesBeside : null; } catch (_) { return null; } }
globalThis.RapierNotesBeside = Object.freeze({
	leave: () => typeof _rapierNotesEditor === 'function' ? _rapierNotesEditor() : _rapierNotesBesideHost()?.close(window),
	close: from => { const frame = document.getElementById('rapier-notes-beside'); if (!frame || frame.contentWindow !== from) return false; _rapierNotesBeside(false, true); return true; },
	activeDocumentAuthority: () => String(rapier.identity.authority || ''),
	open: payload => payload?.rapierKept?.file && window.RapierPlatform?.files?.keptFile?.(rapier.identity.authority) === payload.rapierKept.file
		? true : rapierOpenPlatformPayload(payload),
});

var _rapierLive = (() => {
	const listeners = new Set();
	const birthResume = (() => { try { return !!history.state?.rapierLiveResume; } catch (_) { return false; } })();
	let bootDone = false;
	const closed = () => ({state: 'closed', ready: false, pending: 0, gen: 0, custody: false, documentId: null, peers: [], active: false, joining: false});
	const ready = () => _rapierPartAvailable('notes') ? _rapierPartReady('notes', 'Live document') : Promise.resolve(false);
	const stub = Object.freeze({
		active: () => false,
		author: () => null,
		canonicalRows: rows => rows,
		prepareRecord: () => null,
		observe() {},
		changing(authority) {
			if (!bootDone) return;
			try {
				const current = history.state;
				if (current?.rapierLiveResume && current.rapierLiveResume.documentId !== authority) {
					const next = {...current}; delete next.rapierLiveResume; history.replaceState(next, '');
				}
			} catch (_) {}
		},
		restored() {},
		status: closed,
		link: () => null,
		color: () => '#167d8d',
		copyLink: async () => false,
		stop: async () => false,
		rename: () => false,
		undo: async () => false,
		redo: async () => false,
		flush: async () => false,
		check() {},
		doorContext: async () => null,
		leave: async () => true,
		subscribe(listener) {
			if (typeof listener !== 'function') return () => {};
			if (_rapierLive !== stub) return _rapierLive.subscribe(listener);
			const row = {listener, off: null};
			listeners.add(row);
			return () => { listeners.delete(row); row.off?.(); };
		},
		openJoin() { void ready().then(ok => { if (ok && _rapierLive !== stub) _rapierLive.openJoin(); }); },
		async share(options) {
			if (!await ready()) return null;
			return _rapierLive !== stub ? _rapierLive.share(options) : null;
		},
		async join(options, resumeAuthority) {
			await RapierParts.need('notes');
			return _rapierLive !== stub ? _rapierLive.join(options, resumeAuthority) : null;
		},
		__transfer(impl) {
			for (const row of [...listeners]) row.off = impl.subscribe(row.listener);
			listeners.clear();
		},
	});
	const checkBirthLink = () => {
		bootDone = true;
		if (!_rapierPartAvailable('notes') || globalThis.RapierBenchSession?.active === true || _rapierLive !== stub) return;
		try {
			const fragment = new URLSearchParams(RAPIER_NOTES_URL_AT_BIRTH.slice(1));
			const invited = ['live', 'key', 'private'].some(key => fragment.has(key));
			const resumed = !invited && (birthResume || !!history.state?.rapierLiveResume);
			if (invited) void ready();
			else if (resumed) void RapierParts.need('notes').catch(() => {});
		} catch (_) {}
	};
	_rapierBootFactsPublished.then(checkBirthLink, () => {});
	return stub;
})();
function _rapierInstallLive(impl) {
	const prior = _rapierLive;
	_rapierLive = impl;
	prior?.__transfer?.(impl);
	return impl;
}
