// SPDX-License-Identifier: AGPL-3.0-only
import {fromBase64Url} from '../pro-server.js';

export function proPage(markup, configuration) {
  const keys = ['pro', 'publicKey'];
  if (!configuration || keys.some(key => !(key in configuration)) || Object.keys(configuration).some(key => !keys.includes(key)))
    throw new Error('Pro checkout requires pro and publicKey fields.');
  const present = keys.filter(key => configuration[key] !== null);
  if (present.length && present.length !== keys.length)
    throw new Error('Connect the Stripe Payment Link and the Ed25519 public key together.');

  let block = '';
  if (present.length) {
    if (typeof configuration.pro !== 'string' || typeof configuration.publicKey !== 'string')
      throw new Error('Pro checkout values must be strings.');
    const url = new URL(configuration.pro);
    if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hostname !== 'buy.stripe.com')
      throw new Error('Use a public https://buy.stripe.com Payment Link.');
    const pubBytes = fromBase64Url(configuration.publicKey);
    if (!pubBytes || pubBytes.length !== 32)
      throw new Error('Pro publicKey must be a canonical 32-byte base64url Ed25519 public key.');
    const payload = JSON.stringify({pro: url.href, publicKey: configuration.publicKey}).replace(/</g, '\\u003c');
    block = `<script type="application/json" id="rapier-pro-config">${payload}</script>`;
  }

  const slot = '<!-- PRO_CHECKOUT -->';
  if (markup.split(slot).length !== 2)
    throw new Error('The Pro sheet must carry ' + slot + ' exactly once.');
  return markup.replace(slot, () => block);
}
