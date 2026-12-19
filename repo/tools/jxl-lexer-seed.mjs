// SPDX-License-Identifier: AGPL-3.0-only
import {readFileSync, writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {wasmBytes} from '../images/jxl/wasm-text.mjs';
const root = fileURLToPath(new URL('..', import.meta.url));
const src = process.argv.slice(2).find(a => !a.startsWith('--')) ?? root + 'tools/models/lexer/s4x.bin';
const out = root + 'images/jxl/visual-lexer-seed.mjs', packet = new Uint8Array(readFileSync(src));
const KEY = 77;
let text = '';
for (const b of packet) text += String.fromCharCode((b === 65 ? 119 : b === 119 ? 65 : b) ^ KEY);
if (packet[0] !== 0 || !wasmBytes(text).every((b, i) => b === packet[i])) throw new Error('jxl-lexer-seed: the packed text does not read back');
const sha = createHash('sha256').update(packet).digest('hex'), bpp = new DataView(packet.buffer).getUint16(24, true);
const file = `// SPDX-License-Identifier: MIT
// The root's built-in visual lexer (ruling 526): VL6's seed s4x, ${packet.length} B raw, SHA-256 ${sha.slice(0, 16)}, its own read line
// ${bpp / 100} bits a pixel (ruling 528). Effort 6 runs it when a call passes no lexer. Written by repo/tools/jxl-lexer-seed.mjs.
export const VISUAL_LEXER_SEED = ${JSON.stringify(text)};
`;
if (process.argv.includes('--check')) {
  const same = readFileSync(out, 'utf8') === file;
  console.log(same ? 'jxl-lexer-seed: current' : 'jxl-lexer-seed: stale'); process.exit(same ? 0 : 1);
}
writeFileSync(out, file); console.log(JSON.stringify({bytes: packet.length, sha256: sha, bpp: bpp / 100}));
