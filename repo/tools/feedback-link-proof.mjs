// SPDX-License-Identifier: AGPL-3.0-only
import {createRequire} from 'node:module';
const {chromium} = createRequire(import.meta.url)('playwright');
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';

const page = readFileSync(fileURLToPath(new URL('../feedback.html', import.meta.url)), 'utf8');

export async function readerSees(url) {
  const browser = await chromium.launch({executablePath: process.env.CHROMIUM || undefined});
  try {
    const tab = await browser.newPage();
    const posted = new Promise(resolve => {
      tab.route('https://rapier.website/api/feedback', route => {
        resolve(JSON.parse(route.request().postData()));
        route.fulfill({status: 200, contentType: 'application/json', body: JSON.stringify({received: false})});
      });
    });
    await tab.route('https://rapier.website/feedback**', route => route.fulfill({status: 200, contentType: 'text/html', body: page}));
    await tab.goto(url);
    return await Promise.race([posted, new Promise((_, no) => setTimeout(() => no(new Error('The reader posted nothing.')), 10000))]);
  } finally { await browser.close(); }
}

export const offLive = page => page.context().route('https://rapier.website/**', route => route.fulfill({status: 200, contentType: 'text/html', body: ''}));

export async function proveLink(url, want, assert) {
  const got = await readerSees(url);
  for (const key of ['kind', 'message', 'version', 'source']) assert.equal(got[key], want[key], 'reader ' + key);
  assert.match(got.id, /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i);
  return got;
}

export async function captureReports(context) {
  const reports = [], waiting = [];
  await context.route('https://rapier.website/feedback**', route => route.fulfill({status: 200, contentType: 'text/html', body: page}));
  await context.route('https://rapier.website/api/feedback', route => {
    const body = JSON.parse(route.request().postData());
    (waiting.shift() || (value => reports.push(value)))(body);
    route.fulfill({status: 200, contentType: 'application/json', body: JSON.stringify({received: false})});
  });
  return {next: (ms = 20000) => reports.length ? Promise.resolve(reports.shift()) : new Promise((resolve, no) => {
    waiting.push(resolve); setTimeout(() => no(new Error('The reader posted nothing.')), ms);
  })};
}
