// SPDX-License-Identifier: AGPL-3.0-only
import {readFile, writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';

const [jxlPath] = process.argv.slice(2);
if (!jxlPath) { console.error('usage: node tools/jxl-clip.mjs <made.jxl>'); process.exit(2); }
const jxl = await readFile(jxlPath);
if (!(jxl[0] === 0xff && jxl[1] === 0x0a) && jxl.subarray(0, 12).toString('hex') !== '0000000c4a584c200d0a870a') throw new Error('not a JPEG XL: ' + jxlPath);
const out = `// SPDX-License-Identifier: AGPL-3.0-only
// (jxl/view.js, its words CLIP in jxl/convert.mjs). JPEG XL sha256 ${createHash('sha256').update(jxl).digest('hex')}.
export const JXL = '${jxl.toString('base64')}';
`;
await writeFile(fileURLToPath(new URL('../jxl/clip.mjs', import.meta.url)), out);
console.log('jxl/clip.mjs: JPEG XL ' + jxl.length + ' B');
