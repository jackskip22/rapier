// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');

test('embed.html paints matching dark tokens before module scripts, _redirects handles /embed/, and stage-site inlines RAPIER_FONTS', () => {
  const embedHtml = fs.readFileSync(path.join(ROOT, 'embed.html'), 'utf8');
  const darkMedia = embedHtml.match(/@media\s*\(prefers-color-scheme:\s*dark\)\s*\{\s*:root:not\(\[data-theme="light"\]\)\s*\{([^}]+)\}\s*\}/);
  assert.ok(darkMedia, 'embed.html defines prefers-color-scheme: dark rule for :root:not([data-theme="light"])');
  for (const token of ['--bg:#000000', '--ink:#ffffff', '--row:#181818', '--stage:#121212', 'color-scheme:dark']) {
    assert.ok(darkMedia[1].replace(/\s+/g, '').includes(token), `dark first-paint rule defines ${token}`);
  }
  const redirects = fs.readFileSync(path.join(ROOT, '_redirects'), 'utf8');
  assert.match(redirects, /^\/embed\/\s+\/embed\s+308$/m, '_redirects redirects /embed/ to /embed');
  const stageSite = fs.readFileSync(path.join(ROOT, 'tools/stage-site.mjs'), 'utf8');
  assert.match(stageSite, /RAPIER_FONTS/, 'stage-site.mjs replaces /* RAPIER_FONTS */ when staging embed.html');
});

test('rapier-embed allows same-origin https://rapier.website/embed offline while refusing cross-origin hosted fetches offline', async () => {
  const {Rapier} = await import('../packages/rapier-embed/embed.mjs');
  const makeEnv = origin => {
    const u = new URL(origin + '/embed');
    const doc = {
      nodeType: 9,
      createElement: tag => ({
        nodeType: 1, tagName: tag.toUpperCase(), style: {},
        setAttribute() {}, getAttribute: () => null, removeAttribute() {},
        addEventListener() {}, removeEventListener() {}, remove() {},
        get ownerDocument() { return doc; },
      }),
      body: {append() {}},
      documentElement: {append() {}},
    };
    const win = {
      location: {href: u.href, origin: u.origin, protocol: u.protocol, hostname: u.hostname, pathname: u.pathname},
      origin: u.origin,
      navigator: {onLine: false},
      crossOriginIsolated: false,
      addEventListener() {}, removeEventListener() {},
      setTimeout: () => 1, clearTimeout() {},
    };
    doc.defaultView = win;
    const container = {nodeType: 1, tagName: 'DIV', ownerDocument: doc, append() {}, replaceChildren() {}};
    return {container};
  };

  const cross = Rapier.mount(makeEnv('https://example.com').container, {src: 'https://rapier.website/embed/rapier.html'});
  await assert.rejects(cross.ready, err => err?.code === 'offline');
  cross.disconnect();

  const same = Rapier.mount(makeEnv('https://rapier.website').container, {src: '/embed/rapier.html'});
  let immediateOffline = false;
  await Promise.race([
    same.ready.catch(err => { if (err?.code === 'offline') immediateOffline = true; }),
    new Promise(r => setTimeout(r, 30)),
  ]);
  assert.equal(immediateOffline, false, 'same-origin /embed/rapier.html must not be preflight-refused offline');
  same.disconnect();
});
