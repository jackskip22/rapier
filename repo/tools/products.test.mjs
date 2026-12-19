// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import {WATERCOLOR_FREE} from '../draw/watercolor-order.mjs';
import {ANDROID_SYNC_IDENTITY, FAMILY_PRODUCTS, PRO_FEATURES, familyProduct, mediaProductFacts, nativeProduct, pageProducts, pageProductsSource,
	ANDROID_AUDIO_CONVERTER_PLAY_LIVE, STORE_BADGES, mediaAboutFacts, productStoreUrl, questProductFacts} from '../family/products.mjs';
import {checkMediaRegistry, checkProducts} from './check-products.mjs';
import {KOTLIN_PATH, MEDIA_PRODUCTS_PATH, QUEST_PRODUCTS_PATH, writeGenerated} from './products-gen.mjs';

test('the catalog projects the six app families and keeps the authoritative free paint set', () => {
	assert.deepEqual([...new Set(FAMILY_PRODUCTS.map(row => row.app))],
		['rapier', 'watercolor', 'converter', 'opusconverter', 'videoshrinker', 'watercolor-quest']);
	assert.equal(familyProduct('android-rapier').free.watercolor, WATERCOLOR_FREE.rapier);
	for (const platform of ['android', 'windows'])
		assert.equal(familyProduct(platform + '-watercolor').free.watercolor, WATERCOLOR_FREE.watercolor);
	assert.equal(familyProduct('ios-watercolor').free.watercolor, WATERCOLOR_FREE.ios);
	assert.equal(familyProduct('web-watercolor').free.watercolor, WATERCOLOR_FREE.web);
	assert.equal(familyProduct('web-rapier').free.watercolor, WATERCOLOR_FREE.web);
	assert.equal(familyProduct('windows-converter').purchase.listPrice.minorUnits, 100, 'Windows prices are whole US dollars');
	const quest = familyProduct('meta-watercolor');
	assert.equal(quest.identity.id, familyProduct('android-watercolor').identity.id, 'the Android package is known');
	assert.equal(quest.identity.providerId, null, 'no assigned Meta application ID has been supplied');
	assert.equal(quest.purchase.providerId, null, 'no Meta add-on platform ID has been supplied');
	assert.equal(quest.purchase.id, familyProduct('android-watercolor').purchase.id);
	assert.equal(quest.purchase.listPrice.minorUnits, 499);
	assert.equal(quest.purchase.kind, 'lifetime');
	assert.equal(quest.free.status, 'free download');
	assert.equal(quest.free.watercolor, WATERCOLOR_FREE.watercolor);
	assert.equal(questProductFacts().amount.value, (quest.purchase.listPrice.minorUnits / 100).toFixed(2));
	for (const app of ['opusconverter', 'videoshrinker'])
		assert.equal(familyProduct('windows-' + app).identity.status, 'registered', 'Partner Center supplied the media identities');
	assert.deepEqual(familyProduct('windows-videoshrinker').unlocks, ['trim', 'metadata', 'audioFormats', 'customAudio']);
});

test('Rapier and Watercolor Pro use the approved price and web Watercolor shares the Rapier purchase', () => {
	for (const row of FAMILY_PRODUCTS.filter(row => ['rapier', 'watercolor', 'watercolor-quest'].includes(row.app) && row.purchase))
		assert.equal(row.purchase.listPrice.minorUnits, ['web', 'windows'].includes(row.platform) ? 500 : 499, row.id);
	const web = familyProduct('web-rapier'), water = familyProduct('web-watercolor');
	assert.equal(water.purchase, null, 'web Watercolor has no purchase');
	assert.deepEqual(water.unlocks, []);
	assert.equal(web.unlocks.includes('watercolorPro'), false);
	assert.equal(ANDROID_SYNC_IDENTITY.includedWith, 'android-rapier');
	assert.ok(familyProduct(ANDROID_SYNC_IDENTITY.includedWith).unlocks.includes('sync'));
	assert.equal(FAMILY_PRODUCTS.some(row => row.app === 'sync'), false, 'Sync has no separate purchase');
});

test('the packaged page reads a frozen projection and unknown apps select no purchase', () => {
	const scope = vm.createContext({});
	vm.runInContext(pageProductsSource(), scope);
	assert.deepEqual(JSON.parse(JSON.stringify(scope.RapierProducts)), JSON.parse(JSON.stringify(pageProducts())));
	assert.equal(scope.RapierProducts.PRO_FEATURES.length, PRO_FEATURES.length);
	assert.equal(scope.RapierProducts.CONVERTER_PRO.name, familyProduct('windows-converter').purchase.name);
	assert.deepEqual(Array.from(scope.RapierProducts.CONVERTER_PRO.features, row => row[0]), familyProduct('windows-converter').unlocks);
	assert.ok(Object.isFrozen(scope.RapierProducts.NATIVE_PRODUCTS.windows));
	assert.deepEqual(JSON.parse(JSON.stringify(scope.RapierProducts.NATIVE_PRODUCTS.ios)),
		{watercolor: {app: 'watercolor', identity: familyProduct('ios-watercolor').identity.id, product: familyProduct('ios-watercolor').purchase.id}},
		'iOS Watercolor reads its own receipt');
	assert.equal(familyProduct('ios-watercolor').purchase, familyProduct('android-watercolor').purchase, 'one Watercolor Pro');
	for (const [platform, rows] of Object.entries(pageProducts().NATIVE_PRODUCTS)) for (const [app, value] of Object.entries(rows)) {
		const table = FAMILY_PRODUCTS.find(row => row.platform === platform && row.app === app);
		assert.deepEqual(value, {app, identity: table.identity.id, product: table.purchase.id});
	}
	assert.equal(nativeProduct('android', 'unknown'), null);
	assert.equal(nativeProduct('windows', 'unknown'), null);
	assert.equal(nativeProduct('windows', undefined), null);
	assert.equal(nativeProduct('web', 'rapier'), null);
	assert.equal(nativeProduct('ios', 'rapier'), null, 'iOS carries Watercolor only');
});

test('the build check refuses copied facts and drift while accepting generated fields and namespaces', () => {
	const root = mkdtempSync(join(tmpdir(), 'rapier-products-'));
	const repo = join(root, 'repo');
	const put = (path, source) => { mkdirSync(dirname(join(repo, path)), {recursive: true}); writeFileSync(join(repo, path), source); };
	const rapier = familyProduct('android-rapier');
	const probe = 'shell/product-probe.js';
	const clean = () => assert.deepEqual(checkProducts({repo}), []);
	const refuses = (source, expected) => {
		put(probe, source);
		assert.ok(checkProducts({repo}).some(message => expected.test(message)), 'the copied fact must fail the build');
		put(probe, ''); clean();
	};
	try {
		put(rapier.identity.gradle, 'android {\n    namespace = ' + JSON.stringify(rapier.identity.namespace) +
			'\n    defaultConfig {\n        applicationId = ' + JSON.stringify(rapier.identity.id) + '\n    }\n}\n');
		writeGenerated(repo); clean();
		assert.deepEqual(writeGenerated(repo), [], 'generation is idempotent');
		for (const path of [QUEST_PRODUCTS_PATH, MEDIA_PRODUCTS_PATH]) {
			const source = readFileSync(join(repo, path), 'utf8');
			put(path, source + '// drift\n');
			assert.ok(checkProducts({repo}).some(message => message.startsWith(path + ' differs')));
			writeGenerated(repo); clean();
		}
		refuses('const copied = ' + JSON.stringify(rapier.purchase.id) + ';', /repeats product ID/);
		refuses('const copied = ' + JSON.stringify(rapier.identity.id) + ';', /repeats app identity/);
		refuses('const copied = ' + JSON.stringify(rapier.identity.id + '.alpha') + ';', /repeats app identity/);
		refuses('const listPrice = ' + rapier.purchase.listPrice.minorUnits / 100 + ';', /writes a list price/);
		refuses('const amount = ' + JSON.stringify(questProductFacts().amount.value) + ';', /writes a list price/);
		refuses('const label = ' + JSON.stringify('$' + (rapier.purchase.listPrice.minorUnits / 100).toFixed(2)) + ';', /writes a list price/);
		refuses('const label = ' + JSON.stringify('Pay $' + (rapier.purchase.listPrice.minorUnits / 100).toFixed(2) + ' once') + ';', /writes a list price/);
		put('android/Namespace.kt', 'package ' + rapier.identity.namespace + '\n// ' + JSON.stringify(rapier.purchase.id) + '\n');
		clean();
		const constants = readFileSync(join(repo, KOTLIN_PATH), 'utf8');
		put(KOTLIN_PATH, constants.replace(rapier.purchase.id, rapier.purchase.id + '_wrong'));
		assert.ok(checkProducts({repo}).some(message => message.startsWith(KOTLIN_PATH + ' differs')));
		writeGenerated(repo); clean();
		const gradle = readFileSync(join(repo, rapier.identity.gradle), 'utf8');
		put(rapier.identity.gradle, gradle.replace('applicationId = ' + JSON.stringify(rapier.identity.id),
			'applicationId = ' + JSON.stringify(rapier.identity.id + '.wrong')));
		assert.ok(checkProducts({repo}).some(message => message.startsWith(rapier.identity.gradle + ' differs')));
		writeGenerated(repo); clean();
	} finally { rmSync(root, {recursive: true, force: true}); }
});

test('the media apps adoption boundary refuses drift in consumed media product fields', () => {
	const root = mkdtempSync(join(tmpdir(), 'rapier-media-products-'));
	const registry = join(root, 'apps.json');
	const facts = JSON.parse(JSON.stringify(mediaProductFacts()));
	const put = () => writeFileSync(registry, JSON.stringify(facts));
	try {
		put(); assert.deepEqual(checkMediaRegistry(registry), []);
		facts.apps.opus.productId += '_wrong';
		put(); assert.ok(checkMediaRegistry(registry).some(message => message.includes('apps.opus.productId')));
		facts.apps.opus.productId = mediaProductFacts().apps.opus.productId;
		facts.apps.video.windowsIdentityName += '.wrong';
		put(); assert.ok(checkMediaRegistry(registry).some(message => message.includes('apps.video.windowsIdentityName')));
	} finally { rmSync(root, {recursive: true, force: true}); }
});

test('mediaAboutFacts projects store badges and links from one place for Opus Converter and Video Shrinker', () => {
	assert.equal(ANDROID_AUDIO_CONVERTER_PLAY_LIVE, true);
	assert.equal(STORE_BADGES.android.alt, 'Get it on Google Play');
	assert.equal(STORE_BADGES.windows.alt, 'Get it from Microsoft');
	const row = id => [familyProduct(id).name, [[familyProduct(id).platform, productStoreUrl(familyProduct(id))]]];
	const peer = (id, word) => [familyProduct(id).name + ' for ' + word, [[familyProduct(id).platform, productStoreUrl(familyProduct(id))]]];
	const list = facts => Object.fromEntries(Object.entries(facts.shells).map(([shell, value]) => [shell, value.apps.map(a => [a.label, a.links.map(l => [l.store, l.url])])]));
	assert.deepEqual(list(mediaAboutFacts()), {
		android: [row('android-rapier'), row('android-videoshrinker'), peer('windows-opusconverter', 'Windows')],
		windows: [row('windows-rapier'), row('windows-watercolor'), row('windows-videoshrinker'), row('windows-converter'), peer('android-opusconverter', 'Android')],
		web: [peer('android-opusconverter', 'Android'), peer('windows-opusconverter', 'Windows')],
	});
	assert.deepEqual(list(mediaAboutFacts({self: 'videoshrinker'})), {
		android: [row('android-rapier'), row('android-opusconverter'), peer('windows-videoshrinker', 'Windows')],
		windows: [row('windows-rapier'), row('windows-watercolor'), row('windows-opusconverter'), row('windows-converter'), peer('android-videoshrinker', 'Android')],
		web: [peer('android-videoshrinker', 'Android'), peer('windows-videoshrinker', 'Windows')],
	});
	assert.deepEqual(list(mediaAboutFacts({androidAudioConverterPlayLive: false})).windows,
		[row('windows-rapier'), row('windows-watercolor'), row('windows-videoshrinker'), row('windows-converter')]);
});
