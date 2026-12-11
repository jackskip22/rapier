// SPDX-License-Identifier: AGPL-3.0-only
import {WATERCOLOR_FREE} from '../draw/watercolor-order.mjs';

function freeze(value) {
	if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value;
	Object.freeze(value);
	for (const item of Object.values(value)) freeze(item);
	return value;
}

export const WINDOWS_STORE_PUBLISHER = 'CN=86A860FB-6C9C-44AA-B05F-2197A316301D';
export const WINDOWS_STORE_PUBLISHER_DISPLAY_NAME = 'Jack Skipworth';
export const STORES = freeze({android: 'Google Play', windows: 'the Microsoft Store', web: 'the website', meta: 'the Meta Horizon Store'});

export const PRO_FEATURES = freeze([
	['widget', 'Home-screen widget'], ['icon', 'App icon color'],
	['lockedNotes', 'Device-only locked notes'], ['defaultDocumentFont', 'Default document font'],
	['presets', 'Personal starters, passages and styles'],
	['video', 'Time-lapse video'], ['palettes', 'Saved palettes'], ['trace', 'Watercolor tracing'],
	['watercolorColors', 'Every watercolor color'], ['watercolorBrushes', 'Every watercolor brush'],
	['mixing', 'Watercolor mixing'], ['values', 'Watercolor values'],
	['sync', 'Sync with Cloudflare, Apple, Microsoft, GitHub or your own storage'], ['compare.full', 'Full Compare'],
	['focus', 'Sentence focus'], ['readingTime', 'Reading time'], ['typewriter', 'Typewriter scrolling'],
].map(([id, name]) => ({id, name})));
export const ANDROID_WATER_PRO_FEATURES = freeze(['video', 'pigments', 'papers', 'palettes', 'trace']);
const converterFeatures = [['archive', 'Archive'], ['hdrCopies', 'HDR share copies']];
const androidOnly = ['widget', 'icon'];
const painting = ['video', 'palettes', 'trace', 'watercolorColors', 'watercolorBrushes', 'mixing', 'values'];
const rapierFree = ['editor', 'notes', 'lockScreenCapture', 'draw', 'jxl', 'export', 'compare.preview'];
const watercolorUnlocks = ['save', 'undo', 'redo', 'tools', 'brushes', 'pigments', 'papers', 'palettes', 'trace', 'video'];
const opusFree = {items: ['allInputs', 'opus', 'trim', 'metadata', 'artwork'], formats: ['opus']};
const videoFree = {items: ['videoIn', 'videoOut', 'sizing', 'estimate', 'filename'], formats: ['mp4', 'mov', 'webm', 'mkv', 'ts']};
const videoUnlocks = ['trim', 'metadata', 'audioFormats', 'customAudio'];
const lifetime = (id, name, minorUnits) => ({id, name, kind: 'lifetime', consumable: false,
	listPrice: {currency: 'USD', minorUnits}, priceSource: minorUnits === null ? 'Store configuration not recorded' : 'owner'});
const identity = (id, status = 'planned') => ({id, status});
const windows = (id, manifest, applicationId, displayName, description) => ({
	...identity(id, manifest ? 'registered' : 'planned'), manifest, applicationId, executable: 'rapier-host.exe',
	displayName, description, publisher: WINDOWS_STORE_PUBLISHER, publisherDisplayName: WINDOWS_STORE_PUBLISHER_DISPLAY_NAME,
});
const mediaWindows = (id, applicationId, displayName, description) => ({
	...windows(id, null, applicationId, displayName, description), status: 'registered', executable: 'media-host.exe',
});

const rapierPlay = lifetime('rapier_pro_lifetime', 'Rapier Pro', 499);
const rapierPro = lifetime('rapierpro', 'Rapier Pro', 499);
const watercolorPro = lifetime('watercolorpro', 'Watercolor Pro', 499);
const converterPro = lifetime('jxlconverterpro', 'JPEG XL Converter Pro', null);
const opusPro = lifetime('opusconverterpro', 'Opus Converter Pro', 99);
const videoPro = lifetime('videoshrinkerpro', 'Video Shrinker Pro', 99);
const webPro = {...rapierPro, providerId: null, status: 'planned'};
export const SUPPORT_PRODUCTS = freeze([
	{id: 'support_small', name: 'Support Rapier', consumable: true},
	{id: 'support_medium', name: 'Support Rapier', consumable: true},
	{id: 'support_large', name: 'Support Rapier', consumable: true},
]);

export const FREE_SYNC = freeze(['cloudflare', 'github', 'icloud', 'onedrive', 'companion', 'webdav', 's3', 'workspace']);

export const FAMILY_PRODUCTS = freeze([
	{id: 'android-rapier', app: 'rapier', platform: 'android', name: 'Rapier - Markdown Editor & Art',
		identity: {...identity('app.rapier', 'registered'), gradle: 'android/app/build.gradle.kts', namespace: 'app.rapier'},
		purchase: rapierPlay, free: {items: [...rapierFree, 'paint'], watercolor: WATERCOLOR_FREE.rapier},
		unlocks: [...PRO_FEATURES.map(row => row.id), 'pigments', 'papers'], support: SUPPORT_PRODUCTS},
	{id: 'windows-rapier', app: 'rapier', platform: 'windows', name: 'Rapier',
		identity: windows('JackSkipworth.rapier', 'windows/msix/AppxManifest.xml', 'Rapier', 'Rapier', 'Markdown editor you write and draw in, offline'),
		purchase: rapierPro, free: {items: rapierFree.filter(id => id !== 'lockScreenCapture')},
		unlocks: PRO_FEATURES.filter(row => !androidOnly.includes(row.id) && !painting.includes(row.id)).map(row => row.id)},
	{id: 'web-rapier', app: 'rapier', platform: 'web', name: 'Rapier', identity: identity('https://rapier.website', 'live'),
		purchase: webPro, free: {items: [...rapierFree, 'paint'], watercolor: WATERCOLOR_FREE.web, sync: FREE_SYNC},
		unlocks: [...PRO_FEATURES.filter(row => !androidOnly.includes(row.id)).map(row => row.id), 'watercolorPro'], status: 'planned purchase'},
	{id: 'android-watercolor', app: 'watercolor', platform: 'android', name: 'Watercolor', identity: identity('app.watercolor'),
		purchase: watercolorPro, free: {items: ['watercolor'], watercolor: WATERCOLOR_FREE.watercolor}, unlocks: watercolorUnlocks},
	{id: 'windows-watercolor', app: 'watercolor', platform: 'windows', name: 'Watercolor',
		identity: windows('JackSkipworth.watercolor', 'windows/msix/watercolor/AppxManifest.xml', 'Watercolor', 'Watercolor', 'Watercolor painting that flows, blooms and dries, offline'),
		purchase: watercolorPro, free: {items: ['watercolor'], watercolor: WATERCOLOR_FREE.watercolor}, unlocks: watercolorUnlocks},
	{id: 'ios-watercolor', app: 'watercolor', platform: 'ios', name: 'Watercolor', identity: identity('app.watercolor', 'registered'),
		purchase: watercolorPro, free: {items: ['watercolor'], watercolor: WATERCOLOR_FREE.ios}, unlocks: watercolorUnlocks,
		status: 'Pro free until GST registration'},
	{id: 'web-watercolor', app: 'watercolor', platform: 'web', name: 'Watercolor', identity: identity('https://rapier.website/watercolor', 'live'),
		purchase: webPro, includedWith: 'web-rapier', free: {items: ['watercolor'], watercolor: WATERCOLOR_FREE.web}, unlocks: watercolorUnlocks},
	{id: 'windows-converter', app: 'converter', platform: 'windows', name: 'JPEG XL Converter',
		identity: windows('JackSkipworth.JPEGXLConverter', 'windows/converter/msix/AppxManifest.xml', 'Converter', 'JPEG XL Converter', 'Convert pictures to JPEG XL and back, offline'),
		purchase: converterPro, free: {items: ['convert', 'view', 'allEfforts']}, unlocks: converterFeatures.map(([id]) => id)},
	{id: 'android-opusconverter', app: 'opusconverter', platform: 'android', name: 'Opus Converter', identity: identity('app.opusconverter'),
		purchase: opusPro, free: opusFree, unlocks: ['otherOutputFormats']},
	{id: 'windows-opusconverter', app: 'opusconverter', platform: 'windows', name: 'Opus Converter',
		identity: mediaWindows('JackSkipworth.OpusAudioConverter', 'OpusConverter', 'Opus Audio Converter', 'Private, offline audio conversion'),
		purchase: opusPro, free: opusFree, unlocks: ['otherOutputFormats']},
	{id: 'android-videoshrinker', app: 'videoshrinker', platform: 'android', name: 'Video Shrinker', identity: identity('app.videoshrinker'),
		purchase: videoPro, free: videoFree, unlocks: videoUnlocks},
	{id: 'windows-videoshrinker', app: 'videoshrinker', platform: 'windows', name: 'Video Shrinker',
		identity: mediaWindows('JackSkipworth.VideoShrinker-CompressConvert', 'VideoShrinker', 'Video Shrinker - Compress & Convert', 'Private, offline video compression and conversion'),
		purchase: videoPro, free: videoFree, unlocks: videoUnlocks},
	{id: 'meta-watercolor', app: 'watercolor-quest', platform: 'meta', name: 'Watercolor for Meta Quest',
		identity: {...identity('app.watercolor'), providerId: null},
		purchase: {...watercolorPro, providerId: null, status: 'planned'},
		free: {items: ['studio.preview'], watercolor: WATERCOLOR_FREE.watercolor, status: 'free download'},
		unlocks: ['studio'], status: 'Meta application and add-on platform IDs not supplied'},
]);

export const ANDROID_SYNC_IDENTITY = freeze({id: 'app.rapier.sync', namespace: 'app.rapier.sync', gradle: 'android-sync/build.gradle.kts', includedWith: 'android-rapier'});

export function familyProduct(id) {
	const product = FAMILY_PRODUCTS.find(row => row.id === id);
	if (!product) throw new Error('Unknown family product ' + id);
	return product;
}
export function familyProductForPlatform(platform, app = 'rapier') {
	return FAMILY_PRODUCTS.find(row => row.platform === platform && row.app === app) || null;
}
export function rapierProFeaturesHere({windows = false, paints = true} = {}) {
	return PRO_FEATURES.filter(row => !(windows && androidOnly.includes(row.id)) && (paints || !painting.includes(row.id)));
}

export const NATIVE_PLATFORMS = freeze(['android', 'windows', 'ios']);
export function nativeProduct(platform, app) {
	if (!NATIVE_PLATFORMS.includes(platform) || typeof app !== 'string') return null;
	const row = familyProductForPlatform(platform, app);
	return row ? freeze({app: row.app, identity: row.identity.id, product: row.purchase.id}) : null;
}

export function mediaProductFacts() {
	const apps = Object.fromEntries([['opus', 'opusconverter'], ['video', 'videoshrinker']].map(([key, app]) => {
		const android = familyProductForPlatform('android', app), windows = familyProductForPlatform('windows', app);
		return [key, {appId: windows.app, name: windows.name, storeListingName: windows.identity.displayName, description: windows.identity.description,
			productId: windows.purchase.id, playPurchaseOption: windows.purchase.kind,
			androidApplicationId: android.identity.id, windowsIdentityName: windows.identity.id,
			windowsApplicationId: windows.identity.applicationId, freeFormats: windows.free.formats,
			listPrice: windows.purchase.listPrice, free: windows.free.items, unlocks: windows.unlocks}];
	}));
	return freeze({publisher: {windowsPublisher: WINDOWS_STORE_PUBLISHER,
		windowsPublisherDisplayName: WINDOWS_STORE_PUBLISHER_DISPLAY_NAME,
		windowsExecutable: familyProduct('windows-opusconverter').identity.executable}, apps});
}

export function questProductFacts() {
	const row = familyProduct('meta-watercolor');
	return freeze({packageId: row.identity.id, applicationId: row.identity.providerId, productId: row.purchase.id,
		productPlatformId: row.purchase.providerId, label: familyProduct('android-watercolor').name,
		amount: {currency: row.purchase.listPrice.currency, value: (row.purchase.listPrice.minorUnits / 100).toFixed(2)}});
}

export function pageProducts() {
	const NATIVE_PRODUCTS = Object.fromEntries(NATIVE_PLATFORMS.map(platform => [platform,
		Object.fromEntries(FAMILY_PRODUCTS.filter(row => row.platform === platform && ['rapier', 'watercolor', 'converter'].includes(row.app))
			.map(row => [row.app, nativeProduct(platform, row.app)]))]));
	const converter = familyProduct('windows-converter');
	const web = familyProduct('web-rapier').purchase.listPrice;
	return freeze({PRO_FEATURES, STORES, androidOnly, painting, NATIVE_PRODUCTS,
		WATERCOLOR_FREE: {
			rapier: familyProduct('android-rapier').free.watercolor,
			watercolor: familyProduct('android-watercolor').free.watercolor,
			web: familyProduct('web-rapier').free.watercolor,
			ios: familyProduct('ios-watercolor').free.watercolor,
		},
		WEB_FREE_SYNC: familyProduct('web-rapier').free.sync,
		WEB_PRO_PRICE: '$' + (web.minorUnits / 100).toFixed(2),
		CONVERTER_PRO: {name: converter.purchase.name, features: converterFeatures}});
}

export function pageProductsSource() {
	return 'globalThis.RapierProducts = (' + freeze.toString() + ')(' + JSON.stringify(pageProducts()) + ');';
}
