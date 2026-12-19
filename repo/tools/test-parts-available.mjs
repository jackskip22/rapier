// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
const source = await readFile(process.argv[2] || new URL('../shell/parts.js', import.meta.url), 'utf8');
const current = new TextEncoder().encode('current complete body'), wrong = new TextEncoder().encode('another complete body');
const hash = bytes => createHash('sha384').update(bytes).digest('base64');
const pin = {id:'jxlcomplete',label:'JPEG XL complete',file:'rapier-jxlcomplete-current.txt',bytes:current.length,sri:hash(current),release:'1.2.53'};
const element = text => '<script type="application/rapier-runtime" id="rapier-part-jxlcomplete">'+text+'</script>\n';
const facts=[];
for (const mode of ['missing','stored','corrupt','deleted-after-check','sealed-stored','carried','ready','warmed','warmed-pending','native-adjacent','full-missing','pending']) {
 const records=new Map(), calls={fetch:0,verify:0,execute:0,get:0};
 let release;
 if (['stored','sealed-stored','deleted-after-check'].includes(mode)) records.set(pin.file,{bytes:current});
 if (mode==='corrupt') records.set(pin.file,{bytes:wrong});
 const inline=mode==='carried'?{tagName:'SCRIPT',type:'application/rapier-runtime',textContent:'own carried body'}:null;
 const document={readyState:'complete',getElementById:id=>id==='rapier-part-jxlcomplete'?inline:null,
  querySelector:()=>mode==='sealed-stored'?{content:"default-src 'none'; connect-src 'none'"}:null,querySelectorAll:()=>[]};
 const store={get:async key=>{calls.get++;return records.get(key);},has:async key=>records.has(key),keys:async()=>[...records.keys()],
  put:async(key,value)=>{records.set(key,value);return true;},remove:async key=>records.delete(key)};
 const context=vm.createContext({document,URL,TextDecoder,CustomEvent:class{},dispatchEvent(){},console:{error(){}},
  window:{RapierPlatform:{environment:{id:mode==='native-adjacent'?'android':'web'}},dispatchEvent(){}},
  RapierBundleIO:{store:()=>store,hostedUrl:()=>null,pluginUrl:()=>null,sameOriginUrl:path=>'https://fixture.invalid/'+path,shortUrl:x=>x,
   verifySha384:async(bytes,sri,{byteLength})=>{calls.verify++;if(bytes.length!==byteLength||hash(bytes)!==sri)throw new Error('SHA-384 mismatch');return bytes;},
   fetchBytes:async()=>{calls.fetch++;if(mode==='pending'||mode==='warmed-pending')await new Promise(resolve=>{release=resolve;});return current;}},
  _rapierInflateVendor:async()=>['-shared.js','-styles.json','.js'].map(end=>({name:'rapier-part-jxlcomplete'+end,source:''})),
  _rapierExecuteBootSource:async()=>{calls.execute++;},_rapierStyleElements:()=>[]});
 const parts=vm.runInContext(source.replace('/* RAPIER_PARTS */ null',JSON.stringify([pin]))+'\nRapierParts;',context);
 if(mode==='pending'){
  const loading=parts.need('jxlcomplete');while(!release)await Promise.resolve();
  let timer;const result=await Promise.race([parts.element('jxlcomplete',{availableOnly:true}),new Promise(resolve=>{timer=setTimeout(()=>resolve('waited for network'),100);})]);clearTimeout(timer);
  release();await loading;
  assert.equal(result,null,'an optional export does not await an unrelated pending acquisition');
  assert.equal(await parts.element('jxlcomplete',{availableOnly:true}),element(new TextDecoder().decode(current)),'a settled verified body is available');
  facts.push(mode);continue;
 }
 if(mode==='warmed-pending'){
  assert.equal(parts.warm('jxlcomplete'),true);while(!release)await Promise.resolve();
  let timer;const result=await Promise.race([parts.element('jxlcomplete',{availableOnly:true}),new Promise(resolve=>{timer=setTimeout(()=>resolve('waited for network'),100);})]);clearTimeout(timer);
  assert.equal(result,null,'an optional export does not await a pending warm fetch');
  release();await new Promise(resolve=>setTimeout(resolve,10));
  assert.equal(await parts.element('jxlcomplete',{availableOnly:true}),element(new TextDecoder().decode(current)),'a settled warmed body is reused without fetching');
  assert.equal(calls.fetch,1,'settled warm body causes no second fetch');
  assert.equal(calls.execute,0,'reusing warmed body never executes the part');
  facts.push(mode);continue;
 }
 if(mode==='warmed'){
  assert.equal(parts.warm('jxlcomplete'),true);await new Promise(resolve=>setTimeout(resolve,10));
  calls.fetch=0;calls.verify=0;calls.execute=0;calls.get=0;
 }
 if(mode==='deleted-after-check'){assert.equal((await parts.check('jxlcomplete')).status,'stored');records.delete(pin.file);}
 if(mode==='ready'){await parts.need('jxlcomplete');records.clear();calls.fetch=0;calls.verify=0;calls.execute=0;}
 const result=await parts.element('jxlcomplete',{availableOnly:mode!=='full-missing'});
 const expected=mode==='carried'?element('own carried body'):['stored','ready','warmed','full-missing'].includes(mode)?element(new TextDecoder().decode(current)):null;
 assert.equal(result,expected,mode+' carry result');
 assert.equal(calls.fetch,mode==='full-missing'?1:0,mode+' performs no optional acquisition');
 assert.equal(calls.execute,0,mode+' obtaining export bytes never executes the part');
 if(mode==='stored'||mode==='corrupt')assert.equal(calls.verify,1,mode+' uses the pinned verifier');
 if(mode==='carried'||mode==='sealed-stored'||mode==='native-adjacent'||mode==='warmed')assert.equal(calls.get,0,mode+' does not read unrelated web storage');
 if(mode==='corrupt')assert(!records.has(pin.file),'invalid current cache is discarded');
 facts.push(mode);
}
console.log(JSON.stringify({facts},null,2));
