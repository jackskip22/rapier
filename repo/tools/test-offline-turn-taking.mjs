// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {extname, join, resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {createServer} from 'node:http';
import * as ledgerKit from '../kit/rapier-ledger.mjs';
import * as carriedKit from '../kit/ledger/carried.mjs';
import {parseComments} from '../agent/comments.mjs';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const CHROME = '/opt/pw-browsers/chrome-for-testing-155.0.8059.39/chrome-linux64/chrome';
const PLAYWRIGHT_CANDIDATES = [
  '/opt/node-tools/node_modules/playwright-core/index.mjs',
  'playwright-core',
  'playwright',
];

async function loadPlaywright() {
  for (const spec of PLAYWRIGHT_CANDIDATES) {
    try { return await import(spec); } catch {}
  }
  throw new Error('playwright-core is not installed');
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

function startStaticServer() {
  return new Promise(ok => {
    const server = createServer(async (req, res) => {
      let pathname = decodeURIComponent(new URL(req.url, 'http://x').pathname);
      if (pathname === '/') pathname = '/rapier.html';
      try {
        const body = await readFile(join(ROOT, pathname));
        res.writeHead(200, {'Content-Type': MIME[extname(pathname)] || 'application/octet-stream'});
        res.end(body);
      } catch {
        res.writeHead(404);
        res.end();
      }
    });
    server.listen(0, '127.0.0.1', () => ok(server));
  });
}

function inspectCarriedHtml(html) {
  const docMatch = html.match(/<script type="text\/markdown" id="rapier-document"[^>]*>([\s\S]*?)<\/script>/);
  const ledgerMatch = html.match(/<script type="application\/json" id="rapier-ledger"[^>]*>([\s\S]*?)<\/script>/);
  assert.ok(docMatch, 'carried HTML must contain #rapier-document');
  assert.ok(ledgerMatch, 'carried HTML must contain #rapier-ledger');
  const text = carriedKit.decodeCarried(docMatch[1]);
  const ledger = JSON.parse(carriedKit.decodeCarried(ledgerMatch[1]));
  const read = ledgerKit.readLedger(ledger, text);
  const parts = [...html.matchAll(/<script[^>]+id="rapier-part-([a-z0-9-]+)"/g)].map(m => m[1]);
  return {text, ledger, read, parts, comments: parseComments(text)};
}

async function createPersonContext(browser, name, {offline}) {
  const context = await browser.newContext({
    viewport: {width: 1280, height: 900},
    acceptDownloads: true,
    offline,
  });
  await context.addInitScript(personName => {
    try { Object.defineProperty(window, 'showSaveFilePicker', {value: undefined, configurable: true}); } catch {}
    try {
      if (!localStorage.getItem('rapier:live-name')) localStorage.setItem('rapier:live-name', personName);
    } catch {}
  }, name);
  return context;
}

async function openPage(context, url, {expectOffline}) {
  const page = await context.newPage();
  const pageErrors = [], netAttempts = [];
  page.on('pageerror', err => pageErrors.push(String(err)));
  page.on('request', req => {
    const u = req.url();
    if (expectOffline && !u.startsWith('file://') && !u.startsWith('data:') && !u.startsWith('blob:')) {
      netAttempts.push(u);
    }
  });
  await page.goto(url, {waitUntil: 'domcontentloaded'});
  await page.waitForFunction(() => document.querySelector('#editor-blocks .block-wrapper') != null, null, {timeout: 30000});
  await page.waitForTimeout(700);
  return {page, pageErrors, netAttempts};
}

async function editParagraphContaining(page, needle, appendText) {
  const para = page.locator('#editor-blocks .block-wrapper p', {hasText: needle}).first();
  await para.waitFor({state: 'visible', timeout: 15000});
  await para.click();
  await page.waitForSelector('#editor-blocks .block-wrapper--editing .block-edit', {timeout: 10000});
  await page.keyboard.press('End');
  await page.keyboard.type(appendText);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(350);
}

async function handStorageToNextPage(page) {
  const kept = await page.evaluate(() => Object.fromEntries(Object.keys(localStorage).map(key => [key, localStorage.getItem(key)])));
  await page.context().addInitScript(entries => {
    try { for (const [key, value] of Object.entries(entries)) localStorage.setItem(key, value); } catch {}
  }, kept);
}

async function saveCarriedCopy(page, outPath) {
  await page.click('#btn-overflow');
  await page.waitForSelector('#settings-overlay[open]', {timeout: 10000});
  const [dl] = await Promise.all([
    page.waitForEvent('download', {timeout: 20000}),
    page.click('#settings-save-btn'),
  ]);
  await dl.saveAs(outPath);
  await handStorageToNextPage(page);
  return readFile(outPath, 'utf8');
}

async function openCommentsOffline(page) {
  await page.evaluate(() => document.getElementById('scroll-fab')?.dispatchEvent(
    new KeyboardEvent('keydown', {key: 'Enter', bubbles: true, cancelable: true})));
  await page.waitForSelector('#navigator-overlay[open]', {timeout: 10000});
  const count = await page.locator('#document-comments').count();
  assert.equal(count, 1, 'Navigator must render exactly one #document-comments button');
  await page.click('#document-comments');
  await page.waitForSelector('#rapier-comments-title', {timeout: 10000});
  await page.waitForTimeout(250);
}

async function closeComments(page) {
  await page.locator('dialog[open] button:text-is("Close")').click();
  await page.waitForTimeout(250);
}

async function openMarkOnBlock(page, needle) {
  const state = await page.evaluate(async () => window.RapierChanges.current());
  assert.equal(state.ok, true, 'RapierChanges.current() must succeed');
  const place = state.places.find(p => String(p.current || '').includes(needle) || String(p.after || '').includes(needle));
  assert.ok(place, `expected unseen review place containing "${needle}", got: ${JSON.stringify(state.places.map(p => p.current))}`);
  const shown = await page.evaluate(key => window.RapierChanges.show(key), place.key);
  assert.equal(shown.ok, true, 'RapierChanges.show must succeed');
  await page.waitForSelector('.rapier-changes-controls', {timeout: 10000});
  const whoText = await page.locator('.rapier-changes-controls__who').textContent();
  return {place, whoText: String(whoText || '').trim()};
}

test('three offline rounds A -> B -> A -> B -> A -> B with review cards, selective Undo, Comments, and cold Compare', async () => {
  const {chromium} = await loadPlaywright();
  const dir = await mkdtemp(join(tmpdir(), 'rapier-turn-taking-'));
  const server = await startStaticServer();
  const origin = `http://127.0.0.1:${server.address().port}/`;
  const browser = await chromium.launch({
    executablePath: CHROME,
    args: ['--no-sandbox', '--disable-blink-features=AutomationControlled'],
  });

  try {
    const aliceOnline = await createPersonContext(browser, 'Alice', {offline: false});
    const bobOffline = await createPersonContext(browser, 'Bob', {offline: true});

    const round1A = join(dir, 'round1-A.rapier.html');
    let aliceId = '';
    {
      const {page, pageErrors} = await openPage(aliceOnline, origin, {expectOffline: false});
      await page.click('#btn-overflow');
      await page.waitForSelector('#settings-overlay[open]');
      await page.setInputFiles('#file-input', {
        name: 'plan.md',
        mimeType: 'text/markdown',
        buffer: Buffer.from('# Project Plan\n\nAlpha goal drafted.\n\nBeta budget placeholder.\n\nGamma timeline placeholder.\n'),
      });
      await page.waitForTimeout(700);
      await editParagraphContaining(page, 'Alpha goal drafted.', ' Ready for review.');
      await page.click('#btn-overflow');
      await page.waitForSelector('#settings-overlay[open]');
      await page.click('#settings-export-btn');
      await page.waitForSelector('#export-overlay[open]');
      await page.click('[data-action="export-choice"][data-value="html-editor"]');
      await page.waitForSelector('#editor-file-overlay[open]');
      await page.click('#editor-file-overlay [data-editor-file="ledger:history"]');
      await page.waitForTimeout(250);
      const [dl] = await Promise.all([
        page.waitForEvent('download', {timeout: 20000}),
        page.click('#editor-file-overlay [data-editor-file="go"]'),
      ]);
      await dl.saveAs(round1A);
      assert.deepEqual(pageErrors, [], 'Round 1 Alice share had page errors');
      await page.close();
    }

    const r1A = inspectCarriedHtml(await readFile(round1A, 'utf8'));
    assert.ok(!r1A.parts.includes('agent'), 'human history share must not carry agent part');
    const aliceActs1 = r1A.ledger.records.filter(r => r.transaction.actor.kind === 'human');
    assert.ok(aliceActs1.length >= 1, 'Alice must record at least one human act');
    aliceId = aliceActs1[0].transaction.actor.id;
    assert.match(aliceId, /^person:/, 'Alice offline author ID must be a persistent per-device ID');
    assert.ok(aliceActs1.every(a => a.transaction.actor.id === aliceId && a.transaction.actor.name === 'Alice' && Number.isSafeInteger(a.transaction.createdAt)));

    const aliceOffline = await createPersonContext(browser, 'Alice', {offline: true});
    await aliceOffline.addInitScript(id => {
      try { localStorage.setItem('rapier:author-id', id); localStorage.setItem('rapier:live-name', 'Alice'); } catch {}
    }, aliceId);
    await aliceOnline.close();

    const round1B = join(dir, 'round1-B.rapier.html');
    {
      const {page, pageErrors, netAttempts} = await openPage(bobOffline, pathToFileURL(round1A).href, {expectOffline: true});
      await page.waitForFunction(() => document.querySelectorAll('.rapier-changes-mark').length === 1, null, {timeout: 15000});
      const {whoText} = await openMarkOnBlock(page, 'Alpha goal drafted.');
      assert.ok(whoText.includes('Alice'), `Bob must see Alice as author, got: ${whoText}`);
      assert.match(whoText, /\d{1,2}:\d{2}/, `Bob must see timestamp in review card, got: ${whoText}`);
      await page.locator('.rapier-changes-controls button:text-is("Done")').click();
      await page.waitForTimeout(300);

      await editParagraphContaining(page, 'Beta budget placeholder.', ' Set to $500.');
      await editParagraphContaining(page, 'Gamma timeline placeholder.', ' Push to December.');

      await openCommentsOffline(page);
      await page.locator('dialog[open] textarea').fill('Check the Q3 budget.');
      await page.locator('dialog[open] button:text-is("Add comment")').click();
      await page.waitForFunction(() => document.querySelector('dialog[open]')?.textContent?.includes('Check the Q3 budget.'), null, {timeout: 10000});
      await closeComments(page);

      await saveCarriedCopy(page, round1B);
      assert.deepEqual(pageErrors, [], 'Round 1 Bob offline session had page errors');
      assert.deepEqual(netAttempts, [], 'Round 1 Bob offline session attempted network requests');
      await page.close();
    }

    const r1B = inspectCarriedHtml(await readFile(round1B, 'utf8'));
    assert.ok(!r1B.parts.includes('agent'), 'Round 1 Bob save must not require agent part');
    const adoptActs1 = r1B.ledger.records.filter(r => r.transaction.operation === 'document.adopt-filename');
    for (const act of adoptActs1) assert.equal(act.transaction.actor.kind, 'system', 'adopt-filename must be system, not human');
    const bobActs1 = r1B.ledger.records.filter(r => r.transaction.actor.kind === 'human' && r.transaction.actor.id !== aliceId);
    assert.ok(bobActs1.length >= 2, 'Bob must record his own human acts');
    const bobId = bobActs1[0].transaction.actor.id;
    assert.match(bobId, /^person:/);
    assert.notEqual(bobId, aliceId, 'Bob and Alice must have distinct device author IDs');
    assert.equal(bobActs1[0].transaction.actor.name, 'Bob');
    assert.equal(r1B.comments.threads.length, 1);
    assert.equal(r1B.comments.threads[0].messages[0].text, 'Check the Q3 budget.');
    assert.equal(r1B.comments.threads[0].messages[0].author.name, 'Bob');

    const round2A = join(dir, 'round2-A.rapier.html');
    {
      const {page, pageErrors, netAttempts} = await openPage(aliceOffline, pathToFileURL(round1B).href, {expectOffline: true});
      await page.waitForFunction(() => document.querySelectorAll('.rapier-changes-mark').length >= 2, null, {timeout: 15000});
      const initialPlaces = await page.evaluate(async () => (await window.RapierChanges.current()).places);
      assert.equal(initialPlaces.length, 2, 'Alice must see exactly Bob\'s 2 changed paragraphs (never her own or adopt-filename)');
      assert.ok(initialPlaces.every(p => p.actor?.id === bobId && p.actor?.name === 'Bob' && Number.isSafeInteger(p.createdAt)));

      const betaCard = await openMarkOnBlock(page, 'Set to $500.');
      assert.ok(betaCard.whoText.includes('Bob'), `Expected Bob in card: ${betaCard.whoText}`);
      assert.match(betaCard.whoText, /\d{1,2}:\d{2}/, `Expected timestamp in card: ${betaCard.whoText}`);
      await page.locator('.rapier-changes-controls button:text-is("Done")').click();
      await page.waitForTimeout(300);

      const gammaCard = await openMarkOnBlock(page, 'Push to December.');
      assert.ok(gammaCard.whoText.includes('Bob'));
      await page.locator('.rapier-changes-controls button:text-is("Undo")').click();
      await page.waitForFunction(() => !document.querySelector('#editor-blocks')?.textContent?.includes('Push to December.'), null, {timeout: 10000});
      const textAfterUndo = await page.evaluate(() => document.querySelector('#editor-blocks')?.textContent || '');
      assert.ok(textAfterUndo.includes('Set to $500.'), 'Selective Undo on Gamma must preserve Bob\'s accepted Beta edit');
      assert.ok(!textAfterUndo.includes('Push to December.'), 'Selective Undo must revert Gamma edit');

      await openCommentsOffline(page);
      const bodyText = await page.locator('dialog[open]').textContent();
      assert.ok(bodyText.includes('Check the Q3 budget.'), 'Alice must read Bob\'s comment offline');
      await page.locator('dialog[open] button:text-is("Reply")').click();
      await page.locator('dialog[open] textarea').fill('Locked at $500, keeping November.');
      await page.locator('dialog[open] button:text-is("Add comment")').click();
      await page.waitForFunction(() => document.querySelector('dialog[open]')?.textContent?.includes('Locked at $500, keeping November.'), null, {timeout: 10000});
      await closeComments(page);

      await editParagraphContaining(page, 'Alpha goal drafted.', ' Round 2 approved.');
      await saveCarriedCopy(page, round2A);
      assert.deepEqual(pageErrors, [], 'Round 2 Alice offline session had page errors');
      assert.deepEqual(netAttempts, [], 'Round 2 Alice offline session attempted network requests');
      await page.close();
    }

    const r2A = inspectCarriedHtml(await readFile(round2A, 'utf8'));
    assert.ok(r2A.text.includes('Set to $500.'));
    assert.ok(!r2A.text.includes('Push to December.'));
    assert.ok(r2A.text.includes('Round 2 approved.'));
    assert.ok(r2A.ledger.records.some(r => r.transaction.operation === 'document.undo' && r.transaction.actor.id === aliceId && r.transaction.sourceTransactionId));
    assert.equal(r2A.comments.threads[0].messages.length, 2);

    const round2B = join(dir, 'round2-B.rapier.html');
    {
      const {page, pageErrors, netAttempts} = await openPage(bobOffline, pathToFileURL(round2A).href, {expectOffline: true});
      await page.waitForFunction(() => document.querySelectorAll('.rapier-changes-mark').length >= 2, null, {timeout: 15000});
      const bobPlaces = await page.evaluate(async () => (await window.RapierChanges.current()).places);
      assert.equal(bobPlaces.length, 2, 'Bob must see Alice\'s 2 Round 2 changes (Alpha edit + Gamma Undo), never his own Beta edit');
      assert.ok(bobPlaces.every(p => p.actor?.id === aliceId && p.actor?.name === 'Alice'));

      for (const needle of ['Round 2 approved.', 'Gamma timeline placeholder.']) {
        const card = await openMarkOnBlock(page, needle);
        assert.ok(card.whoText.includes('Alice'));
        assert.match(card.whoText, /\d{1,2}:\d{2}/);
        await page.locator('.rapier-changes-controls button:text-is("Done")').click();
        await page.waitForTimeout(250);
      }

      await openCommentsOffline(page);
      const commentBody = await page.locator('dialog[open]').textContent();
      assert.ok(commentBody.includes('Locked at $500, keeping November.'));
      await page.locator('dialog[open] button:text-is("Resolve")').click();
      await page.waitForFunction(() => document.querySelector('dialog[open]')?.textContent?.includes('Resolved'), null, {timeout: 10000});
      await closeComments(page);

      await editParagraphContaining(page, 'Set to $500.', ' Includes contingency.');
      await saveCarriedCopy(page, round2B);
      assert.deepEqual(pageErrors, [], 'Round 2->3 Bob offline session had page errors');
      assert.deepEqual(netAttempts, [], 'Round 2->3 Bob offline session attempted network requests');
      await page.close();
    }

    const round3A = join(dir, 'round3-A.rapier.html');
    {
      const {page, pageErrors, netAttempts} = await openPage(aliceOffline, pathToFileURL(round2B).href, {expectOffline: true});

      await page.click('#btn-overflow');
      await page.waitForSelector('#settings-overlay[open]');
      await page.click('#settings-compare-btn');
      await page.waitForFunction(() => document.documentElement.dataset.compare != null && !document.getElementById('compare-history')?.hidden, null, {timeout: 10000});
      const histState = await page.evaluate(() => ({
        max: Number(document.getElementById('compare-history-input')?.max || 0),
        who: document.getElementById('compare-history-who')?.textContent?.trim() || '',
      }));
      assert.ok(histState.max >= 5, `Compare History must retain multi-round acts, got max=${histState.max}`);
      assert.match(histState.who, /\d{1,2}:\d{2}/, `Compare History must show timestamp, got: ${histState.who}`);
      await page.keyboard.press('Escape');
      await page.waitForTimeout(300);

      await page.waitForFunction(() => document.querySelectorAll('.rapier-changes-mark').length === 1, null, {timeout: 15000});
      const r3Places = await page.evaluate(async () => (await window.RapierChanges.current()).places);
      assert.equal(r3Places.length, 1, 'Round 3 Alice must see ONLY Bob\'s new Round 3 edit on Beta');
      assert.ok(r3Places[0].before.includes('Set to $500.'), 'Round 3 Beta review before-state must start after Round 1\'s accepted edit');
      assert.ok(r3Places[0].after.includes('Includes contingency.'));
      const r3Card = await openMarkOnBlock(page, 'Includes contingency.');
      assert.ok(r3Card.whoText.includes('Bob'));
      assert.match(r3Card.whoText, /\d{1,2}:\d{2}/);
      await page.locator('.rapier-changes-controls button:text-is("Done")').click();
      await page.waitForTimeout(250);

      await editParagraphContaining(page, 'Round 2 approved.', ' Final sign-off.');
      await saveCarriedCopy(page, round3A);
      assert.deepEqual(pageErrors, [], 'Round 3 Alice offline session had page errors');
      assert.deepEqual(netAttempts, [], 'Round 3 Alice offline session attempted network requests');
      await page.close();
    }

    {
      const {page, pageErrors, netAttempts} = await openPage(bobOffline, pathToFileURL(round3A).href, {expectOffline: true});
      await page.waitForFunction(() => document.querySelectorAll('.rapier-changes-mark').length === 1, null, {timeout: 15000});
      const finalCard = await openMarkOnBlock(page, 'Final sign-off.');
      assert.ok(finalCard.whoText.includes('Alice'));
      assert.match(finalCard.whoText, /\d{1,2}:\d{2}/);
      assert.deepEqual(pageErrors, [], 'Round 3 final Bob verification had page errors');
      assert.deepEqual(netAttempts, [], 'Round 3 final Bob verification attempted network requests');
      await page.close();
    }

    const finalDoc = inspectCarriedHtml(await readFile(round3A, 'utf8'));
    assert.ok(finalDoc.text.includes('Alpha goal drafted. Ready for review. Round 2 approved. Final sign-off.'));
    assert.ok(finalDoc.text.includes('Beta budget placeholder. Set to $500. Includes contingency.'));
    assert.ok(finalDoc.text.includes('Gamma timeline placeholder.'));
    assert.ok(!finalDoc.text.includes('Push to December.'));
    assert.equal(finalDoc.comments.threads.length, 1);
    assert.equal(finalDoc.comments.threads[0].resolved, true);
    assert.equal(finalDoc.comments.threads[0].messages.length, 2);
    const humanAuthors = new Set(finalDoc.ledger.records.filter(r => r.transaction.actor.kind === 'human').map(r => r.transaction.actor.id));
    assert.deepEqual(humanAuthors, new Set([aliceId, bobId]), 'Final ledger must preserve both distinct human authors across all 3 rounds');
    assert.ok(!finalDoc.parts.includes('agent'), 'Final multi-round file must not carry agent part');

    await aliceOffline.close();
    await bobOffline.close();
  } finally {
    await browser.close();
    server.close();
    await rm(dir, {recursive: true, force: true});
  }
});
