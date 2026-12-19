#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
import {existsSync, readdirSync, readFileSync, statSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {gunzipSync, brotliDecompressSync} from 'node:zlib';
import {fileURLToPath} from 'node:url';
import {IOS_FORBIDDEN_PLATFORM_MARKERS, NATIVE_ONLY_FILES, NATIVE_ONLY_MARKERS} from './native-only.mjs';
import {unpackGroup} from './packed-group.mjs';

const GROUP_RE = /\/\* RAPIER_VENDOR_GROUP bytes=\d+ (?:encoding=([a-z0-9-]+)|stored=)[^*]*\*\/\n([\s\S]*?)\n\/\* RAPIER_VENDOR_SPANS_END \*\//g;

const squeeze = text => String(text).replace(/\s+/g, '');

export function decodeBundleCorpus(targetPath) {
	const abs = resolve(targetPath);
	const files = [];
	if (statSync(abs).isDirectory()) {
		for (const name of readdirSync(abs)) {
			if (name.endsWith('.html') || name.endsWith('.js') || name.endsWith('.txt')) files.push(join(abs, name));
		}
		const partsDir = join(abs, 'parts');
		if (existsSync(partsDir)) {
			for (const name of readdirSync(partsDir)) files.push(join(partsDir, name));
		}
		const besideParts = resolve(abs, 'parts');
		if (besideParts !== partsDir && existsSync(besideParts)) {
			for (const name of readdirSync(besideParts)) files.push(join(besideParts, name));
		}
	} else {
		files.push(abs);
		const partsDir = join(resolve(abs, '..'), 'parts');
		if (existsSync(partsDir)) {
			for (const name of readdirSync(partsDir)) files.push(join(partsDir, name));
		}
	}
	const chunks = [];
	for (const file of files) {
		if (!statSync(file).isFile()) continue;
		const raw = readFileSync(file, 'utf8');
		chunks.push(raw);
		let m;
		GROUP_RE.lastIndex = 0;
		while ((m = GROUP_RE.exec(raw)) !== null) {
			try { chunks.push(unpackGroup(m[0]).bytes.toString('utf8')); continue; } catch {}
			const enc = m[1];
			const payloadLine = m[2].split('\n')[0].trim();
			try {
				const buf = Buffer.from(payloadLine, 'base64');
				if (enc === 'brotli') chunks.push(brotliDecompressSync(buf).toString('utf8'));
				else if (enc === 'gzip') chunks.push(gunzipSync(buf).toString('utf8'));
			} catch {}
		}
	}
	return chunks.join('\n');
}

export function checkNativeOnlyWeb(targetPath) {
	const corpus = squeeze(decodeBundleCorpus(targetPath));
	const leaked = NATIVE_ONLY_MARKERS.filter(row => corpus.includes(squeeze(row.marker)));
	if (leaked.length) {
		throw new Error('website build holds native-only code: ' + leaked.map(r => r.file).join(', '));
	}
	return {checked: NATIVE_ONLY_MARKERS.length};
}

export function checkNativeOnlyPublic(publicRoot) {
	const abs = resolve(publicRoot);
	const leaked = [];
	for (const row of NATIVE_ONLY_MARKERS) {
		const srcFile = join(abs, 'src', row.file);
		if (existsSync(srcFile) && squeeze(readFileSync(srcFile, 'utf8')).includes(squeeze(row.marker))) leaked.push('src/' + row.file);
	}
	const plugins = [];
	const walk = dir => { if (existsSync(join(abs, dir))) for (const name of readdirSync(join(abs, dir))) {
		const rel = dir + '/' + name; if (statSync(join(abs, rel)).isDirectory()) walk(rel); else if (name.endsWith('.js')) plugins.push(rel); } };
	walk('site/plugins');
	for (const page of ['rapier.html', 'site/rapier.html', 'rapier-reader.html', 'site/rapier-reader.html', ...plugins]) {
		const p = join(abs, page);
		if (existsSync(p)) {
			const corpus = squeeze(decodeBundleCorpus(p));
			for (const row of NATIVE_ONLY_MARKERS) {
				if (corpus.includes(squeeze(row.marker))) leaked.push(page + ':' + row.file);
			}
		}
	}
	if (leaked.length) {
		throw new Error('public stage holds native-only code: ' + [...new Set(leaked)].join(', '));
	}
	return {files: NATIVE_ONLY_FILES.length, checked: NATIVE_ONLY_MARKERS.length};
}

export function listIosPlatformCode(targetPath) {
	const corpus = squeeze(decodeBundleCorpus(targetPath));
	return IOS_FORBIDDEN_PLATFORM_MARKERS.filter(row => corpus.includes(squeeze(row.marker)));
}

export function checkIosPlatformFree(targetPath) {
	const remaining = listIosPlatformCode(targetPath);
	if (remaining.length) {
		throw new Error('iOS build holds non-iOS platform code: ' + remaining.map(r => `${r.category}:${r.label}`).join(', '));
	}
	return {checked: IOS_FORBIDDEN_PLATFORM_MARKERS.length, remaining: []};
}

export function checkNativeOnlyApp(targetPath, {ios = false} = {}) {
	const corpus = squeeze(decodeBundleCorpus(targetPath));
	const required = NATIVE_ONLY_MARKERS.filter(row => row.bundled && !(ios && row.iosCarried));
	const missing = required.filter(row => !corpus.includes(squeeze(row.marker)));
	if (missing.length) {
		throw new Error('app build lacks native-only code: ' + missing.map(r => r.file).join(', '));
	}
	return {present: required.length};
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const mode = process.argv[2];
	const target = process.argv[3];
	if (!mode || !target) {
		console.error('Usage: node tools/check-native-only.mjs <--web|--public|--app|--ios|--ios-rapier> <path>');
		process.exit(1);
	}
	if (mode === '--web') {
		const r = checkNativeOnlyWeb(target);
		console.log(`native-only web check passed (${r.checked} markers absent)`);
	} else if (mode === '--public') {
		const r = checkNativeOnlyPublic(target);
		console.log(`native-only public check passed (${r.checked} markers absent)`);
	} else if (mode === '--app' || mode === '--ios') {
		const r = checkNativeOnlyApp(target, {ios: mode === '--ios'});
		console.log(`native-only app check passed (${r.present} markers present)`);
	} else if (mode === '--ios-rapier') {
		const app = checkNativeOnlyApp(target, {ios: false});
		const clean = checkIosPlatformFree(target);
		console.log(`ios-rapier check passed (${app.present} native markers present, ${clean.checked} non-iOS platform markers absent, remaining=${clean.remaining.length})`);
	} else {
		throw new Error('Unknown mode: ' + mode);
	}
}
