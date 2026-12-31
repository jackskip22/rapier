// SPDX-License-Identifier: AGPL-3.0-only
const _rapierSection = {control: null, frame: 0, held: null};

function _rapierSections() {
	if (rapier.document.docKind !== 'markdown') return [];
	return _rapierPlanProjectionNavigation().rows.filter(row => row.navigation.heading).map(({block, navigation: {heading}}) =>
		({blockId: block.id, slug: heading.id, text: heading.title, level: heading.level}));
}
function _rapierSectionLink({slug, text}) {
	const words = '\u00a7 ' + text;
	return {title: words, dest: '#' + slug, markdown: '[' + words.replace(/[\\[\]*_`<~]/g, '\\$&') + '](#' + slug + ')'};
}
function _rapierSectionChoices(query = '') {
	const want = query.trim().toLocaleLowerCase();
	const rows = _rapierSections();
	if (rows[0]?.level === 1 && _rapierNotesPart?.currentFile()) rows.shift();
	return rows.filter(row => row.text && row.text.toLocaleLowerCase().includes(want)).map(_rapierSectionLink);
}

function _rapierLinkRow(row, name, open) {
	if (!open) return row;
	const pair = document.createElement('div'), more = document.createElement('button');
	pair.className = 'rapier-link-row'; pair.setAttribute('role', 'presentation');
	more.type = 'button'; more.className = 'rapier-notes-btn rapier-link-row__sections'; more.tabIndex = -1; more.textContent = '\u00a7';
	more.setAttribute('aria-label', 'sections of ' + name);
	more.onmousedown = event => event.preventDefault();
	more.onclick = event => { event.preventDefault(); event.stopPropagation(); open(); };
	pair.append(row, more);
	return pair;
}

function _rapierSectionOffered() {
	return rapier.document.docKind === 'markdown' && rapier.view.mode !== 'source' &&
		(!!_rapierDocumentUrlBase() || rapier.identity.virtualKind === 'welcome' && !_rapierEmbed.active && !_rapierEmbed.local);
}
function _rapierSectionHere(host) {
	const heads = [...host.querySelectorAll('.block-wrapper--heading:not([hidden], .rapier-notes-title)')], box = host.getBoundingClientRect();
	const open = _activeBlockEditContext()?.wrapper, at = open?.getBoundingClientRect();
	const past = at && at.bottom > box.top && at.top < box.bottom
		? head => head === open || !!(head.compareDocumentPosition(open) & Node.DOCUMENT_POSITION_FOLLOWING)
		: head => head.getBoundingClientRect().top <= box.top + box.height * .3;
	let low = 0, high = heads.length;
	while (low < high) { const middle = (low + high) >>> 1; if (past(heads[middle])) low = middle + 1; else high = middle; }
	const here = Math.max(0, low - 1), next = heads[here + 1];
	return heads[here] && next && heads[here].getBoundingClientRect().bottom < box.top && next.getBoundingClientRect().top < box.bottom ? next : heads[here] || null;
}
function _rapierSectionPlace() {
	_rapierSection.frame = 0;
	const host = _editorHostEl(), here = host && _rapierSectionOffered() ? _rapierSectionHere(host) : null;
	const wrapper = here?.querySelector(':scope > .section-fold-btn') ? here : null;
	if (!wrapper) { _rapierSection.control?.remove(); return; }
	const control = _rapierSection.control ||= _rapierSectionControl();
	if (control.parentElement === wrapper) return _rapierSectionClear(control, wrapper);
	const from = control.isConnected && control.getClientRects().length ? control.getBoundingClientRect() : null;
	for (const moving of control.getAnimations()) moving.cancel();
	control.removeAttribute('data-copied');
	wrapper.append(control);
	_rapierSectionClear(control, wrapper);
	const to = control.getBoundingClientRect(), seen = innerHeight;
	if (!from || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
	if (getComputedStyle(control).direction !== getComputedStyle(_rapierDirectRenderedHeading(wrapper.querySelector(':scope > .block-read')) || wrapper).direction) return;
	const start = Math.max(-to.height, Math.min(seen, from.top));
	control.animate([{translate: Math.round(from.left - to.left) + 'px ' + Math.round(start - to.top) + 'px'}, {translate: '0 0'}], {duration: 550, easing: 'cubic-bezier(.3,.9,.25,1)'});
}
function _rapierSectionClear(control, wrapper) {
	const words = _rapierDirectRenderedHeading(wrapper.querySelector(':scope > .block-read'));
	if (!words || !control.getClientRects().length) return;
	const key = [words.textContent, words.clientWidth, words.clientHeight, getComputedStyle(control).direction].join('\0');
	if (control._rapierSectionKey === key) return;
	control._rapierSectionKey = key;
	control.toggleAttribute('data-below', false);
	const covers = (air, room, ...texts) => {
		const glyph = control.firstChild.getBoundingClientRect();
		return texts.flatMap(text => { const range = document.createRange(); range.selectNodeContents(text); return [...range.getClientRects()]; })
			.some(box => box.right > glyph.left - air && box.left < glyph.right + air && box.bottom > glyph.top - room && box.top < glyph.bottom + room);
	};
	control.toggleAttribute('data-below', covers(14, 0, words));
	const next = wrapper.nextElementSibling?.querySelector(':scope > .block-read');
	control.toggleAttribute('data-away', control.hasAttribute('data-below') && covers(4, 4, words, ...next ? [next] : []));
}
function _rapierSectionControl() {
	const control = document.createElement('button');
	control.type = 'button'; control.className = 'section-link-btn'; control.contentEditable = 'false';
	control.setAttribute('aria-label', 'copy the link to this section');
	const glyph = document.createElement('span');
	control.append(glyph);
	return control;
}
function _rapierSectionSoon() { _rapierSection.frame ||= requestAnimationFrame(_rapierSectionPlace); }
function _rapierSectionInstall() {
	_editorHostEl()?.addEventListener('scroll', _rapierSectionSoon, {passive: true});
	document.addEventListener('selectionchange', _rapierSectionSoon);
	window.addEventListener('resize', _rapierSectionSoon);
	_rapierSectionSoon();
}
function _rapierSectionAddress(slug) {
	const web = globalThis.RapierPlatform?.environment.allowsBrowserIntake === true && /^https?:$/.test(location.protocol);
	const base = _rapierDocumentUrlBase();
	return (web ? location.origin + _rapierBootPathAndQuery() : 'https://rapier.website/') + (base ? base + '/' : '#') + encodeURIComponent(slug);
}
async function _rapierSectionCopy(control) {
	const id = Number(control.closest('.block-wrapper')?.dataset.blockId), section = _rapierSections().find(row => row.blockId === id);
	if (!section) return;
	if (!await _rapierWriteTextClipboard(_rapierSectionAddress(section.slug))) { showToast('Couldn\u2019t copy.', 'error'); return; }
	srAnnounce('Link copied.');
	control.setAttribute('data-copied', '');
	clearTimeout(control._rapierCopiedTimer);
	control._rapierCopiedTimer = setTimeout(() => control.removeAttribute('data-copied'), 1200);
	if (!matchMedia('(prefers-reduced-motion: reduce)').matches) control.firstChild.animate([{rotate: '0deg'}, {rotate: '180deg'}], {duration: 600, easing: 'cubic-bezier(.3,.9,.25,1)'});
}

function _rapierSectionPaste(payload) {
	const found = /^(https?:\/\/[^/\s#]+)[^\s#]*#(?:([dn])\/([^/\s]+)\/)?([^/\s]+)$/.exec(String(payload.plain || '').trim());
	if (!found || found[1] !== 'https://rapier.website' && found[1] !== location.origin || rapier.document.docKind !== 'markdown') return payload;
	const node = window.getSelection()?.anchorNode, at = node?.nodeType === Node.TEXT_NODE ? node.parentElement : node;
	if (at?.closest?.('pre, code, .block-wrapper--source-edit')) return payload;
	let id, slug; try { id = decodeURIComponent(found[3] || ''); slug = decodeURIComponent(found[4]); } catch (_) { return payload; }
	const own = '#' + (found[2] ? found[2] + '/' + found[3] : ''), section = own === (_rapierDocumentUrlBase() || '#') && _rapierSections().find(row => row.slug === slug);
	const link = section ? _rapierSectionLink(section) : found[2] === 'n' ? _rapierNotesPart?.sectionLink(id, slug) : null;
	return link ? {html: '', rtf: '', plain: link.markdown, markdown: link.markdown, section: link.dest} : payload;
}

function _rapierHeadingsHold(block) {
	if (_rapierSection.held?.authority === rapier.identity.authority && _rapierSection.held.blockId === block?.id) return;
	_rapierSection.held = block && _rapierOutlineHeadingLevel(block.raw)
		? {blockId: block.id, authority: rapier.identity.authority, rows: _rapierSections(), cursor: rapier.undo.cursor} : null;
}
function _rapierHeadingMoves(before) {
	const now = new Map(_rapierSections().map(row => [row.blockId, row]));
	return before.flatMap(row => { const to = now.get(row.blockId); return to?.text && row.text && (to.text !== row.text || to.slug !== row.slug) ? [{slug: row.slug, text: row.text, toSlug: to.slug, toText: to.text}] : []; });
}
function _rapierHeadingsLeft(block) {
	const held = _rapierSection.held;
	if (!held || held.blockId !== block.id) return;
	_rapierSection.held = null;
	queueMicrotask(() => {
		if (held.authority !== rapier.identity.authority) return;
		const moves = _rapierHeadingMoves(held.rows);
		if (!moves.length) return;
		void _rapierHeadingLinks(held, moves);
		_rapierNotesPart?.headingsMoved(moves);
	});
}
async function _rapierHeadingLinks(held, moves) {
	const source = rapier.document.source;
	if (!moves.some(move => [move.slug, encodeURIComponent(move.slug), move.text].some(name => source.contains('#' + name)))) return;
	if (!globalThis.RapierNotesLinks && (!_rapierPartAvailable('notes') || !await _rapierPartReady('notes'))) return;
	if (held.authority !== rapier.identity.authority || rapier.undo.cursor < rapier.undo.branch.length || !_rapierSettlePendingDocumentChange()) return;
	const Links = globalThis.RapierNotesLinks, file = _rapierNotesPart?.currentFile() || null;
	const edits = Links.renameAnchors(_rapierSourceText(), moves, link => !link.dest || !!file && _rapierNotesPart.linkReaches(link, file));
	const spans = _rapierExcerptCanonicalBlockSpans(), open = _activeBlockEditContext()?.block.id, ranges = [], splices = [];
	rapier.document.blocks.forEach((block, startIndex) => {
		const span = spans.get(block.id), own = span ? edits.filter(edit => edit.start >= span.start && edit.end <= span.end) : [];
		if (!own.length || block.id === open) return;
		const shape = {id: block.id, type: block.type, order: block.order, leading: typeof block.leading === 'string' ? block.leading : null}, raw = String(block.raw);
		ranges.push({startIndex, blocksBefore: [{...shape, raw}], blocksAfter: [{...shape, raw: Links.applyEdits(raw, own.map(edit => ({...edit, start: edit.start - span.start, end: edit.end - span.start})))}]});
		splices.unshift(...own.toReversed().map(edit => ({pos: edit.start, removed: source.readSlice(edit.start, edit.end), inserted: edit.now})));
	});
	if (!ranges.length || !_rapierCommitRangesInPlace(ranges, splices, 'document.rename-heading', ranges.map(range => range.blocksBefore[0].id))) return;
	const step = rapier.undo.branch.slice(held.cursor, rapier.undo.cursor), group = {};
	if (step.slice(0, -1).every(entry => entry.transaction?.affectedBlockIds?.length === 1 && entry.transaction.affectedBlockIds[0] === held.blockId))
		for (const entry of step) _rapierEnsureTypingModel().renames.set(entry, group);
}

function _rapierHeadingOnce(slug) {
	const text = rapier.document.source.fork(), later = [], ledger = rapier.undo.ledger;
	const named = (from, to) => {
		const start = Math.max(0, text.readSlice(Math.max(0, from - 1024), from).lastIndexOf('\n') + 1 + Math.max(0, from - 1024));
		const lines = text.readSlice(start, Math.min(text.length, to + 1024)).split('\n');
		for (let at = start, i = 0; i < lines.length && at <= to; at += lines[i++].length + 1) {
			const head = /^ {0,3}#{1,6}[ \t]+(.+?)(?:[ \t]+#+)?[ \t\r]*$/.exec(lines[i]);
			if (head && _rapierHeadingSlugBase(head[1].replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[*_`~\\]/g, '')) === slug) return at;
		}
		return -1;
	};
	try {
		for (let index = ledger.length - 1; index >= 0; index--) for (const row of (_rapierRecordSplices(ledger[index], ledger) || []).toReversed()) {
			text.splice(row.pos, row.inserted, row.removed); later.push(row);
			let at = named(row.pos, row.pos + row.removed.length);
			if (at < 0) continue;
			for (const next of later.toReversed()) {
				const end = next.pos + next.removed.length;
				if (end <= at && next.pos < at) at += next.inserted.length - next.removed.length;
				else if (next.pos === at && !next.removed) at += next.inserted.length;
				else if (next.pos <= at && next.removed.slice(at - next.pos).includes('\n') && !/^ {0,3}#{1,6}[ \t]/.test(next.inserted.slice(at - next.pos))) return null;
				else if (next.pos < at && end > at) at = next.pos + Math.min(at - next.pos, next.inserted.length);
			}
			const id = _rapierCanonicalBlocksTouching(at, at + 1)[0];
			return _rapierSections().find(section => section.blockId === id)?.slug || null;
		}
	} catch (_) {}
	return null;
}
