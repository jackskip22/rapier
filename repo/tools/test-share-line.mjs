// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const CORE_SHARE_DECLARATIONS = [
  '_rapierPortableRequiredPlugins',
  '_rapierVendorEnvelope',
  '_rapierPackPortablePlugins',
  '_rapierPackPlainGroups',
  '_rapierUniquePayloads',
  '_rapierPortableChoices',
  '_rapierPandocDialectEnabled',
  '_rapierSetPandocDialectEnabled',
  '_rapierEditablePageFilename',
  '_rapierReadSharedDocument',
  '_rapierBuildEditablePage',
  '_rapierPrepareEditablePage',
  '_rapierReadableWithoutScripts',
  '_rapierPortableLacks',
  '_rapierEditablePageCarries',
  '_rapierEditablePageKeeps',
  '_rapierQuoteHold',
  '_rapierQuoteLook',
  '_rapierQuoteWiden',
  '_rapierQuotePicture',
  '_rapierQuoteCurrent',
  '_rapierQuoteCardDocument',
];

test('core keeps Save, PNG quote-card intake, selection excerpt planning, and Settings quote hold', () => {
  const shareText = fs.readFileSync(path.join(ROOT, 'editor/share.js'), 'utf8');
  for (const name of CORE_SHARE_DECLARATIONS) {
    assert.match(shareText, new RegExp('\\bfunction\\s+' + name + '\\b'), name + ' stays in editor/share.js');
  }
  assert.equal(fs.existsSync(path.join(ROOT, 'editor/excerpt-source.mjs')), true);
  assert.equal(fs.existsSync(path.join(ROOT, 'agent/visual.mjs')), true);
});
