// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFile, writeFile, mkdtemp, mkdir, rm} from 'node:fs/promises';
import {resolve, dirname, join, basename} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {tmpdir, cpus, platform, arch} from 'node:os';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {registerHooks} from 'node:module';
import {performance} from 'node:perf_hooks';
import acorn from '../agent/vendor/acorn.mjs';
const SELF = fileURLToPath(import.meta.url), REPO = resolve(dirname(SELF), '..');
export const OWNER_COST_CASES = ['owner:create', 'owner:metadata', 'owner:save', 'owner:remove', 'restore:plan', 'folder:create', 'folder:metadata', 'folder:save'];
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const enc = new TextEncoder(), dec = new TextDecoder('utf-8', {fatal:true, ignoreBOM:true});
const clone = x => JSON.parse(JSON.stringify(x));
const median = values => { const a = values.slice().sort((a,b)=>a-b), n = a.length; return n % 2 ? a[n>>1] : (a[n/2-1]+a[n/2])/2; };
const categories = label => label === 'model.parseIndex' ? 'parse' : label.endsWith('.copy') ? 'copy' : label === 'model.serializeIndex' ? 'serialise' : label === 'integrity.sha256' ? 'digest' : label.startsWith('store.') ? 'store' : label.startsWith('owner.equal') ? 'verify' : ['owner.pack','owner.unpack','owner.decode','integrity.exactBytes'].includes(label) ? 'codec' : 'model';

function profiler() {
 let enabled = false, stack = [], rows = {}, start, cpu;
 const begin = label => { if (!enabled) return null; const mark = {label, start:performance.now(), children:0}; stack.push(mark); return mark; };
 const end = mark => { if (!mark) return; const elapsed = performance.now()-mark.start; assert.equal(stack.pop(),mark,'overlapping measured jobs');
  const row = rows[mark.label] ||= {calls:0, inclusiveMs:0, selfMs:0}; row.calls++; row.inclusiveMs+=elapsed; row.selfMs+=elapsed-mark.children;
  if(stack.length) stack.at(-1).children+=elapsed;
 };
 return {
  sync(label, fn) { const mark=begin(label), every=Uint8Array.prototype.every;
   if(mark && label==='owner.equal') Uint8Array.prototype.every=function(...args) {
    const row=rows['owner.equal.every'] ||= {calls:0,inclusiveMs:0,selfMs:0}; row.calls++;
    return every.apply(this,args);
   };
   try{return fn();}finally{Uint8Array.prototype.every=every;end(mark);}
  },
  async async(label, fn) { const mark=begin(label); try{return await fn();}finally{end(mark);} },
  start() {rows={}; stack=[]; cpu=process.cpuUsage(); start=performance.now(); enabled=true;},
  stop() {const wallMs=performance.now()-start, used=process.cpuUsage(cpu); enabled=false; assert.equal(stack.length,0); const split={parse:0,copy:0,serialise:0,digest:0,store:0,verify:0,codec:0,model:0};
   for(const [label,row] of Object.entries(rows)) split[categories(label)]+=row.selfMs;
   split.other=wallMs-Object.values(split).reduce((a,b)=>a+b,0);
   return {wallMs,cpuMs:(used.user+used.system)/1000,split,functions:rows};
  }
 };
}
function instrument(source, file) {
 const chosen = {owner:['copy','pack','unpack','decode','equal'], folder:['copy'], restore:['copy'], model:['parseIndex','serializeIndex','reconcile','admitIdentities'], integrity:['sha256','exactBytes']};
 const name = basename(file,'.mjs'), names = chosen[name]; if(!names) return source;
 const ast=acorn.parse(source,{ecmaVersion:'latest',sourceType:'module'}), changes=[], found=new Set();
 const walk = node => {
  if(!node || typeof node!=='object') return;
  let fn=null,id;
  if(node.type==='FunctionDeclaration') {fn=node;id=node.id?.name;}
  else if(node.type==='VariableDeclarator' && ['ArrowFunctionExpression','FunctionExpression'].includes(node.init?.type)) {fn=node.init;id=node.id?.name;}
  if(fn && names.includes(id)) {
   found.add(id); const body=fn.body, label=JSON.stringify(name+'.'+id), method=fn.async?'async':'sync';
   const original=source.slice(body.start,body.end), block=body.type==='BlockStatement'?original:'{return '+original+';}';
   const replacement='{return '+(fn.async?'await ':'')+'globalThis.__rapierOwnerCost.'+method+'('+label+', '+(fn.async?'async ':'')+'()=>'+block+');}';
   changes.push([body.start,body.end,replacement]); return;
  }
  for(const [key,value] of Object.entries(node)) if(!['start','end'].includes(key)) {
   if(Array.isArray(value)) value.forEach(walk); else if(value && typeof value==='object') walk(value);
  }
 };
 walk(ast); for(const id of names) assert(found.has(id),'measurement anchor absent: '+name+'.'+id);
 for(const [start,end,text] of changes.sort((a,b)=>b[0]-a[0])) source=source.slice(0,start)+text+source.slice(end);
 return source;
}
export async function costSample({repo=REPO, fixture, kind, instrumented=true, brief=false}) {
 assert(OWNER_COST_CASES.includes(kind));
 const meter=profiler(); globalThis.__rapierOwnerCost=meter;
 const hook = instrumented ? registerHooks({load(url,context,nextLoad) {
  const result=nextLoad(url,context);
  if(url.startsWith(pathToFileURL(join(repo,'notes')).href+'/') && /\/(?:owner|folder|model|integrity|restore)\.mjs$/.test(url))
   return {...result,source:instrument(String(result.source),fileURLToPath(url))};
  return result;
 }}) : null;
 try {
  const [M,I,O,F,B] = await Promise.all(['model','integrity','owner','folder','opfs'].map(n=>import(pathToFileURL(join(repo,'notes',n+'.mjs')).href)));
  const saved=JSON.parse(await readFile(fixture,'utf8')), memory=new Map(saved.files.map(([n,b])=>[n,new Uint8Array(Buffer.from(b,'base64'))]));
  assert.equal(hash(Buffer.concat([...memory].sort(([a],[b])=>a<b?-1:1).map(([name,b])=>Buffer.from(name+'\0'+b.length+'\0'+hash(b)+'\n')))),saved.manifest.sha256,'exact seed fingerprint');
  if(kind==='restore:plan') {
   const R=await import(pathToFileURL(join(repo,'notes/restore.mjs')).href);
   const {entries}=await R.withBackupManifest([...memory].map(([name,bytes])=>({name,bytes})),{appVersion:'X4-fixture',stamp:1700009999000});
   const source=entries.map(row=>({file:row.name,bytes:row.bytes.length,sha256:hash(row.bytes)}));
   meter.start(); const plan=await R.restoreSnapshot(entries); const measured=meter.stop();
   assert.equal(plan.notes.length,saved.manifest.notes); assert.equal(plan.verification.status,'verified');
   assert.equal(plan.files.length,memory.size);
   for(const file of plan.files) assert.deepEqual(file.bytes,memory.get(file.name),'exact restore-plan bytes '+file.name);
   for(const note of plan.notes) assert.deepEqual(note.bytes,memory.get(note.file),'exact restore-plan note '+note.file);
   assert.deepEqual(entries.map(row=>({file:row.name,bytes:row.bytes.length,sha256:hash(row.bytes)})),source,'source backup unchanged');
   return {kind,instrumented,brief,pid:process.pid,node:process.version,...measured,fixture:saved.manifest,proof:{notes:plan.notes.length,planOnly:true,verification:plan.verification.status,bytesWritten:0,sidecarWrites:[],written:[],trace:[],finalSidecarSHA256:hash(plan.files.find(row=>row.name==='notes.json').bytes),inventory:plan.files.slice().sort((a,b)=>a.name<b.name?-1:1).map(row=>[row.name,row.bytes.length,hash(row.bytes)])}};
  }
  const originals=new Map(memory), base=M.parseIndex(dec.decode(memory.get('notes.json')));
  const target=kind.endsWith(':metadata')?'note-00041.md':saved.manifest.target;
  if(kind.endsWith(':metadata')) assert.equal(base.notes[target].pinned,false);
  const oldBody=memory.get(target), oldDigest=hash(oldBody), nextText=dec.decode(oldBody).replace('- [ ] Keep this task','- [x] Keep this task');
  const nextBody=enc.encode(nextText), nextDigest=hash(nextBody), added='X4 new.md', freshText='\ufeff# Kept new note\r\n\r\n日本語, mushrooms.\r\n';
  const clock=()=>1700009999000, writes=[], events=[];
  const actual=B.createByteStore({memory});
  const store=new Proxy(actual,{get(obj,key) { const method=obj[key]; if(!['read','write','list','remove','prepare'].includes(key)) return method;
   return async(...args)=>{ const label='store.'+key+(args[0]==='notes.json'?'.sidecar':'');
    const work=async()=>{const result=await method(...args);return result;};
    const result=instrumented?await meter.async(label,work):await work();
    events.push([key,args[0]??null]); if(key==='write') writes.push([args[0],memory.get(args[0])]);
    return result;
   };
  }});
  const folder=F.createFolder({store,shared:false,namespace:()=>base.folderDeviceId,clock});
  const owner=kind.startsWith('folder:')?folder.owner:O.createOwner({store,shared:false,clock});
  const operation=kind.split(':')[1], wanted=clone(base); wanted.notes[target].pinned=!base.notes[target].pinned;
  const plan=({index})=>{
   if(operation==='metadata') {index.notes[target].pinned=!index.notes[target].pinned; return {kind:'metadata',index};}
   if(operation==='save') {Object.assign(index.notes[target],{revision:'sha256:'+nextDigest,modified:clock()});return {kind:'save',index,writes:[{file:target,bytes:nextBody,expectedDigest:oldDigest}]};}
   if(operation==='remove') {delete index.notes[target];return {kind:'import-undo',index,removes:[{file:target,expectedDigest:oldDigest}]};}
   const next=M.reconcile(index,[...Object.keys(index.notes),added]).index;
   Object.assign(next.notes[added],{created:clock(),modified:clock()});
   M.admitIdentities(next,base.folderDeviceId);
   return {kind:'create',index:next,writes:[{file:added,bytes:enc.encode(freshText),createOnly:true}]};
  };
  const run=kind==='folder:create'?()=>folder.create(freshText,added):kind==='folder:metadata'?()=>folder.metadata(base,wanted):kind==='folder:save'?()=>folder.save({file:target,id:base.notes[target].id,expectedDigest:oldDigest,text:nextText}):()=>owner.transact('notes',plan,{brief});
  events.length=0; writes.length=0; meter.start(); const result=await run(); const measured=meter.stop();
  const trace=events.slice(), written=writes.map(([file,bytes])=>({file,bytes:bytes.length,sha256:hash(bytes)})), disk=M.parseIndex(dec.decode(memory.get('notes.json')));
  assert.equal(disk.folderGeneration,(base.folderGeneration??0)+1,'one owner generation'); assert(!disk.transaction && !disk.ownerNotice,'journal and successful notice retired');
  assert.equal(result.generation,disk.folderGeneration); assert.equal(result.bodies.size,0,'listing-only transaction result');
  const changed=operation==='create'?added:target;
  for(const [file,bytes] of originals) if(file!=='notes.json' && !(operation==='remove' && file===target))
   assert.deepEqual(memory.get(file),operation==='save'&&file===target?nextBody:bytes,'unrelated/body custody '+file);
  if(operation==='remove') assert(!memory.has(target));
  if(operation==='create') assert.deepEqual(memory.get(added),enc.encode(freshText));
  if(operation==='metadata') assert.equal(disk.notes[target].pinned,!base.notes[target].pinned);
  for(const [file,entry] of Object.entries(base.notes)) if(!['metadata','save','remove'].includes(operation)||file!==target)
   assert.deepEqual(disk.notes[file],entry,'unrelated metadata custody '+file);
  assert.equal(Object.keys(disk.notes).length,saved.manifest.notes+(operation==='create'?1:operation==='remove'?-1:0));
  owner.close(); folder.close();
  const reopenedOwner=O.createOwner({store,shared:false,clock});
  const reopened=await reopenedOwner.read('notes',{bodies:operation==='remove'?[]:[changed]}); reopenedOwner.close();
  assert.deepEqual(reopened.index,disk); if(operation!=='remove') assert.deepEqual(reopened.bodies.get(changed),memory.get(changed));
  const bytesWritten=written.reduce((n,r)=>n+r.bytes,0), sidecarWrites=written.filter(r=>r.file==='notes.json');
  const journalWrites=written.filter(r=>r.file==='.rapier-owner.json');
  const journalProofs=writes.filter(([file])=>file==='.rapier-owner.json').map(([,bytes])=>{const row=JSON.parse(dec.decode(bytes));return {version:row.version,hasWholeAfter:Object.hasOwn(row,'after'),noteChanges:row.delta?.notes?.length,rootChanges:row.delta?.root?.length,files:row.writes?.map(r=>r.file),publication:!!row.publicationDigest};});
  return {kind,instrumented,brief,pid:process.pid,node:process.version,...measured,fixture:{...saved.manifest,sha256:saved.manifest.sha256},proof:{target,notes:Object.keys(disk.notes).length,generation:disk.folderGeneration,unrelatedNotesPreserved:saved.manifest.notes-(['save','remove','metadata'].includes(operation)?1:0),reopened:true,bytesWritten,sidecarWrites,journalWrites,journalProofs,written,trace,finalSidecarSHA256:hash(memory.get('notes.json')),inventory:[...memory].sort(([a],[b])=>a<b?-1:1).map(([file,b])=>[file,b.length,hash(b)])}};
 } finally {hook?.deregister();delete globalThis.__rapierOwnerCost;}
}
export function sampleChild(options) {
 const args=[SELF,'--sample='+JSON.stringify(options)];
 const result=spawnSync(process.execPath,args,{encoding:'utf8',maxBuffer:8*1024*1024,timeout:120000});
 assert(!result.error&&result.status===0,'measurement child failed: '+(result.stderr||result.error));
 return JSON.parse(result.stdout);
}
export async function measureOwner({before,after=REPO,runs=10,out,kinds=OWNER_COST_CASES}={}) {
 assert(Number.isSafeInteger(runs)&&runs>0&&runs<=50); assert(before,'--before must name the supplied baseline repo');
 const {seed}=await import('./widget-cold-tick.mjs'), temp=await mkdtemp(join(tmpdir(),'rapier-owner-cost-'));
 try {
  const fixture=join(temp,'fixture.json'); const manifest=await seed(fixture), samples=[];
  for(let round=0;round<runs;round++) for(const kind of kinds) for(const instrumented of round%2?[false,true]:[true,false]) for(const [label,repo] of round%2?[['after',after],['before',before]]:[['before',before],['after',after]]) {
   const result=sampleChild({repo:resolve(repo),fixture,kind,instrumented});
   result.proof.inventorySHA256=hash(JSON.stringify(result.proof.inventory)); delete result.proof.inventory;
   const counterpart=samples.find(s=>s.round===round&&s.kind===kind&&s.instrumented===instrumented&&s.label!==label);
   if(counterpart) {
    assert.deepEqual(result.proof.written.filter(r=>r.file!=='notes.json'&&r.file!=='.rapier-owner.json'),counterpart.proof.written.filter(r=>r.file!=='notes.json'&&r.file!=='.rapier-owner.json'),'every user-file write stays byte-identical: '+kind);
    assert.equal(result.proof.inventorySHA256,counterpart.proof.inventorySHA256,'full folder byte fingerprint: '+kind);
   }
   const unmarked=samples.find(s=>s.round===round&&s.kind===kind&&s.label===label&&s.instrumented!==instrumented);
   if(unmarked) assert.deepEqual(result.proof.written,unmarked.proof.written,'instrumentation preserves write bytes');
   samples.push({round,label,...result});
   console.error(`${round+1}/${runs} ${label} ${kind} ${instrumented?'marked':'plain'} ${result.wallMs.toFixed(1)} ms`);
  }
  const summary={};
  for(const kind of kinds) {
   summary[kind]={};
   for(const label of ['before','after']) {
    const marked=samples.filter(s=>s.kind===kind&&s.label===label&&s.instrumented), plain=samples.filter(s=>s.kind===kind&&s.label===label&&!s.instrumented);
    summary[kind][label]={wallMedianMs:median(plain.map(s=>s.wallMs)),wallWorstMs:Math.max(...plain.map(s=>s.wallMs)),cpuMedianMs:median(plain.map(s=>s.cpuMs)),markedWallMedianMs:median(marked.map(s=>s.wallMs)),splitMeanMs:Object.fromEntries(Object.keys(marked[0].split).map(k=>[k,marked.reduce((n,s)=>n+s.split[k],0)/runs])),calls:Object.fromEntries(Object.entries(marked[0].functions).map(([k,v])=>[k,v.calls])),sidecarBytesWritten:marked[0].proof.sidecarWrites.map(r=>r.bytes)};
    assert(marked.every(s=>Object.keys(summary[kind][label].calls).every(k=>s.functions[k]?.calls===summary[kind][label].calls[k])),'operation counts must be deterministic');
   }
  }
  const receipt={measuredAt:new Date().toISOString(),method:'Fresh Node process per operation; real createByteStore({memory}) and owner/folder modules; performance.now marks around named production bodies; exclusive timing; plain repeats control instrumentation overhead. Setup, import and custody/reopen checks excluded.',limits:'No OS file I/O, browser CPU throttle, WebView, device latency, rendering, cross-process contention or release receipt. restore:plan measures the real 5,000-note restoreSnapshot source-verification/planning function, not its destination commit (which requires an empty folder).',environment:{node:process.version,platform:platform(),arch:arch(),cpu:cpus()[0]?.model},before:resolve(before),after:resolve(after),runs,fixture:manifest,summary,samples};
  if(out) {await mkdir(dirname(resolve(out)),{recursive:true});await writeFile(out,JSON.stringify(receipt,null,2)+'\n');}
  return receipt;
 } finally {await rm(temp,{recursive:true,force:true});}
}
if(process.argv[1] && resolve(process.argv[1])===SELF) {
 const arg=name=>process.argv.find(a=>a.startsWith('--'+name+'='))?.slice(name.length+3), sample=arg('sample');
 const job=sample?costSample(JSON.parse(sample)):measureOwner({before:arg('before'),after:arg('after')||REPO,runs:Number(arg('runs')||10),out:arg('out')});
 job.then(result=>console.log(JSON.stringify(result,null,2))).catch(error=>{console.error(error.stack);process.exitCode=1;});
}
