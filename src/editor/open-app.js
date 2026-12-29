// SPDX-License-Identifier: AGPL-3.0-only

async function _rapierOpenLinkedDocument(payload) {
	try {
		const link = await RapierOpenLink.readPayload(payload);
		if (link?.text !== undefined) {
			let unsigned = false;
			if (RapierSignatureBox.carriesSignature(link.text) && !(link.stamp && await RapierParts.need('notes').then(() => _rapierLive.given(link.stamp, link.text), () => false))) {
				link.text = await RapierSignatureBox.withoutSignatures(link.text);
				if (link.text === null) { showToast('Couldn’t open this document.', 'error'); return false; }
				unsigned = true;
			}
			if (!await rapierOpenPlatformPayload({name: link.filename || 'document.md', text: link.text})) return false;
			_rapierOfferApp(link);
			if (link.session && !unsigned) void _rapierLinkedJoin(link);
			return true;
		}
		showToast('Couldn’t open this document.', 'error');
	} catch (error) { showToast('Couldn’t open this document.', 'error', null, error); }
	return false;
}

async function _rapierLinkedJoin(link) {
	const began = _rapierSourceText(), authority = String(rapier.identity.authority || '');
	const edits = (from, to) => RapierDiff.compare(from, to, {docKind: rapier.document.docKind}).edits.map(({before, after}) =>
		({pos: after[0], removed: from.slice(...before), inserted: to.slice(...after)}));
	const linked = {authority, edits, merge: (mine, {source, revision, ledger}) => {
		if (mine === source) return {clean: true, text: source};
		if (link.revision === undefined) return {clean: false};
		const records = ledger?.records || [], back = revision - link.revision;
		if (back > records.length && ledger?.start.text !== began) return {clean: false};
		let at = source;
		for (const record of back > 0 && back <= records.length ? records.slice(-back).reverse() : []) at = RapierLedger._rapierTransformSplices(at, record.splices, true);
		const base = back >= 0 && at === began || typeof ledger?.start.text !== 'string' ? began : ledger.start.text;
		if (base !== began && RapierSignatureBox.carriesSignature(source)) return {clean: false};
		return mine === base ? {clean: true, text: source} : RapierTextMerge.mergeText(base, mine, source, {oursId: 'rapier', theirsId: 'door'});
	}, lay: async (from, mine, clean) => {
		if (!clean) return _rapierCompareReadPayload({name: link.filename || 'document.md', text: mine});
		for (;;) {
			const captured = await _rapierCaptureSettledExternalDocument({});
			if (!captured) return false;
			const ours = captured.canonical, merged = RapierTextMerge.mergeText(from, mine, ours, {oursId: 'rapier', theirsId: 'door'});
			if (!merged.clean) return _rapierCompareReadPayload({name: link.filename || 'document.md', text: mine});
			if (merged.text === ours) return true;
			if (_rapierMutationStampIsCurrent(captured.stamp)) return _rapierApplyCanonicalSplices(edits(ours, merged.text), {context: {actor: _rapierLive.author(), operation: 'document.return'}, derive: false});
		}
	}};
	try {
		await Promise.all([RapierParts.need('agent'), RapierParts.need('diff'), RapierParts.need('compare'), RapierParts.need('notes')]);
		if (!_rapierLive.ours(link.session.url) || String(rapier.identity.authority || '') !== authority) return;
		const {way, ...session} = link.session, {stamp, revision, text} = link;
		const carried = way && stamp && {way, stamp, revision, text, documentId: stamp.split('.')[1], filename: rapier.document.filename, docKind: rapier.document.docKind};
		await _rapierLive.join({...session, handsBack: true, filename: link.filename, linked, ...(carried ? {carried} : {})});
	} catch (error) { console.info('[rapier] no live session for this link', String(error?.message || error)); }
}

function _rapierOfferApp(link, app = RapierOpenLink.RAPIER_APP) {
	if (!app.android || !/Android.*Mobile/.test(navigator.userAgent) || !_rapierAndroidBrowser()) return;
	document.getElementById('open-app')?.remove();
	const button = document.createElement('button'), page = document.getElementById('editor-blocks'), authority = String(rapier.identity.authority || '');
	const here = () => String(rapier.identity.authority || '') === authority;
	button.type = 'button'; button.id = 'open-app'; button.className = 'settings-action-btn'; button.textContent = 'Open in Rapier app';
	button.addEventListener('click', async () => {
		const captured = await _rapierCaptureSettledExternalDocument({});
		if (!captured || !here()) return;
		const address = RapierOpenLink.androidLink(await RapierOpenLink.writePayload({text: await _rapierFileText(captured.canonical, captured.metadata), filename: captured.metadata.saveName,
			returnId: link.returnId, key: link.key, base: link.base}), RapierProducts.NATIVE_PRODUCTS.android.rapier.identity, RapierProducts.WATERCOLOR_APPS.android);
		if (address) location.href = address; else showToast('Too large for a link. Save the file instead.', 'error');
	});
	const watch = new MutationObserver(() => { if (!here()) { watch.disconnect(); button.remove(); } });
	watch.observe(page, {childList: true});
	page.before(button);
}
globalThis.RapierOfferApp = _rapierOfferApp;
