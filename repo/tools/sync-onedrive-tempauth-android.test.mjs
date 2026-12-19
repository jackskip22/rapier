// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const plainStoresPath = resolve(here, '../android-sync/src/main/java/app/rapier/sync/PlainStores.kt');
const te = new TextEncoder(), td = new TextDecoder('utf-8');

class Refusal extends Error {
	constructor(code, message) {
		super(message);
		this.code = code;
		this.isRefusal = true;
	}
}
class PlainConflict extends Error {
	constructor() {
		super('The file changed since it was read; nothing was replaced.');
		this.isConflict = true;
	}
}
const PlainCondition = Object.freeze({
	IfAbsent: Object.freeze({kind: 'IfAbsent'}),
	IfRev: rev => Object.freeze({kind: 'IfRev', rev}),
});

class JArray {
	constructor(arr = []) { this._a = arr; }
	put(v) { this._a.push(v); return this; }
	length() { return this._a.length; }
	optString(i) { const v = this._a[i]; return v == null ? '' : String(v); }
	getJSONObject(i) { return new JObject(this._a[i]); }
	toJSON() { return this._a; }
}
class JObject {
	constructor(init) {
		if (typeof init === 'string') this._o = JSON.parse(init);
		else if (init && typeof init === 'object') this._o = init._o ? init._o : init;
		else this._o = {};
	}
	put(k, v) { this._o[k] = v instanceof JObject ? v._o : v instanceof JArray ? v._a : v; return this; }
	has(k) { return Object.hasOwn(this._o, k) && this._o[k] !== null && this._o[k] !== undefined; }
	opt(k) { return Object.hasOwn(this._o, k) ? this._o[k] : null; }
	optString(k) { const v = this._o[k]; return v == null ? '' : String(v); }
	optJSONObject(k) { const v = this._o[k]; return v && typeof v === 'object' && !Array.isArray(v) ? new JObject(v) : null; }
	optJSONArray(k) { const v = this._o[k]; return Array.isArray(v) ? new JArray(v) : null; }
	toString() { return JSON.stringify(this._o); }
}

class JavaURI {
	constructor(raw) {
		if (typeof raw !== 'string' || !raw || /\s/.test(raw)) throw new Error('URISyntaxException');
		const m = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\/([^/?#]*)(\/[^?#]*)?(?:\?([^#]*))?(?:#(.*))?$/.exec(raw);
		if (!m) throw new Error('URISyntaxException');
		this._raw = raw;
		this.scheme = m[1].toLowerCase();
		this.rawAuthority = m[2];
		this.rawPath = m[3] ?? '';
		this.rawQuery = m[4] ?? null;
		this.rawFragment = m[5] ?? null;
		let hostPort = m[2];
		const at = hostPort.indexOf('@');
		if (at >= 0) {
			this.rawUserInfo = hostPort.slice(0, at);
			hostPort = hostPort.slice(at + 1);
		} else {
			this.rawUserInfo = null;
		}
		const colon = hostPort.lastIndexOf(':');
		if (colon >= 0 && !hostPort.endsWith(']')) {
			const portStr = hostPort.slice(colon + 1);
			if (!/^\d+$/.test(portStr)) throw new Error('URISyntaxException');
			this.port = Number(portStr);
			this.host = hostPort.slice(0, colon) || null;
		} else {
			this.port = -1;
			this.host = hostPort || null;
		}
		if (this.host && !/^[A-Za-z0-9.-]+$/.test(this.host)) this.host = null;
	}
	toString() { return this._raw; }
}

class KtRegex {
	constructor(pattern, option) {
		this._full = new RegExp('^(?:' + pattern + ')$', option === 'IGNORE_CASE' ? 'i' : '');
		this._part = new RegExp(pattern, option === 'IGNORE_CASE' ? 'i' : '');
	}
	matches(s) { return typeof s === 'string' && this._full.test(s); }
	find(s) {
		if (typeof s !== 'string') return null;
		const m = this._part.exec(s);
		return m ? {groupValues: [...m]} : null;
	}
}

function extractBlock(src, startIndex) {
	const open = src.indexOf('{', startIndex);
	assert.ok(open >= 0, 'missing block brace');
	let depth = 0, inStr = false, esc = false, inLineComment = false, inBlockComment = false;
	for (let i = open; i < src.length; i++) {
		const c = src[i], n = src[i + 1];
		if (inLineComment) { if (c === '\n') inLineComment = false; continue; }
		if (inBlockComment) { if (c === '*' && n === '/') { inBlockComment = false; i++; } continue; }
		if (inStr) {
			if (esc) { esc = false; continue; }
			if (c === '\\') { esc = true; continue; }
			if (c === '"') inStr = false;
			continue;
		}
		if (c === '/' && n === '/') { inLineComment = true; i++; continue; }
		if (c === '/' && n === '*') { inBlockComment = true; i++; continue; }
		if (c === '"') { inStr = true; continue; }
		if (c === '{') depth++;
		else if (c === '}') {
			depth--;
			if (depth === 0) return {body: src.slice(open + 1, i), end: i + 1};
		}
	}
	throw new Error('unclosed brace in PlainStores.kt');
}

function convertKotlinString(lit) {
	const inner = lit.slice(1, -1);
	let out = '`';
	for (let i = 0; i < inner.length; i++) {
		const c = inner[i];
		if (c === '\\') {
			const next = inner[i + 1];
			if (next === '$') { out += '\\$'; i++; continue; }
			if (next === '"') { out += '"'; i++; continue; }
			out += '\\' + next; i++; continue;
		}
		if (c === '`') { out += '\\`'; continue; }
		if (c === '$' && inner[i + 1] === '{') {
			let depth = 1, j = i + 2;
			while (j < inner.length && depth > 0) {
				if (inner[j] === '{') depth++;
				else if (inner[j] === '}') depth--;
				j++;
			}
			const expr = transpileExpr(inner.slice(i + 2, j - 1));
			out += '${' + expr + '}';
			i = j - 1;
			continue;
		}
		if (c === '$' && /[A-Za-z_]/.test(inner[i + 1] || '')) {
			let j = i + 1;
			while (j < inner.length && /[A-Za-z0-9_]/.test(inner[j])) j++;
			out += '${' + inner.slice(i + 1, j) + '}';
			i = j - 1;
			continue;
		}
		out += c;
	}
	out += '`';
	return out;
}

function transpileExpr(code) {
	const strings = [];
	let s = code.replace(/"(?:\\.|[^"\\])*"/g, m => {
		const idx = strings.length;
		strings.push(convertKotlinString(m));
		return `__STR_${idx}__`;
	});
	s = s.replace(/'(\\.|[^'\\])'/g, (_m, ch) => JSON.stringify(ch === '\\\'' ? '\'' : ch));
	s = s.replace(/\b(\d+)L\b/g, '$1');
	s = s.replace(/,\s*max\s*=\s*/g, ', ');
	s = s.replace(/!!/g, '');
	s = s.replace(/([A-Za-z0-9_.]+(?:\(__STR_\d+__\))?)\s+as\?\s+String/g, '__asString($1)');
	s = s.replace(/\b([A-Za-z0-9_]+)\s+is\s+PlainCondition\.IfRev\b/g, '($1 && $1.kind === "IfRev")');
	s = s.replace(/\b([A-Za-z0-9_]+)\s+is\s+PlainCondition\.IfAbsent\b/g, '($1 && $1.kind === "IfAbsent")');
	s = s.replace(/([A-Za-z0-9_.]+(?:\([^()]*\))?)\s*!in\s*setOf\(([^)]*)\)/g, '![$2].includes($1)');
	s = s.replace(/([A-Za-z0-9_.]+(?:\([^()]*\))?)\s+in\s+setOf\(([^)]*)\)/g, '[$2].includes($1)');
	s = s.replace(/(__STR_\d+__|[A-Za-z0-9_.]+(?:\([^()]*\))?)\s+to\s+(__STR_\d+__|[A-Za-z0-9_.]+(?:\([^()]*\))?)/g, '[$1, $2]');
	s = s.replace(/\.isEmpty\(\)/g, '.length === 0');
	s = s.replace(/\.isNotEmpty\(\)/g, '.length > 0');
	s = s.replace(/\.isNullOrEmpty\(\)/g, ' == null || $&');
	s = s.replace(/([A-Za-z0-9_.]+)\.isNullOrEmpty\(\)/g, '(!$1 || $1.length === 0)');
	s = s.replace(/\.any\s*\{([^}]*)\}/g, '.__any(it => ($1))');
	s = s.replace(/\.takeIf\s*\{([^}]*)\}/g, '.__takeIf(it => ($1))');
	s = s.replace(/\.also\s*\{([^}]*)\}/g, '.__also(it => { $1 })');
	s = s.replace(/\.let\s*\{([^}]*)\}/g, '.__let(it => ($1))');
	s = s.replace(/\.equals\(([^,]+),\s*ignoreCase\s*=\s*true\)/g, '.__eqIgnoreCase($1)');
	s = s.replace(/\.toByteArray\(Charsets\.UTF_8\)/g, '.__utf8()');
	s = s.replace(/\.toLong\(\)/g, '');
	s = s.replace(/\.toIntOrNull\(\)/g, '.__toIntOrNull()');
	s = s.replace(/\.copyOfRange\(/g, '.subarray(');
	s = s.replace(/\bJSONObject\(/g, 'new JObject(');
	s = s.replace(/\bJSONArray\(/g, 'new JArray(');
	s = s.replace(/\bURI\(/g, 'new JavaURI(');
	s = s.replace(/\bRegex\(/g, 'new KtRegex(');
	s = s.replace(/\bRegexOption\.IGNORE_CASE\b/g, '"IGNORE_CASE"');
	s = s.replace(/\bByteArrayOutputStream\(\)/g, 'makeSink()');
	s = s.replace(/\bExchange\.Request\(/g, 'makeRequest(');
	s = s.replace(/\bAnswer\(/g, 'new Answer(');
	s = s.replace(/\bPlainRead\(/g, 'makePlainRead(');
	s = s.replace(/\bPlainFile\(/g, 'makePlainFile(');
	s = s.replace(/\bRefusal\(/g, 'new Refusal(');
	s = s.replace(/\bHashMap<[^>]+>\(\)/g, 'new Map()');
	s = s.replace(/\blinkedMapOf<[^>]+>\(\)/g, 'new Map()');
	s = s.replace(/\bemptyList\(\)/g, '[]');
	s = s.replace(/\blistOf\(/g, 'Array.of(');
	s = s.replace(/\bminOf\(/g, 'Math.min(');
	s = s.replace(/\?:\s*throw\s+([^\n;]+)/g, '?? __throw(() => { throw $1; })');
	s = s.replace(/\?:\s*outside\(([^)]*)\)/g, '?? outside($1)');
	s = s.replace(/\?:\s*unconfirmed\(([^)]*)\)/g, '?? unconfirmed($1)');
	s = s.replace(/\?:\s*conflict\(\)/g, '?? conflict()');
	s = s.replace(/\?:\s*/g, '?? ');
	s = s.replace(/__STR_(\d+)__/g, (_m, i) => strings[Number(i)]);
	return s;
}

function loadOneDriveStoreFromKotlin() {
	const kt = readFileSync(plainStoresPath, 'utf8');
	const odIdx = kt.indexOf('class OneDrivePlainStore(');
	assert.ok(odIdx > 0, 'OneDrivePlainStore not found in PlainStores.kt');
	const odBlock = extractBlock(kt, odIdx).body;

	function extractMethod(block, sigPrefix) {
		const idx = block.indexOf(sigPrefix);
		if (idx < 0) return null;
		const eqOrBrace = (() => {
			const openParen = block.indexOf('(', idx);
			let pDepth = 0, endParen = openParen;
			for (let i = openParen; i < block.length; i++) {
				if (block[i] === '(') pDepth++;
				else if (block[i] === ')') { pDepth--; if (pDepth === 0) { endParen = i; break; } }
			}
			let i = endParen + 1, angle = 0;
			while (i < block.length) {
				const c = block[i];
				if (c === '<') angle++;
				else if (c === '>') angle--;
				else if (angle === 0 && (c === '{' || c === '=')) return {char: c, pos: i};
				i++;
			}
			throw new Error('method body not found: ' + sigPrefix);
		})();
		if (eqOrBrace.char === '{') {
			return extractBlock(block, eqOrBrace.pos).body;
		}
		const lineEnd = block.indexOf('\n', eqOrBrace.pos);
		return 'return ' + block.slice(eqOrBrace.pos + 1, lineEnd).trim() + ';';
	}

	function compileBody(rawBody) {
		if (!rawBody) return null;
		let b = rawBody
			.replace(/\/\/[^\n]*/g, '')
			.replace(/\b(?:val|var)\s+([A-Za-z0-9_]+)\s*(?::\s*[A-Za-z0-9_<>?., ]+)?\s*=/g, 'let $1 =')
			.replace(/catch\s*\(\s*([A-Za-z0-9_]+)\s*:\s*Refusal\s*\)\s*\{/g, 'catch ($1) { if (!($1 && $1.isRefusal)) throw $1;')
			.replace(/catch\s*\(\s*_\s*:\s*Exception\s*\)\s*\{/g, 'catch (_e) {')
			.replace(/for\s*\(\s*([A-Za-z0-9_]+)\s+in\s+([A-Za-z0-9_.()]+)\s*\)/g, 'for (const $1 of $2)');

		b = b.replace(/(=|\breturn\b|->)\s*if\s*\(([^\n]+?)\)\s*([^\n]+?)\s*(?:\n\s*)?else\s+([^\n;}]+)/g, '$1 (($2) ? ($3) : ($4))');
		b = b.replace(/=\s*try\s*\{([^}]+)\}\s*catch\s*\(([^)]+)\)\s*\{([^}]+)\}/g, '= (() => { try { return $1; } catch ($2) { $3; } })()');
		b = b.replace(/return\s+try\s*\{/g, 'try { return ');

		const whenCondIdx = b.indexOf('when (condition)');
		if (whenCondIdx >= 0) {
			const wb = extractBlock(b, whenCondIdx);
			const inner = wb.body.trim();
			const ifRevSplit = inner.indexOf('is PlainCondition.IfRev ->');
			const absentExpr = inner.slice(inner.indexOf('PlainCondition.IfAbsent ->') + 'PlainCondition.IfAbsent ->'.length, ifRevSplit).trim();
			const revExpr = inner.slice(ifRevSplit + 'is PlainCondition.IfRev ->'.length).trim();
			const jsWhen = `(() => { if (condition.kind === "IfAbsent") { return ${absentExpr}; } else { return ${revExpr}; } })()`;
			b = b.slice(0, whenCondIdx) + jsWhen + b.slice(wb.end);
		}

		for (;;) {
			const m = /when\s*\(([^)]+)\)\s*\{/.exec(b);
			if (!m) break;
			const wb = extractBlock(b, m.index);
			const subj = m[1].trim();
			const arms = [];
			let cur = '', depth = 0;
			for (const line of wb.body.split('\n')) {
				const t = line.trim();
				if (!t) continue;
				if (depth === 0 && cur) { arms.push(cur); cur = ''; }
				cur += (cur ? '\n' : '') + t;
				for (const ch of t) { if (ch === '{' || ch === '(') depth++; else if (ch === '}' || ch === ')') depth--; }
			}
			if (cur) arms.push(cur);
			let jsIf = `{ const __w = (${subj}); `;
			arms.forEach((arm, idx) => {
				const arrow = arm.indexOf('->');
				const lhs = arm.slice(0, arrow).trim();
				let rhs = arm.slice(arrow + 2).trim();
				if (!rhs.startsWith('{')) rhs = `{ ${rhs}; }`;
				if (lhs === 'else') jsIf += `else ${rhs} `;
				else {
					const cond = lhs.split(',').map(v => `__w === (${v.trim()})`).join(' || ');
					jsIf += `${idx === 0 ? 'if' : 'else if'} (${cond}) ${rhs} `;
				}
			});
			jsIf += '}';
			b = b.slice(0, m.index) + jsIf + b.slice(wb.end);
		}

		b = transpileExpr(b);
		b = b.replace(/Array\.of\(([^)]*)\)\s*\+\s*headers/g, '[...Array.of($1), ...headers]');
		return b;
	}

	const getBody = compileBody(extractMethod(odBlock, 'override fun get('));
	const putBody = compileBody(extractMethod(odBlock, 'override fun put('));
	const sendBody = compileBody(extractMethod(odBlock, 'private fun send('));
	const rowBody = compileBody(extractMethod(odBlock, 'private fun row('));
	const fileUrlBody = compileBody(extractMethod(odBlock, 'private fun fileUrl('));
	const fileSendBody = compileBody(extractMethod(odBlock, 'private fun fileSend('));
	const uploadSessionBody = compileBody(extractMethod(odBlock, 'private fun uploadSession('));

	return function createKotlinOneDriveStore({folder, bearer, exchange, approvedFolderId = null}) {
		if (!String.prototype.__utf8) {
			Object.defineProperties(String.prototype, {
				__utf8: {value() { return te.encode(String(this)); }},
				__any: {value(fn) { return [...String(this)].some(fn); }},
				__eqIgnoreCase: {value(other) { return String(this).toLowerCase() === String(other).toLowerCase(); }},
				__toIntOrNull: {value() { return /^\d+$/.test(String(this)) ? Number(this) : null; }},
			});
			Object.defineProperties(Object.prototype, {
				__takeIf: {value(fn) { return fn(this) ? this : null; }},
				__also: {value(fn) { fn(this); return this; }},
				__let: {value(fn) { return fn(this); }},
			});
			Object.defineProperty(Uint8Array.prototype, 'size', {
				get() { return this.byteLength; },
				configurable: true,
			});
		}

		class Answer {
			constructor(status, headers, bytes) {
				this.status = status;
				this.headers = headers || {};
				this.bytes = bytes || new Uint8Array();
			}
			header(name) {
				const k = Object.keys(this.headers).find(x => x.toLowerCase() === name.toLowerCase());
				return k ? this.headers[k] : null;
			}
			json() {
				try { return new JObject(td.decode(this.bytes)); }
				catch { throw new Refusal('RESPONSE', 'The storage answered in an unreadable form.'); }
			}
		}

		const http = {
			check() {},
			send(method, url, headers, body = null, max = 4 * 1024 * 1024) {
				const sinkChunks = [];
				const sink = {write(b) { sinkChunks.push(Uint8Array.from(b)); }};
				let response;
				try {
					response = exchange.send({method, url, headers: headers || [], bodyBytes: body}, sink, max);
				} catch (e) {
					if (e && e.isRefusal) throw e;
					throw new Refusal('NETWORK', 'OneDrive did not answer; the files and the notes are kept.');
				}
				const total = sinkChunks.reduce((acc, c) => acc + c.length, 0);
				const out = new Uint8Array(total);
				let off = 0;
				for (const c of sinkChunks) { out.set(c, off); off += c.length; }
				const answer = new Answer(response.status, response.headers, out);
				if (response.status === 401) throw new Refusal('AUTH', 'OneDrive refused the sign-in or key; set up the plain files again in Rapier Sync.');
				if (response.status === 429) throw new Refusal('RATE', 'OneDrive is limiting requests; the notes are kept.');
				if ((response.status >= 300 && response.status <= 307) || (response.status >= 309 && response.status <= 399)) {
					throw new Refusal('REDIRECT', 'OneDrive redirected; nothing was sent there.');
				}
				if (response.status >= 500 && response.status <= 599 && response.status !== 501 && response.status !== 507) {
					throw new Refusal('SERVER', 'OneDrive is refusing requests for now; the notes are kept.');
				}
				const ce = answer.header('content-encoding');
				if ((ce && ce.toLowerCase() !== 'identity') || answer.header('content-range') != null) {
					throw new Refusal('RESPONSE', 'OneDrive did not return the whole file.');
				}
				return answer;
			},
		};

		const SyncProtocol = {
			PLAIN_MARKER: '.rapier-sync',
			AREAS: new Set(['notes', 'attachments', 'audio', '.rapier-settings', '.rapier/history', '.rapier/removed']),
			ONEDRIVE_ID: new KtRegex('[A-Za-z0-9_.!:-]{1,256}'),
		};
		const PlainVerbs = {MAX_BYTES: 250_000_000};
		const SIMPLE_UPLOAD_LIMIT = 4 * 1024 * 1024;
		const SESSION_CHUNK_BYTES = 25 * 320 * 1024;
		const drive = 'https://graph.microsoft.com/v1.0/me/drive';
		const fields = 'id,name,size,file,folder,parentReference,eTag,remoteItem,deleted';
		const revision = new KtRegex('"[\\x21\\x23-\\x7e]{0,254}"|[A-Za-z0-9+/=_.{}!~:-]{1,256}');
		const folders = new Map();
		let driveId = null;
		let markerReadIdentity = null;

		const __throw = fn => fn();
		const __asString = v => typeof v === "string" ? v : null;
		const conflict = () => { throw new PlainConflict(); };
		const outside = service => { throw new Refusal('AUTHORITY', `${service} returned a file outside the plain-files folder.`); };
		const unconfirmed = (service, status) => { throw new Refusal(status === 507 ? 'QUOTA' : 'HTTP', `${service} did not confirm the change (HTTP ${status}); the note is kept.`); };
		const component = v => encodeURIComponent(v);
		const query = (...pairs) => pairs.map(([k, v]) => encodeURIComponent(k) + '=' + encodeURIComponent(v)).join('&');
		const plainName = v => { if (typeof v !== 'string' || !v || v.includes('/') || v === '.' || v === '..') outside('OneDrive'); return v; };
		const caseFileName = v => v.toLowerCase() === '.rapier-sync' ? '.rapier-sync' : plainName(v);
		const checkSpelling = (req, ret) => { if (req !== ret) throw new Refusal('CASE', 'The file has another spelling and is kept.'); };
		const size = (v, service) => { if (typeof v !== 'number' || !Number.isInteger(v) || v < 0) throw new Refusal('RESPONSE', `${service} gave no size for a file.`); return v; };
		const makePlainFile = (name, rev, sz, id = null) => ({name, rev, size: sz, id});
		const makePlainRead = (bytes, rev, name = null, id = null) => ({bytes, rev, name, id});
		const requireRevision = v => { if (!revision.matches(v)) throw new Refusal('CONDITIONAL', "A OneDrive change needs the file's exact revision."); };
		const item = idVal => `${drive}/items/` + component(idVal);
		const id = v => (typeof v === 'string' && SyncProtocol.ONEDRIVE_ID.matches(v) && v !== '.' && v !== '..') ? v : __throw(() => { throw new Refusal('RESPONSE', 'OneDrive returned an unreadable id.'); });
		const byName = (parent, name) => item(parent) + ':/' + component(plainName(name));

		const factorySource = `
			return function build(ctx) {
				let {
					http, bearer, folder, approvedFolderId, SyncProtocol, PlainVerbs, PlainCondition,
					SIMPLE_UPLOAD_LIMIT, SESSION_CHUNK_BYTES, drive, fields, revision, folders, driveId, markerReadIdentity,
					JObject, JArray, JavaURI, KtRegex, Refusal, Answer,
					__throw, __asString, conflict, outside, unconfirmed, component, query, plainName, caseFileName, checkSpelling,
					size, makePlainFile, makePlainRead, requireRevision, item, id, byName
				} = ctx;

				function send(method, url, headers = [], body = null, max = 4 * 1024 * 1024) {
					${sendBody}
				}
				function row(value, parent) {
					${rowBody}
				}
				${fileUrlBody ? `function fileUrl(raw) { ${fileUrlBody} }` : ''}
				${fileSendBody ? `function fileSend(method, rawUrl, headers = [], body = null, max = 4 * 1024 * 1024) { ${fileSendBody} }` : ''}
				${uploadSessionBody ? `function uploadSession(parent, name, bytes) { ${uploadSessionBody} }` : ''}

				function folderId(area) {
					if (folders.has(area)) return folders.get(area);
					let answer = send("GET", approvedFolderId == null ? \`\${drive}/special/approot?$select=\${fields}\` : item(id(approvedFolderId)) + \`?$select=\${fields}\`);
					if (answer.status !== 200) unconfirmed("OneDrive", answer.status);
					const root = answer.json();
					if (!root.has("folder") || root.has("remoteItem") || root.has("deleted") || (approvedFolderId != null && root.optString("id") !== approvedFolderId)) outside("OneDrive");
					let parent = id(root.opt("id"));
					const rootDrive = root.optJSONObject("parentReference")?.optString("driveId") || null;
					if (driveId != null && rootDrive !== driveId) outside("OneDrive");
					driveId = rootDrive;
					const parts = approvedFolderId == null ? [...folder.split("/").filter(Boolean), ...(area === "notes" ? [] : area.split("/"))] : (area === "notes" ? [] : area.split("/"));
					for (const part of parts) {
						const address = item(parent) + ":/" + component(part) + \`?$select=\${fields}\`;
						answer = send("GET", address);
						if (answer.status === 404) {
							answer = send("POST", item(parent) + "/children", [["Content-Type", "application/json"]],
								new JObject().put("name", part).put("folder", new JObject()).put("@microsoft.graph.conflictBehavior", "fail").toString().__utf8());
							if (answer.status === 409) answer = send("GET", address);
						}
						if (![200, 201].includes(answer.status)) unconfirmed("OneDrive", answer.status);
						const r = answer.json();
						if (!r.has("folder") || r.has("remoteItem") || r.has("deleted") || r.optJSONObject("parentReference")?.optString("id") !== parent || r.optString("name") !== part) outside("OneDrive");
						parent = id(r.opt("id"));
					}
					folders.set(area, parent);
					return parent;
				}

				function get(area, name) {
					${getBody}
				}
				function put(area, name, bytes, condition, beforeWrite = () => {}) {
					${putBody}
				}
				return {get, put, connect: () => { folderId("notes"); }};
			};
		`;
		const build = new Function(factorySource)();
		return build({
			http, bearer, folder, approvedFolderId, SyncProtocol, PlainVerbs, PlainCondition,
			SIMPLE_UPLOAD_LIMIT, SESSION_CHUNK_BYTES, drive, fields, revision, folders, driveId, markerReadIdentity,
			JObject, JArray, JavaURI, KtRegex, Refusal, Answer,
			__throw, __asString, conflict, outside, unconfirmed, component, query, plainName, caseFileName, checkSpelling,
			size, makePlainFile, makePlainRead, requireRevision, item, id, byName,
		});
	};
}

const ALLOWED_FILE_HOSTS = new Set([
	'fixture.files.1drv.com',
	'public.bn.files.1drv.com',
	'contoso.sharepoint.com',
	'my.microsoftpersonalcontent.com',
]);

function makeAndroidOneDriveExchange({token = 'android-graph-token-991'} = {}) {
	const state = {
		token,
		tempauthRetired: false,
		rejectFileBearer: false,
		rate429Once: false,
		server503Once: false,
		downloadHost: 'fixture.files.1drv.com',
		uploadHost: 'my.microsoftpersonalcontent.com',
		overrideDownloadUrl: null,
		overrideUploadUrl: null,
		fileCalls: [],
		foreignCalls: [],
	};
	const items = new Map();
	const sessions = new Map();
	let seq = 100;
	items.set('approot-1', {id: 'approot-1', name: 'Rapier', parent: 'root', folder: true});

	const rowJson = row => {
		const obj = {
			id: row.id,
			name: row.name,
			parentReference: {id: row.parent, driveId: 'd4648f06c91d9d3d'},
		};
		if (row.folder) obj.folder = {};
		else {
			obj.file = {};
			obj.size = row.bytes.length;
			obj.eTag = row.eTag;
			obj['@microsoft.graph.downloadUrl'] = state.overrideDownloadUrl ?? `https://${state.downloadHost}/download/${row.id}`;
		}
		return obj;
	};

	const reply = (sink, status, bodyBytes = new Uint8Array(), headers = {'content-type': 'application/json'}) => {
		if (bodyBytes.length) sink.write(bodyBytes);
		return {status, headers};
	};
	const replyJson = (sink, status, obj) => reply(sink, status, te.encode(JSON.stringify(obj)));

	const exchange = {
		send(request, sink) {
			const url = new URL(request.url);
			const authPair = (request.headers || []).find(([k]) => k.toLowerCase() === 'authorization');
			const auth = authPair ? authPair[1] : null;

			if (ALLOWED_FILE_HOSTS.has(url.hostname)) {
				state.fileCalls.push({href: url.href, host: url.hostname, method: request.method, auth});
				if (state.rate429Once) { state.rate429Once = false; return reply(sink, 429); }
				if (state.server503Once) { state.server503Once = false; return reply(sink, 503); }
				if (state.tempauthRetired) {
					if (!auth) return replyJson(sink, 401, {error: {code: 'unauthenticated'}});
					if (state.rejectFileBearer || auth !== 'Bearer ' + state.token) {
						return replyJson(sink, 401, {error: {code: 'invalidAuthenticationToken'}});
					}
				} else if (auth) {
					return reply(sink, 400, te.encode('unexpected bearer while tempauth active'));
				}
				if (url.pathname.startsWith('/download/')) {
					const id = url.pathname.split('/').pop();
					const row = items.get(id);
					return row ? reply(sink, 200, row.bytes, {'content-type': 'application/octet-stream'}) : reply(sink, 404);
				}
				if (url.pathname.startsWith('/upload/')) {
					const sid = url.pathname.split('/').pop();
					const session = sessions.get(sid);
					if (!session) return reply(sink, 404);
					const cr = (request.headers || []).find(([k]) => k.toLowerCase() === 'content-range')?.[1] || '';
					const m = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(cr);
					assert.ok(m, 'upload session PUT must include Content-Range');
					const [from, to, total] = m.slice(1).map(Number);
					assert.equal(from, session.received);
					assert.equal(to - from + 1, request.bodyBytes.length);
					session.parts.push(Uint8Array.from(request.bodyBytes));
					session.received += request.bodyBytes.length;
					if (session.received < total) {
						return replyJson(sink, 202, {nextExpectedRanges: [`${session.received}-`]});
					}
					sessions.delete(sid);
					const existing = [...items.values()].find(r => r.parent === session.parent && r.name.toLowerCase() === session.name.toLowerCase());
					if (existing) return replyJson(sink, 409, {error: {code: 'nameAlreadyExists'}});
					const totalBytes = new Uint8Array(total);
					let at = 0;
					for (const p of session.parts) { totalBytes.set(p, at); at += p.length; }
					const created = {id: 'file-' + (++seq), name: session.name, parent: session.parent, bytes: totalBytes, eTag: 'aTag' + seq};
					items.set(created.id, created);
					return replyJson(sink, 201, rowJson(created));
				}
			}

			if (url.origin !== 'https://graph.microsoft.com') {
				state.foreignCalls.push({href: url.href, auth});
				return reply(sink, 200);
			}
			if (auth !== 'Bearer ' + state.token) return replyJson(sink, 401, {error: {code: 'invalidAuthenticationToken'}});

			if (url.pathname === '/v1.0/me/drive/special/approot') {
				return replyJson(sink, 200, rowJson(items.get('approot-1')));
			}
			const m = /^\/v1\.0\/me\/drive\/items\/([^/:]+)(?::\/([^:/]+)(:\/content|:\/createUploadSession)?|\/(children))?$/.exec(url.pathname);
			assert.ok(m, 'unexpected Graph path: ' + url.pathname);
			const parent = decodeURIComponent(m[1]), name = m[2] && decodeURIComponent(m[2]);
			const findChild = n => [...items.values()].find(r => r.parent === parent && r.name.toLowerCase() === n.toLowerCase());

			if (m[4] === 'children' && request.method === 'POST') {
				const body = JSON.parse(td.decode(request.bodyBytes));
				if (findChild(body.name)) return replyJson(sink, 409, {error: {code: 'nameAlreadyExists'}});
				const folderRow = {id: 'dir-' + (++seq), name: body.name, parent, folder: true};
				items.set(folderRow.id, folderRow);
				return replyJson(sink, 201, rowJson(folderRow));
			}
			if (name && !m[3] && request.method === 'GET') {
				const child = findChild(name);
				return child ? replyJson(sink, 200, rowJson(child)) : replyJson(sink, 404, {error: {code: 'itemNotFound'}});
			}
			if (name && m[3] === ':/createUploadSession' && request.method === 'POST') {
				const body = JSON.parse(td.decode(request.bodyBytes));
				assert.equal(body?.item?.['@microsoft.graph.conflictBehavior'], 'fail');
				if (findChild(name)) return replyJson(sink, 409, {error: {code: 'nameAlreadyExists'}});
				const sid = 'us-' + (++seq);
				sessions.set(sid, {id: sid, parent, name, parts: [], received: 0});
				const uploadUrl = state.overrideUploadUrl ?? `https://${state.uploadHost}/upload/${sid}`;
				return replyJson(sink, 200, {uploadUrl, nextExpectedRanges: ['0-']});
			}
			if (name && m[3] === ':/content' && request.method === 'PUT') {
				const ifMatch = (request.headers || []).find(([k]) => k.toLowerCase() === 'if-match')?.[1];
				const existing = findChild(name);
				if (ifMatch) {
					if (!existing) return replyJson(sink, 404, {error: {code: 'itemNotFound'}});
					if (existing.eTag !== ifMatch) return replyJson(sink, 412, {error: {code: 'preconditionFailed'}});
					existing.bytes = Uint8Array.from(request.bodyBytes);
					existing.eTag = 'aTag' + (++seq);
					return replyJson(sink, 200, rowJson(existing));
				}
				assert.equal(url.searchParams.get('@microsoft.graph.conflictBehavior'), 'fail');
				if (existing) return replyJson(sink, 409, {error: {code: 'nameAlreadyExists'}});
				const created = {id: 'file-' + (++seq), name, parent, bytes: Uint8Array.from(request.bodyBytes), eTag: 'aTag' + seq};
				items.set(created.id, created);
				return replyJson(sink, 201, rowJson(created));
			}
			throw new Error('unexpected Graph request: ' + request.method + ' ' + url.href);
		},
	};

	return {state, items, exchange};
}

test('android OneDrivePlainStore download GET goes bare first, retries 401 once with Bearer, and preserves 429/5xx refusals', () => {
	const makeStore = loadOneDriveStoreFromKotlin();
	const env = makeAndroidOneDriveExchange();
	const store = makeStore({folder: 'Notes', bearer: () => env.state.token, exchange: env.exchange});
	const payload = te.encode('# Android\n\ntempauth download\n');
	store.put('notes', 'Note.md', payload, PlainCondition.IfAbsent);

	env.state.fileCalls.length = 0;
	const bare = store.get('notes', 'Note.md');
	assert.deepEqual(bare.bytes, payload);
	assert.equal(env.state.fileCalls.length, 1);
	assert.equal(env.state.fileCalls[0].auth, null);

	env.state.tempauthRetired = true;
	for (const host of ['fixture.files.1drv.com', 'public.bn.files.1drv.com', 'contoso.sharepoint.com', 'my.microsoftpersonalcontent.com']) {
		env.state.downloadHost = host;
		env.state.fileCalls.length = 0;
		const got = store.get('notes', 'Note.md');
		assert.deepEqual(got.bytes, payload);
		assert.equal(env.state.fileCalls.length, 2, 'expected bare 401 then Bearer 200 on ' + host);
		assert.equal(env.state.fileCalls[0].auth, null);
		assert.equal(env.state.fileCalls[1].auth, 'Bearer ' + env.state.token);
		assert.ok(!env.state.fileCalls[1].href.includes(env.state.token));
	}

	env.state.rate429Once = true;
	assert.throws(() => store.get('notes', 'Note.md'), err => err.code === 'RATE');
	env.state.server503Once = true;
	assert.throws(() => store.get('notes', 'Note.md'), err => err.code === 'SERVER');
});

test('android OneDrivePlainStore upload-session PUT goes bare first and retries 401 once with Bearer', () => {
	const makeStore = loadOneDriveStoreFromKotlin();
	const env = makeAndroidOneDriveExchange();
	const store = makeStore({folder: 'Notes', bearer: () => env.state.token, exchange: env.exchange});

	const fiveMiB = new Uint8Array(5 * 1024 * 1024 + 7);
	fiveMiB[0] = 33; fiveMiB[fiveMiB.length - 1] = 77;
	env.state.fileCalls.length = 0;
	const rev1 = store.put('audio', 'bare.m4a', fiveMiB, PlainCondition.IfAbsent);
	assert.ok(rev1);
	assert.equal(env.state.fileCalls.length, 1);
	assert.equal(env.state.fileCalls[0].method, 'PUT');
	assert.equal(env.state.fileCalls[0].auth, null);

	env.state.tempauthRetired = true;
	env.state.uploadHost = 'contoso.sharepoint.com';
	const nineMiB = new Uint8Array(9 * 1024 * 1024 + 23);
	for (let i = 0; i < nineMiB.length; i += 4099) nineMiB[i] = (i * 29) & 0xff;
	env.state.fileCalls.length = 0;
	const rev2 = store.put('audio', 'authed.m4a', nineMiB, PlainCondition.IfAbsent);
	assert.ok(rev2);
	assert.equal(env.state.fileCalls.length, 4, '2 chunks * (bare 401 + Bearer 202/201)');
	for (let i = 0; i < env.state.fileCalls.length; i += 2) {
		assert.equal(env.state.fileCalls[i].method, 'PUT');
		assert.equal(env.state.fileCalls[i].auth, null);
		assert.equal(env.state.fileCalls[i + 1].method, 'PUT');
		assert.equal(env.state.fileCalls[i + 1].auth, 'Bearer ' + env.state.token);
		assert.ok(!env.state.fileCalls[i + 1].href.includes(env.state.token));
	}
	assert.deepEqual(store.get('audio', 'authed.m4a').bytes, nineMiB);
});

test('android second 401 on download GET or upload-session PUT throws AUTH sign-in-again refusal without leaking token', () => {
	const makeStore = loadOneDriveStoreFromKotlin();
	const env = makeAndroidOneDriveExchange();
	const store = makeStore({folder: 'Notes', bearer: () => env.state.token, exchange: env.exchange});
	store.put('notes', 'Doc.md', te.encode('doc\n'), PlainCondition.IfAbsent);

	env.state.tempauthRetired = true;
	env.state.rejectFileBearer = true;

	env.state.fileCalls.length = 0;
	assert.throws(() => store.get('notes', 'Doc.md'), err => {
		assert.equal(err.code, 'AUTH');
		assert.ok(!String(err.message).includes(env.state.token));
		return true;
	});
	assert.equal(env.state.fileCalls.length, 2);
	assert.equal(env.state.fileCalls[0].auth, null);
	assert.equal(env.state.fileCalls[1].auth, 'Bearer ' + env.state.token);

	env.state.fileCalls.length = 0;
	const big = new Uint8Array(5 * 1024 * 1024);
	assert.throws(() => store.put('audio', 'fail.m4a', big, PlainCondition.IfAbsent), err => {
		assert.equal(err.code, 'AUTH');
		assert.ok(!String(err.message).includes(env.state.token));
		return true;
	});
	assert.equal(env.state.fileCalls.length, 2);
	assert.equal(env.state.fileCalls[0].auth, null);
	assert.equal(env.state.fileCalls[1].auth, 'Bearer ' + env.state.token);
});

test('android bearer token never reaches another host or non-HTTPS, custom port, userinfo or fragment URL', () => {
	const makeStore = loadOneDriveStoreFromKotlin();
	const env = makeAndroidOneDriveExchange();
	const store = makeStore({folder: 'Notes', bearer: () => env.state.token, exchange: env.exchange});
	const body = te.encode('safe\n');
	store.put('notes', 'Safe.md', body, PlainCondition.IfAbsent);

	env.state.tempauthRetired = true;
	env.state.downloadHost = 'my.microsoftpersonalcontent.com';
	assert.deepEqual(store.get('notes', 'Safe.md').bytes, body);

	const disallowed = [
		'https://evil.example/download/1',
		'https://files.1drv.com.evil.example/download/1',
		'https://sharepoint.com.evil.example/download/1',
		'https://microsoftpersonalcontent.com.evil.example/download/1',
		'https://.files.1drv.com/download/1',
		'https://a..files.1drv.com/download/1',
		'https://sub.contoso.sharepoint.com/download/1',
		'https://sub.my.microsoftpersonalcontent.com/download/1',
		'http://fixture.files.1drv.com/download/1',
		'https://fixture.files.1drv.com:8443/download/1',
		'https://user:pass@fixture.files.1drv.com/download/1',
		'https://fixture.files.1drv.com/download/1#frag',
	];
	const big = new Uint8Array(5 * 1024 * 1024);
	for (const bad of disallowed) {
		env.state.fileCalls.length = 0;
		env.state.foreignCalls.length = 0;
		env.state.overrideDownloadUrl = bad;
		assert.throws(() => store.get('notes', 'Safe.md'), err => err.code === 'AUTHORITY', 'download must reject ' + bad);
		assert.equal(env.state.fileCalls.length, 0);
		assert.equal(env.state.foreignCalls.length, 0);

		env.state.overrideDownloadUrl = null;
		env.state.overrideUploadUrl = bad;
		assert.throws(
			() => store.put('audio', 'bad-' + Math.random().toString(36).slice(2, 8) + '.m4a', big, PlainCondition.IfAbsent),
			err => err.code === 'AUTHORITY',
			'upload session must reject ' + bad,
		);
		assert.equal(env.state.fileCalls.length, 0);
		assert.equal(env.state.foreignCalls.length, 0);
		env.state.overrideUploadUrl = null;
	}
});
