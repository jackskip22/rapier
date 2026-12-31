// SPDX-License-Identifier: AGPL-3.0-only
const _RAPIER_DRAFT_START_CHARS = 65536;

async function _rapierShowDraftStart(text, record) {
	const host = document.getElementById('editor-blocks');
	if (!host || _rapierDocumentCovered() || host.querySelector('.block-wrapper') || document.body.classList.contains('rapier-first-ready') || record.docKind !== 'markdown' ||
			text.length < _RAPIER_DRAFT_START_CHARS) return;
	const {frontmatter, body} = _rapierSplitOpeningFrontmatter(text);
	if (frontmatter) {
		const spec = globalThis.RapierMarkdownSpec, set = spec.readDocumentSettings(frontmatter);
		if (spec.isTemplatePage(frontmatter) || ['fontsize', 'mainfont', 'sansfont', 'monofont', 'defaultfont', 'linestretch', 'spacing'].some(key => set?.[key])) return;
		text = body;
	}
	let place = null, folds = [];
	try {
		const kept = JSON.parse(localStorage.getItem(RapierStorage.restoreCursor))?.continuity;
		if (kept?.mode === 'source') return;
		folds = kept?.folds || [];
		const resumes = document.wasDiscarded || window.RapierPlatform?.environment?.recoveryAutoResume === true;
		const read = Number(kept?.viewport?.point?.offset || 0) >= 96;
		host._rapierEarlyResume = !resumes && !!kept && (read || !!kept.edit || folds.length > 0);
		if (resumes && read)
			place = {at: _rapierResolveContinuityPoint(text, kept.viewport.point), ratio: _rapierClamp(Number(kept.viewport.viewportRatio) || _RAPIER_VIEW_ANCHOR_RATIO, 0.1, 0.9)};
	} catch (_) {}
	const from = place ? _rapierEarlyCut(text, place.at) : 0;
	if (from < 0) return;
	const reach = folds.length ? 12000 : Math.min(12000, Math.ceil(host.clientHeight * host.clientWidth / 130));
	let cut = text.indexOf('\n\n', (place ? place.at : from) + reach);
	if (cut < 0 && place) cut = text.length;
	if (cut < 0 || cut - from > 131072) return;
	const head = text.slice(from, cut + 2);
	const blocks = await splitMarkdownBlocksAsync(head);
	if (!host._rapierEarlyStands) return;
	const parsed = globalThis.RapierImageAssets.parseAssets(text), parts = text.split(/\n(?:[ \t]*\n)+/).map(raw => ({raw}));
	parts._rapierLinkReferences = parsed.references;
	const references = _rapierBuildReferenceIndex(parts, text);
	if (cut < text.length) blocks.pop();
	if (!blocks.length) return;
	if (!folds.length) {
		const enough = host.clientHeight * 1.5;
		let at = from, height = 0, count = 0;
		while (count < blocks.length && height < enough) {
			const raw = blocks[count++].raw;
			at = text.indexOf(raw, at) + raw.length;
			if (!place || at >= place.at) height += _rapierWysiwygRememberedHeight(raw) || _rapierWysiwygEstimate(raw) || 24;
		}
		blocks.length = count;
	}
	const {drawn, state} = _rapierWithReadRenderPolicy({remote: false}, () => ({drawn: _rapierRenderBlocksBatched(blocks, references, null, true), state: _rapierReadRenderState(references)}));
	const pictureOf = id => {
		const url = /^data:/i.test(id) ? id : parsed.assets.get(globalThis.RapierImageAssets.normalizeLabel(id))?.url;
		return url && (!/^data:image\/jxl/i.test(url) || _rapierEmbeddedImages.jxlDisplayable()) ? url : null;
	};
	const late = drawn.findIndex(({html}) => /\bdata-(?:diagram-src|rapier-html|rapier-remote-src)=/.test(html) ||
		[...html.matchAll(/\bdata-rapier-(?:asset|image-url)="([^"]*)"/g)].some(([, id]) => !pictureOf(id)));
	if (late >= 0) blocks.length = late;
	if (!blocks.length) return;
	let end = from, spot = null;
	const folded = new Set(), shut = new Set(folds.map(fold => _rapierResolveContinuityPoint(text, fold?.point)));
	for (const [index, block] of blocks.entries()) {
		block.id = -1 - index;
		block.rendered = drawn[index].html; drawn[index].state = state;
		const wrapper = makeBlockEl(block, {deferLedger: true, projection: drawn[index]});
		wrapper.setAttribute('data-rapier-early', '');
		host.appendChild(wrapper);
		const start = text.indexOf(block.raw, end);
		if (shut.has(start)) folded.add(block.id);
		end = start + block.raw.length;
		if (place && !spot && end >= place.at) spot = {wrapper, local: _rapierClamp((place.at - start) / Math.max(1, block.raw.length), 0, 1)};
	}
	host.querySelector('.block-wrapper[data-rapier-early]')._rapierEarlyFirst = blocks[0].raw;
	if (folded.size) {
		const wrappers = [...host.querySelectorAll('.block-wrapper[data-rapier-early]')];
		const plan = _rapierSectionFoldPlan(wrappers.map(wrapper => ({id: Number(wrapper.dataset.blockId),
			level: Number(wrapper.querySelector(':scope > .block-read > :is(h1, h2, h3, h4, h5, h6)')?.tagName.slice(1)) || 0})), folded);
		wrappers.forEach((wrapper, index) => { wrapper.hidden = plan[index].hiddenBy.length > 0; });
	}
	host.setAttribute('data-rapier-early-source', _rapierEarlySourceMark(blocks));
	const pictures = [...host.querySelectorAll('.block-wrapper[data-rapier-early] img')];
	if (!pictures.length) return _rapierStandDraftStart(host, spot, place, null, record.ts);
	const read = async image => {
		const url = pictureOf(image.dataset.rapierAsset || image.dataset.rapierImageUrl);
		image.src = /^data:image\/svg/i.test(url) ? _rapierEarlyDrawing(url) : url;
		await image.decode();
		image.setAttribute('data-rapier-early-picture', '');
	};
	await Promise.all(pictures.map(image => read(image).catch(() => {})));
	_rapierStandDraftStart(host, spot, place, references, record.ts);
}

function _rapierEarlyDrawing(url) {
	const assets = globalThis.RapierImageAssets;
	return assets.svgDataURL(new TextEncoder().encode(_rapierEmbeddedImages.inkForPaper(new TextDecoder().decode(assets.decodeDataImage(url)))));
}

function _rapierStandDraftStart(host, spot, place, references = null, ts = 0) {
	if (!host.hasAttribute('data-rapier-early-source')) return;
	const line = document.getElementById('restore-notice');
	if (line?.hidden) {
		document.getElementById('restore-notice-line').textContent = 'unsaved changes kept, edited ' + _fmtRelativeTs(ts || Date.now());
		document.getElementById('restore-notice-resume').hidden = !host._rapierEarlyResume;
		line.dataset.early = ''; line.hidden = false; _rapierNoticeRoom();
	}
	_rapierSyncDocumentRhythm(host);
	if (references) {
		const open = rapier.semantic.references;
		rapier.semantic.references = references;
		try { _rapierImageFlow.layoutNow(); } finally { rapier.semantic.references = open; }
	}
	document.documentElement.classList.add('rapier-draft-start');
	if (spot) {
		const surface = spot.wrapper.querySelector('.block-read');
		const line = _rapierTextRectAtOffset(surface, Math.round(surface.textContent.length * spot.local)) || surface.getBoundingClientRect();
		host.scrollTop += line.top - host.getBoundingClientRect().top - host.clientHeight * place.ratio;
	}
	performance.mark('rapier-draft-start');
	document.querySelector('.rapier-progress')?.remove();
	if (typeof _rapierHoldEarlyTap === 'function') _rapierHoldEarlyTap();
}

function _rapierEarlyCut(text, at) {
	const to = at - 3000;
	if (to <= 0) return 0;
	const base = Math.max(0, to - 65536);
	let from = -1;
	for (const match of text.slice(base, to).matchAll(/\n\n(?=#{1,6} |\p{L})/gu)) from = base + match.index + 2;
	return from < 0 || (text.slice(0, from).match(/^ {0,3}(?:```|~~~)/gm)?.length || 0) % 2 ? -1 : from;
}

function _rapierTakeEarlyBlocks(container, blocks) {
	const marked = container?.getAttribute('data-rapier-early-source');
	if (marked == null) return null;
	container.removeAttribute('data-rapier-early-source');
	_rapierEarlyUnmark();
	const early = Array.from(container.querySelectorAll(':scope > .block-wrapper[data-rapier-early]'));
	if (!early.length || early.length > blocks.length) return null;
	if (marked === 'said' || marked === _rapierEarlySourceMark(blocks)) return early;
	const first = early[0]._rapierEarlyFirst;
	for (let at = 0; at + early.length <= blocks.length; at++) {
		if (first === undefined ? at : blocks[at].raw !== first) continue;
		if (marked === _rapierEarlySourceMark(blocks.slice(at, at + early.length))) return Array(at).concat(early);
	}
	return null;
}

function _rapierEarlyProjection(early, block, references) {
	const read = early.querySelector(':scope > .block-read'), state = read?._rapierProjectionRenderState, raw = block.raw;
	if (!state || early._rapierBlock?.raw !== raw || !_rapierReadRenderStateIsCurrent(state, state.navigation.references)) return null;
	const drawn = state.navigation.references, fold = text => text.toLowerCase().toUpperCase().replace(/\s+/g, ' ');
	if (drawn.abbreviationDefs !== String(references.abbreviationDefs || '')) return null;
	if (raw.includes('[^') && [...references.footnoteDefs || []].some(([label, note]) => drawn.footnoteDefs.get(label) !== note || drawn.footnoteNumbers.get(label) !== references.footnoteNumbers.get(label))) return null;
	if (raw.includes('[')) {
		const words = fold(raw.replace(/\n[ \t>]*/g, '\n'));
		for (const [label, link] of Object.entries(references.linkReferences || {}))
			if ((drawn.linkReferences[label]?.href !== link?.href || drawn.linkReferences[label]?.title !== link?.title) && words.includes('[' + fold(label) + ']')) return null;
	}
	return {raw, html: read._rapierProjectionHtml, root: null, stands: true};
}

function _rapierEarlySourceMark(blocks) {
	let hash = 2166136261;
	for (const block of blocks) {
		const raw = String(block.raw ?? '') + '\u0000';
		for (let index = 0; index < raw.length; index++) hash = Math.imul(hash ^ raw.charCodeAt(index), 16777619);
	}
	return blocks.length + ':' + (hash >>> 0).toString(36);
}

function _rapierStandAroundEarly(container, fragment, early, kept) {
	if (![...early.adopted, ...early.replace.map(pair => pair[0])].every(wrapper => wrapper.parentNode === container)) {
		kept.clear();
		fragment.append(...early.order);
		return null;
	}
	for (const [from, to] of early.replace) { from.replaceWith(to); kept.add(to); }
	const standing = node => node.parentNode === container;
	const first = early.order.find(standing), last = early.order.findLast(standing);
	if (!first) return null;
	const above = document.createDocumentFragment();
	above.append(...early.order.slice(0, early.order.indexOf(first)));
	const top = first.getBoundingClientRect().top;
	return {above, last, first, hold: () => { container.scrollTop += first.getBoundingClientRect().top - top; }};
}

function _rapierInsertProjection(container, fragment, around) {
	const grouped = [], virtual = container.classList.contains('editor-area--virtualized');
	const above = around?.above.firstChild ? around.above : null;
	if (virtual) for (const part of above ? [above, fragment] : [fragment]) grouped.push(..._rapierGroupFragmentShells(part));
	const after = around ? around.last.nextSibling : container.firstChild;
	container.insertBefore(fragment, after);
	if (above) container.insertBefore(above, around.first);
	return grouped;
}
