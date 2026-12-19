// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {handleMcp} from '../mcp/worker.mjs';
import {PAIRED_SHELL_HEADERS, PAIRED_SHELL_REDIRECTS} from '../mcp/paired.mjs';
import {
  DOOR_DISCOVERY_CACHE_CONTROL,
  DOOR_DISCOVERY_HEADERS,
  DOOR_DISCOVERY_REDIRECTS,
  doorDiscoveryAssets,
} from './discovery.mjs';
import {stubRuntime} from './witnesses/_hosted-lib.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');
const ORIGIN = 'https://mcp.rapier.website';

function parseWranglerJsonc(raw) {
  return JSON.parse(raw.replace(/^\s*\/\/.*$/gm, ''));
}

function matchPattern(pattern, pathname) {
  if (pattern.endsWith('/*')) return pathname.startsWith(pattern.slice(0, -1));
  return pathname === pattern;
}

function parseHeadersFile(text) {
  const rules = [];
  let current = null;
  for (const raw of text.split('\n')) {
    if (!raw.trim() || raw.trim().startsWith('#')) continue;
    if (!/^\s/.test(raw)) {
      current = {pattern: raw.trim(), headers: new Map()};
      rules.push(current);
    } else if (current) {
      const idx = raw.indexOf(':');
      if (idx > 0) current.headers.set(raw.slice(0, idx).trim().toLowerCase(), raw.slice(idx + 1).trim());
    }
  }
  return pathname => {
    const merged = new Map();
    for (const rule of rules) {
      if (matchPattern(rule.pattern, pathname)) {
        for (const [k, v] of rule.headers) merged.set(k, v);
      }
    }
    return merged;
  };
}

function parseRedirectsFile(text) {
  const rules = [];
  for (const raw of text.split('\n')) {
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const [from, to, status] = trimmed.split(/\s+/);
    rules.push({from, to, status: Number(status)});
  }
  return rules;
}

const FIXED_DISCOVERY_PATHS = [
  '/.well-known/mcp/server-card.json',
  '/.well-known/oauth-protected-resource',
  '/.well-known/oauth-protected-resource/muse',
  '/.well-known/oauth-protected-resource/mcp',
  '/.well-known/oauth-protected-resource/door/mcp',
];

test('mcp/wrangler.jsonc excludes fixed discovery and server card GETs from run_worker_first while keeping dynamic .well-known routes', () => {
  const config = parseWranglerJsonc(readFileSync(join(REPO, 'mcp/wrangler.jsonc'), 'utf8'));
  const workerFirst = config.assets.run_worker_first;
  assert.equal(workerFirst.includes('/.well-known/*'), false, 'wildcard /.well-known/* removed');

  for (const path of FIXED_DISCOVERY_PATHS) {
    const hitsWorker = workerFirst.some(pattern => matchPattern(pattern, path));
    assert.equal(hitsWorker, false, path + ' must be served by Static Assets without invoking the Worker');
  }

  for (const dynamicPath of [
    '/.well-known/openai-apps-challenge',
    '/.well-known/oauth-authorization-server',
    '/.well-known/openid-configuration',
  ]) {
    const hitsWorker = workerFirst.some(pattern => matchPattern(pattern, dynamicPath));
    assert.equal(hitsWorker, true, dynamicPath + ' must still invoke the Worker');
  }
});

test('static discovery assets and headers match handleMcp bytes and protocol headers byte-for-byte', async () => {
  const builtDir = join(REPO, 'dist/chatgpt');
  let distDir = builtDir;
  let tempDir = null;
  if (!existsSync(join(builtDir, '.well-known/mcp/server-card.json'))) {
    tempDir = mkdtempSync(join(tmpdir(), 'door-lighter-static-'));
    distDir = tempDir;
    writeFileSync(join(distDir, '_headers'), PAIRED_SHELL_HEADERS + DOOR_DISCOVERY_HEADERS);
    writeFileSync(join(distDir, '_redirects'), PAIRED_SHELL_REDIRECTS + DOOR_DISCOVERY_REDIRECTS);
    for (const [rel, body] of Object.entries(doorDiscoveryAssets(ORIGIN))) {
      const target = join(distDir, rel);
      mkdirSync(dirname(target), {recursive: true});
      writeFileSync(target, body);
    }
  }

  try {
    const headersFor = parseHeadersFile(readFileSync(join(distDir, '_headers'), 'utf8'));
    const redirects = parseRedirectsFile(readFileSync(join(distDir, '_redirects'), 'utf8'));
    const env = stubRuntime({OAUTH_ORIGIN: ORIGIN});

    for (const path of FIXED_DISCOVERY_PATHS) {
      const rewrite = redirects.find(r => r.from === path && r.status === 200);
      const assetRel = (rewrite ? rewrite.to : path).replace(/^\/+/, '');
      const assetBytes = readFileSync(join(distDir, assetRel), 'utf8');

      const workerRes = await handleMcp(new Request(ORIGIN + path, {method: 'GET'}), env);
      assert.equal(workerRes.status, 200, 'Worker GET ' + path + ' is 200');
      const workerBytes = await workerRes.text();
      assert.equal(assetBytes, workerBytes, path + ' static bytes match Worker response byte-for-byte');

      const assetHeaders = headersFor(path);
      assert.equal(assetHeaders.get('content-type'), 'application/json; charset=utf-8', path + ' Content-Type');
      assert.equal(assetHeaders.get('cache-control'), DOOR_DISCOVERY_CACHE_CONTROL, path + ' Cache-Control');
      assert.equal(assetHeaders.get('access-control-allow-origin'), '*', path + ' CORS allow-origin');
      assert.equal(assetHeaders.get('x-content-type-options'), 'nosniff', path + ' nosniff');
      assert.equal(workerRes.headers.get('cache-control'), DOOR_DISCOVERY_CACHE_CONTROL, path + ' Worker Cache-Control matches');
    }
  } finally {
    if (tempDir) rmSync(tempDir, {recursive: true, force: true});
  }
});
