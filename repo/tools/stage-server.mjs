#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
import {readFile,writeFile,mkdir,rm,lstat,rename} from 'node:fs/promises';
import {dirname,relative,resolve,join,sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash,randomBytes} from 'node:crypto';
import acorn from '../agent/vendor/acorn.mjs';
import {VERSION} from '../version.mjs';
import {publicBuildReceipt} from './public-build-receipt.mjs';
import {stageMcpSkills} from './plugin-package.mjs';
import {checkPublicTree} from './public-package-boundary.mjs';
import {stripperFor} from './strip-comments.mjs';
import {applyNativeOnly, NATIVE_ONLY_FILES} from './native-only.mjs';

const ROOT=fileURLToPath(new URL('../',import.meta.url));
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const entries=['server/cli.mjs','server/index.mjs','server/test/run.mjs','tools/read-shared-page.mjs','server/test/render-corpus.json'];
export async function serverSourceFiles(root=ROOT) {
  const files=new Map();
  async function visit(name) {
    const file=resolve(root,name),rel=relative(root,file).split(sep).join('/');
    if(rel.startsWith('../') || rel.startsWith('/') || !rel || rel.includes('/node_modules/'))throw new Error('Server import leaves its retained source set: '+name);
    if(files.has(rel))return;
    const info=await lstat(file);if(!info.isFile() || info.isSymbolicLink())throw new Error('Server sources must be ordinary files: '+rel);
    const bytes=await readFile(file);files.set(rel,bytes);
    if(!/\.m?js$/.test(rel))return;
    const imports=[];
    const walk=node=>{
      if(!node || typeof node!=='object')return;
      if(['ImportDeclaration','ExportNamedDeclaration','ExportAllDeclaration','ImportExpression'].includes(node.type) && node.source) {
        if(node.source.type!=='Literal' || typeof node.source.value!=='string')throw new Error('Computed server import in '+rel);
        imports.push(node.source.value);
      }
      if(node.type==='CallExpression' && node.callee?.name==='require')throw new Error('Unbounded require in '+rel);
      for(const value of Object.values(node))if(Array.isArray(value))value.forEach(walk);else if(value && typeof value==='object')walk(value);
    };
    walk(acorn.parse(bytes.toString('utf8'),{ecmaVersion:'latest',sourceType:'module'}));
    for(const spec of imports) {
      if(spec.startsWith('node:'))continue;
      if(!spec.startsWith('.'))throw new Error('Server package has an undeclared external dependency: '+spec);
      await visit(relative(root,resolve(dirname(file),spec)));
    }
  }
  for(const entry of entries)await visit(entry);
  return files;
}
export async function stageServer(destination=join(ROOT,'dist/rapier-server'),{development=false}={}) {
  const out=resolve(destination);
  if(out===resolve(ROOT) || out===resolve(ROOT,'server') || resolve(ROOT).startsWith(out+sep))throw new Error('Refusing to replace a source tree');
  const receipt=JSON.parse(await readFile(join(ROOT,'dist/BUILD.json'),'utf8'));
  const files=await serverSourceFiles();
  const record=receipt.profiles?.full;
  if(!record || record.path!=='rapier.html')throw new Error('Build the full profile before staging the server');
  if(!development && (record.mode!=='release' || record.canonical!==true))throw new Error('Release server staging requires a canonical, release-packed full profile; --development is explicit and is never a release receipt');
  const bytes=await readFile(join(ROOT,record.path));
  if(bytes.length!==record.bytes || hash(bytes)!==record.sha256)throw new Error('The retained full page differs from its build receipt');
  if(receipt.release!==VERSION || receipt.profile!=='full')throw new Error('Build the matching full profile last');
  for(const name of ['rapier-app.html','rapier.html','icon-192.png','icon-512.png']) {
    const bytes=await readFile(join(ROOT,'dist/chatgpt',name));
    if(name==='rapier-app.html' && (receipt.apps?.bytes!==bytes.length || receipt.apps?.sha256!==hash(bytes)))throw new Error('The MCP App differs from its build receipt');
    if(name==='rapier.html' && (receipt.offline?.bytes!==bytes.length || receipt.offline?.sha256!==hash(bytes)))throw new Error('The offline editor differs from its build receipt');
    files.set('dist/chatgpt/'+name,bytes);
  }
  for(const asset of receipt.apps?.assets || []) {
    const path=asset.path;
    if(!/^editor-assets\/rapier-[a-z0-9-]+-[a-f0-9]{16}\.txt$/.test(path))throw new Error('Invalid editor asset path');
    const bytes=await readFile(join(ROOT,'dist/chatgpt',path));
    if(bytes.length!==asset.bytes || hash(bytes)!==asset.sha256)throw new Error('The editor body '+path+' differs from its build receipt');
    files.set('dist/chatgpt/'+path,bytes);
  }
  const temp=out+'.staging-'+randomBytes(8).toString('hex');
  await mkdir(temp,{recursive:true,mode:0o700});
  try {
    const skillPath=join(temp,'dist/dist/chatgpt/rapier-skills.json');
    stageMcpSkills(ROOT,skillPath);
    for(const name of ['LICENSE','LICENSE-MIT','agent/vendor/NOTICE.txt','agent/vendor/markdown-plugins.json',
      'agent/vendor/pretext/LICENSE','agent/vendor/pretext/NOTICE','agent/vendor/pretext/SOURCE.json']) {
      const bytes=await readFile(join(ROOT,name));files.set(name,bytes);
    }
    for(const name of NATIVE_ONLY_FILES)if(files.has(name))files.set(name,Buffer.from(applyNativeOnly(name,files.get(name).toString('utf8'))));
    for(const [name,bytes] of files) {
      const strip=!name.startsWith('dist/') && stripperFor(name);
      if(strip)files.set(name,Buffer.from(strip(bytes.toString('utf8'))));
    }
    for(const [name,bytes] of files) {
      const target=join(temp,'dist',name);await mkdir(dirname(target),{recursive:true});await writeFile(target,bytes,{mode:name==='server/cli.mjs' ? 0o755 : 0o644});
    }
    const pkg=JSON.parse(await readFile(join(ROOT,'server/package.json'),'utf8'));
    if(pkg.name!=='rapier-server' || pkg.version!==VERSION || pkg.license!=='AGPL-3.0-only' || Object.keys(pkg.dependencies || {}).length)throw new Error('Invalid server package identity');
    await writeFile(join(temp,'package.json'),JSON.stringify(pkg,null,2)+'\n');
    await writeFile(join(temp,'README.md'),await readFile(join(ROOT,'server/README.md')));
    await writeFile(join(temp,'LICENSE'),await readFile(join(ROOT,'LICENSE')));
    const staged=new Map([...files].map(([name,bytes])=>['dist/'+name,bytes]));staged.set('dist/dist/chatgpt/rapier-skills.json',await readFile(skillPath));
    await writeFile(join(temp,'BUILD.json'),JSON.stringify({version:VERSION,development,chromium:'supplied and exactly pinned by the administrator',
      profiles:publicBuildReceipt(receipt).profiles,files:Object.fromEntries([...staged].map(([name,bytes])=>[name,{bytes:bytes.length,sha256:hash(bytes)}]))},null,2)+'\n');
    checkPublicTree(temp);
    await rm(out,{recursive:true,force:true});await mkdir(dirname(out),{recursive:true});await rename(temp,out);
    const result={out,version:VERSION,development,files:staged.size+4,npmDependencies:0};console.log(JSON.stringify(result));return result;
  } finally {await rm(temp,{recursive:true,force:true});}
}
if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const args=process.argv.slice(2),development=args.includes('--development'),positional=args.filter(arg=>arg!=='--development');
  if(positional.length>1 || positional.some(arg=>arg.startsWith('--')))throw new Error('Usage: node tools/stage-server.mjs [output] [--development]');
  await stageServer(positional[0],{development});
}
