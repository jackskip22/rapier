// SPDX-License-Identifier: AGPL-3.0-only
import {readdir, readFile} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {dirname, relative, resolve} from 'node:path';
import {PUBLIC_TEST_FILES} from './public-tests.mjs';

const PRODUCT_DIRS = ['bench', 'editor', 'reader', 'shell', 'security', 'spec', 'agent', 'layout', 'images', 'interchange', 'draw', 'notes', 'kernel', 'math', 'presets', 'jxl', 'diagrams', 'signature'];
const ELSEWHERE = ['images/jxl/public', 'images/jxl/v7/test', 'images/jxl/gpu-search/test', 'spec/will', ...['CONTRIBUTING', 'KERNELS', 'README', 'SCREENSHOTS'].map(name => 'images/jxl/' + name + '.md')];
const BUILD_ROOTS = ['tools/build.mjs', 'tools/probes/scan-assembled-collisions.mjs', 'tools/build-math.mjs',
	'skills/rapier-html/wrap.mjs', 'skills/rapier-html/return-address.mjs'];
const RENDER_FILES = ['kit/export-fonts.mjs', 'kit/render.mjs', 'kit/render-core.mjs', 'kit/render-html-export.mjs', 'kit/render-docx.mjs', 'kit/render-markdown.mjs', 'kit/wiki.mjs', 'kit/render-work.mjs', 'kit/render-styles.mjs', 'kit/render-sanitize.mjs', 'kit/render-print.mjs',
	'kit/artifact-modules.mjs', 'kit/render-ink.mjs', 'kit/print-capitals.mjs', 'kit/pdf-vectors.mjs', 'kit/pdf-glyphs.mjs', 'kit/parse-work.mjs'];
const LEDGER_FILES = ['kit/rapier-ledger.mjs', 'kit/rapier-ledger-core.mjs', ...['journal-records', 'hash', 'data', 'format', 'authorship', 'merge', 'text-merge', 'carried', 'history', 'transport', 'transport-core', 'authored-origin', 'inverse-source', 'source'].map(name => 'kit/ledger/' + name + '.mjs')];
const KIT_SHARED_FILES = ['kit/json-depth.mjs', 'kit/json-utf8-bytes.mjs', 'kit/limits.mjs', 'kit/markdown-vendor.mjs', 'kit/pdf-source-digest.mjs'];
const BUILD_FILES = [...RENDER_FILES, ...LEDGER_FILES, ...KIT_SHARED_FILES, 'family/video-trim.mjs', 'fonts/catalog-pin.json', 'fonts/catalog.mjs', 'fonts/install.mjs', 'fonts/previews.mjs', 'fonts/sheet.mjs', 'tools/toolchain.json', 'tools/engine-ownership.json', 'tools/jxl7-build.mjs', 'tools/jxl-kernel-strip.mjs', 'tools/jxl-rebuild-kernels.mjs', 'tools/jxl-unified-kernel.mjs', 'tools/jxl-wat-compile.mjs', 'tools/runtime-loader.js', 'tools/startup-release.js', 'tools/startup-rescue.js', 'tools/witnesses/fixtures/bottom-surfaces-cases.json',
	'packages/rapier-embed/contract.mjs', 'packages/rapier-diff/index.mjs', 'packages/rapier-diff/diff.mjs', 'packages/rapier-diff/structure.mjs', 'packages/rapier-diff/tokens.mjs', 'packages/rapier-diff/matching.mjs', 'packages/rapier-diff/walk.mjs', 'packages/rapier-diff/review.mjs', 'packages/rapier-diff/moves.mjs', 'packages/rapier-diff/concerns.mjs', 'packages/rapier-diff/merge.mjs', 'packages/rapier-diff/restore.mjs', 'packages/rapier-diff/summary.mjs', 'packages/rapier-diff/markdown.mjs', 'packages/rapier-diff/js.mjs', 'packages/rapier-diff/html.mjs', 'packages/rapier-diff/LICENSE', 'packages/rapier-tracer/index.mjs', 'packages/rapier-tracer/LICENSE'];
const REFERENCE_FILES = ['tools/read-shared-page.mjs', 'tools/read-shared-page.py'];
const BUILD_DIRS = ['tools/vendor', 'tools/purity-vectors'];
const TEMPLATES = ['rapier.html', 'manifest.json', 'icon-192.png', 'icon-512.png', '_headers', 'licensing.html', 'commercial-checkout.json', 'pro-checkout.json'];
const PRIVATE = ['.github', 'android', 'android-sync', 'windows', 'ios', 'kit', 'mcp', 'tools/witnesses', 'tools/probes',
	'tools/paint-reference', 'dist', 'node_modules', '.wrangler', 'inbound', 'handover'];
const PAGE_DOOR_FILES = ['paired', 'editor-keys', 'page-door', 'live-session', 'live-admission', 'json-record', 'custody-wire', 'custody-recovery'].map(name => 'mcp/' + name + '.mjs');
const PRIVATE_EXCEPTIONS = new Set([...PUBLIC_TEST_FILES, ...RENDER_FILES, ...LEDGER_FILES, ...KIT_SHARED_FILES, ...PAGE_DOOR_FILES,
	'tools/witnesses/fixtures/bottom-surfaces-cases.json', 'tools/probes/scan-assembled-collisions.mjs']);
export const SECRET = /\.(p12|jks|keystore|pem|key)$|(^|\/)\.env(\.|$)/i;

export const isPrivate = rel => !PRIVATE_EXCEPTIONS.has(rel) && PRIVATE.some(dir => rel === dir || rel.startsWith(dir + '/'));

export async function publicSourceSelection(repo) {
	const IMPORT = /(?:\bimport\s*(?:[^'"`;]*?\bfrom\s*)?|\bimport\(\s*|\brequire\(\s*)['"](\.{1,2}\/[^'"]+)['"]/g;
	async function closure(roots) {
		const seen = new Set(), guarded = new Set(), queue = roots.map(path => resolve(repo, path));
		while (queue.length) {
			const file = queue.pop();
			const rel = relative(repo, file).split('\\').join('/');
			if (seen.has(rel) || !existsSync(file)) continue;
			if (isPrivate(rel)) { guarded.add(rel); continue; }
			seen.add(rel);
			const text = await readFile(file, 'utf8');
			for (const m of text.matchAll(IMPORT)) queue.push(resolve(dirname(file), m[1]));
		}
		return {files: [...seen], guarded: [...guarded]};
	}
	const PRIVATE_TEST = /\.test\.(?:mjs|js)$/;
	async function under(dir, {tests = true} = {}) {
		const files = [];
		for (const entry of await readdir(resolve(repo, dir), {withFileTypes: true})) {
			const rel = dir + '/' + entry.name;
			if (ELSEWHERE.includes(rel)) continue;
			if (entry.isFile() && entry.name === 'CHANGELOG.md') continue;
			if (entry.isDirectory()) files.push(...await under(rel, {tests}));
			else if (tests || !PRIVATE_TEST.test(entry.name)) files.push(rel);
		}
		return files;
	}

	const reasons = new Map();
	const take = (paths, reason) => { for (const rel of paths) if (!reasons.has(rel)) reasons.set(rel, reason); };
	for (const dir of PRODUCT_DIRS) take(await under(dir, {tests: false}), 'product');
	const imported = await closure(BUILD_ROOTS);
	take(imported.files, 'build');
	take(BUILD_FILES, 'build');
	take(PAGE_DOOR_FILES, 'build');
	for (const dir of BUILD_DIRS) take(await under(dir), 'build');
	take(TEMPLATES, 'template');
	take(PUBLIC_TEST_FILES, 'test');
	take(REFERENCE_FILES, 'reference');
	take(await under('linux/app/src'), 'linux');
	take(await under('linux/app/examples'), 'linux');
	take(await under('linux/app/tests'), 'linux');
	take(['linux/rapier', 'linux/rapier.desktop',
		'linux/rapier-mime.xml', 'linux/rapier.svg', 'linux/README.md', 'tools/stage-linux.mjs'], 'linux');
	return {reasons, imported};
}
