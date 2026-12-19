// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {declarations} from './check-satellite-support.mjs';
import {createWorkerExecution, yieldWork} from '../shell/worker-execution.mjs';
import {parseAssetsWork} from '../spec/md-assets.mjs';
import {parseMarkdownWork} from '../kit/parse-work.mjs';
import {editorAcceptanceParser, acceptanceFingerprint} from './witnesses/_exactness-browser-parser.mjs';
import {MARKDOWN_SEEDS, generateMarkdown, markdownProfileCases} from './corpus/markdown-gen.mjs';
import {installRecoveryWorker, recoveryHeaderIntegrity, recoveryHeaderMatches, readRecoveryBody} from '../editor/recovery-worker.mjs';
import {checkSourceFindWorker} from './witnesses/_source-find-worker.mjs';
const pause=()=>new Promise(resolve=>setTimeout(resolve,0));
const waits=async test=>{for(let i=0;i<100;i++){if(test())return;await pause();}throw new Error('No answer');};
let checks=0;
const check=async(name,run)=>{await run();checks++;console.log('pass: '+name);};
await check('throw and asynchronous startup refusal admit a queued transfer once, with isolated scopes',async()=>{
 for(const kind of ['throw','async','timeout','absent']) {
  let starts=0, runs=0, closes=0, scope, native;
  class Refused {constructor(){starts++;if(kind==='throw')throw new Error('CSP');native=this;if(kind==='async')queueMicrotask(()=>this.onerror?.({message:'CSP'}));}postMessage(){throw new Error('job crossed before startup');}terminate(){}}
  const constructor=kind==='absent'?undefined:Refused;
  const client=createWorkerExecution({workerConstructor: constructor,name:kind,source:'',startupMs:5,install:s=>{scope=s;s.onmessage=({data})=>{runs++;s.postMessage({bytes:data.bytes},[data.bytes.buffer]);};return()=>closes++;}});
  let answer;client.onmessage=({data})=>{answer=data};
  const bytes=new Uint8Array([0,255,17,128]);client.postMessage({bytes},[bytes.buffer]);assert.equal(bytes.byteLength,0);
  assert.equal(await client.ready,'page');await waits(()=>answer);
  assert.deepEqual([...answer.bytes],[0,255,17,128]);assert.equal(runs,1);assert.equal(Object.getPrototypeOf(scope),null);assert.equal(scope.document,undefined);
  native?.onmessage?.({data:{__rapierWorkerStarted:1}});native?.onmessage?.({data:{wrong:true}});assert.equal(answer.wrong,undefined);
  client.terminate();await pause();assert.equal(closes,1);assert.equal(scope.signal.aborted,true);
  const again=createWorkerExecution({workerConstructor: constructor,name:kind,source:'',install:s=>{s.onmessage=()=>{runs++}}});await again.ready;again.terminate();assert.equal(starts,kind==='absent'?0:1);
 }
});
await check('no fallback after admission, before or after an answer, including unreadable replies',async()=>{
 for(const answered of [false,true,'unreadable']) {
  let native,runs=0,local=0,error;
  class Started {constructor(){native=this;queueMicrotask(()=>this.onmessage({data:{__rapierWorkerStarted:1}}));}postMessage(){runs++;if(answered===true)this.onmessage({data:{committed:1}});}terminate(){}}
  const client=createWorkerExecution({workerConstructor:Started,source:'',name:'committed',install:()=>local++});let responses=0;client.onmessage=()=>responses++;client.onerror=client.onmessageerror=e=>error=e;
  client.postMessage({write:1});await client.ready;
  if(answered==='unreadable')native.onmessageerror();else native.onerror({message:'failed after dispatch'});
  await pause();assert.equal(runs,1);assert.equal(local,0);assert.ok(error);assert.equal(responses,answered===true?1:0);
  native.onmessage({data:{committed:2}});assert.equal(responses,answered===true?1:0);
 }
});
await check('termination before startup and during page work suppresses stale replies',async()=>{
 let starts=0;
 class Pending{constructor(){starts++;}terminate(){}}
 const early=createWorkerExecution({workerConstructor:Pending,source:'',name:'closed'});early.postMessage({write:1});early.terminate();await assert.rejects(early.ready,{name:'AbortError'});assert.equal(starts,0);
 let release,started=false,answers=0;
 class Refused{constructor(){throw new Error('CSP')}}
 const client=createWorkerExecution({workerConstructor:Refused,source:'',name:'cancel',install:s=>{s.onmessage=async()=>{started=true;await new Promise(resolve=>release=resolve);s.postMessage({late:true});};}});
 client.onmessage=()=>answers++;client.postMessage({job:1});await waits(()=>started);client.terminate();release();await pause();assert.equal(answers,0);
 const reopened=createWorkerExecution({workerConstructor:Refused,source:'',name:'cancel',install:s=>{s.onmessage=({data})=>s.postMessage(data);}});let value;reopened.onmessage=e=>value=e.data;reopened.postMessage({document:'new'});await waits(()=>value);assert.deepEqual(value,{document:'new'});reopened.terminate();
});
await check('canceled recovery cannot start a delayed database write; reopening commits once',async()=>{
 let opening,transactions=0,writes=[];
 const db={transaction(){transactions++;const tx={objectStore(){return {get(){const r={result:null};queueMicrotask(()=>r.onsuccess());return r;},put(value){writes.push(value);queueMicrotask(()=>tx.oncomplete());}}},abort(){queueMicrotask(()=>tx.onabort());}};return tx;}};
 const indexedDB={open(){return opening={result:db};}};
 const make=()=>createWorkerExecution({source:'',name:'recovery-cancel-control',workerConstructor:undefined,install:installRecoveryWorker,scope:{indexedDB}});
 const request=(client,id,text)=>{client.postMessage({id,operation:'begin',value:{revisionId:id,core:{text},write:{db:{name:'cancel-control',version:1},stores:['meta','docs'],docId:'doc',records:[{store:'docs',text:true,value:{id:'doc'}}]}}});client.postMessage({id,operation:'finish'});};
 const first=make();request(first,1,'superseded');await waits(()=>opening);first.terminate();await pause();opening.onsuccess();await pause();assert.equal(transactions,0);assert.deepEqual(writes,[]);
 const next=make();let finished=false;next.onmessage=({data})=>{if(data.id===2&&data.operation==='finish')finished=true;};request(next,2,'current 雪😀');await waits(()=>finished);next.terminate();assert.equal(transactions,1);assert.equal(writes.length,1);
 const [stored]=writes;assert.equal(stored.id,'doc');assert.equal(stored.integritySchema,6);
 assert.equal(recoveryHeaderMatches(stored),true);assert.deepEqual(stored.headerIntegrity,recoveryHeaderIntegrity(stored));
 assert.deepEqual(await readRecoveryBody(stored),{text:'current 雪😀',undo:null});
});
await check('drawing recovery falls back only before dispatch, never after a possibly committed write',async()=>{
 const source=readFileSync(new URL('../draw/draw.js',import.meta.url),'utf8');
 const owner=declarations(source,['RAPIER_DRAW_BACKUP_WORKER','_rapierDrawBackupWorkerCall','_rapierDrawBackupIDB','_rapierDrawBackupWorkerRecord','_rapierDrawBackupRecordText','_rapierDrawBackupJoin','_rapierDrawBackupDelta','_rapierDrawBackupIsPieces']);
 for(const kind of ['throw','async','lost-answer','after-answer']) {
  let native,remoteWrites=0,pageWrites=0;
  class Port {
   constructor(){if(kind==='throw')throw new Error('CSP');native=this;queueMicrotask(()=>kind==='async'?this.onerror({message:'CSP'}):this.onmessage({data:{__rapierWorkerStarted:1}}));}
   postMessage(data){remoteWrites++;if(kind==='lost-answer')queueMicrotask(()=>this.onerror({message:'lost after commit'}));else this.onmessage({data:{id:data.id}});}
   terminate(){}
  }
  const indexedDB={open(){const request={result:{close(){},transaction(){const tx={objectStore(){return {put(){pageWrites++;return {};},delete(){}};},commit(){queueMicrotask(()=>tx.oncomplete());},abort(){}};return tx;}}};queueMicrotask(()=>request.onsuccess());return request;}};
  const ctx=vm.createContext({console,setTimeout,clearTimeout,indexedDB,_rapierDrawState:{},RapierWorkerExecution:{createWorkerExecution:args=>createWorkerExecution({...args,workerConstructor:Port})}});
  vm.runInContext(owner+';globalThis.store=_rapierDrawBackupIDB();',ctx);
  const write=()=>ctx.store.write('checkpoint',{text:'exact 雪😀'},{background:true,remove:['older']});
  if(kind==='lost-answer')await assert.rejects(write(),/lost after commit/);
  else await write();
  if(kind==='after-answer'){native.onerror({message:'lost after answer'});await assert.rejects(write(),/lost after answer/);}
  if(kind==='throw'||kind==='async'){assert.equal(pageWrites,1);assert.equal(remoteWrites,0);await write();assert.equal(pageWrites,2);}
  else {assert.equal(pageWrites,0);assert.equal(remoteWrites,1);}
 }
});
await check('asset preparation yields between canonical windows and preserves original definition spans',async()=>{
 const source=('Paragraph 雪😀.\r\n\r\n').repeat(1600)+'[dot]: data:image/png;base64,AAAA "Dot"\r\n';
 let turns=0,pulses=0;const timer=setInterval(()=>pulses++,0);
 let index;try {index=await parseAssetsWork(source,editorAcceptanceParser(),0,{yield:async()=>{turns++;await yieldWork();}});}finally{clearInterval(timer);}
 assert.ok(turns>1&&pulses>0);assert.equal(index.blocks.length,1);assert.equal(index.blocks[0].start,source.indexOf('[dot]'));assert.equal(index.blocks[0].source,'[dot]: data:image/png;base64,AAAA "Dot"');
 const abort=new AbortController();let stopped=0;await assert.rejects(parseAssetsWork(source,editorAcceptanceParser(),0,{signal:abort.signal,yield:async()=>{stopped++;abort.abort();await yieldWork(abort.signal);}}),{name:'AbortError'});assert.equal(stopped,1);
 console.log(JSON.stringify({assetWindows:turns,eventLoopPulses:pulses}));
});
await check('canonical parser equality, event-loop turns and cancellation across block windows',async()=>{
 const cases=[...markdownProfileCases(),...MARKDOWN_SEEDS.flatMap(seed=>[...generateMarkdown(seed,{count:16,maxBytes:4096})]),{name:'windows',text:('## Heading\r\n\r\n[link][ref] and [^note] *Café* 世界 😀.\r\n\r\n| a | b |\n| - | - |\n| x | `y` |\n\n').repeat(150)+'[ref]: https://example.com\n\n[^note]: Notes\n'}];
 let turns=0;
 for(const c of cases){const p=editorAcceptanceParser(),a={},b={};const expected=p.parse(c.text,a);const actual=await parseMarkdownWork(p,c.text,b,{yield:async()=>{turns++}});assert.deepEqual(acceptanceFingerprint(actual),acceptanceFingerprint(expected),c.name);assert.deepEqual(b,a,c.name+' environment');}
 let pulses=0;const pulse=setInterval(()=>pulses++,0);const controller=new AbortController();let slices=0;
 try {await assert.rejects(parseMarkdownWork(editorAcceptanceParser(),cases.at(-1).text,{}, {signal:controller.signal,yield:async()=>{if(++slices===4)controller.abort();await yieldWork(controller.signal);}}),{name:'AbortError'});}finally{clearInterval(pulse);}
 assert.ok(pulses>0);assert.equal(slices,4);console.log(JSON.stringify({parserCases:cases.length,turns,cancelSlices:slices,eventLoopPulses:pulses}));
});
await check('real Worker Find: UTF-16, hidden source, cancellation and stale requests',checkSourceFindWorker);
console.log(JSON.stringify({checks,ok:true}));
