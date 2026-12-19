// SPDX-License-Identifier: AGPL-3.0-only
import {existsSync, readFileSync, writeFileSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {builtPackage} from './jxl-gate/built-package.mjs';

export const MODULES = [
  ['capture', 'capture.mjs', 'about 50'], ['capture-complete', 'capture-complete.mjs', 'about 250'],
  ['upload', 'upload.mjs', '250 to 300'], ['rapier', 'rapier.mjs', 'about 400'], ['max', 'max.mjs', ''], ['animation', 'animation.mjs', ''],
  ['format', 'format.mjs', ''], ['jpeg', 'jpeg.mjs', ''], ['verify', 'verify.mjs', ''], ['decode', 'decode.mjs', ''],
  ['metadata', 'metadata.mjs', ''], ['hdr', 'hdr.mjs', ''], ['polyfill', 'polyfill.mjs', ''],
  ['serve', 'serve.mjs', ''], ['cli', 'cli.mjs', '']];

export function sizeRows(files, last = {}) {
  const kib = bytes => (bytes / 1024).toFixed(1);
  return MODULES.filter(([, file]) => files[file]).map(([name, file, aim]) => {
    const now = files[file].brotli, before = last[name];
    const change = before === undefined ? 'new' : now === before ? '0' : (now > before ? '+' : '') + (now - before).toLocaleString('en-US') + ' B';
    return {name, bytes: now, line: `${name.padEnd(17)} ${kib(now).padStart(6)} KiB  ${change.padStart(10)}${aim ? '  aim ' + aim + ' KiB' : ''}`};
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const arg = name => { const i = process.argv.indexOf(name); return i < 0 ? undefined : process.argv[i + 1]; };
  const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
  try {
    const supplied = arg('--package');
    const {dir, key} = supplied ? {dir: resolve(supplied), key: 'supplied package'} : builtPackage(repo, arg('--build-cache'));
    const {files} = JSON.parse(readFileSync(join(dir, 'sizes.json'), 'utf8')), lastFile = arg('--last');
    const last = lastFile && existsSync(lastFile) ? Object.fromEntries(readFileSync(lastFile, 'utf8').trim().split('\n').slice(1).map(row => row.split('\t')).map(([name, bytes]) => [name, Number(bytes)])) : {};
    const rows = sizeRows(files, last);
    console.log(`rapier-jxl Brotli 11 sizes (${supplied ? key : 'build ' + key.slice(0, 10)}), change since the last run:`);
    for (const row of rows) console.log(row.line);
    if (lastFile) writeFileSync(lastFile, 'module\tbrotli\n' + rows.map(row => row.name + '\t' + row.bytes).join('\n') + '\n');
  } catch (error) { console.log('rapier-jxl sizes: not measured (' + error.message + ')'); }
}
