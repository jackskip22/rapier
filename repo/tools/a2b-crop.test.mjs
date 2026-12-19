// SPDX-License-Identifier: MIT
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {inflateSync} from 'node:zlib';
import {encode} from '../images/jxl/v7/rapier.mjs';
import {scoreStill} from './cvvdp-still.mjs';

const djxl = process.env.JXL_DJXL, ssimulacra2 = process.env.JXL_SSIMULACRA2;
const skip = !(djxl && ssimulacra2) && 'set JXL_DJXL and JXL_SSIMULACRA2 to the pinned libjxl tools';
const png = readFileSync(new URL('./fixtures/forest-hill-link-crop.png', import.meta.url));
const profileOf = file => {
  for (let at = 8; at < file.length;) {
    const length = file.readUInt32BE(at), type = file.toString('latin1', at + 4, at + 8);
    if (type === 'iCCP') {
      const body = file.subarray(at + 8, at + 8 + length), zero = body.indexOf(0);
      return inflateSync(body.subarray(zero + 2));
    }
    at += 12 + length;
  }
  return null;
};
const coded = async fidelity => (await encode(new Blob([png], {type: 'image/png'}), {fidelity, effort: 7}));

test('the crop codes lossy at q90 in Display P3, at its look', {skip}, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'a2b-crop-'));
  try {
    const exact = await coded('exact'), lossy = await coded({quality: 90});
    assert.equal(lossy.kept, 'lossy');
    assert.ok(lossy.bytes.length * 4 < exact.bytes.length, `q90 ${lossy.bytes.length} B against the exact file's ${exact.bytes.length} B`);
    const at = name => join(dir, name);
    writeFileSync(at('source.png'), png); writeFileSync(at('exact.jxl'), exact.bytes); writeFileSync(at('lossy.jxl'), lossy.bytes);
    execFileSync(djxl, [at('lossy.jxl'), at('lossy.png'), '--quiet']);
    assert.notDeepEqual(profileOf(readFileSync(at('lossy.png'))), profileOf(png));
    const s2 = Number(execFileSync(ssimulacra2, [at('source.png'), at('lossy.png')], {encoding: 'utf8'}).trim().split(/\s+/).pop());
    execFileSync(djxl, [at('exact.jxl'), at('reference.png'), '--color_space=RGB_D65_DCI_Rel_SRG', '--quiet']);
    const cv = scoreStill(readFileSync(at('reference.png')), readFileSync(at('lossy.png'))).jod;
    assert.ok(s2 >= 82, `SSIMULACRA 2 ${s2}`);
    assert.ok(cv >= 9.6, `ColorVideoVDP ${cv}`);
  } finally { rmSync(dir, {recursive: true, force: true}); }
});

test('exact and quality 100 keep the source profile bytes', {skip}, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'a2b-crop-'));
  try {
    for (const fidelity of ['exact', {quality: 100}]) {
      const result = await coded(fidelity), file = join(dir, 'f.jxl'), out = join(dir, 'f.png');
      assert.equal(result.kept, 'pixels');
      writeFileSync(file, result.bytes);
      execFileSync(djxl, [file, out, '--quiet']);
      assert.deepEqual(profileOf(readFileSync(out)), profileOf(png), JSON.stringify(fidelity));
    }
  } finally { rmSync(dir, {recursive: true, force: true}); }
});
