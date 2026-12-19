// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, cpSync, readFileSync, readdirSync, writeFileSync, existsSync, statSync, symlinkSync} from 'node:fs';
import {dirname, join, resolve, relative} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {stageOpenAiPackage, OPENAI_PACKAGE_ENDPOINT, STARTERS} from './stage-openai-package.mjs';
import {checkInstalledPlugin, SKILLS, carriedHelperRewrites} from './plugin-package.mjs';
import {mcpDescriptors, publishedSchema, UI_RESOURCE} from '../agent/catalog.mjs';
import {stripperFor} from './strip-comments.mjs';
const root=mkdtempSync(join(tmpdir(),'rapier-openai-package-test-'));
const json=file=>JSON.parse(readFileSync(file,'utf8'));
const put=(file,value)=>writeFileSync(file,JSON.stringify(value,null,2)+'\n');
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const walk=dir=>readdirSync(dir,{withFileTypes:true}).flatMap(e=>e.isDirectory()?walk(join(dir,e.name)):[join(dir,e.name)]).sort();
const hashes=dir=>walk(dir).map(p=>[relative(dir,p),statSync(p).mode&0o777,sha(readFileSync(p))]);
const canonical=mcpDescriptors({uiResource:UI_RESOURCE});
const repoRoot=resolve(dirname(fileURLToPath(import.meta.url)),'..');
function defaultPackageInputs(){
  const base=mkdtempSync(join(tmpdir(),'rapier-openai-package-inputs-'));
  const stagedSource=join(base,'source'),stagedApproved=join(base,'approved');
  execFileSync(process.execPath,[join(repoRoot,'tools/stage-plugin.mjs'),stagedSource,'--openai'],{stdio:'pipe'});
  cpSync(stagedSource,stagedApproved,{recursive:true});
  put(join(stagedSource,'mcp_config.json'),{mcpServers:{rapier:{serverUrl:OPENAI_PACKAGE_ENDPOINT}}});
  const approvedPlugin=json(join(stagedApproved,'plugin.json'));
  approvedPlugin.version=approvedPlugin.version==='1.2.5'?'1.2.4':'1.2.5';
  approvedPlugin.extensions['com.openai'].publication={countries:['US'],release_notes:'Rapier '+approvedPlugin.version};
  approvedPlugin.extensions['com.openai'].review={notes:'Approved baseline'};
  put(join(stagedApproved,'plugin.json'),approvedPlugin);
  const runtimeContract={endpoint:OPENAI_PACKAGE_ENDPOINT,sourceCommit:'371cbfc8f8270000000000000000000000000000',tools:canonical.map(tool=>({...tool,inputSchema:publishedSchema(tool.inputSchema)}))};
  return {stagedSource,stagedApproved,runtimeContract};
}
const defaults=(!process.env.RAPIER_PACKAGE_SOURCE||!process.env.RAPIER_APPROVED_PACKAGE||!process.env.RAPIER_RUNTIME_CONTRACT)?defaultPackageInputs():null;
const source=process.env.RAPIER_PACKAGE_SOURCE?resolve(process.env.RAPIER_PACKAGE_SOURCE):defaults.stagedSource;
const approved=process.env.RAPIER_APPROVED_PACKAGE?resolve(process.env.RAPIER_APPROVED_PACKAGE):defaults.stagedApproved;
process.env.RAPIER_SKILL_SOURCE||=source;await import('./test-skill-entry-routes.mjs');
const beforeSource=hashes(source),beforeApproved=hashes(approved);
const contract=process.env.RAPIER_RUNTIME_CONTRACT?json(resolve(process.env.RAPIER_RUNTIME_CONTRACT)):defaults.runtimeContract;
const sourceIdentity=json(join(source,'SKILLS.json')),VERSION=sourceIdentity.packageVersion||sourceIdentity.release;
const NEXT=VERSION.replace(/\d+$/,patch=>String(Number(patch)+1));

function sealFixture(path,version=VERSION){
  const identity=json(join(path,'SKILLS.json'));
  identity.endpoint=OPENAI_PACKAGE_ENDPOINT;identity.packageVersion=version;
  identity.skills=SKILLS.map(name=>({path:'skills/'+name+'/SKILL.md',sha256:sha(readFileSync(join(path,'skills',name,'SKILL.md')))}));
  identity.skillsSha256=sha(JSON.stringify(identity.skills));
  identity.snapshotId=version+'+skills.'+sha(JSON.stringify({skillsSha256:identity.skillsSha256,endpoint:identity.endpoint}));
  for(const row of identity.skills)put(join(path,row.path.replace('SKILL.md','SNAPSHOT.json')),{release:identity.release,snapshotId:identity.snapshotId,skillsSha256:identity.skillsSha256,skillSha256:row.sha256});
  identity.files=walk(join(path,'skills')).map(file=>({path:relative(path,file),sha256:sha(readFileSync(file))})).sort((a,b)=>a.path.localeCompare(b.path));
  identity.filesSha256=sha(JSON.stringify(identity.files));put(join(path,'SKILLS.json'),identity);
  const manifest=json(join(path,'plugin.json'));manifest.version=version;put(join(path,'plugin.json'),manifest);
  put(join(path,'mcp.json'),{$schema:'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json',mcpServers:{rapier:{type:'streamable-http',url:identity.endpoint}}});
  put(join(path,'mcp_config.json'),{mcpServers:{rapier:{serverUrl:identity.endpoint}}});
}
const reviewCases={
  positive:['open, read','read, edit, undo, show','read, edit','read, edit, show','export'].map((tools_triggered,i)=>({
    description:'SYNTHETIC package case '+(i+1),prompt:i===3?'SYNTHETIC live painting metadata fixture':'SYNTHETIC task '+(i+1),
    tools_triggered,expected_behavior:'Package schema fixture only. No task execution or host result is claimed.'})),
  negative:['device access','email','purchase'].map(name=>({description:'SYNTHETIC unsupported '+name,prompt:'SYNTHETIC '+name})),
};
const options=out=>({source,approved,out,version:VERSION,endpoint:OPENAI_PACKAGE_ENDPOINT,contract,reviewCases});
const a=join(root,'a'),b=join(root,'b'),result=stageOpenAiPackage(options(a));
const old=json(join(approved,'plugin.json')),manifest=json(join(a,'plugin.json'));

test('package stages deterministically and preserves every input',()=>{
  stageOpenAiPackage(options(b));assert.deepEqual(hashes(a),hashes(b));
  assert.deepEqual(hashes(source),beforeSource);assert.deepEqual(hashes(approved),beforeApproved);
  assert.deepEqual(checkInstalledPlugin(a,'openai').problems,[]);
  assert.equal(result.version,VERSION);assert.equal(result.tools,contract.tools.length);assert.equal(result.submissionReady,false);
  assert.equal(result.contractSourceCommit,contract.sourceCommit);
  assert.equal(result.toolsSha256,sha(JSON.stringify(contract.tools)));
  assert.equal(result.reviewCasesSha256,sha(JSON.stringify(reviewCases)));
  assert.equal(json(join(a,'mcp.json')).mcpServers.rapier.url,OPENAI_PACKAGE_ENDPOINT);
});
test('publisher, legal links, icons and existing demo survive explicit review input',()=>{
  for(const key of ['name','author','homepage','license'])assert.deepEqual(manifest[key],old[key]);
  const left=manifest.extensions['com.openai'],right=old.extensions['com.openai'];
  assert.equal(left.interface.displayName,'Rapier - Markdown Editor & Art');
  assert.match(left.interface.longDescription,/Paint in realistic watercolor/);
  assert.doesNotMatch(left.interface.longDescription+left.publication.release_notes,/Safari|Firefox|desktop/i);
  assert.ok(left.interface.longDescription.endsWith('\n\nOpen source. Works offline with no install. No account, no tracking, no ads.'));
  const priced=/\b(free|price|pricing|priced|subscriptions?|subscribe|trial|discounts?|promotions?|promo|upgrade|premium|paid)\b/i;
  for(const text of [manifest.description,left.interface.shortDescription,left.interface.longDescription,left.publication.release_notes,...left.interface.defaultPrompt])
    assert.doesNotMatch(text,priced);
  assert.doesNotMatch(left.interface.longDescription,/No account needed|buy anything|Node and npm|open editor|expires/);
  assert.doesNotMatch(left.interface.longDescription,/AI assistant|real watercolor|like real paint/);
  assert.equal(left.interface.defaultPrompt.length,3);
  assert.deepEqual(left.interface.defaultPrompt,[...STARTERS]);
  for(const prompt of STARTERS){assert.match(prompt,/ in Rapier\b/);assert.ok(prompt.length<=128);assert.doesNotMatch(prompt,/\b(my|this|our) (draft|document|file|photo|report|notes)\b/i);}
  assert.ok(left.publication.release_notes.startsWith('Rapier '+manifest.version+': '));
  assert.doesNotMatch(left.publication.release_notes,/please email|hello@rapier\.website/i);
  assert.ok(left.interface.defaultPrompt.every(prompt=>prompt.length<=128));
  for(const key of ['developerName','supportURL','websiteURL','privacyPolicyURL','termsOfServiceURL','composerIcon','logo'])assert.deepEqual(left.interface[key],right.interface[key]);
  assert.deepEqual(left.publication.countries,right.publication.countries);
  assert.deepEqual(left.review,{...right.review,test_cases:reviewCases});
  for(const key of ['composerIcon','logo'])assert.equal(sha(readFileSync(join(a,left.interface[key]))),sha(readFileSync(join(approved,right.interface[key]))));
  for(const file of ['LICENSE','PRIVACY.md'])assert.equal(sha(readFileSync(join(a,file))),sha(readFileSync(join(source,file))));
  const extra=json(join(a,'UPDATE-REVIEW.json'));
  assert.deepEqual(extra.test_cases,reviewCases);assert.equal(extra.status,'NOT RUN');assert.equal(extra.host_acceptance.status,'NOT RUN');
  assert.deepEqual(extra.host_acceptance.cases.map(row=>[row.id,row.status]),['inline-first-editor','repeated-open','bounded-scroll','fullscreen-return'].map(id=>[id,'NOT RUN']));
  assert.ok(extra.host_acceptance.cases.every(row=>row.description&&row.expected_behavior));
});
test('all shared skill bytes, frontmatter, helpers, dependencies and snapshot identities are copied verbatim',()=>{
  assert.deepEqual(hashes(join(a,'skills')),hashes(join(source,'skills')));
  assert.equal(sha(readFileSync(join(a,'SKILLS.json'))),sha(readFileSync(join(source,'SKILLS.json'))));
  const rewrites=carriedHelperRewrites();
  for(const name of SKILLS){
    let expected=readFileSync(new URL('../skills/'+name+'/SKILL.md',import.meta.url),'utf8');
    for(const [from,to] of rewrites[name+'/SKILL.md']||[])expected=expected.replace(from,()=>to);
    const strip=stripperFor(name+'/SKILL.md');if(strip)expected=strip(expected);
    assert.equal(readFileSync(join(a,'skills',name,'SKILL.md'),'utf8'),expected);
  }
  for(const helper of ['rapier-html/cli.mjs','rapier-html/page.mjs','rapier-html/wrap.mjs','rapier-html/ledger/LICENSE','embed-rapier/cli.mjs','embed-rapier/embed.mjs','embed-rapier/contract.mjs','rapier-markdown/references/repo/spec/md-source.mjs'])
    assert.ok(existsSync(join(a,'skills',helper)),helper);
  for(const name of SKILLS)for(const line of readFileSync(join(a,'skills',name,'SKILL.md'),'utf8').split('\n').filter(line=>/\bnpx\b/.test(line)))
    assert.match(line,/the person's own command `npx rapier-html@|published package: `npx -- rapier-html@/);
  assert.equal(existsSync(join(a,'skills/embed-rapier/agents/openai.yaml')),false);
  assert.deepEqual(json(join(a,'SKILLS.json')).packages,json(join(source,'SKILLS.json')).packages);
});
test('the exact tool input agrees with the canonical public schema generator',()=>{
  assert.deepEqual(contract.tools.map(tool=>tool.name),['open','read','edit','undo','show','export','convert','feedback']);
  assert.deepEqual(contract.tools,canonical.map(tool=>({...tool,inputSchema:publishedSchema(tool.inputSchema)})));
  assert.deepEqual(json(join(a,'skills/rapier-agent-door/references/AGENT-TOOLS.json')).mcp,contract.tools);
  assert.ok(canonical.some(tool=>tool.inputSchema.allOf));
  assert.ok(contract.tools.every(tool=>!Object.hasOwn(tool.inputSchema,'allOf')));
  assert.deepEqual(contract.tools.find(tool=>tool.name==='read').inputSchema.required,[]);
  assert.equal(contract.tools.find(tool=>tool.name==='edit').inputSchema.required.includes('document'),true);
});
test('plugin version is explicit and independent of helper release pins',()=>{
  const next=join(root,'next');cpSync(source,next,{recursive:true});sealFixture(next,NEXT);
  const out=join(root,'next-out'),receipt=stageOpenAiPackage({...options(out),source:next,version:NEXT});
  assert.equal(receipt.version,NEXT);assert.deepEqual(receipt.offlinePackages,json(join(source,'SKILLS.json')).packages);
  assert.deepEqual(hashes(join(next,'skills')),hashes(join(out,'skills')));
});
test('invalid endpoints, runtime contracts and review inputs refuse before writing',()=>{
  const failures=[];
  for(const endpoint of [OPENAI_PACKAGE_ENDPOINT+'/',OPENAI_PACKAGE_ENDPOINT+'?','https://example.test/mcp','https://mcp.rapier.website/door/mcp'])failures.push({endpoint});
  for(const version of [old.version,[VERSION],undefined,'1.2.4',NEXT])failures.push({version});
  for(const value of [undefined,{...contract,sourceCommit:'main'},{...contract,sourceCommit:['a'.repeat(40)]},{...contract,endpoint:'https://example.test/mcp'},
    {...contract,tools:contract.tools.slice(1)},{...contract,tools:[...contract.tools,contract.tools[0]]},
    {...contract,tools:[...contract.tools,{name:'unexpected'}]}])failures.push({contract:value});
  for(const field of ['inputSchema','description','annotations','securitySchemes','_meta']){
    const value=structuredClone(contract);value.tools[0][field]={changed:true};failures.push({contract:value});
  }
  for(const value of [undefined,{}, {...reviewCases,positive:reviewCases.positive.slice(1)}, {...reviewCases,negative:reviewCases.negative.slice(1)}])failures.push({reviewCases:value});
  for(const [key,value]of [['tools_triggered','unexpected'],['prompt',''],['expected_behavior',{}]]){
    const cases=structuredClone(reviewCases);cases.positive[0][key]=value;failures.push({reviewCases:cases});
  }
  for(const [index,override]of failures.entries()){
    const out=join(root,'refused-'+index);assert.throws(()=>stageOpenAiPackage({...options(out),...override}));assert.equal(existsSync(out),false);
  }
  assert.equal(failures.length,28);
  assert.throws(()=>stageOpenAiPackage(options(join(source,'unsafe'))));assert.equal(existsSync(join(source,'unsafe')),false);
});
test('a corrupt shared snapshot refuses before writing',()=>{
  const bad=join(root,'bad');cpSync(source,bad,{recursive:true});writeFileSync(join(bad,'skills/rapier-agent-door/SKILL.md'),'changed\n');
  const out=join(root,'bad-out');assert.throws(()=>stageOpenAiPackage({...options(out),source:bad}),/Invalid source snapshot/);assert.equal(existsSync(out),false);
});
test('drifted or internal-schema catalogues refuse before writing even with valid snapshot hashes',()=>{
  for(const kind of ['description','internal-schema']){
    const bad=join(root,'drifted-'+kind);cpSync(source,bad,{recursive:true});
    const path=join(bad,'skills/rapier-agent-door/references/AGENT-TOOLS.json'),catalogue=json(path);
    if(kind==='description')catalogue.mcp[0].description+=' changed';else catalogue.mcp=canonical;
    put(path,catalogue);sealFixture(bad);
    const before=hashes(bad),out=join(root,'drifted-out-'+kind);
    assert.throws(()=>stageOpenAiPackage({...options(out),source:bad}),/differs from the canonical generator/);
    assert.equal(existsSync(out),false);assert.deepEqual(hashes(bad),before);
  }
});

test('malformed approved assets and legal URLs leave no partial output or changed input',()=>{
  const outcomes=[];
  for(const [index,field,value] of [[0,'logo','./assets/missing.png'],[1,'logo','./../outside.png'],[2,'privacyPolicyURL','http://example.test/privacy'],[3,'developerName',42]]){
    const bad=join(root,'metadata-'+index);cpSync(approved,bad,{recursive:true});
    const path=join(bad,'plugin.json'),manifest=json(path);manifest.extensions['com.openai'].interface[field]=value;put(path,manifest);
    const before=hashes(bad),out=join(root,'metadata-out-'+index);let refused=false;
    try{stageOpenAiPackage({...options(out),approved:bad});}catch{refused=true;}
    outcomes.push({refused,outExists:existsSync(out),inputUnchanged:JSON.stringify(hashes(bad))===JSON.stringify(before)});
  }
  assert.deepEqual(outcomes,Array.from({length:4},()=>({refused:true,outExists:false,inputUnchanged:true})));
  assert.deepEqual(hashes(source),beforeSource);
  assert.equal(readdirSync(root).some(name=>name.startsWith('.rapier-package-')),false);
});
test('output aliases cannot write into either input or through a dangling symlink',()=>{
  const outcomes=[];
  for(const kind of ['source','approved']){
    const input=join(root,'alias-'+kind+'-input');cpSync(kind==='source'?source:approved,input,{recursive:true});
    const alias=join(root,'alias-'+kind);symlinkSync(input,alias,'dir');
    const before=hashes(input),out=join(alias,'new','nested-output');let refused=false;
    try{stageOpenAiPackage({...options(out),[kind]:input});}catch{refused=true;}
    outcomes.push({refused,outExists:existsSync(out),inputUnchanged:JSON.stringify(hashes(input))===JSON.stringify(before)});
  }
  const dangling=join(root,'dangling');symlinkSync(join(root,'not-created'),dangling,'dir');
  assert.throws(()=>stageOpenAiPackage(options(join(dangling,'out'))));
  assert.equal(existsSync(join(root,'not-created')),false);
  assert.deepEqual(outcomes,[{refused:true,outExists:false,inputUnchanged:true},{refused:true,outExists:false,inputUnchanged:true}]);
});
