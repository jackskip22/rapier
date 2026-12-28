// SPDX-License-Identifier: AGPL-3.0-only
async function _rapierDocumentSpacingOpen() {
	if (typeof _openFieldDialog !== 'function' && !await _rapierPartReady('sheets')) return false;
	const spec = globalThis.RapierMarkdownSpec, held = await _rapierCaptureSettledExternalDocument();
	if (!held) return false;
	const before = held.canonical, authored = spec.readDocumentSettings(before);
	const settings = _rapierWordPage() ? spec.wordDocumentSettings(authored) : authored;
	let draft = structuredClone(settings.spacing || {preset: 'standard'}), type = 'paragraph';
	const current = () => _rapierMutationStampIsCurrent(held.stamp) && _rapierSourceText() === before &&
		!rapier.composition.block && !rapier.composition.source;
	const spaces = {before: 'Space before (pt)', after: 'Space after (pt)', line: 'Line spacing'};
	const labels = {paragraph: 'Paragraphs', list: 'Lists', item: 'List items', table: 'Tables', picture: 'Pictures', drawing: 'Drawings',
		quote: 'Quotes', code: 'Code', rule: 'Rules', footnote: 'Footnotes', toc: 'Contents'};
	const row = () => spec.documentSpacing({...settings, spacing: draft}, type);
	const dialog = _openFieldDialog({title: 'Spacing',
		fields: [
			{type: 'select', label: 'Preset', value: draft.preset || 'standard', options: Object.keys(spec.SPACING_PRESETS).map(value => ({value, label: {compact: 'Compact', standard: 'Standard', roomy: 'Roomy'}[value]}))},
			{type: 'select', label: 'Element', value: type, options: spec.SPACING_TYPES.map(value => ({value, label: labels[value] || 'Heading ' + value.slice(1)}))},
			...['before', 'after', 'line'].map(field => ({label: spaces[field], value: String(row()[field])}))
		], okLabel: 'Apply', prepare() {
			remember();
			if (!current()) throw new Error('Document changed. Open Spacing again.');
			return _rapierWithoutBlockSpacing(spec.updateDocumentSettings(before, {spacing: draft}));
		}, async onOk(_, next) {
			if (next === before) return;
			if (!current() || !await _rapierCommitSourceProjection([_rapierPrefixSuffixDiff(before, next)], 'document.spacing', null, null,
				_rapierCaptureEditorViewport(), null, current)) showToast('Document changed. Open Spacing again.', 'error');
		}});
	const paint = () => ['before', 'after', 'line'].forEach((field, index) => {
		const input = dialog.inputs[index + 2]; input.value = String(Number(row()[field].toFixed(2))); input.dataset.initial = input.value;
		input.inputMode = 'decimal';
	});
	function remember() {
		for (const [index, field] of ['before', 'after', 'line'].entries()) {
			const input = dialog.inputs[index + 2];
			if (input.value === input.dataset.initial) continue;
			const value = Number(input.value), min = field === 'line' ? .5 : 0, max = field === 'line' ? 4 : 720;
			if (!input.value.trim() || !Number.isFinite(value) || value < min || value > max) throw new Error('Use ' + min + ' to ' + max + ' for ' + field + '.');
			draft[type] = {...draft[type], [field]: value};
		}
	}
	dialog.inputs[0].addEventListener('change', () => { draft = {preset: dialog.inputs[0].value}; paint(); });
	dialog.inputs[1].addEventListener('change', () => {
		try { remember(); type = dialog.inputs[1].value; paint(); }
		catch (error) { dialog.inputs[1].value = type; showToast(_rapierErrorWords(error, 'Couldn’t change the spacing.'), 'error'); }
	});
	paint();
	return true;
}
function _rapierWithoutBlockSpacing(source) {
	const layout = globalThis.RapierMarkdownLayout;
	if (!layout.hasBlockSpacing(source)) return source;
	const opening = _rapierSplitOpeningFrontmatter(source), body = opening.body;
	const plan = layout.editLayout(body, md, {start: 0, end: body.length}, {before: null, after: null, line: null}, _rapierMarkdownEnvironment());
	if (plan.reason) return source;
	let next = body;
	for (const edit of plan.edits.slice().sort((a, b) => b.start - a.start)) next = next.slice(0, edit.start) + edit.text + next.slice(edit.end);
	return source.slice(0, opening.bodyOffset) + next;
}

async function _rapierBlockSpacingOpen(wrapper) {
	const spec = globalThis.RapierMarkdownSpec, layout = globalThis.RapierMarkdownLayout, block = _rapierBoundBlock(wrapper);
	if (!block || _rapierUserMutationBlocked() || rapier.document.docKind !== 'markdown') return false;
	const raw = String(block.raw || ''), id = block.id;
	const targets = layout.layoutTargets(raw, md, _rapierMarkdownEnvironment()).filter(target => !target.reason);
	if (targets.length !== 1 || _rapierListItemTree(raw).list) {
		showToast(_rapierRawIsBlank(raw) ? 'Empty lines use the document’s spacing.' : 'This block uses the document’s spacing.', 'info');
		return false;
	}
	if (typeof _openFieldDialog !== 'function') {
		if (!await _rapierPartReady('sheets')) return false;
		wrapper = _rapierBlockWrapperById(id);
		if (!wrapper || _rapierBoundBlock(wrapper)?.raw !== raw || _rapierUserMutationBlocked() || rapier.document.docKind !== 'markdown') return false;
	}
	const authored = spec.readDocumentSettings(_rapierSourceText());
	const settings = _rapierWordPage() ? spec.wordDocumentSettings(authored) : authored;
	const kind = wrapper._rapierRhythmType || (block.type === 'heading' ? 'h' + (wrapper.dataset.headingLevel || 1) : 'paragraph');
	const documentRow = spec.documentSpacing(settings, kind), own = _rapierBlockSpacing(block);
	const shown = field => own[field] == null ? '' : typeof own[field] === 'number' ? String(Number(own[field].toFixed(2))) : own[field];
	const hint = field => String(Number(documentRow[field].toFixed(2)));
	const fields = targets[0].imageOnly ? ['before', 'after'] : ['before', 'after', 'line'];
	const spaces = {before: 'Space before (pt)', after: 'Space after (pt)', line: 'Line spacing'};
	const dialog = _openFieldDialog({title: 'Block spacing',
		fields: fields.map(field => ({label: spaces[field], value: shown(field), placeholder: hint(field)})),
		okLabel: 'Apply', prepare() {
			const patch = {};
			for (const [index, field] of fields.entries()) {
				const text = dialog.inputs[index].value.trim(), value = Number(text), min = field === 'line' ? .5 : 0, max = field === 'line' ? 4 : 720;
				if (!text) { patch[field] = null; continue; }
				const height = field === 'line' && /pt\+?$/i.test(text) ? layout.parseLayout('<!--md-layout:v1 line=' + text.toLowerCase() + '-->')?.line : null;
				if (height) { patch.line = height; continue; }
				if (!Number.isFinite(value) || value < min || value > max) throw new Error(field === 'line' ? 'Use 0.5 to 4, or a height such as 14pt, for line spacing.' :
					'Use ' + min + ' to ' + max + ' for space ' + field + '.');
				patch[field] = Math.round(value * 100) / 100;
			}
			return patch;
		}, onOk(_, patch) {
			const now = _rapierBlockWrapperById(id);
			if (!now || _rapierBoundBlock(now)?.raw !== raw) { showToast('Block changed. Try again.', 'error'); return; }
			_rapierEditBlockLayout(now, patch);
		}});
	for (const input of dialog.inputs) input.inputMode = 'decimal';
	return true;
}

function _rapierEditBlockLayout(wrapper, patch) {
	const layout = globalThis.RapierMarkdownLayout, block = _rapierBoundBlock(wrapper);
	if (!block || _rapierUserMutationBlocked()) return false;
	const raw = String(block.raw || '');
	const plan = layout.editLayout(raw, md, {start: 0, end: raw.length}, patch, _rapierMarkdownEnvironment());
	if (plan.reason) { showToast('Can’t change this block’s spacing.', 'info'); return false; }
	let value = raw;
	for (const edit of plan.edits.slice().sort((a, b) => b.start - a.start)) value = value.slice(0, edit.start) + edit.text + value.slice(edit.end);
	if (value === raw) return true;
	const state = {selection: window.getSelection(), range: null, wrappers: [wrapper], blocksBefore: [_rapierHistoryBlock(block)]};
	return _rapierApplyRawRange(state, [value], {keepEditing: true});
}

const _rapierWordTemplateProjection = (() => {
	let cachedRaw = '', cachedModel = null;
	const W_NS = ['http://schemas.openxmlformats.org/wordprocessingml/2006/main', 'http://purl.oclc.org/ooxml/wordprocessingml/main'];
	const A_NS = ['http://schemas.openxmlformats.org/drawingml/2006/main', 'http://purl.oclc.org/ooxml/drawingml/main'];
	const aChild = (el, name) => {
		if (!el) return null;
		for (const c of el.children) if (c.nodeType === 1 && A_NS.includes(c.namespaceURI) && (!name || c.localName === name)) return c;
		return null;
	};
	const headingLevelOf = (id, name, pPr) => {
		const ol = wVal(wChild(pPr, 'outlineLvl'));
		if (ol != null && /^[0-5]$/.test(ol)) return Number(ol) + 1;
		for (const tok of [id, name]) {
			const m = /^(?:Heading|Heading_20_|Titre|Überschrift|Ueberschrift|berschrift|T[íi]tulo|Titolo|Kop|Rubrik)[ _-]*([1-6])$/i.exec(String(tok || '').trim());
			if (m) return Number(m[1]);
		}
		return null;
	};
	const cssFontStack = family => {
		const clean = String(family || '').replace(/["\\\r\n]/g, '').trim();
		if (!clean) return '';
		const quoted = /^[a-z0-9-]+$/i.test(clean) ? clean : "'" + clean.replace(/'/g, '') + "'";
		const low = clean.toLowerCase();
		const fallback = /^(?:cambria|times new roman|times|georgia|garamond|palatino.*|book antiqua|constantia|liberation serif|noto serif|dejavu serif|caladea)$/.test(low)
			? "Georgia, 'Times New Roman', serif"
			: /^(?:consolas|courier.*|lucida console|monaco|menlo|liberation mono|dejavu sans mono|cascadia.*)$/.test(low)
				? 'ui-monospace, monospace'
				: 'Calibri, sans-serif';
		return low === 'calibri' ? 'Calibri, sans-serif' : quoted + ', ' + fallback;
	};
	const unitSizeCss = pt => pt > 0 ? 'calc(' + Number((pt / 12).toFixed(6)) + ' * var(--md-unit))' : '';
	const isW = (el, name) => Boolean(el && el.nodeType === 1 && W_NS.includes(el.namespaceURI) && (!name || el.localName === name));
	const wChild = (el, name) => {
		if (!el) return null;
		for (const c of el.children) if (isW(c, name)) return c;
		return null;
	};
	const wChildren = (el, name) => el ? Array.from(el.children).filter(c => isW(c, name)) : [];
	const wAttr = (el, name) => {
		if (!el) return null;
		for (const ns of W_NS) if (el.hasAttributeNS(ns, name)) return el.getAttributeNS(ns, name);
		return null;
	};
	const wVal = el => wAttr(el, 'val');
	const parseXml = xml => new DOMParser().parseFromString(xml, 'application/xml').documentElement;
	const toRoman = n => {
		if (!(n > 0 && n < 4000)) return String(n);
		const pairs = [[1000,'m'],[900,'cm'],[500,'d'],[400,'cd'],[100,'c'],[90,'xc'],[50,'l'],[40,'xl'],[10,'x'],[9,'ix'],[5,'v'],[4,'iv'],[1,'i']];
		let out = '', rem = n;
		for (const [v, s] of pairs) while (rem >= v) { out += s; rem -= v; }
		return out;
	};
	const toLetters = n => {
		if (!(n > 0)) return String(n);
		const idx = (n - 1) % 26, rep = Math.floor((n - 1) / 26) + 1;
		return String.fromCharCode(97 + idx).repeat(rep);
	};
	const toOrdinal = n => {
		const mod100 = n % 100, mod10 = n % 10;
		const suf = mod100 >= 11 && mod100 <= 13 ? 'th' : mod10 === 1 ? 'st' : mod10 === 2 ? 'nd' : mod10 === 3 ? 'rd' : 'th';
		return n + suf;
	};
	const formatNumber = (n, fmt) => {
		if (fmt === 'lowerLetter') return toLetters(n);
		if (fmt === 'upperLetter') return toLetters(n).toUpperCase();
		if (fmt === 'lowerRoman') return toRoman(n);
		if (fmt === 'upperRoman') return toRoman(n).toUpperCase();
		if (fmt === 'decimalZero') return n < 10 && n >= 0 ? '0' + n : String(n);
		if (fmt === 'ordinal') return toOrdinal(n);
		return String(n);
	};
	const normalizeBullet = text => {
		if (!text) return '•';
		let out = '';
		for (const ch of text) {
			const cp = ch.codePointAt(0);
			if (cp === 0xf0b7) out += '•';
			else if (cp === 0xf0a7) out += '▪';
			else if (cp === 0xf0a8 || cp === 0xf06f) out += '◦';
			else if (cp === 0xf0d8) out += '➢';
			else if (cp === 0xf0fc) out += '✓';
			else if (cp >= 0xf000 && cp <= 0xf0ff) out += '•';
			else out += ch;
		}
		return out;
	};
	function sidecarRaw() {
		const blocks = globalThis.rapier?.document?.blocks;
		if (Array.isArray(blocks)) {
			for (let i = blocks.length - 1; i >= 0; i--) {
				const raw = String(blocks[i]?.raw || '');
				if (raw.startsWith('<!-- rapier-word:v')) return raw;
			}
		}
		const source = typeof _rapierSourceText === 'function' ? String(_rapierSourceText() || '') : '';
		const at = source.lastIndexOf('<!-- rapier-word:v');
		return at >= 0 ? source.slice(at) : '';
	}
	function modelOf(raw) {
		if (!raw) return null;
		if (raw === cachedRaw) return cachedModel;
		cachedRaw = raw;
		const firstNl = raw.indexOf('\n'), endAt = raw.lastIndexOf('\n-->');
		if (firstNl < 0 || endAt <= firstNl) { cachedModel = null; return null; }
		let style = null;
		try { style = JSON.parse(RapierWordRecord.recordText(raw.slice(firstNl + 1, endAt)))?.style || null; }
		catch (_) { cachedModel = null; return null; }
		if (!style || typeof style.styles !== 'string') { cachedModel = null; return null; }
		const stylesRoot = parseXml(style.styles);
		const styleMap = new Map();
		let defaultPStyle = null;
		for (const node of wChildren(stylesRoot, 'style')) {
			const id = wAttr(node, 'styleId'), type = wAttr(node, 'type');
			if (!id) continue;
			if (type === 'paragraph' && ['1', 'true', 'on'].includes(wAttr(node, 'default'))) defaultPStyle = id;
			const pPr = wChild(node, 'pPr'), numPr = wChild(pPr, 'numPr');
			styleMap.set(id, {
				id,
				type,
				name: wVal(wChild(node, 'name')) || '',
				basedOn: wVal(wChild(node, 'basedOn')),
				numId: wVal(wChild(numPr, 'numId')),
				ilvl: wVal(wChild(numPr, 'ilvl')),
				pPr,
				rPr: wChild(node, 'rPr'),
			});
		}
		const resolveStyleNum = (id, seen = new Set()) => {
			if (!id || seen.has(id) || !styleMap.has(id)) return {numId: null, ilvl: null};
			seen.add(id);
			const st = styleMap.get(id), base = resolveStyleNum(st.basedOn, seen);
			return {numId: st.numId ?? base.numId, ilvl: st.ilvl ?? base.ilvl};
		};
		const abstracts = new Map(), nums = new Map();
		if (typeof style.numbering === 'string' && style.numbering) {
			const numRoot = parseXml(style.numbering);
			for (const ab of wChildren(numRoot, 'abstractNum')) {
				const abId = wAttr(ab, 'abstractNumId');
				if (abId == null) continue;
				const levels = new Map();
				for (const lvl of wChildren(ab, 'lvl')) {
					const ilvl = Number(wAttr(lvl, 'ilvl') ?? 0);
					levels.set(ilvl, {
						ilvl,
						start: Number(wVal(wChild(lvl, 'start')) ?? 1),
						numFmt: wVal(wChild(lvl, 'numFmt')) || 'decimal',
						lvlText: wVal(wChild(lvl, 'lvlText')) ?? '',
						lvlRestart: wChild(lvl, 'lvlRestart') ? Number(wVal(wChild(lvl, 'lvlRestart'))) : null,
						pStyle: wVal(wChild(lvl, 'pStyle')),
					});
				}
				abstracts.set(String(abId), {levels, link: wVal(wChild(ab, 'numStyleLink'))});
			}
			for (const num of wChildren(numRoot, 'num')) {
				const numId = wAttr(num, 'numId'), abId = wVal(wChild(num, 'abstractNumId'));
				if (numId == null || abId == null) continue;
				const overrides = new Map();
				for (const ov of wChildren(num, 'lvlOverride')) {
					const ilvl = Number(wAttr(ov, 'ilvl') ?? 0);
					const startNode = wChild(ov, 'startOverride'), ovLvl = wChild(ov, 'lvl');
					overrides.set(ilvl, {
						hasStart: Boolean(startNode),
						start: startNode ? Number(wVal(startNode) ?? 1) : null,
						lvl: ovLvl ? {
							ilvl,
							start: Number(wVal(wChild(ovLvl, 'start')) ?? 1),
							numFmt: wVal(wChild(ovLvl, 'numFmt')) || 'decimal',
							lvlText: wVal(wChild(ovLvl, 'lvlText')) ?? '',
							lvlRestart: wChild(ovLvl, 'lvlRestart') ? Number(wVal(wChild(ovLvl, 'lvlRestart'))) : null,
						} : null,
					});
				}
				nums.set(String(numId), {abstractId: String(abId), overrides});
			}
		}
		const resolveLevels = (abId, seen = new Set()) => {
			const ab = abstracts.get(String(abId));
			if (!ab) return null;
			if (!ab.link || seen.has(abId)) return ab.levels;
			seen.add(abId);
			const linkedNumId = resolveStyleNum(ab.link).numId;
			const linkedNum = linkedNumId ? nums.get(String(linkedNumId)) : null;
			return linkedNum ? resolveLevels(linkedNum.abstractId, seen) : ab.levels;
		};
		const counts = new Map(), currentAt = new Map(), restarted = new Set(), listEntries = [];
		for (const p of Array.isArray(style.paragraphs) ? style.paragraphs : []) {
			let pStyle = defaultPStyle, directNumId = null, directIlvl = null;
			if (p?.pr) {
				const prNode = parseXml('<w:root xmlns:w="' + W_NS[0] + '">' + p.pr + '</w:root>').firstElementChild;
				pStyle = wVal(wChild(prNode, 'pStyle')) || defaultPStyle;
				const numPr = wChild(prNode, 'numPr');
				directNumId = wVal(wChild(numPr, 'numId'));
				directIlvl = wVal(wChild(numPr, 'ilvl'));
			}
			const inheritedNum = resolveStyleNum(pStyle);
			const numId = directNumId ?? inheritedNum.numId;
			if (!numId || numId === '0' || !nums.has(String(numId))) continue;
			const inst = nums.get(String(numId)), levels = resolveLevels(inst.abstractId);
			if (!levels) continue;
			let ilvl = directIlvl != null ? Number(directIlvl) : inheritedNum.ilvl != null ? Number(inheritedNum.ilvl) : null;
			if (ilvl == null) {
				ilvl = 0;
				for (const [lv, def] of levels) if (def.pStyle && def.pStyle === pStyle) ilvl = lv;
			}
			const ov = inst.overrides.get(ilvl), def = ov?.lvl || levels.get(ilvl);
			if (!def || def.numFmt === 'none') continue;
			const start = ov?.hasStart ? ov.start : def.start;
			const key = inst.abstractId + ':' + ilvl, rKey = numId + ':' + ilvl;
			const first = Boolean(ov?.hasStart && !restarted.has(rKey));
			if (first) restarted.add(rKey);
			const ordinal = first ? start : (counts.get(key) ?? start);
			counts.set(key, ordinal + 1);
			currentAt.set(key, ordinal);
			for (const [deeper, cand] of levels) if (deeper > ilvl) {
				const restart = cand.lvlRestart;
				if (restart !== 0 && (restart === null || ilvl < restart)) {
					counts.delete(inst.abstractId + ':' + deeper);
					currentAt.delete(inst.abstractId + ':' + deeper);
					for (const [nId, nRow] of nums) if (nRow.abstractId === inst.abstractId) restarted.delete(nId + ':' + deeper);
				}
			}
			let marker = '';
			if (def.numFmt === 'bullet') marker = normalizeBullet(def.lvlText);
			else {
				const tpl = def.lvlText || ('%' + (ilvl + 1) + '.');
				marker = tpl.replace(/%([1-9])/g, (_, digit) => {
					const lv = Number(digit) - 1;
					const lvDef = inst.overrides.get(lv)?.lvl || levels.get(lv) || def;
					const valNum = lv === ilvl ? ordinal : (currentAt.get(inst.abstractId + ':' + lv) ?? lvDef.start ?? 1);
					return formatNumber(valNum, lvDef.numFmt || 'decimal');
				});
			}
			listEntries.push({text: String(p.text || '').trim(), marker, numFmt: def.numFmt, lvlText: def.lvlText, ilvl, ordinal});
		}
		const themeFonts = new Map();
		if (typeof style.theme === 'string' && style.theme) {
			const themeRoot = parseXml(style.theme);
			const scheme = aChild(aChild(themeRoot, 'themeElements'), 'fontScheme');
			for (const level of ['major', 'minor']) {
				const latin = aChild(aChild(scheme, level + 'Font'), 'latin')?.getAttribute('typeface');
				if (latin) { themeFonts.set(level + 'Ascii', latin); themeFonts.set(level + 'HAnsi', latin); }
			}
		}
		const extractFont = rPr => {
			if (!rPr) return {};
			const out = {};
			const rf = wChild(rPr, 'rFonts');
			if (rf) {
				const themeKey = wAttr(rf, 'asciiTheme') || wAttr(rf, 'hAnsiTheme');
				const face = (themeKey && themeFonts.get(themeKey)) || wAttr(rf, 'ascii') || wAttr(rf, 'hAnsi') || null;
				if (face) out.family = face;
			}
			const sz = wVal(wChild(rPr, 'sz')) ?? wVal(wChild(rPr, 'szCs'));
			if (sz != null && /^\d+$/.test(sz) && Number(sz) > 0) out.sizePt = Number(sz) / 2;
			return out;
		};
		const docDefaults = wChild(stylesRoot, 'docDefaults');
		const defaultFont = extractFont(wChild(wChild(docDefaults, 'rPrDefault'), 'rPr'));
		const resolveStyleFont = (id, seen = new Set()) => {
			if (!id || seen.has(id) || !styleMap.has(id)) return {...defaultFont};
			seen.add(id);
			const st = styleMap.get(id);
			return {...resolveStyleFont(st.basedOn, seen), ...extractFont(st.rPr)};
		};
		const bodyFont = resolveStyleFont(defaultPStyle);
		const headingFonts = new Map();
		for (const [id, st] of styleMap) {
			if (st.type !== 'paragraph') continue;
			const level = headingLevelOf(id, st.name, st.pPr);
			if (level && !headingFonts.has(level)) headingFonts.set(level, resolveStyleFont(id));
		}
		const tables = Array.isArray(style.tables) ? style.tables.filter(t => Array.isArray(t?.cols) && t.cols.length) : [];
		cachedModel = {style, stylesRoot, styleMap, defaultPStyle, listEntries, tables, bodyFont, headingFonts};
		return cachedModel;
	}
	function clearTables(root) {
		for (const cg of root.querySelectorAll('colgroup[data-docx-cols]')) cg.remove();
		for (const tbl of root.querySelectorAll('table[data-docx-table-widths]')) {
			tbl.removeAttribute('data-docx-table-widths');
			tbl.style.removeProperty('--docx-table-width');
		}
	}
	function clearFonts(root) {
		root.removeAttribute('data-docx-template-fonts');
		root.style.removeProperty('--docx-body-font');
		root.style.removeProperty('--docx-body-size');
		for (let lv = 1; lv <= 6; lv++) {
			root.style.removeProperty('--docx-h' + lv + '-font');
			root.style.removeProperty('--docx-h' + lv + '-size');
		}
	}
	function clear(root) {
		if (!root) return;
		for (const li of root.querySelectorAll('li[data-docx-marker]')) li.removeAttribute('data-docx-marker');
		clearTables(root);
		clearFonts(root);
	}
	function ownItemText(li) {
		let out = '';
		for (const child of li.childNodes) {
			if (child.nodeType === 1 && (child.tagName === 'UL' || child.tagName === 'OL')) continue;
			out += child.textContent || '';
		}
		return out.replace(/\s+/g, ' ').trim();
	}
	function apply(root, enabled) {
		if (!root) return;
		const model = enabled ? modelOf(sidecarRaw()) : null;
		if (!model) { clear(root); return; }
		const authored = globalThis.RapierMarkdownSpec?.readDocumentSettings?.(String(globalThis.rapier?.document?.frontmatter || '')) || null;
		const customNamedFont = authored?.mainfont && !['serif', 'sans', 'mono', 'hand'].includes(authored.mainfont.stack);
		let hasTemplateFont = false;
		if (!customNamedFont && model.bodyFont?.family) {
			root.style.setProperty('--docx-body-font', cssFontStack(model.bodyFont.family));
			hasTemplateFont = true;
		} else root.style.removeProperty('--docx-body-font');
		if (!authored?.fontsize && model.bodyFont?.sizePt) {
			root.style.setProperty('--docx-body-size', unitSizeCss(model.bodyFont.sizePt));
			hasTemplateFont = true;
		} else root.style.removeProperty('--docx-body-size');
		for (let lv = 1; lv <= 6; lv++) {
			const hf = model.headingFonts.get(lv);
			if (!customNamedFont && hf?.family) {
				root.style.setProperty('--docx-h' + lv + '-font', cssFontStack(hf.family));
				hasTemplateFont = true;
			} else root.style.removeProperty('--docx-h' + lv + '-font');
			if (!authored?.fontsize && hf?.sizePt) {
				root.style.setProperty('--docx-h' + lv + '-size', unitSizeCss(hf.sizePt));
				hasTemplateFont = true;
			} else root.style.removeProperty('--docx-h' + lv + '-size');
		}
		if (hasTemplateFont) root.setAttribute('data-docx-template-fonts', '');
		else root.removeAttribute('data-docx-template-fonts');
		const items = Array.from(root.querySelectorAll('.md-render :is(ol, ul) > li:not(.task-list-item)'));
		const entries = model.listEntries;
		let cursor = 0;
		for (const li of items) {
			const listEl = li.parentElement;
			const isOl = listEl?.tagName === 'OL';
			const words = ownItemText(li);
			let matched = null;
			for (let j = cursor; j < entries.length; j++) {
				const cand = entries[j];
				if ((cand.numFmt === 'bullet') === !isOl && (cand.text === words || words && cand.text.includes(words) || cand.text && words.includes(cand.text))) {
					matched = cand; cursor = j + 1; break;
				}
			}
			if (!matched && cursor < entries.length && (entries[cursor].numFmt === 'bullet') === !isOl) matched = entries[cursor++];
			if (matched) {
				li.setAttribute('data-docx-marker', matched.marker);
			} else if (isOl) {
				const siblings = Array.from(listEl.children).filter(el => el.tagName === 'LI');
				const start = Number(listEl.getAttribute('start') || 1);
				const ord = (Number.isFinite(start) ? start : 1) + Math.max(0, siblings.indexOf(li));
				const delim = listEl.getAttribute('data-rapier-list-delimiter') === ')' ? ')' : '.';
				li.setAttribute('data-docx-marker', ord + delim);
			} else {
				li.removeAttribute('data-docx-marker');
			}
		}
		const domTables = Array.from(root.querySelectorAll('.md-render table'));
		if (!model.tables.length || !domTables.length) { clearTables(root); return; }
		const countCols = tbl => {
			const firstRow = tbl.querySelector('tr');
			if (!firstRow) return 0;
			let n = 0;
			for (const cell of firstRow.children) if (cell.tagName === 'TH' || cell.tagName === 'TD') n += Number(cell.getAttribute('colspan') || 1);
			return n;
		};
		let tCursor = 0;
		for (const tbl of domTables) {
			const nCols = countCols(tbl);
			let spec = null;
			for (let j = tCursor; j < model.tables.length; j++) {
				if (model.tables[j].cols.length === nCols) { spec = model.tables[j]; tCursor = j + 1; break; }
			}
			if (!spec) {
				tbl.querySelector(':scope > colgroup[data-docx-cols]')?.remove();
				tbl.removeAttribute('data-docx-table-widths');
				tbl.style.removeProperty('--docx-table-width');
				continue;
			}
			const doc = tbl.ownerDocument;
			let cg = tbl.querySelector(':scope > colgroup[data-docx-cols]');
			const wanted = spec.cols.map(w => Number((w / 15).toFixed(3)) + 'px');
			const current = cg ? Array.from(cg.children).map(c => c.style.width) : [];
			if (!cg || current.length !== wanted.length || current.some((w, i) => w !== wanted[i])) {
				cg?.remove();
				cg = doc.createElement('colgroup');
				cg.setAttribute('data-docx-cols', '');
				for (const w of wanted) {
					const col = doc.createElement('col');
					col.style.width = w;
					cg.appendChild(col);
				}
				tbl.insertBefore(cg, tbl.firstChild);
			}
			const totalPx = Number((spec.cols.reduce((a, b) => a + b, 0) / 15).toFixed(3)) + 'px';
			if (tbl.style.getPropertyValue('--docx-table-width') !== totalPx) tbl.style.setProperty('--docx-table-width', totalPx);
			if (!tbl.hasAttribute('data-docx-table-widths')) tbl.setAttribute('data-docx-table-widths', '');
		}
	}
	return {apply, clear, modelOf, sidecarRaw};
})();

const _rapierWordView = (() => {
	let frame = 0, observer = null, active = false;
	const host = () => document.getElementById('editor-blocks');
	function paint() {
		frame = 0;
		const root = host(); if (!root) return;
		const enabled = _rapierWordPage();
		observer?.disconnect();
		const blocks = _blockWrapperChildren(root);
		for (const block of blocks) if (block.hasAttribute('data-docx-page')) { block.style.removeProperty('--docx-page-gap'); block.removeAttribute('data-docx-page'); }
		if (!enabled) {
			for (const key of ['--docx-sheet', '--docx-margin-top', '--docx-margin-right', '--docx-margin-bottom', '--docx-margin-left', '--docx-scale', '--docx-page', '--rapier-page-zoom']) root.style.removeProperty(key);
			root.removeAttribute('data-template-page');
			_rapierWordTemplateProjection.clear(root);
			_rapierTemplateArea.close();
			active = false; return;
		}
		active = true;
		const settings = globalThis.RapierMarkdownSpec.readDocumentSettings(String(rapier.document.frontmatter || ''));
		const width = (settings.papersize?.width || 12240) / 15, height = (settings.papersize?.height || 15840) / 15;
		const margins = _rapierTemplateArea.margins(settings);
		const zoom = (Number(getComputedStyle(root).getPropertyValue('--rapier-step')) || 1) * (Number(root.style.getPropertyValue('--rapier-page-zoom')) || 1);
		const scale = Math.min(1, Math.max(1, (root.parentElement.clientWidth || document.documentElement.clientWidth) - 16) / width) * zoom;
		root.style.setProperty('--docx-sheet', width + 'px');
		for (const side of ['top', 'right', 'bottom', 'left']) root.style.setProperty('--docx-margin-' + side, margins[side] / 15 + 'px');
		root.style.setProperty('--docx-scale', String(scale));
		root.style.setProperty('--docx-page', height + 'px');
		root.toggleAttribute('data-template-page', _rapierTemplatePage());
		_rapierWordTemplateProjection.apply(root, true);
		const pageHeight = Math.max(1, (height - (margins.top + margins.bottom) / 15) * scale);
		const shown = blocks.filter(block => !block.hidden && !block.classList.contains('block-wrapper--metadata'));
		const heights = shown.map(block => block.getBoundingClientRect().height);
		let used = 0, page = 1;
		shown.forEach((block, index) => {
			const height = heights[index], asleep = !!block._rapierUnrendered;
			const explicit = asleep ? _rapierIsPageBreakBlock(String(_rapierBoundBlock(block)?.raw || '')) : !!block.querySelector('[data-md-break="page"]');
			if (used && (explicit || height <= pageHeight && used + height > pageHeight)) {
				page++;
				if (!asleep) { block.style.setProperty('--docx-page-gap', Math.max(0, pageHeight - used) / scale + (margins.top + margins.bottom) / 15 + 'px'); block.dataset.docxPage = String(page); }
				used = 0;
			}
			used += height;
			if (used > pageHeight) { page += Math.floor(used / pageHeight); used %= pageHeight; }
		});
		observer ||= new MutationObserver(sync);
		observer.observe(root, {childList: true, subtree: true, characterData: true});
		_rapierTemplateArea.paint();
	}
	function sync() {
		if (!active && !_rapierWordPage()) return;
		if (!frame) frame = requestAnimationFrame(paint);
	}
	addEventListener('resize', sync);
	document.fonts?.addEventListener('loadingdone', sync);
	return {sync};
})();

const _rapierTemplateArea = (() => {
	const sides = ['top', 'right', 'bottom', 'left'], grips = [];
	const selector = 'img[data-rapier-image-layout*="wrap%3Dbehind"][data-rapier-image-layout*="lock%3Don"]';
	let selected = null, drag = null, tap = null, ticket = 0, click = null;
	const border = () => _rapierTemplatePage() && _rapierWordPage() && rapier.view.mode !== 'source'
		? document.querySelector('#editor-blocks[data-template-page] ' + selector) : null;
	const allowed = () => !_rapierUserMutationBlocked(false) && !rapier.composition.block && !rapier.composition.source;
	const readMargins = settings => Object.fromEntries(sides.map(side => [side, settings.geometry?.[side] ?? 1440]));
	const current = state => selected === state && !rapier.access.readOnly && !rapier.compare.active &&
		!rapier.composition.block && !rapier.composition.source && _rapierMutationStampIsCurrent(state.held.stamp);
	function close() {
		ticket++; tap = null;
		const old = drag; drag = null;
		const preview = selected?.preview; selected = null;
		for (const grip of grips) grip.hidden = true;
		if (old?.pointer != null) try { old.grip.releasePointerCapture(old.pointer); } catch (_) {}
		if (preview) _rapierWordView.sync();
	}
	function margins(settings) {
		return selected?.preview && current(selected) ? selected.preview : readMargins(settings);
	}
	function paint() {
		if (!selected) return;
		const image = border(), state = selected;
		if (state.busy && current(state) && !image) return;
		if (!image || !current(state) && !(state.busy && !rapier.access.readOnly && !rapier.compare.active &&
			_rapierMutationStampSharesDocument(state.held.stamp) && _rapierSourceText() === state.next)) { close(); return; }
		const rect = image.getBoundingClientRect(), scale = rect.width / state.width;
		const value = state.preview || state.margins;
		for (const grip of grips) {
			const corner = grip.dataset.corner;
			grip.style.left = (corner.includes('w') ? rect.left + value.left / 15 * scale : rect.right - value.right / 15 * scale) + 'px';
			grip.style.top = (corner.includes('n') ? rect.top + value.top / 15 * scale : rect.bottom - value.bottom / 15 * scale) + 'px';
			grip.hidden = false;
		}
	}
	async function open() {
		close();
		const own = ticket;
		_rapierCloseImageTools();
		const held = await _rapierCaptureSettledExternalDocument();
		if (own !== ticket || !held || !border() || !allowed() || !_rapierMutationStampIsCurrent(held.stamp)) return;
		const settings = globalThis.RapierMarkdownSpec.readDocumentSettings(held.canonical);
		selected = {held, margins: readMargins(settings), width: (settings.papersize?.width || 12240) / 15,
			height: (settings.papersize?.height || 15840) / 15, preview: null, busy: false};
		if (!grips.length) for (const [corner, label] of [['nw', 'top left'], ['ne', 'top right'], ['sw', 'bottom left'], ['se', 'bottom right']]) {
			const grip = document.createElement('button');
			grip.type = 'button'; grip.className = 'rapier-image-grip'; grip.dataset.corner = corner;
			grip.dataset.rapierTextArea = ''; grip.setAttribute('aria-label', 'Resize text area from ' + label);
			grip.addEventListener('click', event => { event.preventDefault(); event.stopPropagation(); });
			grips.push(grip);
		}
		for (const grip of grips) if (!grip.isConnected) document.body.append(grip);
		paint();
	}
	function onBorder(event) {
		const image = border(), root = document.getElementById('editor-blocks');
		if (!image || !root?.contains(event.target) || event.target.closest('button,input,textarea,select,a,.block-edit')) return false;
		const rect = image.getBoundingClientRect(), settings = globalThis.RapierMarkdownSpec.readDocumentSettings(String(rapier.document.frontmatter || ''));
		const value = margins(settings), scale = rect.width / ((settings.papersize?.width || 12240) / 15);
		const x = event.clientX, y = event.clientY;
		return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom &&
			(x < rect.left + Math.max(8, value.left / 15 * scale) || x > rect.right - Math.max(8, value.right / 15 * scale) ||
			 y < rect.top + Math.max(8, value.top / 15 * scale) || y > rect.bottom - Math.max(8, value.bottom / 15 * scale));
	}
	function begin(grip, event) {
		if (!selected || selected.busy || !allowed() || !current(selected)) { close(); return false; }
		_rapierCancelViewRestore();
		drag = {grip, corner: grip.dataset.corner, pointer: event?.pointerId ?? null,
			x: event?.clientX || 0, y: event?.clientY || 0, initial: {...selected.margins},
			scale: border().getBoundingClientRect().width / selected.width};
		selected.preview = {...selected.margins};
		if (event) try { grip.setPointerCapture(event.pointerId); } catch (_) { close(); return false; }
		return true;
	}
	function resize(dx, dy) {
		if (!drag || !selected || !current(selected)) { close(); return; }
		const {corner, initial} = drag, value = {...initial};
		const clamp = (value, maximum) => Math.round(Math.max(0, Math.min(8640, maximum, value)));
		if (corner.includes('w')) value.left = clamp(initial.left + dx, selected.width * 15 - initial.right - 720);
		else value.right = clamp(initial.right - dx, selected.width * 15 - initial.left - 720);
		if (corner.includes('n')) value.top = clamp(initial.top + dy, selected.height * 15 - initial.bottom - 720);
		else value.bottom = clamp(initial.bottom - dy, selected.height * 15 - initial.top - 720);
		selected.preview = value; _rapierWordView.sync();
	}
	async function finish() {
		const state = selected, old = drag; drag = null;
		if (old?.pointer != null) try { old.grip.releasePointerCapture(old.pointer); } catch (_) {}
		if (!state || !current(state)) { close(); return; }
		const value = state.preview;
		if (!value || sides.every(side => value[side] === state.margins[side])) { state.preview = null; paint(); return; }
		const before = state.held.canonical;
		try {
			state.next = globalThis.RapierMarkdownSpec.updateDocumentSettings(before, {geometry: sides.map(side => side + '=' + value[side] / 20 + 'pt').join(', ')});
			state.busy = true;
			const valid = () => current(state) && _rapierSourceText() === before;
			const committed = await _rapierCommitSourceProjection([_rapierPrefixSuffixDiff(before, state.next)],
				'document.geometry', null, null, _rapierCaptureEditorViewport(), null, valid);
			if (!committed || selected !== state || !_rapierMutationStampSharesDocument(state.held.stamp) || _rapierSourceText() !== state.next) { close(); return; }
			state.held = {canonical: state.next, stamp: _rapierMutationStamp()};
			state.margins = value; state.preview = null; state.busy = false;
			_rapierWordView.sync();
		} catch (error) { close(); showToast(_rapierErrorWords(error, 'Couldn’t change the spacing.'), 'error'); }
	}
	const stop = event => { event.preventDefault(); event.stopImmediatePropagation(); };
	window.addEventListener('pointerdown', event => {
		if (!event.isTrusted) return;
		click = null;
		if (!event.isPrimary) { close(); return; }
		if (event.button !== 0) return;
		const grip = event.target.closest?.('[data-rapier-text-area]');
		if (grips.includes(grip)) { stop(event); begin(grip, event); return; }
		if (allowed() && onBorder(event)) { stop(event); tap = {pointer: event.pointerId, x: event.clientX, y: event.clientY}; return; }
		close();
	}, {capture: true, passive: false});
	window.addEventListener('pointermove', event => {
		if (tap?.pointer === event.pointerId && Math.hypot(event.clientX - tap.x, event.clientY - tap.y) > 8) tap = null;
		if (!drag || drag.pointer !== event.pointerId) return;
		stop(event); resize((event.clientX - drag.x) * 15 / drag.scale, (event.clientY - drag.y) * 15 / drag.scale);
	}, {capture: true, passive: false});
	window.addEventListener('pointerup', event => {
		if (!event.isTrusted) return;
		if (drag?.pointer === event.pointerId) {
			stop(event); resize((event.clientX - drag.x) * 15 / drag.scale, (event.clientY - drag.y) * 15 / drag.scale);
			click = {x: event.clientX, y: event.clientY, at: performance.now()}; void finish(); return;
		}
		if (tap?.pointer !== event.pointerId) return;
		tap = null;
		if (onBorder(event)) { stop(event); click = {x: event.clientX, y: event.clientY, at: performance.now()}; void open(); }
	}, {capture: true, passive: false});
	window.addEventListener('click', event => {
		if (click && performance.now() - click.at < 600 && Math.hypot(event.clientX - click.x, event.clientY - click.y) < 12) {
			click = null; stop(event);
		}
	}, true);
	window.addEventListener('pointercancel', close, true);
	window.addEventListener('lostpointercapture', event => { if (drag?.pointer === event.pointerId) close(); }, true);
	window.addEventListener('keydown', event => {
		if (!selected || !event.isTrusted) return;
		if (event.key === 'Escape') { stop(event); close(); return; }
		if (!grips.includes(event.target) || !/^Arrow(Left|Right|Up|Down)$/.test(event.key) || event.ctrlKey || event.metaKey || event.altKey) return;
		stop(event);
		if (!drag && !begin(event.target)) return;
		if (drag?.pointer != null) return;
		drag.initial = {...selected.preview};
		const step = event.shiftKey ? 150 : 15;
		resize(event.key === 'ArrowLeft' ? -step : event.key === 'ArrowRight' ? step : 0,
			event.key === 'ArrowUp' ? -step : event.key === 'ArrowDown' ? step : 0);
	}, true);
	window.addEventListener('keyup', event => {
		if (drag && drag.pointer == null && /^Arrow/.test(event.key)) { stop(event); void finish(); }
	}, true);
	window.addEventListener('scroll', paint, true);
	window.addEventListener('resize', paint);
	window.visualViewport?.addEventListener('resize', paint);
	window.visualViewport?.addEventListener('scroll', paint);
	window.addEventListener('blur', close);
	document.addEventListener('visibilitychange', () => { if (document.hidden) close(); });
	return {margins, paint, close};
})();
function _rapierClipboardPictures(html, rtf) {
	const template = document.createElement('template'); template.innerHTML = html;
	const local = Array.from(template.content.querySelectorAll('img[src]')).filter(image => /^file:/i.test(image.getAttribute('src')));
	if (!local.length) return html;
	const names = [...new Set(local.map(image => image.getAttribute('src')))];
	const pictures = globalThis.RapierClipboardPictures.rtfPictures(rtf);
	const originals = document.createElement('template');
	originals.innerHTML = html.replace(/<!--\[if[^\]]*\]>/gi, '').replace(/<!\[endif\]-->/gi, '');
	const shapes = Array.from(originals.content.querySelectorAll('v\\:shape')).filter(shape => shape.querySelector('v\\:imagedata[src]'));
	const byShape = shapes.length === pictures.length && shapes.length > 0;
	if (!byShape && pictures.length !== names.length) { showToast('Some pictures weren’t copied. Copy them with the text.', 'info'); return html; }
	const urls = pictures.map(({bytes, type}) => {
		return 'data:' + type + ';base64,' + bytes.toBase64();
	});
	let missing = false;
	for (const image of local) {
		const ids = (image.getAttribute('v:shapes') || '').split(/\s+/);
		const index = byShape ? shapes.findIndex(shape => ids.includes(shape.id)) : names.indexOf(image.getAttribute('src'));
		if (index >= 0) image.setAttribute('src', urls[index]);
		else { missing = true; image.replaceWith(document.createTextNode(image.getAttribute('alt') || '')); }
	}
	if (missing) showToast('Some Word shapes weren’t copied.', 'info');
	return template.innerHTML;
}
function _rapierFrontmatterEntries(header) {
	const lines = header.match(/[^\r\n]*(?:\r\n|\r|\n)|.+/g) || [header], entries = [];
	let index = 1, closing = lines.length;
	for (let at = 1; at < lines.length; at++) if (/^(?:---|\.\.\.) *(?:\r\n|\r|\n)?$/.test(lines[at])) { closing = at; break; }
	for (; index < closing; index++) {
		const line = lines[index].replace(/\r\n|\r|\n$/, ''), key = /^([^\s#\-?:][^:]*?):(?:[ \t]+(.*?))?[ \t]*$/.exec(line);
		if (key) { entries.push({key: key[1], inline: key[2] ?? '', first: index, last: index}); continue; }
		const entry = entries.at(-1);
		if (entry && (/^[ \t]/.test(line) || /^-[ \t]|^-$/.test(line) || !line.trim())) entry.last = index;
		else entries.push({key: null, first: index, last: index});
	}
	for (const entry of entries) {
		while (entry.last > entry.first && !lines[entry.last].trim()) entry.last--;
		entry.raw = lines.slice(entry.first, entry.last + 1).join('');
		entry.block = entry.last > entry.first || /^[[{|>]/.test(entry.inline || '');
	}
	return {lines, closing, entries};
}

const _rapierYamlPlain = value => value !== '' && !/^[\s\-?:,[\]{}#&*!|>'"%@`]/.test(value) && !/\s$|: |\s#|[\r\n]/.test(value) &&
	!/^(?:true|false|yes|no|on|off|null|~|[-+]?(?:\d[\d_]*(?:\.\d*)?|\.\d+)(?:e[-+]?\d+)?|0x[\da-f]+|0o[0-7]+|\.inf|\.nan)$/i.test(value);
function _rapierYamlRead(inline) {
	if (/^"(?:[^"\\]|\\.)*"$/.test(inline)) { try { return JSON.parse(inline); } catch (_) { return inline; } }
	if (/^'(?:[^']|'')*'$/.test(inline)) return inline.slice(1, -1).replace(/''/g, "'");
	return inline.replace(/[ \t]+#.*$/, '');
}
const _rapierYamlWrite = value => _rapierYamlPlain(value) ? value : JSON.stringify(value);

function _rapierFrontmatterOpen() {
	const header = rapier.document.docKind === 'markdown' ? String(rapier.document.frontmatter || '') : '';
	if (!header || !_rapierTemplatePage() || _rapierUserMutationBlocked()) return false;
	if (typeof _openFieldDialog !== 'function') {
		void _rapierPartReady('sheets', 'Metadata').then(ready => { if (ready) _rapierFrontmatterOpen(); });
		return true;
	}
	const before = _rapierSourceText(), {lines, entries} = _rapierFrontmatterEntries(header);
	const shown = entries.filter(entry => entry.key);
	const value = entry => entry.block ? entry.raw.slice(entry.raw.indexOf(':') + 1).replace(entry.inline ? /^[ \t]+/ : /^[ \t]*(?:\r\n|\r|\n)/, '').replace(/\r\n|\r|\n$/, '') : _rapierYamlRead(entry.inline);
	const sizes = globalThis.RapierMarkdownSpec.PAGE_SIZES;
	const sizeName = size => ({letter: 'Letter', legal: 'Legal', tabloid: 'Tabloid', a3: 'A3', a4: 'A4', a5: 'A5'})[size] || size.replace(/^(\d+)x(\d+)px$/, '$1 \u00d7 $2');
	const field = entry => {
		if (entry.key === 'papersize' && !entry.block) {
			const now = value(entry), known = sizes.includes(now.toLowerCase());
			return {label: entry.key, type: 'select', value: known ? now.toLowerCase() : now,
				options: [...known ? [] : [{value: now, label: now}], ...sizes.map(size => ({value: size, label: sizeName(size)}))]};
		}
		return {label: entry.key, value: value(entry), type: entry.block ? 'multiline' : undefined};
	};
	const dialog = _openFieldDialog({title: 'Metadata',
		fields: shown.map(field),
		okLabel: 'Apply',
		secondaryActions: [{label: rapier.access.readOnly ? 'source' : 'edit source', onSelect() { _rapierFrontmatterSource(); }},
			...!rapier.access.readOnly && _rapierPartAvailable('presets') ? [{label: 'Save as page template', onSelect() {
				void _rapierPartReady('presets').then(ready => ready && _rapierPresetPart.savePageTemplate());
			}}] : []],
		prepare() {
			if (_rapierSourceText() !== before) throw new Error('Document changed. Open Metadata again.');
			const next = lines.slice(), eol = /\r\n/.test(header) ? '\r\n' : /\r/.test(header) ? '\r' : '\n';
			shown.forEach((entry, index) => {
				const typed = dialog.inputs[index].value;
				if (typed === value(entry) || dialog.inputs[index].tagName === 'SELECT' && typed === value(entry).toLowerCase()) return;
				const written = entry.block
					? entry.key + ':' + (entry.inline ? ' ' : eol) + typed.split(/\r?\n/).join(eol) + eol
					: entry.key + ':' + (typed === '' ? '' : ' ' + _rapierYamlWrite(typed)) + eol;
				next[entry.first] = written;
				for (let at = entry.first + 1; at <= entry.last; at++) next[at] = '';
			});
			return _rapierFrontmatterBorderMargins(before, next.join('') + before.slice(header.length));
		},
		async onOk(_, next) {
			if (next === before) return;
			if (_rapierSourceText() !== before || !await _rapierCommitSourceProjection([_rapierPrefixSuffixDiff(before, next)], 'document.metadata', null, null,
				_rapierCaptureEditorViewport(), null, () => _rapierSourceText() === before)) showToast('Document changed. Open Metadata again.', 'error');
		}});
	shown.forEach((entry, index) => { if (entry.block) dialog.inputs[index].style.height = 'calc(' + (value(entry).split('\n').length + 1) + 'lh + 20px)'; });
	if (rapier.access.readOnly) for (const input of dialog.inputs) { input.readOnly = true; if (input.tagName === 'SELECT') input.disabled = true; }
	return true;
}

function _rapierFrontmatterBorderMargins(before, next) {
	const spec = globalThis.RapierMarkdownSpec, was = spec.readDocumentSettings(before), now = spec.readDocumentSettings(next);
	if (!was.papersize || !now.papersize || !was.geometry || !now.geometry || !rapier.document.blocks.some(_rapierPageBorderBlock) ||
		was.papersize.width === now.papersize.width && was.papersize.height === now.papersize.height ||
		['top', 'right', 'bottom', 'left'].some(side => was.geometry[side] !== now.geometry[side])) return next;
	const across = now.papersize.width / was.papersize.width, down = now.papersize.height / was.papersize.height;
	const side = (name, ratio) => name + '=' + Math.min(1440 * 6, Math.round(was.geometry[name] * ratio)) / 20 + 'pt';
	return spec.updateDocumentSettings(next, {geometry: [side('top', down), side('right', across), side('bottom', down), side('left', across)].join(', ')});
}
_rapierDocumentPart = Object.freeze({spacing: _rapierDocumentSpacingOpen, blockSpacing: _rapierBlockSpacingOpen, sync: _rapierWordView.sync, clipboard: _rapierClipboardPictures, metadata: _rapierFrontmatterOpen});
