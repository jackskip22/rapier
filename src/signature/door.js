// SPDX-License-Identifier: AGPL-3.0-only
const _rapierSignatureDoor = (() => {
	if (!_rapierSignaturePart && typeof _rapierPartAvailable === 'function' && !_rapierPartAvailable('signature') ||
			globalThis.RapierBenchSession?.active === true) return null;
	const decodePrefix = (b64, limit = 2400) => {
		const s = String(b64 || '').slice(0, limit).replace(/[^A-Za-z0-9+/]/g, '');
		return s.length >= 4 ? atob(s.slice(0, s.length & ~3)) : '';
	};
	const hasLinkHash = (h = location.hash) => /^#(?:s|st|p2|st2)=[A-Za-z0-9_-]+$/.test(String(h || ''));
	const startsWithSignature = name => /^(?:.*[/\\])?signature/i.test(String(name || '').trim());
	const hasEmptySignatureBox = text => {
		const md = String(text || '');
		if (!md) return false;
		if (/^ {0,3}(?:`{3,}|~{3,})[ \t]*rapier-signature\b/m.test(md)) return true;
		if (!md.includes('data:image/svg+xml') && !md.includes('rapier-signature')) return false;
		for (const m of md.matchAll(/data:image\/svg\+xml(;base64)?,([^\s)>"]+)/gi)) {
			let head = '';
			if (m[1]) head = decodePrefix(m[2], 2400);
			else if (globalThis.RapierImageAssets?.svgDataPrefix) head = globalThis.RapierImageAssets.svgDataPrefix(m[0], 2400);
			else {
				const slice = m[2].slice(0, 2400).replace(/%[0-9A-Fa-f]?$/, '');
				try { head = decodeURIComponent(slice); } catch (_) { head = slice; }
			}
			if (!head.includes('<metadata id="rapier-signature">')) continue;
			if (/(&quot;signed&quot;|"signed")\s*:\s*false\b/.test(head)) return true;
		}
		return false;
	};
	let born = false, initialHash = '';
	try { if (hasLinkHash()) initialHash = String(location.hash); } catch (_) {}
	try {
		if (document.getElementById('rapier-document')?.dataset.view === 'signature') born = true;
		else if (hasLinkHash()) born = true;
		else if (/^#v\/signature\/?$/.test(String(location.hash || ''))) {
			history.replaceState(history.state, '', location.pathname + location.search);
			born = true;
		} else born = /^\/signature\/?$/.test(String(location.pathname || '')) ||
			(typeof _rapierBareLaunch === 'function' && _rapierBareLaunch() && RapierPreferences.read('lastMode') === 'signature');
	} catch (_) {}
	const state = {
		born,
		committing: false,
		dismissedKey: '',
		pendingMarkdown: false,
		pendingOver: false,
		touchedAt: 0, caretAt: 0, awayAt: 0,
		initialHash,
		hasLinkHash,
		startsWithSignature,
		hasEmptySignatureBox,
	};
	const loadPart = () => {
		if (_rapierSignaturePart || typeof _rapierPartAvailable !== 'function' || !_rapierPartAvailable('signature')) return;
		try { document.documentElement.classList.add('rapier-signature-start'); } catch (_) {}
		_rapierPartWait('signature').catch(error => {
			try { document.documentElement.classList.remove('rapier-signature-start'); } catch (_) {}
			void _rapierPartRetry('signature', error, 'Signature');
		});
	};
	state.atText = () => Date.now() - state.touchedAt < 10000
		|| state.caretAt > state.awayAt && document.hasFocus()
		|| globalThis.RapierMcpApp?.status?.dirty === true && !!document.activeElement?.closest?.('#editor-blocks, #source-textarea')
		;
	for (const type of ['keydown', 'beforeinput', 'compositionstart', 'pointerdown'])
		window.addEventListener(type, event => { if (event.target?.closest?.('#editor-blocks, #source-textarea')) state.touchedAt = Date.now(); }, {capture: true, passive: true});
	const away = () => { state.awayAt = Date.now(); };
	for (const type of ['keydown', 'beforeinput', 'compositionstart', 'focusin'])
		window.addEventListener(type, event => {
			if (event.key === 'Escape') away();
			else if (event.type === 'focusin' && Date.now() - state.touchedAt > 1000) return;
			else if (event.target?.isContentEditable && event.target.closest('#editor-blocks') || event.target?.id === 'source-textarea') state.caretAt = Date.now();
		}, {capture: true, passive: true});
	window.addEventListener('pointerdown', event => { if (!event.target?.closest?.('#editor-blocks, #source-textarea')) away(); }, {capture: true, passive: true});
	window.addEventListener('blur', event => { if (event.target === window) away(); });
	document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') away(); });
	if (born) loadPart();
	window.addEventListener('hashchange', () => {
		if (!hasLinkHash()) return;
		if (_rapierSignaturePart?.openFromLocationHash) void _rapierSignaturePart.openFromLocationHash();
		else loadPart();
	});
	return state;
})();

function _rapierSignatureShouldTakePdf(filename) {
	if (!_rapierSignatureDoor || (!_rapierSignaturePart && typeof _rapierPartAvailable === 'function' && !_rapierPartAvailable('signature'))) return false;
	if (_rapierSignaturePart?.unfinished()) return false;
	if (_rapierSignaturePart?.isOpen?.()) return true;
	if (_rapierSignatureDoor.born || /^\/signature\/?$/.test(String(location.pathname || ''))) return true;
	return _rapierSignatureDoor.startsWithSignature(filename);
}

async function _rapierSignatureOpenPdf(blob, filename) {
	if (!_rapierSignaturePart && !await _rapierPartReady('signature', 'Signature')) return false;
	try { document.documentElement.classList.remove('rapier-signature-start'); } catch (_) {}
	return _rapierSignaturePart.openPdf(blob, filename);
}

function _rapierSignatureGiveWay() {
	if (!_rapierSignaturePart?.isOpen?.()) return;
	if (_rapierSignaturePart.unfinished()) _rapierSignaturePart.aside(true); else _rapierSignaturePart.close();
}

function _rapierOpenSignaturePart() {
	if (!_rapierSignaturePart && (typeof _rapierPartAvailable !== 'function' || !_rapierPartAvailable('signature'))) return;
	void _rapierPartReady('signature', 'Signature').then(ready => {
		if (!ready || !_rapierSignaturePart) return;
		if (_rapierSignaturePart.unfinished()) { if (!_rapierSignaturePart.isOpen()) _rapierSignaturePart.aside(false); return; }
		try { document.documentElement.classList.remove('rapier-signature-start'); } catch (_) {}
		const fname = typeof rapier !== 'undefined' ? rapier?.document?.filename || '' : '';
		const md = typeof _rapierSourceText === 'function' ? _rapierSourceText() : '';
		const hasDoc = md.trim().length > 0 && fname !== 'welcome.md';
		const door = _rapierSignatureDoor;
		if (hasDoc || door?.startsWithSignature?.(fname) || door?.hasEmptySignatureBox?.(md)) {
			void _rapierSignaturePart.openMarkdown({autoDetected: true});
		} else {
			_rapierSignaturePart.openEmpty();
		}
	});
}

function _rapierSignatureInspectLoaded(markdown, filename, options = {}) {
	const door = _rapierSignatureDoor;
	if (!door || door.committing || door.initialHash || door.hasLinkHash() || globalThis.RapierBenchSession?.active === true) return;
	if (options?.virtualDocumentKind === 'welcome' || options?.sourceProjectionCommit || _rapierSignaturePart?.unfinished()) return;
	const byName = door.startsWithSignature(filename);
	const byBox = door.hasEmptySignatureBox(markdown);
	const byDoor = door.born && /^\/signature\/?$/.test(String(location.pathname || '')) ||
		document.getElementById('rapier-document')?.dataset.view === 'signature';
	if (!byName && !byBox && !byDoor) return;
	if (!byName && !byBox && (filename === 'welcome.md' || !String(markdown || '').trim())) return;
	const over = options?.sameDocument === true;
	if (over && door.atText()) return;
	const act = _rapierTransactionRuntime.compound ? _rapierTransactionRuntime.context : rapier.undo.ledger.at(-1)?.transaction, own = act?.actor?.kind === 'human';
	const key = String(filename || '') + ':' + String(markdown || '').length + ':' + (byBox ? '1' : '0');
	if (door.dismissedKey === key) return;
	door.pendingMarkdown = !over;
	door.pendingOver = over;
	const openNow = ready => {
		door.pendingOver = false;
		try { document.documentElement.classList.remove('rapier-signature-start'); } catch (_) {}
		if (over && door.atText()) return;
		if (ready && _rapierSignaturePart) void _rapierSignaturePart.openLoaded({autoDetected: byName && !byBox, over, own});
	};
	if (_rapierSignaturePart) openNow(true);
	else void _rapierPartReady('signature', 'Signature').then(openNow);
}
