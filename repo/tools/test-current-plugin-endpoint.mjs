// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {execFileSync, spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {VERSION, PUBLISHED_NPM_VERSIONS} from '../version.mjs';
import {MCP_DOOR, mcpServer} from './discovery.mjs';
import {pluginEndpoint, currentPluginTarget, checkInstalledPlugin, stageAgentPlugins, stageMcpSkills} from './plugin-package.mjs';
import {treeDigest} from './release-digest.mjs';

const repo = fileURLToPath(new URL('..', import.meta.url));
const endpoint = 'https://mcp.rapier.website/door/mcp', packageVersion = VERSION.replace(/\d+$/, patch => String(Number(patch) + 1));
const args = ['--full', '--current-endpoint=' + endpoint, '--current-package-version=' + packageVersion];
const json = path => JSON.parse(readFileSync(path, 'utf8'));
const writeJson = (path, value) => writeFileSync(path, JSON.stringify(value, null, 2) + '\n');
const stage = (out, options = []) => execFileSync(process.execPath, [join(repo, 'tools/stage-plugin.mjs'), out, ...options], {stdio: 'pipe'});
const refused = (out, options) => {
  const result = spawnSync(process.execPath, [join(repo, 'tools/stage-plugin.mjs'), out, ...options], {encoding: 'utf8'});
  assert.notEqual(result.status, 0, 'invalid staging must refuse');
  return result.stderr;
};

test('current endpoint reaches every installed and hosted dependency without changing review or npm pins', async () => {
  const temp = mkdtempSync(join(tmpdir(), 'rapier-current-plugin-'));
  try {
    const defaults = join(temp, 'default'), current = join(temp, 'current'), openai = join(temp, 'openai');
    stage(defaults, ['--openai']); stage(current, args); stage(openai, ['--openai', '--skills-from=' + defaults]);
    const frozen = await treeDigest(openai), original = json(join(defaults, 'SKILLS.json')), identity = json(join(current, 'SKILLS.json'));
    assert.equal(original.endpoint, MCP_DOOR); assert.equal(original.packageVersion, undefined);
    assert.equal(original.snapshotId, VERSION + '+skills.' + original.skillsSha256);
    assert.equal(identity.release, VERSION); assert.equal(identity.packageVersion, packageVersion);
    assert.notEqual(identity.snapshotId, original.snapshotId); assert.notEqual(identity.skillsSha256, original.skillsSha256);
    assert.deepEqual(identity.packages, original.packages);
    stageAgentPlugins(repo, join(temp, 'portable'), current);
    for (const [root, host] of [[current, 'claude'], [join(temp, 'portable'), 'agent'], [join(temp, 'portable/cursor'), 'cursor']]) {
      assert.deepEqual(checkInstalledPlugin(root, host).problems, []);
      assert.equal(json(join(root, 'SKILLS.json')).snapshotId, identity.snapshotId);
      const server = json(join(root, host === 'claude' ? '.mcp.json' : 'mcp.json')).mcpServers.rapier;
      assert.equal(server.url, endpoint); assert.equal(server.type, host === 'claude' ? 'http' : host === 'agent' ? 'streamable-http' : undefined);
      for (const name of ['rapier-agent-door', 'rapier-html', 'rapier-markdown'])
        assert.equal(json(join(root, 'skills', name, 'agents/openai.yaml')).dependencies.tools[0].url, endpoint);
      for (const name of ['embed-rapier', 'rapier-html', 'rapier-markdown']) {
        assert.ok(readFileSync(join(root, 'skills', name, 'SKILL.md'), 'utf8').includes('Connect to `' + endpoint + '`'));
        assert.ok(readFileSync(join(repo, 'skills', name, 'SKILL.md'), 'utf8').includes('Connect to `' + MCP_DOOR + '`'));
      }
      for (const name of ['embed-rapier', 'rapier-html'])
        assert.ok(readFileSync(join(root, 'skills', name, 'README.md'), 'utf8').includes('Connect to `' + endpoint + '`'));
      const catalog = json(join(root, 'skills/rapier-agent-door/references/AGENT-TOOLS.json'));
      assert.deepEqual(catalog.mcp.map(tool => tool.name), ['open', 'read', 'edit', 'undo', 'show', 'export','convert','feedback']);
    }
    for (const staged of [current, null]) {
      const dest = join(temp, staged ? 'hosted-copy.json' : 'hosted-fresh.json');
      stageMcpSkills(repo, dest, {staged, endpoint, packageVersion});
      const bundle = json(dest);
      assert.equal(bundle.snapshotId, identity.snapshotId); assert.equal(bundle.filesSha256, identity.filesSha256);
      assert.equal(bundle.release, VERSION); assert.equal(bundle.endpoint, endpoint); assert.equal(bundle.packageVersion, packageVersion);
      for (const name of ['embed-rapier', 'rapier-html', 'rapier-markdown'])
        assert.ok(bundle.contents['skill://' + name + '/SKILL.md'].text.includes('Connect to `' + endpoint + '`'));
    }
    assert.equal(readFileSync(join(temp, 'hosted-copy.json'), 'utf8'), readFileSync(join(temp, 'hosted-fresh.json'), 'utf8'));
    assert.match(refused(join(temp, 'refused'), [...args, '--openai']), /do not apply/);
    assert.match(refused(join(temp, 'refused'), ['--openai', '--skills-from=' + current]), /another source, package version or endpoint/);
    assert.equal(await treeDigest(openai), frozen);
    assert.equal(json(join(repo, '.mcp.json')).mcpServers.rapier.url, MCP_DOOR);
    assert.equal(mcpServer().remotes[0].url, MCP_DOOR);
  } finally { rmSync(temp, {recursive: true, force: true}); }
});

test('endpoint selection refuses ambiguous URLs, implicit version reuse and private configuration', () => {
  for (const url of [MCP_DOOR, endpoint, 'https://current.example.test/door/mcp']) assert.equal(pluginEndpoint(url), url);
  for (const url of ['http://example.test/mcp', 'https://example.test/arbitrary', 'https://user:pass@example.test/mcp', 'https://example.test/mcp?q=1',
    'https://example.test/mcp?', 'https://example.test/mcp#', 'https://example.test/mcp#x', 'https://example.test/door/../mcp', 'https://example.test/mcp/',
    'https://example.test/door/%6dcp', ' https://example.test/mcp', 'https://example.test/mcp\n', 'https://example.test\\mcp']) assert.throws(() => pluginEndpoint(url));
  assert.throws(() => currentPluginTarget(repo, {endpoint}), /explicit current package version/);
  assert.equal(currentPluginTarget(repo, {endpoint, packageVersion: VERSION}).packageVersion, VERSION, 'a changed endpoint may carry the product release as its explicit version');
  assert.throws(() => currentPluginTarget(repo, {endpoint, packageVersion: '1.2.3+hidden'}), /without build metadata/);
  const temp = mkdtempSync(join(tmpdir(), 'rapier-plugin-config-'));
  try {
    cpSync(join(repo, 'version.mjs'), join(temp, 'version.mjs'));
    for (const key of ['headers', 'env']) {
      const config = json(join(repo, '.mcp.json')); config.mcpServers.rapier[key] = {unexpected: 'private'};
      writeJson(join(temp, '.mcp.json'), config);
      assert.throws(() => currentPluginTarget(temp, {endpoint, packageVersion}), /private headers or environment/);
    }
  } finally { rmSync(temp, {recursive: true, force: true}); }
});

test('copied package mismatch and corrupted dependencies cannot enter current staging', () => {
  const temp = mkdtempSync(join(tmpdir(), 'rapier-plugin-custody-'));
  try {
    const current = join(temp, 'current'); stage(current, args);
    assert.throws(() => stageMcpSkills(repo, join(temp, 'wrong.json'), {staged: current}), /another source, package version or endpoint/);
    assert.match(refused(join(temp, 'wrong'), ['--skills-from=' + current]), /explicit current endpoint/);
    const identityPath = join(current, 'SKILLS.json'), original = json(identityPath);
    for (const changed of [{...original, serverSourceSha256: '0'.repeat(64)}, {...original, packages: {...original.packages, 'rapier-markdown-kit': '0.0.0'}}]) {
      writeJson(identityPath, changed);
      assert.throws(() => stageMcpSkills(repo, join(temp, 'wrong.json'), {staged: current, endpoint, packageVersion}), /another source, package version or endpoint/);
    }
    writeJson(identityPath, original);
    const skillPath = join(current, 'skills/rapier-agent-door/SKILL.md');
    const skillText = readFileSync(skillPath, 'utf8');
    writeFileSync(skillPath, skillText + '\nPrior snapshot instruction.\n');
    const hash = bytes => createHash('sha256').update(bytes).digest('hex');
    const old = structuredClone(original);
    old.skills = old.skills.map(row => ({...row, sha256: hash(readFileSync(join(current, row.path)))}));
    old.skillsSha256 = hash(JSON.stringify(old.skills));
    old.snapshotId = packageVersion + '+skills.' + hash(JSON.stringify({skillsSha256: old.skillsSha256, endpoint}));
    for (const row of old.skills) writeJson(join(current, row.path.replace('SKILL.md', 'SNAPSHOT.json')),
      {release: old.release, snapshotId: old.snapshotId, skillsSha256: old.skillsSha256, skillSha256: row.sha256});
    old.files = old.files.map(row => ({...row, sha256: hash(readFileSync(join(current, row.path)))}));
    old.filesSha256 = hash(JSON.stringify(old.files)); writeJson(identityPath, old);
    const pluginPath = join(current, '.claude-plugin/plugin.json'), plugin = json(pluginPath);
    plugin.version = old.snapshotId; writeJson(pluginPath, plugin);
    assert.deepEqual(checkInstalledPlugin(current).problems, [], 'the stale source fixture is a valid installed package');
    assert.throws(() => stageMcpSkills(repo, join(temp, 'old.json'), {staged: current, endpoint, packageVersion}), /another source, package version or endpoint/);
    assert.match(refused(join(temp, 'old'), [...args, '--skills-from=' + current]), /another source, package version or endpoint/);
    stage(current, args);
    const dependency = join(current, 'skills/rapier-agent-door/agents/openai.yaml'), settings = json(dependency);
    settings.dependencies.tools[0].url = MCP_DOOR; writeJson(dependency, settings);
    assert.match(refused(join(temp, 'wrong'), [...args, '--skills-from=' + current]), /Invalid staged skill snapshot/);
    assert.throws(() => stageMcpSkills(repo, join(temp, 'wrong.json'), {staged: current, endpoint, packageVersion}), /Invalid staged skill snapshot/);
  } finally { rmSync(temp, {recursive: true, force: true}); }
});


test('installed launcher identity follows published npm versions independently of the app release', () => {
  const temp = mkdtempSync(join(tmpdir(), 'rapier-published-package-pins-'));
  try {
    stage(temp, ['--full', '--current-endpoint=' + endpoint, '--current-package-version=' + VERSION]);
    const identity = json(join(temp, 'SKILLS.json'));
    assert.equal(identity.release, VERSION);
    assert.deepEqual(identity.packages, PUBLISHED_NPM_VERSIONS);
    assert.equal(json(join(repo, 'skills/rapier-html/package.json')).version, VERSION);
    assert.deepEqual(checkInstalledPlugin(temp, 'claude').problems, []);
    const file = join(temp, 'skills/rapier-html/SKILL.md'), before = readFileSync(file, 'utf8');
    assert.ok(before.includes('rapier-html@' + PUBLISHED_NPM_VERSIONS['rapier-html']));
    writeFileSync(file, before.replace('rapier-html@' + PUBLISHED_NPM_VERSIONS['rapier-html'], 'rapier-html@9.9.9'));
    assert.ok(checkInstalledPlugin(temp, 'claude').problems.some(problem => problem.includes('launcher rapier-html must be pinned')));
  } finally { rmSync(temp, {recursive: true, force: true}); }
});
