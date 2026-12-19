// SPDX-License-Identifier: AGPL-3.0-only
import {createHash} from 'node:crypto';
import {mkdir, readFile, rename, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
import {admitFontCatalog, admitFontFamily, FONT_CATALOG_LIMITS, FONT_CATALOG_ADDITIONS, FONT_CATALOG_OWNER} from '../fonts/catalog.mjs';
import {admitFontPreviewManifest, admitFontPreviewShard} from '../fonts/previews.mjs';
import {importFont} from '../draw/font.mjs';

export const METADATA_URL = 'https://fonts.google.com/metadata/fonts';
const categories = new Map([['Serif', 'serif'], ['Sans Serif', 'sans-serif'], ['Display', 'display'], ['Handwriting', 'handwriting'], ['Monospace', 'monospace']]);
const sha384 = bytes => createHash('sha384').update(bytes).digest('hex');
const sri = hex => 'sha384-' + Buffer.from(hex, 'hex').toString('base64');
const jsonBytes = value => JSON.stringify(value, null, 2) + '\n';
function fail(message) { throw Object.assign(new Error(message), {code: 'font_catalog_build'}); }
function digest(value, length = 96) { if (typeof value !== 'string' || !new RegExp('^[a-f0-9]{' + length + '}$').test(value)) fail('A source pin is missing or invalid.'); return value; }
function revision(value) { return digest(value, 40); }
function json(bytes, label) {
	try { return JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(bytes)); }
	catch (_) { fail('Unreadable ' + label + '.'); }
}
function text(bytes, label) {
	try { return new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(bytes); }
	catch (_) { fail(label + ' is not UTF-8.'); }
}
function relative(value) {
	if (typeof value !== 'string' || !value || value.includes('\\') || value.includes('\0') || value.startsWith('/') || value.split('/').some(part => !part || part === '.' || part === '..') || /^[a-z]+:/i.test(value)) fail('Unsafe work-file path.');
	return value;
}
function sourceUrl(commit, sourcePath) { return 'https://raw.githubusercontent.com/google/fonts/' + commit + '/' + relative(sourcePath).split('/').map(value => encodeURIComponent(value).replace(/[!'()*]/g, part => '%' + part.charCodeAt(0).toString(16).toUpperCase())).join('/'); }
function assetBase(value) {
	if (value === undefined) return null;
	let url; try { url = new URL(value); } catch (_) { fail('Asset base must be HTTPS.'); }
	if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || value.includes('\\')) fail('Asset base must be credential-free HTTPS.');
	if (!url.pathname.endsWith('/')) url.pathname += '/';
	return url;
}
async function atomic(file, bytes) {
	await mkdir(path.dirname(file), {recursive: true});
	const pending = file + '.' + process.pid + '.tmp';
	await writeFile(pending, bytes); await rename(pending, file);
}
export function inspectWoff2(input) {
	const bytes = Buffer.from(input);
	if (bytes.length < 48 || bytes.length > FONT_CATALOG_LIMITS.fileBytes || bytes.toString('ascii', 0, 4) !== 'wOF2' || bytes.readUInt32BE(8) !== bytes.length || bytes.readUInt16BE(14) !== 0 || !bytes.readUInt16BE(12) || bytes.readUInt16BE(12) > 256 || bytes.readUInt32BE(16) > FONT_CATALOG_LIMITS.fileBytes || bytes.readUInt32BE(16) < 12 || !bytes.readUInt32BE(20) || bytes.readUInt32BE(20) > bytes.length - 48) fail('A variant is not a bounded WOFF2 file.');
	if (![0x00010000, 0x4f54544f].includes(bytes.readUInt32BE(4))) fail('A family variant must contain one TrueType or OpenType face.');
	return {bytes: bytes.length, sfntBytes: bytes.readUInt32BE(16)};
}
function licenseId(bytes) {
	if (!bytes.length || bytes.length > FONT_CATALOG_LIMITS.licenseBytes) fail('Invalid font license size.');
	const value = text(bytes, 'Font license');
	const oflVersions = new Set([...value.matchAll(/SIL OPEN FONT LICENSE,?\s+Version\s+(1\.[01])\b/gi)].map(match => match[1]));
	if (oflVersions.size === 1 && /DEFINITIONS/i.test(value) && /PERMISSION\s+(?:&|AND)\s+CONDITIONS/i.test(value) && /TERMINATION/i.test(value) && /DISCLAIMER/i.test(value)) return 'OFL-' + [...oflVersions][0];
	if (/Apache License\s+Version 2\.0/i.test(value) && /END OF TERMS AND CONDITIONS/i.test(value)) return 'Apache-2.0';
	if (/UBUNTU FONT LICEN[CS]E Version 1\.0/i.test(value) && /TERMINATION/i.test(value) && /DISCLAIMER/i.test(value)) return 'Ubuntu-font-1.0';
	fail('A family has no recognized complete font license.');
}
function metadataName(bytes) {
	const names = [...text(bytes, 'METADATA.pb').matchAll(/^name:\s*("(?:[^"\\]|\\.)*")\s*$/gm)];
	if (names.length !== 1) fail('METADATA.pb needs one exact top-level family name.');
	try { return JSON.parse(names[0][1]); } catch (_) { fail('Unreadable METADATA.pb family name.'); }
}
export function publicFamilies(bytes) {
	if (!bytes.length || bytes.length > 24 * 1024 * 1024) fail('Invalid public metadata size.');
	const data = json(bytes, 'public Google Fonts metadata'), names = new Set();
	if (!Array.isArray(data.familyMetadataList) || !data.familyMetadataList.length || data.familyMetadataList.length > FONT_CATALOG_LIMITS.families) fail('Public metadata has no family list.');
	for (const family of data.familyMetadataList) {
		if (typeof family.family !== 'string' || !family.family || names.has(family.family) || !Number.isSafeInteger(family.popularity) || family.popularity < 0 || family.popularity > FONT_CATALOG_LIMITS.families) fail('Public metadata has a missing family, duplicate name, or invalid popularity.');
		names.add(family.family);
	}
	return data.familyMetadataList.sort((a, b) => a.popularity - b.popularity || (a.family < b.family ? -1 : a.family > b.family ? 1 : 0));
}
function variantName(font) {
	if (!Number.isSafeInteger(font.weight) || font.weight < 1 || font.weight > 1000) fail('A source face has an unsupported default weight.');
	const italic = font.style !== 'normal';
	return font.weight === 400 ? italic ? 'italic' : 'regular' : String(font.weight) + (italic ? 'italic' : '');
}
function same(actual, expected, label) { if (actual !== expected) fail(label + ' does not match its source receipt.'); }

export async function generateCatalog({work, output, limit = 1000, additions = false, assetBase: base, generatedAt = new Date().toISOString(), onProgress = () => {}}) {
	if (!work || !output || path.resolve(work) === path.resolve(output)) fail('Choose separate work and output directories.');
	if (typeof additions !== 'boolean') fail('Curated additions must use the pinned list.');
	const added = additions ? FONT_CATALOG_ADDITIONS.families : [];
	if (!Number.isSafeInteger(limit) || limit < 1 || limit + added.length > FONT_CATALOG_LIMITS.families) fail('Invalid eligible-family limit.');
	const [receiptBytes, metadataBytes, treeBytes] = await Promise.all(['receipts.json', 'metadata.json', 'tree.json'].map(name => readFile(path.join(work, name))));
	const receipt = json(receiptBytes, 'source receipts'), tree = json(treeBytes, 'source tree');
	if (receipt.schema !== 1 || !receipt.metadata || receipt.metadata.url !== METADATA_URL || !Array.isArray(receipt.families) || !Array.isArray(receipt.exclusions) || !receipt.encoder) fail('Incomplete public-source receipts.');
	const commit = revision(receipt.revision), origin = assetBase(base);
	same(sha384(metadataBytes), digest(receipt.metadata.sha384), 'Public metadata');
	if (additions && (commit !== FONT_CATALOG_ADDITIONS.revision || sri(sha384(metadataBytes)) !== FONT_CATALOG_ADDITIONS.metadataSri)) fail('Curated additions require their pinned source revision and public metadata.');
	if (!Number.isFinite(Date.parse(receipt.metadata.capturedAt))) fail('The public metadata capture date is missing.');
	revision(receipt.encoder.sourceRevision); digest(receipt.encoder.sha384);
	if (typeof receipt.encoder.brotliVersion !== 'string' || !receipt.encoder.brotliVersion) fail('The converter Brotli version is missing.');
	if (tree.truncated !== false || tree.sha !== commit || !Array.isArray(tree.tree)) fail('The pinned google/fonts tree is incomplete or belongs to another revision.');
	const treeFiles = new Map();
	for (const entry of tree.tree) {
		if (entry.type !== 'blob') continue;
		if (treeFiles.has(entry.path)) fail('The source tree contains duplicate paths.');
		treeFiles.set(relative(entry.path), {...entry, sha: digest(entry.sha, 40)});
	}
	const ranked = publicFamilies(metadataBytes), receipts = new Map(), rejected = new Map();
	for (const family of receipt.families) {
		if (typeof family.family !== 'string' || receipts.has(family.family)) fail('Duplicate or unnamed family receipt.');
		receipts.set(family.family, family);
	}
	for (const item of receipt.exclusions) {
		if (typeof item.family !== 'string' || rejected.has(item.family) || receipts.has(item.family)) fail('Duplicate or conflicting source exclusion.');
		rejected.set(item.family, item);
	}
	const readSource = async (sourcePath, expected = null) => {
		const entry = treeFiles.get(sourcePath);
		if (!entry) fail('A source file is absent from the pinned tree: ' + sourcePath + '.');
		const bytes = await readFile(path.join(work, 'sources', entry.sha));
		const git = createHash('sha1').update('blob ' + bytes.length + '\0').update(bytes).digest('hex');
		same(git, entry.sha, 'Source Git blob');
		if (entry.size !== undefined) same(bytes.length, entry.size, 'Source tree byte count');
		if (expected) {
			same(bytes.length, expected.bytes, 'Source byte count'); same(sha384(bytes), digest(expected.sha384), 'Source SHA-384');
			same(expected.url, sourceUrl(commit, sourcePath), 'Pinned source URL');
		}
		return bytes;
	};
	const store = async (id, name, bytes, upstream) => {
		const relativePath = 'families/' + id + '/' + name;
		await atomic(path.join(output, relativePath), bytes);
		return {name, url: origin ? new URL(relativePath, origin).href : relativePath, sourceUrl: upstream, bytes: bytes.length, sri: sri(sha384(bytes))};
	};
	const families = [], exclusions = [], selected = [];
	for (let at = 0; at < ranked.length && selected.length < limit; at++) {
		const item = ranked[at], upstream = receipts.get(item.family), excluded = rejected.get(item.family), sourcePosition = at + 1;
		const evidence = upstream || excluded;
		if (!evidence) fail('No source receipt or explicit exclusion for ' + item.family + '.');
		same(evidence.sourceRank, item.popularity, 'Raw public popularity');
		same(evidence.popularityOrdinal, sourcePosition, 'Public source position');
		if (excluded) {
			if (typeof excluded.reason !== 'string' || !excluded.reason.trim()) fail('A source exclusion has no reason.');
			exclusions.push({name: item.family, sourceRank: item.popularity, sourcePosition, reason: excluded.reason});
			continue;
		}
		selected.push({item, upstream, sourcePosition});
	}
	if (selected.length !== limit) fail('Only ' + selected.length + ' eligible families are available; requested ' + limit + '.');
	const rankedEnd = selected.at(-1).sourcePosition;
	for (const pin of added) {
		const item = ranked[pin.sourcePosition - 1], upstream = receipts.get(pin.name);
		if (!item || item.family !== pin.name || item.popularity !== pin.sourceRank || !upstream || rejected.has(pin.name) || selected.some(row => row.item.family === pin.name) || pin.sourcePosition <= rankedEnd) fail('Curated addition is missing, guessed or overlaps the ranked source: ' + pin.name + '.');
		same(upstream.sourceRank, pin.sourceRank, 'Curated addition raw public popularity');
		same(upstream.popularityOrdinal, pin.sourcePosition, 'Curated addition public source position');
		selected.push({item, upstream, sourcePosition: pin.sourcePosition});
	}
	for (const {item, upstream, sourcePosition} of selected) {
		const id = 'gf-' + createHash('sha256').update(item.family).digest('hex').slice(0, 24), {sourceDirectory} = upstream;
		if (typeof sourceDirectory !== 'string' || !/^(?:ofl|apache|ufl)\/[a-z0-9][a-z0-9_-]*$/.test(sourceDirectory)) fail('Invalid source family identity.');
		const metadataPath = sourceDirectory + '/METADATA.pb', familyMetadata = await readSource(metadataPath);
		same(metadataName(familyMetadata), item.family, 'Exact METADATA.pb family name');
		const sourcePaths = [...treeFiles.keys()].filter(value => value.startsWith(sourceDirectory + '/') && value.slice(sourceDirectory.length + 1).indexOf('/') === -1 && /\.(?:ttf|otf)$/i.test(value)).sort();
		if (!Array.isArray(upstream.files) || !upstream.files.length || upstream.files.length > FONT_CATALOG_LIMITS.files || sourcePaths.length !== upstream.files.length || new Set(upstream.files.map(file => file.sourcePath)).size !== sourcePaths.length || sourcePaths.some(value => !upstream.files.some(file => file.sourcePath === value))) fail('Complete root TTF/OTF coverage is missing for ' + item.family + '.');
		const licensePaths = [...treeFiles.keys()].filter(value => value.startsWith(sourceDirectory + '/') && /^(?:OFL|LICENSE|LICENCE|UFL|APACHE)\.TXT$/i.test(value.slice(sourceDirectory.length + 1)));
		if (!licensePaths.length || !licensePaths.includes(upstream.license?.sourcePath) || new Set(licensePaths.map(value => treeFiles.get(value).sha)).size !== 1) fail('A unique pinned family license is missing for ' + item.family + '.');
		const licenseBytes = await readSource(upstream.license.sourcePath, {bytes: upstream.license.bytes, sha384: upstream.license.sha384, url: upstream.license.sourceUrl});
		let licenseKind;
		try { licenseKind = licenseId(licenseBytes); } catch (error) { fail(item.family + ': ' + error.message); }
		const licenseName = (licenseKind.startsWith('OFL-') ? 'OFL' : licenseKind === 'Ubuntu-font-1.0' ? 'UFL' : 'LICENSE') + '-' + sha384(licenseBytes) + '.txt';
		const license = {id: licenseKind, ...await store(id, licenseName, licenseBytes, sourceUrl(commit, upstream.license.sourcePath))};
		const grouped = new Map(), usedVariants = new Set(), axes = new Map(), sourceFiles = [];
		let decodedBytes = 0;
		for (const entry of [...upstream.files].sort((a, b) => a.sourcePath < b.sourcePath ? -1 : a.sourcePath > b.sourcePath ? 1 : 0)) {
			const source = await readSource(entry.sourcePath, {bytes: entry.sourceBytes, sha384: entry.sourceSha384, url: entry.sourceUrl});
			let font;
			try { font = importFont(source); } catch (error) { fail('Source face rejected for ' + item.family + ' (' + entry.sourcePath + '): ' + error.message); }
			const bytes = await readFile(path.join(work, relative(entry.path)));
			same(bytes.length, entry.bytes, 'WOFF2 byte count'); same(sha384(bytes), digest(entry.sha384), 'WOFF2 SHA-384');
			decodedBytes += inspectWoff2(bytes).sfntBytes;
			if (decodedBytes > FONT_CATALOG_LIMITS.familyBytes) fail('Decoded family exceeds the existing 128 MiB intake: ' + item.family + '.');
			let variant = variantName(font);
			if (usedVariants.has(variant)) variant += '-' + sha384(Buffer.from(entry.sourcePath)).slice(0, 8);
			if (usedVariants.has(variant)) fail('Ambiguous source face identity.');
			usedVariants.add(variant);
			for (const axis of font.axes) {
				const prior = axes.get(axis.tag);
				axes.set(axis.tag, {tag: axis.tag, start: Math.min(prior?.start ?? axis.min, axis.min), end: Math.max(prior?.end ?? axis.max, axis.max)});
			}
			const pin = sha384(bytes), name = 'font-' + pin + '.woff2';
			if (!grouped.has(pin)) grouped.set(pin, {...await store(id, name, bytes, sourceUrl(commit, entry.sourcePath)), variants: []});
			grouped.get(pin).variants.push(variant);
			sourceFiles.push({name, variant, sourcePath: entry.sourcePath, sourceUrl: sourceUrl(commit, entry.sourcePath), sourceBytes: source.length, sourceSri: sri(sha384(source)), bytes: bytes.length, sri: sri(pin), axes: font.axes, cmapCodepoints: entry.cmapCodepoints, glyphs: entry.glyphs});
		}
		const files = [...grouped.values()], family = {id, name: item.family, category: categories.get(item.category), variants: [...usedVariants], axes: [...axes.values()].sort((a, b) => a.tag < b.tag ? -1 : a.tag > b.tag ? 1 : 0),
			subsets: (item.subsets || []).filter(value => value !== 'menu'), popularity: families.length + 1, sourceRank: item.popularity, sourcePosition,
			version: sha384(Buffer.from(JSON.stringify({files: files.map(file => file.sri), license: license.sri}))), lastModified: item.lastModified, files, license};
		try { families.push(admitFontFamily(family)); } catch (error) { fail(item.family + ': ' + error.message); }
		await atomic(path.join(output, 'families', id, 'provenance.json'), jsonBytes({schema: 1, name: item.family, sourceRank: item.popularity, sourcePosition, revision: commit,
			metadata: {url: sourceUrl(commit, metadataPath), sri: sri(sha384(familyMetadata))}, files: sourceFiles, license: {sourcePath: upstream.license.sourcePath, sourceUrl: license.sourceUrl, bytes: license.bytes, sri: license.sri}}));
		onProgress({completed: families.length, requested: selected.length, sourcePosition, family: item.family});
	}
	const catalog = admitFontCatalog({schema: 1, generatedAt, source: {provider: 'google-fonts', metadata: {url: METADATA_URL, sri: sri(sha384(metadataBytes)), capturedAt: receipt.metadata.capturedAt},
		repository: 'https://github.com/google/fonts', revision: commit, ordering: 'popularity-then-family', converter: {repository: 'https://github.com/google/woff2', revision: receipt.encoder.sourceRevision, sri: sri(receipt.encoder.sha384), brotliVersion: receipt.encoder.brotliVersion}}, exclusions, families, ...(additions ? {additions: added} : {})});
	const budget = measureCatalog(catalog);
	await atomic(path.join(output, 'source-metadata.json'), metadataBytes);
	await atomic(path.join(output, 'budget.json'), jsonBytes(budget));
	await atomic(path.join(output, 'catalog.json'), jsonBytes(catalog));
	return {catalog, budget};
}
export async function appendOwnerFamilies({output, encode, root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), assetBase: base, generatedAt = new Date().toISOString()}) {
	if (typeof encode !== 'function') fail('The owner families need the catalog\'s pinned encoder.');
	const raw = json(await readFile(path.join(output, 'catalog.json')), 'catalog'), catalog = admitFontCatalog(raw), origin = assetBase(base);
	if (catalog.owner) fail('This catalog already holds the owner families; start from the Google catalog.');
	const families = [...raw.families];
	for (const pin of FONT_CATALOG_OWNER.families) {
		const read = async (name, bytes, pinned, label) => {
			const data = await readFile(path.join(root, relative(pin.directory), relative(name)));
			if (data.length !== bytes || sri(sha384(data)) !== pinned) fail(pin.name + ': the ' + label + ' differs from its pin.');
			return data;
		};
		const source = await read(pin.source, pin.sourceBytes, pin.sourceSri, 'source face');
		const licenseBytes = await read(pin.license, pin.licenseBytes, pin.licenseSri, 'license');
		let font, licenseKind;
		try { font = importFont(source); } catch (error) { fail('Source face rejected for ' + pin.name + ': ' + error.message); }
		try { licenseKind = licenseId(licenseBytes); } catch (error) { fail(pin.name + ': ' + error.message); }
		if (!['OFL-1.1', 'Apache-2.0'].includes(licenseKind)) fail(pin.name + ': an owner font is OFL 1.1 or Apache 2.0.');
		const woff2 = Buffer.from(await encode(source, pin));
		inspectWoff2(woff2);
		const variant = variantName(font), store = async (name, bytes, upstream) => {
			const relativePath = 'families/' + pin.id + '/' + name;
			await atomic(path.join(output, relativePath), bytes);
			return {name, url: origin ? new URL(relativePath, origin).href : relativePath, sourceUrl: upstream, bytes: bytes.length, sri: sri(sha384(bytes))};
		};
		const file = {...await store('font-' + sha384(woff2) + '.woff2', woff2, pin.sourceUrl), variants: [variant]};
		const license = {id: licenseKind, ...await store((licenseKind === 'OFL-1.1' ? 'OFL' : 'LICENSE') + '-' + sha384(licenseBytes) + '.txt', licenseBytes, pin.licenseUrl)};
		const place = families.length + 1;
		const family = {id: pin.id, name: pin.name, category: pin.category, variants: [variant],
			axes: font.axes.map(axis => ({tag: axis.tag, start: axis.min, end: axis.max})).sort((a, b) => a.tag < b.tag ? -1 : a.tag > b.tag ? 1 : 0),
			subsets: [...pin.subsets], popularity: place, sourceRank: 0, sourcePosition: place,
			version: sha384(Buffer.from(JSON.stringify({files: [file.sri], license: license.sri}))), lastModified: pin.lastModified, files: [file], license};
		try { families.push(admitFontFamily(family)); } catch (error) { fail(pin.name + ': ' + error.message); }
		await atomic(path.join(output, 'families', pin.id, 'provenance.json'), jsonBytes({schema: 1, name: pin.name, owner: true,
			source: {path: pin.directory + '/' + pin.source, url: pin.sourceUrl, bytes: source.length, sri: pin.sourceSri, axes: font.axes},
			license: {path: pin.directory + '/' + pin.license, url: pin.licenseUrl, bytes: licenseBytes.length, sri: pin.licenseSri},
			files: [{name: file.name, variant, bytes: file.bytes, sri: file.sri}], converter: encode.identity || catalog.source.converter}));
	}
	const {previews: _stale, ...rest} = raw;
	const next = admitFontCatalog({...rest, generatedAt, families, owner: FONT_CATALOG_OWNER.families.map(pin => ({id: pin.id, name: pin.name}))});
	const budget = measureCatalog(next);
	await atomic(path.join(output, 'budget.json'), jsonBytes(budget));
	await atomic(path.join(output, 'catalog.json'), jsonBytes(next));
	return {catalog: next, budget};
}
export function pinnedEncoder(encoderPath, converter, pinnedFiles = new Set()) {
	let admitted = null;
	const encode = async source => {
		admitted ||= admit();
		await admitted;
		return run(source);
	};
	async function admit() {
		const binary = await readFile(encoderPath), receipt = json(await readFile(encoderPath + '.json'), 'encoder receipt');
		if (sha384(binary) !== digest(receipt.sha384) || receipt.sourceRevision !== converter.revision || receipt.brotliVersion !== converter.brotliVersion)
			fail('The encoder is not the catalog\'s pinned converter.');
		encode.identity = {repository: converter.repository, revision: converter.revision, sri: sri(receipt.sha384), brotliVersion: receipt.brotliVersion};
		if (sri(receipt.sha384) === converter.sri) return;
		const proof = receipt.reproduces;
		if (!proof || typeof proof.source !== 'string' || typeof proof.sha384 !== 'string') fail('The encoder is another build of the pinned converter; its receipt needs `reproduces`.');
		const face = await readFile(proof.source);
		if (sha384(face) !== digest(proof.sha384)) fail('The encoder\'s reference face differs from its receipt.');
		const output = sri(sha384(await run(face)));
		if (!pinnedFiles.has(output)) fail('The encoder does not reproduce a file the catalog pins.');
		encode.identity.reproduces = {sourceSri: sri(proof.sha384), outputSri: output};
	}
	return encode;
	async function run(source) {
		const {mkdtemp, rm} = await import('node:fs/promises'), {tmpdir} = await import('node:os');
		const scratch = await mkdtemp(path.join(tmpdir(), 'rapier-owner-font-'));
		try {
			await writeFile(path.join(scratch, 'face.ttf'), source);
			await new Promise((resolve, reject) => {
				const child = spawn(encoderPath, [path.join(scratch, 'face.ttf')], {stdio: ['ignore', 'ignore', 'inherit']});
				child.once('error', reject); child.once('close', code => code === 0 ? resolve() : reject(new Error('The WOFF2 encoder failed with exit ' + code + '.')));
			});
			return await readFile(path.join(scratch, 'face.woff2'));
		} finally { await rm(scratch, {recursive: true, force: true}); }
	}
}
function measureFamilies(catalog, families, requested) {
	const fonts = families.flatMap(family => family.files), licenses = families.map(family => family.license), unique = new Map(), uniqueFonts = new Map();
	for (const file of [...fonts, ...licenses]) {
		const prior = unique.get(file.sri); if (prior && prior.bytes !== file.bytes) fail('A content pin has conflicting sizes.');
		unique.set(file.sri, file);
	}
	for (const file of fonts) uniqueFonts.set(file.sri, file);
	const sourcePosition = families.reduce((maximum, family) => Math.max(maximum, family.sourcePosition), 0);
	let largestFile = null, largestFamily = null;
	for (const family of families) {
		const bytes = family.files.reduce((sum, file) => sum + file.bytes, 0);
		if (!largestFamily || bytes > largestFamily.bytes) largestFamily = {id: family.id, name: family.name, files: family.files.length, bytes};
		for (const file of family.files) if (!largestFile || file.bytes > largestFile.bytes) largestFile = {family: family.name, name: file.name, bytes: file.bytes};
	}
	return {requestedFamilies: requested, families: families.length, complete: families.length === requested, sourcePositions: sourcePosition,
		excludedFamilies: catalog.exclusions.filter(item => item.sourcePosition <= sourcePosition).length,
		variantFiles: fonts.length, variantReferences: fonts.reduce((sum, file) => sum + file.variants.length, 0), uniqueFontFiles: uniqueFonts.size,
		fontBytes: fonts.reduce((sum, file) => sum + file.bytes, 0), uniqueFontBytes: [...uniqueFonts.values()].reduce((sum, file) => sum + file.bytes, 0),
		licenseFiles: licenses.length, uniqueAssetFiles: unique.size, licenseBytes: licenses.reduce((sum, file) => sum + file.bytes, 0),
		uniqueAssetBytes: [...unique.values()].reduce((sum, file) => sum + file.bytes, 0),
		largestFileBytes: largestFile?.bytes || 0, largestFamilyBytes: largestFamily?.bytes || 0, largestFile, largestFamily};
}
export function measureCatalog(input) {
	const catalog = admitFontCatalog(input), additions = catalog.additions || [], owner = catalog.owner || [];
	return {schema: 1, measuredAt: catalog.generatedAt, source: catalog.source,
		transfer: 'Every root TTF/OTF in the pinned family source, converted whole to WOFF2; exact family licenses.',
		selection: 'Eligible families in public metadata popularity order; ties by family name. Source exclusions are explicit; pinned curated additions follow the ranked slice.', exclusions: catalog.exclusions,
		rankedFamilies: catalog.families.length - additions.length - owner.length, additions, ...(owner.length ? {owner} : {}),
		undeclaredCoverageFamilies: catalog.families.filter(family => !family.subsets.length).map(family => family.name),
		groups: [100, 300, 1000].map(requested => measureFamilies(catalog, catalog.families.slice(0, requested), requested)),
		total: measureFamilies(catalog, catalog.families, catalog.families.length)};
}
export async function measurePreviews(catalog, output, {bound = true, python = 'python3'} = {}) {
	const bytes = await readFile(path.join(output, 'previews', 'manifest.json'));
	if (!bytes.length || bytes.length > 1024 * 1024) fail('Invalid preview manifest size.');
	const descriptor = {url: 'previews/manifest.json', bytes: bytes.length, sri: sri(sha384(bytes))};
	if (bound && (!catalog.previews || catalog.previews.bytes !== descriptor.bytes || catalog.previews.sri !== descriptor.sri)) fail('Preview manifest does not match its catalog pin.');
	const manifest = admitFontPreviewManifest(json(bytes, 'preview manifest'), catalog);
	const shards = [];
	const counts = {names: 0, primarySamples: 0, unavailable: 0, secondarySamples: 0, italicFallbacks: 0};
	for (const entry of manifest.shards) {
		const data = await readFile(path.join(output, 'previews', entry.name));
		if (data.length !== entry.bytes || sri(sha384(data)) !== entry.sri) fail('Preview shard does not match its manifest pin: ' + entry.name + '.');
		const raw = json(data, 'preview shard'), shard = admitFontPreviewShard(raw, entry, catalog);
		shards.push(entry);
		for (const row of shard.families) {
			if (!row.preview) counts.unavailable++;
			else if (row.preview.kind === 'name') counts.names++;
			else counts.primarySamples++;
			if (row.sample) counts.secondarySamples++;
			if (row.italicFallback) counts.italicFallbacks++;
		}
	}
	const budget = json(await runPython({'--python': python}, [fileURLToPath(new URL('./font_catalog_preview_budget.py', import.meta.url)), '--out', path.join(output, 'previews')], 'Preview measurement', true), 'preview measurement');
	if (budget.schema !== 1 || budget.manifestBytes !== bytes.length || JSON.stringify(budget.source) !== JSON.stringify(manifest.source) || JSON.stringify(budget.counts) !== JSON.stringify(counts)) fail('Preview measurement identity mismatch.');
	for (const [at, requested] of [100, 300, 1000].entries()) {
		if (budget.groups[at].jsonBytes !== shards.filter(shard => shard.first <= requested).reduce((sum, shard) => sum + shard.bytes, 0)) fail('Preview measurement byte mismatch.');
	}
	return {descriptor, manifest, budget};
}
export async function attachPreviews({output, assetBase: base, python = 'python3'}) {
	const original = admitFontCatalog(json(await readFile(path.join(output, 'catalog.json')), 'catalog'));
	const {descriptor, budget: previews} = await measurePreviews(original, output, {bound: false, python}), origin = assetBase(base);
	const url = origin ? new URL(descriptor.url, origin).href : original.previews?.url || descriptor.url;
	const catalog = admitFontCatalog({...original, previews: {...descriptor, url}}), budget = {...measureCatalog(catalog), previews};
	await atomic(path.join(output, 'previews', 'budget.json'), jsonBytes(previews));
	await atomic(path.join(output, 'budget.json'), jsonBytes(budget));
	await atomic(path.join(output, 'catalog.json'), jsonBytes(catalog));
	return {catalog, budget};
}
export function joinCuration(catalogRaw, curationRaw) {
	const catalog = admitFontCatalog(catalogRaw);
	if (!curationRaw || curationRaw.schema !== 1 || curationRaw.revision !== catalog.source.revision || !Array.isArray(curationRaw.groups) || !Array.isArray(curationRaw.families)) fail('The curation does not match this catalog\'s source revision.');
	const entries = new Map(curationRaw.families.map(entry => [entry?.id, entry]));
	if (entries.size !== curationRaw.families.length) fail('A family is curated twice.');
	const families = catalog.families.map(({curation: _previous, ...family}) => {
		const entry = entries.get(family.id);
		if (!entry) return family;
		entries.delete(family.id);
		if (entry.name !== family.name) fail('Curated family ' + family.id + ' is ' + family.name + ' in the catalog, not ' + entry.name + '.');
		return {...family, curation: {group: entry.group, description: entry.description, tags: entry.tags, ...(entry.pair === undefined ? {} : {pair: entry.pair})}};
	});
	if (entries.size) fail('Curated families missing from the catalog: ' + [...entries.values()].map(entry => entry?.name).join(', ') + '.');
	return admitFontCatalog({...catalog, groups: curationRaw.groups, families});
}
export async function attachCuration({output, curation}) {
	const catalog = joinCuration(json(await readFile(path.join(output, 'catalog.json')), 'catalog'), json(await readFile(curation), 'curation'));
	await atomic(path.join(output, 'catalog.json'), jsonBytes(catalog));
	return catalog;
}
export async function measureCatalogFile(file, {python = 'python3'} = {}) {
	const catalog = admitFontCatalog(json(await readFile(file), 'catalog')), budget = measureCatalog(catalog);
	if (catalog.previews) budget.previews = (await measurePreviews(catalog, path.dirname(file), {python})).budget;
	return budget;
}
const help = [
	'Build a Google Fonts catalog from public metadata and complete pinned source fonts. Never uploads.', '',
	'  node tools/font-catalog.mjs --work /tmp/font-source --out /tmp/font-catalog \\',
	'    --revision GOOGLE_FONTS_COMMIT --encoder /path/to/woff2_compress',
	'  node tools/font-catalog.mjs --previews --work /tmp/font-source --out /tmp/font-catalog',
	'  node tools/font-catalog.mjs --measure /tmp/font-catalog/catalog.json', '',
	'Options:',
	'  --limit N             Eligible families, default 1000; missing source/license is reported and replenished',
	'  --additions           Append the eight pinned complete families after the ranked slice',
	'  --metadata FILE       Reuse exact credential-free fonts.google.com/metadata/fonts JSON',
	'  --asset-base HTTPS    Rewrite emitted asset URLs to this future host; does not upload',
	'  --python PATH         Python interpreter, default python3',
	'  --previews            Separate preview step: use existing catalog/source cache; never reconvert fonts',
	'  --curation FILE       With --out only: join repo/fonts/curation.json into catalog.json by family id and name',
	'  --owner               With --out and --encoder: append the owner\'s pinned fonts (fonts/catalog.mjs FONT_CATALOG_OWNER)',
	'                        to that finished catalog; then run --previews again', '',
	'The encoder requires an adjacent .json build receipt binding its binary SHA-384, source commit and Brotli version.',
	'The source work directory is resumable. Output: catalog.json, budget.json, source-metadata.json, families/.',
	'Preview replay requires fontTools 4.61.1 and uharfbuzz 0.57.0 / HarfBuzz 15.0.0; see PREVIEWS.md.',
	'It emits previews/manifest.json and 100-family shards, verifies their pins, then attaches catalog.previews.',
	'Keep work and output directories separate from source code. Public staging and publication belong to the lead.', ''
].join('\n');
async function produce(options) {
	const args = [fileURLToPath(new URL('./font-catalog-source.py', import.meta.url)), '--work', options['--work'], '--revision', options['--revision'], '--encoder', options['--encoder'], '--limit', options['--limit'] || '1000'];
	if (options['--metadata']) args.push('--metadata', options['--metadata']);
	if (options['--additions']) args.push('--addition-pin', JSON.stringify(FONT_CATALOG_ADDITIONS));
	await runPython(options, args, 'Font source producer');
}
async function runPython(options, args, label, capture = false) {
	return await new Promise((resolve, reject) => {
		const chunks = []; let size = 0;
		const child = spawn(options['--python'] || 'python3', args, {stdio: capture ? ['ignore', 'pipe', 'inherit'] : 'inherit'});
		if (capture) child.stdout.on('data', chunk => { size += chunk.length; if (size > 2 * 1024 * 1024) { child.kill(); reject(new Error(label + ' exceeded its output bound.')); } else chunks.push(chunk); });
		child.once('error', reject); child.once('close', code => code === 0 ? resolve(Buffer.concat(chunks)) : reject(new Error(label + ' failed with exit ' + code + '.')));
	});
}
async function main() {
	const args = process.argv.slice(2), options = {};
	for (let at = 0; at < args.length; at++) {
		const key = args[at];
		if (key === '--help') { process.stdout.write(help); return; }
		if (['--previews', '--additions', '--owner'].includes(key) && options[key] === undefined) { options[key] = true; continue; }
		if (!['--work', '--out', '--revision', '--encoder', '--limit', '--metadata', '--asset-base', '--python', '--measure', '--curation', '--published'].includes(key) || !args[at + 1] || args[at + 1].startsWith('--') || options[key] !== undefined) fail('Unknown, repeated or incomplete option. Use --help.');
		options[key] = args[++at];
	}
	if (options['--measure']) {
		if (Object.keys(options).some(key => !['--measure', '--python'].includes(key))) fail('--measure takes a catalog path and optional --python.');
		process.stdout.write(jsonBytes(await measureCatalogFile(options['--measure'], {python: options['--python']}))); return;
	}
	if (options['--owner']) {
		if (!options['--out'] || !options['--encoder'] || Object.keys(options).some(key => !['--owner', '--out', '--encoder', '--asset-base'].includes(key))) fail('--owner takes --out (a finished catalog), --encoder and optional --asset-base.');
		const current = admitFontCatalog(json(await readFile(path.join(options['--out'], 'catalog.json')), 'catalog'));
		const {catalog} = await appendOwnerFamilies({output: options['--out'], encode: pinnedEncoder(path.resolve(options['--encoder']), current.source.converter, new Set(current.families.flatMap(family => family.files.map(file => file.sri)))), assetBase: options['--asset-base']});
		process.stdout.write(jsonBytes({families: catalog.families.length, owner: catalog.owner})); return;
	}
	if (options['--curation']) {
		if (!options['--out'] || Object.keys(options).some(key => !['--curation', '--out'].includes(key))) fail('--curation takes the curation file and --out, the catalog directory.');
		const catalog = await attachCuration({output: options['--out'], curation: options['--curation']});
		process.stdout.write(jsonBytes({families: catalog.families.length, curated: catalog.families.filter(family => family.curation).length, groups: catalog.groups.length})); return;
	}
	if (options['--previews'] && options['--published']) {
		if (!options['--out'] || options['--work'] || Object.keys(options).some(key => !['--previews', '--published', '--out', '--python', '--asset-base'].includes(key))) fail('--previews --published takes --out and optional --python and --asset-base.');
		const output = options['--out'], published = admitFontCatalog(json(await readFile(path.join(options['--published'], 'catalog.json')), 'published catalog'));
		const manifest = await readFile(path.join(options['--published'], 'previews', 'manifest.json'));
		if (!published.previews || manifest.length !== published.previews.bytes || sri(sha384(manifest)) !== published.previews.sri) fail('The published preview manifest differs from its catalog pin.');
		admitFontCatalog(json(await readFile(path.join(output, 'catalog.json')), 'catalog'));
		await runPython(options, [fileURLToPath(new URL('./font-catalog-previews.py', import.meta.url)), '--published', path.join(options['--published'], 'previews'), '--catalog', path.join(output, 'catalog.json'), '--out', path.join(output, 'previews')], 'Font preview producer');
		const {catalog, budget} = await attachPreviews({output, assetBase: options['--asset-base'], python: options['--python']});
		process.stdout.write(jsonBytes({families: catalog.families.length, previews: catalog.previews, groups: budget.previews.groups, unavailable: budget.previews.unavailable})); return;
	}
	if (options['--previews']) {
		if (!options['--work'] || !options['--out'] || path.resolve(options['--work']) === path.resolve(options['--out']) || Object.keys(options).some(key => !['--previews', '--work', '--out', '--python', '--asset-base'].includes(key))) fail('--previews requires separate --work and --out directories; only --python and --asset-base are optional.');
		assetBase(options['--asset-base']);
		const output = options['--out'];
		admitFontCatalog(json(await readFile(path.join(output, 'catalog.json')), 'catalog'));
		await runPython(options, [fileURLToPath(new URL('./font-catalog-previews.py', import.meta.url)), '--work', options['--work'], '--catalog', path.join(output, 'catalog.json'), '--out', path.join(output, 'previews')], 'Font preview producer');
		const {catalog, budget} = await attachPreviews({output, assetBase: options['--asset-base'], python: options['--python']});
		process.stdout.write(jsonBytes({families: catalog.families.length, previews: catalog.previews, groups: budget.previews.groups, unavailable: budget.previews.unavailable})); return;
	}
	if (!options['--work'] || !options['--out'] || !options['--revision'] || !options['--encoder']) fail('Specify --work, --out, --revision and --encoder. Use --help.');
	revision(options['--revision']); assetBase(options['--asset-base']);
	const limit = Number(options['--limit'] || 1000);
	if (!Number.isSafeInteger(limit) || limit < 1 || limit + (options['--additions'] ? FONT_CATALOG_ADDITIONS.families.length : 0) > FONT_CATALOG_LIMITS.families) fail('Invalid eligible-family limit.');
	if (options['--additions'] && options['--revision'] !== FONT_CATALOG_ADDITIONS.revision) fail('Curated additions require their pinned source revision.');
	await produce(options);
	const {catalog, budget} = await generateCatalog({work: options['--work'], output: options['--out'], limit, additions: !!options['--additions'], assetBase: options['--asset-base'],
		onProgress: progress => { if (progress.completed % 100 === 0) process.stderr.write('Assembled ' + progress.completed + ' eligible families.\n'); }});
	process.stdout.write(jsonBytes({families: catalog.families.length, exclusions: catalog.exclusions.length, groups: budget.groups}));
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch(error => { process.stderr.write((error.message || 'Font catalog build failed.') + '\n'); process.exitCode = 1; });

