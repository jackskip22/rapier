// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import {promisify} from 'node:util';
import {mkdtemp, mkdir, writeFile, readFile, rm, cp} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, dirname, relative, delimiter} from 'node:path';
import {fileURLToPath} from 'node:url';
import {TOOLS, readPin} from '../../handover/tools/libjxl-pin.mjs';
import {buildRows, buildTasks, judgeRows, exitFor, requireRows, Host, HostPool, QUALITIES, failureTable, taskGroups, executionGroups, runExecutionGroups,
  selectsContainerInfo, prepareSupplemental, executeSupplemental, supplementalFindings} from './jxl-laws.mjs';
import {createCalls} from './jxl-laws/calls.mjs';
import {toolIdentity, PUBLISHED_SHA256} from './jxl-laws/identity.mjs';
import {buildFixturePlan} from './jxl-laws/fixtures.mjs';
import {taskId, partitionTasks, planIdentity, parseJournal, mergeShardRuns, journalIdentity, shardSummary} from './jxl-laws/shards.mjs';

const TEST_NATIVE_VERSION = '99.0.0';
async function mirrorLawTool(mirror) {
  const root = fileURLToPath(new URL('../..', import.meta.url)), original = fileURLToPath(new URL('./jxl-laws.mjs', import.meta.url));
  for (const file of toolIdentity(original).files) {
    const own = relative(root, file.path); assert.ok(!own.startsWith('..'));
    const target = join(mirror, own); await mkdir(dirname(target), {recursive: true}); await cp(file.path, target);
  }
  return join(mirror, 'repo/tools/jxl-laws.mjs');
}
async function writeFixturePin(mirror, paths) {
  const hashes = {};
  for (const [name, path] of Object.entries(paths)) hashes[name] = createHash('sha256').update(await readFile(path)).digest('hex');
  const text = [`# Isolated control executables; never used by the production CLI.`,
    `version ${TEST_NATIVE_VERSION}`, `tag v${TEST_NATIVE_VERSION}`, `commit ${'0'.repeat(40)}`,
    'asset https://example.test/native-control', `asset-sha256 ${'0'.repeat(64)}`, 'branch test/native-control',
    ...TOOLS.map(name => `sha256 ${name} ${hashes[name] ?? '0'.repeat(64)}`)].join('\n') + '\n';
  await writeFile(join(mirror, 'handover/tools/libjxl-pin'), text);
}

const picture = {id: 'test/tuning-photo', category: 'photo', width: 31, height: 31, bitDepth: 8};
const exactProof = () => ({decoded: true, sound: true, exact: {status: 'pass'}, look: {status: 'pass', score: 100, target: 100}, protectedExact: {status: 'pass'}, problems: []});
const lossyProof = ({under = false, sound = !under, protectedExact = 'pass'} = {}) => ({
  decoded: true, sound, exact: {status: 'fail'},
  decoderParity: {status:'pass',tolerance:1,depth:8,comparedSamples:31*31*4,maxError:1,samplesOverTolerance:0},
  look: {status: under ? 'under' : 'pass', score: under ? 79 : 81, target: 80},
  protectedExact: {status: protectedExact, firstDifference: protectedExact === 'fail' ? {sample: 4, expected: 7, actual: 8} : null},
  problems: protectedExact === 'fail' ? [{code: 'protected-exact', message: 'A protected sample changed.'}] : []
});
function row(overrides = {}) {
  const r = {picture, package: 'candidate', runtime: 'node', mode: 'direct', call: 'encode', quality: null,
    effort: 1, status: 'ok', bytes: 100, sha256: 'a'.repeat(64), pictureSha256: '1'.repeat(64), oracle: exactProof(), ...overrides};
  r.id ??= [r.picture.id, r.call, r.quality ?? 'exact', 'e' + r.effort].join('|');
  return r;
}
const judge = rows => judgeRows(rows, {baselinePresent: false});
const ofLaw = (findings, law) => findings.filter(finding => finding.law === law);

test('a one-percent step breaks the effort ladder; equality and decreases do not', () => {
  const bad = judge([row({effort: 1, bytes: 100}), row({effort: 2, bytes: 101})]);
  assert.equal(ofLaw(bad.failures, 'ladder').length, 1);
  assert.equal(ofLaw(bad.failures, 'ladder')[0].delta, 1);
  assert.equal(ofLaw(judge([row({effort: 1, bytes: 100}), row({effort: 2, bytes: 100}), row({effort: 3, bytes: 99})]).failures, 'ladder').length, 0);
});

test('every effort size increase is listed; exactly 0.25 percent is allowed and the next byte fails', () => {
  for (const quality of [null,0.9]) {
    const base=row({effort:1,bytes:4000,quality,oracle:quality===null?exactProof():lossyProof()});
    const out=judge([base,{...base,effort:2,bytes:4001},{...base,effort:3,bytes:4010},{...base,effort:4,bytes:4011}]);
    assert.deepEqual(ofLaw(out.diagnostics,'ladder').map(f=>[f.effort,f.delta,f.allowance]),[[2,1,0.0025],[3,10,0.0025]]);
    assert.deepEqual(ofLaw(out.failures,'ladder').map(f=>[f.effort,f.delta,f.lowerEffort]),[[4,11,1]]);
  }
});

test('different or unrecorded input samples cannot become an encoder size or parity failure', () => {
  for(const pictureSha256 of [undefined,'2'.repeat(64)]) {
    const changed={pictureSha256,bytes:150,sha256:'b'.repeat(64)};
    for(const [rows,law]of [
      [[row(),row({...changed,effort:2})],'ladder'],
      [[row(),row({...changed,quality:0.9,oracle:lossyProof()})],'lossy-exact'],
      [[row(),row({...changed,runtime:'bun'})],'same-bytes'],
      [[row({package:'published'}),row(changed)],'published-size']
    ]) {
      const result=judgeRows(rows);
      assert.equal(ofLaw(result.failures,law).length,0,law);
      assert.ok(ofLaw(result.incomplete,law).some(f=>f.reason.includes('source samples')),law);
    }
  }
});

test('the effort allowance is measured against the smallest file from any lower effort', () => {
  const out = judge([row({effort: 1, bytes: 100}), row({effort: 2, bytes: 90}), row({effort: 9, bytes: 95})]);
  const failure = ofLaw(out.failures, 'ladder')[0];
  assert.equal(failure.lowerEffort, 2);
  assert.equal(failure.delta, 5);
});

test('the historical screenshot has a focused exact/q90 effort-3 row in both short tiers', () => {
  const screenshot={...picture,id:'open/mozillawiki-9f8fd62a/original',category:'screenshot',width:1280,height:800,historicalScreenshotWitness:true};
  for(const tier of ['quick','medium']) {
    const rows=buildRows({tier,fixtures:[screenshot]},{tier});
    assert.deepEqual(rows.map(r=>[r.call,r.quality,r.effort]),[['encode',null,3],['encode',0.9,3]]);
  }
  const night=buildRows({tier:'night',fixtures:[screenshot]},{tier:'night'});
  assert.ok(night.some(r=>r.call==='encode'&&r.effort===9&&r.quality===0.9));
});

test('lossy may equal exact but one extra byte breaks the same-effort bound', () => {
  const exact = row({effort: 6, bytes: 100});
  const lossy = row({effort: 6, quality: 0.8, bytes: 101, oracle: lossyProof()});
  assert.equal(ofLaw(judge([exact, lossy]).failures, 'lossy-exact')[0].delta, 1);
  assert.equal(ofLaw(judge([exact, {...lossy, bytes: 100}]).failures, 'lossy-exact').length, 0);
});

test('predicted efforts report every excess over exact and fail above the current two-percent allowance', () => {
  for(const effort of [1,2,3,4,5]) {
    const exact=row({effort,bytes:1000});
    const within=judge([exact,row({effort,quality:0.8,bytes:1020,oracle:lossyProof()})]);
    assert.equal(ofLaw(within.failures,'lossy-exact').length,0);
    assert.equal(ofLaw(within.diagnostics,'lossy-exact')[0].delta,20);
    assert.equal(ofLaw(within.diagnostics,'lossy-exact')[0].allowance,0.02);
    const outside=judge([exact,row({effort,quality:0.8,bytes:1021,oracle:lossyProof()})]);
    assert.equal(ofLaw(outside.failures,'lossy-exact')[0].delta,21);
  }
});

test('published size permits exactly 0.25 percent and fails above it', () => {
  const baseline = row({package: 'published', bytes: 400});
  assert.equal(ofLaw(judgeRows([baseline, row({bytes: 401})]).failures, 'published-size').length, 0);
  const bad = ofLaw(judgeRows([baseline, row({bytes: 402})]).failures, 'published-size');
  assert.equal(bad.length, 1);
  assert.equal(bad[0].delta, 2);
});

test('a larger sound result correcting an under-look published file is identified with both scores', () => {
  const baseline = row({package: 'published', quality: 0.8, effort: 5, bytes: 100, oracle: lossyProof({under: true})});
  const candidate = row({quality: 0.8, effort: 5, bytes: 120, oracle: lossyProof()});
  const out = judgeRows([baseline, candidate]);
  assert.equal(ofLaw(out.failures, 'published-size').length, 0);
  assert.equal(out.corrections.length, 1);
  assert.equal(out.corrections[0].publishedScore, 79);
  assert.equal(out.corrections[0].candidateScore, 81);
});

test('a letter-witness page fails the candidate on one changed letter sample, never the published file (ruling 260)', () => {
  const picture = {id: 'page/kodak/kodim01/photo-text/1024x768', category: 'screenshot', textWitness: true};
  const exact = row({picture, effort: 3}), lossy = textChanged => row({picture, effort: 3, quality: 0.75, oracle: {...lossyProof(), ...(textChanged === undefined ? {} : {textChanged})}});
  assert.equal(ofLaw(judge([exact, lossy(0)]).failures, 'text').length, 0);
  assert.deepEqual(ofLaw(judge([exact, lossy(184)]).failures, 'text').map(f => f.textChanged), [184]);
  assert.equal(ofLaw(judge([exact, lossy(undefined)]).incomplete, 'text').length, 1);
  assert.equal(ofLaw(judge([row({picture, effort: 3, package: 'published'}), row({picture, effort: 3, package: 'published', quality: 0.75, oracle: {...lossyProof(), textChanged: 184}})]).failures, 'text').length, 0);
});

test('an unlettered witness that keeps every pixel at a quality fails, unless its exact file may be the smaller (ruling 276)', () => {
  const picture = {id: 'open/synth-radial-vignette-2048/reduce/1200x1200', category: 'gradient', unletteredWitness: true};
  const exact = row({picture, effort: 3}), kept = row({picture, effort: 3, quality: 0.72, oracle: {...lossyProof(), exact: {status: 'pass'}}});
  const lossy = row({picture, effort: 3, quality: 0.72, oracle: {...lossyProof(), exact: {status: 'fail'}}});
  assert.equal(ofLaw(judge([exact, kept]).failures, 'unlettered').length, 1);
  assert.equal(ofLaw(judge([exact, lossy]).failures, 'unlettered').length, 0);
  const ramp = {...picture, exactSmaller: true};
  assert.equal(ofLaw(judge([row({picture: ramp, effort: 3}), row({picture: ramp, effort: 3, quality: 0.72, oracle: {...lossyProof(), exact: {status: 'pass'}}})]).failures, 'unlettered').length, 0);
});

test('a page with a photograph in it fails when the candidate keeps every pixel at a quality (pagesmall)', () => {
  const picture = {id: 'development/mdn+kodim23/pagesmall/320x240', category: 'screenshot', photoInPage: true};
  const kept = row({picture, effort: 3, quality: 0.9, oracle: {...lossyProof(), exact: {status: 'pass'}}}), lossy = row({picture, effort: 3, quality: 0.9, oracle: {...lossyProof(), exact: {status: 'fail'}}});
  assert.equal(ofLaw(judge([row({picture, effort: 3}), kept]).failures, 'photo-in-page').length, 1);
  assert.equal(ofLaw(judge([row({picture, effort: 3}), lossy]).failures, 'photo-in-page').length, 0);
});

test('a broken published file is not a sound size baseline or a proved correction', () => {
  const baseline = row({package: 'published', bytes: 100, oracle: {decoded: false, sound: false, problems: [{code: 'decode'}]}});
  const out = judgeRows([baseline, row({bytes: 150})]);
  assert.equal(ofLaw(out.failures, 'published-size').length, 0);
  assert.equal(out.corrections.length, 0);
  assert.equal(ofLaw(out.diagnostics, 'published-unsound').length, 1);
  assert.equal(ofLaw(out.failures, 'decoded-file').length, 1);
});

test('an under-look candidate cannot hide its size regression behind its own unsoundness', () => {
  const baseline = row({package: 'published', quality: 0.8, effort: 6, bytes: 100, oracle: lossyProof()});
  const candidate = row({quality: 0.8, effort: 6, bytes: 120, oracle: lossyProof({under: true})});
  const out = judgeRows([baseline, candidate]);
  assert.equal(ofLaw(out.failures, 'published-size').length, 1);
  assert.equal(ofLaw(out.failures, 'look').length, 1);
});

test('predicted efforts report every under-look row; measured efforts fail it', () => {
  const out = judge([row({quality: 0.8, effort: 5, oracle: lossyProof({under: true})}), row({quality: 0.8, effort: 6, oracle: lossyProof({under: true})})]);
  assert.deepEqual(ofLaw(out.diagnostics, 'look').map(r => r.effort), [5]);
  assert.deepEqual(ofLaw(out.failures, 'look').map(r => r.effort), [6]);
});

test('same-length files with different content fail runtime and execution-mode identity', () => {
  for (const variant of [{mode: 'resumable'}, {mode: 'warm'}, {mode: 'helpers2'}, {runtime: 'deno'}, {runtime: 'bun'}]) {
    const out = judge([row(), row({...variant, sha256: 'b'.repeat(64)})]);
    const differences = ofLaw(out.failures, 'same-bytes');
    assert.equal(differences.length, 1, JSON.stringify(variant));
    assert.equal(differences[0].delta, 0);
  }
});

test('a passing photo score cannot excuse a changed protected capture sample', () => {
  const out = judge([row({call: 'capture', quality: 0.8, effort: 5,
    oracle: lossyProof({sound: false, protectedExact: 'fail'})})]);
  assert.equal(ofLaw(out.failures, 'exact-regions').length, 1);
});

test('every written lossy row requires package/reference decoder parity, even an exact fallback', () => {
  for(const proof of [lossyProof(),exactProof()]) {
    const broken=judge([row({quality:0.8,oracle:{...proof,decoderParity:{status:'fail',depth:16,maxError:2,samplesOverTolerance:1}}})]);
    assert.equal(ofLaw(broken.failures,'decoder-parity').length,1);
    assert.equal(ofLaw(broken.failures,'decoder-parity')[0].maxError,2);
    for(const parity of [undefined,{status:'unverified',reason:'Decoder unavailable'},{status:'not-requested'}]) {
      const result=judge([row({quality:0.8,oracle:{...proof,decoderParity:parity}})]);
      assert.equal(ofLaw(result.incomplete,'decoder-parity').length,1);
    }
  }
  assert.equal(ofLaw(judge([row()]).incomplete,'decoder-parity').length,0,'exact calls do not claim lossy decoder parity');
  const unmeasured=judge([row({quality:0.8,oracle:{...lossyProof(),sound:false,fileSound:null,decoderParity:{status:'fail',reason:'Different samples'}}})]);
  assert.equal(ofLaw(unmeasured.failures,'decoder-parity').length,1);
  assert.equal(ofLaw(unmeasured.incomplete,'reference').length,1,'a parity failure cannot hide an unmeasured native look');
});

test('both capture exports cover all nine efforts and exact/q90 on every development kit view', () => {
  const fixtures=['chromium','firefox','webkit'].flatMap(browser=>Array.from({length:64},(_,i)=>({
    ...picture,id:`kit/${browser}/${i}`,category:'kit',kit:{browser,dpr:i%2+1}
  })));
  for(const tier of ['medium','night']) {
    const rows=buildRows({tier,fixtures},{tier});
    assert.equal(rows.filter(r=>r.quality===null||r.quality===0.9).length,192*2*9*2);
    for(const fixture of fixtures)for(const call of ['capture','capture-complete'])for(const quality of [null,0.9])
      assert.deepEqual(rows.filter(r=>r.picture.id===fixture.id&&r.call===call&&r.quality===quality).map(r=>r.effort),[1,2,3,4,5,6,7,8,9]);
  }
});

test('the failure table retains every failed law, candidate identity, cause and owner across tiers', () => {
  const findings=[{row:'kit/chromium/a|capture|0.9|e7',package:'candidate',runtime:'node',mode:'direct',law:'decoder-parity',
    depth:8,tolerance:1,maxError:35,comparedSamples:100,samplesOverTolerance:4,cause:{id:'multiplier',explanation:'block gain'},owner:'in5'},
    {row:'kit/chromium/a|capture|0.9|e7',package:'candidate',runtime:'node',mode:'direct',law:'look',delta:-20,owner:'in3s'}];
  const text=failureTable([{tier:'quick',candidate:{label:'root 1bb4f40026'},failures:findings},{tier:'night',failures:[{...findings[0],package:'published'}]}]);
  assert.equal(text.split('\n').filter(line=>line.startsWith('| quick |')).length,2);
  assert.equal(text.split('\n').filter(line=>line.startsWith('| night |')).length,1);
  assert.match(text,/root 1bb4f40026/);assert.match(text,/npm 8.3.5/);assert.match(text,/multiplier: block gain/);
  assert.match(text,/4 samples over 1; max 35 at 8 bit/);assert.match(text,/in3s/);assert.match(text,/in5/);
});

test('the parity table reports the measured tolerance and preserves missing or malformed evidence', () => {
  const finding={row:'test/u16',package:'candidate',runtime:'node',mode:'direct',law:'decoder-parity',
    depth:16,tolerance:16,maxError:17,comparedSamples:8,samplesOverTolerance:2};
  const render=own=>failureTable({tier:'quick',failures:[own]});
  assert.match(render(finding),/2 samples over 16; max 17 at 16 bit/);
  assert.match(render({...finding,tolerance:1,maxError:2}),/2 samples over 1; max 2 at 16 bit/,
    'historical measured counts must not be silently relabeled with the current rule');
  for(const changed of [{tolerance:undefined},{tolerance:NaN},{tolerance:0},{depth:32},{maxError:NaN},
    {maxError:16},{comparedSamples:0},{samplesOverTolerance:9},{samplesOverTolerance:undefined}]) {
    const text=render({...finding,...changed,reason:'Partial or malformed decode'});
    assert.match(text,/Partial or malformed decode/);assert.doesNotMatch(text,/samples over/);
  }
});

test('decoded output with the wrong frame shape cannot pass merely because native decoding succeeded', () => {
  const out = judge([row({call: 'animation', quality: 0.8, oracle: {
    decoded: true, sound: false, exact: {status: 'unverified'}, look: {status: 'unverified'},
    problems: [{code: 'decoded-shape', message: 'Wrong frame dimensions.'}]
  }})]);
  assert.ok(out.failures.length > 0);
});

test('a legitimate no-fit is recorded as an admission outcome, not a broken or inspected file', () => {
  const out = judge([row({call: 'fit', status: 'no-fit', bytes: null, sha256: undefined, oracle: undefined, fitFits: false})]);
  assert.equal(out.failures.length, 0);
  assert.equal(ofLaw(out.diagnostics, 'budget').length, 1);
  assert.equal(ofLaw(out.failures, 'decoded-file').length, 0);
});

test('a fit that claims success must respect the caller\'s byte budget', () => {
  const out = judge([row({call: 'fit', maxBytes: 99, fitFits: true, bytes: 100})]);
  assert.equal(ofLaw(out.failures, 'budget').length, 1);
});

test('same-input fit success versus no-fit violates execution-mode identity', () => {
  const plain = row({call: 'fit', maxBytes: 200, fitFits: true});
  const resumed = row({call: 'fit', maxBytes: 200, mode: 'resumable', status: 'no-fit', bytes: null,
    sha256: undefined, oracle: undefined, fitFits: false});
  const out = judge([plain, resumed]);
  assert.equal(ofLaw(out.failures, 'same-bytes').length, 1);
});

test('a higher fit effort cannot discard the lower effort that met the same byte budget', () => {
  const results=['candidate','published'].flatMap(packageName=>[
    row({package:packageName,call:'fit',maxBytes:100,fitFits:true,bytes:90,effort:1}),
    row({package:packageName,call:'fit',maxBytes:100,fitFits:false,bytes:null,status:'no-fit',effort:2,oracle:undefined,sha256:undefined})
  ]);
  const out=judgeRows(results);
  const broken=out.failures.filter(f=>f.law==='ladder'&&f.package==='candidate');
  assert.equal(broken.length,1);
  assert.equal(broken[0].lowerBytes,90);
  assert.equal(exitFor({...out,unrun:0}),1);
});

test('an unobserved exact reference cannot certify the lossy-versus-exact law', () => {
  const out = judge([row({quality: 0.8, oracle: lossyProof()})]);
  assert.equal(ofLaw(out.failures, 'lossy-exact').length, 0);
  assert.equal(ofLaw(out.incomplete, 'lossy-exact').length, 1);
});

test('an unobserved ordinary reference cannot certify execution-mode identity', () => {
  const out = judge([row({mode: 'resumable'})]);
  assert.equal(ofLaw(out.failures, 'same-bytes').length, 0);
  assert.equal(ofLaw(out.incomplete, 'same-bytes').length, 1);
});

test('a missing published comparison remains incomplete in every runtime and mode', () => {
  for (const variant of [{}, {mode: 'resumable'}, {runtime: 'deno'}, {runtime: 'bun', mode: 'helpers2'}]) {
    const out = judgeRows([row(variant)]);
    assert.equal(ofLaw(out.incomplete, 'published-size').length, 1, JSON.stringify(variant));
    assert.equal(ofLaw(out.failures, 'published-size').length, 0);
  }
});

test('timeouts and missing native evidence remain incomplete rather than passing or being blamed on the encoder', () => {
  for (const input of [row({status: 'timeout', reason: 'Time budget exhausted.'}), row({oracle: undefined}),
    row({oracle: {decoded: true, sound: null, exact: {status: 'unverified'}, problems: [{code: 'look-unmeasured'}]}})]) {
    const out = judge([input]);
    assert.equal(out.failures.length, 0);
    assert.ok(out.incomplete.length > 0);
  }
});

test('an explicit case spans the public calls, exact plus all requested qualities, and efforts one through nine', () => {
  const rows = buildRows({fixtures: [picture]}, {case: picture.id});
  assert.deepEqual(new Set(rows.map(r => r.call)), new Set(['encode', 'upload', 'capture', 'capture-complete', 'fit', 'animation']));
  assert.deepEqual(new Set(rows.map(r => r.quality)), new Set([null, ...QUALITIES]));
  for (const call of ['encode', 'upload', 'capture', 'capture-complete', 'fit', 'animation']) for (const quality of [null, ...QUALITIES])
    assert.deepEqual(rows.filter(r => r.call === call && r.quality === quality).map(r => r.effort), [1,2,3,4,5,6,7,8,9]);
  assert.equal(new Set(rows.map(r => r.id)).size, rows.length);
});

test('fit uses one fixed budget throughout an effort and quality comparison', () => {
  const rows = buildRows({fixtures: [picture]}, {case: picture.id, call: ['fit']});
  assert.equal(new Set(rows.map(r => r.maxBytes)).size, 1);
  assert.ok(Number.isInteger(rows[0].maxBytes) && rows[0].maxBytes > 0);
});

test('historical published failures do not block a sound corrected candidate', () => {
  assert.equal(exitFor({failures:[{package:'published'}],incomplete:[],unrun:0}),0);
  assert.equal(exitFor({failures:[{package:'candidate'}],incomplete:[],unrun:0}),1);
  assert.equal(exitFor({failures:[],incomplete:[{law:'reference'}],unrun:0}),2);
  assert.equal(exitFor({failures:[],incomplete:[],unrun:1}),2);
});

test('unsupported parity and harness infrastructure cannot become a clean candidate pass', () => {
  for(const input of [row({status:'unsupported',unproven:true}),row({status:'error',infrastructure:true,error:{code:'JXL_LAWS_DECODER'}})]) {
    const out=judge([input]);
    assert.equal(out.failures.length,0);
    assert.ok(out.incomplete.length>0);
  }
});

test('the quick plan exercises the known crop at q90 and every effort, with its exact reference', () => {
  const anchor={...picture,id:'kodak/kodim23/crop-at-100-50/31'};
  const rows=buildRows({tier:'quick',fixtures:[anchor]},{tier:'quick'});
  assert.deepEqual(rows.filter(r=>r.quality===0.9).map(r=>r.effort),[1,2,3,4,5,6,7,8,9]);
  assert.equal(rows.filter(r=>r.quality===null).length,9);
  assert.ok(buildRows({fixtures:[picture]},{case:picture.id,qualities:[0.9]}).some(r=>r.quality===null));
  const screen={...picture,id:'development/mdn/crop/square/1024',category:'screenshot',width:1024,height:1024,regressionRole:'screenshot-size'};
  assert.deepEqual(buildRows({tier:'quick',fixtures:[screen]},{tier:'quick'}).map(r=>[r.call,r.effort,r.quality]),[['encode',3,null],['encode',3,0.9]]);
});

test('long tiers cover every call at all eight qualities and every effort, including upload refusal rows', () => {
  const fixtures=[
    {...picture,id:'kodak/kodim23/crop-at-100-50/31'},
    {...picture,id:'mixed/control',category:'mixed'},
    {...picture,id:'noise/control',category:'noise'},
    {...picture,id:'chart/control',category:'chart'},
    {...picture,id:'gradient/control',category:'gradient'}
  ];
  for(const tier of ['medium','night']) {
    const rows=buildRows({tier,fixtures},{tier});
    for(const call of ['encode','upload','capture','capture-complete','fit','animation'])for(const quality of [null,...QUALITIES])for(let effort=1;effort<=9;effort++)
      assert.ok(rows.some(r=>r.call===call&&r.quality===quality&&r.effort===effort),`${tier}/${call}/${quality}/${effort}`);
    const ladder=buildRows({tier,fixtures:[{...picture,id:'kodak/kodim23/crop-at-100-50/31x200',height:200,ladderWitness:true}]},{tier});
    assert.equal(ladder.length,18);
    assert.ok(ladder.every(r=>r.call==='encode'&&(r.quality===null||r.quality===0.9)));
  }
});

test('paired calls alternate adjacent packages five times and parity runs before the bulk census', () => {
  const anchor=row({picture:{...picture,id:'kodak/kodim23/crop-at-100-50/31'},effort:9,quality:0.9});
  const other=row({picture:{...picture,id:'later/large-photo'},effort:9,quality:0.9});
  const options={packages:[['candidate',{dir:'a'}],['published',{dir:'b'}]],runtimes:[{name:'node'}],modes:['direct','resumable'],repeat:5};
  const tasks=buildTasks([other,anchor],options);
  assert.deepEqual(tasks.slice(0,10).map(t=>t.package),['candidate','published','published','candidate','candidate','published','published','candidate','candidate','published']);
  assert.ok(tasks.findIndex(t=>t.mode==='resumable')<tasks.findIndex(t=>t.row.id===other.id));
  assert.equal(new Set(tasks.map(t=>[t.package,t.runtime.name,t.mode,t.row.id,t.repetition].join('|'))).size,tasks.length);
});

test('parallel correctness queues keep whole ladders and adjacent package pairs together without dropping calls', () => {
  const pictures=[picture,{...picture,id:'test/other-photo'}];
  const rows=buildRows({fixtures:pictures},{call:['encode','capture-complete'],efforts:[1,6,9],qualities:[0.9]});
  const tasks=buildTasks(rows,{packages:[['candidate',{}],['published',{}]],runtimes:[{name:'node'},{name:'bun'}],modes:['direct','resumable'],explicit:true});
  const groups=taskGroups(tasks);
  assert.equal(groups.length,4);
  const actual=groups.flat();assert.equal(actual.length,tasks.length);assert.equal(new Set(actual).size,tasks.length);
  for(const group of groups) {
    assert.equal(new Set(group.map(t=>t.row.picture.id+'|'+t.row.call)).size,1);
    assert.deepEqual(new Set(group.map(t=>t.row.effort)),new Set([1,6,9]));
    for(let i=0;i<group.length;i+=2) {
      assert.equal(group[i].row.id,group[i+1].row.id);
      assert.equal(group[i].mode,group[i+1].mode);
      assert.deepEqual(new Set([group[i].package,group[i+1].package]),new Set(['candidate','published']));
    }
  }
});

test('quick starts with the small alpha resume witness, keeps E9 resume and warms a real mixed page', () => {
  const anchor={...picture,id:'kodak/kodim23/crop-at-100-50/31'};
  const mixed={...picture,id:'mixed/photo/129x129',category:'mixed',width:129,height:129};
  const alpha={...picture,id:'kodak/kodim23/reduce/3:2/64/alpha-edge',category:'alpha',width:64,height:43,alphaResumeWitness:true};
  const rows=buildRows({tier:'quick',fixtures:[anchor,mixed,alpha]},{tier:'quick'});
  const tasks=buildTasks(rows,{packages:[['candidate',{dir:'a'}]],runtimes:[{name:'node'}],modes:['direct','resumable','fresh','warm']});
  const resumed=tasks.filter(t=>t.mode==='resumable'),warmed=tasks.filter(t=>['fresh','warm'].includes(t.mode));
  assert.ok(resumed.length&&warmed.length);
  assert.deepEqual(tasks.slice(0,4).map(t=>[t.row.picture.id,t.row.quality,t.row.effort,t.mode]),[
    [alpha.id,null,3,'direct'],[alpha.id,null,3,'resumable'],[alpha.id,0.8,3,'direct'],[alpha.id,0.8,3,'resumable']]);
  assert.ok(resumed.every(t=>t.row.picture.id===anchor.id&&t.row.effort===9||t.row.picture.id===alpha.id&&t.row.effort===3));
  assert.ok(resumed.some(t=>t.row.picture.id===anchor.id&&t.row.effort===9));
  assert.ok(warmed.every(t=>t.row.picture.id===mixed.id&&t.row.effort===3&&t.row.call==='encode'));
  assert.deepEqual(new Set(warmed.map(t=>t.mode)),new Set(['fresh','warm']));
});

test('serial quick finishes ordinary work before isolation without losing tasks or breaking package pairs',()=>{
  const mixed={...picture,id:'mixed/photo/129x129',category:'mixed',width:129,height:129};
  const anchor={...picture,id:'kodak/kodim23/crop-at-100-50/31'};
  const rows=buildRows({tier:'quick',fixtures:[mixed,anchor]},{tier:'quick'});
  const tasks=buildTasks(rows,{packages:[['candidate',{}],['published',{}]],runtimes:[{name:'node'}],modes:['direct','resumable','fresh','warm'],tier:'quick'});
  const before=[...tasks],position=new Map(tasks.map((task,i)=>[task,i])),pairs=new Map();
  for(let i=0;i<tasks.length;i+=2)pairs.set(tasks[i],tasks[i+1]);
  const groups=executionGroups(tasks,{tier:'quick',jobs:1}),executed=groups.flat();
  assert.equal(groups.length,2);assert.equal(executed.length,tasks.length);assert.equal(new Set(executed).size,tasks.length);
  assert.ok(tasks.every(task=>executed.includes(task)));assert.deepEqual(tasks,before,'canonical task/output ordering is not mutated');
  const firstIsolated=executed.findIndex(task=>['fresh','warm'].includes(task.mode));
  assert.ok(firstIsolated>0&&firstIsolated<executed.length);
  assert.ok(executed.slice(firstIsolated).every(task=>['fresh','warm'].includes(task.mode)));
  assert.ok(executed.slice(0,firstIsolated).some(task=>task.mode==='resumable'));
  for(const group of groups)assert.ok(group.every((task,i)=>!i||position.get(group[i-1])<position.get(task)),'relative order within ordinary and isolated work stays stable');
  for(let i=0;i<executed.length;i+=2)assert.equal(pairs.get(executed[i]),executed[i+1],'the same alternating package pair stays adjacent and in order');
  for(const tier of ['medium','night'])for(const jobs of [1,2]) {
    const families=executionGroups(tasks,{tier,jobs});
    assert.equal(families.flat().length,tasks.length);
    assert.ok(families.every(group=>new Set(group.map(task=>task.row.picture.id+'|'+task.row.call)).size===1),'long tiers still release at each fixture/call family');
  }
});

function defaultQuickTasks() {
  const rows=buildRows(buildFixturePlan({tier:'quick'}),{tier:'quick'});
  return buildTasks(rows,{packages:[['candidate',{}],['published',{}]],runtimes:[{name:'node'}],
    modes:['direct','resumable','fresh','warm'],tier:'quick'});
}

test('parallel quick preserves the full inventory, adjacent pairs and whole quality ladders in two hot ordinary groups',()=>{
  const tasks=defaultQuickTasks(),before=[...tasks],groups=executionGroups(tasks),executed=groups.flat();
  assert.equal(tasks.length,328);assert.equal(groups.length,3);
  assert.equal(executed.length,tasks.length);assert.equal(new Set(executed).size,tasks.length);
  assert.ok(tasks.every(task=>executed.includes(task)));assert.deepEqual(tasks,before,'canonical output order is unchanged');
  const ordinary=groups.filter(group=>!['fresh','warm'].includes(group[0].mode));
  const isolated=groups.filter(group=>['fresh','warm'].includes(group[0].mode));
  assert.equal(ordinary.length,2);assert.equal(isolated.length,1);assert.equal(isolated[0].length,8);
  assert.ok(ordinary.flat().every(task=>!['fresh','warm'].includes(task.mode)));
  assert.ok(isolated[0].every(task=>['fresh','warm'].includes(task.mode)&&task.row.picture.kind==='mixed'));
  const pair=new Map();for(let i=0;i<tasks.length;i+=2)pair.set(tasks[i],tasks[i+1]);
  for(const group of groups)for(let i=0;i<group.length;i+=2)assert.equal(pair.get(group[i]),group[i+1]);
  const families=new Map();
  for(const task of tasks.filter(task=>!['fresh','warm'].includes(task.mode))) {
    const id=JSON.stringify([task.row.picture.id,task.row.call,task.row.quality]);
    if(!families.has(id))families.set(id,[]);families.get(id).push(task);
  }
  for(const family of families.values()) {
    const own=ordinary.filter(group=>family.some(task=>group.includes(task)));
    assert.equal(own.length,1,'an effort ladder cannot cross queues');
    assert.deepEqual(own[0].filter(task=>family.includes(task)),family,'all modes and effort order in a quality ladder are retained');
  }
  const anchor=quality=>ordinary.findIndex(group=>group.some(task=>task.row.picture.id==='kodak/kodim23/crop-at-100-50/31'&&task.row.quality===quality));
  assert.notEqual(anchor(null),anchor(0.9),'Kodak31 exact and q90 ladders run on different queues');
  for(const tier of ['medium','night'])for(const jobs of [1,2])
    assert.deepEqual(executionGroups(tasks,{tier,jobs}),taskGroups(tasks),'long tiers retain their original family groups');
});

test('parallel quick retires both ordinary queues before isolation and creates only twelve workers',async()=>{
  const tasks=defaultQuickTasks(),groups=executionGroups(tasks),live=new Set(),created=[],seen=[];
  let peak=0,ordinaryClosed=0,isolatedStarts=0,release,otherFinished;
  const held=new Promise(resolve=>{release=resolve;}),otherDone=new Promise(resolve=>{otherFinished=resolve;});
  const pool=new HostPool(task=>{
    const host={runtime:task.runtime,close:async()=>{await Promise.resolve();live.delete(host);}};
    live.add(host);created.push({host,mode:task.mode});peak=Math.max(peak,live.size);return host;
  });
  const running=runExecutionGroups(groups,{tier:'quick',jobs:2},async(group,queue)=>{
    const isolated=['fresh','warm'].includes(group[0].mode);
    if(isolated){isolatedStarts++;assert.equal(ordinaryClosed,2);assert.equal(live.size,0);}
    try {
      for(const [index,task]of group.entries()) {
        await pool.run(queue,task,async()=>{seen.push(task);});
        if(!isolated&&queue===0&&index===1)await held;
      }
    }finally {
      await pool.closeQueue(queue);
      if(!isolated){ordinaryClosed++;if(queue===1)otherFinished();}
    }
  });
  try {
    await otherDone;assert.equal(ordinaryClosed,1);assert.equal(isolatedStarts,0,'the faster queue cannot start isolation early');
    assert.equal(live.size,2,'the slower ordinary queue keeps only its two package workers');
    release();await running;
    assert.equal(seen.length,328);assert.equal(new Set(seen).size,328);assert.equal(isolatedStarts,1);
    assert.equal(created.filter(worker=>!['fresh','warm'].includes(worker.mode)).length,4);
    assert.equal(created.filter(worker=>['fresh','warm'].includes(worker.mode)).length,8);
    assert.equal(created.length,12);assert.equal(peak,4);assert.equal(live.size,0);
  }finally{release();await running.catch(()=>{});await pool.close();}
});

test('quick defaults to two queues, paired CPU remains serial and explicit jobs still win', {timeout:20_000}, async t=>{
  const directory=await mkdtemp(join(tmpdir(),'jxl-laws-default-queues-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  for(const [name,version]of [['candidate','0.0.0-test'],['published','8.3.5']]) {
    await mkdir(join(directory,name,'dist'),{recursive:true});
    await writeFile(join(directory,name,'package.json'),JSON.stringify({name:'rapier-jxl',version}));
    await writeFile(join(directory,name,'dist/index.mjs'),'throw new Error("No codec may execute in the queue-default control");\n');
  }
  const execute=promisify(execFile),cli=fileURLToPath(new URL('./jxl-laws.mjs',import.meta.url));
  for(const [name,extra,jobs]of [['quick',[],2],['paired',['--paired'],1],['serial',['--jobs','1'],1],['parallel',['--jobs','2'],2]]) {
    const out=join(directory,name),argv=[cli,'--package',join(directory,'candidate'),'--baseline',join(directory,'published'),
      '--tier','quick','--case','made/flat/u8/square/1','--call','encode','--qualities','exact','--efforts','1',
      '--modes','direct','--runtimes','node','--out',out,...extra];
    await assert.rejects(execute(process.execPath,argv,{env:{...process.env,JXL_DJXL:join(directory,'missing-djxl'),
      JXL_SSIMULACRA2:join(directory,'missing-s2'),JXL_BASELINE_TARBALL:''}}),error=>error.code===2);
    const spec=JSON.parse(await readFile(join(out,'run.json'),'utf8'));
    const summary=JSON.parse(await readFile(join(out,'summary.json'),'utf8'));
    assert.equal(spec.jobs,jobs);assert.equal(spec.options.jobs,jobs);assert.equal(summary.completed,0);
    assert.ok(summary.incomplete.some(finding=>finding.law==='environment'),'missing reference stops before codec execution');
  }
});

test('whole quick refuses missing text, unlettered and transparent witnesses while an explicit case stays scoped', {timeout:20_000}, async t=>{
  const directory=await mkdtemp(join(tmpdir(),'jxl-laws-required-quick-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  for(const [name,version]of [['candidate','0.0.0-test'],['published','8.3.5']]) {
    await mkdir(join(directory,name,'dist'),{recursive:true});
    await writeFile(join(directory,name,'package.json'),JSON.stringify({name:'rapier-jxl',version}));
    await writeFile(join(directory,name,'dist/index.mjs'),'throw new Error("No codec may execute in the corpus-completeness control");\n');
  }
  const execute=promisify(execFile),cli=fileURLToPath(new URL('./jxl-laws.mjs',import.meta.url));
  const plan=buildFixturePlan(),required=plan.requiredMissing;
  assert.ok(plan.fixtures.some(f=>f.textWitness&&f.kind!=='photo-page'),
    'another text witness cannot stand in for the original photograph page');
  assert.equal(plan.fixtures.some(f=>f.kind==='photo-page'),false);
  assert.equal(required.length,15);
  assert.equal(required.filter(reason=>reason.includes('ruling 260')).length,1);
  assert.equal(required.filter(reason=>reason.includes('ruling 276')).length,7);
  assert.equal(required.filter(reason=>reason.includes('ruling 333')).length,7);
  for(const [name,extra]of [['whole',[]],['case',['--case','made/flat/u8/square/1','--call','encode','--qualities','exact','--efforts','1']]]) {
    const out=join(directory,name),argv=[cli,'--package',join(directory,'candidate'),'--baseline',join(directory,'published'),
      '--tier','quick','--runtimes','node','--out',out,...extra];
    await assert.rejects(execute(process.execPath,argv,{env:{...process.env,JXL_DJXL:join(directory,'missing-djxl'),
      JXL_SSIMULACRA2:join(directory,'missing-s2'),JXL_BASELINE_TARBALL:''}}),error=>error.code===2);
    const summary=JSON.parse(await readFile(join(out,'summary.json'),'utf8'));
    assert.equal(summary.completed,0,'missing native tools stop this control before any codec executes');
    assert.deepEqual(summary.incomplete.filter(finding=>finding.law==='corpus').map(finding=>finding.reason),name==='whole'?required:[]);
  }
});

test('an empty shard cannot report a complete law run', () => {
  assert.throws(()=>requireRows([]),/No law calls were selected/);
  assert.doesNotThrow(()=>requireRows([row()]));
});

test('frozen shards retain the full tier witnesses and every complete comparison family', () => {
  const fixtures = [picture, {...picture, id: 'test/other-photo'}, ...['first', 'second', 'third'].map(name =>
    ({...picture, id: 'mixed/' + name, category: 'mixed'}))];
  for (const tier of ['medium', 'night']) {
    const rows = buildRows({tier, fixtures}, {tier}), tasks = buildTasks(rows, {tier,
      packages: [['candidate', {}], ['published', {}]], runtimes: [{name: 'node'}, {name: 'bun'}, {name: 'deno'}],
      modes: ['direct', 'resumable', 'fresh', 'warm']}), planHash = planIdentity(rows);
    const pieces = [0, 1].map(shard => partitionTasks(tasks, {shard, shards: 2, planHash}));
    assert.deepEqual(pieces.flatMap(piece => piece.tasks.map(taskId)).sort(), tasks.map(taskId).sort());
    assert.ok(pieces.every(piece => piece.shard.fullTaskCount === tasks.length));
    for (const family of taskGroups(tasks)) {
      const own = pieces.filter(piece => piece.tasks.includes(family[0]));
      assert.equal(own.length, 1);
      assert.ok(family.every(task => own[0].tasks.includes(task)), 'ladder, exact, published and execution-mode references stay together');
    }
    const lostPlan = pieces.flatMap(piece => buildTasks([...new Map(piece.tasks.map(task => [task.row.id, task.row])).values()],
      {tier, packages: [['candidate', {}], ['published', {}]], runtimes: [{name: 'node'}, {name: 'bun'}, {name: 'deno'}], modes: ['direct', 'resumable', 'fresh', 'warm']}));
    assert.ok(lostPlan.length > tasks.length, 'the fixture exposes witness reselection when sharding rows before building tasks');
  }
  assert.throws(() => partitionTasks([], {shard: 0, shards: 2, planHash: '0'.repeat(64)}), /empty shard/);
  assert.throws(() => partitionTasks([], {shard: 0}), /--shard/);
});

test('frozen shard CLI records subsets of the identical unfiltered task plan before any codec runs', {timeout: 30_000}, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'jxl-laws-frozen-shards-'));
  t.after(() => rm(directory, {recursive: true, force: true}));
  for (const [name, version] of [['candidate', '0.0.0-test'], ['published', '8.3.5']]) {
    await mkdir(join(directory, name, 'dist'), {recursive: true});
    await writeFile(join(directory, name, 'package.json'), JSON.stringify({name: 'rapier-jxl', version}));
    await writeFile(join(directory, name, 'dist/index.mjs'), 'throw new Error("No codec may execute in the shard plan control");\n');
  }
  const cli = fileURLToPath(new URL('./jxl-laws.mjs', import.meta.url)), specs = [];
  for (let shard = 0; shard < 3; shard++) {
    const out = join(directory, 'shard-' + shard);
    await assert.rejects(promisify(execFile)(process.execPath, [cli, '--tier', 'medium', '--jobs', '1', '--shards', '3', '--shard', String(shard),
      '--package', join(directory, 'candidate'), '--baseline', join(directory, 'published'), '--out', out],
    {env: {...process.env, JXL_DJXL: join(directory, 'missing-djxl'), JXL_SSIMULACRA2: join(directory, 'missing-s2'), JXL_BASELINE_TARBALL: ''}}), error => error.code === 2);
    specs.push(JSON.parse(await readFile(join(out, 'run.json'), 'utf8')));
    assert.equal(JSON.parse(await readFile(join(out, 'summary.json'), 'utf8')).completed, 0);
  }
  const rows = buildRows(buildFixturePlan({tier: 'medium'}), {tier: 'medium'}), tasks = buildTasks(rows, {tier: 'medium',
    packages: [['candidate', {}], ['published', {}]], runtimes: [{name: 'node'}, {name: 'deno'}, {name: 'bun'}],
    modes: ['direct', 'resumable', 'helpers0', 'helpers1', 'helpers2', 'helpers4', 'helpers8', 'fresh', 'warm']});
  assert.equal(new Set(specs.map(spec => spec.shard.fullPlanSha256)).size, 1);
  assert.equal(new Set(specs.map(spec => spec.shard.fullTaskSha256)).size, 1);
  assert.ok(specs.every(spec => spec.shard.fullTaskCount === tasks.length));
  assert.deepEqual(specs.flatMap(spec => spec.shard.taskIds).sort(), tasks.map(taskId).sort());
});

function shardEvidence(count = 2, fixtures = [picture, {...picture, id: 'test/other-photo'}]) {
  const rows = buildRows({fixtures},
    {call: ['encode', 'capture'], efforts: [1, 9], qualities: [0.9]});
  const tasks = buildTasks(rows, {tier: 'medium', explicit: true, packages: [['candidate', {}], ['published', {}]], runtimes: [{name: 'node'}], modes: ['direct']});
  const pin = readPin();
  return Array.from({length: count}, (_, index) => {
    const selected = partitionTasks(tasks, {shard: index, shards: count, planHash: planIdentity(rows)});
    const native = {complete: true, sha256: 'f'.repeat(64), problems: [], pin,
      djxl: {available: true, path: `/bed-${index}/djxl`, sha256: pin.sha256.djxl, version: 'djxl v' + pin.version},
      ssimulacra2: {available: true, path: `/bed-${index}/ssimulacra2`, sha256: pin.sha256.ssimulacra2, version: 'Usage: ssimulacra2'}};
    const spec = {tier: 'medium', shard: selected.shard, repeat: 1, modes: ['direct'], runtimes: [{name: 'node', version: 'v22.23.4', available: true}],
      candidate: {kind: 'package', label: 'root test', version: '8.3.5', sha256: 'a'.repeat(64)},
      published: {kind: 'package', version: '8.3.5', sha256: 'b'.repeat(64)}, options: {}, identities: {native,
        inputs: {complete: true, problems: [], files: []}, published: {verified: true, status: 'verified', expectedSha256: PUBLISHED_SHA256, tarballSha256: PUBLISHED_SHA256, problems: []},
        tool: {complete: true, problems: [], files: [{path: `/bed-${index}/repo/tools/jxl-laws.mjs`, sha256: 'd'.repeat(64), bytes: 10}]}}};
    const journal = selected.tasks.map(task => {
      const bytes = task.row.quality == null ? 100 : task.package === 'published' ? 90 : task.row.effort === 1 ? 80 : 95;
      const result = row({...task.row, package: task.package, runtime: task.runtime.name, mode: task.mode, repetition: task.repetition,
        bytes, oracle: task.row.quality == null ? exactProof() : lossyProof()});
      result.task = taskId(result); return result;
    });
    const summary = {...judgeRows(journal, {baselinePresent: true}), proof: 'built-package', publishedVerified: true,
      candidate: spec.candidate, published: spec.published, native, planned: journal.length, completed: journal.length, unrun: 0,
      elapsedSeconds: 1, options: {}, tier: 'medium', sourceRef: null, shard: shardSummary(selected.shard),
      ok: journal.filter(row => row.status === 'ok').length, endingIdentityVerified: true, journalSha256: journalIdentity(journal)};
    summary.exitCode = exitFor(summary);
    assert.equal(summary.incomplete.length, 0);
    return {spec, summary, rows: journal};
  });
}

test('shard merge rejudges all complete families and refuses mixed identities, gaps and duplicate work', () => {
  const runs = shardEvidence(), merged = mergeShardRuns(runs, {judgeRows});
  assert.equal(merged.summary.completed, runs.reduce((sum, run) => sum + run.rows.length, 0));
  assert.equal(merged.summary.incomplete.length, 0); assert.equal(merged.summary.unrun, 0); assert.equal(merged.summary.exitCode, 1);
  const signatures = findings => findings.map(finding => JSON.stringify([finding.law, finding.row, finding.package, finding.delta])).sort();
  assert.deepEqual(signatures(merged.summary.failures), signatures(judgeRows(runs.flatMap(run => run.rows), {baselinePresent: true}).failures));
  assert.throws(() => mergeShardRuns(runs.slice(0, 1), {judgeRows}), /missing shards/);
  assert.throws(() => mergeShardRuns([runs[0], runs[0]], {judgeRows}), /duplicate shard/);
  for (const mutate of [
    data => { data[1].spec.candidate.sha256 = '0'.repeat(64); },
    data => { data[1].spec.identities.native.djxl.sha256 = '0'.repeat(64); },
    data => { data[1].spec.identities.native.pin.version = '0.12.0'; },
    data => { data[1].spec.identities.tool.files[0].sha256 = '0'.repeat(64); },
    data => { data[1].spec.runtimes[0].version = 'v22.99.0'; },
    data => { data[1].spec.shard.fullPlanSha256 = '0'.repeat(64); },
    data => { data[1].rows.pop(); },
    data => { data[1].rows[1] = data[1].rows[0]; },
    data => { data[1].rows[0].effort = 2; },
    data => { data[1].summary.incomplete.push({law: 'reference'}); },
    data => { for (const run of data) run.spec.shard.fullTaskCount--; },
  ]) {
    const data = structuredClone(runs); mutate(data);
    assert.throws(() => mergeShardRuns(data, {judgeRows}));
  }
  const split = structuredClone(runs), left = split[0].rows[0], right = split[1].rows[0];
  [split[0].rows[0], split[1].rows[0]] = [right, left];
  [split[0].spec.shard.taskIds[0], split[1].spec.shard.taskIds[0]] = [right.task, left.task];
  for (const run of split) run.summary.journalSha256 = journalIdentity(run.rows);
  assert.throws(() => mergeShardRuns(split, {judgeRows}), /contract|family is split/);
  const changed = structuredClone(runs);
  for (const record of changed[1].rows) if (record.picture.id === picture.id) record.pictureSha256 = '0'.repeat(64);
  changed[1].summary.journalSha256 = journalIdentity(changed[1].rows);
  assert.throws(() => mergeShardRuns(changed, {judgeRows}), /source samples differ/);
});

test('one and two complete shards preserve identical contracts and every prior hard observation', () => {
  const single = mergeShardRuns(shardEvidence(1), {judgeRows}), pieces = shardEvidence(2);
  const merged = mergeShardRuns(pieces, {judgeRows});
  const facts = findings => findings.map(({cause, owner, repro, retainedFromShard, ...finding}) => JSON.stringify(finding)).sort();
  assert.equal(single.summary.completed, merged.summary.completed);
  assert.deepEqual(facts(single.summary.failures), facts(merged.summary.failures));
  assert.equal(single.summary.journalSha256, merged.summary.journalSha256);
  const previous = structuredClone(pieces[0].summary.failures[0]);
  previous.law = 'prior-native-observation'; previous.reason = 'This completed native reading must survive a later reduction.';
  pieces[0].summary.failures.push(previous, {...previous, cause: {id: 'annotation-does-not-change-the-fact'}});
  const retained = mergeShardRuns(pieces, {judgeRows: () => ({failures: [], incomplete: [], diagnostics: [], corrections: []})});
  assert.equal(retained.summary.exitCode, 1);
  assert.equal(retained.summary.failures.filter(finding => finding.law === previous.law).length, 1);
  assert.ok(retained.summary.failures.some(finding => finding.reason === previous.reason && finding.retainedFromShard === 0));
  assert.equal(retained.summary.failures.length, pieces.reduce((sum, run) => sum + run.summary.failures.length, 0) - 1);
});

test('frozen row contracts reject changed color, depth, rectangles and quality even with a fresh journal digest', () => {
  for (const mutate of [
    row => { row.picture.colorSpace = 'display-p3'; },
    row => { row.picture.bitDepth = 16; },
    row => { row.picture.rects = {exactRects: [{x: 1, y: 2, width: 3, height: 4}]}; },
    row => { row.quality = 0.8; },
    row => { row.maxBytes = 48; },
  ]) {
    const runs = shardEvidence(); mutate(runs[0].rows[0]);
    runs[0].summary.journalSha256 = journalIdentity(runs[0].rows);
    assert.throws(() => mergeShardRuns(runs, {judgeRows}), /contract|recorded call/);
  }
  const rows = buildRows({fixtures: [picture]}, {call: ['encode'], efforts: [1], qualities: []});
  rows[0].unboundFutureOption = true;
  assert.throws(() => planIdentity(rows), /unbound field/);
});

test('ending verification binds the full journal and the summary cannot contradict shard metadata', () => {
  for (const mutate of [
    runs => { runs[0].rows[0].bytes++; },
    runs => { runs[0].summary.endingIdentityVerified = false; },
    runs => { delete runs[0].summary.journalSha256; },
    runs => { runs[0].summary.shard.fullPlanSha256 = '0'.repeat(64); },
    runs => { runs[0].summary.ok--; },
    runs => { runs[0].summary.sourceRef = 'another-source'; },
    runs => { runs[0].summary.exitCode = 0; },
    runs => { delete runs[0].spec.shard.rowContracts; },
    runs => { runs[0].spec.shard.rowContracts[Object.keys(runs[0].spec.shard.rowContracts)[0]] = '0'.repeat(64); },
  ]) {
    const runs = shardEvidence(); mutate(runs);
    assert.throws(() => mergeShardRuns(runs, {judgeRows}));
  }
});

test('journal recovery discards only an interrupted final append and cannot hide malformed completed evidence', () => {
  const complete = JSON.stringify({task: 'one'}) + '\n', partial = '{"task":';
  assert.deepEqual(parseJournal(complete + partial, {resume: true}), [{task: 'one'}]);
  assert.deepEqual(parseJournal(complete, {resume: true}), [{task: 'one'}]);
  assert.throws(() => parseJournal(complete + partial), /invalid record/);
  assert.throws(() => parseJournal(complete + partial + '\n', {resume: true}), /invalid record/);
  assert.throws(() => parseJournal(partial + '\n' + complete, {resume: true}), /invalid record/);
});

test('night shard merge retains a failing native reading and refuses missing or changed source fixtures', () => {
  const runs = shardEvidence(), pin = readPin();
  for (const [index, run] of runs.entries()) {
    run.spec.tier = run.summary.tier = 'night';
    run.spec.identities.native.jxlinfo = {available: true, path: `/bed-${index}/jxlinfo`, sha256: pin.sha256.jxlinfo};
    const identity = {complete: true, problems: [], files: [
      {path: `/bed-${index}/repo/tools/jxl-laws/container-info.mjs`, sha256: 'e'.repeat(64), bytes: 20},
      {path: `/bed-${index}/repo/images/jxl/public/test/container-advanced-cases.mjs`, sha256: 'c'.repeat(64), bytes: 10}]};
    run.spec.identities.supplemental = {'container-info': identity};
    run.spec.supplemental = {name: 'container-info', scope: 'source-container-fixture/native-parser', variants: containerNames};
    run.summary.supplemental = {planned: 1, completed: 1, unrun: 0, toolIdentity: identity, checks: [
      {...containerEvidence(), name: 'container-info', repro: 'node repo/tools/jxl-laws/container-info.mjs', pin,
        djxlSha256: pin.sha256.djxl, versions: {djxl: 'djxl v' + pin.version, jxlinfo: {version: pin.version, sha256: pin.sha256.jxlinfo}},
        fixture: {source: 'repo/images/jxl/public/test/container-advanced-cases.mjs', entrySha256: 'c'.repeat(64), gainSha256: 'b'.repeat(64)},
        variants: containerNames.map(name => ({name, status: 'pass', bytes: 40, sha256: 'd'.repeat(64), expected: {gainBytes: 10}}))}]};
  }
  runs[1].summary.supplemental.checks[0].variants[0].status = 'fail';
  runs[1].summary.supplemental.checks[0].status = 'fail';
  const merged = mergeShardRuns(runs, {judgeRows, supplementalFindings});
  assert.equal(merged.summary.supplemental.checks[0].status, 'fail');
  assert.equal(merged.summary.supplemental.checks[0].variants[0].status, 'fail');
  assert.ok(merged.summary.failures.some(finding => finding.law === 'container-info'));
  assert.equal(merged.summary.supplemental.shardReadings.length, 2);
  assert.deepEqual(merged.summary.supplemental.shardReadings.map(reading => reading.check), runs.map(run => run.summary.supplemental.checks[0]));
  const differentFailures = structuredClone(runs);
  for (const [index, run] of differentFailures.entries()) {
    const check = run.summary.supplemental.checks[0]; check.status = 'fail';
    check.errors.push({status: 'fail', stage: 'native-reading', variant: containerNames[0], reason: 'independent reading ' + index, execution: {code: index + 1}});
    run.summary.failures.push(...supplementalFindings(run.summary.supplemental).failures);
  }
  const preserved = mergeShardRuns(differentFailures, {judgeRows, supplementalFindings});
  assert.ok([0, 1].every(index => preserved.summary.failures.some(finding => finding.reason === 'independent reading ' + index)));
  for (const mutate of [
    data => { delete data[1].summary.supplemental; },
    data => { data[1].spec.identities.supplemental['container-info'].files[0].sha256 = '0'.repeat(64); },
    data => { data[1].summary.supplemental.checks[0].variants.pop(); },
    data => { data[1].summary.supplemental.checks[0].fixture.gainSha256 = '0'.repeat(64); },
    data => { data[1].summary.supplemental.checks[0].variants[0].sha256 = '0'.repeat(64); },
    data => { data[1].summary.supplemental.checks[0].djxlSha256 = '0'.repeat(64); },
    data => { data[1].summary.supplemental.checks[0].errors.push({status: 'unverified'}); },
    data => { data[1].summary.supplemental.checks[0].status = 'pass'; },
  ]) { const data = structuredClone(runs); mutate(data); assert.throws(() => mergeShardRuns(data, {judgeRows, supplementalFindings})); }
});

test('portable shard plans retain manifest bytes and exact rectangle contracts while allowing a different workdir', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'jxl-laws-shard-plan-'));
  t.after(() => rm(directory, {recursive: true, force: true}));
  const plan = async name => {
    const manifestPath = join(directory, name + '.json'); await writeFile(manifestPath, '{"split":"tuning"}\n');
    return buildRows({fixtures: [{...picture, source: {id: 'source', split: 'tuning', path: '/bed/' + name + '.rgba', manifestPath,
      sha256: 'f'.repeat(64), originalPath: '/bed/' + name + '.png'}, rects: [{x: 1, y: 2, width: 10, height: 20}]}]},
      {call: ['encode'], efforts: [1], qualities: []});
  };
  const a = await plan('a'), b = await plan('b');
  assert.equal(planIdentity(a), planIdentity(b));
  const reverseKeys = value => Array.isArray(value) ? value.map(reverseKeys) : value && typeof value === 'object' ?
    Object.fromEntries(Object.entries(value).reverse().map(([key, child]) => [key, reverseKeys(child)])) : value;
  assert.equal(planIdentity(a), planIdentity(reverseKeys(a)), 'property order does not change an input contract');
  b[0].picture.rects[0].x++;
  assert.notEqual(planIdentity(a), planIdentity(b));
  b[0].picture.rects[0].x--;
  await writeFile(b[0].picture.source.manifestPath, '{"split":"tuning","changed":true}\n');
  assert.notEqual(planIdentity(a), planIdentity(b));
});

test('pagesmall shard plans normalize both source locations while binding the secondary photograph contract', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'jxl-laws-pagesmall-plan-'));
  t.after(() => rm(directory, {recursive: true, force: true}));
  const plan = async name => {
    const root = join(directory, name); await mkdir(root);
    const manifestPath = join(root, 'manifest.json'); await writeFile(manifestPath, '{"split":"tuning"}\n');
    const source = {id: 'page', split: 'tuning', path: join(root, 'page.rgba'), manifestPath, sha256: 'f'.repeat(64)};
    const photo = {id: 'kodim23', split: 'tuning', path: join(root, 'photo.rgba'), manifestPath, originalPath: join(root, 'original.png'),
      sha256: 'e'.repeat(64), width: 768, height: 512, bitDepth: 8, colorSpace: 'srgb'};
    return buildRows({fixtures: [{...picture, kind: 'pagesmall', source, photo}]}, {call: ['encode'], efforts: [1], qualities: []});
  };
  const a = await plan('first-bed'), b = await plan('second-bed');
  assert.equal(planIdentity(a), planIdentity(b), 'moving both authenticated sources does not change the plan');
  b[0].picture.photo.sha256 = 'd'.repeat(64);
  assert.notEqual(planIdentity(a), planIdentity(b), 'the secondary photograph bytes remain part of the contract');
});

test('portable merger authenticates source and manifest hashes from each spec without reopening bed paths', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'jxl-laws-portable-merge-'));
  t.after(() => rm(directory, {recursive: true, force: true}));
  const manifestPath = join(directory, 'manifest.json'), sourcePath = join(directory, 'samples.rgba'), photoPath = join(directory, 'photo.rgba');
  const manifest = '{"split":"tuning"}\n', pixels = 'selected source bytes', photoPixels = 'selected secondary photograph';
  await writeFile(manifestPath, manifest); await writeFile(sourcePath, pixels); await writeFile(photoPath, photoPixels);
  const sourceHash = createHash('sha256').update(pixels).digest('hex'), manifestHash = createHash('sha256').update(manifest).digest('hex');
  const photoHash = createHash('sha256').update(photoPixels).digest('hex');
  const fixture = {...picture, source: {id: 'input', split: 'tuning', path: sourcePath, manifestPath, sha256: sourceHash},
    photo: {id: 'photo', split: 'tuning', path: photoPath, manifestPath, sha256: photoHash}};
  const runs = shardEvidence(2, [fixture, {...fixture, id: 'test/second-source-contract'}]).map(run => structuredClone(run));
  for (const [index, run] of runs.entries()) {
    const source = {path: `/unavailable-bed-${index}/samples.rgba`, manifestPath: `/unavailable-bed-${index}/manifest.json`};
    const photo = {path: `/unavailable-bed-${index}/photo.rgba`, manifestPath: source.manifestPath};
    for (const row of run.rows) row.picture = {...row.picture, source: {...row.picture.source, ...source}, photo: {...row.picture.photo, ...photo}};
    run.spec.identities.inputs.files = [{path: source.path, sha256: sourceHash, bytes: pixels.length},
      {path: source.manifestPath, sha256: manifestHash, bytes: manifest.length}, {path: photo.path, sha256: photoHash, bytes: photoPixels.length}];
    run.summary.journalSha256 = journalIdentity(run.rows);
  }
  await rm(directory, {recursive: true});
  assert.equal(mergeShardRuns(runs, {judgeRows}).summary.unrun, 0);
  for (const index of [0, 1, 2]) {
    const changed = structuredClone(runs); changed[0].spec.identities.inputs.files[index].sha256 = '0'.repeat(64);
    assert.throws(() => mergeShardRuns(changed, {judgeRows}), /source bytes|planned input contract/);
  }
  const changed = structuredClone(runs);
  for (const row of changed[0].rows) row.picture.photo.sha256 = '0'.repeat(64);
  changed[0].spec.identities.inputs.files[2].sha256 = '0'.repeat(64);
  changed[0].summary.journalSha256 = journalIdentity(changed[0].rows);
  assert.throws(() => mergeShardRuns(changed, {judgeRows}), /planned input contract/, 'a rehashed journal cannot replace the frozen secondary photograph');
});

async function trackedPool(t,{ignoreTerm=false}={}) {
  const directory=await mkdtemp(join(tmpdir(),'jxl-laws-pool-'));
  await mkdir(join(directory,'dist'));
  await writeFile(join(directory,'package.json'),JSON.stringify({name:'rapier-jxl',version:'0.0.0-test',exports:{'.':'./dist/index.mjs'}}));
  await writeFile(join(directory,'dist/index.mjs'),`let calls=0;
    process.on('SIGTERM',()=>{${ignoreTerm?'':'setTimeout(()=>process.exit(0),80);'}});
    export async function encode(input,options) {
      if(options.effort===9)return new Promise(()=>{});
      return {bytes:Uint8Array.of(1),calls:++calls,pid:process.pid};
    }`);
  const children=new Map(),workers=[];let peak=0;
  const active=queue=>[...children].filter(([child,own])=>(queue===undefined||own===queue)&&child.exitCode===null&&child.signalCode===null);
  const perQueue=new Map();
  const pool=new HostPool(task=>{
    const worker=new Host({name:'node',command:process.execPath},{dir:directory},{});workers.push(worker);
    const observe=()=>{if(worker.child)children.set(worker.child,task.queue);peak=Math.max(peak,active().length);perQueue.set(task.queue,Math.max(perQueue.get(task.queue)??0,active(task.queue).length));};
    return {runtime:task.runtime,close:reason=>worker.close(reason),run:async(...args)=>{
      const pending=worker.run(...args);observe();const answer=await pending;observe();return answer;
    }};
  });
  t.after(async()=>{await pool.close();await Promise.all(workers.map(host=>host.close()));await rm(directory,{recursive:true,force:true});});
  const input={call:'encode',quality:null,effort:1,picture:{id:'made/flat/u8/square/1',kind:'synthetic',category:'flat',pattern:'flat',width:1,height:1,bitDepth:8,colorSpace:'srgb',seed:1}};
  const call=(queue,packageName,runtime='node',mode='direct')=>pool.run(queue,{queue,package:packageName,runtime:{name:runtime},mode},host=>host.run(input,mode,5_000));
  return {pool,children,workers,active,perQueue,input,directory,call,get peak(){return peak;}};
}

test('resident workers stay bounded across runtime changes and leave at family boundaries', {timeout:20_000}, async t=>{
  const tracked=await trackedPool(t),{pool,call,active,perQueue}=tracked;
  for(const runtime of ['node','deno','bun'])for(const packageName of ['candidate','published']) {
    const result=await call(0,packageName,runtime);assert.equal(result.status,'ok');assert.equal(result.record.calls,1);
    assert.ok(active(0).length<=2,'retired runtime exits before its replacement starts');
  }
  const reused=await call(0,'candidate','bun');assert.equal(reused.record.calls,2,'ordinary calls reuse their current worker');
  for(const packageName of ['candidate','published'])await call(1,packageName);
  assert.equal(active().length,4);
  await pool.closeQueue(0);assert.equal(active(0).length,0);assert.equal(active(1).length,2);
  assert.equal((await call(1,'candidate')).record.calls,2,'finishing another family cannot reset this queue');
  const next=await call(0,'candidate','bun');assert.equal(next.record.calls,1);assert.notEqual(next.record.pid,reused.record.pid);
  assert.ok([...perQueue.values()].every(n=>n<=2));assert.ok(tracked.peak<=4,'two queues retain at most four actual child processes');
  await pool.close();assert.equal(active().length,0);
});

test('fresh and warm isolate their process, and cancellation during retirement opens no replacement', {timeout:20_000}, async t=>{
  const tracked=await trackedPool(t),{pool,call,active}=tracked;
  const original=await call(0,'candidate');await call(0,'published');
  const fresh=await call(0,'candidate','node','fresh');
  assert.equal(fresh.record.calls,1);assert.notEqual(fresh.record.pid,original.record.pid);assert.equal(active().length,1);
  const warm=await call(0,'published','node','warm');
  assert.equal(warm.warmup.calls,10);assert.equal(warm.warmup.differentPictures,10);assert.equal(warm.record.calls,11);
  assert.equal(active().length,0,'isolated calls do not leave old or temporary workers resident');assert.ok(tracked.peak<=2);
  await call(0,'candidate');const created=tracked.workers.length;
  const pending=call(0,'candidate','deno'),closing=pool.close('cancel during runtime retirement');
  const result=await pending;await closing;
  assert.equal(result.status,'host-error');assert.equal(result.error.code,'JXL_LAWS_STOPPED');
  assert.equal(result.error.message,'cancel during runtime retirement');assert.equal(tracked.workers.length,created);
  assert.equal(active().length,0);
});

test('retirement waits for timed-out children and escalates a worker that ignores SIGTERM', {timeout:15_000}, async t=>{
  const tracked=await trackedPool(t,{ignoreTerm:true});
  const timeoutHost=new Host({name:'node',command:process.execPath},{dir:tracked.directory},{});tracked.workers.push(timeoutHost);
  const pending=timeoutHost.run({...tracked.input,effort:9},'direct',300),timedOutChild=timeoutHost.child;
  assert.equal((await pending).status,'timeout');await timeoutHost.close();
  assert.equal(timedOutChild.signalCode,'SIGKILL','a cleared child reference must not hide an unfinished timeout retirement');
  const stubborn=new Host({name:'node',command:process.execPath},{dir:tracked.directory},{});tracked.workers.push(stubborn);
  assert.equal((await stubborn.run(tracked.input,'direct',5_000)).status,'ok');
  const child=stubborn.child;await stubborn.close();assert.equal(child.signalCode,'SIGKILL');
});

test('stopping an active worker settles its pending row and ends its owned process', {timeout:15_000}, async t => {
  const directory=await mkdtemp(join(tmpdir(),'jxl-laws-stop-test-')),marker=join(directory,'entered');
  t.after(()=>rm(directory,{recursive:true,force:true}));
  await mkdir(join(directory,'dist'));
  await writeFile(join(directory,'package.json'),JSON.stringify({name:'rapier-jxl',version:'0.0.0-test',exports:{'.':'./dist/index.mjs'}}));
  await writeFile(join(directory,'dist/index.mjs'),
    `import {writeFileSync} from 'node:fs'; export async function encode() { writeFileSync(${JSON.stringify(marker)},String(process.pid)); return new Promise(()=>{}); }\n`);
  const host=new Host({name:'node',command:process.execPath},{dir:directory},{});
  t.after(()=>host.close());
  const pending=host.run({call:'encode',quality:null,effort:1,picture:{id:'made/flat/u8/square/1',kind:'synthetic',category:'flat',pattern:'flat',width:1,height:1,bitDepth:8,colorSpace:'srgb',seed:1}},'direct',10_000);
  let pid;
  for(let i=0;i<300&&!pid;i++){try{pid=Number(await readFile(marker,'utf8'));}catch{}if(!pid)await new Promise(resolve=>setTimeout(resolve,20));}
  assert.ok(pid,'the worker reached the deliberately pending public call');
  host.close('test interruption');
  const answer=await pending;
  assert.equal(answer.status,'host-error');assert.equal(answer.error.code,'JXL_LAWS_STOPPED');assert.equal(answer.error.message,'test interruption');
  let alive=true;
  for(let i=0;i<100&&alive;i++){try{process.kill(pid,0);}catch(error){if(error.code==='ESRCH')alive=false;else throw error;}if(alive)await new Promise(resolve=>setTimeout(resolve,10));}
  assert.equal(alive,false,'the owned worker does not outlive the stopped run');
});

test('repeated calls cannot inherit pixels an earlier encoder mutated', {timeout:15_000}, async t => {
  const directory=await mkdtemp(join(tmpdir(),'jxl-laws-input-owner-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  await mkdir(join(directory,'dist'));
  await writeFile(join(directory,'package.json'),JSON.stringify({name:'rapier-jxl',version:'0.0.0-test',exports:{'.':'./dist/index.mjs'}}));
  await writeFile(join(directory,'dist/index.mjs'),`export async function encode(picture) {
    const first=picture.data[0];picture.data.fill(0);return {bytes:Uint8Array.of(1),first};
  }`);
  const host=new Host({name:'node',command:process.execPath},{dir:directory},{});t.after(()=>host.close());
  const input={call:'encode',quality:null,effort:1,picture:{id:'made/flat/u8/square/1',kind:'synthetic',category:'flat',pattern:'flat',width:1,height:1,bitDepth:8,colorSpace:'srgb',seed:1}};
  const first=await host.run(input,'direct',10_000),second=await host.run(input,'direct',10_000);
  assert.equal(first.status,'ok');assert.equal(second.status,'ok');assert.equal(typeof first.record.first,'number');
  assert.equal(first.pictureSha256,second.pictureSha256);assert.equal(first.record.first,second.record.first);
});

test('animation retains independent reference samples when an encoder mutates caller frame storage', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'jxl-laws-mutation-test-'));
  t.after(() => rm(directory, {recursive: true, force: true}));
  await mkdir(join(directory, 'dist'));
  await writeFile(join(directory, 'package.json'), JSON.stringify({name: 'rapier-jxl', version: '0.0.0-test',
    exports: {'.': './dist/index.mjs', './animation': './dist/index.mjs'}}));
  await writeFile(join(directory, 'dist/index.mjs'), 'export async function encode(input) { for (const frame of input.frames) frame.data.fill(0); return {bytes: new Uint8Array([255, 10])}; }\n');
  const calls = await createCalls(directory);
  t.after(() => calls.close());
  const pixels = new Uint8Array([10, 20, 30, 255, 40, 50, 60, 255]);
  const result = await calls.run({call: 'animation', effort: 1,
    picture: {data: pixels, width: 2, height: 1, bitDepth: 8, colorSpace: 'srgb'}});
  assert.equal(result.status, 'ok');
  assert.deepEqual([...result.frames[0].data], [...pixels]);
  assert.equal(result.frames.length, 3);
  assert.ok(result.frames.every(frame => frame.data.some(sample => sample !== 0)));
  assert.notDeepEqual([...result.frames[1].data], [...result.frames[0].data]);
  assert.notDeepEqual([...result.frames[2].data], [...result.frames[0].data]);
});

test('resume retries a lost native proof through the worker while retaining malformed-output failures', {timeout: 45000}, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'jxl-laws-reference-retry-')), counter = join(directory, 'calls.jsonl'),
    marker = join(directory, 'interrupted-once'), native = join(directory, 'native.mjs'), out = join(directory, 'out'), mirror = join(directory, 'mirror');
  t.after(() => rm(directory, {recursive: true, force: true}));
  await mkdir(join(directory, 'dist'));
  await writeFile(join(directory, 'package.json'), JSON.stringify({name: 'rapier-jxl', version: '0.0.0-test',
    exports: {'.': './dist/index.mjs', './decode': './dist/decode.mjs'}}));
  await writeFile(join(directory, 'dist/index.mjs'), `import {appendFileSync} from 'node:fs';
    export function encode(picture, options) {
      const lossy = options.fidelity !== 'exact';
      appendFileSync(${JSON.stringify(counter)}, JSON.stringify({effort: options.effort, lossy}) + '\\n');
      return {bytes: Uint8Array.of(options.effort === 2 ? 2 : lossy ? 1 : 0, ...picture.data)};
    }`);
  await writeFile(join(directory, 'dist/decode.mjs'), `export function decode(bytes) {
    const frame = {width: 1, height: 1, data: bytes.slice(1), bitDepth: 8, format: 'uint8'};
    return {...frame, frames: [frame]};
  }`);
  await writeFile(native, `#!${process.execPath}\nimport {existsSync, readFileSync, writeFileSync} from 'node:fs';
    if (process.argv.length === 2) { console.log('Usage: fake native control'); process.exit(1); }
    if (process.argv[2] === '--version') { console.log('djxl v${TEST_NATIVE_VERSION}'); process.exit(0); }
    const bytes = readFileSync(process.argv[2]);
    if (bytes[0] === 1 && !existsSync(${JSON.stringify(marker)})) {
      writeFileSync(${JSON.stringify(marker)}, 'reference process lost'); process.kill(process.pid, 'SIGKILL');
    }
    writeFileSync(process.argv[3], bytes[0] === 2 ? Buffer.from('malformed output') :
      Buffer.concat([Buffer.from('P7\\nWIDTH 1\\nHEIGHT 1\\nDEPTH 4\\nMAXVAL 255\\nENDHDR\\n'), bytes.subarray(1)]));
  `, {mode: 0o700});
  const entry = await mirrorLawTool(mirror);
  await writeFixturePin(mirror, {djxl: native, ssimulacra2: native});
  const command = [entry, '--package', directory,
    '--case', 'made/flat/u8/square/1', '--call', 'encode', '--qualities', '0.9', '--efforts', '1,2',
    '--runtimes', 'node', '--modes', 'direct', '--seconds', '30', '--out', out];
  const env = {...process.env, JXL_PACKAGE: directory, JXL_BASELINE: '', JXL_BASELINE_TARBALL: '',
    PATH: directory + delimiter + (process.env.PATH ?? ''), JXL_DJXL: 'native.mjs', JXL_SSIMULACRA2: 'native.mjs'};
  const invoke = async resume => {
    try { await promisify(execFile)(process.execPath, [...command, ...(resume ? ['--resume'] : [])], {env, timeout: 20000, maxBuffer: 1024 * 1024}); }
    catch (error) { assert.equal(error.code, 1, error.stderr || error.message); }
    const summary = JSON.parse(await readFile(join(out, 'summary.json'), 'utf8'));
    const rows = (await readFile(join(out, 'rows.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line));
    assert.equal(summary.completed, 4); assert.equal(summary.unrun, 0);
    return {summary, rows};
  };
  const first = await invoke(false), lost = first.rows.find(r => r.effort === 1 && r.quality !== null);
  assert.equal(lost.status, 'ok', 'the public call produced bytes before its independent proof was interrupted');
  assert.equal(lost.oracle.infrastructure, true); assert.equal(lost.infrastructure, true);
  assert.equal(lost.oracle.fileSound, null); assert.equal(lost.oracle.decoderParity.status, 'unverified');
  assert.ok(first.summary.incomplete.some(f => f.law === 'reference' && f.row === lost.id));
  assert.ok(first.summary.incomplete.some(f => f.law === 'decoder-parity' && f.row === lost.id));
  assert.ok(!first.summary.failures.some(f => f.row === lost.id));
  for (const malformed of first.rows.filter(r => r.effort === 2)) {
    assert.equal(malformed.oracle.fileSound, false); assert.notEqual(malformed.infrastructure, true);
    assert.ok(first.summary.failures.some(f => f.law === 'decoded-file' && f.row === malformed.id));
  }
  const journalPath = join(out, 'rows.jsonl');
  await writeFile(journalPath, await readFile(journalPath, 'utf8') + '{"task":');
  const second = await invoke(true), retried = second.rows.find(r => r.task === lost.task);
  assert.equal(retried.oracle.fileSound, true); assert.equal(retried.oracle.decoderParity.status, 'pass');
  assert.notEqual(retried.infrastructure, true); assert.ok(!second.summary.incomplete.some(f => f.row === lost.id));
  const calls = (await readFile(counter, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  assert.equal(calls.length, 5, 'four original calls plus exactly one explicitly marked infrastructure retry');
  assert.equal(calls.filter(call => call.effort === 1 && call.lossy).length, 2);
  assert.equal(calls.filter(call => call.effort === 2).length, 2, 'complete malformed native output remains a recorded failure');
  assert.deepEqual(second.rows.filter(r => r.effort === 2), first.rows.filter(r => r.effort === 2));
});

const containerNames = ['gain-map', 'gain-map-color', 'gain-map-icc', 'gain-map-color-icc-extended'];
function containerEvidence(statuses = containerNames.map(() => 'pass'), errors = []) {
  const completedVariants = statuses.filter(status => status !== 'unverified').length,
    complete = completedVariants === 4 && !errors.some(error => error.status === 'unverified');
  return {scope: 'source-container-fixture/native-parser', plannedVariants: 4, completedVariants, complete,
    status: !complete ? 'unverified' : statuses.includes('fail') || errors.length ? 'fail' : 'pass',
    variants: containerNames.map((name, i) => ({name, status: statuses[i]})), errors};
}

test('only a full night selects supplemental source authoring, and budget or cancellation cannot certify it', async () => {
  for (const options of [{tier: 'quick'}, {tier: 'medium'}, {tier: 'night', case: 'made/flat/u8/square/1'}]) {
    assert.equal(selectsContainerInfo(options), false);
    assert.equal(await prepareSupplemental(options, {}, {entry: '/this/unselected/module/must/not/be/read.mjs'}), null);
  }
  assert.equal(selectsContainerInfo({tier: 'night'}), true);
  let calls = 0;
  const selected = {name: 'container-info', scope: 'source-container-fixture/native-parser', variants: containerNames, preflight: [],
    native: {djxl: {path: '/fake/djxl'}, jxlinfo: {path: '/fake/jxlinfo'}}, identity: {sha256: 'selected'},
    repro: 'node repo/tools/jxl-laws/container-info.mjs', run: async () => { calls++; return containerEvidence(); }};
  for (const settings of [{deadline: performance.now() - 1}, {deadline: performance.now() + 1000, signal: AbortSignal.abort(new Error('already stopped'))}]) {
    const result = await executeSupplemental(selected, settings);
    assert.equal(result.planned, 1); assert.equal(result.attempted, 0); assert.equal(result.completed, 0); assert.equal(result.unrun, 1);
    assert.ok(supplementalFindings(result).incomplete.length); assert.equal(calls, 0);
  }
  const pass = await executeSupplemental(selected, {deadline: performance.now() + 1000});
  assert.equal(pass.completed, 1); assert.equal(pass.attempted, 1); assert.equal(pass.unrun, 0); assert.equal(calls, 1);
  assert.deepEqual(supplementalFindings(pass), {failures: [], incomplete: []});
  const unavailable = await executeSupplemental({...selected, preflight: [{status: 'unverified', stage: 'native-identity', reason: 'wrong inspector pin'}]},
    {deadline: performance.now() + 1000, previous: pass});
  assert.equal(unavailable.completed, 0); assert.equal(calls, 1, 'cached proof cannot bypass failed reference preflight');
  const late = await executeSupplemental({...selected, run: async ({signal}) => {
    await new Promise(resolve => signal.addEventListener('abort', resolve, {once: true}));
    return containerEvidence();
  }}, {deadline: performance.now() + 20});
  assert.equal(late.attempted, 1); assert.equal(late.completed, 0); assert.equal(late.unrun, 0);
  assert.ok(supplementalFindings(late).incomplete.some(finding => finding.stage === 'budget'));
  const aborted = new AbortController();
  const pending = executeSupplemental({...selected, run: async ({signal}) => {
    await new Promise(resolve => signal.addEventListener('abort', resolve, {once: true}));
    return containerEvidence(containerNames.map(() => 'unverified'), [{status: 'unverified', stage: 'native-reading', reason: 'interrupted'}]);
  }}, {deadline: performance.now() + 1000, signal: aborted.signal});
  aborted.abort(new Error('stop active check'));
  assert.equal((await pending).completed, 0);
});

test('supplemental mixed and malformed evidence retains hard errors without labeling a published package', async () => {
  const selected = {name: 'container-info', scope: 'source-container-fixture/native-parser', variants: containerNames, preflight: [],
    native: {djxl: {path: '/fake/djxl'}, jxlinfo: {path: '/fake/jxlinfo'}}, identity: {}, repro: 'node repo/tools/jxl-laws/container-info.mjs'};
  const hard = {status: 'fail', stage: 'native-fields', variant: containerNames[0], reason: 'wrong gain-map length'};
  const mixed = containerEvidence(['fail', 'unverified', 'pass', 'pass'], [hard, {status: 'unverified', stage: 'native-reading', variant: containerNames[1], reason: 'terminated'}]);
  const result = await executeSupplemental({...selected, run: async () => mixed}, {deadline: performance.now() + 1000});
  const judged = supplementalFindings(result);
  assert.equal(result.completed, 0); assert.equal(judged.failures.length, 1); assert.equal(judged.incomplete.length, 1);
  assert.equal(judged.failures[0].owner, 'IN5'); assert.equal(judged.failures[0].package, 'source-fixture');
  assert.equal(judged.failures[0].repro, selected.repro); assert.equal(judged.failures[0].call, undefined);
  assert.equal(exitFor({...judged, unrun: 0}), 1, 'a mixed supplemental result retains its hard failure');
  const rendered = failureTable({tier: 'night', failures: judged.failures});
  assert.match(rendered, /source container fixture/); assert.doesNotMatch(rendered, /npm 8\.3\.5/);
  const deferred = await executeSupplemental({...selected, run: async () => assert.fail('No retry fits the expired tier')},
    {deadline: performance.now() - 1, previous: result});
  assert.equal(deferred.attempts, 1); assert.equal(deferred.attempted, 1); assert.equal(deferred.unrun, 0);
  assert.equal(deferred.checks[0].completedVariants, 3); assert.equal(supplementalFindings(deferred).failures.length, 1);
  for (const malformed of [undefined, {...containerEvidence(), variants: []}, {...containerEvidence(), variants: [null]},
    {...containerEvidence(['fail', 'pass', 'pass', 'pass'], [hard]), completedVariants: 3}, {...containerEvidence(), errors: {}}]) {
    const refused = await executeSupplemental({...selected, run: async () => malformed}, {deadline: performance.now() + 1000});
    assert.equal(refused.completed, 0); assert.ok(supplementalFindings(refused).incomplete.length);
    if (malformed?.errors?.includes?.(hard)) assert.equal(supplementalFindings(refused).failures.length, 1);
  }
});

test('full-night CLI keeps one supplemental result separate, preflights its pin, and binds its own resume identity', {timeout: 90000}, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'jxl-laws-supplemental-cli-')), mirror = join(directory, 'mirror'), pkg = join(directory, 'package'),
    native = join(directory, 'native.mjs'), inspector = join(directory, 'jxlinfo'), marker = join(directory, 'worker.pid'), checkLog = join(directory, 'checks.log');
  t.after(() => rm(directory, {recursive: true, force: true}));
  const entry = await mirrorLawTool(mirror);
  await mkdir(join(pkg, 'dist'), {recursive: true});
  await writeFile(join(pkg, 'package.json'), JSON.stringify({name: 'rapier-jxl', version: '0.0.0-test', exports: {'.': './dist/index.mjs'}}));
  await writeFile(join(pkg, 'dist/index.mjs'), `import {writeFileSync} from 'node:fs'; export function encode(picture) {
    writeFileSync(${JSON.stringify(marker)}, String(process.pid));
    return {bytes: Buffer.from(JSON.stringify({width: picture.width, height: picture.height, data: [...picture.data]}))};
  }`);
  await writeFile(native, `#!${process.execPath}\nimport {readFileSync, writeFileSync} from 'node:fs';
    if (process.argv.length === 2) { console.log('Usage: fake native control'); process.exit(1); }
    if (process.argv[2] === '--version') { console.log('djxl v${TEST_NATIVE_VERSION}'); process.exit(0); }
    const image = JSON.parse(readFileSync(process.argv[2], 'utf8'));
    writeFileSync(process.argv[3], Buffer.concat([Buffer.from('P7\\nWIDTH ' + image.width + '\\nHEIGHT ' + image.height + '\\nDEPTH 4\\nMAXVAL 255\\nENDHDR\\n'), Buffer.from(image.data)]));
  `, {mode: 0o700});
  const inspectorBytes = '#!/bin/sh\nexit 0\n'; await writeFile(inspector, inspectorBytes, {mode: 0o700});
  await writeFixturePin(mirror, {djxl: native, ssimulacra2: native, jxlinfo: inspector});
  const selectedEntry = join(mirror, 'repo/tools/jxl-laws/container-info.mjs');
  await writeFile(selectedEntry, `import {readFileSync, appendFileSync} from 'node:fs';
    export const CONTAINER_INFO_SCOPE = 'source-container-fixture/native-parser';
    export const CONTAINER_INFO_VARIANTS = ${JSON.stringify(containerNames)};
    export const JXLINFO_SHA256 = '${createHash('sha256').update(inspectorBytes).digest('hex')}';
    export async function checkContainerInfo({signal}) {
      if (signal.aborted) throw signal.reason;
      const pid = Number(readFileSync(${JSON.stringify(marker)}, 'utf8'));
      try { process.kill(pid, 0); throw new Error('Matrix worker still resident when supplemental check started'); }
      catch (error) { if (error.code !== 'ESRCH') throw error; }
      const mode = process.env.JXL_FAKE_CHECK; appendFileSync(${JSON.stringify(checkLog)}, mode + '\\n');
      const statuses = mode === 'mixed' ? ['fail', 'unverified', 'pass', 'pass'] : mode === 'fail' ? ['fail', 'pass', 'pass', 'pass'] : ['pass', 'pass', 'pass', 'pass'];
      const errors = mode === 'mixed' || mode === 'fail' ? [{status: 'fail', stage: 'native-fields', variant: CONTAINER_INFO_VARIANTS[0], reason: 'wrong gain-map length'}] : [];
      if (mode === 'mixed') errors.push({status: 'unverified', stage: 'native-reading', variant: CONTAINER_INFO_VARIANTS[1], reason: 'reference terminated'});
      return {scope: CONTAINER_INFO_SCOPE, status: mode === 'mixed' ? 'unverified' : mode === 'fail' ? 'fail' : 'pass',
        complete: mode !== 'mixed', plannedVariants: 4, completedVariants: mode === 'mixed' ? 3 : 4,
        variants: CONTAINER_INFO_VARIANTS.map((name, i) => ({name, status: statuses[i]})), errors};
    }
  `);
  const base = [entry, '--tier', 'night', '--package', pkg, '--call', 'encode', '--qualities', 'exact', '--efforts', '1',
    '--runtimes', 'node', '--modes', 'direct', '--shards', '1000000', '--shard', '0', '--seconds', '30'];
  const env = {...process.env, JXL_PACKAGE: pkg, JXL_BASELINE: '', JXL_BASELINE_TARBALL: '', JXL_DJXL: native, JXL_SSIMULACRA2: native, JXL_JXLINFO: inspector};
  const invoke = async (name, {extra = [], environment = {}, resume = false, code = 2} = {}) => {
    const out = join(directory, name);
    try { await promisify(execFile)(process.execPath, [...base, ...extra, '--out', out, ...(resume ? ['--resume'] : [])],
      {env: {...env, JXL_FAKE_CHECK: name, ...environment}, timeout: 20000, maxBuffer: 1024 * 1024}); assert.equal(code, 0); }
    catch (error) { assert.equal(error.code, code, error.stderr || error.message); }
    return {out, summary: JSON.parse(await readFile(join(out, 'summary.json'), 'utf8')), run: JSON.parse(await readFile(join(out, 'run.json'), 'utf8'))};
  };
  for (const mode of ['pass', 'fail', 'mixed']) {
    const {summary, run} = await invoke(mode, {code: mode === 'pass' ? 2 : 1});
    assert.equal(summary.planned, 1); assert.equal(summary.completed, 1); assert.equal(summary.unrun, 0);
    assert.equal(summary.ok, 1); assert.equal(summary.supplemental.planned, 1); assert.equal(summary.supplemental.attempted, 1);
    assert.equal(summary.supplemental.checks.length, 1); assert.equal(summary.supplemental.completed, mode === 'mixed' ? 0 : 1);
    assert.equal(summary.supplemental.checks[0].status, mode === 'mixed' ? 'unverified' : mode);
    assert.ok(run.identities.supplemental['container-info'].complete); assert.equal(run.identities.native.jxlinfo.path, inspector);
    const failures = summary.failures.filter(finding => finding.law === 'container-info');
    assert.equal(failures.length, mode === 'pass' ? 0 : 1);
    if (failures.length) { assert.equal(failures[0].owner, 'IN5'); assert.match(failures[0].repro, /container-info\.mjs$/); assert.doesNotMatch(failures[0].repro, /--call/); }
    if (mode === 'mixed') assert.ok(summary.incomplete.some(finding => finding.law === 'container-info'));
  }
  assert.deepEqual((await readFile(checkLog, 'utf8')).trim().split('\n'), ['pass', 'fail', 'mixed']);
  const retained = await invoke('fail', {resume: true, environment: {JXL_FAKE_CHECK: 'pass'}, code: 1});
  assert.equal(retained.summary.supplemental.reused, true); assert.equal(retained.summary.supplemental.attempts, 1);
  assert.equal(retained.summary.supplemental.checks[0].status, 'fail');
  assert.deepEqual((await readFile(checkLog, 'utf8')).trim().split('\n'), ['pass', 'fail', 'mixed'], 'a complete hard result is retained without re-execution');
  const retried = await invoke('mixed', {resume: true, environment: {JXL_FAKE_CHECK: 'pass'}, code: 1});
  assert.equal(retried.summary.completed, 1); assert.equal(retried.summary.supplemental.completed, 1);
  assert.equal(retried.summary.supplemental.attempts, 2); assert.equal(retried.summary.supplemental.checks[0].status, 'fail');
  assert.ok(retried.summary.failures.some(finding => finding.law === 'container-info' && finding.retainedFromPreviousAttempt));
  const expectedChecks = ['pass', 'fail', 'mixed', 'pass'];
  assert.deepEqual((await readFile(checkLog, 'utf8')).trim().split('\n'), expectedChecks);
  const wrong = await invoke('wrong-pin', {environment: {JXL_JXLINFO: native}});
  assert.equal(wrong.summary.completed, 0); assert.equal(wrong.summary.unrun, 1); assert.equal(wrong.summary.supplemental.unrun, 1);
  assert.ok(wrong.summary.incomplete.some(finding => finding.stage === 'native-identity'));
  const missing = await invoke('missing-info', {environment: {JXL_JXLINFO: join(directory, 'absent')}});
  assert.equal(missing.summary.supplemental.unrun, 1); assert.equal(missing.summary.completed, 0);
  const budget = await invoke('budget', {extra: ['--seconds', '0.000001']});
  assert.equal(budget.summary.completed, 0); assert.equal(budget.summary.supplemental.attempted, 0); assert.equal(budget.summary.supplemental.unrun, 1);
  const quick = await invoke('quick', {extra: ['--tier', 'quick'], environment: {JXL_JXLINFO: join(directory, 'absent')}});
  assert.equal(quick.summary.completed, 1); assert.equal(Object.hasOwn(quick.summary, 'supplemental'), false);
  assert.equal(Object.hasOwn(quick.run.identities, 'supplemental'), false); assert.equal(Object.hasOwn(quick.run.identities.native, 'jxlinfo'), false);
  assert.deepEqual((await readFile(checkLog, 'utf8')).trim().split('\n'), expectedChecks);
  await promisify(execFile)(process.execPath, [entry, '--table', join(directory, 'fail')], {env, timeout: 10000});
  const retainedFinding = JSON.parse(await readFile(join(directory, 'fail/summary.json'), 'utf8')).failures.find(finding => finding.law === 'container-info');
  assert.equal(retainedFinding.owner, 'IN5'); assert.match(retainedFinding.repro, /container-info\.mjs$/); assert.doesNotMatch(retainedFinding.repro, /--call/);
  const core = toolIdentity(entry); await writeFile(selectedEntry, (await readFile(selectedEntry, 'utf8')) + '\n// changed selected closure\n');
  assert.equal(toolIdentity(entry).sha256, core.sha256, 'selected source authoring is outside core identity');
  await assert.rejects(promisify(execFile)(process.execPath, [...base, '--out', join(directory, 'pass'), '--resume'], {env, timeout: 20000}),
    error => error.code === 2 && /Cannot resume:/.test(error.stderr));
});

const attributionSourceRef = 'c5c47110304625c0c1f48513e68bbfea5235d7c8';
const attributionCases = [
  {id: 'low-effort-exact-fallback-without-same-effort-ceiling', fixture: 'development/mdn/crop/square/1024', law: 'lossy-exact', call: 'encode', quality: 0.9, efforts: [4, 5]},
  {id: 'whole-photo-crops-use-unpadded-whole-look', fixture: 'made/two-120-row-photo-bands/320x240', law: 'look', call: 'capture-complete', quality: 0.8, efforts: [7, 8, 9]},
];
const attributionFinding = (spec, effort, changes = {}) => ({package: 'candidate', runtime: 'node', mode: 'direct',
  fixture: spec.fixture, law: spec.law, call: spec.call, quality: spec.quality, effort,
  row: [spec.fixture, spec.call, spec.quality, 'e' + effort].join('|'), ...changes});

async function attributionTable(t, findings, sourceRef = attributionSourceRef) {
  const directory = await mkdtemp(join(tmpdir(), 'jxl-laws-attribution-'));
  t.after(() => rm(directory, {recursive: true, force: true}));
  const causes = fileURLToPath(new URL('../../handover/returns/jobs/as68/causes.json', import.meta.url));
  const summary = {tier: 'medium', candidate: {label: 'attribution control'},
    options: {...(sourceRef !== null && {'source-ref': sourceRef})}, failures: findings,
    diagnostics: [], corrections: [], incomplete: [], completed: findings.length, planned: findings.length,
    ok: findings.length, unrun: 0, elapsedSeconds: 0, exitCode: 1};
  await writeFile(join(directory, 'summary.json'), JSON.stringify(summary));
  await promisify(execFile)(process.execPath, [fileURLToPath(new URL('./jxl-laws.mjs', import.meta.url)),
    '--table', directory, '--causes', causes], {timeout: 10000, maxBuffer: 1024 * 1024,
    env: {...process.env, JXL_PACKAGE: '', JXL_BASELINE: '', JXL_BASELINE_TARBALL: '', JXL_DJXL: '', JXL_SSIMULACRA2: ''}});
  const result = JSON.parse(await readFile(join(directory, 'summary.json'), 'utf8'));
  const jsonl = (await readFile(join(directory, 'failures.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse);
  assert.deepEqual(jsonl, result.failures, 'saved table and JSONL must carry the same scoped attribution');
  return result.failures;
}

test('cause attribution binds the two c5 diagnoses to Node and replaces the old MDN first match', async t => {
  const rules = JSON.parse(await readFile(new URL('../../handover/returns/jobs/as68/causes.json', import.meta.url), 'utf8'));
  for (const spec of attributionCases) {
    const selected = rules.filter(rule => rule.sourceRef === attributionSourceRef && rule.fixture === '^' + spec.fixture + '$' &&
      rule.law === spec.law && rule.package === 'candidate' && rule.call === spec.call && rule.mode === 'direct');
    assert.equal(selected.length, 1, 'an earlier broader rule must not shadow the scoped rule');
    assert.equal(selected[0].runtime, 'node'); assert.deepEqual(selected[0].efforts, spec.efforts);
  }
  const findings = [], expected = [];
  for (const spec of attributionCases) for (const effort of spec.efforts) for (const runtime of ['node', 'deno', 'bun', undefined]) {
    findings.push(attributionFinding(spec, effort, {runtime}));
    expected.push(runtime === 'node' ? spec.id : null);
  }
  const actual = await attributionTable(t, findings);
  assert.deepEqual(actual.map(finding => finding.cause?.id ?? null), expected);
  assert.equal(actual.filter(finding => finding.cause).length, 5);
  assert.ok(actual.filter(finding => finding.cause).every(finding => finding.owner === 'IN3S'));
});

test('cause attribution preserves revision, law, fixture, call, quality, effort and mode boundaries', async t => {
  const findings = [];
  for (const spec of attributionCases) {
    const effort = spec.efforts[0];
    for (const changes of [
      {package: 'published'}, {law: 'decoder-parity'}, {call: spec.call === 'encode' ? 'capture-complete' : 'capture'},
      {mode: 'resumable'}, {mode: 'warm'}, {quality: 0.95}, {effort: spec.efforts[0] - 1},
      {effort: spec.efforts.at(-1) + 1}, {fixture: 'prefix/' + spec.fixture}, {fixture: spec.fixture + '/suffix'},
    ]) findings.push(attributionFinding(spec, effort, changes));
  }
  assert.ok((await attributionTable(t, findings)).every(finding => finding.cause === null));
  const positiveShapes = attributionCases.map(spec => attributionFinding(spec, spec.efforts[0]));
  for (const sourceRef of ['another-source-revision', 'c5c4711030', null])
    assert.ok((await attributionTable(t, positiveShapes, sourceRef)).every(finding => finding.cause === null));
});
