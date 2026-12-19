// SPDX-License-Identifier: AGPL-3.0-only
import {readFile, writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';

const [gifPath, jxlPath] = process.argv.slice(2);
if (!gifPath || !jxlPath) { console.error('usage: node tools/jxl-example.mjs <source.gif> <made.jxl>'); process.exit(2); }
const gif = await readFile(gifPath), jxl = await readFile(jxlPath);
if (gif.subarray(0, 6).toString('latin1') !== 'GIF89a' && gif.subarray(0, 6).toString('latin1') !== 'GIF87a') throw new Error('not a GIF: ' + gifPath);
if (!(jxl[0] === 0xff && jxl[1] === 0x0a) && jxl.subarray(0, 12).toString('hex') !== '0000000c4a584c200d0a870a') throw new Error('not a JPEG XL: ' + jxlPath);
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const out = `// SPDX-License-Identifier: AGPL-3.0-only
// GIF sha256 ${sha(gif)}; JPEG XL sha256 ${sha(jxl)}.
export const GIF_BYTES = ${gif.length};
export const JXL = '${jxl.toString('base64')}';
`;
await writeFile(fileURLToPath(new URL('../jxl/example.mjs', import.meta.url)), out);
console.log('jxl/example.mjs: GIF ' + gif.length + ' B, JPEG XL ' + jxl.length + ' B');
