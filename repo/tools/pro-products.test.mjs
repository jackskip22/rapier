// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {webcrypto} from 'node:crypto';
import vm from 'node:vm';
import {DatabaseSync} from 'node:sqlite';
import worker from '../door-worker.js';
import {PRO_PRODUCTS, PRO_PRODUCT_IDS, signProLicense, verifyProLicense, toBase64Url, fromBase64Url, proLinkConfig, deviceTermsWords, isDeviceProduct} from '../pro-server.js';
import {FAMILY_PRODUCTS} from '../family/products.mjs';

if (!globalThis.crypto) globalThis.crypto = webcrypto;
const subtle = globalThis.crypto.subtle;
const ORIGIN = 'https://rapier.website';
const enc = new TextEncoder();

class LocalD1 {
  constructor(setup) { this.db = new DatabaseSync(':memory:'); if (setup) this.db.exec(setup); this.serial = Promise.resolve(); }
  prepare(sql) {
    const self = this;
    const bound = args => ({
      sql, args,
      first: async () => self.db.prepare(sql).get(...args) ?? null,
      all: async () => ({success: true, results: self.db.prepare(sql).all(...args)}),
      run: async () => ({success: true, meta: {changes: self.db.prepare(sql).run(...args).changes}}),
    });
    return {sql, args: [], bind: (...args) => bound(args)};
  }
  async batch(stmts) {
    const job = () => {
      this.db.exec('BEGIN IMMEDIATE');
      try {
        const out = stmts.map(({sql, args = []}) => /^\s*SELECT\s/i.test(sql)
          ? {success: true, results: this.db.prepare(sql).all(...args)}
          : {success: true, results: [], meta: this.db.prepare(sql).run(...args)});
        this.db.exec('COMMIT');
        return out;
      } catch (err) { this.db.exec('ROLLBACK'); throw err; }
    };
    const out = this.serial.then(job, job);
    this.serial = out.then(() => {}, () => {});
    return out;
  }
  rows() { try { return this.db.prepare('SELECT * FROM pro_purchases ORDER BY session_id').all(); } catch (_) { return []; } }
}

async function makeKeys() {
  const pair = await subtle.generateKey({name: 'Ed25519'}, true, ['sign', 'verify']);
  return {
    publicKey: toBase64Url(new Uint8Array(await subtle.exportKey('raw', pair.publicKey))),
    signingKey: toBase64Url(new Uint8Array(await subtle.exportKey('pkcs8', pair.privateKey))),
  };
}
async function stripeSign(rawBody, secret, timestamp) {
  const key = await subtle.importKey('raw', enc.encode(secret), {name: 'HMAC', hash: 'SHA-256'}, false, ['sign']);
  const sig = new Uint8Array(await subtle.sign('HMAC', key, enc.encode(`${timestamp}.${rawBody}`)));
  return `t=${timestamp},v1=${Array.from(sig, b => b.toString(16).padStart(2, '0')).join('')}`;
}

const keys = await makeKeys(), otherKeys = await makeKeys();
const LINK = Object.fromEntries(PRO_PRODUCT_IDS.map((id, i) => [id, 'plink_1ProductLink' + String(i).padStart(4, '0')]));
const BUY = Object.fromEntries(PRO_PRODUCT_IDS.map(id => [id, 'https://buy.stripe.com/test_' + id.replace(/-/g, '_')]));
const linkMap = Object.fromEntries(PRO_PRODUCT_IDS.map(id => [id, {link: LINK[id], url: BUY[id]}]));
const DEV = ['first0computer0AAAAAAA', 'second-computer_BBBBBB', 'third_computer-CCCCCCC'];
const WINDOWS_IDS = PRO_PRODUCT_IDS.filter(isDeviceProduct);
const SCHEME = {'watercolor-windows-pro': 'rapier-pro-watercolor', 'jpegxl-converter-windows': 'rapier-pro-jpegxl', 'opus-converter-windows': 'rapier-pro-opus', 'video-shrinker-windows': 'rapier-pro-video'};
const APP = {'watercolor-windows-pro': 'Watercolor', 'jpegxl-converter-windows': 'JPEG XL Converter', 'opus-converter-windows': 'Opus Converter', 'video-shrinker-windows': 'Video Shrinker'};
const TERMS = id => `This one-time purchase is intended to be as simple and reliable as possible. Your code works offline and unlocks ${APP[id]} for one Windows device ID. If you reinstall Windows or get a new computer, you can press "Restore Purchase" to request one additional unlock code. After that, no more codes can be generated from that purchase. If you experience any issues with the app itself, please email hello@rapier.website and it will be fixed.`;

function harness(overrides = {}, setup) {
  const db = new LocalD1(setup), receipts = new Map(), sessions = new Map();
  const env = {
    FEEDBACK_DB: db,
    STRIPE_SECRET_KEY: 'rk_live_testfixture000001',
    STRIPE_WEBHOOK_SECRET: 'whsec_testfixture000001',
    PRO_LICENSE_SIGNING_KEY: keys.signingKey,
    PRO_PAYMENT_LINKS: JSON.stringify(linkMap),
    __NOW_SEC: 1795900000,
    ASSETS: {fetch: async req => new Response('static:' + new URL(req.url).pathname)},
    STRIPE_FETCH: async url => {
      const u = new URL(url), json = body => new Response(JSON.stringify(body), {status: 200});
      const byId = /^\/v1\/checkout\/sessions\/(cs_[^/]+)$/.exec(u.pathname);
      if (byId) return sessions.has(byId[1]) ? json(sessions.get(byId[1])) : new Response('{}', {status: 404});
      if (u.pathname === '/v1/checkout/sessions') return json({data: [...sessions.values()].filter(s => s.payment_intent === u.searchParams.get('payment_intent'))});
      if (u.pathname === '/v1/charges') {
        const pi = u.searchParams.get('payment_intent');
        return json({data: [{id: 'ch_' + pi, paid: true, payment_intent: pi, receipt_number: receipts.get(pi) ?? null}]});
      }
      return new Response('{}', {status: 404});
    },
    ...overrides,
  };
  return {env, db, receipts, sessions};
}
const session = (id, pi, email, link, extra = {}) => ({id, object: 'checkout.session', livemode: true, mode: 'payment', payment_status: 'paid',
  amount_total: 500, currency: 'usd', payment_intent: pi, payment_link: link, customer_details: {email}, created: 1795899950, client_reference_id: DEV[0], ...extra});
const hook = async (h, object, type = 'checkout.session.completed') => {
  const body = JSON.stringify({id: 'evt_' + Math.random().toString(36).slice(2), type, livemode: true, data: {object}});
  return worker.fetch(new Request(ORIGIN + '/api/pro/webhook', {method: 'POST',
    headers: {'stripe-signature': await stripeSign(body, h.env.STRIPE_WEBHOOK_SECRET, h.env.__NOW_SEC)}, body}), h.env);
};
const thanks = (h, id) => worker.fetch(new Request(`${ORIGIN}/pro/thanks?session_id=${id}`), h.env);
const restore = (h, body, ip = '198.51.100.7') => worker.fetch(new Request(ORIGIN + '/api/pro/restore',
  {method: 'POST', headers: {origin: ORIGIN, 'content-type': 'application/json', 'CF-Connecting-IP': ip}, body: JSON.stringify(body)}), h.env);
const redeem = (h, fields, ip = '198.51.100.8') => worker.fetch(new Request(ORIGIN + '/pro/redeem', {method: 'POST',
  headers: {origin: ORIGIN, 'content-type': 'application/x-www-form-urlencoded', 'CF-Connecting-IP': ip}, body: new URLSearchParams(fields).toString()}), h.env);
const licenseIn = html => /<pre id="key">([^<]+)<\/pre>/.exec(html)?.[1] ?? null;
const visibleText = html => html.replace(/<style[\s\S]*?<\/style>/g, '').replace(/<script[\s\S]*?<\/script>/g, '').replace(/<[^>]+>/g, ' ')
  .replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
function publicWords(text, label) {
  assert.equal(text.includes(';'), false, label + ' has no semicolons: ' + text);
  assert.equal(/\b(?:we|we're|we've|we'll|our|us)\b/i.test(text), false, label + ' never says we: ' + text);
  assert.equal(/colour|favour|licence\b|catalogue|centre|grey\b/i.test(text), false, label + ' is American spelling: ' + text);
}
const AMOUNT = {'rapier-web-pro': 500, 'watercolor-windows-pro': 500, 'jpegxl-converter-windows': 100, 'opus-converter-windows': 100, 'video-shrinker-windows': 100};

{
  assert.deepEqual([...PRO_PRODUCT_IDS], ['rapier-web-pro', 'watercolor-windows-pro', 'jpegxl-converter-windows', 'opus-converter-windows', 'video-shrinker-windows']);
  const price = id => FAMILY_PRODUCTS.find(row => row.id === id).purchase.listPrice.minorUnits;
  assert.equal(PRO_PRODUCTS['rapier-web-pro'].cents, price('web-rapier'));
  assert.equal(PRO_PRODUCTS['watercolor-windows-pro'].cents, price('windows-watercolor'));
  assert.equal(PRO_PRODUCTS['opus-converter-windows'].cents, price('windows-opusconverter'));
  assert.equal(PRO_PRODUCTS['video-shrinker-windows'].cents, price('windows-videoshrinker'));
  assert.equal(PRO_PRODUCTS['jpegxl-converter-windows'].cents, price('windows-converter'));
  assert.deepEqual(PRO_PRODUCT_IDS.map(id => PRO_PRODUCTS[id].cents), [500, 500, 100, 100, 100]);
  assert.deepEqual(PRO_PRODUCT_IDS.map(id => PRO_PRODUCTS[id].minCents), [500, 500, 100, 100, 100], 'the floors are the prices');
  for (const id of PRO_PRODUCT_IDS) {
    const p = PRO_PRODUCTS[id];
    assert.ok(p.minCents >= 100, id + ' holds anything under a dollar');
    publicWords([p.name, p.where, p.free, p.holds, p.close].join(' '), id + ' words');
    assert.ok(Object.isFrozen(p));
  }
}

for (const id of PRO_PRODUCT_IDS) {
  const bound = isDeviceProduct(id);
  const token = await signProLicense('cs_live_' + id, 1795899950, keys.signingKey, id, bound ? DEV[0] : undefined);
  const parts = token.split('.');
  assert.equal(parts.length, 3);
  assert.equal(parts[0], bound ? 'RPRO2' : 'RPRO1');
  const text = new TextDecoder().decode(fromBase64Url(parts[1])), payload = JSON.parse(text);
  assert.deepEqual(Object.keys(payload), bound ? ['v', 'p', 's', 'd', 'iat'] : ['v', 'p', 's', 'iat']);
  assert.equal(payload.p, id);
  if (bound) {
    assert.equal(text, `{"v":2,"p":"${id}","s":"${payload.s}","d":"${DEV[0]}","iat":1795899950}`, id + ': the exact bytes the apps check');
    assert.equal((await verifyProLicense(token, keys.publicKey, id, DEV[0]))?.payload.d, DEV[0], id + ' verifies on its computer');
    assert.equal(await verifyProLicense(token, keys.publicKey, id, DEV[1]), null, id + ' never verifies for another computer');
    await assert.rejects(signProLicense('cs_live_' + id, 1795899950, keys.signingKey, id), /missing device/, id + ' is never signed without a computer');
    await assert.rejects(signProLicense('cs_live_' + id, 1795899950, keys.signingKey, id, 'short'), /missing device/);
    const old = toBase64Url(enc.encode(JSON.stringify({v: 1, p: id, s: payload.s, iat: 1795899950})));
    const pair = await subtle.importKey('pkcs8', fromBase64Url(keys.signingKey), {name: 'Ed25519'}, false, ['sign']);
    const oldSig = toBase64Url(new Uint8Array(await subtle.sign({name: 'Ed25519'}, pair, enc.encode('RPRO1.' + old))));
    assert.equal(await verifyProLicense('RPRO1.' + old + '.' + oldSig, keys.publicKey, id), null, id + ': no device-less license unlocks it');
  } else assert.equal(text, `{"v":1,"p":"rapier-web-pro","s":"${payload.s}","iat":1795899950}`, 'Rapier Pro keeps RPRO1 as it was');
  assert.equal((await verifyProLicense(token, keys.publicKey, id))?.payload.p, id, id + ' verifies as itself');
  assert.equal((await verifyProLicense(token, keys.publicKey))?.payload.p, id, id + ' verifies with no product named');
  for (const other of PRO_PRODUCT_IDS.filter(x => x !== id)) assert.equal(await verifyProLicense(token, keys.publicKey, other), null, id + ' never unlocks ' + other);
  assert.equal(await verifyProLicense(token, otherKeys.publicKey, id), null, 'another key never verifies');
  const edited = [parts[0], toBase64Url(enc.encode(JSON.stringify({...payload, p: 'rapier-web-pro'}))), parts[2]].join('.');
  if (id !== 'rapier-web-pro') assert.equal(await verifyProLicense(edited, keys.publicKey), null, 'a changed product breaks the signature');
  assert.equal(await signProLicense('cs_live_' + id, 1795899950, keys.signingKey, id, bound ? DEV[0] : undefined), token, 'signing is deterministic');
}
assert.equal((await verifyProLicense(await signProLicense('cs_live_a', 1795899950, keys.signingKey), keys.publicKey)).payload.p, 'rapier-web-pro', 'the default product is Rapier Pro');
await assert.rejects(signProLicense('cs_live_a', 1795899950, keys.signingKey, 'something-else'), /unknown product/);
{
  const payload = toBase64Url(enc.encode(JSON.stringify({v: 1, p: 'mystery-pro', s: 'a'.repeat(32), iat: 1795899950})));
  const pair = await subtle.generateKey({name: 'Ed25519'}, true, ['sign', 'verify']);
  const sig = new Uint8Array(await subtle.sign({name: 'Ed25519'}, pair.privateKey, enc.encode('RPRO1.' + payload)));
  const pub = toBase64Url(new Uint8Array(await subtle.exportKey('raw', pair.publicKey)));
  assert.equal(await verifyProLicense('RPRO1.' + payload + '.' + toBase64Url(sig), pub), null);
}

{
  const cfg = proLinkConfig({PRO_PAYMENT_LINKS: JSON.stringify({...linkMap, 'not-a-product': {link: 'plink_1Whatever0001'}})});
  assert.deepEqual(Object.keys(cfg).sort(), [...PRO_PRODUCT_IDS].sort());
  assert.equal(cfg['video-shrinker-windows'].url, BUY['video-shrinker-windows']);
  const loose = proLinkConfig({PRO_PAYMENT_LINKS: JSON.stringify({
    'rapier-web-pro': 'plink_1OldOne0001, plink_1NewOne0001',
    'opus-converter-windows': {link: 'plink_1Opus00001', url: 'https://evil.example/pay', price: '$1'},
    'video-shrinker-windows': {link: 'not-a-link'},
  })});
  assert.deepEqual(loose['rapier-web-pro'].ids, ['plink_1OldOne0001', 'plink_1NewOne0001']);
  assert.equal(loose['opus-converter-windows'].url, '', 'only a buy.stripe.com address is kept');
  assert.equal(loose['opus-converter-windows'].price, '$1');
  assert.equal(loose['video-shrinker-windows'], undefined, 'a value that is no plink_ id sells nothing');
  assert.deepEqual(proLinkConfig({PRO_PAYMENT_LINKS: '{broken'}), {}, 'a broken map sells nothing');
  assert.deepEqual(proLinkConfig({PRO_PAYMENT_LINK: 'plink_1Legacy0001'})['rapier-web-pro'].ids, ['plink_1Legacy0001'], 'the old secret is still Rapier Pro');
  assert.deepEqual(proLinkConfig({}), {});
}

for (const id of PRO_PRODUCT_IDS) {
  const h = harness(), windows = PRO_PRODUCTS[id].platform === 'windows';
  const sid = 'cs_live_thanks' + id.replace(/-/g, '') + '0001', pi = 'pi_live_' + id.replace(/-/g, '') + '1';
  h.receipts.set(pi, 'R-' + id.length + '-1111');
  const paid = session(sid, pi, 'Buyer@Example.com', LINK[id], {amount_total: AMOUNT[id]});
  const answer = await hook(h, paid);
  assert.equal(answer.status, 200, id);
  assert.deepEqual(await answer.json(), {received: true, status: 'paid'}, id);
  assert.equal(h.db.rows()[0].product, id, 'the purchase keeps the product its link sells');

  const shown = await thanks(h, sid), html = await shown.text();
  assert.equal(shown.status, 200, id);
  const license = licenseIn(html);
  assert.ok(license, id + ': the code is in the page');
  const verified = await verifyProLicense(license, keys.publicKey, id);
  assert.equal(verified?.payload.p, id, id + ': the page shows its own product\'s license');
  if (windows) assert.equal(verified.payload.d, DEV[0], id + ': the license is for the computer whose Buy paid');
  assert.match(html, /<pre id="key">/);
  assert.match(html, /<button type="button" id="copy" hidden>copy<\/button>/, 'a Copy button, shown by the page\'s script');
  assert.ok(html.indexOf('<pre id="key">') < html.indexOf('<script'), 'the code is in the markup, so it shows with JavaScript off');
  const unlock = /<a id="unlock" href="([^"]+)">unlock in the app<\/a>/.exec(html);
  if (windows) {
    assert.equal(unlock?.[1], SCHEME[id] + ':' + license, id + ': Unlock in the app opens its own app\'s ' + SCHEME[id] + ':<license>');
    assert.match(visibleText(html), /paste it into the app on this computer/);
    assert.equal(/every computer you own/.test(visibleText(html)), false, 'a Windows code is never said to work everywhere');
    assert.ok(html.includes(', web = false;'), 'a Windows code is never saved to the browser as Rapier Pro');
  } else {
    assert.equal(unlock, null, 'the website product has no app to open');
    assert.match(visibleText(html), /same code works on every computer you own/);
    assert.ok(html.includes(', web = true;'));
  }
  publicWords(visibleText(html), id + ' thanks page');
  assert.match(shown.headers.get('content-security-policy'), /script-src 'nonce-/);
  assert.equal(shown.headers.get('cache-control'), 'no-store');

  const again = await thanks(h, sid), againHtml = await again.text();
  assert.equal(licenseIn(againHtml), null, id + ': the code is shown once');
  assert.equal(/rapier-pro[a-z-]*:/.test(againHtml), false);
  publicWords(visibleText(againHtml), id + ' second visit');
  if (windows) assert.ok(visibleText(againHtml).includes('press Restore Purchase in ' + APP[id]), 'a lost Windows code points to the app\'s Restore Purchase');
}

{
  const h = harness();
  const stranger = session('cs_live_stranger000001', 'pi_live_stranger1', 'x@example.com', 'plink_1SomethingElse0001');
  assert.deepEqual(await (await hook(h, stranger)).json(), {received: true, ignored: true});
  assert.deepEqual(await (await hook(h, session('cs_live_nolink0000001', 'pi_live_nolink1', 'x@example.com', null))).json(), {received: true, ignored: true});
  assert.equal(h.db.rows().length, 0, 'nothing of his other Stripe sales is recorded');
  h.sessions.set(stranger.id, stranger);
  const page = await thanks(h, stranger.id);
  assert.equal(page.status, 400, 'a thanks page for a stranger session issues nothing');
  assert.equal(licenseIn(await page.text()), null);

  const opus = session('cs_live_opusonly000001', 'pi_live_opus1', 'o@example.com', LINK['opus-converter-windows'], {amount_total: 100});
  await hook(h, opus);
  assert.equal(h.db.rows()[0].product, 'opus-converter-windows');
  const license = licenseIn(await (await thanks(h, opus.id)).text());
  assert.equal(await verifyProLicense(license, keys.publicKey, 'video-shrinker-windows'), null, 'an Opus code never unlocks Video Shrinker');
  assert.equal(await verifyProLicense(license, keys.publicKey, 'rapier-web-pro'), null, 'and never Rapier Pro');

  const cheap = session('cs_live_cheap00000001', 'pi_live_cheap1', 'c@example.com', LINK['watercolor-windows-pro'], {amount_total: 499});
  assert.deepEqual(await (await hook(h, cheap)).json(), {received: true, status: 'reconcile'});
  assert.equal(licenseIn(await (await thanks(h, cheap.id)).text()), null);
  const exact = session('cs_live_exact00000001', 'pi_live_exact1', 'e@example.com', LINK['video-shrinker-windows'], {amount_total: 100});
  assert.deepEqual(await (await hook(h, exact)).json(), {received: true, status: 'paid'});

  const bare = harness({PRO_PAYMENT_LINKS: undefined});
  assert.equal((await hook(bare, stranger)).status, 503);
  assert.equal((await thanks(bare, stranger.id)).status, 503);
  const legacy = harness({PRO_PAYMENT_LINKS: undefined, PRO_PAYMENT_LINK: LINK['rapier-web-pro']});
  assert.deepEqual(await (await hook(legacy, session('cs_live_legacy0000001', 'pi_live_legacy1', 'l@example.com', LINK['rapier-web-pro']))).json(), {received: true, status: 'paid'});
  assert.deepEqual(await (await hook(legacy, session('cs_live_legacy0000002', 'pi_live_legacy2', 'l@example.com', LINK['opus-converter-windows']))).json(), {received: true, ignored: true});
}

{
  const h = harness();
  const buys = [
    ['rapier-web-pro', 1795899000, '1111-1111'], ['opus-converter-windows', 1795899100, '2222-2222'],
    ['video-shrinker-windows', 1795899200, '3333-3333'], ['jpegxl-converter-windows', 1795899300, '4444-4444'],
  ];
  for (const [id, at, receipt] of buys) {
    const n = id.replace(/-/g, '').slice(0, 12);
    h.receipts.set('pi_live_' + n, receipt);
    await hook(h, session('cs_live_restore' + n, 'pi_live_' + n, 'Many.Things@Example.com', LINK[id], {amount_total: AMOUNT[id], created: at}));
  }
  h.receipts.set('pi_live_otherperson1', '9999-9999');
  await hook(h, session('cs_live_restoreother001', 'pi_live_otherperson1', 'other@example.com', LINK['rapier-web-pro']));
  h.receipts.set('pi_live_refunded0001', '5555-5555');
  await hook(h, session('cs_live_restorerefund01', 'pi_live_refunded0001', 'many.things@example.com', LINK['watercolor-windows-pro'], {created: 1795899400}));
  await hook(h, {id: 'ch_1', object: 'charge', refunded: true, payment_intent: 'pi_live_refunded0001'}, 'charge.refunded');

  for (const [i, [, , receipt]] of buys.entries()) {
    const res = await restore(h, {email: ' MANY.things@example.com ', receipt}, '203.0.113.' + (i + 1));
    assert.equal(res.status, 200, 'the receipt of any one purchase restores them all');
    const data = await res.json();
    assert.deepEqual(data.licenses.map(row => row.product), ['jpegxl-converter-windows', 'video-shrinker-windows', 'opus-converter-windows', 'rapier-web-pro'], 'newest first');
    for (const row of data.licenses) assert.equal((await verifyProLicense(row.license, keys.publicKey, row.product, isDeviceProduct(row.product) ? DEV[0] : undefined))?.payload.p, row.product);
    assert.deepEqual(data.licenses.map(row => row.device ?? null), [DEV[0], DEV[0], DEV[0], null], 'a Windows license comes back for the computer it unlocks');
    assert.equal(data.license, data.licenses[3].license, '`license` stays Rapier Pro\'s, for the app\'s own Restore purchase');
    assert.equal((await verifyProLicense(data.license, keys.publicKey, 'rapier-web-pro')).payload.p, 'rapier-web-pro');
  }
  h.env.__NOW_SEC += 7200;
  assert.equal((await restore(h, {email: 'many.things@example.com', receipt: '9999-9999'}, '203.0.113.50')).status, 404, 'another person\'s receipt restores nothing');
  assert.equal((await restore(h, {email: 'many.things@example.com', receipt: '5555-5555'}, '203.0.113.51')).status, 404, 'a refunded purchase\'s receipt restores nothing');
  assert.equal((await restore(h, {email: 'nobody@example.com', receipt: '1111-1111'}, '203.0.113.52')).status, 404);

  const only = harness();
  only.receipts.set('pi_live_onlyvideo001', 'AB12CD34');
  await hook(only, session('cs_live_onlyvideo0001', 'pi_live_onlyvideo001', 'v@example.com', LINK['video-shrinker-windows'], {amount_total: 100}));
  const data = await (await restore(only, {email: 'v@example.com', receipt: 'ab12 cd34'})).json();
  assert.equal(data.licenses.length, 1);
  assert.equal(data.license, data.licenses[0].license);
}

{
  const old = `CREATE TABLE pro_purchases (session_id TEXT PRIMARY KEY, payment_intent_id TEXT, email_hash TEXT, receipt_norm TEXT, amount_total INTEGER, currency TEXT,
    status TEXT NOT NULL CHECK (status IN ('paid', 'reconcile', 'refunded')), note TEXT, paid_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, thanks_shown_at INTEGER);`;
  const h = harness({}, old);
  const {emailHash} = await import('../pro-server.js');
  h.db.db.prepare("INSERT INTO pro_purchases (session_id, email_hash, receipt_norm, status, paid_at, updated_at) VALUES ('cs_live_beforeproducts1', ?, 'OLD12345', 'paid', 1795800000, 1795800000)")
    .run(await emailHash('early@example.com'));
  const res = await restore(h, {email: 'early@example.com', receipt: 'old12345'});
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.deepEqual(data.licenses.map(row => row.product), ['rapier-web-pro']);
  assert.ok(h.db.db.prepare("SELECT name FROM pragma_table_info('pro_purchases') WHERE name = 'product'").get());
  const fresh = await restore(h, {email: 'early@example.com', receipt: 'old12345'}, '203.0.113.9');
  assert.equal(fresh.status, 200, 'the column is added once and a second look finds it');
}

{
  const h = harness();
  const res = await worker.fetch(new Request(ORIGIN + '/pro'), h.env), html = await res.text();
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /^text\/html/);
  const csp = res.headers.get('content-security-policy');
  assert.match(csp, /default-src 'none'/);
  assert.match(csp, /connect-src 'self'/);
  assert.equal(/stripe/i.test(csp), false, 'the page loads nothing from Stripe: buying is a plain link');
  assert.equal(res.headers.get('x-robots-tag'), null, 'a sales page may be found');
  for (const id of PRO_PRODUCT_IDS) {
    assert.ok(html.includes(`<section class="card" id="${id}"`), id + ' has its anchor');
    assert.ok(html.includes(`<a href="#${id}">`), id + ' is in the list at the top, so each product shows the others');
    if (isDeviceProduct(id)) {
      assert.equal(html.includes(BUY[id]), false, id + ' has no Buy without the app\'s computer');
      assert.ok(visibleText(html).includes('To buy, press Buy in ' + APP[id] + ' on the computer it is for.'), id + ' says to press Buy in the app');
      assert.ok(visibleText(html).includes(TERMS(id)), id + ' carries the owner\'s words');
    } else assert.ok(html.includes(`<a class="buy" href="${BUY[id]}"`), id + ' buys through its own Payment Link');
    assert.ok(html.includes(PRO_PRODUCTS[id].name));
  }
  assert.equal(html.includes('plink_'), false, 'no Payment Link id leaves the secret');
  assert.ok(html.includes('id="restore"') && html.includes('id="restore-form"'));
  assert.ok(html.includes('href="https://buymeacoffee.com/rapier"'));
  assert.equal((html.match(/buy for \$5</g) || []).length, 1, 'Rapier Pro is $5, and only it sells without an app\'s computer');
  assert.equal((html.match(/· \$5</g) || []).length, 2, 'Rapier Pro and Watercolor Pro are $5');
  assert.equal((html.match(/· \$1</g) || []).length, 3, 'the other three are $1');
  assert.equal(/\$\d+\.\d\d/.test(html), false, 'whole dollars, never 4.99 or 0.99');
  publicWords(visibleText(html), '/pro');
  assert.equal((await worker.fetch(new Request(ORIGIN + '/pro/'), h.env)).status, 200);
  const head = await worker.fetch(new Request(ORIGIN + '/pro', {method: 'HEAD'}), h.env);
  assert.equal(head.status, 200);
  assert.equal(await head.text(), '');
  assert.equal((await worker.fetch(new Request(ORIGIN + '/pro', {method: 'POST', body: '{}'}), h.env)).status, 405);

  const soon = await (await worker.fetch(new Request(ORIGIN + '/pro'), harness({PRO_PAYMENT_LINKS: undefined}).env)).text();
  assert.equal(/opens soon/i.test(soon), false, 'no opening-soon words (his 13 Dec 00:04)');
  assert.equal(soon.includes('class="buy"'), false);
  const partial = await (await worker.fetch(new Request(ORIGIN + '/pro'), harness({PRO_PAYMENT_LINKS: JSON.stringify({
    'opus-converter-windows': {link: LINK['opus-converter-windows'], url: BUY['opus-converter-windows']}, 'video-shrinker-windows': LINK['video-shrinker-windows']})}).env)).text();
  assert.equal((partial.match(/class="buy"/g) || []).length, 0, 'a Windows product with a link still needs the app\'s computer');
  assert.equal(/opens soon/i.test(partial), false);
  assert.ok(partial.includes('To buy, press Buy in Opus Converter'));
  const priced = await (await worker.fetch(new Request(ORIGIN + '/pro'), harness({PRO_PAYMENT_LINKS: JSON.stringify({
    'jpegxl-converter-windows': {link: LINK['jpegxl-converter-windows'], url: BUY['jpegxl-converter-windows'], price: '$2.99'}})}).env)).text();
  assert.match(priced, /· \$2\.99/);

  const script = /<script nonce="[^"]+">([\s\S]*?)<\/script>/.exec(html)[1];
  const order = async hash => {
    const cards = Object.fromEntries(PRO_PRODUCT_IDS.map(id => [id, {id, parentNode: null}]));
    const list = {first: null, prepend(card) { this.first = card.id; }};
    for (const card of Object.values(cards)) card.parentNode = list;
    const listeners = {};
    const form = {hidden: true, elements: {email: {value: ''}, receipt: {value: ''}}, addEventListener() {}};
    const els = {products: list, 'restore-form': form, 'restore-status': {textContent: ''}, restored: {childNodes: [], replaceChildren() {}}};
    const scrolled = [];
    const win = {location: {hash}, scrollTo: (...args) => scrolled.push(args), addEventListener: (type, fn) => { listeners[type] = fn; }};
    vm.runInNewContext(script, {window: win, location: win.location, decodeURIComponent, Object,
      document: {getElementById: id => els[id] || cards[id] || null, createElement: () => ({})}});
    const first = {opened: list.first, scrolled: scrolled.length, form: form.hidden};
    win.location.hash = '#video-shrinker-windows';
    listeners.hashchange();
    return {...first, afterChange: list.first};
  };
  for (const id of PRO_PRODUCT_IDS) assert.equal((await order('#' + id)).opened, id, '/pro#' + id + ' opens with it first');
  assert.deepEqual(await order(''), {opened: null, scrolled: 0, form: false, afterChange: 'video-shrinker-windows'}, 'no fragment keeps the page\'s own order, and the form wakes up');
  assert.equal((await order('#restore')).opened, null, '/pro#restore scrolls to restore and moves nothing');
  assert.equal((await order('#toString')).opened, null, 'a fragment that is no product moves nothing');
  assert.equal((await order('#%E0%A4%A')).opened, null, 'a broken fragment is ignored');
}

{
  const activations = h => h.db.db.prepare('SELECT session_id, device FROM pro_activations ORDER BY created_at, rowid').all().map(row => ({...row}));
  for (const id of WINDOWS_IDS) {
    const h = harness();
    for (const [n, ref] of [[1, undefined], [2, null], [3, ''], [4, 'short'], [5, DEV[0] + 'x'], [6, 'has spaces in it 012345'], [7, 'slash/and+plus=AAAAAAAAA'.slice(0, 22)]]) {
      const sid = 'cs_live_nodevice' + n + id.length + '000', pi = 'pi_live_nodevice' + n;
      const answer = await hook(h, session(sid, pi, 'n@example.com', LINK[id], {amount_total: AMOUNT[id], client_reference_id: ref}));
      assert.deepEqual(await answer.json(), {received: true, status: 'paid'}, id + ': a missing or invalid computer (' + ref + ') is still a paid purchase');
      const page = await (await thanks(h, sid)).text();
      assert.equal(licenseIn(page), null, id + ': and its thanks page issues no code');
      assert.ok(visibleText(page).includes('To unlock ' + APP[id] + ', open it on your computer, press Restore Purchase'), id + ': it sends the buyer to Restore Purchase');
    }
    assert.deepEqual(activations(h), [], 'no computer is recorded for any of them');
    const sid = 'cs_live_withdevice' + id.length + '00000';
    await hook(h, session(sid, 'pi_live_withdevice1', 'n@example.com', LINK[id], {amount_total: AMOUNT[id], client_reference_id: DEV[1]}));
    await hook(h, session(sid, 'pi_live_withdevice1', 'n@example.com', LINK[id], {amount_total: AMOUNT[id], client_reference_id: DEV[2]}));
    assert.deepEqual(activations(h), [{session_id: sid, device: DEV[1]}], id + ': the first activation is the Buy\'s computer, and a replay changes nothing');
    assert.equal((await verifyProLicense(licenseIn(await (await thanks(h, sid)).text()), keys.publicKey, id, DEV[1]))?.payload.d, DEV[1]);
  }
  {
    const h = harness();
    await hook(h, session('cs_live_webnodevice001', 'pi_live_webnodevice1', 'w@example.com', LINK['rapier-web-pro'], {client_reference_id: undefined}));
    assert.equal(h.db.rows()[0].status, 'paid');
    assert.equal((await verifyProLicense(licenseIn(await (await thanks(h, 'cs_live_webnodevice001')).text()), keys.publicKey, 'rapier-web-pro'))?.payload.v, 1);
  }

  for (const id of WINDOWS_IDS) {
    const h = harness();
    const sid = 'cs_live_redeem' + id.replace(/-/g, '').slice(0, 10) + '01', pi = 'pi_live_redeem' + id.length;
    h.receipts.set(pi, '2718-2818');
    await hook(h, session(sid, pi, 'Buyer@Example.com', LINK[id], {amount_total: AMOUNT[id]}));
    const first = licenseIn(await (await thanks(h, sid)).text());
    const ask = (device, ip, extra = {}) => redeem(h, {product: id, device, email: ' buyer@example.com ', receipt: '#2718 2818', ...extra}, ip);

    const same = await ask(DEV[0], '203.0.113.11'), sameHtml = await same.text();
    assert.equal(same.status, 200, id + ': the same computer redeems again');
    assert.equal(licenseIn(sameHtml), first, id + ': and gets the same license, free');
    assert.match(sameHtml, new RegExp('<a id="unlock" href="' + SCHEME[id] + ':' + first.replace(/\./g, '\\.') + '">'), 'with Unlock in the app');
    const second = await ask(DEV[1], '203.0.113.12'), secondLicense = licenseIn(await second.text());
    assert.equal(second.status, 200, id + ': a second computer is added');
    assert.equal((await verifyProLicense(secondLicense, keys.publicKey, id, DEV[1]))?.payload.d, DEV[1], id + ': its license carries that computer');
    assert.equal(await verifyProLicense(secondLicense, keys.publicKey, id, DEV[0]), null);
    assert.equal(licenseIn(await (await ask(DEV[1], '203.0.113.13')).text()), secondLicense, id + ': the second computer again is free');
    const third = await ask(DEV[2], '203.0.113.14'), thirdHtml = await third.text();
    assert.equal(third.status, 403, id + ': a third computer is refused');
    assert.equal(licenseIn(thirdHtml), null);
    assert.ok(visibleText(thirdHtml).includes(TERMS(id)), id + ': the refusal carries the owner\'s words');
    assert.ok(visibleText(thirdHtml).includes(APP[id] + ' is already unlocked on two computers with this purchase.'));
    publicWords(visibleText(thirdHtml), id + ' refusal');
    assert.deepEqual(activations(h).map(row => row.device), [DEV[0], DEV[1]], id + ': two computers, ever');
    assert.equal((await ask(DEV[0], '203.0.113.15')).status, 200, id + ': the first still redeems after the refusal');

    h.env.__NOW_SEC += 7200;
    assert.equal((await ask(DEV[2], '203.0.113.21', {receipt: '9999-9999'})).status, 404);
    assert.equal((await ask(DEV[2], '203.0.113.22', {email: 'other@example.com'})).status, 404);
    const otherApp = WINDOWS_IDS.find(x => x !== id);
    assert.equal((await redeem(h, {product: otherApp, device: DEV[2], email: 'buyer@example.com', receipt: '2718-2818'}, '203.0.113.23')).status, 404, id + ': its receipt never redeems ' + otherApp);
    await hook(h, {id: 'ch_r', object: 'charge', refunded: true, payment_intent: pi}, 'charge.refunded');
    assert.equal((await ask(DEV[0], '203.0.113.24')).status, 404, id + ': a refunded purchase redeems nothing');
    assert.equal(activations(h).length, 2);
  }
  {
    const h = harness();
    await hook(h, session('cs_live_redeemlimit0001', 'pi_live_redeemlimit1', 'l@example.com', LINK['opus-converter-windows'], {amount_total: 100}));
    const tries = [];
    for (let i = 0; i < 6; i++) tries.push((await redeem(h, {product: 'opus-converter-windows', device: DEV[0], email: 'l@example.com', receipt: '0000-0000'}, '203.0.113.' + (30 + i))).status);
    assert.deepEqual(tries, [404, 404, 404, 404, 404, 429]);
  }
  {
    const h = harness();
    h.receipts.set('pi_live_race0000001', '1234-5678');
    await hook(h, session('cs_live_race000000001', 'pi_live_race0000001', 'r@example.com', LINK['video-shrinker-windows'], {amount_total: 100}));
    const extra = 'race-extra-computer-DD';
    const answers = await Promise.all([DEV[1], extra].map((device, i) => redeem(h, {product: 'video-shrinker-windows', device, email: 'r@example.com', receipt: '1234-5678'}, '203.0.113.4' + i)));
    assert.deepEqual(answers.map(r => r.status).sort(), [200, 403]);
    assert.equal(activations(h).length, 2);
  }
  {
    const h = harness();
    assert.equal((await redeem(h, {product: 'rapier-web-pro', device: DEV[0], email: 'a@example.com', receipt: '1234-5678'})).status, 400, 'Rapier Pro has no computers to redeem');
    assert.equal((await redeem(h, {product: 'opus-converter-windows', device: 'short', email: 'a@example.com', receipt: '1234-5678'})).status, 400);
    assert.equal((await redeem(h, {product: 'opus-converter-windows', device: DEV[0], email: 'nope', receipt: '1234-5678'})).status, 400);
    const foreign = await worker.fetch(new Request(ORIGIN + '/pro/redeem', {method: 'POST', headers: {origin: 'https://evil.example', 'content-type': 'application/x-www-form-urlencoded'},
      body: new URLSearchParams({product: 'opus-converter-windows', device: DEV[0], email: 'a@example.com', receipt: '1234-5678'}).toString()}), h.env);
    assert.equal(foreign.status, 403, 'a form posted from another site is refused');
    assert.equal((await worker.fetch(new Request(ORIGIN + '/pro/redeem', {method: 'PUT'}), h.env)).status, 405);
  }

  for (const id of WINDOWS_IDS) {
    const h = harness();
    const res = await worker.fetch(new Request(`${ORIGIN}/pro?product=${id}&device=${DEV[0]}`), h.env), html = await res.text(), text = visibleText(html);
    assert.equal(res.status, 200);
    assert.ok(text.includes(TERMS(id)), id + ': the words are on /pro');
    assert.equal(TERMS(id), deviceTermsWords(id), 'the server holds the same words');
    const card = html.slice(html.indexOf(`<section class="card" id="${id}"`));
    assert.ok(html.indexOf(`<section class="card" id="${id}"`) < html.indexOf('<section class="card" id="rapier-web-pro"'), id + ' comes first');
    const buyAt = card.indexOf('<a class="buy"'), termsAt = card.indexOf('<p class="terms">');
    assert.ok(termsAt > 0 && termsAt < buyAt, id + ': the words are above Buy');
    assert.equal(/<a class="buy" href="([^"]+)"/.exec(card)[1], BUY[id] + '?client_reference_id=' + DEV[0], id + ': Buy carries the computer to Stripe');
    for (const other of WINDOWS_IDS.filter(x => x !== id)) assert.equal(html.includes(BUY[other]), false, 'only the named app\'s Buy carries this computer');
    assert.equal(res.headers.get('cache-control'), 'no-store', 'a page with a computer in its address is never cached');
    publicWords(text, id + ' /pro with a computer');
    const bad = await (await worker.fetch(new Request(`${ORIGIN}/pro?product=${id}&device=not-a-device`), h.env)).text();
    assert.equal(bad.includes(BUY[id]), false, id + ': an invalid computer gets no Buy');

    const form = await worker.fetch(new Request(`${ORIGIN}/pro/redeem?product=${id}&device=${DEV[1]}`), h.env), formHtml = await form.text();
    assert.equal(form.status, 200);
    assert.ok(visibleText(formHtml).includes(TERMS(id)), id + ': the words are on /pro/redeem');
    assert.match(formHtml, /<form id="redeem-form" method="post" action="\/pro\/redeem">/);
    assert.match(formHtml, /<h1>Restore Purchase<\/h1>/, id + ': the second-computer page is Restore Purchase');
    assert.match(formHtml, /<button type="submit">restore purchase<\/button>/);
    assert.ok(formHtml.includes(`name="product" value="${id}"`) && formHtml.includes(`name="device" value="${DEV[1]}"`));
    assert.ok(formHtml.includes('name="email"') && formHtml.includes('name="receipt"'));
    assert.match(form.headers.get('content-security-policy'), /form-action 'self'/);
    assert.equal(form.headers.get('cache-control'), 'no-store');
    publicWords(visibleText(formHtml), id + ' /pro/redeem');
    const noDevice = await worker.fetch(new Request(`${ORIGIN}/pro/redeem?product=${id}`), h.env), noDeviceHtml = await noDevice.text();
    assert.equal(noDevice.status, 400);
    assert.equal(noDeviceHtml.includes('<form'), false, id + ': without the app\'s computer there is nothing to redeem');
    assert.ok(visibleText(noDeviceHtml).includes('Press Restore Purchase in ' + APP[id]));
  }
  assert.equal((await worker.fetch(new Request(`${ORIGIN}/pro/redeem?product=rapier-web-pro&device=${DEV[0]}`), harness().env)).status, 400);
}

console.log('pro-products.test.mjs: five products, their licenses, links, thanks pages, restore of several licenses, the /pro page, and the Windows products\' two computers pass.');
