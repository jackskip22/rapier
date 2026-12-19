#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash,webcrypto} from 'node:crypto';
const root=resolve(process.argv[2]||'.'),observe=process.argv.includes('--observe');
const code=await readFile(resolve(root,'sw.js'),'utf8');
const partsSource=await readFile(resolve(root,'shell/parts.js'),'utf8');
const members=['rapier.html','manifest.json','icon-192.png','icon-512.png'];
const {indexedDbDouble}=await import(pathToFileURL(resolve(root,'tools/witnesses/_notes-idb-double.mjs')));
const encodedParts=/const SHELL_PARTS = (\[[^\n]*\]);/.exec(code)?.[1];
assert(encodedParts,'The built worker must declare its pinned parts');
const parts=JSON.parse(encodedParts);
assert(parts.length,'The built worker must pin at least one part');
const bodies=new Map(await Promise.all([...members.map(n=>[n,n]),...parts.map(part=>[part.file,'parts/'+part.file])]
  .map(async([n,at])=>[n,await readFile(resolve(root,at))])));
for(const part of parts) {
  const body=bodies.get(part.file);
  assert.equal(body.length,part.bytes,part.file+': built part length matches its pin');
  assert.equal(createHash('sha384').update(body).digest('base64'),part.sri,part.file+': built part digest matches its pin');
}
const previousParts=new Map(parts.map(part=>['parts/rapier-'+part.id+'-0000000000000000.txt',
  {bytes:new Uint8Array([1,2,3]),savedAt:5}]));
const oldestParts=new Map(parts.map(part=>['parts/rapier-'+part.id+'-1111111111111111.txt',
  {bytes:new Uint8Array([4,5,6]),savedAt:1}]));
const usedPartsDisk=()=>indexedDbDouble({records:new Map([['files',new Map([...previousParts,...oldestParts])]])});
const partsDisk=usedPartsDisk(),partFetches=[];
const keptPartsExact=disk=>parts.every(part=>Buffer.from(disk.table('files').get('parts/'+part.file)?.bytes||[])
  .equals(bodies.get(part.file)));
let partsReadyAtFirstShellOpen;
const records=new Map(),attempts=[];let failOnce=true,skips=0;
const scope='https://probe.invalid/rapier/';
const key=request=>typeof request==='string'?request:request.url;
const caches={
  async keys(){return [...records.keys()];},
  async delete(name){return records.delete(name);},
  async open(name){
    if(name.startsWith('rapier-shell:')&&partsReadyAtFirstShellOpen===undefined)partsReadyAtFirstShellOpen=keptPartsExact(partsDisk);
    if(!records.has(name))records.set(name,new Map());const entries=records.get(name);return {
    async put(request,response){const url=key(request);attempts.push(url);
      if(failOnce&&url.endsWith('/rapier.html')){failOnce=false;throw new DOMException('interrupted cache write','QuotaExceededError');}
      entries.set(url,response.clone());
    },
    async match(request){return entries.get(key(request))?.clone();},
    async keys(){return [...entries.keys()].map(url=>new Request(url));},
    async delete(request){return entries.delete(key(request));}
  };}
};
const emptyCache={async open(){return {async match(){return undefined;}};}};
function worker({tamper=false,tamperPart=null,unreachablePart=null,network=null,cacheStorage=caches,disk=partsDisk}={}) {
  const listeners=new Map();
  const self={location:new URL('sw.js',scope),registration:{scope},
    addEventListener:(type,handler)=>listeners.set(type,handler),
    skipWaiting:async()=>{skips++;},clients:{claim:async()=>{}}};
  const context=vm.createContext({self,caches:cacheStorage,URL,Request,Response,Headers,TextEncoder,Uint8Array,ArrayBuffer,
    TransformStream,AbortController,AbortSignal,DOMException,setTimeout,clearTimeout,crypto:webcrypto,console,
    btoa,indexedDB:disk.factory,
    fetch:network||(async request=>{
      const url=key(request),name=new URL(url).pathname.split('/').pop(),body=bodies.get(name);
      assert(body,'unexpected URL '+url);
      if(name===unreachablePart)throw new TypeError('network unavailable');
      if(parts.some(part=>part.file===name)&&disk===partsDisk)partFetches.push(name);
      const type=name.endsWith('.html')?'text/html':name.endsWith('.json')?'application/json':name.endsWith('.txt')?'text/plain':'image/png';
      let served=tamper&&name==='rapier.html'?Buffer.from('wrong release'):body;
      if(name===tamperPart){served=Buffer.from(body);served[Math.floor(served.length/2)]^=1;}
      const response=new Response(served,{headers:{'Content-Type':type}});
      Object.defineProperty(response,'url',{value:url});return response;
    })});
  vm.runInContext(code,context,{filename:'sw.js',timeout:20000});
  return {async install(){let promise;listeners.get('install')({waitUntil:value=>{promise=value;}});assert(promise);return promise;},
    navigate(path='') {
      const request=new Request(new URL(path,scope));
      Object.defineProperty(request,'mode',{value:'navigate'});
      let response;listeners.get('fetch')({request,preloadResponse:Promise.resolve(undefined),respondWith:value=>{response=value;}});
      assert(response);return response;
    }};
}
const first=worker();let initialFailure,initialFailureMessage;
try{await first.install();}catch(error){initialFailure=error.name;initialFailureMessage=error.message;}
await new Promise(resolve=>setImmediate(resolve));
const generation=[...records.keys()].find(name=>name.startsWith('rapier-shell:'));
assert(generation,'First install did not create its cache: '+initialFailure+': '+initialFailureMessage);
const missingAfterFailure=members.filter(name=>!records.get(generation).has(new URL(name,scope).href));
const second=worker();await second.install();
const missingAfterRetry=members.filter(name=>!records.get(generation).has(new URL(name,scope).href));
const corruptDisk=usedPartsDisk(),skipsBeforeCorrupt=skips;let corruptPartFailure,corruptCacheOpened=false;
const unopenedCache={async keys(){return [];},async open(){corruptCacheOpened=true;throw new Error('unexpected shell cache open');}};
try{await worker({disk:corruptDisk,tamperPart:parts[0].file,cacheStorage:unopenedCache}).install();}
catch(error){corruptPartFailure=error.message;}
const corruptPartDidNotSkip=skips===skipsBeforeCorrupt;
const flakyDisk=usedPartsDisk(),skipsBeforeFlaky=skips;let flakyFailure;
try{await worker({disk:flakyDisk,unreachablePart:parts[0].file}).install();}catch(error){flakyFailure=error.message;}
const flakyKept=parts.slice(1).every(part=>Buffer.from(flakyDisk.table('files').get('parts/'+part.file)?.bytes||[]).equals(bodies.get(part.file)))&&
  !flakyDisk.table('files').has('parts/'+parts[0].file);
const unavailable=async()=>{throw new TypeError('network unavailable');};
const offlineWorker=worker({network:unavailable});
const doors={};
for(const path of ['','rapier.html','notes','draw','watercolor','watercolor?x=1','notes?x=1','privacy','commercial']) {
  const response=await offlineWorker.navigate(path);
  doors[path||'/']=response.ok&&Buffer.from(await response.arrayBuffer()).equals(bodies.get('rapier.html'));
}
const canonical={};
for(const path of ['notes/','draw/','watercolor/','privacy/','commercial/','notes/?x=1']) {
  const response=await offlineWorker.navigate(path),expected=new URL(path,scope);
  expected.pathname=expected.pathname.slice(0,-1);
  canonical[path]=response.status===308&&response.headers.get('Location')===expected.href;
}
const strangers={};
for(const path of ['agents','notes/x','notesx','draw.html','rapier.htmlx','commercial/x']) {
  strangers[path]=(await offlineWorker.navigate(path)).status===503;
}
const skipsBeforeTamper=skips;let tamperFailure;
try{await worker({tamper:true}).install();}catch(error){tamperFailure=error.message;}
const drain=()=>new Promise(resolve=>setImmediate(resolve));
function incoming(init={}) {
  let controller;
  const body=new ReadableStream({start(value){controller=value;}});
  return {response:new Response(body,{headers:{'Content-Type':'text/html; charset=utf-8'},...init}),controller};
}
async function received(promise) {
  const response=await promise;
  return {response,bytes:Buffer.from(await response.arrayBuffer())};
}
const newer=Buffer.concat([bodies.get('rapier.html'),Buffer.from('\n')]),split=Math.floor(newer.length/2);
const policy="default-src 'none'; script-src 'unsafe-inline' 'wasm-unsafe-eval' blob:";
const complete=incoming({status:203,statusText:'Non-Authoritative Information',headers:{
  'Content-Type':'text/html; charset=utf-8','Content-Security-Policy':policy,'X-Content-Type-Options':'nosniff',
  'Referrer-Policy':'no-referrer','Content-Encoding':'gzip','Content-Length':'1'
}});
let completeDelivered=false;
const completeResponse=worker({network:async()=>complete.response,cacheStorage:emptyCache}).navigate()
  .then(value=>{completeDelivered=true;return value;});
complete.controller.enqueue(newer.subarray(0,split));await drain();
const completeDeliveredEarly=completeDelivered;
complete.controller.enqueue(newer.subarray(split));complete.controller.close();
const completeResult=await received(completeResponse);
const interrupted=incoming();
const interruptedResponse=worker({network:async()=>interrupted.response,cacheStorage:emptyCache}).navigate();
interrupted.controller.enqueue(newer.subarray(0,split));await drain();
interrupted.controller.error(new Error('navigation body interrupted'));
const interruptedResult=await received(interruptedResponse);
const installed=await received(worker({network:async()=>new Response(newer,{headers:{'Content-Type':'text/html'}})}).navigate('draw'));
const damaged=Buffer.from(bodies.get('rapier.html'));damaged[Math.floor(damaged.length/2)]^=1;
function storedPage(body,headers={'Content-Type':'text/html; charset=utf-8'}) {
  return {async open(){return {async match(){return new Response(body,{headers});}};}};
}
const damagedIncoming=incoming();let damagedDelivered=false;
const damagedResponse=worker({network:async()=>damagedIncoming.response,cacheStorage:storedPage(damaged)}).navigate()
  .then(value=>{damagedDelivered=true;return value;});
damagedIncoming.controller.enqueue(newer.subarray(0,split));await drain();
const damagedDeliveredEarly=damagedDelivered;
damagedIncoming.controller.enqueue(newer.subarray(split));damagedIncoming.controller.close();
const damagedResult=await received(damagedResponse);
const offlineFailure=async cacheStorage=>(await worker({cacheStorage,network:unavailable}).navigate()).status;
const damagedOffline=await offlineFailure(storedPage(damaged));
const truncatedOffline=await offlineFailure(storedPage(damaged.subarray(0,split)));
const mistypedOffline=await offlineFailure(storedPage(bodies.get('rapier.html'),{'Content-Type':'text/plain'}));
const uncachedOffline=await offlineFailure(emptyCache);
const hostRedirect={ok:false,type:'opaqueredirect',status:0,body:null,headers:new Headers()};
const redirectAnswer=await worker({network:async()=>hostRedirect}).navigate('external-document');
const notFound=await worker({network:async()=>new Response('Missing',{status:404})}).navigate('notes/x');
const retained=await received(offlineWorker.navigate());
const checks={
  usedPartsCommittedBeforeShellCacheOpened:partsReadyAtFirstShellOpen===true,
  usedPartsMatchEveryReleasePin:keptPartsExact(partsDisk),
  earlierPartCopiesRetained:[...previousParts].every(([key,value])=>
    Buffer.from(partsDisk.table('files').get(key)?.bytes||[]).equals(Buffer.from(value.bytes))),
  olderPartCopiesDeleted:[...oldestParts.keys()].every(key=>!partsDisk.table('files').has(key)),
  keptPartsReadableByNextRelease:parts.every(part=>{const record=partsDisk.table('files').get('parts/'+part.file);
    return record?.format===Number(/const FORMAT = (\d+)/.exec(partsSource)?.[1])&&record.sri===part.sri&&record.size===part.bytes;}),
  unreachablePartDoesNotFailInstall:flakyFailure===undefined&&flakyKept&&skips>skipsBeforeFlaky,
  cachedPartRetryNeedsNoNetwork:partFetches.length===parts.length&&parts.every(part=>partFetches.filter(file=>file===part.file).length===1),
  corruptedPartRefusedBeforeShellCache:corruptPartFailure==='invalid part: '+parts[0].file&&!corruptCacheOpened&&corruptPartDidNotSkip&&
    !corruptDisk.table('files').has('parts/'+parts[0].file),
  initialFailureCorrect:initialFailure==='QuotaExceededError',
  firstInstallIncomplete:missingAfterFailure.includes('rapier.html'),
  retryFillsEveryMember:missingAfterRetry.length===0,
  offlineDoorsKeepExactPage:Object.values(doors).every(Boolean),
  slashDoorsKeepStorageOriginAndQuery:Object.values(canonical).every(Boolean),
  offlineStrangersRefused:Object.values(strangers).every(Boolean),
  mismatchedReleaseRefused:!!tamperFailure&&skips===skipsBeforeTamper,
  incompleteNetworkPageNotDelivered:!completeDeliveredEarly,
  completeNetworkPageExact:completeResult.bytes.equals(newer),
  networkStatusAndPolicyPreserved:completeResult.response.status===203&&completeResult.response.statusText==='Non-Authoritative Information'&&
    completeResult.response.headers.get('Content-Security-Policy')===policy&&completeResult.response.headers.get('X-Content-Type-Options')==='nosniff'&&
    completeResult.response.headers.get('Referrer-Policy')==='no-referrer',
  decodedBodyHeadersCorrect:!completeResult.response.headers.has('Content-Encoding')&&!completeResult.response.headers.has('Content-Length'),
  interruptedUncachedPageRefused:interruptedResult.response.status===503,
  installedReleaseCannotMixWithUnadmittedNetworkPage:installed.bytes.equals(bodies.get('rapier.html')),
  damagedCacheCannotDeliverPartialNetworkPage:!damagedDeliveredEarly,
  damagedCacheUsesCompleteNetworkPage:damagedResult.bytes.equals(newer),
  damagedCacheOfflineRefused:damagedOffline===503,
  truncatedCacheOfflineRefused:truncatedOffline===503,
  wrongContentTypeRefused:mistypedOffline===503,
  firstVisitOfflineRefused:uncachedOffline===503,
  unknownHostRedirectPreserved:redirectAnswer===hostRedirect,
  unknownHost404Preserved:notFound.status===404,
  networkCannotReplaceInstalledBytes:retained.bytes.equals(bodies.get('rapier.html')),
};
console.log(JSON.stringify({root,node:process.version,serviceWorkerSha256:createHash('sha256').update(code).digest('hex'),
  artifactSha256:createHash('sha256').update(bodies.get('rapier.html')).digest('hex'),
  scope:'actual install/fetch handlers; native Fetch/Streams; explicit CacheStorage/IndexedDB/network doubles; no browser claim',
  mode:observe?'baseline observation':'regression assertions',checks,
  observed:{initialFailure,initialFailureMessage,missingAfterFailure,missingAfterRetry,skipWaitingCalls:skips,cachePutAttempts:attempts.length,
    pinnedParts:parts.map(({id,file,bytes,sri})=>({id,file,bytes,sri})),partFetches,corruptPartFailure,
    doors,canonical,strangers,tamperFailure,completeDeliveredEarly,damagedDeliveredEarly}},null,2));
if(Object.values(checks).some(value=>!value)&&!observe)process.exitCode=1;
