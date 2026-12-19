import {dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {main} from '../skills/rapier-html/page.mjs';
export {wrap, unwrap} from '../skills/rapier-html/page.mjs';
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2), resolve(dirname(fileURLToPath(import.meta.url)), '..')).catch(error => { console.error(String(error?.message || error)); process.exit(1); });
