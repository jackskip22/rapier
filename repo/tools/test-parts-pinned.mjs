import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';

const source = await readFile(process.argv[2] || new URL('../shell/parts.js', import.meta.url), 'utf8');
const bytes = text => new TextEncoder().encode(text);
const digest = value => createHash('sha384').update(value).digest('base64');
const current = bytes('current compiled Notes'), prior = bytes('other compiled Notes');
const pin = {id:'notes', label:'Notes', file:'rapier-notes-current.txt', bytes:current.length, sri:digest(current), release:'1.2.41'};
const previous = {bytes:prior, size:prior.length, sri:digest(prior), format:1, savedAt:1, release:'1.2.40'};
for (const mode of ['older-online', 'older-offline', 'current-offline', 'corrupt-online', 'quota', 'corrupt-download', 'android', 'native', 'linux', 'newer-stored']) {
 const records = new Map([['rapier-notes-prior.txt', previous],['rapier-notes-ancient.txt',{...previous,savedAt:0,release:'1.2.9'}]]), inflated = [], fetched = [], order = [];
 const future = bytes('next release compiled Notes');
 const nextPin = {...pin,release:'1.2.42',file:'rapier-notes-next.txt',sri:digest(future),bytes:future.length};
 if(mode==='newer-stored')records.set(nextPin.file,{bytes:future,size:future.length,sri:nextPin.sri,format:1,savedAt:0,release:'1.2.42'});
 let offline = mode.endsWith('offline'), corrupt = mode === 'corrupt-download';
 if (mode === 'current-offline') records.set(pin.file, {bytes:current});
 if (mode === 'corrupt-online') records.set(pin.file, {bytes:prior});
 const document = {readyState:'complete', getElementById:()=>null, querySelector:()=>null, querySelectorAll:()=>[]};
 const window = {RapierPlatform:{environment:{id:['android','native','linux'].includes(mode) ? mode : 'web'}}, dispatchEvent() {}};
 const store = {get:async key=>records.get(key), has:async key=>records.has(key), keys:async()=>[...records.keys()],
  put:async(key,value)=>{order.push('put');if(mode === 'quota')throw new DOMException('full','QuotaExceededError');records.set(key,value);return true;}, remove:async key=>{order.push('remove:'+key);return records.delete(key);}};
 const context = vm.createContext({window, document, TextDecoder, CustomEvent:class {}, dispatchEvent() {},
  console:{error() {}}, DOMException, RapierBundleIO:{store:()=>{assert(!['android','native','linux'].includes(mode),'native app never reads the web cache');return store;}, hostedUrl:()=>null, pluginUrl:()=>null,
   sameOriginUrl:path=>'https://fixture.invalid/'+path, shortUrl:url=>url,
   verifySha384:async(value,expected,options)=>{
    assert.equal(value.byteLength,options.byteLength,'exact pinned length');
    assert.equal(digest(value),expected,'exact pinned hash');order.push('verified');return value;
   },
   fetchBytes:async url=>{fetched.push(url);if(offline)throw new Error('offline');return corrupt ? prior : current;}
  },
  _rapierInflateVendor:async(_id,text)=>{
   inflated.push(text);return ['-shared.js','-styles.json','.js'].map(end=>({name:'rapier-part-notes'+end,source:''}));
  }, _rapierExecuteBootSource:async()=>{}, _rapierStyleElements:()=>[]});
 const parts = vm.runInContext(source.replace('/* RAPIER_PARTS */ null',JSON.stringify([pin]))+'\nRapierParts;',context);
 if (mode === 'android' || mode === 'native') {
   let play = 0;
   window.RapierPlatform.resources = {part: () => { play++; return Promise.resolve(); }};
   offline = true;
   await assert.rejects(parts.needInstalled('notes'), /offline/);
   assert.deepEqual(fetched, ['https://fixture.invalid/parts/' + pin.file], 'passive inspection reads only the adjacent file');
   assert.equal(play, 0, 'a missing previously installed part cannot trigger a Play download');
   assert.deepEqual(inflated, []);
   offline = false;
   fetched.length = 0;
   const present = vm.runInNewContext(source.replace('/* RAPIER_PARTS */ null', JSON.stringify([pin])) + '\nRapierParts;', {...context});
   await present.needInstalled('notes');
   assert.equal(play, 0, 'passive inspection can use an installed part without a Play request');
   assert.deepEqual(inflated, [new TextDecoder().decode(current)]);
   inflated.length = 0; fetched.length = 0;
 }
 const status = await parts.check('notes');
 if (!['android','native','linux','current-offline','corrupt-online'].includes(mode)) {
  assert.equal(status.status,'absent');
  assert.equal(parts.deletable('notes'),false,'another release is not installed for this core');
 }
 if (mode === 'older-offline' || mode === 'corrupt-download') {
  await assert.rejects(parts.need('notes'),error=>error.code==='part_unavailable');
  assert.deepEqual(inflated,[],'a valid old part is never executed after the current fetch fails');
  assert(records.has('rapier-notes-prior.txt'),'failure does not delete another page\'s cached part');
  offline = false;corrupt = false;fetched.length = 0;
 }
 {
  await parts.need('notes');
  assert.deepEqual(inflated,[new TextDecoder().decode(current)],mode+': only the current pin runs');
  assert.equal(parts.ready('notes'),true);
  assert.equal(await parts.element('notes'),'<script type="application/rapier-runtime" id="rapier-part-notes">'+new TextDecoder().decode(current)+'</script>\n');
  assert.equal(fetched.length,mode==='current-offline'?0:1);
  if (['quota','android','native','linux'].includes(mode)) {
   assert(records.has('rapier-notes-prior.txt'));assert(records.has('rapier-notes-ancient.txt'));assert(!records.has(pin.file));
  } else {
   assert(!records.has('rapier-notes-prior.txt'),'a copy from an older release goes');
   assert(!records.has('rapier-notes-ancient.txt'));
   assert(order.indexOf('verified') < order.indexOf('remove:rapier-notes-ancient.txt'));
   if(mode !== 'current-offline')assert(order.indexOf('put') < order.indexOf('remove:rapier-notes-ancient.txt'));
  }
  if(mode==='newer-stored') {
   assert(records.has(nextPin.file),'a page on an older release keeps the next copy stored (its savedAt is older than ours)');
   offline=true;const count=fetched.length;
   const next=vm.runInNewContext(source.replace('/* RAPIER_PARTS */ null',JSON.stringify([nextPin]))+'\nRapierParts;',{...context});
   await next.need('notes');assert.equal(inflated.at(-1),new TextDecoder().decode(future));assert.equal(fetched.length,count);
  }
 }
 console.log('PASS pinned part '+mode);
}
