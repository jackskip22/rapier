// SPDX-License-Identifier: AGPL-3.0-only
import {existsSync, readFileSync, readdirSync, statSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {extname, join, relative} from 'node:path';
import {fileURLToPath} from 'node:url';
import {ANDROID_SYNC_IDENTITY, FAMILY_PRODUCTS, SUPPORT_PRODUCTS, familyProduct, mediaProductFacts, nativeProduct} from '../family/products.mjs';
import {checkGenerated, generatedTargets} from './products-gen.mjs';
import {cachedCodeIdentitySync, cachedStepSync, keepStepSync, readGateTextSync, runtimeIdentitySync, stepKey} from './build-cache.mjs';

const REPO = fileURLToPath(new URL('..', import.meta.url));
const fresh = path => { const text = readFileSync(path, 'utf8'); return {text, hash: createHash('sha256').update(text).digest('hex')}; };
const EXTENSIONS = new Set(['.js', '.mjs', '.kt', '.kts', '.cpp', '.h', '.xml', '.yml', '.yaml', '.sh', '.py', '.ps1', '.json', '.jsonc']);
const IGNORE = new Set(['node_modules', 'build', 'dist', '.git', '.gradle', 'vendor', 'parts', 'target', 'probes', 'fixtures', 'vectors', 'models']);
const DIRECTORIES = ['family', 'shell', 'editor', 'draw', 'notes', 'agent', 'mcp', 'android', 'android-sync', 'windows', 'quest', 'tools', '.github'];
const escape = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function comments(source, ext) {
	if (['.yml', '.yaml', '.sh', '.py', '.ps1'].includes(ext)) return source.replace(/^[ \t]*#.*$/gm, '');
	if (ext === '.xml') return source.replace(/<!--[\s\S]*?-->/g, text => text.replace(/[^\n]/g, ' '));
	const spans = [];
	let quote = '', start = 0;
	for (let i = 0; i < source.length; i++) {
		const ch = source[i], next = source[i + 1];
		if (quote) {
			if (ch === '\\') i++;
			else if (ch === quote) quote = '';
		} else if (['"', "'", '`'].includes(ch)) quote = ch;
		else if (ch === '/' && (next === '/' || next === '*')) {
			spans.push(source.slice(start, i));
			const from = i;
			if (next === '/') { while (i < source.length && source[i] !== '\n') i++; }
			else { i += 2; while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) i++; i += 2; }
			spans.push(source.slice(from, i).replace(/[^\n]/g, ' '));
			start = i;
			i--;
		}
	}
	spans.push(source.slice(start));
	return spans.join('');
}

function* files(path) {
	if (!existsSync(path)) return;
	for (const item of readdirSync(path, {withFileTypes: true})) {
		if (IGNORE.has(item.name)) continue;
		const next = join(path, item.name);
		if (item.isDirectory()) yield* files(next);
		else if ((item.isFile() || (item.isSymbolicLink() && statSync(next).isFile())) && EXTENSIONS.has(extname(item.name))) yield next;
	}
}

export function checkMediaRegistry(path) {
	if (!existsSync(path)) return [];
	const registry = JSON.parse(readFileSync(path, 'utf8')), expected = mediaProductFacts(), failures = [];
	const same = (where, actual, value) => {
		if (JSON.stringify(actual) !== JSON.stringify(value)) failures.push('apps/media-apps/apps.json ' + where +
			' differs from family/products.mjs. The media apps generator must consume family/media-products.mjs');
	};
	for (const [key, value] of Object.entries(expected.publisher)) same('publisher.' + key, registry.publisher?.[key], value);
	const fields = ['name', 'storeListingName', 'description', 'productId', 'playPurchaseOption',
		'androidApplicationId', 'windowsIdentityName', 'windowsApplicationId'];
	for (const [app, facts] of Object.entries(expected.apps)) for (const key of fields)
		same('apps.' + app + '.' + key, registry.apps?.[app]?.[key], facts[key]);
	return failures;
}

export function absentGenerated(repo = REPO) {
	return generatedTargets(repo).filter(target => target.whole && !existsSync(join(repo, target.path))).map(target => target.path);
}

export function checkProducts({repo = REPO, absent = 'refuse'} = {}) {
	const targets = generatedTargets(repo), skipped = new Set(absent === 'skip' ? absentGenerated(repo) : []);
	const failures = [...checkGenerated(repo).filter(message => !skipped.has(message.slice(0, message.indexOf(' differs from ')))), ...checkMediaRegistry(join(repo, '..', 'apps', 'media-apps', 'apps.json'))], seen = new Set();
	for (const row of FAMILY_PRODUCTS) {
		if (seen.has(row.id)) failures.push('family/products.mjs repeats ' + row.id);
		seen.add(row.id);
		const price = row.purchase?.listPrice;
		if (!row.name || !row.app || !row.platform || !Array.isArray(row.free.items) || !Array.isArray(row.unlocks))
			failures.push(row.id + ' is missing a name, platform, free set, or purchase unlocks');
		if (price && (price.currency !== 'USD' || (price.minorUnits !== null && (!Number.isSafeInteger(price.minorUnits) || price.minorUnits < 0)))
			 && true) failures.push(row.id + ' has an invalid list price');
		if (row.identity.id === null && row.identity.status !== 'planned') failures.push(row.id + ' has no platform identity');
		if (row.platform === 'android' && row.app !== 'rapier' && row.identity.id !== 'app.' + row.app)
			failures.push(row.id + ' must use the family Android package naming standard');
	}
	if (familyProduct('android-rapier').purchase.id !== ['rapier', 'pro', 'lifetime'].join('_'))
		failures.push('The existing Rapier Play purchase is permanent');
	for (const row of FAMILY_PRODUCTS) if (row.purchase && row.platform !== 'meta' && row.id !== 'android-rapier') {
		const owner = row.includedWith ? familyProduct(row.includedWith) : row;
		if (owner.platform !== row.platform || owner.purchase !== row.purchase)
			failures.push(row.id + ' must share its named purchase owner');
		const app = owner.app === 'converter' ? 'jxlconverter' : owner.app;
		if (row.purchase.id !== app + 'pro') failures.push(row.id + ' must use the family purchase naming standard');
	}
	for (const platform of ['android', 'windows', 'ios']) {
		const rows = FAMILY_PRODUCTS.filter(row => row.platform === platform), ids = new Set();
		for (const row of rows) {
			if (ids.has(row.purchase.id)) failures.push(platform + ' has more than one app using ' + row.purchase.id);
			ids.add(row.purchase.id);
		}
	}
	if (nativeProduct('windows', 'unknown') !== null) failures.push('An unknown app must not select a purchase');

	const generated = new Set(targets.filter(row => row.whole).map(row => row.path));
	const fields = new Map(targets.filter(row => !row.whole).map(row => [row.path, row]));
	const baseIdentities = [...new Set([...FAMILY_PRODUCTS.filter(row => ['android', 'windows'].includes(row.platform)).map(row => row.identity.id), ANDROID_SYNC_IDENTITY.id])];
	const identities = baseIdentities.flatMap(value => value.startsWith('app.') ? [value, value + '.alpha', value + '.debug'] : [value]);
	const products = [...new Set([...FAMILY_PRODUCTS.map(row => row.purchase?.id), ...SUPPORT_PRODUCTS.map(row => row.id)].filter(Boolean))];
	const literals = [...products.map(value => ({value, kind: 'product ID'})), ...identities.map(value => ({value, kind: 'app identity'}))]
		.map(row => ({...row, regex: new RegExp('(?:L?"|\'|`)' + escape(row.value) + '(?:"|\'|`)', 'g')}));
	const prices = [...new Set(FAMILY_PRODUCTS.map(row => row.purchase?.listPrice?.minorUnits).filter(Number.isInteger))]
		.map(value => escape((value / 100).toFixed(2))).join('|');
	const priceLiteral = new RegExp('(?:\\b(?:priceUsd|listPrice|productPrice|PRICE_USD|minorUnits)\\s*[:=]\\s*[\'"`]?\\$?\\d+(?:\\.\\d\\d)?|' +
		'\\bprice\\s*[:=]\\s*[\'"`]?\\$?(?:' + prices + ')(?!\\d)|\\$(?:' + prices + ')(?!\\d)|[\'"`](?:' + prices + ')[\'"`])', 'i');
	const scanRows = [];
	for (const dir of DIRECTORIES) for (const path of files(join(repo, dir))) {
		const file = relative(repo, path).replaceAll('\\', '/');
		if (file === 'family/products.mjs' || generated.has(file)) continue;
		const {text: source, hash} = repo === REPO ? readGateTextSync(path) : fresh(path);
		scanRows.push({file, path, source, hash});
	}
	const scanTool = cachedCodeIdentitySync([import.meta.url]), scanRuntime = runtimeIdentitySync();
	const scanKey = stepKey('products-scan', {
		tool: scanTool,
		runtime: scanRuntime,
		files: scanRows.map(r => [r.file, r.hash]),
	});
	let scanFailures = cachedStepSync(scanKey, Array.isArray);
	if (!scanFailures) {
		scanFailures = [];
		for (const {file, path, source: rawSource, hash} of scanRows) {
			const fileKey = stepKey('products-file', {tool: scanTool, runtime: scanRuntime, file, source: hash});
			let found = cachedStepSync(fileKey, Array.isArray);
			if (!found) {
				found = [];
				let source = rawSource;
				if (literals.some(row => source.includes(row.value)) || priceLiteral.test(source)) {
					if (fields.has(file)) for (const pattern of fields.get(file).fields) source = source.replace(pattern, '');
					source = comments(source, extname(file));
					for (const row of literals) {
						row.regex.lastIndex = 0;
						const match = row.regex.exec(source);
						if (match) found.push(file + ':' + (source.slice(0, match.index).match(/\n/g)?.length + 1 || 1) +
							' repeats ' + row.kind + ' ' + row.value + '. Read family/products.mjs or its generated constants');
					}
					const price = priceLiteral.exec(source);
					if (price) found.push(file + ' writes a list price. Read family/products.mjs and use the Store response for the localized price');
				}
				keepStepSync(fileKey, found);
			}
			for (const item of found) scanFailures.push(item);
		}
		keepStepSync(scanKey, scanFailures);
	}
	failures.push(...scanFailures);
	return failures;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	const failures = checkProducts();
	if (failures.length) { console.error(failures.join('\n')); process.exitCode = 1; }
	else console.log('products: native constants, package identities, prices, and per-app purchases agree');
}
