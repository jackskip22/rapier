// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {copyFile, mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname, join, relative} from 'node:path';
import {fileURLToPath} from 'node:url';
import test from 'node:test';
import {mathComponents} from './math-components.mjs';
import {readOwn} from './build-math.mjs';
import {pluginNotices} from './compliance-pack.mjs';
import {mermaidResourceFiles} from './mermaid-resources.mjs';
import {fontSubsetResourceFiles} from './font-subset-resources.mjs';
import {stageMath} from './stage-math.mjs';
import {withPrivateFiles} from './public-trim.mjs';
import {execFileSync} from 'node:child_process';

const root = fileURLToPath(new URL('../', import.meta.url));
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const stale = error => error.code === 'compliance_stale';
const flip = bytes => { const changed = Buffer.from(bytes); changed[changed.length - 1] ^= 1; return changed; };

test('release resources keep artifact identity separate from current library source', async t => {
  const pinned = await mathComponents({root});
  const current = await mathComponents({root, candidate: true});
  const localPlugins = [
    {pin: mermaidResourceFiles(root).find(file => file.name === 'zenuml'), notice: 'rapier-zenuml-NOTICES.txt'},
    {pin: fontSubsetResourceFiles(root).find(file => file.name === 'subset'), notice: 'NOTICES.txt'},
  ];
  const fixture = await mkdtemp(join(tmpdir(), 'rapier-resource-licenses-'));
  const options = {root: fixture};
  async function changed(file, transform, check) {
    const path = join(fixture, file), original = await readFile(path);
    try { await writeFile(path, transform(original)); await check(); }
    finally { await writeFile(path, original); }
  }
  try {
    const files = new Set([
      ...[...current.resources.sources, ...current.resources.recipe, ...(current.resources.adoption || [])].map(input => input.file),
      'shell/math-resources.json', 'shell/plugin-loader.js', 'shell/vendor/PROVENANCE.json',
      'shell/vendor/' + pinned.resources.bundle, pinned.resources.font.licenseFile, 'math/LICENSE-MIT', 'LICENSE-MIT',
      ...localPlugins.flatMap(({pin, notice}) => [relative(root, pin.path),
        relative(root, join(dirname(pin.path), notice)), relative(root, join(dirname(pin.path), 'PROVENANCE.json'))]),
    ]);
    await Promise.all([...files].map(async file => {
      await mkdir(dirname(join(fixture, file)), {recursive: true});
      await copyFile(join(root, file), join(fixture, file));
    }));
    await pluginNotices(options);

    await t.test('current source changes leave the app resource frozen and change the standalone candidate', async () => {
      const implementation = current.resources.sources.at(-1).file;
      await changed(implementation, bytes => Buffer.concat([bytes, Buffer.from('\nvoid 0; // Independent library source change.\n')]), async () => {
        const held = await mathComponents(options);
        assert.deepEqual(held.bytes, pinned.bytes);
        assert.deepEqual(held.receipt, pinned.receipt);
        assert.equal(held.files['math-resources.json'], pinned.files['math-resources.json']);
        const candidate = await mathComponents({...options, candidate: true});
        assert.notEqual(candidate.resources.sha256, current.resources.sha256);
        const source = await readOwn(fixture, implementation);
        assert.equal(candidate.resources.sources.find(input => input.file === implementation).sha256, sha256(source));
      });
    });

    await t.test('a changed app payload refuses even when its length is unchanged', () =>
      changed('shell/vendor/' + pinned.resources.bundle, flip, () => assert.rejects(() => mathComponents(options), stale)));

    await t.test('renderer license bytes remain pinned, including whitespace outside the embedded text', () =>
      changed('math/LICENSE-MIT', bytes => Buffer.concat([bytes, Buffer.from('\n')]),
        () => assert.rejects(() => mathComponents(options), stale)));

    await t.test('a changed font license refuses', () =>
      changed(pinned.resources.font.licenseFile, flip, () => assert.rejects(() => mathComponents(options), stale)));

    await t.test('vendor provenance cannot identify the app payload as another package', () =>
      changed('shell/vendor/PROVENANCE.json', bytes => {
        const provenance = JSON.parse(bytes);
        provenance.files[pinned.resources.bundle].package = 'another-library';
        return JSON.stringify(provenance);
      }, () => assert.rejects(() => mathComponents(options), stale)));

    for (const {pin, notice} of localPlugins) {
      const directory = relative(root, dirname(pin.path));
      await t.test(pin.id + ' notice bytes are part of its resource identity', () =>
        changed(join(directory, notice), flip, () => assert.rejects(() => pluginNotices(options), stale)));
      await t.test(pin.id + ' payload must match both its runtime pin and provenance', async () => {
        await changed(relative(root, pin.path), flip, () => assert.rejects(() => pluginNotices(options), stale));
        await changed(join(directory, 'PROVENANCE.json'), bytes => {
          const provenance = JSON.parse(bytes); provenance.sha256 = '0'.repeat(64); return JSON.stringify(provenance);
        }, () => assert.rejects(() => pluginNotices(options), stale));
      });
    }
  } finally { await rm(fixture, {recursive: true, force: true}); }
});

test('standalone Math stages reproduce provenance from the selected source epoch', async t => {
  const temporary = await mkdtemp(join(tmpdir(), 'rapier-math-reproducible-'));
  const prior = process.env.SOURCE_DATE_EPOCH;
  try {
    delete process.env.SOURCE_DATE_EPOCH;
    const epoch = execFileSync('git', ['show', '-s', '--format=%ct', 'HEAD'], {cwd: root, encoding: 'utf8'}).trim();
    const first = await stageMath(join(temporary, 'first'));
    const provenance = JSON.parse(await readFile(join(temporary, 'first/docs/math-components.json'), 'utf8'));
    assert.equal(provenance.creationInfo.created, new Date(Number(epoch) * 1000).toISOString());
    const receipt = await readFile(join(temporary, 'first/docs/math-resources.json'));
    const sourceInfo = 'Verified public build inputs: docs/math-resources.json (SHA-256 ' + sha256(receipt) + ').';
    assert.equal(provenance.packages.find(item => item.name === 'rapier-math').sourceInfo, sourceInfo);
    const current = await mathComponents({root, candidate: true});
    assert.notEqual(sha256(receipt), current.receipt.sha256, 'the public receipt omits private test owners');
    assert(!JSON.parse(receipt).recipe.some(input => input.packageFile.startsWith('tests/')));
    const privateFiles = await Promise.all(current.resources.recipe.filter(input => input.packageFile.startsWith('tests/'))
      .map(async input => [input.packageFile, await readFile(join(root, input.file))]));
    await withPrivateFiles(join(temporary, 'first'), privateFiles, async dir => {
      const verify = () => execFileSync(process.execPath, ['tests/verify.mjs'], {cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']});
      await t.test('the package verifier accepts the exact public receipt', () => assert.doesNotThrow(verify));
      for (const [name, change] of [
        ['the pre-trim receipt hash', sbom => { sbom.packages.find(item => item.name === 'rapier-math').sourceInfo =
          sourceInfo.replace(sha256(receipt), current.receipt.sha256); }],
        ['an ambiguous receipt path', sbom => { sbom.packages.find(item => item.name === 'rapier-math').sourceInfo =
          sourceInfo.replace('docs/math-resources.json', 'math-resources.json'); }],
        ['a missing renderer identity', sbom => { sbom.packages = sbom.packages.filter(item => item.name !== 'rapier-math'); }],
        ['a duplicate renderer identity', sbom => { sbom.packages.push(sbom.packages.find(item => item.name === 'rapier-math')); }],
      ]) await t.test('the package verifier refuses ' + name, async () => {
        const changed = structuredClone(provenance); change(changed);
        await writeFile(join(dir, 'docs/math-components.json'), JSON.stringify(changed, null, 2) + '\n');
        try { assert.throws(verify, error => /public build receipt path and SHA-256|one renderer provenance identity/.test(error.stderr.toString())); }
        finally { await writeFile(join(dir, 'docs/math-components.json'), JSON.stringify(provenance, null, 2) + '\n'); }
      });
      await t.test('the package verifier hashes receipt bytes, not parsed JSON', async () => {
        const changed = Buffer.from(receipt);
        changed[changed.length - 1] = 0x20;
        assert.equal(changed.length, receipt.length);
        assert.deepEqual(JSON.parse(changed), JSON.parse(receipt));
        await writeFile(join(dir, 'docs/math-resources.json'), changed);
        try { assert.throws(verify, error => /public build receipt path and SHA-256/.test(error.stderr.toString())); }
        finally { await writeFile(join(dir, 'docs/math-resources.json'), receipt); }
      });
    });
    process.env.SOURCE_DATE_EPOCH = epoch;
    assert.deepEqual((await stageMath(join(temporary, 'second'))).files, first.files);
    process.env.SOURCE_DATE_EPOCH = '-1';
    await assert.rejects(stageMath(join(temporary, 'invalid')), /SOURCE_DATE_EPOCH/);
    await assert.rejects(readFile(join(temporary, 'invalid/package.json')), {code: 'ENOENT'});
  } finally {
    if (prior === undefined) delete process.env.SOURCE_DATE_EPOCH; else process.env.SOURCE_DATE_EPOCH = prior;
    await rm(temporary, {recursive: true, force: true});
  }
});
