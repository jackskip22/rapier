// SPDX-License-Identifier: AGPL-3.0-only
import {readFileSync, existsSync, writeFileSync} from 'node:fs';
import {cp, mkdir} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {dirname, join, posix, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';
import {familyProduct} from '../family/products.mjs';

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export const QUEST_APP_LINK = Object.freeze({
	packageName: familyProduct('meta-watercolor').identity.id,
	sha256CertFingerprint: '<SHA256_CERT_FINGERPRINT>',
});

export const QUEST_ON_SITE = false;

export function questFingerprintReady(app = QUEST_APP_LINK) {
	return /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/.test(app.sha256CertFingerprint);
}

export function questAssetLinks(app = QUEST_APP_LINK) {
	return questFingerprintReady(app) ? [questAssetLink(app)] : [];
}

export function questAssetLink(app = QUEST_APP_LINK) {
	return {
		relation: ['delegate_permission/common.handle_all_urls'],
		target: {
			namespace: 'android_app',
			package_name: app.packageName,
			sha256_cert_fingerprints: [app.sha256CertFingerprint],
		},
	};
}

export const QUEST_DRAW_ENTRIES = Object.freeze(['water.mjs', 'watercolor-order.mjs']);

export const QUEST_STUDIO_FILES = Object.freeze([
	'paper.html',
	'paper.mjs',
	'xr.mjs',
	'poses.mjs',
	'unlock.mjs',
	'studio.mjs',
	'products.mjs',
	'manifest.webmanifest',
	'icon-192.png',
	'icon-512.png',
	'icon-512-maskable.png',
]);

export const QUEST_SITE_FILES = Object.freeze([...QUEST_STUDIO_FILES, 'sw.js']);

const REGEX_PRECEDING_KEYWORDS = new Set([
	'return', 'throw', 'case', 'typeof', 'void', 'delete', 'in', 'instanceof', 'new', 'await', 'yield', 'else', 'do',
]);

const REGEX_PRECEDING_PUNCT = new Set([
	'(', ',', '=', ':', '[', '!', '&', '|', '?', '{', '}', ';', '+', '-', '*', '%', '<', '>', '^', '~',
]);

function isIdentStart(ch) {
	const c = ch.charCodeAt(0);
	return (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 36 || c === 95 || c > 127;
}

function isIdentPart(ch) {
	if (!ch) return false;
	const c = ch.charCodeAt(0);
	return isIdentStart(ch) || (c >= 48 && c <= 57);
}

function tokenizeModule(source) {
	const tokens = [];
	const len = source.length;
	let i = 0;
	let canRegex = true;
	const templateBraceDepth = [];

	while (i < len) {
		const ch = source[i];
		if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n' || ch === '\f' || ch === '\v') {
			i++;
			continue;
		}
		if (ch === '/' && source[i + 1] === '/') {
			i += 2;
			while (i < len && source[i] !== '\n') i++;
			continue;
		}
		if (ch === '/' && source[i + 1] === '*') {
			i += 2;
			while (i < len && !(source[i] === '*' && source[i + 1] === '/')) i++;
			i += 2;
			continue;
		}
		if (ch === '\'' || ch === '"') {
			const quote = ch;
			let raw = '';
			i++;
			while (i < len && source[i] !== quote) {
				if (source[i] === '\\') {
					const next = source[i + 1] ?? '';
					raw += next;
					i += 2;
				} else {
					raw += source[i++];
				}
			}
			i++;
			tokens.push({type: 'string', value: raw});
			canRegex = false;
			continue;
		}
		if (ch === '`') {
			i++;
			while (i < len) {
				if (source[i] === '\\') {
					i += 2;
				} else if (source[i] === '$' && source[i + 1] === '{') {
					i += 2;
					templateBraceDepth.push(0);
					canRegex = true;
					break;
				} else if (source[i] === '`') {
					i++;
					canRegex = false;
					break;
				} else {
					i++;
				}
			}
			tokens.push({type: 'template', value: ''});
			continue;
		}
		if (ch === '}' && templateBraceDepth.length > 0 && templateBraceDepth[templateBraceDepth.length - 1] === 0) {
			templateBraceDepth.pop();
			i++;
			while (i < len) {
				if (source[i] === '\\') {
					i += 2;
				} else if (source[i] === '$' && source[i + 1] === '{') {
					i += 2;
					templateBraceDepth.push(0);
					canRegex = true;
					break;
				} else if (source[i] === '`') {
					i++;
					canRegex = false;
					break;
				} else {
					i++;
				}
			}
			continue;
		}
		if (ch === '/' && canRegex) {
			i++;
			let inClass = false;
			while (i < len) {
				if (source[i] === '\\') {
					i += 2;
				} else if (source[i] === '[') {
					inClass = true;
					i++;
				} else if (source[i] === ']' && inClass) {
					inClass = false;
					i++;
				} else if (source[i] === '/' && !inClass) {
					i++;
					break;
				} else {
					i++;
				}
			}
			while (i < len && isIdentPart(source[i])) i++;
			tokens.push({type: 'regex', value: ''});
			canRegex = false;
			continue;
		}
		if (isIdentStart(ch)) {
			let ident = '';
			while (i < len && isIdentPart(source[i])) ident += source[i++];
			tokens.push({type: 'ident', value: ident});
			canRegex = REGEX_PRECEDING_KEYWORDS.has(ident);
			continue;
		}
		if (ch >= '0' && ch <= '9') {
			while (i < len && (isIdentPart(source[i]) || source[i] === '.')) i++;
			tokens.push({type: 'number', value: ''});
			canRegex = false;
			continue;
		}
		if (templateBraceDepth.length > 0) {
			if (ch === '{') templateBraceDepth[templateBraceDepth.length - 1]++;
			else if (ch === '}') templateBraceDepth[templateBraceDepth.length - 1]--;
		}
		tokens.push({type: 'punct', value: ch});
		canRegex = REGEX_PRECEDING_PUNCT.has(ch);
		i++;
	}
	return tokens;
}

export function parseStaticModuleSpecifiers(source) {
	const tokens = tokenizeModule(source);
	const specifiers = [];
	for (let i = 0; i < tokens.length; i++) {
		const tok = tokens[i];
		const prev = tokens[i - 1];
		if (prev?.type === 'punct' && prev.value === '.') continue;

		if (tok.type === 'ident' && tok.value === 'import') {
			const next = tokens[i + 1];
			if (!next) continue;
			if (next.type === 'punct' && (next.value === '(' || next.value === '.')) continue;
			if (next.type === 'string') {
				specifiers.push(next.value);
				i += 1;
				continue;
			}
			let j = i + 1;
			let braces = 0;
			while (j < tokens.length) {
				const cur = tokens[j];
				if (cur.type === 'punct' && cur.value === '{') braces++;
				else if (cur.type === 'punct' && cur.value === '}') braces = Math.max(0, braces - 1);
				else if (braces === 0 && cur.type === 'ident' && cur.value === 'from' && tokens[j + 1]?.type === 'string') {
					specifiers.push(tokens[j + 1].value);
					i = j + 1;
					break;
				} else if (braces === 0 && cur.type === 'punct' && cur.value === ';') {
					break;
				}
				j++;
			}
		} else if (tok.type === 'ident' && tok.value === 'export') {
			const next = tokens[i + 1];
			if (!next || next.type !== 'punct' || (next.value !== '*' && next.value !== '{')) continue;
			let j = i + 1;
			if (next.value === '*') {
				j++;
				if (tokens[j]?.type === 'ident' && tokens[j].value === 'as' && tokens[j + 1]?.type === 'ident') j += 2;
			} else {
				let braces = 0;
				while (j < tokens.length) {
					if (tokens[j].type === 'punct' && tokens[j].value === '{') braces++;
					else if (tokens[j].type === 'punct' && tokens[j].value === '}') {
						braces--;
						if (braces === 0) {
							j++;
							break;
						}
					}
					j++;
				}
			}
			if (tokens[j]?.type === 'ident' && tokens[j].value === 'from' && tokens[j + 1]?.type === 'string') {
				specifiers.push(tokens[j + 1].value);
				i = j + 1;
			}
		}
	}
	return specifiers;
}

function shortSha256(bytes, length = 12) {
	return createHash('sha256').update(bytes).digest('hex').slice(0, length);
}

export function walkQuestEngine(repoRoot = REPO_ROOT, entries = QUEST_DRAW_ENTRIES) {
	const drawDir = join(repoRoot, 'draw');
	const questDir = join(repoRoot, 'quest');
	const visited = new Set();
	const files = [];

	function visit(relPosix) {
		const norm = posix.normalize(relPosix);
		if (norm.startsWith('../') || norm === '..' || posix.isAbsolute(norm)) {
			throw new Error('refused: Draw static import escapes draw/: ' + relPosix);
		}
		if (visited.has(norm)) return;
		const abs = join(drawDir, ...norm.split('/'));
		if (!existsSync(abs)) {
			throw new Error('refused: missing Draw module imported by Quest engine: draw/' + norm);
		}
		visited.add(norm);
		files.push(norm);
		const code = readFileSync(abs, 'utf8');
		for (const spec of parseStaticModuleSpecifiers(code)) {
			if (!spec.startsWith('.')) {
				throw new Error('refused: bare specifier in browser Draw module draw/' + norm + ': ' + spec);
			}
			const nextRel = posix.normalize(posix.join(posix.dirname(norm), spec));
			visit(nextRel);
		}
	}

	for (const entry of entries) visit(entry);

	const hashes = {};
	for (const file of files) {
		hashes[file] = shortSha256(readFileSync(join(drawDir, ...file.split('/'))), 12);
	}

	const studioHashes = {};
	for (const file of QUEST_STUDIO_FILES) {
		const abs = join(questDir, file);
		if (!existsSync(abs)) {
			throw new Error('refused: missing Quest studio file quest/' + file);
		}
		studioHashes[file] = shortSha256(readFileSync(abs), 12);
	}

	const versionInput = [
		...files.map(file => `draw/${file}:${hashes[file]}`),
		...QUEST_STUDIO_FILES.map(file => `quest/${file}:${studioHashes[file]}`),
	].join('\n');
	const cacheVersion = shortSha256(versionInput, 16);

	return {
		files: Object.freeze(files),
		hashes: Object.freeze(hashes),
		studioHashes: Object.freeze(studioHashes),
		cacheVersion,
	};
}

export function renderQuestServiceWorker(repoRoot = REPO_ROOT) {
	const walk = walkQuestEngine(repoRoot);
	const studioLiteral = QUEST_STUDIO_FILES.map(f => `  './${f}',`).join('\n');
	const hashesLiteral = walk.files.map(f => `  '${f}': '${walk.hashes[f]}',`).join('\n');
	const engineLiteral = walk.files.map(f => `  '${f}',`).join('\n');

	return `// SPDX-License-Identifier: AGPL-3.0-only

const STUDIO_FILES = Object.freeze([
${studioLiteral}
]);

const ENGINE_HASHES = Object.freeze({
${hashesLiteral}
});

const ENGINE_FILES = Object.freeze([
${engineLiteral}
]);

const CACHE_PREFIX = 'rapier-quest-watercolor-';
const CACHE_VERSION = '${walk.cacheVersion}';
const CACHE_NAME = CACHE_PREFIX + CACHE_VERSION;

async function fetchRequired(url) {
  const response = await fetch(url, { cache: 'reload' });
  if (!response || !response.ok) {
    throw new Error(\`Failed to precache \${url}: \${response ? response.status : 'network error'}\`);
  }
  return [url, response];
}

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const requiredUrls = [
      ...STUDIO_FILES.map(path => new URL(path, self.location.href).href),
      ...ENGINE_FILES.map(file => new URL('../draw/' + file, self.location.href).href),
    ];

    const entries = await Promise.all(requiredUrls.map(fetchRequired));
    const cache = await caches.open(CACHE_NAME);
    await Promise.all(entries.map(([url, res]) => cache.put(url, res)));

    if (typeof self.skipWaiting === 'function') {
      await self.skipWaiting();
    }
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(
      keys
        .filter(key => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME)
        .map(key => caches.delete(key))
    );
    if (self.clients && typeof self.clients.claim === 'function') {
      await self.clients.claim();
    }
  })());
});

self.addEventListener('fetch', event => {
  const { request } = event;
  if (!request || request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME);

    const cleanUrl = new URL(url.pathname, url.origin).href;
    const scopeRoot = new URL('./', self.location.href).href;
    const lookupUrl = cleanUrl === scopeRoot
      ? new URL('./paper.html', self.location.href).href
      : cleanUrl;

    const cached = await cache.match(lookupUrl) || await cache.match(request);
    if (cached) return cached;

    return fetch(request);
  })());
});
`;
}

export function buildQuestServiceWorker(repoRoot = REPO_ROOT) {
	const swPath = join(repoRoot, 'quest', 'sw.js');
	const content = renderQuestServiceWorker(repoRoot);
	writeFileSync(swPath, content, 'utf8');
	return walkQuestEngine(repoRoot);
}

export function inspectServiceWorkerSource(swSource) {
	const sandbox = {
		URL,
		Promise,
		caches: {open: async () => ({}), keys: async () => [], delete: async () => false},
		fetch: async () => ({ok: true}),
		self: {
			location: {href: 'https://rapier.website/quest/sw.js', origin: 'https://rapier.website'},
			addEventListener() {},
		},
	};
	const wrapped = `${swSource}\n;globalThis.__swMeta = {` +
		`STUDIO_FILES: typeof STUDIO_FILES !== 'undefined' ? STUDIO_FILES : null,` +
		`ENGINE_FILES: typeof ENGINE_FILES !== 'undefined' ? ENGINE_FILES : null,` +
		`ENGINE_HASHES: typeof ENGINE_HASHES !== 'undefined' ? ENGINE_HASHES : null,` +
		`CACHE_VERSION: typeof CACHE_VERSION !== 'undefined' ? CACHE_VERSION : null,` +
		`CACHE_NAME: typeof CACHE_NAME !== 'undefined' ? CACHE_NAME : null` +
		`};`;
	vm.runInNewContext(wrapped, sandbox);
	const raw = sandbox.__swMeta;
	return {
		STUDIO_FILES: raw.STUDIO_FILES && typeof raw.STUDIO_FILES.length === 'number' ? Array.from(raw.STUDIO_FILES) : null,
		ENGINE_FILES: raw.ENGINE_FILES && typeof raw.ENGINE_FILES.length === 'number' ? Array.from(raw.ENGINE_FILES) : null,
		ENGINE_HASHES: raw.ENGINE_HASHES && typeof raw.ENGINE_HASHES === 'object' ? {...raw.ENGINE_HASHES} : null,
		CACHE_VERSION: raw.CACHE_VERSION,
		CACHE_NAME: raw.CACHE_NAME,
	};
}

export function readPngHeader(bytes) {
	const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
	if (bytes.length < 26 || sig.some((b, idx) => bytes[idx] !== b)) {
		throw new Error('refused: icon is not a valid PNG file');
	}
	const chunk = Buffer.from(bytes.subarray(12, 16)).toString('ascii');
	if (chunk !== 'IHDR') throw new Error('refused: PNG missing first IHDR chunk');
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const width = view.getUint32(16, false);
	const height = view.getUint32(20, false);
	const bitDepth = bytes[24];
	const colorType = bytes[25];
	return {width, height, bitDepth, colorType};
}

export function checkQuestServiceWorker(repoRoot = REPO_ROOT) {
	const swPath = join(repoRoot, 'quest', 'sw.js');
	if (!existsSync(swPath)) {
		throw new Error('refused: quest/sw.js is missing (run `node tools/build-quest-sw.mjs`)');
	}
	const walk = walkQuestEngine(repoRoot);
	const actualSource = readFileSync(swPath, 'utf8');
	const meta = inspectServiceWorkerSource(actualSource);

	if (!Array.isArray(meta.ENGINE_FILES)) {
		throw new Error('refused: quest/sw.js defines no ENGINE_FILES array (run `node tools/build-quest-sw.mjs`)');
	}
	if (
		meta.ENGINE_FILES.length !== walk.files.length ||
		meta.ENGINE_FILES.some((file, i) => file !== walk.files[i])
	) {
		const missing = walk.files.filter(f => !meta.ENGINE_FILES.includes(f));
		const extra = meta.ENGINE_FILES.filter(f => !walk.files.includes(f));
		throw new Error(
			'refused: quest/sw.js ENGINE_FILES differs from the static import walk of draw/water.mjs and draw/watercolor-order.mjs' +
			(missing.length ? ` (missing: ${missing.join(', ')})` : '') +
			(extra.length ? ` (unexpected: ${extra.join(', ')})` : '') +
			' — run `node tools/build-quest-sw.mjs`'
		);
	}

	if (!meta.ENGINE_HASHES || typeof meta.ENGINE_HASHES !== 'object') {
		throw new Error('refused: quest/sw.js defines no ENGINE_HASHES map — run `node tools/build-quest-sw.mjs`');
	}
	for (const file of walk.files) {
		if (meta.ENGINE_HASHES[file] !== walk.hashes[file]) {
			throw new Error(`refused: quest/sw.js hash for draw/${file} is stale (${meta.ENGINE_HASHES[file]} !== ${walk.hashes[file]}) — run \`node tools/build-quest-sw.mjs\``);
		}
	}

	if (meta.CACHE_VERSION !== walk.cacheVersion) {
		throw new Error(`refused: quest/sw.js CACHE_VERSION (${meta.CACHE_VERSION}) does not match walked files (${walk.cacheVersion}) — run \`node tools/build-quest-sw.mjs\``);
	}

	const expectedSource = renderQuestServiceWorker(repoRoot);
	if (actualSource !== expectedSource) {
		throw new Error('refused: quest/sw.js differs from generated output — run `node tools/build-quest-sw.mjs`');
	}

	const reached = new Set(), reach = file => {
		if (reached.has(file)) return; reached.add(file);
		for (const spec of parseStaticModuleSpecifiers(readFileSync(join(repoRoot, 'quest', file), 'utf8'))) {
			if (!spec.startsWith('./')) continue;
			const next = posix.normalize(posix.join(posix.dirname(file), spec));
			if (!QUEST_STUDIO_FILES.includes(next)) throw new Error(`refused: quest/${file} imports quest/${next}, which QUEST_STUDIO_FILES in tools/quest-site.mjs does not cache`);
			reach(next);
		}
	};
	reach('paper.mjs');
	const engineSet = new Set(walk.files);
	for (const studioFile of QUEST_STUDIO_FILES.filter(f => f.endsWith('.mjs'))) {
		const src = readFileSync(join(repoRoot, 'quest', studioFile), 'utf8');
		for (const spec of parseStaticModuleSpecifiers(src)) {
			if (spec.startsWith('../draw/')) {
				const drawRel = posix.normalize(spec.slice('../draw/'.length));
				if (!engineSet.has(drawRel)) {
					throw new Error(`refused: quest/${studioFile} imports ../draw/${drawRel}, which is outside the walk of draw/water.mjs and draw/watercolor-order.mjs`);
				}
			}
		}
	}

	const manifest = JSON.parse(readFileSync(join(repoRoot, 'quest', 'manifest.webmanifest'), 'utf8'));
	for (const icon of manifest.icons || []) {
		const rel = icon.src.replace(/^\.\//, '');
		const iconBytes = readFileSync(join(repoRoot, 'quest', rel));
		const {width, height, colorType} = readPngHeader(iconBytes);
		const [expW, expH] = String(icon.sizes).split('x').map(Number);
		if (width !== expW || height !== expH) {
			throw new Error(`refused: quest/${rel} is ${width}x${height}, expected ${expW}x${expH}`);
		}
		if (String(icon.purpose || '').includes('maskable') && (colorType === 4 || colorType === 6)) {
			throw new Error(`refused: maskable icon quest/${rel} must be full-bleed opaque (RGB without alpha channel)`);
		}
	}

	const twaPath = join(repoRoot, 'quest', 'twa-manifest.json');
	if (existsSync(twaPath)) {
		const twa = JSON.parse(readFileSync(twaPath, 'utf8'));
		if (twa.packageId !== QUEST_APP_LINK.packageName) {
			throw new Error(`refused: quest/twa-manifest.json packageId (${twa.packageId}) differs from QUEST_APP_LINK.packageName (${QUEST_APP_LINK.packageName})`);
		}
		if (twa.fingerprints?.[0]?.value !== QUEST_APP_LINK.sha256CertFingerprint) {
			throw new Error('refused: quest/twa-manifest.json fingerprint differs from QUEST_APP_LINK.sha256CertFingerprint');
		}
	}

	return walk;
}

export async function stageQuestSite(repoRoot = REPO_ROOT, out) {
	const walk = checkQuestServiceWorker(repoRoot);
	await mkdir(join(out, 'quest'), {recursive: true});
	for (const file of QUEST_SITE_FILES) {
		const target = join(out, 'quest', file);
		await mkdir(dirname(target), {recursive: true});
		await cp(join(repoRoot, 'quest', file), target);
	}
	for (const file of walk.files) {
		const target = join(out, 'draw', ...file.split('/'));
		await mkdir(dirname(target), {recursive: true});
		await cp(join(repoRoot, 'draw', ...file.split('/')), target);
	}
	return walk;
}

export function questStagedPaths(walk) {
	return [...QUEST_SITE_FILES.map(file => 'quest/' + file), ...walk.files.map(file => 'draw/' + file)];
}

export function verifyStagedHtmlModuleGraph(siteOut, htmlRelPath = 'quest/paper.html') {
	const htmlAbs = join(siteOut, ...htmlRelPath.split('/'));
	if (!existsSync(htmlAbs)) {
		throw new Error('refused: staged page missing: ' + htmlRelPath);
	}
	const html = readFileSync(htmlAbs, 'utf8');
	const scriptRe = /<script\b[^>]*\btype=(['"])module\1[^>]*\bsrc=(['"])([^'"]+)\2[^>]*>/gi;
	const entrySpecs = [];
	let match;
	while ((match = scriptRe.exec(html)) !== null) {
		entrySpecs.push(match[3]);
	}
	if (!entrySpecs.length) {
		throw new Error('refused: staged page names no module scripts: ' + htmlRelPath);
	}

	const visited = new Set();
	function walkFrom(fromRelPosix, spec) {
		if (!spec.startsWith('.') && !spec.startsWith('/')) {
			throw new Error(`refused: unresolvable bare specifier ${spec} in ${fromRelPosix}`);
		}
		const resolved = spec.startsWith('/')
			? posix.normalize(spec.slice(1))
			: posix.normalize(posix.join(posix.dirname(fromRelPosix), spec));
		if (resolved.startsWith('../') || resolved === '..') {
			throw new Error(`refused: module specifier ${spec} in ${fromRelPosix} escapes staged site root`);
		}
		if (visited.has(resolved)) return;
		const abs = join(siteOut, ...resolved.split('/'));
		if (!existsSync(abs)) {
			throw new Error(`refused: staged site is missing module /${resolved} imported by /${fromRelPosix}`);
		}
		visited.add(resolved);
		const code = readFileSync(abs, 'utf8');
		for (const childSpec of parseStaticModuleSpecifiers(code)) {
			walkFrom(resolved, childSpec);
		}
	}

	for (const spec of entrySpecs) walkFrom(htmlRelPath, spec);
	return [...visited];
}
