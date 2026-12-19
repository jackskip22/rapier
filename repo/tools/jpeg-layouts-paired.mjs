// SPDX-License-Identifier: MIT
import {readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {resolve, join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {performance} from 'node:perf_hooks';

const required = name => {if (!process.env[name]) throw Error(name + ' required; no estimated timings');return resolve(process.env[name]);};
const stat = (array) => [...array].sort((a,b)=>a-b)[Math.floor(array.length/2)];
function jpegSOF(bytes) {
  for(let at=2;at+10<bytes.length;) {
    if(bytes[at]!==255)throw Error('Corrupt JPEG marker');
    let tag=bytes[at+1],n=(bytes[at+2]<<8)|bytes[at+3];
    if(tag===0xda)break;
    if(n<2)throw Error('Corrupt JPEG segment');
    if([0xc0,0xc1,0xc2].includes(tag)) {
      const p=at+4, c=bytes[p+5], sample=[];
      for(let j=0;j<c;j++){let hv=bytes[p+7+3*j];sample.push([hv>>4,hv&15]);}
      return {width:(bytes[p+3]<<8)|bytes[p+4],height:(bytes[p+1]<<8)|bytes[p+2],sample};
    }
    at+=n+2;
  }
  throw Error('No JPEG SOF');
}
async function one(packageDir, jpegPath){
  const load=name=>import(pathToFileURL(join(packageDir,'dist',name+'.mjs')).href);
  const [{encode,configureDecoder},{decode},{recompress,restore}]=await Promise.all([load('index'),load('decode'),load('jpeg')]);
  configureDecoder(decode,restore,recompress);
  const bytes=readFileSync(jpegPath),input=new Blob([bytes],{type:'image/jpeg'});
  const options={effort:3,fidelity:{quality:90},jpeg:'pixels'};
  await encode(input,options);
  const begin=performance.now(),value=await encode(input,options),ms=performance.now()-begin;
  if(!value?.bytes?.byteLength)throw Error('No JPEG XL bytes');
  return {ms,bytes:value.bytes.byteLength,sha256:createHash('sha256').update(value.bytes).digest('hex')};
}
if(process.argv[2]==='--one') {
  console.log(JSON.stringify(await one(process.argv[3],process.argv[4])));
} else {
  const source=required('JXL_12MP_JPEG'),base=required('JXL_BASELINE_PACKAGE'),tip=required('JXL_PACKAGE');
  const file=readFileSync(source),sof=jpegSOF(file),area=sof.width*sof.height;
  if(area<11_000_000||area>14_000_000||JSON.stringify(sof.sample)!=='[[2,2],[1,1],[1,1]]')
    throw Error('Paired input must be a real 11–14 MP JPEG with 4:2:0 sampling, got '+JSON.stringify(sof));
  const pair=[];
  for(let i=0;i<5;i++){
    const sample={};
    for(const [label,path] of (i&1)?[['tip',tip],['baseline',base]]:[['baseline',base],['tip',tip]]) {
      const run=spawnSync(process.execPath,['--max-old-space-size=512',process.argv[1],'--one',path,source],
        {encoding:'utf8',maxBuffer:1024*1024,timeout:300000});
      if(run.status!==0)throw Error(label+' timing failed: '+run.stderr+' '+run.stdout);
      sample[label]=JSON.parse(run.stdout.trim());
    }
    pair.push(sample);
  }
  const baseMed=stat(pair.map(p=>p.baseline.ms)),tipMed=stat(pair.map(p=>p.tip.ms));
  const [baseSizes,tipSizes]=[base,tip].map(dir=>JSON.parse(readFileSync(join(dir,'sizes.json'),'utf8')).files);
  const delta=Object.fromEntries(Object.keys(tipSizes).filter(n=>baseSizes[n]).map(n=>[n,{
    before:baseSizes[n].brotli,after:tipSizes[n].brotli,change:tipSizes[n].brotli-baseSizes[n].brotli}]));
  console.log(JSON.stringify({source,sof,baseline:base,tip,medianMs:{baseline:baseMed,tip:tipMed,
    ratio:tipMed/baseMed},sizeBrotli11:delta,pairs:pair},null,2));
}
