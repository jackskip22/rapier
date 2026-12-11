// SPDX-License-Identifier: AGPL-3.0-only
import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {ANDROID_SYNC_IDENTITY, ANDROID_WATER_PRO_FEATURES, FAMILY_PRODUCTS, PRO_FEATURES, SUPPORT_PRODUCTS,
	WINDOWS_STORE_PUBLISHER, WINDOWS_STORE_PUBLISHER_DISPLAY_NAME, familyProduct, mediaProductFacts, questProductFacts} from '../family/products.mjs';
import {PRO_STATES, PRO_OWNERSHIPS} from '../family/pro-state.mjs';

const REPO = fileURLToPath(new URL('..', import.meta.url));
export const GENERATOR_COMMAND = 'node tools/products-gen.mjs --write';
export const GENERATED_FIRST_LINE = '// Generated from family/products.mjs by: ' + GENERATOR_COMMAND;
export const KOTLIN_PATH = 'android/app/src/main/java/app/rapier/RapierProducts.kt';
export const CPP_HEADER_PATH = 'windows/rapier-products.h';
export const QUEST_PRODUCTS_PATH = 'quest/products.mjs';
export const MEDIA_PRODUCTS_PATH = 'family/media-products.mjs';
const q = value => JSON.stringify(value);
const name = id => id.replace(/([a-z])([A-Z])/g, '$1_$2').replace(/[^A-Za-z0-9]+/g, '_').toUpperCase();

export function renderKotlin() {
	const rapier = familyProduct('android-rapier');
	const featureIds = [...new Set([...PRO_FEATURES.map(row => row.id), ...ANDROID_WATER_PRO_FEATURES])];
	return [GENERATED_FIRST_LINE, '// SPDX-License-Identifier: AGPL-3.0-only', 'package app.rapier', '', 'internal object RapierProducts {',
		'    const val APP_ID = ' + q(rapier.app),
		'    const val APPLICATION_ID = ' + q(rapier.identity.id),
		'    const val SYNC_APPLICATION_ID = ' + q(ANDROID_SYNC_IDENTITY.id),
		'    const val PRO_PRODUCT_ID = ' + q(rapier.purchase.id),
		'    const val PRO_NAME = ' + q(rapier.purchase.name),
		'    const val SUPPORT_NAME = ' + q(SUPPORT_PRODUCTS[0].name),
		'    val SUPPORT_PRODUCT_IDS = setOf(' + SUPPORT_PRODUCTS.map(row => q(row.id)).join(', ') + ')',
		...featureIds.map(id => '    const val FEATURE_' + name(id) + ' = ' + q(id)),
		'    val WATER_PRO_FEATURES = setOf(' + ANDROID_WATER_PRO_FEATURES.map(id => 'FEATURE_' + name(id)).join(', ') + ')',
		...PRO_STATES.map(state => '    const val PRO_STATE_' + name(state) + ' = ' + q(state)),
		...PRO_OWNERSHIPS.map(ownership => '    const val PRO_OWNERSHIP_' + name(ownership) + ' = ' + q(ownership)),
		'}', ''].join('\n');
}

export function renderCppHeader() {
	const aliases = {rapier: 'Rapier', watercolor: 'Watercolor', converter: 'Converter', opusconverter: 'OpusConverter', videoshrinker: 'VideoShrinker'};
	return [GENERATED_FIRST_LINE, '// SPDX-License-Identifier: AGPL-3.0-only', '#pragma once', '', 'namespace RapierProducts {',
		'inline constexpr wchar_t kStorePublisher[] = L' + q(WINDOWS_STORE_PUBLISHER) + ';',
		'inline constexpr wchar_t kStorePublisherDisplayName[] = L' + q(WINDOWS_STORE_PUBLISHER_DISPLAY_NAME) + ';',
		...FAMILY_PRODUCTS.filter(row => row.platform === 'windows').flatMap(row => {
			const prefix = 'inline constexpr wchar_t k' + aliases[row.app];
			return ['AppId', 'Identity', 'Name', 'ProToken', 'ProName'].map((key, index) => prefix + key + '[] = L' +
				q([row.app, row.identity.id, row.name, row.purchase.id, row.purchase.name][index]) + ';');
		}),
		...PRO_STATES.map(state => 'inline constexpr wchar_t kProState' + state[0].toUpperCase() + state.slice(1) + '[] = L' + q(state) + ';'),
		...PRO_OWNERSHIPS.map(ownership => 'inline constexpr wchar_t kProOwnership' + ownership[0].toUpperCase() + ownership.slice(1) + '[] = L' + q(ownership) + ';'),
		'}', ''].join('\n');
}

function renderModule(name, facts) {
	return [GENERATED_FIRST_LINE, '// SPDX-License-Identifier: AGPL-3.0-only',
		'function freeze(value) {',
		"\tif (!value || typeof value !== 'object' || Object.isFrozen(value)) return value;",
		'\tObject.freeze(value);', '\tfor (const item of Object.values(value)) freeze(item);', '\treturn value;', '}',
		'export const ' + name + ' = freeze(' + JSON.stringify(facts, null, '\t') + ');', ''].join('\n');
}

const fieldMarker = '// Identity generated from family/products.mjs by: ' + GENERATOR_COMMAND;
const xmlMarker = '<!-- Identity generated from family/products.mjs by: ' + GENERATOR_COMMAND.replace(/\s*--\S+/g, '') + ' (write mode) -->';
const fieldPattern = field => new RegExp('^([ \\t]*)' + field + ' = "[^"\\n]+"', 'm');
const constantPattern = field => new RegExp('^([ \\t]*)(?:private )?const val ' + field + ' = "[^"\\n]+"', 'm');
const gradleFields = ['namespace', 'applicationId'].map(fieldPattern);
const gradlePeerField = /^([ \t]*)val familyPeerPackage = "[^"\n]+"/m;
const gradleWatercolorField = /^([ \t]*)(create\("watercolor"\) \{\n[ \t]*dimension = "app"\n[ \t]*)applicationId = "[^"\n]+"/m;
const watercolorIdentity = familyProduct('android-watercolor').identity;
const msixField = /<Identity\b[^>]*\/>/;
const mainIdentity = familyProduct('android-rapier').identity;

function generatedField(source, pattern, replacement, path) {
	if (!pattern.test(source)) throw new Error(path + ': missing generated identity field');
	return source.replace(pattern, (line, indent) => indent + fieldMarker + '\n' + replacement(line));
}

function gradleIdentity(source, identity) {
	source = source.replace(/^[ \t]*\/\/ Identity generated from family\/products\.mjs by:.*\n/gm, '');
	const peer = identity === ANDROID_SYNC_IDENTITY ? mainIdentity.id : ANDROID_SYNC_IDENTITY.id;
	if (!gradlePeerField.test(source)) source = source.replace(/^android \{/m, 'val familyPeerPackage = ' + q(peer) + '\n\nandroid {');
	source = generatedField(source, gradlePeerField, line => line.replace(/"[^"\n]+"/, q(peer)), identity.gradle);
	for (const [field, value] of [['namespace', identity.namespace], ['applicationId', identity.id]]) {
		source = generatedField(source, fieldPattern(field), line => line.replace(/"[^"\n]+"/, q(value)), identity.gradle);
	}
	return source;
}

function msixIdentity(source, identity) {
	source = source.replace(/^[ \t]*<!-- Identity generated from family\/products\.mjs by:.*? -->\r?\n/gm, '');
	const pattern = /^([ \t]*)(<Identity\b[^>]*\/>)/m;
	if (!pattern.test(source)) throw new Error(identity.manifest + ': missing Identity');
	return source.replace(pattern, (_, indent, tag) => indent + xmlMarker + '\n' + indent + tag
		.replace(/\bName="[^"]*"/, 'Name=' + q(identity.id))
		.replace(/\bPublisher="[^"]*"/, 'Publisher=' + q(identity.publisher)));
}

const kotlinIdentities = [
	['android/app/src/main/java/app/rapier/RapierSyncLink.kt', {MAIN_PACKAGE: mainIdentity.id, COMPANION_PACKAGE: ANDROID_SYNC_IDENTITY.id}],
	['android-sync/src/main/java/app/rapier/sync/SyncPolicy.kt', {MAIN_PACKAGE: mainIdentity.id, COMPANION_PACKAGE: ANDROID_SYNC_IDENTITY.id}],
	['android/buildSrc/src/main/kotlin/ManifestPolicy.kt', {MAIN_PACKAGE: mainIdentity.id, COMPANION_PACKAGE: ANDROID_SYNC_IDENTITY.id,
		WATERCOLOR_PACKAGE: familyProduct('android-watercolor').identity.id}],
	['android/app/src/main/java/app/rapier/RapierStorageAccount.kt', {APPLICATION_ID: mainIdentity.id}],
];
function kotlinIdentity(source, fields, path) {
	source = source.replace(/^[ \t]*\/\/ Identity generated from family\/products\.mjs by:.*\n/gm, '');
	for (const [field, value] of Object.entries(fields))
		source = generatedField(source, constantPattern(field), line => line.replace(/"[^"\n]+"/, q(value)), path);
	return source;
}

const mainManifest = 'android/app/src/main/AndroidManifest.xml';
const pluginsManifest = 'windows/msix/plugins/AppxManifest.xml';
const mainDependencyField = /<uap3:MainPackageDependency Name="[^"]+" \/>/;
const questManifest = 'quest/twa-manifest.json';
const questPackageField = /^([ \t]*)"packageId": "[^"\n]+"/m;
const queryField = /^([ \t]*)<package\s+android:name="[^"]+"\s*\/>/m;
function manifestQueries(source) {
	source = source.replace(/^[ \t]*<!-- Identity generated from family\/products\.mjs by:.*? -->\r?\n/gm, '');
	let index = 0;
	source = source.replace(new RegExp(queryField.source, 'gm'), (line, indent) => {
		const suffix = ['', '.debug', '.alpha'][index++];
		if (suffix === undefined) throw new Error(mainManifest + ': unexpected package query');
		return indent + xmlMarker + '\n' + line.replace(/android:name="[^"]+"/, 'android:name=' + q(ANDROID_SYNC_IDENTITY.id + suffix));
	});
	if (index !== 3) throw new Error(mainManifest + ': expected the three companion build queries');
	return source;
}

export function generatedTargets(repo = REPO) {
	const targets = [
		{path: KOTLIN_PATH, content: renderKotlin(), whole: true},
		{path: CPP_HEADER_PATH, content: renderCppHeader(), whole: true},
		{path: QUEST_PRODUCTS_PATH, content: renderModule('QUEST_PRODUCT', questProductFacts()), whole: true},
		{path: MEDIA_PRODUCTS_PATH, content: renderModule('MEDIA_PRODUCTS', mediaProductFacts()), whole: true},
	];
	for (const identity of [...FAMILY_PRODUCTS.map(row => row.identity), ANDROID_SYNC_IDENTITY]) {
		const path = identity.gradle || identity.manifest;
		if (!path || !existsSync(join(repo, path))) continue;
		const source = readFileSync(join(repo, path), 'utf8');
		const watercolorFlavor = identity.gradle === 'android/app/build.gradle.kts' && gradleWatercolorField.test(source);
		let content = identity.gradle ? gradleIdentity(source, identity) : msixIdentity(source, identity);
		if (watercolorFlavor) content = content.replace(gradleWatercolorField, (_, indent, head) =>
			indent + fieldMarker + '\n' + indent + head + 'applicationId = ' + q(watercolorIdentity.id));
		targets.push({path, content, whole: false,
			fields: identity.gradle ? [...gradleFields, gradlePeerField, ...(watercolorFlavor ? [gradleWatercolorField] : [])] : [msixField]});
	}
	for (const [path, fields] of kotlinIdentities) if (existsSync(join(repo, path))) targets.push({path,
		content: kotlinIdentity(readFileSync(join(repo, path), 'utf8'), fields, path), whole: false,
		fields: Object.keys(fields).map(constantPattern)});
	if (existsSync(join(repo, mainManifest))) targets.push({path: mainManifest,
		content: manifestQueries(readFileSync(join(repo, mainManifest), 'utf8')), whole: false, fields: [queryField, queryField, queryField]});
	if (existsSync(join(repo, pluginsManifest))) targets.push({path: pluginsManifest,
		content: readFileSync(join(repo, pluginsManifest), 'utf8').replace(mainDependencyField,
			'<uap3:MainPackageDependency Name=' + q(familyProduct('windows-rapier').identity.id) + ' />'), whole: false, fields: [mainDependencyField]});
	if (existsSync(join(repo, questManifest))) {
		const source = readFileSync(join(repo, questManifest), 'utf8');
		if (!questPackageField.test(source)) throw new Error(questManifest + ': missing packageId');
		targets.push({path: questManifest, content: source.replace(questPackageField,
			(_, indent) => indent + '"packageId": ' + q(familyProduct('meta-watercolor').identity.id)),
			whole: false, fields: [questPackageField]});
	}
	return targets;
}

export function checkGenerated(repo = REPO) {
	return generatedTargets(repo).filter(target => !existsSync(join(repo, target.path)) || readFileSync(join(repo, target.path), 'utf8') !== target.content)
		.map(target => target.path + ' differs from family/products.mjs. Run ' + GENERATOR_COMMAND);
}

export function writeGenerated(repo = REPO) {
	const written = [];
	for (const target of generatedTargets(repo)) {
		const path = join(repo, target.path);
		if (existsSync(path) && readFileSync(path, 'utf8') === target.content) continue;
		mkdirSync(dirname(path), {recursive: true});
		writeFileSync(path, target.content);
		written.push(target.path);
	}
	return written;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	const args = process.argv.slice(2);
	if (args.some(arg => !['--check', '--write'].includes(arg))) throw new Error('usage: ' + GENERATOR_COMMAND + ' | --check');
	if (args.includes('--write')) console.log('products: ' + writeGenerated().join(', '));
	const failures = checkGenerated();
	if (failures.length) { console.error(failures.join('\n')); process.exitCode = 1; }
	else console.log('products: generated fields match family/products.mjs');
}
