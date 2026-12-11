const _rapierNotesSyncUi = (() => {
	let session = null, initializing = null, opening = null, overlay = null, body = null, visible = false, view = 0;
	let automatic = false, timer = null, historyTimer = null, syncing = false, waking = null, pendingChange = 0;
	let epoch = 0, suspended = false;
	const active = ticket => { if (ticket !== epoch) throw new DOMException('The sync request was canceled.', 'AbortError'); };
	let message = '', conflicts = null, acting = 0, stoppingPlain = false;
	let heldFiles = [], heldChoices = null;
	let others = false, providerId = null, verificationDoor = false, cloudflareAccounts = null, chosenAccountId = '', cloudflareDevices = null;
	let cloudflareStorage = null, r2StepOpen = false, r2StepDismissed = false, r2LimitConfirm = false;
	let keyId = null, keySession = null, keyState = null, keyDraft = {};
	let folderMode = false, folderSession = null, folderState = null;
	let workspace = false, workspaceSession = null;
	let plainKept = null, plainPlace = 'Rapier Notes';
	let doorGrant = {granted: false, code: null, ownerBound: false, paired: false};
	const api = () => globalThis.RapierNotesSyncSession;
	const platformId = () => globalThis.RapierPlatform?.environment.id;
	const webSyncPro = () => api()?.WEB_SYNC_PRO === true && platformId() === 'web';
	const appSyncPro = () => platformId() === 'android' && globalThis.RapierPlatform?.pro?.supported === true && typeof _rapierFeatureAllowed === 'function';
	const freeProvider = provider => provider === 'folder' ? 'companion' : provider;
	const proLocked = provider => !!provider && (appSyncPro() ? !_rapierFeatureAllowed('sync')
		: webSyncPro() && !globalThis.RapierProducts.WEB_FREE_SYNC.includes(freeProvider(provider)) &&
			!(globalThis.RapierPlatform.pro.supported === true && _rapierFeatureAllowed('sync')));
	function admitProvider(provider, trigger) {
		if (!proLocked(provider)) return true;
		trigger?.focus({preventScroll: true});
		_rapierRequireFeature('sync', {source: 'notes-sync'});
		return false;
	}
	const environment = () => ({url: location.href, native: ['android', 'windows'].includes(platformId()), framed: window.top !== window,
		verification: verificationDoor || location.hash === '#sync-verify'});
	const oauthGate = () => api()?.syncAvailability(environment()) || {ready: false, reason: 'Sync didn’t load. Use Backup for now.'};
	const providerGate = () => providerId === 'cloudflare' ? oauthGate() : api()?.providerGate(providerId, environment(), windowsAccess) || {ready: false, reason: oauthGate().reason};
	const signsIn = id => id === 'cloudflare' || !!api()?.providerUsesSignIn(id);
	const soonProvider = id => typeof id === 'string' && id !== 'cloudflare' && !!api()?.PROVIDERS && Object.hasOwn(api().PROVIDERS, id) && !!api().providerGate(id, environment(), windowsAccess)?.soon;
	const keyProvider = id => (api()?.KEY_PLAIN_PROVIDERS || []).includes(id);
	const labelOf = id => id === 'cloudflare' ? 'Cloudflare' : id === 'folder' ? 'a folder' : api()?.PROVIDERS?.[id]?.label || api()?.KEY_PLAIN_LABELS?.[id] || String(id);
	const sessionProvider = opened => opened?.status().provider || 'cloudflare';
	const providerPendingKey = () => 'rapier:provider:pending' + RapierStorage.scope;
	const COMPANION_ABSENT = Object.freeze({
		absent: 'Rapier Sync is coming soon. Use Backup for now.',
		impostor: 'This Rapier Sync isn’t ours. Not opened.',
		unsigned: 'Can’t verify this Rapier Sync. Not opened.'});
	const COMPANION_ABSENT_LISTED = Object.freeze({
		absent: 'Get Rapier Sync on Google Play. Until then, use Backup.',
		impostor: COMPANION_ABSENT.impostor + ' Remove it and install ours from Google Play.',
		unsigned: COMPANION_ABSENT.unsigned});
	const PRO_REQUIRED = 'Rapier Pro is required to sync your notes.';
	const proRefusal = error => error?.code === 'pro_required' || /\(PRO_REQUIRED\)$/.test(String(error?.message || ''));
	let companion = null, plainCompanion = null, companionPlaces = null, windowsAccess = null;
	const companionSeam = () => { try { const host = globalThis.RapierPlatform?.host; return typeof host?.syncTransport === 'function' ? host : null; } catch (_) { return null; } };
	async function askWindows() {
		if (platformId() !== 'windows' || windowsAccess) return windowsAccess;
		const host = companionSeam(); if (!host) return null;
		const bootstrap = await host.syncTransport('sync.bootstrap', {});
		return windowsAccess = {bootstrap, call: (operation, args) => host.syncTransport(operation, args)};
	}
	const personalShelf = () => typeof _rapierPersonal !== 'undefined' && _rapierPersonal ? _rapierPersonal : null;
	const plainThroughCompanion = () => plainCompanion ||= api().createPlainCompanionSession({folder: _rapierNotesStore.folder, personal: personalShelf(), call: (operation, args) => companionSeam().syncTransport(operation, args)});
	const companionGate = () => companion?.state === 'ready' && companionSeam() ? {ready: true, reason: ''}
		: {ready: false, reason: (companion?.listing ? COMPANION_ABSENT_LISTED : COMPANION_ABSENT)[companion?.state] || (companion?.listing ? COMPANION_ABSENT_LISTED : COMPANION_ABSENT).absent};
	async function askCompanion() {
		if (proLocked('companion')) { message = PRO_REQUIRED; companion = {state: 'pro_required', listing: false}; companionPlaces = null; return; }
		let answer = null, lockedByPro = false;
		try { answer = await companionSeam()?.syncTransport('status', {}); }
		catch (error) { if (proRefusal(error)) { message = PRO_REQUIRED; lockedByPro = true; } }
		if (lockedByPro) { companion = {state: 'pro_required', listing: false}; companionPlaces = null; return; }
		const read = !!answer && typeof answer === 'object' && (answer.state === 'ready' || Object.hasOwn(COMPANION_ABSENT, answer.state)) &&
			typeof answer.listing === 'boolean' ? answer : null;
		companion = read ? {state: read.state, listing: read.listing} : {state: 'absent', listing: false};
		companionPlaces = null;
		if (companion.state === 'ready') {
			try { await _rapierNotesReady(); companionPlaces = await plainThroughCompanion().places(); }
			catch (error) { if (proRefusal(error)) { message = PRO_REQUIRED; companion = {state: 'pro_required', listing: false}; } }
		}
	}
	function openCompanion() { if (typeof _rapierUiSyncOpen === 'function') _rapierUiSyncOpen(null); }
	const mode = () => platformId() === 'android' ? 'companion' : folderMode ? 'folder' : keyId ? 'key' : workspace ? 'workspace' : providerId ? 'provider' : 'start';
	const status = () => session?.status() || {authorized: false, busy: false, gate: providerId ? providerGate() : oauthGate()};
	function node(tag, className, text) {
		const el = document.createElement(tag);
		if (className) el.className = className;
		if (text != null) el.textContent = text;
		return el;
	}
	function paragraph(text) { if (text && text === message) return; body.append(node('p', 'export-choice__description', text)); }
	function input(label, {secret = false, value: initial = ''} = {}) {
		const row = node('label', 'export-choice');
		row.append(node('span', 'export-choice__label', label));
		const field = node('input', 'navigator-outline-filter');
		field.type = secret ? 'password' : 'text'; field.value = initial;
		field.autocomplete = 'off'; field.spellcheck = false;
		field.setAttribute('autocapitalize', 'none'); row.append(field); body.append(row);
		return field;
	}
	function onoffSwitch(label, on, disabled, change) {
		const group = node('div', 'theme-switcher theme-switcher--joined theme-switcher--onoff'), button = node('button', 'theme-switcher__btn onoff-btn');
		group.dataset.switchLabel = label; group.setAttribute('role', 'group'); group.setAttribute('aria-label', label);
		group.style.width = '100%'; group.style.marginBottom = 'var(--space-2)'; button.style.flex = '1'; button.style.width = 'auto';
		button.type = 'button'; button.setAttribute('role', 'switch'); button.setAttribute('aria-checked', String(!!on)); button.toggleAttribute('data-active', !!on);
		button.textContent = label + ': ' + (on ? 'On' : 'Off'); button.disabled = !!disabled;
		button.addEventListener('click', () => change(!on));
		group.append(button); body.append(group);
		return button;
	}
	function joinedChoice(label, options, initial = '', changed = () => {}) {
		const row = node('div', 'export-choice'), group = node('div', 'theme-switcher theme-switcher--joined theme-switcher--onoff rapier-notes-switch');
		group.style.flexWrap = 'wrap';
		row.append(node('span', 'export-choice__label', label));
		group.setAttribute('role', 'radiogroup'); group.setAttribute('aria-label', label);
		let chosen = options.some(option => option.value === initial) ? initial : options[0]?.value || '';
		const choose = value => { if (value === chosen) return; chosen = value; light(); changed(chosen); };
		const buttons = options.map(option => {
			const button = node('button', 'theme-switcher__btn onoff-btn', option.name);
			Object.assign(button.style, {flex: '1 1 0', minWidth: 'max-content', paddingInline: 'var(--space-3)', whiteSpace: 'nowrap'});
			button.type = 'button'; button.dataset.value = option.value; button.setAttribute('role', 'radio');
			button.addEventListener('click', () => choose(option.value)); group.append(button); return button;
		});
		const light = () => { for (const button of buttons) { const on = button.dataset.value === chosen; button.toggleAttribute('data-active', on); button.setAttribute('aria-checked', String(on)); button.tabIndex = on ? 0 : -1; } };
		group.addEventListener('keydown', event => {
			const step = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0;
			if (!step) return;
			event.preventDefault(); const next = buttons[(buttons.findIndex(button => button.dataset.value === chosen) + step + buttons.length) % buttons.length];
			choose(next.dataset.value); next.focus();
		});
		light(); row.append(group); body.append(row);
		return {get value() { return chosen; }, group};
	}
	const accountChoice = (accounts, initial, changed) => joinedChoice('cloudflare account', accounts.map(account => ({value: account.id, name: account.name})), initial, changed);
	function loading() { const p = node('p', 'export-choice__description', 'Opening sync settings.'); p.setAttribute('role', 'status'); body.append(p); }
	const WAITS = {'sync now': 'Syncing notes', 'Sync': 'Connecting', 'sign out and revoke': 'Signing out', 'keep this version': 'Saving',
		'review conflicts': 'Reading notes', 'turn on r2': 'Turning on R2', 'turn limit off': 'Turning the limit off', 'keep this device’s copy': 'Saving', 'keep the other copy': 'Saving', 'devices': 'Loading devices'};
	const bytesWords = n => typeof _rapierNotesBytesWords === 'function' ? _rapierNotesBytesWords(n)
		: n >= 1048576 ? (n / 1000000).toLocaleString('en', {maximumSignificantDigits: 4}) + ' MB' : (n / 1000).toLocaleString('en', {maximumSignificantDigits: 4}) + ' kB';
	let progress = null, activePopup = null, waitingWords = '', waitingRefresh = 0;
	const reportUploadProgress = info => {
		if (!activePopup || typeof activePopup.set !== 'function') return;
		const words = api()?.uploadProgressWords ? api().uploadProgressWords(info, bytesWords) : 'Syncing notes';
		activePopup.set(typeof info?.fraction === 'number' ? info.fraction : 0, words);
	};
	function refreshWaitingWords() {
		const token = ++waitingRefresh;
		(async () => {
			if (!visible || !plainKept || _rapierNotesIsLocked()) { if (waitingWords) { waitingWords = ''; if (visible) paint(); } return; }
			const p = plainKept.provider;
			const counts = p === 'companion' ? await plainThroughCompanion().pending?.()
				: p === 'folder' ? await folderSession?.pending?.()
				: keyProvider(p) ? await keySession?.pending?.()
				: p === 'workspace' ? await workspaceSession?.plainPending?.()
				: await session?.plainPending?.();
			if (token !== waitingRefresh) return;
			const next = counts && api()?.pendingSyncWords ? api().pendingSyncWords(counts, bytesWords) : '';
			if (next !== waitingWords) {
				waitingWords = next;
				if (visible && !acting) {
					const btn = body?.querySelector?.('[data-sync-key="sync"]');
					if (btn) {
						let desc = btn.querySelector?.('.export-choice__description');
						if (next) {
							if (!desc) { desc = node('span', 'export-choice__description', next); btn.append(desc); }
							else desc.textContent = next;
						} else if (desc) {
							if (typeof desc.remove === 'function') desc.remove();
							else desc.textContent = '';
						}
					} else if (!body?.querySelector?.('input[type="password"]')) paint();
				}
			}
		})().catch(() => {});
	}
	function choice(label, description, action, {enabled = !status().busy && !acting, cloudflare = false, key = null, provider = null, muted = false} = {}) {
		const button = node('button', 'export-choice' + (cloudflare ? ' rapier-cloudflare' : '')); button.type = 'button'; button.disabled = !enabled;
		if (key) button.dataset.syncKey = key;
		if (muted) button.setAttribute('aria-disabled', 'true');
		if (muted || (!appSyncPro() && proLocked(provider))) button.style.opacity = '.45';
		button.append(node('span', 'export-choice__label', label)); if (description) button.append(node('span', 'export-choice__description', description));
		button.addEventListener('click', () => {
			if (!admitProvider(provider, button)) return;
			if (key === 'sync' || key === 'plain-connect' || key?.startsWith('plain-place:')) { suspended = false; newerFolderBlocked = false; }
			button.disabled = true; void perform(action, true, WAITS[label]);
		}); body.append(button);
	}
	const wearBox = () => { if (typeof _rapierNotesSyncBoxWear === 'function') _rapierNotesSyncBoxWear(); };
	const PLAIN = new Map([
		[['network', 'fetch', 'timeout', 'offline', 'dns'], 'sync is waiting for a connection. your notes are safe here.'],
		[['connection'], 'the sync folder does not match. stop syncing plain files to reconnect, or check your account.'],
		[['tls'], "this server's certificate is not trusted. your notes are safe here."],
		[['auth'], 'sign in again to keep syncing. your notes are safe here.'],
		[['permission'], 'rapier cannot change this folder. your notes are safe here.'],
		[['quota'], 'your storage is full. your notes are safe here.'],
		[['too_large'], 'this file is too large for your storage. your notes are safe here.'],
		[['clock'], 'check your device date and time. your notes are safe here.'],
		[['missing_root'], 'the sync folder is missing. choose a folder again. your notes are safe here.'],
		[['daily_limit'], 'cloudflare hit its free daily limit. your notes are safe here and sync resumes after midnight utc.'],
		[['collection'], 'choose a folder, not a file.'],
		[['network_scope'], 'choose lan storage for a server on your own network.'],
		[['etag'], 'your storage did not give rapier a strong etag for each file. choose another storage. your notes are safe here.'],
		[['conditional', 'conditional_unverified'], 'this storage does not refuse an outdated change or removal. choose another storage. your notes are safe here.'],
		[['unconfirmed', 'upload_unconfirmed', 'download_unconfirmed', 'http', 'batch', 'batch_limit', 'batch_ambiguous'], 'your storage did not confirm the last change. your notes are safe here.'],
		[['busy', 'rate', 'rate_limited', 'server'], 'your storage is busy and will try again. your notes are safe here.'],
		[['setup_limit'], 'too many tries. wait a minute and try again. your notes are safe here.'],
		[['case'], 'two notes differ only in capital letters. rename one.'],
		[['cancelled'], 'sync stopped. your notes are safe here.'],
		[['capability'], 'update rapier sync to sync plain files.'],
		[['r2_not_enabled'], 'Enable R2 in your Cloudflare dashboard first.'],
		[['newer'], 'update rapier to sync this folder.'],
		[['readback', 'transfer'], 'the file changed during transfer. sync again. your notes are safe here.'],
		[['state', 'pkce'], 'sign-in expired before it finished. try signing in again.'],
		[['unavailable', 'page_absent'], 'this storage service is coming soon. your notes are safe here.'],
		[['custody'], 'this browser cannot keep sign-in keys safely. use a folder or another browser.'],
		[['revoke'], 'finish removing the previous sign-in before signing in again.'],
	].flatMap(([codes, words]) => codes.map(code => [code, words])));
	const HELD_REASONS = new Set(['auth', 'permission', 'quota', 'too_large', 'clock', 'rate', 'server', 'unconfirmed', 'missing_root', 'newer']);
	let newerFolderBlocked = false;
	const isWholeFolderNewer = run => Array.isArray(run?.attention) && run.attention.some(row => row?.reason === 'newer' && !row.name);
	const cleanWords = text => String(text || '').replace(/;/g, '.');
	const DISTRUSTED = new Set(['authority', 'response', 'listing', 'cursor', 'operation', 'provider', 'dependency', 'storage', 'protocol', 'digest']);
	const said = (error, otherwise) => DISTRUSTED.has(error?.code) ? (/\s/.test(String(error?.message || '').trim()) ? cleanWords(error.message).trim().replace(/\.?$/, '.') : 'your storage sent an answer rapier could not read.') + ' your notes are safe here.'
		: proRefusal(error) ? PRO_REQUIRED
		: error?.setupLimit === true ? PLAIN.get('setup_limit')
		: error?.code === 'connection' ? (String(error?.message || '').includes(' ') ? cleanWords(error.message).toLowerCase() : 'sync is waiting for a connection. your notes are safe here.')
		: PLAIN.get(error?.code) || cleanWords(error?.message || otherwise);
	const passEnded = async () => { for (let at = Date.now(); Date.now() - at < 60000 && (session?.status?.().busy || syncing); ) await new Promise(done => setTimeout(done, 400)); };
	async function perform(action, clear = true, words = '', again = true) {
		if (clear) message = ''; acting++;
		const popup = words && overlay ? (progress ||= _rapierProgressOver(overlay)).open({label: words, after: 500}) : null;
		activePopup = popup;
		let ticket = epoch;
		try { const result = action(); ticket = epoch; paint(); await result; }
		catch (error) {
			if (error?.code === 'busy' && error?.notesSyncStarted !== true) { if (again && visible && ticket === epoch) { acting--; try { await passEnded(); } finally { acting++; } if (visible && ticket === epoch) { acting--; popup?.end(); if (activePopup === popup) activePopup = null; return perform(action, clear, words, false).finally(() => { acting++; }); } } return; }
			if (error?.code === 'newer') { newerFolderBlocked = true; clearTimeout(timer); timer = null; dueAt = 0; } if (visible && ticket === epoch) message = said(error, 'that did not finish. your notes are unchanged.'); }
		finally { if (activePopup === popup) activePopup = null; popup?.end(); acting--; refreshWaitingWords(); paint(); renderSettings(); wearBox(); }
	}
	function stopChoice(description, forget) {
		choice('stop syncing plain files', description, async () => {
			stoppingPlain = true;
			try { halt(); await forget(); }
			finally { stoppingPlain = false; }
		}, {key: 'plain-forget', enabled: !stoppingPlain});
	}
	async function readSaved() {
		const ticket = epoch;
		await _rapierNotesReady(); await _rapierNotesStore.kind();
		const kept = (await api().readSyncState(_rapierNotesStore.folder)).plain;
		active(ticket);
		plainKept = kept ? {provider: kept.provider, place: kept.place, ...(kept.device ? {device: kept.device} : {})} : null;
		if (visible) refreshWaitingWords();
		if (plainKept?.provider === 'folder' && folderReachable()) { folderMode = true; providerId = null; keyId = null; workspace = false; return plainKept; }
		if (plainKept?.provider === 'workspace' && workspaceReady()) { workspace = true; return plainKept; }
		if (plainKept && soonProvider(plainKept.provider)) { others = true; if (providerId === plainKept.provider) { providerId = null; session = null; } }
		else if (plainKept && plainKept.provider !== 'companion' && signsIn(plainKept.provider) && providerId !== plainKept.provider) {
			providerId = plainKept.provider; others = plainKept.provider !== 'cloudflare'; session = null;
		}
		return plainKept;
	}
	const doorOrigin = () => (typeof globalThis.RAPIER_DOOR_ORIGIN === 'string' && globalThis.RAPIER_DOOR_ORIGIN) || 'https://mcp.rapier.website';
	const doorStorage = () => api().createDeviceStorage({scope: RapierStorage.scope + '/door-grant'});
	async function refreshDoorGrant(own, refresh = false) {
		if (typeof own?.doorStatus !== 'function') { doorGrant = {granted: false, code: null, ownerBound: false, paired: false}; return doorGrant; }
		try { doorGrant = await own.doorStatus({doorOrigin: doorOrigin(), refresh}); } catch { doorGrant = {granted: false, code: null, ownerBound: false, paired: false}; }
		return doorGrant;
	}
	function paintDoorStateLine(text, state) {
		const p = node('p', 'export-choice__description', text);
		p.dataset.syncDoorState = state;
		body.append(p);
	}
	function paintDoorGrant(provider, getOwner, ready = true, blockedLine = '') {
		if (!['cloudflare', 'workspace', 'github', 's3', 'webdav'].includes(provider)) return;
		if (!ready) {
			const sw = onoffSwitch('agent access', false, true, () => {});
			sw.dataset.syncKey = 'door-grant';
			paintDoorStateLine(blockedLine || 'sync once before turning on agent access.', 'locked');
			return;
		}
		const on = doorGrant?.granted === true;
		const sw = onoffSwitch('agent access', on, status().busy || acting, checked => {
			void perform(async () => {
				const own = getOwner();
				if (!own) return;
				doorGrant = checked ? await own.grantDoor({doorOrigin: doorOrigin()}) : await own.revokeDoor({doorOrigin: doorOrigin()});
			});
		});
		sw.dataset.syncKey = 'door-grant';
		const line = on
			? (doorGrant.code && !doorGrant.paired && !doorGrant.ownerBound ? 'agent access is on. pair code ' + doorGrant.code + '.' : 'agent access is on for this library.')
			: 'lets your agent read and edit this library through the door.';
		paintDoorStateLine(line, on ? 'on' : 'off');
	}
	function providerOwner(provider) {
		const access = windowsAccess ? {windows: windowsAccess} : {fetch: window.fetch.bind(window),
			...(provider === 'cloudflare' ? {storageFetch: plainFetch} : {}), pendingStorage: sessionStorage,
			doorStorage: doorStorage(),
			device: api().createRememberedDevice({storage: api().createDeviceStorage({scope: RapierStorage.scope})})};
		return api().createProviderSession({folder: _rapierNotesStore.folder, personal: personalShelf(), ...access,
			pendingKey: providerPendingKey(), environment: {...environment(), ...(typeof navigator !== 'undefined' && typeof navigator.userAgent === 'string' && navigator.userAgent ? {userAgent: navigator.userAgent} : {})}, provider,
			onChange: () => { paint(); renderSettings(); wearBox(); }});
	}
	async function owner(screen = null) {
		const provider = providerId, ticket = epoch, current = () => ticket === epoch && providerId === provider && (screen === null || visible && screen === view);
		if (!current() || proLocked(provider)) return null;
		if (session) return sessionProvider(session) === provider ? session : null;
		if (initializing) {
			const opened = await initializing;
			if (!current()) return null;
			return opened && opened === session && sessionProvider(opened) === provider ? opened : owner(screen);
		}
		initializing = (async () => {
			await _rapierNotesReady(); await _rapierNotesStore.kind();
			if (!current()) return null;
			await askWindows();
			if (!current()) return null;
			const gate = providerGate(); if (!gate.ready) throw new Error(gate.reason);
			const opened = opening = session || providerOwner(provider);
			try { await opened.inspect(); }
			catch (error) { if (current()) throw error; }
			finally { if (opening === opened) opening = null; }
			if (!current()) { await opened.lock(); return null; }
			session = opened;
			if (!syncBlocked()) { automatic = true; schedule(1600); }
			return opened;
		})().finally(() => { initializing = null; });
		return initializing;
	}
	async function flush(leaving = false) {
		const stamp = await _rapierNotesFlush();
		if (leaving) {
			if (['memory', 'fault'].includes(await _rapierNotesStorageKind())) throw new Error('this page cannot hold your notes through a sign-in: use backup first.');
			if (!(_rapierNotes.current && (_rapierNotes.current === rapier.document.filename || _rapierNotes.current.slice(_rapierNotes.current.lastIndexOf('/') + 1) === rapier.document.filename)) && _rapierIsDirty()) throw new Error('save the document you are editing before you sign in.');
		}
		if (!_rapierMutationStampIsCurrent(stamp)) throw new Error('your document changed meanwhile, so nothing was replaced: try again.');
		return stamp;
	}
	function clearBody() {
		if (!body) return;
		for (const field of body.querySelectorAll('input[type="password"]')) field.value = '';
		body.replaceChildren();
	}
	function close() {
		view++;
		if (session && !status().hasConnection) {
			void session.cancelSetup().then(state => { if (state.revocationPending) showToast(state.notice, 'error'); })
				.catch(error => showToast('Couldn’t cancel sign-in.', 'error', null, error));
		}
		visible = false; conflicts = null; heldChoices = null; cloudflareAccounts = null; cloudflareDevices = null; cloudflareStorage = null; r2StepOpen = false; r2StepDismissed = false; r2LimitConfirm = false; replacingKey = false; joinLink = ''; message = '';
		if (providerId && plainKept?.provider !== providerId) { providerId = null; session = null; }
		others = false; keyDraft = {};
		if (!keyState?.connection) keyId = null;
		if (!folderState?.connection) folderMode = false;
		progress?.release(); clearBody(); if (overlay) closeDialog(overlay); wearBox();
	}
	function paint() {
		if (!visible || !body) return;
		const hadFocus = !document.activeElement || document.activeElement === document.body || overlay?.contains?.(document.activeElement);
		clearBody(); title();
		if (message) { const p = node('p', 'export-choice__description', message); p.setAttribute('role', 'alert'); body.append(p); }
		if (mode() === 'companion') paintCompanion();
		else if (mode() === 'folder') paintFolder();
		else if (mode() === 'key') paintKeyPlain();
		else if (mode() === 'workspace') paintWorkspace();
		else if (mode() === 'provider') paintProvider();
		else if (others) paintOtherList();
		else paintStart();
		if (hadFocus && overlay && (overlay.open || overlay.classList?.contains?.('open')) && !overlay.contains?.(document.activeElement)) {
			const next = body.querySelector?.('button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])') || overlay.querySelector?.('.notes-sync-close');
			next?.focus?.({preventScroll: true});
		}
	}
	function title() {
		const heading = overlay?.querySelector('.settings-section__title');
		if (heading) heading.textContent = mode() === 'start' && !others || mode() === 'provider' && providerId === 'cloudflare' ? 'cloudflare' : 'sync';
	}
	const comingSoon = gate => { showToast(gate.reason, 'info'); };
	function paintStart() {
		const gate = oauthGate();
		choice('sign in with cloudflare', gate.ready ? 'plain files in your own cloudflare account' : 'available soon',
			gate.ready ? () => pickProvider('cloudflare') : () => comingSoon(gate),
			{enabled: !acting, cloudflare: true, key: 'cloudflare'});
		paragraph('your notes stay on this device.');
	}
	function paintBack() {
		const fromCloudflare = providerId === 'cloudflare';
		choice('back', '', () => { providerId = null; session = null; keyId = null; cloudflareAccounts = null; cloudflareDevices = null; cloudflareStorage = null; r2StepOpen = false; r2StepDismissed = false; r2LimitConfirm = false; others = !fromCloudflare; }, {enabled: !acting, key: 'back'});
	}
	function paintOtherList() {
		if (plainKept && (proLocked(plainKept.provider) || soonProvider(plainKept.provider))) {
			notPrivate(plainKept.place, labelOf(plainKept.provider));
			stopChoice('your notes and the files stay', async () => {
				const id = plainKept.provider;
				if (id === 'folder') { await folderOwner().forget(); folderState = await folderSession.status(); folderMode = false; }
				else if (keyProvider(id)) { await keyOwner().forget(); keyState = await keySession.status(); keyId = null; }
				else if (id === 'workspace') { const own = workspaceOwner(); await own.plainForget(); await own.signOut(); workspace = false; }
				else { await (session && sessionProvider(session) === id ? session : providerOwner(id)).plainForget(); providerId = null; session = null; }
				plainKept = null; conflicts = null; cloudflareDevices = null; cloudflareStorage = null; r2StepOpen = false; r2StepDismissed = false; r2LimitConfirm = false; others = false; await _rapierNotesFolderChanged();
			});
		}
		const web = webSyncPro();
		for (const id of platformId() === 'web' ? Object.keys(api().PROVIDERS) : api().OTHER_PROVIDERS) {
			const gate = api().providerGate(id, environment(), windowsAccess);
			if (web && !gate.ready && !gate.soon) continue;
			if (gate.soon) { choice(labelOf(id), 'coming soon', () => comingSoon(gate), {enabled: !acting && !status().busy, key: 'provider:' + id, muted: true}); continue; }
			choice(labelOf(id), '', () => pickProvider(id), {enabled: !acting && !status().busy, key: 'provider:' + id, provider: id});
		}
		if (FOLDER_CHOICE_SHOWN && folderReachable()) choice('a folder', webSyncPro() ? '' : 'plain files in a folder you choose', async () => { await readFolderPlain(); folderMode = true; }, {enabled: !acting && !status().busy, key: 'plain-folder', provider: 'folder'});
		for (const id of (api().KEY_PLAIN_PROVIDERS || []).filter(keyReachable)) choice(api().KEY_PLAIN_LABELS[id].toLowerCase(), '', async () => { await readKeyPlain(); keyId = id; keyDraft = {}; }, {enabled: !acting && !status().busy, key: 'plain-key:' + id, provider: id});
		if (workspaceReady()) choice('cloudflare workspace', webSyncPro() ? '' : 'plain files in your own workspace', () => { workspace = true; }, {enabled: !acting, key: 'workspace', provider: 'workspace'});
	}
	const namedConflicts = run => (run?.attention || []).filter(row => row?.reason === 'conflict' && typeof row.name === 'string' && row.name);
	const plainWords = run => {
		heldFrom(run);
		if (Array.isArray(run?.attention) && run.attention.length) {
			const newerRows = run.attention.filter(row => row?.reason === 'newer');
			if (newerRows.length && newerRows.length === run.attention.length) {
				if (newerRows.some(row => !row.name)) return PLAIN.get('newer');
				if (newerRows.every(row => row.name === '.rapier-cards.json' || row.name === '.rapier-settings.json')) {
					return 'notes synced. update rapier to sync newer card settings.';
				}
				return 'other notes synced. update rapier to sync newer note features.';
			}
		}
		const rows = namedConflicts(run), both = rows.filter(row => /\.md$/i.test(row.name)).length;
		if (run?.state === 'synced') {
			if (typeof srAnnounce === 'function') srAnnounce('Notes synced');
			else document.getElementById?.('sr-live')?.replaceChildren?.(document.createTextNode('Notes synced'));
		}
		const conflictWords = (both ? both + (both === 1 ? ' note has' : ' notes have') + ' both versions to review. ' : '')
			+ (run?.state === 'synced' ? 'notes and files match.' : rows.length ? rows.length + (rows.length === 1 ? ' file waits' : ' files wait') + ' for the next sync: it changed in two places at once.' : '');
		const held = run?.state === 'attention' ? (run.attention || []).find(row => HELD_REASONS.has(row?.reason)) : null;
		const heldWords = held ? PLAIN.get(held.reason) || '' : '';
		const offline = run?.state !== 'synced' && globalThis.navigator?.onLine === false ? PLAIN.get('offline') : '';
		return [heldWords, conflictWords].filter(Boolean).join(' ') || offline || null;
	};
	let heldLine = '';
	const runWords = run => { const words = plainWords(run); if (run?.state === 'attention') heldLine = words || ''; else if (run?.state === 'synced') heldLine = ''; return words; };
	const notPrivate = (place, label) => paragraph('plain files in ' + String(place).replace(/^\//, '') + ' on ' + label + '.');
	const heldFrom = run => { if (run?.media) heldFiles = (run.media.held || []).map(row => row.name).filter(name => typeof name === 'string'); };
	async function readHeldChoices(own) {
		if (typeof own.mediaChoice !== 'function') return [];
		const paths = new Set(heldFiles);
		try {
			const text = (await api()?.readSyncState?.(_rapierNotesStore.folder))?.plain?.replica?.text;
			if (text) for (const name of Object.keys(JSON.parse(text).holds || {})) if (/^(attachments|audio)\//.test(name)) paths.add(name);
		} catch (_) {}
		if (!paths.size) return [];
		const refs = await _rapierNotesStore.fileReferences(), out = [];
		for (const path of paths) {
			const [dir, name] = path.split('/'), rows = (dir === 'audio' ? refs.recordings : refs.attachments).get(name)?.live || [];
			for (const {file} of rows) {
				const id = _rapierNotes.index?.notes[file]?.id;
				if (!id) continue;
				try { out.push({choice: await own.mediaChoice({file, id, path}), name, note: _rapierNotes.titles?.get(file) || file.replace(/\.md$/i, '')}); }
				catch (error) { if (error?.code !== 'media_stale') throw error; }
			}
		}
		return out;
	}
	async function settled(stamp, receipt) {
		if (receipt?.file && receipt.id) await _rapierNotesAdoptStored(receipt.file, receipt.id, stamp);
		await _rapierNotesFolderChanged();
		changed('saved');
	}
	function paintConflicts(own) {
		choice('review conflicts', 'open each note that changed on two devices', async () => { conflicts = await own.conflicts(); heldChoices = await readHeldChoices(own); }, {key: 'conflicts'});
		if (!conflicts) return;
		paragraph(conflicts.length ? 'each note shows both versions. open it to choose one. the note’s history keeps the other.' : heldChoices?.length ? 'both copies stay in the folder. choose the one the note shows.' : 'nothing to choose. open the note to fix it by hand.');
		for (const file of new Set(conflicts.map(row => row.file))) {
			const title = _rapierNotes.titles?.get(file) || file.replace(/\.md$/i, '');
			choice(title, 'open the note to choose', async () => { close(); await _rapierNotesOpenNote(file); }, {key: 'conflict-note:' + file});
		}
		for (const row of heldChoices || []) {
			paragraph(row.name + ' in ' + row.note);
			for (const [version, label] of [['local', 'keep this device’s copy'], ['remote', 'keep the other copy']]) {
				const who = version === 'local' ? (row.choice.localFrom || api()?.deviceLabel?.() || 'this device') : (row.choice.remoteFrom || 'another device');
				const when = api()?.conflictWhenWords?.(version === 'local' ? row.choice.localAt : row.choice.remoteAt) || '';
				const fromWords = (row.choice.localFrom || row.choice.remoteFrom) ? ((when ? who + ', ' + when : who) + ' · ') : '';
				choice(label, fromWords + bytesWords(row.choice[version].size) + '. the note shows this one.', async () => {
					const stamp = await flush(), receipt = await own.resolve({...row.choice, version});
					await settled(stamp, receipt);
					heldChoices = await readHeldChoices(own);
				});
			}
		}
	}
	function seenWords(lastSeen) {
		if (!Number.isFinite(lastSeen) || lastSeen <= 0) return 'seen earlier';
		const age = Math.max(0, Date.now() - lastSeen);
		if (age < 60000) return 'seen now';
		if (age < 3600000) return 'seen ' + Math.floor(age / 60000) + 'm ago';
		if (age < 86400000) return 'seen ' + Math.floor(age / 3600000) + 'h ago';
		return 'seen ' + Math.floor(age / 86400000) + 'd ago';
	}
	function paintDevices(own) {
		choice('devices', 'see or remove device keys', async () => { cloudflareDevices = await own.cloudflareDevices(); }, {key: 'devices', provider: 'cloudflare'});
		if (!cloudflareDevices) return;
		if (!cloudflareDevices.length) { paragraph('no devices yet.'); return; }
		for (const row of cloudflareDevices) {
			const detail = (row.current ? 'current. ' : '') + seenWords(row.lastSeen) + '. remove';
			choice(row.name || 'device', detail, async () => {
				const removingSelf = !!row.current;
				if (removingSelf) halt();
				await own.removeCloudflareDevice(row.id);
				if (removingSelf || !status().authorized) { cloudflareDevices = null; cloudflareStorage = null; r2StepOpen = false; r2StepDismissed = false; r2LimitConfirm = false; return; }
				cloudflareDevices = await own.cloudflareDevices();
			}, {key: 'device-remove:' + row.id, provider: 'cloudflare'});
		}
	}
	async function pickProvider(id) {
		const screen = view, ticket = epoch, current = () => ticket === epoch && visible && screen === view;
		if (!current()) return;
		await askWindows(); if (!current()) return;
		const gate = id === 'cloudflare' ? oauthGate() : api().providerGate(id, environment(), windowsAccess);
		if (!gate.ready) { comingSoon(gate); return; }
		if (providerId !== id) {
			const prior = session;
			if (windowsAccess) await prior?.lock();
			if (!current() || session !== prior) return;
			session = null;
		}
		providerId = id; keyId = null; folderMode = false; others = id !== 'cloudflare';
		const own = await owner(screen);
		if (!current() || !own || own !== session || providerId !== id) return;
		if (!status().authorized) await startSignIn();
	}
	const R2_NOTICE = 'Our guard keeps R2 inside its free tier as well as we can. We cannot promise you will never be charged. R2 is the one part of a Cloudflare account that can charge a card. Cloudflare spending limits cover Workers and Durable Objects only. R2 has budget alerts by email.';
	const storageWords = n => n >= 1e9 ? (n / 1e9).toLocaleString('en', {maximumSignificantDigits: 3}) + ' GB' : bytesWords(n);
	async function refreshCloudflareStorage(ticket = epoch) {
		if (providerId !== 'cloudflare' || plainKept?.provider !== 'cloudflare' || !session || typeof session.cloudflareStorage !== 'function') return;
		const st = status();
		if (!st.authorized || !st.hasConnection || st.busy) return;
		try { const next = await session.cloudflareStorage(); if (ticket === epoch) cloudflareStorage = next; } catch (_) {}
	}
	function paintCloudflareStorage() {
		const st = cloudflareStorage;
		if (st) {
			paragraph(storageWords(st.doUsedBytes) + ' of 5 GB free Cloudflare storage.');
			if (st.r2Enabled) paragraph(storageWords(st.r2UsedBytes) + ' of 10 GB free R2 storage.');
		}
		if (st?.r2Enabled) {
			if (st.r2GuardOn) {
				choice('r2 limit on', 'keeps r2 inside its free tier', async () => { r2LimitConfirm = true; }, {key: 'r2-limit', provider: 'cloudflare'});
				if (r2LimitConfirm) {
					paragraph('Without the limit R2 can pass its free tier and Cloudflare can charge your card.');
					paragraph(R2_NOTICE);
					choice('turn limit off', 'store more than the free tier and pay Cloudflare for it', async () => {
						cloudflareStorage = await session.configureCloudflareStorage({guardOn: false});
						r2LimitConfirm = false;
					}, {key: 'r2-limit-off', provider: 'cloudflare'});
					choice('keep limit on', '', async () => { r2LimitConfirm = false; }, {key: 'r2-limit-keep'});
				}
			} else {
				choice('r2 limit off', 'r2 can pass its free tier and Cloudflare can charge your card. turn the limit back on', async () => {
					cloudflareStorage = await session.configureCloudflareStorage({guardOn: true});
					r2LimitConfirm = false;
				}, {key: 'r2-limit', provider: 'cloudflare'});
			}
			return;
		}
		const near = !!st && st.doUsedBytes * 5 >= st.doLimitBytes * 4;
		if (!(r2StepOpen || near && !r2StepDismissed)) {
			choice('more storage with r2', 'add 10 GB of free storage in your cloudflare account', async () => { r2StepOpen = true; r2StepDismissed = false; }, {key: 'r2-more', provider: 'cloudflare'});
			return;
		}
		paragraph(R2_NOTICE);
		choice('turn on r2', 'signs in with cloudflare again and makes an r2 bucket in your account', async () => {
			const ticket = epoch;
			await flush(true); active(ticket);
			const url = await session.beginSignIn({r2: true});
			await flush(true);
			if (ticket === epoch && visible && typeof url === 'string' && url) location.assign(url);
		}, {cloudflare: true, key: 'r2-enable', provider: 'cloudflare'});
		choice('not now', '', async () => { r2StepOpen = false; r2StepDismissed = true; }, {key: 'r2-cancel'});
	}
	function paintProvider() {
		const id = providerId, state = status(), label = labelOf(id);
		if (!session && acting) { loading(); return; }
		if (state.notice && state.notice !== message) { const p = node('p', 'export-choice__description', cleanWords(state.notice)); p.setAttribute('role', 'status'); body.append(p); }
		if (state.revocationPending) {
			choice('remove access again', '', () => session.signOut());
			paintBack();
			return;
		}
		if (!state.authorized) {
			cloudflareDevices = null; cloudflareStorage = null; r2StepOpen = false; r2StepDismissed = false; r2LimitConfirm = false;
			if (plainKept?.provider === id) notPrivate(plainKept.place, label);
			choice(id === 'cloudflare' ? 'sign in with cloudflare' : 'sign in with ' + labelOf(id),
				plainKept?.provider === id ? 'then sync these files' : '', () => pickProvider(id),
				{cloudflare: id === 'cloudflare', key: id === 'cloudflare' ? 'cloudflare' : 'provider:' + id, provider: id});
			if (plainKept?.provider === id) stopChoice('your notes and the files stay', async () => {
				const own = session || providerOwner(id);
				await own.plainForget(); plainKept = null; conflicts = null; cloudflareDevices = null; cloudflareStorage = null; r2StepOpen = false; r2StepDismissed = false; r2LimitConfirm = false; providerId = null; session = null; others = false;
				await _rapierNotesFolderChanged();
			});
			else paintBack();
			return;
		}
		if (state.rememberAvailable) {
			onoffSwitch('remember this device', state.rememberDevice, state.busy || acting, checked => { void perform(() => session.setRememberDevice(checked)); });
		}
		if (plainKept?.provider === id && state.hasConnection) {
			notPrivate(plainKept.place, label);
			choice('sync now', waitingWords, async () => {
				const ticket = epoch, run = await runSync();
				if (id === 'cloudflare' && visible && !run?.attention?.some(row => row?.reason === 'daily_limit')) await refreshCloudflareStorage(ticket);
				automatic = true; scheduleAfterRun(run); if (visible) message = runWords(run);
			}, {key: 'sync', provider: id});
			if (id === 'cloudflare') paintCloudflareStorage();
			paintDoorGrant(id, () => session);
			if (!windowsAccess && id === 'drive' && api().pickerRegistered(api().DRIVE_PICKER)) choice('choose files other apps made', 'in google drive. they sync from then on', async () => {
				const ticket = epoch;
				const facts = await session.plainDrivePicker();
				active(ticket);
				if (!admitProvider(id)) return;
				const picked = await api().openDrivePicker({facts, registration: api().DRIVE_PICKER, origin: location.origin,
					open: (url, name, features) => window.open(url, name, features), listen: fn => { addEventListener('message', fn); return () => removeEventListener('message', fn); }});
				if (!picked) return;
				active(ticket);
				const run = await runSync(); if (visible) message = runWords(run);
			}, {key: 'plain-picker', provider: id});
			paintConflicts(session);
			if (id === 'cloudflare' && typeof session.cloudflareDevices === 'function') paintDevices(session);
			stopChoice('your notes and the files stay', async () => { await session.plainForget(); doorGrant = {granted: false, code: null, ownerBound: false, paired: false}; plainKept = null; conflicts = null; cloudflareDevices = null; cloudflareStorage = null; r2StepOpen = false; r2StepDismissed = false; r2LimitConfirm = false; await _rapierNotesFolderChanged(); });
		} else {
			paragraph(api().PLAIN_DETAIL);
			const accountField = id === 'cloudflare' && cloudflareAccounts?.length > 1 ? accountChoice(cloudflareAccounts, chosenAccountId, chosen => { chosenAccountId = chosen; }) : null;
			if (accountField) {
				chosenAccountId = accountField.value;
			}
			choice('Sync', '', async () => {
				try {
					const ticket = epoch;
					if (!admitProvider(id)) return;
					await flush(); active(ticket);
					if (!admitProvider(id)) return;
					const run = await session.plainConnect({place: 'Rapier Notes', ...(accountField ? {accountId: accountField.value} : {}), onProgress: reportUploadProgress});
					cloudflareAccounts = null;
					await readSaved(); await _rapierNotesFolderChanged();
					if (id === 'cloudflare' && visible) await refreshCloudflareStorage(ticket);
					automatic = true; scheduleIdle();
					if (visible) message = runWords(run);
				} catch (error) {
					if (error?.code === 'account_choice_required' && Array.isArray(error.accounts)) {
						cloudflareAccounts = error.accounts; chosenAccountId = error.accounts[0]?.id || '';
					}
					throw error;
				}
			}, {key: 'plain-connect', provider: id});
		}
		choice('sign out and revoke', 'stops sync and revokes this page’s access. your notes and the files stay', async () => {
			halt(); conflicts = null; cloudflareAccounts = null; cloudflareDevices = null; cloudflareStorage = null; r2StepOpen = false; r2StepDismissed = false; r2LimitConfirm = false;
			if (plainKept?.provider === id) { await session.plainForget(); doorGrant = {granted: false, code: null, ownerBound: false, paired: false}; plainKept = null; await _rapierNotesFolderChanged(); }
			let out;
			try { out = await session.signOut(); }
			finally {
				if (out?.actionRequired && out.message) message = cleanWords(out.message);
				if (!plainKept && !status().revocationPending) { providerId = null; session = null; others = id !== 'cloudflare'; }
			}
		}, {enabled: true});
		if (!plainKept) paintBack();
	}
	async function startSignIn() {
		const screen = view, provider = providerId, ticket = epoch, current = () => ticket === epoch && visible && screen === view && providerId === provider;
		if (!current()) return;
		suspended = false;
		await flush(true); if (!current()) return;
		const own = await owner(screen); if (!current() || !own) return;
		const url = await own.beginSignIn();
		await flush(true); if (current() && typeof url === 'string' && url) location.assign(url);
	}
	const relayPossible = () => location.protocol === 'https:' && !environment().native && typeof api().createPlainRelay === 'function';
	function keyReachable() {
		if (relayPossible()) return true;
		const policy = document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.content || '';
		const connect = /(?:^|;)\s*connect-src([^;]*)/.exec(policy)?.[1].trim().split(/\s+/) || [];
		return !policy || connect.includes('https:');
	}
	let relay = null;
	const plainFetch = (url, init) => {
		if (!relayPossible()) return window.fetch(url, init);
		relay ||= api().createPlainRelay({document, window, origin: location.origin});
		return relay(url, init);
	};
	async function readKeyPlain() {
		const ticket = epoch;
		await _rapierNotesReady(); await _rapierNotesStore.kind();
		active(ticket);
		const state = await keyOwner().status(); active(ticket);
		keyState = state;
		if (keyState.connection) keyId = keyState.connection.provider;
		return keyState;
	}
	function keyOwner() {
		return keySession ||= api().createPlainKeySession({folder: _rapierNotesStore.folder, personal: personalShelf(), fetch: plainFetch, doorFetch: window.fetch.bind(window), origin: location.origin,
			doorStorage: doorStorage(),
			device: api().createRememberedDevice({storage: api().createDeviceStorage({scope: RapierStorage.scope + '/plain-keys'})}),
			onLock() {
				replacingKey = false; joinLink = ''; keyDraft = {};
				if (keyState) keyState = {...keyState, keyHeld: false};
				paint(); renderSettings(); wearBox();
			}});
	}
	const KEY_FIELDS = {
		webdav: [['endpoint', 'webdav address'], ['username', 'user name'], ['password', 'app password', true]],
		s3: [['endpoint', 'endpoint'], ['bucket', 'bucket'], ['region', 'region'], ['accessKeyId', 'access key id'], ['secretAccessKey', 'secret access key', true]],
	};
	const DAV_PRESETS = [{value: 'other', name: 'other'}, {value: 'nextcloud', name: 'nextcloud'}, {value: 'owncloud', name: 'owncloud'}];
	const S3_PRESETS = [{value: 'aws', name: 'aws s3'}, {value: 'tigris', name: 'tigris'}, {value: 'r2', name: 'cloudflare r2'}, {value: 'other', name: 'other'}];
	const TIGRIS_ENDPOINT = 'https://t3.storage.dev';
	const davAddress = (server, user) => {
		let base = String(server || '').trim();
		if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(base)) base = 'https://' + base;
		return base.replace(/\/remote\.php(?:\/.*)?$/i, '').replace(/\/+$/, '') + '/remote.php/dav/files/' + encodeURIComponent(String(user || '').trim()) + '/';
	};
	const r2Address = accountId => {
		const id = String(accountId || '').trim().replace(/^https?:\/\//i, '').replace(/\.r2\.cloudflarestorage\.com(?:\/.*)?$/i, '').replace(/\/+$/, '');
		return /^[a-z0-9][a-z0-9.-]*$/i.test(id) ? 'https://' + id.toLowerCase() + '.r2.cloudflarestorage.com' : '';
	};
	const awsAddress = region => {
		const reg = String(region || '').trim().toLowerCase();
		return /^[a-z0-9-]+$/.test(reg) ? 'https://s3.' + reg + (reg.startsWith('cn-') ? '.amazonaws.com.cn' : '.amazonaws.com') : '';
	};
	const BARE_AWS_S3 = /^s3(?:\.dualstack)?(?:[.-](?!s3[.-])[a-z0-9-]+)?\.amazonaws\.com(?:\.cn)?$/;
	const parseS3Address = (raw, currentRegion = '') => {
		const text = String(raw || '').trim();
		if (!text || /\s|[?#]/.test(text)) return null;
		let url; try { url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : 'https://' + text); } catch { return null; }
		if (url.username || url.password || !['https:', 'http:'].includes(url.protocol)) return null;
		const host = url.hostname.toLowerCase();
		const parts = url.pathname.split('/').filter(Boolean).map(p => { try { return decodeURIComponent(p); } catch { return p; } });
		if (!BARE_AWS_S3.test(host)) {
			const awsVh = /^([a-z0-9][a-z0-9.-]{1,61}[a-z0-9])\.(s3(?:(?:\.dualstack)?[.-]([a-z0-9-]+))?\.amazonaws\.com(?:\.cn)?)$/.exec(host);
			if (awsVh) return {endpoint: url.protocol + '//' + awsVh[2], bucket: awsVh[1], region: awsVh[3] || 'us-east-1'};
			const tigrisVh = /^([a-z0-9][a-z0-9.-]{1,61}[a-z0-9])\.(fly\.storage\.tigris\.dev|t3\.storage\.dev)$/.exec(host);
			if (tigrisVh) return {endpoint: url.protocol + '//' + tigrisVh[2], bucket: tigrisVh[1], region: 'auto'};
		}
		if (!parts.length) return null;
		let region = '';
		if (host.endsWith('.r2.cloudflarestorage.com') || host.endsWith('.tigris.dev') || host === 't3.storage.dev') region = 'auto';
		else {
			const awsPath = /^s3(?:\.dualstack)?[.-]([a-z0-9-]+)\.amazonaws\.com(?:\.cn)?$/.exec(host);
			const s3Sub = /^s3[.-]([a-z0-9-]+)\.[a-z0-9.-]+$/.exec(host);
			const cloudSub = /^([a-z0-9-]+)\.(?:digitaloceanspaces\.com|your-objectstorage\.com)$/.exec(host);
			region = awsPath?.[1] || (BARE_AWS_S3.test(host) ? 'us-east-1' : '') || s3Sub?.[1] || cloudSub?.[1] || String(currentRegion || '').trim() || 'us-east-1';
		}
		return {endpoint: url.origin, bucket: parts[0], region};
	};
	const parseDavAddress = raw => {
		const text = String(raw || '').trim();
		if (!text || /\s|[?#]/.test(text)) return null;
		const full = /^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : 'https://' + text;
		const match = /^(https?:\/\/[^/?#]+(?:\/[^?#]*?)?)\/remote\.php\/dav\/files\/([^/?#]+)(?:\/(.*))?$/i.exec(full);
		if (!match) return null;
		let url; try { url = new URL(match[1]); } catch { return null; }
		if (url.username || url.password) return null;
		let username; try { username = decodeURIComponent(match[2]); } catch { username = match[2]; }
		if (!username) return null;
		const folder = (match[3] || '').split('/').filter(Boolean).map(part => { try { return decodeURIComponent(part); } catch { return part; } }).join('/');
		const server = match[1].replace(/\/+$/, '');
		return {preset: /owncloud/i.test(server) ? 'owncloud' : 'nextcloud', server, username, ...(folder ? {folder} : {})};
	};
	function keyFields(id) {
		const read = {}, presets = id === 'webdav' ? DAV_PRESETS : S3_PRESETS;
		const preset = presets.some(p => p.value === keyDraft.preset) ? keyDraft.preset : 'other';
		joinedChoice(id === 'webdav' ? 'webdav server' : 's3 service', presets, preset, chosen => { keyDraft.preset = chosen; paint(); });
		const s3Keys = KEY_FIELDS.s3.slice(3);
		const rows = id === 'webdav'
			? (preset !== 'other' ? [['server', 'server address'], ...KEY_FIELDS.webdav.slice(1)] : KEY_FIELDS.webdav)
			: preset === 'r2' ? [['accountId', 'account id'], ['bucket', 'bucket'], ...s3Keys]
			: preset === 'aws' ? [['bucket', 'bucket'], ['region', 'region'], ...s3Keys]
			: preset === 'tigris' ? [['bucket', 'bucket'], ...s3Keys]
			: KEY_FIELDS.s3;
		const applyAddress = name => {
			if (id === 'webdav' && preset === 'other' && name === 'endpoint') {
				const parsed = parseDavAddress(read.endpoint.value);
				if (!parsed) return;
				keyDraft.preset = parsed.preset; keyDraft.server = parsed.server; keyDraft.username = parsed.username;
				if (parsed.folder) plainPlace = parsed.folder;
				delete keyDraft.endpoint; paint(); return;
			}
			if (id === 's3' && preset === 'other' && name === 'endpoint') {
				const parsed = parseS3Address(read.endpoint.value, read.region?.value);
				if (!parsed) return;
				for (const k of ['endpoint', 'bucket', 'region']) { keyDraft[k] = parsed[k]; if (read[k]) read[k].value = parsed[k]; }
			} else if (id === 's3' && preset === 'aws' && name === 'bucket') {
				const raw = read.bucket.value.trim();
				if (!raw.includes('/') && !/\.amazonaws\.com(?:\.cn)?$/i.test(raw)) return;
				const parsed = parseS3Address(raw, read.region?.value);
				if (!parsed) return;
				keyDraft.bucket = read.bucket.value = parsed.bucket;
				if (parsed.region && read.region) keyDraft.region = read.region.value = parsed.region;
			} else if (id === 's3' && preset === 'r2' && name === 'accountId') {
				const r2 = /^https?:\/\/([a-z0-9][a-z0-9.-]*)\.r2\.cloudflarestorage\.com(?:\/([^/?#]+))?/i.exec(read.accountId.value.trim());
				if (!r2) return;
				keyDraft.accountId = read.accountId.value = r2[1].toLowerCase();
				if (r2[2] && read.bucket) { try { keyDraft.bucket = read.bucket.value = decodeURIComponent(r2[2]); } catch { keyDraft.bucket = read.bucket.value = r2[2]; } }
			}
		};
		for (const [name, label, secret] of rows) {
			const el = input(label, {secret: !!secret, value: secret ? '' : keyDraft[name] || ''});
			if (!secret) {
				let previous = el.value;
				el.addEventListener('input', event => {
					const jumped = event?.inputType === 'insertFromPaste' || Math.abs(el.value.length - previous.length) > 1;
					previous = el.value; keyDraft[name] = el.value;
					if (jumped) { applyAddress(name); previous = el.value; }
				});
				el.addEventListener('change', () => { applyAddress(name); previous = el.value; });
			}
			read[name] = el;
		}
		const typed = () => Object.fromEntries(Object.entries(read).map(([name, el]) => [name, el.value]));
		return {values: () => {
				const values = typed();
				if (id === 'webdav') {
					if (preset === 'other') {
						const parsed = !values.username && parseDavAddress(values.endpoint);
						return parsed ? {...values, endpoint: davAddress(parsed.server, parsed.username), username: parsed.username} : values;
					}
					const {server, ...rest} = values;
					return {...rest, preset, server, endpoint: davAddress(server, values.username)};
				}
				if (preset === 'r2') {
					const {accountId, ...rest} = values;
					return {...rest, preset, endpoint: r2Address(accountId), region: 'auto'};
				}
				if (preset === 'aws') {
					const raw = values.bucket.trim();
					const parsed = (raw.includes('/') || /\.amazonaws\.com(?:\.cn)?$/i.test(raw)) && parseS3Address(raw, values.region);
					const next = parsed ? {...values, bucket: parsed.bucket, region: values.region || parsed.region} : values;
					return {...next, preset, endpoint: awsAddress(next.region)};
				}
				if (preset === 'tigris') return {...values, preset, endpoint: TIGRIS_ENDPOINT, region: 'auto'};
				const parsed = !values.bucket && parseS3Address(values.endpoint, values.region);
				return parsed ? {...values, ...parsed} : values;
			},
			clear: () => { for (const el of Object.values(read)) if (el.type === 'password') el.value = ''; }};
	}
	function keyRemember() {
		if (!keyState?.rememberAvailable) return;
		onoffSwitch('remember this device', keyState.rememberDevice, acting, checked => { void perform(async () => { await keySession.setRememberDevice(checked); keyState = await keySession.status(); }); });
	}
	function keyAccess(id) {
		if (id === 'webdav') { paragraph('your webdav server must allow requests from ' + location.origin + ' and expose the etag header.'); return; }
		const rule = JSON.stringify(api().plainCorsRule(location.origin), null, 2);
		choice('copy cors rule', 'add it in the bucket’s settings so rapier can reach the files', async () => { await navigator.clipboard.writeText(rule); showToast('cors rule copied.', 'success'); }, {key: 'copy-cors'});
	}
	let replacingKey = false, joinLink = '';
	function renderQrBox(url) {
		if (typeof api()?.qrSvg !== 'function') return;
		const box = node('div', 'rapier-sync-qr');
		Object.assign(box.style, {maxWidth: '200px', margin: '8px 0', padding: '8px', background: '#fff'});
		const parsed = new DOMParser().parseFromString(api().qrSvg(url), 'image/svg+xml');
		const svg = parsed?.documentElement;
		if (svg && svg.tagName?.toLowerCase() === 'svg') {
			svg.style.display = 'block';
			svg.style.width = '100%';
			svg.style.height = 'auto';
			box.append(document.importNode(svg, true));
			body.append(box);
		}
	}
	async function openKeyReplacement() {
		const coords = await keySession?.coordinates?.();
		if (coords) {
			const {provider: _p, place: _pl, ...rest} = coords;
			keyDraft = {...rest};
		}
		replacingKey = true;
	}
	function paintKeyPlain() {
		const id = keyId, label = api().KEY_PLAIN_LABELS[id], kept = keyState?.connection;
		if (kept && kept.provider === id) {
			notPrivate(kept.place, label);
			const fields = (keyState.keyHeld || replacingKey) ? null : keyFields(id);
			if (fields) paragraph('type the key again: this page does not keep it.');
			keyRemember();
			choice('sync now', waitingWords, async () => {
				const ticket = epoch;
				const settings = fields?.values(); fields?.clear();
				await flush(); await drainLocalHandoffs(ticket);
				if (!admitProvider(id)) return;
				syncing = true; midSyncChange = '';
				let run;
				try {
					const rawRun = await keySession.syncNow({...(settings ? {settings} : {}), onProgress: reportUploadProgress});
					run = await finishRun(ticket, rawRun);
					keyState = await keySession.status(); await refreshDoorGrant(keySession); await _rapierNotesFolderChanged();
					if (run?.attention?.some(row => row?.reason === 'auth')) await openKeyReplacement();
					if (isWholeFolderNewer(run)) { newerFolderBlocked = true; clearTimeout(timer); timer = null; dueAt = 0; } else newerFolderBlocked = false;
				} catch (error) {
					if (error?.code === 'auth') await openKeyReplacement();
					throw error;
				} finally { syncing = false; wearBox(); }
				automatic = true; scheduleAfterRun(run);
				if (visible) message = runWords(run);
			}, {key: 'sync', provider: id});
			if (keyState.keyHeld || replacingKey) {
				if (!replacingKey) {
					choice('replace storage settings', 'update an expired key or password for this folder', async () => {
						await openKeyReplacement();
					}, {key: 'replace-key', provider: id});
				} else {
					paragraph('enter the new key or password for ' + kept.place + '.');
					const replaceFields = keyFields(id);
					choice('save storage settings', 'checks this folder’s sync marker before replacing the key', async () => {
						const ticket = epoch;
						const next = replaceFields.values(); replaceFields.clear();
						await flush(); await drainLocalHandoffs(ticket);
						if (!admitProvider(id)) return;
						const run = await keySession.replaceSettings({settings: next});
						replacingKey = false; keyDraft = {};
						keyState = await keySession.status(); await refreshDoorGrant(keySession); await _rapierNotesFolderChanged(); automatic = true; scheduleIdle();
						if (visible) message = runWords(run);
					}, {key: 'save-replaced-key', provider: id});
					choice('cancel', '', () => { replacingKey = false; keyDraft = {}; }, {enabled: !acting, key: 'cancel-replace-key'});
				}
			}
			if (typeof api()?.encodeJoinPayload === 'function') {
				if (!joinLink) {
					choice('connect another device', 'show a qr code with this folder’s address, without your key', async () => {
						const coords = await keySession.coordinates?.();
						if (!coords) throw Object.assign(new Error('type the key and sync once before sharing this folder’s address.'), {code: 'config'});
						joinLink = api().encodeJoinPayload({provider: id, place: kept.place, settings: coords, origin: location.origin.startsWith('http') ? location.origin : 'https://rapier.website'});
					}, {key: 'connect-device', provider: id});
				} else {
					renderQrBox(joinLink);
					paragraph('scan this code on your other device, then type your key there. your key is never in this link.');
					choice('copy join link', 'copies the setup link without your key', async () => {
						await navigator.clipboard.writeText(joinLink);
						showToast('join link copied.', 'success');
					}, {key: 'copy-join-link', provider: id});
					choice('hide qr code', '', () => { joinLink = ''; }, {enabled: !acting, key: 'hide-join-qr'});
				}
			}
			paintDoorGrant(id, () => keySession, !!keyState.keyHeld, 'type the key and sync first to turn on agent access.');
			paintConflicts(keySession);
			stopChoice('your notes and the files stay. this device forgets the key', async () => {
				replacingKey = false; joinLink = ''; await keySession.forget(); doorGrant = {granted: false, code: null, ownerBound: false, paired: false}; keyState = await keySession.status(); keyId = null; plainKept = null; conflicts = null; await _rapierNotesFolderChanged();
			});
			return;
		}
		paragraph(api().PLAIN_DETAIL);
		const fields = keyFields(id), place = input('folder name', {value: plainPlace});
		place.addEventListener('input', () => { plainPlace = place.value; });
		keyAccess(id);
		keyRemember();
		choice('Sync', '', async () => {
			const ticket = epoch;
			const settings = fields.values(); fields.clear();
			await flush(); active(ticket);
			if (!admitProvider(id)) return;
			const run = await keySession.connect({provider: id, place: place.value, settings, onProgress: reportUploadProgress});
			keyState = await keySession.status(); keyDraft = {}; await readSaved(); await _rapierNotesFolderChanged(); automatic = true; scheduleIdle();
			if (visible) message = runWords(run);
		}, {key: 'plain-connect', provider: id});
		choice('back', '', () => { others = true; keyId = null; }, {enabled: !acting, key: 'back'});
	}
	const FOLDER_CHOICE_SHOWN = true;
	const folderReachable = () => !environment().native && typeof globalThis.showDirectoryPicker === 'function' && typeof api()?.createPlainFolderSession === 'function';
	function folderOwner() {
		return folderSession ||= api().createPlainFolderSession({folder: _rapierNotesStore.folder, scope: RapierStorage.scope, personal: personalShelf()});
	}
	async function readFolderPlain() {
		const ticket = epoch;
		await _rapierNotesReady(); await _rapierNotesStore.kind();
		active(ticket);
		const state = await folderOwner().status(); active(ticket);
		folderState = state;
		if (folderState.connection) folderMode = true;
		return folderState;
	}
	function paintFolder() {
		const kept = folderState?.connection;
		if (kept && kept.provider === 'folder') {
			notPrivate(kept.place, 'a folder');
			if (!folderState.handleHeld) paragraph('choose the sync folder again so rapier can read its files.');
			else if (folderState.permission !== 'granted') paragraph('allow folder access when asked to keep syncing.');
			choice('sync now', waitingWords, async () => {
				const ticket = epoch;
				if (!admitProvider('folder')) return;
				let handle = null;
				if (!folderState.handleHeld) {
					try { handle = await globalThis.showDirectoryPicker({id: 'rapier-notes-sync', mode: 'readwrite'}); }
					catch (error) { if (error?.name === 'AbortError') return; throw error; }
				} else if (folderState.permission !== 'granted') {
					await folderOwner().requestAccess();
				}
				await flush(); await drainLocalHandoffs(ticket);
				const run = await folderOwner().syncNow({interactive: true, ...(handle ? {handle} : {}), onProgress: reportUploadProgress});
				folderState = await folderSession.status(); await _rapierNotesFolderChanged(); automatic = true; scheduleIdle();
				if (visible) message = runWords(run);
			}, {key: 'sync', provider: 'folder'});
			paintConflicts(folderOwner());
			stopChoice('your notes and the files stay', async () => {
				await folderOwner().forget(); folderState = await folderSession.status(); folderMode = false; plainKept = null; conflicts = null; await _rapierNotesFolderChanged();
			});
			return;
		}
		paragraph(api().PLAIN_DETAIL);
		choice('Sync', '', async () => {
			const ticket = epoch;
			if (!admitProvider('folder')) return;
			let handle;
			try { handle = await globalThis.showDirectoryPicker({id: 'rapier-notes-sync', mode: 'readwrite'}); }
			catch (error) { if (error?.name === 'AbortError') return; throw error; }
			await flush(); active(ticket);
			if (!admitProvider('folder')) return;
			const run = await folderOwner().connect({handle, onProgress: reportUploadProgress});
			folderState = await folderSession.status(); await readSaved(); await _rapierNotesFolderChanged(); automatic = true; scheduleIdle();
			if (visible) message = runWords(run);
		}, {key: 'plain-connect', provider: 'folder'});
		choice('back', '', () => { folderMode = false; others = true; }, {enabled: !acting, key: 'back'});
	}
	const WORKSPACE_ADDRESS = 'rapier-notes-workspace-address';
	const workspaceReady = () => api()?.workspaceSignInAvailability?.({environment: environment()})?.ready === true;
	function workspaceOwner() {
		workspaceSession ||= api().createWorkspaceSignInSession({folder: _rapierNotesStore.folder, fetch: window.fetch.bind(window),
			doorStorage: doorStorage(),
			device: api().createRememberedDevice({storage: api().createDeviceStorage({scope: RapierStorage.scope + '/workspace'})})});
		return workspaceSession;
	}
	function paintWorkspace() {
		const own = workspaceSession, kept = own?.status().connection;
		if (kept) {
			notPrivate(kept.place, 'your workspace');
			choice('sync now', waitingWords, async () => { const run = await runSync(); if (visible) message = runWords(run); }, {key: 'sync', provider: 'workspace'});
			paintDoorGrant('workspace', () => own);
			paintConflicts(own);
			stopChoice('your notes and the files stay. this device signs out', async () => {
				await own.plainForget(); await own.signOut(); doorGrant = {granted: false, code: null, ownerBound: false, paired: false}; plainKept = null; conflicts = null; workspace = false; await _rapierNotesFolderChanged();
			});
			return;
		}
		paragraph(api().PLAIN_DETAIL);
		let saved = ''; try { saved = sessionStorage.getItem(WORKSPACE_ADDRESS) || ''; } catch (_) {}
		const address = input('workspace address (https://…)', {value: saved});
		choice('sign in to your workspace', '', async () => {
			const s = workspaceOwner(); await s.selectWorkspace(address.value.trim());
			try { sessionStorage.setItem(WORKSPACE_ADDRESS, address.value.trim()); } catch (_) {}
			const began = await s.signIn(); location.assign(began.url);
		}, {enabled: !acting, key: 'workspace-signin', provider: 'workspace'});
		choice('back', '', () => { workspace = false; others = true; }, {enabled: !acting, key: 'back'});
	}
	function paintCompanion() {
		if (!companion) { loading(); return; }
		if (plainKept?.provider === 'companion' && (companion.state === 'pro_required' || proLocked('companion'))) {
			paragraph(PRO_REQUIRED);
			choice('sync now', waitingWords, async () => { const run = await runSync(); automatic = true; scheduleAfterRun(run); if (visible) message = runWords(run); }, {key: 'sync', provider: 'companion'});
			stopChoice('your notes and the files stay', async () => { await plainThroughCompanion().forget(); plainKept = null; conflicts = null; await _rapierNotesFolderChanged(); });
			return;
		}
		if (companion.state === 'pro_required') { paragraph(PRO_REQUIRED); return; }
		const gate = companionGate();
		if (!gate.ready) {
			paragraph(gate.reason);
			if (companion.listing) choice('rapier sync', 'get it from google play', openCompanion, {enabled: !acting});
			if (companion.state === 'absent' && plainKept?.provider === 'companion') {
				stopChoice('your notes and the files stay', async () => { await plainThroughCompanion().forget(); plainKept = null; conflicts = null; await _rapierNotesFolderChanged(); });
			}
			return;
		}
		if (plainKept?.provider === 'companion') {
			paragraph('plain files in the folder rapier sync chose.');
			choice('sync now', waitingWords, async () => { const run = await runSync(); automatic = true; scheduleAfterRun(run); if (visible) message = runWords(run); }, {key: 'sync', provider: 'companion'});
			paintConflicts(plainThroughCompanion());
			choice('rapier sync', 'opens rapier sync, which holds the folder and its sign-in or key', openCompanion, {enabled: true});
			stopChoice('your notes and the files stay', async () => { await plainThroughCompanion().forget(); plainKept = null; conflicts = null; await _rapierNotesFolderChanged(); });
			return;
		}
		paragraph(api().PLAIN_DETAIL);
		const places = companionPlaces?.places || [];
		if (!places.length) paragraph('choose a folder for plain files in rapier sync first.');
		const serviceLabel = id => (id === 'cloudflare' ? 'cloudflare' : api().PROVIDERS?.[id]?.label || api().KEY_PLAIN_LABELS?.[id] || id).toLowerCase();
		for (const place of places) choice(serviceLabel(place.service), 'plain files in the folder rapier sync chose', async () => {
			const ticket = epoch;
			await flush(); active(ticket);
			const run = await plainThroughCompanion().connect(place.id);
			await readSaved(); await _rapierNotesFolderChanged(); automatic = true; scheduleIdle(run?.state === 'waiting');
			if (visible) message = runWords(run);
		}, {key: 'plain-place:' + place.id});
		choice('rapier sync', 'opens rapier sync: choose a folder for plain files there', openCompanion, {enabled: true});
	}
	const noteLocking = () => typeof _rapierNotes !== 'undefined' && _rapierNotes.locking === true;
	function syncBlocked() {
		if (_rapierNotesIsLocked() || noteLocking()) return 'notes_locked';
		if (!plainKept) return 'notes_sync_not_configured';
		if (proLocked(plainKept.provider)) return 'pro_required';
		if (soonProvider(plainKept.provider)) return 'provider_coming_soon';
		if (plainKept.provider === 'companion') return companionSeam() ? '' : 'notes_sync_not_configured';
		if (plainKept.provider === 'folder') return folderState?.connection && folderState.handleHeld && folderState.permission === 'granted' ? '' : 'notes_sync_locked';
		if (keyProvider(plainKept.provider)) return keyState?.connection && keyState.keyHeld ? '' : 'notes_sync_locked';
		if (plainKept.provider === 'workspace') return workspaceSession?.status().authorized && workspaceSession.status().connection ? '' : 'notes_sync_sign_in_required';
		return session?.status().authorized && session.status().hasConnection ? '' : 'notes_sync_sign_in_required';
	}
	let midSyncChange = '';
	const recordMidSyncChange = kind => {
		if (kind !== 'settings') pendingChange = Date.now();
		if (midSyncChange !== 'edit') midSyncChange = kind === 'settings' ? 'settings' : 'edit';
	};
	const replicaHasWaiting = text => {
		if (!text) return false;
		try {
			const replica = JSON.parse(text);
			return !!(replica && (replica.last === 'waiting' || Object.keys(replica.pending || {}).length || (replica.moves || []).length ||
				Object.entries(replica.files || {}).some(([name, id]) => replica.base?.[name]?.hash !== id) ||
				Object.keys(replica.base || {}).some(name => !replica.files?.[name])));
		} catch (_) { return false; }
	};
	async function finishRun(ticket, result) {
		if (localHandoffs.size) await drainLocalHandoffs(ticket);
		if (midSyncChange === 'edit') await handoffLocal();
		const kept = (await api().readSyncState(_rapierNotesStore.folder)).plain;
		active(ticket);
		if (result?.state === 'synced' && replicaHasWaiting(kept?.replica?.text)) {
			return {...result, state: 'waiting'};
		}
		return result;
	}
	function scheduleAfterRun(run) {
		const kind = midSyncChange;
		midSyncChange = '';
		const soon = (run?.state === 'waiting' && plainKept?.provider !== 'folder') || kind === 'edit';
		if (kind === 'settings' && !soon) { schedule(15000); settingsQuiet = true; return; }
		scheduleIdle(soon);
	}
	async function runSync(guard = () => {}) {
		if (_rapierNotesIsLocked() || noteLocking()) throw Object.assign(new Error('Locked notes cannot sync.'), {code: 'notes_locked', notesSyncStarted: false});
		const ticket = epoch;
		clearHistoryTimer();
		syncing = true; midSyncChange = '';
		try {
			message = ''; paint();
			try {
				await flush();
				await drainLocalHandoffs(ticket);
				pendingChange = 0;
				midSyncChange = '';
				guard();
				if (proLocked(plainKept?.provider)) throw Object.assign(new Error(PRO_REQUIRED), {code: 'pro_required'});
			} catch (error) { throw Object.assign(new Error(error?.message || 'Sync was not admitted.'),
				{name: error?.name || 'Error', code: error?.code, cause: error, notesSyncStarted: false}); }
			const provider = plainKept?.provider;
			const progressOpt = activePopup ? {onProgress: reportUploadProgress} : {};
			const rawResult = provider === 'companion' ? await plainThroughCompanion().syncNow(progressOpt)
				: provider === 'folder' ? await folderOwner().syncNow(progressOpt)
				: keyProvider(provider) ? await keySession.syncNow(progressOpt)
				: provider === 'workspace' ? await workspaceOwner().plainSyncNow(progressOpt)
				: await session.plainSyncNow(progressOpt);
			const result = await finishRun(ticket, rawResult);
			active(ticket);
			if (provider === 'folder') folderState = await folderSession.status();
			if (keyProvider(provider)) { keyState = await keySession.status(); if (result?.attention?.some(row => row?.reason === 'auth')) await openKeyReplacement(); }
			heldFrom(result);
			if (isWholeFolderNewer(result)) { newerFolderBlocked = true; clearTimeout(timer); timer = null; dueAt = 0; } else newerFolderBlocked = false;
			await _rapierNotesFolderChanged();
			if (!newerFolderBlocked) {
				if (typeof srAnnounce === 'function') srAnnounce('Notes synced');
				else document.getElementById?.('sr-live')?.replaceChildren?.(document.createTextNode('Notes synced'));
			}
			return result;
		}
		catch (error) { if (error?.code === 'newer') { newerFolderBlocked = true; clearTimeout(timer); timer = null; dueAt = 0; } throw error; }
		finally { syncing = false; wearBox(); }
	}
	async function syncNow({signal, guard} = {}) {
		if (_rapierNotesIsLocked() || noteLocking()) return {action: 'now', synced: false, reason: 'notes_locked', message: 'Locked notes cannot sync.'};
		const ticket = epoch;
		let submitted = false;
		const stopped = () => { active(ticket); if (signal?.aborted) throw new DOMException('The sync request was canceled.', 'AbortError'); guard?.(); };
		const refused = reason => ({action: 'now', synced: false, reason});
		try {
			stopped();
			suspended = false;
			if (!api()) return refused('notes_sync_not_configured');
			await readSaved(); stopped();
			if (!plainKept) return refused('notes_sync_not_configured');
			if (proLocked(plainKept.provider)) return refused('pro_required');
			if (soonProvider(plainKept.provider)) return refused('provider_coming_soon');
			if (plainKept.provider === 'folder') { if (!folderReachable()) return refused('notes_sync_not_configured'); await readFolderPlain(); stopped(); }
			else if (keyProvider(plainKept.provider)) { await readKeyPlain(); stopped(); }
			else if (plainKept.provider === 'workspace') {
				if (!workspaceReady()) return refused('notes_sync_not_configured');
				const own = workspaceOwner(); if (!own.status().workspace && plainKept.place) await own.selectWorkspace(plainKept.place);
				await own.inspect(); stopped();
			} else if (plainKept.provider !== 'companion') {
				const prior = session, own = await owner(); stopped();
				if (own && prior === own && own === session && !status().busy) { await own.inspect(); stopped(); }
			}
			const blocked = syncBlocked(); if (blocked) return refused(blocked);
			if (acting || syncing || folderSession?.busy?.() || keySession?.busy?.() || session?.status().busy || workspaceSession?.status().busy) return refused('notes_sync_busy');
			submitted = true;
			const result = await runSync(stopped);
			if (result?.attention?.some(row => row?.reason === 'auth')) return refused('notes_sync_sign_in_required');
			automatic = true; scheduleAfterRun(result);
			const held = result?.attention?.length || 0, both = namedConflicts(result).filter(row => /\.md$/i.test(row.name)).length;
			return {action: 'now', synced: true, complete: result?.state === 'synced', held, conflicts: both};
		} catch (error) {
			if (error?.code === 'busy' && error?.notesSyncStarted === false) return refused('notes_sync_busy');
			if (error?.code === 'auth') return refused('notes_sync_sign_in_required');
			if (proRefusal(error)) return refused('pro_required');
			if (submitted && error?.notesSyncStarted !== false) return {outcome: 'uncertain', reason: 'notes_sync_unconfirmed'};
			if (error?.code === 'busy') return refused('notes_sync_busy');
			if (error?.code === 'notes_locked') throw Object.assign(new Error(error.message), {code: error.code, cause: error, notesSyncStarted: false});
			if (error?.name === 'AbortError') return {refused: 'cancelled'};
			return refused(error?.code === 'auth' ? 'notes_sync_sign_in_required' : 'notes_sync_failed');
		}
	}
	let dueAt = 0, settingsQuiet = false;
	const monoNow = () => (typeof performance === 'object' && typeof performance?.now === 'function' ? performance.now() : Date.now()) + 1;
	const noteHistoryCache = new Map();
	function clearHistoryTimer() { clearTimeout(historyTimer); historyTimer = null; }
	function halt() {
		epoch++; suspended = true; automatic = false; pendingChange = 0; midSyncChange = '';
		clearTimeout(timer); timer = null; clearHistoryTimer(); dueAt = 0; settingsQuiet = false;
		noteHistoryCache.clear();
	}
	function localOwner(kept) {
		if (kept?.provider === 'companion') return plainThroughCompanion();
		if (kept?.provider === 'folder' && folderReachable()) return folderOwner();
		if (keyProvider(kept?.provider)) return keyOwner();
		if (kept && signsIn(kept.provider)) {
			if (session && sessionProvider(session) === kept.provider) return session;
			return session = opening && sessionProvider(opening) === kept.provider ? opening : providerOwner(kept.provider);
		}
		return null;
	}
	const localHandoffs = new Map();
	function handoffLocal() {
		if (suspended || _rapierNotesIsLocked() || noteLocking() || !api()) return Promise.resolve({queued: false, state: 'saved'});
		let own = null;
		const handoff = (async () => {
			const ticket = epoch, kept = await readSaved(); active(ticket);
			if (!kept || proLocked(kept.provider)) return {queued: false, state: 'saved'};
			own = localOwner(kept);
			if (!own) return;
			const out = await own.handoffLocal();
			if (ticket === epoch) {
				const nextState = typeof api().readSyncStateFrozen === 'function' && _rapierNotesStore?.bytes
					? await api().readSyncStateFrozen(_rapierNotesStore.bytes)
					: await api().readSyncState(_rapierNotesStore.folder);
				if (ticket === epoch) {
					if (typeof _rapierNotes === 'object') _rapierNotes.syncState = nextState;
					wearBox();
				}
			}
			return out;
		})();
		localHandoffs.set(handoff, () => own);
		const clear = () => localHandoffs.delete(handoff);
		handoff.then(clear, clear);
		return handoff;
	}
	async function drainLocalHandoffs(ticket) {
		while (localHandoffs.size) {
			active(ticket);
			await Promise.allSettled([...localHandoffs.keys()]);
		}
		active(ticket);
	}
	async function pause() {
		halt();
		await Promise.all([session?.pause(), opening?.pause(), folderSession?.pause(), keySession?.pause(), plainCompanion?.pause(), workspaceSession?.pause()]);
	}
	async function lock() {
		halt();
		replacingKey = false; joinLink = ''; keyDraft = {};
		const seen = new Set(), pending = [];
		let failure;
		const drain = work => pending.push(work.catch(error => { failure ||= error; }));
		const retire = own => { if (own && !seen.has(own)) { seen.add(own); drain(own.lock()); } };
		for (const own of [session, opening, folderSession, keySession, plainCompanion]) retire(own);
		if (workspaceSession) drain(workspaceSession.pause());
		try {
			if (api()) {
				await _rapierNotesReady(); await _rapierNotesStore.kind();
				retire(localOwner((await api().readSyncState(_rapierNotesStore.folder)).plain));
			}
		} finally { await Promise.all(pending); if (failure) throw failure; }
	}
	function scheduleIdle(soon) {
		const wait = pendingChange ? (Date.now() - pendingChange >= 1600 ? 0 : 1600) : soon ? 1600 : 60000;
		pendingChange = 0; schedule(wait);
	}
	function schedule(delay) {
		clearTimeout(timer); dueAt = 0; settingsQuiet = false;
		if (!automatic || suspended || newerFolderBlocked) return;
		dueAt = monoNow() + delay;
		timer = setTimeout(async () => {
			dueAt = 0;
			if (syncBlocked()) { automatic = false; return; }
			if (visible || document.hidden || (navigator.onLine === false && plainKept?.provider !== 'folder') || acting || syncing || folderSession?.busy?.() || keySession?.busy?.() || session?.status().busy || workspaceSession?.status().busy) { schedule(10000); return; }
			let run;
			try {
				run = await runSync();
				if (run?.state === 'attention') message = runWords(run) || '';
			}
			catch (error) {
				if (error?.code !== 'busy') message = said(error, 'sync is waiting for a connection. your notes are safe here.');
				if (['daily_limit', 'auth', 'connection', 'newer'].includes(error?.code)) { automatic = false; return; }
				if (error?.code === 'batch_pending' && plainKept?.provider === 'companion') run = {state: 'waiting'};
			}
			const quiet = run?.state === 'synced' && !midSyncChange && !pendingChange;
			scheduleAfterRun(run);
			if (quiet) scheduleHistory();
		}, delay);
	}
	function changed(kind) {
		clearHistoryTimer();
		if (kind === 'saved') {
			const ticket = epoch;
			void handoffLocal().catch(error => { if (ticket === epoch && error?.code !== 'busy') { message = said(error, 'sync is waiting for a connection.'); paint(); wearBox(); } });
		}
		if (syncing || folderSession?.busy?.() || keySession?.busy?.() || session?.status().busy || workspaceSession?.status().busy) { recordMidSyncChange(kind); return; }
		message = ''; paint();
		if (kind !== 'settings') { schedule(1600); return; }
		if (dueAt && !settingsQuiet && dueAt - monoNow() <= 15000) return;
		schedule(15000); settingsQuiet = true;
	}
	addEventListener('online', changed);
	addEventListener('rapier:pro-changed', () => {
		if (appSyncPro()) { if (proLocked('companion')) halt(); if (visible) void perform(askCompanion, false); paint(); wearBox(); return; }
		if (webSyncPro()) { paint(); wearBox(); }
	});
	document.addEventListener('visibilitychange', () => { if (!document.hidden) changed(); });
	document.addEventListener('visibilitychange', () => {
		if (!document.hidden && visible && mode() === 'companion' && companion) void perform(askCompanion, false);
	});
	function open({initialize = true, others: atOthers = false, provider: atProvider = null} = {}) {
		if (_rapierNotesIsLocked()) return;
		if (!overlay) {
			overlay = document.getElementById('notes-sync-overlay');
			if (!overlay && document.body) {
				const made = node('dialog', 'settings-overlay restore-modal-overlay');
				made.id = 'notes-sync-overlay'; made.inert = true; made.setAttribute('aria-hidden', 'true');
				made.setAttribute('role', 'dialog'); made.setAttribute('aria-labelledby', 'notes-sync-title');
				const panel = node('div', 'settings-panel export-choice-panel'), panelBody = node('div', 'settings-panel__body');
				const row = node('div', 'navigator-title-row'), heading = node('h2', 'settings-section__title', 'sync');
				heading.id = 'notes-sync-title';
				const closeBtn = node('button', 'navigator-close notes-sync-close'); closeBtn.type = 'button';
				closeBtn.setAttribute('aria-label', 'close sync choices');
				closeBtn.appendChild(_rapierNotesSheetCloseSvg());
				row.append(heading, _rapierNotesInfoBtn('sync', 'about sync'), closeBtn);
				panelBody.append(row, node('div', 'export-choice-list notes-sync-body'));
				panel.appendChild(panelBody); made.appendChild(panel);
				document.body.appendChild(made);
				overlay = made;
			}
			if (!overlay) return;
			body = overlay.querySelector('.notes-sync-body');
			overlay.querySelector('.notes-sync-close').addEventListener('click', close);
			overlay.addEventListener('click', event => { if (event.target === overlay) close(); });
		}
		clearHistoryTimer();
		visible = true; const screen = ++view;
		if ((atOthers || (atProvider && atProvider !== 'cloudflare')) && !environment().native) { others = true; if (!plainKept) { providerId = null; session = null; keyId = null; folderMode = false; workspace = false; } }
		if (mode() === 'companion') companion = null;
		const ready = !initialize ? Promise.resolve() : perform(async () => {
			if (heldLine) message = heldLine;
			await readSaved();
			if (mode() === 'companion') { await askCompanion(); if (plainKept?.provider === 'companion' && !syncBlocked()) { automatic = true; schedule(1600); } return; }
			if (proLocked(plainKept?.provider)) { providerId = null; keyId = null; folderMode = false; workspace = false; others = true; return; }
			if (plainKept?.provider === 'folder' && folderReachable()) { await readFolderPlain(); if (!visible || screen !== view) return; if (folderMode && !syncBlocked()) { automatic = true; schedule(1600); } return; }
			if (!plainKept && atProvider && !environment().native) {
				await askWindows();
				if (!visible || screen !== view) return;
				const gate = atProvider === 'cloudflare' ? oauthGate() : api()?.providerGate?.(atProvider, environment(), windowsAccess);
				if (!gate?.ready) {
					others = atProvider !== 'cloudflare';
					message = atProvider === 'icloud' && gate?.soon
						? (folderReachable() ? 'Sign in with Apple is coming soon. To sync through iCloud Drive on this device, choose a folder below.' : 'Sign in with Apple is coming soon.')
						: cleanWords(gate?.reason || 'This service is coming soon.');
					return;
				}
				if (!admitProvider(atProvider)) { others = atProvider !== 'cloudflare'; return; }
				await pickProvider(atProvider);
				return;
			}
			const keyKind = keyProvider(plainKept?.provider) ? plainKept.provider : (api().KEY_PLAIN_PROVIDERS || [])[0];
			if (!environment().native && keyKind && !proLocked(keyKind)) await readKeyPlain();
			if (!visible || screen !== view) return;
			if (keyId && !syncBlocked()) { await refreshDoorGrant(keySession, true); automatic = true; schedule(1600); }
			if (workspace && plainKept?.provider === 'workspace') {
				const own = workspaceOwner(); if (!own.status().workspace && plainKept.place) await own.selectWorkspace(plainKept.place);
				await own.inspect(); await refreshDoorGrant(own, true); if (!syncBlocked()) { automatic = true; schedule(1600); }
				return;
			}
			if (providerId && !keyId) {
				const ticket = epoch, prior = session, own = await owner();
				if (own && prior === own && own === session) {
					for (const [handoff, getOwner] of localHandoffs) { const current = getOwner(); if (!current || current === own) await handoff.catch(() => {}); }
					if (ticket === epoch && visible && screen === view && own === session && !status().busy) await own.inspect();
				}
				active(ticket);
				await refreshDoorGrant(own, true);
				if (providerId === 'cloudflare' && visible && screen === view) await refreshCloudflareStorage(ticket);
				if (!syncBlocked()) { automatic = true; schedule(1600); }
			}
		}, false);
		paint(); openDialog(overlay, {panel: '.settings-panel', onEscape: close});
	}
	function resume() {
		if (!visible || !overlay || _rapierNotesIsLocked()) return null;
		openDialog(overlay, {panel: '.settings-panel', onEscape: close, noautofocus: true});
		return overlay;
	}
	function consume(context) {
		const incomingHash = context?.hash || location.hash || '';
		if (incomingHash.startsWith('#join=')) {
			if (location.hash.startsWith('#join=')) history.replaceState(null, '', _rapierBootPathAndQuery());
			const joined = api()?.decodeJoinPayload?.(incomingHash);
			if (!joined) return;
			replacingKey = false; joinLink = '';
			providerId = null; folderMode = false; workspace = false; others = true;
			keyId = joined.provider; plainPlace = joined.place; keyDraft = {...joined.draft};
			open({initialize: false});
			void perform(async () => {
				await readSaved();
				if (plainKept) {
					message = 'stop syncing the current folder first before connecting another.';
					return;
				}
				await readKeyPlain();
				keyId = joined.provider; plainPlace = joined.place; keyDraft = {...joined.draft};
				message = 'type your key to connect ' + joined.place + '.';
			}, false);
			return;
		}
		if (context.hash === '#sync-verify' && !context.params.has('code') && !context.params.has('error')) {
			verificationDoor = true;
			return;
		}
		let handoff = null;
		try {
			const key = 'rapier:github:return' + RapierStorage.scope, saved = sessionStorage.getItem(key);
			if (saved !== null) {
				sessionStorage.removeItem(key);
				if (sessionStorage.getItem(key) !== null) return;
				const value = JSON.parse(saved);
				if (value?.callback === 'https://rapier.website/sync/github' && typeof value.search === 'string' && value.search.startsWith('?')) handoff = value;
			}
		} catch (_) { return; }
		if (handoff) context = {...context, hash: '', params: new URLSearchParams(handoff.search)};
		const hash = context.hash || location.hash || '';
		const fragment = /(?:^#|&)(?:access_token|error)=/.test(hash) && /(?:^#|&)state=/.test(hash) ? hash : '';
		const raw = (context.search || '') + '&' + hash.replace(/^#/, ''), icloudReturn = !fragment && /(?:^[?&]*|&)(?:ckSession|ckWebAuthToken|ckError)=/.test(raw);
		if (!fragment && !icloudReturn && !context.params.has('code') && !context.params.has('error') && !(handoff && context.params.has('installation_id'))) return;
		const returnedState = fragment ? new URLSearchParams(fragment.slice(1)).get('state') : context.params.get('state');
		let sent = null;
		try { sent = JSON.parse(sessionStorage.getItem(providerPendingKey())); } catch (_) {}
		const at = new URL(location.href), search = fragment || (icloudReturn ? raw : context.params.toString()), callback = handoff?.callback || at.origin + at.pathname;
		history.replaceState(null, '', _rapierBootPathAndQuery());
		if (!fragment && context.params.has('iss') && workspaceReady()) {
			let selected = ''; try { selected = sessionStorage.getItem(WORKSPACE_ADDRESS) || ''; } catch (_) {}
			if (!selected) return;
			workspace = true; others = true; open({initialize: false});
			void perform(async () => {
				await readSaved();
				if (proLocked('workspace')) { workspace = false; _rapierRequireFeature('sync', {source: 'notes-sync'}); return; }
				const ticket = epoch, s = workspaceOwner(); await s.selectWorkspace(selected);
				await s.finishSignIn(callback + '?' + search); await flush(); active(ticket); await s.plainConnect(); await readSaved(); await _rapierNotesFolderChanged();
			});
			return;
		}
		if (!sent || !(sent.provider === 'cloudflare' || api().isOtherProvider(sent.provider)) || (icloudReturn ? sent.provider !== 'icloud' : sent.state !== returnedState || sent.provider === 'icloud')) return;
		if (sent.provider === 'cloudflare' && sent.verification === true) verificationDoor = true;
		session = null; keyId = null; providerId = sent.provider; others = sent.provider !== 'cloudflare';
		open({initialize: false});
		const screen = view;
		if (providerGate().ready) void perform(async () => {
			await readSaved();
			const own = await owner(); if (!own || !visible || screen !== view) return;
			const ticket = epoch;
			const next = await own.finishSignIn(search, callback);
			if (typeof next === 'string' && own === session && visible && screen === view) {
				await flush(true);
				if (own === session && visible && screen === view) location.assign(next);
				return;
			}
			if (next?.r2Upgrade === true && own === session && visible && screen === view) {
				r2StepOpen = true; r2StepDismissed = false;
				cloudflareStorage = await own.enableCloudflareR2();
				r2StepOpen = false;
			} else if (providerId === 'cloudflare' && own === session && visible && screen === view) {
				await refreshCloudflareStorage(ticket);
			}
		}, true, 'Finishing sign-in');
	}
	const booted = typeof _rapierBootFactsPublished !== 'undefined' ? _rapierBootFactsPublished : Promise.resolve();
	void booted.then(() => {
		try { if (!sessionStorage.getItem('rapier:github:return' + RapierStorage.scope)) return; } catch (_) { return; }
		consume({params: new URLSearchParams(), hash: ''});
	});
	async function keptOwner() {
		await readSaved();
		const provider = plainKept?.provider;
		if (!provider || proLocked(provider)) return null;
		if (provider === 'companion') return plainThroughCompanion();
		if (provider === 'folder' && folderReachable()) { await readFolderPlain(); return folderSession; }
		if (keyProvider(provider)) { await readKeyPlain(); return keySession; }
		if (provider === 'workspace') return workspaceOwner();
		return await owner();
	}
	let cachedCards = null;
	async function refreshLocalCards() {
		try {
			const state = await api()?.readSyncState?.(_rapierNotesStore.folder);
			const text = state?.plain?.replica?.text;
			const hash = text && JSON.parse(text)?.files?.['.rapier-cards.json'];
			const raw = hash && await _rapierNotesStore.folder?.store?.read?.('history/blobs/' + hash);
			cachedCards = raw ? JSON.parse(new TextDecoder().decode(raw)) : null;
		} catch (_) { cachedCards = null; }
	}
	function conflictFrom(variant, file = _rapierNotes.current || '') {
		const fmt = api()?.formatConflictSource;
		if (typeof fmt !== 'function') return 'another device';
		return fmt(variant?.device, {
			file,
			cards: cachedCards,
			ownDevice: plainKept?.device || _rapierNotes.index?.folderDeviceId || '',
			ownLabel: api()?.deviceLabel?.() || '',
			now: Date.now(),
		});
	}
	async function noteConflicts(file) {
		const own = await keptOwner();
		await refreshLocalCards();
		return typeof own?.conflicts === 'function' ? (await own.conflicts()).filter(row => row.file === file) : [];
	}
	async function keepVersion(row, variant) {
		const own = await keptOwner();
		if (typeof own?.resolve !== 'function') throw Object.assign(new Error('this note changed: read both versions again before choosing.'), {code: 'merge_stale'});
		const stamp = await flush();
		const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
		const now = (await own.conflicts()).find(next => next.file === row.file && next.id === row.id &&
			next.conflict?.block === row.conflict?.block && same(next.conflict?.variants, row.conflict?.variants));
		if (!now) throw Object.assign(new Error('this note changed: read both versions again before choosing.'), {code: 'merge_stale'});
		const receipt = await own.resolve({...now, variant});
		await settled(stamp, {...receipt, file: receipt?.file || row.file, id: receipt?.id || _rapierNotes.index?.notes[row.file]?.id});
		return receipt;
	}
	const coarseDevice = () => typeof api()?.coarseDeviceLabel === 'function' ? api().coarseDeviceLabel({platformId: platformId()}) : '';
	async function syncHistory() {
		if (suspended || _rapierNotesIsLocked() || noteLocking() || !api()) return null;
		const own = await keptOwner();
		if (!own || syncBlocked() || typeof own.syncHistory !== 'function') return null;
		return own.syncHistory({deviceLabel: coarseDevice()});
	}
	function scheduleHistory(delay = 30000) {
		clearHistoryTimer();
		if (!automatic || suspended || syncBlocked()) return;
		historyTimer = setTimeout(() => {
			historyTimer = null;
			if (!automatic || suspended || syncBlocked() || visible || document.hidden || (navigator.onLine === false && plainKept?.provider !== 'folder') || acting || syncing || folderSession?.busy?.() || pendingChange || midSyncChange) return;
			void syncHistory().catch(() => {});
		}, delay);
	}
	async function withOwner(work) {
		const ticket = epoch;
		await drainLocalHandoffs(ticket);
		const own = await keptOwner();
		if (!own || syncBlocked()) return null;
		for (let attempt = 0; attempt < 25; attempt++) {
			active(ticket);
			try { return await work(own); }
			catch (error) {
				if (error?.code !== 'busy' || attempt === 24) throw error;
				await new Promise(resolve => setTimeout(resolve, 80));
				await drainLocalHandoffs(ticket);
			}
		}
		return null;
	}
	async function noteHistory(file) {
		if (suspended || _rapierNotesIsLocked() || !api()) return [];
		const cacheKey = (plainKept?.provider || '') + '\0' + (plainKept?.place || '') + '\0' + file;
		try {
			const rows = await withOwner(own => typeof own.readNoteHistory === 'function' ? own.readNoteHistory({file}) : []);
			if (!Array.isArray(rows)) return noteHistoryCache.get(cacheKey) || [];
			noteHistoryCache.set(cacheKey, rows);
			return rows;
		} catch (_) { return noteHistoryCache.get(cacheKey) || []; }
	}
	async function restoreHistoryMedia(options) {
		const out = await withOwner(own => typeof own.restoreNoteHistoryMedia === 'function' ? own.restoreNoteHistoryMedia(options) : null);
		return out || {text: options?.text ?? '', restoredMedia: []};
	}
	async function removedNotes() {
		if (suspended || _rapierNotesIsLocked() || !api()) return [];
		try {
			const rows = await withOwner(own => typeof own.removedNotes === 'function' ? own.removedNotes() : []);
			return Array.isArray(rows) ? rows : [];
		} catch (_) { return []; }
	}
	async function restoreRemovedNote(target) {
		const restored = await withOwner(own => {
			if (typeof own.restoreRemovedNote !== 'function') throw Object.assign(new Error('Connect sync first.'), {code: 'connection'});
			return own.restoreRemovedNote(target);
		});
		if (!restored) throw Object.assign(new Error('Connect sync first.'), {code: 'connection'});
		changed('saved');
		return restored;
	}
	const facts = () => Object.freeze({connected: !!plainKept, provider: plainKept?.provider || null, ready: !!plainKept && !syncBlocked(),
		busy: !!acting || syncing || !!folderSession?.busy?.() || !!keySession?.busy?.() || !!session?.status().busy || !!workspaceSession?.status().busy});
	function wake() {
		if (suspended || automatic || _rapierNotesIsLocked() || noteLocking() || !api()) return Promise.resolve();
		if (waking) return waking;
		const ticket = epoch;
		waking = (async () => {
			const kept = await readSaved();
			if (ticket !== epoch || suspended || !kept || proLocked(kept.provider) || soonProvider(kept.provider)) return;
			if (kept.provider === 'companion') await askCompanion();
			else if (kept.provider === 'folder') { if (folderReachable()) await readFolderPlain(); }
			else if (keyProvider(kept.provider)) await readKeyPlain();
			else if (kept.provider === 'workspace') {
				if (workspaceReady()) {
					const own = workspaceOwner();
					if (!own.status().workspace && kept.place) await own.selectWorkspace(kept.place);
					await own.inspect();
				}
			} else if (signsIn(kept.provider)) {
				await owner();
			}
			if (ticket === epoch && !suspended && !syncBlocked()) {
				automatic = true;
				if (!dueAt) schedule(1600);
			}
		})().catch(() => {}).finally(() => { waking = null; wearBox(); });
		return waking;
	}
	async function cloudflareSignatureTarget() {
		if (globalThis.__rapierSignatureCloudflareTarget) return globalThis.__rapierSignatureCloudflareTarget;
		if (!api()) return null;
		try {
			const kept = await readSaved();
			if (kept?.provider === 'cloudflare') {
				const res = await withOwner(own => typeof own?.cloudflareSignatureTarget === 'function' ? own.cloudflareSignatureTarget() : null);
				if (res?.endpoint && res?.accessToken) return res;
			}
			if (session && sessionProvider(session) === 'cloudflare' && typeof session.cloudflareSignatureTarget === 'function') {
				const res = await session.cloudflareSignatureTarget();
				if (res?.endpoint && res?.accessToken) return res;
			}
		} catch (_) {}
		return null;
	}
	async function icloudSignatureTarget() {
		if (globalThis.__rapierSignatureICloudTarget) {
			return typeof globalThis.__rapierSignatureICloudTarget === 'function'
				? await globalThis.__rapierSignatureICloudTarget()
				: globalThis.__rapierSignatureICloudTarget;
		}
		if (!api()) return null;
		try {
			const kept = await readSaved();
			if (kept?.provider === 'icloud') {
				const res = await withOwner(own => typeof own?.icloudSignatureTarget === 'function' ? own.icloudSignatureTarget() : null);
				if (res?.apiToken && res?.webAuthToken) return res;
			}
			if (session && sessionProvider(session) === 'icloud' && typeof session.icloudSignatureTarget === 'function') {
				const res = await session.icloudSignatureTarget();
				if (res?.apiToken && res?.webAuthToken) return res;
			}
			if (!kept && !environment().native && typeof _rapierNotesReady === 'function') {
				await _rapierNotesReady();
				if (_rapierNotesStore?.folder) {
					const own = providerOwner('icloud');
					try {
						const res = await own.icloudSignatureTarget();
						if (res?.apiToken && res?.webAuthToken) {
							providerId = 'icloud';
							session = own;
							return res;
						}
					} catch (_) {}
					try { await own.pause?.(); } catch (_) {}
				}
			}
		} catch (_) {}
		return null;
	}
	async function onedriveSignatureTarget() {
		if (globalThis.__rapierSignatureOneDriveTarget) {
			return typeof globalThis.__rapierSignatureOneDriveTarget === 'function'
				? await globalThis.__rapierSignatureOneDriveTarget()
				: globalThis.__rapierSignatureOneDriveTarget;
		}
		if (!api()) return null;
		try {
			const kept = await readSaved();
			if (kept?.provider === 'onedrive') {
				const res = await withOwner(own => typeof own?.onedriveSignatureTarget === 'function' ? own.onedriveSignatureTarget() : null);
				if (res?.accessToken) return res;
			}
			if (session && sessionProvider(session) === 'onedrive' && typeof session.onedriveSignatureTarget === 'function') {
				const res = await session.onedriveSignatureTarget();
				if (res?.accessToken) return res;
			}
		} catch (_) {}
		return null;
	}
	return Object.freeze({open, resume, consume, status: facts, changed, wake, syncNow, handoffLocal, pause, lock, noteConflicts, conflictFrom, keepVersion,
		coarseDevice, syncHistory, noteHistory, restoreHistoryMedia, removedNotes, restoreRemovedNote, cloudflareSignatureTarget, icloudSignatureTarget, onedriveSignatureTarget});
})();
if (typeof _rapierNotesSyncBoxWear === 'function') _rapierNotesSyncBoxWear();
