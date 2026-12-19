import assert from 'node:assert/strict';
import {readFile,mkdtemp,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createHash} from 'node:crypto';
import {resolveKotlinc,resolveJava,resolveOrgJson,hexOwnerFile} from './kotlinc.mjs';
const run=promisify(execFile),repo=new URL('../',import.meta.url),app=new URL('android/app/src/main/java/app/rapier/',repo);
function block(source,needle){const start=source.indexOf(needle);assert(start>=0,needle);const at=source.indexOf('{',start);let depth=1,i=at+1;for(;depth&&i<source.length;i++){if(source[i]==='{')depth++;if(source[i]==='}')depth--;}assert.equal(depth,0);return source.slice(start,i);}
const original=await readFile(new URL('LockedNotes.kt',app),'utf8'),bridge=await readFile(new URL('RapierBridge.kt',app),'utf8');
let notes=original.replace(/^import android\..*\n/gm,'');
notes=notes.replace(block(notes,'    private fun master('),'');
notes=notes.replace(block(notes,'    fun prepare('),'    fun prepare(context: Context) { check((context as Activity).secure) }');
notes=notes.replace(block(notes,'    fun key('),'    fun key(context: Context): ByteArray { val activity=context as Activity;activity.keys++;return ByteArray(32){7}.also{activity.issued=it} }');
notes=notes.replace('&& widgetNoteId(noteId)','&& noteId.isNotEmpty()');
const selected=['notes.store.locked.list','notes.store.locked.open'].map(op=>block(bridge,'            if (operation == "'+op+'")')).join('\n');
const work=await mkdtemp(join(tmpdir(),'locked-reopening-'));
try{
 const fixture=new URL('tools/witnesses/fixtures/locked/',repo),json=await resolveOrgJson();
 await writeFile(join(work,'LockedNotes.kt'),notes);
 await writeFile(join(work,'OpenWitness.kt'),(await readFile(new URL('OpenWitness.kt',fixture),'utf8')).replace('/* PRODUCTION_BRIDGE */',selected));
 const sources=[join(work,'LockedNotes.kt'),join(work,'OpenWitness.kt'),new URL('LockedNoteFiles.kt',app).pathname,await hexOwnerFile(repo.pathname,work),...['BytesStubs.kt','FilesWitness.kt'].map(n=>new URL(n,fixture).pathname)];
 const jar=join(work,'locked.jar');
 const compiled=await run(await resolveKotlinc(),['-language-version','2.0','-nowarn','-cp',json,'-include-runtime','-d',jar,...sources],{timeout:180000,maxBuffer:1<<22});
 assert.equal(compiled.stderr.trim(),'');
 console.log(JSON.stringify({LockedNotes:createHash('sha256').update(original).digest('hex'),RapierBridge:createHash('sha256').update(bridge).digest('hex'),boundary:'JVM production source; controlled platform auth, lifecycle queue and directory sync; no phone/Keystore claim'}));
 for(const name of ['OpenWitnessKt','FilesWitnessKt']){
  const result=await run(await resolveJava(),['-cp',jar+':'+json,'app.rapier.'+name],{timeout:60000,maxBuffer:1<<22}).catch(e=>{console.log(e.stdout);throw e});
  console.log(result.stdout);assert.equal(result.stderr.trim(),'');
 }
}finally{await rm(work,{recursive:true,force:true});}
