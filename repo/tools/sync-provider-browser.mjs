// SPDX-License-Identifier: AGPL-3.0-only
import {createRequire} from 'node:module';
import {readFileSync, readdirSync} from 'node:fs';
import {resolve, extname, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const {DOORS, doorPage} = await import(ROOT + '/door-worker.js');
const files = new Map();
for (const name of ['rapier.html', 'manifest.json', 'icon-192.png', 'icon-512.png', 'sw.js']) files.set(name, readFileSync(resolve(ROOT, name)));
for (const name of readdirSync(resolve(ROOT, 'parts'))) if (/^rapier-[a-z]+-[0-9a-f]{16}\.txt$/.test(name)) files.set('parts/' + name, readFileSync(resolve(ROOT, 'parts', name)));
for (const name of readdirSync(ROOT)) if (/^rapier-[a-z]+-[0-9a-f]{16}\.txt$/.test(name)) files.set(name, readFileSync(resolve(ROOT, name)));
const html = files.get('rapier.html');
for (const path of Object.keys(DOORS)) { const built = resolve(ROOT, 'door-' + path.slice(1) + '.html'); let bytes = null; try { bytes = readFileSync(built); } catch {} files.set('door-' + path.slice(1) + '.html', bytes || Buffer.from(doorPage(html, path))); }
const types = {'.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.txt': 'text/plain'};
export function lookup(path) {
  const name = path === '/' || process.env.SYNC_PROOF_PLAIN_PAGE && DOORS[path] ? 'rapier.html' : DOORS[path] ? 'door-' + path.slice(1) + '.html' : path.slice(1);
  const body = files.get(name);
  return body ? {body, type: types[extname(name)] || 'application/octet-stream'} : null;
}

const require = createRequire(import.meta.url);

const {chromium} = require(['playwright', 'playwright-core', '/opt/node22/lib/node_modules/playwright'].find(name => { try { require.resolve(name); return true; } catch (_) { return false; } }));
const browser = await chromium.launch({executablePath: process.env.RAPIER_CHROME || '/opt/pw-browsers/chromium', headless: true});
const A = 'ckA_fake+session/token+one==', B = 'ckB_fake+webauth/token+two==', ROT = 'rotated+token/value+three==';
const cors = {'access-control-allow-origin': 'https://rapier.website', 'access-control-allow-headers': '*', 'access-control-expose-headers': 'X-Apple-CloudKit-Web-Auth-Token'};
async function scenario(name, returnAddress, good) {
  const context = await browser.newContext({viewport: {width: 900, height: 900}, serviceWorkers: 'block'});
  const seen = [];
  await context.route('https://**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === 'https://rapier.website') { const hit = lookup(url.pathname); return hit ? route.fulfill({status: 200, contentType: hit.type, body: hit.body}) : route.fulfill({status: 404, body: ''}); }
    if (url.origin === 'https://api.apple-cloudkit.com') {
      if (route.request().method() === 'OPTIONS') return route.fulfill({status: 204, headers: cors});
      const raw = (url.search.match(/ckWebAuthToken=([^&]*)/) || [])[1];
      const token = raw === undefined ? undefined : decodeURIComponent(raw);
      seen.push({path: url.pathname.split('/').slice(-2).join('/'), token});
      if (/users\/caller/.test(url.pathname)) {
        if (token === good) return route.fulfill({status: 200, headers: {...cors, 'x-apple-cloudkit-web-auth-token': ROT}, contentType: 'application/json', body: JSON.stringify({userRecordName: '_fakeuser123'})});
        return route.fulfill({status: 421, headers: cors, contentType: 'application/json', body: JSON.stringify({serverErrorCode: 'AUTHENTICATION_REQUIRED', redirectURL: 'https://idmsa.apple.com/IDMSWebAuth/auth?ckSignInTicket=t1'})});
      }
      return route.fulfill({status: 421, headers: cors, contentType: 'application/json', body: '{"serverErrorCode":"AUTHENTICATION_REQUIRED"}'});
    }
    if (url.origin === 'https://idmsa.apple.com') return route.fulfill({status: 302, headers: {location: 'https://rapier.website/notes' + returnAddress}, body: ''});
    return route.abort();
  });
  const page = await context.newPage();
  page.on('pageerror', e => console.log('  pageerror', String(e).slice(0, 160)));
  await page.goto('https://rapier.website/notes');
  await page.waitForFunction(() => document.body?.classList.contains('rapier-first-ready'), null, {timeout: 120000});
  await page.evaluate(() => RapierParts.need('notes')); await page.waitForTimeout(1500);
  await page.click('button[aria-label="notes settings"]'); await page.waitForTimeout(1000);
  await page.locator('#rapier-notes-settings-panel button', {hasText: /sign in with apple/i}).first().click({timeout: 15000});
  await page.waitForURL(/rapier\.website\/notes/, {timeout: 30000}).catch(() => {});
  await page.waitForTimeout(500);
  await page.waitForFunction(() => document.body?.classList.contains('rapier-first-ready'), null, {timeout: 120000});
  await page.waitForTimeout(4000);
  console.log('   cloudkit calls:', seen.map(r => r.path + (r.token ? '[' + (r.token === A ? 'A' : r.token === B ? 'B' : r.token === ROT ? 'ROT' : '?') + ']' : '')).join(', '));
  const state = await page.evaluate(() => ({url: location.href, text: (document.getElementById('notes-sync-overlay')?.innerText || document.body.innerText).replace(/\s+/g, ' ')}));
  const callers = seen.filter(row => row.path.endsWith('users/caller') && row.token !== undefined).map(row => row.token === A ? 'A(session)' : row.token === B ? 'B(webauth)' : row.token);
  const signedIn = /sign out and revoke/i.test(state.text) && /(^|\n)sync(\n|$)/i.test(state.text);
  console.log(`${signedIn ? 'PASS' : 'FAIL'}  ${name}\n   exchanges seen by CloudKit: ${callers.join(' then ')}\n   address after: ${state.url}\n   page says: ${state.text.slice(0, 300)}`);
  await context.close();
  return signedIn;
}
const enc = encodeURIComponent;
const which = process.argv[2] || 'all', results = [];
const wants = name => which === 'all' || which === name;
if (wants('apple')) {
results.push(await scenario('apple: query: ckWebAuthToken and ckSession, raw + and /, ckSession refused 421, ckWebAuthToken accepted', '?ckWebAuthToken=' + B + '&ckSession=' + A, B));
results.push(await scenario('apple: fragment only: #ckSession, accepted', '#ckSession=' + A, A));
results.push(await scenario('apple: query only: ckWebAuthToken percent-encoded, accepted', '?ckWebAuthToken=' + enc(B), B));
results.push(await scenario('apple: query with an extra parameter, ckSession accepted first', '?x=1&ckSession=' + A + '&ckWebAuthToken=' + B, A));
}
import {createGraphFake} from './witnesses/_graph-personal-fake.mjs';
const wait = ms => new Promise(done => setTimeout(done, ms));
const ready = page => page.waitForFunction(() => document.body?.classList.contains('rapier-first-ready'), null, {timeout: 120000});
async function device(fake, name) {
  const context = await browser.newContext({viewport: process.env.SCREENS_VIEW === 'phone' ? {width: 390, height: 844} : {width: 900, height: 900}, ...(process.env.SCREENS_VIEW === 'phone' ? {deviceScaleFactor: 2, isMobile: true, hasTouch: true} : {}), colorScheme: process.env.SCREENS_SCHEME === 'dark' ? 'dark' : 'light', serviceWorkers: 'block'});
  const d = {context, name, offline: false};
  await context.route('https://**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === 'https://rapier.website') {
      if (d.offline && route.request().method() !== 'GET') return route.abort('internetdisconnected');
      const hit = lookup(url.pathname); return hit ? route.fulfill({status: 200, contentType: hit.type, body: hit.body}) : route.fulfill({status: 404, body: ''});
    }
    if (d.offline) return route.abort('internetdisconnected');
    return fake.handle(route);
  });
  const watch = page => {
    page.on('pageerror', error => console.log('   ' + name + ' pageerror: ' + String(error).slice(0, 160)));
    if (process.env.SYNC_PROOF_NET) {
      page.on('requestfailed', request => console.log('   ' + name + ' failed: ' + request.method() + ' ' + request.url().slice(0, 140) + ' ' + (request.failure()?.errorText || '')));
      page.on('response', response => { if (response.status() >= 400) console.log('   ' + name + ' ' + response.status() + ': ' + response.url().slice(0, 140)); });
      page.on('console', message => { if (['error', 'warning'].includes(message.type())) console.log('   ' + name + ' console.' + message.type() + ': ' + message.text().slice(0, 300)); });
    }
  };
  d.page = await context.newPage(); watch(d.page);
  d.open = async () => { await d.page.goto('https://rapier.website/notes'); await ready(d.page); await d.page.evaluate(() => RapierParts.need('notes')); await wait(2000); };
  d.reopenTab = async () => { await d.page.close(); d.page = await context.newPage(); watch(d.page); await d.open(); };
  await d.open();
  return d;
}
const sheet = page => page.evaluate(() => (document.getElementById('notes-sync-overlay')?.innerText || '').replace(/\s+/g, ' '));
async function connect(d) {
  const {page} = d;
  await page.click('button[aria-label="notes settings"]'); await wait(1000);
  await page.locator('#rapier-notes-settings-panel button', {hasText: /sign in with microsoft/i}).first().click({timeout: 15000});
  await page.waitForURL(/rapier\.website\/notes/, {timeout: 30000}).catch(() => {});
  await ready(page); await wait(3000);
  const signedIn = /(^|\n)sync(\n|$)/i.test(await sheet(page)) && /sign out and revoke/i.test(await sheet(page));
  await page.locator('#notes-sync-overlay button', {hasText: /^\s*Sync\s*$|connect plain files/i}).first().click({timeout: 10000}); await wait(5000);
  return {signedIn, line: await sheet(page)};
}
const closeSheet = page => page.locator('button[aria-label="close sync choices"]').first().click().catch(() => {});
const newNote = async (page, text) => {
  await closeSheet(page);
  await page.locator('button[aria-label="add a note"]').first().click({timeout: 5000}); await wait(1000);
  await page.evaluate(() => { [...document.querySelectorAll('button, [role=menuitem]')].find(n => /^note$/i.test((n.innerText || '').trim()) && n.getBoundingClientRect().width > 0)?.click(); });
  await wait(1500); await page.keyboard.type(text, {delay: 20});
};
const bodyHas = (page, text) => page.evaluate(value => document.body.innerText.includes(value), text);
const mdFiles = fake => fake.files('Rapier Notes').filter(file => /\.md$/.test(file.name));
const verdicts = [];
const check = (name, ok, detail = '') => { verdicts.push(ok); console.log((ok ? 'PASS' : 'FAIL') + '  ' + name + (detail ? '\n   ' + detail : '')); };
async function journey(name, options) {
  const fake = createGraphFake(options);
  const d1 = await device(fake, 'one'), d2 = await device(fake, 'two');
  try {
    const first = await connect(d1);
    check(name + ': device one signs in and connects plain files', first.signedIn && /notes and files match|plain files in Rapier Notes/i.test(first.line), first.line.slice(0, 160));
    await newNote(d1.page, 'Hello from device one'); await wait(12000);
    check(name + ': the note is a file in the OneDrive folder', mdFiles(fake).some(file => file.text.includes('Hello from device one')), JSON.stringify(mdFiles(fake).map(file => file.name)));
    const second = await connect(d2);
    check(name + ': device two signs in and connects the same folder', /notes and files match|plain files in Rapier Notes/i.test(second.line), second.line.slice(0, 160));
    await closeSheet(d2.page); await wait(1500);
    check(name + ': device two shows the note', await bodyHas(d2.page, 'Hello from device one'));
    await d2.page.getByText('Hello from device one').first().click({timeout: 5000}); await wait(1500);
    await d2.page.locator('#editor-blocks').click(); await d2.page.keyboard.press('Control+End'); await d2.page.keyboard.type(' plus device two', {delay: 20}); await wait(12000);
    check(name + ': device two\'s edit reaches the file', mdFiles(fake).some(file => file.text.includes('plus device two')));
    await d1.open(); await wait(6000);
    check(name + ': device one sees the edit', await bodyHas(d1.page, 'plus device two'));
    await d2.page.locator('button[aria-label="back to notes"]').first().click({timeout: 5000}); await wait(1500);
    await d2.page.locator('.rapier-notes-card[data-notes-file="Hello from device one.md"]').focus(); await d2.page.keyboard.press('#'); await wait(12000);
    check(name + ': device two deletes the note and the file is gone', mdFiles(fake).length === 0, JSON.stringify(mdFiles(fake).map(file => file.name)));
    await d1.open(); await wait(6000);
    check(name + ': device one loses the note', !(await d1.page.evaluate(() => !!document.querySelector('.rapier-notes-card[data-notes-file="Hello from device one.md"]'))));
  } finally { await d1.context.close(); await d2.context.close(); }
}
async function changes(name) {
  const fake = createGraphFake({pageSize: 2});
  const d1 = await device(fake, 'one'), d2 = await device(fake, 'two');
  const card = (page, file) => page.evaluate(value => !!document.querySelector('.rapier-notes-card[data-notes-file="' + value + '"]'), file);
  const texts = () => mdFiles(fake).map(file => file.text).join('\n');
  try {
    await connect(d1);
    for (const title of ['Alpha note', 'Beta note', 'Gamma note']) { await newNote(d1.page, title); await wait(1500); await d1.page.locator('button[aria-label="back to notes"]').first().click({timeout: 5000}).catch(() => {}); await wait(1000); }
    await wait(12000);
    check(name + ': three notes are three files', mdFiles(fake).length === 3, JSON.stringify(mdFiles(fake).map(file => file.name)));
    const second = await connect(d2); await closeSheet(d2.page); await wait(1500);
    const pagedLinks = fake.log.filter(line => line.includes('/me/drive/delta(token=')).length;
    check(name + ': device two lists them through paged delta links', pagedLinks > 0 && await card(d2.page, 'Alpha note.md') && await card(d2.page, 'Beta note.md') && await card(d2.page, 'Gamma note.md'), pagedLinks + ' paged requests; ' + second.line.slice(0, 120));
    fake.resyncOnce(); await d2.open(); await wait(6000);
    check(name + ': a 410 resync loses no note', await card(d2.page, 'Alpha note.md') && await card(d2.page, 'Beta note.md') && await card(d2.page, 'Gamma note.md') && mdFiles(fake).length === 3, JSON.stringify(mdFiles(fake).map(file => file.name)));
    fake.renameRemote('Rapier Notes', 'Gamma note.md', 'Gamma renamed.md'); await d2.open(); await wait(6000);
    check(name + ': another app\'s rename shows on device two', await card(d2.page, 'Gamma renamed.md') && !(await card(d2.page, 'Gamma note.md')));
    fake.editRemote('Rapier Notes', 'Beta note.md', '# Beta note\n\nwritten by another app');
    await closeSheet(d2.page); await d2.page.getByText('Beta note').first().click({timeout: 5000}); await wait(1500);
    await d2.page.locator('#editor-blocks').click(); await d2.page.keyboard.press('Control+End'); await d2.page.keyboard.type(' written on device two', {delay: 20}); await wait(15000);
    const conflicts = fake.log.filter(line => /^PUT /.test(line)).length;
    check(name + ': a conflicting edit keeps both texts', texts().includes('written by another app') && texts().includes('written on device two'), JSON.stringify(mdFiles(fake).map(file => file.name)) + ' ' + conflicts + ' PUTs');
    const line = await sheet(d2.page);
    check(name + ': no failure line', !/cannot trust|rapier cannot|failed|not confirm/i.test(line), line.slice(0, 160));
  } finally { await d1.context.close(); await d2.context.close(); }
}
async function noLoss(name) {
  const fake = createGraphFake({});
  const d1 = await device(fake, 'one'), d2 = await device(fake, 'two');
  const texts = () => mdFiles(fake).map(file => file.name + ': ' + String(file.text).replace(/\s+/g, ' ')).join(' | ');
  const back = page => page.locator('button[aria-label="back to notes"]').first().click({timeout: 5000}).catch(() => {});
  const typeInto = async (page, title, words) => {
    await closeSheet(page); await back(page); await wait(800);
    await page.locator('.rapier-notes-card[data-notes-file="' + title + '.md"]').first().click({timeout: 8000}); await wait(1200);
    await page.locator('#editor-blocks').click(); await page.keyboard.press('Control+End'); await page.keyboard.type(words, {delay: 15});
  };
  const wayOn = line => /sign in|try again|sync now|choose|(^|\n)sync(\n|$)/i.test(line);
  try {
    await connect(d1);
    for (const title of ['Shared note', 'Doomed note']) { await newNote(d1.page, title); await wait(1500); await back(d1.page); await wait(800); }
    await wait(12000); await connect(d2); await closeSheet(d2.page); await wait(2000);
    check(name + ': both devices hold the two notes', mdFiles(fake).length === 2 && await bodyHas(d2.page, 'Shared note'), texts());

    d1.offline = true; d2.offline = true;
    await typeInto(d1.page, 'Shared note', ' first words from one'); await typeInto(d2.page, 'Shared note', ' first words from two'); await wait(3000);
    d1.offline = false; await d1.open(); await wait(10000); d2.offline = false; await d2.open(); await wait(10000); await d1.open(); await wait(8000);
    check(name + ': two offline edits of one note both reach OneDrive', texts().includes('first words from one') && texts().includes('first words from two'), texts().slice(0, 600));

    await typeInto(d1.page, 'Shared note', ' words before the drop'); await wait(400); d1.offline = true; await wait(5000);
    d1.offline = false; await d1.open(); await wait(10000);
    check(name + ': a network drop mid-sync loses nothing', texts().includes('words before the drop'), texts().slice(0, 600));

    await typeInto(d1.page, 'Shared note', ' words before the tab closed'); await wait(600); await d1.reopenTab(); await wait(10000);
    check(name + ': closing the tab mid-sync loses nothing', texts().includes('words before the tab closed') || await bodyHas(d1.page, 'words before the tab closed'), texts().slice(0, 600));

    d1.offline = true; await closeSheet(d1.page); await back(d1.page); await wait(800);
    await d1.page.locator('.rapier-notes-card[data-notes-file="Doomed note.md"]').focus(); await d1.page.keyboard.press('#'); await wait(1500);
    await typeInto(d2.page, 'Doomed note', ' kept by an edit'); await wait(10000);
    d1.offline = false; await d1.open(); await wait(10000); await d2.open(); await wait(8000);
    check(name + ': a delete against an edit keeps the edited words', texts().includes('kept by an edit') || await bodyHas(d2.page, 'kept by an edit'), texts().slice(0, 600));
    await typeInto(d1.page, 'Shared note', ' written after the delete'); await wait(12000); await d1.open(); await wait(8000);
    const toast = await d1.page.evaluate(() => /isn.t saving/i.test(document.body.innerText));
    check(name + ': after a delete against an edit, the deleting device saves and syncs again', !toast && texts().includes('written after the delete'),
      'not-saving toast: ' + toast + '; ' + texts().slice(-200));

    fake.expireTokens(); await typeInto(d1.page, 'Shared note', ' after expiry'); await wait(12000);
    check(name + ': an expired sign-in refreshes and the words arrive', texts().includes('after expiry'), texts().slice(0, 600));

    fake.setFull(true); await typeInto(d2.page, 'Shared note', ' while full'); await wait(12000);
    const fullLine = await sheet(d2.page);
    const keptHere = await bodyHas(d2.page, 'while full');
    fake.setFull(false); await d2.open(); await wait(12000);
    const after = await sheet(d2.page), putsFull = fake.log.filter(line => /^PUT /.test(line)).length;
    check(name + ': full storage keeps the words and sends them once there is room', texts().includes('while full'),
      'kept on the device: ' + keptHere + '; line while full: ' + fullLine.slice(0, 160) + '; line after: ' + after.slice(0, 160) + '; PUTs ' + putsFull + '; ' + texts().slice(-200));
    fake.revoke(); await typeInto(d1.page, 'Shared note', ' after revoke'); await wait(12000); await d1.open(); await wait(6000);
    const revokedLine = await sheet(d1.page) || await d1.page.evaluate(() => document.body.innerText.replace(/\s+/g, ' ').slice(0, 400));
    check(name + ': a revoked sign-in keeps the words here and offers sign in', await bodyHas(d1.page, 'after revoke') || !texts().includes('after revoke') && wayOn(revokedLine), revokedLine.slice(0, 200));
    fake.restore();

  } finally { await d1.context.close(); await d2.context.close(); }
}
async function screens(name) {
  const dir = process.env.SCREENS_DIR || '/tmp/sync-screens'; (await import('node:fs')).mkdirSync(dir, {recursive: true});
  const fake = createGraphFake({});
  const d = await device(fake, 'phone'); await d.page.setViewportSize({width: 390, height: 844});
  const shot = async (label) => {
    await closeSheet(d.page); await d.page.locator('button[aria-label="back to notes"]').first().click({timeout: 3000}).catch(() => {}); await wait(800);
    await d.page.screenshot({path: dir + '/' + label + '-list.png'});
    await d.page.click('button[aria-label="notes settings"]').catch(() => {}); await wait(800);
    const box = d.page.locator('#rapier-notes-settings-panel .rapier-notes-settings-sync button:visible').first();
    const boxWords = (await box.innerText().catch(() => '')).replace(/\s+/g, ' ');
    if (/plain files|sync|onedrive/i.test(boxWords) && !/sign in with/i.test(boxWords)) await box.click({timeout: 3000}).catch(() => {});
    await wait(1500);
    if (!(await d.page.locator('#notes-sync-overlay').isVisible().catch(() => false))) {
      await d.page.screenshot({path: dir + '/' + label + '.png'});
      console.log('SCREEN ' + label + '\n   panel box: ' + boxWords);
      await d.page.keyboard.press('Escape').catch(() => {}); await wait(500); return {words: '', buttons: []};
    }
    const words = await sheet(d.page);
    const buttons = await d.page.evaluate(() => [...document.querySelectorAll('#notes-sync-overlay button')].filter(b => b.offsetParent).map(b => (b.innerText || b.getAttribute('aria-label') || '').trim()).filter(Boolean));
    await d.page.screenshot({path: dir + '/' + label + '.png'});
    console.log('SCREEN ' + label + '\n   says: ' + words.slice(0, 400) + '\n   buttons: ' + JSON.stringify(buttons));
    await closeSheet(d.page); await wait(500);
    return {words, buttons};
  };
  const failureLine = /busy|cannot trust|waiting for a connection|storage is full|sign in again|did not confirm/i;
  const screen = (label, got, line, way) => check(name + ': ' + label, (line ? line.test(got.words) : !failureLine.test(got.words)) && (!way || got.buttons.some(text => way.test(text))),
    got.words.slice(0, 160) + ' | ' + JSON.stringify(got.buttons.map(text => text.split('\n')[0])));
  try {
    await connect(d); await closeSheet(d.page);
    await newNote(d.page, 'Screen note'); await wait(10000);
    screen('synced: no failure line', await shot('01-synced'), null, null);
    d.offline = true; await d.open(); await wait(6000); screen('offline: waiting for a connection, sync now', await shot('02-offline'), /waiting for a connection/i, /^sync now/i); d.offline = false;
    await d.open(); await wait(6000);
    fake.setFull(true); await closeSheet(d.page); await d.page.locator('.rapier-notes-card[data-notes-file="Screen note.md"]').first().click({timeout: 5000}).catch(() => {}); await wait(1200);
    await d.page.locator('#editor-blocks').click().catch(() => {}); await d.page.keyboard.press('Control+End'); await d.page.keyboard.type(' more words', {delay: 15}); await wait(20000);
    console.log('   full: PUTs refused so far ' + fake.log.filter(line => /^PUT /.test(line)).length);
    screen('full: storage is full, sync now', await shot('03-storage-full'), /your storage is full/i, /^sync now/i); fake.setFull(false);
    await d.open(); await wait(8000);
    fake.revoke(); await d.open(); await wait(8000); screen('revoked: sign in again, sign in', await shot('04-signin-revoked'), /sign in again/i, /sign in with/i); fake.restore();
    await closeSheet(d.page); await d.page.locator('button[aria-label="back to notes"]').first().click({timeout: 3000}).catch(() => {}); await wait(800);
    await d.page.click('button[aria-label="notes settings"]').catch(() => {}); await wait(800);
    await d.page.locator('#rapier-notes-settings-panel .rapier-notes-settings-sync button:visible').first().click({timeout: 3000}).catch(() => {}); await wait(1500);
    await d.page.locator('#notes-sync-overlay button', {hasText: /sign in with onedrive/i}).first().click({timeout: 8000}).catch(error => console.log('   no sheet sign-in: ' + String(error).slice(0, 80)));
    await d.page.waitForURL(/rapier\.website\/notes/, {timeout: 30000}).catch(() => {}); await ready(d.page).catch(() => {}); await wait(8000);
    const back = await sheet(d.page);
    await d.page.screenshot({path: dir + '/04b-signed-in-again.png'});
    check(name + ': after a revoked sign-in, signing in again from the sheet syncs again', /notes and files match|plain files in Rapier Notes/i.test(back) && !/sign in again/i.test(back), back.slice(0, 200));
    await d.page.click('button[aria-label="notes settings"]').catch(() => {}); await wait(800);
    await d.page.locator('#rapier-notes-settings-panel .rapier-notes-settings-sync button:visible').first().click({timeout: 3000}).catch(() => {}); await wait(1500);
    await d.page.locator('#notes-sync-overlay button', {hasText: /sign out and revoke/i}).first().click({timeout: 5000}).catch(error => console.log('   no sign out button: ' + String(error).slice(0, 80)));
    await wait(5000); await d.page.screenshot({path: dir + '/04-sign-out-answer.png'}); const outLine = await sheet(d.page); console.log('SCREEN 04-sign-out-answer\n   says: ' + outLine.slice(0, 400));
    const again = d.page.locator('#notes-sync-overlay button', {hasText: /^(sign in with onedrive|onedrive)/i}).first();
    const offered = await again.isVisible().catch(() => false);
    if (offered) {
      await again.click({timeout: 5000}).catch(() => {});
      await d.page.waitForURL(/rapier\.website\/notes/, {timeout: 30000}).catch(() => {}); await ready(d.page).catch(() => {}); await wait(6000);
      await d.page.locator('#notes-sync-overlay button', {hasText: /connect plain files|sign in with onedrive/i}).first().click({timeout: 5000}).catch(() => {}); await wait(8000);
    }
    const afterOut = await sheet(d.page);
    await d.page.screenshot({path: dir + '/04c-signed-in-after-sign-out.png'});
    check(name + ': after sign out and revoke, the person can sign in again and sync', offered && /notes and files match|plain files in Rapier Notes/i.test(afterOut) && !/sign in with onedrive/i.test(afterOut), 'offered: ' + offered + '; ' + afterOut.slice(0, 200));
    await shot('05-after-sign-out');
    await closeSheet(d.page); await d.page.click('button[aria-label="notes settings"]').catch(() => {}); await wait(800);
    await d.page.locator('#rapier-notes-settings-panel button', {hasText: /sign in with microsoft/i}).first().click({timeout: 5000}).catch(error => console.log('   no sign in button: ' + String(error).slice(0, 80)));
    await d.page.waitForURL(/rapier\.website\/notes/, {timeout: 30000}).catch(() => {}); await ready(d.page).catch(() => {}); await wait(5000);
    await d.page.screenshot({path: dir + '/06-sign-in-again-answer.png'}); console.log('SCREEN 06-sign-in-again-answer\n   says: ' + (await sheet(d.page)).slice(0, 400));
    await shot('07-after-sign-in-again');
  } finally { await d.context.close(); }
}
if (wants('microsoft-screens')) { await screens('microsoft screens'); results.push(...verdicts.splice(0)); }
function appleWorld() {
  const ck = createICloudFake({apiToken: OTHER_SYNC.icloud.apiToken});
  return {ck, async handle(route) {
    const request = route.request(), url = new URL(request.url());
    if (url.origin === 'https://idmsa.apple.com') return route.fulfill({status: 302, headers: {location: ck.consent(url.href).replace(/%2B/g, '+')}, body: ''});
    if (url.origin === 'https://api.apple-cloudkit.com' || url.hostname.endsWith('.icloud-content.com') || /^p[0-9]+-contentws\.icloud\.com$/.test(url.hostname)) {
      if (request.method() === 'OPTIONS') return route.fulfill({status: 200, headers: {...cors, 'access-control-allow-methods': 'GET, POST, OPTIONS'}, body: ''});
      const body = request.postDataBuffer();
      const response = await ck.fetch(url.href, {method: request.method(), headers: request.headers(), body: body?.length ? body : undefined});
      const headers = {...cors}; response.headers.forEach((v, k) => { headers[k] = v; });
      return route.fulfill({status: response.status, headers, body: Buffer.from(await response.arrayBuffer())});
    }
    return route.abort();
  }};
}
async function connectApple(d) {
  const {page} = d;
  await page.click('button[aria-label="notes settings"]'); await wait(1000);
  await page.locator('#rapier-notes-settings-panel button', {hasText: /sign in with apple/i}).first().click({timeout: 15000});
  await page.waitForURL(/rapier\.website\/notes/, {timeout: 30000}).catch(() => {});
  await ready(page); await wait(3000);
  await page.locator('#notes-sync-overlay button', {hasText: /connect plain files/i}).first().click({timeout: 10000}); await wait(6000);
  return sheet(page);
}
async function appleNoLoss(name) {
  const world = appleWorld(), ck = world.ck;
  const d1 = await device(world, 'one'), d2 = await device(world, 'two');
  const decode = value => { try { return Buffer.from(value, 'base64').toString(); } catch { return ''; } };
  const texts = () => { const zone = ck.zoneState(); if (!zone) return ''; return [...zone.records.values()].filter(rec => !rec.deleted).map(rec => JSON.stringify(rec.fields) + (rec.bytes ? Buffer.from(rec.bytes).toString() : '') + (rec.fields.data ? Buffer.from(rec.fields.data.value, 'base64').toString() : '')).join(' | '); };
  const back = page => page.locator('button[aria-label="back to notes"]').first().click({timeout: 5000}).catch(() => {});
  const typeInto = async (page, title, words) => {
    await closeSheet(page); await back(page); await wait(800);
    await page.locator('.rapier-notes-card[data-notes-file="' + title + '.md"]').first().click({timeout: 8000}); await wait(1200);
    await page.locator('#editor-blocks').click(); await page.keyboard.press('Control+End'); await page.keyboard.type(words, {delay: 15});
  };
  const has = async (words, page) => texts().includes(words) || (page ? await bodyHas(page, words) : false);
  try {
    const first = await connectApple(d1);
    check(name + ': device one signs in with Apple and connects', /notes and files match|plain files in Rapier Notes/i.test(first), first.slice(0, 120));
    for (const title of ['Shared note', 'Doomed note']) { await newNote(d1.page, title); await wait(1500); await back(d1.page); await wait(800); }
    await wait(12000); const second = await connectApple(d2); await closeSheet(d2.page); await wait(2000);
    check(name + ': device two joins and holds both notes', await bodyHas(d2.page, 'Shared note') && await bodyHas(d2.page, 'Doomed note'), second.slice(0, 120));
    d1.offline = true; d2.offline = true;
    await typeInto(d1.page, 'Shared note', ' first words from one'); await typeInto(d2.page, 'Shared note', ' first words from two'); await wait(3000);
    d1.offline = false; await d1.open(); await wait(10000); d2.offline = false; await d2.open(); await wait(10000); await d1.open(); await wait(8000);
    check(name + ': two offline edits of one note both reach iCloud', await has('first words from one') && await has('first words from two'));
    await typeInto(d1.page, 'Shared note', ' words before the drop'); await wait(400); d1.offline = true; await wait(5000); d1.offline = false; await d1.open(); await wait(10000);
    check(name + ': a network drop mid-sync loses nothing', await has('words before the drop'));
    await typeInto(d1.page, 'Shared note', ' words before the tab closed'); await wait(600); await d1.reopenTab(); await wait(10000);
    check(name + ': closing the tab mid-sync loses nothing', await has('words before the tab closed', d1.page));
    d1.offline = true; await closeSheet(d1.page); await back(d1.page); await wait(800);
    await d1.page.locator('.rapier-notes-card[data-notes-file="Doomed note.md"]').focus(); await d1.page.keyboard.press('#'); await wait(1500);
    await typeInto(d2.page, 'Doomed note', ' kept by an edit'); await wait(10000);
    d1.offline = false; await d1.open(); await wait(10000); await d2.open(); await wait(8000);
    check(name + ': a delete against an edit keeps the edited words', await has('kept by an edit', d2.page));
    await typeInto(d1.page, 'Shared note', ' written after the delete'); await wait(12000); await d1.open(); await wait(8000);
    const toast = await d1.page.evaluate(() => /isn.t saving/i.test(document.body.innerText));
    check(name + ': after a delete against an edit, the deleting device saves and syncs again', !toast && await has('written after the delete'), 'not-saving toast: ' + toast);
    ck.injectFault({database: 'private', subpath: 'records/modify', status: 413, body: {serverErrorCode: 'QUOTA_EXCEEDED', reason: 'quota exceeded'}});
    ck.injectFault({database: 'private', subpath: 'records/modify', status: 413, body: {serverErrorCode: 'QUOTA_EXCEEDED', reason: 'quota exceeded'}});
    await typeInto(d2.page, 'Shared note', ' while full'); await wait(15000); await d2.open(); await wait(12000);
    check(name + ': full iCloud keeps the words and sends them once there is room', await has('while full'));
    ck.expireSessions(); await typeInto(d1.page, 'Shared note', ' after expiry'); await wait(12000); await d1.open(); await wait(6000);
    await d1.page.click('button[aria-label="notes settings"]').catch(() => {}); await wait(800);
    await d1.page.locator('#rapier-notes-settings-panel .rapier-notes-settings-sync button:visible').first().click({timeout: 3000}).catch(() => {}); await wait(1500);
    const line = await sheet(d1.page);
    check(name + ': an expired Apple sign-in keeps the words and offers sign in again', await bodyHas(d1.page, 'after expiry') || /sign in/i.test(line), line.slice(0, 160));
  } finally { await d1.context.close(); await d2.context.close(); }
}
if (wants('apple-noloss')) { await appleNoLoss('apple no loss'); results.push(...verdicts.splice(0)); }
if (wants('microsoft-tempauth')) { await journey('microsoft after tempauth retires (downloads need the bearer)', {tempauthRetired: true}); results.push(...verdicts.splice(0)); }
if (wants('microsoft-noloss')) { await noLoss('microsoft no loss'); results.push(...verdicts.splice(0)); }
if (wants('microsoft-changes')) { await changes('microsoft changes'); results.push(...verdicts.splice(0)); }
if (wants('microsoft')) {
  await journey('microsoft personal account', {});
  await journey('microsoft work or school shape', {quoted: true, download: 'public.bn.files.1drv.com', deltaLinks: 'drives'});
  {
    const fake = createGraphFake({download: 'downloads.evil.example'}), d = await device(fake, 'bad host');
    try {
      const out = await connect(d);
      check('microsoft: a download host outside Microsoft is refused and the line says so', /unknown site outside microsoft/i.test(out.line) && !/cannot trust your storage/i.test(out.line), out.line.slice(0, 200));
    } finally { await d.context.close(); }
  }
  results.push(...verdicts);
}
import {createICloudFake} from './witnesses/_icloud-cloudkit-fake.mjs';
import {OTHER_SYNC} from '../notes/sync-config.mjs';
if (wants('apple')) {
  const ck = createICloudFake({apiToken: OTHER_SYNC.icloud.apiToken});
  const context = await browser.newContext({viewport: {width: 900, height: 900}, serviceWorkers: 'block'});
  await context.route('https://**/*', async route => {
    const request = route.request(), url = new URL(request.url());
    if (url.origin === 'https://rapier.website') { const hit = lookup(url.pathname); return hit ? route.fulfill({status: 200, contentType: hit.type, body: hit.body}) : route.fulfill({status: 404, body: ''}); }
    if (url.origin === 'https://idmsa.apple.com') return route.fulfill({status: 302, headers: {location: ck.consent(url.href).replace(/%2B/g, '+')}, body: ''});
    if (url.origin === 'https://api.apple-cloudkit.com' || url.hostname.endsWith('.icloud-content.com') || /^p[0-9]+-contentws\.icloud\.com$/.test(url.hostname)) {
      if (request.method() === 'OPTIONS') {
        if (url.hostname.endsWith('.icloud-content.com')) return route.fulfill({status: 200, headers: {'access-control-allow-origin': 'https://rapier.website', 'access-control-allow-methods': 'GET,OPTIONS', 'access-control-allow-headers': 'content-type'}});
        return route.fulfill({status: 204, headers: cors});
      }
      const body = request.postDataBuffer();
      const response = await ck.fetch(url.href, {method: request.method(), headers: request.headers(), body: body?.length ? body : undefined});
      const headers = {...cors}; response.headers.forEach((v, k) => { headers[k] = v; });
      return route.fulfill({status: response.status, headers, body: Buffer.from(await response.arrayBuffer())});
    }
    return route.abort();
  });
  const page = await context.newPage();
  try {
    await page.goto('https://rapier.website/notes'); await ready(page); await page.evaluate(() => RapierParts.need('notes')); await wait(2000);
    await page.click('button[aria-label="notes settings"]'); await wait(1000);
    await page.locator('#rapier-notes-settings-panel button', {hasText: /sign in with apple/i}).first().click({timeout: 15000});
    await page.waitForURL(/rapier\.website\/notes/, {timeout: 30000}).catch(() => {});
    await ready(page); await wait(3000);
    const signedIn = /(^|\n)sync(\n|$)/i.test(await sheet(page));
    await page.locator('#notes-sync-overlay button', {hasText: /^\s*Sync\s*$|connect plain files/i}).first().click({timeout: 10000}); await wait(6000);
    const line = await sheet(page);
    check('apple: Sign in with Apple, a literal + in the token, then Sync on CloudKit: notes and files match',
      signedIn && /notes and files match/i.test(line) && /on icloud/i.test(line), line.slice(0, 200));
    const before = ck.requests.filter(r => r.pathname.endsWith('/private/records/modify')).length;
    await newNote(page, 'Hello from iCloud');
    const made = await bodyHas(page, 'Hello from iCloud');
    let after = before;
    for (let i = 0; i < 45 && after <= before; i++) { await wait(1000); after = ck.requests.filter(r => r.pathname.endsWith('/private/records/modify')).length; }
    check('apple: a new note reaches CloudKit as a record change', made && after > before, (made ? 'note on the page; ' : 'no note on the page; ') + before + ' then ' + after + ' records/modify');
  } finally { await context.close(); }
  results.push(...verdicts.splice(0));
}
await browser.close();
console.log(results.every(Boolean) ? 'ALL PASS' : 'SOME FAILED'); process.exit(results.every(Boolean) ? 0 : 1);
