// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFile, writeFile, mkdtemp, rm} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {resolve, dirname, join} from 'node:path';
import {pathToFileURL, fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import {encode} from '../images/jxl/v7/max.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const esbuild = createRequire(import.meta.url)(process.env.ESBUILD || 'esbuild');
const {chromium} = await import(pathToFileURL(process.env.RAPIER_PLAYWRIGHT).href);
const scratch = await mkdtemp(join(tmpdir(), 'rapier-jxl-delivery-'));
const read = path => readFile(join(root, path), 'utf8');
const pin = JSON.parse(await read('images/vendor/rapier-jxl/PIN.json'));
const workers = {};
for (const name of ['jpeg.mjs', 'jpeg.browser.mjs', 'decode.mjs', 'decode.browser.mjs']) {
  workers[name] = await read('images/vendor/rapier-jxl/' + name);
  assert.equal(createHash('sha256').update(workers[name]).digest('hex'), pin.files[name].sha256);
}
const source = await readFile(process.argv[2] || join(root, 'images/browser.js'), 'utf8');
const complete = (await read('jxl/complete.js')).replace("JSON.parse('RAPIER_JXL_COMPLETE_FILES')", () => JSON.stringify({'decode.mjs': workers['decode.mjs'], 'decode.browser.mjs': workers['decode.browser.mjs']}));
const body = JSON.stringify(complete), bodyBytes = Buffer.from(body);
const partPin = {id: 'jxlcomplete', label: 'JPEG XL complete', file: 'rapier-jxlcomplete-test.txt', bytes: bodyBytes.length,
  sri: createHash('sha384').update(bodyBytes).digest('base64'), release: '1.2.53'};
const parts = (await read('shell/parts.js')).replace('/* RAPIER_PARTS */ null', JSON.stringify([partPin]));
const width = 17, height = 9, data = new Uint8Array(width * height * 4);
for (let i = 0; i < width * height; i++) data.set([(i * 7) & 255, (i * 13) & 255, (i * 29) & 255, [0, 1, 128, 255][i % 4]], i * 4);
const {bytes} = await encode({width, height, data}, {fidelity: 'exact', effort: 1});
const picture = 'data:image/jxl;base64,' + Buffer.from(bytes).toString('base64');
const fixture = {picture, width, height, samples: Array.from(data)};

const entry = `import {inspectJPEGXL} from ${JSON.stringify(join(root, 'images/header.mjs'))};
import * as paint from ${JSON.stringify(join(root, 'images/paint-raster.mjs'))};
import {createPaintPNGCodec} from ${JSON.stringify(join(root, 'draw/paint-png.mjs'))};
import {jxlWhole} from ${JSON.stringify(join(root, 'images/jxl-native.mjs'))};
globalThis.testPNG = createPaintPNGCodec();
const decode = url => Uint8Array.from(atob(url.slice(url.indexOf(',') + 1)), c => c.charCodeAt(0));
const dataImage = url => typeof url === 'string' && /^data:image\\//.test(url) ? {codec: url.slice(5, url.indexOf(';')), url} : null;
const dimensions = (bytes, codec) => {
 if (codec === 'image/jxl') { const info = inspectJPEGXL(bytes); return info.orientation >= 5 ? {width:info.height,height:info.width} : {width:info.width,height:info.height}; }
 if (codec === 'image/svg+xml') { const text = new TextDecoder().decode(bytes); return {width:Number(/width="(\\d+)"/.exec(text)[1]),height:Number(/height="(\\d+)"/.exec(text)[1])}; }
 throw new Error('fixture codec');
};
globalThis.RapierImageAssets = {IMAGE_LIMITS:{bytes:16777216,dimension:16384,assets:1024}, inspectJPEGXL, dataImage,
 decodeDataImage:decode, decodeDataImageBytes:url=>({bytes:decode(url),codec:dataImage(url).codec}), imageDimensions:dimensions,
 validCarriedDimensions:(w,h)=>Number.isInteger(w)&&Number.isInteger(h)&&w>0&&h>0&&w<=16384&&h<=16384&&w*h<=64000000,
 documentAssets:()=>({assets:new Map()}), normalizeLabel:x=>x};
globalThis.RapierImageInspection = {...paint, jxlWhole, close(){}, async prepareImage(url) {
 const codec=dataImage(url).codec, bytes=decode(url), size=dimensions(bytes,codec);
 return {...size,type:codec,blob:new Blob([bytes],{type:codec}),animated:codec==='image/jxl'&&inspectJPEGXL(bytes).animated,
 damaged:globalThis.testDamage===true,containerDamaged:false,darkReady:false};
}};`;
await esbuild.build({stdin:{contents:entry,resolveDir:root,sourcefile:'delivery-owners.mjs'},bundle:true,format:'iife',platform:'browser',target:'es2022',outfile:join(scratch,'owners.js')});
const owners = await readFile(join(scratch,'owners.js'),'utf8');
const boot = `globalThis.fixture=${JSON.stringify(fixture)};
globalThis.testCalls={fetch:0,decode:0}; globalThis.testRecords=new Map();
globalThis.rapier={identity:{authority:'fixture'},document:{source:{rootId:'one'},blocks:[],docKind:'markdown'},view:{mode:'source'}};
globalThis._rapierSourceText=()=>''; globalThis._rapierEmbedAssetSource=()=>null;
globalThis._rapierPendingSource=()=>null;
globalThis._rapierRenderModule=()=>({_rapierApplyImageGeometry(){}});
globalThis.RapierPreferences={read:()=>false,write(){}};
globalThis._rapierCanvasBlob=(canvas,type)=>new Promise(resolve=>canvas.toBlob(resolve,type));
globalThis._rapierBlobDataUrl=blob=>new Promise((resolve,reject)=>{const r=new FileReader();r.onload=()=>resolve(r.result);r.onerror=reject;r.readAsDataURL(blob);});
globalThis.testToasts=[];globalThis.showToast=(...args)=>testToasts.push(args); globalThis._rapierJxlCompletePart=null;
globalThis._rapierWhenRuntime=async()=>{};
globalThis.RapierBundleIO={
 toBase64:bytes=>btoa(Array.from(bytes,b=>String.fromCharCode(b)).join('')),
 hostedUrl:()=>null,pluginUrl:()=>null,sameOriginUrl:path=>new URL(path,location.href).href,shortUrl:x=>x,
 store:()=>({get:async key=>{const value=localStorage.getItem(key);return value?{...JSON.parse(value),bytes:Uint8Array.from(JSON.parse(value).bytes)}:null;},
 has:async key=>localStorage.getItem(key)!=null,keys:async()=>Object.keys(localStorage),remove:async key=>localStorage.removeItem(key),
 put:async(key,value)=>{localStorage.setItem(key,JSON.stringify({...value,bytes:Array.from(value.bytes)}));return true;}}),
 verifySha384:async(bytes,sri,{byteLength})=>{if(bytes.length!==byteLength)throw new Error('unexpected size');const got=btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.digest('SHA-384',bytes))));if(got!==sri)throw new Error('SHA-384 mismatch');return bytes;},
 fetchBytes:async url=>{testCalls.fetch++;const r=await fetch(url);if(!r.ok)throw new Error('offline');return new Uint8Array(await r.arrayBuffer());}
};
globalThis._rapierStyleElements=()=>[];
globalThis._rapierExecuteBootSource=async span=>{if(span.source)(0,eval)(span.source);};
globalThis._rapierInflateVendor=async(id,text)=>id==='rapier-jxl-worker'?Object.entries(${JSON.stringify({'jpeg.mjs':workers['jpeg.mjs'],'jpeg.browser.mjs':workers['jpeg.browser.mjs']})}).map(([name,source])=>({name,source})):
 ['-shared.js','-styles.json','.js'].map((end,i)=>({name:'rapier-part-jxlcomplete'+end,source:i===2?JSON.parse(text):''}));
const NativeWorker=Worker;globalThis.Worker=class extends NativeWorker{constructor(url,options){super(url,options);testCalls.decode++;}};
`;
const html = '<!doctype html><html><head><meta charset="utf-8"></head><body><div id="editor-blocks" data-rapier-early-source></div><script src="/boot.js"></script><script src="/owners.js"></script><script src="/parts.js"></script><script src="/images.js"></script></body></html>';
const routes = new Map([['/',html],['/boot.js',boot],['/owners.js',owners],['/parts.js',parts],['/images.js',source],['/parts/'+partPin.file,body]]);
const server=createServer((req,res)=>{const value=routes.get(req.url);res.writeHead(value?200:404,{'Content-Type':(req.url.endsWith('.js')?'text/javascript':'text/html')+'; charset=utf-8'});res.end(value||'missing');});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const origin='http://127.0.0.1:'+server.address().port;
const browser=await chromium.launch({executablePath:process.env.RAPIER_CHROME,headless:true,args:['--no-sandbox','--enable-features=JXLImageFormat']});
const withoutNative=await chromium.launch({executablePath:process.env.RAPIER_CHROME,headless:true,args:['--no-sandbox','--disable-features=JXLImageFormat']});
const facts=[];
try {
 const native=await browser.newPage(); await native.goto(origin); await native.waitForFunction(()=>globalThis.RapierEmbeddedImages);
 const support=await native.evaluate(()=>RapierEmbeddedImages.whenJxlDisplayKnown());
 assert.equal(support,true,'this witness needs a native JPEG XL browser for its positive control');
 const nativeResult=await native.evaluate(async()=>{const row=await RapierEmbeddedImages.present('',fixture.picture);return {...row,calls:testCalls};});
 assert.equal(nativeResult.undisplayable,false); assert.equal(nativeResult.calls.fetch,0);assert.equal(nativeResult.calls.decode,0);
 facts.push('actual native display: no complete fetch or decoder worker');await native.close();

 const context=await withoutNative.newContext();
 const page=await context.newPage();await page.goto(origin);await page.waitForFunction(()=>globalThis.RapierEmbeddedImages);
 assert.equal(await page.evaluate(()=>RapierEmbeddedImages.whenJxlDisplayKnown()),false);
 const fallback=await page.evaluate(async()=>{const [row,joined]=await Promise.all([RapierEmbeddedImages.present('',fixture.picture),RapierEmbeddedImages.present('',fixture.picture)]);const png=await RapierEmbeddedImages.portable('',fixture.picture,{png:true});const exact=await RapierImageInspection.portablePaintPNG(fixture.picture);const pixels=await testPNG.decode(exact);return {row,joined:joined.url===row.url,png:png.type,same:pixels.data.every((v,i)=>v===fixture.samples[i]),calls:testCalls};});
 assert.equal(fallback.row.undisplayable,false);assert.equal(fallback.joined,true);assert.equal(fallback.png,'image/png');assert.equal(fallback.same,true,'exact portable paint preserves hidden RGB and low alpha');assert.equal(fallback.calls.fetch,1);
 facts.push('native JPEG XL disabled: real fallback worker display, PNG export, exact paint');
 const drawing=await page.evaluate(async()=>{
  const text='<svg xmlns="http://www.w3.org/2000/svg" width="17" height="9"><image width="17" height="9" href="'+fixture.picture+'"/></svg>';
  const original='data:image/svg+xml;base64,'+btoa(text), row=await RapierEmbeddedImages.present('',original), portable=await RapierEmbeddedImages.portable('',original);
  const converted=atob(portable.url.split(',')[1]), png=/href="([^"]+)"/.exec(converted)[1], pixels=await testPNG.decode(png);
  const root=document.createElement('div'), image=document.createElement('img'), substitutions=new Map();image.setAttribute('data-rapier-image-url',original);root.append(image);
  await RapierEmbeddedImages.materialize(root,'',substitutions);
  return {shown:!row.undisplayable,kept:row.signature===original,noJxl:!converted.includes('data:image/jxl'),same:pixels.data.every((v,i)=>v===fixture.samples[i]),substituted:substitutions.get(original)===portable.url};
 });
 assert.deepEqual(drawing,{shown:true,kept:true,noJxl:true,same:true,substituted:true});facts.push('nested painting: exact PNG presentation/export and substitution, original SVG unchanged');
 await page.evaluate(()=>{
  const host=document.getElementById('editor-blocks'), image=document.createElement('img');host.removeAttribute('data-rapier-early-source');image.id='mounted-online';
  image.setAttribute('data-rapier-image-url','data:image/svg+xml;base64,'+btoa('<svg xmlns="http://www.w3.org/2000/svg" width="17" height="9" data-test="online"><image width="17" height="9" href="'+fixture.picture+'"/></svg>'));
  host.append(image);RapierEmbeddedImages.schedule();
 });
 await page.waitForFunction(()=>document.getElementById('mounted-online')?.dataset.rapierAssetState==='ready');
 await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
 assert.equal(await page.evaluate(()=>testToasts.length),0,'a displayed fallback painting does not announce that it cannot be shown');
 facts.push('mounted fallback painting: ready without an unavailable notice');
 const jpeg=await page.evaluate(async()=>{
  const canvas=document.createElement('canvas');canvas.width=23;canvas.height=13;const context=canvas.getContext('2d');context.fillStyle='#4a9';context.fillRect(0,0,23,13);
  const original=canvas.toDataURL('image/jpeg'), bytes=RapierImageAssets.decodeDataImage(original), carried=await RapierEmbeddedImages.codec('recompress',bytes);
  const source='data:image/jxl;base64,'+RapierBundleIO.toBase64(carried);
  await RapierEmbeddedImages.present('',source);const direct=await RapierEmbeddedImages.portable('',source);
  globalThis.RapierPlatform={files:{relativeCandidate:id=>id==='picture.jxl',original:()=>({resource:async()=>({blob:new Blob([carried],{type:'image/jxl'}),mime:'image/jxl',dispose(){}})})}};
  const shown=await RapierEmbeddedImages.present('','picture.jxl'), relative=await RapierEmbeddedImages.portable('','picture.jxl');
  const root=document.createElement('div'), image=document.createElement('img');image.setAttribute('data-rapier-image-url','picture.jxl');root.append(image);await RapierEmbeddedImages.materialize(root,'');
  return {direct:direct.url===original,relative:relative.url===original,materialized:image.src===original,kept:shown.signature==='picture.jxl'};
 });
 assert.deepEqual(jpeg,{direct:true,relative:true,materialized:true,kept:true});facts.push('direct and relative reversible JPEG: original bytes win portable export');
 await page.reload();await page.waitForFunction(()=>globalThis.RapierEmbeddedImages);await context.setOffline(true);
 const retained=await page.evaluate(async()=>({row:await RapierEmbeddedImages.present('',fixture.picture),calls:testCalls}));
 assert.equal(retained.row.undisplayable,false);assert.equal(retained.calls.fetch,0);facts.push('retained complete part: fresh decoder starts with network cut');
 await context.setOffline(false);await page.evaluate(()=>localStorage.clear());await page.reload();await page.waitForFunction(()=>globalThis.RapierEmbeddedImages);await context.setOffline(true);
 const absent=await page.evaluate(async()=>({row:await RapierEmbeddedImages.present('',fixture.picture),calls:testCalls}));
 assert.equal(absent.row.undisplayable,true);assert.equal(absent.row.damaged,false);assert.equal(absent.row.signature,picture);facts.push('never fetched offline: unavailable notice, unchanged original, no false damage');
 await page.evaluate(()=>{
  const host=document.getElementById('editor-blocks');host.removeAttribute('data-rapier-early-source');
  const cut=RapierImageAssets.decodeDataImage(fixture.picture).slice(0,-1);
  for(const [id,picture] of [['mounted-retry',fixture.picture],['mounted-damaged','data:image/jxl;base64,'+RapierBundleIO.toBase64(cut)]]){
   const image=document.createElement('img');image.id=id;image.setAttribute('data-rapier-image-url','data:image/svg+xml;base64,'+btoa('<svg xmlns="http://www.w3.org/2000/svg" width="17" height="9" data-test="'+id+'"><image width="17" height="9" href="'+picture+'"/></svg>'));host.append(image);
  }
  RapierEmbeddedImages.schedule();
 });
 await page.waitForFunction(()=>['mounted-retry','mounted-damaged'].every(id=>document.getElementById(id)?.getAttribute('aria-description')));
 assert.match(await page.locator('#mounted-retry').getAttribute('aria-description'),/cannot be shown/i);
 assert.match(await page.locator('#mounted-damaged').getAttribute('aria-description'),/damaged/i);
 await context.setOffline(false);
 const retried=await page.evaluate(async()=>{await RapierParts.need('jxlcomplete');return RapierEmbeddedImages.present('',fixture.picture);});
 assert.equal(retried.undisplayable,false,'installing the missing part retires the unavailable presentation');facts.push('missing fallback then installed: same document retries display');
 await page.waitForFunction(()=>{const picture=document.getElementById('mounted-retry');return picture?.dataset.rapierAssetState==='ready'&&!picture.hasAttribute('aria-description');},{},{timeout:2000});
 assert.match(await page.locator('#mounted-damaged').getAttribute('aria-description'),/damaged/i);
 facts.push('mounted nested SVG retries after install; damaged nested paint stays refused');
 await page.evaluate(()=>localStorage.clear());await page.reload();await page.waitForFunction(()=>globalThis.RapierEmbeddedImages);
 const damaged=await page.evaluate(async()=>{testDamage=true;return {row:await RapierEmbeddedImages.present('',fixture.picture),calls:testCalls};});
 assert.equal(damaged.row.damaged,true);assert.equal(damaged.calls.fetch,0);facts.push('known damaged input: no fallback fetch');
 await page.reload();await page.waitForFunction(()=>globalThis.RapierEmbeddedImages);
 const canceled=await page.evaluate(async()=>{
  const original=RapierBundleIO.fetchBytes;let release;RapierBundleIO.fetchBytes=async url=>{await new Promise(resolve=>{release=resolve;});return original(url);};
  const controller=new AbortController(), reason=new Error('canceled fixture'), bytes=RapierImageAssets.decodeDataImage(fixture.picture);
  const job=RapierEmbeddedImages.codec('decode',bytes,{}, {signal:controller.signal}).then(()=>false,error=>error===reason);
  while(!release)await new Promise(resolve=>setTimeout(resolve,0));controller.abort(reason);release();
  const rejected=await job;RapierBundleIO.fetchBytes=original;
  const next=await RapierEmbeddedImages.codec('decode',bytes,{format:'uint8',colorSpace:'srgb'});
  return {rejected,next:next.data.every((value,i)=>value===fixture.samples[i])};
 });
 assert.deepEqual(canceled,{rejected:true,next:true});facts.push('abort while obtaining complete part: original reason, next decode succeeds');
 await context.close();
 console.log(JSON.stringify({source:process.argv[2]||'images/browser.js',facts,decoder:pin.files['decode.mjs'].sha256},null,2));
} finally {await browser.close();await withoutNative.close();await new Promise(resolve=>server.close(resolve));await rm(scratch,{recursive:true,force:true});}
