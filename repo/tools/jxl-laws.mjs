#!/usr/bin/env node
// SPDX-License-Identifier: MIT
import {spawn, execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFileSync, writeFileSync, appendFileSync, renameSync, mkdirSync, mkdtempSync, existsSync} from 'node:fs';
import {resolve, dirname, join} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {tmpdir} from 'node:os';
import {createInterface} from 'node:readline';
import {readPin} from '../../handover/tools/libjxl-pin.mjs';
import {buildFixturePlan, loadFixture, TIERS} from './jxl-laws/fixtures.mjs';
import {createOracle, comparePublished, outsideRangeHigherLook} from './jxl-laws/oracle.mjs';
import {packageIdentity, sourceIdentity, verifyPublished, inputIdentity, toolIdentity, nativeIdentity, resolveNativeExecutable} from './jxl-laws/identity.mjs';
import {taskId, partitionTasks, planIdentity, parseJournal, mergeShardRuns, journalIdentity, shardSummary} from './jxl-laws/shards.mjs';
import {settle, lawNumbers, knownRedText} from './jxl-check/known-red.mjs';
export {packageIdentity} from './jxl-laws/identity.mjs';

const SELF = fileURLToPath(import.meta.url), HERE = dirname(SELF), PREFIX = 'JXL_LAWS ';
export const QUALITIES = Object.freeze([0.3, 0.5, 0.75, 0.8, 0.9, 0.92, 0.95, 0.99]);
const CALLS = ['encode', 'upload', 'capture', 'capture-complete', 'fit', 'animation'];
const captureCall = call => call === 'capture' || call === 'capture-complete';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const key = value => hash(JSON.stringify(value));
const qname = q => q == null ? 'exact' : String(q);
const quote = value => "'" + String(value).replaceAll("'", "'\\''") + "'";
const codeError = error => ({code: error?.code ?? 'JXL_LAWS_HOST', message: String(error?.message ?? error).slice(0, 500)});

function args(argv) {
  const o = {tier: 'quick', manifests: [], kits: [], merge: []};
  const booleans = new Set(['list', 'resume', 'worker', 'paired', 'help']);
  for (let i = 0; i < argv.length; i++) {
    const name = argv[i];
    if (!name.startsWith('--')) throw new Error('Unexpected argument ' + name);
    const n = name.slice(2); if (booleans.has(n)) { o[n] = true; continue; }
    if (++i >= argv.length) throw new Error(name + ' needs a value');
    const v = argv[i];
    if (n === 'manifest') o.manifests.push(resolve(v));
    else if (n === 'kit') o.kits.push(resolve(v));
    else if (n === 'merge') o.merge.push(resolve(v));
    else if (n === 'efforts') o.efforts = v.split(',').map(Number);
    else if (n === 'qualities') o.qualities = v.split(',').map(q => q === 'exact' ? null : Number(q));
    else if (n === 'runtimes' || n === 'modes' || n === 'call') o[n] = v.split(',');
    else if (['seconds','row-seconds','repeat','max-cpu-ratio','shard','shards','jobs'].includes(n)) o[n] = Number(v);
    else if (['tier','package','candidate-label','source-diagnostic','baseline','baseline-tarball','out','case','table','causes','deno','bun','source-ref'].includes(n)) o[n] = v;
    else throw new Error('Unknown option ' + name);
  }
  if (!TIERS[o.tier]) throw new Error('tier is quick, medium or night');
  if (o.efforts?.some(e => !Number.isInteger(e) || e < 1 || e > 9)) throw new Error('efforts are integers 1 through 9');
  if (o.qualities?.some(q => q !== null && (!Number.isFinite(q) || q <= 0 || q >= 1))) throw new Error('qualities are exact or fractions strictly between 0 and 1');
  if (o.call?.some(c => !CALLS.includes(c))) throw new Error('call is encode, upload, capture, capture-complete, fit or animation');
  for (const n of ['seconds','row-seconds','repeat','max-cpu-ratio','shards','jobs']) if (o[n] !== undefined && (!Number.isFinite(o[n]) || o[n] <= 0)) throw new Error(n + ' must be positive');
  if (o.jobs !== undefined && !Number.isInteger(o.jobs)) throw new Error('jobs must be a positive integer');
  if (o.paired && o.jobs > 1) throw new Error('Paired CPU claims require --jobs 1.');
  if (o.paired && (o.shard !== undefined || o.shards !== undefined)) throw new Error('Paired timing trials cannot be sharded across machines.');
  if (o.efforts) o.efforts = [...new Set(o.efforts)].sort((a,b) => a-b);
  if (o['max-cpu-ratio'] && !o.paired) throw new Error('--max-cpu-ratio requires --paired (five alternating pairs)');
  if (o.repeat !== undefined && (!o.paired || o.repeat !== 5)) throw new Error('--repeat is 5 and requires --paired');
  if (o.package && o['source-diagnostic']) throw new Error('Select a built --package or an explicit --source-diagnostic, not both.');
  return o;
}

const ALL_EFFORTS = [1,2,3,4,5,6,7,8,9];
const SMALL_PHOTO = 'kodak/kodim23/crop-at-100-50/31';
function profile(picture, index, tier) {
  if (picture.category === 'kit') return {calls:['capture','capture-complete'],efforts:ALL_EFFORTS,qualities:[0.9]};
  if (picture.id === SMALL_PHOTO) return {calls:['encode'], efforts:ALL_EFFORTS, qualities:tier === 'quick' ? [0.9] : QUALITIES};
  if (picture.textWitness) return {calls:['encode'], efforts:[3], qualities:[0.75]};
  if (picture.transparentWitness) return tier === 'quick' ? {calls:['encode'], efforts:[3], qualities:[0.72]} : {calls:['encode'], efforts:[3,7], qualities:[0.72,0.9]};
  if (picture.unletteredWitness) return {calls:['encode'], efforts:[3], qualities:[0.72]};
  if (picture.ladderWitness) return {calls:['encode'], efforts:ALL_EFFORTS, qualities:picture.ladderQualities ?? [0.9]};
  if (tier !== 'night' && picture.alphaResumeWitness) return {calls:['encode'], efforts:[3], qualities:[0.8]};
  if (tier !== 'night' && picture.historicalScreenshotWitness) return {calls:['encode'], efforts:[3], qualities:[0.9]};
  if (tier === 'quick' && picture.regressionRole === 'screenshot-size') return {calls:['encode'], efforts:[3], qualities:[0.9]};
  if (picture.qualityWitness) return {calls:['encode'],efforts:ALL_EFFORTS,qualities:[0.95,0.99]};
  const calls = picture.category === 'bands' ? ['capture-complete'] : picture.category === 'mixed' ? ['encode','capture','capture-complete'] :
    picture.bitDepth === 16 || ['photo','alpha','illustration'].includes(picture.category) ? ['encode'] :
    picture.category === 'screenshot' ? ['encode','upload'] : picture.category === 'noise' ? ['upload'] : picture.category === 'chart' ? ['fit'] :
    picture.category === 'gradient' ? ['animation'] : picture.category === 'flat' ? ['encode','fit'] : [CALLS[index % CALLS.length]];
  const qualities = picture.category === 'mixed' || picture.category === 'kit' || picture.category === 'screenshot' ? [0.9] :
    picture.category === 'bands' || picture.category === 'alpha' ? [0.8] : picture.bitDepth === 16 ? [0.99] : [QUALITIES[index % QUALITIES.length]];
  const efforts = tier !== 'quick' ? ALL_EFFORTS : picture.category === 'mixed' ? [1,2,3] : picture.category === 'bands' ? [3,4] :
    picture.bitDepth === 16 ? [1,6,9] : [1,3];
  return {calls, qualities, efforts};
}

export function buildRows(plan, options={}) {
  const rows = [], full = options.case !== undefined,tier=options.tier??plan.tier??'quick',anchors=new Map();
  if(!full&&tier!=='quick')for(const [call,predicate]of [
    ['capture',p=>p.category==='mixed'],['capture-complete',p=>p.category==='mixed'],['upload',p=>p.category==='noise'],
    ['fit',p=>p.category==='chart'],['animation',p=>p.category==='gradient'&&p.bitDepth===8]
  ]) {
    const picture=plan.fixtures.find(predicate)??plan.fixtures.find((p,i)=>profile(p,i,tier).calls.includes(call));
    if(picture)anchors.set(call,picture.id);
  }
  for (const [i,picture] of plan.fixtures.entries()) {
    if (full && picture.id !== options.case) continue;
    const chosen = profile(picture,i,tier);
    const calls = options.call ?? (full ? CALLS : chosen.calls);
    const efforts = options.efforts ?? (full ? ALL_EFFORTS : chosen.efforts);
    for (const call of calls) {
      const anchor=anchors.get(call)===picture.id;
      const qualities=[...new Set([null,...(options.qualities??(full||anchor?QUALITIES:chosen.qualities))])];
      for (const quality of qualities) for (const effort of efforts) {
        if (!full && !anchor && !options.efforts && call === 'upload' && effort > 3) continue;
        const maxBytes = call === 'fit' ? Math.max(48, Math.floor(picture.width*picture.height*0.75)) : undefined;
        rows.push({id:[picture.id,call,qname(quality),'e'+effort].join('|'),picture,call,quality,effort,...(maxBytes === undefined ? {} : {maxBytes})});
      }
    }
  }
  if (full && !rows.length) throw new Error('Unknown fixture id ' + options.case + '; use --list with the same manifests and kits');
  return rows;
}

export function judgeRows(rows, {baselinePresent=true}={}) {
  const failures=[], diagnostics=[], corrections=[], incomplete=[], groups=new Map();
  const emit=(list,law,row,detail)=>list.push({law,row:row.id,package:row.package,fixture:row.picture.id,call:row.call,quality:row.quality,effort:row.effort,runtime:row.runtime,mode:row.mode,...detail});
  const sameInput=(row,reference,law)=>{
    if(row.pictureSha256 && row.pictureSha256===reference.pictureSha256)return true;
    emit(incomplete,law,row,{reason:'Compared calls do not have identical verified source samples',sourceSha256:row.pictureSha256??null,referenceSourceSha256:reference.pictureSha256??null});
    return false;
  };
  const collect=row=>{const family=key([row.package,row.runtime,row.mode,row.picture.id,row.call,row.quality,row.maxBytes]);
    if(!groups.has(family))groups.set(family,[]);groups.get(family).push(row);};
  for (const row of rows) {
    if (row.status === 'unsupported' || row.status === 'no-fit') {
      emit(row.unproven ? incomplete : diagnostics,row.status === 'no-fit' ? 'budget' : 'admission',row,{reason:row.error?.message ?? row.reason});
      if(row.status==='no-fit')collect(row);
      continue;
    }
    if (row.status !== 'ok') { emit(row.status === 'error' && !row.infrastructure ? failures : incomplete,'execution',row,{error:row.error ?? row.reason}); continue; }
    const o=row.oracle;
    const fileSound=Object.hasOwn(o??{},'fileSound')?o.fileSound:o?.sound;
    if (!o || fileSound == null || o.problems?.some(p=>p.code==='reference-version')) emit(incomplete,'reference',row,{reason:o?.problems ?? 'No reference reading'});
    if (o?.sound === false && (o.decoded === false || o.problems?.some(p=>['decode','decoded-shape','animation-timing','animation-loops'].includes(p.code)))) emit(failures,'decoded-file',row,{error:o.problems});
    if (row.quality == null && o?.exact?.status === 'fail') emit(failures,'exact-samples',row,{difference:o.exact.firstDifference,maxError:o.exact.maxError});
    if (row.quality != null) {
      if (o?.decoderParity?.status === 'fail') emit(failures,'decoder-parity',row,o.decoderParity);
      else if (o?.decoderParity?.status !== 'pass') emit(incomplete,'decoder-parity',row,{reason:o?.decoderParity?.reason??'No complete native-depth package/reference decoder comparison',parity:o?.decoderParity??null});
    }
    if (o?.protectedExact?.status === 'fail') emit(failures,'exact-regions',row,{difference:o.protectedExact.firstDifference,maxError:o.protectedExact.maxError});
    if (row.quality != null && o?.look?.status === 'under') emit(row.effort>=6 ? failures : diagnostics,'look',row,{score:o.look.score,target:o.look.target,delta:o.look.score-o.look.target});
    if (row.picture.textWitness && row.quality != null && row.package !== 'published') {
      if (o?.textChanged === undefined) emit(incomplete,'text',row,{reason:'No letter-sample count for this file'});
      else if (o.textChanged > 0) emit(failures,'text',row,{textChanged:o.textChanged});
    }
    if (row.picture.photoInPage && row.quality != null && row.package !== 'published' && o?.exact?.status === 'pass')
      emit(failures,'photo-in-page',row,{bytes:row.bytes,reason:'A page with a photograph kept every pixel at a quality'});
    if (row.picture.unletteredWitness && !row.picture.exactSmaller && row.quality != null && row.package !== 'published' && o?.exact?.status === 'pass')
      emit(failures,'unlettered',row,{bytes:row.bytes,reason:'A picture with no letters kept every pixel at a quality'});
    if (row.call === 'fit' && (row.fitFits !== true || row.bytes > row.maxBytes)) emit(failures,'budget',row,{bytes:row.bytes,maxBytes:row.maxBytes,fitFits:row.fitFits});
    collect(row);
  }
  for (const family of groups.values()) {
    let smallest;
    for (const row of family.sort((a,b)=>a.effort-b.effort)) {
      if(smallest&&!sameInput(row,smallest,'ladder'))continue;
      if(row.status==='no-fit') {
        if(smallest)emit(failures,'ladder',row,{lowerEffort:smallest.effort,lowerBytes:smallest.bytes,bytes:null,maxBytes:row.maxBytes,reason:'A lower effort fits this same budget, but the higher effort returns no file'});
        continue;
      }
      if (smallest && row.bytes>smallest.bytes) {
        const allowance=0.0025,withinAllowance=row.bytes*400<=smallest.bytes*401,higherLook=!withinAllowance&&outsideRangeHigherLook(row.quality,row.oracle?.look?.score,smallest.oracle?.look?.score);
        emit(withinAllowance||higherLook?diagnostics:failures,'ladder',row,{lowerEffort:smallest.effort,lowerBytes:smallest.bytes,bytes:row.bytes,delta:row.bytes-smallest.bytes,ratio:row.bytes/smallest.bytes-1,allowance,
          ...(withinAllowance?{reason:'Effort size increase is within the current 0.25% allowance (ruling 205)'}:higherLook?{reason:'Larger at a higher look outside q90-98 on SSIMULACRA 2, the one meter the laws read per file (ruling 486)',score:row.oracle.look.score,lowerScore:smallest.oracle.look.score}:{})});
      }
      if(!smallest||row.bytes<smallest.bytes)smallest=row;
    }
  }
  const lookup=new Map(rows.map(r=>[key([r.package,r.runtime,r.mode,r.picture.id,r.call,r.quality,r.effort,r.maxBytes]),r]));
  for(const row of rows.filter(r=>r.status==='ok'||r.status==='no-fit')) {
    const exact=lookup.get(key([row.package,row.runtime,row.mode,row.picture.id,row.call,null,row.effort,row.maxBytes]));
    if(row.status==='ok' && row.quality!=null) {
      if(!exact || !['ok','no-fit'].includes(exact.status)) emit(incomplete,'lossy-exact',row,{reason:'No successful same-call exact reference'});
      else if(sameInput(row,exact,'lossy-exact')) {
        if(exact.status==='ok' && row.bytes>exact.bytes) {
          const allowance=row.effort<=5?0.02:0,withinAllowance=row.bytes<=exact.bytes*(1+allowance);
          emit(withinAllowance?diagnostics:failures,'lossy-exact',row,{exactBytes:exact.bytes,bytes:row.bytes,delta:row.bytes-exact.bytes,ratio:row.bytes/exact.bytes-1,allowance,
            ...(withinAllowance?{reason:'Predicted-effort size excess is within the current 2% allowance (ruling 178)'}:{})});
        }
        else if(exact.status==='no-fit')emit(diagnostics,'lossy-exact',row,{reason:'The same-call exact fit returned no file'});
      }
    }
    const plain=lookup.get(key([row.package,'node','direct',row.picture.id,row.call,row.quality,row.effort,row.maxBytes]));
    if(row.mode!=='direct'||row.runtime!=='node') {
      if(!plain || !['ok','no-fit'].includes(plain.status)) emit(incomplete,'same-bytes',row,{reason:'No ordinary Node result for this call'});
      else if(sameInput(row,plain,'same-bytes')&&(row.status!==plain.status || row.sha256!==plain.sha256))emit(failures,'same-bytes',row,{reference:plain.sha256,actual:row.sha256,referenceStatus:plain.status,actualStatus:row.status,referenceBytes:plain.bytes,bytes:row.bytes,delta:row.status==='ok'&&plain.status==='ok'?row.bytes-plain.bytes:null});
    }
    if(row.package==='candidate' && baselinePresent) {
      const published=lookup.get(key(['published',row.runtime,row.mode,row.picture.id,row.call,row.quality,row.effort,row.maxBytes]));
      if(!published || ['timeout','host-error'].includes(published.status)) {emit(incomplete,'published-size',row,{reason:'No completed published result for this call'});continue;}
      if(published.status!=='ok') {emit(diagnostics,'published-unsound',row,{reason:'The published call returned '+published.status});continue;}
      if(!sameInput(row,published,'published-size'))continue;
      if(row.status==='no-fit') {
        const fileSound=Object.hasOwn(published.oracle??{},'fileSound')?published.oracle.fileSound:published.oracle?.sound;
        if(fileSound===true)emit(failures,'budget',row,{reason:'Published file fits this same budget; candidate returns no fit',publishedBytes:published.bytes,maxBytes:row.maxBytes});
        continue;
      }
      const comparison=comparePublished({candidateBytes:row.bytes,publishedBytes:published.bytes,candidate:row.oracle,published:published.oracle,quality:row.quality});
      if(comparison.status==='larger')emit(failures,'published-size',row,{publishedBytes:published.bytes,bytes:row.bytes,...comparison});
      else if(comparison.status==='correction')emit(corrections,'published-size',row,{publishedBytes:published.bytes,bytes:row.bytes,...comparison});
      else if(comparison.status==='unverified')emit(incomplete,'published-size',row,comparison);
      else if(comparison.status==='published-unsound')emit(diagnostics,'published-unsound',row,comparison);
      else if(comparison.status==='higher-look')emit(diagnostics,'published-size',row,{publishedBytes:published.bytes,bytes:row.bytes,...comparison});
    }
  }
  return {failures,diagnostics,corrections,incomplete};
}

function repro(f, options) {
  const modes=[...new Set(['direct',f.mode??'direct'])];
  const efforts=f.law==='ladder'?[f.lowerEffort,f.effort]:[f.effort];
  const qualities=f.law==='lossy-exact'?['exact',qname(f.quality)]:[qname(f.quality)];
  return 'JXL_PACKAGE=<built-package> JXL_BASELINE=<npm-8.3.5> JXL_BASELINE_TARBALL=<npm-8.3.5.tgz> JXL_DJXL=<djxl> JXL_SSIMULACRA2=<ssimulacra2> node repo/tools/jxl-laws.mjs --case '+quote(f.fixture)+' --call '+f.call+' --qualities '+qualities.join(',')+' --efforts '+efforts.join(',')+' --modes '+modes.join(',')+' --runtimes '+[...new Set(['node',f.runtime??'node'])].join(',')+' --row-seconds 300 --seconds 600'+(options.manifests??[]).map(p=>' --manifest '+quote(p)).join('')+(options.kits??[]).map(p=>' --kit '+quote(p)).join('')+(options.paired?' --paired --repeat 5':'')+(f.law==='cpu-claim'?' --max-cpu-ratio '+options['max-cpu-ratio']:'');
}

function runtimeList(options) {
  const names=options.runtimes??(options.tier==='quick'?['node']:['node','deno','bun']);
  return names.map(name=>{
    if(!['node','deno','bun'].includes(name))throw new Error('Unknown runtime '+name);
    const command=name==='node'?process.execPath:name==='deno'?options.deno||process.env.JXL_DENO||'deno':options.bun||process.env.JXL_BUN||'bun';
    try{return {name,command,version:execFileSync(command,['--version'],{encoding:'utf8',timeout:10000}).split('\n')[0],available:true};}
    catch(error){return {name,command,available:false,error:codeError(error)};}
  });
}

export function buildTasks(rows, {packages, runtimes, modes, tier='quick', explicit=false, repeat=1}) {
  const node=runtimes.find(r=>r.name==='node');
  if(!node)throw new Error('Include node as the ordinary parity reference');
  const tasks=[],seen=new Set();let pair=0;
  const add=(row,runtime,mode)=>{
    const id=key([row.id,runtime.name,mode]);if(seen.has(id))return;seen.add(id);
    for(let n=0;n<repeat;n++)for(const[name,pkg]of ((pair+n)%2?[...packages].reverse():packages))
      tasks.push({row,package:name,pkg,runtime,mode,repetition:n});
    pair++;
  };
  const direct=row=>add(row,node,'direct');
  if(!explicit&&tier==='quick')for(const row of rows.filter(r=>r.picture.alphaResumeWitness)) {
    direct(row);
    if(modes.includes('resumable'))add(row,node,'resumable');
  }
  for(const row of rows.filter(r=>r.picture.id===SMALL_PHOTO))direct(row);
  for(const row of rows.filter(r=>r.picture.ladderWitness))direct(row);
  let sentinels=rows,warmAnchor;
  if(!explicit) {
    const selected=new Set(rows.filter(r=>r.picture.id===SMALL_PHOTO&&r.effort===9&&(r.quality===null||r.quality===0.9)).map(r=>r.id));
    if(tier==='quick') {
      warmAnchor=rows.find(r=>r.picture.category==='mixed'&&r.call==='encode'&&r.effort===3)
        ??rows.find(r=>r.picture.id!==SMALL_PHOTO&&r.call==='encode'&&r.effort===1);
      if(warmAnchor)for(const row of rows.filter(r=>r.picture.id===warmAnchor.picture.id&&r.call===warmAnchor.call&&r.effort===warmAnchor.effort))selected.add(row.id);
    } else {
      for(const row of rows.filter(r=>r.picture.helperWitness&&r.effort===3))selected.add(row.id);
      for(const call of ['capture','capture-complete','upload','fit','animation']) {
        const anchor=rows.find(r=>r.call===call&&r.effort===3);
        if(anchor) {
          const own=rows.filter(r=>r.picture.id===anchor.picture.id&&r.call===call&&r.effort===3);
          const quality=own.some(r=>r.quality===0.9)?0.9:own.find(r=>r.quality!==null)?.quality;
          for(const row of own.filter(r=>r.quality===null||r.quality===quality))selected.add(row.id);
        }
      }
    }
    sentinels=rows.filter(r=>selected.has(r.id));
  }
  for(const row of sentinels) {
    direct(row);
    for(const runtime of runtimes)for(const mode of modes) {
      if(!explicit&&tier==='quick'&&mode!=='direct') {
        if(['fresh','warm'].includes(mode) && row.picture.id!==warmAnchor?.picture.id)continue;
        if(mode==='resumable' && row.picture.id!==SMALL_PHOTO)continue;
      }
      if(!explicit && mode.startsWith('helpers') && !row.picture.helperWitness)continue;
      if(!explicit && mode==='resumable' && (row.call==='animation'||row.picture.bitDepth===16))continue;
      add(row,runtime,mode);
    }
  }
  for(const row of rows)direct(row);
  return tasks;
}

export function requireRows(rows) {
  if(!rows.length)throw new Error('No law calls were selected; an empty shard or filter cannot pass.');
}

export function taskGroups(tasks) {
  const groups=new Map();
  for(const task of tasks) {
    const id=key([task.row.picture.id,task.row.call]);
    if(!groups.has(id))groups.set(id,[]);
    groups.get(id).push(task);
  }
  return [...groups.values()];
}

export function executionGroups(tasks,{tier='quick',jobs=2}={}) {
  if(tier==='quick') {
    const ordinary=[],isolated=[];
    for(const task of tasks)(['fresh','warm'].includes(task.mode)?isolated:ordinary).push(task);
    if(jobs===1)return [ordinary,isolated].filter(group=>group.length);
    const ladders=new Map();
    for(const task of ordinary) {
      const id=key([task.row.picture.id,task.row.call,task.row.quality]);
      if(!ladders.has(id))ladders.set(id,[]);
      ladders.get(id).push(task);
    }
    const groups=Array.from({length:Math.min(jobs,ladders.size)},()=>[]);let next=0;
    for(const ladder of ladders.values())groups[next++%groups.length].push(...ladder);
    return [...groups,...(isolated.length?[isolated]:[])];
  }
  return taskGroups(tasks);
}

export async function runExecutionGroups(groups,{tier='quick',jobs=2},runGroup) {
  const isolated=group=>['fresh','warm'].includes(group[0]?.mode);
  const phases=tier==='quick'?[groups.filter(group=>!isolated(group)),groups.filter(isolated)]:[groups];
  for(const phase of phases) {
    let next=0;
    await Promise.all(Array.from({length:Math.min(jobs,phase.length)},async(_,queue)=>{
      while(next<phase.length)if(await runGroup(phase[next++],queue)===false)return;
    }));
  }
}

export function exitFor({failures,incomplete,unrun}) {
  if(incomplete.some(f=>f.law==='identity-changed'))return 2;
  return failures.some(f=>f.package!=='published')?1:unrun||incomplete.length?2:0;
}

export const selectsContainerInfo = options => options.tier === 'night' && options.case === undefined;
const CONTAINER_SCOPE = 'source-container-fixture/native-parser';
const CONTAINER_ENTRY = fileURLToPath(new URL(['./jxl-laws', 'container-info.mjs'].join('/'), import.meta.url));

export async function prepareSupplemental(options, native, {entry = CONTAINER_ENTRY} = {}) {
  if (!selectsContainerInfo(options)) return null;
  const pin = readPin();
  const selected = {name: 'container-info', scope: CONTAINER_SCOPE, entry, identity: toolIdentity(entry), native,
    variants: [], preflight: [], run: null,
    repro: `JXL_DJXL=${quote(native.djxl?.path ?? `<libjxl-${pin.version}/djxl>`)} JXL_JXLINFO=${quote(native.jxlinfo?.path ?? `<libjxl-${pin.version}/jxlinfo>`)} node repo/tools/jxl-laws/container-info.mjs`};
  if (!selected.identity.complete) selected.preflight.push({status: 'unverified', stage: 'tool-identity',
    reason: 'The selected container-check dependency identity is incomplete.', problems: selected.identity.problems});
  try {
    const module = await import(pathToFileURL(entry).href);
    if (module.CONTAINER_INFO_SCOPE !== CONTAINER_SCOPE || typeof module.checkContainerInfo !== 'function' ||
        module.JXLINFO_SHA256 !== pin.sha256.jxlinfo || !Array.isArray(module.CONTAINER_INFO_VARIANTS) ||
        module.CONTAINER_INFO_VARIANTS.length !== 4 || new Set(module.CONTAINER_INFO_VARIANTS).size !== 4 ||
        module.CONTAINER_INFO_VARIANTS.some(name => typeof name !== 'string' || !name))
      throw new Error('The selected module does not expose the four-variant container-check contract.');
    selected.variants = [...module.CONTAINER_INFO_VARIANTS]; selected.run = module.checkContainerInfo;
    if (!native.jxlinfo?.available || native.jxlinfo.sha256 !== pin.sha256.jxlinfo)
      selected.preflight.push({status: 'unverified', stage: 'native-identity', reason: 'jxlinfo must match the authenticated libjxl ' + pin.version + ' binary before night starts.',
        expectedSha256: pin.sha256.jxlinfo, actualSha256: native.jxlinfo?.sha256 ?? null, path: native.jxlinfo?.path ?? null});
  } catch (error) { selected.preflight.push({status: 'unverified', stage: 'check-availability', reason: codeError(error).message}); }
  return selected;
}

export async function executeSupplemental(selected, {deadline, signal, previous} = {}) {
  if (!selected) return null;
  const prior = previous?.planned === 1 && previous.checks?.length === 1 && previous.checks[0].scope === selected.scope &&
    previous.toolIdentity?.sha256 === selected.identity.sha256 ? previous : null;
  if (!selected.preflight.length && prior?.completed === 1 && prior.checks[0].complete) return {...prior, reused: true};
  const unknown = errors => ({scope: selected.scope, status: 'unverified', complete: false, plannedVariants: 4, completedVariants: 0,
    variants: selected.variants.map(name => ({name, status: 'unverified'})), errors});
  let check, attempted = false;
  if (selected.preflight.length) check = unknown(selected.preflight);
  else if (signal?.aborted || !Number.isFinite(deadline) || performance.now() >= deadline)
    check = unknown([{status: 'unverified', stage: 'budget', reason: signal?.aborted ? String(signal.reason?.message ?? signal.reason) : 'No whole-tier budget remains for the required container check.'}]);
  else {
    const controller = new AbortController(), remaining = Math.max(1, Math.floor(deadline - performance.now()));
    const cancel = () => controller.abort(signal.reason);
    signal?.addEventListener('abort', cancel, {once: true});
    const timer = setTimeout(() => controller.abort(new Error('The remaining whole-tier budget expired.')), remaining);
    attempted = true;
    try { check = await selected.run({djxl: selected.native.djxl.path, jxlinfo: selected.native.jxlinfo.path,
      timeoutMs: Math.min(30000, remaining), signal: controller.signal}); }
    catch (error) { check = unknown([{status: 'unverified', stage: 'check-execution', reason: codeError(error).message}]); }
    finally { clearTimeout(timer); signal?.removeEventListener('abort', cancel); }
    if (controller.signal.aborted && !(Array.isArray(check?.errors) && check.errors.some(error => error?.status === 'unverified')))
      check = {...check, complete: false, status: 'unverified', errors: [...(Array.isArray(check?.errors) ? check.errors : []),
        {status: 'unverified', stage: 'budget', reason: String(controller.signal.reason?.message ?? controller.signal.reason)}]};
    const variants = check?.variants, errors = check?.errors;
    const valid = check?.scope === selected.scope && check.plannedVariants === 4 && Array.isArray(variants) && variants.length === 4 &&
      selected.variants.every(name => variants.filter(row => row?.name === name).length === 1) &&
      variants.every(row => ['pass', 'fail', 'unverified'].includes(row?.status)) && Array.isArray(errors) &&
      errors.every(error => ['fail', 'unverified'].includes(error?.status));
    const completed = valid ? variants.filter(row => row.status !== 'unverified').length : 0;
    const complete = valid && completed === 4 && !errors.some(error => error.status === 'unverified');
    const status = !complete ? 'unverified' : variants.some(row => row.status === 'fail') || errors.length ? 'fail' : 'pass';
    if (!valid || check.completedVariants !== completed || check.complete !== complete || check.status !== status) {
      const retained = Array.isArray(errors) ? errors.filter(error => ['fail', 'unverified'].includes(error?.status)) : [];
      for (const row of Array.isArray(variants) ? variants : []) if (row?.status === 'fail' && !retained.some(error => error.status === 'fail' && error.variant === row.name))
        retained.push({status: 'fail', stage: 'native-reading', variant: row.name, reason: 'The native container reading failed.', evidence: row});
      check = {...(check && typeof check === 'object' ? check : {}), ...unknown([...retained,
        {status: 'unverified', stage: 'check-result', reason: 'The container check returned incomplete or inconsistent four-variant evidence.'}])};
    }
  }
  if (prior) {
    if (!attempted && prior.attempted) check = {...prior.checks[0], complete: false, status: 'unverified', errors: [...prior.checks[0].errors, ...check.errors]};
    else {
      const errors = [...check.errors], signature = error => key([error.status, error.stage, error.variant, error.reason, error.execution]);
      for (const error of prior.checks[0].errors.filter(error => error.status === 'fail'))
        if (!errors.some(current => signature(current) === signature(error))) errors.push({...error, retainedFromPreviousAttempt: true});
      check = {...check, errors, status: !check.complete ? 'unverified' : errors.length ? 'fail' : check.status};
    }
  }
  const attempts = (prior?.attempts ?? 0) + (attempted ? 1 : 0);
  return {planned: 1, completed: check.complete ? 1 : 0, attempted: attempts ? 1 : 0, unrun: attempts ? 0 : 1, attempts, toolIdentity: selected.identity,
    checks: [{name: selected.name, ...check, repro: selected.repro}]};
}

export function supplementalFindings(supplemental) {
  const failures = [], incomplete = [];
  for (const check of supplemental?.checks ?? []) {
    const finding = detail => ({...detail, law: 'container-info', package: 'source-fixture', packageLabel: 'source container fixture',
      scope: check.scope, row: 'container-info/' + (detail.variant ?? detail.stage ?? 'check'), runtime: 'jxlinfo', mode: 'source fixture',
      owner: 'IN5', repro: check.repro});
    for (const error of check.errors) (error.status === 'fail' ? failures : incomplete).push(finding(error));
    for (const variant of check.variants.filter(row => row.status === 'fail')) if (!check.errors.some(error => error.status === 'fail' && error.variant === variant.name))
      failures.push(finding({variant: variant.name, reason: 'The native container reading failed.', evidence: variant}));
    if (!check.complete && !check.errors.some(error => error.status === 'unverified')) incomplete.push(finding({stage: 'coverage',
      reason: `Only ${check.completedVariants}/4 required container variants completed.`}));
  }
  return {failures, incomplete};
}

export class Host {
  constructor(runtime,pkg,options){this.runtime=runtime;this.pkg=pkg;this.options=options;this.child=null;this.exited=null;this.serial=0;this.pending=new Map();this.closed=false;this.closing=null;}
  stop(child,signal='SIGKILL') {
    if(!child?.pid)return;
    try {if(process.platform==='win32')child.kill(signal);else process.kill(-child.pid,signal);}
    catch(error){if(error.code!=='ESRCH')throw error;}
  }
  open(){
    if(this.closed)throw new Error('The law worker is closed');
    if(this.child)return;
    const pre=this.runtime.name==='deno'?['run','--quiet','--allow-read','--allow-write','--allow-env','--allow-run','--allow-sys']:[];
    const target=this.pkg.kind==='source-diagnostic'?'--source-diagnostic':'--package';
    const child=spawn(this.runtime.command,[...pre,SELF,'--worker',target,this.pkg.dir],{env:process.env,stdio:['pipe','pipe','pipe'],detached:process.platform!=='win32'});this.child=child;
    this.exited=new Promise(resolve=>{child.once('exit',resolve);child.once('error',resolve);});
    let stderr='';child.stderr.on('data',b=>{stderr=(stderr+b).slice(-4000);});
    const fail=error=>{if(this.child!==child)return;this.child=null;this.stop(child);for(const [id,p]of this.pending){clearTimeout(p.timer);p.resolve({status:'host-error',error:codeError(error)});this.pending.delete(id);}};
    child.on('error',fail);child.on('exit',(code,signal)=>fail(new Error(`runtime exit ${code??signal}: ${stderr.slice(-600)}`)));
    child.stdin.on('error',fail);
    createInterface({input:child.stdout}).on('line',line=>{if(!line.startsWith(PREFIX))return;try{const msg=JSON.parse(line.slice(PREFIX.length)),p=this.pending.get(msg.serial);if(p){this.pending.delete(msg.serial);clearTimeout(p.timer);p.resolve(msg.result);}}catch(error){fail(error);}});
  }
  async run(row,mode,timeoutMs){
    if(!this.child&&this.exited)await this.exited;
    if(this.closed)return {status:'host-error',error:{code:'JXL_LAWS_STOPPED',message:this.reason}};
    this.open();const serial=++this.serial;
    return new Promise(resolve=>{
      const timer=setTimeout(()=>{this.pending.delete(serial);const child=this.child;this.child=null;this.stop(child);resolve({status:'timeout',reason:`row exceeded ${timeoutMs} ms`});},timeoutMs);
      this.pending.set(serial,{resolve,timer});this.child.stdin.write(JSON.stringify({serial,row,mode})+'\n');
    });
  }
  close(reason='The law worker was stopped') {
    if(this.closing)return this.closing;
    this.closed=true;this.reason=reason;const child=this.child;this.child=null;let timer;
    this.closing=(this.exited??Promise.resolve()).finally(()=>clearTimeout(timer));
    if(child&&child.exitCode===null&&child.signalCode===null)timer=setTimeout(()=>this.stop(child),1000);
    this.stop(child,'SIGTERM');
    for(const [id,p]of this.pending){clearTimeout(p.timer);p.resolve({status:'host-error',error:{code:'JXL_LAWS_STOPPED',message:reason}});this.pending.delete(id);}
    return this.closing;
  }
}

export class HostPool {
  constructor(create){this.create=create;this.cached=new Map();this.live=new Set();this.closed=false;this.closing=null;}
  async retire(host){try{await host.close();}finally{this.live.delete(host);}}
  async run(queue,task,work){
    const id=queue+'|'+task.package,fresh=['fresh','warm'].includes(task.mode);
    let host=this.cached.get(id);
    if(host&&(fresh||host.runtime.name!==task.runtime.name)){this.cached.delete(id);await this.retire(host);host=null;}
    if(this.closed)return {status:'host-error',error:{code:'JXL_LAWS_STOPPED',message:this.reason}};
    if(!host){host=this.create(task);this.live.add(host);if(!fresh)this.cached.set(id,host);}
    try{return await work(host);}
    finally{if(fresh)await this.retire(host);}
  }
  async closeQueue(queue){
    const hosts=[];
    for(const [id,host]of this.cached)if(id.startsWith(queue+'|')){this.cached.delete(id);hosts.push(host);}
    await Promise.all(hosts.map(host=>this.retire(host)));
  }
  close(reason='The law workers were stopped'){
    if(this.closing)return this.closing;
    this.closed=true;this.reason=reason;this.cached.clear();
    this.closing=Promise.all([...this.live].map(async host=>{try{await host.close(reason);}finally{this.live.delete(host);}}));
    return this.closing;
  }
}

async function worker(options) {
  const {createCalls}=await import('./jxl-laws/calls.mjs');
  const djxl=resolveNativeExecutable(process.env.JXL_DJXL),ssimulacra2=resolveNativeExecutable(process.env.JXL_SSIMULACRA2);
  const calls=await createCalls(resolve(options['source-diagnostic']??options.package),{djxl,sourceDiagnostic:Boolean(options['source-diagnostic'])}),oracle=await createOracle({djxl,ssimulacra2,decode:calls.decode});
  let fixtureKey,reference,pictureSha256;
  const lines=createInterface({input:process.stdin});
  for await(const line of lines){
    const began=process.cpuUsage();
    let request;try{request=JSON.parse(line);const {row,mode}=request;
      const nextKey=key(row.picture);
      if(nextKey!==fixtureKey){reference=await loadFixture(row.picture,{djxl});fixtureKey=nextKey;
        pictureSha256=hash(Buffer.from(reference.data.buffer,reference.data.byteOffset,reference.data.byteLength));}
      const picture={...reference,data:reference.data.slice()};
      const result=await calls.run({...row,picture,mode:mode.startsWith('helpers')?'helpers':mode==='fresh'?'direct':mode,helpers:mode.startsWith('helpers')?Number(mode.slice(7)):0});
      if(result.status==='ok') {
        const bytes=result.bytes;const proof=await oracle.inspect({bytes,picture:reference,quality:row.quality,effort:row.effort,frames:result.frames,durations:result.durations,loops:result.loops,
          ...(captureCall(row.call)?{regions:reference.rects?.photoRects??[],exactRects:reference.rects?.exactRects??[]}: {}),
          ...(reference.textMask?{textMask:reference.textMask}:{})});
        const {frames,durations,bytes:discard,...meta}=result;
        process.stdout.write(PREFIX+JSON.stringify({serial:request.serial,result:{...meta,status:'ok',bytes:bytes.length,sha256:hash(bytes),oracle:proof,...(proof.infrastructure?{infrastructure:true}:{}),pictureSha256,frames:frames?.length,workerCpuUsage:process.cpuUsage(began)}})+'\n');
      }else {
        const {frames,bytes,...meta}=result;
        process.stdout.write(PREFIX+JSON.stringify({serial:request.serial,result:{...meta,bytes:bytes?.length??null,frames:frames?.length,pictureSha256,workerCpuUsage:process.cpuUsage(began)}})+'\n');
      }
    }catch(error){process.stdout.write(PREFIX+JSON.stringify({serial:request?.serial,result:{status:'host-error',error:codeError(error),workerCpuUsage:process.cpuUsage(began)}})+'\n');}
  }
  await calls.close();await oracle.close();
}

function annotate(findings,options) {
  const rules=options.causes?JSON.parse(readFileSync(options.causes,'utf8')):[];
  for(const finding of findings){
    if(finding.scope===CONTAINER_SCOPE){finding.owner='IN5';finding.cause??=null;continue;}
    finding.repro=repro(finding,options);const rule=rules.find(r=>(!r.sourceRef||r.sourceRef===options['source-ref'])&&(!r.law||r.law===finding.law)&&(!r.package||r.package===finding.package)&&(!r.call||r.call===finding.call)&&(!r.fixture||new RegExp(r.fixture).test(finding.fixture))&&(r.runtime === undefined || r.runtime === finding.runtime)&&(!r.mode||r.mode===finding.mode)&&(!r.efforts||r.efforts.includes(finding.effort))&&(!r.qualities||r.qualities.includes(finding.quality))&&(!r.errorCode||r.errorCode===finding.error?.code)&&(!r.message||new RegExp(r.message).test(finding.error?.message??'')));
    if(options['source-diagnostic'])finding.sourceRepro=finding.repro.replace('JXL_PACKAGE=<built-package> ','').replace('node repo/tools/jxl-laws.mjs',
      'node repo/tools/jxl-laws.mjs --source-diagnostic '+quote(resolve(options['source-diagnostic'])));
    finding.cause=rule?{id:rule.id,explanation:rule.explanation,source:rule.source,commit:rule.commit,owner:rule.owner}:null;
    finding.owner=rule?.owner??(finding.law==='decoder-parity'||finding.quality==null?'in5':'in3s');}
}

export function failureTable(summaries) {
  const runs=Array.isArray(summaries)?summaries:[summaries],cell=value=>String(value??'').replaceAll('|','\\|').replace(/[\r\n]+/g,' ');
  let text='# Encoder law failures\n\n| Tier | Package | Row | Runtime / mode | Law | Evidence | Cause | Owner |\n|---|---|---|---|---|---|---|---|\n';
  let count=0;
  for(const run of runs)for(const f of run.failures) {
    const measuredParity=[8,16].includes(f.depth)&&Number.isSafeInteger(f.tolerance)&&f.tolerance>0&&
      Number.isSafeInteger(f.maxError)&&f.maxError>f.tolerance&&f.maxError<2**f.depth&&
      Number.isSafeInteger(f.comparedSamples)&&f.comparedSamples>0&&Number.isSafeInteger(f.samplesOverTolerance)&&
      f.samplesOverTolerance>0&&f.samplesOverTolerance<=f.comparedSamples;
    const evidence=f.law==='decoder-parity'?(measuredParity?`${f.samplesOverTolerance} samples over ${f.tolerance}; max ${f.maxError} at ${f.depth} bit`:f.reason??'Invalid or incomplete decoder-parity evidence'):
      f.delta!==undefined?`delta ${f.delta}${f.bytes!==undefined?' B':''}`:f.error?.message??f.reason??f.error?.code??'';
    const name=f.package==='candidate'?run.candidate?.label??'candidate':f.package==='published'?'npm 8.3.5':f.packageLabel??f.package??'unassigned';
    text+='| '+[run.tier,name,f.row??f.fixture,`${f.runtime??''} / ${f.mode??''}`,f.law,evidence,f.cause?`${f.cause.id}: ${f.cause.explanation}`:'unknown',f.owner??f.cause?.owner??'unassigned'].map(cell).join(' | ')+' |\n';count++;
  }
  if(!count)text+='| — | — | No failing rows observed | — | — | — | — | — |\n';
  return text+'\nEach failure\'s full evidence and reproduction command are in `failures.jsonl`. Completed and unrun counts are in `summary.json`.\n';
}
function table(summary) {
  let text=`# Encoder laws — ${summary.tier}\n\n`;
  if(summary.candidate?.kind==='source-diagnostic')text='# Source diagnostic — no built-package proof\n\n'+text;
  if(summary.candidate?.label)text+=`Candidate: ${summary.candidate.label}. Baseline: npm 8.3.5${summary.publishedVerified?' (archive verified)':''}.\n\n`;
  if(summary.shard)text+=`Shard ${summary.shard.index+1}/${summary.shard.count}: this result covers ${summary.planned} of the full tier's ${summary.shard.fullTaskCount} calls. Merge every complete shard to prove the tier.\n\n`;
  if(summary.shards)text+=`${summary.shards.length} complete shards cover the full frozen task plan.\n\n`;
  text+='| Package | Law | Failing rows |\n|---|---|---:|\n';
  const groups=new Map();for(const f of summary.failures){const k=f.package+'|'+f.law;groups.set(k,(groups.get(k)??0)+1);}for(const[k,n]of [...groups].sort())text+=`| ${k.split('|').join(' | ')} | ${n} |\n`;
  if(!groups.size)text+='| both | none observed | 0 |\n';
  text+=`\n${summary.completed}/${summary.planned} calls recorded; ${summary.ok} files. ${summary.diagnostics.filter(f=>f.law==='look').length} predicted look rows under target. ${summary.corrections.filter(f=>f.delta>0).length} larger corrections of unsound published files. ${summary.incomplete.length} incomplete checks; ${summary.unrun} calls unrun.\n`;
  if(summary.supplemental)text+=`\nSupplemental source container fixture: ${summary.supplemental.completed}/${summary.supplemental.planned} checks complete; ${summary.supplemental.unrun} unrun. `+
    summary.supplemental.checks.map(check=>`${check.completedVariants}/${check.plannedVariants} native variants complete (${check.status}; ${check.scope}).`).join(' ')+'\n';
  const allowed=summary.diagnostics.filter(f=>f.law==='lossy-exact'&&f.allowance>0);
  if(allowed.length)text+=`\n${allowed.length} predicted-effort files exceed exact within the current 2% allowance (ruling 178); each excess remains in diagnostics.\n`;
  const smallSteps=summary.diagnostics.filter(f=>f.law==='ladder'&&f.allowance>0);
  if(smallSteps.length)text+=`\n${smallSteps.length} effort size increases are within the current 0.25% allowance (ruling 205); every increase remains in diagnostics.\n`;
  text+=`\n${summary.shards?'Cumulative shard time':'Elapsed'} ${summary.elapsedSeconds.toFixed(1)} s (not a performance claim). Exit ${summary.exitCode}.\n`;
  const causes=new Map();for(const f of summary.failures){const id=f.cause?.id??'unattributed';if(!causes.has(id))causes.set(id,new Set());causes.get(id).add(key([f.package,f.runtime,f.mode,f.row]));}if(causes.size){text+='\n| Cause | Distinct failing calls |\n|---|---:|\n';for(const[k,set]of [...causes].sort((a,b)=>b[1].size-a[1].size))text+=`| ${k} | ${set.size} |\n`;}
  return text;
}

function writeJournal(path, rows) {
  const temporary = path + '.tmp';
  writeFileSync(temporary, rows.map(row => JSON.stringify(row)).join('\n') + (rows.length ? '\n' : ''));
  renameSync(temporary, path);
}

function writeSummary(out, summary) {
  if(summary.supplemental)writeFileSync(join(out,'supplemental.json'),JSON.stringify(summary.supplemental,null,2)+'\n');
  writeFileSync(join(out,'summary.json'),JSON.stringify(summary,null,2)+'\n');writeFileSync(join(out,'summary.md'),table(summary));
  writeFileSync(join(out,'failures.md'),failureTable(summary));writeFileSync(join(out,'failures.jsonl'),summary.failures.map(f=>JSON.stringify(f)).join('\n')+(summary.failures.length?'\n':''));
}

async function main(options) {
  if(options.help){console.log('JXL_PACKAGE=... JXL_BASELINE=... JXL_DJXL=... JXL_SSIMULACRA2=... node repo/tools/jxl-laws.mjs --tier quick|medium|night [--manifest tuning.json] [--kit demos-kit] [--out dir]\n--list shows the plan; --case ID --call encode --qualities exact,0.9 --efforts 5,6 reproduces a pair.\n--call capture,capture-complete exercises those distinct built exports. --candidate-label names the build independently of package.json version.\n--runtimes node,deno,bun --modes direct,resumable,helpers0,helpers1,helpers2,helpers4,helpers8,fresh,warm selects parity.\n--shard N --shards M partitions complete families after selecting the full tier witnesses.\n--merge <directory> (once per shard) joins complete matching journals and verifies full-tier coverage.\n--list always shows the full row plan before execution sharding.\n--resume reuses only matching package/tool/plan identities. --paired --repeat 5 alternates package order and records median CPU.\n--source-diagnostic <repo/images/jxl> is explicit source-only evidence when a build is unavailable; it cannot qualify a release.\nExit 0: scoped tier complete with no hard failure; 1: failures; 2: incomplete/environment.');return;}
  if(options.table){const s=JSON.parse(readFileSync(join(options.table,'summary.json'),'utf8'));annotate(s.failures,{...s.options,...(options.causes?{causes:options.causes}:{})});
    const rendered=table(s);console.log(rendered);writeFileSync(join(options.table,'summary.md'),rendered);writeFileSync(join(options.table,'summary.json'),JSON.stringify(s,null,2)+'\n');
    writeFileSync(join(options.table,'failures.md'),failureTable(s));
    writeFileSync(join(options.table,'failures.jsonl'),s.failures.map(f=>JSON.stringify(f)).join('\n')+(s.failures.length?'\n':''));return;}
  if(options.merge.length) {
    const runs=options.merge.map(directory=>({spec:JSON.parse(readFileSync(join(directory,'run.json'),'utf8')),
      summary:JSON.parse(readFileSync(join(directory,'summary.json'),'utf8')),rows:parseJournal(readFileSync(join(directory,'rows.jsonl'),'utf8'))}));
    const {rows,summary}=mergeShardRuns(runs,{judgeRows,supplementalFindings});
    annotate(summary.failures,{...summary.options,...(options.causes?{causes:options.causes}:{})});
    const settled=settle({check:'laws',red:summary.failures.filter(f=>f.package==='candidate'&&f.law!=='known-red').map(f=>({...f,numbers:lawNumbers(f)})),
      ran:new Set(rows.filter(r=>r.package==='candidate'&&r.status==='ok').map(r=>r.id))});
    const seen=new Set(),unique=settled.failures.map(({numbers,...f})=>f.law==='known-red'?{...f,numbers}:f)
      .filter(f=>{const k=JSON.stringify(Object.fromEntries(Object.entries(f).filter(([k])=>!['cause','owner','repro','sourceRepro','retainedFromShard'].includes(k))));return !seen.has(k)&&seen.add(k);});
    summary.failures=[...summary.failures.filter(f=>f.package!=='candidate'),...unique];
    summary.knownRed={listed:settled.listed,notRun:settled.notRun};
    summary.exitCode=summary.failures.some(f=>f.package!=='published')?1:summary.incomplete.length?2:0;
    const out=resolve(options.out??mkdtempSync(join(tmpdir(),'jxl-laws-merged-')));
    if(existsSync(join(out,'run.json'))||existsSync(join(out,'rows.jsonl')))throw new Error('Merged output already exists; choose a new directory');
    mkdirSync(out,{recursive:true});
    writeFileSync(join(out,'run.json'),JSON.stringify({kind:'merged-shards',inputs:options.merge,
      fullPlanSha256:runs[0].spec.shard.fullPlanSha256,fullTaskSha256:runs[0].spec.shard.fullTaskSha256,planned:summary.planned},null,2)+'\n');
    writeJournal(join(out,'rows.jsonl'),rows);writeSummary(out,summary);
    console.log(table(summary));console.log(knownRedText(summary.knownRed));process.exitCode=summary.exitCode;return;
  }
  const started=performance.now(),parentBegan=process.cpuUsage();
  const plan=buildFixturePlan({tier:options.case?'night':options.tier,all:Boolean(options.case),manifests:options.manifests,kits:options.kits});
  let rows=buildRows(plan,options);
  if(options.list){console.log(JSON.stringify({tier:options.tier,budgetMs:TIERS[options.tier].budgetMs,coverage:plan.coverage,missing:plan.missing,calls:rows.length,fixtures:[...new Map(rows.map(r=>[r.picture.id,{id:r.picture.id,category:r.picture.category,width:r.picture.width,height:r.picture.height}])).values()]},null,2));return;}
  requireRows(rows);
  const candidate=options['source-diagnostic']?sourceIdentity(options['source-diagnostic']):packageIdentity(options.package??process.env.JXL_PACKAGE??''),base=options.baseline??process.env.JXL_BASELINE;
  candidate.label=options['candidate-label']??(candidate.kind==='source-diagnostic'?'source '+candidate.sha256.slice(0,12):`candidate ${candidate.version} (${candidate.sha256.slice(0,12)})`);
  const published=base?packageIdentity(base):null;if(published&&published.version!=='8.3.5')throw new Error('Published comparison requires the actual npm 8.3.5 package, not '+published.version);
  const runtimes=runtimeList(options),node=runtimes.find(r=>r.name==='node');if(!node)throw new Error('Include node as the ordinary parity reference');
  const out=resolve(options.out??mkdtempSync(join(tmpdir(),'jxl-laws-out-')));mkdirSync(out,{recursive:true});
  const packages=[['candidate',candidate],...(published?[['published',published]]:[])];
  const modes=options.modes??(options.tier==='quick'?['direct','resumable','fresh','warm']:['direct','resumable','helpers0','helpers1','helpers2','helpers4','helpers8','fresh','warm']);
  if(modes.some(m=>!['direct','resumable','helpers0','helpers1','helpers2','helpers4','helpers8','fresh','warm'].includes(m)))throw new Error('Unknown execution mode');
  const repeat=options.paired?5:1;
  if(options.paired&&!published)throw new Error('--paired needs the published baseline');
  const jobs=options.jobs??(options.paired?1:2);
  const allTasks=buildTasks(rows,{packages,runtimes,modes,tier:options.tier,explicit:Boolean(options.modes||options.runtimes||options.case||options.efforts||options.qualities||options.call),repeat});
  const selection=partitionTasks(allTasks,{shard:options.shard,shards:options.shards,
    ...((options.shards!==undefined||options.shard!==undefined)&&{planHash:planIdentity(rows)})}),tasks=selection.tasks;
  if(selection.shard){const selectedRows=new Set(tasks.map(task=>task.row.id));rows=rows.filter(row=>selectedRows.has(row.id));}
  const nativeOptions={includeJxlinfo:selectsContainerInfo(options)};
  const identities={tool:toolIdentity(SELF),inputs:inputIdentity(rows),native:nativeIdentity(nativeOptions),
    published:published?verifyPublished(published.dir,{tarball:options['baseline-tarball']??process.env.JXL_BASELINE_TARBALL}):null};
  const supplementalSelection=await prepareSupplemental(options,identities.native);
  if(supplementalSelection)identities.supplemental={[supplementalSelection.name]:supplementalSelection.identity};
  const preflight=[];
  if(candidate.kind==='source-diagnostic'&&!candidate.complete)preflight.push({law:'environment',reason:'The explicit diagnostic source is incomplete',problems:candidate.problems});
  for(const name of ['tool','inputs','native'])if(!identities[name].complete){
    const problems=name==='native'?identities[name].problems.filter(problem=>problem.tool!=='jxlinfo'):identities[name].problems;
    if(problems.length)preflight.push({law:'environment',reason:name+' identity is incomplete',problems});
  }
  if(identities.published?.status==='mismatch')preflight.push({law:'environment',reason:'The baseline differs from the pinned npm archive',problems:identities.published.problems});
  const spec={tier:options.tier,candidate,published,runtimes,identities,planHash:key(rows),modes,repeat,jobs,...(selection.shard&&{shard:selection.shard}),
    ...(supplementalSelection&&{supplemental:{name:supplementalSelection.name,scope:supplementalSelection.scope,variants:supplementalSelection.variants}}),
    options:{...options,jobs,...(candidate.kind==='source-diagnostic'?{'source-diagnostic':candidate.dir}:{package:candidate.dir}),baseline:published?.dir}};
  const fingerprint=key({...spec,options:{...spec.options,out:undefined,resume:undefined,seconds:undefined}}),metaPath=join(out,'run.json'),rowPath=join(out,'rows.jsonl'),supplementalPath=join(out,'supplemental.json');
  let results=[],previousSupplemental=null;
  if(existsSync(metaPath)){if(!options.resume)throw new Error('Output already exists; use a new directory or --resume');if(JSON.parse(readFileSync(metaPath,'utf8')).fingerprint!==fingerprint)throw new Error('Cannot resume: package, runtime, fixtures, or tool changed');
    const previous=existsSync(rowPath)?parseJournal(readFileSync(rowPath,'utf8'),{resume:true}):[];
    const expected=new Set(tasks.map(taskId));
    if(previous.some(row=>!expected.has(row.task)||row.task!==taskId(row)))throw new Error('Cannot resume: the journal contains an unknown or changed task');
    results=[...new Map(previous.map(r=>[r.task,r])).values()].filter(r=>!['timeout','host-error'].includes(r.status)&&!r.infrastructure);
    writeJournal(rowPath,results);
    if(supplementalSelection&&existsSync(supplementalPath))previousSupplemental=JSON.parse(readFileSync(supplementalPath,'utf8'));
  }
  else writeFileSync(metaPath,JSON.stringify({...spec,fingerprint,started:new Date().toISOString()},null,2)+'\n');
  const completed=new Set(results.map(r=>r.task)),hosts=new HostPool(t=>new Host(t.runtime,t.pkg,options)),deadline=started+(options.seconds?options.seconds*1000:TIERS[options.tier].budgetMs),rowBound=(options['row-seconds']??300)*1000;
  let completedNow=0,interrupted=null,supplemental=null;
  const supplementalAbort=supplementalSelection?new AbortController():null;
  const stop=signal=>{interrupted=signal;void hosts.close('The law run received '+signal);supplementalAbort?.abort(new Error('The law run received '+signal));};
  const signals=['SIGINT','SIGTERM'].map(signal=>[signal,()=>stop(signal)]);
  for(const [signal,listener]of signals)process.on(signal,listener);
  console.log(`webgpu: CPU parity (Node/Deno/Bun); no hardware GPU claim. ${tasks.length} calls; ${jobs} serial family queues; tier ${options.tier}; output ${out}`);
  const groups=executionGroups(tasks,{tier:options.tier,jobs});
  const runGroup=async(group,queue)=>{
      try{for(const t of group){
        if(preflight.length||supplementalSelection?.preflight.length||interrupted||performance.now()>=deadline)return false;
        const task=taskId(t);if(completed.has(task))continue;
        let answer;
        if(!t.runtime.available)answer={status:'host-error',error:t.runtime.error};
        else answer=await hosts.run(queue,t,host=>{const remaining=Math.floor(deadline-performance.now());return remaining>0?host.run(t.row,t.mode,Math.max(1,Math.min(rowBound,remaining))):{status:'timeout',reason:'Tier budget exhausted'};});
        const record={...answer,...t.row,package:t.package,runtime:t.runtime.name,mode:t.mode,task,repetition:t.repetition??0};results.push(record);completed.add(task);completedNow++;appendFileSync(rowPath,JSON.stringify(record)+'\n');
        if(completedNow%25===0)console.log(`${completed.size}/${tasks.length} calls, ${((performance.now()-started)/1000).toFixed(1)} s`);
      }}finally{await hosts.closeQueue(queue);}
  };
  try {
    await runExecutionGroups(groups,{tier:options.tier,jobs},runGroup);
    await hosts.close();
    if(supplementalSelection)supplemental=await executeSupplemental(supplementalSelection,{deadline,signal:supplementalAbort.signal,previous:previousSupplemental});
  } finally {await hosts.close();for(const [signal,listener]of signals)process.off(signal,listener);}
  const taskOrder=new Map(tasks.map((t,i)=>[taskId(t),i]));
  results.sort((a,b)=>taskOrder.get(a.task)-taskOrder.get(b.task));
  writeJournal(rowPath,results);
  let measured=results;
  if(repeat>1){
    const groups=new Map();
    for(const r of results){const k=key([r.package,r.runtime,r.mode,r.id]);if(!groups.has(k))groups.set(k,[]);groups.get(k).push(r);}
    measured=[...groups.values()].map(rs=>{
      const repeatSameInput=Boolean(rs[0].pictureSha256)&&rs.every(r=>r.pictureSha256===rs[0].pictureSha256);
      const cpu=rs.filter(r=>r.status==='ok'&&r.targetCpuUsage).map(r=>r.targetCpuUsage.user+r.targetCpuUsage.system).sort((a,b)=>a-b);
      return {...rs[0],repetitions:rs.length,repeatSameInput,cpuMedianUs:repeatSameInput&&cpu.length===repeat?cpu[Math.floor(cpu.length/2)]:null,
        repeatIdentical:rs.every(r=>r.status===rs[0].status&&r.sha256===rs[0].sha256)};
    });
  }
  const judged=judgeRows(measured,{baselinePresent:Boolean(published)});
  if(supplemental){const extra=supplementalFindings(supplemental);judged.failures.push(...extra.failures);judged.incomplete.push(...extra.incomplete);}
  judged.incomplete.push(...preflight);
  if(interrupted)judged.incomplete.push({law:'interrupted',reason:'The law run received '+interrupted});
  try {
    const changed=[];
    for(const[name,pkg]of packages)if((pkg.kind==='source-diagnostic'?sourceIdentity(pkg.dir):packageIdentity(pkg.dir)).sha256!==pkg.sha256)changed.push(name+' '+(pkg.kind==='source-diagnostic'?'source':'package'));
    if(toolIdentity(SELF).sha256!==identities.tool.sha256)changed.push('tool dependencies');
    if(inputIdentity(rows).sha256!==identities.inputs.sha256)changed.push('selected fixtures');
    if(nativeIdentity(nativeOptions).sha256!==identities.native.sha256)changed.push('native tools');
    if(supplementalSelection&&toolIdentity(supplementalSelection.entry).sha256!==supplementalSelection.identity.sha256)changed.push('selected supplemental tool dependencies');
    if(changed.length)judged.incomplete.push({law:'identity-changed',reason:'Inputs changed during the run; these observations do not prove one revision',changed});
  }catch(error){judged.incomplete.push({law:'identity-changed',reason:'The ending inputs could not be verified',error:codeError(error)});}
  if(!published)judged.incomplete.push({law:'published-size',reason:'JXL_BASELINE was not supplied'});
  else if(!identities.published.verified)judged.incomplete.push({law:'published-provenance',reason:'The supplied baseline was not verified against the pinned npm 8.3.5 archive',problems:identities.published.problems});
  if(!options.case)for(const reason of options.tier==='quick'?plan.requiredMissing??[]:plan.missing)judged.incomplete.push({law:'corpus',reason});
  const helperGroups=new Map();
  for(const t of tasks.filter(t=>/^helpers[1248]$/.test(t.mode))) {
    const k=key([t.package,t.runtime.name,t.mode]);if(!helperGroups.has(k))helperGroups.set(k,{package:t.package,runtime:t.runtime.name,mode:t.mode});
  }
  for(const group of helperGroups.values())if(!results.some(r=>r.package===group.package&&r.runtime===group.runtime&&r.mode===group.mode&&r.helpersUsed&&r.helperStats?.ready>=Number(group.mode.slice(7))))
    judged.incomplete.push({law:'helper-use',...group,reason:'No eligible row observed the requested ready/leased helpers and a completed split; task or lease marks alone do not prove work'});
  for(const row of measured)if(row.repetitions&&(!row.repeatSameInput||!row.repeatIdentical))
    (row.repeatSameInput?judged.failures:judged.incomplete).push({law:'same-bytes',row:row.id,package:row.package,fixture:row.picture.id,call:row.call,quality:row.quality,effort:row.effort,runtime:row.runtime,mode:row.mode,
      reason:row.repeatSameInput?'Paired repetitions differed':'Paired repetitions do not have identical verified source samples'});
  if(options['max-cpu-ratio'])for(const a of measured.filter(r=>r.package==='candidate')) {
    const b=measured.find(r=>r.package==='published'&&r.id===a.id&&r.runtime===a.runtime&&r.mode===a.mode);
    const finding={law:'cpu-claim',row:a.id,package:a.package,fixture:a.picture.id,call:a.call,quality:a.quality,effort:a.effort,runtime:a.runtime,mode:a.mode};
    if(a.cpuMedianUs==null||!b?.cpuMedianUs)judged.incomplete.push({...finding,reason:'Five successful paired target-CPU observations are required'});
    else if(a.cpuMedianUs/b.cpuMedianUs>options['max-cpu-ratio'])judged.failures.push({...finding,ratio:a.cpuMedianUs/b.cpuMedianUs,limit:options['max-cpu-ratio']});
  }
  annotate(judged.failures,options);
  const knownRed=settle({check:'laws',red:judged.failures.filter(f=>f.package==='candidate').map(f=>({...f,numbers:lawNumbers(f)})),
    ran:new Set(measured.filter(r=>r.package==='candidate'&&r.status==='ok').map(r=>r.id))});
  judged.failures=[...judged.failures.filter(f=>f.package!=='candidate'),...knownRed.failures.map(({numbers,...f})=>f.law==='known-red'?{...f,numbers}:f)];
  const unrun=tasks.length-completed.size;
  const cpuTotal=field=>results.reduce((sum,r)=>({user:sum.user+(r[field]?.user??0),system:sum.system+(r[field]?.system??0)}),{user:0,system:0});
  const summary={...judged,tier:options.tier,proof:candidate.kind==='source-diagnostic'?'source-diagnostic':'built-package',sourceRef:options['source-ref']??null,candidate,published,publishedVerified:identities.published?.verified??false,native:identities.native,options:spec.options,planned:tasks.length,completed:completed.size,ok:results.filter(r=>r.status==='ok').length,unrun,...(selection.shard&&{shard:shardSummary(selection.shard)}),...(supplemental&&{supplemental}),elapsedSeconds:(performance.now()-started)/1000,coverage:plan.coverage,missingCorpus:plan.missing,
    endingIdentityVerified:!judged.incomplete.some(f=>f.law==='identity-changed'),journalSha256:journalIdentity(results),
    cpuUsage:{parent:process.cpuUsage(parentBegan),workers:cpuTotal('workerCpuUsage'),target:cpuTotal('targetCpuUsage'),scope:'process.cpuUsage; worker totals exclude their native decoder/scorer subprocesses'},
    knownRed:{listed:knownRed.listed,notRun:knownRed.notRun},helperUse:results.filter(r=>r.mode.startsWith('helpers')).map(r=>({row:r.id,package:r.package,runtime:r.runtime,mode:r.mode,used:r.helpersUsed??null,stats:r.helperStats??null})),exitCode:exitFor({...judged,unrun})};
  writeSummary(out,summary);
  console.log(table(summary));console.log(knownRedText(summary.knownRed));process.exitCode=summary.exitCode;
}

if(process.argv[1]&&resolve(process.argv[1])===SELF){const options=args(process.argv.slice(2));(options.worker?worker(options):main(options)).catch(error=>{console.error(error.stack??error);process.exitCode=2;});}
