// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {launch, openPage, serve, pinnedBrowserProduct} from './witness.mjs';
import {readRealMarkdown} from './corpus/real-markdown.mjs';
import {markdownProfileCases} from './corpus/markdown-gen.mjs';
import {rng} from './witnesses/_proving-ground.mjs';
import {personFuzzSequence, personRichFixture} from './witnesses/_untouched-bytes-cells.mjs';
import {neutralizeFilePickers} from './witnesses/_share-lib.mjs';

const options = Object.fromEntries(process.argv.slice(2).map(arg => {
  assert(/^--(?:seed|steps|sequence|out|built|replay)=/.test(arg), 'Use --seed=N --steps=N [--sequence=N --out=DIR --built=DIR --replay=FILE]');
  return arg.slice(2).split(/=(.*)/s).slice(0, 2);
}));
const seed = Number(options.seed || 1), steps = Number(options.steps || 64), sequence = Number(options.sequence || 32);
for (const [name, value] of Object.entries({seed, steps, sequence})) assert(Number.isSafeInteger(value) && value > 0, name + ' must be a positive integer');
assert(seed <= 0xffffffff, 'seed must fit uint32');
const repo = resolve(options.built || new URL('../', import.meta.url).pathname), out = resolve(options.out || join(repo, 'dist/person-fuzz'));
mkdirSync(out, {recursive: true});
const html = readFileSync(join(repo, 'rapier.html'));
const largeDocument = mib => {
  const header = '# Large\r\n\r\n', line = 'Keep café 😀 and spaces.  \r\n\r\n';
  const room = mib * 1048576 - Buffer.byteLength(header), width = Buffer.byteLength(line);
  return header + line.repeat(Math.floor(room / width)) + ' '.repeat(room % width);
};
const fixtures = [
  {name: 'mixed-endings', text: '\ufeff# Keep\r\n\r\nR&D e\u0301 😀.  \r\n\nA second paragraph.\r\rLast\twords.\r'},
  ...markdownProfileCases(), ...readRealMarkdown(),
  ...['commonmark-0.31.2.json', 'gfm.json'].flatMap(file => JSON.parse(readFileSync(new URL('./witnesses/fixtures/markdown-spec/' + file, import.meta.url), 'utf8'))
    .map((row, n) => ({name: file + ':' + (row.example ?? n), text: row.markdown}))),
  ...[1, 10].map(mib => ({name: mib + '-MiB', text: largeDocument(mib)})),
];
assert(fixtures.every(row => typeof row.text === 'string'), 'every corpus row has exact source');
const profile = mkdtempSync(join(tmpdir(), 'rapier-person-fuzz-'));
const receipt = {seed, requestedSteps: steps, accepted: 0, refused: 0, steps: 0, seeds: [], coverage: {},
  htmlSha256: createHash('sha256').update(html).digest('hex'), node: process.version, started: new Date().toISOString(),
  corpus: {documents: fixtures.length, licensedUpstream: readRealMarkdown().length}, ok: false};
let browser, server;
const pages = [];
const save = () => writeFileSync(join(out, 'receipt.json'), JSON.stringify(receipt, null, 2) + '\n');
try {
  ({server, origin: receipt.origin} = await serve(repo));
  browser = await launch(profile);
  receipt.browser = browser.browser;
  assert.equal(browser.browser, pinnedBrowserProduct(), 'the canonical browser pin is required');
  for (const device of ['phone', 'desktop']) {
    const page = await openPage(browser);
    await neutralizeFilePickers(page, receipt.origin + '/rapier.html');
    await page.waitFor('RapierAgentBrowser?.status().ready === true');
    if (device === 'phone') fixtures.push({name: 'welcome', text: await page.eval('RapierAgentBrowser.snapshot().then(s => s.text)')});
    const configure = async () => {
      if (device === 'desktop') {
        await page.send('Emulation.setDeviceMetricsOverride', {width: 1280, height: 900, deviceScaleFactor: 1, mobile: false});
        await page.send('Emulation.setTouchEmulationEnabled', {enabled: false});
        await page.send('Emulation.setEmulatedMedia', {features: [{name: 'hover', value: 'hover'}, {name: 'pointer', value: 'fine'}]});
      }
    };
    await configure();
    if (device === 'desktop') page.tap = async (x, y) => {
      if (typeof x === 'string') { await page.reach(x); const r = await page.rect(x); x = r.cx; y = r.cy; }
      for (const type of ['mousePressed', 'mouseReleased']) await page.send('Input.dispatchMouseEvent', {type, x, y, button: 'left', clickCount: 1});
    };
    pages.push({page, device, configure});
  }
  receipt.corpus.documents = fixtures.length;
  const replay = options.replay ? JSON.parse(readFileSync(options.replay, 'utf8')) : null;
  for (let n = 0; receipt.steps < steps; n++) {
    const serial = replay?.seed ?? (seed + n) >>> 0, random = rng(serial), entry = replay ? pages.find(row => row.device === replay.device) : pages[n % pages.length];
    const row = replay?.document || (serial % 5 === 0 ? personRichFixture(random, serial) : fixtures[(serial - 1) % fixtures.length]);
    const count = replay ? replay.actions.length : Math.min(sequence, steps - receipt.steps);
    const trace = {seed: serial, device: entry.device, document: {name: row.name, text: row.text, ...(row.rich ? {rich: row.rich} : {})}, actions: []};
    try {
      const result = await personFuzzSequence(entry.page, {random, row, count, trace, replay: replay?.actions,
        origin: receipt.origin, configure: entry.configure, browser,
        progress(action, outcome) {
          receipt.steps++; receipt[outcome]++;
          receipt.coverage[action.kind] = (receipt.coverage[action.kind] || 0) + 1;
        }});
      receipt.seeds.push({seed: serial, device: entry.device, document: row.name, ...result});
      save();
      console.log(JSON.stringify({steps: receipt.steps, seed: serial, device: entry.device, document: row.name}));
      if (replay) break;
    } catch (error) {
      trace.failure = {message: error.message, stack: error.stack};
      trace.page = await entry.page.evalFn(() => ({active: document.activeElement?.outerHTML?.slice(0, 400),
        source: document.getElementById('source-textarea')?.value,
        dialogs: [...document.querySelectorAll('[role="dialog"]')].filter(el => el.getClientRects().length).map(el => el.innerText.slice(0, 600))})).catch(error => ({error: error.message}));
      trace.console = entry.page.console.slice(-10); trace.exceptions = entry.page.exceptions.slice(-10);
      writeFileSync(join(out, 'failure.json'), JSON.stringify(trace, null, 2) + '\n');
      throw error;
    }
  }
  receipt.ok = true;
} catch (error) {
  receipt.failure = {message: error.message, stack: error.stack};
  console.error(error.stack); process.exitCode = 1;
} finally {
  receipt.finished = new Date().toISOString(); save();
  for (const {page} of pages) { try { await page.close(); } catch {} }
  if (browser) {
    try { await browser.send('Browser.close'); } catch {}
    const exited = browser.proc.exitCode !== null || browser.proc.signalCode !== null ? Promise.resolve() : new Promise(done => browser.proc.once('exit', done));
    browser.proc.kill('SIGTERM');
    await Promise.race([exited, new Promise(done => setTimeout(done, 15000))]);
  }
  server?.close();
  try { rmSync(profile, {recursive: true, force: true, maxRetries: 10, retryDelay: 200}); }
  catch (error) { console.error(`person-fuzz: the profile ${profile} was not removed (${error.code}); the run's result stands.`); }
}
