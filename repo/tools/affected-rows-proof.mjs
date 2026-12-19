// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {affectedRows} from './affected-rows.mjs';

const temp = mkdtempSync(join(tmpdir(), 'rapier-affected-proof-'));
const repoRoot = join(temp, 'repo');
const git = (...args) => execFileSync('git', ['-C', temp, ...args], {encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']}).trim();
const put = (path, text) => { const target = join(temp, path); mkdirSync(dirname(target), {recursive: true}); writeFileSync(target, text); };
const commit = () => { git('add', '.'); git('-c', 'user.name=Verification', '-c', 'user.email=verification@localhost', 'commit', '-qm', 'Committed dependency fixture'); return git('rev-parse', 'HEAD'); };
const hostEnvironment = {'host-lockflag': 'RAPIER_WITNESS_LOCKED', 'host-lockpath': 'RAPIER_WITNESS_LOCK', 'host-tempdir': 'TMPDIR'};
const originalEnvironment = new Map(Object.values(hostEnvironment).map(key => [key, process.env[key]]));
for (const key of originalEnvironment.keys()) delete process.env[key];
const names = ['editor', 'kernel', 'door', 'draw', 'notes', 'exports', 'transitive', 'runtime', 'dynamic', 'page', 'frozen', 'conditional', 'frozen-reassigned', 'frozen-shadowed', ...Object.keys(hostEnvironment)];
const registry = rows => 'export const VERIFICATION = {source: ' + JSON.stringify(rows) + '};\nexport const WITNESSES = Object.values(VERIFICATION).flat().sort();\n';
const owner = value => 'export const value = ' + JSON.stringify(value) + ';\n';
const imported = path => 'import {value} from ' + JSON.stringify(path) + ';\nexport default (_, t) => value === "kept" ? t.pass() : t.fail("source changed");\n';
let lastExecution;
const run = (rows, environment = {}) => {
  const program = 'const {runNodeWitnesses}=await import(' + JSON.stringify(pathToFileURL(join(repoRoot, 'tools/witness-node.mjs')).href) + ');const result=await runNodeWitnesses(' + JSON.stringify(rows) + ',{jobs:2,quiet:true,repoRoot:' + JSON.stringify(repoRoot) + '});console.log(JSON.stringify(result));';
  lastExecution = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', program], {cwd: repoRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: {...process.env, ...environment}}));
  return lastExecution.rows.filter(row => !['pass', 'inapplicable'].includes(row.verdict)).map(row => row.name);
};

try {
  git('init', '-q');
  for (const name of ['witness-node.mjs', 'witness-node-meta.mjs', 'witness-lock.mjs']) put('repo/tools/' + name, readFileSync(new URL(name, import.meta.url), 'utf8'));
  put('repo/agent/vendor/acorn.mjs', readFileSync(new URL('../agent/vendor/acorn.mjs', import.meta.url), 'utf8'));
  put('repo/tools/verification.mjs', registry(names));
  for (const name of names.slice(0, 6)) {
    put('repo/' + name + '/owner.mjs', owner('kept'));
    put('repo/tools/witnesses/' + name + '.mjs', imported('../../' + name + '/owner.mjs'));
  }
  put('repo/kernel/deep.mjs', owner('kept'));
  put('repo/kernel/bridge.mjs', 'export {value} from "./deep.mjs";\n');
  put('repo/tools/witnesses/transitive.mjs', imported('../../kernel/bridge.mjs'));
  put('repo/fixtures/source.txt', 'kept');
  put('repo/tools/witnesses/runtime.mjs', 'import {readFileSync as read} from "node:fs";\nimport {resolve, dirname} from "node:path";\nimport {fileURLToPath} from "node:url";\nconst root=resolve(dirname(fileURLToPath(import.meta.url)),"../..");\nexport default(_,t)=>read(resolve(root,"fixtures/source.txt"),"utf8")==="kept"?t.pass():t.fail();\n');
  put('repo/fixtures/dynamic.txt', 'kept');
  put('repo/tools/witnesses/dynamic.mjs', 'import {readFileSync} from "node:fs";\nconst read=readFileSync;\nexport default(_,t)=>read(new URL("../../fixtures/dynamic.txt",import.meta.url),"utf8")==="kept"?t.pass():t.fail();\n');
  put('repo/rapier.html', 'kept');
  put('repo/tools/witnesses/page.mjs', 'import {readFileSync} from "node:fs";\nexport default(_,t)=>readFileSync(new URL("../../rapier.html",import.meta.url),"utf8")==="kept"?t.pass():t.fail();\n');
  put('repo/fixtures/frozen-a.txt', 'kept'); put('repo/fixtures/frozen-b.txt', 'kept');
  put('repo/tools/witnesses/frozen.mjs', 'import {readFileSync} from "node:fs";\nconst paths=Object.freeze([Object.freeze({id:"frozen-a"}),Object.freeze({id:"frozen-b"})]);\nexport default(_,t)=>paths.map(item=>readFileSync(new URL("../../fixtures/"+item.id+".txt",import.meta.url),"utf8")).every(value=>value==="kept")?t.pass():t.fail();\n');
  put('repo/fixtures/alternate.txt', 'kept');
  put('repo/tools/witnesses/conditional.mjs', 'import {readFileSync} from "node:fs";\nconst question=()=>false; const chosen=()=>new URL("../../fixtures/source.txt",import.meta.url);\nconst path=question()?undefined:chosen();\nexport default(_,t)=>readFileSync(path||new URL("../../fixtures/alternate.txt",import.meta.url),"utf8")==="kept"?t.pass():t.fail();\n');
  put('repo/tools/witnesses/frozen-reassigned.mjs', 'import {readFileSync} from "node:fs";\nconst paths=Object.freeze([Object.freeze({id:"frozen-a"})]);\nexport default(_,t)=>paths.map(item=>{item={id:"source"};return readFileSync(new URL("../../fixtures/"+item.id+".txt",import.meta.url),"utf8");}).every(value=>value==="kept")?t.pass():t.fail();\n');
  put('repo/tools/witnesses/frozen-shadowed.mjs', 'import {readFileSync} from "node:fs";\nconst paths=Object.freeze([Object.freeze({id:"frozen-a"})]);\nexport default(_,t)=>paths.map(item=>{ { const item={id:"source"};return readFileSync(new URL("../../fixtures/"+item.id+".txt",import.meta.url),"utf8");}}).every(value=>value==="kept")?t.pass():t.fail();\n');
  for (const [name, key] of Object.entries(hostEnvironment)) put('repo/tools/witnesses/' + name + '.mjs',
    'import {readFileSync} from "node:fs";\nconst file=process.env[' + JSON.stringify(key) + ']?"source":"alternate";\nexport default(_,t)=>readFileSync(new URL("../../fixtures/"+file+".txt",import.meta.url),"utf8")==="kept"?t.pass():t.fail();\n');
  const base = commit();
  assert.deepEqual(run(names), [], 'The complete fixture must pass before faults');
  const baselineRows = lastExecution.rows, cells = [];
  async function fault(label, mutate, expected, check = () => {}, environment = {}) {
    git('reset', '--hard', base);
    mutate(); const head = commit();
    const selection = await affectedRows({repoRoot, base, head});
    const failed = run(names, environment), fullRows = lastExecution.rows;
    const affectedFailed = run(selection.selected, environment), affectedExecutionRows = lastExecution.rows;
    assert(failed.includes(expected), label + ': fault did not reach its witness');
    assert.deepEqual(failed.filter(name => !selection.selected.includes(name)), [], label + ': selector missed a full-run failure');
    assert.deepEqual(failed.filter(name => !affectedFailed.includes(name)), [], label + ': selected execution did not catch the fault');
    check(selection);
    cells.push({label, fullFailures: failed, affectedFailures: affectedFailed, fullRows, affectedRows: affectedExecutionRows, selected: selection.selected.length, total: names.length});
  }
  for (const name of names.slice(0, 6)) await fault(name + ' owner', () => put('repo/' + name + '/owner.mjs', owner('changed')), name,
    selection => assert(!selection.selected.includes(name === 'editor' ? 'kernel' : 'editor'), 'An unrelated closed graph should be skipped'));
  await fault('transitive re-export', () => put('repo/kernel/deep.mjs', owner('changed')), 'transitive');
  await fault('runtime data bytes', () => put('repo/fixtures/source.txt', 'changed'), 'runtime');
  await fault('unknown branch versus undefined', () => put('repo/fixtures/source.txt', 'changed'), 'conditional');
  await fault('reassigned frozen iterator parameter', () => put('repo/fixtures/source.txt', 'changed'), 'frozen-reassigned');
  await fault('shadowed frozen iterator parameter', () => put('repo/fixtures/source.txt', 'changed'), 'frozen-shadowed');
  for (const [name, key] of Object.entries(hostEnvironment)) await fault('host-managed environment ' + key,
    () => put('repo/fixtures/source.txt', 'changed'), name,
    selection => assert(selection.rows.find(row => row.name === name).uncertainty.length > 0));
  await fault('escaped filesystem alias', () => put('repo/fixtures/dynamic.txt', 'changed'), 'dynamic');
  await fault('built page bytes', () => put('repo/rapier.html', 'changed'), 'page', selection => assert(selection.rows.find(row => row.name === 'page').profiles.includes('full')));
  await fault('frozen finite path iteration', () => put('repo/fixtures/frozen-b.txt', 'changed'), 'frozen', selection => {
    assert(selection.rows.find(row => row.name === 'frozen').dependencies.includes('repo/fixtures/frozen-b.txt'));
    assert(!selection.selected.includes('editor'));
  });
  await fault('deleted imported source', () => rmSync(join(repoRoot, 'editor/owner.mjs')), 'editor', selection => assert.equal(selection.selected.length, names.length));
  await fault('unparseable imported source', () => put('repo/editor/owner.mjs', 'export const value = ;\n'), 'editor', selection => assert.equal(selection.selected.length, names.length));
  git('reset', '--hard', base);
  put('repo/unknown-input.txt', 'unaccounted-for');
  let head = commit(), selection = await affectedRows({repoRoot, base, head});
  assert.equal(selection.selected.length, names.length, 'An unknown changed input must select every row');
  git('reset', '--hard', base);
  selection = await affectedRows({repoRoot, base: 'missing-base-reference', head: base});
  assert.equal(selection.selected.length, names.length, 'An unknown base must select every row');
  selection = await affectedRows({repoRoot, base, head: base, knownFailures: ['editor']});
  assert(selection.selected.includes('editor'), 'An unchanged previous failure must run again');
  git('reset', '--hard', base);
  put('repo/tools/witnesses/editor.mjs', imported('../../kernel/owner.mjs'));
  head = commit(); selection = await affectedRows({repoRoot, base, head});
  assert(selection.rows.find(row => row.name === 'editor').dependencies.includes('repo/editor/owner.mjs'));
  assert(selection.rows.find(row => row.name === 'editor').dependencies.includes('repo/kernel/owner.mjs'));
  const committed = await affectedRows({repoRoot, base, head});
  put('repo/kernel/owner.mjs', owner('uncommitted'));
  assert.deepEqual(await affectedRows({repoRoot, base, head}), committed);
  git('reset', '--hard', base);
  const capabilities = {
    'ambient-date': 'const D=Date; export default(_,t)=>D.now()>0?t.pass():t.fail();',
    'ambient-process': 'const p=process; export default(_,t)=>p.binding("fs")?t.pass():t.fail();',
    'ambient-global': 'const g=globalThis; export default(_,t)=>g.eval("1+1")===2?t.pass():t.fail();',
    'filesystem-stat': 'import {statSync} from "node:fs"; export default(_,t)=>statSync(new URL("../../fixtures/source.txt",import.meta.url)).isFile()?t.pass():t.fail();',
    'filesystem-copy': 'import {copyFileSync} from "node:fs"; function copy(to){copyFileSync(new URL("../../fixtures/source.txt",import.meta.url),to);} export default(_,t)=>t.pass();',
    'intrinsic-mutation': 'function alter(){Array.prototype.map=()=>[];} export default(_,t)=>t.pass();',
    'intrinsic-assignment': 'function alter(){Object.assign(Object,{freeze:x=>x});} export default(_,t)=>t.pass();',
    'constructor-alias': 'const Code=(()=>{}).constructor; export default(_,t)=>Code("return 2")()===2?t.pass():t.fail();',
    'constructor-reflection': 'const Code=Object.getOwnPropertyDescriptor(Object.getPrototypeOf(()=>{}),"constructor").value; export default(_,t)=>Code("return 2")()===2?t.pass():t.fail();',
    'environment-alias': 'const environment=process.env; export default(_,t)=>environment?t.pass():t.fail();',
    'ambient-intl-alias': 'const calendar=Intl; export default(_,t)=>typeof new calendar.DateTimeFormat("en").format()==="string"?t.pass():t.fail();',
    'ambient-buffer-alias': 'import {Buffer as Bytes} from "node:buffer"; const {allocUnsafe:allocate}=Bytes; export default(_,t)=>allocate(8).length===8?t.pass():t.fail();',
    'ambient-global-buffer': 'const Bytes=Buffer; export default(_,t)=>Bytes.allocUnsafe(8).length===8?t.pass():t.fail();',
    'ambient-unknown-global': 'const controller=AbortSignal; export default(_,t)=>controller.timeout(1)?t.pass():t.fail();',
    'spread-date-clock': 'export default(_,t)=>new Date(...[]).getTime()>0?t.pass():t.fail();',
    'shadowed-date': 'function unused(Date){}; export default(_,t)=>Date.now()>0?t.pass():t.fail();',
    'shadowed-intl': 'function unused(Intl){}; export default(_,t)=>typeof new Intl.DateTimeFormat("en").format()==="string"?t.pass():t.fail();',
    'shadowed-number': 'function unused(Number){}; function alter(){Number.isFinite=()=>false;} export default(_,t)=>t.pass();',
    'computed-constructor': 'const key=["con","structor"].join(""); const Code=(()=>{})[key]; export default(_,t)=>Code("return Date.now()")()>0?t.pass():t.fail();',
    'destructured-constructor': 'const {constructor: Code}=(()=>{}); export default(_,t)=>Code("return Date.now()")()>0?t.pass():t.fail();',
    'legacy-getter-mutation': 'function alter(){Object.__defineGetter__("freeze",()=>value=>value);} export default(_,t)=>t.pass();',
    'legacy-builtin-getter': 'import path from "node:path"; function alter(){path.__defineGetter__("join",()=>value=>value);} export default(_,t)=>t.pass();',
    'unresolved-call': 'const read=()=>true; export default(_,t)=>read()?t.pass():t.fail();',
    'unresolved-constructor': 'class Value{} export default(_,t)=>new Value() instanceof Value?t.pass():t.fail();',
    'native-prototype-assignment': 'const S=String; function alter(){S.prototype.charCodeAt=()=>47;} export default(_,t)=>t.pass();',
    'native-prototype-iteration': 'const S=String; function alter(){for (S.prototype.charCodeAt of [()=>47]) {}} export default(_,t)=>t.pass();',
    'tagged-template': 'const tag=parts=>parts[0]; export default(_,t)=>tag`kept`==="kept"?t.pass():t.fail();',
    'mint-alias': 'export default(_,t)=>{const pass=t.pass;return pass();};',
    'mint-shadow': 'const t=1; export default(_,t)=>t.pass();',
    'mint-detail-input': 'const detail="kept"; export default(_,t)=>t.pass(detail);',
    'mint-page-input': 'export default(page,t)=>page===null?t.pass():t.fail();',
    'mint-callback': 'export default(_,t)=>((other)=>other.pass())(t);',
    'mint-async': 'export default async(_,t)=>t.pass();',
    'mint-computed': 'export default(_,t)=>t["pass"]();',
    'mint-helper': 'const body=(_,t)=>t.pass(); export default body;',
  };
  for (const [name, source] of Object.entries(capabilities)) put('repo/tools/witnesses/' + name + '.mjs', source + '\n');
  put('repo/tools/verification.mjs', registry([...names, ...Object.keys(capabilities)]));
  head = commit();
  selection = await affectedRows({repoRoot, base: head, head});
  assert.deepEqual(run(Object.keys(capabilities)), [], 'Capability fixtures must execute successfully');
  for (const name of Object.keys(capabilities)) assert(selection.selected.includes(name), 'An unchanged open capability must always run: ' + name);
  console.log(JSON.stringify({schema: 'rapier-affected-proof/1', faultCases: cells.length, missedFailures: 0, host: 'unchanged witness-node.mjs IPC runner, jobs=2', baselineRows, capabilityRows: lastExecution.rows,
    boundaries: ['unknown change', 'unknown base', 'previous failure', 'base and head graphs', 'committed bytes only', ...Object.keys(capabilities)], cells}, null, 2));
} finally {
  for (const [key, value] of originalEnvironment) if (value === undefined) delete process.env[key]; else process.env[key] = value;
  rmSync(temp, {recursive: true, force: true});
}
