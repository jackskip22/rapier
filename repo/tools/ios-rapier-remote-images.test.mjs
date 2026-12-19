// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {csp} from '../security/csp.mjs';
import {createMarkdownRenderer} from '../kit/render-markdown.mjs';
import {createRenderSanitizer} from '../kit/render-sanitize.mjs';
import {applyNativeOnly} from './native-only.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const iosDir = join(repoRoot, 'ios-rapier', 'Rapier');

function extractPolicyDirective(policy, name) {
	const match = new RegExp(`(?:^|;)\\s*${name}\\s+([^;]+)`).exec(policy);
	return match ? match[1].trim().split(/\s+/) : [];
}

test('iOS CSP, RapierLocalAssetServer, RapierViewController, and Info.plist permit remote HTTPS images cleanly with no referrer leak', () => {
	const nativeCsp = csp('native');
	const imgSrc = extractPolicyDirective(nativeCsp, 'img-src');
	assert.ok(imgSrc.includes("'self'") && imgSrc.includes('data:') && imgSrc.includes('blob:') && imgSrc.includes('https:'),
		'csp("native") img-src must allow self, data, blob, and https remote images');

	const serverSwift = readFileSync(join(iosDir, 'RapierLocalAssetServer.swift'), 'utf8');
	assert.ok(serverSwift.includes(nativeCsp), 'RapierLocalAssetServer must serve exact csp("native")');
	assert.ok(serverSwift.includes('("Referrer-Policy", "no-referrer")'), 'RapierLocalAssetServer must send Referrer-Policy: no-referrer so remote <img> never leaks 127.0.0.1');
	assert.equal(serverSwift.includes('Cross-Origin-Embedder-Policy'), false, 'RapierLocalAssetServer must not set COEP which blocks third-party remote images');

	const vcSwift = readFileSync(join(iosDir, 'RapierViewController.swift'), 'utf8');
	assert.ok(vcSwift.includes('guard navigationResponse.isForMainFrame else {\n            decisionHandler(.allow)'),
		'RapierViewController must permit subresource responses');

	const plist = readFileSync(join(iosDir, 'Info.plist'), 'utf8');
	assert.ok(plist.includes('<key>NSAllowsLocalNetworking</key>'), 'Info.plist must enable loopback local networking');
	assert.equal(plist.includes('NSAllowsArbitraryLoads'), false, 'Info.plist must keep ATS strict for external HTTPS');

	const engineSplit = applyNativeOnly(
		'editor/engine.js',
		readFileSync(join(repoRoot, 'editor', 'engine.js'), 'utf8'),
		{nativeApps: true, iosRapier: true}
	);
	assert.ok(engineSplit.includes('function rapierAllowRemoteContent()'), 'iOS engine.js must retain rapierAllowRemoteContent()');
	assert.ok(engineSplit.includes('data-rapier-remote-allow'), 'iOS engine.js must retain click-to-load remote content button handler');
});

test('Real render-markdown + render-sanitize render remote HTTPS images in a note on http://127.0.0.1:47195', () => {
	const remoteContent = {allowed: false};
	const sanitizeState = {context: 'render', chromeIds: null};
	const fakeLocation = {
		href: 'http://127.0.0.1:47195/rapier.html',
		origin: 'http://127.0.0.1:47195',
		protocol: 'http:',
		host: '127.0.0.1:47195',
	};
	const fakeDocument = {baseURI: fakeLocation.href};
	const escapeHtml = s => String(s ?? '')
		.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

	const sanitizeMod = createRenderSanitizer({
		CSSStyleSheet: undefined,
		DOMPurify: {addHook() {}, sanitize: html => html},
		RAPIER_RASTER_DATA_URL_RE: /^data:(image\/(?:png|jpeg|webp|gif|jxl|svg\+xml));base64,([a-z0-9+/]+={0,2})$/i,
		URL,
		_rapierCssDeclaration: () => ({length: 0, cssText: '', setProperty() {}, removeProperty() {}, getPropertyValue() { return ''; }, item() { return ''; }}),
		_rapierDropRemoteDeclarations: () => false,
		_rapierRemoteContent: remoteContent,
		_rapierRuleDescriptorIsRemote: () => false,
		_rapierSanitizeRuntime: sanitizeState,
		document: fakeDocument,
		globalThis: {location: fakeLocation},
		location: fakeLocation,
	});

	assert.equal(
		sanitizeMod._rapierRemoteSubresourceOrigin('https://cdn.example.com/photo.jpg'),
		'https://cdn.example.com',
		'https:// image from loopback origin is recognized as remote'
	);
	assert.equal(
		sanitizeMod._rapierRemoteSubresourceOrigin('http://127.0.0.1:47195/local.png'),
		'',
		'same-origin loopback asset is local'
	);

	const rules = {};
	const fakeMd = {
		utils: {escapeHtml},
		renderer: {rules, renderInlineAsText: children => (children || []).map(c => c.content || '').join('')},
		parseInline: s => [{children: [{type: 'text', content: s}]}],
		inline: {ruler: {before() {}, after() {}, push() {}}},
		core: {ruler: {before() {}, after() {}, push() {}}},
		block: {ruler: {before() {}, after() {}, push() {}}},
	};
	const siblingImageCalls = [];
	const mockGlobal = {
		document: fakeDocument,
		location: fakeLocation,
		markdownit: () => fakeMd,
		addEventListener() {},
		RapierImageAssets: {
			installMarkdownImages() {},
			configureParser() {},
			dataImage: () => null,
			drawingImageAlt: () => null,
			imageAnimation: () => null,
			imagePlaceholderDimensions: () => null,
		},
		RapierSiblingPictures: {
			has: href => href === 'attachments/local.png',
		},
		RapierEmbeddedImages: {
			imageHtml: (_ref, alt, _title, _size, _layout, _rawAlt, _src, href) => {
				siblingImageCalls.push({alt, href});
				return `<img data-rapier-local-sibling="${escapeHtml(href)}" alt="${escapeHtml(alt)}">`;
			},
			geometry: () => null,
		},
		RapierPlatform: {files: {}},
		RapierMarkdownLayout: {parseLayout: () => null, installMarkdownLayout() {}},
	};
	const mdMod = createMarkdownRenderer({
		Node: {ELEMENT_NODE: 1, TEXT_NODE: 3},
		_rapierPrefixPortableAnchors: () => {},
		RAPIER_HIGHLIGHT_COLOR_BY_MARKER: {},
		RAPIER_MARKDOWN_SPEC: {options: {}, rules: {mathBlock: {}}},
		RAPIER_RENDERED_HEADING_SELECTOR: 'h1,h2,h3,h4,h5,h6',
		_rapierApplyMarkdownSpec: () => {},
		_rapierChromeOwnsId: () => false,
		_rapierCodeHtml: () => '',
		_rapierCodePartsHtml: () => '',
		_rapierDeriveDarkColor: () => '',
		_rapierDormantHeadings: () => {},
		_rapierEmbedAssetSource: () => null,
		_rapierHeadingSlugBase: () => '',
		_rapierNextHeadingSlug: () => '',
		_rapierHighlightAdmitted: () => false,
		_rapierInstallMarkdownMath: () => {},
		_rapierMarkdownPreview: () => '',
		_rapierPlainLayout: () => false,
		_rapierProviders: {},
		_rapierRemoteContent: remoteContent,
		_rapierRemoteImagePlaceholder: (src, alt) =>
			`<span class="rapier-remote-image" data-rapier-remote-src="${escapeHtml(src)}" data-rapier-remote-alt="${escapeHtml(alt)}"><button type="button" data-rapier-remote-allow="1">Load all remote content</button></span>`,
		_rapierRemoteSubresourceOrigin: sanitizeMod._rapierRemoteSubresourceOrigin,
		_rapierRenderedAnchorOriginalIds: new WeakMap(),
		_rapierSourceCharEscaped: () => false,
		_rapierSplitOpeningFrontmatter: s => ({body: s}),
		_rapierUiDiagram: () => '',
		_rapierUiMath: () => '',
		document: fakeDocument,
		escapeRapierHtmlText: escapeHtml,
		globalThis: mockGlobal,
		sanitizeRapierHtml: undefined,
		window: mockGlobal,
	});
	mdMod.initMarkdownIt();

	const makeImgToken = (src, alt) => ({
		content: alt,
		children: null,
		meta: {mdImage: {source: `![${alt}](${src})`}},
		attrGet: name => (name === 'src' ? src : name === 'alt' ? alt : ''),
	});

	const heldHtml = rules.image([makeImgToken('https://cdn.example.com/sunset.jpg', 'Sunset')], 0, {}, {}, {});
	assert.ok(heldHtml.includes('data-rapier-remote-src="https://cdn.example.com/sunset.jpg"'), 'remote URL preserved before allow');
	assert.ok(heldHtml.includes('data-rapier-remote-allow="1"'), 'Load all remote content button rendered');
	assert.equal(heldHtml.includes('<img '), false, 'must not emit live <img> before allow');

	remoteContent.allowed = true;
	const liveHtml = rules.image([makeImgToken('https://cdn.example.com/sunset.jpg', 'Sunset')], 0, {}, {}, {});
	assert.ok(liveHtml.startsWith('<img '), 'must emit live <img> once allowed');
	assert.ok(liveHtml.includes('src="https://cdn.example.com/sunset.jpg"'), 'live <img> carries exact remote https URL');
	assert.ok(liveHtml.includes('alt="Sunset"'), 'live <img> preserves alt text');

	const siblingHtml = rules.image([makeImgToken('attachments/local.png', 'Local')], 0, {}, {}, {});
	assert.ok(siblingHtml.includes('data-rapier-local-sibling="attachments/local.png"'));
	assert.equal(siblingImageCalls.length, 1);
});
