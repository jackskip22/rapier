// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stubRuntime, rpc} from './witnesses/_hosted-lib.mjs';
import {FILE_HOST_REGIONS, UI_RESOURCE} from '../mcp/worker.mjs';
import {VERSION} from '../version.mjs';

const wrangler = JSON.parse(readFileSync(new URL('../mcp/wrangler.jsonc', import.meta.url), 'utf8').replace(/^\s*\/\/.*$/gm, ''));
const deployed = wrangler.vars.FILE_DOWNLOAD_ORIGINS;
const app = `<!DOCTYPE html><html><head><meta name="rapier-version" content="${VERSION}"><script>globalThis.RAPIER_APPS_HOST = true;</script></head><body></body></html>`;

async function declared(origins) {
  const env = stubRuntime({FILE_DOWNLOAD_ORIGINS: origins});
  env.ASSETS.fetch = async () => new Response(app, {headers: {'Content-Type': 'text/html; charset=utf-8'}});
  const {result, error} = await rpc(env, 'resources/read', {uri: UI_RESOURCE});
  assert.equal(error, undefined, JSON.stringify(error));
  const meta = result.contents[0]._meta;
  return {
    lists: {connectDomains: meta.ui.csp.connectDomains, resourceDomains: meta.ui.csp.resourceDomains,
      connect_domains: meta['openai/widgetCSP'].connect_domains, resource_domains: meta['openai/widgetCSP'].resource_domains},
    page: JSON.parse(/globalThis\.RAPIER_FILE_DOWNLOAD_ORIGINS = (\[[^\]]*\]);/.exec(result.contents[0].text)[1]),
  };
}

test('the deployed FILE_DOWNLOAD_ORIGINS reach ChatGPT attachments and its patterns', () => {
  const entries = deployed.split(',').map(value => value.trim());
  assert.ok(entries.includes('https://files.oaiusercontent.com'));
  assert.ok(entries.includes('https://sdmntpr*.oaiusercontent.com'));
  assert.ok(entries.includes('https://oaisdmntpr*.blob.core.windows.net'));
});

test('the widget CSP holds no wildcard: every entry of every list is an exact HTTPS or WSS origin', async () => {
  const {lists} = await declared(deployed);
  for (const [name, list] of Object.entries(lists)) {
    assert.ok(Array.isArray(list) && list.length > 0, name + ' is declared');
    for (const entry of list) {
      assert.equal(entry.includes('*'), false, `${name} carries a wildcard: ${entry}`);
      assert.match(entry, /^(?:https|wss):\/\/[a-z0-9.-]+$/, `${name} names something other than an exact origin: ${entry}`);
      assert.equal(new URL(entry).origin, entry, `${name} entry is not an origin: ${entry}`);
    }
  }
  assert.deepEqual(lists.connect_domains, lists.connectDomains, 'the ChatGPT alias declares the same connections');
  assert.deepEqual(lists.resource_domains, lists.resourceDomains, 'the ChatGPT alias declares the same resources');
});

test('each regional pattern expands to one exact host per region, and the page keeps the patterns to check', async () => {
  const {lists: {connectDomains}, page} = await declared(deployed);
  const expected = ['https://files.oaiusercontent.com',
    ...FILE_HOST_REGIONS.map(region => `https://sdmntpr${region}.oaiusercontent.com`),
    ...FILE_HOST_REGIONS.map(region => `https://oaisdmntpr${region}.blob.core.windows.net`)];
  for (const host of expected) assert.ok(connectDomains.includes(host), 'connect-src lacks ' + host);
  const files = connectDomains.filter(entry => /oaiusercontent\.com|blob\.core\.windows\.net/.test(entry));
  assert.deepEqual(files.sort(), expected.sort(), 'connect-src names exactly the configured hosts');
  assert.deepEqual(page, deployed.split(','), 'the page receives the configured list as written');
});

test('a whole-domain wildcard is refused rather than declared', async () => {
  for (const wide of ['https://*.blob.core.windows.net', 'https://*', 'https://*.oaiusercontent.com']) {
    const env = stubRuntime({FILE_DOWNLOAD_ORIGINS: wide});
    env.ASSETS.fetch = async () => new Response(app, {headers: {'Content-Type': 'text/html; charset=utf-8'}});
    const {result, error} = await rpc(env, 'resources/read', {uri: UI_RESOURCE});
    assert.equal(result, undefined, wide + ' was declared');
    assert.match(JSON.stringify(error), /INVALID_UI_CONFIGURATION|wildcards/, wide);
  }
});
