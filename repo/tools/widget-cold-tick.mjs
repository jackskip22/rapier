import assert from 'node:assert/strict';
import {readFile,writeFile,mkdtemp,mkdir,rm} from 'node:fs/promises';
import {tmpdir,cpus,platform,arch} from 'node:os';
import {join,dirname,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {performance} from 'node:perf_hooks';
const SELF=fileURLToPath(import.meta.url);
const digest=b=>createHash('sha256').update(b).digest('hex');
const COUNT=5000, TARGET='note-00000.md';
const channel=()=>({postMessage(){},addEventListener(){},removeEventListener(){},close(){}});
const fingerprint=files=>digest(Buffer.concat([...files].sort(([a],[b])=>a<b?-1:1).map(([name,bytes])=>Buffer.from(name+'\0'+bytes.length+'\0'+digest(bytes)+'\n'))));

export async function seed(path) {
  const {emptyIndex,reconcile,admitIdentities,serializeIndex}=await import('../notes/model.mjs');
  const files=new Map();
  for(let i=0;i<COUNT;i++) {
    const name='note-'+String(i).padStart(5,'0')+'.md', eol=i%3===0?'\r\n':'\n';
    const paragraphs=Array.from({length:1+i%17},(_,n)=>`Paragraph ${n+1}, note ${i}: words to keep, 日本語 and mushrooms. A useful remembered detail, not a repeated empty note.`);
    const text=(i===0?'\ufeff':'')+['# Note '+i,'','- [ ] Keep this task','- [x] Completed task','- [ ] Another task','',...paragraphs,...(i%10===0?['','![Picture](media/pixel.png)']:[]),''].join(eol);
    files.set(name,Buffer.from(text));
  }
  const index=reconcile(emptyIndex(),[...files.keys()]).index;
  index.folderDeviceId='r4cold';
  admitIdentities(index,'r4cold');
  const denied=[];
  for(let i=0;i<COUNT;i++) {
    const name='note-'+String(i).padStart(5,'0')+'.md';
    Object.assign(index.notes[name],{created:1700000000000+i,modified:1700000000000+i});
    if(i===0) index.notes[name].pinned=true;
    else if(i<=20) {index.notes[name].archived=true;denied.push(name);}
    else if(i<=40) {index.notes[name].trashed=true;denied.push(name);}
  }
  files.set('notes.json',Buffer.from(serializeIndex(index)));
  files.set('media/pixel.png',Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jw1sAAAAASUVORK5CYII=','base64'));
  const manifest={name:'r4-cold-5000-v1',notes:COUNT,target:TARGET,denied,allowed:COUNT-denied.length,noteBytes:[...files].filter(([n])=>n.endsWith('.md')).reduce((s,[,b])=>s+b.length,0),sidecarBytes:files.get('notes.json').length,files:files.size,sha256:fingerprint(files)};
  await writeFile(path,JSON.stringify({manifest,files:[...files].map(([name,b])=>[name,b.toString('base64')])}));
  return manifest;
}
export async function coldSample(path) {
  const fixture=JSON.parse(await readFile(path,'utf8'));
  const files=new Map(fixture.files.map(([n,b])=>[n,new Uint8Array(Buffer.from(b,'base64'))]));
  assert.equal(fingerprint(files),fixture.manifest.sha256,'fixture exact-byte identity');
  const originals=new Map([...files].map(([n,b])=>[n,b.slice()]));
  const moduleStart=performance.now();
  const [{createFolder},{createNativeByteStore,createNativeNotesLocks},{createWidgetNotes,WIDGET_LIMITS},{fakeNativeBridge}]=await Promise.all([
    import('../notes/folder.mjs'),import('../notes/native-store.mjs'),import('../notes/widget.mjs'),import('./a32/fake-native-bridge.mjs')]);
  const moduleLoadMs=performance.now()-moduleStart;
  const stages={open:{},projection:{},tick:{},verification:{}}, noteReads={open:[],projection:[],tick:[],verification:[]};
  let stage='open';
  const bridge=fakeNativeBridge(files);
  const call=async(op,args)=>{
    const result=await bridge.call(op,args), name=op.replace(/^notes\.store\./,'');
    const s=stages[stage]; s[name]=(s[name]||0)+1;
    if(name==='read.begin' && args.name==='notes.json') {s.sidecarReads=(s.sidecarReads||0)+1;s.sidecarReadBytes=(s.sidecarReadBytes||0)+(result.size||0);}
    if(name==='read.begin' && originals.has(args.name) && args.name.endsWith('.md')) noteReads[stage].push(args.name);
    if(name==='read.chunk') s.readBytes=(s.readBytes||0)+args.size;
    if(name==='write.chunk') s.writeBytes=(s.writeBytes||0)+args.bytes.length;
    bridge.events.length=0;
    return result;
  };
  const start=performance.now();
  const store=createNativeByteStore({call}); await store.prepare();
  assert(await store.stat('notes.json'),'editor sidecar exists before the widget opens');
  let folder=createFolder({store,locks:createNativeNotesLocks({call}),channel:channel(),shared:true});
  const opened=await folder.read();
  const openEnd=performance.now(); stage='projection';
  const widget=createWidgetNotes(folder);
  const projection=await widget.snapshot();
  const projectionEnd=performance.now(); stage='tick';
  const action=projection.notes[0]?.checks[0]?.action;
  assert.equal(action?.file,TARGET,'pinned target and real checkbox action must exist');
  const result=await widget.tick(action);
  const end=performance.now(); stage='verification';

  assert.equal(opened.files.length,COUNT,'full folder opened');
  assert.equal(noteReads.open.length,0,'opening must not hydrate all note bodies');
  assert.equal(projection.notes.length,WIDGET_LIMITS.notes,'default production projection, not a one-note shortcut');
  assert.equal(projection.remaining,fixture.manifest.allowed-WIDGET_LIMITS.notes);
  assert.equal(new Set(projection.notes.map(r=>r.file)).size,WIDGET_LIMITS.notes);
  for(const denied of fixture.manifest.denied) {
    assert(!projection.notes.some(r=>r.file===denied),'protected entry projected');
    assert(!noteReads.projection.includes(denied),'protected body transferred');
  }
  assert.equal(new Set(noteReads.projection).size,WIDGET_LIMITS.notes,'real note reads under the default bound');
  assert.equal(result.already,false,'a cold unchecked task really committed');
  assert.equal(result.file,TARGET);
  const original=originals.get(TARGET), saved=files.get(TARGET);
  assert.equal(saved.length,original.length,'tick cannot rewrite other bytes');
  const differences=[...original.keys()].filter(i=>original[i]!==saved[i]);
  assert.equal(differences.length,1,'exactly one changed byte');
  assert.equal(original[differences[0]],32);assert.equal(saved[differences[0]],120);
  assert.equal(digest(saved),action.after,'durable bytes match the inspected action');
  const changed=[];
  for(const [name,b] of originals) {assert(files.has(name),'file lost '+name);if(!Buffer.from(files.get(name)).equals(b))changed.push(name);}
  assert.deepEqual(changed.sort(),[TARGET,'notes.json'].sort(),'no unrelated file changes');
  const added=[...files.keys()].filter(name=>!originals.has(name));
  assert(added.includes('history/manifests/'+action.id.replace(':','!')+'.json')&&added.every(name=>name.startsWith('history/')),'no leftover journal or dropped object: '+JSON.stringify(added));
  folder.close(); bridge.powerLoss();
  const reopenedBridge=fakeNativeBridge(files), again=createNativeByteStore({call:reopenedBridge.call}); await again.prepare();
  folder=createFolder({store:again,locks:createNativeNotesLocks({call:reopenedBridge.call}),channel:channel(),shared:true});
  const reopened=await folder.read({bodies:[TARGET]});
  assert.equal(reopened.files.length,COUNT); assert.deepEqual(reopened.bodies.get(TARGET),saved);
  assert.equal(reopened.index.notes[TARGET].id,action.id);
  assert.equal(reopened.index.notes[TARGET].revision,'sha256:'+action.after);
  const {parseCanonical,manifestName}=await import('../notes/history.mjs');
  const canonical=parseCanonical(files.get('history/'+manifestName(action.id)),{noteId:action.id,now:Date.now(),text:Buffer.from(saved).toString('utf8')});
  assert.equal(canonical.ledger.head.sha256,action.after,'canonical history holds the ticked bytes');
  assert.equal(canonical.ledger.records.at(-1).transaction.operation,'notes.widget.tick','tick is the latest canonical act');
  for(const [name,entry] of Object.entries(opened.index.notes)) {
    const expected=structuredClone(entry), actual=structuredClone(reopened.index.notes[name]);
    if(name===TARGET) {delete expected.revision;delete actual.revision;delete expected.modified;delete actual.modified;expected.canonicalHistory=canonical.ledger.sha256;}
    assert.deepEqual(actual,expected,'metadata custody '+name);
  }
  assert.equal(bridge.readers.size+bridge.writers.size,0,'closed native resources');
  assert.equal(reopenedBridge.readers.size+reopenedBridge.writers.size,0);
  folder.close();reopenedBridge.powerLoss();
  return {pid:process.pid,node:process.version,fixture:fixture.manifest,
    milliseconds:{open:openEnd-start,projection:projectionEnd-openEnd,tick:end-projectionEnd,total:end-start,moduleLoadExcluded:moduleLoadMs},
    operations:{open:stages.open,projection:stages.projection,tick:stages.tick},
    proof:{opened:opened.files.length,projected:projection.notes.length,denied:fixture.manifest.denied.length,remaining:projection.remaining,openedBodies:noteReads.open.length,projectionBodies:new Set(noteReads.projection).size,tickBodies:new Set(noteReads.tick).size,changedFiles:changed.sort(),changedNoteBytes:differences.length,otherNotesPreserved:COUNT-1,reopened:true}};
}
export async function measure({runs=5,out}={}) {
  assert(Number.isSafeInteger(runs)&&runs>=1&&runs<=20,'runs must be 1..20');
  const temp=await mkdtemp(join(tmpdir(),'rapier-widget-cold-'));
  try {
    const input=join(temp,'fixture.json');const fixture=await seed(input),samples=[];
    for(let n=0;n<runs;n++) {
      const result=spawnSync(process.execPath,[SELF,'--worker='+input],{encoding:'utf8',maxBuffer:8*1024*1024,timeout:180000});
      assert(!result.error&&result.status===0,'cold worker failed: '+(result.stderr||result.error));
      const sample=JSON.parse(result.stdout);assert.equal(sample.fixture.sha256,fixture.sha256);samples.push(sample);
    }
    assert.equal(new Set(samples.map(s=>s.pid)).size,runs,'fresh process for each sample');
    const summary={};
    for(const field of ['open','projection','tick','total','moduleLoadExcluded']) {
      const sorted=samples.map(s=>s.milliseconds[field]).sort((a,b)=>a-b),m=Math.floor(sorted.length/2);
      summary[field]={medianMs:sorted.length%2?sorted[m]:(sorted[m-1]+sorted[m])/2,worstMs:sorted.at(-1)};
    }
    const receipt={measuredAt:new Date().toISOString(),method:'fresh Node process; existing native byte-store/locks and JS folder owner; one metadata open + one default 100-row widgetMayRead-gated snapshot + one journalled tick; setup, module import and post-commit verification excluded',limits:'native platform I/O and notification doubles only; no OS file latency, WebView startup, UI render, Binder scheduling, contention or phone CPU measured; no latency ceiling/pass claim',environment:{node:process.version,canonicalNode:'v22.22.2',platform:platform(),arch:arch(),cpu:cpus()[0]?.model},fixture,summary,samples};
    if(out){await mkdir(dirname(resolve(out)),{recursive:true});await writeFile(out,JSON.stringify(receipt,null,2)+'\n');}
    return receipt;
  } finally {await rm(temp,{recursive:true,force:true});}
}
if(process.argv[1]&&resolve(process.argv[1])===SELF) {
  const worker=process.argv.find(a=>a.startsWith('--worker='));
  const job=worker ? coldSample(worker.slice(9)) : measure({runs:Number(process.argv.find(a=>a.startsWith('--runs='))?.slice(7)||5),out:process.argv.find(a=>a.startsWith('--out='))?.slice(6)});
  job.then(r=>console.log(JSON.stringify(r,null,2))).catch(e=>{console.error(e);process.exitCode=1;});
}
