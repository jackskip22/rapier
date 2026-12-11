const _rapierFrontmatterRegion = document.getElementById('frontmatter-region');
function _rapierRenderFrontmatter() {
	const region = _rapierFrontmatterRegion;
	if (!region) return;
	const header = rapier.document.docKind === 'markdown' ? String(rapier.document.frontmatter || '') : '';
	region.toggleAttribute('hidden', !globalThis.RapierMarkdownSpec.isTemplatePage(header) || rapier.view.mode === 'source' || rapier.compare.active);
	const host = document.getElementById('editor-blocks');
	const place = () => {
		if (!host) return;
		if (document.documentElement.dataset.layout === 'docx') { if (host.nextElementSibling !== region) host.after(region); }
		else if (host.lastElementChild !== region) host.appendChild(region);
	};
	place();
	if (host && !host._rapierMetadataKeeper) {
		host._rapierMetadataKeeper = new MutationObserver(place);
		host._rapierMetadataKeeper.observe(host, {childList: true});
		host._rapierMetadataKeeper.observe(document.documentElement, {attributes: true, attributeFilter: ['data-layout']});
	}
}

function _rapierFrontmatterSource(offset = 0) {
	if (!rapier.document.frontmatter || !_rapierUiRequestSourceView()) return false;
	const textarea = document.getElementById('source-textarea');
	rapier.view.pendingSourceAnchor = {offset, viewportRatio: .1};
	_rapierRevealSourceAnchor(textarea);
	textarea.focus({preventScroll: true});
	return true;
}

function _rapierFrontmatterBodySource() {
	const header = rapier.document.frontmatter;
	if (!header || /[\r\n]$/.test(header)) return false;
	if (_rapierFrontmatterSource(header.length)) showToast('Add a line after the metadata first.', 'info');
	return true;
}

_rapierFrontmatterRegion?.querySelector('#frontmatter-open')?.addEventListener('click', () =>
	_rapierDocumentPart ? _rapierDocumentPart.metadata() : void _rapierPartReady('document', 'Metadata').then(ready => { if (ready) _rapierDocumentPart.metadata(); }));

