// SPDX-License-Identifier: AGPL-3.0-only
import {readFile,writeFile,readdir} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';
import assert from 'node:assert/strict';
import acorn from '../agent/vendor/acorn.mjs';
import {PREFERENCE_DEFINITIONS} from '../shell/preferences.mjs';
import {EDITOR_PLUGINS} from '../agent/editor.mjs';
import {TOOLS} from '../agent/catalog.mjs';
import {QUALITY,STILL_EFFORT} from '../jxl/choices.mjs';
import {PAGE_SIZES,SPACING_TYPES} from '../spec/document-settings.mjs';
import {reviewedControlRoutes} from './agent-control-routes.mjs';
const ROOT=fileURLToPath(new URL('../',import.meta.url)), TABLE=resolve(ROOT,'../docs/agent-control-parity.md');
const routes={
 rename:['edit','filename'], 'change-extension':['edit','filename'], undo:['undo','act'],
 find:['read','query'], 'find-next':['read','query'], 'find-prev':['read','query'], 'replace-all':['edit','changes'],
 'save-document':['export','to:save'], 'save-as-document':['export','to:file'], 'embed-save':['export','to:save'],
 'copy-choice':['export','to:clipboard'], 'new-document':['open','text'], 'open-document':['show','target:file'], 'upload-document':['open','file'],
 'read-aloud':['show','target:read_aloud'], 'source-view':['show','target:view, view:source'], 'wysiwyg-view':['show','target:view, view:formatted'],
 'notes-open':['show','target:view, view:notes'], 'notes-sync':['export','to:sync'], 'notes-pin':['edit','note, fields.pinned'],
 'compare-document':['show','target:comparison'], 'compare-close':['show','target:comparison, close:true'],
 'math-install':['show','target:plugin, name:math'], 'mermaid-install':['show','target:plugin, name:mermaid'],
 'ocr-install':['show','target:plugin, name:ocr'], 'ocr-install-now':['show','target:plugin, name:ocr'], 'pdf-open-install':['show','target:plugin, name:pdf'],
 'document-spacing':['edit','changes: document layout source'], 'list-depth':['edit','changes: list source'],
};
const personOnly=new Set(['confirm-accept','confirm-cancel','confirm-secondary','storage-clear-all','storage-clear-temporary',
 'pro-buy','pro-restore','windows-install','windows-uninstall','windows-defaults','plugin-delete','plugin-delete-now','notes-remind']);
const escape=s=>String(s).replaceAll('|','\\|').replaceAll('\n',' ');
const hookName=name=>name.replace(/[A-Z]/g,c=>'-'+c.toLowerCase());
function visit(node, fn) {
 if(!node||typeof node!=='object')return;
 if(node.type)fn(node);
 for(const value of Object.values(node))if(Array.isArray(value))for(const child of value)visit(child,fn);else visit(value,fn);
}
function dispatchedControls(tree) {
 const bindings=new Map(),controls=new Set();
 const property=node=>node?.computed?node.property?.value:node?.property?.name;
 visit(tree,node=>{
  const init=node.type==='VariableDeclarator'?node.init:null, value=init?.type==='ChainExpression'?init.expression:init;
  if(node.id?.type==='Identifier'&&value?.type==='MemberExpression'&&property(value.object)==='dataset'&&
    ['action','notesAct','noteAction','todoAction','drawAct'].includes(property(value)))
   bindings.set(node.id.name,hookName(property(value)));
 });
 const add=(variable,value)=>{if(bindings.has(variable)&&typeof value==='string'&&/^[A-Za-z][\w.:-]*$/.test(value))controls.add(bindings.get(variable)+':'+value);};
 visit(tree,node=>{
  if(node.type==='BinaryExpression'&&['===','!==','==','!='].includes(node.operator)) {
   if(node.left.type==='Identifier')add(node.left.name,node.right.value);
   if(node.right.type==='Identifier')add(node.right.name,node.left.value);
  }
  if(node.type==='CallExpression'&&property(node.callee)==='includes'&&node.callee.object?.type==='ArrayExpression')
   for(const item of node.callee.object.elements)add(node.arguments[0]?.name,item?.value);
  if(node.type==='SwitchStatement'&&node.discriminant.type==='Identifier')for(const item of node.cases)add(node.discriminant.name,item.test?.value);
 });
 return controls;
}
function checkRoute([name,fields]) {
 const tool=TOOLS.find(tool=>tool.name===name);assert(tool,'the route names an existing tool');
 for(const field of fields.split(',').map(value=>value.trim())) {
  const [path,value]=field.split(':').map(value=>value.trim());let schema=tool.inputSchema;
  for(const key of path.split('.')){schema=schema.properties?.[key];assert(schema,name+' has no '+path);}
  if(value&&schema.enum)assert(schema.enum.includes(value),name+'.'+path+' does not admit '+value);
 }
}
export async function controlParity() {
 const rows=[],seen=new Set();
 const add=(surface,control,source,status,path)=>{const id=surface+'\0'+control;if(seen.has(id))return;seen.add(id);rows.push({surface,control,source,status,path});};
 const reviewed=(surface,control,source)=>{
  const value=reviewedControlRoutes.get(surface+'\0'+control);if(!value)return false;
  if(value.route)checkRoute(value.route);
  add(surface,control,source,value.status,(value.route?value.route[0]+' {'+value.route[1]+'}. ':'')+value.detail);
  return true;
 };
 const show=TOOLS.find(t=>t.name==='show').inputSchema.properties;
 assert.deepEqual([...show.preference.enum].sort(),Object.entries(PREFERENCE_DEFINITIONS).filter(([,v])=>v.agent!==false).map(([k])=>k).sort(),'the agent preference domain must be the control owner’s domain');
 for(const [name,definition] of Object.entries(PREFERENCE_DEFINITIONS))add('Settings',name,'shell/preferences.mjs',definition.agent===false?'person only':'route',definition.agent===false?'The control owner excludes agents.':'show {target:preferences, preference:'+name+', value}');
 for(const plugin of EDITOR_PLUGINS)add('Plug-ins',plugin,'agent/editor.mjs','route','show {target:plugin, name:'+plugin+'}');
 for(const size of PAGE_SIZES)add('Layout','paper '+size,'spec/document-settings.mjs','route','edit the document layout source; mcp-hosted-draw checks document settings');
 for(const type of SPACING_TYPES)add('Layout','spacing '+type,'spec/document-settings.mjs','route','edit the document layout source; mcp-hosted-draw checks document settings');
 const convertRoute=field=>{checkRoute(['convert',field]);return 'convert {'+field+'}';};
 for(const [control,field,detail] of [
  ['choose or drop files','files','each file\'s exact bytes as base64; the file\'s kind decides the direction (pictures and video to JPEG XL, .jxl back to JPEG or PNG)'],
  ...Object.keys(QUALITY).map(mode=>['quality '+mode,'quality:'+mode,'']),
  ['effort '+STILL_EFFORT.min+'-'+STILL_EFFORT.max,'effort',''],['download','files','the results go to the person as the page\'s download (the app\'s export)'],
  ['download all as zip','files','several results go to the person as the page\'s zips'],
  ['animated: a GIF, APNG, animated WebP or video','files','converts with the page\'s defaults (every frame, its timing; a video at up to 30 frames a second)'],
 ])add('JPEG XL',control,'jxl/view.js','route',convertRoute(field)+(detail?'. '+detail:''));
 for(const control of ['remove a row','cancel'])add('JPEG XL',control,'jxl/view.js','person only','A call converts its files and ends; there is no queue an agent holds. Cancel is the call\'s own signal.');
 add('JPEG XL','animated maker: frame order, delays, loops, trim, frames a second, longer side','jxl/maker.js','proposal','convert takes an animation or video whole at the page\'s defaults; editing frames before making it has no agent route yet.');
 for(const directory of ['editor','notes','draw'])for(const entry of (await readdir(resolve(ROOT,directory),{withFileTypes:true})).sort((a,b)=>a.name.localeCompare(b.name))) {
  if(!entry.isFile()||! /\.(?:js|html)$/.test(entry.name))continue;
  const source=directory+'/'+entry.name;
  let text=await readFile(resolve(ROOT,source),'utf8'), dispatched=new Set();
  if(entry.name.endsWith('.js')) {
   const comments=[];const tree=acorn.parse(text,{ecmaVersion:'latest',sourceType:'script',onComment:(_block,_text,start,end)=>comments.push([start,end])});
   dispatched=dispatchedControls(tree);
   for(const [start,end] of comments.reverse())text=text.slice(0,start)+text.slice(start,end).replace(/[^\n]/g,' ')+text.slice(end);
  } else text=text.replace(/<!--[\s\S]*?-->/g,'');
  const controls=new Set([...text.matchAll(/data-(action|notes-act|note-action|todo-action|draw-act)=["']([A-Za-z][\w.:-]*)["']/g)].map(m=>m[1]+':'+m[2]));
  for(const control of dispatched)controls.add(control);
  for(const m of text.matchAll(/\.dataset\.(action|notesAct|drawAct)\s*=\s*['"]([A-Za-z][\w.:-]*)['"]/g))controls.add(m[1].replace(/[A-Z]/g,c=>'-'+c.toLowerCase())+':'+m[2]);
  for(const control of [...controls].sort()) {
   if(reviewed(directory,control,source))continue;
   const key=control.slice(control.indexOf(':')+1),route=directory==='editor'?routes[key]:null;
   if(route){checkRoute(route);add(directory,control,source,'route',route[0]+' {'+route[1]+'}');}
   else add(directory,control,source,personOnly.has(key)?'person only':'gap',personOnly.has(key)?'Device, destructive, payment, or explicit human decision; propose any change to the lead.':'No verified mapping in this inventory; review the dispatcher and propose an existing-tool path to the lead.');
  }
  for(const tag of text.matchAll(/<(?:button|input|select|textarea)\b([^>]*)>/g)) {
   if(/data-(?:action|notes-act|note-action|todo-action|draw-act)=/.test(tag[1]))continue;
   const hooks=[...tag[1].matchAll(/\b(data-[\w-]+|id)(?:=["']([A-Za-z][\w.:-]*)["'])?/g)];
   for(const hook of hooks) {
    if(hook[1]==='id'&&!hook[2]||/^data-(?:tip|feather|icon)$/.test(hook[1]))continue;
    const control='field:'+hook[1]+(hook[2]?':'+hook[2]:'');
    if(reviewed(directory,control,source))continue;
    add(directory,control,source,'gap',
      'Literal input/button hook; inspect its value domain and handler before naming an agent route.');
   }
  }
 }
 rows.sort((a,b)=>(a.surface+'\0'+a.control).localeCompare(b.surface+'\0'+b.control));
 for(const key of reviewedControlRoutes.keys())assert(seen.has(key),'A reviewed control left its owner; remove or update its mapping: '+key);
 const counts=Object.fromEntries(['route','person only','proposal','gap'].map(status=>[status,rows.filter(r=>r.status===status).length]));
 const markdown='# Agent control parity\n\nGenerated by `node repo/tools/agent-control-parity.mjs --write` from the control owners. The guard compares this table and the current controls; it never adds a tool.\n\n'+
  'This inventories literal control hooks, input fields and dataset-bound dispatcher branches, including names used by generated controls. Every mapped tool argument and literal enum is checked against the catalog tool schemas; Settings preference domains must agree with their owner. Reviewed effects and limits live in `repo/tools/agent-control-routes.mjs`. A route names the existing authored result or presentation; it does not claim to click a menu or set local draft state. A proposal may name a supported subset, with the remaining effect explicitly unbuilt. A canvas Undo never inherits the document Undo mapping. Draw recipe ranges remain exercised by `mcp-hosted-draw` (`_agent-controls.mjs`). New unreviewed controls remain gaps, and retired reviewed hooks fail the guard. [Remaining operations and dynamic domains](../handover/returns/astra/task/astra-door-finished-2-20261023/CONTROL-PROPOSAL.md) records the limits; this inventory does not close backlog row 153 by itself.\n\n'+
  Object.entries(counts).map(([k,v])=>k+': '+v).join('; ')+'.\n\n| Surface | Control | Source | Status | Agent path or remaining work |\n|---|---|---|---|---|\n'+rows.map(r=>'| '+[r.surface,r.control,r.source,r.status,r.path].map(escape).join(' | ')+' |').join('\n')+'\n';
 return {rows,counts,markdown};
}
export async function checkControlParity(){const value=await controlParity();assert.equal(await readFile(TABLE,'utf8'),value.markdown,'Control parity changed: review new controls and regenerate docs/agent-control-parity.md');return value.counts;}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const value=await controlParity();if(process.argv.includes('--write'))await writeFile(TABLE,value.markdown);else await checkControlParity();console.log(JSON.stringify(value.counts));
}
