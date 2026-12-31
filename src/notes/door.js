// SPDX-License-Identifier: AGPL-3.0-only

const RAPIER_NOTES_URL_AT_BIRTH = (() => { try {
	const hash = String(location.hash || '');
	try {
		const kept = sessionStorage.getItem('rapier:live-way'); sessionStorage.removeItem('rapier:live-way');
		if (window.top === window) {
			if (kept && !history.state && performance.getEntriesByType('navigation')[0]?.type === 'reload') history.replaceState({rapierLiveResume: JSON.parse(kept)}, '');
			addEventListener('pagehide', () => { try { const way = history.state?.rapierLiveResume; if (way) sessionStorage.setItem('rapier:live-way', JSON.stringify(way)); } catch (_) {} });
		}
	} catch (_) {}
	const way = history.state?.rapierLiveResume;
	if (typeof way?.link === 'string' && /^#live=/.test(way.link) && !/^#(?:live=|n\/)/.test(hash)) return way.link;
	if (/^#live=/.test(hash) && window.top === window)
		history.replaceState({...history.state, rapierLiveResume: {link: hash}}, '');
	return hash;
} catch (_) { return ''; } })();
const RAPIER_LIVE_AT_BIRTH = (() => { try {
	return /^#live=/.test(RAPIER_NOTES_URL_AT_BIRTH) || /^(?:#d\/|$)/.test(RAPIER_NOTES_URL_AT_BIRTH) && !/^\/notes\/?$/.test(location.pathname) && !!history.state?.rapierLiveResume;
} catch (_) { return false; } })();
const RAPIER_NOTES_DOOR_AT_BIRTH = (() => { try {
	if (document.getElementById('rapier-document')?.dataset.view === 'notes') return true;
	if (/^#v\/notes\/?$/.test(RAPIER_NOTES_URL_AT_BIRTH)) { history.replaceState(history.state, '', location.pathname + location.search); return true; }
	const notes = /^\/notes\/?$/.test(String(location.pathname || ''));
	if (notes && RAPIER_LIVE_AT_BIRTH) { history.replaceState(history.state, '', '/' + location.search + location.hash); return false; }
	return notes;
} catch (_) { return false; } })();
function _rapierOpenWordDown() {
	if (globalThis.RapierPlatform?.environment?.id !== 'android' || !document.getElementById('editor-blocks').contains(document.activeElement)) return;
	document.activeElement.blur(); getSelection().removeAllRanges();
}
function _rapierNotesStartClass(on) {
	try { document.documentElement.classList.toggle('rapier-notes-start', on === true); } catch (_) {}
}
function _rapierNotesSyncOnLinux() { return globalThis.RapierPlatform?.environment?.id === 'linux' && typeof globalThis.RapierPlatform.host?.syncTransport === 'function'; }
globalThis._rapierNotesSyncOnLinux = _rapierNotesSyncOnLinux;
function _rapierNotesSyncReachable() {
	const environment = globalThis.RapierPlatform?.environment;
	return environment?.android === true || environment?.network !== false || globalThis._rapierNotesSyncOnLinux?.() === true;
}
const RAPIER_DROPBOX_BUTTON = '__RAPIER_DROPBOX_BUTTON__';
let _rapierDropboxVerifying = false;
try { if (location.hash === '#sync-verify') sessionStorage.setItem('rapier.sync.verify', '1'); _rapierDropboxVerifying = sessionStorage.getItem('rapier.sync.verify') === '1'; } catch (_) {}
function _rapierDropboxShown() { return RAPIER_DROPBOX_BUTTON === 'on' || RAPIER_DROPBOX_BUTTON === 'verify' && _rapierDropboxVerifying; }
globalThis._rapierDropboxShown = _rapierDropboxShown;
globalThis._rapierSyncVerifying = () => _rapierDropboxVerifying;
const RAPIER_SIGN_IN_ON = '__RAPIER_SIGN_IN_ON__';
const _rapierSignInWorks = id => RAPIER_SIGN_IN_ON[id] === true || id === 'dropbox' && _rapierDropboxShown();
function _rapierSignInFade(button, id) {
	if (!button || _rapierSignInWorks(id)) return;
	button.setAttribute('aria-disabled', 'true'); button.style.opacity = '.72';
}
globalThis._rapierSignInFade = _rapierSignInFade;
globalThis._rapierSignInOff = id => ['chatgpt', 'dropbox', 'google'].includes(id) && !RAPIER_SIGN_IN_ON[id];
globalThis._rapierSignInRow = button => !['chatgpt', 'dropbox', 'google'].some(id => button.classList.contains('rapier-' + id) && _rapierSignInOff(id));
globalThis._rapierSaySignInSoon = id => showToast('sign in with ' + id + ' will be available soon.', 'info');
globalThis._rapierSignInSoon = id => {
	if (!['chatgpt', 'dropbox', 'google'].includes(id) || _rapierSignInWorks(id)) return false;
	_rapierSaySignInSoon(id);
	return true;
};
function _rapierSyncBoxFade(box, faded) {
	box.style.opacity = faded ? '.72' : '';
	if (faded) box.setAttribute?.('aria-disabled', 'true'); else box.removeAttribute?.('aria-disabled');
}
function _rapierSyncOffHere() { return globalThis.RapierPlatform?.environment?.android === true; }
function _rapierSyncGrey(button) {
	if (!button || !_rapierSyncOffHere()) return;
	button.disabled = true; button.setAttribute('aria-disabled', 'true'); button.style.opacity = '.72';
	button.setAttribute('aria-label', button.textContent.trim() + ', coming soon');
}
globalThis._rapierSyncGrey = _rapierSyncGrey;
globalThis._rapierAppleSyncSoon ??= () => false;
globalThis._rapierAppleSyncWear = button => { if (button && globalThis._rapierAppleSyncSoon()) button.style.opacity = '.72'; };
globalThis._rapierSyncOffHere = _rapierSyncOffHere;
let _rapierNotesDoorsShown = false;
const _rapierNotesSyncKept = (() => {
	try {
		if (!_rapierPartAvailable('notes') || typeof navigator === 'undefined' || typeof navigator.storage?.getDirectory !== 'function') return Promise.resolve(null);
		return (async () => {
			const notes = await (await navigator.storage.getDirectory()).getDirectoryHandle('notes');
			const state = JSON.parse(await (await (await notes.getFileHandle('.rapier-sync.json')).getFile()).text());
			return state && state.v === 1 && typeof state.plain?.provider === 'string' ? state : null;
		})().catch(() => null);
	} catch (_) { return Promise.resolve(null); }
})();
let _rapierNotesSyncKeptState;
void _rapierNotesSyncKept.then(state => { _rapierNotesSyncKeptState = state; if (_rapierNotesDoorsShown) _rapierNotesShowDoors(); });
globalThis._rapierNotesSyncKeptOnWeb = () => globalThis.RapierPlatform?.environment?.id === 'web' ? _rapierNotesSyncKeptState : undefined;
const _RAPIER_CLOUDFLARE_ON = false;
globalThis._rapierCloudflareOn = () => _RAPIER_CLOUDFLARE_ON && location.origin === 'https://rapier.website' && window.top === window;
const _RAPIER_SYNC_SERVICE = Object.freeze({companion: 'Rapier Sync', folder: 'a folder', cloudflare: 'Cloudflare', workspace: 'your workspace', icloud: 'Apple',
	onedrive: 'Microsoft', drive: 'Google', s3: 'S3', github: 'GitHub', dropbox: 'Dropbox', webdav: 'WebDAV'});
function _rapierNotesShowDoors() {
	if (!_rapierPartAvailable('notes')) {
		const section = document.getElementById('settings-notes-section');
		if (section) section.hidden = true;
		return;
	}
	if (_rapierNotesDoorsShown && _rapierNotesPart && globalThis.RapierPlatform?.environment?.id === 'web') return;
	_rapierNotesDoorsShown = true;
	const android = globalThis.RapierPlatform?.environment?.android === true, reachable = _rapierNotesSyncReachable(), linux = globalThis._rapierNotesSyncOnLinux?.() === true;
	const sync = document.getElementById('notes-sync-btn'); if (sync) sync.hidden = !reachable || linux;
	const beta = document.getElementById('notes-sync-beta'); if (beta && android) beta.textContent = 'sync coming soon';
	if (beta) beta.hidden = !reachable;
	if (sync && (globalThis.RapierPlatform?.environment?.native !== true || globalThis.RapierPlatform?.environment?.network === true)) _rapierSyncBoxFade(sync, !globalThis._rapierCloudflareOn?.());
	const extra = (!android && globalThis.RapierPlatform?.environment?.native === true && globalThis.RapierPlatform?.environment?.network !== true && !linux) || !reachable;
	const apple = document.getElementById('notes-sync-apple-btn'); if (apple) { apple.hidden = extra || linux; globalThis._rapierAppleSyncWear?.(apple); }
	const microsoft = document.getElementById('notes-sync-microsoft-btn'); if (microsoft) microsoft.hidden = extra;
	const other = document.getElementById('notes-sync-other-btn'); if (other) other.hidden = extra;
	const soon = ['chatgpt', 'dropbox', 'google'].map(id => { const button = document.getElementById('notes-sync-' + id + '-btn'); if (button) { button.hidden = extra || linux || !_rapierSignInRow(button); _rapierSignInFade(button, id); } return button; });
	for (const button of [sync, apple, microsoft, other, ...soon]) _rapierSyncGrey(button);
	if (globalThis.RapierPlatform?.environment?.id !== 'web' || !reachable) return;
	if (_rapierNotesPart) { if (typeof _rapierNotesSyncBoxWear === 'function') _rapierNotesSyncBoxWear(); return; }
	const kept = typeof globalThis._rapierNotesSyncKeptOnWeb === 'function' ? globalThis._rapierNotesSyncKeptOnWeb() : null;
	if (kept === undefined || kept) for (const button of [apple, microsoft, other, ...soon]) if (button) button.hidden = true;
	if (!sync) return;
	if (kept === undefined) { sync.hidden = true; return; }
	if (!kept) return;
	const provider = kept.plain.provider, word = document.createElement('span');
	word.className = 'rapier-notes-sync__word'; word.textContent = _RAPIER_SYNC_SERVICE[provider] || 'sync';
	sync.replaceChildren(word); sync.dataset.active = 'true'; _rapierSyncBoxFade(sync, false); sync.hidden = false;
	sync.classList.toggle('rapier-cloudflare', provider === 'cloudflare'); sync.classList.toggle('rapier-notes-sync--accent', provider !== 'cloudflare');
	void RapierParts.need('notes').catch(() => {});
}
if (typeof window !== 'undefined') window.addEventListener('rapier:platform-state', () => { if (_rapierNotesDoorsShown) _rapierNotesShowDoors(); });
function _rapierNotesLeadOut() {
	if (globalThis.RAPIER_APPS_HOST !== true) return false;
	try { const overlay = _rapierUi?.refs?.settingsOverlay; if (overlay) closeDialog(overlay); } catch (_) {}
	void Promise.resolve(globalThis.RapierMcpApp?.openExternalLink('https://rapier.website/notes')).then(opened => { if (!opened) showToast("Couldn't open link", 'error'); });
	return true;
}
globalThis._rapierNotesLeadOut = _rapierNotesLeadOut;
if (globalThis.RAPIER_APPS_HOST === true) document.addEventListener('click', event => {
	const button = event.target.closest?.('[data-action="notes-open"], [data-action^="notes-sync"]');
	if (!button || button.getAttribute('aria-disabled') === 'true') return;
	event.preventDefault(); event.stopImmediatePropagation(); _rapierNotesLeadOut();
}, true);
const _rapierNotesDoor = (() => {
	if (!_rapierPartAvailable('notes') || globalThis.RapierBenchSession?.active === true) return;
	let born = false;
	try { born = RAPIER_NOTES_URL_AT_BIRTH.startsWith('#n/') || RAPIER_NOTES_DOOR_AT_BIRTH || (!RAPIER_LIVE_AT_BIRTH && _rapierBareLaunch() && RapierPreferences.read('lastMode') === 'notes'); } catch (_) {}
	if (born) {
		_rapierNotesStartClass(true);
		_rapierPartWait('notes').catch(error => {
			_rapierNotesStartClass(false);
			document.querySelector('[data-rapier-early-part="notes"]')?.remove();
			void _rapierPartRetry('notes', error);
		});
	}
	for (const name of ['rapierNotesStart', 'rapierNotesWidgetOpen', 'rapierNotesNativeText', 'rapierNotesReceiveShares', 'rapierNotesReceiveReminderActions']) {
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
			other = evt.target.closest?.('[data-action="notes-sync-other"]'),
			named = evt.target.closest?.('[data-action="notes-sync-chatgpt"], [data-action="notes-sync-dropbox"], [data-action="notes-sync-google"]')?.dataset.action.slice(11);
		if (!open && !sync && !apple && !microsoft && !other && !named) return;
		if (!open && _rapierSyncOffHere()) return;
		if (_rapierSignInSoon(named)) return;
		if ((apple || microsoft || named || (other && typeof window?.showDirectoryPicker !== 'function' && typeof window?.RapierPlatform?.host?.originalFolder?.choose !== 'function')) && navigator.onLine === false) { showToast('You\u2019re offline.', 'info'); return; }
		const options = other ? {others: true} : apple ? {provider: 'icloud'} : microsoft ? {provider: 'onedrive'} : named ? {provider: named} : {};
		void _rapierPartReady('notes').then(done => {
			if (!done) return;
			if (open) { try { const overlay = _rapierUi?.refs?.settingsOverlay; if (overlay) closeDialog(overlay); } catch (_) {} void _rapierNotesPart.open(); return; }
			void _rapierNotesPart.syncPress(options);
		});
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
		for (const act of ['pointerdown', 'keydown', 'beforeinput']) addEventListener(act, () => { made._rapierWentOn = true; }, {capture: true, once: true});
	}
	if (!on) frame?.remove();
	document.body.classList.toggle('rapier-notes-beside', on);
	document.getElementById('notes-beside-btn')?.setAttribute('aria-pressed', String(on));
}
function _rapierNotesBesideHost() { try { return window.frameElement?.id === 'rapier-notes-beside' ? parent.RapierNotesBeside : null; } catch (_) { return null; } }
globalThis.RapierNotesBeside = Object.freeze({
	leave: () => typeof _rapierNotesEditor === 'function' ? _rapierNotesEditor() : _rapierNotesBesideHost()?.close(window),
	wentOn: () => !!document.getElementById('rapier-notes-beside')?._rapierWentOn,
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
		author: () => {
			if (rapier.identity.authority && globalThis.RapierMcpApp?.documentId === String(rapier.identity.authority)) return {kind: 'human', id: 'local'};
			return null;
		},
		typed: () => false,
		canonicalRows: rows => rows,
		prepareRecord: () => null,
		observe() {},
		changing(authority) {
			if (!bootDone) return;
			try {
				const current = history.state;
				if (current?.rapierLiveResume && !current.rapierLiveResume.link && current.rapierLiveResume.documentId !== authority) {
					const next = {...current}; delete next.rapierLiveResume; history.replaceState(next, '');
				}
			} catch (_) {}
		},
		restored() {},
		returning: () => birthResume || /^#live=/.test(RAPIER_NOTES_URL_AT_BIRTH),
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
	window.addEventListener('hashchange', event => {
		if (_rapierLive !== stub || !_rapierPartAvailable('notes')) return;
		if (globalThis.RAPIER_APPS_HOST === true) return;
		const next = new URLSearchParams(new URL(event.newURL).hash.slice(1));
		if (next.has('live') && next.has('key')) void ready().then(ok => { if (ok && _rapierLive !== stub) _rapierLive.openLink(event.newURL); });
	});
	return stub;
})();
function _rapierInstallLive(impl) {
	const prior = _rapierLive;
	_rapierLive = impl;
	prior?.__transfer?.(impl);
	return impl;
}
