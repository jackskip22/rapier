// SPDX-License-Identifier: AGPL-3.0-only
function _rapierEnsureDocxOverlay() {
	let dlg = document.getElementById('docx-plugin-overlay');
	if (dlg || typeof document.createElement !== 'function') return dlg;
	const make = (tag, cls, text) => { const el = document.createElement(tag); if (cls) el.className = cls; if (text !== undefined) el.textContent = text; return el; };
	dlg = make('dialog', 'settings-overlay restore-modal-overlay');
	dlg.id = 'docx-plugin-overlay'; dlg.inert = true; dlg.setAttribute('aria-hidden', 'true');
	dlg.setAttribute('role', 'alertdialog'); dlg.setAttribute('aria-labelledby', 'docx-plugin-title'); dlg.setAttribute('aria-describedby', 'docx-plugin-description');
	const panel = make('div', 'settings-panel rapier-pop'), body = make('div', 'settings-panel__body');
	panel.setAttribute('style', 'max-width:440px; margin:auto;');
	const title = make('div', 'settings-section__title', 'DOCX export portability');
	title.id = 'docx-plugin-title'; title.setAttribute('style', 'font-size:16px; margin-bottom:var(--space-3)');
	const desc = make('p', '', ''); desc.id = 'docx-plugin-description'; desc.setAttribute('style', 'margin:0 0 var(--space-3); line-height:1.5;');
	const error = make('p', '', ''); error.id = 'docx-plugin-error'; error.hidden = true;
	error.setAttribute('role', 'alert'); error.setAttribute('aria-live', 'assertive');
	error.setAttribute('style', 'margin:0 0 var(--space-4); color:var(--color-error); font-size:13px; line-height:1.5;');
	const row = make('div', 'settings-action-row'); row.id = 'docx-warning-row'; row.hidden = true; row.setAttribute('data-pop-row', '');
	const cont = make('button', 'settings-action-btn', 'continue'); cont.type = 'button'; cont.setAttribute('data-pop', 'affirm'); cont.setAttribute('data-action', 'docx-warning-continue');
	const cancel = make('button', 'settings-action-btn', 'cancel'); cancel.type = 'button'; cancel.setAttribute('data-pop', 'cancel'); cancel.setAttribute('data-action', 'docx-warning-cancel');
	row.append(cont, cancel);
	body.append(title, desc, error, row); panel.append(body); dlg.append(panel);
	dlg.addEventListener('click', event => { if (event.target === dlg) _rapierUiDocx.dismiss(); });
	document.body.append(dlg);
	const refs = _rapierUi?.refs;
	if (refs) {
		refs.docxOverlay = dlg; refs.docxTitle = title; refs.docxDescription = desc;
		refs.docxError = error; refs.docxWarningRow = row;
	}
	return dlg;
}
const RAPIER_DOCX_EMBEDDED_IMAGE_WARN_BYTES = 8 * 1024 * 1024;
const _rapierDocxRuntime = Object.seal({
	generationPromise: null,
	actionPromise: null,
	actionKey: '',
	warningToken: 0,
});
const _rapierDocxWarningResolvers = new Map();

function _rapierAnalyzePortability(context, profile) {
	const stats = context && context.stats || {};
	const issues = [];
	if (profile === 'docx') {
		if (stats.docxDiagramSources) issues.push({
			code: 'diagram-source', severity: 'warning', count: stats.docxDiagramSources,
			message: stats.docxDiagramSources + ' diagram' + (stats.docxDiagramSources === 1 ? '' : 's') + ' could not be made into pictures; check the diagram or its plug-in, or continue with the source',
		});
		if (stats.docxUnresolvedLinks) issues.push({
			code: 'internal-links', severity: 'warning', count: stats.docxUnresolvedLinks,
			message: 'some links will stay as text because their destinations could not be found in the Word document; check those links in Rapier',
		});
		if (stats.unresolvedImages) issues.push({
			code: 'linked-images',
			severity: 'warning',
			count: stats.unresolvedImages,
			message: stats.unresolvedImages + ' linked picture' + (stats.unresolvedImages === 1 ? ' will' : 's will') + ' show as a description and link instead',
		});
		if (stats.docxMathSources) issues.push({
			code: 'math-source',
			severity: 'info',
			count: stats.docxMathSources,
			message: stats.docxMathSources + ' equation' + (stats.docxMathSources === 1 ? ' was' : 's were') + ' included as editable TeX source',
		});
		if (stats.svgNodes) issues.push({
			code: 'svg-text',
			severity: 'warning',
			count: stats.svgNodes,
			message: stats.svgNodes + ' inline SVG' + (stats.svgNodes === 1 ? ' will' : 's will') + ' go in as text',
		});
		if (stats.embeddedImageBytes > RAPIER_DOCX_EMBEDDED_IMAGE_WARN_BYTES) issues.push({
			code: 'large-images',
			severity: 'warning',
			count: stats.embeddedImageBytes,
			message: 'pictures total more than 8 MB; this may need a lot of memory',
		});
	}
	return issues;
}

function _rapierDocxReplaceImage(image) {
	const alt = String(image.getAttribute('alt') || '').trim();
	const src = String(image.getAttribute('src') || '').trim();

	if (RapierImageAssets.dataImage(src)?.codec !== 'image/jxl' && RapierImageAssets.dataImage(src)) {
		image.removeAttribute('loading');
		image.removeAttribute('decoding');
		image.removeAttribute('crossorigin');
		return;
	}
	const paragraph = document.createElement('p');
	const strong = document.createElement('strong');
	strong.textContent = 'Image: ';
	paragraph.appendChild(strong);
	paragraph.appendChild(document.createTextNode(alt || 'linked image'));
	if (src) {
		paragraph.appendChild(document.createTextNode(' — '));
		const link = document.createElement('a');
		link.href = src;
		link.textContent = src;
		paragraph.appendChild(link);
	}
	image.replaceWith(paragraph);
}

const RAPIER_WILL_SENTINEL_MARK = globalThis.RapierRenderPrint.sentinel;

async function _rapierBuildDocxHtml(context) {
	if (typeof _rapierWillParse === 'function' && context.metadata && context.metadata.docKind === 'markdown') {
		const will = _rapierWillParse(String(context.canonical == null ? '' : context.canonical));
		if (will.present && globalThis.RapierMarkdownSpec.quotedWillSpan(context.canonical, will.blocks.map(block => [block.start, block.end]))) {
			throw new Error('WILL LOST — the Word document could not carry every Will marker: a marker stands inside other content (a code block, raw HTML or a table cell). Take the quoted marker out, or export HTML, which keeps the source exact.');
		}
	}
	const plan = _rapierRenderModule('render-print')._rapierWillSentinelPlan(context.canonical, context.metadata.docKind);
	const willTokens = plan ? plan.markers.map((_, index) => plan.sentinel + index + RAPIER_WILL_SENTINEL_MARK) : [];
	const work = context.work, renderer = work ? _rapierRenderModule('render-markdown') : null;
	const semanticRoot = plan
		? work ? await renderer._rapierRenderSemanticRootAsync(plan.canonical, context.metadata, {work, authoredTableDirection: true}) : _rapierRenderModule('render-markdown')._rapierRenderSemanticRoot(plan.canonical, context.metadata, {authoredTableDirection: true})
		: work ? await renderer._rapierCloneRootAsync(context.semanticRoot, work) : context.semanticRoot.cloneNode(true);
	if (plan) await globalThis.RapierEmbeddedImages.materialize(semanticRoot, plan.canonical, null, {signal: work?.signal, work});
	if (plan) await _rapierDocumentObjects.materialize(plan.canonical, {root: semanticRoot, signal: work?.signal, strict: true});
	if ((!globalThis.RapierDocxImport || !globalThis.RapierDocxFonts) && typeof RapierParts !== 'undefined') await RapierParts.need('word');
	if (!context.plain) await globalThis.RapierDocxImport.prepareDocxTypography(semanticRoot, context.canonical, {work, willTokens, wordLayout: context.wordLayout});
	const stats = context.stats || (context.stats = {});
	stats.docxDiagramSources = 0;
	const bodySize = (globalThis.RapierMarkdownSpec?.readDocumentSettings?.(context.canonical)?.fontsize?.unit || 1.1) * 16;
	const imageFromSvg = async (rendered, alt) => {
		if (rendered.classList.contains('pele')) _rapierRenderModule('render')._rapierDocxRenderStyles(rendered.parentElement);
		const svg = rendered.cloneNode(true);
		const box = (svg.getAttribute('viewBox') || '').trim().split(/[ ,\s]+/).map(Number);
		const length = name => {
			const value = /^(\d+(?:\.\d+)?)(px|pt|em|ex)?$/.exec(svg.getAttribute(name) || '');
			return value ? Number(value[1]) * ({px: 1, pt: 4 / 3, em: bodySize, ex: bodySize * .53}[value[2]] || 1) : 0;
		};
		const width = length('width') || (box.length === 4 ? box[2] : 0);
		const height = length('height') || (box.length === 4 ? box[3] : 0);
		if (!globalThis.RapierImageAssets.validAssetDimensions(Math.ceil(width), Math.ceil(height))) throw new Error('SVG size cannot be drawn safely');
		svg.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
		svg.setAttribute('width', String(width)); svg.setAttribute('height', String(height));
		svg.style.width = width + 'px'; svg.style.height = height + 'px';
		svg.style.maxWidth = 'none'; svg.style.maxHeight = 'none';
		if (rendered.classList.contains('pele')) {
			if (!globalThis.RapierExportFonts && typeof RapierParts !== 'undefined' && RapierParts.has('share')) await RapierParts.need('share');
			await globalThis.RapierExportFonts.embedDiagramFonts(svg, globalThis.RapierDocxFonts.DOCX_FONTS);
		}
		const bytes = new TextEncoder().encode(new XMLSerializer().serializeToString(svg));
		if (bytes.length > globalThis.RapierImageAssets.PICTURE_BYTES) throw new Error('SVG picture is too large');
		const image = document.createElement('img');
		image.setAttribute('alt', alt);
		image.setAttribute('src', await _rapierBlobDataUrl(new Blob([bytes], {type: 'image/svg+xml'})));
		return image;
	};
	for (const diagram of semanticRoot.querySelectorAll('.diagram-block[data-diagram-src]')) {
		const source = _rapierDiagramSourceOf(diagram);
		try {
			await _rapierFillDiagram(diagram, true);
			const rendered = diagram.querySelector('.diagram-cache > svg');
			if (diagram.getAttribute('data-diagram-state') !== 'ready' || !rendered) throw new Error('Diagram not rendered');
			const image = await imageFromSvg(rendered, source);
			const paragraph = document.createElement('p'); paragraph.appendChild(image);
			diagram.replaceWith(paragraph);
		} catch (_) {
			const pre = document.createElement('pre'), code = document.createElement('code');
			code.textContent = source; pre.appendChild(code); diagram.replaceWith(pre);
			stats.docxDiagramSources++;
		}
	}
	for (const svg of semanticRoot.querySelectorAll('svg')) {
		if (svg.closest('.callout__label,.math-rendered[data-math-src],.math-placeholder,[data-rapier-math-source]')) continue;
		const alt = svg.getAttribute('aria-label') || svg.querySelector('title')?.textContent || '';
		svg.replaceWith(await imageFromSvg(svg, alt));
	}
	stats.svgNodes = Array.from(semanticRoot.querySelectorAll('svg')).filter(node => !node.closest('.callout__label,.math-rendered[data-math-src],.math-placeholder,[data-rapier-math-source]')).length;
	stats.docxMathSources = Array.from(semanticRoot.querySelectorAll('.math-rendered,.math-placeholder,[data-rapier-math-source]'))
		.filter(node => !node.querySelector('svg')).length;
	_rapierRenderModule('render')._rapierDocxRenderStyles(semanticRoot);
	const portableOptions = {baseName: context.baseName, keepLayoutData: true, keepMath: true, work};
	const portableRoot = work ? await renderer._rapierProjectPortableRootAsync(semanticRoot, portableOptions) : _rapierRenderModule('render-markdown')._rapierProjectPortableRoot(semanticRoot, portableOptions);
	portableRoot.querySelectorAll('img').forEach(_rapierDocxReplaceImage);
	let imageBytes = 0;
	for (const image of portableRoot.querySelectorAll('img')) {
		const bytes = globalThis.RapierImageAssets.dataImage(image.getAttribute('src') || '')?.byteLength || 0;
		imageBytes += bytes;
		if (bytes > globalThis.RapierImageAssets.PICTURE_BYTES) throw Object.assign(new Error(
			'A picture is over 16 MiB. Try HTML or PDF.'), {code: 'DOCX_IMAGE_SIZE_LIMIT'});
	}
	stats.embeddedImageBytes = imageBytes;
	const blocks = work ? await globalThis.RapierDocxImport.docxBlocksFromDomAsync(portableRoot, {canonical: context.canonical, work, willTokens, ...(context.wordLayout ? {pointSize: globalThis.RapierMarkdownSpec.wordDocumentSettings(globalThis.RapierMarkdownSpec.readDocumentSettings(context.canonical)).fontsize.unit * 12} : {})})
		: globalThis.RapierDocxImport.docxBlocksFromDom(portableRoot, {canonical: context.canonical, willTokens, ...(context.wordLayout ? {pointSize: globalThis.RapierMarkdownSpec.wordDocumentSettings(globalThis.RapierMarkdownSpec.readDocumentSettings(context.canonical)).fontsize.unit * 12} : {})});
	stats.docxUnresolvedLinks = blocks.unresolvedLinks;
	return {
		blocks,
		wordLayout: context.wordLayout,
		willMarkers: plan ? plan.markers : null,
		willSentinel: plan ? plan.sentinel : null,
		canonical: context.canonical,
		bom: context.metadata.bom === true,
		work,
	};
}

function _rapierConfirmDocxWarnings(issues) {
	const warnings = (issues || []).filter(issue => issue.severity === 'warning');
	if (!warnings.length) return Promise.resolve(true);
	const token = ++_rapierDocxRuntime.warningToken;
	const message = warnings.map(issue => issue.message).join('; ') + '. Continue?';
	return new Promise(resolve => {
		_rapierDocxWarningResolvers.set(token, resolve);
		dismissTransientSurfaces(false);
		_rapierUiDocx.openWarning({ token, message });
	});
}

function rapierResolveDocxWarning(token, accepted) {
	const resolve = _rapierDocxWarningResolvers.get(Number(token));
	if (!resolve) return false;
	_rapierDocxWarningResolvers.delete(Number(token));
	resolve(!!accepted);
	return true;
}

function _rapierDocxIssueSummary(issues) {
	const notes = (issues || []).filter(issue => issue.severity !== 'warning');
	if (!notes.length) return '';
	return notes.map(issue => issue.message).join('; ');
}

function _rapierCarryWillMarkersXml(xmlText, markers, sentinel) {
	const xml = new DOMParser().parseFromString(xmlText, 'application/xml');
	const ns = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
	if (xml.documentElement.localName !== 'document' || xml.documentElement.namespaceURI !== ns ||
			xml.getElementsByTagNameNS('*', 'parsererror').length) throw new Error('DOCX document XML is invalid');
	const tokens = new Map(markers.map((marker, index) => [sentinel + index + RAPIER_WILL_SENTINEL_MARK, marker]));
	const lost = () => { throw new Error('WILL LOST — the Word document could not carry every Will marker: a marker stands inside other content (a code block, raw HTML or a table cell). Take the quoted marker out, or export HTML, which keeps the source exact.'); };
	const child = (node, name) => Array.from(node.children).find(item => item.namespaceURI === ns && item.localName === name);
	const make = name => xml.createElementNS(ns, 'w:' + name);
	const ensure = (node, name) => child(node, name) || node.appendChild(make(name));
	const hide = node => ensure(node, 'vanish').removeAttributeNS(ns, 'val');
	for (const paragraph of Array.from(xml.getElementsByTagNameNS(ns, 'p'))) {
		const text = Array.from(paragraph.getElementsByTagNameNS(ns, 't'), node => node.textContent).join('');
		if (!tokens.has(text)) { if (text.includes(sentinel)) lost(); continue; }
		if (Array.from(paragraph.children).some(node => node.namespaceURI !== ns || !['pPr', 'r'].includes(node.localName))) lost();
		const marker = tokens.get(text);
		tokens.delete(text);
		let properties = child(paragraph, 'pPr');
		if (!properties) properties = paragraph.insertBefore(make('pPr'), paragraph.firstChild);
		for (const node of Array.from(paragraph.childNodes)) if (node !== properties) node.remove();
		const run = paragraph.appendChild(make('r'));
		hide(ensure(run, 'rPr'));
		const value = run.appendChild(make('t'));
		value.setAttributeNS('http://www.w3.org/XML/1998/namespace', 'xml:space', 'preserve');
		value.textContent = marker;
	}
	if (tokens.size) lost();
	return new XMLSerializer().serializeToString(xml);
}

async function _rapierDocxRasterImage({bytes, type}) {
	const assets = globalThis.RapierImageAssets;
	const jxl = type === 'image/jxl' || assets.isJxl(bytes);
	if (jxl || type === 'image/svg+xml' && new TextDecoder().decode(bytes).includes('data:image/jxl;base64,')) {
		const row = await globalThis.RapierEmbeddedImages.portable('', 'data:' + (jxl ? 'image/jxl' : type) + ';base64,' + RapierBundleIO.toBase64(bytes));
		bytes = assets.decodeDataImage(row.url); type = row.type;
		if (type === 'image/png' || type === 'image/jpeg') return {bytes, type, width: row.width, height: row.height};
	}
	const decoded = await _rapierDecodeRaster(new Blob([bytes], {type}));
	const width = decoded.naturalWidth || decoded.width, height = decoded.naturalHeight || decoded.height;
	const canvas = document.createElement('canvas');
	canvas.width = width; canvas.height = height;
	try {
		const context = canvas.getContext('2d');
		if (!context) throw new Error('Image conversion is unavailable.');
		context.drawImage(decoded, 0, 0, width, height);
		const blob = await _rapierCanvasBlob(canvas, 'image/png', 1);
		if (!blob) throw new Error('Picture could not be converted for Word.');
		return {bytes: new Uint8Array(await blob.arrayBuffer()), type: 'image/png', width, height};
	} finally {
		canvas.width = 0; canvas.height = 0;
		if (decoded?.close) decoded.close(); else if (decoded?.nodeName === 'IMG') decoded.removeAttribute('src');
	}
}

async function _rapierConvertPortableHtmlToDocx(prepared) {
	if (!globalThis.RapierDocxImport && typeof RapierParts !== 'undefined') await RapierParts.need('word');
	const docx = globalThis.RapierDocxImport;
	const marked = prepared.willMarkers && prepared.willMarkers.length;
	const packed = await docx.writeDocx(prepared.blocks, {convertImage: _rapierDocxRasterImage, canonical: prepared.canonical, bom: prepared.bom, work: prepared.work, wordLayout: prepared.wordLayout,
		comparison: prepared.comparison,
		...(marked ? {rewriteDocument: xml => _rapierCarryWillMarkersXml(xml, prepared.willMarkers, prepared.willSentinel)} : {})});
	return new Blob([packed], {type: RAPIER_DOCX_MIME});
}

async function _rapierBuildDocxArtifact(captured, confirmWarnings = false, progress = null) {
	if ((!globalThis.RapierDocxImport || !globalThis.RapierDocxFonts) && typeof RapierParts !== 'undefined') await RapierParts.need('word');
	const context = await _rapierPrepareInterchangeContext({ format: 'docx' }, captured, progress);
	progress?.(null);
	const prepared = await _rapierBuildDocxHtml(context);
	if (captured.wordComparison) {
		const {source, ledger} = captured.wordComparison;
		const before = await _rapierBuildDocxHtml(await _rapierPrepareInterchangeContext({format: 'docx'}, {...captured, canonical: source, wordComparison: null}, progress));
		const diffs = RapierDiff.compare(source, captured.canonical, {docKind: 'markdown'}).edits;
		const names = new Map(ledger.records.map(row => [row.transaction.actor.id, row.transaction.actor.name || row.transaction.actor.id]));
		const authors = RapierLedger.authorship(ledger).runs.flatMap(([from, to, kind, id, at]) => id === 'unattributed' ? [] :
			diffs.filter(edit => edit.after[0] < to && edit.after[1] > from).map(edit => ({from: Math.max(from, edit.after[0]), to: Math.min(to, edit.after[1]),
				author: names.get(id) || id, date: at == null ? null : new Date(at).toISOString()})));
		const ranges = diffs.filter(edit => edit.before[0] < edit.before[1]).map((edit, id) => ({id, from: edit.after[0], to: edit.after[0]}));
		const deleted = RapierLedger.historyPlaces({source: captured.canonical, records: ledger.records, metadata: ledger.head.metadata,
			revision: ledger.head.revision, earliestRevision: ledger.start.revision, earliestRoot: ledger.start.root}, ranges);
		if (!deleted.ok) throw new Error('Word review authors could not be read from this document’s history.');
		for (const row of deleted.blocks) {
			const act = row.acts.find(act => !deleted.reversed.includes(act.id) && act.before.source !== act.after.source);
			if (act) authors.unshift({from: row.from, to: row.to, author: act.actor.name || act.actor.id, date: act.createdAt == null ? null : new Date(act.createdAt).toISOString()});
		}
		prepared.comparison = {source, model: before.blocks, authors};
	} else {
		const review = globalThis.RapierDocxImport.wordReview(captured.canonical);
		if (review.changes.length && !review.changes.some(row => row.conflict)) {
			const before = await _rapierBuildDocxHtml(await _rapierPrepareInterchangeContext({format: 'docx'}, {...captured, canonical: review.base}, progress));
			prepared.comparison = {source: review.base, model: before.blocks, authors: []};
		}
	}
	const issues = _rapierAnalyzePortability(context, 'docx');
	if (confirmWarnings && !await _rapierConfirmDocxWarnings(issues)) return null;
	return {blob: await _rapierConvertPortableHtmlToDocx(prepared), filename: context.baseName + '.docx', issues};
}

async function _rapierCreateDocxArtifact(suppliedCapture = null) {
	if (_rapierDocxRuntime.generationPromise) return _rapierDocxRuntime.generationPromise;
	let busyStarted = false;
	_rapierDocxRuntime.generationPromise = (async () => {
		const captured = suppliedCapture || await _rapierCaptureSettledExternalDocument();
		if (!captured) return null;
		busyStarted = true;
		_rapierUiDocx.applyGenerationState({ busy: true, size: captured.canonical.length, work: captured.work });
		await _rapierUiDocx.shown();
		return _rapierBuildDocxArtifact(captured, true, captured.work ? null : fraction => _rapierUiDocx.report(fraction));
	})().catch(error => {
		if (error?.name === 'AbortError' || error?.code === 'cancelled') return null;
		if (error?.cause?.code === 'part_not_carried') { void _rapierFullEditorOnly('Word'); return null; }
		console.warn('[rapier] DOCX generation failed', error);
		const message = String(error && error.message || error || 'unknown error');
		if (error.code === 'DOCX_IMAGE_SIZE_LIMIT') showToast(message, 'error');
		else if (/memory|allocation|out of memory/i.test(message)) showToast('Out of memory. Try smaller pictures.', 'error');
		else showToast('Couldn’t create the Word file.', 'error');
		return null;
	}).finally(() => {
		_rapierDocxRuntime.generationPromise = null;
		if (busyStarted) _rapierUiDocx.applyGenerationState({ busy: false });
	});
	return _rapierDocxRuntime.generationPromise;
}

async function _rapierPerformDocxAction() {
	let captured, exportTo = null;
	const task = _rapierProgressTask({leaves: true, label: 'Exporting Word', size: rapier.document.source.length, current: () => !captured?.stamp || _rapierMutationStampIsCurrent(captured.stamp)});
	const work = task;
	const prepare = window.RapierPlatform?.files?.prepareExportArtifact, requestedFilename = _rapierGetDocumentMetadata().filename;
	const destination = typeof prepare === 'function'
		? Promise.resolve(prepare(_rapierExportStem(requestedFilename) + '.docx')).then(value => ({value}), error => ({error})) : null;
	try {
		if (destination) {
			const selected = await destination;
			if (selected.error) throw selected.error;
			if (!selected.value) return false;
			exportTo = selected.value;
		}
		await task.yield(0);
		captured = await _rapierCaptureSettledExternalDocument();
		if (!captured) return false;
		captured = {...captured, work};
		task.check();
		const artifact = await _rapierCreateDocxArtifact(captured);
		if (!artifact || _rapierUiDocx.cancelled) return false;
		task.check(); task.end();
		const saved = exportTo ? _rapierExportOutcome(await exportTo(artifact.blob, {check: task.check})) : await _download(artifact.blob, artifact.filename);
		if (saved !== true) {
			if (saved === null) showToast('Couldn’t save the Word file.', 'error');
			return false;
		}
		const summary = _rapierDocxIssueSummary(artifact.issues);
		showToast((summary ? 'Saved ' + artifact.filename + ' · ' + summary : 'Saved ' + artifact.filename), summary ? 'info' : 'success');
		return true;
	} catch (error) {
		if (error?.name !== 'AbortError' && error?.code !== 'cancelled') showToast('Couldn’t export.', 'error', null, error);
		return false;
	} finally { task.end(); }
}

function _rapierExportDocx() {
	const stamp = _rapierMutationStamp();
	const actionKey = [
		stamp.documentEpoch,
		stamp.documentAuthority,
		stamp.loadToken,
		stamp.documentRevision,
		stamp.docGeneration,
	].join(':');
	if (_rapierDocxRuntime.actionPromise) {
		if (_rapierDocxRuntime.actionKey === actionKey) {
			return _rapierDocxRuntime.actionPromise;
		}
		showToast('Still exporting. Try again.', 'info');
		return Promise.resolve(false);
	}
	const action = _rapierPerformDocxAction();
	_rapierDocxRuntime.actionPromise = action;
	_rapierDocxRuntime.actionKey = actionKey;
	const clear = function () {
		if (_rapierDocxRuntime.actionPromise === action) {
			_rapierDocxRuntime.actionPromise = null;
			_rapierDocxRuntime.actionKey = '';
		}
	};
	action.then(clear, clear);
	return action;
}
