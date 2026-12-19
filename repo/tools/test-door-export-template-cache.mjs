// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {stubRuntime, call} from './witnesses/_hosted-lib.mjs';
import {handleMcp} from '../mcp/worker.mjs';
import {unwrap, wrap, carry, portableNeeds, CHOICES} from '../skills/rapier-html/wrap.mjs';
import {exportTemplate} from '../mcp/export-template.mjs';

const page=mark=>'<!DOCTYPE html><html><head><title>Rapier</title></head><body><p>'+mark+'</p></body></html>';
function assets(template) {const value={template,reads:0,requests:0,async fetch(request){value.requests++;
  const etag='"'+createHash('sha256').update(value.template).digest('hex')+'"',headers={'Content-Type':'text/html',ETag:etag};
  if(request.headers.get('If-None-Match')===etag)return new Response(null,{status:304,headers});
  value.reads++;return new Response(value.template,{headers})}};return value;}
async function exported(env,text,name='draft.md') {
  const opened=await call(env,'open',{text,filename:name});
  const result=await call(env,'export',{document:opened.document,format:'html'});
  assert.equal(result.outcome,'ok',JSON.stringify(result));
  const response=await handleMcp(new Request(result.downloadUrl),env);
  assert.equal(response.status,200);assert.match(response.headers.get('Content-Type'),/^text\/html\b/);
  const html=await response.text();assert.equal(unwrap(html).text,text);
  return html;
}
test('two workspaces reuse only the static template and retain their exact separate bytes',async()=>{
  const template=page('static 😀 β'),binding=assets(template),env=stubRuntime({ASSETS:binding});
  for(const [text,name]of [['# First\r\n\r\nA 😀\r\n','one.md'],['# Second\n\nB β\n','two.md']]){
    const html=await exported(env,text,name);
    assert.equal(html,wrap(carry(template,portableNeeds(text)),text,name,{kind:'markdown'}));
  }
  assert.equal(binding.reads,1,'the deployment template body is read once for repeated same-feature exports');
  assert.equal(binding.requests,2,'every reuse revalidates the exact public template');
});
test('different asset binding and feature selection cannot reuse an unrelated template',async()=>{
  const grouped=page('A').replace('</body>','<script type="application/json" id="rapier-builtin-plugins">[{"id":"math","element":"math-runtime"}]</script>\n<script type="application/rapier-runtime" id="math-runtime">ONLY-MATH-RUNTIME</script>\n</body>');
  const a=assets(grouped),b=assets(page('B')),env=stubRuntime({ASSETS:a});
  const plain=await exported(env,'plain A');assert.match(plain,/<p>A<\/p>/);assert.ok(!plain.includes('ONLY-MATH-RUNTIME'));
  env.ASSETS=b;assert.match(await exported(env,'plain B'),/<p>B<\/p>/);
  env.ASSETS=a;assert.match(await exported(env,'plain A again'),/<p>A<\/p>/);
  assert.equal(a.reads,2,'only one completed template is retained across bindings');
  assert.ok((await exported(env,'$x$')).includes('ONLY-MATH-RUNTIME'));
  assert.ok(!(await exported(env,'plain once more')).includes('ONLY-MATH-RUNTIME'));
  assert.equal(a.reads,4,'feature changes replace the single bounded entry');
});
test('cold callers own separate I/O and an aborted caller cannot poison a completed template',async()=>{
  const binding={},controller=new AbortController();let release,loads=0;
  const held=new Promise(ok=>{release=ok});
  const content={page:page('static'),etag:'"static-v1"'};
  const first=exportTemplate(binding,[],async()=>{loads++;await held;return content},controller.signal);
  const second=await exportTemplate(binding,[],async()=>{loads++;return content});
  controller.abort();release();await assert.rejects(first,{name:'AbortError'});
  const revalidate=async etag=>{assert.equal(etag,content.etag);return {unchanged:true,etag}};
  assert.equal(await exportTemplate(binding,[],revalidate),second);
  await assert.rejects(exportTemplate(binding,[],async()=>{throw new Error('must not load')},controller.signal),{name:'AbortError'});
  const warmAbort=new AbortController();
  const warm=exportTemplate(binding,[],revalidate,warmAbort.signal);
  warmAbort.abort();await assert.rejects(warm,{name:'AbortError'});
  assert.equal(loads,2);
});
test('a version change within one binding replaces the validated template',async()=>{
  const binding=assets(page('version one')),env=stubRuntime({ASSETS:binding});
  assert.match(await exported(env,'before'),/<p>version one<\/p>/);
  binding.template=page('version two');
  assert.match(await exported(env,'after'),/<p>version two<\/p>/);
  assert.match(await exported(env,'again'),/<p>version two<\/p>/);
  assert.equal(binding.reads,2);assert.equal(binding.requests,3);
});
test('unversioned templates are not reused and invalid revalidation cannot publish stale bytes',async()=>{
  const binding={},load=async()=>({page:page('unversioned')});
  await exportTemplate(binding,[],load);
  const second=await exportTemplate(binding,[],async tag=>{assert.equal(tag,undefined);return {page:page('changed')}});
  assert.match(second,/<p>changed<\/p>/);
  await exportTemplate(binding,[],async()=>({page:page('strong'),etag:'"one"'}));
  await assert.rejects(exportTemplate(binding,[],async()=>({unchanged:true,etag:'"two"'})),/validator mismatch/);
});
test('a legal template above the cache bound still exports and is not retained',async()=>{
  for(const text of ['x'.repeat(4*1024*1024),'β'.repeat(2*1024*1024)]) {
    const binding=assets(page(text)),env=stubRuntime({ASSETS:binding});
    await exported(env,'first');await exported(env,'second');
    assert.equal(binding.reads,2,'large UTF-8 templates remain valid without an unbounded cache entry');
  }
});
test('failed static asset fetch is retryable and does not seed the cache',async()=>{
  let reads=0;
  const binding={async fetch(){reads++;return reads===1?new Response(null,{status:503}):new Response(page('recovered'),{headers:{'Content-Type':'text/html'}})}};
  const env=stubRuntime({ASSETS:binding}),opened=await call(env,'open',{text:'kept'});
  const refused=await call(env,'export',{document:opened.document,format:'html'});
  assert.notEqual(refused.outcome,'ok');
  assert.match(await exported(env,'recovered source'),/<p>recovered<\/p>/);
  assert.equal(reads,2);
});
test('all sixteen carry selections preserve full wrapped bytes across kinds and comparison bases',async()=>{
  const groups=['math','mermaid','mermaid-zenuml','letters','font-subset'].map(id=>({id,element:id+'-runtime'}));
  const template=page('public only').replace('</body>',
    '<script type="application/json" id="rapier-builtin-plugins">'+JSON.stringify(groups)+'</script>\n'+
    [...groups.map(row=>row.element),'rapier-part-drawing','rapier-part-document','rapier-part-diagramtheme','rapier-part-notes'].map(id=>
      '<script type="application/rapier-runtime" id="'+id+'">'+id+'</script>\n').join('')+'</body>');
  const binding={},text='\ufeff# Private source 😀\r\n\r\n$x$\r\n';
  for(let mask=0;mask<16;mask++){
    const include=CHOICES.filter((_,index)=>mask&(1<<index));
    const load=async etag=>etag?{unchanged:true,etag}:{page:template,etag:'"all-parts-v1"'};
    for(const temperature of ['cold','warm']){
      const actual=await exportTemplate(binding,include,load),expected=carry(template,include);
      assert.equal(actual,expected,temperature+' selection '+mask);
      for(const kind of ['markdown','text','code'])for(const base of [null,'# Original β\r\n\r\n$$y$$']){
        const options={kind,...(base?{base,at:'2026-10-31T00:00:00.000Z'}:{})};
        assert.equal(wrap(actual,text,'private-'+kind+'.md',options),wrap(expected,text,'private-'+kind+'.md',options));
      }
    }
  }
});
test('wrong MIME during either a cold read or warm revalidation refuses rather than using retained bytes',async()=>{
  const binding=assets(page('static')),original=binding.fetch,env=stubRuntime({ASSETS:binding});
  for(const warm of [false,true]){
    if(warm)await exported(env,'seed warm entry');
    binding.fetch=async request=>new Response(request.headers.has('If-None-Match')?null:'not HTML',
      {status:request.headers.has('If-None-Match')?304:200,headers:{'Content-Type':'application/json'}});
    const opened=await call(env,'open',{text:'must remain here'});
    const refused=await call(env,'export',{document:opened.document,format:'html'});
    assert.notEqual(refused.outcome,'ok');
    binding.fetch=original;
  }
});
