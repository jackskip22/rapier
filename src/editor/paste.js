// SPDX-License-Identifier: AGPL-3.0-only

function _rapierPasteTextColor(style) {
	const source = String(style || '');
	const match = /(?:^|;)\s*color\s*:\s*([^;]+)/i.exec(source);
	if (!match) return '';
	const colorToken = /#[0-9a-f]{3,8}\b|rgba?\([^)]*\)/i.exec(match[1]);
	const rgb = _rapierParsePasteCssColor(colorToken ? colorToken[0] : match[1]);
	if (!rgb || rgb.a < 0.5) return '';
	const lightness = (Math.max(rgb.r, rgb.g, rgb.b) + Math.min(rgb.r, rgb.g, rgb.b)) / 510;
	if (lightness < 0.08 || lightness > 0.94) return '';
	const channel = value => Math.max(0, Math.min(255, Math.round(value))).toString(16).padStart(2, '0');
	return '#' + channel(rgb.r) + channel(rgb.g) + channel(rgb.b);
}
function _normalizeStyleFormatting(htmlString) {
	const asNode = htmlString && typeof htmlString === 'object';
	const tmp = asNode ? htmlString : document.createElement('template').content.ownerDocument.createElement('div');
	if (!asNode) tmp.innerHTML = htmlString;

	const googleDocs = !!tmp.querySelector('b[id^="docs-internal"]');
	tmp.querySelectorAll('b[id^="docs-internal"]').forEach(_rapierRenderModule('render-markdown')._rapierUnwrapElement);

	tmp.querySelectorAll('[style]').forEach(el => {
		const style = el.getAttribute('style') || '';
		const isBold      = /font-weight\s*:\s*(bold|[6-9]\d\d|1000)\b/i.test(style);
		const isItalic    = /font-style\s*:\s*italic/i.test(style);
		const color = _rapierPasteTextColor(style);
		const docsLink = googleDocs && color === '#1155cc' && !!el.closest('a[href]');
		const isUnderline = !docsLink && /text-decoration(-line)?\s*:\s*[^;]*\bunderline\b/i.test(style);
		const isStrike    = /text-decoration(-line)?\s*:\s*[^;]*\bline-through\b/i.test(style);
		const highlight   = globalThis.RapierMarkdownSpec.highlightOfStyle(style, el.tagName);
		const textColor   = docsLink ? '' : color;
		if (!isBold && !isItalic && !isUnderline && !isStrike && !highlight && !textColor) return;

		const heading = googleDocs && el.closest('h1,h2,h3,h4,h5,h6');
		const needsBold      = isBold      && !el.closest('strong,b') && !(heading && el.textContent === heading.textContent);
		const needsItalic    = isItalic    && !el.closest('em,i');
		const needsUnderline = isUnderline && !el.closest('u');
		const needsStrike    = isStrike    && !el.closest('s,del,strike');
		const needsHighlight = !!highlight && el.tagName !== 'MARK' && !el.closest('mark') && !el.querySelector('mark');
		const needsColor     = !!textColor && !el.closest('[data-md-color]') && !el.querySelector('[data-md-color]');
		if (el.tagName === 'MARK' && highlight && !el.hasAttribute('data-rapier-highlight')) {
			el.setAttribute('data-rapier-highlight', highlight);
		}
		if (!needsBold && !needsItalic && !needsUnderline && !needsStrike && !needsHighlight && !needsColor) return;

		let node = tmp.ownerDocument.createDocumentFragment();
		while (el.firstChild) node.appendChild(el.firstChild);

		const order = [];
		if (needsStrike)    order.push('s');
		if (needsUnderline) order.push('u');
		if (needsItalic)    order.push('em');
		if (needsBold)      order.push('strong');
		if (needsHighlight) order.push('mark');
		if (needsColor)     order.push('color');

		for (const tag of order) {
			const wrapper = tmp.ownerDocument.createElement(tag === 'color' ? 'span' : tag);
			if (tag === 'mark') wrapper.setAttribute('data-rapier-highlight', highlight);
			if (tag === 'color') wrapper.setAttribute('data-md-color', textColor);
			wrapper.appendChild(node);
			node = wrapper;
		}
		el.appendChild(node);
	});
	tmp.querySelectorAll('font[color]:not([style])').forEach(el => {
		const hex = _rapierPasteTextColor('color:' + (el.getAttribute('color') || ''));
		if (!hex || el.closest('[data-md-color]') || el.querySelector('[data-md-color]')) return;
		const wrapper = tmp.ownerDocument.createElement('span');
		wrapper.setAttribute('data-md-color', hex);
		while (el.firstChild) wrapper.appendChild(el.firstChild);
		el.appendChild(wrapper);
	});

	return asNode ? tmp : tmp.innerHTML;
}
function _isHtmlInlineSafe(htmlString) {
	const asNode = htmlString && typeof htmlString === 'object';
	const tmp = asNode ? htmlString : document.createElement('template').content.ownerDocument.createElement('div');
	if (!asNode) tmp.innerHTML = htmlString;
	if (tmp.querySelector(
		'h1,h2,h3,h4,h5,h6,ul,ol,li,pre,blockquote,table,thead,tbody,tr,td,th,hr,details,summary')) return false;
	if (tmp.querySelectorAll('br').length > 24) return false;
	if (tmp.querySelectorAll('p,div').length > 1) return false;
	return true;
}
function _hasRealInlineFormatting(htmlString) {
	const asNode = htmlString && typeof htmlString === 'object';
	const tmp = asNode ? htmlString : document.createElement('template').content.ownerDocument.createElement('div');
	if (!asNode) tmp.innerHTML = htmlString;
	return !!tmp.querySelector(
		'strong,b,em,i,u,s,del,ins,mark,sup,sub,a[href],code,img,span[data-md-color],span[data-md-font],span[data-md-size]');
}
function _rapierPasteWordLists(root) {
	const {wordListMarker, wordListTree} = globalThis.RapierMarkdownSpec;
	const blank = node => node.nodeType === Node.COMMENT_NODE || node.nodeType === Node.TEXT_NODE && !/\S/.test(node.data) ||
		node.nodeType === Node.ELEMENT_NODE && /^(SPAN|A)$/.test(node.tagName) && !node.textContent.trim() && !node.querySelector('img,br,input');
	for (const list of Array.from(root.querySelectorAll('ul,ol')).reverse()) {
		const items = Array.from(list.children);
		if (items.length && items.every(item => item.tagName === 'P' && item.hasAttribute('data-rapier-word-level'))) { list.replaceWith(...list.childNodes); continue; }
		if (!items.length || !items.every(item => item.tagName === 'LI' && item.hasAttribute('data-rapier-word-level') && !item.querySelector('ul,ol'))) continue;
		for (const [index, item] of items.entries()) {
			const paragraph = root.ownerDocument.createElement('p');
			paragraph.setAttribute('data-rapier-word-level', item.getAttribute('data-rapier-word-level'));
			const marker = root.ownerDocument.createElement('span'); marker.setAttribute('data-rapier-word-marker', '1');
			marker.textContent = list.tagName === 'OL' ? String(Number(item.getAttribute('value') || Number(list.getAttribute('start') || 1) + index)) + '.' : '•';
			paragraph.append(marker, ...item.childNodes); list.before(paragraph);
		}
		list.remove();
	}
	const apart = (before, after) => {
		if (before.parentNode !== after.parentNode) return true;
		for (let node = before.nextSibling; node && node !== after; node = node.nextSibling) if (!blank(node)) return true;
		return false;
	};
	const runs = []; let last = null, order = 0;
	for (const paragraph of root.querySelectorAll(':is(p,h1,h2,h3,h4,h5,h6)[data-rapier-word-level],p[class*="MsoListParagraph"]')) {
		const level = parseInt(paragraph.getAttribute('data-rapier-word-level'), 10), margin = paragraph.style.marginLeft;
		let run = runs.at(-1);
		if (!run || !last || apart(last, paragraph)) { if (!(level >= 1)) { last = null; continue; } runs.push(run = []); }
		last = paragraph;
		if (level >= 1) run.push({paragraph, level, margin, order: order++, extra: []});
		else {
			const item = run.findLast(entry => entry.margin === margin) || run.at(-1);
			item.extra.push({node: paragraph, order: order++});
		}
	}
	for (const run of runs) {
		for (const entry of run) {
			const span = entry.paragraph.querySelector('span[data-rapier-word-marker]');
			let holder = span && span.parentNode;
			let text = span ? span.textContent : '';
			if (span) span.remove();
			else {
				const walker = root.ownerDocument.createTreeWalker(entry.paragraph, NodeFilter.SHOW_TEXT);
				const texts = []; let seen = '';
				for (let node = walker.nextNode(); node && seen.length < 24; node = walker.nextNode()) { texts.push(node); seen += node.data; }
				const found = /^[\s\u00a0]*([^\p{L}\p{N}\s])[\s\u00a0]{2,}/u.exec(seen);
				if (found) {
					let remove = found[0].length; text = found[1];
					for (const node of texts) {
						if (remove <= 0) break;
						const cut = Math.min(remove, node.data.length);
						node.data = node.data.slice(cut); remove -= cut;
						if (!node.data) { holder = node.parentNode; node.remove(); }
					}
				}
			}
			while (holder && holder !== entry.paragraph && !holder.textContent.trim() && !holder.querySelector('img,br')) {
				const up = holder.parentNode;
				holder.remove();
				holder = up;
			}
			entry.marker = wordListMarker(text);
		}
		const build = list => {
			const element = root.ownerDocument.createElement(list.ordered ? 'ol' : 'ul');
			if (list.ordered && list.start !== 1) element.setAttribute('start', String(list.start));
			if (list.ordered && list.delimiter === ')') element.setAttribute('data-rapier-list-delimiter', ')');
			for (const {item, lists} of list.items) {
				const {paragraph, marker, extra} = run[item];
				const li = element.appendChild(root.ownerDocument.createElement('li'));
				if (marker.kind === 'text') li.appendChild(root.ownerDocument.createTextNode(marker.text + ' '));
				const content = extra.length || /^H[1-6]$/.test(paragraph.tagName) ? li.appendChild(root.ownerDocument.createElement(paragraph.tagName)) : li;
				while (paragraph.firstChild) content.appendChild(paragraph.firstChild);
				const following = [...extra, ...lists.map(nested => ({node: build(nested), order: run[nested.items[0].item].order}))];
				for (const {node} of following.sort((a, b) => a.order - b.order)) li.appendChild(node);
			}
			return element;
		};
		const first = run[0].paragraph;
		for (const list of wordListTree(run.map(({level, marker}) => ({level, marker})))) first.parentNode.insertBefore(build(list), first);
		for (const {paragraph} of run) paragraph.remove();
	}
}
function _stripBrowserPasteWrapper(htmlString) {
	const asNode = htmlString && typeof htmlString === 'object';
	const tmp = asNode ? htmlString : document.createElement('template').content.ownerDocument.createElement('div');
	if (!asNode) tmp.innerHTML = htmlString;
	tmp.querySelectorAll('meta,style,link,script,noscript,template,button').forEach(el => el.remove());
	tmp.querySelectorAll('a[href]').forEach(a => {
		if ((a.getAttribute('href') || '').startsWith('#') && a.closest('h1,h2,h3,h4,h5,h6') &&
				(a.getAttribute('aria-hidden') === 'true' || /^[#§¶\s]*$/.test(a.textContent || ''))) a.remove();
	});
	Array.from(tmp.childNodes).forEach(n => {
		if (n.nodeType === Node.COMMENT_NODE) n.remove();
	});

	tmp.querySelectorAll('b[id^="docs-internal"]').forEach(_rapierRenderModule('render-markdown')._rapierUnwrapElement);

	tmp.querySelectorAll('[hidden],[style]').forEach(el => {
		const style = el.getAttribute('style') || '';
		if (el.hasAttribute('hidden') ||
				/(?:^|;)\s*display\s*:\s*none\b/i.test(style) ||
				/(?:^|;)\s*visibility\s*:\s*hidden\b/i.test(style) ||
				/(?:^|;)\s*mso-hide\s*:\s*all\b/i.test(style)) el.remove();
	});

	_rapierPasteWordLists(tmp);
	for (const item of tmp.querySelectorAll('li[role="checkbox"]')) {
		const state = item.getAttribute('aria-checked');
		if (state !== 'true' && state !== 'false') continue;
		if (Array.from(item.querySelectorAll('input[type="checkbox"]')).some(input => input.closest('li') === item)) continue;
		const box = tmp.ownerDocument.createElement('input');
		box.type = 'checkbox'; box.disabled = true;
		if (state === 'true') box.setAttribute('checked', '');
		item.prepend(box);
	}
	for (const list of Array.from(tmp.querySelectorAll('ul>ul,ul>ol,ol>ul,ol>ol')).reverse()) {
		const previous = list.previousElementSibling;
		if (previous?.tagName === 'LI') previous.appendChild(list);
		else { while (list.firstChild) list.before(list.firstChild); list.remove(); }
	}

	let guard = 0;
	while (tmp.childNodes.length === 1 && tmp.firstChild.nodeType === Node.ELEMENT_NODE && guard++ < 20) {
		const only = tmp.firstChild;
		if (!['P', 'DIV', 'SPAN', 'FONT'].includes(only.tagName)) break;
		if (only.hasAttribute('data-md-color') || only.hasAttribute('data-md-font') || only.hasAttribute('data-md-size')) break;
		tmp.replaceChildren(...only.childNodes);
	}

	const {codeLanguage, cellAlignment} = globalThis.RapierMarkdownSpec;
	tmp.querySelectorAll('pre > code[class]').forEach(code => {
		const language = codeLanguage(code.getAttribute('class'));
		if (language && !code.hasAttribute('data-rapier-fence-info')) code.setAttribute('data-rapier-fence-info', language);
	});
	tmp.querySelectorAll('th[style],td[style]').forEach(cell => {
		const alignment = cellAlignment(cell.getAttribute('style'), cell.getAttribute('align'));
		if (alignment) cell.setAttribute('align', alignment);
	});
	tmp.querySelectorAll('[class],[id],[style],[data-rapier-word-level],[data-rapier-word-marker]').forEach(el => {
		el.removeAttribute('class');
		el.removeAttribute('id');
		el.removeAttribute('style');
		el.removeAttribute('data-rapier-word-level');
		el.removeAttribute('data-rapier-word-marker');
	});
	tmp.querySelectorAll('img[src]').forEach(img => {
		if (!_rapierPastedPictureAddress(img.getAttribute('src'))) img.setAttribute('data-rapier-literal-image', '');
	});
	return asNode ? tmp : tmp.innerHTML;
}
function _pasteRasterIntoSource(event, rasterFile, sourceTextarea) {
	if (!rasterFile || !sourceTextarea ||
			(event.target !== sourceTextarea && document.activeElement !== sourceTextarea)) {
		return false;
	}
	event.preventDefault();
	if (rapier.access.readOnly) {
		srAnnounce('Read-only mode is on.');
		return true;
	}
	if (rapier.document.docKind !== 'markdown') {
		showToast('Pictures work only in Markdown.', 'error');
		return true;
	}
	const sourceTarget = {sourceSelection: _rapierHeavyRuntime.selection(sourceTextarea)};
	const vector = _rapierIsVectorFile(rasterFile);
	if ((vector ? typeof _rapierPasteVectorImage : typeof _rapierPasteRasterImage) === 'function') {
		void (vector ? _rapierPasteVectorImage(rasterFile, sourceTarget) : _rapierPasteRasterImage(rasterFile, sourceTarget));
	} else {
		void _rapierPartReady('imagetools').then(ready => ready && (vector ? _rapierPasteVectorImage(rasterFile, sourceTarget) : _rapierPasteRasterImage(rasterFile, sourceTarget)));
	}
	return true;
}
function _rapierFoldPastedPictures(ta, inserted) {
	if (rapier.document.docKind !== 'markdown' || !String(inserted).includes('data:image/') || !ta.value.includes('data:image/')) return;
	rapier.undo.flushTypingBurst();
	const selection = _rapierHeavyRuntime.selection(ta);
	if (!globalThis.RapierSourceAssets?.mount(_rapierSourceText(), {...selection, refold: true, scrollTop: ta.scrollTop})) _rapierProjectSourceSurface(selection);
}
function _rapierPastedPictureAddress(src) {
	const value = String(src || '').replace(/^\s+|\s+$/g, '');
	if (!value || /[\u0000-\u0020]/.test(value)) return false;
	if (/^(?:https?:|data:image\/)/i.test(value) || value.startsWith('//')) return true;
	if (value.includes('/') || value.includes('\\')) return true;
	return /\.(?:png|jpe?g|gif|webp|svg|jxl|avif|bmp|ico)$/i.test(value);
}
function _rapierLiteralPasteImage(node) {
	const quote = value => String(value == null ? '' : value).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
	let body = 'src="' + quote(node.getAttribute('src') || '') + '"';
	if (node.hasAttribute('alt')) body += ' alt="' + quote(node.getAttribute('alt')) + '"';
	for (const name of ['title', 'width', 'height']) {
		const value = node.getAttribute(name);
		if (value) body += ' ' + name + '="' + quote(value) + '"';
	}
	return '&lt;img ' + body + '&gt;';
}
function _rapierPasteIsWordHtml(html) {
	return /urn:schemas-microsoft-com:office:word|\bWord\.Document\b|Microsoft Word|\bmso-yfti-|\bMso(?:Normal|Table)/i.test(String(html || ''));
}
function _rapierReplaceInlineSvgPictures(root) {
	if (!root || typeof root.querySelectorAll !== 'function' || !root.querySelector('svg')) return;
	const assets = globalThis.RapierImageAssets;
	if (!assets || typeof assets.sanitizeSvgText !== 'function' || typeof assets.svgDataURL !== 'function') return;
	const nodes = Array.from(root.querySelectorAll('svg')).filter(node => !node.parentElement?.closest('svg'));
	for (const node of nodes) {
		let clean = '';
		try {
			const xml = new XMLSerializer().serializeToString(node);
			clean = assets.sanitizeSvgText(xml);
		} catch (_) { clean = ''; }
		if (!clean || !/<svg[\s>]/i.test(clean) || /<script\b|<foreignObject\b|\son[a-z]+\s*=/i.test(clean)) {
			node.remove(); continue;
		}
		let url = '';
		try { url = assets.svgDataURL(new TextEncoder().encode(clean)); }
		catch (_) { url = ''; }
		if (!url || !/^data:image\/svg\+xml,/i.test(url)) { node.remove(); continue; }
		const image = node.ownerDocument.createElement('img');
		image.setAttribute('src', url);
		try {
			const parsed = new DOMParser().parseFromString(clean, 'image/svg+xml');
			const label = parsed.querySelector('parsererror') ? '' : Array.from(parsed.querySelectorAll('title,text')).map(item => item.textContent || '').join(' ').replace(/\s+/g, ' ').trim();
			if (label) image.setAttribute('alt', label.slice(0, 200));
		} catch (_) {}
		node.replaceWith(image);
	}
}
function _rapierPreparePasteRoot(html) {
	const raw = String(html || '');
	const pictured = /<svg[\s>/]/i.test(raw) ? _rapierChunkPasteHtml(raw).join('') : raw;
	const clean = _rapierRenderModule('render-sanitize').sanitizeRapierHtml(pictured, 'paste');
	if (!clean) return null;
	const root = document.createElement('template').content.ownerDocument.createElement('div');
	root.innerHTML = clean;
	return _stripBrowserPasteWrapper(_normalizeStyleFormatting(root));
}
function _rapierPreparePasteHtml(html) {
	return _rapierPreparePasteRoot(html)?.innerHTML || '';
}
function _rapierPasteHtmlCarriesOnlyWords(html, preparedRoot = undefined) {
	const raw = String(html || '');
	if (raw.length > _RAPIER_LARGE_PASTE_CHARS) return false;
	try {
		const root = preparedRoot === undefined ? _rapierPreparePasteRoot(raw) : preparedRoot;
		return !!root && (!!(root.textContent || '').trim() || !!root.firstElementChild) &&
			_isHtmlInlineSafe(root) && !_hasRealInlineFormatting(root);
	} catch (_) {
		return false;
	}
}
function _rapierPrepareInkPasteContent(content, payload) {
	if (!content || payload?.insideCode || !content.markdown?.includes('<!--')) return content;
	if (!_rapierInkSourceMarkers(content.markdown).some(marker => marker.mark?.id != null)) return content;
	let existing = _rapierSourceText(), markers;
	const textarea = rapier.view.mode === 'source' && document.getElementById('source-textarea');
	if (textarea) {
		const whole = _rapierSelectionOwnsDocument(textarea);
		const selected = _rapierHeavyRuntime.selection(textarea);
		const start = whole ? 0 : selected.start, end = whole ? existing.length : selected.end;
		const proposed = existing.slice(0, start) + content.markdown + existing.slice(end);
		markers = _rapierInkSourceMarkers(proposed).filter(marker => marker.start >= start && marker.end <= start + content.markdown.length)
			.map(marker => ({...marker, start: marker.start - start, end: marker.end - start}));
		existing = existing.slice(0, start) + existing.slice(end);
	} else markers = _rapierInkSourceMarkers(content.markdown);
	if (!markers.some(marker => marker.mark?.id != null)) return content;
	const markdown = globalThis.RapierMarkdownSpec.prepareInkPaste(content.markdown, existing, markers);
	return markdown === content.markdown ? content : {...content, markdown};
}
function _rapierPasteCellsText(content, value) {
	if (_rapierPasteIsWordHtml(value && value.html)) return content;
	const markdown = String(content && content.markdown || '').trim();
	return content && !content.plainText && (/^(?:\||<table\b)/.test(markdown) || (markdown.includes('|') && _isTableBlock(markdown))) && _rapierTableDelimitedGrid(String(value.plain || ''))
		? {...content, text: _rapierPasteContent('plain', value)} : content;
}
function _rapierPasteSheetTables(prepared, original) {
	if (!/<google-sheets-html-origin\b|\sdata-sheets-(?:root|value|formula)\b|urn:schemas-microsoft-com:office:excel|content=["']?(?:Excel\.Sheet|LibreOffice)/i.test(String(original || '')))
		return prepared;
	if (prepared && typeof prepared === 'object') {
		prepared.querySelectorAll('table').forEach(table => table.setAttribute('data-rapier-paste-sheet', ''));
		return prepared;
	}
	return String(prepared || '').replace(/<table\b/gi, '<table data-rapier-paste-sheet=""');
}
function _rapierReusePastedAssets(content) {
	return content && typeof content.markdown === 'string' && content.markdown.includes(']:')
		? {...content, markdown: _rapierReuseDocumentAssets(content.markdown, _rapierSourceText())} : content;
}
function _rapierChunkPasteHtml(html, targetChars = 48 * 1024) {
	const source = String(html || '');
	const opening = /^\s*<(p|pre|blockquote|h[1-6]|div|span|strong|b|em|i|code)(?:\s[^<>]*)?>/i.exec(source);
	let sourceEnd = source.length;
	while (sourceEnd && /\s/.test(source.charAt(sourceEnd - 1))) sourceEnd--;
	const tag = opening && opening[1].toLowerCase();
	const closing = tag ? `</${tag}>` : '';
	const contentEnd = sourceEnd - closing.length;
	const simpleText = opening && contentEnd >= opening[0].length &&
		source.slice(contentEnd, sourceEnd).toLowerCase() === closing &&
		source.indexOf('<', opening[0].length) === contentEnd
			? source.slice(opening[0].length, contentEnd) : '';
	if (simpleText.length > targetChars) {
		const chunks = [];
		let rest = simpleText;
		while (rest) {
			let cut = Math.min(targetChars, rest.length);
			if (cut < rest.length) {
				const boundary = Math.max(rest.lastIndexOf('\n', cut), rest.lastIndexOf(' ', cut));
				if (boundary >= targetChars / 2) cut = boundary + 1;
				const ampersand = rest.lastIndexOf('&', cut);
				const semicolon = rest.lastIndexOf(';', cut);
				if (ampersand > semicolon && ampersand > 0) cut = ampersand;
				if (/^[\uDC00-\uDFFF]$/.test(rest.charAt(cut))) cut--;
			}
			cut = Math.max(1, cut);
			chunks.push(`<${tag}>${rest.slice(0, cut)}</${tag}>`);
			rest = rest.slice(cut);
		}
		return chunks;
	}

	const template = document.createElement('template');
	template.innerHTML = source;
	if (/<svg[\s>/]/i.test(source)) _rapierReplaceInlineSvgPictures(template.content);
	const pieces = [];
	const neutral = /^(?:DIV|SECTION|ARTICLE|MAIN|HEADER|FOOTER|NAV)$/;
	const textWrapper = /^(?:P|PRE|BLOCKQUOTE|H[1-6]|STRONG|B|EM|I|U|S|DEL|INS|MARK|CODE|SPAN)$/;
	const noise = /^(?:SCRIPT|STYLE|META|LINK|NOSCRIPT|TEMPLATE|IFRAME|OBJECT|EMBED)$/;
	const appendText = (value, tag = '') => {
		let rest = String(value || '');
		while (rest) {
			let cut = Math.min(targetChars, rest.length);
			if (cut < rest.length) {
				const boundary = Math.max(rest.lastIndexOf('\n', cut), rest.lastIndexOf(' ', cut));
				if (boundary >= targetChars / 2) cut = boundary + 1;
				if (/^[\uDC00-\uDFFF]$/.test(rest.charAt(cut))) cut--;
			}
			const body = _rapierRenderModule('render-sanitize').escapeRapierHtmlText(rest.slice(0, Math.max(1, cut)));
			pieces.push(tag ? `<${tag}>${body}</${tag}>` : body);
			rest = rest.slice(Math.max(1, cut));
		}
	};
	const collect = node => {
		if (node.nodeType === Node.TEXT_NODE) {
			if (node.textContent) appendText(node.textContent);
			return;
		}
		if (node.nodeType !== Node.ELEMENT_NODE) return;
		if (noise.test(node.tagName)) return;
		const textOnly = node.childNodes.length &&
			Array.from(node.childNodes).every(child => child.nodeType === Node.TEXT_NODE);
		if (textWrapper.test(node.tagName) && textOnly && node.textContent.length > targetChars) {
			appendText(node.textContent, node.tagName.toLowerCase());
			return;
		}
		if (neutral.test(node.tagName) && node.firstChild) {
			if ((node.textContent || '').length > targetChars) {
				node.childNodes.forEach(collect);
				return;
			}
			const serialized = node.outerHTML || '';
			if (serialized.length > targetChars) {
				node.childNodes.forEach(collect);
			} else if (serialized) {
				pieces.push(serialized);
			}
			return;
		}
		const serialized = node.outerHTML || '';
		if (serialized) {
			pieces.push(serialized);
		}
	};
	template.content.childNodes.forEach(collect);

	const chunks = [];
	let current = '';
	pieces.forEach(piece => {
		if (current && current.length + piece.length > targetChars) {
			chunks.push(current);
			current = '';
		}
		if (piece.length > targetChars) {
			if (current) { chunks.push(current); current = ''; }
			chunks.push(piece);
		} else {
			current += piece;
		}
	});
	if (current) chunks.push(current);
	return chunks;
}
function _rapierPastedCellsAsTable(textPlan, tablePlan) {
	const start = textPlan.context.startIndex, rows = rapier.document.blocks, typing = _activeBlockEditContext();
	if (textPlan.blocks.some((block, index) => rows[start + index] !== block) || _editorHostEl()?._rapierHeldWord?.live ||
			typing?.editDiv._rapierCheckpointFresh === false) return false;
	_clearActiveBlock();
	if (!_replaceOneBlockWithRawSet(rows[start], tablePlan.blocks.map(block => block.raw), tablePlan.caretIndex, Infinity, {
		count: textPlan.blocks.length, preserveRaw: true, keepEmpty: true, leading: tablePlan.blocks.map(block => block.leading),
	})) return false;
	const step = rapier.undo.branch[rapier.undo.cursor - 1];
	showToast('Pasted as a table', 'info', {label: 'Undo', fn: () => rapier.undo.branch[rapier.undo.cursor - 1] === step && rapierUndo()});
	return true;
}

function _rapierTableDelimitedGrid(text) {
	const body = String(text || '').replace(/\r\n?/g, '\n').replace(/\n+$/, '');
	if (!body || body.length > 1048576 || !/\n/.test(body)) return null;
	for (const separator of ['\t', ',']) {
		const rows = [];
		let row = [], cell = '', quoted = false, fresh = true, spaced = false;
		for (let index = 0; index < body.length; index++) {
			const char = body[index];
			if (quoted) {
				if (char !== '"') cell += char;
				else if (body[index + 1] === '"') { cell += '"'; index++; }
				else quoted = false;
			} else if (char === '"' && fresh) { quoted = true; fresh = false; }
			else if (char === separator) { row.push(cell.trim()); cell = ''; fresh = true; if (body[index + 1] === ' ') spaced = true; }
			else if (char === '\n') { row.push(cell.trim()); rows.push(row); row = []; cell = ''; fresh = true; }
			else { cell += char; if (char !== ' ') fresh = false; }
		}
		if (quoted) continue;
		row.push(cell.trim()); rows.push(row);
		const width = rows[0].length;
		if (rows.length < 2 || width < 2 || rows.some(each => each.length !== width)) continue;
		if (rows.every(each => !each[0])) continue;
		if (separator === ',' && (spaced || rows.some(each => each.some(value => value.length > 64 || /[.!?;:]\s/.test(value))))) continue;
		return rows;
	}
	return null;
}
function _rapierTableFromDelimited(text) {
	const selection = window.getSelection && window.getSelection();
	const at = selection && selection.rangeCount ? selection.getRangeAt(0).startContainer : null;
	if ((at && (at.nodeType === 1 ? at : at.parentElement)?.closest?.('pre, code, td, th')) || !/[\t,]/.test(String(text || ''))) return null;
	const grid = _rapierTableDelimitedGrid(text);
	if (!grid) return null;
	const plain = value => turndown.escape(String(value).replace(/\u00a0/g, ' ').replace(/\s*\n\s*/g, ' '));
	_rapierTableArriveNext();
	return [_tableBuildRow(grid[0].map(plain)), _tableSeparator(grid[0].length), ...grid.slice(1).map(row => _tableBuildRow(row.map(plain)))].join('\n');
}
function _rapierTableHtmlPaste(eventOrHtml) {
	const html = typeof eventOrHtml === 'string'
		? eventOrHtml
		: (eventOrHtml?.clipboardData ? eventOrHtml.clipboardData.getData('text/html') : '');
	if ((typeof eventOrHtml === 'object' && eventOrHtml?.defaultPrevented) || !/<table\b/i.test(html)) return;
	const selection = window.getSelection && window.getSelection();
	const at = selection && selection.rangeCount ? selection.getRangeAt(0).startContainer : null;
	const place = at && (at.nodeType === 1 ? at : at.parentElement);
	if (place?.closest?.('#editor-blocks') && !place.closest('pre, code, td, th')) _rapierTableArriveNext();
}
function _rapierTsvRows(body) {
	const lines = () => body.split('\n').map(line => line.split('\t'));
	const rows = [];
	let row = [], at = 0;
	for (;;) {
		let cell = '';
		if (body[at] === '"') {
			for (let from = at + 1;;) {
				const quote = body.indexOf('"', from);
				if (quote < 0) return lines();
				cell += body.slice(from, quote);
				if (body[quote + 1] !== '"') { at = quote + 1; break; }
				cell += '"'; from = quote + 2;
			}
			if (at < body.length && body[at] !== '\t' && body[at] !== '\n') return lines();
		} else {
			let end = at;
			while (end < body.length && body[end] !== '\t' && body[end] !== '\n') end++;
			cell = body.slice(at, end); at = end;
		}
		row.push(cell);
		if (at >= body.length) { rows.push(row); return rows; }
		if (body[at] === '\n') { rows.push(row); row = []; }
		at++;
	}
}
function _rapierPastedTable(html) {
	const root = document.createElement('div');
	root.innerHTML = _rapierPreparePasteHtml(html);
	const table = root.querySelector('table'), rest = root.cloneNode(true);
	rest.querySelector('table')?.remove();
	const bare = !!table && !(rest.textContent || '').trim() && !rest.querySelector('svg,table,hr'), pictured = bare && !!rest.querySelector('img');
	return {table, alone: bare && !pictured, pictured};
}
function _rapierPasteTableBelow(editDiv, payload) {
	const wrapper = editDiv?.closest('.block-wrapper--editing.block-wrapper--table');
	if (!wrapper || !/<table\b/i.test(String(payload?.html || '')) || _rapierUserMutationBlocked(false)) return false;
	const {table, alone, pictured} = _rapierPastedTable(payload.html);
	if (!pictured && (!alone || !table.querySelector('caption,table'))) return false;
	const markdown = String(_rapierResolveRichPastePayload(payload)?.markdown || '').trim();
	if (!markdown) return false;
	_rapierCheckpointEdit(editDiv);
	const block = rapier.document.blocks.find(row => row.id === Number(wrapper.dataset.blockId));
	if (!block) return false;
	_clearActiveBlock();
	return _replaceOneBlockWithRawSet(block, [block.raw, markdown], 1, Infinity, {preserveRaw: true});
}
function _rapierTabularPasteGrid(payload) {
	const html = String(payload?.html || '');
	let table = null;
	if (/<table\b/i.test(html)) {
		try {
			const paste = _rapierPastedTable(html);
			table = paste.table;
			if (_rapierHtmlTableNeedsHtml(table)) return paste.alone && !table.querySelector('caption,table') ? _rapierHtmlTableSpannedGrid(table) : null;
			if (!paste.alone && !String(payload?.plain || '').includes('\t')) return null;
		} catch (_) { return null; }
	}
	const plain = String(payload?.plain || '').replace(/\r\n?/g, '\n');
	if (plain.includes('\t')) {
		const rows = _rapierTsvRows(plain.replace(/\n+$/g, ''));
		if (rows.some(row => row.some(cell => cell.includes('\n')))) rows.lines = true;
		if (rows.length && rows.some(row => row.length > 1)) return rows;
	}
	if (!table && _isTableBlock(plain)) {
		const info = _tableInfo(plain.trim());
		return Object.assign(info.rowLines.map(index => _tableSplitRow(info.lines[index]) || []), {source: true});
	}
	return _rapierHtmlTablePasteGrid(table) || _rapierTableDelimitedGrid(plain);
}
function _rapierPasteGridIntoTable(editDiv, grid) {
	if (!editDiv || !Array.isArray(grid) || !grid.length || _rapierUserMutationBlocked(false)) return false;
	const wrapper = editDiv.closest('.block-wrapper--editing.block-wrapper--table');
	const blockId = Number(wrapper?.dataset.blockId);
	const position = _rapierTableActionPosition(editDiv);
	if (!wrapper || !Number.isSafeInteger(blockId) || !position) return false;
	const width = _rapierTableMax(grid, row => Array.isArray(row) ? row.length : 0, 0);
	if (!width) return false;

	_rapierCheckpointEdit(editDiv);
	const raw = _tableRawFromBlock(blockId);
	const info = _tableInfo(raw);
	if (info.sepIdx < 0 || info.cols < 1) return false;
	const lineOf = info.rowLines;
	if (!Number.isInteger(lineOf[0])) return false;
	const rows = lineOf.map(index => _tableSplitRow(info.lines[index]) || []);
	const requiredRows = Math.max(rows.length, position.rowIndex + grid.length);
	const requiredCols = Math.max(info.cols, position.cellIndex + width);
	while (rows.length < requiredRows) rows.push([]);
	rows.forEach(row => { while (row.length < requiredCols) row.push(''); });

	const escapePlain = value => turndown.escape(String(value == null ? '' : value)
		.replace(/\u00a0/g, ' ').replace(/[\t\r\n]+/g, ' '));
	const written = value => grid.source ? value : grid.lines ? String(value).split('\n').map(escapePlain).join('<br>') : escapePlain(value);
	grid.forEach((incoming, rowOffset) => {
		if (!Array.isArray(incoming)) return;
		incoming.forEach((value, colOffset) => {
			rows[position.rowIndex + rowOffset][position.cellIndex + colOffset] = written(value);
		});
	});
	const alignments = Array.from({ length: requiredCols }, (_unused, index) => info.alignments[index] || '');
	const grew = requiredCols > info.cols;
	const reached = index => index >= position.rowIndex && index < position.rowIndex + grid.length;
	const rowLine = (row, index) => !grew && index < lineOf.length && !reached(index) ? info.lines[lineOf[index]] : _tableBuildRow(row);
	const nextRaw = [
		rowLine(rows[0], 0),
		grew ? _tableSeparator(requiredCols, alignments) : info.lines[info.sepIdx],
		...rows.slice(1).map((row, index) => rowLine(row, index + 1)),
	].join('\n');
	if (_tableApply(blockId, nextRaw, {
		rowIndex: Math.min(requiredRows - 1, position.rowIndex + grid.length - 1),
		cellIndex: Math.min(requiredCols - 1, position.cellIndex + width - 1),
		charOffset: Infinity,
	})) srAnnounce('Table cells pasted.');
	return true;
}

function _rapierPastePicture(file, target) {
	const vector = _rapierIsVectorFile(file);
	if ((vector ? typeof _rapierPasteVectorImage : typeof _rapierPasteRasterImage) === 'function') {
		return vector ? _rapierPasteVectorImage(file, target) : _rapierPasteRasterImage(file, target);
	}
	return _rapierPartReady('imagetools').then(ready => ready && (vector ? _rapierPasteVectorImage(file, target) : _rapierPasteRasterImage(file, target)));
}

function _rapierPasteHtmlIntoSource(html) {
	try {
		const root = document.createElement('div');
		root.innerHTML = _rapierPreparePasteHtml(html);
		return _rapierRenderModule('render-markdown')._rapierPortablePlainText(root);
	} catch (_) {
		return '';
	}
}

function _rapierResolveRichPastePayload(payload) {
	const value = payload || {};
	const finish = content => _rapierReusePastedAssets(_rapierPasteCellsText(_rapierPrepareInkPasteContent(content, value), value));
	let preparedRoot;
	const getPreparedRoot = () => preparedRoot === undefined ? (preparedRoot = _rapierPreparePasteRoot(value.html)) : preparedRoot;
	const decision = _rapierPasteDecision(value, () => _rapierPasteHtmlCarriesOnlyWords(value.html, getPreparedRoot()));
	const grid = () => {
		const plain = String(value.plain || '');
		const literalKinds = plain.includes('\t') ? ['prose', 'blank', 'indented-code'] : ['prose', 'blank'];
		if (!/[\t,]/.test(plain) || plain.split(/\r\n?|\n/).some(line =>
			!literalKinds.includes(_rapierPlainPasteLineKind(line)))) return null;
		const cells = _rapierTableFromDelimited(plain);
		return cells ? { kind: 'markdown', markdown: cells, plainText: false, html: '' } : null;
	};
	if (decision !== 'html') return finish(decision === 'plain' ? grid() || _rapierPasteContent('plain', value) : decision ? _rapierPasteContent(decision, value) : null);
	let markdown = '';
	try {
		const root = _rapierPasteSheetTables(getPreparedRoot(), value.html);
		markdown = root && (!!(root.textContent || '').trim() || !!root.firstElementChild) ? String(turndown.turndown(root) || '').trim() : '';
	} catch (_) {}
	if (markdown) return finish(_rapierPasteContent('html', value, markdown));
	return finish(grid() || (String(value.plain || '').trim() ? _rapierPasteContent('plain', value) : null));
}

async function _rapierResolveRichLargePastePayload(payload, job) {
	let value = payload || {};
	if (value.rtf && value.html && !value.markdown) {
		if (!await _rapierPartReady('document') || job?.cancelled) return null;
		value = {...value, html: _rapierDocumentPart.clipboard(value.html, value.rtf)};
	}
	const finish = content => _rapierReusePastedAssets(_rapierPasteCellsText(_rapierPrepareInkPasteContent(content, value), value));
	const decision = _rapierPasteDecision(value, () => _rapierPasteHtmlCarriesOnlyWords(value.html));
	if (decision !== 'html') return _rapierResolveRichPastePayload({...value, html: ''});
	const markdown = [];
	let conversionError = null;
	for (const chunk of _rapierChunkPasteHtml(value.html)) {
		try {
			const root = _rapierPasteSheetTables(_rapierPreparePasteRoot(chunk), value.html);
			const converted = root && (!!(root.textContent || '').trim() || !!root.firstElementChild) ? turndown.turndown(root) : '';
			if (converted && converted.trim()) markdown.push(converted.trim());
		} catch (error) {
			conversionError = error;
			break;
		}
		await _rapierYieldUserVisibleWork();
		if (job && job.cancelled) return null;
	}
	if (!conversionError && markdown.length) return finish(_rapierPasteContent('html', value, markdown.join('\n\n')));
	if (conversionError && !String(value.plain || '').trim()) throw conversionError;
	return _rapierResolveRichPastePayload({...value, html: ''});
}

async function _rapierResolveHtmlFlatPastePayload(html, job, options = null) {
	let text = '';
	for (const chunk of _rapierChunkPasteHtml(html)) {
		const root = document.createElement('div');
		root.innerHTML = _rapierPreparePasteHtml(chunk);
		const piece = options?.visible && !root.textContent.trim() ? '' : _rapierRenderModule('render-markdown')._rapierPortablePlainText(root, options);
		if (text && piece && !/\s$/.test(text) && !/^\s/.test(piece)) text += '\n';
		text += piece;
		await _rapierYieldUserVisibleWork();
		if (job && job.cancelled) return '';
	}
	return text;
}

function _rapierClipboardInertBlocks(blocks) {
	const made = _rapierRenderBlocksBatched(blocks, null, true);
	const pending = blocks.flatMap((_, index) => made[index].special == null && made[index].batchable ? [index] : []);
	const {doc, boxes} = _rapierRenderModule('render-markdown')._rapierInertParse(pending.map(index => made[index].html));
	const parsed = new Map(boxes ? pending.map((index, at) => [index, boxes[at]]) : []);
	return { doc, rendered: blocks.map((block, index) => {
		const markup = made[index];
		if (parsed.has(index)) return _rapierFinishSanitizedBlock(parsed.get(index), block.raw, true);
		if (markup.special != null) return { raw: block.raw, html: markup.special, root: null };
		return { raw: block.raw, root: null,
			html: _rapierFinishSanitizedBlock(_rapierRenderModule('render-sanitize').sanitizeRapierHtml(markup.html, 'render'), block.raw) };
	}) };
}

function _clipboardReadRange(range, clipboardData) {
	const exactMarkdown = _rapierClipboardExactMarkdown(range);
	const host       = _editorHostEl();
	const wrappers   = host ? _blockWrapperChildren(host) : [];
	const selectedWrappers = _rangeSelectedWrappers(range);
	let startWrapper = selectedWrappers[0] || _rangeBoundaryWrapper(range, false);
	let endWrapper   = selectedWrappers.at(-1) || _rangeBoundaryWrapper(range, true);
	const startIndex = wrappers.indexOf(startWrapper);
	const endIndex   = wrappers.indexOf(endWrapper);
	const blockRun = startWrapper && endWrapper && startIndex !== -1 && endIndex !== -1 && startIndex <= endIndex;
	const interior = blockRun ? wrappers.slice(startIndex + 1, endIndex) : [];
	const blocks = interior.map(wrapper => !wrapper.classList.contains('block-wrapper--editing') && _rapierBoundBlock(wrapper));
	const { doc: inert, rendered } = _rapierClipboardInertBlocks(blocks.filter(Boolean));
	const scratch = inert.createElement('div');

	const appendBlock = div => {
		if (!div) return;
		const wrap = inert.createElement('div');
		wrap.setAttribute('data-rapier-clipboard-block', '');
		while (div.firstChild) wrap.appendChild(div.firstChild);
		scratch.appendChild(wrap);
	};
	const appendInline = div => {
		while (div && div.firstChild) scratch.appendChild(div.firstChild);
	};
	const cloneFull = el => {
		const div = inert.createElement('div');
		if (el) div.innerHTML = el.innerHTML;
		return div;
	};
	const blockElForBoundary = (wrapper, container) => {
		if (!wrapper) return null;
		const editDiv = wrapper.querySelector('.block-edit');
		const readDiv = wrapper.querySelector('.block-read');
		if (_nodeInside(editDiv, container)) return editDiv;
		if (_nodeInside(readDiv, container)) return readDiv;
		return _liveBlockEl(wrapper);
	};
	const fullBlockClone = (wrapper, projection = null) => {
		const b = _rapierBoundBlock(wrapper);
		const div = inert.createElement('div');
		const live = wrapper && _blockSurfaceEl(wrapper);
		if (wrapper?.classList.contains('block-wrapper--editing') && live) div.innerHTML = live.innerHTML;
		else if (b && projection?.root) div.append(...projection.root.childNodes);
		else if (b) div.innerHTML = projection ? projection.html : renderBlock(b.raw);
		else div.innerHTML = live ? live.innerHTML : '';
		return div;
	};

	if (blockRun) {
		if (startWrapper === endWrapper) {
			const el = blockElForBoundary(startWrapper, range.startContainer)
							|| blockElForBoundary(endWrapper, range.endContainer);
			const startInside = el && _nodeInside(el, range.startContainer);
			const endInside   = el && _nodeInside(el, range.endContainer);
			if (el && startInside && endInside) {
				try {
					const r = document.createRange();
					r.setStart(range.startContainer, range.startOffset);
					r.setEnd(range.endContainer, range.endOffset);
					const div = document.createElement('div');
					div.appendChild(_rapierCloneRangeWithInlineContext(r, el));
					appendInline(div);
				} catch (_) { appendInline(cloneFull(el)); }
			} else if (el && startInside) {
				appendInline(_cloneRangeFrom(el, range.startContainer, range.startOffset));
			} else if (el && endInside) {
				appendInline(_cloneRangeTo(el, range.endContainer, range.endOffset));
			} else {
				appendInline(cloneFull(el));
			}
		} else {
			const startEl = blockElForBoundary(startWrapper, range.startContainer);
			if (startEl && _nodeInside(startEl, range.startContainer)) {
				appendBlock(_cloneRangeFrom(startEl, range.startContainer, range.startOffset));
			} else {
				appendBlock(fullBlockClone(startWrapper));
			}

			let next = 0;
			interior.forEach((wrapper, index) => appendBlock(fullBlockClone(wrapper, blocks[index] ? rendered[next++] : null)));

			const endEl = blockElForBoundary(endWrapper, range.endContainer);
			if (endEl && _nodeInside(endEl, range.endContainer)) {
				appendBlock(_cloneRangeTo(endEl, range.endContainer, range.endOffset));
			} else {
				appendBlock(fullBlockClone(endWrapper));
			}
		}
	} else {
		const stopAtStart  = startWrapper ? blockElForBoundary(startWrapper, range.startContainer) : null;
		const stopAtEnd    = endWrapper   ? blockElForBoundary(endWrapper, range.endContainer)     : null;
		scratch.appendChild(_rapierCloneRangeWithInlineContext(range, stopAtStart, stopAtEnd));
	}

	scratch.querySelectorAll('.block-plus, .table-toolbar, .block-move-controls, .fence-copy').forEach(el => el.remove());
	scratch.querySelectorAll('.block-wrapper').forEach(w => {
		const rd = w.querySelector('.block-read');
		const ed = w.querySelector('.block-edit');
		if (rd && ed) {
			const liveWrapper = w.dataset.blockId
				? document.querySelector('.block-wrapper[data-block-id="' + w.dataset.blockId + '"]')
				: null;
			const isEditing = liveWrapper && liveWrapper.classList.contains('block-wrapper--editing');
			if (isEditing) rd.remove(); else ed.remove();
		}
	});
	scratch.querySelectorAll('.block-wrapper, .block-read, .block-edit')
		.forEach(_rapierRenderModule('render-markdown')._rapierUnwrapElement);

	let markdown = exactMarkdown;
	if (markdown != null) try { markdown = _rapierCompleteImageExcerpt(markdown, _rapierSourceText()); } catch (_) {}
	if (markdown == null) {
		markdown = turndown.turndown(_rapierRenderModule('render-sanitize').sanitizeRapierHtml(scratch.innerHTML, 'render'));
		try { markdown = _rapierCompleteImageExcerpt(markdown, _rapierSourceText()); }
		catch (error) { showToast('Couldn’t copy the picture.', 'error'); throw error; }
		markdown = globalThis.RapierMarkdownSpec.prepareInkPaste(markdown, '', _rapierInkSourceMarkers(markdown));
	}
	const copiedArrows = new Set(globalThis.RapierMarkdownSpec.pairInkMarkers(markdown, _rapierInkSourceMarkers(markdown)).arrows.map(arrow => arrow.id));
	for (const span of scratch.querySelectorAll('[data-rapier-ink]')) {
		const mark = globalThis.RapierMarkdownSpec.parseInkBody(span.getAttribute('data-rapier-ink'));
		if (mark?.id != null && !copiedArrows.has(mark.id)) _rapierRenderModule('render-markdown')._rapierUnwrapElement(span);
	}
	_rapierRenderModule('render-markdown')._rapierResolveSoftBreakTokens(scratch);
	const drawn = globalThis.RapierEmbeddedImages.clipboard(scratch) ? scratch : scratch.cloneNode(true);
	if (drawn !== scratch) for (const image of drawn.querySelectorAll('img[data-rapier-asset],img[data-rapier-image-url]')) image.remove();
	const outward = _rapierRenderModule('render-sanitize').sanitizeRapierHtml(drawn.innerHTML, 'render');
	const codeBlock = _nodeAsElement(range.commonAncestorContainer)?.closest?.('pre > code');
	const plain = codeBlock ? range.toString().replace(/\n$/, '') : _rapierRenderModule('render-markdown')._rapierPortablePlainText(scratch, { visible: true });
	if (codeBlock && plain.includes('\n')) markdown = '```' + _rapierRenderModule('render-markdown')._rapierLanguageClass(codeBlock) + '\n' + plain + '\n```';
	const html = _rapierClipboardHtml(outward, markdown);
	if (clipboardData) {
		try { if (html) clipboardData.setData('text/html', html); } catch (_) {}
		try { clipboardData.setData('text/markdown', markdown); } catch (_) {}
		try { clipboardData.setData('text/plain',    plain); } catch (_) {}
	}
	return { html, markdown, plain };
}

function _rapierDropHollowLink(half, edge) {
	let node = half;
	while (node[edge]) node = node[edge];
	const link = (node.nodeType === 1 ? node : node.parentElement)?.closest('a[href]');
	if (link && !link.textContent && !link.querySelector('img, svg, [data-rapier-markdown-image]')) link.remove();
}

function _rapierCapturePasteContext(range) {
	if (!range) return null;
	const selected = _rangeSelectedWrappers(range);
	const startWrapper = selected[0] || _rangeBoundaryWrapper(range, false);
	const endWrapper = selected.at(-1) || _rangeBoundaryWrapper(range, true);
	if (!startWrapper || !endWrapper) return null;

	const startBlock = _rapierBoundBlock(startWrapper);
	const endBlock = _rapierBoundBlock(endWrapper);
	const startIndex = startBlock ? rapier.document.blocks.findIndex(block => block.id === startBlock.id) : -1;
	const endIndex = endBlock ? rapier.document.blocks.findIndex(block => block.id === endBlock.id) : -1;
	if (!startBlock || !endBlock || startIndex < 0 || endIndex < startIndex) return null;

	const startLive = _liveBlockEl(startWrapper);
	const endLive = _liveBlockEl(endWrapper);
	const pointOf = (wrapper, live, atEnd) => {
		const offset = _rapierRangePointOffset(wrapper, range, atEnd);
		const node = atEnd ? range.endContainer : range.startContainer, at = atEnd ? range.endOffset : range.startOffset;
		return offset === 0 && _nodeInside(live, node) && !_rapierRangeShows([live, 0], [node, at])
			? { node, offset: at } : _rapierPointForTextOffset(live, offset);
	};
	if (range.collapsed && startWrapper === endWrapper && !_nodeInside(startWrapper, range.startContainer)) return _rapierBeforeBlockPasteContext(startBlock, range);
	const startPoint = startLive && pointOf(startWrapper, startLive, false);
	const endPoint = endLive && pointOf(endWrapper, endLive, true);
	if (!startLive || !endLive || !startPoint || !endPoint) return null;
	for (let mark; (mark = _nodeAsElement(endPoint.node)) && mark !== endLive && /^(?:A|SPAN|STRONG|B|EM|I|U|INS|S|DEL|STRIKE|MARK|SUB|SUP)$/.test(mark.tagName);) {
		const rest = document.createRange(), whole = document.createRange();
		rest.selectNodeContents(mark); rest.setStart(endPoint.node, endPoint.offset);
		whole.selectNodeContents(mark);
		if (range.collapsed || rest.toString() || whole.comparePoint(startPoint.node, startPoint.offset) >= 0 && _rapierRangeShows([mark, 0], [startPoint.node, startPoint.offset])) break;
		const next = mark.nextSibling;
		endPoint.node = next?.nodeType === Node.TEXT_NODE ? next : mark.parentNode;
		endPoint.offset = next?.nodeType === Node.TEXT_NODE ? 0 : Array.prototype.indexOf.call(mark.parentNode.childNodes, mark) + 1;
	}

	const prefix = _cloneRangeTo(startLive, startPoint.node, startPoint.offset);
	const suffix = _cloneRangeFrom(endLive, endPoint.node, endPoint.offset);
	_rapierDropHollowLink(prefix, 'lastChild'); _rapierDropHollowLink(suffix, 'firstChild');
	const blocksBefore = rapier.document.blocks
		.slice(startIndex, endIndex + 1)
		.map(_rapierHistoryBlock);

	const tablePrefixRaw = startBlock.type === 'table' && typeof _rapierTableBoundaryRaw === 'function'
		? _rapierTableBoundaryRaw(startBlock, startPoint.node, startPoint.offset, 'prefix') : null;
	const tableSuffixRaw = endBlock.type === 'table' && typeof _rapierTableBoundaryRaw === 'function'
		? _rapierTableBoundaryRaw(endBlock, endPoint.node, endPoint.offset, 'suffix') : null;
	let prefixAt = tablePrefixRaw == null && String(prefix.textContent || '').trim() ? _rapierExactBlockCut(startWrapper, startBlock, startPoint) : null;
	let suffixAt = tableSuffixRaw == null && String(suffix.textContent || '').trim() ? _rapierExactBlockCut(endWrapper, endBlock, endPoint) : null;
	if (!(startBlock === endBlock && prefixAt != null && suffixAt != null)) {
		if (prefixAt != null && _rapierCutSplitsTypography(startBlock, prefixAt)) prefixAt = null;
		if (suffixAt != null && _rapierCutSplitsTypography(endBlock, suffixAt)) suffixAt = null;
	}
	return {
		startIndex,
		replaceCount: endIndex - startIndex + 1,
		startBlock,
		endBlock,
		prefixRaw: tablePrefixRaw != null ? tablePrefixRaw : prefixAt != null ? String(startBlock.raw || '').slice(0, prefixAt)
			: _markdownWithVisibleEdgeWhitespace(_markdownFromEditHTML(prefix.innerHTML), prefix, true),
		suffixRaw: tableSuffixRaw != null ? tableSuffixRaw : suffixAt != null ? String(endBlock.raw || '').slice(suffixAt)
			: _markdownWithVisibleEdgeWhitespace(_markdownFromEditHTML(suffix.innerHTML), suffix, false),
		suffixWhole: tableSuffixRaw == null && !_rapierRangeShows([endLive, 0], [endPoint.node, endPoint.offset]),
		blocksBefore,
		selection: _rapierSelectionSpots(range),
		..._rapierMutationStamp(),
	};
}

function _rapierBeforeBlockPasteContext(block, range) {
	const startIndex = rapier.document.blocks.indexOf(block);
	if (startIndex < 0) return null;
	return {
		startIndex, replaceCount: 1, startBlock: block, endBlock: block, prefixRaw: '', suffixRaw: String(block.raw || ''), suffixWhole: true,
		blocksBefore: [_rapierHistoryBlock(block)], selection: _rapierSelectionSpots(range), ..._rapierMutationStamp(),
	};
}

function _rapierPasteContextIsCurrent(context) {
	if (!_rapierMutationStampIsCurrent(context)) return false;
	const current = rapier.document.blocks.slice(context.startIndex, context.startIndex + context.replaceCount);
	const expected = context.provisionalBefore || context.blocksBefore;
	return current.length === expected.length && current.every((block, index) => {
		const before = expected[index];
		return block.id === before.id && String(block.raw || '') === String(before.raw || '');
	});
}

function _rapierMarkdownRowsFitDocument(rows, model = rapier.document) {
	const limit = RapierTextCodec.maxDocumentBytes;
	const parts = [model.frontmatter, model.markdownPrefix];
	(rows || []).forEach((row, index) => {
		if (index > 0) parts.push(typeof row.leading === 'string' ? row.leading : _rapierBlockSeparator(model));
		parts.push(row.raw);
	});
	parts.push(model.markdownTail);

	let codeUnits = 0;
	for (const value of parts) {
		codeUnits += String(value == null ? '' : value).length;
		if (codeUnits > limit) return false;
	}
	if (codeUnits * 3 <= limit) return true;

	const encoder = new TextEncoder();
	let bytes = 0;
	for (const value of parts) {
		bytes += encoder.encode(String(value == null ? '' : value)).byteLength;
		if (bytes > limit) return false;
	}
	return true;
}

function _rapierBuildPastePlan(context, pastedBlocks, model = null) {
	const documentModel = model || rapier.document;
	const pastePrefix = String(pastedBlocks && pastedBlocks._rapierPrefix || '');
	const pasteTail = String(pastedBlocks && pastedBlocks._rapierTail || '');
	const pasted = (pastedBlocks || [])
		.map(block => ({
			raw: String(block && block.raw || ''),
			leading: block && typeof block.leading === 'string' ? block.leading : null,
			type: block && block.type,
		}));
	if (!context || (!pasted.length && !pastePrefix && !pasteTail)) return null;
	if (!pasted.length) pasted.push({ raw: '', leading: null, type: 'paragraph' });

	if (/[\r\n]/.test(pastePrefix)) {
		pasted[0].leading = pastePrefix + String(pasted[0].leading || '');
		pasted.unshift({ raw: '', leading: null, type: 'paragraph' });
	} else if (pastePrefix) pasted[0].raw = pastePrefix + pasted[0].raw;
	if (/[\r\n]/.test(pasteTail)) {
		pasted.push({ raw: '', leading: pasteTail, type: 'paragraph' });
	} else if (pasteTail) pasted.at(-1).raw += pasteTail;

	let nextBlockId = Number((model ? model.nextBlockId : rapier.identity.nextBlockId) || 1);
	const usedIds = new Set();
	const existingIds = new Set(documentModel.blocks.map(block => block.id));
	const entries = [];
	const takeId = preferred => {
		if (preferred && Number.isSafeInteger(preferred.id) && !usedIds.has(preferred.id)) {
			usedIds.add(preferred.id);
			return preferred.id;
		}
		while (usedIds.has(nextBlockId) || existingIds.has(nextBlockId)) nextBlockId++;
		const id = nextBlockId++;
		usedIds.add(id);
		return id;
	};
	const append = (raw, preferred = null, source = null, leading = null) => {
		const value = String(raw == null ? '' : raw);
		const index = entries.length;
		entries.push({
			id: takeId(preferred), raw: value, rendered: null, dirty: false,
			type: source && source.type,
			order: index === 0 ? context.startBlock.order : undefined,
			leading: index === 0 && typeof context.startBlock.leading === 'string'
				? context.startBlock.leading
				: (typeof leading === 'string' ? leading : null),
		});
		return index;
	};

	let prefix = String(context.prefixRaw || '');
	let suffix = String(context.suffixRaw || '');
	let marker = context.startBlock === context.endBlock && context.startBlock?.type === 'heading' && pasted.length === 1 && !pastePrefix && !pasteTail &&
		pasted[0].raw.trim() && _isRawInlineSafe(pasted[0].raw) ? _RAPIER_HEADING_MARKER_RE.exec(String(context.startBlock.raw || ''))?.[0] : null;
	if (marker) {
		const words = value => value.startsWith(marker) ? value.slice(marker.length) : value;
		if (!prefix.trim() || prefix.startsWith(marker)) prefix = marker + words(prefix).replace(/^[ \t]+/, '');
		else marker = null;
		if (marker) suffix = words(suffix);
	}
	const headingMergeSuffix = marker ? suffix : _rapierHeadingMergeSuffix(context.startBlock, context.endBlock, prefix, suffix);
	const headingMergePrefix = headingMergeSuffix != null;
	if (headingMergePrefix) suffix = headingMergeSuffix;
	const firstBlock = pasted[0];
	const lastBlock = pasted.at(-1);

	const first = firstBlock.raw;
	const last = lastBlock.raw;
	const prefixSafe = !prefix || _isRawInlineSafe(prefix) || headingMergePrefix;
	const suffixSafe = !suffix || _isRawInlineSafe(suffix);
	const firstSafe = !first.trim() || _isRawInlineSafe(first);
	const lastSafe = !last.trim() || _isRawInlineSafe(last);
	const prefixJoins = prefixSafe || _rapierEndsInWords(context.startBlock);
	const lastJoins = pasted.length > 1 && !!last.trim() && !!suffix && suffixSafe && _rapierEndsInWords(lastBlock) &&
		!/\n\s*$/.test(last) && !(context.suffixWhole && context.endBlock.raw);
	let caretIndex = -1;
	let caretRaw = '';

	if (pasted.length === 1 && (prefixSafe || !first) && firstSafe && (suffixSafe || !last)) {
		caretRaw = _joinInlineMarkdownParts(prefix, first);
		caretIndex = append(_joinInlineMarkdownParts(caretRaw, suffix), context.startBlock, firstBlock);
	} else {
		let firstIndex;
		if (prefix && (prefixJoins || !first) && firstSafe) {
			firstIndex = append(_joinInlineMarkdownParts(prefix, first), context.startBlock, first && prefixSafe ? firstBlock : context.startBlock);
		} else {
			if (prefix) append(prefix, context.startBlock);

			firstIndex = append(first, prefix ? null : context.startBlock, firstBlock, prefix ? null : firstBlock.leading);
		}

		if (pasted.length > 1) {
			for (let index = 1; index < pasted.length - 1; index++) {
				append(pasted[index].raw, null, pasted[index], pasted[index].leading);
			}
			caretRaw = last;
			if (suffix && !last && context.suffixWhole && context.endBlock.raw) {
				caretIndex = append(context.endBlock.raw, context.endBlock.id === context.startBlock.id ? null : context.endBlock, context.endBlock, lastBlock.leading);
			} else if (lastJoins || (suffix && lastSafe && (suffixSafe || !last))) {
				caretIndex = append(_joinInlineMarkdownParts(last, suffix), null, last ? lastBlock : context.endBlock, lastBlock.leading);
			} else {
				caretIndex = append(last, null, lastBlock, lastBlock.leading);
				if (suffix) append(suffix, context.endBlock.id === context.startBlock.id ? null : context.endBlock);
			}
		} else {
			caretIndex = firstIndex;
			caretRaw = entries[firstIndex]?.raw || first;
			if (suffix && firstSafe && suffixSafe) {
				entries[firstIndex].raw = _joinInlineMarkdownParts(entries[firstIndex].raw, suffix);
			} else if (suffix) {
				append(suffix, context.endBlock.id === context.startBlock.id ? null : context.endBlock);
			}
		}
	}

	if (!entries.length || caretIndex < 0) return null;
	const following = documentModel.blocks[context.startIndex + context.replaceCount];
	const listMarker = raw => /^( {0,3})([-*+]|\d{1,9}([.)]))[ \t]/.exec(String(raw || ''));
	const tailMarker = pasted.length > 1 && caretIndex === entries.length - 1 && !pasteTail ? listMarker(entries[caretIndex].raw) : null;
	const nextMarker = tailMarker && following && !/\n[ \t]*\n/.test(entries[caretIndex].raw) ? listMarker(following.raw) : null;
	if (nextMarker && nextMarker[1] === tailMarker[1] && (tailMarker[3] ? nextMarker[3] === tailMarker[3] : nextMarker[2] === tailMarker[2]) &&
			!/\n[ \t]*\n/.test(String(following.raw || '').split('\n').slice(0, 2).join('\n'))) {
		entries[caretIndex].raw += '\n' + following.raw;
		const history = _rapierHistoryBlock(following);
		context = {...context, replaceCount: context.replaceCount + 1, endBlock: following,
			blocksBefore: [...(context.blocksBefore || []), history],
			...(context.provisionalBefore ? {provisionalBefore: [...context.provisionalBefore, history]} : {})};
	}
	const fillGap = entries[0] && entries[0].raw !== '' ? _rapierEmptyBlockFillGap(context.startBlock, context.startIndex) : null;
	if (fillGap !== null) entries[0].leading = fillGap;
	if (model) entries.forEach((entry, index) => {
		if (context.startIndex + index > 0 && typeof entry.leading !== 'string') entry.leading = _rapierBlockSeparator(model);
	});
	const projected = documentModel.blocks.slice();
	projected.splice(context.startIndex, context.replaceCount, ...entries);
	if (!_rapierMarkdownRowsFitDocument(projected, documentModel)) {
		throw new Error('Too large to open (64 MiB max). Split it into smaller files.');
	}
	const referenceIndex = !model &&
		_rapierReferenceNeutralRows(documentModel.blocks.slice(context.startIndex, context.startIndex + context.replaceCount)) &&
		_rapierReferenceNeutralRows(entries) ? rapier.semantic.references :
		_rapierBuildReferenceIndex(projected, model ? _rapierMarkdownBodyFromRows(projected, model.markdownPrefix, model.markdownTail) : null);
	return {
		context,
		blocks: entries,
		blocksAfter: null,
		referenceIndex,
		nextBlockId,
		caretIndex,
		caretRaw,
		caretCharOffset: 0,
		fragment: null,
	};
}

function _rapierRenderPastePlan(plan) {
	if (!plan) return null;
	const head = _rapierProjectionHeadCount(plan.blocks);
	plan.blocks.forEach((block, index) => {
		block.rendered = index < head || index === plan.caretIndex ? renderBlock(block.raw, plan.referenceIndex) : null;
	});
	const caretBlock = plan.blocks[plan.caretIndex], raw = String(caretBlock.raw || ''), at = raw.startsWith(plan.caretRaw) ? plan.caretRaw.length : raw.length;
	const scratch = document.createElement('div');
	let whole = '';
	plan.caretCharOffset = _blockUsesRawEditor(raw, plan.referenceIndex) ? at : Infinity;
	for (const mark of _blockUsesRawEditor(raw, plan.referenceIndex) ? [] : ['', '\uE0A1', '\u2E3A']) {
		scratch.innerHTML = mark ? renderBlock(raw.slice(0, at) + mark + raw.slice(at), plan.referenceIndex) : caretBlock.rendered;
		_rapierNormalizeReadProjectionText(scratch);
		const words = String(scratch.textContent || ''), found = mark ? words.indexOf(mark) : -1;
		if (!mark) whole = words;
		else if (found >= 0 && words.slice(0, found) + words.slice(found + mark.length) === whole) { plan.caretCharOffset = found; break; }
	}
	plan.blocksAfter = plan.blocks.map(_rapierHistoryBlock);
	return plan;
}

async function _rapierPreparePastePlan(plan, job) {
	if (!plan) return null;
	const fragment = document.createDocumentFragment();
	let sliceStarted = _rapierNow();
	const head = _rapierProjectionHeadCount(plan.blocks);
	for (let index = 0; index < plan.blocks.length; index++) {
		const block = plan.blocks[index], wanted = index < head || index === plan.caretIndex;
		block.rendered = wanted ? renderBlock(block.raw, plan.referenceIndex) : null;
		const node = makeBlockEl(block, {deferLedger: true, unrendered: !wanted,
			projection: wanted ? {raw: block.raw, html: block.rendered, state: _rapierReadRenderState(plan.referenceIndex)} : null});
		node._rapierBlockRaw = block.raw;
		fragment.appendChild(node);
		if ((index & 7) === 7 && _rapierNow() - sliceStarted >= 8) {
			await _rapierYieldUserVisibleWork();
			if ((job && job.cancelled) || !_rapierPasteContextIsCurrent(plan.context)) return null;
			sliceStarted = _rapierNow();
		}
	}
	const renderState = _rapierReadRenderState(plan.referenceIndex);
	if (Array.from(fragment.children).some(wrapper => {
		const read = wrapper.querySelector(':scope > .block-read');
		return read && !_rapierReadRenderStateIsCurrent(read._rapierProjectionRenderState, plan.referenceIndex);
	})) _rapierRefreshPreparedReadProjections(fragment, plan.referenceIndex, renderState);
	const caretBlock = plan.blocks[plan.caretIndex], raw = String(caretBlock.raw || ''), at = raw.startsWith(plan.caretRaw) ? plan.caretRaw.length : raw.length;
	const scratch = document.createElement('div');
	let whole = '';
	plan.caretCharOffset = _blockUsesRawEditor(raw, plan.referenceIndex) ? at : Infinity;
	for (const mark of _blockUsesRawEditor(raw, plan.referenceIndex) ? [] : ['', '\uE0A1', '\u2E3A']) {
		scratch.innerHTML = mark ? renderBlock(raw.slice(0, at) + mark + raw.slice(at), plan.referenceIndex) : caretBlock.rendered;
		_rapierNormalizeReadProjectionText(scratch);
		const words = String(scratch.textContent || ''), found = mark ? words.indexOf(mark) : -1;
		if (!mark) whole = words;
		else if (found >= 0 && words.slice(0, found) + words.slice(found + mark.length) === whole) { plan.caretCharOffset = found; break; }
	}
	plan.blocksAfter = plan.blocks.map(_rapierHistoryBlock);
	fragment._rapierRenderState = renderState;
	plan.fragment = fragment;
	return plan;
}

function _rapierCommitPasteModel(plan) {
	if (!plan || !plan.blocksAfter || !_rapierPasteContextIsCurrent(plan.context)) return false;
	const { context } = plan;
	const oldReferenceRevision = rapier.semantic.referenceRevision;
	const nextIds = new Set(plan.blocks.map(block => block.id));
	const committed = _rapierCommitBlockRangeReceipt(context.startIndex, context.blocksBefore, plan.blocksAfter);
	if (!committed) return false;
	rapier.document.blocks.splice(context.startIndex, context.replaceCount, ...plan.blocks);
	rapier.document.bodySpans?.invalidateFrom(context.startIndex);

	const held = _editorHostEl()?._rapierHeldWord, open = _activeBlockEditContext();
	if (!(held && held.live === true && held.text && held.end != null && held.commit == null && !held.ended && open &&
			context.replaceCount === 1 && open.block.id === context.startBlock.id && plan.blocks[0]?.id === context.startBlock.id)) _clearActiveBlock();
	rapier.identity.nextBlockId = Math.max(rapier.identity.nextBlockId, plan.nextBlockId);
	_reassignOrderForRange(context.startIndex, plan.blocks.length);
	_rapierApplyReferenceIndex(plan.referenceIndex);
	if (committed.transaction && context.selection) _rapierRememberHistoryCaret(context.selection, null);
	plan.blocks.forEach(block => {
		rapier.autosave.dirty.add(block.id);
	});
	context.blocksBefore.forEach(block => {
		if (!nextIds.has(block.id)) {
			rapier.autosave.dirty.delete(block.id);
		}
	});
	_bumpDocGeneration();
	_rapierArmAutosave();
	return {
		nextIds,
		referenceIndexChanged: oldReferenceRevision !== rapier.semantic.referenceRevision,
		guard: Object.freeze(_rapierMutationStamp()),
	};
}


function _rapierFinalizePasteCommit(plan, commit) {
	if (commit.referenceIndexChanged) {
		_rapierRefreshReferenceConsumers(commit.nextIds);
	}
	_notifyHistoryState();
	updateStats();
	_rapierOpenPasteCaret(plan);
}

function _rapierPasteEndsInTable(plan) {
	const block = plan.blocks[plan.caretIndex];
	return rapier.view.mode !== 'source' && !!block && _isTableBlock(block.raw);
}

function _rapierPasteEndsInPicture(plan) {
	const block = plan.blocks[plan.caretIndex];
	return rapier.view.mode !== 'source' && !!block && _rapierPictureOnlyBlock(block);
}

function _rapierOpenPasteCaret(plan) {
	const block = plan.blocks[plan.caretIndex], before = plan.blocks[plan.caretIndex - 1];
	if (before && !plan.caretCharOffset && rapier.view.mode !== 'source' && _rapierPictureOnlyBlock(block) && _rapierBlockHoldsWords(before))
		return _enterBlockEditAtOffset(before.id, Infinity);
	const at = _rapierPasteEndsInPicture(plan) ? rapier.document.blocks.findIndex(row => row.id === block.id) : -1;
	const follower = at >= 0 ? rapier.document.blocks[at + 1] : null;
	if (follower && !_rapierMetadataBlock(follower) && _rapierBlockHoldsWords(follower) && !_rapierPictureOnlyBlock(follower))
		return _enterBlockEditAtOffset(follower.id, 0);
	if (!_rapierPasteEndsInTable(plan)) return _enterBlockEditAtOffset(plan.blocks[plan.caretIndex].id, plan.caretCharOffset);
	const after = plan.blocks[plan.caretIndex + 1];
	if (after) return _enterBlockEditAtOffset(after.id, 0);
	const table = rapier.document.blocks.find(row => row.id === plan.blocks[plan.caretIndex].id);
	return table && _rapierMakeEdgeParagraph(table, true) ? _activeBlockEditContext()?.editDiv : undefined;
}

function _rapierCommitPastePlan(plan) {
	const commit = _rapierCommitPasteModel(plan);
	if (!commit) return false;
	const { context } = plan;
	_spliceBlockDOM(context.startIndex, context.replaceCount, plan.blocks, plan.fragment);
	_rapierFinalizePasteCommit(plan, commit);
	return true;
}

async function _rapierMountPastePlan(plan, isCurrent) {
	if (isCurrent && !isCurrent()) return false;
	const { context } = plan;
	const fragment = plan.fragment;
	if (!fragment) throw new Error('paste projection unavailable');
	if (fragment._rapierRenderState && !_rapierReadRenderStateIsCurrent(fragment._rapierRenderState))
		_rapierRefreshPreparedReadProjections(fragment, rapier.semantic.references, _rapierReadRenderState());
	const host = _editorHostEl(), held = host && host._rapierHeldWord, typing = _activeBlockEditContext(), first = fragment.firstElementChild;
	let kept = null;
	if (held && held.live === true && held.text && held.end != null && held.commit == null && !held.ended && typing && first &&
			context.replaceCount === 1 && typing.block.id === context.startBlock.id && plan.blocks[0]?.id === context.startBlock.id &&
			!/block-wrapper--(?:table|source-edit|math-source)/.test(typing.wrapper.className) && !globalThis.RapierImageFlow?.editSource?.(typing.wrapper)) {
		const edit = typing.editDiv, selection = window.getSelection(), caret = selection && selection.rangeCount ? selection.getRangeAt(0) : null;
		const read = first.querySelector(':scope > .block-read');
		const at = caret && caret.collapsed && edit.contains(caret.startContainer) ? _charOffsetForRangePoint(edit, caret.startContainer, caret.startOffset) : -1;
		const before = at >= 0 ? String(edit.textContent || '').slice(0, at) : null;
		if (read && before != null && before.endsWith(held.text) && String(read.textContent || '').startsWith(before)) {
			const point = _rapierPointForTextOffset(read, at), line = point && (point.node.nodeType === Node.TEXT_NODE ? point.node.parentElement : point.node);
			const lineEl = line && line.closest('p, h1, h2, h3, h4, h5, h6'), words = document.createRange();
			const pathOf = node => { const path = []; for (let step = node; step && step !== edit; step = step.parentNode) path.unshift(Array.prototype.indexOf.call(step.parentNode.childNodes, step)); return path; };
			const draw = (root, node, offset) => {
				const rest = document.createRange();
				rest.setStart(node, offset); rest.setEnd(root, root.childNodes.length); rest.deleteContents();
				const into = document.createRange();
				into.setStart(node, offset); into.insertNode(words.cloneContents());
			};
			try {
				if (lineEl && lineEl.parentElement === read && !String(lineEl.nextSibling?.textContent || '').trim()) {
					words.setStart(point.node, point.offset); words.setEnd(lineEl, lineEl.childNodes.length);
					const copy = edit.cloneNode(true), path = pathOf(caret.startContainer);
					const node = path.reduce((step, index) => step && step.childNodes[index], copy);
					if (node) {
						draw(copy, node, caret.startOffset);
						if (_rapierLiveEditRaw(copy, typing.wrapper) === String(plan.blocks[0].raw || '')) {
							draw(edit, caret.startContainer, caret.startOffset);
							kept = typing;
						}
					}
				}
			} catch (_) { kept = null; }
		}
	}
	if (held && !kept) held.live = false;
	if (!kept) _clearActiveBlock();
	const splice = kept
		? { container: document.getElementById('editor-blocks'), ref: _blockWrapperChildren(document.getElementById('editor-blocks'))[context.startIndex + 1] || null }
		: _beginBlockDOMSplice(context.startIndex, context.replaceCount);
	if (!splice || !splice.container) throw new Error('editor projection unavailable');
	let tail = [];
	if (kept) {
		const { wrapper, editDiv } = kept, block = plan.blocks[0];
		first.remove();
		if (typeof wrapper._rapierBindBlock === 'function') wrapper._rapierBindBlock(block); else wrapper._rapierBlock = block;
		_writeBlockDOM(wrapper, block);
		_rapierWysiwygLedgerPrepare(wrapper, block);
		editDiv._rapierHistoryBaselineRaw = block.raw;
		editDiv._rapierCheckpointFresh = true;
		plan.caretOpen = { editDiv, blockId: block.id };
	} else {
		tail = Array.from(fragment.children).slice(plan.caretIndex);
		if (tail.length) {
			const batch = document.createDocumentFragment();
			tail.forEach(wrapper => batch.appendChild(wrapper));
			splice.container.insertBefore(batch, splice.ref);
			tail.forEach((wrapper, offset) => {
				const block = plan.blocks[plan.caretIndex + offset];
				if (block) _rapierWysiwygLedgerPrepare(wrapper, block);
			});
			const editDiv = _rapierPasteEndsInTable(plan) || _rapierPasteEndsInPicture(plan) ? null
				: _enterBlockEditAtOffset(plan.blocks[plan.caretIndex].id, plan.caretCharOffset);
			plan.caretOpen = editDiv ? { editDiv, blockId: plan.blocks[plan.caretIndex].id } : null;
			splice.ref = tail[0];
		}
	}
	let blockIndex = kept ? 1 : 0;
	let batchCount = 0;
	let unpaintedChars = 0;
	const insertedWrappers = [];
	while (fragment.firstChild) {
		if (fragment._rapierRenderState && !_rapierReadRenderStateIsCurrent(fragment._rapierRenderState))
			_rapierRefreshPreparedReadProjections(fragment, rapier.semantic.references, _rapierReadRenderState());
		const batch = document.createDocumentFragment();
		const wrappers = [];
		let batchChars = 0;
		let group = null;
		while (fragment.firstChild && wrappers.length < 64 &&
				(!wrappers.length || (context.startIndex + blockIndex + wrappers.length) % 64 !== 0) &&
				(!wrappers.length || batchChars < 128 * 1024)) {
			const wrapper = fragment.firstChild;
			wrappers.push(wrapper);
			insertedWrappers.push(wrapper);
			if (wrapper._rapierUnrendered) {
				const band = Math.floor((context.startIndex + blockIndex + wrappers.length - 1) / 64);
				if (!group || group._rapierSleepBand !== band) {
					group = document.createElement('div');
					group.className = 'block-sleep-group';
					group._rapierSleepBand = band;
					batch.appendChild(group);
				}
				group.appendChild(wrapper);
			} else { group = null; batch.appendChild(wrapper); }
			batchChars += String(plan.blocks[blockIndex + wrappers.length - 1]?.raw || '').length;
		}
		splice.container.insertBefore(batch, splice.ref);
		wrappers.forEach((wrapper, offset) => {
			const block = plan.blocks[blockIndex + offset];
			if (block) _rapierWysiwygLedgerPrepare(wrapper, block);
		});
		for (const node of new Set(wrappers.map(wrapper => wrapper.parentElement))) _rapierSleepGroupFit(node);
		_rapierSyncDocumentRhythm(splice.container, null, wrappers);
		blockIndex += wrappers.length;
		batchCount++;
		unpaintedChars += batchChars;
		const paint = batchCount % 8 === 0 || unpaintedChars >= 512 * 1024;
		if (fragment.firstChild || paint) {
			await (paint ? _rapierYieldToPaint() : _rapierYieldUserVisibleWork());
			if (isCurrent && !isCurrent()) return false;
			if (paint) unpaintedChars = 0;
		}
	}

	const placed = insertedWrappers.concat(tail);
	const scope = kept ? null : _rapierBlockSpliceScope([{splice, wrappers: placed, blocks: plan.blocks}]);
	if (scope) scope.rhythmPending = tail.concat(scope.edges);
	for (const current of _rapierBlockDOMSpliceSteps(splice.container, placed, scope)) {
		await _rapierYieldUserVisibleWork();
		if (isCurrent && !isCurrent() || current && !current()) return false;
	}
	await _rapierYieldUserVisibleWork();
	return !isCurrent || isCurrent();
}

async function _rapierCommitPastePlanAsync(plan, job) {
	if (_rapierNotesPart && !_rapierNotesPart.fields.pasteCurrent(job?.notesField, plan?.context)) return false;
	if (job && job.cancelled) return false;
	if (job?.typing) {
		if (!_rapierPasteContextIsCurrent(plan.context)) return false;
		job.flushTyping();
		Object.assign(plan.context, _rapierMutationStamp());
	}
	const commit = _rapierCommitPasteModel(plan);
	if (!commit) return false;
	if (job?.notesField?.kind === 'title') _rapierNotesPart?.fields.titleCommitted(plan);
	if (job) {
		job.committed = true;
		if (job.popup) { const shown = _rapierProgressOpen({label: 'Pasting'}); job.popup.end(); job.popup = shown; }
	}
	const isCurrent = () => _rapierMutationStampIsCurrent(commit.guard);

	let mounted = false;
	if (job) job.mounting = true;
	try {
		mounted = await _rapierMountPastePlan(plan, isCurrent);
	} catch (error) {

		if (isCurrent()) {
			renderAllBlocks();
			mounted = true;
		}
	} finally {
		if (job) job.mounting = false;
		_rapierScheduleRenderWindow();
	}
	if (!mounted || !isCurrent()) {
		if (_rapierMutationStampSharesDocument(commit.guard)) renderAllBlocks();
		return true;
	}
	if (commit.referenceIndexChanged) {
		const refreshed = await _rapierRefreshReferenceConsumersAsync(commit.nextIds, isCurrent);
		if (!refreshed || !isCurrent()) {
			if (_rapierMutationStampSharesDocument(commit.guard)) renderAllBlocks();
			return true;
		}
	}
	if (!isCurrent()) return true;
	if (job?.nativeInput?.fieldGuard) renderAllBlocks({fresh: true});
	_notifyHistoryState();
	updateStats();
	if (!isCurrent()) return true;
	const open = _activeBlockEditContext();
	if (!(plan.caretOpen && open && open.editDiv === plan.caretOpen.editDiv && open.block.id === plan.caretOpen.blockId)) {
		_rapierOpenPasteCaret(plan);
	}
	return true;
}

function _rapierReplaceRangeWithBlocks(range, pastedBlocks) {
	_rapierCheckpointPendingTyping();
	const context = _rapierCapturePasteContext(range);
	const plan = _rapierRenderPastePlan(_rapierBuildPastePlan(context, pastedBlocks));
	return _rapierCommitPastePlan(plan);
}

async function _rapierReplaceRangeWithMarkdown(range, markdown, options = null) {
	const pasted = await splitPastedMarkdownBlocksAsync(markdown, options);
	return _rapierReplaceRangeWithBlocks(range, pasted);
}

async function _rapierRunLargePaste(record, payload, nativeInput = null) {
	let backward = window.getSelection()?.direction === 'backward';
	const {promise: done, resolve: finish} = Promise.withResolvers();
	const job = {
		nativeInput,
		notesField: _rapierNotesPart?.fields.stamp(record) || _rapierNotesPart?.fields.nativeStamp(nativeInput),
		cancelled: false,
		committed: false,
		commitEvent: null,
		busyTimer: 0,
		busyVisible: false,
		done,
		typing: null,
		flushTyping() {
			const pending = job.typing;
			if (!pending) return false;
			if (pending.source !== rapier.document.source || !_rapierMutationStampSharesDocument(pending) ||
					pending.documentRevision !== Number(rapier.revision.settled || 0) ||
					pending.afterHash !== rapier.document.source.rootId) throw new Error('composing word source changed');
			const committed = _rapierCommitSplices(pending.splices, {
				operation: 'document.edit-block', affectedBlockIds: [pending.blockId],
				sourceAlreadyApplied: true, beforeHash: pending.beforeHash,
				sourcePublication: pending.sourcePublication, sourceRootAfter: pending.afterHash,
			});
			if (!committed?.transaction) throw new Error('composing word history could not be committed');
			job.typing = null;
			if (pending.caretBefore) _rapierRememberHistoryCaret(pending.caretBefore, pending.caretAfter || null);
			return true;
		},
	};

	try {
		if (_rapierNotesPart) {
			job.notes = _rapierNotesPart.pending.job(payload);
			if (job.notes && nativeInput) {
				const packet = _rapierNativeInputPacket(nativeInput);
				job.notes = packet ? {..._rapierNotesPart.pending.paste(packet), stamp: _rapierMutationStamp()} : null;
			}
		}
		_rapierSetPasteBusy(job, _rapierPastePayloadWeight(payload) >= _RAPIER_LARGE_PASTE_CHARS);
		if (!nativeInput) _rapierCheckpointPendingTyping();
		if (job.notes) _rapierNotesPart.pending.keep({settle: false});
		await _rapierYieldUserVisibleWork();
		if (job.cancelled) return false;

		const titlePaste = job.notesField?.kind === 'title';
		const emptyReplacement = nativeInput?.packet?.replaceWithEmpty === true;
		const titleText = titlePaste ? await _rapierNotesPart.fields.titleText(payload, job) : null;
		const resolved = emptyReplacement ? {markdown: '', plainText: true} : titlePaste ? (titleText.text !== '' || titleText.body?.length ? {markdown: titleText.text, plainText: true} : null) : await _rapierResolveLargePastePayload(payload, job);
		if (!resolved) throw new Error('clipboard has no pasteable text');
		const newline = rapier.document.docKind === 'markdown' ? rapier.document.sourceNewline || '\n' : '\n';
		const ending = text => newline === '\n' ? text : String(text || '').replace(/\r\n?|\n/g, newline);
		const content = resolved.text || resolved;
		await _rapierYieldUserVisibleWork();
		if (job.cancelled) return false;

		const pasted = titlePaste ? null : emptyReplacement ? [{raw: '', type: 'paragraph'}] : await splitPastedMarkdownBlocksAsync(
			ending(content.markdown), { plainText: content.plainText });
		if (pasted && content.plainText && newline !== '\n') {
			for (const block of pasted) {
				block.raw = ending(block.raw);
				if (typeof block.leading === 'string') block.leading = ending(block.leading);
			}
			for (const edge of ['_rapierPrefix', '_rapierTail']) if (typeof pasted[edge] === 'string') pasted[edge] = ending(pasted[edge]);
		}
		const cells = resolved.text ? await splitPastedMarkdownBlocksAsync(ending(resolved.markdown), { plainText: false }) : null;
		if (job.cancelled) return false;
		let plan, cellsPlan;
		for (let attempt = 0; ; attempt++) {
			if (attempt > 5) throw new Error('paste target changed');
			const composing = _editorHostEl()?._rapierHeldWord;
			for (let waited = 0; composing && composing.text && composing.end == null && _rapierNow() - (composing.at || 0) < 300 && waited < 40; waited++) {
				await new Promise(resume => setTimeout(resume, 50));
				if (job.cancelled) return false;
			}
			let context, titleRange;
			if (nativeInput) {
				if (!_rapierNativeInputIsCurrent(nativeInput)) throw new Error('native input target changed');
				context = nativeInput.context;
				titleRange = _rapierNotesPart?.fields.nativeRange(nativeInput);
			} else {
				const typing = _activeBlockEditContext();
				if (typing && !rapier.composition.block) _rapierCheckpointEdit(typing.editDiv);
				const word = _editorHostEl()?._rapierHeldWord, last = rapier.undo.branch[rapier.undo.cursor - 1];
				const row = word && word.text && typing ? job.typing?.blockId === typing.block.id ? job.typing.row
					: last && (last.transaction?.affectedBlockIds || [])[0] === typing.block.id ? last.splices?.[0] : null : null;
				const folded = row && _rapierPrefixSuffixDiff(String(row.removed || ''), String(row.inserted || ''));
				const ends = folded ? folded.pos + folded.inserted.length : -1;
				if (folded && String(row.inserted).slice(ends - word.text.length, ends) === word.text) { word.folded = word.text; word.end = Number(row.pos) + ends; }
				let target = record.leading === 'block' ? _rapierLeadingBlockTarget(record) : _rapierRestorePasteTarget(record, backward);
				const moved = !target && typing && typing.block.id === record.target.startBlockId
					? _rapierCaptureStableTargetRecord(_rapierCurrentSelectionTarget()) : null;
				if (moved && moved.target.kind === 'block-range' && moved.target.startBlockId === typing.block.id) {
					record = moved;
					backward = window.getSelection()?.direction === 'backward';
					target = _rapierRestorePasteTarget(record, backward);
				}
				if (!target) throw new Error('paste target changed');
				if (record.leading === 'picture') target.range = _rapierLeadingPasteRange(record, target.range);
				context = record.leading === 'block' ? _rapierBeforeBlockPasteContext(target.block, target.range) : _rapierCapturePasteContext(target.range);
				if (!context) throw new Error('paste target changed');
				titleRange = target.range;
			}
			if (_rapierNotesPart && !_rapierNotesPart.fields.pasteCurrent(job.notesField, context)) throw new Error('notes field changed');
			plan = titlePaste ? nativeInput
				? _rapierNotesPart.fields.titlePlanFromParts(context, _rapierNotesPart.fields.nativeParts(nativeInput), titleText, null, emptyReplacement)
				: _rapierNotesPart.fields.titlePlan(context, titleRange, titleText) : _rapierBuildPastePlan(context, pasted);
			if (!plan) throw new Error('paste could not be prepared');
			cellsPlan = cells && _rapierBuildPastePlan(context, cells);
			if (nativeInput?.window) _rapierIncludeCompositionWindow(plan, nativeInput.window);

			await _rapierYieldUserVisibleWork();
			const prepared = await _rapierPreparePastePlan(plan, job);
			if (prepared && titlePaste && Number.isFinite(plan.titleCaretOffset) && !_blockUsesRawEditor(prepared.blocks[0].raw)) prepared.caretCharOffset = plan.titleCaretOffset;
			if (job.cancelled) return false;
			const typed = _activeBlockEditContext();
			if (prepared && (nativeInput || !(typed && typed.editDiv._rapierCheckpointFresh === false)) &&
					await _rapierCommitPastePlanAsync(prepared, job)) break;
			if (nativeInput) throw new Error('native input is still uncommitted');
			if (job.committed) throw new Error('paste target changed');
		}
		if (cellsPlan) _rapierPastePart?.cellsAsTable(plan, cellsPlan);
		srAnnounce('Paste complete.');
		return true;
	} catch (error) {
		if (!job.cancelled) {
			const message = String(error && error.message || '');
			const named = _rapierPasteRefusalWords(message);
			showToast(job.committed
				? 'Pasted. Reopen if something’s missing.'
				: named
					? named
					: nativeInput ? 'Finish the word, then try again.'
						: 'Couldn’t paste. Nothing changed.', 'error');
		}
		return job.committed;
	} finally {
		try {
			if (!nativeInput && _rapierEditingRuntime.pasteJob === job && !job.committed) _rapierCheckpointPendingTyping();
			job.flushTyping();
		} finally {
			if (nativeInput) {
				nativeInput.running = false;
				if (job.committed && _rapierEditingRuntime.nativeInput === nativeInput) {
					_rapierEditingRuntime.nativeInput = null;
					if (nativeInput.visit === nativeInput.editDiv._rapierInputVisit) nativeInput.editDiv._rapierComposeStart = null;
				}
			}
			if (!job.typing) _rapierClearPasteBusy(job);
			finish();
		}
		if (job.cancelled && !job.committed) showToast('Paste canceled', 'info');
		if (job.queued?.length) await _rapierDrainQueuedPastes(job.queued, !job.cancelled && Boolean(_rapierPastePart));
	}
}

async function _rapierRunLargeSourcePaste(event, payload, sourceTextarea) {
	event.preventDefault();
	if (_rapierReadOnlyBlocked()) return true;
	if (_rapierMutationBarrierActive() || rapier.composition.block || rapier.composition.source) {
		showToast('Still working. Try again.', 'info');
		return true;
	}
	_rapierHeavyRuntime.restoreSelection();
	const guard = Object.freeze({
		..._rapierMutationStamp(),
		docKind: String(rapier.document.docKind || ''),
		mode: String(rapier.view.mode || ''),
		selectionStart: sourceTextarea.selectionStart,
		selectionEnd: sourceTextarea.selectionEnd,
		windowPrefixLength: _rapierHeavyWindowed() ? _rapierHeavyRuntime.window.startChar : -1,
	});
	const {promise: done, resolve: finish} = Promise.withResolvers();
	const job = {
		cancelled: false, committed: false, commitEvent: null,
		busyTimer: 0, busyVisible: false, done,
	};
	try {
		_rapierSetPasteBusy(job, true);
		await _rapierYieldUserVisibleWork();
		if (job.cancelled) return false;
		let inserted = '', plainStep = '';
		if (rapier.document.docKind !== 'markdown') {
			inserted = await _rapierResolveLargeFlatPastePayload(payload, job);
		} else {
			const before = sourceTextarea.value.slice(0, sourceTextarea.selectionStart);
			const content = await _rapierResolveLargePastePayload({...payload, insideCode: _rapierPasteInsideFence(before)}, job);
			inserted = !content ? '' : content.fenced || content.kind === 'html'
				? _rapierPasteOnOwnLines(String(content.markdown || ''), before, sourceTextarea.value.slice(sourceTextarea.selectionEnd), content.kind === 'html')
				: String(content.markdown || '');
			if (content?.text) plainStep = String(content.text.markdown || '');
		}
		if (!inserted || job.cancelled) return false;
		if (plainStep === inserted) plainStep = '';

		const current = () => _rapierMutationStampIsCurrent(guard) &&
			guard.docKind === String(rapier.document.docKind || '') &&
			guard.mode === String(rapier.view.mode || '') &&
			guard.selectionStart === sourceTextarea.selectionStart &&
			guard.selectionEnd === sourceTextarea.selectionEnd &&
			guard.windowPrefixLength === (_rapierHeavyWindowed() ? _rapierHeavyRuntime.window.startChar : -1);
		if (!current()) throw new Error('paste target changed');

		if (plainStep) {
			_rapierValidateSourceInsertion(
				sourceTextarea, plainStep, guard.selectionStart, guard.selectionEnd
			);
		}
		_rapierValidateSourceInsertion(
			sourceTextarea, inserted, guard.selectionStart, guard.selectionEnd
		);
		await _rapierYieldUserVisibleWork();
		if (job.cancelled || !current()) throw new Error('paste target changed');

		let replaceStart = guard.selectionStart, replaceEnd = guard.selectionEnd;
		if (plainStep) {
			rapier.undo.flushTypingBurst?.();
			const genFirst = Number(rapier.revision?.generation || 0);
			const firstBefore = new InputEvent('beforeinput', {
				bubbles: true, cancelable: true, inputType: 'insertFromPaste', data: plainStep,
			});
			job.commitEvent = firstBefore;
			let firstAccepted = false;
			try { firstAccepted = sourceTextarea.dispatchEvent(firstBefore); }
			finally { job.commitEvent = null; }
			if (!firstAccepted) {
				job.committed = Number(rapier.revision?.generation || 0) !== genFirst;
				if (job.committed && typeof _rapierReplaceCanonicalSourceRange === 'function') {
					const curEnd = _rapierHeavyRuntime.selection(sourceTextarea).end;
					const plainLen = plainStep.replace(/\r\n?/g, '\n').length;
					_rapierReplaceCanonicalSourceRange(Math.max(0, curEnd - plainLen), curEnd, inserted, 'forward');
					const step = rapier.undo.branch?.[rapier.undo.cursor - 1];
					showToast('Pasted as a table', 'info', {label: 'Undo', fn: () => rapier.undo.branch?.[rapier.undo.cursor - 1] === step && rapierUndo()});
				}
				return job.committed;
			}
			sourceTextarea.setRangeText(plainStep, replaceStart, replaceEnd, 'end');
			sourceTextarea.dispatchEvent(new InputEvent('input', {
				bubbles: true, inputType: 'insertFromPaste', data: plainStep,
			}));
			rapier.undo.flushTypingBurst?.();
			replaceEnd = sourceTextarea.selectionEnd;
			sourceTextarea.setSelectionRange(replaceStart, replaceEnd);
		}

		const generationBefore = Number(rapier.revision?.generation || 0);
		const beforeInput = new InputEvent('beforeinput', {
			bubbles: true, cancelable: true, inputType: 'insertFromPaste', data: inserted,
		});
		job.commitEvent = beforeInput;
		let inputAccepted = false;
		try { inputAccepted = sourceTextarea.dispatchEvent(beforeInput); }
		finally { job.commitEvent = null; }
		if (!inputAccepted) {
			job.committed = Boolean(plainStep) || Number(rapier.revision?.generation || 0) !== generationBefore;
			return job.committed;
		}
		sourceTextarea.setRangeText(inserted, replaceStart, replaceEnd, 'end');
		sourceTextarea.dispatchEvent(new InputEvent('input', {
			bubbles: true, inputType: 'insertFromPaste', data: inserted,
		}));
		rapier.undo.flushTypingBurst();
		job.committed = true;
		if (plainStep) {
			const step = rapier.undo.branch?.[rapier.undo.cursor - 1];
			showToast('Pasted as a table', 'info', {label: 'Undo', fn: () => rapier.undo.branch?.[rapier.undo.cursor - 1] === step && rapierUndo()});
		}
		_rapierPastePart?.foldPictures(sourceTextarea, inserted);
		srAnnounce('Paste complete.');
		return true;
	} catch (error) {
		if (!job.cancelled) {
			const message = String(error && error.message || '');
			const named = _rapierPasteRefusalWords(message);
			showToast(named || 'Couldn’t paste. Nothing changed.', 'error');
		}
		return job.committed;
	} finally {
		try { _rapierClearPasteBusy(job); }
		finally { finish(); }
		if (job.cancelled && !job.committed) showToast('Paste canceled', 'info');
	}
}

let _rapierCopied = new Map();
for (const name of ['copy', 'cut']) window.addEventListener(name, ({clipboardData}) => {
	if (!clipboardData) return;
	_rapierCopied = new Map();
	for (const type of ['text/html', 'text/markdown', 'text/plain']) {
		const given = clipboardData.getData(type);
		if (!given.includes('data:image/')) continue;
		const told = RapierWordRecord.picturesWrittenNow(given, url => {
			let clean;
			try {
				const given = globalThis.RapierImageAssets.decodeDataImage(url), placed = RapierPicturePlace.withoutLocation(given), small = RapierPicturePlace.withoutPreview(placed?.bytes || given);
				clean = {bytes: small.bytes, removed: placed?.removed || small.removed};
			} catch (_) { return url; }
			return clean.removed ? url.slice(0, url.indexOf(',') + 1) + RapierBundleIO.toBase64(clean.bytes) : url;
		});
		if (told !== given) { clipboardData.setData(type, told); _rapierCopied.set(told, given); }
	}
});
_rapierPastePart = Object.freeze({
	copied: text => _rapierCopied.get(text),
	htmlIntoSource: _rapierPasteHtmlIntoSource,
	foldPictures: _rapierFoldPastedPictures,
	resolvePayload: _rapierResolveRichPastePayload,
	resolveLargePayload: _rapierResolveRichLargePastePayload,
	resolveFlatHtml: _rapierResolveHtmlFlatPastePayload,
	cellsAsTable: _rapierPastedCellsAsTable,
	noteTableArrival: _rapierTableHtmlPaste,
	pasteIntoTable(editDiv, payload) {
		const grid = _rapierTabularPasteGrid(payload);
		return !!(grid && _rapierPasteGridIntoTable(editDiv, grid)) || _rapierPasteTableBelow(editDiv, payload);
	},
	pasteRasterIntoSource: _pasteRasterIntoSource,
	pastePicture: _rapierPastePicture,
	readRange: _clipboardReadRange,
	captureContext: _rapierCapturePasteContext,
	contextIsCurrent: _rapierPasteContextIsCurrent,
	buildPlan: _rapierBuildPastePlan,
	replaceRangeWithMarkdown: _rapierReplaceRangeWithMarkdown,
	runLargePaste: _rapierRunLargePaste,
	runLargeSourcePaste: _rapierRunLargeSourcePaste,
});

function _rapierIncludeCompositionWindow(plan, pending) {
	const context = plan.context;
	const rows = rapier.document.blocks.slice(pending.startIndex, pending.startIndex + pending.blockIds.length);
	const local = context.startIndex - pending.startIndex;
	if (rapier.document.source.rootId !== pending.sourceRoot || rows.length !== pending.blockIds.length ||
			rows.some((row, index) => row.id !== pending.blockIds[index]) || local < 0 || local + context.replaceCount > rows.length) {
		throw new Error('composing selection source changed');
	}
	const before = rows.slice(0, local).filter(row => row.raw),
		after = rows.slice(local + context.replaceCount).filter(row => row.raw);
	plan.blocks = [...before, ...plan.blocks, ...after];
	plan.caretIndex += before.length;
	plan.context = { ...context, startIndex: pending.startIndex, replaceCount: rows.length,
		blocksBefore: pending.blocksBefore, provisionalBefore: rows.map(_rapierHistoryBlock), selection: pending.selection };
}

async function _rapierRefreshReferenceConsumersAsync(excludedIds, isCurrent = null) {
	if (isCurrent && !isCurrent()) return false;
	const excluded = excludedIds instanceof Set ? excludedIds : new Set();
	const delta = rapier.semantic.referenceDelta;
	const container = document.getElementById('editor-blocks');
	const wrappers = new Map(_blockWrapperChildren(container).map(wrapper => [
		Number(wrapper.dataset.blockId), wrapper,
	]));
	let anchorsChanged = false;
	let sliceStarted = _rapierNow();
	let visited = 0;
	for (let index = 0; index < rapier.document.blocks.length; index++) {
		const block = rapier.document.blocks[index];
		if (excluded.has(block.id)) {
			_rapierProjectionRefreshRuntime.pending.delete(block.id);
			continue;
		}
		if (!_rapierBlockNeedsReferenceRefresh(block, delta)) continue;
		visited++;
		block.rendered = null;
		const wrapper = wrappers.get(block.id);
		if (wrapper && !wrapper._rapierUnrendered) {
			if (_rapierProjectionRefreshBlocked(wrapper)) _rapierDeferProjectionRefresh(block.id);
			else anchorsChanged = _writeBlockDOM(
				wrapper, block, { deferHeadingSlugs: true, preserveReadState: true }) || anchorsChanged;
		}
		if ((visited & 31) === 31 && _rapierNow() - sliceStarted >= 10) {
			await _rapierYieldUserVisibleWork();
			if (isCurrent && !isCurrent()) return false;
			sliceStarted = _rapierNow();
		}
	}
	assignHeadingSlugs();
	_rapierScheduleDeferredProjectionRefresh();
	return true;
}
