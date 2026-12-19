// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import acorn from '../agent/vendor/acorn.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const CODES = [
	'network', 'fetch', 'timeout', 'offline', 'dns', 'browser_blocked', 'reply_unreadable', 'cookies_blocked',
	'connection', 'tls', 'auth', 'permission', 'quota', 'too_large', 'clock', 'missing_root',
	'daily_limit', 'collection', 'network_scope', 'etag', 'conditional',
	'conditional_unverified', 'unconfirmed', 'upload_unconfirmed',
	'download_unconfirmed', 'http', 'batch', 'batch_limit', 'batch_ambiguous',
	'authority', 'response', 'listing', 'cursor', 'operation', 'provider',
	'dependency', 'storage', 'protocol', 'digest', 'busy', 'rate',
	'rate_limited', 'server', 'setup_limit', 'case', 'cancelled',
	'capability', 'r2_not_enabled', 'r2_scope_required', 'account_choice_required',
	'newer', 'readback', 'transfer', 'state', 'pkce', 'code', 'verifier', 'challenge',
	'denied', 'redirect', 'authorization_unconfirmed', 'unavailable', 'page_absent',
	'custody', 'device', 'revoke', 'scopes', 'door', 'notes_locked', 'merge_stale',
	'media_stale', 'storage_transient', 'dirty_doc', 'doc_changed', 'share_needs_sync',
	'name', 'path', 'reserved', 'length', 'control', 'conflict', 'attachment', 'rename',
	'unreadable', 'corrupt', 'journal', 'integrity', 'config', 'client', 'secret', 'bytes',
	'discovery', 'issuer', 'credential', 'installation',
];

const BANNED_JARGON = /\b(?:download\s+(?:address|url|host)|upload\s+(?:address|url|session)|authority|etag|recordchangetag|recordname|synctoken|delta\s*(?:link|listing)|cloudkit|propfind|oauth|pkce|bearer|json|xml|http\s*\d|sha-?256|uuid|cors|preflight|metadata|endpoint|envelope|receipt|digest|checksum|cursor|sync\s*marker|destination\s*marker|marker\s*binding|sync\s*zone|container\s*id|zone\s*name|rapiernotes|revocation\s*custody|byte\s*budget|injected|coerced|checkpoint|admission|tree\s*entry|commit\s*ancestry|cohort|observed\s*(?:head|parent)|durable\s*sync|non-byte|collection|sync\s*report|workspace\s*sequence|sync\s*worker|binding\s*sync|api\s*token|web\s*auth\s*token|page\s*token|change\s*token|sync\s*token|asset\s*(?:url|bytes|receipt|upload)|record\s*(?:lookup|save|deletion)|file\s*id|deletion\s*flag|integer\s*field|content\s*hosts?|cannot\s+trust\s+your\s+storage)\b|typeerror|domexception|cannot\s+read\s+properties/i;

function extractPlainMap(src) {
	const m = /const PLAIN = new Map\((\[[\s\S]*?\])\.flatMap/.exec(src);
	assert.ok(m, 'PLAIN map found in sync-ui.js');
	const entries = Function(`"use strict"; return (${m[1]}).flatMap(([codes, words]) => codes.map(code => [code, words]));`)();
	return new Map(entries);
}

function extractDistrusted(src) {
	const m = /const DISTRUSTED = new Set\((\[[^\]]*\])\)/.exec(src);
	assert.ok(m, 'DISTRUSTED set found in sync-ui.js');
	return new Set(Function(`"use strict"; return (${m[1]});`)());
}

function extractDistrustedFallback(src) {
	const m = /const DISTRUSTED_FALLBACK = new Map\((\[[\s\S]*?\])\);/.exec(src);
	assert.ok(m, 'DISTRUSTED_FALLBACK map found in sync-ui.js');
	return new Map(Function(`"use strict"; return (${m[1]});`)());
}

function extractSaid(src) {
	const pro = /const PRO_REQUIRED = ([^\n;]+);/.exec(src);
	const proRef = /const proRefusal = ([^\n;]+);/.exec(src);
	const start = src.indexOf('const PLAIN = new Map(');
	const end = src.indexOf('const passEnded =', start);
	assert.ok(pro && proRef && start > 0 && end > start, 'said() block found in sync-ui.js');
	return Function(`"use strict";
		const PRO_REQUIRED = ${pro[1]};
		const proRefusal = ${proRef[1]};
		${src.slice(start, end)}
		return said;
	`)();
}

function strVal(node) {
	if (!node) return null;
	if (node.type === 'Literal' && typeof node.value === 'string') return node.value;
	if (node.type === 'TemplateLiteral') return node.quasis.map(q => q.value.cooked ?? '').join('sample');
	if (node.type === 'BinaryExpression' && node.operator === '+') {
		const l = strVal(node.left), r = strVal(node.right);
		if (l !== null || r !== null) return (l ?? 'sample') + (r ?? 'sample');
	}
	return null;
}

function assertPlainVisibleLine(line, label) {
	assert.equal(typeof line, 'string', `expected string for ${label}`);
	assert.ok(line.length >= 12, `too short for ${label}: ${line}`);
	assert.equal(line, line.toLowerCase(), `must be lowercase for ${label}: ${line}`);
	assert.equal(line.includes(';'), false, `semicolon forbidden for ${label}: ${line}`);
	assert.equal(line.includes('\n'), false, `must be one line for ${label}: ${line}`);
	assert.doesNotMatch(line, BANNED_JARGON, `jargon leaked for ${label}: ${line}`);
	assert.ok((line.match(/your notes are safe here\./g) || []).length <= 1, `duplicate reassurance for ${label}: ${line}`);
	assert.doesNotMatch(line, /\b(?:cancelled|synchronise|synchronised|authorise|authorised|organise|colour|behaviour)\b/, `British spelling for ${label}: ${line}`);
}

test('every bare Sync error code produces one plain lowercase line with no semicolons or jargon', () => {
	const src = readFileSync(resolve(repoRoot, 'notes/sync-ui.js'), 'utf8');
	const plain = extractPlainMap(src);
	const distrusted = extractDistrusted(src), fallbacks = extractDistrustedFallback(src);
	const said = extractSaid(src);
	for (const code of CODES) {
		const sentence = plain.get(code) ?? (distrusted.has(code) ? fallbacks.get(code) : undefined);
		assert.ok(typeof sentence === 'string' && sentence.length >= 12, `missing plain sentence for ${code}`);
		assert.notEqual(sentence.toLowerCase(), code.toLowerCase());
		assertPlainVisibleLine(sentence, 'table:' + code);
		const rendered = said(Object.assign(new Error(''), {code}), 'that did not finish. your notes are unchanged.');
		assertPlainVisibleLine(rendered, 'bare:' + code);
	}
});

test('every driver/session Sync refusal fed through sync-ui.js said() becomes one plain lowercase line with no jargon', () => {
	const src = readFileSync(resolve(repoRoot, 'notes/sync-ui.js'), 'utf8');
	const said = extractSaid(src);
	const files = readdirSync(resolve(repoRoot, 'notes'))
		.filter(n => /^(sync-|plain-|provider-|cloud-providers|cloudflare-setup|door-grant-client|icloud-auth|[a-z]+-oauth)[\w-]*\.m?js$/.test(n) && !/\.test\.m?js$/.test(n))
		.sort();

	let checked = 0;
	for (const name of files) {
		const fileSrc = readFileSync(resolve(repoRoot, 'notes', name), 'utf8');
		let ast;
		try { ast = acorn.parse(fileSrc, {ecmaVersion: 'latest', sourceType: 'module'}); }
		catch { ast = acorn.parse(fileSrc, {ecmaVersion: 'latest', sourceType: 'script'}); }
		const walk = node => {
			if (!node || typeof node.type !== 'string') return;
			if (node.type === 'CallExpression') {
				const fn = node.callee.type === 'Identifier' ? node.callee.name : node.callee.type === 'MemberExpression' && node.callee.property.name;
				if (['fail', 'refuse', 'refuseProvider', 'providerError'].includes(fn)) {
					const code = fn === 'providerError' ? (strVal(node.arguments[2]) || 'provider') : (strVal(node.arguments[0]) || 'unknown');
					const msg = fn === 'providerError' ? 'OneDrive refused the request (HTTP 403)' : (strVal(node.arguments[1]) || '');
					const out = said(Object.assign(new Error(msg), {code}), 'that did not finish. your notes are unchanged.');
					assertPlainVisibleLine(out, `${name} [${code}] ${JSON.stringify(msg)}`);
					checked++;
				}
			}
			for (const k in node) {
				const v = node[k];
				if (Array.isArray(v)) v.forEach(walk);
				else if (v && typeof v === 'object' && v.type) walk(v);
			}
		};
		walk(ast);
	}
	assert.ok(checked > 800, 'checked all Sync driver/session refusals (' + checked + ')');

	assertPlainVisibleLine(said(new TypeError("Cannot read properties of undefined (reading 'downloadUrl')"), 'that did not finish. your notes are unchanged.'), 'raw TypeError');
	assertPlainVisibleLine(said(new DOMException('Access is denied', 'SecurityError'), 'that did not finish. your notes are unchanged.'), 'raw DOMException');
	assertPlainVisibleLine(said(Object.assign(new Error('OneDrive returned no download address'), {code: 'authority'}), 'fallback'), 'legacy download address');
	assertPlainVisibleLine(said(Object.assign(new Error('OneDrive wrote a file revision (eTag) that Rapier cannot send back safely'), {code: 'response'}), 'fallback'), 'legacy eTag');
	assertPlainVisibleLine(said(Object.assign(new Error('the request is outside the pinned provider authority'), {code: 'authority'}), 'fallback'), 'legacy authority');

	assert.equal(
		said(Object.assign(new Error('OneDrive did not finish listing the folder'), {code: 'cursor'}), 'fallback'),
		'onedrive did not finish listing the folder. your notes are safe here.',
	);
	assert.equal(
		said(Object.assign(new Error('this folder belongs to another dropbox account. your notes are safe here.'), {code: 'connection'}), 'fallback'),
		'this folder belongs to another dropbox account. your notes are safe here.',
	);
	assert.equal(said(Object.assign(new Error(''), {code: 'browser_blocked'}), 'fallback'), 'your browser is blocking sync. your notes are safe here.');
	assert.equal(said(Object.assign(new Error(''), {code: 'reply_unreadable'}), 'fallback'), 'your storage sent a reply sync could not read. your notes are safe here.');
	assert.match(
		said(Object.assign(new Error(''), {code: 'cookies_blocked'}), 'fallback'),
		/cookies|site storage/,
	);
});
