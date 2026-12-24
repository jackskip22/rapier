// SPDX-License-Identifier: MIT
import {htmlImageRecord, htmlRuntimeSource} from '../spec/html-blocks.mjs';
import {finish, finishAsync, cloneTree, cleanTree, serializeTree, encodeUtf8Steps, pause, needFrameYield, yieldToFrame, FORCE_FRAME_YIELD} from './render-work.mjs';
import {fontFamilyCss} from '../spec/md-marks.mjs';
import {readFontAssets, documentFontsCss} from '../spec/document-fonts.mjs';
import {fontRequests, fontRequestsAsync, requireDocumentFonts} from './export-fonts.mjs';
import {documentLanguage, documentSettingsFonts, pageSizeOf} from '../spec/document-settings.mjs';
import {createLineMeasurer, linesHeight} from '../layout/model.mjs';
import {markPrintCapitals, createPrintCapitals, followingPrintProse} from './print-capitals.mjs';
import {isTemplatePage, isPageBorderLayout} from '../spec/template-page.mjs';
import {_rapierArtifactFactoryModules} from './artifact-modules.mjs';
export function positionNativeDiagram(drawing) {
  const surface=drawing?.closest?.('.diagram-block,.diagram-live-preview');
  if(!surface?.clientWidth)return;
  if(surface._rapierDiagramScroll){
    surface.scrollLeft=surface._rapierDiagramScroll.left;
    surface.scrollTop=surface._rapierDiagramScroll.top;
    delete surface._rapierDiagramScroll;
    surface._rapierDiagramPositioned=true;
    return;
  }
  if(surface._rapierDiagramPositioned)return;
  surface._rapierDiagramPositioned=true;
  if(surface.scrollLeft||!drawing.hasAttribute('data-rapier-diagram-start-x'))return;
  const start=Number(drawing.getAttribute('data-rapier-diagram-start-x')),
    view=(drawing.getAttribute('viewBox')||'').trim().split(/[\s,]+/).map(Number);
  if(!Number.isFinite(start)||view.length!==4||!(view[2]>0))return;
  const bounds=drawing.getBoundingClientRect(),host=surface.getBoundingClientRect(),
    left=bounds.left-host.left+(start-view[0])*bounds.width/view[2]-surface.clientWidth/2;
  surface.scrollLeft=Math.max(0,Math.min(surface.scrollWidth-surface.clientWidth,left));
}
export function presentNativeFlowchart(drawing) {
  const winners = new Map();
  for (const style of drawing.querySelectorAll('style')) {
    for (const [, body] of String(style.textContent || '').matchAll(/@media\s*\(\s*prefers-color-scheme\s*:\s*dark\s*\)\s*\{((?:[^{}]*\{[^{}]*\})*)\s*\}/gi)) {
      for (const [, selectors, declarations] of body.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        const pairs = [];
        for (const entry of declarations.split(';')) {
          const colon = entry.indexOf(':');
          if (colon < 0) continue;
          const property = entry.slice(0, colon).trim().toLowerCase();
          if (!['fill', 'stroke', 'color', 'stop-color'].includes(property)) continue;
          const dark = entry.slice(colon + 1).replace(/\s*!important\s*$/i, '').trim();
          if (dark) pairs.push([property, dark]);
        }
        if (!pairs.length) continue;
        for (const raw of selectors.split(',')) {
          const selector = raw.trim();
          if (!selector) continue;
          const rank = (selector.match(/\[/g) || []).length;
          const elements = [...(drawing.matches(selector) ? [drawing] : []), ...drawing.querySelectorAll(selector)];
          for (const element of elements) {
            let properties = winners.get(element);
            if (!properties) winners.set(element, properties = new Map());
            for (const [property, dark] of pairs) {
              const light = element.getAttribute(property);
              if (!light || (properties.get(property)?.rank ?? -1) > rank) continue;
              properties.set(property, {light, dark, rank});
            }
          }
        }
      }
    }
    style.remove();
  }
  for (const [element, properties] of winners) for (const [property, pair] of properties)
    element.style.setProperty(property, 'light-dark(' + pair.light + ', ' + pair.dark + ')', 'important');
  drawing.classList.add('rapier-native-flowchart');
  drawing.setAttribute('role', 'img');
  drawing.setAttribute('aria-roledescription', 'flowchart');
  drawing.style.width = drawing.getAttribute('width') + 'px';
  drawing.style.maxWidth = 'none';
  return drawing;
}

function createRenderer(runtime) {
const {RapierLedgerCarried, RapierPageReturnAddress, RapierTextCodec, _rapierArtifactHighlight, _rapierArtifactPreference, _rapierArtifactStyles, _rapierBlobDataUrl, _rapierBuildInterchangeContext, _rapierDocumentNameIsAdmissible, _rapierLedgerParts, _rapierDrawReadSVGRecipe, _rapierDrawShapeProfileFor, _rapierExportFontCss, _rapierFillDiagram, _rapierFinalizeExportCode, _rapierLanguageClass, _rapierLineStartOffsets, _rapierMarkdownEnvironment = () => ({}), _rapierPortableHtml, _rapierPrepareInterchangeContext, _rapierProjectPortableRoot, _rapierProviders, _rapierSourceCharEscaped, _rapierSourceLineSpan, crypto, document, escapeRapierHtmlText, globalThis, sanitizeRapierHtml} = runtime;
let md = runtime.md;
  let htmlExportOwner = null;
  function htmlExport() {
    if (htmlExportOwner) return htmlExportOwner;
    const registry = globalThis.RapierModuleRegistry;
    const mod = registry && registry.modules ? registry.modules['kit/render-html-export.mjs'] : null;
    const factory = runtime.htmlExportFactory || (mod && mod.__rapierCreateHtmlExportRenderer);
    if (typeof factory !== 'function') throw new Error('HTML export module is not loaded');
    htmlExportOwner = factory({
      ...runtime,
      md,
      _rapierBuildArtifact,
      _rapierDataImageDestinationsAsync,
      _rapierImageDestinations,
      _rapierSharedSourceHash,
    });
    return htmlExportOwner;
  }
  let docxStyleOwner = null;
  function docxStyle() {
    if (docxStyleOwner) return docxStyleOwner;
    const registry = globalThis.RapierModuleRegistry;
    const mod = registry && registry.modules ? registry.modules['kit/render-docx.mjs'] : null;
    const factory = runtime.docxStyleFactory || (mod && mod.__rapierCreateDocxStyleRenderer);
    if (typeof factory !== 'function') throw new Error('Word export module is not loaded');
    docxStyleOwner = factory({
      ...runtime,
      _rapierPaintCode,
    });
    return docxStyleOwner;
  }
async function _rapierBuildArtifact(options, providedContext) {
	const opts = options || {};
	const context = providedContext || _rapierBuildInterchangeContext(opts);
	const preference = _rapierArtifactPreference('theme', ['system', 'light', 'dark']);
	const theme = opts.print ? 'light' : preference;
	const metadata = context.metadata;
	const base = context.baseName;
	const work = context.work || opts.work;
	const completePage = opts.kind === 'standalone' || opts.kind === 'page';
	const settings = _rapierDocumentSettingsOf(context.canonical);
	const language = documentLanguage(settings, globalThis.navigator?.language);
	const fontIndex = metadata.docKind === 'markdown' ? readFontAssets(context.canonical, md) : null;
	const fontAssets = fontIndex?.assets || [];
	const houseCss = fontIndex && runtime.houseFontCss ? await runtime.houseFontCss(context.canonical, {parser: md, print: !!opts.print}) : '';
	const fontCss = documentFontsCss(fontAssets) + houseCss;

	if (opts.kind === 'publishing' || opts.kind === 'fragment') {
		for (const diagram of context.semanticRoot.querySelectorAll('.diagram-block[data-diagram-native]')) {
			if (work && needFrameYield(1)) { await yieldToFrame(); await pause(work); }
			await _rapierFillDiagram(diagram, true);
		}
		const portableRoot = work ? await runtime._rapierProjectPortableRootAsync(context.semanticRoot, {baseName: base, keepDiagrams: true, work})
			: _rapierProjectPortableRoot(context.semanticRoot, { baseName: base, keepDiagrams: true });
		for (const element of portableRoot.children) if (!element.hasAttribute('lang')) element.setAttribute('lang', language);
		if (fontCss || settings?.defaultfont) {
			const {main, sans: heading, mono: code} = documentSettingsFonts(settings), body = main || heading;
			if (body) for (const element of portableRoot.children)
				if (!element.matches('pre,code,kbd,samp,svg,math') && !element.style.fontFamily)
					element.style.fontFamily = body.css || fontFamilyCss(body.family);
			if (heading) for (const element of portableRoot.querySelectorAll('h1,h2,h3,h4,h5,h6'))
				element.style.fontFamily = heading.css || fontFamilyCss(heading.family);
			if (code) for (const element of portableRoot.querySelectorAll('pre,code,kbd,samp'))
				element.style.fontFamily = code.css || fontFamilyCss(code.family);
		}
		if (fontIndex) await requireDocumentFonts(context.canonical, {parser: md, index: fontIndex, root: portableRoot, settings, fontCss, validateFont: runtime.validateFont, work,
			css: _rapierArtifactStyles('system', false, false, false, '') + '\n' + _rapierDocumentSettingsCss(settings)});
		const html = work ? await runtime._rapierPortableHtmlAsync(portableRoot, work) : _rapierPortableHtml(portableRoot);
		return {
			html: (fontCss ? '<style>' + fontCss + '</style>\n' : '') + html,
			filename: base + '-publishing.html',
			metadata,
		};
	}

	const unavailable = plugin => Object.assign(new Error('Offline web page not written; install the ' + plugin + ' plug-in before exporting this document.'),
		{code: 'offline_plugin_unavailable', plugin});
	if (completePage && context.semanticRoot.querySelector('.math-placeholder[data-rapier-math-source]')) throw unavailable('math');
	for (const diagram of context.semanticRoot.querySelectorAll('.diagram-block[data-diagram-src]')) {
		if (work && needFrameYield(1)) { await yieldToFrame(); await pause(work); }
		const retained = diagram.getAttribute('data-diagram-state') === 'ready' && diagram.querySelector('.diagram-cache')?.querySelector('svg');
		if (!(completePage && retained && _rapierProviders?.mermaid?.status !== 'ready')) await _rapierFillDiagram(diagram, true);
		if (!completePage || diagram.hasAttribute('data-diagram-unclosed')) continue;
		if (diagram.getAttribute('data-diagram-state') === 'absent') throw unavailable('mermaid');
		if (diagram.getAttribute('data-diagram-state') !== 'ready' || !diagram.querySelector('.diagram-cache svg'))
			throw Object.assign(new Error('Web page not written; a required diagram could not be rendered'), {code: 'EXPORT_DIAGRAM_UNAVAILABLE'});
	}

	if (completePage) {
		if (context.semanticRoot.querySelector('span[data-rapier-math-source]'))
			throw new Error('Web page not written; a required equation could not be rendered');
		await _rapierRequireOfflinePageImages(context.semanticRoot, work);
	}
	if (!completePage) for (const image of context.semanticRoot.querySelectorAll('svg image')) {
		const href = image.getAttribute('data-rapier-remote-src') || image.getAttribute('href') || image.getAttribute('xlink:href') || '';
		if (!globalThis.RapierImageAssets.dataImage(href)) throw new Error('Embed the diagram picture before exporting an offline page: ' + href);
	}

	const styledOptions = {metadata, print: !!opts.print, baseName: base, work};
	const styledRoot = work ? await _rapierProjectStyledRootAsync(context.semanticRoot, styledOptions)
		: _rapierProjectStyledRoot(context.semanticRoot, styledOptions);
	styledRoot.setAttribute('lang', language);
	const paperTheme = _rapierArtifactPreference('invertImageAlpha', ['true', 'false']) !== 'false' ? theme : 'light';
	const templatePage = _rapierTemplatePage(context.canonical, settings, styledRoot, paperTheme);
	if (completePage && typeof _rapierFinalizeExportCode === 'function') await _rapierFinalizeExportCode(styledRoot);
	if (!opts.print) htmlExport()._rapierAnnotateExportBoxPolygons(styledRoot);
	if (completePage || opts.print) {
		if (work) await finishAsync(_rapierSharedPageLayoutSteps(styledRoot), work);
		else _rapierSharedPageLayout(styledRoot);
	}
	if (completePage && !opts.print) {
		if (work) await finishAsync(htmlExport()._rapierShareCapLongCodeBlocksSteps(styledRoot), work);
		else htmlExport()._rapierShareCapLongCodeBlocks(styledRoot);
	}
	if (typeof opts.afterRoot === 'function') await opts.afterRoot(styledRoot);
	if (work && needFrameYield(2.5)) await pause(work);
	markPrintCapitals(styledRoot);
	if (work && needFrameYield(2.5)) await pause(work);
	const highlights = _rapierArtifactPreference('highlights', ['accent', 'standard']);
	const invertImageAlpha = _rapierArtifactPreference('invertImageAlpha', ['true', 'false']) !== 'false';
	const versionMeta = document.querySelector('meta[name="rapier-version"]');
	const version = versionMeta && versionMeta.content ? versionMeta.content.trim() : '0.0.0';
	const bodyClass = theme === 'light' ? 'light' : '';
	const docClass = metadata.docKind === 'markdown'
		? 'rapier-page md-render'
		: 'rapier-page rapier-document--flat';
	const includeFonts = !!opts.print;
	const willFont = opts.print && opts.willFont ? opts.willFont : null;
	const settingsCss = _rapierDocumentSettingsCss(settings);
	const refined = styledRoot.querySelector('p[data-md-hyphens="auto"],p[data-md-lines],p[data-md-caps="small"],p[data-md-hanging="on"],img[data-rapier-print-lines]');
	const printLeft = settings?.geometry ? settings.geometry.left / 15 : 14 * 96 / 25.4;
	const printRight = settings?.geometry ? settings.geometry.right / 15 : 14 * 96 / 25.4;
	const printWidth = settings?.papersize ? settings.papersize.width / 15 - printLeft - printRight : null;
	const typographyPrintCss = refined ? '@media print{.md-render{--rapier-print-margin-left:' + printLeft + 'px;--rapier-print-margin-right:' + printRight + 'px'
		+ (printWidth > 0 ? ';--rapier-print-width:' + printWidth + 'px' : '') + '}'
		+ (printWidth > 0 ? '.rapier-page.md-render{width:' + printWidth + 'px!important}' : '') + '}' : '';
	const pageTitle = settings && settings.title ? globalThis.RapierMarkdownSpec.documentTitle(settings) : metadata.filename;
	let css = _rapierArtifactStyles(theme, includeFonts, !!opts.print || completePage, false, opts.print && opts.kind === 'standalone' ? '' : null)
		+ (completePage || opts.print ? '\n\n' + _rapierSharedPageFallbackCss(!completePage) : '')
		+ (opts.extraCss ? '\n\n' + opts.extraCss : '')
		+ (willFont ? '\n\n@font-face{font-family:' + willFont.family + ';src:url(' + await _rapierBlobDataUrl(new Blob([willFont.bytes], { type: 'font/ttf' })) + ') format("truetype")}' : '')
		+ (settingsCss ? '\n' + settingsCss : '')
		+ (typographyPrintCss ? '\n' + typographyPrintCss : '')
		+ (templatePage ? '\n' + templatePage.css : '');
	let factoryFontCss = '';
	if (!opts.print) {
		if (fontIndex) await requireDocumentFonts(context.canonical, {parser: md, index: fontIndex, root: styledRoot, settings, css, fontCss, validateFont: runtime.validateFont, work});
		if (typeof _rapierExportFontCss === 'function')
			factoryFontCss = await _rapierExportFontCss(styledRoot, {settings, css, theme, portableFactory: true, customFontCss: fontCss, work});
		if (factoryFontCss) css += '\n' + factoryFontCss;
	} else if (opts.kind === 'standalone') {
		const fonts = await _rapierExportFontCss(styledRoot, {settings, css, theme, work});
		if (fonts) css += '\n' + fonts;
	}
	if (fontCss) css += '\n' + fontCss;
	if (typeof opts.afterFonts === 'function') await opts.afterFonts(styledRoot, {css, fontCss, settings, language, theme});
	if (work && needFrameYield(1.5)) await pause(work);
	const carrier = completePage ? await htmlExport()._rapierSharedSourceCarrier(context, styledRoot) : '';
	if (work && needFrameYield(1.5)) await pause(work);
	const bodyHtml = opts.skipHtml ? '' : work
		? await finishAsync(serializeTree(styledRoot), work) : styledRoot.innerHTML;
	if (work) await pause(work, .95);
	let page = '';
	if (!opts.skipHtml) {
		if (work && needFrameYield(1)) await yieldToFrame();
		const nonce = _rapierArtifactNonce();
		const layoutScript = opts.scripts !== false ? _rapierArtifactLayoutScript(styledRoot, nonce, {pictures:!opts.print}) : '';
		if (work && needFrameYield(1.5)) await yieldToFrame();
		const inkScript = !opts.print && opts.scripts !== false ? htmlExport()._rapierArtifactInkScript(styledRoot, nonce) : '';
		const htmlScript = !opts.print && opts.scripts !== false && styledRoot.querySelector('[data-rapier-html],[data-rapier-animation]') ? '<script nonce="' + nonce + '">' + htmlRuntimeSource().replace(/<\/script/gi, '<\\/script') + '</script>' : '';
		const previewMeta = _rapierPagePreviewMeta(styledRoot, pageTitle);
		if (work && needFrameYield(1.5)) await yieldToFrame();
		page = '<!DOCTYPE html>\n'
			+ '<html lang="' + escapeRapierHtmlText(language) + '" data-rapier-theme="' + theme + '" data-highlights="' + highlights + '" data-invert-image-alpha="' + (invertImageAlpha ? 'on' : 'off') + '">\n'
			+ '<head>\n<meta charset="UTF-8">\n' + (carrier ? RapierPageReturnAddress.PAGE_SEED + '\n' : '')
			+ '<meta name="viewport" content="width=device-width, initial-scale=1">\n'
			+ '<meta name="responsive-embedded-sizing" content="allow-origins=*">\n'
			+ '<meta http-equiv="Content-Security-Policy" content="' + _rapierExportedPageCsp(layoutScript || inkScript || htmlScript ? nonce : '', includeFonts || !!fontCss || !!factoryFontCss) + '">\n'
			+ '<meta name="referrer" content="no-referrer">\n'
			+ '<link rel="icon" href="data:,">\n'
			+ previewMeta
			+ '<meta name="generator" content="Rapier ' + escapeRapierHtmlText(version) + '">\n'
			+ '<title>' + escapeRapierHtmlText(pageTitle) + '</title>\n'
			+ '<style>' + css + '</style>\n</head>\n'
			+ '<body class="' + bodyClass + '">' + (templatePage ? '<div class="rapier-template-border" aria-hidden="true"></div>' : '') + '<main class="' + docClass + '" data-md-theme="' + theme + '">'
			+ bodyHtml + '</main>' + carrier + layoutScript + inkScript + htmlScript + '</body>\n</html>';
	}
	const resolvedFontRequests = !fontCss ? [] : work
		? await fontRequestsAsync(styledRoot, {settings, css, fontCss}, work)
		: fontRequests(styledRoot, {settings, css, fontCss});

	return {
		html: page,
		filename: base + '.html',
		bodyHtml,
		...(opts.skipHtml ? {styledRoot} : {}),
		css,
		fontCss,
		fontRequests: resolvedFontRequests,
		settings,
		templatePage: templatePage && {url: templatePage.url, width: templatePage.width, height: templatePage.height, margins: templatePage.margins},
		docClass,
		language,
		metadata,
		documentTitle: settings && settings.title ? pageTitle : '',
	};
}

function _rapierTemplatePage(canonical, settings, root, paperTheme = 'light') {
	if (!isTemplatePage(canonical)) return null;
	const paper = pageSizeOf(settings);
	let url = '';
	for (const paragraph of root.querySelectorAll(':scope > p[data-md-layout]')) {
		const image = paragraph.querySelector('img');
		const layout = globalThis.RapierMarkdownLayout.parseLayoutAttribute(paragraph.getAttribute('data-md-layout'));
		const source = image?.getAttribute('src') || '';
		if (isPageBorderLayout(layout) && globalThis.RapierImageAssets.dataImage(source)) { url = source; paragraph.remove(); break; }
	}
	if (!url) return null;
	const width = paper.width / 15, height = paper.height / 15;
	const margins = ['top', 'right', 'bottom', 'left'].map(side => (settings?.geometry?.[side] ?? 1440) / 15);
	const padding = margins.map(value => value + 'px').join(' ');
	const ground = 'background:var(--rapier-template-border) 0 0/100% 100% no-repeat';
	const shown = paperTheme !== 'light' && globalThis.RapierImageAssets.dataImage(url)?.codec === 'image/svg+xml' ? _rapierDarkPaperSvgUrl(url, '#fafafa') : url;
	const screenInk = shown !== url ? '@media screen' + (paperTheme === 'system' ? ' and (prefers-color-scheme:dark)' : '')
		+ '{:root{--rapier-template-border:url("' + shown + '")}}\n' : '';
	const css = ':root{--rapier-template-border:url("' + url + '")}\n'
		+ screenInk + '@media screen{.rapier-template-border{display:none}body{background:var(--md-color-inset)}.rapier-page{box-sizing:border-box;width:min(100%,' + width + 'px);min-height:' + height + 'px;margin:0 auto;padding:' + padding
		+ ';background:var(--rapier-template-border) 0 0/100% ' + height + 'px repeat-y,var(--md-color-bg);color:var(--md-color-text)}}\n'
		+ '@media screen and (max-width:' + width + 'px){.rapier-page{min-height:auto;aspect-ratio:' + width + '/' + height + ';padding:'
		+ margins.map(value => 'min(' + value + 'px,' + Number((value / width * 100).toFixed(4)) + '%)').join(' ') + ';background-size:100% auto,auto}}\n'
		+ '@media print{@page{size:' + width + 'px ' + height + 'px;margin:0}html,body{margin:0;print-color-adjust:exact}'
		+ '.rapier-page{box-sizing:border-box;width:auto;max-width:none;margin:0;padding:' + padding + '!important;position:relative!important;z-index:1;box-decoration-break:clone;-webkit-box-decoration-break:clone}'
		+ '.rapier-template-border{display:block;position:fixed;left:0;top:0;width:' + width + 'px;height:' + height + 'px;z-index:0;' + ground + '}}';
	return {url, width, height, margins, css};
}

function _rapierDarkPaperSvgUrl(url, paperInk) {
	const ink = globalThis.RapierImageInspection?.inkForPaper;
	if (typeof ink !== 'function') return url;
	let text;
	try { text = new TextDecoder('utf-8', {fatal: true}).decode(globalThis.RapierImageAssets.decodeDataImageBytes(url).bytes); }
	catch (_) { return url; }
	const inked = ink(text, {dark: true, paperInk});
	if (inked === text) return url;
	return globalThis.RapierImageAssets.svgDataURL(new TextEncoder().encode(inked));
}

function _rapierPagePreviewMeta(root, fallbackTitle) {
	const words = node => String(node?.textContent || '').replace(/\s+/g, ' ').trim();
	const title = words(root.querySelector('h1,h2,h3,h4,h5,h6')) || String(fallbackTitle || '');
	const text = [...root.querySelectorAll('p')].map(words).find(line => line.length >= 20) || '';
	const sentence = /^.{20,300}?[.!?](?=\s|$)/.exec(text)?.[0] || (text.length <= 200 ? text : text.slice(0, 200).replace(/\s+\S*$/, '') + '…');
	const meta = (key, name, value) => '<meta ' + key + '="' + name + '" content="' + escapeRapierHtmlText(value) + '">\n';
	return (sentence ? meta('name', 'description', sentence) : '') + (title ? meta('property', 'og:title', title) : '') +
		(sentence ? meta('property', 'og:description', sentence) : '');
}

function _rapierProjectStyledRoot(semanticRoot, options) { return finish(_rapierProjectStyledRootSteps(semanticRoot, options)); }

async function _rapierProjectStyledRootAsync(semanticRoot, options = {}) { return finishAsync(_rapierProjectStyledRootSteps(semanticRoot, options), options.work); }

function* _rapierProjectStyledRootSteps(semanticRoot, options) {
	const opts = options || {};
	const root = yield* cloneTree(semanticRoot);
	for (const token of root.querySelectorAll('.rapier-source-token--softbreak')) { yield;
		if (token.getAttribute('data-rapier-source') !== '%0A') token.replaceWith(...token.childNodes);
		else if (token.previousSibling?.classList?.contains('callout__label')) token.remove();
		else token.replaceWith(root.ownerDocument.createTextNode(token.closest('pre') ? '\n' : ' '));
	}
	const metadata = opts.metadata || {};

	if (metadata.docKind !== 'markdown') {
		const pre = root.querySelector('pre');
		const code = pre && pre.querySelector(':scope > code');
		if (pre) {
			pre.className = 'artifact-flat ' + (metadata.docKind === 'code'
				? 'artifact-flat--code'
				: 'artifact-flat--text');
		}
		if (code) {
			const lang = _rapierLanguageClass(code) || String(metadata.codeLang || '');
			code.classList.add('artifact-code');
			if (metadata.docKind === 'code') {
				const colored = _rapierArtifactHighlight(code.textContent || '', lang);
				_rapierPaintCode(code, opts.sanitized ? sanitizeRapierHtml(colored, 'export') : colored);
			}
			if (lang) code.classList.add('language-' + String(lang).replace(/[^a-z0-9_-]/gi, ''));
		}
	} else {
		let codeLeft = opts.codeBudget >= 0 ? opts.codeBudget : Infinity;
		for (const code of root.querySelectorAll('pre > code')) { yield;
			if (code.parentElement?.classList.contains('diagram-source') &&
					code.closest('.diagram-block')?.getAttribute('data-diagram-state') === 'ready') continue;
			const lang = _rapierLanguageClass(code) || 'text';
			if ((codeLeft -= code.textContent.length) < 0) { code.replaceChildren(document.createTextNode(code.textContent)); continue; }
			const colored = _rapierArtifactHighlight(code.textContent || '', lang);
			_rapierPaintCode(code, opts.sanitized ? sanitizeRapierHtml(colored, 'export') : colored);
		}

		for (const table of root.querySelectorAll('table')) { yield;
			if (table.parentElement && table.parentElement.classList.contains('table-scroll-wrap')) continue;
			const wrap = document.createElement('div');
			wrap.className = 'table-scroll-wrap';
			table.parentNode.insertBefore(wrap, table);
			wrap.appendChild(table);
		}

		for (const math of root.querySelectorAll('math[display="block"]')) { yield;
			if (math.closest('svg') || math.closest('.math-display-wrap')) continue;
			const wrap = document.createElement('span');
			wrap.className = 'math-display-wrap';
			math.parentNode.insertBefore(wrap, math);
			wrap.appendChild(math);
		}

		for (const input of root.querySelectorAll('input[type="checkbox"]')) { yield;
			const item = input.closest('.task-list-item');
			if (item) {
				const label = item.cloneNode(true);
				for (const node of label.querySelectorAll('input,ul,ol')) { yield; node.remove(); }
				input.setAttribute('aria-label', String(label.textContent || '').replace(/\s+/g, ' ').trim() || 'Task');
			}
			input.disabled = !!opts.print || !item;
			if (input.disabled) { input.setAttribute('aria-disabled', 'true'); continue; }
			input.removeAttribute('aria-disabled');
			input.removeAttribute('aria-checked');
			input.setAttribute('autocomplete', 'off');
			input.setAttribute('title', 'Ticks change this view, not the saved file.');
		}

		if (opts.print) for (const details of root.querySelectorAll('details')) { yield; details.open = true; }
	}

	yield* _rapierPrefixPortableAnchorsSteps(root, opts.baseName || metadata.filename || 'document');

	if (opts.sanitized) {
		const caches = root.querySelectorAll('.diagram-cache');
		yield;
		for (const cache of caches) {
			if (needFrameYield(12)) yield FORCE_FRAME_YIELD;
			cache.innerHTML = sanitizeRapierHtml(cache.innerHTML, 'export');
			yield;
		}
	}
	const admitted = opts.sanitized ? root : yield* cleanTree(root, sanitizeRapierHtml, 'export');
	for (const list of admitted.querySelectorAll('ol[start]')) {
		yield;
		const start = list.getAttribute('start');
		if (/^-?\d{1,9}$/.test(start)) list.style.setProperty('counter-reset', 'rapier-ol ' + (Number(start) - 1));
	}
	return admitted;
}

function _rapierPaintCode(el, html) {
	el.innerHTML = html;
	el.classList.add('tok');
}

function _rapierPrefixPortableAnchors(root, baseName, state = null) { return finish(_rapierPrefixPortableAnchorsSteps(root, baseName, state)); }

function _rapierPortableAnchorId(baseName, id) {
	const slug = String(baseName || 'document').toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '') || 'document';
	return 'rapier-anchor-' + slug + '-' + (String(id).replace(/[^a-z0-9_-]+/gi, '-').replace(/^-+|-+$/g, '') || 'anchor');
}

function* _rapierPrefixPortableAnchorsSteps(root, baseName, state = null) {
	const ids = state?.ids || new Map(), svgIds = new Map();
	const used = state?.used || new Set();
	const deferDocumentHrefs = state?.deferDocumentHrefs === true, plain = [];
	const scopeOf = element => {
		if (typeof element?.closest !== 'function') return null;
		let svg = element.closest('svg');
		while (typeof svg?.parentElement?.closest === 'function' && svg.parentElement.closest('svg')) svg = svg.parentElement.closest('svg');
		return svg;
	};

	const idElements = root.querySelectorAll('[id]');
	yield;
	for (const element of idElements) { yield;
		const oldId = element.id;
		if (!oldId) continue;
		const first = _rapierPortableAnchorId(baseName, oldId);
		let nextId = first;
		let suffix = 2;
		while (used.has(nextId)) nextId = first + '-' + suffix++;
		used.add(nextId);
		if (!ids.has(oldId)) ids.set(oldId, nextId);
		const svg = scopeOf(element);
		if (svg) {
			let local = svgIds.get(svg);
			if (!local) svgIds.set(svg, local = new Map());
			if (!local.has(oldId)) local.set(oldId, nextId);
		}
		element.id = nextId;
		if (/^h[1-6]$/.test(element.localName)) plain.push([element, nextId, oldId]);
	}
	const plainNames = Object.create(null);
	for (const [heading, id] of plain) { yield;
		const base = String(heading.textContent || '').normalize('NFC').trim().toLowerCase().replace(/[^\w\s-]/g, '').replace(/\s+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '') || 'heading';
		let name = base;
		while (Object.hasOwn(plainNames, name)) name = base + '-' + (++plainNames[base]);
		plainNames[name] = 0;
		if (!ids.has(name)) ids.set(name, id);
	}
	for (const [heading, id, oldId] of plain) {
		if (!oldId.startsWith('heading-') || /^\s*heading\b/i.test(heading.textContent || '')) continue;
		if (!ids.has(oldId.slice(8))) ids.set(oldId.slice(8), id);
	}

	const allElements = root.querySelectorAll('*');
	yield;
	for (const element of allElements) { yield;
		const svg = scopeOf(element), local = svgIds.get(svg);
		const rewriteId = value => (svg ? local?.get(value) : ids.get(value)) || '';
		const decodeFragment = value => { try { return decodeURIComponent(value); } catch (_) { return value; } };
		const iriProperty = /^(?:fill|stroke|filter|clip-path|mask|marker(?:-start|-mid|-end)?|cursor)$/;
		const rewriteUrls = value => value.replace(/url\(\s*(?:"((?:\\[\s\S]|[^"\\])*)"|'((?:\\[\s\S]|[^'\\])*)'|((?:\\(?:[0-9a-f]{1,6}\s?|[^\r\n\f])|[^\s\\()])+))\s*\)/gi, (whole, double, single, bare) => {
			const target = (double ?? single ?? bare).replace(/\\(?:([0-9a-f]{1,6})(?:\r\n|[ 	\r\n\f])?|([\s\S]))/gi, (escape, hex, plain) => {
				const point = hex && parseInt(hex, 16);
				return hex ? (point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : '\ufffd') : plain;
			});
			const mapped = target[0] === '#' && rewriteId(decodeFragment(target.slice(1)));
			return mapped ? 'url(#' + mapped + ')' : whole;
		});
		if (deferDocumentHrefs && !svg) continue;
		for (const attribute of Array.from(element.attributes)) {
			const name = attribute.name, value = attribute.value;
			if (name === 'href' || name === 'xlink:href') {
				const fragment = value.slice(1), decoded = decodeFragment(fragment);
				const navigation = element.localName === 'a' || element.localName === 'area';
				const next = value[0] === '#' && (navigation
					? rewriteId(fragment) || rewriteId(decoded) || ids.get(fragment) || ids.get(decoded)
					: rewriteId(svg ? decoded : fragment));
				if (next) element.setAttribute(name, '#' + next);
			} else if (name === 'for' || name === 'list') {
				const next = rewriteId(value);
				if (next) element.setAttribute(name, next);
				else element.removeAttribute(name);
			} else if (name === 'headers' || name === 'aria-labelledby' || name === 'aria-describedby') {
				const next = value.trim().split(/\s+/).map(rewriteId).filter(Boolean).join(' ');
				if (next) element.setAttribute(name, next);
				else element.removeAttribute(name);
			} else if (svg && name === 'style') {
				for (const property of Array.from(element.style)) {
					if (!iriProperty.test(property)) continue;
					const before = element.style.getPropertyValue(property), next = rewriteUrls(before);
					if (next !== before) element.style.setProperty(property, next, element.style.getPropertyPriority(property));
				}
			} else if (svg && iriProperty.test(name)) {
				const next = rewriteUrls(value);
				if (next !== value) element.setAttribute(name, next);
			}
		}
	}
}

function _rapierDocumentSettingsOf(canonical) {
	const spec = globalThis.RapierMarkdownSpec;
	if (!spec || typeof spec.readDocumentSettings !== 'function') return null;
	try { return spec.readDocumentSettings(String(canonical || '')); }
	catch (_) { return null; }
}

function _rapierDocumentSettingsCss(settings) {
	const spec = globalThis.RapierMarkdownSpec;
	if (!settings || !spec || typeof spec.documentSettingsStyle !== 'function') return '';
	const style = spec.documentSettingsStyle(settings) || '';
	const page = typeof spec.documentSettingsPageRule === 'function' ? spec.documentSettingsPageRule(settings) : null;
	return style && page ? style + '\n' + page : style || page || '';
}

function _rapierExportedPageCsp(nonce, fonts) {
	return "default-src 'none'; connect-src 'none'; frame-src 'self'; img-src data:; style-src 'unsafe-inline'; "
		+ (fonts ? "font-src data:; " : '')
		+ "script-src " + (nonce ? "'nonce-" + nonce + "'" : "'none'") + "; base-uri 'none'; form-action 'none'";
}

function _rapierArtifactNonce() {
	const bytes = new Uint8Array(18);
	crypto.getRandomValues(bytes);
	return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function _rapierSharedSourceHash(source, work = null) {
	if (work && typeof globalThis._rapierExportWorkerCall === 'function' && source.length > 32768) {
		const out = await globalThis._rapierExportWorkerCall('sha256', {}, [], work, source);
		return out.hex;
	}
	const bytes = work ? await finishAsync(encodeUtf8Steps(source), work) : new TextEncoder().encode(source);
	const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
	return Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join('');
}

function _rapierSharedResolve(text, ids, images, definitions) {
	if (!ids.length) return { text, broken: false };
	const id = '(' + ids.map(value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + ')';
	let broken = false;
	const src = value => {
		const found = images.get(value);
		if (!globalThis.RapierImageAssets.dataImage(found)) { broken = true; return null; }
		return found;
	};
	const inline = new RegExp('(\\]\\([ \\t\\r\\n]*(?:&lt;)?)#' + id + '(?=>?[ \\t\\r\\n]*\\)|>?[ \\t\\r\\n]+["\'(])', 'g');
	const definition = new RegExp('(^[ \\t>]*(?:(?:[-+*]|\\d{1,9}[.)])[ \\t]+[ \\t>]*)*\\[((?:\\\\.|[^\\]\\\\])+)\\]:[ \\t]*(?:(?:\\r\\n|\\r|\\n)[ \\t>]*)?(?:&lt;)?)#' + id + '(?=>?[ \\t]*$|>?[ \\t]+["\'(])', 'gm');
	const swapInline = (match, lead, value) => { const found = src(value); return found == null ? match : lead + found; };
	const swapDefinition = (match, lead, label, value) => {
		const decoded = _rapierSharedDecode(label), quoted = decoded.replace(/\r?\n[ \t]*(?:>[ \t]*)+/g, ' ');
		if (!definitions.has(md.utils.normalizeReference(decoded)) && !definitions.has(md.utils.normalizeReference(quoted))) return match;
		const found = src(value);
		return found == null ? match : lead + found;
	};
	return { text: text.replace(inline, swapInline).replace(definition, swapDefinition), broken };
}

async function _rapierReadSharedDocument(text, filename) {
	const html = String(text);
	if (!/\.html?$/i.test(filename || '') || !html.includes('type="' + _RAPIER_SHARED_SOURCE_TYPE + '"')) return null;
	const template = document.createElement('template');
	template.innerHTML = html;
	const invalid = () => { throw new Error('The editable source in this web page is incomplete or changed'); };
	const carriers = Array.from(template.content.querySelectorAll('script[type="' + _RAPIER_SHARED_SOURCE_TYPE + '"]')).filter(row => row.id !== 'rapier-base');
	if (carriers.length !== 1) return invalid();
	const carrier = carriers[0];
	const name = carrier.getAttribute('data-filename') || '', kind = carrier.getAttribute('data-kind'), sha256 = carrier.getAttribute('data-sha256') || '';
	const ids = (carrier.getAttribute('data-images') || '').split(/\s+/).filter(Boolean);
	const definitionTokens = (carrier.getAttribute('data-image-definitions') || '').split(/\s+/).filter(Boolean);
	if (!_rapierDocumentNameIsAdmissible(name) || !['markdown', 'text', 'code'].includes(kind) || !/^[0-9a-f]{64}$/.test(sha256) ||
			ids.some(id => !_RAPIER_SHARED_ID.test(id)) || definitionTokens.some(token => !_RAPIER_SHARED_DEFINITION.test(token))) return invalid();
	let definitions;
	try { definitions = new Set(definitionTokens.map(decodeURIComponent)); } catch (_) { return invalid(); }
	let source = carrier.textContent;
	if (source.startsWith('\n')) source = source.slice(1);
	if (source.endsWith('\n')) source = source.slice(0, -1);
	source = source.replace(/&#13;/g, '\r');
	const images = new Map();
	for (const element of template.content.querySelectorAll('img[id]')) images.set(element.id, images.has(element.id) ? null : element.getAttribute('src'));
	const resolved = _rapierSharedResolve(source, ids, images, definitions);
	source = _rapierSharedDecode(resolved.text);
	if (resolved.broken || source.length > RapierTextCodec.maxDocumentBytes || await _rapierSharedSourceHash(source) !== sha256) return invalid();
	const bom = source.charCodeAt(0) === 0xFEFF;
	if (RapierTextCodec.normalizeDocument(source) !== (bom ? source.slice(1) : source)) return invalid();
	const parts = RapierLedgerCarried ? RapierLedgerCarried.readParts(source, Array.from(template.content.querySelectorAll('#rapier-ledger, #rapier-authorship'))) : {};
	const comparisonBase = RapierLedgerCarried?.readBaseElements(Array.from(template.content.querySelectorAll('#rapier-base'))) || null;
	return {source, filename: name, kind, bom, ...parts, comparisonBase};
}

function _rapierSharedPageFallbackCss(clearOnly = false) {
	const clear = '.rapier-page>:is(pre,table,hr,figure,.table-scroll-wrap,.math-display-wrap){clear:both}\n';
	return clearOnly ? clear : `
.rapier-page{display:flow-root}
.rapier-page>:first-child{margin-top:0}
.md-render h1{display:flow-root}
` + clear;
}

function _rapierShareWrapKind(element) {
	if (globalThis.RapierMarkdownLayout.wrapTextBlock(element)) return 'prose';
	const image = element.tagName === 'P' ? element.querySelector('img') : null;
	if (image && globalThis.RapierImageLayout.imageOnly(element, image)) return 'picture';
	if (element.tagName === 'P' && !element.textContent.trim() && !image) return 'metadata';
	return null;
}

function _rapierSharePictureParagraph(image) {
	const occurrence = image.parentElement.tagName === 'A' ? image.parentElement : image;
	if (occurrence !== image && (occurrence.children.length !== 1 || occurrence.textContent.trim())) return null;
	const paragraph = occurrence.parentElement;
	if (!paragraph || paragraph.tagName !== 'P' || paragraph.children.length !== 1 || paragraph.textContent.trim()) return null;
	return paragraph;
}

function _rapierSharedPageLayout(root) { return finish(_rapierSharedPageLayoutSteps(root)); }

function* _rapierSharedPageLayoutSteps(root) {
	const assignments = [];
	for (const image of root.querySelectorAll('img[data-rapier-image-layout]')) {
		yield;
		const layout = globalThis.RapierMarkdownLayout.parseLayoutAttribute(image.getAttribute('data-rapier-image-layout'));
		if (layout?.wrap !== 'around' && layout?.wrap !== 'beside' && layout?.wrap !== 'box') continue;
		const paragraph = _rapierSharePictureParagraph(image);
		if (!paragraph) continue;
		const owner = globalThis.RapierMarkdownLayout.wrapNeighbour(paragraph, _rapierShareWrapKind);
		if (owner) assignments.push({image, paragraph, layout, owner});
	}
	for (const {image, paragraph, layout, owner} of assignments) {
		yield;
		const side = (layout.x ?? 0) < 50 ? 'left' : 'right';
		paragraph.style.cssText = 'float:' + side + ';max-width:100%;margin:0 ' + (side === 'left' ? '1rem 1rem 0' : '0 1rem 1rem');
		if (layout.y > 0) {
			paragraph.style.marginTop = layout.y + 'em';
			paragraph.style.setProperty('shape-outside', 'inset(' + layout.y + 'em 0 0)');
		}
		image.style.margin = '0';
		const naturalWidth = Number(image.getAttribute('width')) || 0, naturalHeight = Number(image.getAttribute('height')) || 0;
		let turned = '';
		const turnedCorners = (bounds, width, height, rad) => {
			const cos = Math.cos(rad), sin = Math.sin(rad), round = value => Math.round(value * 100) / 100 + '%';
			return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([x, y]) => {
				const dx = x * width / 2, dy = y * height / 2;
				return round(50 + (dx * cos - dy * sin) / bounds.width * 100) + ' ' + round(50 + (dx * sin + dy * cos) / bounds.height * 100);
			}).join(', ');
		};
		if (layout.rotate && naturalWidth > 0 && naturalHeight > 0) {
			const rad = layout.rotate * Math.PI / 180, aspect = naturalHeight / naturalWidth;
			image.style.maxWidth = 'none';
			if (layout.width != null) {
				let width = layout.width, height = width * aspect;
				let bounds = globalThis.RapierImageLayout.rotatedBoundsRad(width, height, rad);
				if (bounds.width > 100) {
					const scale = 100 / bounds.width;
					width *= scale;
					height *= scale;
					bounds = globalThis.RapierImageLayout.rotatedBoundsRad(width, height, rad);
				}
				turned = turnedCorners(bounds, width, height, rad);
				paragraph.style.width = bounds.width + '%';
				paragraph.style.paddingTop = ((bounds.height - height) / 2) + '%';
				paragraph.style.paddingBottom = ((bounds.height - height) / 2) + '%';
				image.style.width = (width / bounds.width * 100) + '%';
				image.style.marginLeft = image.style.marginRight = (((bounds.width - width) / 2) / bounds.width * 100) + '%';
			} else {
				const bounds = globalThis.RapierImageLayout.rotatedBoundsRad(naturalWidth, naturalHeight, rad);
				turned = turnedCorners(bounds, naturalWidth, naturalHeight, rad);
				paragraph.style.width = bounds.width + 'px';
				paragraph.style.paddingTop = ((bounds.height - naturalHeight) / 2) + 'px';
				paragraph.style.paddingBottom = ((bounds.height - naturalHeight) / 2) + 'px';
				image.style.width = naturalWidth + 'px';
				image.style.marginLeft = image.style.marginRight = ((bounds.width - naturalWidth) / 2) + 'px';
			}
		} else if (layout.lines != null) {
			image.style.width = 'auto';
			image.style.height = globalThis.RapierMarkdownLayout.linesHeightCss(layout.lines);
		} else {
			if (layout.width != null) paragraph.style.width = layout.width + '%';
			else if (image.getAttribute('width')) paragraph.style.width = image.getAttribute('width') + 'px';
			if (layout.width != null || image.getAttribute('width')) image.style.width = '100%';
		}
		if (layout.rotate) { image.style.transform = 'rotate(' + layout.rotate + 'deg)'; image.style.transformOrigin = '50% 50%'; }
		if (turned) paragraph.style.setProperty('shape-outside', 'polygon(' + turned + ') padding-box');
		if (layout.wrap === 'around' && !layout.rotate && !layout.y && layout.width == null && !image.dataset.rapierContour?.endsWith('-box')) {
			const src = image.getAttribute('src');
			if (src) {
				paragraph.style.setProperty('shape-outside', 'url("' + src + '")');
				paragraph.style.setProperty('shape-image-threshold', '0.1');
			}
		}
		paragraph.classList.add('rapier-wrap-picture');
		owner.before(paragraph);
	}
	const positionedAssignments = [];
	for (const image of root.querySelectorAll('img[data-rapier-image-layout]')) {
		yield;
		const layout = globalThis.RapierMarkdownLayout.parseLayoutAttribute(image.getAttribute('data-rapier-image-layout'));
		if (layout?.wrap !== 'behind' && layout?.wrap !== 'front') continue;
		const paragraph = _rapierSharePictureParagraph(image);
		if (paragraph) positionedAssignments.push({image, paragraph, layout, owner: globalThis.RapierMarkdownLayout.wrapNeighbour(paragraph, _rapierShareWrapKind)});
	}
	for (const {image, paragraph, layout, owner} of positionedAssignments) {
		yield;
		paragraph.style.cssText = 'position:relative;height:0;margin:0;padding:0;line-height:0';
		const x = layout.x, naturalWidth = Number(image.getAttribute('width')) || 0;
		if (layout.lines != null) { image.style.width = 'auto'; image.style.height = globalThis.RapierMarkdownLayout.linesHeightCss(layout.lines); }
		else if (layout.width != null) image.style.width = layout.width + '%';
		else if (naturalWidth > 0) image.style.width = naturalWidth + 'px';
		image.style.left = x == null ? '0' : layout.width != null ? Math.max(0, Math.min(100 - layout.width, x - layout.width / 2)) + '%'
			: naturalWidth > 0 ? 'calc(' + x + '% - ' + (naturalWidth / 2) + 'px)' : x + '%';
		image.style.position = 'absolute';
		image.style.top = (layout.y || 0) + 'em';
		image.style.margin = '0';
		if (layout.rotate) { image.style.transform = 'rotate(' + layout.rotate + 'deg)'; image.style.transformOrigin = '50% 50%'; }
		if (layout.wrap === 'behind') image.style.zIndex = '-1';
		paragraph.classList.add('rapier-positioned-picture');
		if (owner && owner !== paragraph.nextElementSibling) owner.before(paragraph);
	}
	const positioned = new Set([...assignments, ...positionedAssignments].map(row => row.image));
	for (const image of root.querySelectorAll('img[data-rapier-image-layout]')) {
		yield;
		if (positioned.has(image)) continue;
		const layout = globalThis.RapierMarkdownLayout.parseLayoutAttribute(image.getAttribute('data-rapier-image-layout'));
		if (!layout?.rotate) continue;
		image.style.transform = 'rotate(' + layout.rotate + 'deg)';
		image.style.transformOrigin = '50% 50%';
		const naturalWidth = Number(image.getAttribute('width')) || 0, naturalHeight = Number(image.getAttribute('height')) || 0;
		if (naturalWidth > 0 && naturalHeight > 0) {
			const rad = layout.rotate * Math.PI / 180;
			const width = layout.width != null && !layout.lines ? layout.width : naturalWidth, height = layout.width != null && !layout.lines ? layout.width * naturalHeight / naturalWidth : naturalHeight;
			const unit = layout.width != null && !layout.lines ? '%' : 'px';
			const boundWidth = width * Math.abs(Math.cos(rad)) + height * Math.abs(Math.sin(rad));
			const boundHeight = width * Math.abs(Math.sin(rad)) + height * Math.abs(Math.cos(rad));
			image.style.display = 'block';
			image.style.marginLeft = image.style.marginRight = ((boundWidth - width) / 2) + unit;
			image.style.marginTop = image.style.marginBottom = ((boundHeight - height) / 2) + unit;
		}
	}
}

async function _rapierRequireOfflinePageImages(root, work = null) {
	const missing = [], seenData = new Map();
	const embedded = value => {
		const key = String(value || '').trim();
		if (seenData.has(key)) return seenData.get(key);
		const ok = !!globalThis.RapierImageAssets.dataImage(key);
		if (key.length <= 4096 || seenData.size < 256) seenData.set(key, ok);
		return ok;
	};
	const requireResource = (value, label) => {
		const source = String(value || '').trim();
		if (!source || source.startsWith('#') || embedded(source)) return;
		missing.push(label + ': ' + (source.startsWith('data:') ? '(unsupported embedded resource)' : source));
	};
	for (const [index, image] of [...root.querySelectorAll('img,[data-rapier-remote-src],image,source[srcset]')].entries()) {
		if (work && (index & 15) === 0 && needFrameYield(2.5)) await pause(work);
		const tag = image.tagName.toLowerCase();
		const src = image.getAttribute('data-rapier-remote-src') ?? image.getAttribute(tag === 'image' ? 'href' : 'src') ?? image.getAttribute('xlink:href') ?? '';
		const srcset = image.getAttribute('srcset') || '';
		const sources = [];
		const picture = image.parentElement?.tagName.toLowerCase() === 'picture' && image.parentElement;
		const alternative = picture && [...picture.querySelectorAll('source[srcset]')].some(source => source.getAttribute('srcset').trim());
		if (tag !== 'source' && (src || !srcset && !alternative)) sources.push(src);
		for (let at = 0; at < srcset.length;) {
			while (at < srcset.length && /[\t\n\f\r ,]/.test(srcset[at])) at++;
			const start = at;
			while (at < srcset.length && !/[\t\n\f\r ]/.test(srcset[at])) at++;
			const candidate = srcset.slice(start, at);
			if (!candidate) break;
			sources.push(candidate.replace(/,+$/, ''));
			if (candidate.endsWith(',')) continue;
			while (at < srcset.length && srcset[at++] !== ',') {}
		}
		const alt = image.getAttribute('data-rapier-remote-alt') ?? image.getAttribute('alt') ?? '';
		for (const source of new Set(sources)) {
			if (embedded(source)) continue;
			const destination = /^data:/i.test(source) ? '(unsupported embedded image)' : source || '(missing image source)';
			missing.push('Picture ' + (index + 1) + (alt ? ' — ' + alt : '') + ': ' + destination);
		}
	}
	const sourceTags = new Set(['audio', 'video', 'source', 'track', 'input', 'iframe', 'embed', 'script']);
	const cssAttributes = new Set(['style', 'fill', 'stroke', 'filter', 'clip-path', 'mask', 'marker-start', 'marker-mid', 'marker-end', 'cursor', 'color-profile']);
	let scanned = 0;
	const allNodes = root.querySelectorAll('*');
	if (work && needFrameYield(2.5)) await pause(work);
	for (const element of allNodes) {
		if (work && (++scanned & 31) === 0 && needFrameYield(2.5)) await pause(work);
		const tag = String(element.localName || element.tagName || '').toLowerCase();
		if (sourceTags.has(tag)) requireResource(element.getAttribute('src'), tag + ' source');
		if (element.hasAttribute('poster')) requireResource(element.getAttribute('poster'), tag + ' poster');
		if (element.hasAttribute('background')) requireResource(element.getAttribute('background'), tag + ' background');
		if (tag === 'object') requireResource(element.getAttribute('data'), 'object source');
		if (tag === 'link' || element.namespaceURI && element.namespaceURI.endsWith('svg') && tag !== 'a') {
			if (element.hasAttribute('href')) requireResource(element.getAttribute('href'), tag + ' href');
			if (element.hasAttribute('xlink:href')) requireResource(element.getAttribute('xlink:href'), tag + ' xlink:href');
		}
		for (const attribute of element.attributes || []) if (cssAttributes.has(attribute.name.toLowerCase())) {
			const rawValue = attribute.value;
			if (!rawValue.includes('(') && !rawValue.includes('\\')) continue;
			const urls = _rapierCssValueUrls(rawValue);
			if (urls === null) missing.push(tag + ' ' + attribute.name + ': (unresolved CSS resource)');
			else for (const url of urls) requireResource(url, tag + ' ' + attribute.name);
		}
	}
	if (!missing.length) return;
	throw Object.assign(new Error('Web page not written; embed these pictures and try again. ' + missing.join('; ')),
		{code: 'offline_image_unavailable', missing});
}

function _rapierCssValueUrls(value) {
	const urls = [], functions = [];
	let at = 0;
	const space = char => char !== undefined && /[\t\n\f\r ]/.test(char);
	const escape = () => {
		at++;
		if (value[at] === '\r' || value[at] === '\n' || value[at] === '\f') {
			if (value[at++] === '\r' && value[at] === '\n') at++;
			return '';
		}
		const hex = /^[\da-f]{1,6}/i.exec(value.slice(at));
		if (!hex) return value[at++] || '';
		at += hex[0].length;
		if (space(value[at]) && value[at++] === '\r' && value[at] === '\n') at++;
		const code = parseInt(hex[0], 16);
		return String.fromCodePoint(!code || code > 0x10ffff || code >= 0xd800 && code <= 0xdfff ? 0xfffd : code);
	};
	const string = () => {
		const quote = value[at++];
		let text = '';
		while (at < value.length) {
			if (value[at] === quote) { at++; return text; }
			if (/[\r\n\f]/.test(value[at])) return null;
			text += value[at] === '\\' ? escape() : value[at++];
		}
		return null;
	};
	const whitespace = () => {
		for (;;) {
			while (space(value[at])) at++;
			if (value.slice(at, at + 2) !== '/*') return;
			const end = value.indexOf('*/', at + 2);
			at = end < 0 ? value.length : end + 2;
		}
	};
	while (at < value.length) {
		whitespace();
		if (at >= value.length) break;
		const parent = functions.at(-1), char = value[at];
		if (char === '"' || char === "'") {
			const text = string();
			if (parent?.imageSet && parent.option) {
				if (text === null) return null;
				urls.push(text);
				parent.option = false;
			}
			continue;
		}
		if (char === ',') { if (parent?.imageSet) parent.option = true; at++; continue; }
		if (char === ')') { functions.pop(); at++; continue; }
		if (parent?.imageSet) parent.option = false;
		if (/[-\w\u0080-\uffff\\]/.test(char)) {
			let name = '';
			while (at < value.length && /[-\w\u0080-\uffff\\]/.test(value[at]))
				name += value[at] === '\\' ? escape() : value[at++];
			if (value[at] !== '(') continue;
			at++;
			name = name.toLowerCase();
			if (name !== 'url') { functions.push({imageSet: name === 'image-set' || name === '-webkit-image-set', option: true}); continue; }
			while (space(value[at])) at++;
			let url = '';
			if (value[at] === '"' || value[at] === "'") { url = string(); whitespace(); }
			else while (at < value.length && value[at] !== ')') url += value[at] === '\\' ? escape() : value[at++];
			if (url === null || value[at++] !== ')') return null;
			urls.push(url.trim());
			continue;
		}
		if (char === '(') functions.push({imageSet: false});
		at++;
	}
	return urls;
}

const _RAPIER_SHARED_SOURCE_TYPE = 'text/markdown';

const _RAPIER_SHARED_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,120}$/;

const _RAPIER_SHARED_DEFINITION = /^(?:[A-Za-z0-9\-_.!~*'()]|%[0-9A-Fa-f]{2})+$/;


const _rapierSharedDecode = text => text.replace(/&#35;/g, '#').replace(/&#13;/g, '\r').replace(/&lt;/g, '<').replace(/&amp;/g, '&');


function _rapierImageSources(tokens) {
  const sources = new Set();
  const visit = tokens => {
    for (const token of tokens || []) {
      if (token.type === 'image') sources.add(token.attrGet('src') || '');
      else if (token.children) visit(token.children);
    }
  };
  visit(tokens);
  return sources;
}

async function _rapierDataImageDestinationsAsync(source, work) {
	if (!source.includes('![')) return [];
	return runtime.dataImageDestinationsAsync ? runtime.dataImageDestinationsAsync(source, work)
		: _rapierImageDestinations(source, url => !!globalThis.RapierImageAssets.dataImage(url));
}

function _rapierImageDestinations(source, accepts) {
  if (!source.includes('![')) return [];
  const env = {}, tokens = md.parse(source, env), offsets = _rapierLineStartOffsets(source);
  const hrefs = _rapierImageSources(tokens), labels = new Set(), destinations = [], seen = new Set();
  const visit = rows => { for (const token of rows || []) {
    if (token.type === 'image' && token.meta?.mdImage?.reference) labels.add(token.meta.mdImage.reference);
    else if (token.children) visit(token.children);
  }};
  visit(tokens);
  const destinationAt = (start, stop, expected = null, extra = {}) => {
    const parsed = md.helpers.parseLinkDestination(source, start, stop);
    if (!parsed?.ok || parsed.pos <= start || parsed.pos > stop) return false;
    const destination = md.normalizeLink(parsed.str);
    if (expected !== null && destination !== expected || !hrefs.has(destination) || !accepts(destination)) return false;
    const outerStart = start;
    let end = parsed.pos, outerEnd = end, delimited = false;
    if (source[start] === '<' && source[end - 1] === '>') { start++; end--; delimited = true; }
    const key = start + ':' + end;
    if (!seen.has(key)) { seen.add(key); destinations.push({start, end, outerStart, outerEnd, delimited, destination, source: source.slice(start, end), ...extra}); }
    return true;
  };
  for (const image of _rapierScanMarkdownImages(source, tokens)) {
    if (image.kind !== 'inline') continue;
    let start = image.innerStart;
    while (start < image.innerEnd && /[ \t\r\n]/.test(source[start])) start++;
    destinationAt(start, image.innerEnd, null, {image});
  }
  const definitions = new Set();
  for (const token of tokens) {
    if (token.type !== 'reference_definition' || !token.map) continue;
    const label = token.meta?.label;
    if (!label || definitions.has(label)) continue;
    definitions.add(label);
    const destination = env.references?.[label]?.href;
    if (!labels.has(label) || !hrefs.has(destination) || !accepts(destination)) continue;
    const span = _rapierSourceLineSpan(source, offsets, token.map[0], token.map[1]);
    let found = false;
    for (let open = source.indexOf('[', span.start); open >= 0 && open < span.end; open = source.indexOf('[', open + 1)) {
      if (_rapierSourceCharEscaped(source, open)) continue;
      let close = open + 1;
      while (close < span.end && (source[close] !== ']' || _rapierSourceCharEscaped(source, close))) close++;
      if (source[close + 1] !== ':') continue;
      const rawLabel = source.slice(open + 1, close);
      const normalized = md.utils.normalizeReference(rawLabel);
      const unquoted = md.utils.normalizeReference(rawLabel.replace(/\r?\n[ \t]*(?:>[ \t]*)+/g, ' '));
      if (normalized !== label && unquoted !== label) continue;
      let start = close + 2;
      while (start < span.end) {
        if (/[ \t\r\n]/.test(source[start])) start++;
        else if (token.level > 0 && source[start] === '>') start++;
        else break;
      }
      if (destinationAt(start, span.end, destination, {reference: label, title: env.references[label].title || ''})) { found = true; break; }
    }
    if (!found) throw new Error('An image reference destination cannot be changed without altering its source');
  }
  return destinations.sort((left, right) => left.start - right.start);
}

function _rapierScanMarkdownImages(raw, parsedTokens = null) {
	const source = String(raw || '');
	const html = htmlImageRecord(source); if (html) return [html];
	const found = [];

	if (source.indexOf('![') < 0) return found;
	const max = source.length;
	const starts = _rapierLineStartOffsets(source);
	const tokens = parsedTokens || (md ? md.parse(source, _rapierMarkdownEnvironment()) : []);
	const rendered = [];
	const visit = rows => { for (const token of rows || []) {
		if (token.type === 'image') rendered.push(token);
		else if (token.children) visit(token.children);
	} };
	visit(tokens);
	const protectedRanges = tokens.filter(token => token.map &&
		['fence','code_block','html_block'].includes(token.type)).map(token =>
		({start:starts[token.map[0]],end:starts[token.map[1]] ?? max}));
	let protectedIndex = 0;
	for (let start = 0; start < max - 3; start++) {
		while (protectedRanges[protectedIndex]?.end <= start) protectedIndex++;
		const protectedRange = protectedRanges[protectedIndex];
		if (protectedRange && start >= protectedRange.start) { start = protectedRange.end-1; continue; }
		if (source[start] === '`' && !_rapierSourceCharEscaped(source,start)) {
			let width = 1;
			while (source[start+width] === '`') width++;
			let at = start+width, close = -1;
			while ((at = source.indexOf('`',at)) >= 0) {
				let count = 1; while (source[at+count] === '`') count++;
				if (count === width) { close = at+count; break; }
				at += count;
			}
			if (close >= 0) { start = close-1; continue; }
			start += width-1; continue;
		}
		if (source[start] === '<') {
			const html = /^(?:<!--[\s\S]*?-->|<\/?[A-Za-z](?:"[^"]*"|'[^']*'|[^'"<>])*?>)/.exec(source.slice(start));
			if (html) { start += html[0].length-1; continue; }
		}
		if (source.charCodeAt(start) !== 0x21 || source.charCodeAt(start + 1) !== 0x5b ||
				_rapierSourceCharEscaped(source, start)) continue;
		let cursor = start + 2;
		let bracketDepth = 1;
		for (; cursor < max; cursor++) {
			if (_rapierSourceCharEscaped(source, cursor)) continue;
			const code = source.charCodeAt(cursor);
			if (code === 0x5b) bracketDepth++;
			else if (code === 0x5d && --bracketDepth === 0) break;
		}
		if (bracketDepth !== 0) continue;
		const altStart = start + 2;
		const altEnd = cursor;
		const next = source.charAt(cursor + 1);
		if (next === '(') {
			const parenStart = cursor + 1;
			cursor = parenStart + 1;
			let parenDepth = 1;
			let quote = '';
			let angle = false;
			for (; cursor < max; cursor++) {
				if (_rapierSourceCharEscaped(source, cursor)) continue;
				const char = source.charAt(cursor);
				if (angle) {
					if (char === '>') angle = false;
					continue;
				}
				if (quote) {
					if (char === quote) quote = '';
					continue;
				}
				if (char === '<' && parenDepth === 1) { angle = true; continue; }
				if ((char === '"' || char === "'") && parenDepth === 1) { quote = char; continue; }
				if (char === '(') { parenDepth++; continue; }
				if (char === ')' && --parenDepth === 0) break;
			}
			if (parenDepth !== 0) continue;
			const end = cursor + 1;
			const innerStart = parenStart + 1;
			const innerEnd = cursor;
			const destination = _rapierParseMarkdownImageDestination(source.slice(innerStart, innerEnd));
			found.push({
				kind: 'inline', start, end, altStart, altEnd, parenStart, innerStart, innerEnd,
				altSource: source.slice(altStart, altEnd),
				destinationSource: destination.destination,
				titleSource: destination.title,
				referenceSource: '',
				source: source.slice(start, end),
			});
			start = end - 1;
			continue;
		}
		if (next === '[') {
			let refEnd = cursor + 2;
			for (; refEnd < max; refEnd++) {
				if (_rapierSourceCharEscaped(source, refEnd)) continue;
				if (source.charAt(refEnd) === ']') break;
			}
			if (refEnd >= max) continue;
			const end = refEnd + 1;
			found.push({
				kind: 'reference', start, end, altStart, altEnd,
				altSource: source.slice(altStart, altEnd),
				destinationSource: '', titleSource: '',
				referenceSource: source.slice(cursor + 1, end),
				source: source.slice(start, end),
			});
			start = end - 1;
		} else {
			const end = cursor + 1;
			found.push({kind: 'reference', start, end, altStart, altEnd, altSource: source.slice(altStart, altEnd),
				destinationSource: '', titleSource: '', referenceSource: '', source: source.slice(start, end)});
			start = end - 1;
		}
	}
	let consumed = 0;
	const openRunsList = _rapierImageOpenRunsList(tokens);
	const accepted = found.filter(image => {
		const text = image.source.replace(/\r\n?/g, '\n');
		const index = rendered.findIndex((token, at) => at >= consumed && text === token.meta?.mdImage?.source);
		if (index < 0) return false;
		const token = rendered[index]; image.renderIndex = index; consumed = index + 1; image.reference = token.meta.mdImage.reference; image.destination = token.attrGet('src');
		image.title = token.attrGet('title') || '';
		image.openRuns = openRunsList[index] || [];
		return true;
	});
	const targets = source.includes('<!--md-layout:') && md
		? globalThis.RapierMarkdownLayout.layoutTargets(source, md, _rapierMarkdownEnvironment()) : [];
	for (const image of accepted) {
		image.tokenEnd = image.end;
		const target = targets.find(row => row.imageOnly && row.marker && !row.reason &&
			row.start <= image.start && row.end >= image.end &&
			row.marker.start >= image.end && !source.slice(image.end, row.marker.start).trim());
		if (!target) continue;
		image.placement = target.layout;
		image.layoutStart = target.marker.start;
		image.placementSource = source.slice(image.tokenEnd, target.marker.end);
		image.end = target.marker.end;
		image.source = source.slice(image.start, image.end);
	}
	return accepted;
}

function _rapierParseMarkdownImageDestination(inner) {
	const source = String(inner || '');
	let start = 0;
	while (start < source.length && /\s/.test(source.charAt(start))) start++;
	if (source.charAt(start) === '<') {
		let end = start + 1;
		while (end < source.length && (source.charAt(end) !== '>' || _rapierSourceCharEscaped(source, end))) end++;
		if (end < source.length) {
			return {
				destination: source.slice(start, end + 1),
				title: source.slice(end + 1).trim(),
			};
		}
	}
	let depth = 0;
	let cursor = start;
	for (; cursor < source.length; cursor++) {
		if (_rapierSourceCharEscaped(source, cursor)) continue;
		const char = source.charAt(cursor);
		if (char === '(') depth++;
		else if (char === ')' && depth > 0) depth--;
		else if (/\s/.test(char) && depth === 0) break;
	}
	return {
		destination: source.slice(start, cursor),
		title: source.slice(cursor).trim(),
	};
}

function _rapierImageOpenRunsList(tokens) {
	const list = [];
	for (const block of tokens) {
		if (block.type !== 'inline' || !Array.isArray(block.children)) continue;
		const stack = [];
		for (const token of block.children) {
			if (token.type === 'image') { list.push(stack.slice()); continue; }
			if (token.meta?.typography && token.nesting === 1) {
				stack.push({open: token.meta.typography.open, close: token.meta.typography.close}); continue;
			}
			if (token.meta?.typography && token.nesting === -1) { stack.pop(); continue; }
			if (token.type === 'strong_open' || token.type === 'em_open' || token.type === 's_open') {
				stack.push({open: token.markup, close: token.markup});
				continue;
			}
			if (token.type === 'strong_close' || token.type === 'em_close' || token.type === 's_close') stack.pop();
		}
	}
	return list;
}

function _rapierArtifactLayoutScript(root, nonce = '', {pictures = true} = {}) {
  const dependencies = globalThis.RapierArtifactLayoutDependencies;
  const layoutOf = element => globalThis.RapierMarkdownLayout.parseLayoutAttribute(element.getAttribute('data-md-layout'));
  const pictureLayoutOf = image => globalThis.RapierMarkdownLayout.parseLayoutAttribute(image.getAttribute('data-rapier-image-layout'));
  const wrapping = pictures && ([...root.querySelectorAll('p[data-md-layout]')].some(element => ['around', 'beside', 'box', 'behind', 'front'].includes(layoutOf(element)?.wrap)) ||
       [...root.querySelectorAll('img[data-rapier-image-layout]')].some(image => pictureLayoutOf(image)?.rotate));
  const typography = _rapierArtifactTypographyScript(root);
  if (!wrapping && !typography) return '';
  if (!dependencies?.factories || typography && !dependencies.factories['layout/typography.mjs'])
    throw new Error('Offline typography requires the complete retained MIT layout factories');
  const modules = _rapierArtifactFactoryModules(dependencies, 'layout');
  const script = '/* Rapier export layout: SPDX-License-Identifier: MIT */\n' +
    '/* Pretext 1.0.0 + main 0d102a5cd933611e86a7e60bda7b4baa5995c6b0\n' + dependencies.license + '\n*/\n' +
    '(() => {\nconst modules = Object.create(null);\n' + modules +
    (wrapping ? '\n(' + htmlExport()._rapierProjectArtifactLayoutSource() +
    ')(document.querySelector("main.rapier-page"), modules["spec/md-layout.mjs"], modules["layout/model.mjs"], modules["layout/preparation.mjs"]);\n' : '') +
    typography + '\n})();';

  return '<script' + (nonce ? ' nonce="' + nonce + '"' : '') + '>\n' + script.replace(/<\/script/gi, '<\\/script') + '\n</script>';
}

function _rapierArtifactTypographyScript(root) {
  const pictures = root.querySelector('img[data-rapier-print-lines]');
  if (!pictures && !root.querySelector('p[data-md-hyphens="auto"],p[data-md-lines],p[data-md-caps="small"],p[data-md-hanging="on"]')) return '';
  return '(() => {\nconst typography = modules["layout/typography.mjs"].createTypography();\n' +
    (pictures ? 'const capitals = (' + createPrintCapitals.toString() + ')((' + createLineMeasurer.toString() + ')(),(' + linesHeight.toString() + '),(' + followingPrintProse.toString() + '));\n' : '') +
    'const root = document.querySelector("main.rapier-page"); const printMedia = matchMedia("print"); let frame = 0, width = -1, ready = null, printing = printMedia.matches;\n' +
    'const apply = () => { cancelAnimationFrame(frame); frame = 0; ' + (pictures ? 'if (printing) capitals.apply(root); else capitals.clear(root); ' : '') + 'if (printing && !(parseFloat(getComputedStyle(root).getPropertyValue("--rapier-print-width")) > 0)) { typography.clear(root); ready?.(); ready = null; return; } if (typography.apply(root, {all:printing}).pending) schedule(); else { ready?.(); ready = null; } };\n' +
    'const schedule = () => { if (!frame) frame = requestAnimationFrame(apply); };\n' +
    'globalThis.__RAPIER_EXPORT_READY__ = Promise.all([document.fonts?.ready, ...Array.from(root.querySelectorAll("img"), image => image.decode?.().catch(() => {}))]).then(() => new Promise(resolve => { ready = resolve; schedule(); }));\n' +
    'printMedia.addEventListener("change", () => { printing = printMedia.matches; schedule(); });\n' +
    'addEventListener("resize", schedule); addEventListener("beforeprint", () => { printing = true; apply(); });\n' +
    'addEventListener("scroll", schedule, {passive:true, capture:true});\n' +
    'for (const event of ["copy","cut"]) addEventListener(event, () => { if (typography.clearSelection(root)) schedule(); }, true);\n' +
    'addEventListener("afterprint", () => { printing = printMedia.matches; ' + (pictures ? 'capitals.clear(root); ' : '') + 'schedule(); });\n' +
    'root.addEventListener("load", schedule, true);\n' +
    'for (const event of ["loading","loadingdone","loadingerror"]) document.fonts?.addEventListener(event, () => { typography.invalidateFonts(document); schedule(); });\n' +
    'addEventListener("pagehide", () => { cancelAnimationFrame(frame); frame = 0; typography.retire(root); }); addEventListener("pageshow", schedule);\n' +
    'new ResizeObserver(() => { const next = root.getBoundingClientRect().width; if (next !== width) { width = next; schedule(); } }).observe(root);\n' +
    '})();';
}

  return {
    _rapierDataImageDestinationsAsync,
    _rapierSharedSourceFormsAsync: async (source, root, work) => htmlExport()._rapierSharedSourceFormsAsync(source, root, work),
    _rapierPrefixPortableAnchorsSteps,
    _rapierPortableAnchorId,
    _rapierProjectStyledRootAsync,
    _rapierBuildArtifact,
    _rapierBuildPublishedPage: async context => htmlExport()._rapierBuildPublishedPage(context),
    _rapierProjectStyledRoot,
    _rapierDocxRenderStyles: root => docxStyle()._rapierDocxRenderStyles(root),
    _rapierDocxRenderStylesAsync: (root, work) => docxStyle()._rapierDocxRenderStylesAsync(root, work),
    _rapierPaintCode,
    _rapierPrefixPortableAnchors,
    presentNativeFlowchart,
    _rapierDocumentSettingsOf,
    _rapierDocumentSettingsCss,
    _rapierExportedPageCsp,
    _rapierArtifactNonce,
    _rapierAnnotateExportBoxPolygons: root => htmlExport()._rapierAnnotateExportBoxPolygons(root),
    _rapierSharedSourceHash,
    _rapierSharedSourceForms: (source, root) => htmlExport()._rapierSharedSourceForms(source, root),
    _rapierSharedSourceCarrier: async (context, root) => htmlExport()._rapierSharedSourceCarrier(context, root),
    _rapierSharedResolve,
    _rapierReadSharedDocument,
    _rapierSharedPageFallbackCss,
    _rapierShareWrapKind,
    _rapierSharePictureParagraph,
    _rapierSharedPageLayout,
    _rapierShareCapLongCodeBlocks: root => htmlExport()._rapierShareCapLongCodeBlocks(root),
    _rapierRequireOfflinePageImages,
    _rapierCssValueUrls,
    _rapierBuildSharedPage: async captured => htmlExport()._rapierBuildSharedPage(captured),
    _rapierImageSources,
    _rapierImageDestinations,
    _rapierScanMarkdownImages,
    _rapierParseMarkdownImageDestination,
    _rapierImageOpenRunsList,
    _rapierArtifactFactoryModules,
    _rapierProjectArtifactLayout: (root, metadata, geometry, preparation) => htmlExport()._rapierProjectArtifactLayout(root, metadata, geometry, preparation),
    _rapierArtifactLayoutScript,
    _rapierArtifactInkScript: (root, nonce) => htmlExport()._rapierArtifactInkScript(root, nonce),
    render: async (source, options) => htmlExport().render(source, options),
  };
}

export {createRenderer};
