// SPDX-License-Identifier: AGPL-3.0-only
// Stages the built Watercolor page and its carried part files into ios/Watercolor/WebBundle,
// updates ios/build-version.xcconfig from rapier.html's version meta tag, and fills the AppIcon asset catalog
// from ios/AppIcon-1024.png, the app's own icon, never a drawn stand-in. Without it the catalog is empty, which a
// simulator build accepts, and --release refuses.
//
// Usage (from repo/ after `RAPIER_CARRIED=ios node tools/build.mjs`, the page with only the iOS palette, tools/carried-palette.mjs):
//   node ios/stage-web.mjs [--repo <dir>] [--out <dir>] [--version <x.y.z>] [--build-number <n>] [--release]
import {createHash} from 'node:crypto';
import {copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const defaultRepo = resolve(here, '..');

const sha256Hex = bytes => createHash('sha256').update(bytes).digest('hex');
const sha384Base64 = bytes => createHash('sha384').update(bytes).digest('base64');

const PART_FILE_RE = /^rapier-([a-z]+)-([0-9a-f]{16})\.txt$/;
const VERSION_RE = /^\d+\.\d+\.\d+$/;

export function extractPageVersion(htmlText) {
	const match = /<meta\s+name="rapier-version"\s+content="([^"]+)"\s*\/?>/i.exec(htmlText);
	if (!match || !VERSION_RE.test(match[1])) {
		throw new Error('Could not read a valid x.y.z version from <meta name="rapier-version"> in rapier.html');
	}
	return match[1];
}

// App Store Review Guideline 3.1.1: the staged iOS bundle carries no external checkout sheet or commercial link,
// while preserving #licenses-commercial hidden without an href so _rapierUiMount's ref table stays intact.
export function stripExternalPurchaseMarkup(htmlText) {
	return String(htmlText)
		.replace(/<!--\s*RAPIER_COMMERCIAL_BEGIN\s*-->[\s\S]*?<!--\s*RAPIER_COMMERCIAL_END\s*-->\s*/g, '')
		.replace(
			/<a\b([^>]*\bid="licenses-commercial"[^>]*)>[\s\S]*?<\/a>/g,
			'<a id="licenses-commercial" class="licenses-link" hidden></a>',
		);
}

export async function loadWatercolorAppSet(repoDir) {
	const appSetsPath = join(repoDir, 'tools', 'app-sets.mjs');
	if (!existsSync(appSetsPath)) {
		return {parts: ['drawing'], plugins: [], fromAppSets: false};
	}
	const mod = await import(pathToFileURL(appSetsPath).href);
	const set = mod?.APP_SETS?.watercolor;
	if (!set || !Array.isArray(set.parts) || !set.parts.length) {
		throw new Error('tools/app-sets.mjs has no valid APP_SETS.watercolor entry');
	}
	return {
		parts: [...set.parts],
		plugins: Array.isArray(set.plugins) ? [...set.plugins] : [],
		fromAppSets: true,
	};
}

function readSwPartPins(repoDir) {
	const swPath = join(repoDir, 'sw.js');
	if (!existsSync(swPath)) return null;
	const swText = readFileSync(swPath, 'utf8');
	const match = /\[\{"id":"[a-z]+","file":"rapier-[a-z]+-[0-9a-f]{16}\.txt","bytes":\d+,"sri":"[^"]+"[^\]]*\}\]/.exec(swText);
	if (!match) return null;
	try {
		const rows = JSON.parse(match[0]);
		return new Map(rows.map(row => [row.id, row]));
	} catch {
		return null;
	}
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

// App Store Connect takes a 1024x1024 icon with no alpha channel or tRNS transparency chunk: an opaque 8-bit RGB PNG.
export function checkAppIconPng(bytes) {
	if (bytes.length < 33 || !bytes.subarray(0, 8).equals(PNG_SIGNATURE) || bytes.toString('ascii', 12, 16) !== 'IHDR') {
		throw new Error('ios/AppIcon-1024.png is not a PNG');
	}
	if (bytes.readUInt32BE(8) !== 13) {
		throw new Error('ios/AppIcon-1024.png has an invalid IHDR chunk');
	}
	const width = bytes.readUInt32BE(16), height = bytes.readUInt32BE(20), depth = bytes[24], colorType = bytes[25];
	if (width !== 1024 || height !== 1024) throw new Error(`ios/AppIcon-1024.png is ${width}x${height}, not 1024x1024`);
	if (depth !== 8 || colorType !== 2) throw new Error('ios/AppIcon-1024.png must be 8-bit RGB with no alpha channel');

	let offset = 8;
	let sawIDAT = false;
	let sawIEND = false;
	while (offset < bytes.length) {
		if (offset + 12 > bytes.length) {
			throw new Error('ios/AppIcon-1024.png is truncated');
		}
		const chunkLength = bytes.readUInt32BE(offset);
		const chunkType = bytes.toString('ascii', offset + 4, offset + 8);
		const chunkEnd = offset + 12 + chunkLength;
		if (chunkEnd > bytes.length) {
			throw new Error(`ios/AppIcon-1024.png chunk ${chunkType} is truncated`);
		}
		if (chunkType === 'tRNS') {
			throw new Error('ios/AppIcon-1024.png must not contain a tRNS transparency chunk');
		}
		if (chunkType === 'IDAT') sawIDAT = true;
		if (chunkType === 'IEND') {
			if (chunkLength !== 0 || chunkEnd !== bytes.length) {
				throw new Error('ios/AppIcon-1024.png has trailing data after IEND');
			}
			sawIEND = true;
			break;
		}
		offset = chunkEnd;
	}
	if (!sawIDAT || !sawIEND) {
		throw new Error('ios/AppIcon-1024.png is incomplete');
	}
}

export function stageAppIconCatalog(iosDir, {required = false} = {}) {
	const catalog = join(iosDir, 'Watercolor', 'Assets.xcassets');
	const appIconSet = join(catalog, 'AppIcon.appiconset');
	const source = join(iosDir, 'AppIcon-1024.png');
	rmSync(catalog, {recursive: true, force: true});
	mkdirSync(appIconSet, {recursive: true});
	writeFileSync(join(catalog, 'Contents.json'), JSON.stringify({info: {author: 'xcode', version: 1}}, null, 2) + '\n');
	const image = {idiom: 'universal', platform: 'ios', size: '1024x1024'};
	let staged = false;
	if (existsSync(source)) {
		checkAppIconPng(readFileSync(source));
		copyFileSync(source, join(appIconSet, 'AppIcon-1024.png'));
		image.filename = 'AppIcon-1024.png';
		staged = true;
	} else if (required) {
		throw new Error('A release needs the app icon at ios/AppIcon-1024.png');
	}
	writeFileSync(join(appIconSet, 'Contents.json'), JSON.stringify({images: [image], info: {author: 'xcode', version: 1}}, null, 2) + '\n');
	return staged;
}

export async function stageWatercolorWeb({
	repoDir = defaultRepo,
	iosDir = join(repoDir, 'ios'),
	outDir = join(iosDir, 'Watercolor', 'WebBundle'),
	versionOverride = null,
	buildNumber = process.env.RAPIER_BUILD_NUMBER || '1',
	release = false,
} = {}) {
	const htmlPath = join(repoDir, 'rapier.html');
	if (!existsSync(htmlPath)) {
		throw new Error('Missing built rapier.html at ' + htmlPath + ' (run `node tools/build.mjs` first)');
	}
	const rawHtmlBytes = readFileSync(htmlPath);
	const htmlText = rawHtmlBytes.toString('utf8');
	const pageVersion = extractPageVersion(htmlText);
	const stagedHtmlText = stripExternalPurchaseMarkup(htmlText);
	const htmlBytes = Buffer.from(stagedHtmlText, 'utf8');
	const marketingVersion = versionOverride || pageVersion;
	if (!VERSION_RE.test(marketingVersion)) {
		throw new Error('Invalid marketing version: ' + marketingVersion);
	}
	if (!/^\d+$/.test(String(buildNumber)) || Number(buildNumber) < 1) {
		throw new Error('Invalid build number: ' + buildNumber);
	}

	const appSet = await loadWatercolorAppSet(repoDir);
	const wantedParts = new Set(appSet.parts);
	const partsDir = join(repoDir, 'parts');
	if (!existsSync(partsDir)) {
		throw new Error('Missing parts/ directory at ' + partsDir + ' (run `node tools/build.mjs` first)');
	}

	const swPins = readSwPartPins(repoDir);
	const allPartEntries = readdirSync(partsDir).filter(name => PART_FILE_RE.test(name));
	const stagedParts = [];

	for (const partId of wantedParts) {
		const matches = allPartEntries.filter(name => PART_FILE_RE.exec(name)?.[1] === partId);
		if (matches.length !== 1) {
			throw new Error(`Expected exactly 1 part file in parts/ for '${partId}', found ${matches.length}`);
		}
		const file = matches[0];
		const expectedPrefix = PART_FILE_RE.exec(file)[2];
		const fullPath = join(partsDir, file);
		const bytes = readFileSync(fullPath);
		const digest = sha256Hex(bytes);
		if (digest.slice(0, 16) !== expectedPrefix) {
			throw new Error(`Part file ${file} failed SHA-256 filename prefix check (${digest.slice(0, 16)} !== ${expectedPrefix})`);
		}
		const sri = sha384Base64(bytes);
		const pin = swPins?.get(partId);
		if (pin && (pin.file !== file || pin.bytes !== bytes.length || pin.sri !== sri)) {
			throw new Error(`Part file ${file} disagrees with sw.js pin (${JSON.stringify(pin)})`);
		}
		stagedParts.push({
			id: partId,
			file,
			bytes: bytes.length,
			sha256: digest,
			sri,
			sourcePath: fullPath,
		});
	}

	// Stage optional carried plugin files only if APP_SETS.watercolor explicitly names them.
	const stagedPlugins = [];
	const editorAssetsDir = join(repoDir, 'dist', 'chatgpt', 'editor-assets');
	for (const pluginId of appSet.plugins) {
		const candidate = join(editorAssetsDir, pluginId);
		if (existsSync(candidate) && statSync(candidate).isFile()) {
			const bytes = readFileSync(candidate);
			stagedPlugins.push({
				id: pluginId,
				bytes: bytes.length,
				sha256: sha256Hex(bytes),
				sourcePath: candidate,
			});
		}
	}

	rmSync(outDir, {recursive: true, force: true});
	mkdirSync(join(outDir, 'parts'), {recursive: true});
	if (stagedPlugins.length) mkdirSync(join(outDir, 'plugins'), {recursive: true});

	writeFileSync(join(outDir, 'rapier.html'), htmlBytes);
	for (const part of stagedParts) {
		copyFileSync(part.sourcePath, join(outDir, 'parts', part.file));
	}
	for (const plugin of stagedPlugins) {
		copyFileSync(plugin.sourcePath, join(outDir, 'plugins', plugin.id));
	}

	const notices = [];
	for (const notice of ['LICENSE', 'LICENSE-MIT']) {
		const candidate = existsSync(join(repoDir, notice))
			? join(repoDir, notice)
			: join(repoDir, '..', notice);
		if (existsSync(candidate)) {
			const bytes = readFileSync(candidate);
			copyFileSync(candidate, join(outDir, notice));
			notices.push({file: notice, bytes: bytes.length, sha256: sha256Hex(bytes)});
		}
	}

	// Verify nothing outside APP_SETS.watercolor entered WebBundle/parts.
	for (const stagedName of readdirSync(join(outDir, 'parts'))) {
		const parsed = PART_FILE_RE.exec(stagedName);
		if (!parsed || !wantedParts.has(parsed[1])) {
			throw new Error('Refused unrequested part in WebBundle/parts: ' + stagedName);
		}
	}

	const htmlSha256 = sha256Hex(htmlBytes);
	const manifest = {
		app: 'watercolor',
		bundleId: 'app.watercolor',
		version: pageVersion,
		marketingVersion,
		buildNumber: Number(buildNumber),
		carriedParts: [...wantedParts],
		html: {
			file: 'rapier.html',
			bytes: htmlBytes.length,
			sha256: htmlSha256,
		},
		parts: stagedParts.map(({id, file, bytes, sha256, sri}) => ({id, file, bytes, sha256, sri})),
		plugins: stagedPlugins.map(({id, bytes, sha256}) => ({id, bytes, sha256})),
		notices,
	};
	writeFileSync(join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');

	const xcconfigPath = join(iosDir, 'build-version.xcconfig');
	writeFileSync(
		xcconfigPath,
		'// SPDX-License-Identifier: AGPL-3.0-only\n' +
		'// Generated by node ios/stage-web.mjs from rapier.html.\n' +
		`RAPIER_MARKETING_VERSION = ${marketingVersion}\n` +
		`RAPIER_BUILD_NUMBER = ${buildNumber}\n`,
	);

	const iconStaged = stageAppIconCatalog(iosDir, {required: release});

	const totalBytes = htmlBytes.length +
		stagedParts.reduce((sum, p) => sum + p.bytes, 0) +
		stagedPlugins.reduce((sum, p) => sum + p.bytes, 0) +
		notices.reduce((sum, n) => sum + n.bytes, 0);

	return {...manifest, totalBytes, outDir, xcconfigPath, iconStaged};
}

function parseCli(argv) {
	const opts = {};
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === '--repo') opts.repoDir = resolve(argv[++i]);
		else if (arg === '--out') opts.outDir = resolve(argv[++i]);
		else if (arg === '--version') opts.versionOverride = argv[++i];
		else if (arg === '--build-number') opts.buildNumber = argv[++i];
		else if (arg === '--release') opts.release = true;
		else throw new Error('Unknown option: ' + arg);
	}
	return opts;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const summary = await stageWatercolorWeb(parseCli(process.argv.slice(2)));
	console.log(JSON.stringify({
		app: summary.app,
		version: summary.version,
		marketingVersion: summary.marketingVersion,
		buildNumber: summary.buildNumber,
		carriedParts: summary.carriedParts,
		htmlBytes: summary.html.bytes,
		partCount: summary.parts.length,
		pluginCount: summary.plugins.length,
		totalBytes: summary.totalBytes,
		iconStaged: summary.iconStaged,
	}));
}
