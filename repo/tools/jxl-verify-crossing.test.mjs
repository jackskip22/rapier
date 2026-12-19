// SPDX-License-Identifier: MIT
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import acorn from '../agent/vendor/acorn.mjs';
import {scriptReserved, staticReservedProperties, verifyCrossingNames} from './jxl-property-mangle.mjs';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..');

function source(name) {
  const raw = readFileSync(join(repo, 'images/jxl/v7', name), 'utf8'), comments = [];
  acorn.parse(raw, {ecmaVersion: 'latest', sourceType: 'module', onComment: comments});
  let code = '', last = 0;
  for (const {start, end} of comments) { code += raw.slice(last, start) + ' '; last = end; }
  return code + raw.slice(last);
}

test('the resumable and ordinary verifier share registered cross-file property names', () => {
  const scripts = new Map([['verify.mjs', source('verify.mjs')], ['resumable.mjs', source('verify-steps.mjs')]]);
  const reserved = new Map([...scripts].map(([file, code]) => [file, scriptReserved(code)]));
  verifyCrossingNames(scripts, staticReservedProperties(repo), reserved);
});

test('DECODE-FAST kernel views and entropy readers pass the bundle crossing gate', () => {
  const scripts = new Map([
    ['polyfill.mjs', readFileSync(join(repo, 'images/jxl/kernel-engine.mjs'), 'utf8')],
    ['decode.mjs', readFileSync(join(repo, 'images/jxl/decode-entropy.mjs'), 'utf8')],
  ]);
  const reserved = new Map([...scripts].map(([name, code]) => [name, scriptReserved(code)]));
  verifyCrossingNames(scripts, staticReservedProperties(repo), reserved);
});
