import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';
import {declarations} from './check-satellite-support.mjs';
import * as MarkdownLayout from '../layout/markdown.mjs';
import * as Assets from '../images/assets.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..');

function extractWelcomeRefs(engineSrc) {
  const refs = {};
  for (const key of ['agent-diagram', 'aurora', 'rapier-sword', 'clouds']) {
    const re = new RegExp('"\\[' + key + '\\]:\\s*(data:image/[^"\\s]+)');
    const m = re.exec(engineSrc);
    assert(m, 'missing welcome ref ' + key);
    refs[key.toUpperCase()] = {href: m[1], title: ''};
  }
  return refs;
}

function buildEstimateHarness(columnWidth) {
  const engineSrc = readFileSync(resolve(REPO, 'editor/engine.js'), 'utf8');
  const linkReferences = extractWelcomeRefs(engineSrc);
  const helperNames = ['_rapierLineCount', '_rapierWysiwygWrapsAround', '_isTableBlock', '_rapierWysiwygEstimateKind', '_rapierWysiwygEstimate'];
  if (engineSrc.includes('function _rapierWysiwygPictureEstimate(')) helperNames.push('_rapierWysiwygPictureEstimate');
  const extracted = declarations(engineSrc, helperNames);
  const host = {clientWidth: columnWidth + 36};
  const ctx = vm.createContext({
    RapierMarkdownLayout: MarkdownLayout,
    RapierImageAssets: Assets,
    _isTableBlock: () => false,
    rapier: {
      semantic: {
        references: {linkReferences},
      },
    },
    document: {getElementById: id => id === 'editor-blocks' ? host : null},
    getComputedStyle: () => ({paddingLeft: '18px', paddingRight: '18px'}),
    atob: b64 => Buffer.from(b64, 'base64').toString('binary'),
    TextDecoder,
    Map, Set, Object, Array, String, Number, RegExp, Math, Uint8Array,
  });
  ctx.globalThis = ctx;
  vm.runInContext(extracted + '\nglobalThis.estimate = _rapierWysiwygEstimate;', ctx);
  return {ctx, linkReferences};
}

test('_rapierWysiwygEstimate computes aspect-ratio height estimates for welcome pictures including SVG and JPEG XL while preserving 24 px wrap=around', () => {
  const {ctx: phone, linkReferences} = buildEstimateHarness(354);
  const {ctx: desktop} = buildEstimateHarness(680);

  const agentBlock = '![How Rapier lays out a page][agent-diagram] <!--md-layout:v1 width=100%-->';
  const leadingAgentBlock = '<!--md-layout:v1 width=100%-->\n![How Rapier lays out a page][agent-diagram]';
  const auroraBlock = '![An aurora over dark hills][aurora] <!--md-layout:v1 width=100%-->';
  const swordWrap = '![A rapier with a red tassel][rapier-sword] <!--md-layout:v1 width=36% wrap=around x=70.84% y=4.138em-->';
  const cloudsBlock = '![Clouds in a blue sky][clouds] <!--md-layout:v1 align=center width=95.9861%-->';
  const unknownRemote = '![Remote](https://example.com/unknown.jpg)';

  assert.equal(phone.estimate(swordWrap), 24);
  assert.equal(desktop.estimate(swordWrap), 24);

  assert.equal(phone.estimate(agentBlock), Math.round(354 * 1194 / 611) + 28);
  assert.equal(phone.estimate(leadingAgentBlock), Math.round(354 * 1194 / 611) + 28);
  assert.equal(desktop.estimate(agentBlock), Math.round(680 * 1194 / 611) + 28);

  assert.equal(phone.estimate(auroraBlock), Math.round(354 * 360 / 640) + 28);
  assert.equal(desktop.estimate(auroraBlock), Math.round(680 * 360 / 640) + 28);

  const cloudsDims = Assets.imagePlaceholderDimensions(linkReferences.CLOUDS.href);
  assert(cloudsDims && cloudsDims.width > 0 && cloudsDims.height > 0);
  assert.equal(phone.estimate(cloudsBlock), Math.round((354 * 0.959861) * cloudsDims.height / cloudsDims.width) + 28);

  assert.equal(phone.estimate(unknownRemote), 360);
});
