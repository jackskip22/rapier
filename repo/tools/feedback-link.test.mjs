import test from 'node:test';
import assert from 'node:assert/strict';
import {FEEDBACK_WORDS, feedbackUrl, feedbackProblem} from '../shell/feedback-link.mjs';
import {proveLink} from './feedback-link-proof.mjs';

test('shared feedback words are short and direct with no placeholder hint', () => {
  assert.equal(FEEDBACK_WORDS.ask, 'Report a bug or request a feature');
  assert.equal(FEEDBACK_WORDS.hint, '');
});

test('the link parses in feedback.html with the same kind, message, version and source', async () => {
  const message = 'The picture came out gray. Naïve café ✓';
  await proveLink(feedbackUrl({kind: 'idea', message, version: '1.2.0', source: 'rapier-test'}), {kind: 'idea', message, version: '1.2.0', source: 'rapier-test'}, assert);
});
test('an empty version reads as web, as the apps do', async () => {
  const got = await proveLink(feedbackUrl({message: 'hi', source: 'rapier-test'}), {kind: 'bug', message: 'hi', version: 'web', source: 'rapier-test'}, assert);
  assert.ok(got.id);
});
test('the builder refuses what the reader would refuse', () => {
  assert.throws(() => feedbackUrl({kind: 'x', message: 'a', source: 'a'}));
  assert.throws(() => feedbackUrl({message: 'a', source: 'bad source'}));
  assert.throws(() => feedbackUrl({message: '  ', source: 'a'}));
  assert.ok(feedbackProblem('x'.repeat(1601)));
});

import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
const {chromium} = createRequire(import.meta.url)('playwright');
const feedbackPage = readFileSync(new URL('../feedback.html', import.meta.url), 'utf8');

test('feedback.html renders the shared reply note under Send report with the external GitHub link', async () => {
  assert.equal(FEEDBACK_WORDS.note, "All feedback is received and actioned, but I cannot reply to these anonymous reports. If you would like a response, or if you have a more serious bug or feature request, please open an issue or discussion on GitHub instead: github.com/jackskip22");
  const browser = await chromium.launch({executablePath: process.env.CHROMIUM || undefined});
  try {
    const page = await browser.newPage();
    await page.route('https://rapier.website/feedback', r => r.fulfill({contentType: 'text/html', body: feedbackPage}));
    await page.goto('https://rapier.website/feedback');
    assert.equal((await page.textContent('#note')).trim(), FEEDBACK_WORDS.note);
    assert.equal(await page.getAttribute('#note a', 'href'), 'https://github.com/jackskip22');
    assert.equal(await page.getAttribute('#note a', 'target'), '_blank');
  } finally { await browser.close(); }
});
