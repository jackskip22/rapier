// SPDX-License-Identifier: AGPL-3.0-only

async function _rapierOpenLinkedDocument(payload) {
	try {
		const link = await RapierOpenLink.readPayload(payload);
		if (link?.text !== undefined) {
			if (!await rapierOpenPlatformPayload({name: link.filename || 'document.md', text: link.text})) return false;
			_rapierOfferApp(link);
			return true;
		}
		showToast('Couldn’t open this document.', 'error');
	} catch (error) { showToast('Couldn’t open this document.', 'error', null, error); }
	return false;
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
		const address = RapierOpenLink.androidLink(await RapierOpenLink.writePayload({text: _rapierFileSource(captured.canonical, captured.metadata), filename: captured.metadata.saveName,
			returnId: link.returnId, key: link.key, base: link.base}), RapierProducts.NATIVE_PRODUCTS.android.rapier.identity, RapierProducts.WATERCOLOR_APPS.android);
		if (address) location.href = address; else showToast('Too large for a link. Save the file instead.', 'error');
	});
	const watch = new MutationObserver(() => { if (!here()) { watch.disconnect(); button.remove(); } });
	watch.observe(page, {childList: true});
	page.before(button);
}
globalThis.RapierOfferApp = _rapierOfferApp;
