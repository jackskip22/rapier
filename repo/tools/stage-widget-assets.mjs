import {readFile, mkdir, writeFile, rm} from 'node:fs/promises';
import {dirname, resolve, relative, sep} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {createRequire} from 'node:module';
import {isDeepStrictEqual} from 'node:util';
import acorn from '../agent/vendor/acorn.mjs';
const {minify} = createRequire(import.meta.url)('./vendor/terser/bundle.min.js');
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function syntax(node) {
	if (Array.isArray(node)) return node.map(syntax);
	if (!node || typeof node !== 'object' || node instanceof RegExp) return node;
	const result = Object.fromEntries(Object.entries(node).filter(([key]) => !['start', 'end'].includes(key) && !(key === 'raw' && node.type === 'Literal')).map(([key, value]) => [key, syntax(value)]));
	if (node.regex) result.regex.flags = [...node.regex.flags].sort().join('');
	if (node.type === 'Property' && !node.computed && node.key.type === 'Literal') result.key.value = String(node.key.value);
	return result;
}
export async function compactWidgetModule(source, name) {
	const parse = text => acorn.parse(text, {ecmaVersion: 'latest', sourceType: 'module'});
	const {code} = await minify(source, {
		ecma: 2022, module: true, compress: false, mangle: false,
		format: {ascii_only: name === 'agent/vendor/markdown-plugins.mjs', keep_quoted_props: true, comments: /^!|@preserve|@license|@cc_on|SPDX-License-Identifier|\bcopyright\b/i},
	});
	if (!isDeepStrictEqual(syntax(parse(source)), syntax(parse(code)))) throw new Error('Widget module changed beyond formatting: ' + name);
	return code + '\n';
}
export async function widgetAssetGraph() {
	const modules = new Map();
	const visit = async name => {
		if (!/^(?:(?:notes|spec)\/.+\.mjs|images\/(?:crc32|limits)\.mjs|presets\/record\.mjs|shell\/native-transport\.mjs|shell\/worker-execution\.mjs|kit\/ledger\/[a-z-]+\.mjs|editor\/source-facts\.mjs|agent\/(?:diff|will)\.mjs|agent\/vendor\/(?:markdown-runtime|markdown-plugins)\.mjs|math\/(?:markdown-rules|delimiters)\.mjs|packages\/rapier-diff\/(?:index|diff|structure|tokens|matching|walk|moves|concerns|merge|restore)\.mjs|kit\/render-work\.mjs|kit\/json-depth\.mjs|kit\/limits\.mjs)$/.test(name) || name.includes('..')) throw new Error('Widget module outside its packaged owners: ' + name);
		if (modules.has(name)) return;
		const text = await readFile(resolve(root, name), 'utf8'); modules.set(name, text);
		const ast = acorn.parse(text, {ecmaVersion: 'latest', sourceType: 'module'}), dependencies = [];
		const walk = node => {
			if (!node || typeof node !== 'object') return;
			if ((node.type === 'ImportDeclaration' || node.type === 'ExportNamedDeclaration' || node.type === 'ExportAllDeclaration') && node.source) dependencies.push(node.source.value);
			if (node.type === 'ImportExpression') {
				if (node.source.type !== 'Literal' || typeof node.source.value !== 'string') throw new Error('Widget has an unpackageable dynamic import: ' + name);
				dependencies.push(node.source.value);
			}
			for (const value of Object.values(node)) if (Array.isArray(value)) value.forEach(walk); else if (value && typeof value === 'object') walk(value);
		};
		walk(ast);
		for (const dependency of dependencies) {
			if (!dependency.startsWith('.')) throw new Error('Widget dependency is not an offline local module: ' + dependency);
			await visit(relative(root, resolve(root, dirname(name), dependency)).split(sep).join('/'));
		}
	};
	await visit('notes/widget-runtime.mjs');
	return modules;
}
export async function stageWidgetAssets(output) {
	const target = resolve(output);
	if (!target.endsWith(sep + 'rapier-widget-assets') || target === root || root.startsWith(target + sep)) throw new Error('Unsafe widget staging target');
	const modules = await widgetAssetGraph();
	const compact = new Map(await Promise.all([...modules].map(async ([name, text]) => [name, await compactWidgetModule(text, name)])));
	await rm(target, {recursive: true, force: true}); await mkdir(target, {recursive: true});
	await writeFile(resolve(target, 'widget.html'), await readFile(resolve(root, 'android/widget.html')));
	for (const [name, text] of compact) { const file = resolve(target, name); await mkdir(dirname(file), {recursive: true}); await writeFile(file, text); }
	return {modules: modules.size, sourceBytes: [...modules.values()].reduce((n, text) => n + Buffer.byteLength(text), 0), bytes: [...compact.values()].reduce((n, text) => n + Buffer.byteLength(text), 0)};
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
	if (process.argv.length !== 3) throw new Error('Usage: node tools/stage-widget-assets.mjs <dedicated-generated-output>');
	console.log(JSON.stringify(await stageWidgetAssets(process.argv[2])));
}
