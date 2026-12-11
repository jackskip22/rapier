// SPDX-License-Identifier: AGPL-3.0-only
function _readIsSpeakable(raw) {
	const t = String(raw || '').trim();
	if (!t) return false;
	if (/^(`{3,}|~{3,})/.test(t)) return false;
	if (/^(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})$/.test(t)) return false;
	if (/^\$\$[\s\S]*\$\$$/.test(t)) return false;
	if (globalThis.RapierImageAssets?.isAssetBlock(t)) return false;
	return true;
}

function _readArmManualScrollDetector() {
	if (rapier.speech.scrollDetectorArmed) return;
	rapier.speech.scrollDetectorArmed = true;
	const disengage = () => { if (rapier.speech.active) rapier.speech.autoFollow = false; };
	window.addEventListener('wheel',     disengage, { passive: true });
	window.addEventListener('touchmove', disengage, { passive: true });
}

function _readAutoFollow(el) {
	if (!rapier.speech.autoFollow) return;
	const r = el.getBoundingClientRect();
	const inView = r.top >= 0 && r.bottom <= window.innerHeight;
	if (!inView) el.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
}

function _readCommitActiveEdit() {
	const active = document.activeElement;
	if (active && active.classList && active.classList.contains('block-edit')) active.blur();
}

function _rapierSpeechEngine() {
	return _rapierProviders.speech || window.speechSynthesis || null;
}

function _rapierSpeechUtterance(text) {
	const Constructor = _rapierProviders.speechUtterance || window.SpeechSynthesisUtterance;
	return typeof Constructor === 'function' ? new Constructor(text) : null;
}

function _readClearBoundaryTimer() {
	if (!rapier.speech.boundaryTimer) return;
	clearTimeout(rapier.speech.boundaryTimer);
	rapier.speech.boundaryTimer = null;
}

function _readCancelUtterance() {
	_readClearBoundaryTimer();
	rapier.speech.utterance = null;
	try { _rapierSpeechEngine()?.cancel(); } catch (_) {}
}

function _readBoundaryPacer(words, present) {
	const wordMs = word => Math.max(140, ((word.end - word.start + 1) / 13) * 1000);
	let usingFallback = false;
	const pacedAdvance = index => {
		if (!rapier.speech.active || rapier.speech.paused) return;
		present(index);
		if (index + 1 >= words.length) return;
		rapier.speech.boundaryTimer = setTimeout(
			() => pacedAdvance(index + 1), wordMs(words[index]));
	};
	const arm = index => {
		_readClearBoundaryTimer();
		if (index + 1 >= words.length) return;
		rapier.speech.boundaryTimer = setTimeout(() => {
			usingFallback = true;
			pacedAdvance(index + 1);
		}, wordMs(words[index]) * 2);
	};
	return {
		arm,
		boundary(index) { present(index); arm(index); },
		usingFallback() { return usingFallback; },
	};
}

function rapierStopReading() {
	_readCancelUtterance();
	rapier.speech.active        = false;
	rapier.speech.paused        = false;
	rapier.speech.queue         = [];
	rapier.speech.position      = -1;
	rapier.speech.lastWordStart = 0;
	rapier.speech.passage       = null;
	_readClearHighlight();
	updateReadAloudButton();
}

function _readFail(utterance, force, reason) {
	if (!force && (rapier.speech.utterance !== utterance || !rapier.speech.active || rapier.speech.paused)) return;
	rapierStopReading();
	showToast(reason === 'no-offline-voice' ? 'Install an offline voice in text-to-speech settings.' : 'Couldn’t read aloud.', 'error');
}

function _readAdvanceQueue() {
	rapier.speech.position++;
	if (rapier.speech.position >= rapier.speech.queue.length) { rapierStopReading(); return; }
	_readSpeakBlock(rapier.speech.queue[rapier.speech.position], 0);
}

function _readSpeakBlock(blockId, fromCharIndex) {
	fromCharIndex = fromCharIndex || 0;
	const wrapper = _rapierWysiwygWake(
		document.querySelector(`.block-wrapper[data-block-id="${blockId}"]`));
	const readDiv = wrapper ? wrapper.querySelector('.block-read') : null;
	if (!readDiv) { _readAdvanceQueue(); return; }

	const fullText = _readTextProjection(readDiv).text;
	const allWords = _readSegmentWords(fullText);
	const words    = allWords.filter(w => w.end > fromCharIndex);
	if (words.length === 0) { _readAdvanceQueue(); return; }

	_readCancelUtterance();

	const speakFrom = words[0].start;
	const utt = _rapierSpeechUtterance(fullText.slice(speakFrom));
	if (!utt) { _readFail(null, true); return; }
	utt.rate = 0.95;
	rapier.speech.utterance = utt;

	const highlightWord = (i) => {
		if (i < 0 || i >= words.length) return;
		_readHighlightRange(readDiv, words[i].start, words[i].end);
		rapier.speech.lastWordStart = words[i].start;
	};
	const pacer = _readBoundaryPacer(words, index => {
		highlightWord(index);
		_readAutoFollow(readDiv);
	});

	utt.onboundary = (e) => {
		if (rapier.speech.utterance !== utt || pacer.usingFallback()) return;
		const absIndex = speakFrom + (e.charIndex ?? 0);
		let i = words.findIndex(w => w.end > absIndex);
		if (i === -1) i = words.length - 1;
		pacer.boundary(i);
	};
	utt.onend = () => {
		if (rapier.speech.utterance !== utt || !rapier.speech.active || rapier.speech.paused) return;
		_readClearBoundaryTimer();
		_readClearHighlight();
		_readAdvanceQueue();
	};
	utt.onerror = event => _readFail(utt, false, event && event.error);

	highlightWord(0);
	pacer.arm(0);
	try {
		const engine = _rapierSpeechEngine();
		if (!engine) throw new Error('speech synthesis unavailable');
		engine.speak(utt);
	} catch (_) {
		_readFail(utt, false);
		return;
	}
	_readAutoFollow(readDiv);
}

function _readTogglePause() {
	if (rapier.speech.paused) {
		rapier.speech.paused = false;
		if (rapier.speech.passage !== null || rapier.document.docKind !== 'markdown') {
			_readFlatDoc(rapier.speech.lastWordStart || 0, rapier.speech.passage);
		} else {
			_readSpeakBlock(rapier.speech.queue[rapier.speech.position], rapier.speech.lastWordStart);
		}
	} else {
		rapier.speech.paused = true;
		_readCancelUtterance();
	}
	updateReadAloudButton();
}

function _readSeekToPoint(x, y) {
	const range = document.caretRangeFromPoint
		? document.caretRangeFromPoint(x, y)
		: (document.caretPositionFromPoint ? (() => {
				const pos = document.caretPositionFromPoint(x, y);
				if (!pos) return null;
				const r = document.createRange();
				r.setStart(pos.offsetNode, pos.offset);
				r.collapse(true);
				return r;
			})() : null);
	if (!range) return;
	const startEl = range.startContainer && range.startContainer.nodeType === Node.TEXT_NODE
		? range.startContainer.parentElement
		: range.startContainer;
	const readDiv = startEl && startEl.closest ? startEl.closest('.block-read') : null;
	const wrapper = readDiv ? readDiv.closest('.block-wrapper') : null;
	if (!wrapper) return;
	const blockId = parseInt(wrapper.dataset.blockId, 10);

	const tapOffset = _readOffsetForNode(readDiv, range.startContainer, range.startOffset);
	if (tapOffset == null) return;
	const words = _readSegmentWords(_readTextProjection(readDiv).text);
	let wordStart = 0;
	for (const w of words) { if (w.start <= tapOffset) wordStart = w.start; else break; }

	const qIdx = rapier.speech.queue.indexOf(blockId);
	if (qIdx === -1) return;

	rapier.speech.position   = qIdx;
	rapier.speech.paused     = false;
	rapier.speech.autoFollow = true;
	updateReadAloudButton();
	_readSpeakBlock(blockId, wordStart);
}

function rapierReadAloud() {
	if (!_rapierEmbedFeatureAllowed('readAloud')) return;
	if (!_rapierSpeechEngine() || !_rapierSpeechUtterance('')) {
		showToast(_rapierUiWords().device + ' can’t read aloud', 'error');
		return;
	}
	if (rapier.speech.active) { _readTogglePause(); return; }

	if (rapier.document.docKind !== 'markdown') {
		_readFlatDoc();
		return;
	}

	_readCommitActiveEdit();
	rapierSetMode('read');
	_readArmManualScrollDetector();

	rapier.speech.queue       = rapier.document.blocks.filter(b => _readIsSpeakable(b.raw)).map(b => b.id);
	rapier.speech.position    = -1;
	rapier.speech.paused      = false;
	rapier.speech.autoFollow  = true;

	if (rapier.speech.queue.length === 0) { showToast('Nothing to read.', 'error'); return; }

	rapier.speech.active = true;
	updateReadAloudButton();
	_readAdvanceQueue();
}

function _readFlatDoc(fromCharIndex, passage = null) {
	if (!_rapierEmbedFeatureAllowed('readAloud')) return false;
	const supplied = typeof passage === 'string';
	const ta = supplied ? null : document.getElementById('source-textarea');
	const full = supplied ? passage : _rapierSourceText();
	const start = Math.max(0, fromCharIndex | 0);
	const text = full.slice(start).trim() ? full.slice(start) : full;
	if (!text.trim()) { showToast('Nothing to read.', 'error'); return false; }

	const words = _readSegmentWords(text).map(word => ({ start: start + word.start, end: start + word.end }));
	if (words.length === 0) { showToast('Nothing to read.', 'error'); return false; }

	_readCancelUtterance();

	const utt = _rapierSpeechUtterance(text);
	if (!utt) { _readFail(null, true); return false; }
	utt.rate = 0.95;
	rapier.speech.utterance = utt;
	rapier.speech.passage = supplied ? passage : null;
	rapier.speech.queue = [];
	rapier.speech.position = -1;
	rapier.speech.active = true;
	rapier.speech.paused = false;
	updateReadAloudButton();

	const highlight = (i) => {
		if (i < 0 || i >= words.length) return;
		rapier.speech.lastWordStart = words[i].start;
		if (!ta) return;
		try {
			if (document.activeElement !== ta) ta.focus({ preventScroll: true });
			_rapierFlatSelectAndReveal(words[i].start, words[i].end, false);
		} catch (_) {}
	};
	const pacer = _readBoundaryPacer(words, highlight);

	utt.onboundary = (e) => {
		if (rapier.speech.utterance !== utt || pacer.usingFallback()) return;
		const abs = start + (e.charIndex ?? 0);
		let i = words.findIndex(w => w.end > abs);
		if (i === -1) i = words.length - 1;
		pacer.boundary(i);
	};
	utt.onend = () => {
		if (rapier.speech.utterance !== utt || !rapier.speech.active || rapier.speech.paused) return;
		_readClearBoundaryTimer();
		rapier.speech.active = false; rapier.speech.paused = false; rapier.speech.utterance = null;
		rapier.speech.passage = null;
		rapier.speech.lastWordStart = 0;
		updateReadAloudButton();
	};
	utt.onerror = event => _readFail(utt, false, event && event.error);

	highlight(0);
	pacer.arm(0);
	try {
		const engine = _rapierSpeechEngine();
		if (!engine) throw new Error('speech synthesis unavailable');
		engine.speak(utt);
	} catch (_) { _readFail(utt, false); return false; }
	return rapier.speech.active && rapier.speech.utterance === utt;
}
