// SPDX-License-Identifier: AGPL-3.0-only

export const IOS_SPLIT_TAGS = Object.freeze(['ios', 'android', 'windows', 'website', 'pro', 'store', 'door']);
const TAG_SET = new Set(IOS_SPLIT_TAGS);

const JS_OPEN_RE = /^[ \t]*\/\/ \[ios-split:([^\]]*)\][ \t]*$/;
const JS_CLOSE_RE = /^[ \t]*\/\/ \[\/ios-split:([^\]]*)\][ \t]*$/;
const JS_IOS_LINE_RE = /^([ \t]*)\/\/ ?(.*)$/;

const HTML_OPEN_RE = /^[ \t]*<!-- \[ios-split:([^\]]*)\] -->[ \t]*$/;
const HTML_CLOSE_RE = /^[ \t]*<!-- \[\/ios-split:([^\]]*)\] -->[ \t]*$/;
const HTML_IOS_LINE_RE = /^([ \t]*)<!-- (.*) -->[ \t]*$/;

const MARKER_PROBE = /\[\/?ios-split/;

function syntaxFor(rel) {
	if (rel.endsWith('.html')) return {open: HTML_OPEN_RE, close: HTML_CLOSE_RE, iosLine: HTML_IOS_LINE_RE};
	if (rel.endsWith('.js') || rel.endsWith('.mjs')) return {open: JS_OPEN_RE, close: JS_CLOSE_RE, iosLine: JS_IOS_LINE_RE};
	return null;
}

export function transformIosSplitMarkers(rel, text, iosRapier) {
	const syntax = syntaxFor(rel);
	if (!syntax || !MARKER_PROBE.test(text)) return text;

	const lines = text.split('\n');
	const out = [];
	let activeTag = null;
	let activeLine = 0;

	for (let i = 0; i < lines.length; i++) {
		const line = lines[i];
		const lineNo = i + 1;

		const openMatch = syntax.open.exec(line);
		if (openMatch) {
			const tag = openMatch[1];
			if (!TAG_SET.has(tag)) {
				throw new Error(`ios-split: unknown marker "${tag}" at ${rel}:${lineNo}`);
			}
			if (activeTag !== null) {
				throw new Error(`ios-split: nested marker "${tag}" at ${rel}:${lineNo} inside "${activeTag}" opened at ${rel}:${activeLine}`);
			}
			activeTag = tag;
			activeLine = lineNo;
			continue;
		}

		const closeMatch = syntax.close.exec(line);
		if (closeMatch) {
			const tag = closeMatch[1];
			if (!TAG_SET.has(tag)) {
				throw new Error(`ios-split: unknown end marker "${tag}" at ${rel}:${lineNo}`);
			}
			if (activeTag === null) {
				throw new Error(`ios-split: unexpected end marker "${tag}" at ${rel}:${lineNo}`);
			}
			if (activeTag !== tag) {
				throw new Error(`ios-split: mismatched end marker "${tag}" at ${rel}:${lineNo} for "${activeTag}" opened at ${rel}:${activeLine}`);
			}
			activeTag = null;
			activeLine = 0;
			continue;
		}

		if (MARKER_PROBE.test(line)) {
			throw new Error(`ios-split: malformed marker syntax at ${rel}:${lineNo}`);
		}

		if (activeTag === null) {
			out.push(line);
		} else if (activeTag === 'ios') {
			const uncommented = syntax.iosLine.exec(line);
			if (!uncommented) {
				throw new Error(`ios-split: uncommented line inside "ios" block at ${rel}:${lineNo}`);
			}
			if (iosRapier) out.push(uncommented[1] + uncommented[2]);
		} else if (!iosRapier) {
			out.push(line);
		}
	}

	if (activeTag !== null) {
		throw new Error(`ios-split: missing end marker for "${activeTag}" opened at ${rel}:${activeLine}`);
	}

	return out.join('\n');
}

export function iosSplitSource(rel, text) {
	return transformIosSplitMarkers(rel, text, true);
}

export function iosValidateAndStripMarkers(rel, text) {
	return transformIosSplitMarkers(rel, text, false);
}

export function iosSplitUiHtml(ui) {
	return ui;
}

export function iosSplitPluginUrls(text) {
	return text.replaceAll('https://rapier.website/plugins/', '/plugins/');
}
