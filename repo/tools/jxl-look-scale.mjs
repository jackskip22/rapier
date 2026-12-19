// SPDX-License-Identifier: AGPL-3.0-only
import {readFileSync, writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';

const GROUPS = ['rebuild', 'floor', 'vuln', 'large', 'hard', 'region', 'wide', 'mosaic', 'slope'], LATER = ['wide'];
const args = process.argv.slice(2), flag = name => args.includes(name) ? args[args.indexOf(name) + 1] : undefined;
const provisional = args.includes('--provisional'), scaleFile = flag('--scale'), residualFile = flag('--residuals');
const fail = why => { console.error('jxl-look-scale: ' + why); process.exit(1); };
if (!scaleFile || !residualFile && !provisional) fail('usage: --scale look-scale.json --residuals residuals.json [--provisional]');
const read = file => { const bytes = readFileSync(file); return {json: JSON.parse(bytes), sha256: createHash('sha256').update(bytes).digest('hex')}; };

const scale = read(scaleFile), knots = (scale.json.knots ?? []).map(k => Array.isArray(k) ? k : [k.jod, k.look]);
if (knots.length < 2) fail('fewer than two knots');
knots.forEach(([jod, look], i) => {
  if (!Number.isFinite(jod) || !Number.isFinite(look)) fail('knot ' + i + ' is not finite');
  if (i && !(jod > knots[i - 1][0] && look > knots[i - 1][1])) fail('knot ' + i + ' does not rise');
});
if (knots.at(-1)[0] !== 10 || knots.at(-1)[1] !== 100) fail('the last knot is not [10, 100]');

const residual = residualFile ? read(residualFile) : null, given = residual?.json.residuals ?? {};
for (const name of Object.keys(given)) if (!GROUPS.includes(name)) fail('unknown residual group ' + name);
const residuals = {}, empty = [];
for (const name of GROUPS) {
  const got = Array.isArray(given[name]) ? given[name] : given[name] && [given[name].add, given[name].mul];
  if (got && !(got.length === 2 && got.every(Number.isFinite) && got[1] >= 0)) fail('residual ' + name + ' is not [add, mul] with mul >= 0');
  if (got) residuals[name] = got;
  else if (provisional) { residuals[name] = [0, 1]; empty.push(name); }
  else if (LATER.includes(name)) residuals[name] = null;
  else fail('residual ' + name + ' is missing');
}

const status = provisional ? 'provisional' : 'fitted', source = {scale: scale.sha256, residuals: residual?.sha256 ?? null, empty};
writeFileSync(fileURLToPath(new URL('../images/jxl/look-scale-data.mjs', import.meta.url)), `// SPDX-License-Identifier: MIT
export const LOOK_SCALE = {
  status: '${status}',
  source: ${JSON.stringify(source)},
  knots: ${JSON.stringify(knots)},
  residuals: ${JSON.stringify(residuals)},
};
`);
console.log(status + ': ' + knots.length + ' knots' + (empty.length ? ', placeholders for ' + empty.join(', ') : ''));
