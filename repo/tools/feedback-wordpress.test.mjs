import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {proveLink, offLive} from './feedback-link-proof.mjs';
import {shoot} from './feedback-shot.mjs';
import {FEEDBACK_WORDS as W} from '../shell/feedback-link.mjs';
const {chromium} = createRequire(import.meta.url)('playwright');

const dir = fileURLToPath(new URL('../images/jxl/v7/examples/wordpress/', import.meta.url));
const stub = `<?php define('ABSPATH','/x/'); function add_filter(...$a){} function add_action(...$a){} function register_activation_hook(...$a){} function register_deactivation_hook(...$a){}
function esc_attr($s){return htmlspecialchars((string)$s, ENT_QUOTES);} function plugin_basename($f){return 'x';} require '${dir}rapier-jxl.php'; rapier_jxl_render_feedback();`;
const markup = execFileSync('php', ['-r', stub.replace(/^<\?php /, '')], {encoding: 'utf8'});
const version = /Version: ([\d.]+)/.exec(readFileSync(dir + 'rapier-jxl.php', 'utf8'))[1];
const adminJs = readFileSync(dir + 'admin.js', 'utf8');

const CSS = {
  light: 'body{background:#f0f0f1;color:#3c434a}.wrap{padding:20px}input,select,textarea{color:#2c3338;background:#fff;border:1px solid #8c8f94}.button{background:#f6f7f7;color:#2271b1;border:1px solid #2271b1}.description{color:#646970}th{color:#1d2327}',
  dark: 'body{background:#1d2327;color:#c3c4c7}.wrap{padding:20px}input,select,textarea{color:#f0f0f1;background:#2c3338;border:1px solid #646970}.button{background:#2c3338;color:#72aee6;border:1px solid #72aee6}.description{color:#a7aaad}th{color:#f0f0f1}',
};
const pageHtml = scheme => `<!doctype html><html><head><meta charset="utf-8"><style>body{font:13px/1.5 -apple-system,"Segoe UI",sans-serif;margin:0}h1{font-size:23px;font-weight:400}fieldset{border:0;padding:0;margin:0}table{border-collapse:collapse}th{text-align:left;width:200px;padding:20px 10px 20px 0;vertical-align:top}td{padding:15px 10px}${CSS[scheme]}
.screen-reader-text{position:absolute;clip:rect(0 0 0 0);width:1px;height:1px;overflow:hidden}.large-text{width:99%}.button{padding:0 10px;line-height:2.15;border-radius:3px;cursor:pointer}</style></head><body><div class="wrap"><h1>Media Settings</h1>
<form method="post"><table class="form-table"><tr><th scope="row">Feedback</th><td>${markup}</td></tr></table></form></div><script>window.rapierJxlAdmin = {};</script><script type="module">${adminJs}</script></body></html>`;

test('the entry has the title, the three kinds, a text box and Report', () => {
  for (const word of [W.bug, W.idea, W.other, W.ask, W.report, W.help]) assert.ok(markup.includes(word), word);
  assert.equal(W.ask, 'Report a bug or request a feature');
  assert.equal(W.hint, '');
  assert.ok(!/\splaceholder=/i.test(markup), 'the message box has no placeholder text');
  assert.ok(!/\sname=/.test(markup), 'nothing in the entry has a name, so Save Changes never sends it');
});

test('Report opens a link the reader reads back as the same idea', async () => {
  const browser = await chromium.launch({executablePath: process.env.CHROMIUM || undefined});
  try {
    const page = await browser.newPage(), errors = [];
    await offLive(page);
    page.on('pageerror', error => errors.push(String(error)));
    await page.setContent(pageHtml('light'));
    await page.waitForFunction(() => window.rapierJxl);
    assert.equal(await page.textContent('label[for="rapier-jxl-feedback-message"]'), W.ask);
    assert.equal(await page.getAttribute('#rapier-jxl-feedback-message', 'placeholder'), null);
    assert.equal((await page.textContent('#rapier-jxl-feedback-note')).trim(), W.note);
    assert.equal(await page.getAttribute('#rapier-jxl-feedback-note a', 'href'), 'https://github.com/jackskip22');
    assert.equal(await page.getAttribute('#rapier-jxl-feedback-note a', 'target'), '_blank');
    const message = 'Show what Space saver will remove before I choose it.';
    await page.selectOption('#rapier-jxl-feedback-kind', 'idea');
    await page.fill('#rapier-jxl-feedback-message', message);
    const popup = page.waitForEvent('popup');
    await page.click('#rapier-jxl-feedback-report');
    const url = (await popup).url();
    assert.deepEqual(errors, []);
    await proveLink(url, {kind: 'idea', message, version, source: 'jxl-wordpress'}, assert);
    await page.fill('#rapier-jxl-feedback-message', ' ');
    await page.click('#rapier-jxl-feedback-report');
    assert.match(await page.textContent('#rapier-jxl-feedback-status'), /few words/);
  } finally { await browser.close(); }
});

if (process.argv.includes('--shots')) {
  console.log((await shoot('jxl-wordpress-feedback', async (page, scheme) => {
    await page.setContent(pageHtml(scheme));
    await page.fill('#rapier-jxl-feedback-message', 'Show what Space saver will remove before I choose it.');
  }, {width: 720, height: 460})).join('\n'));
}
