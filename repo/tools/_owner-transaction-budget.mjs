// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {resolve, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {seed} from './widget-cold-tick.mjs';
import {sampleChild} from './owner-transaction-cost.mjs';
const SELF=fileURLToPath(import.meta.url), REPO=fileURLToPath(new URL('../',import.meta.url));
export async function ownerCostBudget(repo=REPO) {
 const temp=await mkdtemp(join(tmpdir(),'rapier-owner-budget-')), failures=[], lines=[];
 const cell=(name,actual,ceiling)=>{ const ok=actual<=ceiling, line=`Z15 ${name}: ${ok?'GREEN':'RED'} actual=${actual} ceiling=${ceiling}`; console.log(line); lines.push(line); if(!ok)failures.push(line); };
 try {
  const fixture=join(temp,'fixture.json'); await seed(fixture);
  const run=kind=>sampleChild({repo:resolve(repo),fixture,kind,instrumented:true});
  const metadata=run('owner:metadata'), save=run('owner:save'), create=run('folder:create');
  const count=(sample,label)=>sample.functions[label]?.calls||0;
  cell('recovery-copy-budget',count(metadata,'owner.copy'),2);
  cell('note-hash-proof-budget',count(save,'integrity.sha256')-count(metadata,'integrity.sha256'),5);
  cell('verified-byte-scan-without-per-byte-callback',count(metadata,'owner.equal.every'),0);
  assert.equal(count(create,'store.read.sidecar'),5,'creation keeps fresh admission and publication brackets plus digest read-back');
  cell('save-full-index-parses',count(save,'model.parseIndex'),1);
  cell('save-journal-and-body-bytes',save.proof.bytesWritten-save.proof.sidecarWrites.reduce((n,row)=>n+row.bytes,0),8192);
  cell('save-total-bytes-faithful-5000-note-fixture',save.proof.bytesWritten,3200000);
  cell('save-node-ms',save.wallMs,500);
  cell('folder-create-node-ms',create.wallMs,1000);
  for(const sample of [metadata,save,create]) {
   assert.equal(sample.proof.sidecarWrites.length,1,'the final sidecar is written exactly once');
   assert.equal(sample.proof.journalWrites.length,2,'intent and publication proof are separately read back');
   assert.deepEqual(sample.proof.journalProofs.map(row=>[row.version,row.hasWholeAfter,row.noteChanges,row.publication]),[[2,false,1,false],[2,false,1,true]],'only the changed entry travels in the delta journal');
   for(const [i,event] of sample.proof.trace.entries()) if(event[0]==='write') assert.deepEqual(sample.proof.trace[i+1],['read',event[1]],'every write retains its immediate verified read-back');
   assert(sample.proof.reopened,'fresh-owner custody check');
   assert.equal(sample.proof.generation,1,'exactly one generation');
  }
  assert.equal(count(metadata,'owner.equal'),2,'both delta-journal read-back comparisons remain');
  assert.equal(count(save,'owner.equal'),3,'both journals and the body are compared; sidecar read-back is hashed');
  if(failures.length) throw new Error(failures.join('\n'));
  return lines.join('; ');
 } finally {await rm(temp,{recursive:true,force:true});}
}
if(process.argv[1]&&resolve(process.argv[1])===SELF) ownerCostBudget(process.argv[2]||REPO).then(()=>console.log('Z15 cost budgets passed')).catch(e=>{console.error(e.stack);process.exitCode=1;});
