// SPDX-License-Identifier: MIT
import {typography} from '../spec/md-marks.mjs';
const RAPIER_SANITIZE_FORBID_TAGS = Object.freeze(['form', 'style', 'dialog', 'template', 'iframe']);
const RAPIER_SANITIZE_FORBID_ATTR = Object.freeze(['action', 'formaction', 'form', 'for', 'command', 'commandfor', 'popover', 'popovertarget', 'popovertargetaction']);
const RAPIER_SANITIZE_PROFILES = Object.freeze({
	htmlTags: Object.freeze('a abbr acronym address area article aside audio b bdi bdo big blink blockquote body br button canvas caption center cite code col colgroup content data datalist dd decorator del details dfn dialog dir div dl dt element em fieldset figcaption figure font footer form h1 h2 h3 h4 h5 h6 head header hgroup hr html i img input ins kbd label legend li main map mark marquee menu menuitem meter nav nobr ol optgroup option output p picture pre progress q rp rt ruby s samp search section select shadow slot small source spacer span strike strong style sub summary sup table tbody td template textarea tfoot th thead time tr track tt u ul var video wbr'.split(' ')),
	svgTags: Object.freeze('svg a altglyph altglyphdef altglyphitem animatecolor animatemotion animatetransform circle clippath defs desc ellipse filter font g glyph glyphref hkern image line lineargradient marker mask metadata mpath path pattern polygon polyline radialgradient rect stop style switch symbol text textpath title tref tspan view vkern'.split(' ')),
	mathTags: Object.freeze('math menclose merror mfenced mfrac mglyph mi mlabeledtr mmultiscripts mn mo mover mpadded mphantom mroot mrow ms mspace msqrt mstyle msub msup msubsup mtable mtd mtext mtr munder munderover mprescripts'.split(' ')),
	htmlAttributes: Object.freeze('accept action align alt autocapitalize autocomplete autopictureinpicture autoplay background bgcolor border capture cellpadding cellspacing checked cite class clear color cols colspan command commandfor controls controlslist coords crossorigin datetime decoding default dir disabled disablepictureinpicture disableremoteplayback download draggable enctype enterkeyhint exportparts face for headers height hidden high href hreflang id inert inputmode integrity ismap kind label lang list loading loop low max maxlength media method min minlength multiple muted name nonce noshade novalidate nowrap open optimum part pattern placeholder playsinline popover popovertarget popovertargetaction poster preload pubdate radiogroup readonly rel required rev reversed role rows rowspan spellcheck scope selected shape size sizes slot span srclang start src srcset step style summary tabindex title translate type usemap valign value width wrap xmlns'.split(' ')),
	svgAttributes: Object.freeze('accent-height accumulate additive alignment-baseline amplitude ascent attributename attributetype azimuth basefrequency baseline-shift begin bias by class clip clippathunits clip-path clip-rule color color-interpolation color-interpolation-filters color-profile color-rendering cx cy d dx dy diffuseconstant direction display divisor dominant-baseline dur edgemode elevation end exponent fill fill-opacity fill-rule filter filterunits flood-color flood-opacity font-family font-size font-size-adjust font-stretch font-style font-variant font-weight fx fy g1 g2 glyph-name glyphref gradientunits gradienttransform height href id image-rendering in in2 intercept k k1 k2 k3 k4 kerning keypoints keysplines keytimes lang lengthadjust letter-spacing kernelmatrix kernelunitlength lighting-color local marker-end marker-mid marker-start markerheight markerunits markerwidth maskcontentunits maskunits max mask mask-type media method mode min name numoctaves offset operator opacity order orient orientation origin overflow paint-order path pathlength patterncontentunits patterntransform patternunits pointer-events points preservealpha preserveaspectratio primitiveunits r rx ry radius refx refy repeatcount repeatdur restart result rotate scale seed shape-rendering slope specularconstant specularexponent spreadmethod startoffset stddeviation stitchtiles stop-color stop-opacity stroke-dasharray stroke-dashoffset stroke-linecap stroke-linejoin stroke-miterlimit stroke-opacity stroke stroke-width style surfacescale systemlanguage tabindex tablevalues targetx targety transform transform-origin text-anchor text-decoration text-orientation text-rendering textlength type u1 u2 unicode values vector-effect viewbox visibility version vert-adv-y vert-origin-x vert-origin-y width word-spacing wrap writing-mode xchannelselector ychannelselector x x1 x2 xmlns y y1 y2 z zoomandpan'.split(' ')),
	mathAttributes: Object.freeze('accent accentunder align bevelled close columnalign columnlines columnspacing columnspan denomalign depth dir display displaystyle encoding fence frame height href id largeop length linethickness lquote lspace mathbackground mathcolor mathsize mathvariant maxsize minsize movablelimits notation numalign open rowalign rowlines rowspacing rowspan rspace rquote scriptlevel scriptminsize scriptsizemultiplier selection separator separators stretchy subscriptshift supscriptshift symmetric voffset width xmlns'.split(' ')),
	xmlAttributes: Object.freeze('xlink:href xml:id xlink:title xml:space xmlns:xlink'.split(' ')),
});
const RAPIER_SANITIZE_DROP_CONTENTS = Object.freeze('annotation-xml.audio.colgroup.desc.foreignobject.head.iframe.math.mi.mn.mo.ms.mtext.noembed.noframes.noscript.plaintext.script.selectedcontent.style.svg.template.thead.title.video.xmp'.split('.'));
function _rapierSanitizeProfile(...kinds) {
	return {ALLOWED_TAGS: Object.freeze(['#text', ...new Set(kinds.flatMap(kind => RAPIER_SANITIZE_PROFILES[kind + 'Tags']))]),
		ALLOWED_ATTR: Object.freeze([...new Set(kinds.flatMap(kind => RAPIER_SANITIZE_PROFILES[kind + 'Attributes']).concat(kinds.some(kind => kind !== 'html') ? RAPIER_SANITIZE_PROFILES.xmlAttributes : []))]),
		FORBID_CONTENTS: RAPIER_SANITIZE_DROP_CONTENTS};
}
const RAPIER_SANITIZE_OPTIONS = Object.freeze({
	render: Object.freeze({
		..._rapierSanitizeProfile('html', 'svg', 'math'),
		FORBID_TAGS: RAPIER_SANITIZE_FORBID_TAGS,
		FORBID_ATTR: RAPIER_SANITIZE_FORBID_ATTR,
	}),
	paste: Object.freeze({
		..._rapierSanitizeProfile('html'),
		FORBID_TAGS: RAPIER_SANITIZE_FORBID_TAGS,
		FORBID_ATTR: RAPIER_SANITIZE_FORBID_ATTR,
	}),
	diagram: Object.freeze({
		..._rapierSanitizeProfile('html', 'svg'),
		FORBID_TAGS: Object.freeze(['form', 'dialog', 'template', 'iframe', 'script', 'foreignobject']),
		FORBID_ATTR: RAPIER_SANITIZE_FORBID_ATTR,
	}),
});

const DIAGRAM_LABEL_HTML = new Set('div span p br strong em b i s u del code sub sup'.split(' '));
const DIAGRAM_LABEL_MATH = new Set(('math mrow mi mn mo mtext mspace ms msub msup msubsup mfrac msqrt mroot mstyle merror '
	+ 'mpadded mphantom mfenced menclose munder mover munderover mtable mtr mtd mlabeledtr mmultiscripts mprescripts none semantics').split(' '));
const DIAGRAM_LABEL_MATH_ATTRIBUTES = new Set(('display mathvariant mathsize mathcolor mathbackground dir accent accentunder '
	+ 'columnalign columnlines columnspacing columnspan columnwidth depth displaystyle equalcolumns equalrows fence frame framespacing '
	+ 'height largeop linebreak linethickness lspace maxsize minsize movablelimits notation rowalign rowlines rowspacing rowspan rspace '
	+ 'scriptlevel scriptminsize scriptsizemultiplier separator stretchy subscriptshift superscriptshift valign voffset width').split(' '));
const DIAGRAM_LABEL_CLASSES = new Set('nodeLabel edgeLabel labelBkg markdown-node-label katex messageText'.split(' '));
const DIAGRAM_LABEL_CSS = new Set(('color fill stroke background-color font-family font-size font-style font-weight font-variant '
	+ 'font-variant-ligatures font-feature-settings line-height letter-spacing word-spacing text-align vertical-align white-space '
	+ 'word-break overflow-wrap text-wrap text-transform text-decoration text-decoration-line text-decoration-style text-decoration-color '
	+ 'text-decoration-thickness text-underline-offset align-items align-content justify-content justify-items flex-direction flex-wrap '
	+ 'width height min-width min-height max-width max-height margin margin-top margin-right margin-bottom margin-left '
	+ 'padding padding-top padding-right padding-bottom padding-left').split(' '));
const DOCUMENT_STYLE_PROPERTIES = new Set([...DIAGRAM_LABEL_CSS, ...('background display visibility opacity '
	+ 'border border-top border-right border-bottom border-left border-color border-style border-width border-collapse border-spacing '
	+ 'border-top-color border-right-color border-bottom-color border-left-color border-top-width border-right-width border-bottom-width border-left-width '
	+ 'table-layout caption-side empty-cells list-style-type list-style-position direction unicode-bidi hyphens page-break-before '
	+ 'stroke-width stroke-opacity stroke-dasharray stroke-dashoffset stroke-linecap stroke-linejoin stroke-miterlimit '
	+ 'fill-opacity fill-rule clip-rule clip-path filter stop-color stop-opacity text-anchor dominant-baseline alignment-baseline '
	+ 'paint-order vector-effect shape-rendering color-interpolation color-interpolation-filters').split(' ')]);

const INLINE_TAGS = new Set('a abbr b bdi bdo big cite code data del dfn em font i ins kbd mark q s samp small span strike strong sub sup time tt u var'.split(' '));
const FLOW_TAGS = new Set(('div p blockquote section article aside header footer main nav figure figcaption li ul ol dl dt dd pre '
	+ 'h1 h2 h3 h4 h5 h6 details summary address center label').split(' '));
const INLINE_EDGE = /^(?:padding(?:-top|-bottom)?|border(?:-top|-bottom)?(?:-width)?)$/;
function inlineEdgeSmall(body) {
	if (/\b(?:calc|min|max|clamp|var|env|attr)\s*\(/i.test(body)) return false;
	return body.replace(/[a-z-]+\([^()]*\)/gi, ' ').trim().split(/\s+/).every(word => {
		if (!/^[-+]?[\d.]/.test(word)) return word.toLowerCase() !== 'thick';
		if (/^0*\.?0+[a-z%]*$/i.test(word)) return true;
		const size = Number.parseFloat(word), unit = word.replace(/^[\d.]+/, '').toLowerCase();
		return /^[\d.]+[a-z]+$/i.test(word) && (unit === 'px' ? size <= 4 : unit === 'pt' ? size <= 3 : /^r?em$/.test(unit) && size <= .25);
	});
}

function lineHeld(tag, size, line) {
	const pixels = length => {
		const at = /^([\d.]+)(px|pt|r?em|%)$/i.exec(length);
		return at ? at[1] * {px: 1, pt: 4 / 3, em: 16, rem: 16, '%': .16}[at[2].toLowerCase()] : /^(?:x{0,2}-?small|medium|large|x-large|smaller|larger)$/i.test(length) ? 16 : NaN;
	};
	const letters = pixels(size), large = !!size && !(letters <= 28);
	if (!large && INLINE_TAGS.has(tag) || letters === 0 || /^(?:normal|max\(1em,.*)$/i.test(line)) return line;
	const near = /^([\d.]+)(em|%)?$/i.exec(line), points = /^[\d.]+(?:px|pt)$/i.test(line) ? pixels(line) : NaN;
	if (near && near[1] >= (near[2] === '%' ? 80 : .8) || points >= letters) return line;
	if (points < letters) return 'normal';
	if (line && !near && !/^(?:inherit|unset|revert)/i.test(line)) return 'max(1em,' + line + ')';
	return large && !/^(?:p|blockquote|[uo]l|li|h[1-6]|span)$/.test(tag) ? 'max(1em,1lh)' : '';
}
function cleanDocumentStyle(tag, value, context, classes = '', laidOut = false) {
	if (context === 'raw' && tag === 'span') return typography.style(typography.parseStyle(value));
	const names = classes.split(/\s+/), diagram = tag === 'svg' && names.includes('pele') &&
		(context === 'diagram' || ['render', 'export', 'source'].includes(context) && names.includes('rapier-diagram'));
	const kept = [];
	const inline = INLINE_TAGS.has(tag) && !/(?:^|;)\s*display\s*:\s*(?!inline\s*(?:;|$))/i.test(value);
	let start = 0, quote = '', depth = 0, size = '', line = '', lineForced = '';
	const take = end => {
		const part = value.slice(start, end), colon = part.indexOf(':');
		if (colon < 0) return;
		const property = part.slice(0, colon).trim().toLowerCase(), body = part.slice(colon + 1).trim();
		const diagramProperty = diagram && /^--(?:_[a-z0-9_-]+|pele-[a-z0-9-]+)$/.test(property);
		if (!DOCUMENT_STYLE_PROPERTIES.has(property) && !/^--md-[a-z0-9-]+$/.test(property) && !diagramProperty && !(diagram && property === 'font')) return;
		if (!body || /[\u0000-\u0008\u000b\u000e-\u001f{}@]|\/\*|\*\//.test(body) ||
			/["'\\]/.test(body.replace(/"(?:[^"\\\n\r\f]|\\["\\])*"|'(?:[^'\\\n\r\f]|\\['\\])*'/g, ''))) return;
		const flow = FLOW_TAGS.has(tag) || INLINE_TAGS.has(tag);
		if (!diagram && /^margin(?:-|$)/.test(property) && /(?:^|[^a-z0-9_-])-(?:[\d.]|[a-z(])|\b(?:var|calc|min|max|clamp|env)\s*\(/i.test(body)) return;
		if (inline && INLINE_EDGE.test(property) && !inlineEdgeSmall(body)) return;
		if (flow && (property === 'max-height' || property === 'filter' && /\b(?:drop-shadow|blur)\s*\(/i.test(body))) return;
		const withoutLocal = body.replace(/\burl\(\s*(['"]?)#[a-z0-9_.:-]+\1\s*\)/gi, '');
		if (/(?:url|image|image-set|-webkit-image-set|element|paint|attr|expression)\s*\(/i.test(withoutLocal)) return;
		if (property === 'font-size') size = body;
		const plain = body.replace(/\s*!\s*important$/i, ''), forced = plain === body ? '' : '!important';
		if (flow && !laidOut && property === 'line-height') { line = plain; lineForced = forced; return; }
		if (flow && /^(?:letter|word)-spacing$/.test(property) && /-|\(/.test(plain) && !/^-0?\.0\d*em$/i.test(plain) && !/^max\(-\.(?:1|25)em,/.test(plain)) {
			kept.push(property + ':max(' + (property === 'letter-spacing' ? '-.1em,' : '-.25em,') + plain + ')' + forced);
			return;
		}
		kept.push(flow && property === 'height' ? 'min-height:' + body : part.trim());
	};
	for (let at = 0; at <= value.length; at++) {
		const ch = value[at];
		if (quote) { if (ch === '\\') at++; else if (ch === quote) quote = ''; }
		else if (ch === '"' || ch === "'") quote = ch;
		else if (ch === '(') depth++;
		else if (ch === ')') { if (--depth < 0) return ''; }
		else if ((ch === ';' || at === value.length) && !depth) { take(at); start = at + 1; }
	}
	if (quote || depth) return '';
	if (!laidOut && (FLOW_TAGS.has(tag) || INLINE_TAGS.has(tag)) && (line = lineHeld(tag, size, line))) kept.push('line-height:' + line + lineForced);
	return kept.join(';');
}
const DIAGRAM_LABEL_SVG_NAMESPACE = 'http://www.w3.org/2000/svg';
const DIAGRAM_LABEL_HTML_NAMESPACE = 'http://www.w3.org/1999/xhtml';
const DIAGRAM_LABEL_MATH_NAMESPACE = 'http://www.w3.org/1998/Math/MathML';

const purifyConfigured = new WeakMap();

function _rapierImageDataAttributeAllowed(tag, attribute, value, verify) {
	return (tag === 'img' && attribute === 'src' || tag === 'image' && /^(?:href|xlink:href)$/.test(attribute)
		&& /^data:image\/(?:png|jpeg|webp|jxl);base64,/i.test(value)) && verify(value);
}

function _rapierDangerousSmilAttribute(tag, key, value, allowRemote = true) {
	if (!/^(?:animate|animatecolor|animatemotion|animatetransform|set)$/.test(tag)) return false;
	if (key === 'attributename') {
		const target = String(value || '').trim().split(':').pop();
		return /^(?:href|src|srcset|data|action|formaction|poster|background|codebase|manifest|ping|base|style|on[\w.-]*)$/i.test(target);
	}
	if (/^(?:values|to|from|by)$/.test(key)) {
		for (const part of String(value || '').split(';')) {
			const compact = part.replace(/[\u0000-\u0020\u00a0\u1680\u180e\u2000-\u2029\u205f\u3000]+/g, '');
			if (/^(?:javascript|vbscript|livescript|mocha|data):/i.test(compact)) return true;
			if (!allowRemote && (/^(?:https?:|ftp:|ftps:|wss?:|\/\/)/i.test(compact) || /url\s*\(\s*['"]?\s*(?:https?:|ftp:|ftps:|\/\/)/i.test(part))) return true;
		}
	}
	return false;
}

function _rapierSrcsetUrls(value) {
	return Array.from(String(value || '').matchAll(/[\t\n\f\r ,]*([^\t\n\f\r ]+)(?:(?<!,)[\t\n\f\r ]+(?:\([^)]*\)|[^,(])*)?/g), match => match[1].replace(/,+$/, ''));
}

function _rapierSrcsetAllowed(value, verifyRaster, checkRemote) {
	for (const url of _rapierSrcsetUrls(value)) {
		const compact = url.replace(/[\u0000-\u0020\u00a0\u1680\u180e\u2000-\u2029\u205f\u3000]+/g, '');
		if (!compact) continue;
		if (/^(?:javascript|vbscript|livescript|mocha):/i.test(compact)) return false;
		if (/^data:/i.test(compact)) {
			if (!/^data:image\/(?:png|jpeg|gif|webp|jxl)(?:;charset=[^;,]+)?;base64,/i.test(compact) || !verifyRaster(compact)) return false;
		} else if (checkRemote && checkRemote(url)) return false;
	}
	return true;
}

function prepareMathSource(input, DOMParser) {
	const html = typeof input === 'string';
	const MARK = 'span[data-rapier-math-source],span.math-rendered[data-math-src]';
	let deep = false;
	if (html && input.length > 1024 && typeof DOMParser === 'function') {
		for (let i = 0, d = 0; i < input.length; i++) {
			if (input.charCodeAt(i) !== 60) continue;
			const next = input.charCodeAt(i + 1);
			if (next === 47) { if (d > 0) d--; }
			else if ((next >= 65 && next <= 90) || (next >= 97 && next <= 122)) { if (++d > 160) { deep = true; break; } }
		}
	}
	const hasMath = html ? /data-(?:rapier-math-source|math-src)/i.test(input) : typeof input?.cloneNode === 'function' &&
		!!(input.matches?.(MARK) || input.querySelector?.(MARK));
	if (!hasMath && !deep) return input;
	const root = html ? new DOMParser().parseFromString(
		'<x-turndown id="turndown-root">' + input + '</x-turndown>', 'text/html').getElementById('turndown-root') : input.cloneNode(true);
	if (!hasMath) return root;
	const nodes = Array.from(root.querySelectorAll(MARK));
	const sourceRoot = root.nodeName === 'SPAN' && root.matches(MARK);
	if (sourceRoot) nodes.push(root);
	for (const node of nodes) {
		if (node.classList.contains('math-rendered') && node.hasAttribute('data-math-src')) {
			try { node.textContent = decodeURIComponent(node.getAttribute('data-math-src')); } catch (_) {}
			continue;
		}
		try {
			const held = node.getAttribute('data-rapier-math-source'), source = decodeURIComponent(held);
			if (held && (source === node.textContent || source.replace(/\r\n?/g, '\n').replace(/\0/g, '') === node.textContent)) continue;
		} catch (_) {}
		try { node.setAttribute('data-rapier-math-source', encodeURIComponent(node.textContent || '')); }
		catch (_) { node.removeAttribute('data-rapier-math-source'); }
	}
	return sourceRoot ? root.outerHTML : root;
}

function createInertHtmlSanitizer({parseFragment, serialize, sanitizeHtml, safeRasterDataUrl, chromeOwnsId = id => /^(?:rapier-(?!anchor-)|Rapier[A-Z]|_rapier)/.test(id)}) {
	if (![parseFragment, serialize, sanitizeHtml, safeRasterDataUrl, chromeOwnsId].every(port => typeof port === 'function'))
		throw new TypeError('The inert HTML sanitizer requires every parser and filtering port');
	const uri = /^(?:(?:(?:f|ht)tps?|mailto|tel|callto|sms|cid|xmpp|matrix):|[^a-z]|[a-z+.\-]+(?:[^a-z+.\-:]|$))/i;
	const uriSafe = new Set(['alt', 'class', 'for', 'id', 'label', 'name', 'pattern', 'placeholder', 'role', 'summary', 'title', 'value', 'style', 'xmlns']);
	const schemes = ['http', 'https', 'ftp', 'ftps', 'mailto', 'tel', 'callto', 'sms', 'cid', 'xmpp', 'matrix'];
	const htmlNamespace = 'http://www.w3.org/1999/xhtml', svgNamespace = 'http://www.w3.org/2000/svg', mathNamespace = 'http://www.w3.org/1998/Math/MathML';
	const svgTags = new Set(RAPIER_SANITIZE_PROFILES.svgTags), mathTags = new Set(RAPIER_SANITIZE_PROFILES.mathTags);
	const mathIntegration = new Set(['mi', 'mo', 'mn', 'ms', 'mtext']), htmlIntegration = new Set(['annotation-xml']);
	const sharedHtmlSvg = new Set(['title', 'style', 'font', 'a', 'script']);
	const validNamespace = (node, parent) => {
		const tag = node.tagName.toLowerCase(), parentTag = (parent.tagName || 'template').toLowerCase();
		const namespace = node.namespaceURI, parentNamespace = parent.namespaceURI || htmlNamespace;
		if (namespace === svgNamespace) return parentNamespace === htmlNamespace ? tag === 'svg'
			: parentNamespace === mathNamespace ? tag === 'svg' && (parentTag === 'annotation-xml' || mathIntegration.has(parentTag)) : svgTags.has(tag);
		if (namespace === mathNamespace) return parentNamespace === htmlNamespace ? tag === 'math'
			: parentNamespace === svgNamespace ? tag === 'math' && htmlIntegration.has(parentTag) : mathTags.has(tag);
		return namespace === htmlNamespace && !(parentNamespace === svgNamespace && !htmlIntegration.has(parentTag))
			&& !(parentNamespace === mathNamespace && !mathIntegration.has(parentTag))
			&& !mathTags.has(tag) && (sharedHtmlSvg.has(tag) || !svgTags.has(tag));
	};
	const dropContents = new Set(RAPIER_SANITIZE_DROP_CONTENTS);
	const contextSets = new Map();
	const setsFor = selected => {
		let entry = contextSets.get(selected);
		if (!entry) {
			const options = RAPIER_SANITIZE_OPTIONS[selected] || RAPIER_SANITIZE_OPTIONS.render;
			const forbiddenTags = new Set(options.FORBID_TAGS || []);
			entry = {
				forbiddenAttributes: new Set(options.FORBID_ATTR || []),
				baseTags: options.ALLOWED_TAGS.filter(tag => tag !== '#text' && !forbiddenTags.has(tag)),
				attributes: new Set(options.ALLOWED_ATTR),
			};
			contextSets.set(selected, entry);
		}
		return entry;
	};
	return function sanitize(value, context = 'render') {
		const selected = context === 'raw' || context === 'export' || context === 'source' || RAPIER_SANITIZE_OPTIONS[context] ? context : 'render';
		const {forbiddenAttributes, baseTags, attributes} = setsFor(selected);
		const tags = new Set(baseTags);
		const tree = parseFragment(String(value == null ? '' : value));
		const treeStack = [[tree, 0]];
		while (treeStack.length) {
			const [parent, depth] = treeStack.pop();
			for (let index = 0; index < (parent.childNodes || []).length;) {
				const node = parent.childNodes[index], tag = node.tagName?.toLowerCase();
				if (tag && (!tags.has(tag) || depth >= 128)) {
					const children = dropContents.has(tag) ? [] : node.childNodes || [];
					for (const child of children) child.parentNode = parent;
					parent.childNodes.splice(index, 1, ...children);
					continue;
				}
				if (tag && !validNamespace(node, parent) || node.nodeName === '#comment') {
					parent.childNodes.splice(index, 1); continue;
				}
				if (node.tagName && tags.has(tag)) tags.add(node.tagName);
				if (node.childNodes?.length) treeStack.push([node, depth + 1]);
				index++;
			}
		}
		const cleaned = sanitizeHtml(serialize(tree), {
			allowedTags: [...tags], allowedAttributes: false,
			disallowedTagsMode: 'discard', nonTextTags: RAPIER_SANITIZE_DROP_CONTENTS,
			allowedSchemes: schemes, allowedSchemesByTag: {img: [...schemes, 'data'], image: [...schemes, 'data']},
			allowedSchemesAppliedToAttributes: ['href', 'src', 'xlink:href', 'cite', 'background', 'poster'],
			parseStyleAttributes: false,
			parser: {lowerCaseTags: false, lowerCaseAttributeNames: false, decodeEntities: true},
			transformTags: {'*': (tagName, input) => {
				const attribs = Object.create(null), tag = tagName.toLowerCase();
				for (const [name, inputValue] of Object.entries(input)) {
					const key = name.toLowerCase();
					const value = name === 'value' ? inputValue : inputValue.trim();
					if (forbiddenAttributes.has(key) || key.startsWith('on')) continue;
					if ((key === 'id' || key === 'name') && chromeOwnsId(value)) continue;
					if (/((--!?|])>)|<\/(style|script|title|xmp|textarea|noscript|iframe|noembed|noframes)/i.test(value)
						|| _rapierDangerousSmilAttribute(tag, key, value, true)) continue;
					if (key === 'srcset' && !_rapierSrcsetAllowed(value, safeRasterDataUrl, null)) continue;
					const data = /^data-[\-\w.\u00b7-\uffff]+$/.test(key), aria = /^aria-[\-\w]+$/.test(key);
					const pageBreak = selected !== 'raw' && key === 'contenteditable' && value === 'false' && tag === 'div' && input['data-md-break'] === 'page';
					if (!(data && selected !== 'raw') && !aria && !pageBreak && !attributes.has(key)) continue;
					const compact = value.replace(/[\u0000-\u0020\u00a0\u1680\u180e\u2000-\u2029\u205f\u3000]/g, '');
					if (!data && !aria && !pageBreak && key !== 'srcset' && !uriSafe.has(key) && compact) {
						if (/^data:/i.test(compact)) {
							if (!_rapierImageDataAttributeAllowed(tag, key, compact, safeRasterDataUrl)) continue;
						} else if (!uri.test(compact)) continue;
					}
					const cleaned = key === 'style' ? cleanDocumentStyle(tag, value, selected, input.class || '', 'data-md-layout' in input) : value;
					if (key !== 'style' || cleaned) attribs[name] = cleaned;
				}
				if ((tag === 'a' || tag === 'area') && attribs.target?.trim().toLowerCase() === '_blank') attribs.rel = 'noopener noreferrer';
				return {tagName, attribs};
			}},
		});
		return serialize(parseFragment(cleaned));
	};
}

let cardShown = false;

function createRenderSanitizer(runtime) {
  const {CSSStyleSheet, DOMPurify, RAPIER_RASTER_DATA_URL_RE, URL, _rapierCssDeclaration, _rapierDropRemoteDeclarations, _rapierRemoteContent, _rapierRuleDescriptorIsRemote, _rapierSanitizeRuntime, document, globalThis, location} = runtime;

function diagramLabelRoot(node) {
	for (let current = node; current?.nodeType === 1; current = current.parentElement) {
		if (current.localName?.toLowerCase() === 'foreignobject') return current;
	}
	return null;
}

function diagramLabelStyle(property, value) {
	property = String(property).toLowerCase();
	value = String(value).trim();
	if (property === 'display') return /^(?:none|block|inline|inline-block|table|table-cell|flex|inline-flex)$/.test(value);
	if (/^overflow(?:-[xy])?$/.test(property)) return /^(?:hidden|clip)$/.test(value);
	if (property === 'contain') return value === 'content';
	if (property === 'isolation') return value === 'isolate';
	if (!DIAGRAM_LABEL_CSS.has(property)) return false;
	const declaration = document.createElement('span').style;
	declaration.setProperty(property, value);
	const parsed = declaration.getPropertyValue(property);
	if (!parsed || /(?:url|image-set|element|paint|attr)\s*\(/i.test(parsed)) return false;
	return !/^(?:fill|stroke)$/.test(property) || !/var\s*\(/i.test(parsed);
}

function diagramLabelElement(node) {
	if (node.nodeType !== 1) return;
	const label = diagramLabelRoot(node);
	if (!label) return;
	if (node === label) {
		const svg = node.parentElement?.closest('svg');
		if (node.namespaceURI !== DIAGRAM_LABEL_SVG_NAMESPACE || !svg || diagramLabelRoot(node.parentElement) ||
				(_rapierSanitizeRuntime.context !== 'diagram' && !svg.classList.contains('rapier-diagram'))) node.remove();
		return;
	}
	const name = node.localName?.toLowerCase();
	if (!(node.namespaceURI === DIAGRAM_LABEL_HTML_NAMESPACE && DIAGRAM_LABEL_HTML.has(name)) &&
			!(node.namespaceURI === DIAGRAM_LABEL_MATH_NAMESPACE && DIAGRAM_LABEL_MATH.has(name))) node.remove();
}

function diagramLabelAttribute(node, data) {
	const label = diagramLabelRoot(node);
	if (!label) return;
	data.forceKeepAttr = false;
	const name = String(data.attrName).toLowerCase();
	const value = String(data.attrValue);
	if (name === 'style') {
		const declaration = document.createElement('span').style;
		declaration.cssText = value;
		for (const property of Array.from(declaration)) {
			if (!diagramLabelStyle(property, declaration.getPropertyValue(property))) declaration.removeProperty(property);
		}
		data.attrValue = declaration.cssText;
		data.keepAttr = !!data.attrValue;
		return;
	}
	if (name === 'class') {
		data.attrValue = value.split(/\s+/).filter(token => DIAGRAM_LABEL_CLASSES.has(token)).join(' ');
		data.keepAttr = !!data.attrValue;
		return;
	}
	if (name === 'xmlns') {
		data.keepAttr = value === node.namespaceURI;
		return;
	}
	if (node === label) {
		data.keepAttr = name === 'transform' || /^(?:x|y|width|height)$/.test(name) &&
			/^[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[-+]?\d+)?(?:px|%)?$/i.test(value) && Number.isFinite(parseFloat(value)) &&
			(!/^(?:width|height)$/.test(name) || parseFloat(value) >= 0);
		return;
	}
	data.keepAttr = node.namespaceURI === DIAGRAM_LABEL_MATH_NAMESPACE
		? DIAGRAM_LABEL_MATH_ATTRIBUTES.has(name)
		: name === 'dir' && /^(?:ltr|rtl|auto)$/.test(value);
}

function diagramLabelContained(node) {
	const label = diagramLabelRoot(node);
	if (!label) return;
	if (node === label) node.style.setProperty('overflow', 'hidden', 'important');
	else if (node.parentElement === label) node.style.setProperty('contain', 'content', 'important');
}

function _rapierInstallSanitizeHooks() {
	_rapierInstallDocumentSanitizeHooks();
	DOMPurify.addHook('uponSanitizeElement', node => {
		if (_rapierSanitizeRuntime.context !== 'paste' || !node || !/^(?:P|LI|H[1-6]|SPAN)$/.test(node.nodeName)) return;
		node.removeAttribute('data-rapier-word-level');
		node.removeAttribute('data-rapier-word-marker');
		const style = node.getAttribute('style');
		if (!style || !/mso-list/i.test(style)) return;
		const spec = globalThis.RapierMarkdownSpec;
		if (!spec) return;
		const {wordListLevel, wordListIsMarker} = spec;
		const level = /^(?:P|LI|H[1-6])$/.test(node.nodeName) ? wordListLevel(style) : 0;
		if (level) node.setAttribute('data-rapier-word-level', String(level));
		else if (node.nodeName === 'SPAN' && wordListIsMarker(style)) node.setAttribute('data-rapier-word-marker', '1');
	});
	DOMPurify.addHook('uponSanitizeElement', node => {
		if (_rapierSanitizeRuntime.context !== 'paste' || !node || node.nodeName !== 'TABLE') return;
		node.removeAttribute('data-rapier-paste-word-header');
		if (node.parentElement?.closest('table')) return;
		try {
			const own = (node.getAttribute('style') || '') + ' ' + (node.getAttribute('class') || '');
			const word = /mso-yfti-|MsoTable/i.test(own) || !!node.querySelector('[style*="mso-"],[class*="Mso"]');
			if (!word || node.tHead || node.querySelector('th')) return;
			const row = Array.from(node.querySelectorAll('tr')).find(candidate => candidate.closest('table') === node);
			if (!row) return;
			const cells = Array.from(row.children).filter(cell => cell.nodeName === 'TD' || cell.nodeName === 'TH');
			if (!cells.length) return;
			let bold = false;
			for (const cell of cells) {
				const walker = node.ownerDocument.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
				for (let text = walker.nextNode(); text; text = walker.nextNode()) {
					if (!/\S/.test(text.nodeValue || '')) continue;
					const parent = text.parentElement;
					const style = parent?.getAttribute?.('style') || '';
					if (!(parent && (parent.closest('b,strong') || /font-weight\s*:\s*(?:bold|[6-9]00|1000)\b/i.test(style)))) return;
					bold = true;
				}
			}
			if (bold) node.setAttribute('data-rapier-paste-word-header', '');
		} catch (_) {}
	});
}

const PATH_ONLY_ATTRIBUTES = /^(?:src|srcset|poster|background|href|xlink:href)$/;
function _rapierPathOnly(value) {
	const raw = String(value ?? '').replace(/[\u0009\u000a\u000d]+/g, '').replace(/^[\u0000-\u0020]+|[\u0000-\u0020]+$/g, '');
	return !!raw && raw[0] !== '#' && !/^[a-z][a-z0-9+.\-]*:/i.test(raw) && !/^[\\/]{2}/.test(raw) &&
		/^https?:$/.test(globalThis.location?.protocol || '') && !globalThis.document?.getElementById?.('rapier-document');
}
function _rapierShownContext() { return cardShown || /^(?:paste|render|raw|diagram)$/.test(_rapierSanitizeRuntime.context); }

function _rapierInstallDocumentSanitizeHooks() {
	DOMPurify.addHook('uponSanitizeAttribute', (node, data) => {
		const name = String(data.attrName || '').toLowerCase(), value = String(data.attrValue ?? '');
		if (!_rapierShownContext() || !PATH_ONLY_ATTRIBUTES.test(name) || /^(?:a|area)$/i.test(node?.localName || '') ||
			!(name === 'srcset' ? _rapierSrcsetUrls(value).some(_rapierPathOnly) : _rapierPathOnly(value))) return;
		data.keepAttr = data.forceKeepAttr = false;
	});
	DOMPurify.addHook('uponSanitizeAttribute', (node, data) => {
		const attrLc = String(data.attrName || '').toLowerCase();
		const elemLc = String(node?.localName || node?.nodeName || '').toLowerCase();
		const allowRemote = !!(_rapierRemoteContent.allowed || _rapierSanitizeRuntime.context === 'source');
		if (_rapierDangerousSmilAttribute(elemLc, attrLc, data.attrValue, allowRemote)) { data.keepAttr = false; return; }
		if (attrLc === 'srcset') {
			if (!_rapierSrcsetAllowed(data.attrValue, _rapierSafeRasterDataUrl, allowRemote ? null : _rapierRemoteSubresourceOrigin)) { data.keepAttr = false; return; }
			const urls = _rapierSrcsetUrls(data.attrValue);
			if ((elemLc === 'img' || elemLc === 'source') && /^(?:paste|render|export|raw|source)$/.test(_rapierSanitizeRuntime.context) &&
				urls.some(url => /^data:/i.test(url)) && urls.every(url => /^(?:data:|https?:)|^[^:]*(?:[/?#]|$)/i.test(url)) &&
				!/(--!?|\])>|<\/(style|script|title|xmp|textarea|noscript|iframe|noembed|noframes)/i.test(String(data.attrValue))) data.forceKeepAttr = true;
			return;
		}
		if (!/^(?:src|href|xlink:href)$/i.test(attrLc)) return;
		const compact = String(data.attrValue || '').replace(/[\u0000-\u0020\u00a0]+/g, '');
		if (!/^data:/i.test(compact)) return;
		const tag = node?.nodeName === 'IMG' ? 'img'
			: node?.namespaceURI === DIAGRAM_LABEL_SVG_NAMESPACE && node.localName === 'image' ? 'image' : '';
		const rasterAllowed = (/^(?:paste|render|export|raw|source)$/.test(_rapierSanitizeRuntime.context)
			|| _rapierSanitizeRuntime.context === 'diagram' && tag === 'image')
			&& _rapierImageDataAttributeAllowed(tag, attrLc, compact, _rapierSafeRasterDataUrl);
		if (!rasterAllowed) data.keepAttr = false;
	});
	DOMPurify.addHook('uponSanitizeElement', node => {
		if (!/^(?:paste|render|raw|export)$/.test(_rapierSanitizeRuntime.context)) return;
		if (!node || node.nodeName !== 'IMG' || node.hasAttribute('data-rapier-remote-src')) return;
		const src = node.getAttribute('src') || '';
		if (!src || !(_rapierShownContext() && _rapierPathOnly(src) || !_rapierRemoteContent.allowed && _rapierRemoteSubresourceOrigin(src)) || globalThis.RapierEmbedPictureBase?.vouched?.has(src)) return;
		node._rapierHeldBack = true;
		node.setAttribute('data-rapier-remote-src', src);
		const alt = node.getAttribute('alt');
		if (alt != null) node.setAttribute('data-rapier-remote-alt', alt);
		const title = node.getAttribute('title');
		if (title != null) node.setAttribute('data-rapier-remote-title', title);
	});
	DOMPurify.addHook('uponSanitizeElement', node => {
		if (_rapierRemoteContent.allowed || !/^(?:diagram|export)$/.test(_rapierSanitizeRuntime.context) ||
				node?.namespaceURI !== DIAGRAM_LABEL_SVG_NAMESPACE || node.localName?.toLowerCase() !== 'image') return;
		const href = node.getAttribute('href') || node.getAttribute('xlink:href') || '';
		if (href && _rapierRemoteSubresourceOrigin(href)) {
			node._rapierHeldBack = true;
			node.setAttribute('data-rapier-remote-src', href);
		}
	});
	DOMPurify.addHook('uponSanitizeAttribute', (node, data) => {
		const value = String(data.attrValue == null ? '' : data.attrValue);
		if (data.attrName?.toLowerCase() === 'style') {
			data.attrValue = cleanDocumentStyle(node?.localName?.toLowerCase(), value, _rapierSanitizeRuntime.context, node?.getAttribute('class') || '', !!node?.hasAttribute?.('data-md-layout'));
			data.keepAttr = !!data.attrValue;
			return;
		}
		if (/^(?:id|name)$/.test(String(data.attrName || '').toLowerCase()) && _rapierChromeOwnsId(value)) { data.keepAttr = false; return; }
		if (_rapierSanitizeRuntime.context === 'source') return;
		const attribute = String(data.attrName || '').toLowerCase();
		if (/^data-rapier-remote-(?:src|alt|title)$/.test(attribute) && node && node._rapierHeldBack === true) { data.forceKeepAttr = true; return; }
		if (_rapierRemoteContent.allowed) return;
		if (attribute === 'alt' || attribute === 'title') return;
		if (attribute.startsWith('data-')) return;
		const element = String(node && node.nodeName || '').toUpperCase();
		if (attribute === 'href' && (element === 'A' || element === 'AREA')) return;
		if (attribute === 'src' && element === 'IMG' && globalThis.RapierEmbedPictureBase?.vouched?.has(value)) return;
		if (attribute !== 'xmlns' && attribute !== 'xmlns:xlink' && (_rapierCssPresentationIsRemote(attribute, value) ||
			/url\s*\(\s*['"]?\s*(?:https?:|ftp:|ftps:|\/\/)/i.test(value) ||
			value.split(/[\s,;]+/).some(token => _rapierRemoteSubresourceOrigin(token)))) {
			data.keepAttr = false;
		}
	});

	DOMPurify.addHook('uponSanitizeAttribute', (node, data) => {
		if (_rapierSanitizeRuntime.context !== 'raw' && String(data.attrName || '').toLowerCase() === 'contenteditable' && String(data.attrValue) === 'false' &&
				node && node.nodeName === 'DIV' && node.getAttribute && node.getAttribute('data-md-break') === 'page') {
			data.keepAttr = true;
			data.forceKeepAttr = true;
		}
	});
	DOMPurify.addHook('afterSanitizeAttributes', node => {
		if (!node || !/^(?:A|AREA)$/i.test(node.nodeName) || !node.hasAttribute('target')) return;
		if (String(node.getAttribute('target') || '').trim().toLowerCase() !== '_blank') return;
		node.setAttribute('rel', 'noopener noreferrer');
	});
	DOMPurify.addHook('afterSanitizeElements', node => {
		if (_rapierRemoteContent.allowed) return;
		if (!node || (node.nodeName !== 'STYLE' && node.nodeName !== 'style')) return;
		const css = String(node.textContent || '');
		if (!css) return;
		const cleaned = _rapierStylesheetWithoutRemoteUrls(css);
		if (cleaned !== css) node.textContent = cleaned;
	});
}

const purifyOptions = new Map();

function sanitizeRapierHtml(value, context = 'render') {
	return sanitize(value, context, false);
}

function sanitizeRapierCard(value) {
	cardShown = true;
	try { return sanitize(value, 'export', false); } finally { cardShown = false; }
}

function sanitizeRapierFragment(value, context = 'render') {
	return sanitize(value, context, true);
}

function sanitize(value, context, fragment) {
	const selected = context === 'raw' || context === 'export' || context === 'source' || RAPIER_SANITIZE_OPTIONS[context] ? context : 'render';
	const labels = selected === 'diagram' || selected === 'export', key = selected + (fragment ? ' fragment' : '');
	let options = purifyOptions.get(key);
	if (!options) {
		options = selected === 'raw' ? { ...RAPIER_SANITIZE_OPTIONS.render, ALLOW_DATA_ATTR: false } : RAPIER_SANITIZE_OPTIONS[selected] || RAPIER_SANITIZE_OPTIONS.render;
		if (selected === 'source') options = {...options, ADD_DATA_URI_TAGS: ['image']};
		if (labels) options = {...options, ALLOWED_TAGS: [...new Set([...options.ALLOWED_TAGS, ...RAPIER_SANITIZE_PROFILES.mathTags])],
			ALLOWED_ATTR: [...new Set([...options.ALLOWED_ATTR, ...RAPIER_SANITIZE_PROFILES.mathAttributes])], ADD_TAGS: ['foreignobject'], ADD_DATA_URI_TAGS: ['image'],
			HTML_INTEGRATION_POINTS: {foreignobject: true}, FORBID_TAGS: options.FORBID_TAGS.filter(tag => tag !== 'foreignobject')};
		if (fragment) options = {...options, RETURN_DOM_FRAGMENT: true};
		purifyOptions.set(key, options);
	}
	const activeLabels = labels && /foreignobject/i.test(String(value == null ? '' : value));
	if (activeLabels) {
		DOMPurify.addHook('uponSanitizeElement', diagramLabelElement);
		DOMPurify.addHook('uponSanitizeAttribute', diagramLabelAttribute);
		DOMPurify.addHook('afterSanitizeAttributes', diagramLabelContained);
	}
	if (purifyConfigured.get(DOMPurify) !== options) { DOMPurify.setConfig(options); purifyConfigured.set(DOMPurify, options); }
	const previous = _rapierSanitizeRuntime.context;
	_rapierSanitizeRuntime.context = selected;
	ensureScratchParseHook();
	const scratch = [];
	const outerSink = scratchSink;
	scratchSink = scratch;
	let result;
	try {
		result = DOMPurify.sanitize(value == null ? '' : String(value));
		return result;
	} finally {
		scratchSink = outerSink;
		releaseScratchMedia(scratch, result);
		if (activeLabels) {
			DOMPurify.removeHook('uponSanitizeElement', diagramLabelElement);
			DOMPurify.removeHook('uponSanitizeAttribute', diagramLabelAttribute);
			DOMPurify.removeHook('afterSanitizeAttributes', diagramLabelContained);
		}
		_rapierSanitizeRuntime.context = previous;
	}
}

let scratchSink = null;
function ensureScratchParseHook() {
	if (typeof DOMParser !== 'function' || DOMParser.prototype.parseFromString._rapierScratch) return;
	const original = DOMParser.prototype.parseFromString;
	function wrapped(source, type) {
		const doc = original.call(this, source, type);
		scratchSink?.push(doc);
		return doc;
	}
	wrapped._rapierScratch = true;
	DOMParser.prototype.parseFromString = wrapped;
}

function releaseScratchMedia(docs, result) {
	const kept = result && typeof result === 'object' ? result.nodeType === 9 ? result : result.ownerDocument : null;
	for (const doc of docs) {
		if (!doc || doc === kept || !doc.querySelectorAll) continue;
		for (const el of [...doc.querySelectorAll('video, audio')]) releaseMediaElement(el);
	}
}
function releaseMediaElement(el) {
	if (!el || (el.nodeName !== 'VIDEO' && el.nodeName !== 'AUDIO')) return;
	try {
		el.pause();
		el.removeAttribute('src');
		for (const source of el.querySelectorAll('source')) source.removeAttribute('src');
		el.load();
	} catch (_) {}
	el.remove();
}

function escapeRapierHtmlText(value) {
	return String(value == null ? '' : value)
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;')
		.replace(/'/g, '&#39;');
}

function _rapierChromeOwnsId(id) {
	if (!_rapierSanitizeRuntime.chromeIds) _rapierSanitizeRuntime.chromeIds = new Set(Array.from(typeof document?.querySelectorAll === 'function' ? document.querySelectorAll('[id]') : [], element => element.id));
	return _rapierSanitizeRuntime.chromeIds.has(String(id)) || /^(?:rapier-(?!anchor-)|Rapier[A-Z]|_rapier)/.test(id);
}

const RAPIER_BIDI_CONTROL = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/;
function _rapierLinkDestinationToConfirm(href, text = '') {
	let address = String(href || '');
	const url = URL.parse(address);
	if (!url) return '';
	try { address = decodeURIComponent(address); } catch (_) {}
	return RAPIER_BIDI_CONTROL.test(String(text)) || RAPIER_BIDI_CONTROL.test(address) ||
		url.hostname.split('.').some(label => /^xn--/i.test(label)) ? url.href : '';
}

function _rapierSafeRasterDataUrl(value) {
	if (/^data:image\/svg\+xml,/i.test(value)) {
		try {
			const assets = globalThis.RapierImageAssets;
			return assets.dataImage(value)?.codec === 'image/svg+xml' &&
				_rapierVerifyRasterBytes(assets.decodeDataImageBytes(value).bytes, 'image/svg+xml');
		} catch (_) { return false; }
	}
	const match = RAPIER_RASTER_DATA_URL_RE.exec(value);
	if (!match) return false;
	const payload = value.slice(match[0].length), end = payload.search(/[^a-z0-9+\/]/i);
	if (end < 0 ? !payload : !end || !/^={1,2}$/.test(payload.slice(end))) return false;
	try {
		const mime = match[1].toLowerCase();


		const decodeBytes = encoded => { const text = atob(encoded); return Uint8Array.from(text, char => char.charCodeAt(0)); };

		if (_rapierVerifyRasterBytes(decodeBytes(payload.slice(0, 344)), mime)) return true;
		return mime === 'image/svg+xml' && payload.length > 344 && _rapierVerifyRasterBytes(decodeBytes(payload), mime);
	} catch (_) { return false; }
}

function _rapierCssPresentationIsRemote(property, value) {
	if (!value) return false;
	const declaration = _rapierCssDeclaration();
	declaration.setProperty(property, value);
	return declaration.length ? _rapierDropRemoteDeclarations(declaration) : false;
}

const relativeReference = {base: null, here: null, origin: ''};
function _rapierRemoteSubresourceOrigin(value) {
	const raw = String(value == null ? '' : value)
		.replace(/[\u0009\u000a\u000d]+/g, '').replace(/^[\u0000-\u0020]+|[\u0000-\u0020]+$/g, '');
	if (!raw) return '';
	if (!/^[a-z][a-z0-9+.\-]*:/i.test(raw) && !/^[\\/]{2}/.test(raw)) {
		const base = document.baseURI, here = location.protocol.toLowerCase() + '//' + location.host;
		if (relativeReference.base !== base || relativeReference.here !== here) {
			relativeReference.origin = _rapierRemoteSubresourceOriginOf('a', base, here);
			relativeReference.base = base; relativeReference.here = here;
		}
		return relativeReference.origin;
	}
	return _rapierRemoteSubresourceOriginOf(raw, document.baseURI, location.protocol.toLowerCase() + '//' + location.host);
}

function _rapierRemoteSubresourceOriginOf(raw, base, here) {
	const url = URL.parse(raw, base);
	if (!url) return '';
	const host = String(url.host || '');
	if (!host) return '';
	const place = String(url.protocol || '').toLowerCase() + '//' + host;
	return place === here ? '' : place;
}

function _rapierStyleWithoutRemoteUrls(value) {
	const raw = String(value == null ? '' : value);
	if (!raw) return raw;
	const declaration = _rapierCssDeclaration();
	declaration.cssText = raw;
	if (!declaration.length) return typography.style(typography.parseStyle(raw));
	return _rapierDropRemoteDeclarations(declaration) ? declaration.cssText : raw;
}

function _rapierStylesheetWithoutRemoteUrls(css) {
	let sheet;
	try {
		sheet = new CSSStyleSheet();
		sheet.replaceSync(String(css == null ? '' : css));
	} catch (_) { return ''; }
	_rapierDropRemoteRules(sheet.cssRules, sheet);
	return [].map.call(sheet.cssRules, rule => rule.cssText).join('\n');
}

function _rapierDropRemoteRules(rules, owner) {
	for (let index = rules.length - 1; index >= 0; index--) {
		const rule = rules[index];
		if (!rule.style && !rule.cssRules && _rapierRuleDescriptorIsRemote(rule) &&
				owner && typeof owner.deleteRule === 'function') {
			try { owner.deleteRule(index); continue; } catch (_) {}
		}
		if (rule.style) _rapierDropRemoteDeclarations(rule.style);
		if (rule.cssRules) _rapierDropRemoteRules(rule.cssRules, rule);
	}
}

function _rapierVerifyRasterBytes(bytes, mime) {
	if (mime === 'image/jxl') return globalThis.RapierImageAssets?.isJxl(bytes) === true;


	if (mime === 'image/svg+xml') return /<svg[\s>]/i.test(new TextDecoder('utf-8', {fatal: false}).decode(bytes));
	if (mime === 'image/gif') return bytes.length >= 13 && /^GIF8[79]a$/.test(String.fromCharCode(...bytes.subarray(0, 6)));
	if (mime === 'image/png') return bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a;
	if (mime === 'image/jpeg') return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
	if (mime === 'image/webp') return bytes.length >= 12 && String.fromCharCode(...bytes.slice(0, 4)) === 'RIFF' && String.fromCharCode(...bytes.slice(8, 12)) === 'WEBP';
	return false;
}

  return {_rapierVerifyRasterBytes, _rapierInstallSanitizeHooks, _rapierInstallDocumentSanitizeHooks, sanitizeRapierHtml, sanitizeRapierCard,
    sanitizeRapierFragment: typeof DOMPurify?.sanitize === 'function' ? sanitizeRapierFragment : undefined,
    diagramLabelStyle, escapeRapierHtmlText, _rapierChromeOwnsId, _rapierLinkDestinationToConfirm, _rapierSafeRasterDataUrl, _rapierCssPresentationIsRemote, _rapierRemoteSubresourceOrigin, _rapierPathOnly, _rapierStyleWithoutRemoteUrls, _rapierStylesheetWithoutRemoteUrls, _rapierDropRemoteRules};
}
export {RAPIER_SANITIZE_FORBID_TAGS as forbidTags, RAPIER_SANITIZE_FORBID_ATTR as forbidAttributes, createRenderSanitizer, createInertHtmlSanitizer, RAPIER_SANITIZE_OPTIONS as options, prepareMathSource};
