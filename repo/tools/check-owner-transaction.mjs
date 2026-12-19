// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {resolve, join} from 'node:path';
import vm from 'node:vm';
import acorn from '../agent/vendor/acorn.mjs';
const SELF=fileURLToPath(import.meta.url), REPO=fileURLToPath(new URL('../',import.meta.url));
const enc=new TextEncoder(), dec=new TextDecoder('utf-8',{fatal:true,ignoreBOM:false}), clone=x=>JSON.parse(JSON.stringify(x));
const words={ 'A.md':'\ufeff# A\r\n\r\n人の言葉\r\n', 'B.md':'# B\n\nOther work.\n', '原稿.md':'# 原稿\n\nNever touched.\n'};
const incoming='\ufeff# A\r\n\r\nNEW WORDS TO KEEP\r\n';
async function api(repo) {const [M,I,O,F,S,R]=await Promise.all(['model','integrity','owner','folder','opfs','restore'].map(n=>import(pathToFileURL(join(repo,'notes',n+'.mjs')).href)));return {M,I,O,F,S,R};}
function fixture(a,{raw=false,shared=false,unidentified=false}={}) {
 const {M,I,F,S}=a, data=new Map(Object.entries(words).map(([file,text])=>[file,enc.encode(text)]));
 const index=M.reconcile(M.emptyIndex(),[...data.keys()]).index;
 if(!unidentified) {index.folderDeviceId='x4'; M.admitIdentities(index,'x4');}
 index.extension={person:'kept',nested:{unicode:'日本語',array:[null,3,{x:true}]}};
 index.notes['A.md'].extension={nested:{colour:'green',keep:['one','two']}};
 index.folderGeneration=7;
 data.set('notes.json',enc.encode((raw?'\ufeff':'')+M.serializeIndex(index).replace(/\n/g,raw?'\r\n':'\n')));
 const log=[], events=[], notices=[]; let before=null, after=null;
 const store=S.createByteStore({memory:data,beforeStep:async(kind,file,bytes)=>{events.push(['before',kind,file]);await before?.(kind,file,bytes);},afterStep:async(kind,file,bytes)=>{events.push(['after',kind,file]);if(kind==='write')log.push([kind,file,bytes.slice()]);else if(kind==='remove')log.push([kind,file]);await after?.(kind,file,bytes);}});
 const locks={request:async(_name,_options,job)=>job({name:'notes'})};
 const channel=shared?{postMessage(message){notices.push(clone(message));if(env.noticeFails)throw Error('notification unavailable');}}:undefined;
 const newFolder=()=>F.createFolder({store,shared,locks,channel,clock:()=>1800000000000,namespace:()=> 'x4'});
 const env={data,index,store,log,events,notices,newFolder,folder:null,noticeFails:false,get before(){return before;},set before(value){before=value;},get after(){return after;},set after(value){after=value;}};
 env.folder=newFolder();return env;
}
const snapshot=f=>({files:[...f.data].sort(([a],[b])=>a<b?-1:1).map(([name,bytes])=>[name,bytes.slice()]),writes:f.log.map(row=>row.slice()),notices:f.notices});
export async function ownerTransactionProofs({repo=REPO,before}={}) {
 const a=await api(repo), old=before?await api(resolve(before)):null; let schedules=0, byteCases=0;
 const check=async(name,run)=>{
  const actual=await run(a);if(old){const expected=await run(old);assert.deepEqual(actual,expected,'baseline byte/transcript parity: '+name);}
  schedules++;return actual;
 };
 const source=await readFile(join(repo,'notes/owner.mjs'),'utf8'), ast=acorn.parse(source,{ecmaVersion:'latest',sourceType:'module'});
 const decl=ast.body.flatMap(n=>n.declarations||[]).find(n=>n.id?.name==='equal'); assert(decl);
 const equal=vm.runInNewContext('('+source.slice(decl.init.start,decl.init.end)+')');
 for(const [x,y,wanted] of [[null,null,true],[null,undefined,true],[null,new Uint8Array(),false],[new Uint8Array(),null,false]]) {assert.equal(equal(x,y),wanted);byteCases++;}
 let state=0x5844;const random=()=>{state=(Math.imul(state,1664525)+1013904223)>>>0;return state;};
 for(let n=0;n<250;n++) {
  const length=n<20?n:random()%4096, buffer=Uint8Array.from({length:length+11},()=>random()&255), x=buffer.subarray(7,7+length), y=x.slice();
  assert(equal(x,y));byteCases++;
  assert(!equal(x,new Uint8Array(length+1)));byteCases++;
  for(const at of new Set([0,length>>1,length-1].filter(i=>i>=0&&i<length))) {y[at]^=1;assert(!equal(x,y),'differing byte '+at);y[at]^=1;byteCases++;}
 }
 for(const raw of [false,true]) for(const unidentified of [false,true]) for(const shared of [false,true]) await check(`folder sequence raw=${raw} unassigned=${unidentified} shared=${shared}`,async a=>{
  const f=fixture(a,{raw,unidentified,shared}), {folder}=f;
  try {
   const created=await folder.create('# New\n','New.md',{},'x4-request');
   const firstDigest=await a.I.sha256(f.data.get('notes.json')), firstGeneration=created.generation, firstWrites=f.log.length, firstNotices=f.notices.length;
   const retry=await folder.create('# Never replace a request\n','New.md',{},'x4-request'); assert.equal(retry.file,created.file);assert.equal(dec.decode(f.data.get(created.file)),'# New\n');
   assert.equal(await a.I.sha256(f.data.get('notes.json')),firstDigest,'redelivered create changed the sidecar');
   assert.equal(retry.generation,firstGeneration);assert.equal(f.log.length,firstWrites);assert.equal(f.notices.length,firstNotices);
   assert.deepEqual(retry.index,created.index);assert.equal(retry.bodies.size,0);assert(!f.data.has('.rapier-owner.json'));
   const first=await folder.read(), wanted=clone(first.index);wanted.notes['A.md'].pinned=true;
   await folder.metadata(first.index,wanted);
   await folder.save({file:'A.md',id:first.index.notes['A.md'].id,expectedDigest:await a.I.sha256(f.data.get('A.md')),text:incoming});
   await folder.save({file:'A.md',id:first.index.notes['A.md'].id,expectedDigest:await a.I.sha256(f.data.get('A.md')),text:incoming});
   const expectedDigest=await a.I.sha256(f.data.get('B.md'));
   await folder.owner.transact('notes',({index})=>{delete index.notes['B.md'];return {kind:'import-undo',index,removes:[{file:'B.md',expectedDigest}]};});
   assert.deepEqual(f.data.get('A.md'),enc.encode(incoming));assert(!f.data.has('B.md'));assert.deepEqual(f.data.get('原稿.md'),enc.encode(words['原稿.md']));
   const reopened=f.newFolder();try{const saved=await reopened.read();assert(saved.index.notes['A.md'].pinned);assert.deepEqual(saved.index.extension,f.index.extension);assert(!saved.index.transaction);assert(!f.data.has('.rapier-owner.json'));}finally{reopened.close();}
   return snapshot(f);
  } finally {folder.close();}
 });
 for(const exhausted of [false,true]) await check('unchanged plan commits nothing '+exhausted,async a=>{
  const f=fixture(a,{raw:true,shared:true});
  try {
   if(exhausted){f.index.folderGeneration=Number.MAX_SAFE_INTEGER;f.data.set('notes.json',enc.encode('\ufeff'+a.M.serializeIndex(f.index).replace(/\n/g,'\r\n')));}
   const before=await f.folder.read(), sidecar=await a.I.sha256(f.data.get('notes.json')), writes=f.log.length, notices=f.notices.length;
   const result=await f.folder.owner.transact('notes',({index})=>({index,writes:[],removes:[]}),{bodies:['A.md']});
   assert.equal(await a.I.sha256(f.data.get('notes.json')),sidecar);assert.equal(result.generation,before.generation);assert.deepEqual(result.index,before.index);
   assert.equal(result.bodies.size,0);assert.equal(f.log.length,writes);assert.equal(f.notices.length,notices);assert(!f.data.has('.rapier-owner.json'));
   return snapshot(f);
  } finally {f.folder.close();}
 });
 await check('unchanged plan refuses a sidecar changed during planning',async a=>{
  const f=fixture(a);let foreign;
  try {
   await assert.rejects(f.folder.owner.transact('notes',({index})=>{
    const changed=clone(index);changed.extension.person='foreign work';foreign=enc.encode(a.M.serializeIndex(changed));f.data.set('notes.json',foreign);return {index};
   }),e=>e.code==='changed');
   assert.deepEqual(f.data.get('notes.json'),foreign);assert.equal(f.log.length,0);assert(!f.data.has('.rapier-owner.json'));return snapshot(f);
  } finally {f.folder.close();}
 });
 for(const readAt of [2,3]) await check('fresh-read foreign edit '+readAt,async a=>{
  const f=fixture(a), owner=a.O.createOwner({store:f.store,shared:false,clock:()=>1800000000000});let reads=0;
  const expectedDigest=await a.I.sha256(f.data.get('A.md'));
  f.before=async(kind,file)=>{if(kind==='read'&&file==='A.md'&&++reads===readAt)f.data.set(file,enc.encode('FOREIGN WORDS'));};
  const result=await owner.transact('notes',({index})=>{index.notes['A.md'].pinned=true;return {kind:'save',index,writes:[{file:'A.md',text:incoming,expectedDigest}]};});
  assert.equal(dec.decode(f.data.get('A.md')),'FOREIGN WORDS');assert.deepEqual(f.data.get('A kept.md'),enc.encode(incoming));
  assert(result.index.notes['A kept.md'].pinned);assert.deepEqual(result.index.notes['A kept.md'].extension,f.index.notes['A.md'].extension);
  assert.deepEqual(result.dropped,['A.md']);assert.deepEqual(result.kept,[{file:'A.md',name:'A kept.md'}]);
  owner.close();f.folder.close();return snapshot(f);
 });
 for(const which of ['journal','publication-proof','body','publication']) for(const position of ['first','middle','last','short','long','missing']) await check(`read-back ${which} ${position}`,async a=>{
  const f=fixture(a), owner=a.O.createOwner({store:f.store,shared:false}), expectedDigest=await a.I.sha256(f.data.get('A.md'));let hit=false;
  f.after=async(kind,file,bytes)=>{if(hit||kind!=='write')return;
   const type=file==='.rapier-owner.json'?(JSON.parse(dec.decode(bytes)).publicationDigest?'publication-proof':'journal'):file==='notes.json'?'publication':'body';if(type!==which)return;hit=true;
   let bad=bytes.slice();if(position==='missing'){f.data.delete(file);return;}
   if(position==='short')bad=bad.slice(0,-1);else if(position==='long'){bad=new Uint8Array(bytes.length+1);bad.set(bytes);}
   else bad[position==='first'?0:position==='last'?bad.length-1:bad.length>>1]^=1;
   f.data.set(file,bad);
  };
  await assert.rejects(owner.transact('notes',({index})=>({kind:'save',index,writes:[{file:'A.md',text:incoming,expectedDigest}]})),e=>e.code==='verify');
  assert(hit);if(which==='journal')assert.deepEqual(f.data.get('A.md'),enc.encode(words['A.md']));
  if(which!=='publication')assert(!f.log.some(([kind,file,bytes])=>kind==='write'&&file==='notes.json'),'publication after a failed proof');
  owner.close();f.folder.close();return snapshot(f);
 });
 await check('planner reference cannot change admitted snapshot',async a=>{
  const f=fixture(a), owner=a.O.createOwner({store:f.store,shared:false}), expectedDigest=await a.I.sha256(f.data.get('A.md'));let leaked;
  f.before=async(kind,file)=>{if(kind==='write'&&file==='.rapier-owner.json'){leaked.notes['A.md'].pinned=false;delete leaked.notes['原稿.md'];leaked.extension.person='tampered';}};
  const result=await owner.transact('notes',({index})=>{leaked=index;index.notes['A.md'].pinned=true;return {kind:'save',index,writes:[{file:'A.md',text:incoming,expectedDigest}]};});
  assert(result.index.notes['A.md'].pinned);assert(result.index.notes['原稿.md']);assert.equal(result.index.extension.person,'kept');
  owner.close();f.folder.close();return snapshot(f);
 });
 for(const exhausted of [false,true]) await check('generation refusal '+exhausted,async a=>{
  const f=fixture(a), owner=a.O.createOwner({store:f.store,shared:false});
  if(exhausted){f.index.folderGeneration=Number.MAX_SAFE_INTEGER;f.data.set('notes.json',enc.encode(a.M.serializeIndex(f.index)));}
  const before=f.data.get('notes.json').slice();
  await assert.rejects(owner.transact('notes',({index})=>{if(!exhausted)index.folderGeneration++;index.notes['A.md'].pinned=true;return {kind:'metadata',index};}),e=>e.code===(exhausted?'generation':'stale'));
  assert.deepEqual(f.data.get('notes.json'),before);assert.equal(f.log.length,0);owner.close();f.folder.close();return snapshot(f);
 });
 await check('failed notice remains durable then is retried',async a=>{
  const f=fixture(a,{shared:true});f.noticeFails=true;
  await f.folder.create('# Notice\n','Notice.md');assert(JSON.parse(dec.decode(f.data.get('notes.json'))).ownerNotice);
  f.noticeFails=false;await f.folder.read();assert(!JSON.parse(dec.decode(f.data.get('notes.json'))).ownerNotice);f.folder.close();return snapshot(f);
 });
 async function exact(a,cut=0) {
  const source=fixture(a,{raw:true}); source.folder.close();
  const {entries}=await a.R.withBackupManifest([...source.data].map(([name,bytes])=>({name,bytes})),{appVersion:'x4',stamp:1234});
  const data=new Map(), writes=[], mutations=[];let effects=0, fired=false, armed=true;
  const boundary=async(where,kind,file)=>{if(!armed||!['write','remove'].includes(kind))return;mutations.push([where,kind,file]);if(++effects===cut){fired=true;throw Error('power cut');}};
  const store=a.S.createByteStore({memory:data,beforeStep:(kind,file)=>boundary('before',kind,file),afterStep:async(kind,file,bytes)=>{if(kind==='write')writes.push([file,bytes.slice()]);await boundary('after',kind,file);}});
  const open=()=>a.F.createFolder({store,shared:false,namespace:()=> 'x4empty',clock:()=>1800000000000});let folder=open();
  const uuid=crypto.randomUUID;crypto.randomUUID=()=> '12345678-1234-1234-1234-123456789abc';
  try {
   let refusal=null;
   try {await folder.restoreSnapshot(entries);}catch(error){if(!cut)throw error;assert.match(error.message,/power cut/);refusal=error.message;}
   const operationEffects=effects;armed=false;
   folder.close();folder=open();await folder.read();
   const restored=data.has('A.md');
   if(restored)for(const [file,bytes] of source.data)assert.deepEqual(data.get(file),bytes,'exact restore bytes after cut '+cut+' '+file);
   else assert([...data.keys()].every(file=>file==='notes.json'),'incomplete destination published');
   assert(![...data.keys()].some(file=>file.startsWith('.rapier-restore-')),'unowned stage remained');
   assert(!data.has('.rapier-owner.json'),'unfinished recovered transaction');
   assert(!cut||fired);return {effects:operationEffects,refusal,mutations,writes,files:[...data].sort(([a],[b])=>a<b?-1:1),restored};
  } finally {crypto.randomUUID=uuid;folder.close();}
 }
 const full=await check('exact-restore bytes and raw generation',a=>exact(a));
 for(let cut=1;cut<=full.effects;cut++) await check('exact-restore interruption '+cut,a=>exact(a,cut));
 const detail=`${byteCases} literal-byte comparator cases; ${schedules} custody/generation/notice/restore schedules${old?'; every write and resulting folder byte-compared with baseline':''}`;
 console.log('X4 proofs: '+detail);return detail;
}
if(process.argv[1]&&resolve(process.argv[1])===SELF) ownerTransactionProofs({before:process.argv.find(a=>a.startsWith('--before='))?.slice(9)}).catch(e=>{console.error(e.stack);process.exitCode=1;});

