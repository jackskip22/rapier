// SPDX-License-Identifier: AGPL-3.0-only

const RAPIER_EMBED_SAVE_TIMEOUT = 15000;
const RAPIER_EMBED_FILENAME_MAX_CHARS = 255;
const _RAPIER_EMBED_LEDGER_LIMIT = 48;
const RAPIER_EMBED_KNOWN_TYPES = Object.freeze(new Set([
	'load', 'compare', 'save', 'close', 'save-ack', 'save-nack', 'close-decision', 'disconnect', 'theme',
]));

function _rapierEmbedCloseIcon(size) {
	const ns = 'http://www.w3.org/2000/svg';
	const svg = document.createElementNS(ns, 'svg');
	svg.setAttribute('xmlns', ns);
	svg.setAttribute('width', String(size));
	svg.setAttribute('height', String(size));
	svg.setAttribute('viewBox', '0 0 24 24');
	svg.setAttribute('fill', 'none');
	svg.setAttribute('stroke', 'currentColor');
	svg.setAttribute('stroke-width', '2');
	svg.setAttribute('stroke-linecap', 'round');
	svg.setAttribute('stroke-linejoin', 'round');
	svg.setAttribute('aria-hidden', 'true');
	for (const [x1, y1, x2, y2] of [['18', '6', '6', '18'], ['6', '6', '18', '18']]) {
		const line = document.createElementNS(ns, 'line');
		line.setAttribute('x1', x1);
		line.setAttribute('y1', y1);
		line.setAttribute('x2', x2);
		line.setAttribute('y2', y2);
		svg.appendChild(line);
	}
	return svg;
}

function _rapierEmbedMountChrome() {
	const refs = _rapierUi.refs;
	if (!refs) return;
	let status = document.getElementById('embed-status');
	if (!status) {
		status = document.createElement('div');
		status.className = 'embed-status';
		status.id = 'embed-status';
		status.setAttribute('role', 'status');
		status.setAttribute('aria-live', 'polite');
		status.hidden = true;
		const statusTitle = document.createElement('strong');
		statusTitle.id = 'embed-status-title';
		const statusDetail = document.createElement('span');
		statusDetail.id = 'embed-status-detail';
		status.append(statusTitle, statusDetail);
		const topBar = document.querySelector('.top-bar');
		if (topBar) topBar.before(status);
		else document.body.append(status);
	}
	refs.embedStatus = status;
	refs.embedStatusTitle = document.getElementById('embed-status-title');
	refs.embedStatusDetail = document.getElementById('embed-status-detail');

	let overlay = document.getElementById('embed-failure-overlay');
	if (!overlay) {
		overlay = document.createElement('dialog');
		overlay.className = 'settings-overlay restore-modal-overlay';
		overlay.id = 'embed-failure-overlay';
		overlay.inert = true;
		overlay.setAttribute('aria-hidden', 'true');
		overlay.setAttribute('role', 'alertdialog');
		overlay.setAttribute('aria-labelledby', 'embed-failure-title');

		const panel = document.createElement('div');
		panel.className = 'settings-panel rapier-pop';
		panel.setAttribute('style', 'max-width:420px; margin:auto;');

		const body = document.createElement('div');
		body.className = 'settings-panel__body';

		const titleRow = document.createElement('div');
		titleRow.className = 'navigator-title-row';

		const title = document.createElement('h2');
		title.id = 'embed-failure-title';
		title.className = 'settings-section__title';
		title.textContent = 'embed error';

		const dismiss = document.createElement('button');
		dismiss.type = 'button';
		dismiss.className = 'navigator-close';
		dismiss.id = 'embed-failure-dismiss';
		dismiss.dataset.action = 'embed-failure-dismiss';
		dismiss.setAttribute('aria-label', 'dismiss embed error');
		dismiss.appendChild(_rapierEmbedCloseIcon(22));

		titleRow.append(title, dismiss);

		const message = document.createElement('p');
		message.setAttribute('style', 'margin:0 0 var(--space-4);line-height:1.5');
		message.id = 'embed-failure-message';

		const actionRow = document.createElement('div');
		actionRow.className = 'settings-action-row';
		actionRow.setAttribute('data-pop-row', '');

		const makeBtn = (id, pop, action, label, hidden) => {
			const btn = document.createElement('button');
			btn.type = 'button';
			btn.className = 'settings-action-btn';
			btn.id = id;
			btn.dataset.pop = pop;
			btn.dataset.action = action;
			btn.setAttribute('data-pop', pop);
			btn.setAttribute('data-action', action);
			btn.hidden = hidden;
			btn.textContent = label;
			return btn;
		};

		const copyBtn = makeBtn('embed-failure-copy', 'affirm', 'embed-failure-copy', 'copy document', true);
		const retryBtn = makeBtn('embed-failure-retry', 'affirm', 'embed-failure-retry', 'retry', false);
		const keepBtn = makeBtn('embed-failure-keep', 'affirm', 'embed-failure-keep', 'keep editing', true);
		const closeAnywayBtn = makeBtn('embed-failure-close-anyway', 'destructive', 'embed-close-anyway', 'close anyway', true);

		actionRow.append(copyBtn, retryBtn, keepBtn, closeAnywayBtn);
		body.append(titleRow, message, actionRow);
		panel.append(body);
		overlay.append(panel);

		const anchor = document.getElementById('restore-modal-overlay');
		if (anchor) anchor.before(overlay);
		else document.body.append(overlay);
		if (typeof _rapierPopArrange === 'function') _rapierPopArrange(actionRow);
	}
	refs.embedFailureOverlay = overlay;
	refs.embedFailureTitle = document.getElementById('embed-failure-title');
	refs.embedFailureMessage = document.getElementById('embed-failure-message');
	refs.embedFailureDismiss = document.getElementById('embed-failure-dismiss');
	refs.embedFailureCopy = document.getElementById('embed-failure-copy');
	refs.embedFailureRetry = document.getElementById('embed-failure-retry');
	refs.embedFailureKeep = document.getElementById('embed-failure-keep');
	refs.embedFailureCloseAnyway = document.getElementById('embed-failure-close-anyway');
}

function _rapierEmbedMountRefused() {
	let refused = document.getElementById('embed-refused');
	if (!refused) {
		refused = document.createElement('div');
		refused.className = 'embed-refused';
		refused.id = 'embed-refused';
		refused.setAttribute('role', 'alert');
		const strong = document.createElement('strong');
		strong.textContent = 'Rapier can’t open in this frame.';
		const message = document.createElement('span');
		message.id = 'embed-refused-message';
		refused.append(strong, message);
		const topBar = document.querySelector('.top-bar');
		if (topBar) topBar.before(refused);
		else document.body.append(refused);
	} else if (typeof _rapierUiUnfold === 'function') {
		_rapierUiUnfold(refused);
	}
	const message = document.getElementById('embed-refused-message');
	if (message) {
		message.textContent = 'Another site put Rapier in its page without asking. '
			+ 'Rapier stays closed here, so nothing you write ends up where you can’t find it.';
	}
	refused.hidden = false;
}

function _rapierEmbedSavedSaid() {
	if (_rapierEmbedSameOriginParent(_rapierEmbed.hostOrigin)) return;
	const where = URL.parse(_rapierEmbed.hostOrigin)?.host || 'the host';
	showToast('Saved to ' + where);
	srAnnounce('Embedded document saved.');
}

function _rapierEmbedInstallFileOpen() {
	if (_rapierEmbed.fileOpen) return;
	_rapierEmbed.fileOpen = Object.assign(globalThis.RapierEmbedContract.createFilePicker({
		document,
		refusal() {
			if (!_rapierEmbed.connected || !_rapierEmbed.loaded) return 'open_disconnected';
			if (!_rapierEmbed.capabilities?.includes('open')) return 'open_not_granted';
			if (rapierHolds('host')) return 'open_read_only';
			if (_rapierEmbed.loading || _rapierEmbed.pendingSave || _rapierEmbed.pendingCloseId) return 'open_busy';
			if (!_rapierDocumentCommitAdmissionCurrent()) return 'open_not_settled';
			return '';
		},
		snapshot: () => ({port: _rapierEmbed.port, portGeneration: _rapierEmbed.portGeneration,
			baseRevision: _rapierEmbed.baseRevision, stamp: Object.freeze(_rapierMutationStamp())}),
		current: row => row.port === _rapierEmbed.port && row.portGeneration === _rapierEmbed.portGeneration &&
			row.baseRevision === _rapierEmbed.baseRevision && _rapierMutationStampIsCurrent(row.stamp),
		settle: () => _rapierSettlePendingDocumentChange(),
		post: (...args) => _rapierEmbedPost(...args),
		open: (file, row) => rapierOpenPlatformPayload({blob: file, name: file.name}, {embedOpen: row, expectedMutationStamp: row.stamp}),
		notify: code => showToast(code === 'open_stale' ? 'Document changed. Open the file again.' :
			code === 'open_read_only' ? 'This document is read-only.' : 'Can’t open a file here.', 'info'),
		error: error => showToast(_rapierDocumentReadError(error), 'error'),
	}), {
		async picture(file, name, options) {
			const row = options.embedOpen;
			if (!this.current(row)) return false;
			_rapierEmbedPictureLimit(file.size);
			const bytes = await _rapierReadImageFileBytes(file);
			row.controller.signal.throwIfAborted();
			const vector = _rapierIsVectorFile({name, type: file.type});
			if (vector) globalThis.RapierDrawCore?._rapierDrawReadRecipeFromSVGText(new TextDecoder('utf-8', {fatal: true}).decode(bytes));
			const assets = globalThis.RapierImageAssets;
			const asset = await assets.createAsset(bytes, null, vector ? {codec: 'image/svg+xml'} : {});
			row.controller.signal.throwIfAborted();
			_rapierEmbedPictureLimit(asset.byteLength);
			const raw = '![' + _rapierEscapeImageAlt(String(name || 'picture').replace(/\.[^.]*$/, '')) + '][' + asset.label + ']';
			const text = assets.appendAssetText(raw, asset).source;
			return this.commit({text, name: 'untitled.md'}, {...options, documentKind: 'markdown'});
		},
		async commit(payload, options) {
			const row = options.embedOpen;
			if (!this.current(row)) return false;
			const text = await RapierTextCodec.normalizeDocumentAsync(payload.text, payload.admittedBytes,
				{bomSeparated: typeof payload.bom === 'boolean', signal: options.work?.signal || row.controller.signal, yield: options.work?.yield, onProgress: options.work ? fraction => options.work.set(.1 + .05 * fraction) : null});
			if (new Blob([text]).size > _rapierEmbed.settings.limits.documentBytes) {
				showToast('File too large for this editor.', 'error'); return false;
			}
			const settled = await _rapierWithSettledExternalDocument(() => this.current(row) ? _rapierSourceText() : null, {quiet: true});
			if (!settled.settled || settled.value === null || !this.current(row)) return false;
			const before = settled.value, name = String(payload.name || 'opened.md');
			const kind = options.documentKind || _classifyDocKind(name);
			row.committing = true;
			try {
				const context = {actor: {kind: 'human', id: 'local'}, transport: 'platform', operation: 'document.open_file'};
				await _rapierWithCompoundTransaction(context, async compound => {
					row.controller.signal.throwIfAborted();
					options.work?.signal.throwIfAborted();
					if (!_rapierMutationStampIsCurrent(row.stamp)) throw new Error('open_stale');
					const splices = before === text ? [] : [{pos: 0, removed: before, inserted: text}];
					const metadata = RapierLedger._rapierMetadataDelta(_rapierDocumentMetadata(), {filename: name, docKind: kind});
					if ((splices.length || metadata) && !_rapierCommitSplices(splices, {navigation: false, metadata}))
						throw new Error('open_source_invalid');
					const loaded = await rapierLoad(text, name, {sameDocument: true, preserveHistory: true,
						documentKind: kind, mutationOwner: compound, signal: row.controller.signal, work: options.work, deferFlush: true, returnReceipt: true});
					if (!loaded || !_rapierLoadReceiptIsCurrent(loaded) || row.port !== _rapierEmbed.port ||
						row.portGeneration !== _rapierEmbed.portGeneration || row.baseRevision !== _rapierEmbed.baseRevision || !_rapierEmbed.connected)
						throw new Error('open_stale');
					rapier.document.bom = payload.bom === true;
					rapier.document.encoding = payload.encoding === 'windows-1252' ? 'windows-1252' : 'utf-8';
					_bumpDocGeneration();
				}, {signal: row.controller.signal});
				rapier.document.bom = payload.bom === true;
				rapier.document.encoding = payload.encoding === 'windows-1252' ? 'windows-1252' : 'utf-8';
				_rapierEmbed.stateSignature = '';
				_rapierEmbedNotify();
				rapierSetMode('read');
				try { await rapierFlushDirty({snapshot: true, durable: true}); } catch (_) {}
				return true;
			} finally { row.committing = false; }
		},
	});
}

function renderEmbedChrome() {
	const refs = _rapierUi.refs;
	if (!refs) return;
	if (_rapierEmbed.active && (!refs.embedStatus || !refs.embedFailureOverlay)) _rapierEmbedMountChrome();
	if (refs.embedStatus) {
		refs.embedStatus.hidden = !(_rapierEmbed.active && !_rapierEmbed.loaded && !_rapierUi.embedFailure.open);
		const elsewhere = _rapierEmbed.connected && _rapierEmbed.openElsewhere;
		refs.embedStatusTitle.textContent = elsewhere ? 'open in another tab' : _rapierEmbed.connected
			? 'waiting for document' : 'connecting to host';
		refs.embedStatusDetail.textContent = elsewhere ? 'Close the other tab, then reload this one.' : _rapierEmbed.connected
			? 'The host is connected but hasn’t sent a document yet.'
			: 'Rapier will open when the host connection is ready.';
	}
	refs.embedSave.disabled = !_rapierEmbed.connected || !!_rapierEmbed.pendingSave;
	refs.embedSave.setAttribute('aria-label',
		_rapierEmbed.pendingSave ? 'saving to host' : 'save to host');
	renderVisibleSurfaces();
	if (refs.embedFailureOverlay) renderEmbedFailure();
	renderSettings();
	_rapierWebMcpSync();
}

function renderEmbedFailure() {
	const refs = _rapierUi.refs;
	if (!refs || !refs.embedFailureOverlay) return;
	const failure = _rapierUi.embedFailure;
	const purpose = failure.purpose;
	const denied = purpose === 'close-denied' || purpose === 'save-denied' || purpose === 'waiting';
	refs.embedFailureTitle.textContent = purpose === 'connection' ? 'host unavailable'
		: purpose === 'waiting' ? 'host not connected'
		: purpose === 'close-denied' ? 'close not granted'
		: purpose === 'save-denied' ? 'save not granted'
		: purpose === 'save-late' ? 'save not confirmed yet'
		: purpose.includes('conflict') ? 'save conflict'
		: purpose === 'save' ? 'save not confirmed' : 'close not confirmed';
	refs.embedFailureMessage.textContent = failure.message ||
		'The host didn’t confirm the save. Your document stays open.';
	refs.embedFailureDismiss.hidden = purpose === 'connection' && !_rapierEmbed.loaded;
	refs.embedFailureCopy.hidden = !_rapierEmbed.loaded;
	refs.embedFailureRetry.hidden = purpose.includes('conflict') || denied;
	refs.embedFailureRetry.textContent = purpose === 'connection' ? 'reconnect' : 'retry';
	refs.embedFailureKeep.hidden = !purpose.includes('conflict') && !denied && purpose !== 'save-late';
	refs.embedFailureCloseAnyway.hidden =
		!(purpose === 'close' || purpose === 'close-save' || purpose === 'close-conflict'
			|| (purpose === 'save-late' && !!_rapierEmbed.pendingSave?.closeAfter));
	if (failure.open && (purpose === 'save' || purpose === 'save-late')) {
		const overlay = refs.embedFailureOverlay;
		_rapierUiRaise(overlay);
		if (!overlay._rapierOutsideTap) {
			let fromBackdrop = false;
			overlay._rapierOutsideTap = true;
			overlay.addEventListener('pointerdown', event => { fromBackdrop = event.target === overlay; });
			overlay.addEventListener('click', event => { if (event.target === overlay && fromBackdrop) { fromBackdrop = false; rapierEmbedDismissFailure(); } });
		}
	}
	else if (failure.open) openDialog(refs.embedFailureOverlay, { panel: '.settings-panel' });
	else closeDialog(refs.embedFailureOverlay);
}

function _rapierEmbedNotify(extra) {
	const state = Object.assign({
		failure: false, purpose: _rapierEmbed.failurePurpose, message: '',
	}, extra || {});
	_rapierUi.embedFailure.open = !!state.failure;
	_rapierUi.embedFailure.purpose = state.purpose || 'save';
	_rapierUi.embedFailure.message = state.message || '';
	renderFilename();
	renderReadAloud();
	renderEmbedChrome();
	_rapierEmbedPublishState();
}
function _rapierEmbedValidRequestId(value) {
	return typeof value === 'string' && value.length > 0 && value.length <= 256;
}
function _rapierEmbedValidRevision(value) {
	return (typeof value === 'string' && value.length > 0 && value.length <= 256)
		|| (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0);
}
function _rapierEmbedEnvelope(type, payload, requestId) {
	return {
		sessionId: _rapierEmbed.sessionId,
		documentId: _rapierEmbed.documentId,
		baseRevision: _rapierEmbed.baseRevision,
		requestId: requestId || null,
		type,
		payload: payload || {},
	};
}
function _rapierEmbedPost(type, payload, requestId, baseRevision) {
	const required = type === 'save-request' ? 'read' : type === 'document-state' ? 'changes'
		: type === 'asset-request' ? 'assets'
		: ['open-request', 'open-cancel'].includes(type) ? 'open'
		: ['close-request', 'close-ready'].includes(type) ? 'close' : null;
	if (required && !_rapierEmbed.capabilities?.includes(required)) return false;
	if (!_rapierEmbed.port || !_rapierEmbed.connected) return false;
	try {
		const envelope = _rapierEmbedEnvelope(type, payload, requestId);
		if (baseRevision !== undefined) envelope.baseRevision = baseRevision;
		_rapierEmbed.port.postMessage(envelope); return true;
	}
	catch (_) { return false; }
}
function _rapierEmbedValidEnvelope(data) {
	const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
		&& [Object.prototype, null].includes(Object.getPrototypeOf(value));
	return record(data) && data.sessionId === _rapierEmbed.sessionId
		&& data.documentId === _rapierEmbed.documentId
		&& typeof data.type === 'string' && data.type.length > 0 && data.type.length <= 64
		&& _rapierEmbedValidRequestId(data.requestId)
		&& (data.payload === undefined || record(data.payload))
		&& (data.baseRevision === undefined || data.baseRevision === null || _rapierEmbedValidRevision(data.baseRevision))
		&& Object.keys(data).every(key => ['sessionId', 'documentId', 'requestId', 'type', 'payload', 'baseRevision'].includes(key));
}
function _rapierEmbedConnectionIdentityAllowed(
	loaded,
	currentSessionId,
	currentDocumentId,
	nextSessionId,
	nextDocumentId
) {
	return loaded !== true || (
		nextSessionId === currentSessionId && nextDocumentId === currentDocumentId
	);
}
function _rapierEmbedStateNow() {
	return {
		loaded: _rapierEmbed.loaded,
		dirty: _rapierEmbed.loaded && _rapierIsDirty(),
		saving: !!_rapierEmbed.pendingSave,
		closing: !!_rapierEmbed.pendingCloseId,
		readOnly: rapierHolds('host'),
		filename: String(rapier.document.filename || ''),
		docKind: String(rapier.document.docKind || ''),
	};
}
function _rapierEmbedPublishState() {
	_rapierEmbed.fileOpen?.check();
	if (!_rapierEmbed.connected || !_rapierEmbed.capabilities?.includes('changes')) { _rapierEmbed.stateSignature = ''; return; }
	const state = _rapierEmbedStateNow();
	const signature = JSON.stringify(state);
	if (signature === _rapierEmbed.stateSignature) return;
	if (_rapierEmbedPost('document-state', state)) _rapierEmbed.stateSignature = signature;
}
function _rapierEmbedDraftKey() {
	return RapierStorage.embedDraftPrefix + encodeURIComponent(_rapierEmbed.hostOrigin) + ':'
		+ encodeURIComponent(_rapierEmbed.documentId) + ':'
		+ encodeURIComponent(_rapierEmbed.sessionId) + ':canonical';
}
function _rapierEmbedDraftStorage() {
	try { return window.sessionStorage; } catch (_) { return null; }
}
function _rapierEmbedDraftManifest(value) {
	const draft = value && typeof value === 'object' ? value : {};
	return JSON.stringify([draft.integritySchema, draft.baseRevision, draft.content, draft.filename, draft.docKind,
		draft.generation, draft.savedGeneration, draft.savedBaseline, draft.nextBlockId, draft.segmentIdentity, draft.timestamp, draft.ledger?.sha256]);
}
function _rapierEmbedDraftUnavailable() {
	return Object.assign(new Error('Embedded document history is unavailable. The stored recovery is retained.'), {code: 'history_unavailable'});
}
function _rapierEmbedReadDraft(revision = _rapierEmbed.baseRevision) {
	const storage = _rapierEmbedDraftStorage();
	if (!storage) throw _rapierEmbedDraftUnavailable();
	try {
		const raw = storage.getItem(_rapierEmbedDraftKey());
		if (raw == null) return null;
		const value = JSON.parse(raw);
		if (!value || value.integritySchema !== 2 || !_rapierEmbedValidRevision(value.baseRevision) ||
				(revision != null && value.baseRevision !== revision) || typeof value.content !== 'string' ||
				typeof value.filename !== 'string' || value.filename.length > RAPIER_EMBED_FILENAME_MAX_CHARS ||
				!_rapierDocumentNameIsAdmissible(value.filename) || !['markdown','text','code'].includes(value.docKind) ||
				!Number.isSafeInteger(value.generation) || value.generation < 0 ||
				!(value.savedGeneration === null || Number.isSafeInteger(value.savedGeneration) && value.savedGeneration >= -1) ||
				!_rapierSavedBaselineValid(value.savedBaseline) ||
				!Number.isSafeInteger(value.nextBlockId) || value.nextBlockId < 1 ||
				!_rapierSegmentIdentity(value.segmentIdentity, value.nextBlockId) ||
				!Number.isSafeInteger(value.timestamp) || value.timestamp <= 0 ||
				!_rapierIntegrityMatches(value.integrity, _rapierEmbedDraftManifest(value))) throw _rapierEmbedDraftUnavailable();
		RapierLedger.readLedger(value.ledger, value.content, {filename: value.filename, docKind: value.docKind});
		RapierLedger.historyEnvelope(value.ledger, value.segmentIdentity);
		return value;
	} catch (_) { throw _rapierEmbedDraftUnavailable(); }
}
function _rapierEmbedStoreDraft(snapshot, capturedKey = null, revision = _rapierEmbed.baseRevision, ledger = null, expectedRevision = revision) {
	if (!snapshot || typeof snapshot.canonicalText !== 'string' || !_rapierSavedBaselineValid(snapshot.savedBaseline)) return false;
	const key = capturedKey || _rapierEmbedDraftKey(), storage = _rapierEmbedDraftStorage();
	if (!storage || key !== _rapierEmbedDraftKey()) return false;
	try {
		const previous = _rapierEmbedReadDraft(null);
		ledger = ledger || snapshot.carriedLedger || _rapierEmbedCaptureLedger(snapshot);
		const metadata = {filename: snapshot.filename, docKind: snapshot.docKind};
		if (!globalThis.RapierRecoveryWorker.preparedLedger(ledger, snapshot.canonicalText, metadata)) RapierLedger.readLedger(ledger, snapshot.canonicalText, metadata);
		const draftRevision = expectedRevision === _rapierEmbed.baseRevision ? _rapierEmbed.draftBaseRevision ?? expectedRevision : expectedRevision;
		if (previous && (previous.baseRevision !== draftRevision || previous.ledger.documentAuthority !== ledger.documentAuthority ||
				previous.generation > snapshot.generation || previous.ledger.head.revision > ledger.head.revision ||
				previous.ledger.head.revision === ledger.head.revision && previous.ledger.sha256 !== ledger.sha256)) return false;
		const record = {integritySchema: 2, baseRevision: revision, content: snapshot.canonicalText,
			filename: snapshot.filename, docKind: snapshot.docKind, ledger,
			generation: snapshot.generation, savedGeneration: snapshot.savedGeneration,
			savedBaseline: _rapierSavedBaseline(snapshot.savedBaseline),
			nextBlockId: snapshot.nextBlockId, segmentIdentity: snapshot.segmentIdentity, timestamp: Date.now()};
		record.integrity = _rapierTextIntegrity(_rapierEmbedDraftManifest(record));
		storage.setItem(key, JSON.stringify(record));
		_rapierEmbed.draftBaseRevision = revision;
		return true;
	} catch (_) { _rapierWarnPersistenceFailure(); return false; }
}
function _rapierEmbedSentSaveKey() {
	return _rapierEmbedDraftKey() + ':sent';
}
function _rapierEmbedSentSaveManifest(value) {
	const save = value && typeof value === 'object' ? value : {};
	return JSON.stringify([save.integritySchema, save.requestId, save.baseRevision, save.generation,
		save.documentRevision, save.documentAuthority, save.sourceContentId, save.filename, save.docKind]);
}
function _rapierEmbedStoreSentSave(record) {
	if (!record || !_rapierEmbedValidRequestId(record.requestId) || !_rapierEmbedValidRevision(record.baseRevision)) return false;
	const storage = _rapierEmbedDraftStorage();
	if (!storage || typeof record.sourceContentId !== 'string' || !record.sourceContentId) return false;
	try {
		const entry = {
			integritySchema: 2,
			requestId: String(record.requestId),
			baseRevision: record.baseRevision,
			generation: Number(record.generation || 0),
			documentRevision: Number(record.documentRevision || 0),
			documentAuthority: String(record.documentAuthority || ''),
			sourceContentId: record.sourceContentId,
			filename: String(record.payload?.filename || ''),
			docKind: String(record.payload?.docKind || ''),
		};
		if (!entry.documentAuthority || !Number.isSafeInteger(entry.generation) || entry.generation < 0 ||
				!Number.isSafeInteger(entry.documentRevision) || entry.documentRevision < 0 ||
				!['markdown', 'text', 'code'].includes(entry.docKind)) return false;
		entry.integrity = _rapierTextIntegrity(_rapierEmbedSentSaveManifest(entry));
		storage.setItem(_rapierEmbedSentSaveKey(), JSON.stringify(entry));
		return true;
	} catch (_) { return false; }
}
function _rapierEmbedReadSentSave(draft) {
	if (!draft) return null;
	const storage = _rapierEmbedDraftStorage();
	if (!storage) return null;
	try {
		const raw = storage.getItem(_rapierEmbedSentSaveKey());
		if (raw == null) return null;
		const value = JSON.parse(raw);
		if (!value || value.integritySchema !== 2 || !_rapierEmbedValidRequestId(value.requestId) ||
				!_rapierEmbedValidRevision(value.baseRevision) || value.baseRevision !== draft.baseRevision ||
				!Number.isSafeInteger(value.generation) || value.generation < 0 ||
				!Number.isSafeInteger(value.documentRevision) || value.documentRevision < 0 ||
				typeof value.documentAuthority !== 'string' || value.documentAuthority !== draft.ledger?.documentAuthority ||
				typeof value.sourceContentId !== 'string' || !value.sourceContentId ||
				typeof value.filename !== 'string' || !['markdown', 'text', 'code'].includes(value.docKind) ||
				!_rapierIntegrityMatches(value.integrity, _rapierEmbedSentSaveManifest(value))) return null;
		return value;
	} catch (_) { return null; }
}
function _rapierEmbedClearSentSave(requestId = null) {
	const storage = _rapierEmbedDraftStorage();
	if (!storage) return;
	try {
		const key = _rapierEmbedSentSaveKey();
		if (requestId == null || JSON.parse(storage.getItem(key))?.requestId === requestId) storage.removeItem(key);
	} catch (_) {}
}
function _rapierEmbedAdoptSentSave(draft, revision, savedBaseline) {
	const sent = _rapierEmbedReadSentSave(draft);
	if (!sent || revision === draft.baseRevision || !savedBaseline) return null;
	if (sent.sourceContentId !== savedBaseline.contentId ||
			!_rapierSameDocumentMetadata({filename: sent.filename, docKind: sent.docKind}, savedBaseline.metadata)) return null;
	return {...draft, baseRevision: revision, savedGeneration: sent.generation, savedBaseline};
}
function _rapierEmbedKeepAdoptedDraft(draft) {
	const storage = _rapierEmbedDraftStorage();
	if (!storage || !draft) return false;
	try {
		const next = {...draft, timestamp: Date.now()};
		next.integrity = _rapierTextIntegrity(_rapierEmbedDraftManifest(next));
		storage.setItem(_rapierEmbedDraftKey(), JSON.stringify(next));
		_rapierEmbed.draftBaseRevision = draft.baseRevision;
		return true;
	} catch (_) { return false; }
}
function _rapierEmbedClearDraft(revision) {
	_rapierEmbed.discarded = Object.freeze(_rapierMutationStamp());
	_rapierEmbedClearSentSave();
	try {
		const storage = _rapierEmbedDraftStorage(), key = _rapierEmbedDraftKey();
		if (JSON.parse(storage.getItem(key))?.baseRevision === revision) storage.removeItem(key);
	} catch (_) {}
}
function _rapierEmbedSaveCompletion() {
	const { promise, resolve: settle } = Promise.withResolvers();
	const state = {
		settled: false,
		promise,
		resolve(value) {
			if (state.settled) return false;
			state.settled = true;
			settle(Object.freeze({ ...(value || {}) }));
			return true;
		},
	};
	return state;
}
function _rapierEmbedSettleSave(record, value) {
	return !!(record && record.completion && record.completion.resolve(value));
}
async function _rapierEmbedAwaitSave(record, signal) {
	if (!record || !record.completion) return null;
	if (signal && typeof signal.throwIfAborted === 'function') signal.throwIfAborted();
	if (!signal || typeof signal.addEventListener !== 'function') return record.completion.promise;
	return new Promise((resolve, reject) => {
		let settled = false;
		const finish = callback => value => {
			if (settled) return;
			settled = true;
			try { signal.removeEventListener('abort', aborted); } catch (_) {}
			callback(value);
		};
		const completed = finish(resolve);
		const failed = finish(reject);
		const aborted = () => failed(signal.reason || new DOMException('The save was canceled.', 'AbortError'));
		signal.addEventListener('abort', aborted, { once: true });
		record.completion.promise.then(completed, failed);
		if (signal.aborted) aborted();
	});
}
function _rapierEmbedFailure(message, failedSave, purpose, saveResult) {
	const pending = failedSave || _rapierEmbed.pendingSave;
	if (pending && pending.timer) clearTimeout(pending.timer);
	if (pending) {
		_rapierEmbedSettleSave(pending, {
			outcome: String(saveResult && saveResult.outcome || 'failed'),
			reason: String(saveResult && saveResult.reason || 'host-save-unconfirmed'),
			requestId: String(pending.requestId || ''),
		});
	}
	if (pending) _rapierEmbed.lastFailedSave = pending;
	_rapierEmbed.pendingSave = null;
	_rapierEmbed.saveAgain = false;
	if (!pending || !pending.closeAfter) _rapierEmbed.queuedSaveOptions = null;
	clearTimeout(_rapierEmbed.closeTimer);
	_rapierEmbed.closeTimer = null;
	_rapierEmbed.failurePurpose = purpose
		|| (pending && pending.closeAfter ? 'close-save' : (_rapierEmbed.pendingCloseId ? 'close' : 'save'));
	_rapierEmbedNotify({
		failure: true,
		purpose: _rapierEmbed.failurePurpose,
		message: message || 'The host did not confirm a durable save.',
	});
	srAnnounce(_rapierEmbed.failurePurpose === 'connection'
		? 'Embedded host connection unavailable.'
		: (_rapierEmbed.failurePurpose === 'save' ? 'Save failed in embedded mode.' : 'Close failed in embedded mode.'));
}

function _rapierEmbedCanonicalJson(value, seen) {
	if (value === undefined) return 'null';
	if (value === null || typeof value !== 'object') {
		try { return JSON.stringify(value); } catch (_) { return '"\\u0000unserializable"'; }
	}
	const marks = seen || new Set();
	if (marks.has(value)) return '"\\u0000cycle"';
	marks.add(value);
	try {
		if (Array.isArray(value)) {
			return '[' + value.map(item => _rapierEmbedCanonicalJson(item, marks)).join(',') + ']';
		}
		return '{' + Object.keys(value).sort().map(key =>
			JSON.stringify(key) + ':' + _rapierEmbedCanonicalJson(value[key], marks)).join(',') + '}';
	} finally { marks.delete(value); }
}

function _rapierEmbedRequestDigest(kind, data) {
	return JSON.stringify([String(kind),
		data && data.baseRevision == null ? '' : String(data.baseRevision)]) +
		_rapierEmbedCanonicalJson(data && data.payload);
}

function _rapierEmbedLedgerAdmit(kind, data) {
	const ledger = _rapierEmbed.requestLedger;
	const digest = _rapierEmbedRequestDigest(kind, data);
	const found = ledger.get(data.requestId);
	if (found) {
		if (found.digest !== digest) return { outcome: 'conflict' };
		return { outcome: found.state === 'pending' ? 'join' : 'replay', entry: found };
	}
	const { promise, resolve: settle } = Promise.withResolvers();
	const entry = { digest, state: 'pending', type: null, payload: null, settle, promise };

	while (ledger.size >= _RAPIER_EMBED_LEDGER_LIMIT) {
		let evicted = false;
		for (const [id, record] of ledger) {
			if (record.state === 'pending') continue;
			ledger.delete(id);
			evicted = true;
			break;
		}
		if (!evicted) return { outcome: 'saturated' };
	}
	ledger.set(data.requestId, entry);
	return { outcome: 'new', entry };
}

function _rapierEmbedLedgerSettle(entry, type, payload) {
	if (!entry || entry.state !== 'pending') return;
	entry.state = 'settled';
	entry.type = type;
	entry.payload = payload;
	if (entry.settle) entry.settle(entry);
	entry.settle = null;
}
async function _rapierEmbedLoad(data) {
	await _rapierEmbedLedgered('load', data, _rapierEmbedLoadRun);
}

async function _rapierEmbedLedgered(kind, data, run) {
	if (!_rapierEmbedValidRequestId(data.requestId)) return;
	const admitted = _rapierEmbedLedgerAdmit(kind, data);
	if (admitted.outcome === 'conflict') {
		_rapierEmbedPost('protocol-error',
			{ code: 'request_conflict', reason: kind + ' reused a request id with a different payload' }, data.requestId);
		return;
	}
	if (admitted.outcome === 'saturated') {
		_rapierEmbedPost('protocol-error',
			{ code: 'busy', reason: kind + ' arrived while every request this connection remembers is still pending' },
			data.requestId);
		return;
	}
	if (admitted.outcome === 'replay' || admitted.outcome === 'join') {
		const answered = admitted.outcome === 'replay' ? admitted.entry : await admitted.entry.promise;
		if (answered && answered.type) _rapierEmbedPost(answered.type, answered.payload, data.requestId);
		return;
	}
	const entry = admitted.entry;
	const respond = (type, payload) => {
		_rapierEmbedLedgerSettle(entry, type, payload);
		_rapierEmbedPost(type, payload, data.requestId);
	};
	try {
		await run(data, respond);
	} finally {
		_rapierEmbedLedgerSettle(entry, null, null);
	}
}

function _rapierEmbedScreenReleased() {
	return document.body.classList.contains('rapier-first-ready') || document.body.classList.contains('rapier-boot-failed');
}
function _rapierEmbedWhenScreenReleased(limitMs = 60000) {
	if (_rapierEmbedScreenReleased()) return Promise.resolve();
	return new Promise(resolve => {
		const done = () => { observer.disconnect(); clearTimeout(limit); resolve(); };
		const observer = new MutationObserver(() => { if (_rapierEmbedScreenReleased()) done(); });
		const limit = setTimeout(done, limitMs);
		observer.observe(document.body, {attributes: true, attributeFilter: ['class']});
		if (_rapierEmbedScreenReleased()) done();
	});
}

async function _rapierEmbedLoadRun(data, respond) {
	if (_rapierEmbed.loading) {
		respond('load-nack', {code: 'load_busy', reason: 'another document is still loading'});
		return;
	}
	if (_rapierEmbed.pendingSave || _rapierEmbed.pendingCloseId) {
		respond('load-nack', {code: 'save_pending', reason: 'a save or close transaction is still pending'});
		return;
	}
	const payload = data.payload || {};
	const revision = payload.revision == null ? data.baseRevision : payload.revision;
	if (typeof payload.content !== 'string' || !_rapierEmbedValidRevision(revision)) {
		respond('load-nack', {code: 'invalid_payload', reason: 'invalid document payload'});
		return;
	}
	const documentLimit = _rapierEmbed.settings?.limits.documentBytes || RapierTextCodec.maxDocumentBytes;
	if (new Blob([payload.content]).size > documentLimit) {
		respond('load-nack', {code: 'document_too_large', limit: documentLimit}); return;
	}
	if (_rapierEmbed.active && await window.RapierDocumentClaim?.hold({key: 'embed:' + encodeURIComponent(_rapierEmbed.sessionId) + ':' + encodeURIComponent(_rapierEmbed.documentId)}) === false) {
		_rapierEmbed.openElsewhere = true; _rapierEmbedNotify();
		respond('load-nack', {code: 'document_open_elsewhere', reason: 'another editor already has this session and document'}); return;
	}
	let admittedContent;
	try { admittedContent = RapierTextCodec.normalizeProtocol(payload.content); }
	catch (error) {
		respond('load-nack', {code: 'invalid_payload', reason: /plain UTF-8/.test(error?.message) ? 'the document holds a NUL or a lone surrogate, which plain text cannot' : 'invalid document payload'});
		return;
	}

	const filename = typeof payload.filename === 'string' && payload.filename.trim()
		? payload.filename : 'document.md';
	if (filename.length > RAPIER_EMBED_FILENAME_MAX_CHARS ||
			!_rapierDocumentNameIsAdmissible(filename)) {
		respond('load-nack', {code: 'invalid_filename', reason: 'invalid document filename'});
		return;
	}

	if (payload.readOnly != null && typeof payload.readOnly !== 'boolean') {
		respond('load-nack', {code: 'invalid_payload', reason: 'invalid document permission'});
		return;
	}
	const readOnly = payload.readOnly === true;
	let pictureBase;
	try { pictureBase = globalThis.RapierEmbedContract.pictureBase(payload.baseUrl); }
	catch (error) { respond('load-nack', {code: error.code, reason: error.message}); return; }

	const operation = ++_rapierEmbed.loadToken;
	const previousPictureBase = globalThis.RapierEmbedPictureBase;
	let committed = false;
	const restorePictureBase = () => {
		if (!committed && globalThis.RapierEmbedPictureBase === pictureBase) globalThis.RapierEmbedPictureBase = previousPictureBase;
	};
	_rapierEmbed.loading = true;
	_rapierEmbed.fileOpen?.cancel('open_stale');
	_rapierEmbed.assets?.cancel('asset_stale');
	_rapierEmbedNotify();
	try {
		const admission = await _rapierWithSettledExternalDocument(() => ({
			dirty: _rapierEmbed.loaded && _rapierIsDirty(),
			stamp: Object.freeze(_rapierMutationStamp()),
			view: _rapierEmbed.loaded && filename === String(rapier.document.filename || '') ? _rapierCaptureViewContinuity() : null,
		}), { quiet: true });
		if (operation !== _rapierEmbed.loadToken) return;
		if (!admission.settled) {
			respond('load-nack', {code: 'edit_pending', reason: 'the current document edit is still finishing'});
			return;
		}
		if (admission.value.dirty) {
			respond('load-nack', {code: 'unsaved_changes', reason: 'unsaved changes are already open'});
			return;
		}
		const transitionGuard = admission.value.stamp;
		let content = admittedContent;
		const admittedSource = _rapierCreateSourceStore(admittedContent);
		const savedBaseline = {rootId: admittedSource.rootId, contentId: admittedSource.contentId,
			metadata: {filename, docKind: _classifyDocKind(filename)}};
		let recoveredDraft = false;
		let draft = _rapierEmbedReadDraft(null);
		let adoptedSentSave = null;
		if (draft && !(draft.baseRevision === revision && draft.savedBaseline?.contentId === savedBaseline.contentId &&
				_rapierSameDocumentMetadata(draft.savedBaseline?.metadata, savedBaseline.metadata))) {
			adoptedSentSave = _rapierEmbedAdoptSentSave(draft, revision, savedBaseline);
			if (adoptedSentSave) draft = adoptedSentSave;
			else {
				const unsaved = _rapierDirtyMarkOwner.differs(draft.ledger.head.root, {filename: draft.filename, docKind: draft.docKind},
					draft.savedBaseline, RapierSourceStore.contentIdOf(draft.content));
				if (unsaved) {
					respond('load-nack', {code: 'draft_retained', reason: 'unsaved edits from another revision are retained; discard or save them first'});
					return;
				}
				try { _rapierEmbedDraftStorage().removeItem(_rapierEmbedDraftKey()); } catch (_) {}
				draft = null;
			}
		}
		if (draft) {
			content = draft.content;
			recoveredDraft = _rapierDirtyMarkOwner.differs(draft.ledger.head.root,
				{filename: draft.filename, docKind: draft.docKind}, savedBaseline, RapierSourceStore.contentIdOf(content));
			if (adoptedSentSave && !recoveredDraft) {
				try { _rapierEmbedDraftStorage()?.removeItem(_rapierEmbedDraftKey()); } catch (_) {}
			} else if (adoptedSentSave) _rapierEmbedKeepAdoptedDraft(draft);
		}

		globalThis.RapierEmbedPictureBase = pictureBase;
		const loaded = await rapierLoad(content, draft ? draft.filename : filename, {
			restore: true,
			embed: true,
			bom: payload.content.charCodeAt(0) === 0xFEFF,
			...(admission.value.view && !draft ? {documentAuthority: String(rapier.identity.authority || '')} : {}),
			...(draft ? {carriedLedger: draft.ledger, documentAuthority: draft.ledger.documentAuthority, documentKind: draft.docKind} : {}),
			expectedMutationStamp: transitionGuard,
			restoredRevisionState: {
				generation: draft ? draft.generation : 0,
				documentRevision: draft ? draft.ledger.head.revision : 0,
				savedGeneration: draft ? draft.savedGeneration : 0,
				savedBaseline,
				nextBlockId: draft ? draft.nextBlockId : 1,
				segmentIdentity: draft ? draft.segmentIdentity : [],
			},
			returnReceipt: true,
		});
		if (loaded) committed = true;
		else restorePictureBase();
		if (operation !== _rapierEmbed.loadToken) return;
		if (!loaded) {
			respond('load-nack', {code: 'load_superseded', reason: 'the current document changed before the host load committed'});
			return;
		}
		if (!_rapierLoadReceiptIsCurrent(loaded)) {
			respond('load-nack', {code: 'load_superseded', reason: 'a newer document replaced the host load'});
			return;
		}

		const marked = await _markSavedGeneration(draft ? draft.savedGeneration ?? -1 : 0, false, admittedContent, loaded.documentRevision, filename, {
			expectedEpoch: loaded.epoch,
			expectedAuthority: loaded.authority,
			sourceRootId: savedBaseline.rootId,
			sourceContentId: savedBaseline.contentId,
			savedDocKind: savedBaseline.metadata.docKind,
		});
		if (operation !== _rapierEmbed.loadToken) return;
		if (!marked || !_rapierLoadReceiptIsCurrent(loaded)) {
			respond('load-nack', {code: 'load_superseded', reason: 'a newer document replaced the host load'});
			return;
		}

		_rapierEmbed.baseRevision = revision;
		_rapierEmbed.draftBaseRevision = revision;
		_rapierEmbed.title = typeof payload.title === 'string' && payload.title.trim()
			? payload.title.trim().slice(0, 240) : filename;
		_rapierEmbed.loaded = true;
		rapierHold('host', readOnly);

		rapierSetReadOnly(!!RapierPreferences.read('readOnly'));
		if (!(admission.value.view && !draft && _rapierRestoreViewContinuity(admission.value.view))) rapierSetMode('read');
		if (recoveredDraft) showToast('Unsaved draft restored', 'info');
		await _rapierEmbedWhenScreenReleased();
		if (operation !== _rapierEmbed.loadToken) return;
		if (!document.body.classList.contains('rapier-first-ready')) {
			respond('load-nack', {code: 'load_failed', reason: 'the editor did not finish starting'});
			return;
		}
		_rapierEmbedClearSentSave();
		respond('load-ack', { revision: _rapierEmbed.baseRevision, recoveredDraft, readOnly });
	} catch (error) {
		console.warn('[rapier-embed] document load failed', error);
		restorePictureBase();
		respond('load-nack', error?.code === 'history_unavailable'
			? {code: 'history_unavailable', reason: 'stored document history is unavailable and retained'}
			: {code: 'load_failed', reason: 'document could not be loaded'});
	} finally {
		if (operation === _rapierEmbed.loadToken) {
			_rapierEmbed.loading = false;
			_rapierEmbedNotify();
		}
	}
}
async function _rapierEmbedCompare(data) {
	await _rapierEmbedLedgered('compare', data, _rapierEmbedCompareRun);
}

async function _rapierEmbedCompareRun(data, respond) {
	if (!_rapierEmbed.loaded) {
		respond('compare-nack', { reason: 'no document is open' });
		return;
	}
	const payload = data.payload || {};
	if (typeof payload.content !== 'string') {
		respond('compare-nack', { reason: 'invalid comparison payload' });
		return;
	}
	const documentLimit = _rapierEmbed.settings?.limits.documentBytes || RapierTextCodec.maxDocumentBytes;
	if (new Blob([payload.content]).size > documentLimit) {
		respond('compare-nack', {code: 'document_too_large', limit: documentLimit}); return;
	}
	let admittedContent;
	try { admittedContent = RapierTextCodec.normalizeProtocol(payload.content); }
	catch (_) {
		respond('compare-nack', { reason: 'invalid comparison payload' });
		return;
	}
	const filename = typeof payload.filename === 'string' && payload.filename.trim()
		? payload.filename : 'comparison.md';
	if (filename.length > RAPIER_EMBED_FILENAME_MAX_CHARS ||
			!_rapierDocumentNameIsAdmissible(filename)) {
		respond('compare-nack', { reason: 'invalid comparison filename' });
		return;
	}
	const opened = await _rapierCompareReadPayload({ text: admittedContent, name: filename });
	if (opened) respond('compare-ack', { filename });
	else respond('compare-nack', { reason: 'the comparison could not be opened' });
}
async function _rapierEmbedCompleteSave(data) {
	const pending = _rapierEmbed.pendingSave;
	if (!pending || data.requestId !== pending.requestId || data.baseRevision !== pending.baseRevision) {
		_rapierEmbedPost('protocol-error', { code: 'unmatched_request', reason: 'save-ack does not match a pending save' }, data.requestId);
		return;
	}
	if (pending.acknowledging) return;
	const payload = data.payload || {};
	if (!_rapierEmbedValidRevision(payload.revision) || payload.revision === pending.baseRevision) {
		_rapierEmbedFailure('The host acknowledgement did not advance the durable revision.', pending);
		return;
	}
	clearTimeout(pending.timer);
	pending.timer = null;
	pending.acknowledging = true;

	let preparedReview = null;
	try {
		preparedReview = await globalThis.RapierRecoveryWorker.prepareRecoveryCapture(
			{text: pending.payload.content, needLedger: false}, {workerSource: globalThis.RapierRecoveryWorker.workerSource},
		);
	} catch (error) { console.warn('[rapier-embed] saved review preparation failed', error); }
	let admitted;
	try {
		admitted = await _rapierWithSettledExternalDocument(() => {
			if (_rapierEmbed.pendingSave !== pending ||
					_rapierEmbed.baseRevision !== pending.baseRevision) return null;
			const oldRevision = _rapierEmbed.baseRevision;
			const sameDocument = _rapierMutationStampSharesDocument(pending);
			if (sameDocument) {
				const wasDirty = _rapierIsDirty();
				_rapierDirtyMarkOwner.acknowledge(Number(pending.generation || 0), pending.sourceRootId,
					{filename: pending.payload.filename, docKind: pending.payload.docKind}, pending.sourceContentId);
				if (Number(rapier.revision.generation || 0) === Number(pending.generation || 0)) rapier.identity.saveAsRequired = false;

				try {
					if (preparedReview) _rapierRememberSavedReview(
						pending.payload.content,
						pending.payload.filename,
						pending.generation,
						pending.documentRevision,
						preparedReview,
					);
				} catch (error) { console.warn('[rapier-embed] saved review bookkeeping failed', error); }
				if (wasDirty !== _rapierIsDirty()) {
					try { _notifyDirtyState(); }
					catch (error) { console.warn('[rapier-embed] dirty-state notification failed', error); }
				}
			}

			const newerEdits = !sameDocument || _rapierIsDirty();
			let draft = null;
			if (sameDocument && newerEdits) {
				try {
					draft = _rapierRecoveryBeforeUntouchedEdge(_rapierCreatePersistenceSnapshot({ includeCanonical: true }));
					draft.carriedLedger = _rapierEmbedCaptureLedger(draft);
				}
				catch (error) { console.warn('[rapier-embed] newer-draft capture failed', error); }
			}
			const backedUp = !newerEdits || !!draft && _rapierEmbedStoreDraft(draft, _rapierEmbedDraftKey(), payload.revision, draft.carriedLedger, oldRevision);
			if (!newerEdits) {
				try { _rapierEmbedDraftStorage()?.removeItem(_rapierEmbedDraftKey()); _rapierEmbed.draftBaseRevision = payload.revision; } catch (_) {}
			}
			_rapierEmbedClearSentSave(pending.requestId);
			const saveAgain = _rapierEmbed.saveAgain;
			const queuedOptions = _rapierEmbed.queuedSaveOptions;
			_rapierEmbed.pendingSave = null;
			_rapierEmbed.baseRevision = payload.revision;
			_rapierEmbed.saveAgain = false;
			_rapierEmbed.queuedSaveOptions = null;
			_rapierEmbed.lastFailedSave = null;
			_rapierEmbed.failurePurpose = 'save';
			return {
				oldRevision,
				newRevision: payload.revision,
				newerEdits,
				backedUp,
				draft,
				saveAgain,
				queuedOptions,
				stamp: Object.freeze(_rapierMutationStamp()),
			};
		}, { quiet: true });
	} catch (error) {
		pending.acknowledging = false;
		console.warn('[rapier-embed] save acknowledgement commit failed', error);
		_rapierEmbedFailure('Rapier could not commit the host save acknowledgement.', pending);
		return;
	}

	if (!admitted.settled || !admitted.value) {
		pending.acknowledging = false;
		if (_rapierEmbed.pendingSave === pending) {
			setTimeout(() => {
				if (_rapierEmbed.pendingSave === pending) {
					_rapierEmbedCompleteSave(data).catch(error => {
						try { console.warn('[rapier-embed] save acknowledgement retry failed', error); } catch (_) {}
						if (_rapierEmbed.pendingSave === pending) pending.acknowledging = false;
					});
				}
			}, 250);
		}
		return;
	}

	const completion = admitted.value;

	if (!completion.backedUp) {
		_rapierArmAutosave();
		_rapierWarnPersistenceFailure();
	}

	_rapierEmbedSettleSave(pending, {
		outcome: 'saved', reason: '', requestId: pending.requestId,
		revision: completion.newRevision,
	});

	_rapierEmbedNotify();
	_rapierEmbedSavedSaid();
	const closeOptions = pending.closeAfter
		? { closeAfter: true, closeRequestId: pending.closeRequestId }
		: (completion.queuedOptions && completion.queuedOptions.closeAfter
			? completion.queuedOptions : null);
	const documentAdvanced = _rapierMutationBarrierActive() ||
		rapier.composition.block || rapier.composition.source ||
		!_rapierMutationStampIsCurrent(completion.stamp) || _rapierIsDirty();
	if (closeOptions) {
		if (completion.newerEdits || documentAdvanced) {
			rapierEmbedSave(closeOptions);
		} else {
			const closeId = closeOptions.closeRequestId || _rapierEmbed.pendingCloseId;
			_rapierEmbedPost('close-ready', { saved: true }, closeId);
			if (_rapierEmbed.pendingCloseId === closeId) {
				_rapierEmbed.pendingCloseId = null;
				_rapierEmbed.pendingCloseGuard = null;
				_rapierEmbedNotify();
			}
		}
	} else if (completion.saveAgain && (completion.newerEdits || documentAdvanced)) {
		rapierEmbedSave();
	}
}
function _rapierEmbedSettingsApply(settings) {
	_rapierEmbed.settings = settings;
	document.documentElement.setAttribute('data-rapier-host-features', settings.features.join(' '));
	document.documentElement.lang = settings.language;
	if (settings.palette) {
		const preset = RAPIER_ACCENT_PRESETS.find(row => row.name === settings.palette.accent);
		if (preset) { RapierPreferences.hold('accent', preset.accent); applyAccent(preset); }
	}
}
function _rapierEmbedPictureLimit(bytes) {
	const limit = _rapierEmbed.active && _rapierEmbed.settings?.limits.pictureBytes || globalThis.RapierImageAssets.PICTURE_BYTES;
	if (bytes > limit) throw globalThis.RapierEmbedContract.refusal('picture_too_large', 'This picture exceeds the host picture limit (' + limit + ' bytes).');
}
function _rapierEmbedValidTheme(theme) {
	return theme === 'light' || theme === 'dark' || theme === 'system';
}
function _rapierEmbedTheme(theme) {
	RapierPreferences.hold('theme', theme);
	applyTheme(theme);
}
function _rapierEmbedHandleMessage(event, port, generation) {
	if (port !== _rapierEmbed.port || generation !== _rapierEmbed.portGeneration) return;
	const data = event && event.data;
	if (!_rapierEmbedValidEnvelope(data)) return;
	if (!RAPIER_EMBED_KNOWN_TYPES.has(data.type) && !['asset-ack', 'asset-nack', 'open-ack', 'open-result', 'open-nack'].includes(data.type)) {
		_rapierEmbedPost('protocol-error', { code: 'unknown_command', reason: 'unrecognized message type' }, data.requestId);
		return;
	}
	const required = {load: 'open', compare: 'compare', save: 'read', 'save-ack': 'read',
		'save-nack': 'read', close: 'close', 'close-decision': 'close', 'asset-ack': 'assets', 'asset-nack': 'assets',
		'open-ack': 'open', 'open-result': 'open', 'open-nack': 'open'}[data.type];
	if (required && !_rapierEmbed.capabilities?.includes(required)) {
		_rapierEmbedPost('protocol-error', {code: 'capability_denied', capability: required}, data.requestId);
		return;
	}
	if (['open-ack', 'open-result', 'open-nack'].includes(data.type)) {
		const code = _rapierEmbed.fileOpen.answer(data);
		if (code) _rapierEmbedPost('protocol-error', {code}, data.requestId);
		return;
	}
	if (data.type === 'asset-ack' || data.type === 'asset-nack') {
		const payload = data.payload || {}, ack = data.type === 'asset-ack';
		const valid = Object.keys(payload).every(key => (ack ? ['url'] : ['code', 'reason']).includes(key)) &&
			(ack ? typeof payload.url === 'string' && payload.url.length <= 4096 :
				typeof payload.code === 'string' && payload.code.length > 0 && payload.code.length <= 64 &&
				typeof payload.reason === 'string' && payload.reason.length <= 500);
		const result = _rapierEmbed.assets?.answer(valid ? data : {...data, type: 'invalid'}) || {code: 'asset_unmatched'};
		if (result.code && result.code !== 'asset_rejected') _rapierEmbedPost('protocol-error', {code: result.code}, data.requestId);
		return;
	}
	const payload = data.payload || {};
	const fields = {load: ['content', 'filename', 'revision', 'readOnly', 'title', 'baseUrl'],
		compare: ['content', 'filename'], save: [], close: [], disconnect: [], theme: ['theme'],
		'save-ack': ['revision'], 'save-nack': ['code', 'reason', 'currentRevision'],
		'close-decision': ['decision']}[data.type];
	const text = (key, max) => payload[key] === undefined || typeof payload[key] === 'string' && payload[key].length <= max;
	const valid = Object.keys(payload).every(key => fields.includes(key))
		&& text('filename', RAPIER_EMBED_FILENAME_MAX_CHARS) && text('title', 240)
		&& text('reason', 500) && text('code', 64)
		&& (!['load', 'compare'].includes(data.type) || typeof payload.content === 'string')
		&& (data.type !== 'load' || _rapierEmbedValidRevision(payload.revision ?? data.baseRevision))
		&& (payload.readOnly === undefined || typeof payload.readOnly === 'boolean')
		&& (data.type !== 'save-ack' || _rapierEmbedValidRevision(payload.revision))
		&& (payload.currentRevision === undefined || _rapierEmbedValidRevision(payload.currentRevision))
		&& (data.type !== 'close-decision' || ['save', 'discard', 'cancel'].includes(payload.decision))
		&& (data.type !== 'theme' || _rapierEmbedValidTheme(payload.theme));
	if (!valid) {
		_rapierEmbedPost('protocol-error', {code: 'invalid_payload', reason: 'malformed ' + data.type + ' payload'}, data.requestId);
		return;
	}
	if (data.type === 'theme') { _rapierEmbedTheme(payload.theme); return; }
	if (data.type === 'load') { _rapierEmbedLoad(data); return; }
	if (data.type === 'compare') { _rapierEmbedCompare(data); return; }
	if (data.type === 'save') {
		const refused = !_rapierEmbed.loaded ? 'not_loaded' : rapierHolds('host') ? 'read_only' : '';
		if (refused) { _rapierEmbedPost('protocol-error', {code: refused, reason: refused === 'not_loaded' ? 'no document is loaded' : 'the document is read-only'}, data.requestId); return; }
		const options = {hostRequestId: data.requestId};
		_rapierEmbedEndWord().then(() => rapierEmbedSave(options)).then(sent => {
			if (sent === false) _rapierEmbedPost('protocol-error', options.refusal || {code: 'save_unavailable', reason: 'the save could not be sent; the person was told why'}, data.requestId);
		});
		return;
	}
	if (data.type === 'close') { _rapierEmbedEndWord().then(rapierEmbedClose); return; }
	if (data.type === 'save-ack') {
		_rapierEmbedCompleteSave(data).catch(error => {
			try { console.warn('[rapier-embed] save acknowledgement settlement failed', error); } catch (_) {}
			const pending = _rapierEmbed.pendingSave;
			if (pending && data.requestId === pending.requestId) pending.acknowledging = false;
		});
		return;
	}
	if (data.type === 'save-nack') {
		const pending = _rapierEmbed.pendingSave;
		if (!pending || data.requestId !== pending.requestId || data.baseRevision !== pending.baseRevision) {
			_rapierEmbedPost('protocol-error', { code: 'unmatched_request', reason: 'save-nack does not match a pending save' }, data.requestId);
			return;
		}
		_rapierEmbedClearSentSave(pending.requestId);
		const payload = data.payload || {};
		if (payload.code === 'conflict') {
			const closeWasQueued = pending.closeAfter ||
				!!(_rapierEmbed.queuedSaveOptions && _rapierEmbed.queuedSaveOptions.closeAfter);
			if (pending.timer) clearTimeout(pending.timer);
			_rapierEmbed.pendingSave = null;
			_rapierEmbed.lastFailedSave = null;
			_rapierEmbed.saveAgain = false;
			_rapierEmbed.queuedSaveOptions = null;
			clearTimeout(_rapierEmbed.closeTimer);
			_rapierEmbed.closeTimer = null;
			_rapierEmbed.failurePurpose = closeWasQueued ? 'close-conflict' : 'conflict';
			const current = _rapierEmbedValidRevision(payload.currentRevision)
				? ' Current host revision: ' + String(payload.currentRevision) + '.' : '';
			_rapierEmbedNotify({
				failure: true,
				purpose: _rapierEmbed.failurePurpose,
				message: 'The host has a newer version. Copy this document before you settle the conflict.' + current,
			});
			srAnnounce('Embedded save conflict.');
			_rapierEmbedSettleSave(pending, {
				outcome: 'conflict', reason: 'host_revision_conflict', requestId: pending.requestId,
				revision: payload.currentRevision == null ? null : payload.currentRevision,
			});
			return;
		}
		if (typeof payload.reason === 'string' && payload.reason) {
			console.warn('[rapier-embed] host rejected save:', payload.reason.slice(0, 500));
		}
		pending.refused = true;
		_rapierEmbedFailure('The host rejected the save.', pending);
		return;
	}
	if (data.type === 'close-decision') {
		if (!_rapierEmbed.pendingCloseId || data.requestId !== _rapierEmbed.pendingCloseId
				|| data.baseRevision !== _rapierEmbed.baseRevision) {
			_rapierEmbedPost('protocol-error', { code: 'unmatched_request', reason: 'close-decision does not match a pending close' }, data.requestId);
			return;
		}
		const decision = data.payload && data.payload.decision;
		if (decision !== 'save' && decision !== 'discard' && decision !== 'cancel') {
			_rapierEmbedPost('protocol-error', { code: 'invalid_payload', reason: 'invalid close decision' }, data.requestId);
			_rapierEmbedFailure('The host sent an invalid close response.', null, 'close');
			return;
		}
		clearTimeout(_rapierEmbed.closeTimer);
		_rapierEmbed.closeTimer = null;
		if (decision === 'save') rapierEmbedSave({ closeAfter: true, closeRequestId: data.requestId });
		else if (decision === 'discard') {
			const closeStillCurrent = !!_rapierEmbed.pendingCloseGuard &&
				!_rapierMutationBarrierActive() &&
				!rapier.composition.block && !rapier.composition.source &&
				_rapierMutationStampIsCurrent(_rapierEmbed.pendingCloseGuard);
			if (!closeStillCurrent) {
				_rapierEmbed.pendingCloseId = null;
				_rapierEmbed.pendingCloseGuard = null;
				_rapierEmbedNotify();
				rapierEmbedClose();
				return;
			}
			_rapierEmbedClearDraft(_rapierEmbed.baseRevision);
			_rapierEmbedPost('close-ready', { discarded: true }, data.requestId);
			_rapierEmbed.pendingCloseId = null;
			_rapierEmbed.pendingCloseGuard = null;
			_rapierEmbedNotify();
		} else {
			_rapierEmbed.pendingCloseId = null;
			_rapierEmbed.pendingCloseGuard = null;
			_rapierEmbedNotify();
		}
		return;
	}
	if (data.type === 'disconnect') {
		_rapierSettleInput({place: false});
		_rapierEmbed.fileOpen?.cancel('open_disconnected', false);
		_rapierEmbed.assets?.cancel('asset_disconnected');
		try { port.close(); } catch (_) {}
		_rapierEmbed.connected = false;
		if (rapier.speech.active && typeof rapierStopReading === 'function') rapierStopReading();
		if (_rapierEmbed.port === port) _rapierEmbed.port = null;
		_rapierEmbedFailure('The host connection was closed.', null, 'connection');
	}
}

function _rapierEmbedConnect(event) {
	if (!_rapierEmbed.active || event.source !== window.parent
			|| (!_rapierEmbedSameOriginParent(event.origin) && _rapierAdmitParentOrigin(event.origin) !== event.origin)
			|| (_rapierEmbed.hostOrigin && event.origin !== _rapierEmbed.hostOrigin)) return;
	const data = event.data;
	if (!data || typeof data !== 'object' || Array.isArray(data) || data.type !== 'rapier-connect') return;
	const refuse = (code, extra = {}) => {
		try {
			event.ports[0].postMessage({type: 'protocol-error', sessionId: data.sessionId, documentId: data.documentId,
				requestId: null, baseRevision: null, payload: {code, ...extra}});
			event.ports[0].close();
		} catch (_) {}
	};
	const unknown = Object.keys(data).find(key => !['type', 'sessionId', 'documentId', 'capabilities', 'theme', 'contract', 'settings', 'agent'].includes(key));
	if (unknown) { refuse('invalid_payload', {reason: 'unknown connect field ' + unknown.slice(0, 64)}); return; }
	const RAPIER_EMBED_CONTRACT = 1;
	if (data.contract !== undefined && data.contract !== RAPIER_EMBED_CONTRACT) {
		refuse('contract_unsupported', {speaks: [RAPIER_EMBED_CONTRACT]});
		return;
	}
	if (data.theme !== undefined && !_rapierEmbedValidTheme(data.theme)) { refuse('invalid_payload', {reason: 'theme must be light, dark or system'}); return; }
	if (data.agent !== undefined) {
		try { RapierLedger.agentActorId('platform', data.agent); }
		catch (_) { refuse('invalid_payload', {reason: 'agent must be {name} with a name of at most 96 characters'}); return; }
	}
	const offered = data.capabilities === undefined ? [] : data.capabilities;
	const names = ['open', 'read', 'changes', 'compare', 'close', 'agent', 'assets'];
	if (!Array.isArray(offered) || offered.length > names.length || new Set(offered).size !== offered.length
			|| offered.some(name => !names.includes(name))) { refuse('capabilities_invalid'); return; }
	if (offered.includes('agent') && (!offered.includes('open') || !offered.includes('read'))) { refuse('capabilities_invalid', {reason: 'agent needs open and read'}); return; }
	let settings;
	try {
		settings = globalThis.RapierEmbedContract.normalizeSettings(data.settings, {
			features: globalThis.RapierEmbedContract.FEATURES.filter(name =>
				!['draw', 'paint'].includes(name) || _rapierDrawOffered())
				.filter(name => name !== 'notes' || _rapierNotesPart || _rapierPartAvailable('notes')),
			accents: RAPIER_ACCENT_PRESETS.map(preset => preset.name),
			limits: {documentBytes: RapierTextCodec.maxDocumentBytes, pictureBytes: globalThis.RapierImageAssets.PICTURE_BYTES},
		});
	} catch (error) { refuse(error.code || 'settings_invalid'); return; }
	if (_rapierEmbed.settings && JSON.stringify(_rapierEmbed.settings) !== JSON.stringify(settings)) {
		refuse('settings_changed'); return;
	}
	const capabilities = Object.freeze(names.filter(name => offered.includes(name)));
	if (_rapierEmbed.capabilities && JSON.stringify(_rapierEmbed.capabilities) !== JSON.stringify(capabilities)) { refuse('capabilities_changed'); return; }
	if (typeof data.sessionId !== 'string' || !data.sessionId || data.sessionId.length > 256
			|| typeof data.documentId !== 'string' || !data.documentId || data.documentId.length > 256) {
		refuse('invalid_payload', {reason: 'sessionId and documentId must be nonempty strings of at most 256 code units'}); return;
	}
	const port = event.ports?.length === 1 ? event.ports[0] : null;
	if (!port) return;
	if (!_rapierEmbed.ready) {
		try { _rapierEmbed.heldConnect?.ports[0].close(); } catch (_) {}
		_rapierEmbed.heldConnect = event;
		return;
	}
	if (!_rapierEmbedConnectionIdentityAllowed(
		_rapierEmbed.loaded,
		_rapierEmbed.sessionId,
		_rapierEmbed.documentId,
		data.sessionId,
		data.documentId,
	)) {
		refuse('document_open_elsewhere');
		return;
	}
	const previousPort = _rapierEmbed.port;
	if (previousPort && previousPort !== port) {
		if (_rapierEmbed.pendingSave || _rapierEmbed.pendingCloseId || _rapierEmbed.loading) {
			refuse(_rapierEmbed.loading ? 'load_busy' : 'save_busy');
			return;
		}
		_rapierEmbed.fileOpen?.cancel('open_disconnected');
		_rapierEmbed.assets?.cancel('asset_disconnected');
		try { previousPort.close(); } catch (_) {}
	}
	const generation = ++_rapierEmbed.portGeneration;
	_rapierEmbed.capabilities = capabilities;
	_rapierEmbed.hostOrigin = event.origin;
	_rapierEmbed.sessionId = data.sessionId;
	_rapierEmbed.documentId = data.documentId;
	_rapierEmbed.port = port;
	_rapierEmbed.connected = true;
	_rapierEmbed.requestLedger = new Map();
	if (!_rapierEmbed.settings) _rapierEmbedSettingsApply(settings);
	if (!_rapierEmbed.assets) _rapierEmbed.assets = globalThis.RapierEmbedContract.createAssetBroker({
		current: () => ({connected: _rapierEmbed.connected, granted: _rapierEmbed.capabilities.includes('assets'),
			identity: rapier.identity.authority, generation: _rapierEmbed.portGeneration,
			baseRevision: _rapierEmbed.baseRevision, pictureBytes: _rapierEmbed.settings.limits.pictureBytes}),
		send: _rapierEmbedPost,
	});
	if (data.agent) _rapierEnsureAgentDoorName(data.agent.name);
	if (data.theme !== undefined) _rapierEmbedTheme(data.theme);
	clearTimeout(_rapierEmbed.readyTimer);
	port.addEventListener('message', event => _rapierEmbedHandleMessage(event, port, generation));
	port.addEventListener('messageerror', () => {
		if (port !== _rapierEmbed.port || generation !== _rapierEmbed.portGeneration) return;
		_rapierEmbed.fileOpen?.cancel('open_disconnected', false);
		_rapierEmbed.assets?.cancel('asset_disconnected');
		try { port.close(); } catch (_) {}
		_rapierEmbed.connected = false;
		_rapierEmbed.port = null;
		if (rapier.speech.active && typeof rapierStopReading === 'function') rapierStopReading();
		_rapierEmbedFailure('The host sent an unreadable message.', null, 'connection');
	});
	port.start();
	const version = (document.querySelector('meta[name="rapier-version"]') || {}).content || '0.0.0';
	_rapierEmbedPost('connected', { appVersion: version, contract: RAPIER_EMBED_CONTRACT, capabilities, settings: _rapierEmbed.settings });
	_rapierEmbed.stateSignature = '';
	_rapierEmbedNotify();
	if (_rapierEmbed.retrySaveAfterConnect && _rapierEmbed.lastFailedSave &&
			!_rapierEmbed.pendingSave) {
		_rapierEmbed.retrySaveAfterConnect = false;
		const failed = _rapierEmbed.lastFailedSave;
		failed.timer = null;
		_rapierEmbed.failurePurpose = failed.closeAfter ? 'close-save' : 'save';
		if (_rapierEmbedSendSave(failed)) _rapierEmbed.lastFailedSave = null;
	}
}

function _rapierEmbedEscapeLeaves() {
	let leave = false;
	addEventListener('keydown', event => {
		const active = document.activeElement;
		leave = event.key === 'Escape' && !event.repeat && !event.isComposing && _rapierEmbed.connected && !_rapierDialogRuntime.open.size &&
			!(active && (active.isContentEditable || /^(?:INPUT|TEXTAREA|SELECT)$/.test(active.tagName)));
	}, true);
	addEventListener('keydown', event => {
		if (!leave || event.key !== 'Escape' || event.defaultPrevented) return;
		leave = false;
		window.parent.postMessage({type: 'rapier-focus-leave', backward: event.shiftKey}, _rapierEmbed.hostOrigin || '*');
	});
	let armed = false;
	addEventListener('keydown', event => {
		const wasArmed = armed; armed = false;
		if (event.key === 'Tab' && wasArmed && !event.ctrlKey && !event.altKey && !event.metaKey && _rapierEmbed.connected && !_rapierDialogRuntime.open.size) {
			event.preventDefault(); event.stopPropagation();
			window.parent.postMessage({type: 'rapier-focus-leave', backward: event.shiftKey}, _rapierEmbed.hostOrigin || '*');
		} else if (event.key === 'Escape' && !event.repeat && !event.isComposing &&
				(document.activeElement?.isContentEditable || document.activeElement?.id === 'source-textarea')) armed = true;
	}, true);
	addEventListener('pointerdown', () => { armed = false; }, true);
}

function _rapierEmbedStart() {
	if (!_rapierEmbed.active) return;
	if (!_rapierEmbed._escapeBound) {
		_rapierEmbed._escapeBound = true;
		_rapierEmbedEscapeLeaves();
	}
	_rapierEmbed.ready = true;
	const held = _rapierEmbed.heldConnect;
	_rapierEmbed.heldConnect = null;
	if (held) _rapierEmbedConnect(held);
	clearTimeout(_rapierEmbed.readyTimer);
	let delay = 250;
	const announce = () => {
		if (_rapierEmbed.connected) return;
		window.parent.postMessage({ type: 'rapier-ready' }, _rapierEmbed.hostOrigin || '*');
		_rapierEmbed.readyTimer = setTimeout(announce, delay);
		delay = Math.min(delay * 2, 8000);
	};
	announce();
	_rapierEmbedNotify();
}
function _rapierEmbedRequestId() {
	return crypto.randomUUID();
}
function _rapierEmbedQueueSave(options) {
	if (!_rapierEmbed.pendingSave) return false;
	_rapierEmbed.saveAgain = true;
	if (options.closeAfter) {
		_rapierEmbed.queuedSaveOptions = {
			closeAfter: true,
			closeRequestId: options.closeRequestId || _rapierEmbed.pendingCloseId || null,
		};
	}
	return true;
}

function _rapierEmbedSaveUnacknowledged(record) {
	record.timer = null;
	if (_rapierEmbed.pendingSave !== record) return;
	_rapierEmbedSettleSave(record, {
		outcome: 'unacknowledged', reason: 'host_save_unacknowledged', requestId: String(record.requestId || ''),
	});
	_rapierEmbedNotify({
		failure: true, purpose: 'save-late',
		message: 'The host hasn’t confirmed this save yet; Rapier is still waiting. Your document stays open: copy or download it if you need it now.',
	});
	srAnnounce('Embedded save not confirmed yet.');
}

function _rapierEmbedSendSave(record) {
	if (record.acknowledged) {
		_rapierEmbed.pendingSave = record;
		record.acknowledging = false;
		record.checkpointCompletion = _rapierEmbedCompleteSave(record.acknowledged).catch(error => {
			console.warn('[rapier-embed] history checkpoint retry failed', error);
			_rapierEmbedFailure('Document history could not be retained. Keep this page open.', record, null,
				{outcome: 'uncertain', reason: 'history_recovery_unavailable'});
		});
		return true;
	}
	if (!_rapierEmbedPost('save-request', record.payload, record.requestId)) {
		_rapierEmbedFailure('The host connection is unavailable.', record);
		return false;
	}
	_rapierEmbedStoreSentSave(record);
	clearTimeout(record.timer);
	record.timer = setTimeout(() => _rapierEmbedSaveUnacknowledged(record), RAPIER_EMBED_SAVE_TIMEOUT);
	_rapierEmbed.pendingSave = record;
	_rapierEmbedNotify();
	return true;
}
async function _rapierEmbedEndWord() {
	_rapierCommitOpenComposition();
	for (let i = 0; i < 20 && (rapier.composition.block || rapier.composition.source); i++) await new Promise(r => setTimeout(r, 25));
}

async function rapierEmbedSave(options) {
	options = options || {};
	_rapierSettleInput();
	if (options.signal && typeof options.signal.throwIfAborted === 'function') {
		options.signal.throwIfAborted();
	}
	if (!_rapierEmbed.active || !_rapierEmbed.loaded || rapierHolds('host')) return false;
	if (!_rapierEmbed.capabilities?.includes('read')) {
		_rapierEmbedNotify({ failure: true, purpose: 'save-denied',
			message: 'This host can’t take saves from Rapier. Copy or download your work instead.' });
		srAnnounce('Save not granted by this host.');
		return false;
	}

	if (options.returnRecord === true && _rapierEmbed.pendingSave) return null;
	if (_rapierEmbedQueueSave(options)) return true;
	if (!_rapierEmbed.connected) { _rapierEmbedFailure('The host connection is unavailable.'); return false; }
	const requested = _rapierMutationStamp();
	const ownsRequested = () => _rapierMutationStampSharesDocument(requested) &&
		requested.loadToken === Number(rapier.identity.loadToken || 0);
	try { if (!await _rapierDocumentFonts.prepare() || !ownsRequested()) return false; }
	catch (error) { _rapierEmbedFailure(String(error.message || error)); return false; }
	const captured = await _rapierCaptureSettledExternalDocument({ quiet: true });
	if (!ownsRequested()) return false;
	if (options.signal && typeof options.signal.throwIfAborted === 'function') {
		options.signal.throwIfAborted();
	}
	if (!captured || !_rapierDocumentFonts.isPrepared(captured.canonical)) {
		_rapierEmbedFailure('Finish the current edit, then save again.', null,
			options.closeAfter ? 'close-save' : 'save');
		return false;
	}

	if (!_rapierEmbed.active || !_rapierEmbed.loaded || rapierHolds('host')) return false;

	if (options.returnRecord === true && _rapierEmbed.pendingSave) return null;
	if (_rapierEmbedQueueSave(options)) return true;
	if (!_rapierEmbed.connected) {
		_rapierEmbedFailure('The host connection is unavailable.');
		return false;
	}
	if (_rapierMutationBarrierActive() || rapier.composition.block || rapier.composition.source ||
			!_rapierMutationStampIsCurrent(captured.stamp) || _rapierSourceText() !== captured.canonical) {
		_rapierEmbedFailure('The document changed before the save could be sent. Save again.');
		return false;
	}
	if (options.hostRequestId && _rapierEmbed.capabilities?.includes('changes') && !_rapierIsDirty() && !_rapierEmbed.pendingSave && !_rapierEmbed.pendingCloseId &&
			_rapierEmbedValidRevision(_rapierEmbed.baseRevision) && _rapierEmbedPost('document-state', _rapierEmbedStateNow(), options.hostRequestId)) return true;
	const content = (captured.metadata.bom === true ? '\uFEFF' : '') + await _rapierFileText(captured.canonical, captured.metadata), limit = _rapierEmbed.settings?.limits.documentBytes || RapierTextCodec.maxDocumentBytes;
	if (new Blob([content]).size > limit) {
		options.refusal = {code: 'document_too_large', limit};
		_rapierEmbedFailure('The document is too large for the embed protocol.');
		return false;
	}
	const record = {
		requestId: _rapierEmbedRequestId(),
		generation: captured.generation,
		sourceRootId: captured.sourceRootId, sourceContentId: captured.sourceContentId,
		documentRevision: captured.documentRevision,
		documentEpoch: captured.stamp.documentEpoch,
		documentAuthority: captured.metadata.documentAuthority,
		baseRevision: _rapierEmbed.baseRevision,
		closeAfter: !!options.closeAfter,
		closeRequestId: options.closeRequestId || null,
		payload: {
			content,
			filename: captured.metadata.filename,
			docKind: captured.metadata.docKind,
			codeLang: captured.metadata.codeLang,
		},
		timer: null,
		completion: options.returnRecord === true ? _rapierEmbedSaveCompletion() : null,
	};
	_rapierEmbed.lastFailedSave = null;
	_rapierEmbed.failurePurpose = record.closeAfter ? 'close-save' : 'save';
	const sent = _rapierEmbedSendSave(record);
	return options.returnRecord === true ? (sent ? record : null) : sent;
}
function rapierEmbedRetry() {
	if (_rapierEmbed.failurePurpose === 'connection' || !_rapierEmbed.connected) {
		_rapierEmbed.retrySaveAfterConnect = !!_rapierEmbed.lastFailedSave;
		_rapierEmbed.failurePurpose = 'connection';
		_rapierEmbedNotify({ failure: false, purpose: 'connection', message: '' });
		_rapierEmbedStart();
		return true;
	}
	if (_rapierEmbed.pendingSave) {
		_rapierEmbedNotify({ failure: false });
		return _rapierEmbedSendSave(_rapierEmbed.pendingSave);
	}
	const failed = _rapierEmbed.lastFailedSave;
	if (_rapierEmbed.failurePurpose === 'close') {
		_rapierEmbed.pendingCloseId = null;
		_rapierEmbed.pendingCloseGuard = null;
		_rapierEmbedNotify({ failure: false, purpose: 'save' });
		return rapierEmbedClose();
	}
	const closing = _rapierEmbed.failurePurpose === 'close-save'
		? { closeAfter: true, closeRequestId: _rapierEmbed.pendingCloseId } : {};
	if (!failed) return rapierEmbedSave(closing);
	_rapierEmbed.lastFailedSave = null;
	if (failed.refused) {
		return rapierEmbedSave(failed.closeAfter ? { closeAfter: true, closeRequestId: failed.closeRequestId } : {});
	}
	failed.timer = null;
	return _rapierEmbedSendSave(failed);
}
async function rapierEmbedClose() {
	if (!_rapierEmbed.active || _rapierEmbed.pendingCloseId) return false;
	if (!_rapierEmbed.capabilities?.includes('close')) {
		if (!_rapierEmbed.capabilities) {
			_rapierEmbedNotify({ failure: true, purpose: 'waiting',
				message: 'The host hasn’t connected yet. Nothing has been sent.' });
			srAnnounce('The host has not connected.');
			return false;
		}
		const keep = _rapierEmbed.capabilities.includes('read') && !rapierHolds('host')
			? 'Save to the host first' : 'Copy or download your work first';
		_rapierEmbedNotify({ failure: true, purpose: 'close-denied',
			message: 'This host was not granted close requests. ' + keep + ', then close it from the host’s own page.' });
		srAnnounce('Close not granted by this host.');
		return false;
	}
	if (!_rapierEmbed.connected) { _rapierEmbedFailure('The host connection is unavailable.', null, 'connection'); return false; }
	const requestId = _rapierEmbedRequestId();
	_rapierEmbed.pendingCloseId = requestId;
	let admitted;
	try {
		admitted = await _rapierWithSettledExternalDocument(() => ({
			dirty: _rapierIsDirty(),
			stamp: Object.freeze(_rapierMutationStamp()),
		}), { quiet: true });
	} catch (error) {
		console.warn('[rapier-embed] close settle failed', error);
		admitted = { settled: false, value: null };
	}
	if (_rapierEmbed.pendingCloseId !== requestId) return false;
	if (!admitted.settled) {
		_rapierEmbed.pendingCloseId = null;
		_rapierEmbedFailure('Finish the current edit, then close again.', null, 'close');
		return false;
	}
	if (!_rapierEmbed.connected ||
			!_rapierMutationStampIsCurrent(admitted.value.stamp)) {
		_rapierEmbed.pendingCloseId = null;
		_rapierEmbedFailure('The document changed before close could be requested.', null, 'close');
		return false;
	}
	_rapierEmbed.pendingCloseGuard = admitted.value.stamp;
	if (!_rapierEmbedPost('close-request', { dirty: admitted.value.dirty }, requestId)) {
		_rapierEmbed.pendingCloseId = null;
		_rapierEmbed.pendingCloseGuard = null;
		_rapierEmbedFailure('The host connection is unavailable.');
		return false;
	}
	clearTimeout(_rapierEmbed.closeTimer);
	_rapierEmbed.closeTimer = setTimeout(() => _rapierEmbedFailure('The host did not respond to the close request.', null, 'close'), 10000);
	return true;
}
function rapierEmbedDismissFailure() {
	if (['close-denied', 'save-denied', 'save-late', 'waiting'].includes(_rapierUi.embedFailure.purpose)) {
		_rapierEmbedNotify({ failure: false });
		return true;
	}
	const wasClose = _rapierEmbed.failurePurpose === 'close' || _rapierEmbed.failurePurpose.startsWith('close-');
	if (wasClose) {
		clearTimeout(_rapierEmbed.closeTimer);
		_rapierEmbed.closeTimer = null;
		_rapierEmbed.pendingCloseId = null;
		_rapierEmbed.pendingCloseGuard = null;
		if (_rapierEmbed.lastFailedSave && _rapierEmbed.lastFailedSave.closeAfter) {
			_rapierEmbed.lastFailedSave = null;
		}
		_rapierEmbed.queuedSaveOptions = null;
	}
	_rapierEmbed.retrySaveAfterConnect = false;
	_rapierEmbed.failurePurpose = 'save';
	_rapierEmbedNotify({ failure: false, purpose: 'save', message: '' });
	return true;
}

function rapierEmbedCloseAnyway() {
	if (!_rapierEmbed.capabilities?.includes('close')) return false;
	const requestId = _rapierEmbed.pendingCloseId;
	if (!requestId) return false;
	const payload = _rapierEmbedEnvelope('close-ready', { forced: true }, requestId);
	if (!_rapierEmbedPost('close-ready', payload.payload, requestId) && _rapierEmbed.hostOrigin) {
		try { window.parent.postMessage(payload, _rapierEmbed.hostOrigin); } catch (_) {}
	}
	_rapierEmbed.pendingCloseId = null;
	_rapierEmbed.pendingCloseGuard = null;
	_rapierEmbed.lastFailedSave = null;
	_rapierEmbed.retrySaveAfterConnect = false;
	_rapierEmbed.queuedSaveOptions = null;
	_rapierEmbed.failurePurpose = 'save';
	_rapierEmbedNotify({ failure: false, purpose: 'save' });
	return true;
}
async function rapierEmbedCopyRecovery() {
	const captured = await _rapierCaptureSettledExternalDocument();
	if (!captured || !_rapierMutationStampIsCurrent(captured.stamp)) return false;
	const text = await _rapierFileText(captured.canonical, captured.metadata);
	try { await navigator.clipboard.writeText(text); showToast('Copied'); return true; }
	catch (_) { showToast('Couldn’t copy.', 'error'); return false; }
}

async function _rapierConsumeEmbedPartInitial(context) {
	if (!context.documentConsumed && _rapierEmbed.refused) {
		_rapierEmbedMountRefused();
		context.documentConsumed = true;
		return;
	}
	if (!_rapierEmbed.active) return;
	_rapierEmbedMountChrome();
	_rapierEmbedInstallFileOpen();
	const emptySource = _rapierCreateSourceStore('');
	const loaded = await rapierLoad('', 'document.md', {
		restore: true,
		embed: true,
		restoredRevisionState: {
			generation: 0,
			documentRevision: 0,
			savedGeneration: 0,
			savedBaseline: {rootId: emptySource.rootId, contentId: emptySource.contentId,
				metadata: {filename: 'document.md', docKind: 'markdown'}},
			nextBlockId: 1,
		},
		returnReceipt: true,
	});
	if (!loaded || !_rapierLoadReceiptIsCurrent(loaded)) return;
	const marked = await _markSavedGeneration(0, false, '', 0, 'document.md', {
		expectedEpoch: loaded.epoch,
		expectedAuthority: loaded.authority,
	});
	if (!marked || !_rapierLoadReceiptIsCurrent(loaded)) return;
	context.documentConsumed = true;
	_rapierEmbedStart();
}

_rapierEmbedPart = Object.freeze({
	connect: _rapierEmbedConnect,
	consumeInitial: _rapierConsumeEmbedPartInitial,
	notify: _rapierEmbedNotify,
	publishState: _rapierEmbedPublishState,
	renderChrome: renderEmbedChrome,
	pictureLimit: _rapierEmbedPictureLimit,
	post: _rapierEmbedPost,
	draftKey: _rapierEmbedDraftKey,
	storeDraft: _rapierEmbedStoreDraft,
	save: rapierEmbedSave,
	awaitSave: _rapierEmbedAwaitSave,
	close: rapierEmbedClose,
	retry: rapierEmbedRetry,
	dismissFailure: rapierEmbedDismissFailure,
	closeAnyway: rapierEmbedCloseAnyway,
	copyRecovery: rapierEmbedCopyRecovery,
});
if (typeof _rapierEmbed !== 'undefined' && _rapierEmbed.active) {
	_rapierEmbedMountChrome();
	_rapierEmbedInstallFileOpen();
	if (_rapierUi?.refs) renderEmbedChrome();
	for (const early of (_rapierEmbed.earlyConnects ? _rapierEmbed.earlyConnects.splice(0) : [])) {
		_rapierEmbedConnect(early);
	}
}
