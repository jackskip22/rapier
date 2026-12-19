import {DOCX_FONTS} from '../shell/fonts/docx-fonts.mjs';
import {mkdir, writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import vm from 'node:vm';
import {unpackFonts} from '../draw/font-format.mjs';
import {fontSubsetResourceFiles} from './font-subset-resources.mjs';
import {readPluginFile} from './stage-plugin-pack.mjs';
const root = resolve(process.argv[2]);
const repo = fileURLToPath(new URL('..', import.meta.url));
const resource = fontSubsetResourceFiles(repo)[0];
const {bytes: script} = await readPluginFile(resource, resource.path);
const context = {console, TextEncoder, TextDecoder, Uint8Array, ArrayBuffer, WebAssembly,
    atob, btoa, Blob, Response, CompressionStream, DecompressionStream, setTimeout, clearTimeout};
vm.runInNewContext(new TextDecoder().decode(script), context);
const reading = Array.from({length: 224}, (_, n) => String.fromCodePoint(n + 32)).join('') + '…—–‘’“”€';
const controls = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 +:.-/()';
await mkdir(resolve(root, 'font'), {recursive: true});
for (const font of DOCX_FONTS.filter(font => font.weight === 400)) {
    const bytes = font.read();
    if (createHash('sha256').update(bytes).digest('hex') !== font.sha256) throw new Error('Native font bytes changed');
    const woff = await context.RapierFontSubset.subset(bytes, font.family === 'Geist' ? reading : controls);
    const [native] = await unpackFonts(woff);
    await writeFile(resolve(root, 'font', font.family === 'Geist' ? 'geist.ttf' : 'geist_mono.ttf'), native);
}
