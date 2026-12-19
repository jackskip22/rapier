// SPDX-License-Identifier: AGPL-3.0-only
import {lstat, mkdir, readFile, readdir, realpath, writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {basename, dirname, join, resolve, sep} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {mathComponents} from './math-components.mjs';
import {mathReadme} from '../math/package-readme.mjs';
import {MATH_BIN} from '../math/package-layout.mjs';
import {checkPublicTree} from './public-package-boundary.mjs';
import {checkPublicVoice} from './public-voice.mjs';
import {sectionNotes, writeNotes} from './release-notes.mjs';
import {RELEASE_WORKFLOW_PATH, releaseWorkflow} from './release-workflow.mjs';
import {withPrivateFiles} from './public-trim.mjs';
import {stripOwn, kindOf} from './own-comments.mjs';
import {readOwn} from './build-math.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
async function physical(path) {
  try { return await realpath(path); }
  catch (error) { if (error.code !== 'ENOENT') throw error; return join(await physical(dirname(path)), basename(path)); }
}

export async function stageMath(destination, {created} = {}) {
  const target = await lstat(resolve(destination)).catch(error => { if (error.code !== 'ENOENT') throw error; });
  if (target?.isSymbolicLink()) throw new Error('refused: Math output is a symlink');
  const out = await physical(resolve(destination)), owner = await realpath(ROOT);
  if (out === owner || out.startsWith(owner + sep) || owner.startsWith(out + sep))
    throw new Error('refused: Math output overlaps its source');
  if (target && (!target.isDirectory() || (await readdir(out)).length))
    throw new Error('refused: Math output must be absent or an empty directory');

  if (created === undefined) {
    const epoch = process.env.SOURCE_DATE_EPOCH ??
      execFileSync('git', ['show', '-s', '--format=%ct', 'HEAD'], {cwd: ROOT, encoding: 'utf8'}).trim();
    if (!/^\d+$/.test(epoch) || !Number.isSafeInteger(Number(epoch)) ||
        !Number.isFinite(new Date(Number(epoch) * 1000).getTime()))
      throw new Error('refused: SOURCE_DATE_EPOCH must be a valid nonnegative integer timestamp');
    created = new Date(Number(epoch) * 1000).toISOString();
  }
  const {resources, files, bytes, modules, sbom} = await mathComponents({created, candidate: true});
  const rendererLicense = await readFile(join(ROOT, 'math/LICENSE-MIT'), 'utf8');
  const entries = new Map();
  entries.set(resources.packageBundle, bytes);
  for (const [file, content] of modules) entries.set(file, content);
  entries.set('LICENSE', 'Rapier Math\n\n' +
    'The renderer and build tools are MIT-licensed. The embedded Latin Modern outlines and metrics\n' +
    'are licensed separately under the GUST Font License. Both grants apply to this distribution.\n\n' +
    rendererLicense + '\n' + files['math-font-LICENSE.txt']);
  for (const {file, packageFile} of [...resources.sources, ...resources.recipe, ...resources.adoption])
    entries.set(packageFile, await readOwn(ROOT, file));
  entries.set('package.json', JSON.stringify({
    name: 'rapier-math', version: resources.version, description: 'Self-contained offline LaTeX-to-SVG rendering with Latin Modern outlines, optional Markdown integrations and streaming helpers.',
    type: 'module', main: './dist/index.mjs', types: './dist/index.d.ts', sideEffects: ['./' + resources.packageBundle, './dist/accessible.css'],
    exports: {'.': {types: './dist/index.d.ts', default: './dist/index.mjs'},
      ...Object.fromEntries(['mathml', 'combined', 'accessible', 'delimiters', 'markdown-it', 'rehype', 'stream'].map(name =>
        ['./' + name, {types: './dist/' + name + '.d.ts', default: './dist/' + name + '.mjs'}])),
      './accessible.css': './dist/accessible.css',
      './classic': {types: './dist/classic.d.ts', default: './' + resources.packageBundle}, './package.json': './package.json'},
    peerDependencies: {'markdown-it': '^14.1.0 || ^15.0.0', '@types/markdown-it': '^14.1.0', 'hast-util-from-html': '^2.0.0', '@types/hast': '^3.0.0', vfile: '^6.0.0'},
    peerDependenciesMeta: Object.fromEntries(['markdown-it', '@types/markdown-it', 'hast-util-from-html', '@types/hast', 'vfile'].map(name => [name, {optional: true}])),
    bin: MATH_BIN, files: ['dist', 'src', 'docs', 'examples', 'skills', 'LICENSE', 'README.md'],
    license: 'SEE LICENSE IN LICENSE', author: 'Jack Skipworth',
    repository: {type: 'git', url: 'git+https://github.com/jackskip22/rapier-math.git'},
    homepage: 'https://github.com/jackskip22/rapier-math#readme',
    bugs: {url: 'https://github.com/jackskip22/rapier-math/issues'},
    keywords: ['math', 'tex', 'latex', 'svg', 'typesetting', 'latin-modern', 'markdown', 'markdown-it', 'rehype', 'unified', 'offline', 'math-rendering'],
  }, null, 2) + '\n');
  entries.set('README.md', mathReadme(resources));
  entries.set('CONTRIBUTING.md', await readFile(join(ROOT, 'math/CONTRIBUTING.md'), 'utf8'));
  const notes = sectionNotes(await readFile(join(ROOT, 'math/CHANGELOG.md'), 'utf8').catch(() => null), resources.version, 'rapier-math');
  entries.set(RELEASE_WORKFLOW_PATH, releaseWorkflow());
  for (const path of ['.github/publish.mjs', '.github/workflows/publish.yml', '.github/workflows/bootstrap.yml'])
    entries.set(path, await readFile(join(ROOT, 'math', path)));
  const privateFiles = [];
  for (const [path, content] of [...entries]) if (path.startsWith('tests/')) { privateFiles.push([path, content]); entries.delete(path); }
  const publicReceipt = JSON.stringify({...resources, recipe: resources.recipe.filter(input => !input.packageFile.startsWith('tests/'))}, null, 2) + '\n';
  entries.set('docs/math-resources.json', publicReceipt);
  sbom.packages.find(item => item.name === 'rapier-math').sourceInfo =
    'Verified public build inputs: docs/math-resources.json (SHA-256 ' + digest(publicReceipt) + ').';
  entries.set('docs/math-components.json', JSON.stringify(sbom, null, 2).replaceAll('math-font-LICENSE.txt', 'src/math/FONT-LICENSE.txt') + '\n');
  const pinnedInputs = new Set([...resources.sources, ...resources.recipe, ...resources.adoption].map(input => input.packageFile));
  for (const [path, content] of entries) {
    const own = path !== resources.packageBundle && !pinnedInputs.has(path) && kindOf(path) && (typeof content === 'string' || Buffer.isBuffer(content));
    const text = own ? stripOwn(path, content.toString('utf8')) : content;
    await mkdir(dirname(join(out, path)), {recursive: true});
    await writeFile(join(out, path), text, {flag: 'wx'});
  }
  const {renderToString} = await import(pathToFileURL(join(out, 'dist/index.mjs')).href);
  const formula = renderToString(String.raw`x=\frac{-b\pm\sqrt{b^2-4ac}}{2a}`, {displayMode: true});
  for (const [theme, ink] of [['light', '#000'], ['dark', '#fff']]) {
    const svg = formula.replace(/currentColor/g, ink);
    entries.set('docs/formula-' + theme + '.svg', svg);
    await writeFile(join(out, 'docs/formula-' + theme + '.svg'), svg, {flag: 'wx'});
  }
  checkPublicTree(out); checkPublicVoice(out);
  await writeNotes(out, notes, 'rapier-math ' + resources.version);
  const checked = await withPrivateFiles(out, privateFiles, dir => {
    const result = JSON.parse(execFileSync(process.execPath, ['tests/check.mjs'], {cwd: dir, encoding: 'utf8'}));
    execFileSync(process.execPath, ['tests/verify.mjs'], {cwd: dir, stdio: ['ignore', 'ignore', 'inherit']});
    return result;
  });
  return {name: 'rapier-math', version: resources.version, file: resources.packageBundle, bytes: bytes.length,
    sha384: resources.sha384, checked, notes: out + '.notes.md',
    files: [...entries].map(([path, content]) => ({path, bytes: Buffer.byteLength(content), sha256: digest(content)}))};
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (!process.argv[2]) throw new Error('usage: node tools/stage-math.mjs <empty-output-directory-outside-source>');
  console.log(JSON.stringify(await stageMath(resolve(process.argv[2])), null, 2));
}
