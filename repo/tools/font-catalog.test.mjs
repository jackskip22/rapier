// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp, mkdir, readFile, rm, access, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {METADATA_URL, generateCatalog, inspectWoff2, publicFamilies, measureCatalog, joinCuration, attachCuration} from './font-catalog.mjs';
import {admitFontCatalog, admitFontFamily, FONT_CATALOG_ADDITIONS} from '../fonts/catalog.mjs';
import {unpackFonts} from '../draw/font-format.mjs';
import {importFonts, admitFonts} from '../draw/font.mjs';

const binary = await readFile(new URL('../shell/fonts/Geist.original.woff2', import.meta.url));
const rawFont = Buffer.from((await unpackFonts(binary))[0]);
const license = await readFile(new URL('../shell/fonts/carlito/LICENSE', import.meta.url));
const revision = '0123456789abcdef0123456789abcdef01234567';
const capturedAt = '2026-10-24T00:00:00.000Z';
const digest = bytes => createHash('sha384').update(bytes).digest('hex');
const sri = bytes => 'sha384-' + createHash('sha384').update(bytes).digest('base64');
const blob = bytes => createHash('sha1').update('blob ' + bytes.length + '\0').update(bytes).digest('hex');
const sourceUrl = name => 'https://raw.githubusercontent.com/google/fonts/' + revision + '/' + name;
const publicFamily = (family, popularity) => ({family, popularity, isOpenSource: true, category: 'Sans Serif', subsets: ['menu', 'latin', 'latin-ext'], lastModified: '2026-10-01'});
async function fixture(t, {names = ['Example'], duplicateFaces = false, exclusions = [], fontLicense = license} = {}) {
	const root = await mkdtemp(path.join(tmpdir(), 'rapier-font-catalog-'));
	t.after(() => rm(root, {recursive: true, force: true}));
	const work = path.join(root, 'work'), output = path.join(root, 'output');
	await mkdir(path.join(work, 'sources'), {recursive: true});
	const metadata = {familyMetadataList: names.map((name, i) => publicFamily(name, Math.floor(i / 2)))};
	const tree = {sha: revision, truncated: false, tree: []};
	const receipt = {schema: 1, revision, metadata: {url: METADATA_URL, capturedAt}, encoder: {sourceRevision: 'b'.repeat(40), sha384: 'c'.repeat(96), brotliVersion: '1.1.0'}, families: [], exclusions: []};
	const addSource = async (sourcePath, bytes) => {
		const sha = blob(bytes);
		tree.tree.push({type: 'blob', path: sourcePath, sha, size: bytes.length});
		await writeFile(path.join(work, 'sources', sha), bytes);
		return {sourcePath, sourceUrl: sourceUrl(sourcePath), sha384: digest(bytes), bytes: bytes.length};
	};
	for (const [i, item] of metadata.familyMetadataList.entries()) {
		if (exclusions.includes(item.family)) {
			receipt.exclusions.push({family: item.family, sourceRank: item.popularity, popularityOrdinal: i + 1, reason: 'No exact family source in modeled pinned tree.'}); continue;
		}
		const id = 'family-' + i, sourceDirectory = 'ofl/unrelatedfolder' + i, files = [];
		await addSource(sourceDirectory + '/METADATA.pb', Buffer.from('name: ' + JSON.stringify(item.family) + '\nfonts {\n  name: "Nested face name"\n}\n'));
		const licenseRow = await addSource(sourceDirectory + '/OFL.txt', fontLicense);
		for (let face = 0; face < (duplicateFaces ? 2 : 1); face++) {
			const source = await addSource(sourceDirectory + '/Face' + face + '.ttf', rawFont), relative = 'families/' + id + '/Face' + face + '.woff2';
			await mkdir(path.dirname(path.join(work, relative)), {recursive: true});
			await writeFile(path.join(work, relative), binary);
			files.push({sourcePath: source.sourcePath, sourceUrl: source.sourceUrl, sourceBytes: source.bytes, sourceSha384: source.sha384, path: relative, bytes: binary.length, sha384: digest(binary)});
		}
		receipt.families.push({family: item.family, sourceRank: item.popularity, popularityOrdinal: i + 1, id, sourceDirectory, license: licenseRow, files});
	}
	const save = async () => {
		const metadataBytes = Buffer.from(JSON.stringify(metadata)); receipt.metadata.sha384 = digest(metadataBytes);
		await Promise.all([writeFile(path.join(work, 'metadata.json'), metadataBytes), writeFile(path.join(work, 'tree.json'), JSON.stringify(tree)), writeFile(path.join(work, 'receipts.json'), JSON.stringify(receipt))]);
	};
	await save();
	return {work, output, tree, metadata, receipt, save, addSource, build: options => generateCatalog({work, output, limit: names.length - exclusions.length, generatedAt: capturedAt, ...options})};
}

test('public popularity preserves ties and sorts names deterministically; missing evidence cannot create rank', () => {
	const bytes = Buffer.from(JSON.stringify({familyMetadataList: [publicFamily('Zulu', 2), publicFamily('Beta', 0), publicFamily('Alpha', 0)]}));
	assert.deepEqual(publicFamilies(bytes).map(row => [row.family, row.popularity]), [['Alpha', 0], ['Beta', 0], ['Zulu', 2]]);
	for (const popularity of [null, false, '0', -1, 0.5]) {
		assert.throws(() => publicFamilies(Buffer.from(JSON.stringify({familyMetadataList: [publicFamily('Example', popularity)]}))), /popularity/);
	}
	assert.throws(() => publicFamilies(Buffer.from(JSON.stringify({familyMetadataList: [publicFamily('Example', 0), publicFamily('Example', 1)]}))), /duplicate/);
});

test('assembly preserves exact font/license bytes, complete source faces, axes, pins and content deduplication', async t => {
	const seed = await fixture(t, {names: ['Alpha', 'Beta'], duplicateFaces: true});
	const {catalog, budget} = await seed.build();
	assert.equal(catalog.families[0].id, 'gf-b1a96dd646bccaa24cef7a3d');
	for (const family of catalog.families) {
		assert.equal(family.files.length, 1);
		assert.equal(family.variants.length, 2);
		assert.deepEqual(family.files[0].variants, family.variants);
		assert.equal(family.files[0].sri, sri(binary));
		assert.equal(family.license.sri, sri(license));
		assert.equal(family.license.id, 'OFL-1.1');
		assert.deepEqual(await readFile(path.join(seed.output, family.files[0].url)), binary);
		assert.deepEqual(await readFile(path.join(seed.output, family.license.url)), license);
		assert.match(family.files[0].sourceUrl, /\/ofl\/unrelatedfolder\d\/Face0\.ttf$/);
		assert.ok(family.axes.some(axis => axis.tag === 'wght' && axis.start < axis.end));
		assert.deepEqual(family.subsets, ['latin', 'latin-ext']);
		assert.equal(Object.isFrozen(family.files[0].variants), true);
	}
	assert.deepEqual(budget, measureCatalog(catalog));
	assert.equal(budget.groups[0].fontBytes, binary.length * 2);
	assert.equal(budget.groups[0].uniqueFontBytes, binary.length);
	assert.equal(budget.groups[0].uniqueAssetBytes, binary.length + license.length);
	assert.equal(budget.groups[0].variantReferences, 4);
	assert.deepEqual(budget.groups.map(group => group.complete), [false, false, false]);
	assert.equal(catalog.source.metadata.sri, sri(await readFile(path.join(seed.work, 'metadata.json'))));
	assert.equal(catalog.source.converter.revision, seed.receipt.encoder.sourceRevision);
	seed.metadata.familyMetadataList[0].subsets = ['menu']; seed.receipt.families[0].id = 'renamed-internal-cache-id'; await seed.save();
	const absolute = await seed.build({assetBase: 'https://font.example/pinned/'});
	assert.equal(absolute.catalog.families[0].id, catalog.families[0].id);
	assert.deepEqual(absolute.catalog.families[0].subsets, []);
	assert.equal(absolute.catalog.families[0].version, catalog.families[0].version);
	assert.equal(absolute.catalog.families[0].files[0].url, 'https://font.example/pinned/' + catalog.families[0].files[0].url);
});

test('an explicit source exclusion replenishes eligible selection and remains visible beside raw ranks', async t => {
	const seed = await fixture(t, {names: ['Alpha', 'Beta', 'Gamma'], exclusions: ['Beta']});
	const {catalog} = await seed.build();
	assert.deepEqual(catalog.families.map(family => [family.name, family.popularity, family.sourceRank, family.sourcePosition]), [['Alpha', 1, 0, 1], ['Gamma', 2, 1, 3]]);
	assert.deepEqual(catalog.exclusions.map(value => [value.name, value.sourcePosition]), [['Beta', 2]]);
	seed.receipt.exclusions = []; await seed.save();
	await assert.rejects(seed.build(), /No source receipt or explicit exclusion/);
});

test('only the pinned curated additions follow the intact ranked slice; guessed, missing and reordered additions refuse', async t => {
	const seed = await fixture(t, {names: ['Alpha', 'Beta', 'Gamma'], exclusions: ['Beta']});
	const {catalog} = await seed.build(), raw = structuredClone(catalog), pin = FONT_CATALOG_ADDITIONS;
	assert.equal(pin.revision, 'e7db6ca603fd4862010383ff17ffd6cc4ffac1c0');
	assert.equal(pin.metadataSri, 'sha384-' + Buffer.from('43eb27ec713b6762ff89b20e7e101ee777ea97dbbd2dcb6fcc829aa723b455fa0109121f803d1c8524397d10a15394c5', 'hex').toString('base64'));
	assert.deepEqual(pin.families.map(row => [row.name, row.sourceRank, row.sourcePosition]), [
		['Gentium Plus', 889, 1385], ['Noto Sans Lao', 659, 1135], ['Noto Sans Armenian', 604, 1069],
		['Noto Serif Armenian', 1010, 1506], ['Noto Sans Ethiopic', 658, 1134], ['Noto Serif Tibetan', 957, 1456],
		['Noto Sans Cherokee', 1197, 1693], ['Noto Sans Canadian Aboriginal', 1007, 1503],
	]);
	for (const entry of pin.families) assert.equal(entry.id, 'gf-' + createHash('sha256').update(entry.name).digest('hex').slice(0, 24));
	raw.source.revision = pin.revision; raw.source.metadata.sri = pin.metadataSri;
	for (const family of raw.families) for (const file of [...family.files, family.license]) file.sourceUrl = file.sourceUrl.replace(revision, pin.revision);
	const ranked = structuredClone(raw.families);
	raw.additions = structuredClone(pin.families);
	for (const entry of pin.families) raw.families.push({...structuredClone(raw.families[0]), ...entry, popularity: raw.families.length + 1});
	const admitted = admitFontCatalog(raw);
	assert.deepEqual(admitted.families.slice(0, ranked.length), ranked);
	assert.deepEqual(admitted.exclusions, catalog.exclusions);
	assert.deepEqual(admitted.families.slice(ranked.length).map(({id, name, sourceRank, sourcePosition}) => ({id, name, sourceRank, sourcePosition})), pin.families);
	const budget = measureCatalog(admitted);
	assert.equal(budget.rankedFamilies, 2);
	assert.equal(budget.total.families, 10);
	assert.equal(budget.total.sourcePositions, 1693);
	assert.equal(budget.total.fontBytes, binary.length * 10);
	assert.equal(budget.total.licenseBytes, license.length * 10);
	const refuses = change => { const copy = structuredClone(raw); change(copy); assert.throws(() => admitFontCatalog(copy), /font catalog/); };
	for (const field of ['id', 'name', 'sourceRank', 'sourcePosition']) {
		refuses(copy => { copy.additions[0][field] = typeof copy.additions[0][field] === 'number' ? copy.additions[0][field] + 1 : 'guessed'; });
		refuses(copy => { copy.families[2][field] = typeof copy.families[2][field] === 'number' ? copy.families[2][field] + 1 : 'guessed'; });
	}
	refuses(copy => copy.additions.reverse());
	refuses(copy => { [copy.families[2], copy.families[3]] = [copy.families[3], copy.families[2]]; copy.families.forEach((row, at) => row.popularity = at + 1); });
	refuses(copy => delete copy.additions);
	refuses(copy => copy.additions.pop());
	refuses(copy => copy.families.pop());
	refuses(copy => copy.source.metadata.sri = catalog.source.metadata.sri);
	refuses(copy => copy.source.revision = revision);
	refuses(copy => { copy.exclusions[0].sourcePosition = 4; });
	await assert.rejects(seed.build({additions: true}), /pinned source revision and public metadata/);
	await assert.rejects(seed.build({additions: pin.families}), /pinned list/);
});

test('actual OFL 1.0 and reordered OFL 1.1 texts retain their versions and exact bytes through existing intake', async t => {
	const sources = [
		['jomolhari', 'OFL-1.0', 'f2c988511c483f12fa04bbdab63d750017cb207ecd0ff71e8f1d9146705dfceda381463396773b8d5a8c167a36688d77'],
		['knewave', 'OFL-1.1', '4b6accd95d52bec35781e88091f2dd7d8f86d7505c86d6569c0e174007ce41d1f42e467313f9813b5071b5b7b1605859'],
	];
	for (const [name, id, pin] of sources) {
		const exact = await readFile(new URL('./fixtures/font-catalog/' + name + '-OFL.txt', import.meta.url));
		assert.equal(digest(exact), pin);
		const seed = await fixture(t, {fontLicense: exact}), {catalog} = await seed.build(), licenseFile = catalog.families[0].license;
		assert.equal(licenseFile.id, id);
		assert.deepEqual(await readFile(path.join(seed.output, licenseFile.url)), exact);
		const text = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(exact);
		const result = await importFonts([{name: 'modeled-license-metadata.woff2', bytes: binary,
			license: {id, text, url: 'https://raw.githubusercontent.com/google/fonts/e7db6ca603fd4862010383ff17ffd6cc4ffac1c0/ofl/' + name + '/OFL.txt', sri: sri(exact)}}]);
		assert.deepEqual(result.refused, []);
		const persisted = admitFonts(JSON.parse(JSON.stringify(result.fonts)))[0];
		assert.equal(persisted.license.id, id);
		assert.deepEqual(Buffer.from(persisted.license.text), exact);
	}
	const contradictory = Buffer.concat([license, Buffer.from('\nSIL OPEN FONT LICENSE Version 1.0\n')]);
	await assert.rejects((await fixture(t, {fontLicense: contradictory})).build(), /recognized complete font license/);
});

test('a modified metadata snapshot, wrong commit or forged popularity fails before a manifest is written', async t => {
	const seed = await fixture(t);
	await writeFile(path.join(seed.work, 'metadata.json'), JSON.stringify(seed.metadata) + ' ');
	await assert.rejects(seed.build(), /Public metadata does not match/);
	await seed.save();
	seed.tree.sha = 'a'.repeat(40); await seed.save();
	await assert.rejects(seed.build(), /another revision/);
	seed.tree.sha = revision; seed.receipt.families[0].sourceRank = 7; await seed.save();
	await assert.rejects(seed.build(), /Raw public popularity/);
	await assert.rejects(access(path.join(seed.output, 'catalog.json')));
});

test('exact metadata-name mapping and complete source membership refuse guessed folders and omitted faces', async t => {
	const seed = await fixture(t, {duplicateFaces: true});
	const family = seed.receipt.families[0], original = family.files;
	family.files = original.slice(0, 1); await seed.save();
	await assert.rejects(seed.build(), /Complete root TTF\/OTF coverage/);
	family.files = original;
	const entry = seed.tree.tree.find(row => row.path.endsWith('/METADATA.pb'));
	const wrong = Buffer.from('name: "Some other family"\n');
	entry.sha = blob(wrong); entry.size = wrong.length;
	await writeFile(path.join(seed.work, 'sources', entry.sha), wrong); await seed.save();
	await assert.rejects(seed.build(), /Exact METADATA.pb family name/);
	await assert.rejects(access(path.join(seed.output, 'catalog.json')));
});

test('source corruption, encoded corruption, malformed WOFF2 and unrecognized licenses never produce a catalog', async t => {
	const seed = await fixture(t), family = seed.receipt.families[0], face = family.files[0];
	await writeFile(path.join(seed.work, 'sources', blob(rawFont)), Buffer.concat([rawFont, Buffer.from([0])]));
	await assert.rejects(seed.build(), /Source Git blob/);
	await writeFile(path.join(seed.work, 'sources', blob(rawFont)), rawFont);
	const restricted = Buffer.from(rawFont), sourceEntry = seed.tree.tree.find(row => row.path === face.sourcePath);
	for (let row = 12; row < 12 + restricted.readUInt16BE(4) * 16; row += 16) {
		if (restricted.toString('ascii', row, row + 4) === 'OS/2') restricted.writeUInt16BE(2, restricted.readUInt32BE(row + 8) + 8);
	}
	sourceEntry.sha = blob(restricted); face.sourceSha384 = digest(restricted);
	await writeFile(path.join(seed.work, 'sources', sourceEntry.sha), restricted); await seed.save();
	await assert.rejects(seed.build(), /Source face rejected for Example.*does not permit embedding/);
	sourceEntry.sha = blob(rawFont); face.sourceSha384 = digest(rawFont); await seed.save();
	const altered = Buffer.from(binary); altered[altered.length - 1] ^= 1;
	await writeFile(path.join(seed.work, face.path), altered);
	await assert.rejects(seed.build(), /WOFF2 SHA-384/);
	altered.writeUInt32BE(altered.length + 1, 8); face.sha384 = digest(altered); await seed.save();
	await writeFile(path.join(seed.work, face.path), altered);
	await assert.rejects(seed.build(), /bounded WOFF2/);
	assert.throws(() => inspectWoff2(altered), /bounded WOFF2/);
	await writeFile(path.join(seed.work, face.path), binary); face.sha384 = digest(binary);
	const unknown = Buffer.from('A license heading without the full terms.'), entry = seed.tree.tree.find(row => row.path.endsWith('/OFL.txt'));
	entry.sha = blob(unknown); entry.size = unknown.length; family.license.bytes = unknown.length; family.license.sha384 = digest(unknown);
	await writeFile(path.join(seed.work, 'sources', entry.sha), unknown); await seed.save();
	await assert.rejects(seed.build(), /recognized complete font license/);
	await assert.rejects(access(path.join(seed.output, 'catalog.json')));
});

test('runtime admission protects pins, relative asset boundaries, ranks, source evidence and variant coverage', async t => {
	const {catalog} = await (await fixture(t)).build();
	const change = update => { const copy = structuredClone(catalog); update(copy); return copy; };
	for (const url of ['families/a/../font.woff2', 'families/a/%2e%2e.woff2', '/families/a/font.woff2', '//example.com/a.woff2', 'families/a/font.woff2?text=Hi', 'families/a/font.woff2#x', 'families/a\\font.woff2', 'https://fonts.gstatic.com/menu/test.woff2']) {
		assert.throws(() => admitFontCatalog(change(copy => copy.families[0].files[0].url = url)), /font catalog/);
	}
	for (const value of [null, false, '0', -1]) assert.throws(() => admitFontFamily({...catalog.families[0], sourceRank: value}), /source rank/);
	assert.throws(() => admitFontCatalog(change(copy => copy.families[0].files[0].sri = 'sha384-invalid')), /SHA-384/);
	assert.throws(() => admitFontCatalog(change(copy => delete copy.families[0].license.sourceUrl)), /URL/);
	assert.throws(() => admitFontCatalog(change(copy => copy.families[0].license.sourceUrl = 'https://raw.githubusercontent.com/google/fonts/' + 'f'.repeat(40) + '/ofl/example/OFL.txt')), /pinned upstream source URL/);
	assert.throws(() => admitFontCatalog(change(copy => copy.families[0].license.sri = copy.families[0].files[0].sri)), /conflicting catalog file pin/);
	assert.throws(() => admitFontCatalog(change(copy => copy.families[0].files[0].variants = ['700'])), /coverage/);
	assert.throws(() => admitFontCatalog(change(copy => copy.families[0].sourcePosition = 2)), /source order/);
	assert.throws(() => admitFontFamily({...catalog.families[0], lastModified: '2026-02-30'}), /last modified/);
	assert.throws(() => admitFontFamily({...catalog.families[0], license: {...catalog.families[0].license, id: 'UFL-1.0'}}), /license/);
});

test('the curation joins by id and name, keeps ranks and files, and refuses what does not match', async t => {
	const seed = await fixture(t, {names: ['Alpha', 'Beta']});
	const {catalog} = await seed.build();
	const [alpha, beta] = catalog.families;
	const curation = {schema: 1, revision, groups: [{id: 'clean', label: 'Clean everyday writing'}, {id: 'book', label: 'Book and editorial'}],
		families: [{id: alpha.id, name: 'Alpha', group: 'clean', description: 'Open, even letters.', tags: ['neutral', 'screen'], pair: {id: beta.id, role: 'body'}}]};
	const file = path.join(seed.output, '..', 'curation.json');
	await writeFile(file, JSON.stringify(curation));
	const joined = await attachCuration({output: seed.output, curation: file});
	assert.deepEqual(joined.groups.map(group => group.id), ['clean', 'book']);
	assert.deepEqual(joined.families[0].curation, {group: 'clean', description: 'Open, even letters.', tags: ['neutral', 'screen'], pair: {id: beta.id, role: 'body'}});
	assert.equal(joined.families[1].curation, undefined);
	assert.deepEqual(joined.families.map(family => [family.popularity, family.files, family.license]), catalog.families.map(family => [family.popularity, family.files, family.license]));
	assert.deepEqual(admitFontCatalog(JSON.parse(await readFile(path.join(seed.output, 'catalog.json'), 'utf8'))), joined);
	const moved = joinCuration(joined, {...curation, families: [{...curation.families[0], id: beta.id, name: 'Beta', pair: {id: alpha.id, role: 'headings'}}]});
	assert.equal(moved.families[0].curation, undefined);
	assert.equal(moved.families[1].curation.pair.role, 'headings');
	const refuses = (change, pattern) => assert.throws(() => joinCuration(catalog, change(structuredClone(curation))), pattern);
	refuses(value => { value.families[0].name = 'Gamma'; return value; }, /not Gamma/);
	refuses(value => { value.families[0].id = 'gf-000000000000000000000000'; return value; }, /missing from the catalog/);
	refuses(value => { value.revision = 'f'.repeat(40); return value; }, /source revision/);
	refuses(value => { value.families.push(value.families[0]); return value; }, /curated twice/);
	refuses(value => { value.families[0].group = 'poster'; return value; }, /curation group/);
	refuses(value => { value.families[0].pair.id = alpha.id; return value; }, /curation pair/);
	refuses(value => { value.families[0].pair.role = 'anything'; return value; }, /curation pair/);
	refuses(value => { value.families[0].tags = ['Not a tag!']; return value; }, /curation tag/);
	refuses(value => { value.groups.push({id: 'clean', label: 'Again'}); return value; }, /duplicate curation group/);
});

test('the committed curation is well formed for the pinned source revision', async () => {
	const committed = JSON.parse(await readFile(new URL('../fonts/curation.json', import.meta.url), 'utf8'));
	assert.equal(committed.schema, 1);
	assert.match(committed.revision, /^[a-f0-9]{40}$/);
	const groups = new Set(committed.groups.map(group => group.id)), ids = new Set(committed.families.map(family => family.id));
	assert.equal(ids.size, committed.families.length);
	for (const family of committed.families) {
		assert.match(family.id, /^gf-[a-f0-9]{24}$/);
		assert.equal(family.id, 'gf-' + createHash('sha256').update(family.name).digest('hex').slice(0, 24));
		assert.ok(groups.has(family.group), family.name);
		assert.ok(family.description.length <= 240 && family.tags.length <= 16, family.name);
		assert.notEqual(family.pair.id, family.id);
	}
});


test('owner families join a finished catalog from their pinned files, after every Google family', async t => {
	const {FONT_CATALOG_OWNER} = await import('../fonts/catalog.mjs');
	const {appendOwnerFamilies} = await import('./font-catalog.mjs');
	const seed = await fixture(t, {names: ['Alpha', 'Beta']});
	const google = (await seed.build()).catalog;
	const encoded = [];
	const {catalog, budget} = await appendOwnerFamilies({output: seed.output, generatedAt: capturedAt, encode: async (source, pin) => { encoded.push([source.length, pin.id]); return binary; }});
	const pin = FONT_CATALOG_OWNER.families[0], family = catalog.families.at(-1);
	assert.deepEqual(encoded, [[pin.sourceBytes, pin.id]], 'the whole pinned source face is converted');
	assert.deepEqual(catalog.owner, [{id: pin.id, name: 'Geist Serif'}]);
	assert.deepEqual(catalog.families.slice(0, -1).map(row => row.id), google.families.map(row => row.id), 'the Google families are unchanged');
	assert.equal(family.id, 'ra-dcd3ffdc67d21c86a3e6a7e0');
	assert.deepEqual({name: family.name, category: family.category, variants: family.variants, axes: family.axes, sourceRank: family.sourceRank, sourcePosition: family.sourcePosition, popularity: family.popularity},
		{name: 'Geist Serif', category: 'serif', variants: ['regular'], axes: [{tag: 'ELSH', start: 0, end: 100}], sourceRank: 0, sourcePosition: 3, popularity: 3});
	assert.equal(family.files[0].sri, sri(binary));
	assert.equal(family.files[0].sourceUrl, pin.sourceUrl);
	assert.equal(family.license.id, 'OFL-1.1');
	assert.equal(family.license.sri, pin.licenseSri);
	assert.equal(sri(await readFile(path.join(seed.output, family.license.url))), pin.licenseSri, 'the license text ships beside the font');
	assert.equal(sri(await readFile(path.join(seed.output, family.files[0].url))), sri(binary));
	const provenance = JSON.parse(await readFile(path.join(seed.output, 'families', pin.id, 'provenance.json'), 'utf8'));
	assert.deepEqual([provenance.owner, provenance.source.sri, provenance.source.path], [true, pin.sourceSri, 'fonts/additions/geist-serif/GeistSerif[ELSH].ttf']);
	assert.equal(catalog.previews, undefined, 'the stale preview descriptor is dropped');
	assert.equal(budget.rankedFamilies, 2);
	assert.deepEqual(JSON.parse(await readFile(path.join(seed.output, 'catalog.json'), 'utf8')).owner, catalog.owner);
	await assert.rejects(appendOwnerFamilies({output: seed.output, encode: async () => binary}), /already holds the owner/);
	assert.equal(admitFontCatalog(google).owner, undefined, 'a catalog without owner families still admits');
});

test('owner admission refuses changed pins, places, sources and order', async t => {
	const {appendOwnerFamilies} = await import('./font-catalog.mjs');
	const seed = await fixture(t, {names: ['Alpha', 'Beta']});
	await seed.build();
	const {catalog} = await appendOwnerFamilies({output: seed.output, generatedAt: capturedAt, encode: async () => binary});
	const raw = JSON.parse(JSON.stringify(catalog));
	assert.equal(admitFontCatalog(raw).owner.length, 1);
	const refuse = edit => { const copy = structuredClone(raw); edit(copy); assert.throws(() => admitFontCatalog(copy), /font catalog/); };
	refuse(copy => { copy.owner = [{id: copy.owner[0].id, name: 'Other'}]; });
	refuse(copy => { copy.owner[0].extra = true; });
	refuse(copy => { delete copy.owner; });
	refuse(copy => { copy.families.at(-1).sourceRank = 5; });
	refuse(copy => { copy.families.at(-1).sourcePosition = 9; copy.families.at(-1).popularity = 3; });
	refuse(copy => { copy.families.at(-1).files[0].sourceUrl = 'https://github.com/vercel/geist-font'; });
	refuse(copy => { copy.families.at(-1).license.sourceUrl = 'https://example.com/OFL.txt'; });
	refuse(copy => { copy.families.at(-1).category = 'sans-serif'; });
	refuse(copy => { copy.families.splice(0, 0, copy.families.pop()); });
	const root = await mkdtemp(path.join(tmpdir(), 'rapier-owner-root-'));
	t.after(() => rm(root, {recursive: true, force: true}));
	const {FONT_CATALOG_OWNER} = await import('../fonts/catalog.mjs');
	const pin = FONT_CATALOG_OWNER.families[0], directory = path.join(root, pin.directory);
	await mkdir(directory, {recursive: true});
	const face = await readFile(new URL('../' + pin.directory + '/' + pin.source, import.meta.url)), license = await readFile(new URL('../' + pin.directory + '/' + pin.license, import.meta.url));
	const again = await fixture(t, {names: ['Alpha', 'Beta']}); await again.build();
	await writeFile(path.join(directory, pin.source), Buffer.concat([face.subarray(0, -1), Buffer.from([face.at(-1) ^ 1])]));
	await writeFile(path.join(directory, pin.license), license);
	await assert.rejects(appendOwnerFamilies({output: again.output, root, encode: async () => binary}), /source face differs from its pin/);
	await writeFile(path.join(directory, pin.source), face);
	await writeFile(path.join(directory, pin.license), Buffer.concat([license, Buffer.from('\n')]));
	await assert.rejects(appendOwnerFamilies({output: again.output, root, encode: async () => binary}), /license differs from its pin/);
	await assert.rejects(appendOwnerFamilies({output: again.output, encode: async () => Buffer.from('not woff2')}), /bounded WOFF2/);
});
test('a rebuilt encoder is admitted only when it reproduces a pinned file', async t => {
	const {pinnedEncoder} = await import('./font-catalog.mjs');
	const dir = await mkdtemp(path.join(tmpdir(), 'rapier-encoder-')); t.after(() => rm(dir, {recursive: true, force: true}));
	const encoder = path.join(dir, 'woff2_compress'), face = path.join(dir, 'reference.ttf');
	const script = '#!/bin/sh\ncp "$1" "${1%.ttf}.woff2"\n';
	await writeFile(encoder, script, {mode: 0o755}); await writeFile(face, 'reference face');
	const hex = value => createHash('sha384').update(value).digest('hex'), sri = value => 'sha384-' + createHash('sha384').update(value).digest('base64');
	const converter = {repository: 'https://github.com/google/woff2', revision: 'a'.repeat(40), sri: sri('the pinned binary'), brotliVersion: '1.1.0'};
	const receipt = extra => writeFile(encoder + '.json', JSON.stringify({sourceRevision: converter.revision, sha384: hex(script), brotliVersion: '1.1.0', ...extra}));
	await receipt({});
	await assert.rejects(pinnedEncoder(encoder, converter, new Set([sri('reference face')]))(Buffer.from('x')), /needs `reproduces`/);
	await receipt({reproduces: {source: face, sha384: hex('reference face')}});
	await assert.rejects(pinnedEncoder(encoder, converter, new Set([sri('other bytes')]))(Buffer.from('x')), /does not reproduce/);
	const encode = pinnedEncoder(encoder, converter, new Set([sri('reference face')]));
	assert.equal(String(await encode(Buffer.from('owner face'))), 'owner face');
	assert.deepEqual(encode.identity, {...converter, sri: sri(script), reproduces: {sourceSri: sri('reference face'), outputSri: sri('reference face')}});
	await receipt({sha384: hex('the pinned binary')});
	await assert.rejects(pinnedEncoder(encoder, converter)(Buffer.from('x')), /not the catalog's pinned converter/);
});
