// SPDX-License-Identifier: AGPL-3.0-only
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, readFile, writeFile, cp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {PUBLISHED_NPM_VERSIONS} from '../version.mjs';

for (const version of ['1.2.52', '1.3.0']) test('package commands and release identities: ' + version, async () => {
  const root = await mkdtemp(join(tmpdir(), 'rapier-version-sync-'));
  try {
    const put = async (path, body) => {
      await mkdir(join(root, path, '..'), {recursive: true});
      await writeFile(join(root, path), body);
    };
    await mkdir(join(root, 'tools'));
    for (const file of ['version-sync.mjs', 'embed-plugin-table.mjs'])
      await cp(new URL(file, import.meta.url), join(root, 'tools', file));
    const config = (await readFile(new URL('../version.mjs', import.meta.url), 'utf8'))
      .replace(/export const VERSION = '[^']+'/, "export const VERSION = '" + version + "'");
    await put('version.mjs', config);
    const packages = {'skills/rapier-html/package.json': 'rapier-html',
      'packages/rapier-embed/package.json': 'rapier-embed', 'kit/package.json': 'rapier-markdown-kit'};
    for (const [path, name] of Object.entries(packages)) await put(path, JSON.stringify({name, version: '1.2.52'}));
    await put('packages/rapier-embed/embed.mjs', "const PACKAGE_VERSION = '1.2.52';\n");
    await put('skills/embed-rapier/SKILL.md', '---\nname: embed-rapier\n---\n\n# Embed Rapier\n\nBody.\n');
    await put('packages/rapier-embed/README.md', '# Embed Rapier\n\nstale\n');
    await put('skills/README.md', 'npx rapier-html@1.2.52 notes.md\nnpx -- rapier-markdown-kit\nnpm install rapier-embed@9.0.0\nnpm install unrelated@4.0.0\n');
    await put('shell/parts.js', "const url = 'https://cdn.jsdelivr.net/gh/jackskip22/rapier-plugins@cdn-v1.2.52/parts/a.txt';\n");
    await put('draw/draw.js', "const RAPIER_DRAW_LETTERS_URL = 'https://cdn.jsdelivr.net/gh/jackskip22/rapier-plugins@cdn-g-v1.2.52/letters/';\n");
    await put('editor/composer.js', "const RAPIER_ORNAMENTS_URL = 'https://cdn.jsdelivr.net/gh/jackskip22/rapier-plugins@cdn-g-v1.2.52/';\nconst other = 'https://cdn.jsdelivr.net/gh/jackskip22/rapier-plugins@cdn-v1.2.52/parts/b.txt';\n");
    await put('untouched.txt', 'held bytes');
    const {syncVersion} = await import(pathToFileURL(join(root, 'tools/version-sync.mjs')));
    assert.deepEqual((await syncVersion({root, absent: 'skip', artifacts: false})).problems, []);
    for (const path of Object.keys(packages)) assert.equal(JSON.parse(await readFile(join(root, path), 'utf8')).version, version);
    assert.match(await readFile(join(root, 'packages/rapier-embed/embed.mjs'), 'utf8'), new RegExp("'" + version.replaceAll('.', '\\.') + "'"));
    const npm = PUBLISHED_NPM_VERSIONS;
    assert.equal(await readFile(join(root, 'skills/README.md'), 'utf8'), `npx rapier-html@${npm['rapier-html']} notes.md\nnpx -- rapier-markdown-kit@${npm['rapier-markdown-kit']}\nnpm install rapier-embed@${npm['rapier-embed']}\nnpm install unrelated@4.0.0\n`);
    const embedReadme = await readFile(join(root, 'packages/rapier-embed/README.md'), 'utf8');
    assert.ok(embedReadme.split('\n').includes(`Install: \`npm install rapier-embed@${npm['rapier-embed']}\`.`));
    assert.doesNotMatch(embedReadme, /\bnpx(?:[ \t]+--)?[ \t]+rapier-embed(?:@[^\s`]+)?[ \t]+add\b/);
    assert.ok((await readFile(join(root, 'shell/parts.js'), 'utf8')).includes('@cdn-v' + version + '/'));
    assert.ok((await readFile(join(root, 'draw/draw.js'), 'utf8')).includes('@cdn-g-v' + version + '/letters/'));
    assert.equal(await readFile(join(root, 'editor/composer.js'), 'utf8'), `const RAPIER_ORNAMENTS_URL = 'https://cdn.jsdelivr.net/gh/jackskip22/rapier-plugins@cdn-g-v${version}/';\nconst other = 'https://cdn.jsdelivr.net/gh/jackskip22/rapier-plugins@cdn-v${version}/parts/b.txt';\n`);
    assert.equal(await readFile(join(root, 'untouched.txt'), 'utf8'), 'held bytes');
    assert.deepEqual((await syncVersion({root, absent: 'skip', artifacts: false, check: true})).drifted, []);
  } finally { await rm(root, {recursive: true, force: true}); }
});

test('size lines: a clean checkout keeps the authored sizes, a release reader build writes its own', async () => {
  const root = await mkdtemp(join(tmpdir(), 'rapier-version-sizes-'));
  try {
    const put = async (path, body) => {
      await mkdir(join(root, path, '..'), {recursive: true});
      await writeFile(join(root, path), body);
    };
    await mkdir(join(root, 'tools'));
    for (const file of ['version-sync.mjs', 'embed-plugin-table.mjs'])
      await cp(new URL(file, import.meta.url), join(root, 'tools', file));
    await cp(new URL('../version.mjs', import.meta.url), join(root, 'version.mjs'));
    const {TABLE_BEGIN, TABLE_END} = await import(pathToFileURL(join(root, 'tools/embed-plugin-table.mjs')));
    await put('skills/embed-rapier/SKILL.md', '---\nname: embed-rapier\n---\n\n# Embed Rapier\n\nThe reader is one file of about 440 kB, with plug-ins.\n\n' +
      TABLE_BEGIN + '\n| authored table |\n' + TABLE_END + '\n');
    await put('packages/rapier-embed/README.md', '');
    const {syncVersion} = await import(pathToFileURL(join(root, 'tools/version-sync.mjs')));
    await syncVersion({root, absent: 'skip', artifacts: false});
    const authored = await readFile(join(root, 'skills/embed-rapier/SKILL.md'), 'utf8');
    await put('rapier-reader.html', 'r'.repeat(426427));
    await put('packages/rapier-embed/rapier-plugins.json', JSON.stringify({release: '1.2.0', plugins: [{name: 'docx', adds: 'Word', files: [{bytes: 950000}]}]}));
    assert.deepEqual((await syncVersion({root, absent: 'skip', check: true})).drifted, [], 'a clean checkout drifts on the tracked outputs');
    await syncVersion({root, absent: 'skip'});
    assert.equal(await readFile(join(root, 'skills/embed-rapier/SKILL.md'), 'utf8'), authored, 'a clean checkout rewrote the authored sizes');
    const reader = 'n'.repeat(455000), sha256 = (await import('node:crypto')).createHash('sha256').update(reader).digest('hex');
    await put('rapier-reader.html', reader);
    await put('dist/BUILD.json', JSON.stringify({profiles: {reader: {path: 'rapier-reader.html', bytes: reader.length, sha256, mode: 'development'}}}));
    assert.deepEqual((await syncVersion({root, absent: 'skip', check: true})).drifted, [], 'a development build set the sizes');
    await put('dist/BUILD.json', JSON.stringify({profiles: {reader: {path: 'rapier-reader.html', bytes: reader.length, sha256: '0'.repeat(64), mode: 'release'}}}));
    assert.deepEqual((await syncVersion({root, absent: 'skip', check: true})).drifted, [], 'a record of other bytes set the sizes');
    await put('dist/BUILD.json', JSON.stringify({profiles: {reader: {path: 'rapier-reader.html', bytes: reader.length, sha256, mode: 'release'}}}));
    assert.deepEqual((await syncVersion({root, absent: 'skip', check: true})).drifted, ['skills/embed-rapier/SKILL.md', 'packages/rapier-embed/README.md']);
    await syncVersion({root, absent: 'skip'});
    const written = await readFile(join(root, 'skills/embed-rapier/SKILL.md'), 'utf8');
    assert.match(written, /The reader is one file of about 460 kB/);
    assert.match(written, /\| `docx` \| Word \| 0\.95 MB \|/);
    assert.ok((await readFile(join(root, 'packages/rapier-embed/README.md'), 'utf8')).includes('about 460 kB'));
    assert.deepEqual((await syncVersion({root, absent: 'skip', check: true})).drifted, []);
  } finally { await rm(root, {recursive: true, force: true}); }
});
