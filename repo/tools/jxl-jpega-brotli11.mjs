// SPDX-License-Identifier: AGPL-3.0-only
import {spawn} from 'node:child_process';
import {writeFile, mkdir, mkdtemp} from 'node:fs/promises';
import {createWriteStream} from 'node:fs';
import {join, resolve, dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {assertJpegaPinnedCheckout, readJpegaGitRef} from './jxl-jpega-git-clean.mjs';
import {readJpegaModuleSizes, compareJpegaSuppliedReference} from './jxl-jpega-size-inputs.mjs';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2), arg = key => {
  const at = argv.indexOf(key);
  return at < 0 ? null : argv[at + 1] || null;
};
const root = arg('--root'), reportPath = arg('--report') ? resolve(arg('--report')) : null;
const output = {schema:'as278-jpega-brotli11-v1',root,started:new Date().toISOString(),status:'NOT_PROVEN',
  scope:'same-root canonical package sizes, no timing, no GPU',builds:{},modules:{},errors:[]};
const fileSizes = readJpegaModuleSizes;
async function run(side,dir,logDir,remaining) {
  const env = {...process.env,JXL7_OUT:dir};
  delete env.JXL7_MEASURE_JPEGA_OFF;
  if (side === 'off') env.JXL7_MEASURE_JPEGA_OFF = '1';
  const node = process.execPath;
  const out = createWriteStream(join(logDir,side+'.stdout.log'),{flags:'wx'});
  const err = createWriteStream(join(logDir,side+'.stderr.log'),{flags:'wx'});
  const started = Date.now(), deadline = Math.min(1200000,remaining);
  const child = spawn(node,['--max-old-space-size=512',join(repo,'tools/jxl7-build.mjs')],
    {cwd:repo,env,detached:true,stdio:['ignore','pipe','pipe']});
  child.stdout.pipe(out); child.stderr.pipe(err);
  let timedOut = false;
  const result = await new Promise(resolveResult => {
    const kill = () => { timedOut = true; try { process.kill(-child.pid,'SIGKILL'); }
      catch { try { child.kill('SIGKILL'); } catch {} } };
    const timeout = setTimeout(kill,deadline);
    child.once('error',error => {clearTimeout(timeout);resolveResult({exit:null,signal:null,error:error.stack || String(error)});});
    child.once('close',(exit,signal) => {clearTimeout(timeout);resolveResult({exit,signal});});
  });
  await Promise.all([new Promise(r=>out.end(r)),new Promise(r=>err.end(r))]);
  return {side,durationMs:Date.now()-started,timedOut,...result,stdout:join(logDir,side+'.stdout.log'),
    stderr:join(logDir,side+'.stderr.log'),define:side === 'off' ? '__RAPIER_JXL_JPEGA__=false' : 'default'};
}
try {
  if (!/^[a-f0-9]{40}$/.test(root||'') || !reportPath) throw Error('--root full 40-hex SHA and --report required');
  if (process.env.JXL7_MEASURE_JPEGA_OFF || process.env.JXL7_OUT)
    throw Error('Uncontrolled JXL7_OUT or JXL7_MEASURE_JPEGA_OFF environment: unset both');
  const here = readJpegaGitRef(repo,'HEAD');
  if (here !== root) throw Error('Git checkout HEAD '+here+' differs from requested root '+root);
  assertJpegaPinnedCheckout(repo,root);
  output.provenance = {gitHead:here,buildScriptBlob:readJpegaGitRef(repo,'HEAD:repo/tools/jxl7-build.mjs'),
    jpegInputBlobs:Object.fromEntries(['jfif.mjs','jpeg-reconstruction.mjs','jpeg-kernels.mjs']
      .map(file=>[file,readJpegaGitRef(repo,'HEAD:repo/images/jxl/'+file)]))};
  const work = await mkdtemp(join(arg('--workdir') ? resolve(arg('--workdir')) : tmpdir(),'as278-jpega-'));
  output.workdir=work;
  const until = Date.now()+40*60*1000;
  for (const side of ['on','off']) {
    const remaining=until-Date.now();
    if (remaining<10000) throw Error('whole-process deadline before '+side);
    const dir=join(work,side), result=await run(side,dir,work,remaining);
    output.builds[side]={...result,dir};
    if (result.exit!==0 || result.signal || result.error || result.timedOut)
      throw Error('canonical '+side+' build did not exit cleanly; logs retained, no retry');
    assertJpegaPinnedCheckout(repo,root);
  }
  const on=await fileSizes(output.builds.on.dir),off=await fileSizes(output.builds.off.dir);
  assertJpegaPinnedCheckout(repo,root);
  const names=Object.keys(on), other=Object.keys(off);
  if (JSON.stringify(names)!==JSON.stringify(other))
    throw Error('on/off built module name sets differ: on='+JSON.stringify(names)+' off='+JSON.stringify(other));
  let sumOn=0,sumOff=0,changed=0;
  for (const name of names) {
    const a=on[name],b=off[name];
    output.modules[name]={on:a,off:b,rawDelta:a.raw-b.raw,brotli11Delta:a.brotli11-b.brotli11,
      sameBytes:a.sha256===b.sha256};
    sumOn+=a.brotli11;sumOff+=b.brotli11;
    if(a.sha256!==b.sha256)changed++;
  }
  output.totals={modules:names.length,changed,brotli11On:sumOn,brotli11Off:sumOff,
    jpegaOnMinusOff:sumOn-sumOff};
  if (!changed) throw Error('on/off package byte hashes identical: jpega toggle not proven to remove any code');
  const reference=arg('--reference-default');
  if (reference) {
    const orig=await fileSizes(resolve(reference));
    output.defaultParity={reference:resolve(reference),...compareJpegaSuppliedReference(on,orig)};
    output.status='MEASURED_DEFAULT_PARITY_PENDING';
  } else {
    output.defaultParity={status:'NOT_PROVEN',reason:'No canonical pre-toggle default package provided'};
    output.status='MEASURED_DEFAULT_PARITY_PENDING';
  }
} catch(error) { output.errors.push(error?.stack||String(error)); output.status='NOT_PROVEN'; }
finally {
  output.finished=new Date().toISOString();
  if(reportPath) { await mkdir(dirname(reportPath),{recursive:true}); await writeFile(reportPath,JSON.stringify(output,null,2)+'\n'); }
  else console.error(JSON.stringify(output,null,2));
}
if(output.status==='NOT_PROVEN') process.exitCode=1;
