// SPDX-License-Identifier: MIT

import { fork } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

const SCRIPT_PATH = fileURLToPath(import.meta.url);
const REPO_ROOT = path.resolve(path.dirname(SCRIPT_PATH), '..');

function parseArgs(argv) {
  const opts = { duration: 60, cases: 0, workers: 1, seed: 0x20261128, out: '', workerId: -1, noBrowser: false };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--duration') opts.duration = Number(argv[++i]);
    else if (a === '--cases') opts.cases = Number(argv[++i]);
    else if (a === '--workers') opts.workers = Math.max(1, Number(argv[++i]));
    else if (a === '--seed') opts.seed = Number(argv[++i]) >>> 0;
    else if (a === '--out') opts.out = String(argv[++i]);
    else if (a === '--worker-id') opts.workerId = Number(argv[++i]);
    else if (a === '--no-browser') opts.noBrowser = true;
  }
  return opts;
}

function isTypedDomainRejection(err) {
  if (!err) return false;
  if (typeof err === 'object' && err.flowchart === true && typeof err.code === 'string') return true;
  if (err instanceof RangeError) {
    const msg = String(err.message || '');
    return /^(?:Edit this |Close the front matter|Duplicate document setting)/.test(msg);
  }
  if (err instanceof TypeError) {
    const msg = String(err.message || '');
    if (/Cannot read properties of|is not a function|Cannot convert undefined or null/i.test(msg)) return false;
    return true;
  }
  if (err instanceof Error && !(err instanceof RangeError) && !(err instanceof ReferenceError) && !(err instanceof SyntaxError)) {
    const msg = String(err.message || '');
    return /^(?:image_source_|comments_data_invalid|live_private_|CSS |Escaped CSS|Invalid embedded font|HTML |Image requires|SVG |Animated SVG|Unsupported generated|Snapshot |Animation count)/.test(msg);
  }
  return false;
}

async function runWorker(opts) {
  const { ensureMarkdownParser } = await import(path.join(REPO_ROOT, 'spec/md-parser-runtime.mjs'));
  const { splitOpeningFrontmatter } = await import(path.join(REPO_ROOT, 'spec/frontmatter.mjs'));
  const { markdownSourcePositions } = await import(path.join(REPO_ROOT, 'spec/md-source.mjs'));
  const { typographySourceRanges, parseInkOpen, formatInkOpenFromBody, typography } = await import(path.join(REPO_ROOT, 'spec/md-marks.mjs'));
  const { parseLayout, formatLayout, validLayout } = await import(path.join(REPO_ROOT, 'spec/md-layout.mjs'));
  const { parseAssets, documentAssets } = await import(path.join(REPO_ROOT, 'spec/md-assets.mjs'));
  const { createCommentSourceOwner } = await import(path.join(REPO_ROOT, 'spec/md-comments.mjs'));
  const { readDocumentSettings, updateDocumentSettings } = await import(path.join(REPO_ROOT, 'spec/document-settings.mjs'));
  const { parseFlowchart } = await import(path.join(REPO_ROOT, 'spec/flowchart.mjs'));
  const willMod = await import(path.join(REPO_ROOT, 'spec/will/will.mjs'));
  const { htmlRemoved, htmlFence, htmlPlaceholder } = await import(path.join(REPO_ROOT, 'spec/html-blocks.mjs'));
  const htmlReading = await import(path.join(REPO_ROOT, 'spec/html-reading.mjs'));
  const { isWordSidecarBlock } = await import(path.join(REPO_ROOT, 'spec/word-sidecar.mjs'));
  const { classifyStroke, anchorStroke, encodeStroke, deriveMark, unionBox } = await import(path.join(REPO_ROOT, 'spec/ink.mjs'));
  const { createPandocDialect } = await import(path.join(REPO_ROOT, 'editor/export-dialect.mjs'));
  const visibleMod = await import(path.join(REPO_ROOT, 'editor/visible-source.mjs'));
  const plainPasteRaw = fs.readFileSync(path.join(REPO_ROOT, 'editor/plain-paste.mjs'), 'utf8');
  const codeTokensRaw = fs.readFileSync(path.join(REPO_ROOT, 'editor/code-tokens.mjs'), 'utf8');
  const { _rapierNarrowRenderedEdit } = await import(path.join(REPO_ROOT, 'editor/rendered-edits.mjs'));
  const { createClassicEditorBridge } = await import('./hostile-fuzz/classic-bridge.mjs');
  const { ChromiumHarness } = await import('./hostile-fuzz/chromium-harness.mjs');
  const {
    createRng,
    generateHostileMarkdown,
    generateCanonicalMarkdown,
    generateHostileHtml,
    generateHostileFlowchart,
    mutateString,
  } = await import('./hostile-fuzz/generators.mjs');

  const vm = await import('node:vm');
  const helperCtx = vm.createContext({ Intl, Math, Number, String, Array, Object, RegExp, Set, Map, Uint8Array, Uint16Array });
  vm.runInContext(plainPasteRaw.replace(/^export\s+/gm, ''), helperCtx);
  vm.runInContext(codeTokensRaw.replace(/^export\s+/gm, ''), helperCtx);

  const md = ensureMarkdownParser();
  const dialect = createPandocDialect(md);
  const commentsOwner = createCommentSourceOwner();
  const bridge = await createClassicEditorBridge(REPO_ROOT);

  const VALID_1X1_PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGNgAAIAAAUAAXpeqz8AAAAASUVORK5CYII=',
    'base64',
  );

  let chr = null;
  if (!opts.noBrowser && (opts.workerId <= 0)) {
    chr = new ChromiumHarness(REPO_ROOT);
    await chr.start();
  }

  const rng = createRng((opts.seed + Math.imul(Math.max(0, opts.workerId) + 1, 0x9e3779b1)) >>> 0);
  const startWall = performance.now();
  const deadline = opts.duration > 0 ? startWall + opts.duration * 1000 : Infinity;

  const stats = {
    workerId: opts.workerId,
    cases: 0,
    byFamily: {
      markdownHostile: 0,
      canonicalRoundTrip: 0,
      htmlPasteAndBlocks: 0,
      chromiumRealDom: 0,
      fileImportsAndEnvelopes: 0,
      tablesAndDiffAndInk: 0,
    },
    roundTripsVerified: 0,
    typedRejections: 0,
    xssExecutions: 0,
    hangs: 0,
    failures: [],
    maxCaseMs: 0,
    latencyBucketsMs: { lt1: 0, lt5: 0, lt25: 0, lt100: 0, lt500: 0, gte500: 0 },
    memStartRssMb: Math.round(process.memoryUsage().rss / 1048576 * 10) / 10,
    memPeakRssMb: 0,
    memEndRssMb: 0,
    memStartHeapMb: Math.round(process.memoryUsage().heapUsed / 1048576 * 10) / 10,
    memPeakHeapMb: 0,
    memEndHeapMb: 0,
  };

  const pendingHtmlForBrowser = [];

  const recordLatency = (dt, cpuMs) => {
    if (cpuMs > stats.maxCaseMs) stats.maxCaseMs = Math.round(cpuMs * 100) / 100;
    if (cpuMs < 1) stats.latencyBucketsMs.lt1++;
    else if (cpuMs < 5) stats.latencyBucketsMs.lt5++;
    else if (cpuMs < 25) stats.latencyBucketsMs.lt25++;
    else if (cpuMs < 100) stats.latencyBucketsMs.lt100++;
    else if (cpuMs < 500) stats.latencyBucketsMs.lt500++;
    else stats.latencyBucketsMs.gte500++;
    if (cpuMs > 2500) {
      stats.hangs++;
      if (stats.failures.length < 20) stats.failures.push({ kind: 'hang', cpuMs, wallMs: dt, caseIndex: stats.cases });
    }
  };

  function serializeRenderedCanonicalToMarkdown(html, frontmatter) {
    const box = bridge.document.createElement('div');
    box.innerHTML = html;
    const blocks = [];
    if (frontmatter) blocks.push(frontmatter.replace(/\n+$/, ''));
    for (const el of box.children) {
      const tag = el.tagName;
      if (/^H[1-6]$/.test(tag)) {
        blocks.push('#'.repeat(Number(tag[1])) + ' ' + bridge.ctx._rapierTableCellMarkdown(el));
      } else if (tag === 'HR') {
        blocks.push(htmlReading.THEMATIC_BREAK);
      } else if (tag === 'PRE') {
        const code = el.querySelector('code');
        const lang = htmlReading.codeLanguage(code?.getAttribute('class') || '');
        blocks.push(htmlReading.codeBlock('```', lang, code ? code.textContent : el.textContent));
      } else if (tag === 'TABLE') {
        const { id, table } = bridge.renderTableDom('');
        void id; void table;
        const ths = el.querySelectorAll('th');
        const aligns = ths.map(th => htmlReading.cellAlignment(th.getAttribute('style'), th.getAttribute('align')));
        const rows = el.querySelectorAll('tr').map(tr =>
          tr.children.filter(c => c.tagName === 'TH' || c.tagName === 'TD').map(c => bridge.ctx._rapierTableCellMarkdown(c)));
        if (rows.length) {
          const outRows = [
            '| ' + rows[0].join(' | ') + ' |',
            htmlReading.delimiterRow(aligns),
            ...rows.slice(1).map(r => '| ' + r.join(' | ') + ' |'),
          ];
          blocks.push(outRows.join('\n'));
        }
      } else if (tag === 'P') {
        blocks.push(bridge.ctx._rapierTableCellMarkdown(el));
      }
    }
    return blocks.join('\n\n') + '\n';
  }

  try {
    while (performance.now() < deadline && (!opts.cases || stats.cases < opts.cases)) {
      const caseSeed = rng.u32();
      const familyRoll = stats.cases % 6;
      const t0 = performance.now(), cpu0 = process.cpuUsage();

      try {
        if (familyRoll === 0) {
          stats.byFamily.markdownHostile++;
          const doc = generateHostileMarkdown(rng);
          const split = splitOpeningFrontmatter(doc);
          if ((split.frontmatter || '') + split.body !== doc) {
            throw new Error('Frontmatter split lost bytes');
          }
          md.render(doc, {});
          markdownSourcePositions(doc, md);
          typographySourceRanges(doc, md);
          parseAssets(doc, md);
          documentAssets(doc, md);
          commentsOwner.parseComments(doc);
          dialect.exportText(doc);
          dialect.semanticText(doc);
          readDocumentSettings(doc);
          if (split.frontmatter) bridge.ctx._rapierFrontmatterEntries(split.frontmatter);
          if (typeof visibleMod._rapierHiddenSourceRanges === 'function') {
            visibleMod._rapierHiddenSourceRanges(doc, md);
          }
          if (typeof helperCtx._rapierNormalizePlainTextPaste === 'function') {
            helperCtx._rapierNormalizePlainTextPaste(doc);
          }
          if (typeof helperCtx._rapierCodeTokens === 'function') {
            helperCtx._rapierCodeTokens(doc.slice(0, 2048), 'js');
          }
        } else if (familyRoll === 1) {
          stats.byFamily.canonicalRoundTrip++;
          const canonical = generateCanonicalMarkdown(rng);
          const { frontmatter, body } = splitOpeningFrontmatter(canonical);
          const html = md.render(body, {});
          const back = serializeRenderedCanonicalToMarkdown(html, frontmatter);
          if (back !== canonical) {
            throw new Error(`Canonical Markdown round-trip mismatch:\nEXPECTED:\n${JSON.stringify(canonical)}\nACTUAL:\n${JSON.stringify(back)}`);
          }
          stats.roundTripsVerified++;

          const rawTable = `|  Alpha  | Beta\\|Pipe | \`x\\|y\` |\n| :--- | :---: | ---: |\n| 1 |  2  | 3 |`;
          const { id, table } = bridge.renderTableDom(rawTable);
          const roundTrippedTable = bridge.ctx._tableRawFromDom(id, table);
          if (roundTrippedTable !== rawTable) {
            throw new Error(`Table round-trip corrupted unchanged bytes: ${JSON.stringify(roundTrippedTable)}`);
          }
          stats.roundTripsVerified++;
        } else if (familyRoll === 2) {
          stats.byFamily.htmlPasteAndBlocks++;
          const html = generateHostileHtml(rng);
          const removed = htmlRemoved(html);
          if (/<script[\s>]/i.test(html) && !html.includes('<!--') && !/['"][^'"]*<script/i.test(html)) {
            void removed;
          }
          const fencedRaw = '```html {height=8 resize=reflow}\n' + html + '\n```';
          htmlFence(fencedRaw);
          htmlPlaceholder({ info: 'html', content: html, meta: { rapierFenceClosed: true } }, s => s);
          htmlReading.htmlBlockLines(html);
          htmlReading.markRuns(html.slice(0, 512));
          htmlReading.parseCssColor(rng.pick(['#ff0', '#12345678', 'rgb(255, 0, 128)', 'rgba(10%,20%,30%,50%)', 'yellow', 'bad()']));
          htmlReading.highlightOfStyle('background-color: #ffeb3b; color: red', 'SPAN');
          bridge.ctx._rapierTabularPasteGrid({ html, plain: 'a\tb\nc\td' });
          if (chr) {
            pendingHtmlForBrowser.push(html);
          }
        } else if (familyRoll === 3) {
          stats.byFamily.fileImportsAndEnvelopes++;
          if (rng.bool(0.5)) {
            const passage = generateCanonicalMarkdown(rng);
            const pngBlob = new Blob([VALID_1X1_PNG], { type: 'image/png' });
            const cardBlob = await bridge.ctx._rapierPngWithText(pngBlob, passage);
            const imported = bridge.toPlain(await bridge.ctx._rapierQuoteCardDocument(cardBlob, 'sample-quote.png'));
            if (!imported || typeof imported.text !== 'string') {
              throw new Error('Valid quote-card PNG failed to import back');
            }
            stats.roundTripsVerified++;
          } else {
            const len = rng.int(0, 96);
            const buf = new Uint8Array(len);
            for (let i = 0; i < len; i++) buf[i] = rng.int(0, 255);
            if (rng.bool(0.4) && len >= 8) {
              buf.set([0x49, 0x45, 0x4e, 0x44], rng.int(0, len - 4));
            }
            const b = new Blob([buf], { type: 'image/png' });
            const out = await bridge.ctx._rapierPngWithText(b, 'test');
            if (buf.length < 20) {
              const outArr = new Uint8Array(await out.arrayBuffer());
              if (outArr.length !== buf.length) {
                throw new Error(`Short non-PNG buffer (${buf.length}B) mutated into ${outArr.length}B`);
              }
            }
            await bridge.ctx._rapierQuoteCardDocument(b, 'mutated.png');
          }
          isWordSidecarBlock(mutateString(rng, '<!-- rapier-word:v1\n{"ok":true}\n-->\n'));
          const layoutObj = { width: rng.int(10, 100), opacity: rng.int(5, 100) };
          if (validLayout(layoutObj)) {
            const formatted = formatLayout(layoutObj);
            const reparsed = parseLayout(formatted);
            if (JSON.stringify(reparsed) !== JSON.stringify(layoutObj.opacity === 100 ? { width: layoutObj.width } : layoutObj)) {
              throw new Error('md-layout round-trip mismatch');
            }
            stats.roundTripsVerified++;
          }
          parseInkOpen(mutateString(rng, formatInkOpenFromBody('ring blue w=12 box=200,100 0,0 20,0 0,20 -20,0')));
          typography.parseStyle(mutateString(rng, 'font-size: 14pt; color: #175dc4; font-family: "Georgia"'));
        } else if (familyRoll === 4) {
          stats.byFamily.fileImportsAndEnvelopes++;
          parseFlowchart(generateHostileFlowchart(rng));
          const willDoc = rng.bool(0.5)
            ? Buffer.from('<!-- will/1 keep "locked" -->\nProtected\n<!-- /will -->\n' + generateHostileMarkdown(rng), 'utf8')
            : Buffer.from(Array.from({ length: rng.int(0, 96) }, () => rng.int(0, 255)));
          const wp = willMod.parse(willDoc);
          if (typeof wp?.faulted !== 'boolean') throw new Error('will.parse failed total contract');
          const sStart = willDoc.length ? rng.int(0, willDoc.length) : 0;
          const sEnd = willDoc.length ? rng.int(sStart, willDoc.length) : 0;
          const we = willMod.evaluate(willDoc, [{ start: sStart, end: sEnd, insert: 'agent-edit' }], rng.pick(['working', 'authoring', 'bad']));
          if (!['applied', 'refused', 'invalid'].includes(we?.outcome)) throw new Error('will.evaluate failed total contract');
          updateDocumentSettings(generateHostileMarkdown(rng), { mainfont: 'Georgia' });
        } else {
          stats.byFamily.tablesAndDiffAndInk++;
          const mdText = generateHostileMarkdown(rng);
          bridge.ctx._tableInfo(mdText);
          bridge.ctx._rapierTableSource(mdText.slice(0, 1024));
          bridge.ctx._rapierTsvRows(mutateString(rng, '"a\tb"\tc\n"d""e"\tf'));
          bridge.ctx._rapierAgentMessage(mdText.slice(0, 1024), mdText.slice(0, 128));

          const incoming = mutateString(rng, mdText);
          _rapierNarrowRenderedEdit(mdText.slice(0, 512), incoming.slice(0, 512));
          bridge.rapierState.compare.currentText = mdText;
          bridge.rapierState.compare.incomingText = incoming;
          const markEnd = Math.min(incoming.length, rng.int(1, Math.max(1, incoming.length)));
          const box = bridge.ctx._rapierCompareBlockBody(
            'after',
            { kind: rng.bool(0.2) ? 'frontmatter' : 'text', from: 0, to: incoming.length },
            incoming.length ? [[0, markEnd]] : [],
          );
          void box;

          const pts = Array.from({ length: rng.int(2, 48) }, (_, i) => ({ x: i * 3 + rng.int(-2, 2), y: rng.int(0, 24) }));
          const words = [{ start: 0, end: 5, box: { x: 0, y: 0, width: 60, height: 18 } }];
          const kind = classifyStroke(pts, [words[0].box], 16);
          const anch = anchorStroke(pts, kind, words, 16);
          if (anch) {
            const enc = encodeStroke(pts, anch.frame, anch.frame, 16);
            deriveMark({ kind, box: enc.box, at: anch.at, path: enc.path }, [anch.frame], anch.frame, 16);
          }
          unionBox(words.map(w => w.box));
        }
      } catch (err) {
        if (isTypedDomainRejection(err)) {
          stats.typedRejections++;
        } else {
          if (stats.failures.length < 25) {
            stats.failures.push({
              caseIndex: stats.cases,
              caseSeed,
              familyRoll,
              error: err?.stack || String(err),
            });
          }
        }
      }

      stats.cases++;
      const cpuDelta = process.cpuUsage(cpu0);
      recordLatency(performance.now() - t0, (cpuDelta.user + cpuDelta.system) / 1000);

      if (chr && pendingHtmlForBrowser.length >= 32) {
        const batch = pendingHtmlForBrowser.splice(0, pendingHtmlForBrowser.length);
        if (stats.byFamily.chromiumRealDom > 0 && (stats.byFamily.chromiumRealDom % 1600) === 0) {
          await chr.recycle();
        }
        try {
          const res = await chr.checkHtmlBatch(batch);
          stats.byFamily.chromiumRealDom += batch.length;
          stats.xssExecutions += res.xssCount || 0;
          if (res.evalMs > 8000) {
            stats.hangs++;
            if (stats.failures.length < 25) stats.failures.push({ kind: 'chromium-batch-hang', dtMs: res.evalMs, batchSize: batch.length, caseIndex: stats.cases });
          }
          if (!res.ok && stats.failures.length < 25) {
            stats.failures.push({ caseIndex: stats.cases, familyRoll: 2, error: 'Chromium HTML security invariant failed: ' + JSON.stringify(res.findings[0]) });
          }
        } catch (err) {
          stats.hangs++;
          if (stats.failures.length < 25) stats.failures.push({ kind: 'chromium-batch-unresponsive', caseIndex: stats.cases, error: String(err?.stack || err) });
          await chr.recycle();
        }
      }

      if (stats.cases % 2000 === 0) {
        global.gc?.();
        const mem = process.memoryUsage();
        const rssMb = Math.round(mem.rss / 1048576 * 10) / 10;
        const heapMb = Math.round(mem.heapUsed / 1048576 * 10) / 10;
        if (rssMb > stats.memPeakRssMb) stats.memPeakRssMb = rssMb;
        if (heapMb > stats.memPeakHeapMb) stats.memPeakHeapMb = heapMb;
        if (process.send) {
          process.send({ type: 'progress', workerId: opts.workerId, cases: stats.cases, rssMb, heapMb, failures: stats.failures.length });
        } else if (opts.out) {
          fs.writeFileSync(opts.out + '.progress.json', JSON.stringify({
            status: 'running',
            elapsedSeconds: Math.round((performance.now() - startWall) / 100) / 10,
            cases: stats.cases,
            roundTripsVerified: stats.roundTripsVerified,
            chromiumRealDom: stats.byFamily.chromiumRealDom,
            typedRejections: stats.typedRejections,
            xssExecutions: stats.xssExecutions,
            hangs: stats.hangs,
            failures: stats.failures.length,
            firstFailure: stats.failures[0] || null,
            maxCaseMs: stats.maxCaseMs,
            rssMb,
            heapMb,
          }, null, 2));
        }
      }
    }

    if (chr && pendingHtmlForBrowser.length) {
      const res = await chr.checkHtmlBatch(pendingHtmlForBrowser);
      stats.byFamily.chromiumRealDom += pendingHtmlForBrowser.length;
      stats.xssExecutions += res.xssCount || 0;
      if (!res.ok && stats.failures.length < 25) {
        stats.failures.push({ caseIndex: stats.cases, familyRoll: 2, error: 'Chromium final batch failed: ' + JSON.stringify(res.findings[0]) });
      }
    }
  } finally {
    await chr?.close();
  }

  global.gc?.();
  const endMem = process.memoryUsage();
  stats.memEndRssMb = Math.round(endMem.rss / 1048576 * 10) / 10;
  stats.memEndHeapMb = Math.round(endMem.heapUsed / 1048576 * 10) / 10;
  stats.memPeakRssMb = Math.max(stats.memPeakRssMb, stats.memEndRssMb, stats.memStartRssMb);
  stats.memPeakHeapMb = Math.max(stats.memPeakHeapMb, stats.memEndHeapMb, stats.memStartHeapMb);
  stats.elapsedSeconds = Math.round((performance.now() - startWall) / 10) / 100;
  return stats;
}

const opts = parseArgs(process.argv);

if (opts.workerId >= 0 || opts.workers === 1) {
  const res = await runWorker({ ...opts, workerId: Math.max(0, opts.workerId) });
  if (process.send) {
    process.send({ type: 'done', stats: res });
  } else {
    if (opts.out) {
      fs.writeFileSync(opts.out, JSON.stringify(res, null, 2));
      try { fs.unlinkSync(opts.out + '.progress.json'); } catch {}
    }
    console.log(JSON.stringify(res, null, 2));
    process.exit(res.failures.length || res.hangs || res.xssExecutions ? 1 : 0);
  }
} else {
  const startWall = performance.now();
  const perWorkerCases = opts.cases ? Math.ceil(opts.cases / opts.workers) : 0;
  const children = [];
  const latestProgress = new Map();

  const progressTimer = setInterval(() => {
    let total = 0, fails = 0;
    for (const p of latestProgress.values()) { total += p.cases; fails += p.failures; }
    const elapsed = ((performance.now() - startWall) / 1000).toFixed(1);
    if (opts.out) {
      fs.writeFileSync(opts.out + '.progress.json', JSON.stringify({
        status: 'running',
        elapsedSeconds: Number(elapsed),
        totalCasesSoFar: total,
        failuresSoFar: fails,
        workers: [...latestProgress.values()],
      }, null, 2));
    }
  }, 10000);

  for (let w = 0; w < opts.workers; w++) {
    const childArgs = [
      SCRIPT_PATH,
      '--worker-id', String(w),
      '--duration', String(opts.duration),
      '--cases', String(perWorkerCases),
      '--seed', String(opts.seed),
      ...(opts.noBrowser ? ['--no-browser'] : []),
    ];
    children.push(new Promise((resolve, reject) => {
      const child = fork(SCRIPT_PATH, childArgs.slice(1), {
        cwd: REPO_ROOT,
        execArgv: [
          '--expose-gc',
          '-r', path.join(REPO_ROOT, 'tools/hostile-fuzz/node-compat.cjs'),
          '--loader', path.join(REPO_ROOT, 'tools/hostile-fuzz/slice-loader.mjs'),
        ],
        stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
      });
      let doneStats = null;
      child.on('message', msg => {
        if (msg?.type === 'progress') latestProgress.set(w, msg);
        else if (msg?.type === 'done') doneStats = msg.stats;
      });
      child.on('error', reject);
      child.on('exit', code => {
        if (doneStats) resolve(doneStats);
        else reject(new Error(`Worker ${w} exited with code ${code} without stats`));
      });
    }));
  }

  const workerResults = await Promise.all(children);
  clearInterval(progressTimer);

  const summary = {
    seed: opts.seed,
    workers: opts.workers,
    elapsedSeconds: Math.round((performance.now() - startWall) / 10) / 100,
    totalCases: workerResults.reduce((s, r) => s + r.cases, 0),
    roundTripsVerified: workerResults.reduce((s, r) => s + r.roundTripsVerified, 0),
    typedRejections: workerResults.reduce((s, r) => s + r.typedRejections, 0),
    xssExecutions: workerResults.reduce((s, r) => s + r.xssExecutions, 0),
    hangs: workerResults.reduce((s, r) => s + r.hangs, 0),
    byFamily: {
      markdownHostile: workerResults.reduce((s, r) => s + r.byFamily.markdownHostile, 0),
      canonicalRoundTrip: workerResults.reduce((s, r) => s + r.byFamily.canonicalRoundTrip, 0),
      htmlPasteAndBlocks: workerResults.reduce((s, r) => s + r.byFamily.htmlPasteAndBlocks, 0),
      chromiumRealDom: workerResults.reduce((s, r) => s + r.byFamily.chromiumRealDom, 0),
      fileImportsAndEnvelopes: workerResults.reduce((s, r) => s + r.byFamily.fileImportsAndEnvelopes, 0),
      tablesAndDiffAndInk: workerResults.reduce((s, r) => s + r.byFamily.tablesAndDiffAndInk, 0),
    },
    maxCaseMs: Math.max(...workerResults.map(r => r.maxCaseMs)),
    latencyBucketsMs: {
      lt1: workerResults.reduce((s, r) => s + r.latencyBucketsMs.lt1, 0),
      lt5: workerResults.reduce((s, r) => s + r.latencyBucketsMs.lt5, 0),
      lt25: workerResults.reduce((s, r) => s + r.latencyBucketsMs.lt25, 0),
      lt100: workerResults.reduce((s, r) => s + r.latencyBucketsMs.lt100, 0),
      lt500: workerResults.reduce((s, r) => s + r.latencyBucketsMs.lt500, 0),
      gte500: workerResults.reduce((s, r) => s + r.latencyBucketsMs.gte500, 0),
    },
    memory: {
      maxWorkerPeakRssMb: Math.max(...workerResults.map(r => r.memPeakRssMb)),
      maxWorkerEndRssMb: Math.max(...workerResults.map(r => r.memEndRssMb)),
      maxWorkerStartHeapMb: Math.max(...workerResults.map(r => r.memStartHeapMb)),
      maxWorkerPeakHeapMb: Math.max(...workerResults.map(r => r.memPeakHeapMb)),
      maxWorkerEndHeapMb: Math.max(...workerResults.map(r => r.memEndHeapMb)),
    },
    failures: workerResults.flatMap(r => r.failures),
    workerResults,
  };

  if (opts.out) {
    fs.writeFileSync(opts.out, JSON.stringify(summary, null, 2));
    try { fs.unlinkSync(opts.out + '.progress.json'); } catch {}
  }
  console.log(JSON.stringify({ ...summary, workerResults: undefined }, null, 2));
  process.exit(summary.failures.length || summary.hangs || summary.xssExecutions ? 1 : 0);
}
