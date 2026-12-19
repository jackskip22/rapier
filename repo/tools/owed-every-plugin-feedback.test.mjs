// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, readFileSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const defaultSourceRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const sourceRoot = resolve(process.env.RAPIER_TEST_SOURCE_ROOT || defaultSourceRoot);
const readSrc = rel => readFileSync(join(sourceRoot, rel), 'utf8');

test('feedback-his-rules 1: every app on every platform gets Feedback title and Report button in settings with fewer words and offline browser URL handoff', () => {
  const appFiles = [
    ['Rapier editor/site', 'repo/editor/feedback.js', /Feedback/i, /report/i, /rapier\.website\/feedback#r=/],
    ['Rapier editor UI', 'repo/editor/ui.html', /class="settings-section__title">feedback<\/div>/i, /id="feedback-report-open"[^>]*>report<\/button>/i, /feedback/i],
    ['Windows JPEG XL Converter', 'repo/windows/converter/host.js', /Feedback:/, /'Report'/, /rapier\.website\/feedback#r=/],
    ['iOS Watercolor', 'repo/ios/Watercolor/WatercolorFeedback.swift', /Feedback/i, /Report/i, /rapier\.website\/feedback#r=/],
    ['iOS JPEG XL', 'repo/ios-jpegxl/JPEGXL/UI/JXLFeedback.swift', /Feedback/i, /Report/i, /rapier\.website\/feedback#r=/],
    ['iOS Opus Converter', 'repo/ios-opus/OpusConverter/Native/OpusFeedback.swift', /Feedback/i, /Report/i, /rapier\.website\/feedback#r=/],
    ['Opus Converter app', 'apps/opus-converter/Opus.html', /id="feedback-heading"[^>]*>Feedback<\/p>/, /id="feedback-open"[^>]*>Report<\/button>/, /rapier\.website\/feedback#r=/],
    ['Video Shrinker app', 'apps/video-shrinker/shrinker.html', /id="feedback-heading"[^>]*>Feedback<\/p>/, /id="feedback-open"[^>]*>Report<\/button>/, /rapier\.website\/feedback#r=/],
  ];
  for (const [label, rel, r1, r2, r3] of appFiles) {
    assert.equal(existsSync(join(sourceRoot, rel)), true, `${label} (${rel}) must exist`);
    const txt = readSrc(rel);
    assert.match(txt, r1, `${label} failed Feedback check`);
    assert.match(txt, r2, `${label} failed Report button check`);
    assert.match(txt, r3, `${label} failed browser URL check`);
  }
});

test('feedback-his-rules 2: every feedback report from apps, site, plugins and agents writes to D1 and emails hello@rapier.website via Resend', async () => {
  const feedbackDoor = readSrc('repo/mcp/feedback-door.mjs');
  const feedbackServerSrc = readSrc('repo/feedback-server.js');
  const feedbackMailSrc = readSrc('repo/feedback-mail.js');
  assert.match(feedbackDoor, /INSERT INTO feedback/i);
  assert.match(feedbackDoor, /scheduleFeedbackMail/);
  assert.match(feedbackServerSrc, /INSERT INTO feedback/i);
  assert.match(feedbackServerSrc, /scheduleFeedbackMail|mailFeedback/);
  assert.match(feedbackMailSrc, /https:\/\/api\.resend\.com\/emails/);
  assert.match(feedbackMailSrc, /to:\s*\['hello@rapier\.website'\]/);

  const {receiveFeedback} = await import(pathToFileURL(join(sourceRoot, 'repo/feedback-server.js')).href);
  const rows = new Map();
  const stmt = (sql, args = []) => ({
    sql, args,
    bind: (...v) => stmt(sql, v),
    first: async () => rows.get(args[0]) ?? null,
    run: async () => ({success: true}),
  });
  const db = {
    prepare: sql => stmt(sql),
    batch: async ([_adm, write, _ref, lookup]) => {
      const [id, kind, message, version, source] = write.args;
      rows.set(id, {id, kind, message, version, source});
      return [{success: true}, {success: true}, {success: true}, {success: true, results: [rows.get(lookup.args[0])]}];
    },
  };
  const req = new Request('https://rapier.website/api/feedback', {
    method: 'POST',
    headers: {origin: 'https://rapier.website', 'content-type': 'application/json'},
    body: JSON.stringify({
      id: '11111111-2222-4333-8444-555555555555',
      kind: 'bug',
      message: 'Effort 10 slider test report',
      version: '1.4.1',
      source: 'jxl-obsidian',
    }),
  });
  const res = await receiveFeedback(req, {FEEDBACK_DB: db});
  assert.equal(res.status, 200);
  assert.equal(rows.size, 1);
});

test('feedback-his-rules 3: every plugin everywhere exposes the eighth tool feedback for agents and Feedback + Report for people', async () => {
  const catalog = await import(pathToFileURL(join(sourceRoot, 'repo/agent/catalog.mjs')).href);
  assert.equal(catalog.TOOLS.length, 8);
  assert.equal(catalog.TOOLS[7].name, 'feedback');

  const vsRapierPkg = JSON.parse(readSrc('repo/vscode/package.json'));
  assert.ok(vsRapierPkg.contributes.languageModelTools.some(t => t.name === 'rapier_feedback'));

  const vsJxlPkg = JSON.parse(readSrc('repo/jxl-vscode/package.json'));
  assert.ok(vsJxlPkg.contributes.commands.some(c => c.command === 'jxl.feedback' && c.title === 'Feedback'));

  const pluginChecks = [
    ['EmDash JPEG XL', 'repo/images/jxl/v7/examples/emdash/media-admin.mjs', /Feedback/, /Report/, /rapier\.website\/feedback#r=/],
    ['WordPress JPEG XL', 'repo/images/jxl/v7/examples/wordpress/admin.js', /Feedback/, /Report/, /rapier\.website\/feedback#r=/],
    ['Figma JPEG XL UI', 'repo/jxl-figma/src/ui.html', /<summary>Feedback<\/summary>/, />Report<\/button>/, /feedback/],
    ['Figma JPEG XL host', 'repo/jxl-figma/src/code.ts', /rapier\.website\/feedback#r=/, /openExternal/, /feedback/],
    ['VS Code JPEG XL', 'repo/jxl-vscode/src/feedback.ts', /FEEDBACK_SOURCE = 'jxl-vscode'/, /feedbackUrl/, /jxl-vscode/],
    ['VS Code Rapier', 'repo/vscode/src/links.ts', /FEEDBACK_SOURCE = 'rapier-vscode'/, /feedbackUrl/, /rapier-vscode/],
    ['JPEG XL for Obsidian', 'repo/jxl-obsidian/src/feedback.ts', /FEEDBACK_SOURCE = 'jxl-obsidian'/, /feedbackUrl/, /jxl-obsidian/],
    ['Shared feedback link', 'repo/shell/feedback-link.mjs', /title:\s*'Feedback'/, /report:\s*'Report'/, /https:\/\/rapier\.website\/feedback/],
  ];
  for (const [label, rel, r1, r2, r3] of pluginChecks) {
    const txt = readSrc(rel);
    assert.match(txt, r1, `${label} (${rel}) failed check 1`);
    assert.match(txt, r2, `${label} (${rel}) failed check 2`);
    assert.match(txt, r3, `${label} (${rel}) failed check 3`);
  }

  assert.match(readSrc('apps/video-shrinker/obsidian/build.mjs'), /__VIDEO_HTML__/);
  assert.match(readSrc('apps/video-shrinker/obsidian/strip.mjs'), /\.\.\/shrinker\.html/);
  assert.match(readSrc('apps/video-shrinker/shrinker.html'), /rapier\.website\/feedback#r=/);
});
