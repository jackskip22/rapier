// SPDX-License-Identifier: AGPL-3.0-only

function _rapierShareEl(tag, className, text) {
	const el = document.createElement(tag);
	if (className) el.className = className;
	if (text !== undefined) el.textContent = text;
	return el;
}
function _rapierShareCloseSvg() {
	const ns = 'http://www.w3.org/2000/svg', svg = document.createElementNS(ns, 'svg');
	svg.setAttribute('xmlns', ns); svg.setAttribute('width', '22'); svg.setAttribute('height', '22');
	svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('fill', 'none'); svg.setAttribute('stroke', 'currentColor');
	svg.setAttribute('stroke-width', '2'); svg.setAttribute('stroke-linecap', 'round'); svg.setAttribute('stroke-linejoin', 'round');
	svg.setAttribute('aria-hidden', 'true');
	for (const [x1, y1, x2, y2] of [['18', '6', '6', '18'], ['6', '6', '18', '18']]) {
		const line = document.createElementNS(ns, 'line');
		line.setAttribute('x1', x1); line.setAttribute('y1', y1); line.setAttribute('x2', x2); line.setAttribute('y2', y2);
		svg.append(line);
	}
	return svg;
}
function _rapierShareInfoBtn(id, value, label) {
	const ns = 'http://www.w3.org/2000/svg', btn = _rapierShareEl('button', 'settings-info-btn settings-info-btn--hang');
	btn.type = 'button';
	if (id) btn.id = id;
	btn.setAttribute('data-action', 'information'); btn.setAttribute('data-value', value);
	btn.setAttribute('aria-label', label); btn.setAttribute('aria-haspopup', 'dialog');
	const svg = document.createElementNS(ns, 'svg');
	svg.setAttribute('class', 'icon'); svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('aria-hidden', 'true');
	const circle = document.createElementNS(ns, 'circle');
	circle.setAttribute('cx', '12'); circle.setAttribute('cy', '12'); circle.setAttribute('r', '10');
	svg.append(circle);
	for (const [x1, y1, x2, y2] of [['12', '16', '12', '12'], ['12', '8', '12.01', '8']]) {
		const line = document.createElementNS(ns, 'line');
		line.setAttribute('x1', x1); line.setAttribute('y1', y1); line.setAttribute('x2', x2); line.setAttribute('y2', y2);
		svg.append(line);
	}
	btn.append(svg);
	return btn;
}
function _rapierShareEnsureDialog(kind) {
	const idMap = {export: 'export-overlay', share: 'share-overlay', 'editor-file': 'editor-file-overlay'};
	const id = idMap[kind] || kind;
	let overlay = document.getElementById(id);
	if (overlay || typeof document.createElement !== 'function') return overlay;
	const refs = typeof _rapierUi === 'object' && _rapierUi ? _rapierUi.refs : null;
	const shell = (dialogId, titleId, titleText, closeAction, closeLabel, info) => {
		const dlg = _rapierShareEl('dialog', 'settings-overlay restore-modal-overlay');
		dlg.id = dialogId; dlg.setAttribute('aria-labelledby', titleId);
		const panel = _rapierShareEl('div', 'settings-panel export-choice-panel'), body = _rapierShareEl('div', 'settings-panel__body');
		const head = _rapierShareEl('div', 'navigator-title-row'), h2 = _rapierShareEl('h2', 'settings-section__title', titleText);
		h2.id = titleId;
		const close = _rapierShareEl('button', 'navigator-close');
		close.type = 'button'; close.setAttribute('aria-label', closeLabel);
		if (closeAction.startsWith('editor-file:')) close.setAttribute('data-editor-file', closeAction.slice(12));
		else close.setAttribute('data-action', closeAction);
		close.append(_rapierShareCloseSvg());
		head.append(h2, ...(info ? [info] : []), close);
		const list = _rapierShareEl('div', 'export-choice-list');
		body.append(head, list); panel.append(body); dlg.append(panel);
		return {dlg, list};
	};
	const choice = (action, val, labelWords, extWords, btnId, descWords = '') => {
		const btn = _rapierShareEl('button', 'export-choice'); btn.type = 'button';
		if (btnId) btn.id = btnId;
		if (action) { btn.setAttribute('data-action', action); btn.setAttribute('data-value', val); }
		const lbl = _rapierShareEl('span', 'export-choice__label', extWords ? labelWords + ' ' : labelWords);
		if (extWords) lbl.append(_rapierShareEl('span', 'export-choice__ext', extWords));
		btn.append(lbl);
		if (descWords) btn.append(_rapierShareEl('span', 'export-choice__description', descWords));
		return btn;
	};
	if (id === 'export-overlay') {
		const {dlg, list} = shell('export-overlay', 'export-modal-title', 'export', 'close-export', 'close export choices',
			_rapierShareInfoBtn('export-info', 'export', 'about exporting'));
		const group = (title, ...rows) => {
			const box = _rapierShareEl('div', 'export-group');
			box.append(_rapierShareEl('h3', 'export-group__title', title), ...rows);
			list.append(box);
		};
		const card = _rapierShareEl('div', 'export-choice-card'); card.id = 'export-web-card';
		card.append(choice('export-choice', 'html-page', 'HTML page', '(.html)', 'export-web-page', 'Opens in any browser offline.'));
		const switches = [];
		for (const [key, prefix] of [['authorship', 'Authors: '], ['history', 'History: ']]) {
			const tog = _rapierShareEl('button', 'export-choice-toggle'); tog.type = 'button';
			tog.setAttribute('data-ledger-choice', key); tog.setAttribute('aria-pressed', 'false');
			const lbl = _rapierShareEl('span', 'export-choice-toggle__label', prefix);
			lbl.append(_rapierShareEl('span', 'export-choice-toggle__state', 'OFF'));
			tog.append(lbl); card.append(tog); switches.push(tog);
		}
		const authors = _rapierShareEl('p', 'export-choice__description', ''); authors.id = 'share-ledger-authors';
		const compat = _rapierShareEl('button', 'export-choice-toggle'); compat.type = 'button'; compat.id = 'share-image-compat-toggle';
		compat.setAttribute('aria-pressed', 'false');
		const compatText = _rapierShareEl('span', 'export-choice-toggle__text');
		const compatLbl = _rapierShareEl('span', 'export-choice-toggle__label', 'Image compatibility mode: ');
		compatLbl.append(_rapierShareEl('span', 'export-choice-toggle__state', 'OFF'));
		compatText.append(compatLbl, _rapierShareEl('span', 'export-choice-toggle__hint', '(much larger files)'));
		compat.append(compatText); switches.push(compat);
		card.append(authors, compat);
		for (const tog of switches) tog.addEventListener('click', () => _rapierShareCompatSet(tog, tog.getAttribute('aria-pressed') !== 'true'));
		group('documents',
			choice('export-choice', 'md', 'Markdown', '(.md)', '', 'Opens in any Markdown app.'),
			choice('export-choice', 'docx', 'Word', '(.docx)'),
			choice('export-choice', 'pdf', 'PDF', '(.pdf)'),
			choice('export-choice', 'txt', 'Text', '(.txt)'));
		group('web', card,
			choice('export-choice', 'html-editor', 'Portable editor', '(.rapier.html)', '', 'Rapier with your document inside, in one file. Opens in any browser offline.'),
			choice('export-choice', 'html-publishing', 'Publishing HTML', '(.html)', '', "To use as a page inside your own website or blog, using your site's styles."));
		const live = choice('', '', 'Collaborate live', '', 'share-live-document', 'Write or draw together with a private link.');
		const quote = choice('share-choice', 'card', 'Quote card', '(.png)', 'share-quote-card', 'Turns selected text into a picture.');
		quote.setAttribute('aria-disabled', 'true');
		const sendBack = choice('share-choice', 'return', 'Send back', '', 'share-send-back');
		sendBack.hidden = true;
		const sendBackStatus = _rapierShareEl('span', 'export-choice__description', ''); sendBackStatus.id = 'share-send-back-status';
		sendBackStatus.setAttribute('aria-live', 'polite'); sendBack.append(sendBackStatus);
		const pandoc = _rapierShareEl('button', 'export-choice-toggle export-choice-toggle--quiet');
		pandoc.type = 'button'; pandoc.id = 'copy-markdown-pandoc-toggle';
		pandoc.setAttribute('data-action', 'toggle-pandoc-dialect'); pandoc.setAttribute('aria-pressed', 'false');
		const textWrap = _rapierShareEl('span', 'export-choice-toggle__text');
		textWrap.append(_rapierShareEl('span', 'export-choice-toggle__label', 'for pandoc and quarto'));
		pandoc.append(textWrap, _rapierShareEl('span', 'export-choice-toggle__state', 'OFF'));
		group('copy', choice('copy-choice', 'markdown', 'Copy Markdown', ''), choice('copy-choice', 'plain', 'Copy plain text', ''), pandoc);
		group('more', live, quote, choice('share-choice', 'agent', 'Your agent', '', 'share-agent', 'Share document with your AI assistant.'), sendBack);
		const wear = () => { live.hidden = _rapierUiAndroid() || window.RapierPlatform?.environment.network === false; };
		wear();
		window.addEventListener('rapier:platform-state', wear);
		live.addEventListener('click', () => {
			if (live.hidden) return;
			closeDialog(dlg);
			if (typeof RapierParts !== 'undefined' && RapierParts.sealed()) { void _rapierFullEditorOnly('Live document'); return; }
			_rapierLive.openJoin();
		});
		dlg.addEventListener('click', event => { if (event.target === dlg) closeDialog(dlg); });
		document.body.append(dlg);
		if (refs) { refs.exportOverlay = dlg; refs.shareImageCompatToggle = compat; refs.pandocDialectToggle = pandoc; }
		if (typeof _rapierRenderPageReturn === 'function') _rapierRenderPageReturn();
		if (typeof _rapierRenderPandocDialectToggle === 'function') _rapierRenderPandocDialectToggle();
		return dlg;
	}
	if (id === 'share-overlay') {
		const {dlg, list} = shell('share-overlay', 'share-menu-title', 'share', 'close-share', 'close share choices',
			_rapierShareInfoBtn('share-info', 'share', 'about sharing'));
		const send = choice('share-choice', 'source', 'Share document', '', 'share-document');
		const wear = () => { send.hidden = !_rapierUiPlatformFacts().share; };
		wear();
		window.addEventListener('rapier:platform-state', wear);
		list.append(send, choice('copy-choice', 'formatted', 'Copy document', '', 'share-copy-document'));
		dlg.addEventListener('click', event => { if (event.target === dlg) closeDialog(dlg); });
		document.body.append(dlg);
		if (refs) refs.shareOverlay = dlg;
		return dlg;
	}
	if (id === 'editor-file-overlay') {
		const {dlg, list} = shell('editor-file-overlay', 'editor-file-title', 'include', 'editor-file:close', 'close', null);
		const choices = _rapierShareEl('div', 'export-choice-list editor-file-choices');
		const go = _rapierShareEl('button', 'export-choice'); go.type = 'button'; go.setAttribute('data-editor-file', 'go');
		const desc = _rapierShareEl('span', 'export-choice__description', ''); desc.setAttribute('aria-live', 'polite');
		go.append(_rapierShareEl('span', 'export-choice__label', ''), desc);
		list.append(choices, go);
		document.body.append(dlg);
		return dlg;
	}
	return null;
}

async function _rapierEditablePageChosen(captured, action, task) {
	const page = await _rapierPrepareEditablePage(captured, {also: _rapierEditablePageKeeps(), work: task});
	task.check(); task.end();
	const overlay = _rapierShareEnsureDialog('editor-file');
	if (!overlay) return page.write(page.needs);
	const list = overlay.querySelector('.editor-file-choices'), go = overlay.querySelector('[data-editor-file="go"]');
	const chosen = new Set(page.needs);
	let carried = ['authorship', 'history'].includes(captured.carried) && captured.ledger ? captured.carried : 'none';
	const toggle = (id, words, size) => {
		const row = document.createElement('button'), text = document.createElement('span'), label = document.createElement('span');
		const state = document.createElement('span');
		row.type = 'button'; row.className = 'export-choice-toggle'; row.dataset.editorFile = id;
		text.className = 'export-choice-toggle__text'; label.className = 'export-choice-toggle__label';
		state.className = 'export-choice-toggle__state';
		label.textContent = words; text.append(label);
		if (size != null) {
			const hint = document.createElement('span');
			hint.className = 'export-choice-toggle__hint'; hint.textContent = _rapierShareSize(size);
			text.append(hint);
		}
		row.append(text, state);
		return row;
	};
	const rows = page.choices.map(choice => toggle(choice.id, choice.label, choice.bytes));
	if (captured.ledger) {
		const note = document.createElement('p');
		note.className = 'export-choice__description'; note.textContent = 'History includes deleted text.';
		rows.push(toggle('ledger:authorship', 'Who wrote what'), toggle('ledger:history', 'The whole history'), note);
	}
	const missingNote = document.createElement('p');
	missingNote.className = 'export-choice__description';
	missingNote.dataset.editorFileMissing = '';
	missingNote.hidden = true;
	rows.push(missingNote);
	list.replaceChildren(...rows);
	go.querySelector('.export-choice__label').textContent = action;
	let written = null;
	const paint = () => {
		for (const row of list.querySelectorAll('[data-editor-file]')) {
			const id = row.dataset.editorFile, on = id.startsWith('ledger:') ? carried === id.slice(7) : chosen.has(id);
			row.setAttribute('aria-pressed', on ? 'true' : 'false');
			row.querySelector('.export-choice-toggle__state').textContent = on ? 'ON' : 'OFF';
		}
		written = page.write(chosen, carried);
		missingNote.textContent = written.missingWords || '';
		missingNote.hidden = !written.missingWords;
		go.querySelector('.export-choice__description').textContent = _rapierShareSize(written.blob.size);
	};
	paint();
	return new Promise(resolve => {
		const done = value => {
			overlay.removeEventListener('click', click);
			closeDialog(overlay);
			resolve(value);
		};
		const click = event => {
			const control = event.target.closest?.('[data-editor-file]');
			if (!control) return;
			const id = control.dataset.editorFile;
			if (id === 'go') done(written);
			else if (id === 'close') done(null);
			else if (id.startsWith('ledger:')) { carried = carried === id.slice(7) ? 'none' : id.slice(7); paint(); }
			else { if (chosen.has(id)) chosen.delete(id); else chosen.add(id); paint(); }
		};
		overlay.addEventListener('click', click);
		openDialog(overlay, {onEscape: () => done(null)});
	});
}

async function _rapierShareFile(options) {
	if (!_rapierEmbedFeatureAllowed('share')) return false;
	const opts = options || {};
	const blob = opts.blob;
	const filename = String(opts.filename || 'document');
	const mime = String(opts.mime || (blob && blob.type) || 'application/octet-stream');
	const platform = window.RapierPlatform;

	if (platform?.host.canShare && typeof platform.host.share === 'function') {
		try {
			const opened = await platform.host.share(blob, filename, mime) === true;
			if (opened) _rapierAnnounceShared(filename, blob);
			return opened;
		} catch (error) {
			if (error?.name === 'AbortError') return false;
			console.warn('[rapier] native share failed', error);
		}
	}

	if (platform && platform.environment.allowsWebShareFallback === true) {
		try {
			if (navigator.canShare && navigator.share && typeof File !== 'undefined') {
				const file = new File([blob], filename, { type: mime });
				if (navigator.canShare({ files: [file] })) {
					if (navigator.userActivation?.isActive === false && !await rapierConfirm({
						title: 'ready to share', message: filename, confirmLabel: 'Share',
					})) return false;
					await navigator.share({ files: [file], title: filename });
					_rapierAnnounceShared(filename, blob);
					return true;
				}
			}
		} catch (error) {
			if (error && error.name === 'AbortError') return false;
			console.warn('[rapier] share failed, falling back to save', error);
		}
	}

	const place = {};
	const saved = await _download(blob, filename, place);
	if (saved === true) {
		showToast('Saved ' + _rapierShareProduced(place.name || filename, blob) + (place.where || ''), 'success');
		return true;
	}
	if (saved === null) showToast('Couldn’t save ' + filename + '.', 'error');
	return false;
}

function _rapierShareProduced(filename, blob) {
	const bytes = blob && Number.isFinite(blob.size) ? blob.size : 0;
	return bytes ? filename + ' (' + _rapierShareSize(bytes) + ')' : filename;
}

function _rapierShareSize(bytes) {
	return bytes < 1e3 ? bytes + ' B' : bytes < 1e6 ? (bytes / 1e3).toFixed(1) + ' KB' : (bytes / 1e6).toFixed(1) + ' MB';
}

function _rapierAnnounceShared(filename, blob) {
	const produced = _rapierShareProduced(filename, blob);
	try { if (typeof srAnnounce === 'function') srAnnounce('shared ' + produced); } catch (_) {}
}

async function _rapierSendBack() {
	if (!_rapierPageReturnCurrent()) return false;
	_rapierRenderPageReturn();
	const {state} = _rapierPageReturn;
	if (['expired', 'large', 'refused'].includes(state)) return rapierSave({forceSaveAs: true});
	if (state === 'waiting' && Date.now() - _rapierPageReturn.since < 1000) return false;
	if (state === 'waiting') { _rapierPageReturn.line?.stop?.(); _rapierPageReturn.handed.clear(); _rapierReturnKept(false); _rapierReturnIs('ready'); return false; }
	_rapierPageReturn.since = Date.now(); _rapierPageReturn.has = null; _rapierPageReturn.handed.clear();
	if (/\/return\/rpret_u?[a-f0-9]{64}\.return_[a-f0-9]{32}$/.test(_rapierPageReturn.address)) return _rapierReturnConfirm();
	_rapierReturnKept(true);
	_rapierReturnWait();
	return true;
}
function _rapierReturnConfirm() {
	const {address} = _rapierPageReturn, {origin} = new URL(address), popup = window.open(address, '_blank', 'popup');
	if (!popup) { showToast('Open the return page to authorize this upload.', 'error'); return false; }
	let started = false, port;
	const finish = state => {
		window.removeEventListener('message', ready); clearInterval(watch);
		if (_rapierPageReturn.line !== line) return;
		_rapierPageReturn.line = null;
		if (state === 'taken') void _rapierReturnTaken('window'); else _rapierReturnIs(state);
	};
	const ready = async event => {
		if (event.source !== popup || event.origin !== origin || started) return;
		if (event.data?.type === 'rapier-return-unavailable') { started = true; return finish({410: 'expired', 404: 'refused'}[event.data.status] || 'ready'); }
		if (event.data?.type !== 'rapier-return-ready') return;
		started = true;
		const captured = await _rapierCaptureSettledExternalDocument();
		_rapierRenderPageReturn();
		if (!captured || _rapierPageReturn.line !== line || !_rapierPageReturnCurrent() || !_rapierMutationStampSharesDocument(captured.stamp)) { popup.close(); return finish('ready'); }
		_rapierPageReturn.handed.set('window', RapierLedger.sha256(captured.canonical));
		const channel = new MessageChannel(); port = channel.port1;
		port.onmessage = ({data}) => {
			if (data?.type === 'rapier-return-state' && _rapierPageReturn.line === line) _rapierReturnIs('waiting', data.why === 'waiting' ? '' : data.why);
			if (data?.type === 'rapier-return-result') finish(data.status === 200 && data.answer?.accepted === true ? 'taken' : {410: 'expired', 413: 'large', 400: 'refused'}[data.status] || 'ready');
		};
		popup.postMessage({type: 'rapier-return-document', name: captured.metadata.filename, source: (captured.metadata.bom ? '\uFEFF' : '') + await _rapierFileText(captured.canonical, captured.metadata)}, origin, [channel.port2]);
	};
	const line = {close: () => { setTimeout(() => popup.close(), 300); finish('ready'); }, stop: () => port?.postMessage({type: 'rapier-return-stop'})}, watch = setInterval(() => { if (popup.closed) finish('ready'); }, 500);
	_rapierPageReturn.line = line;
	window.addEventListener('message', ready);
	_rapierReturnIs('waiting');
	return true;
}
function _rapierReturnIs(state, why = '') {
	if (state === 'large') _rapierPageReturn.has = _rapierSourceText();
	Object.assign(_rapierPageReturn, {state, why: state === 'waiting' && ['reading', 'offline', 'busy'].includes(why) ? why : ''}); _rapierRenderPageReturn();
}
async function _rapierReturnTaken(mark) {
	const {address, handed} = _rapierPageReturn, now = await _rapierCaptureSettledExternalDocument();
	if (_rapierPageReturn.address !== address || !_rapierPageReturnCurrent()) return;
	const whole = !!now && RapierLedger.sha256(now.canonical) === handed.get(mark);
	handed.clear(); _rapierReturnKept(false);
	_rapierPageReturn.has = whole ? _rapierSourceText() : null;
	_rapierReturnIs(whole ? 'taken' : 'changed'); if (whole) showToast(_RAPIER_RETURN_WORDS.taken, 'success');
}

const _rapierReturnAt = mark => _rapierPageReturn.address + '?from=' + _rapierPageReturn.from + (mark ? '&copy=' + mark : '');
function _rapierReturnWait(quiet = 1000, why = _rapierPageReturn.why) {
	_rapierReturnIs('waiting', why);
	if (_rapierPageReturn.state !== 'waiting') return;
	const last = [..._rapierPageReturn.handed.keys()].at(-1), line = new WebSocket(_rapierReturnAt(last).replace('https:', 'wss:')), ours = () => _rapierPageReturn.line === line;
	_rapierPageReturn.line = line;
	let heard = true, open = false, asked = 0;
	const say = why => { if (ours()) _rapierReturnIs('waiting', why); };
	const blocked = event => { if (event.blockedURI?.startsWith('wss:') && ours()) { _rapierReturnKept(false); _rapierReturnIs('refused'); } };
	const lost = setTimeout(() => { if (!open) say('offline'); }, 10000);
	const sound = setInterval(() => {
		if (!open) return;
		if (!heard && Date.now() - asked < 15000) return ended({code: 1006});
		heard = false; asked = Date.now(); line.send('{"type":"check"}');
	}, 10000);
	const ended = event => {
		clearTimeout(lost); clearInterval(sound); document.removeEventListener('securitypolicyviolation', blocked); removeEventListener('offline', gone);
		if (!ours()) return;
		_rapierPageReturn.line = null;
		if (event.code === 4001) return void _rapierReturnTaken(event.reason);
		if (event.code === 1008) { _rapierReturnKept(false); return _rapierReturnIs('expired'); }
		if (event.code === 4000) { _rapierReturnIs('ready'); return void showToast(_RAPIER_RETURN_WORDS.unsent, 'info'); }
		const again = () => _rapierPageReturn.state === 'waiting' && !_rapierPageReturn.line && _rapierPageReturnCurrent();
		const next = event.code === 1013 ? 'busy' : open ? _rapierPageReturn.why : 'offline';
		if (event.code === 1013) _rapierReturnIs('waiting', 'busy');
		setTimeout(() => { if (again()) _rapierReturnWait(open ? 1000 : Math.min(quiet * 2, 60000), next); }, open ? 1000 : quiet);
	};
	const gone = () => { say('offline'); ended({code: 1006}); };
	line.stop = () => { if (line.readyState === 1) line.send('{"type":"stop"}'); };
	document.addEventListener('securitypolicyviolation', blocked); addEventListener('offline', gone);
	line.addEventListener('message', event => {
		const {type, copy} = JSON.parse(event.data); heard = open = true;
		if (type === 'waiting') say({held: 'reading', gone: 'unsure'}[copy] || '');
		if (type === 'wanted') void _rapierReturnHandOver(line, say);
	});
	line.addEventListener('close', ended);
}
async function _rapierReturnHandOver(line, say) {
	const captured = await _rapierCaptureSettledExternalDocument();
	_rapierRenderPageReturn();
	const ours = () => _rapierPageReturn.line === line;
	if (!captured || !ours() || !_rapierPageReturnCurrent() || !_rapierMutationStampSharesDocument(captured.stamp)) return;
	const {handed} = _rapierPageReturn, mark = _rapierReturnMark();
	handed.set(mark, RapierLedger.sha256(captured.canonical)); if (handed.size > 8) handed.delete(handed.keys().next().value);
	_rapierReturnKept(true);
	let answer;
	for (let tries = 0; ours() && tries < 4; tries++) {
		answer = await fetch(_rapierReturnAt(mark), {
			method: 'POST', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', cache: 'no-store',
			headers: {'Content-Type': 'text/markdown;charset=utf-8', 'X-Rapier-Name': encodeURIComponent(captured.metadata.filename)},
			body: (captured.metadata.bom ? '\uFEFF' : '') + await _rapierFileText(captured.canonical, captured.metadata),
		}).catch(() => null);
		if (answer?.ok) return say('reading');
		if (answer && ![429, 503].includes(answer.status)) {
			handed.delete(mark);
			if (!ours()) return;
			if (answer.status === 403) return void _rapierReturnKept(true);
			_rapierReturnKept(false);
			return _rapierReturnIs({413: 'large', 507: 'large', 404: 'expired', 410: 'expired'}[answer.status] || 'refused');
		}
		await new Promise(done => setTimeout(done, 2000));
	}
	say(answer ? 'busy' : 'offline');
}

async function rapierShare(kind) {
	if (!_rapierEmbedFeatureAllowed('share')) return false;
	if (kind === 'agent') return _rapierShareForAgent();
	let captured;
	if (typeof _rapierMoveOn === 'function') _rapierMoveOn();
	const requested = _rapierMutationStamp(), current = () => _rapierMutationStampSharesDocument(requested);
	const task = _rapierProgressTask({leaves: true, label: kind === 'web' ? 'Sharing web page' : 'Sharing file', size: rapier.document.source.length, current});
	const work = task;
	try {
		await task.yield(0);
		const ledgerChoice = _rapierShareLedgerChoice();
		captured = await _rapierCaptureSettledExternalDocument({carried: kind === 'editor' ? 'history' : ledgerChoice});
		if (!captured) return false;
		captured = {...captured, work, ...(kind === 'editor' ? {carried: ledgerChoice} : {})};
		task.check();
		if (kind !== 'web' && kind !== 'editor' && captured.ledger && captured.metadata.docKind !== 'markdown') throw new Error('Choose web page to carry authorship or history with a code or plain-text document.');
		if (kind !== 'web' && kind !== 'editor') {
			const carriedCode = /\.rapier\.html$/i.test(captured.metadata.saveName) && captured.metadata.docKind === 'code' &&
				captured.metadata.codeName && !/\.rapier\.html$/i.test(captured.metadata.codeName) ? captured.metadata.codeName : '';
			const sourceName = carriedCode || captured.metadata.saveName.replace(/\.rapier\.html$/i, captured.metadata.docKind === 'markdown' ? '.md' : '.txt');
			const sourceMime = carriedCode ? _rapierMediaTypeForFilename(carriedCode)
				: sourceName === captured.metadata.saveName ? captured.metadata.mime
				: captured.metadata.docKind === 'markdown' ? 'text/markdown' : 'text/plain';
			const canonical = await _rapierSourceWithoutPlace(captured.canonical, captured.metadata, task.signal);
			task.check(); task.end();
			return await _rapierShareFile({
			blob: new Blob([RapierLedgerCarried.writeDocument((captured.metadata.bom ? '\uFEFF' : '') + (captured.ledger && captured.carried !== 'none' ? canonical : await _rapierFileText(canonical, captured.metadata)),
				_rapierLedgerParts(canonical, captured.ledger, captured.carried))], {type: sourceMime}),
			filename: sourceName, mime: sourceMime,
			});
		}
		const page = await (kind === 'editor' ? _rapierEditablePageChosen(captured, 'share', task) : _rapierRenderModule('render')._rapierBuildSharedPage(_rapierTitledCapture(captured)));
		if (!page) return false;
		task.check(); task.end();
		const shared = await _rapierShareFile({...page, mime: 'text/html'});
		if (shared && page.linkedWords) showToast(page.linkedWords, 'info');
		return shared;
	} catch (error) {
		if (error?.name !== 'AbortError' && error?.code !== 'cancelled' || !current()) showToast('Couldn’t share.', 'error', null, error);
		return false;
	} finally { task.end(); _rapierShareLedgerReset(); }
}

async function _rapierShareForAgent() {
	const part = _rapierQuoteCurrent()?.markdown || '';
	const captured = await _rapierCaptureSettledExternalDocument({});
	if (!captured) return false;
	const text = _rapierAgentMessage(await _rapierFileText(await _rapierSourceWithoutPlace(captured.canonical, captured.metadata), captured.metadata), part);
	const platform = window.RapierPlatform;
	if (platform?.environment.allowsWebShareFallback === true && navigator.share && navigator.canShare?.({text})) {
		try { await navigator.share({text}); return true; }
		catch (error) { if (error?.name === 'AbortError') return false; }
	}
	const copied = await _rapierWriteTextClipboard(text);
	if (copied === null) return false;
	showToast(copied ? 'Copied for your agent' : 'Couldn’t copy.', copied ? 'success' : 'error');
	return copied;
}

async function _rapierExportPage(captured, exportTo, task) {
	try {
		const page = await _rapierRenderModule('render')._rapierBuildSharedPage(_rapierTitledCapture(captured));
		if (!page) return false;
		task.check(); task.end();
		const saved = await _rapierExportSave(page.blob, page.filename, exportTo, task);
		if (saved && page.linkedWords) showToast(page.linkedWords, 'info');
		return saved;
	} finally { _rapierShareLedgerReset(); }
}

function _rapierShareCompatSet(toggle, on) {
	if (!toggle) return;
	if (on && toggle.dataset?.ledgerChoice) {
		for (const other of document.querySelectorAll('[data-ledger-choice]')) if (other !== toggle) _rapierShareCompatSet(other, false);
	}
	toggle.setAttribute('aria-pressed', on ? 'true' : 'false');
	const state = toggle.querySelector('.export-choice-toggle__state');
	if (state) state.textContent = on ? 'ON' : 'OFF';
}

function _rapierShareLedgerChoice() {
	return document.querySelector('[data-ledger-choice][aria-pressed="true"]')?.dataset.ledgerChoice || 'none';
}

function _rapierShareLedgerReset() {
	for (const toggle of document.querySelectorAll('[data-ledger-choice]')) _rapierShareCompatSet(toggle, false);
	const names = document.getElementById('share-ledger-authors');
	if (names) {
		const actors = [...new Set(rapier.undo.ledger.filter(row => row.transaction.actor.kind === 'agent').map(row => row.transaction.actor.id))];
		names.textContent = actors.length ? 'Recorded agent names and doors: ' + actors.join('; ') + '. These are host-supplied labels, not verified identities.' : '';
	}
}

function _rapierQuoteOffer() {
	const choice = document.getElementById('share-quote-card');
	if (choice) choice.setAttribute('aria-disabled', _rapierQuoteCurrent() ? 'false' : 'true');
}

const _RAPIER_QUOTE_SHAPES = [{height: 540, smallest: 17}, {height: 675, smallest: 13}];

async function _rapierShareQuoteCard() {
	const held = _rapierQuoteCurrent();
	if (!held) return false;
	const task = _rapierProgressTask({still: true, label: 'Making quote card', size: held.markdown.length, current: () => _rapierQuoteCurrent() === held});
	let frame;
	try {
		await task.yield(0);
		const metadata = {..._rapierGetDocumentMetadata(), bom: false};
		const context = await _rapierPrepareInterchangeContext({kind: 'share', work: task}, {canonical: held.markdown, metadata, work: task});
		const artifact = await _rapierRenderModule('render')._rapierBuildArtifact({kind: 'page', scripts: false}, context);
		await task.yield();
		const paper = await RapierDrawCore._rapierDrawPaperRequest('hot-press', {ready: true, now: () => performance.now(), pause: () => task.yield()});
		task.check();
		const escape = _rapierRenderModule('render-sanitize').escapeRapierHtmlText;
		frame = document.createElement('iframe');
		frame.setAttribute('sandbox', 'allow-same-origin');
		frame.setAttribute('aria-hidden', 'true'); frame.tabIndex = -1;
		frame.style.cssText = 'position:fixed;left:-100000px;top:0;width:540px;height:675px;border:0;pointer-events:none';
		const loaded = new Promise(resolve => frame.addEventListener('load', resolve, {once: true}));
		frame.srcdoc = '<!doctype html><html lang="' + escape(artifact.language) + '" data-rapier-theme="light"><head><meta charset="utf-8">' +
			'<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data:; font-src data:; style-src \'unsafe-inline\'">' +
			'<style>' + artifact.css + '\nhtml,body{background:none!important;margin:0}' +
			'.card{position:relative;display:flex;flex-direction:column;justify-content:center;width:540px;padding:64px 60px;overflow:hidden}' +
			'.card figure{display:flex;justify-content:center;margin:0 0 32px}.card figure img{width:100%;height:220px;object-fit:contain}' +
			'.card .rapier-page{width:auto;margin:0;padding:0;text-wrap:pretty}.card .footnotes,.card .footnotes-sep{display:none}' +
			'.card .mark{position:absolute;right:60px;bottom:30px;margin:0;font:500 10px/1 var(--md-font-sans);color:var(--md-color-text-subtle)}' +
			'</style></head><body class="light"><div class="card">' +
			(held.picture ? '<figure><img alt="" src="' + escape(held.picture) + '"></figure>' : '') +
			'<main class="' + artifact.docClass + '" data-md-theme="light">' + artifact.bodyHtml + '</main><p class="mark">rapier</p></div></body></html>';
		document.body.append(frame);
		await loaded;
		const page = frame.contentDocument, card = page.querySelector('.card'), main = card.querySelector('main');
		for (const image of page.querySelectorAll('img')) await image.decode();
		await page.fonts.ready;
		await task.yield();
		const fits = (shape, unit) => {
			main.style.setProperty('--md-unit', unit + 'px');
			card.style.height = shape.height + 'px';
			const inner = card.clientHeight - 128, used = [...card.children].filter(node => !node.matches('.mark'))
				.reduce((sum, node) => sum + node.getBoundingClientRect().height, 0) + (held.picture ? 32 : 0);
			return used <= inner && main.scrollWidth <= main.clientWidth;
		};
		let shape = null, unit = 0;
		for (const candidate of _RAPIER_QUOTE_SHAPES) {
			for (unit = 26; unit >= candidate.smallest && !fits(candidate, unit); unit--);
			if (unit >= candidate.smallest) { shape = candidate; break; }
		}
		if (!shape) throw new Error('select fewer words.');
		fits(shape, unit);
		const words = await RapierVisualCapture.captureVisual({root: card, clip: {x: 0, y: 0, width: 540, height: shape.height},
			scale: 2, transparent: true, pixels: true, signal: task.signal});
		task.check();
		const canvas = document.createElement('canvas'), context2d = canvas.getContext('2d');
		canvas.width = words.width; canvas.height = words.height;
		context2d.fillStyle = await _rapierQuotePaper(paper, context2d);
		context2d.fillRect(0, 0, canvas.width, canvas.height);
		const rgba = new Uint8ClampedArray(words.width * words.height * 4);
		for (let at = 0; at < words.alpha.length; at++) rgba.set([words.rgb[at * 3], words.rgb[at * 3 + 1], words.rgb[at * 3 + 2], words.alpha[at]], at * 4);
		context2d.drawImage(await createImageBitmap(new ImageData(rgba, words.width, words.height)), 0, 0);
		const blob = await _rapierPngWithText(await _rapierCanvasBlob(canvas, 'image/png'), await _rapierQuoteDrawnPictures(held.markdown, main));
		canvas.width = canvas.height = 0;
		task.check(); task.end();
		return await _rapierShareFile({blob, filename: held.name + '-quote.png', mime: 'image/png'});
	} catch (error) {
		if (error?.name !== 'AbortError') showToast('Couldn’t make the quote card.', 'error', null, error);
		return false;
	} finally { task.end(); frame?.remove(); }
}

async function _rapierQuoteDrawnPictures(markdown, main) {
	const smaller = (src, image, width, height) => {
		const scale = Math.min(1, width / image.naturalWidth, height / image.naturalHeight);
		if (!(scale < 1)) return;
		const canvas = document.createElement('canvas');
		canvas.width = Math.max(1, Math.round(image.naturalWidth * scale)); canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
		canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
		const type = /^data:image\/(?:jpeg|webp)[;,]/.test(src) ? src.slice(5, src.search(/[;,]/)) : 'image/png';
		const resized = canvas.toDataURL(type, 0.92);
		markdown = markdown.replaceAll(src, resized); drawn.add(resized);
		canvas.width = canvas.height = 0;
	};
	const drawn = new Set();
	for (const image of main.querySelectorAll('img')) {
		const src = image.getAttribute('src') || '', rect = image.getBoundingClientRect();
		if (!src.startsWith('data:image/') || !markdown.includes(src) || !image.naturalWidth || !rect.width || !rect.height) continue;
		drawn.add(src);
		smaller(src, image, rect.width * 2, rect.height * 2);
	}
	for (const src of new Set(markdown.match(/data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]+/gi) || [])) {
		if (drawn.has(src)) continue;
		let exact = 'rapier-undrawn-picture', labels = [];
		while (markdown.includes(exact)) exact += '-';
		markdown = markdown.replaceAll(src, exact)
			.replace(new RegExp('!\\[[^\\]\\n]*\\]\\(\\s*<?' + exact + '>?(?:\\s+(?:"[^"\\n]*"|\'[^\'\\n]*\'|\\([^)\\n]*\\)))?\\s*\\)', 'g'), '')
			.replace(new RegExp('<img\\b[^>]*\\bsrc\\s*=\\s*["\']' + exact + '["\'][^>]*>', 'gi'), '')
			.replace(new RegExp('^ {0,3}\\[([^\\]\\n]+)\\]:[ \\t]*<?' + exact + '>?[^\\n]*(?:\\n|$)', 'gm'), (_, label) => { labels.push(label.toLowerCase()); return ''; });
		for (const label of labels) markdown = markdown.replace(/!\[([^\]\n]*)\](?:\[([^\]\n]*)\]|(?!\())/g, (whole, text, reference) =>
			(reference === undefined || reference === '' ? text : reference).toLowerCase() === label ? '' : whole);
		markdown = markdown.replaceAll(exact, '');
	}
	return markdown;
}

async function _rapierPngWithText(png, text) {
	const bytes = new Uint8Array(await png.arrayBuffer()), encoder = new TextEncoder();
	const tail = bytes.length - 12;
	if (tail < 8 || bytes[0] !== 0x89 || bytes[1] !== 0x50 || bytes[2] !== 0x4e || bytes[3] !== 0x47 ||
		bytes[4] !== 0x0d || bytes[5] !== 0x0a || bytes[6] !== 0x1a || bytes[7] !== 0x0a ||
		String.fromCharCode(...bytes.subarray(tail + 4, tail + 8)) !== 'IEND') return png;
	const data = new Uint8Array([...encoder.encode('rapier:markdown\0\0\0\0\0'), ...encoder.encode(text)]);
	const chunk = new Uint8Array(12 + data.length), view = new DataView(chunk.buffer);
	view.setUint32(0, data.length); chunk.set(encoder.encode('iTXt'), 4); chunk.set(data, 8);
	view.setUint32(8 + data.length, RapierCodecs.crc32(chunk.subarray(4, 8 + data.length)));
	return new Blob([bytes.subarray(0, tail), chunk, bytes.subarray(tail)], {type: 'image/png'});
}

async function _rapierQuotePaper(paper, context2d) {
	const image = new Image();
	image.src = paper.url;
	await image.decode();
	return context2d.createPattern(image, 'repeat');
}

function _rapierSvgCarriesJxl(assets, url) {
	try { return new TextDecoder().decode(assets.decodeDataImage(url)).includes('data:image/jxl;base64,'); } catch (_) { return false; }
}

async function _rapierPortableMarkdownForCopy(canonical, work = null) {
	const notice = error => {
		if (error?.code !== 'IMAGE_JXL_UNREADABLE' && error?.code !== 'IMAGE_DAMAGED') return false;
		showToast('Copied. Pictures stay JPEG XL.', 'info', null, error);
		return true;
	};
	try { canonical = (await _rapierDocumentObjects.materialize(canonical, {signal: work?.signal})).source; }
	catch (error) { if (notice(error)) return canonical; throw error; }
	const assets = globalThis.RapierImageAssets;
	if (!assets || !/data:image\/(?:jxl|svg\+xml)/i.test(canonical)) return canonical;
	try {
		const substitutions = new Map();
		const destinations = (work ? await _rapierRenderModule('render')._rapierDataImageDestinationsAsync(canonical, work)
			: _rapierImageDestinations(canonical, url => !!assets.dataImage(url))).sort((a, b) => b.start - a.start);
		const root = document.createElement('div');
		for (const url of new Set(destinations.map(row => row.destination))) {
			const codec = assets.dataImage(url)?.codec;
			if (codec !== 'image/jxl' && !(codec === 'image/svg+xml' && _rapierSvgCarriesJxl(assets, url))) continue;
			const image = document.createElement('img');
			image.setAttribute('src', url);
			if (codec === 'image/svg+xml') image.setAttribute('data-rapier-image-url', url);
			root.appendChild(image);
		}
		if (!root.childElementCount) return canonical;
		await globalThis.RapierEmbeddedImages.materialize(root, canonical, substitutions, {signal: work?.signal, work, progress: work ? fraction => work.onProgress?.(.4 + .4 * fraction) : null});
		if (!substitutions.size) return canonical;
		let out = canonical;
		for (const row of destinations) {
			const shown = substitutions.get(row.destination);
			if (shown) out = out.slice(0, row.start) + shown + out.slice(row.end);
		}
		return out;
	} catch (error) {
		if (error?.name === 'AbortError' || error?.code === 'cancelled') throw error;
		notice(error);
		return canonical;
	}
}

async function rapierCopy(kind, suppliedCapture = null) {
	let captured = suppliedCapture;
	const requestedDocument = captured ? null : _rapierMutationStamp();
	const task = _rapierProgressTask({still: true, label: 'Copying', size: kind === 'formatted' ? (captured ? captured.canonical.length : rapier.document.source.length) : 0,
		current: () => captured ? !captured.stamp || _rapierMutationStampIsCurrent(captured.stamp)
			: _rapierMutationStampSharesDocument(requestedDocument) && requestedDocument.loadToken === Number(rapier.identity.loadToken || 0)});
	const work = task;
	try {
	await task.yield(0);
	if (!captured) captured = await _rapierCaptureSettledExternalDocument({work});
	if (!captured) return false;
	task.check();
	const requested = kind === 'formatted' || kind === 'plain' || kind === 'semantic' ? kind : 'markdown';
	const metadata = captured.metadata, canonical = await _rapierFileText(await _rapierSourceWithoutPlace(captured.canonical, metadata, task.signal), metadata);

	if (requested === 'markdown' || requested === 'semantic') {

		const portable = metadata.docKind === 'markdown' ? await _rapierPortableMarkdownForCopy(canonical, work) : canonical;
		const dialect = requested === 'semantic' ? 'semantic-markdown' : _rapierPandocDialectEnabled() ? 'pandoc' : null;
		const text = metadata.docKind === 'markdown' && dialect
			? await _rapierExportParse(portable, {kind: dialect, work}) : portable;
		task.check();
		const copied = await _rapierWriteTextClipboard(text, work);
		if (copied === null) return false;
		showToast(copied
			? (metadata.docKind === 'markdown' ? 'Copied Markdown' : 'Copied source')
			: 'Couldn’t copy. Select all and copy.', copied ? 'success' : 'error');
		return copied;
	}

	if (requested === 'plain' && metadata.docKind !== 'markdown') {
		task.check();
		const copied = await _rapierWriteTextClipboard(canonical, work);
		if (copied === null) return false;
		showToast(copied ? 'Copied text' : 'Couldn’t copy. Select all and copy.', copied ? 'success' : 'error');
		return copied;
	}

	const renderer = _rapierRenderModule('render-markdown');
	const payload = await renderer._rapierClipboardPayloadAsync(canonical, metadata, {
		baseName: _rapierExportStem(metadata.filename), formatted: requested === 'formatted', work,
		materialize: async root => {
			try { await globalThis.RapierEmbeddedImages.materialize(root, canonical, null, {signal: task.signal, work, progress: fraction => work.onProgress(.6 + .1 * fraction)});
				await _rapierDocumentObjects.materialize(canonical, {root, signal: task.signal, strict: true}); }
			catch (error) { if (error?.name === 'AbortError') throw error; showToast('Couldn’t copy the picture.', 'error', null, error); return false; }
		},
	});
	if (!payload) return false;
	const {plain, html} = payload;
	await task.yield(.8);

	if (requested === 'plain') {
		task.check();
		const copied = await _rapierWriteTextClipboard(plain, work);
		if (copied === null) return false;
		showToast(copied ? 'Copied text' : 'Couldn’t copy. Select all and copy.', copied ? 'success' : 'error');
		return copied;
	}

	const markdown = metadata.docKind === 'markdown' ? await _rapierPortableMarkdownForCopy(canonical, work) : canonical;
	task.check();
	const formatted = await _rapierWriteClipboardFormats(html, plain, markdown, work);
	if (formatted === null) return false;
	if (formatted) {
		showToast('Copied', 'success');
		return true;
	}

	if (payload.withoutPictures) {
		const lightHtml = await payload.withoutPictures();
		task.check();
		const lightFormatted = await _rapierWriteClipboardFormats(lightHtml, plain, canonical, work);
		if (lightFormatted === null) return false;
		if (lightFormatted) {
			showToast('Copied without pictures', 'info');
			return true;
		}
	}

	task.check();
	const plainFallback = await _rapierWriteTextClipboard(plain, work);
	if (plainFallback === null) return false;
	showToast(plainFallback ? 'Copied as text' : 'Couldn’t copy.', plainFallback ? 'info' : 'error');
	return plainFallback;
	} catch (error) {
		if (error?.name !== 'AbortError' && error?.code !== 'cancelled') showToast('Couldn’t copy.', 'error', null, error);
		return false;
	} finally { task.end(); }
}

async function _rapierExportSave(blob, filename, exportTo, task, note = '') {
	const place = {};
	const saved = exportTo ? _rapierExportOutcome(await exportTo(blob, {check: task.check}), place) : await _download(blob, filename, place);
	if (saved === null) showToast('Couldn’t save ' + filename, 'error');
	else if (saved === true && (place.where || note || window.RapierPlatform?.environment?.native === true)) showToast('Saved ' + (place.name || filename) + (place.where || '') + (note ? ' · ' + note : ''), note ? 'info' : 'success');
	return saved === true;
}

function _rapierAgentMessage(markdown, part) {
	const fence = text => {
		const source = String(text);
		let need = 3, run = 0;
		for (let i = 0; i < source.length; i++) {
			if (source.charCodeAt(i) === 0x60) { if (++run + 1 > need) need = run + 1; }
			else run = 0;
		}
		return '`'.repeat(need);
	};
	const block = text => fence(text) + 'markdown\n' + text + (text.endsWith('\n') ? '' : '\n') + fence(text);
	const ask = 'Open this in Rapier and work on it with me (Rapier\'s connector: https://mcp.rapier.website/mcp).';
	return ask +
		(part ? '\n\nStart with this part:\n\n' + block(part) : '') + '\n\nThe document:\n\n' + block(markdown);
}

function _rapierPageDroppedStylePictures(canonical) {
	if (!md || !/\bstyle\s*=/i.test(canonical)) return 0;
	const picture = /(?:url|image|image-set|-webkit-image-set|element|paint)\s*\(/i, local = /\burl\(\s*(['"]?)#[a-z0-9_.:-]+\1\s*\)/gi;
	const entities = value => value.replace(/&(?:quot|#34|#x22);/gi, '"').replace(/&(?:apos|#39|#x27);/gi, "'").replace(/&amp;/gi, '&');
	let count = 0;
	const scan = html => {
		for (const tag of html.matchAll(/<[a-z][^\s/>]*(?:\s+[^>]*)?>/gi))
			for (const attribute of tag[0].matchAll(/\sstyle\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/gi))
				if (picture.test(entities(attribute[1] ?? attribute[2] ?? attribute[3]).replace(local, ''))) { count++; break; }
	};
	const walk = tokens => { for (const token of tokens || []) {
		if (token.type === 'html_block' || token.type === 'html_inline') scan(token.content);
		walk(token.children);
	} };
	walk(md.parse(canonical, _rapierMarkdownEnvironment()));
	return count;
}
