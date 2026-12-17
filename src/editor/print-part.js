// SPDX-License-Identifier: AGPL-3.0-only
async function _rapierBuildPrintArtifact(capturedDocument = null, progress = null) {
	if (!globalThis.RapierDocxFonts && typeof RapierParts !== 'undefined') await RapierParts.need('word').catch(() => {});
	const canonical = capturedDocument ? String(capturedDocument.canonical || '') : _rapierGetCanonicalText();
	const metadata = capturedDocument?.metadata || _rapierGetDocumentMetadata();
	const plan = _rapierRenderModule('render-print')._rapierWillSentinelPlan(canonical, metadata.docKind);
	if (plan) _rapierRenderModule('render-print')._rapierPrintWillAdmit(canonical, plan);
	const captured = plan ? { ...(capturedDocument || { metadata, plain: _rapierPlainLayout() }), canonical: plan.canonical } : capturedDocument;
	const context = await _rapierPrepareInterchangeContext({ print: true }, captured, progress);
	progress?.(null);
	const willFont = plan ? _rapierRenderModule('render-print')._rapierPrintWillFont(plan.markers) : null;
	const artifact = await _rapierRenderModule('render')._rapierBuildArtifact({ print: true, willFont, extraCss: plan ? _rapierRenderModule('render-print')._rapierPrintWillPageCss() : '', afterRoot: plan ? root => _rapierRenderModule('render-print')._rapierPrintWillPlace(root, plan) : null }, context);
	return { ...artifact, filename: context.baseName + '.pdf', willFont };
}



async function _rapierPrintWillProve(willFont, into) {
	try {
		const face = new FontFace(willFont.family, willFont.bytes);
		await face.load();
		if (into) into.add(face);
		return face;
	} catch (error) {
		console.warn('[rapier] the PDF Will font was refused', error);
		const words = _rapierUiWords();
		throw _rapierRenderModule('render-print')._rapierPrintWillLost(words.keeper + ' did not accept the font that carries them', words.elsewhere);
	}
}





const RAPIER_PRINT_HOST_ID = 'rapier-print-artifact';

function _rapierCreatePrintHost(artifact) {
	const host = document.createElement('section');
	host.id = RAPIER_PRINT_HOST_ID;
	if (artifact.language) host.lang = artifact.language;
	host.setAttribute('data-rapier-print-artifact', 'true');
	host.style.colorScheme = 'light';
	host.style.setProperty('--color-text-subtle', '#878787');

	const main = document.createElement('main');
	main.className = artifact.docClass || 'rapier-page md-render';
	main.setAttribute('data-md-theme', 'light');
	main.innerHTML = String(artifact.bodyHtml || '');
	host.appendChild(main);
	return host;
}
