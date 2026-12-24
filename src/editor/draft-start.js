// SPDX-License-Identifier: AGPL-3.0-only
const _RAPIER_DRAFT_START_CHARS = 65536;

async function _rapierShowDraftStart(text, record) {
	const host = document.getElementById('editor-blocks');
	if (!host || host.querySelector('.block-wrapper') || document.body.classList.contains('rapier-first-ready') || record.docKind !== 'markdown' ||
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
		if (resumes && Number(kept?.viewport?.point?.offset || 0) >= 96)
			place = {at: _rapierResolveContinuityPoint(text, kept.viewport.point), ratio: _rapierClamp(Number(kept.viewport.viewportRatio) || _RAPIER_VIEW_ANCHOR_RATIO, 0.1, 0.9)};
	} catch (_) {}
	const from = place ? _rapierEarlyCut(text, place.at) : 0;
	if (from < 0) return;
	let cut = text.indexOf('\n\n', (place ? place.at : from) + 12000);
	if (cut < 0 && place) cut = text.length;
	if (cut < 0 || cut - from > 131072) return;
	const head = text.slice(from, cut + 2);
	if (/!\[|<img\b|<!--\s*md-layout|(?:```|~~~)[ \t]*(?:mermaid|html[ \t]*\{)/i.test(head)) return;
	const named = head.toLowerCase();
	for (const part of [text.slice(0, from), text.slice(cut + 2)])
		for (const [, label] of part.matchAll(/^ {0,3}(\[[^\]\n]+\]):/gm)) if (named.includes(label.toLowerCase())) return;
	const blocks = await splitMarkdownBlocksAsync(head);
	const references = _rapierBuildReferenceIndex(blocks, head);
	if (cut < text.length) blocks.pop();
	if (!blocks.length) return;
	const drawn = _rapierRenderBlocksBatched(blocks, references, null, true);
	let end = from, spot = null;
	const folded = new Set(), shut = new Set(folds.map(fold => _rapierResolveContinuityPoint(text, fold?.point)));
	for (const [index, block] of blocks.entries()) {
		block.id = -1 - index;
		block.rendered = drawn[index].html;
		const wrapper = makeBlockEl(block, {deferLedger: true});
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
	_rapierSyncDocumentRhythm(host);
	host.setAttribute('data-rapier-early-source', _rapierEarlySourceMark(blocks));
	document.documentElement.classList.add('rapier-draft-start');
	if (spot) {
		const surface = spot.wrapper.querySelector('.block-read');
		const line = _rapierTextRectAtOffset(surface, Math.round(surface.textContent.length * spot.local)) || surface.getBoundingClientRect();
		host.scrollTop += line.top - host.getBoundingClientRect().top - host.clientHeight * place.ratio;
	}
	performance.mark('rapier-draft-start');
	document.querySelector('.rapier-progress')?.remove();
	if (typeof _rapierHoldEarlyTap === 'function') _rapierHoldEarlyTap();
	await new Promise(done => { setTimeout(done, 100); requestAnimationFrame(() => setTimeout(done, 0)); });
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
	if (marked === _rapierEarlySourceMark(blocks)) return early;
	const first = early[0]._rapierEarlyFirst;
	for (let at = 0; at + early.length <= blocks.length; at++) {
		if (first === undefined ? at : blocks[at].raw !== first) continue;
		if (marked === _rapierEarlySourceMark(blocks.slice(at, at + early.length))) return Array(at).concat(early);
	}
	return null;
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
