import {spawnSync} from 'node:child_process';
import {mkdirSync, writeFileSync, existsSync, readFileSync} from 'node:fs';
import {resolve, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export const SUITES = [
  ['tools/replay-vectors.mjs', 'decision vectors'],
  ['tools/replay-adapters.mjs', 'adapter vectors'],
  ['tools/check-source-store.mjs', 'source store'],
  ['tools/check-schemas.mjs', 'output schemas'],
  ['tools/check-exactness-fuzz.mjs', 'source exactness'],
  ['tools/check-kernel-model.mjs', 'kernel model'],
  ['tools/check-sinks-ast.mjs', 'independent sink census'],
  ['tools/check-plain-paste.mjs', 'plain paste behavior'],
  ['tools/check-math-strip.mjs', 'the phone math strip finds the formula the document renders'],
  ['tools/check-segment-matches.mjs', 'segment correspondence'],
  ['tools/check-inline-source.mjs', 'whole inline run behavior'],
  ['tools/check-document-checks.mjs', 'document diagnostics'],
  ['tools/check-complete-excerpt.mjs', 'complete excerpt closure and exact materialization'],
  ['tools/check-rendered-edits.mjs', 'grapheme-safe rendered-edit planning'],
  ['tools/check-recovery-policy.mjs', 'recovery admission and candidate selection'],
  ['tools/check-journal-records.mjs', 'explicit journal record law and restored replay'],
  ['tools/check-profile-seams.mjs', 'build profile seams (R76)'],
  ['tools/check-kit.mjs', 'standard kit'],
  ['tools/check-line-endings.mjs', 'LF-only owners read CR/CRLF/LF alike (R77, GrokA3-7)'],
  ['tools/check-paper.mjs', 'wet-media conservation and physical consequences'],
  ['tools/check-pdfjs-pins.mjs', 'the PDF reader\'s one root over its pinned files, and the plug-in refusing a set that is not theirs'],
];

export const QUALIFY_SUITE_SCRIPTS = SUITES.map(([script]) => script);

export function runQualifyHeadless() {
  const results = SUITES.map(([script, label]) => {
    const outcome = spawnSync(process.execPath, [resolve(root, script)], {cwd: root, encoding: 'utf8'});
    process.stdout.write(outcome.stdout || '');
    process.stderr.write(outcome.stderr || '');
    const ok = outcome.status === 0 && !outcome.error && !outcome.signal;
    const text = String(outcome.stdout || '').trim();
    const lines = text.split('\n');
    let summary = lines.find(line => /\d+ passed, \d+ failed|reject \+ \d+ accept/.test(line)) || lines[lines.length - 1] || '';
    if (/^[}\]]$/.test(summary)) {
      try {
        const report = JSON.parse(text);
        if (Number.isInteger(report.passed) && Number.isInteger(report.failed)) summary = report.passed + ' passed, ' + report.failed + ' failed';
        else if (report.ok === true) summary = 'ok' + (Number.isInteger(report.checks) ? ': ' + report.checks + ' checks' : '');
      } catch (_) {}
    }
    const counted = /(\d+) passed, (\d+) failed/.exec(summary) || /(\d+) reject \+ (\d+) accept/.exec(summary);
    return {script, label, ok, summary, passed: counted ? Number(counted[1]) + (/reject/.test(summary) ? Number(counted[2]) : 0) : null, failed: counted && !/reject/.test(summary) ? Number(counted[2]) : ok ? 0 : null};
  });

  const failed = results.filter(row => !row.ok);
  const buildPath = resolve(root, 'dist/BUILD.json');
  let build = null;
  if (existsSync(buildPath)) {
    try {
      const receipt = JSON.parse(readFileSync(buildPath, 'utf8'));
      build = {sha256: receipt.editor?.sha256 || null, release: receipt.release || null, mode: receipt.mode || null};
    } catch (_) { build = null; }
  }
  mkdirSync(resolve(root, 'dist'), {recursive: true});
  const receipt = {ranAt: new Date().toISOString(), node: process.version, green: !failed.length, build, suites: results.map(({script, label, ok, summary, passed, failed}) => ({script, label, ok, summary, passed, failed}))};
  writeFileSync(resolve(root, 'dist/qualify.json'), JSON.stringify(receipt, null, 2) + '\n');
  console.log(failed.length
    ? `qualify-headless: FAILED -- ${failed.map(row => row.label).join(', ')} did not pass (${results.length - failed.length}/${results.length} suites green)`
    : `qualify-headless: all green -- ${results.length}/${results.length} suites passed (${SUITES.map(([, label]) => label).join(', ')})`);
  return {ok: !failed.length, receipt};
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const {ok} = runQualifyHeadless();
  process.exit(ok ? 0 : 1);
}
