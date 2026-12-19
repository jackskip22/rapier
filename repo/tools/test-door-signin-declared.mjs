// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {stubRuntime, appsRpc, rpc} from './witnesses/_hosted-lib.mjs';

const OPEN = [{type: 'noauth'}, {type: 'oauth2', scopes: ['rapier:read', 'rapier:write']}];

for (const [label, call] of [['an Apps host', appsRpc], ['any other host', rpc]]) {
  test(`on /mcp, open declares noauth and oauth2 and every other tool noauth, for ${label}`, async () => {
    const tools = (await call(stubRuntime(), 'tools/list', {})).result.tools;
    assert.ok(tools.some(tool => tool.name === 'open'));
    for (const tool of tools) {
      const declared = tool.name === 'open' ? OPEN : [{type: 'noauth'}];
      assert.deepEqual(tool.securitySchemes, declared, tool.name);
      assert.deepEqual(tool._meta?.securitySchemes, declared, tool.name + ' _meta');
    }
  });
}
