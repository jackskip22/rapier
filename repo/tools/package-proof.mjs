// SPDX-License-Identifier: AGPL-3.0-only
import {execFileSync} from 'node:child_process';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';

const childEnv = {...process.env};
delete childEnv.NODE_USE_ENV_PROXY;
const node = (args, cwd) => execFileSync(process.execPath, args, {cwd, env: childEnv, encoding: 'buffer', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'pipe']});
const SAMPLE = '# Proof\n\nA *paragraph* with **marks**, a [link](https://rapier.website) and `code`.\n\n- one\n- two\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n\n```js\nconst x = 1;\n```\n';

async function exportsOf(dir) {
	const pkg = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8')), files = new Set();
	const visit = value => typeof value === 'string' ? (/\.m?js$/.test(value) && files.add(value)) : value && Object.values(value).forEach(visit);
	visit(pkg.exports);
	const names = {};
	for (const file of [...files].sort()) {
		const script = 'import(' + JSON.stringify(pathToFileURL(join(dir, file)).href) + ').then(m => process.stdout.write(JSON.stringify(Object.keys(m).sort())))';
		names[file] = node(['--input-type=module', '-e', script], dir).toString('utf8');
	}
	return names;
}

async function job(name, dir) {
	if (name === 'rapier-html') {
		const work = await mkdtemp(join(tmpdir(), 'rapier-html-proof-'));
		try {
			await writeFile(join(work, 'proof.md'), SAMPLE);
			node([join(dir, 'dist/cli.mjs'), 'proof.md'], work);
			return await readFile(join(work, 'proof.rapier.html'));
		} finally { await rm(work, {recursive: true, force: true}); }
	}
	if (name === 'rapier-markdown-kit') {
		const doc = SAMPLE + '\n<!-- will/1 keep: proof -->\nKept.\n<!-- /will -->\n\n![a][p]\n\n[p]: data:image/svg+xml;base64,PHN2Zy8+\n';
		const script = 'import(' + JSON.stringify(pathToFileURL(join(dir, 'dist/kit/index.mjs')).href) + ').then(async kit => { const out = {};' +
			'for (const key of ["parseAssets", "parseWill", "willRegionsIn", "hasWillMarkers", "scanInkMarkers", "pairInkMarkers", "documentAssets", "stripInkMarkers", "typographySourceRanges"]) {' +
			'try { out[key] = JSON.stringify(await kit[key](' + JSON.stringify(doc) + ')); } catch (error) { out[key] = "throws " + error.message; } }' +
			'process.stdout.write(JSON.stringify(out)); })';
		return node(['--input-type=module', '-e', script], dir);
	}
	if (name === 'rapier-embed') {
		try { node([join(dir, 'cli.mjs')], dir); return Buffer.from('ran'); } catch (error) { return Buffer.concat([Buffer.from(String(error.status)), error.stderr]); }
	}
	throw new Error('no proof for ' + name);
}

export async function packageProof(name, before, after) {
	const [a, b] = [await exportsOf(before), await exportsOf(after)];
	if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error('refused: ' + name + ' exports differ after stripping comments');
	let ran;
	try { ran = [await job(name, before), await job(name, after)]; }
	catch (error) { throw new Error('refused: ' + name + ' proof job failed: ' + (error.stderr?.toString() || error.message)); }
	if (!ran[0].equals(ran[1])) throw new Error('refused: ' + name + ' gives different output after stripping comments');
	return {modules: Object.keys(a).length, job: ran[1].length};
}
