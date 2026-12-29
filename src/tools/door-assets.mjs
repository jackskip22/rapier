// SPDX-License-Identifier: AGPL-3.0-only
import {readFile, readdir, rm} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {unobservedBuildIO} from './build-reuse.mjs';
import {atomicWriteFile} from './build-cache.mjs';
import {join} from 'node:path';
import {DOORS, GUIDES, doorAssetPath, doorPage, llmsTxt, robotsTxt} from '../door-worker.js';
import {guideSection} from './seo-page.mjs';
import {firstScreenElement} from './first-screen-record.mjs';

export const DOOR_ASSET_NAMES = Object.freeze(Object.keys(DOORS).map(path => doorAssetPath(path).slice(1)));
export const GUIDE_ASSET_NAMES = Object.freeze(Object.keys(GUIDES).map(path => doorAssetPath(path).slice(1)));

export async function writeSiteSurfaces(directory) {
	await Promise.all([
		atomicWriteFile(join(directory, 'robots.txt'), robotsTxt()),
		atomicWriteFile(join(directory, 'llms.txt'), llmsTxt()),
	]);
	return ['robots.txt', 'llms.txt'];
}

export async function readGuides(docs, transform = text => text) {
	return Object.fromEntries(await Promise.all(Object.entries(GUIDES).map(async ([path, guide]) =>
		[path, transform(await readFile(join(docs, guide.file), 'utf8'), guide.file)])));
}

async function removeDoorAssets(directory, keep = []) {
	await unobservedBuildIO(async () => {
		const runtimes = (await readdir(directory)).filter(name => SITE_RUNTIME_FILE.test(name) && !keep.includes(name));
		await Promise.all(['index.html', ...DOOR_ASSET_NAMES, ...GUIDE_ASSET_NAMES, ...runtimes].map(name => rm(join(directory, name), {force: true})));
	});
}

export const SITE_RUNTIME_GROUPS = Object.freeze([
	Object.freeze(['lib-markdownit', 'lib-gpu-lexer', 'rapier-editor-runtime']),
	Object.freeze(['rapier-jxl-worker']),
]);
export const SITE_RUNTIME_FILE = /^rapier-editor-[0-9a-f]{16}\.txt$/;
const RUNTIME_META = /<meta name="rapier-runtime-file" content="(rapier-editor-[0-9a-f]{16}\.txt) (sha384-[A-Za-z0-9+/=]+) ([a-z -]+)">\n/g;
export function siteRuntimePins(text) {
	return [...String(text).matchAll(RUNTIME_META)].map(match => ({file: match[1], integrity: match[2]}));
}
export function siteRuntimeFiles(text) { return siteRuntimePins(text).map(pin => pin.file); }
export function splitSitePage(text) {
	if (siteRuntimePins(text).length) throw new Error('The site page is already split');
	let page = text, metas = '';
	const files = [];
	for (const ids of SITE_RUNTIME_GROUPS) {
		let body = '';
		for (const id of ids) {
			const element = new RegExp('<script type="(?:application/rapier-runtime|application/rapier-jxl-worker|text/rapier-vendor)" id="' + id + '">[^<]*</script>\n', 'g');
			const found = page.match(element);
			if (found?.length !== 1) throw new Error('The site page needs exactly one ' + id + ' element');
			body += found[0];
			page = page.replace(element, '');
		}
		const bytes = Buffer.from(body);
		const name = 'rapier-editor-' + createHash('sha256').update(bytes).digest('hex').slice(0, 16) + '.txt';
		metas += '<meta name="rapier-runtime-file" content="' + name + ' sha384-' + createHash('sha384').update(bytes).digest('base64') + ' ' + ids.join(' ') + '">\n';
		files.push({name, bytes});
	}
	const charset = '<meta charset="UTF-8">\n';
	if (page.split(charset).length !== 2) throw new Error('The site page needs its one charset');
	page = page.replace(charset, () => charset + metas);
	return {page, files};
}

export async function writeDoorAssets(directory, page, guides = null, firstScreen = null, {transformPage = null} = {}) {
	let bytes = page instanceof Uint8Array ? page : new Uint8Array(page), runtimes = null;
	{
		const text = new TextDecoder().decode(bytes), named = siteRuntimeFiles(text);
		if (named.length) runtimes = named.map(name => ({name, bytes: null}));
		else {
			const split = splitSitePage(text);
			bytes = new TextEncoder().encode(split.page);
			runtimes = split.files;
		}
	}
	const produced = [];
	const sitePage = async (body, path, rel) => {
		let text = new TextDecoder().decode(body);
		{
			const anchor = text.indexOf('<div id="rapier-first-screen"></div>'), start = text.lastIndexOf('<template id="rapier-first-early" ', anchor);
			if (start >= 0 && text.slice(start, anchor).endsWith('</template>')) text = text.slice(0, start) + text.slice(anchor);
		}
		const early = firstScreen?.paths?.[path];
		if (early) {
			const slot = '<div id="rapier-first-screen"></div>';
			const version = /<meta name="rapier-version" content="([^"]+)">/.exec(text)?.[1];
			if (text.split(slot).length !== 2 || !version) throw new Error('The site page needs its first-screen anchor and version');
			text = text.replace(slot, () => firstScreenElement(early, version) + slot);
		}
		return transformPage ? transformPage(rel, text) : text;
	};
	for (const path of Object.keys(DOORS)) {
		const body = doorPage(bytes, path);
		if (body === bytes) continue;
		const rel = doorAssetPath(path).slice(1);
		produced.push([rel, await sitePage(body, path, rel), path]);
	}
	if (guides) for (const path of Object.keys(GUIDES)) {
		const body = doorPage(bytes, path, guideSection(guides[path], path));
		if (body !== bytes) {
			const rel = doorAssetPath(path).slice(1);
			produced.push([rel, await sitePage(body, path, rel), path]);
		}
	}
	if (produced.length !== DOOR_ASSET_NAMES.length + (guides ? GUIDE_ASSET_NAMES.length : 0)) {
		await removeDoorAssets(directory, runtimes.map(runtime => runtime.name));
		return [];
	}
	const indexBody = await sitePage(bytes, '/', 'index.html');
	try {
		await Promise.all([
			...runtimes.filter(runtime => runtime.bytes).map(runtime => atomicWriteFile(join(directory, runtime.name), runtime.bytes)),
			...produced.map(([name, body]) => atomicWriteFile(join(directory, name), body)),
			atomicWriteFile(join(directory, 'index.html'), indexBody),
		]);
		const keepRuntimes = runtimes.map(runtime => runtime.name);
		await unobservedBuildIO(async () => {
			const obsolete = (await readdir(directory)).filter(name => SITE_RUNTIME_FILE.test(name) && !keepRuntimes.includes(name));
			await Promise.all(obsolete.map(name => rm(join(directory, name), {force: true})));
		});
	} catch (error) {
		await removeDoorAssets(directory);
		throw error;
	}
	const out = produced.map(([name]) => name);
	const hashes = {'/': createHash('sha256').update(indexBody).digest('hex')};
	for (const [, body, path] of produced) if (Object.hasOwn(DOORS, path)) hashes[path] = createHash('sha256').update(body).digest('hex');
	out.hashes = hashes;
	return out;
}
