// SPDX-License-Identifier: AGPL-3.0-only

function rapierListenHost() {
	const host = globalThis.RapierPlatform?.host;
	return host?.voiceBegin && host.voicePcm && host.voicePause && host.voiceEnd ? host : null;
}

function rapierListenBrowser() {
	const C = globalThis.SpeechRecognition;
	return C && 'processLocally' in C.prototype && typeof C.available === 'function' ? C : null;
}

function rapierListenRecognizer(C, lang) {
	const recognition = new C();
	recognition.processLocally = true;
	if (recognition.processLocally !== true) return null;
	recognition.lang = lang;
	recognition.continuous = true;
	recognition.interimResults = true;
	return recognition;
}

function rapierListenTap(stream, take) {
	const Context = globalThis.AudioContext;
	if (!Context || !stream) return null;
	let context = null, nodes = [];
	const stop = () => {
		for (const node of nodes) { try { node.disconnect(); } catch (_) {} }
		nodes = [];
		if (context) { try { void context.close().catch(() => {}); } catch (_) {} context = null; }
	};
	try {
		context = new Context({sampleRate: 16000});
		const source = context.createMediaStreamSource(stream), node = context.createScriptProcessor(4096, 1, 1), mute = context.createGain();
		mute.gain.value = 0;
		source.connect(node); node.connect(mute); mute.connect(context.destination);
		nodes = [source, node, mute];
		node.onaudioprocess = e => {
			const input = e.inputBuffer.getChannelData(0), pcm = new Int16Array(input.length);
			for (let i = 0; i < input.length; i++) { const v = Math.max(-1, Math.min(1, input[i])); pcm[i] = v < 0 ? v * 32768 : v * 32767; }
			take(new Uint8Array(pcm.buffer).toBase64());
		};
		if (context.state === 'suspended') void context.resume().catch(() => {});
		return {stop};
	} catch (_) { stop(); return null; }
}

const RAPIER_LISTEN_SILENCE_MS = 3000, RAPIER_LISTEN_FIRST_MS = 8000, RAPIER_LISTEN_SETTLE_MS = 3500;
const RAPIER_LISTEN_DOWNLOAD_MS = 60000;
const _rapierListen = {offer: null, job: null, downloading: false, stalled: false};

function _rapierListenLang() { return navigator.language || 'en-US'; }

function _rapierListenOffer() {
	return _rapierListen.offer ||= (async () => {
		try {
			const native = globalThis.RapierPlatform?.environment?.id;
			if (native && native !== 'web') {
				const host = rapierListenHost();
				if (!host?.voiceCheck || !navigator.mediaDevices?.getUserMedia) return 'none';
				return (await host.voiceCheck(_rapierListenLang()))?.words === 'live' ? 'ready' : 'none';
			}
			const C = rapierListenBrowser();
			if (!C || navigator.userAgentData?.brands?.some(b => b.brand === 'HeadlessChrome')) return 'none';
			const state = await C.available({langs: [_rapierListenLang()], processLocally: true});
			return state === 'available' ? 'ready' : state === 'downloadable' ? 'download' : state === 'downloading' ? _rapierListen.stalled ? 'download' : 'downloading' : 'none';
		} catch (_) { return 'none'; }
	})();
}

function _rapierListenPlace() {
	const field = document.activeElement;
	if (field?.matches?.('#editor-blocks textarea') && !field.readOnly)
		return {field, root: null, block: _activeBlockEditContext()?.block.id ?? null};
	const open = _activeBlockEditContext(), selection = getSelection();
	return open && selection.rangeCount && open.editDiv.contains(selection.focusNode) ? {field: null, root: open.editDiv, block: open.block.id} : null;
}

function _rapierListenBefore(place) {
	if (place.field) {
		const {field} = place;
		return {text: field.value.slice(0, field.selectionStart), after: field.value.slice(field.selectionEnd, field.selectionEnd + 1), back(count) { field.setSelectionRange(field.selectionStart - count, field.selectionEnd); }};
	}
	const selection = getSelection(), caret = selection.getRangeAt(0), nodes = [];
	const walker = document.createTreeWalker(place.root, NodeFilter.SHOW_TEXT);
	let after = '';
	for (let node; (node = walker.nextNode());) {
		const from = caret.comparePoint(node, 0), to = caret.comparePoint(node, node.length);
		if (from < 0) nodes.push({node, end: node === caret.startContainer ? caret.startOffset : node.length});
		if (to > 0 && !after) after = node.data.slice(node === caret.endContainer ? caret.endOffset : 0)[0] || '';
	}
	const line = nodes.at(-1)?.node.parentElement?.closest('li, td, th, p, h1, h2, h3, h4, h5, h6, blockquote, div');
	const here = line && line.contains(caret.startContainer) ? nodes.filter(({node}) => line.contains(node)) : [];
	return {
		text: here.map(({node, end}) => node.data.slice(0, end)).join(''), after,
		back(count) {
			let left = count;
			for (const {node, end} of here.toReversed()) {
				if (left <= end) { selection.setBaseAndExtent(node, end - left, caret.endContainer, caret.endOffset); return; }
				left -= end;
			}
		},
	};
}

const _rapierListenPlain = words => words.replaceAll('\u00a0', ' ');

function _rapierListenPut(job) {
	const place = _rapierListenPlace();
	if (!place || place.block !== job.block || !!place.field !== job.source) return false;
	const joint = /^(?:ja|zh|yue|th|lo|km|my)\b/.test(_rapierListenLang()) ? '' : ' ';
	let said = [...job.done, job.partial].map(words => String(words || '').trim()).filter(Boolean).join(joint);
	const before = _rapierListenBefore(place);
	if (/^\s*$|[.!?…][”’"')\]]*\s*$/.test(before.text.slice(0, before.text.length - job.shown.length))) said = said.replace(/^\p{Ll}/u, letter => letter.toLocaleUpperCase(_rapierListenLang()));
	if (job.shown && !_rapierListenPlain(before.text).endsWith(job.shown)) return false;
	if (job.lead == null && said) job.lead = joint && /[^\s([{“‘"'¿¡—]$/.test(before.text) && !/^[.,;:!?)\]}…]/.test(said) ? joint : '';
	const words = said ? job.lead + said : '';
	let same = 0;
	while (same < words.length && words[same] === job.shown[same]) same++;
	if (same === words.length && same === job.shown.length) return true;
	job.writing = true;
	try {
		if (same < job.shown.length) before.back(job.shown.length - same);
		if (same < words.length) document.execCommand('insertText', false, words.slice(same));
		else document.execCommand('delete');
	} finally { job.writing = false; }
	job.shown = words;
	_rapierListenStep(job);
	return true;
}

function _rapierListenStep(job) {
	const {completions} = _rapierEnsureTypingModel(), {branch, cursor} = rapier.undo;
	for (let at = job.cursor + 1; at < cursor; at++) completions.set(branch[at], branch[at - 1]);
}

function _rapierListenPaint(on) {
	const button = document.getElementById('fmt-btn-speak');
	button.setAttribute('aria-pressed', on ? 'true' : 'false');
	button.setAttribute('aria-label', on ? 'stop' : 'speak');
	button.dataset.tip = on ? 'stop' : 'speak';
	if (on) srAnnounce('Listening');
}

function _rapierListenWait(job, ms) {
	clearTimeout(job.silence);
	job.silence = setTimeout(() => rapierListenEnd(), ms);
}

function _rapierListenHeard(job) {
	if (!_rapierListenPut(job)) { rapierListenDrop(); return; }
	if (!job.ending) _rapierListenWait(job, RAPIER_LISTEN_SILENCE_MS);
}

function _rapierListenClose(job) {
	if (_rapierListen.job !== job) return;
	_rapierListen.job = null;
	clearTimeout(job.silence); clearTimeout(job.settle);
	job.off.forEach(off => off());
	_rapierListenMicOff(job);
	try { job.recognition?.abort(); } catch (_) {}
	_rapierListenPaint(false);
	const place = job.shown && _rapierListenPlace();
	if (place && place.block === job.block) {
		const {text, after} = _rapierListenBefore(place);
		if (job.lead != null && /[\p{L}\p{N}]/u.test(after) && _rapierListenPlain(text).endsWith(job.shown) && !/^(?:ja|zh|yue|th|lo|km|my)\b/.test(_rapierListenLang()))
			document.execCommand('insertText', false, ' ');
		if (place.root) _rapierCheckpointEdit(place.root);
	}
	_rapierListenStep(job);
	if (job.shown) _rapierCloseTypingStep(place?.root || undefined);
}

function _rapierListenMicOff(job) {
	job.tap?.stop(); job.tap = null;
	for (const track of job.stream?.getTracks() || []) track.stop();
	job.stream = null;
}

function rapierListenEnd() {
	const job = _rapierListen.job;
	if (!job || job.ending) return;
	job.ending = true;
	clearTimeout(job.silence);
	job.settle = setTimeout(() => _rapierListenClose(job), RAPIER_LISTEN_SETTLE_MS);
	if (job.recognition) { try { job.recognition.stop(); } catch (_) { _rapierListenClose(job); } return; }
	_rapierListenMicOff(job);
	if (job.begun) Promise.resolve(job.host.voiceEnd()).catch(() => _rapierListenClose(job));
	else _rapierListenClose(job);
}

function rapierListenDrop() {
	const job = _rapierListen.job;
	if (!job) return;
	if (!job.recognition && job.begun) void Promise.resolve(job.host.voiceEnd()).catch(() => {});
	_rapierListenClose(job);
}

function _rapierListenStart() {
	if (_rapierUserMutationBlocked()) return;
	_rapierRestoreToolbarSelection();
	if (!_rapierListenPlace()) _rapierOpenGroundBelow(_editorHostEl(), {clientY: Infinity});
	const place = _rapierListenPlace();
	if (!place) return;
	_rapierCloseTypingStep(place.root || undefined);
	const job = _rapierListen.job = {block: place.block, source: !!place.field, cursor: rapier.undo.cursor, shown: '', lead: null, writing: false, done: [], partial: '', off: [],
		recognition: null, host: null, stream: null, tap: null, begun: false, ending: false, silence: 0, settle: 0};
	const on = (target, type, handler, capture) => { target.addEventListener(type, handler, capture); job.off.push(() => target.removeEventListener(type, handler, capture)); };
	on(document, 'beforeinput', () => { if (!job.writing) rapierListenDrop(); }, true);
	on(document, 'click', event => { if (!event.target.closest?.('#fmt-btn-speak')) rapierListenDrop(); }, true);
	on(window, 'keydown', event => {
		if (/^(?:Shift|Control|Alt|Meta)$/.test(event.key) || event.target.closest?.('#fmt-btn-speak')) return;
		if (event.key === 'Escape') { event.preventDefault(); event.stopImmediatePropagation(); }
		rapierListenDrop();
	}, true);
	on(window, 'pagehide', () => rapierListenDrop());
	_rapierListenPaint(true);
	const hidden = () => { if (document.visibilityState === 'hidden') rapierListenDrop(); };
	const native = globalThis.RapierPlatform?.environment?.id;
	if (native && native !== 'web') void _rapierListenPhone(job, on, hidden);
	else _rapierListenPage(job, on, hidden);
}

function _rapierListenFail(job, why) {
	if (_rapierListen.job !== job) return;
	rapierListenDrop();
	showToast(why === 'permission' ? 'Microphone access was not allowed.' : 'Couldn’t listen.', 'error');
}

function _rapierListenPage(job, on, hidden) {
	const C = rapierListenBrowser(), recognition = job.recognition = C && rapierListenRecognizer(C, _rapierListenLang());
	if (!recognition) { job.recognition = null; _rapierListenFail(job, ''); return; }
	on(document, 'visibilitychange', hidden);
	const final = [];
	recognition.onresult = event => {
		if (_rapierListen.job !== job) return;
		let partial = '';
		for (let i = event.resultIndex; i < event.results.length; i++) {
			const words = event.results[i][0].transcript.trim();
			if (event.results[i].isFinal) final[i] = words; else partial = [partial, words].filter(Boolean).join(' ');
		}
		job.done = final.filter(Boolean); job.partial = partial;
		_rapierListenHeard(job);
	};
	recognition.onerror = event => {
		if (event.error === 'no-speech' || event.error === 'aborted') { _rapierListenClose(job); return; }
		if (event.error === 'language-not-supported') _rapierListen.offer = null;
		_rapierListenFail(job, event.error === 'not-allowed' ? 'permission' : '');
	};
	recognition.onend = () => _rapierListenClose(job);
	try { recognition.start(); _rapierListenWait(job, RAPIER_LISTEN_FIRST_MS); } catch (_) { _rapierListenFail(job, ''); }
}

async function _rapierListenPhone(job, on, hidden) {
	const host = job.host = rapierListenHost();
	if (typeof _rapierRecorder !== 'undefined' && ['requesting', 'recording', 'paused'].includes(_rapierRecorder.draft?.phase)) {
		_rapierListenClose(job); showToast('Stop the recording first.', 'info'); return;
	}
	let stream;
	try { stream = await navigator.mediaDevices.getUserMedia({audio: true}); }
	catch (error) { _rapierListenFail(job, error?.name === 'NotAllowedError' ? 'permission' : ''); return; }
	if (_rapierListen.job !== job) { for (const track of stream.getTracks()) track.stop(); return; }
	job.stream = stream;
	on(document, 'visibilitychange', hidden);
	on(window, 'rapier:platform-voice', event => {
		const e = event.detail || {};
		if (e.type === 'partial') job.partial = e.text;
		else if (e.type === 'final') { job.done.push(e.text); job.partial = ''; }
		else if (e.type === 'ended') { _rapierListenClose(job); return; }
		else if (e.type === 'stopped') { _rapierListenFail(job, e.why); return; }
		else return;
		_rapierListenHeard(job);
	});
	const backlog = [];
	let ready = false;
	job.tap = rapierListenTap(stream, chunk => { if (ready) host.voicePcm(chunk); else if (backlog.length < 120) backlog.push(chunk); });
	if (!job.tap) { _rapierListenFail(job, ''); return; }
	let answer;
	try { answer = await host.voiceBegin(_rapierListenLang(), true); } catch (_) { answer = null; }
	if (_rapierListen.job !== job) { if (answer?.words === 'live') void Promise.resolve(host.voiceEnd()).catch(() => {}); return; }
	if (answer?.words !== 'live') { _rapierListenFail(job, answer?.why); return; }
	job.begun = true; ready = true;
	for (const chunk of backlog.splice(0)) host.voicePcm(chunk);
	_rapierListenWait(job, RAPIER_LISTEN_FIRST_MS);
}

async function rapierListenTapped() {
	if (_rapierListen.job) { rapierListenEnd(); return; }
	const offer = await _rapierListenOffer();
	if (offer === 'ready') { _rapierListenStart(); return; }
	if (offer === 'none') return;
	if (_rapierListen.downloading) { showToast('Downloading', 'info'); return; }
	if (offer === 'downloading') { void _rapierListenDownload(); return; }
	const language = new Intl.DisplayNames([globalThis.RapierWords?.language || 'en'], {type: 'language'}).of(_rapierListenLang().split('-')[0]);
	showToast('Download ' + language + ' speech?', 'info', {label: 'download', fn: () => void _rapierListenDownload()});
}

async function _rapierListenDownload() {
	const over = (words, stalled, type) => {
		Object.assign(_rapierListen, {offer: null, downloading: false, stalled});
		showToast(words, type);
	};
	_rapierListen.downloading = true;
	showToast('Downloading', 'info');
	const late = setTimeout(() => over('Download failed.', true, 'error'), RAPIER_LISTEN_DOWNLOAD_MS);
	let done = false;
	try { done = await rapierListenBrowser().install({langs: [_rapierListenLang()], processLocally: true}); } catch (_) {}
	clearTimeout(late);
	if (_rapierListen.downloading) over(done ? 'Ready' : 'Download failed.', false, done ? 'success' : 'error');
}

function rapierListenButton() {
	const button = document.getElementById('fmt-btn-speak');
	button?.addEventListener('click', () => void rapierListenTapped());
	if (button) void _rapierListenOffer().then(offer => { button.hidden = offer === 'none'; });
}
(globalThis.requestIdleCallback || setTimeout)(rapierListenButton);
