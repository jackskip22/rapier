import assert from 'node:assert/strict';
import {createOwner, OWNER_JOURNAL_FILE} from '../notes/owner.mjs';
import {emptyIndex, reconcile, admitIdentities, serializeIndex} from '../notes/model.mjs';
import {sha256, exactBytes} from '../notes/integrity.mjs';
import {withBackupManifest} from '../notes/restore.mjs';
const te=new TextEncoder(), td=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});
const text=value=>td.decode(value), clone=value=>JSON.parse(JSON.stringify(value));
const stamp=1800000000000, next='\ufeff# Exact\r\n\r\nNew 日本語 words.  \r\n';
const disk=rows=>[...rows].sort(([a],[b])=>a<b?-1:a>b?1:0).map(([name,bytes])=>[name,Buffer.from(bytes).toString('base64')]);
async function seed() {
 const data=new Map([['A.md',te.encode('\ufeff# Exact\r\n\r\nOriginal 日本語.  \r\n')],['B.md',te.encode('[A](A.md)\n')],['Kept.md',te.encode('# Unrelated\n')]]);
 const index=reconcile(emptyIndex(),[...data.keys()]).index;index.folderDeviceId='z15';index.folderGeneration=9;admitIdentities(index,'z15');
 index.extension=JSON.parse('{"__proto__":{"literal":"kept"},"constructor":{"prototype":{"literal":"kept"}},"unchanged":[null,"日本語",3]}');
 index.notes['A.md'].extension={retained:['a',false,null]};
 data.set('notes.json',te.encode('\ufeff'+serializeIndex(index).replace(/\n/g,'\r\n')));return data;
}
function rig(input,{cut=0,hook}={}) {
 const data=new Map([...input].map(([name,bytes])=>[name,bytes.slice()]));let steps=0,fired=false,armed=true;const trace=[];
 const at=async(position,op,name,bytes)=>{trace.push([position,op,name]);if(armed&&++steps===cut){fired=true;throw Error('Z15 power cut');}await hook?.({position,op,name,bytes,data});};
 const store={
  read:async name=>{await at('before','read',name);const bytes=data.get(name)?.slice()??null;await at('after','read',name,bytes);return bytes;},
  write:async(name,bytes)=>{await at('before','write',name,bytes);data.set(name,bytes.slice());await at('after','write',name,bytes);},
  remove:async name=>{await at('before','remove',name);data.delete(name);await at('after','remove',name);},
  list:async(prefix='')=>{await at('before','list',prefix);const names=[...data.keys()].filter(name=>prefix?name.startsWith(prefix+'/')&&!name.slice(prefix.length+1).includes('/'):!name.includes('/')).map(name=>prefix?name.slice(prefix.length+1):name);await at('after','list',prefix);return names;},
 };
 return {data,store,trace,get steps(){return steps;},get fired(){return fired;},disarm(){armed=false;},open:()=>createOwner({store,shared:false,clock:()=>stamp})};
}
async function operate(owner,kind) {
 return owner.transact('notes',async({index,readBodies})=>{
  const bodies=await readBodies(['A.md']),old=await sha256(bodies.get('A.md'));
  if(kind==='rename') {
   const entry=index.notes['A.md'];delete index.notes['A.md'];index.notes['Renamed.md']=entry;
   return {kind:'rename',index,writes:[{file:'Renamed.md',bytes:bodies.get('A.md'),createOnly:true},{file:'B.md',text:'[A](Renamed.md)\n',expectedDigest:await sha256('[A](A.md)\n'),requires:'Renamed.md'}],removes:[{file:'A.md',expectedDigest:old,requires:'Renamed.md'}]};
  }
  index.notes['A.md'].revision='sha256:'+await sha256(next);index.notes['A.md'].modified=stamp;
  index.extension.__proto__.literal='changed literal data';index.extension.constructor.prototype.literal='changed data too';
  index.extension.added={array:[false,'kept']};delete index.extension.unchanged;
  return {kind:'save',index,writes:[{file:'A.md',text:next,expectedDigest:old}]};
 },{brief:true});
}
export async function z15OwnerProofs() {
 const original=await seed(),before=disk(original);let cuts=0,groups=0;
 for(const kind of ['save','rename']) {
  const complete=rig(original),owner=complete.open();await operate(owner,kind);owner.close();const after=disk(complete.data),steps=complete.steps;
  assert(!complete.data.has(OWNER_JOURNAL_FILE));assert.deepEqual(complete.data.get('Kept.md'),original.get('Kept.md'));
  for(let cut=1;cut<=steps;cut++) {
   const f=rig(original,{cut}),one=f.open();try{await operate(one,kind);}catch(error){assert.match(error.message,/Z15 power cut/);}finally{one.close();}
   assert(f.fired,'every storage boundary must actually be reached: '+kind+' '+cut);f.disarm();const two=f.open();await two.read('notes');two.close();
   const actual=disk(f.data);assert(JSON.stringify(actual)===JSON.stringify(before)||JSON.stringify(actual)===JSON.stringify(after),'a '+kind+' cut recovers byte-for-byte before or after: '+cut+' '+JSON.stringify(f.trace[cut-1]));cuts++;
  }
  groups++;
 }
 assert.equal({}.literal,undefined,'unknown JSON prototype keys remain data');
 {
  let fired=false;const f=rig(original,{hook:({position,op,name})=>{if(!fired&&position==='before'&&op==='remove'&&name===OWNER_JOURNAL_FILE){fired=true;throw Error('stop before retirement');}}});
  const owner=f.open();await assert.rejects(operate(owner,'save'),/stop before retirement/);owner.close();
  f.data.set('A.md',te.encode('Foreign words after publication.\n'));const reopened=f.open();await reopened.read('notes');reopened.close();assert.equal(text(f.data.get('A.md')),'Foreign words after publication.\n');assert(!f.data.has(OWNER_JOURNAL_FILE));groups++;
 }
 for(const when of ['body','pending']) {
  let injected=false;const f=rig(original,{hook:({position,op,name,data})=>{if(!injected&&position==='after'&&op==='write'&&name===(when==='body'?'A.md':OWNER_JOURNAL_FILE)) {injected=true;const value=JSON.parse(text(data.get('notes.json')).replace(/^\ufeff/,''));value.foreign='exact foreign metadata';data.set('notes.json',te.encode(JSON.stringify(value)));if(when==='pending')throw Error('stop after journal');}}});
  const owner=f.open();await assert.rejects(operate(owner,'save'));owner.close();const saved=f.data.get('notes.json').slice();assert(f.data.has(OWNER_JOURNAL_FILE));
  const reopened=f.open();await assert.rejects(reopened.read('notes'),error=>error.code==='changed');reopened.close();assert.deepEqual(f.data.get('notes.json'),saved);assert.equal(JSON.parse(text(saved)).foreign,'exact foreign metadata');groups++;
 }
 for(const bytes of [te.encode('private unrelated file'),te.encode('{"version":1}'),te.encode('{"version":2,"baseGeneration":9,"generation":10}')]) {
  const f=rig(original);f.data.set(OWNER_JOURNAL_FILE,bytes);const owner=f.open();await assert.rejects(owner.read('notes'),error=>error.code==='corrupt');owner.close();assert.deepEqual(f.data.get(OWNER_JOURNAL_FILE),bytes);assert.deepEqual(f.data.get('A.md'),original.get('A.md'));groups++;
 }
 {
  let stopped=false;const f=rig(original,{hook:({position,op,name})=>{if(!stopped&&position==='after'&&op==='write'&&name===OWNER_JOURNAL_FILE){stopped=true;throw Error('journal captured');}}});
  const owner=f.open();await assert.rejects(operate(owner,'save'),/journal captured/);owner.close();const journal=JSON.parse(text(f.data.get(OWNER_JOURNAL_FILE)));
  for(const roots of [[{path:['constructor','prototype','polluted'],value:true}],[{path:['extension'],value:{}},{path:['extension','nested'],value:true}]]) {
   const corrupt=rig(original);corrupt.data.set(OWNER_JOURNAL_FILE,te.encode(JSON.stringify({...journal,delta:{...journal.delta,root:roots}})));const reader=corrupt.open();await assert.rejects(reader.read('notes'),error=>error.code==='corrupt');reader.close();assert.equal({}.polluted,undefined);assert.deepEqual(corrupt.data.get('A.md'),original.get('A.md'));
  }groups++;
  for(const invalid of ['not-a-stable-id','z15:2']) {
   const corrupt=rig(original),bad=clone(journal),entry=bad.delta.notes.find(row=>row.file==='A.md');entry.id=invalid;entry.entry.id=invalid;
   corrupt.data.set(OWNER_JOURNAL_FILE,te.encode(JSON.stringify(bad)));const reader=corrupt.open();await assert.rejects(reader.read('notes'),error=>error.code==='corrupt');reader.close();assert.deepEqual(corrupt.data.get('A.md'),original.get('A.md'),'invalid pending identity must refuse before a body write');
  }groups++;
  await assert.rejects(withBackupManifest([...f.data].map(([name,bytes])=>({name,bytes})),{appVersion:'Z15',stamp}),/journal|pending/);groups++;
 }
 {
  let inserted=false;const f=rig(original,{hook:({position,op,name,data})=>{if(!inserted&&position==='before'&&op==='read'&&name==='A.md'){inserted=true;data.set(OWNER_JOURNAL_FILE,te.encode('{"version":2}'));}}});
  const owner=createOwner({store:f.store,shared:true});await assert.rejects(owner.read('notes',{bodies:['A.md']}),error=>error.code==='busy');owner.close();assert(inserted);groups++;
 }
 const detail=`Z15 ${cuts} before/after storage cuts recovered exact before-or-after bytes; ${groups} groups cover save/rename, publication cleanup, foreign sidecars, literal prototype keys, retired formats, reserved-name collision, backup and read-only brackets`;
 console.log(detail);return detail;
}
if(process.argv[1]&&new URL(import.meta.url).pathname===process.argv[1])z15OwnerProofs().catch(error=>{console.error(error.stack);process.exitCode=1;});
