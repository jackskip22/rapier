// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp, mkdir, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {admitFontCatalog, admitFontPreviewDescriptor} from '../fonts/catalog.mjs';
import {admitFontPreviewManifest, admitFontPreviewShard, admitPreviewPath} from '../fonts/previews.mjs';
import {attachPreviews, measureCatalogFile} from './font-catalog.mjs';

const pin = value => 'sha384-' + createHash('sha384').update(value).digest('base64');
const revision = 'a'.repeat(40), prefix = 'https://raw.githubusercontent.com/google/fonts/' + revision + '/';
const serialized = value => Buffer.from(JSON.stringify(value) + '\n');
function fixture() {
	const family = {id: 'gf-' + '1'.repeat(24), name: 'Example', category: 'sans-serif', variants: ['700', 'regular'], axes: [{tag: 'wght', start: 100, end: 900}], subsets: ['latin'],
		popularity: 1, sourceRank: 0, sourcePosition: 1, version: 'modeled-preview-test', lastModified: '2026-10-24',
		files: ['700', 'regular'].map((variant, at) => ({name: 'font-' + at + '.woff2', url: 'families/example/font-' + at + '.woff2', bytes: 100 + at, sri: pin('font-' + at), sourceUrl: prefix + 'ofl/example/face-' + at + '.ttf', variants: [variant]})),
		license: {id: 'OFL-1.1', name: 'OFL.txt', url: 'families/example/OFL.txt', bytes: 1000, sri: pin('license'), sourceUrl: prefix + 'ofl/example/OFL.txt'}};
	const catalog = admitFontCatalog({schema: 1, generatedAt: '2026-10-24T00:00:00Z', source: {provider: 'google-fonts', metadata: {url: 'https://fonts.google.com/metadata/fonts', sri: pin('metadata'), capturedAt: '2026-10-24T00:00:00Z'},
		repository: 'https://github.com/google/fonts', revision, ordering: 'popularity-then-family', converter: {repository: 'https://github.com/google/woff2', revision: 'b'.repeat(40), sri: pin('encoder'), brotliVersion: '1.1.0'}}, families: [family], exclusions: []});
	const row = {id: family.id, name: family.name, fileSri: family.files[1].sri, sourceFont: {url: family.files[1].sourceUrl, bytes: 200, sri: pin('raw-source')}, sourceAxes: [{tag: 'wght', min: 100, default: 100, max: 900}], location: {wght: 400}, primaryScript: '', primaryLanguage: '',
		preview: {kind: 'name', text: family.name, d: 'M0-0.7H0.4L0.5 0Q0.2-0.1 0 0Z', w: 0.6, ascent: 0.8, descent: 0.2, bounds: [0, -0.7, 0.5, 0], script: 'Latn', direction: 'ltr', language: 'und'}};
	const shard = {schema: 1, first: 1, last: 1, families: [row]}, bytes = serialized(shard);
	const manifest = {schema: 1, source: {revision, metadataSri: catalog.source.metadata.sri, fontTools: '4.61.1', harfBuzz: '15.0.0', uharfbuzz: '0.57.0', shaperSri: pin('shaper'), shaperSource: 'https://pypi.org/project/uharfbuzz/0.57.0/',
		fontToolsSource: 'https://pypi.org/project/fonttools/4.61.1/', outlinePenSri: pin('pen'), coordinates: 'em-baseline-y-down', precision: 4, hinting: false}, families: 1,
		shards: [{name: 'previews-0001.json', url: 'previews-0001.json', bytes: bytes.length, sri: pin(bytes), first: 1, last: 1, families: 1, gzipBytes: 500}]};
	return {catalog, row, shard, manifest};
}
const change = (value, edit) => { const copy = structuredClone(value); edit(copy); return copy; };

test('preview descriptor and manifest bind the exact source, count, ordered shard identities and pins', () => {
	const {catalog, manifest} = fixture(), bytes = serialized(manifest);
	const descriptor = admitFontPreviewDescriptor({url: 'previews/manifest.json', bytes: bytes.length, sri: pin(bytes)});
	assert.equal(Object.isFrozen(descriptor), true);
	assert.equal(admitFontPreviewManifest(manifest, catalog).shards[0].first, 1);
	for (const url of ['../manifest.json', '/previews/manifest.json', '//example.com/manifest.json', 'previews/%2e%2e/manifest.json', 'previews/manifest.json?x=1']) {
		assert.throws(() => admitFontPreviewDescriptor({...descriptor, url}), /font catalog/);
	}
	for (const edit of [copy => copy.source.revision = 'b'.repeat(40), copy => copy.source.metadataSri = pin('wrong'), copy => copy.source.hinting = true,
		copy => copy.families = 2, copy => copy.shards[0].first = 2, copy => copy.shards[0].name = 'previews-0002.json', copy => copy.shards[0].sri = 'bad']) {
		assert.throws(() => admitFontPreviewManifest(change(manifest, edit), catalog), /font preview/);
	}
});

test('path admission rejects malformed, empty and nonfinite geometry without appearance assertions', () => {
	assert.equal(admitPreviewPath('M0 0C0.1-0.2 0.3 0.4 0.5 0.6Z'), 'M0 0C0.1-0.2 0.3 0.4 0.5 0.6Z');
	for (const d of ['', 'M0', 'L0 0', 'M0 0Z1', 'M0 0LNaN 1', 'M0 0LInfinity 1', 'M0 0L1001 0', 'M0 0Q1 2 3', 'M0 0<path>', 'M0 0A1 1 0 0 0 1 1']) assert.throws(() => admitPreviewPath(d), /font preview/);
});

test('a shard must identify its catalog family, regular selected face, raw source and bounded location', () => {
	const {catalog, manifest, shard} = fixture(), descriptor = manifest.shards[0];
	const admitted = admitFontPreviewShard(shard, descriptor, catalog);
	assert.equal(Object.isFrozen(admitted.families[0].preview.bounds), true);
	assert.equal(admitted.families[0].fileSri, catalog.families[0].files[1].sri);
	for (const edit of [copy => copy.first = 2, copy => copy.families[0].id = 'other', copy => copy.families[0].name = 'Other',
		copy => copy.families[0].fileSri = catalog.families[0].files[0].sri,
		copy => copy.families[0].sourceFont.url = prefix + 'ofl/other/font.ttf', copy => copy.families[0].sourceFont.bytes = 33554433,
		copy => copy.families[0].location.wght = 1000, copy => copy.families[0].location.wght = 100,
		copy => delete copy.families[0].location.wght, copy => delete copy.families[0].sourceAxes, copy => copy.families[0].sourceAxes[0].max = 1000,
		copy => copy.families[0].italicFallback = true, copy => copy.families[0].preview.w = 0, copy => copy.families[0].preview.w = NaN,
		copy => copy.families[0].preview.text = 'Substituted name', copy => copy.families[0].preview.bounds = [1, 0, -1, 0], copy => copy.families[0].preview.d = '']) {
		assert.throws(() => admitFontPreviewShard(change(shard, edit), descriptor, catalog), /font preview/);
	}
});

test('face custody prefers upright regular, then nearest 400 with heavier ties; italic-only requires its flag', () => {
	for (const [variants, expected, italicFallback] of [[['100italic', '100'], 1, false], [['300', '500'], 1, false], [['300', '500', 'regular'], 2, false], [['300-abcd1234', '500'], 1, false], [['100italic', '300italic', '500italic'], 2, true]]) {
		const seed = fixture(), raw = structuredClone(seed.catalog), family = raw.families[0];
		family.axes = []; family.variants = variants;
		family.files = variants.map((variant, at) => ({...family.files[0], name: 'font-' + at + '.woff2', url: 'families/example/font-' + at + '.woff2', sri: pin('candidate-' + at), sourceUrl: prefix + 'ofl/example/face-' + at + '.ttf', variants: [variant]}));
		const catalog = admitFontCatalog(raw), shard = structuredClone(seed.shard), selected = family.files[expected], row = shard.families[0];
		row.fileSri = selected.sri; row.sourceFont.url = selected.sourceUrl; row.sourceAxes = []; row.location = {};
		if (italicFallback) row.italicFallback = true;
		assert.equal(admitFontPreviewShard(shard, seed.manifest.shards[0], catalog).families[0].fileSri, selected.sri);
		const wrong = family.files[expected === 0 ? 1 : 0];
		assert.throws(() => admitFontPreviewShard(change(shard, copy => { copy.families[0].fileSri = wrong.sri; copy.families[0].sourceFont.url = wrong.sourceUrl; }), seed.manifest.shards[0], catalog), /selected font custody/);
		if (italicFallback) assert.throws(() => admitFontPreviewShard(change(shard, copy => delete copy.families[0].italicFallback), seed.manifest.shards[0], catalog), /italic fallback custody/);
	}
	for (const [start, end, expected] of [[100, 300, 300], [500, 900, 500]]) {
		const seed = fixture(), catalog = admitFontCatalog(change(seed.catalog, copy => { copy.families[0].axes = [{tag: 'wght', start, end}]; }));
		const shard = change(seed.shard, copy => { copy.families[0].sourceAxes = [{tag: 'wght', min: start, default: start, max: end}]; copy.families[0].location.wght = expected; });
		assert.equal(admitFontPreviewShard(shard, seed.manifest.shards[0], catalog).families[0].location.wght, expected);
	}
	const seed = fixture(), staticShard = change(seed.shard, copy => { copy.families[0].sourceAxes = []; copy.families[0].location = {}; });
	assert.deepEqual(admitFontPreviewShard(staticShard, seed.manifest.shards[0], seed.catalog).families[0].location, {});
	const withWidth = admitFontCatalog(change(seed.catalog, copy => copy.families[0].axes.push({tag: 'wdth', start: 75, end: 125})));
	const widthShard = change(seed.shard, copy => { copy.families[0].sourceAxes.push({tag: 'wdth', min: 75, default: 100, max: 125}); copy.families[0].location.wdth = 100; });
	assert.equal(admitFontPreviewShard(widthShard, seed.manifest.shards[0], withWidth).families[0].location.wdth, 100);
	assert.throws(() => admitFontPreviewShard(change(widthShard, copy => copy.families[0].location.wdth = 90), seed.manifest.shards[0], withWidth), /variation location/);
});

test('fallbacks retain exact text/codepoint or pinned language provenance and explicit unavailable reasons', () => {
	const {catalog, manifest, shard} = fixture(), descriptor = manifest.shards[0];
	const fallback = change(shard, copy => {
		const row = copy.families[0]; row.nameUnavailable = {text: row.name, reason: 'missing-cmap', missing: [69]};
		row.preview = {...row.preview, kind: 'source-characters', text: 'AB', sampleSource: {targetScript: 'Latn', codepoints: [65, 66]}};
	});
	assert.equal(admitFontPreviewShard(fallback, descriptor, catalog).families[0].preview.text, 'AB');
	assert.throws(() => admitFontPreviewShard(change(fallback, copy => copy.families[0].preview.sampleSource.codepoints = [65]), descriptor, catalog), /custody/);
	const sample = change(shard, copy => {
		const row = copy.families[0]; row.sample = {...row.preview, kind: 'autonym', text: '中文', script: 'Hani', language: 'zh-hant', sampleSource: {url: prefix + 'lang/Lib/gflanguages/data/languages/zh_Hant.textproto', bytes: 100, sri: pin('language'), field: 'autonym', language: 'zh_Hant', targetScript: 'Hant'}};
	});
	assert.equal(admitFontPreviewShard(sample, descriptor, catalog).families[0].sample.language, 'zh-hant');
	assert.throws(() => admitFontPreviewShard(change(sample, copy => copy.families[0].sample.language = 'zh'), descriptor, catalog), /language sample source/);
	const unavailable = change(shard, copy => { copy.families[0].preview = null; copy.families[0].unavailable = {reason: 'color-glyph-paint-required', glyph: 1, tables: ['COLR', 'CPAL']}; });
	assert.equal(admitFontPreviewShard(unavailable, descriptor, catalog).families[0].unavailable.reason, 'color-glyph-paint-required');
	assert.throws(() => admitFontPreviewShard(change(unavailable, copy => delete copy.families[0].unavailable), descriptor, catalog), /unavailable reason/);
});

test('local attachment verifies bytes before admission; altered sets cannot replace the existing catalog', async t => {
	const output = await mkdtemp(path.join(tmpdir(), 'rapier-preview-custody-'));
	t.after(() => rm(output, {recursive: true, force: true}));
	const {catalog, manifest, shard} = fixture();
	await mkdir(path.join(output, 'previews'));
	await writeFile(path.join(output, 'catalog.json'), serialized(catalog));
	await writeFile(path.join(output, 'previews', 'manifest.json'), serialized(manifest));
	await writeFile(path.join(output, 'previews', 'previews-0001.json'), serialized(shard));
	const attached = await attachPreviews({output});
	assert.equal(attached.catalog.previews.sri, pin(serialized(manifest)));
	assert.deepEqual(attached.catalog.families, catalog.families);
	assert.equal(attached.budget.previews.counts.names, 1);
	assert.equal(attached.budget.previews.groups[0].withManifestJsonBytes, serialized(manifest).length + serialized(shard).length);
	assert.deepEqual(await measureCatalogFile(path.join(output, 'catalog.json')), attached.budget);
	const frozen = await readFile(path.join(output, 'catalog.json'));
	await writeFile(path.join(output, 'previews', 'previews-0001.json'), Buffer.concat([serialized(shard), Buffer.from(' ')]));
	await assert.rejects(attachPreviews({output}), /shard does not match/);
	assert.deepEqual(await readFile(path.join(output, 'catalog.json')), frozen);
	await writeFile(path.join(output, 'previews', 'previews-0001.json'), serialized(shard));
	await writeFile(path.join(output, 'previews', 'manifest.json'), Buffer.concat([serialized(manifest), Buffer.from(' ')]));
	await assert.rejects(measureCatalogFile(path.join(output, 'catalog.json')), /manifest does not match/);
});

test('an owner family previews from its own pinned source, by its name or its own characters only', async () => {
	const {FONT_CATALOG_OWNER} = await import('../fonts/catalog.mjs');
	const {catalog: google, row: googleRow, manifest} = fixture(), own = FONT_CATALOG_OWNER.families[0];
	const family = {id: own.id, name: own.name, category: own.category, variants: ['regular'], axes: [{tag: 'ELSH', start: 0, end: 100}], subsets: [...own.subsets],
		popularity: 2, sourceRank: 0, sourcePosition: 2, version: 'modeled-owner', lastModified: own.lastModified,
		files: [{name: 'font-owner.woff2', url: 'families/' + own.id + '/font-owner.woff2', bytes: 300, sri: pin('owner-font'), sourceUrl: own.sourceUrl, variants: ['regular']}],
		license: {id: 'OFL-1.1', name: 'OFL.txt', url: 'families/' + own.id + '/OFL.txt', bytes: 4383, sri: own.licenseSri, sourceUrl: own.licenseUrl}};
	const catalog = admitFontCatalog({...JSON.parse(JSON.stringify(google)), families: [...JSON.parse(JSON.stringify(google.families)), family], owner: [{id: own.id, name: own.name}]});
	const row = {id: own.id, name: own.name, fileSri: family.files[0].sri, sourceFont: {url: own.sourceUrl, bytes: own.sourceBytes, sri: own.sourceSri},
		sourceAxes: [{tag: 'ELSH', min: 0, default: 0, max: 100}], location: {ELSH: 0}, primaryScript: '', primaryLanguage: '',
		preview: {kind: 'name', text: own.name, d: 'M0-0.7H0.4L0.5 0Q0.2-0.1 0 0Z', w: 0.6, ascent: 0.8, descent: 0.2, bounds: [0, -0.7, 0.5, 0], script: 'Latn', direction: 'ltr', language: 'und'}};
	const shard = {schema: 1, first: 1, last: 2, families: [googleRow, row]}, bytes = serialized(shard);
	const descriptor = {...manifest.shards[0], last: 2, families: 2, bytes: bytes.length, sri: pin(bytes)};
	assert.equal(admitFontPreviewShard(shard, descriptor, catalog).families[1].sourceFont.url, own.sourceUrl);
	assert.equal(admitFontPreviewManifest({...manifest, families: 2, shards: [descriptor]}, catalog).families, 2);
	for (const edit of [copy => copy.families[1].sourceFont.url = prefix + 'ofl/geistserif/GeistSerif.ttf',
		copy => Object.assign(copy.families[1], {nameUnavailable: {reason: 'missing-glyphs', text: own.name}, preview: {...copy.families[1].preview, kind: 'autonym', text: 'Geist',
			sampleSource: {url: prefix + 'lang/Lib/gflanguages/data/languages/en_Latn.textproto', bytes: 10, sri: pin('lang'), field: 'autonym', language: 'en_Latn', targetScript: 'Latn'}, language: 'en-latn'}})]) {
		assert.throws(() => admitFontPreviewShard(change(shard, edit), descriptor, catalog), /font preview/);
	}
	assert.throws(() => admitFontPreviewShard(change(shard, copy => copy.families[0].sourceFont.url = own.sourceUrl), descriptor, catalog), /font preview/, 'a Google family never takes an owner source');
});
