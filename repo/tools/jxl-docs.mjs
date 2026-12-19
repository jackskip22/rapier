// SPDX-License-Identifier: AGPL-3.0-only
import {readFile, writeFile, mkdir, rm} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {SHARED, createDocsContext, renderAllPages, renderDocPage, verifyRendererSourceHash} from '../jxl-docs-server.js';
import {PLAIN_NAME, REAL_NAME, SOURCE_NAME} from './jxl-names.mjs';
import {OLD_ADVICE} from './check-jxl-package-name.mjs';

export {SHARED};

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const v7 = join(repo, 'images/jxl/v7');
const FORBIDDEN_OUT = join(repo, 'jxl/docs');

async function readLocalText(path) {
  try { return await readFile(path, 'utf8'); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

async function localContextOptions(buildDir) {
  const root = resolve(buildDir);
  const pkgText = await readLocalText(join(root, 'package.json'));
  if (!pkgText) throw new Error(`No package at ${root} (package.json missing).`);
  const pkg = JSON.parse(pkgText);

  let sizes = null;
  for (const candidate of [join(root, 'sizes.json'), join(root + '.records', 'sizes.json')]) {
    if (existsSync(candidate)) { sizes = JSON.parse(await readFile(candidate, 'utf8')); break; }
  }

  let explicitExports = null;
  if (!pkg.exports || !Object.keys(pkg.exports).length) {
    const surface = JSON.parse(await readFile(join(v7, 'api-surface.json'), 'utf8'));
    explicitExports = surface.packageExports;
  }

  const readText = async rel => {
    const clean = rel.replace(/^\.\//, '');
    const primary = await readLocalText(join(root, clean));
    if (primary !== null) return primary;
    if (clean === 'dist/cli.mjs') return readLocalText(join(v7, 'cli.mjs'));
    if (clean.startsWith('skills/') || clean.startsWith('examples/')) return readLocalText(join(v7, clean));
    return null;
  };

  const name = PLAIN_NAME && pkg.name === SOURCE_NAME ? REAL_NAME : pkg.name;
  return {readText, sizes, exports: explicitExports, name};
}

export async function buildPages(buildDir) {
  return renderAllPages(await localContextOptions(buildDir));
}

export async function buildPage(buildDir, filename) {
  const ctx = await createDocsContext(await localContextOptions(buildDir));
  const slug = filename === '' || filename === 'index.html' ? 'index' : filename.replace(/\.html$/, '');
  const rendered = await renderDocPage(ctx, slug);
  if (!rendered) throw new Error(`jxl-docs: unknown page ${filename}`);
  return rendered.html;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const rendererCheck = verifyRendererSourceHash(await readFile(join(repo, 'jxl-docs-server.js'), 'utf8'));
  if (!rendererCheck.ok) {
    console.error(`jxl-docs-server.js DOCS_TEMPLATE_HASH is ${rendererCheck.expected}, expected ${rendererCheck.actual}`);
    process.exit(1);
  }
  const args = process.argv.slice(2);
  const buildAt = args.indexOf('--build');
  const outAt = args.indexOf('--out');
  const buildDir = resolve(buildAt >= 0 ? args[buildAt + 1] : process.env.JXL7_OUT || join(repo, 'dist/jxl7'));
  const {files, version} = await buildPages(buildDir);
  const adviceHits = [];
  for (const [name, content] of files) {
    if (!name.endsWith('.html')) continue;
    content.split('\n').forEach((line, index) => {
      for (const pattern of OLD_ADVICE) {
        const match = pattern.exec(line);
        if (match) adviceHits.push(`${name}:${index + 1}: "${match[0]}"`);
      }
    });
  }
  if (adviceHits.length) {
    console.error('jxl-docs advice names rapier-jxl:\n' + adviceHits.join('\n'));
    process.exit(1);
  }
  if (outAt >= 0) {
    const outDir = resolve(args[outAt + 1]);
    if (outDir === FORBIDDEN_OUT || outDir.startsWith(FORBIDDEN_OUT + '/')) {
      throw new Error('refused: docs pages are served live and must not be written into repo/jxl/docs/');
    }
    await rm(outDir, {recursive: true, force: true});
    await mkdir(outDir, {recursive: true});
    for (const [name, text] of files) await writeFile(join(outDir, name), text);
    console.log(`jxl-docs ${version}: wrote ${files.size} files to ${outDir}.`);
  } else {
    console.log(`jxl-docs ${version}: ${files.size} files verified in memory.`);
  }
}
