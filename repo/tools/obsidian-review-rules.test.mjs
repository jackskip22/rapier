// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PLUGINS = [
  {label: 'jxl-obsidian', dir: path.join(ROOT, 'repo/jxl-obsidian'), id: 'jpeg-xl'},
  {label: 'video-shrinker-obsidian', dir: path.join(ROOT, 'apps/video-shrinker/obsidian'), id: 'video-shrinker'},
];

function walk(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, {withFileTypes: true})) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(full));
    else if (/\.(ts|mts|mjs|js)$/.test(e.name)) out.push(full);
  }
  return out;
}

test('both Obsidian plugins pass Obsidian review rules and carry nothing to buy, with the Buy Me a Coffee link', () => {
  for (const p of PLUGINS) {
    const rawM = fs.readFileSync(path.join(p.dir, 'manifest.json'), 'utf8');
    const m = JSON.parse(rawM);
    const v = JSON.parse(fs.readFileSync(path.join(p.dir, 'versions.json'), 'utf8'));
    const pkg = JSON.parse(fs.readFileSync(path.join(p.dir, 'package.json'), 'utf8'));
    const css = fs.readFileSync(path.join(p.dir, 'styles.css'), 'utf8');

    assert.equal(m.fundingUrl, 'https://buymeacoffee.com/rapier', p.label + ' carries the Buy Me a Coffee link');
    assert.doesNotMatch(rawM, /patreon|ko-fi|paypal|sponsor/i, p.label + ' manifest must carry no other funding links');
    assert.equal(m.id, p.id);
    assert.match(m.id, /^[a-z0-9-]+$/);
    assert.doesNotMatch(m.id, /obsidian/i);
    assert.doesNotMatch(m.name, /obsidian/i);
    assert.ok(m.description && m.description.length <= 250 && m.description.endsWith('.'));
    assert.equal(m.isDesktopOnly, false);
    assert.equal(m.version, pkg.version);
    assert.equal(v[m.version], m.minAppVersion, p.label + ' versions.json must map current version to minAppVersion');
    assert.ok(css.trim().length > 0);

    for (const f of walk(path.join(p.dir, 'src'))) {
      const code = fs.readFileSync(f, 'utf8');
      assert.doesNotMatch(code, /\.innerHTML\s*=/, f + ' must not assign innerHTML');
      assert.doesNotMatch(code, /\bhotkeys\s*:/, f + ' must not set default hotkeys');
      assert.doesNotMatch(code, /\bfetch\s*\(\s*['"]https?:/, f + ' must not make unrequested remote network requests');
      assert.doesNotMatch(code, /new\s+XMLHttpRequest\b|new\s+WebSocket\b/, f + ' must not open XHR or WebSocket');
      assert.doesNotMatch(code, /registerDomEvent\(\s*document\b/, f + ' must prefer activeDocument over global document');
    }
  }
});
