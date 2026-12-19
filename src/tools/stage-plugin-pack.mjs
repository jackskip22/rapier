// SPDX-License-Identifier: AGPL-3.0-only
import {createHash} from 'node:crypto';
import {mkdir, readFile, readdir, rename, rm, writeFile} from 'node:fs/promises';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {mermaidResourceFiles} from './mermaid-resources.mjs';
import {fontSubsetResourceFiles} from './font-subset-resources.mjs';
import {PLUGIN_ORIGIN, CDN_ORIGIN, GALLERY_ORIGIN} from '../version.mjs';
import {unobservedBuildIO} from './build-reuse.mjs';
import {heicResources} from './heic-resources.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export {PLUGIN_ORIGIN, CDN_ORIGIN, GALLERY_ORIGIN};
const MAIN_ORIGIN = 'https://cdn.jsdelivr.net/gh/jackskip22/rapier-plugins@main/';
const OCR_UPSTREAM = {
	runtime: 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.30.0/dist/ort.wasm.bundle.min.mjs',
	wasm: 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.30.0/dist/ort-wasm-simd-threaded.wasm',
	detector: 'https://cdn.jsdelivr.net/npm/@arcships/light-ocr-model-ppocrv6-tiny@0.1.0/bundle/det/inference.onnx',
	recogniser: 'https://cdn.jsdelivr.net/npm/@arcships/light-ocr-model-ppocrv6-tiny@0.1.0/bundle/rec/inference.onnx',
	dictionary: 'https://cdn.jsdelivr.net/npm/@arcships/light-ocr-model-ppocrv6-tiny@0.1.0/bundle/rec/dictionary.json',
	licence: 'https://cdn.jsdelivr.net/npm/@arcships/light-ocr-model-ppocrv6-tiny@0.1.0/LICENSE',
	notice: 'https://cdn.jsdelivr.net/npm/@arcships/light-ocr-model-ppocrv6-tiny@0.1.0/bundle/LICENSES/MODEL-NOTICE.md',
};

function bundlePin(loader, key, versionName) {
	const version = new RegExp(versionName + " = '([^']+)'").exec(loader)?.[1];
	const block = new RegExp("key: '" + key + "'[\\s\\S]*?bytes: (\\d+),[\\s\\S]*?sri: '([^']+)'[\\s\\S]*?url: '([^']+)'").exec(loader);
	if (!version || !block) throw new Error('the ' + key + ' pin is not readable in shell/plugin-loader.js');
	return {id: 'rapier-' + key, url: block[3], version, sri: block[2], bytes: Number(block[1])};
}

function pdfFiles(pins, version, root) {
	if (pins.version !== version) throw new Error('interchange/pdf-pins.json is not the pinned pdfjs-dist version');
	return pins.files.map(([path, bytes, sri]) => ({id: 'rapier-pdf-' + path.replaceAll('/', '-').replace(/-[0-9a-f]{16}(?=\.mjs$)/, ''),
		plugin: 'pdf', hostFile: 'pdfjs-dist-' + pins.version + '/' + path,
		url: PLUGIN_ORIGIN + 'pdfjs-dist-' + pins.version + '/' + path,
		...(path === pins.reader ? {path: join(root, 'interchange/pdf-reader.mjs')}
			: {upstreamUrl: 'https://cdn.jsdelivr.net/npm/pdfjs-dist@' + pins.version + '/' + path}),
		sri, bytes}));
}

export async function pluginPackFiles({root = ROOT, loader = null} = {}) {
	loader ??= await readFile(join(root, 'shell/plugin-loader.js'), 'utf8');
	const {OCR_FILES} = await import(pathToFileURL(join(root, 'images/ocr.mjs')).href);
	const {LETTER_SETS} = await import(pathToFileURL(join(root, 'draw/letters.mjs')).href);
	const {BORDER_PINS, ELEMENT_PINS, LETTERSET_PINS = []} = await import(pathToFileURL(join(root, 'presets/pins.mjs')).href);
	const ornamentsAt = /const RAPIER_ORNAMENTS_URL = '([^']+)'/.exec(await readFile(join(root, 'editor/composer.js'), 'utf8'))?.[1];
	if (ornamentsAt !== PLUGIN_ORIGIN) throw new Error('Starters ornament address disagrees with the resource owner');
	const {PDF_JS_VERSION} = await import(pathToFileURL(join(root, 'interchange/pdf-resources.mjs')).href);
	const lettersAt = /const RAPIER_DRAW_LETTERS_URL = '([^']+)'/.exec(await readFile(join(root, 'draw/draw.js'), 'utf8'))?.[1];
	if (lettersAt !== PLUGIN_ORIGIN + 'letters/') throw new Error('Draw letter-set address disagrees with the resource owner');
	const math = bundlePin(loader, 'math', 'MATH_VERSION');
	math.path = join(root, 'shell/vendor', 'rapier-math-' + math.version + '.js');
	math.plugin = 'math'; math.hostFile = 'rapier-math-' + math.version + '.js';
	math.manifestUrl = PLUGIN_ORIGIN + 'math/' + math.hostFile;
	const host = plugin => file => ({...file, plugin, hostFile: file.file.split('/').pop()});
	return [math, ...mermaidResourceFiles(root).map(host('diagrams')), ...fontSubsetResourceFiles(root).map(host('font-subset')),
		...OCR_FILES.map(file => ({id: 'rapier-ocr-' + file.name, plugin: 'ocr', hostFile: file.flat, url: file.url, sri: file.sri, bytes: file.bytes,
			...(OCR_UPSTREAM[file.name] ? {upstreamUrl: OCR_UPSTREAM[file.name]} : {}),
			...(file.path ? {path: join(root, file.path)} : {})})),
		...(await heicResources({root})),
		...LETTER_SETS.map(set => ({id: 'rapier-letters-' + set.id, plugin: 'letters', hostFile: 'letters-' + set.id + '.json',
			url: lettersAt + set.id + '.json', path: join(root, 'draw/letters', set.id + '.json'), sri: set.sha384, bytes: set.bytes})),
		...BORDER_PINS.map(pin => ({id: 'rapier-templates-' + pin.id, plugin: 'templates', hostFile: 'templates-' + pin.id + '.json.gz',
			url: ornamentsAt + 'templates/' + pin.id + '.json.gz', path: join(root, 'draw/templates', pin.id + '.json.gz'), sri: pin.zsha384, bytes: pin.zbytes})),
		...ELEMENT_PINS.map(pin => ({id: 'rapier-elements-' + pin.id, plugin: 'elements', hostFile: 'elements-' + pin.id + '.json.gz',
			url: ornamentsAt + 'elements/' + pin.id + '.json.gz', path: join(root, 'draw/elements', pin.id + '.json.gz'), sri: pin.zsha384, bytes: pin.zbytes})),
		...LETTERSET_PINS.map(pin => ({id: 'rapier-lettersets-' + pin.id, plugin: 'lettersets', hostFile: 'lettersets-' + pin.id + '.json.gz',
			url: ornamentsAt + 'lettersets/' + pin.id + '.json.gz', path: join(root, 'draw', pin.file + '.gz'), sri: pin.zsha384, bytes: pin.zbytes})),
		...pdfFiles(JSON.parse(await readFile(join(root, 'interchange/pdf-pins.json'), 'utf8')), PDF_JS_VERSION, root)];
}

const sha384 = bytes => createHash('sha384').update(bytes).digest('base64');
const exact = (file, bytes) => sha384(bytes) === file.sri && (file.bytes == null || bytes.length === file.bytes);

export async function readPluginFile(file, path) {
  const local = file.path ? await readFile(file.path) : null;
  return unobservedBuildIO(async () => {
	if (local && !exact(file, local)) throw new Error('plugin pack: local source is not the pinned file: ' + file.path);
	const held = path ? await readFile(path).catch(() => null) : null;
	if (held && exact(file, held)) return {bytes: held, fetched: false};
	const cached = !local && file.id ? await readFile(join(ROOT, 'dist/plugin-cache', file.id)).catch(() => null) : null;
	if (cached && exact(file, cached)) {
		if (path) {
			const part = path + '.' + process.pid + '.part';
			await mkdir(dirname(path), {recursive: true});
			await writeFile(part, cached);
			await rename(part, path);
		}
		return {bytes: cached, fetched: false};
	}
	let response = file.path ? null : await fetch(file.url, {redirect: 'follow'});
	if (response?.status === 404 && file.upstreamUrl) response = await fetch(file.upstreamUrl, {redirect: 'follow'});
	if (response?.status === 404 && file.url?.startsWith(PLUGIN_ORIGIN)) {
		const sub = file.url.slice(PLUGIN_ORIGIN.length);
		response = await fetch(MAIN_ORIGIN + (sub.includes('/') ? sub : 'plugins/' + sub), {redirect: 'follow'});
	}
	if (response && !response.ok) throw new Error('plugin pack: HTTP ' + response.status + ' for ' + file.url);
	const bytes = response ? Buffer.from(await response.arrayBuffer()) : local;
	if (!exact(file, bytes)) {
		if (path) await rm(path, {force: true});
		throw new Error('plugin pack: ' + (file.url || file.path) + ' is not the pinned file (SHA-384 ' + sha384(bytes) + ', ' + bytes.length + ' bytes); refused, nothing written');
	}
	if (path) {
		const part = path + '.' + process.pid + '.part';
		await mkdir(dirname(path), {recursive: true});
		await writeFile(part, bytes);
		await rename(part, path);
	}
	return {bytes, fetched: true};
  });
}

export async function stagePluginPack(out, {plugins = null} = {}) {
	const all = await pluginPackFiles();
	const files = Array.isArray(plugins) ? all.filter(file => plugins.includes(file.plugin)) : all;
	await mkdir(out, {recursive: true});
	const wanted = new Set(files.map(file => file.id));
	for (const name of await readdir(out)) if (!wanted.has(name)) await rm(join(out, name), {force: true});
	let fetched = 0, total = 0;
	for (const file of files) {
		const result = await readPluginFile(file, join(out, file.id));
		fetched += Number(result.fetched); total += result.bytes.length;
	}
	return {files: files.length, fetched, bytes: total};
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const out = process.argv[2];
	if (!out) { console.error('usage: node tools/stage-plugin-pack.mjs <out-dir>'); process.exit(2); }
	stagePluginPack(resolve(out)).then(r => console.log('plugin pack: ' + r.files + ' files, ' + r.bytes + ' bytes, ' + r.fetched + ' fetched and verified'),
		error => { console.error(String(error && error.message || error)); process.exit(1); });
}
