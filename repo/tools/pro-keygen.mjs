// SPDX-License-Identifier: AGPL-3.0-only
import {webcrypto} from 'node:crypto';
import {writeFileSync} from 'node:fs';
import {resolve, relative, isAbsolute} from 'node:path';
import {fileURLToPath} from 'node:url';
import {toBase64Url} from '../pro-server.js';

const target = process.argv[2];
const repo = resolve(fileURLToPath(new URL('..', import.meta.url)), '..');
if (!target) { console.error('Name the file for the private key, outside the repository.'); process.exit(2); }
const out = resolve(target), inside = relative(repo, out);
if (!inside.startsWith('..') && !isAbsolute(inside)) { console.error('The private key must live outside the repository.'); process.exit(2); }
const pair = await webcrypto.subtle.generateKey({name: 'Ed25519'}, true, ['sign', 'verify']);
const secret = toBase64Url(new Uint8Array(await webcrypto.subtle.exportKey('pkcs8', pair.privateKey)));
try { writeFileSync(out, secret, {flag: 'wx', mode: 0o600}); }
catch (error) { console.error(error.code === 'EEXIST' ? 'That file exists: a key is never overwritten.' : 'Could not write the key file.'); process.exit(1); }
console.log(toBase64Url(new Uint8Array(await webcrypto.subtle.exportKey('raw', pair.publicKey))));
