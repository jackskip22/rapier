// SPDX-License-Identifier: AGPL-3.0-only
import {readFileSync} from 'node:fs';
import {resolve, dirname, extname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {inflateRawSync} from 'node:zlib';
import vm from 'node:vm';
import acorn from '../agent/vendor/acorn.mjs';
import {formatColorRun} from '../spec/md-marks.mjs';
import {unpackGroup} from './packed-group.mjs';
import {welcomeMarkdown} from './seo-page.mjs';
import {VERSION} from '../version.mjs';

export function zipEntry(bytes, name) {
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	let end = bytes.length - 22;
	while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end--;
	if (end < 0) throw new Error('not a zip archive');
	let at = view.getUint32(end + 16, true);
	const count = view.getUint16(end + 10, true);
	for (let i = 0; i < count; i++) {
		if (view.getUint32(at, true) !== 0x02014b50) throw new Error('damaged zip directory');
		const method = view.getUint16(at + 10, true), size = view.getUint32(at + 20, true);
		const nameLength = view.getUint16(at + 28, true), extra = view.getUint16(at + 30, true), comment = view.getUint16(at + 32, true);
		const local = view.getUint32(at + 42, true);
		const entry = bytes.subarray(at + 46, at + 46 + nameLength).toString('utf8');
		if (entry === name) {
			const data = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
			const raw = bytes.subarray(data, data + size);
			if (method === 0) return Buffer.from(raw);
			if (method === 8) return inflateRawSync(raw);
			throw new Error(name + ': unsupported zip method ' + method);
		}
		at += 46 + nameLength + extra + comment;
	}
	return null;
}

export function pageOf(path) {
	const bytes = readFileSync(path);
	const kind = extname(path).toLowerCase();
	if (kind !== '.apk' && kind !== '.aab') return bytes.toString('utf8');
	const name = kind === '.aab' ? 'base/assets/rapier.html' : 'assets/rapier.html';
	const html = zipEntry(bytes, name);
	if (!html) throw new Error(path + ' carries no rapier.html');
	return html.toString('utf8');
}

function editorRuntime(html) {
	for (const tag of html.matchAll(/<script\b[^>]*\bid="rapier-editor-runtime"[^>]*>([\s\S]*?)<\/script>/gi)) {
		const {bytes} = unpackGroup(tag[1]);
		for (const span of tag[1].matchAll(/\/\* RAPIER_VENDOR_SPAN (\S+) offset=(\d+) bytes=(\d+) \*\//g)) {
			if (span[1] === 'rapier-editor.js') return bytes.subarray(Number(span[2]), Number(span[2]) + Number(span[3])).toString('utf8');
		}
	}
	return null;
}

function bindingNames(pattern) {
	if (!pattern) return [];
	if (pattern.type === 'Identifier') return [pattern.name];
	if (pattern.type === 'RestElement') return bindingNames(pattern.argument);
	if (pattern.type === 'AssignmentPattern') return bindingNames(pattern.left);
	if (pattern.type === 'ArrayPattern') return pattern.elements.flatMap(bindingNames);
	if (pattern.type === 'ObjectPattern') return pattern.properties.flatMap(property =>
		bindingNames(property.type === 'RestElement' ? property.argument : property.value));
	return [];
}

export function packedWelcome(code, version) {
	const at = code.search(/["'`]## rapier/);
	if (at < 0) return null;
	let found = null, scopes = [];
	(function walk(node, parents = []) {
		if (!node || typeof node.type !== 'string') return;
		if (node.type === 'FunctionDeclaration' && node.start < at && node.end > at) {
			found = node;
			scopes = parents.filter(parent => parent.type === 'Program' || parent.type === 'BlockStatement');
		}
		for (const [key, value] of Object.entries(node)) {
			if (key === 'start' || key === 'end') continue;
			if (Array.isArray(value)) value.forEach(child => walk(child, [...parents, node]));
			else if (value && typeof value === 'object') walk(value, [...parents, node]);
		}
	})(acorn.parse(code, {ecmaVersion: 'latest'}));
	if (!found) return null;
	const owners = Object.assign(Object.create(null), {formatColorRun});
	const context = Object.create(null);
	for (const scope of scopes) for (const statement of scope.body) {
		if (statement.type === 'FunctionDeclaration') delete context[statement.id.name];
		if (statement.type !== 'VariableDeclaration') continue;
		for (const declaration of statement.declarations) {
			for (const name of bindingNames(declaration.id)) delete context[name];
			const owner = declaration.init;
			if (declaration.id.type !== 'ObjectPattern' || owner?.type !== 'MemberExpression' || owner.computed ||
				owner.object.type !== 'Identifier' || owner.object.name !== 'globalThis' ||
				owner.property.type !== 'Identifier' || owner.property.name !== 'RapierMarkdownSpec') continue;
			for (const property of declaration.id.properties) {
				if (property.type !== 'Property' || property.computed || property.key.type !== 'Identifier' ||
					property.value.type !== 'Identifier' || !Object.hasOwn(owners, property.key.name)) continue;
				context[property.value.name] = owners[property.key.name];
			}
		}
	}
	context.document = {querySelector: selector => selector === 'meta[name="rapier-version"]' ? {content: version} : null};
	context.btoa = btoa;
	const body = code.slice(found.start, found.end);
	return vm.runInNewContext(body + '\n' + found.id.name + '()', context, {timeout: 5000});
}

export function checkWelcome(root, path, {noWelcome = false} = {}) {
	const engine = readFileSync(resolve(root, 'editor/engine.js'), 'utf8');
	const html = pageOf(path);
	const problems = [];
	const metas = [...html.matchAll(/<meta name="rapier-version" content="([^"]+)">/g)].map(match => match[1]);
	if (metas.length !== 1 || metas[0] !== VERSION) problems.push('the page is version ' + (metas.join(', ') || 'none') + ', this tree is ' + VERSION);
	const code = editorRuntime(html);
	if (!code) problems.push('the page carries no packed editor runtime');
	else {
		let shipped = null;
		try { shipped = packedWelcome(code, metas[0] || ''); }
		catch (error) { problems.push('the packed welcome could not be run: ' + error.message); }
		if (noWelcome) {
			if (shipped != null && !problems.length) problems.push('the Watercolor page carries a welcome document it must not');
		} else if (shipped == null && !problems.length) problems.push('the packed editor carries no welcome');
		else if (typeof shipped === 'string' && shipped !== welcomeMarkdown(engine)) {
			const want = welcomeMarkdown(engine).split('\n'), got = shipped.split('\n');
			const line = want.findIndex((text, i) => text !== got[i]);
			problems.push('the packed welcome is not this tree\'s welcome (first difference at line ' + (line + 1) + ': ' + JSON.stringify(String(got[line] ?? '').slice(0, 80)) + ')');
		}
	}
	return problems;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const args = process.argv.slice(2);
	const noWelcome = args.includes('--no-welcome');
	const rest = args.filter(arg => arg !== '--no-welcome');
	const root = resolve(rest[0] || resolve(dirname(fileURLToPath(import.meta.url)), '..'));
	const paths = rest.slice(1).length ? rest.slice(1) : ['rapier.html'];
	let failed = false;
	for (const path of paths) {
		const problems = checkWelcome(root, resolve(root, path), {noWelcome});
		if (problems.length) { failed = true; console.error('FAIL ' + path + ': ' + problems.join('; ')); }
		else console.log('PASS ' + path + (noWelcome ? ': version matches (' + VERSION + ') and no welcome carried' : ': the welcome is this tree\'s (' + VERSION + ')'));
	}
	process.exitCode = failed ? 1 : 0;
}
