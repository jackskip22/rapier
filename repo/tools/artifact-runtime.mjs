// SPDX-License-Identifier: AGPL-3.0-only
import {readFile} from 'node:fs/promises';
import {dirname, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {gunzipSync} from 'node:zlib';
import {unpackGroup} from './packed-group.mjs';
import {decodeBase124} from './base124.mjs';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {restoreSymbols} from './runtime-symbols.mjs';

export function partPins(loader) {
  const parts = [...loader.matchAll(/\bid:"([a-z]+)",label:"[^"]*",file:"(rapier-[a-z]+(?:-[0-9a-f]{16})?\.txt)",bytes:(\d+(?:e\d+)?),sri:"([A-Za-z0-9+/=]+)"/g)]
    .map(([, id, file, length, sri]) => [id, file, Number(length), sri]);
  assert.equal(parts.length, (loader.match(/rapier-[a-z]+(?:-[0-9a-f]{16})?\.txt/g) || []).length, 'A part pin has an unreadable shape');
  return parts;
}
export async function packedArtifact(root, artifact) {
  const path = resolve(root, artifact), bytes = await readFile(path);
  const html = new TextDecoder('utf-8', {fatal: true}).decode(bytes);
  const identity = {artifact: path, bytes: bytes.length, sha256: hash(bytes)};
  const spans = new Map(), groups = new Map();
  let outside = html;
  const add = (id, body) => {
    assert(id && !groups.has(id), 'Packed runtime group id is absent or repeated: ' + id);
    const group = [], records = [];
    let decoded;
    if (id === 'rapier-pack' || id === 'rapier-pack-licenses') {
      const newline = body.indexOf('\n');
      assert(newline > 0, 'Reader packed header is absent');
      const header = JSON.parse(body.slice(0, newline));
      assert(Number.isSafeInteger(header.bytes) && header.bytes >= 0 && header.bytes <= 64 * 1024 * 1024 &&
        Array.isArray(header.spans), 'Reader packed header is invalid');
      decoded = gunzipSync(Buffer.from(decodeBase124(body.slice(newline + 1), {maxBytes: 64 * 1024 * 1024})),
        {maxOutputLength: Math.max(1, header.bytes)});
      assert.equal(decoded.length, header.bytes, 'Reader pack differs from its declared length');
      let offset = 0;
      for (const row of header.spans) {
        assert(Array.isArray(row) && row.length === 3 && ['css', 'html', 'js'].includes(row[0]), 'Reader span is invalid');
        records.push({name: row[1], offset, length: row[2], kind: row[0]});
        offset += row[2];
      }
    } else {
      decoded = unpackGroup(body).bytes;
      for (const row of body.matchAll(/\/\* RAPIER_VENDOR_SPAN (\S+) offset=(\d+) bytes=(\d+) \*\//g))
        records.push({name: row[1], offset: Number(row[2]), length: Number(row[3])});
    }
    let covered = 0;
    for (const {name, offset, length, kind} of records) {
      assert(typeof name === 'string' && name.length && !spans.has(name), 'Packed span name is absent or repeated: ' + name);
      assert(Number.isSafeInteger(length) && (kind ? length > 0 : length >= 0) && offset === covered, name + ': spans must tile their group');
      const part = decoded.subarray(covered, covered + length);
      assert.equal(part.length, length, name + ': span length');
      covered += length;
      const source = new TextDecoder('utf-8', {fatal: true}).decode(part);
      spans.set(name, source);
      group.push({name, source, bytes: part, ...(kind ? {kind} : {})});
    }
    assert.equal(covered, decoded.length, id + ': spans must cover their group');
    groups.set(id, group);
  };
  for (const tag of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    if (!/\btype="application\/rapier-runtime"/.test(tag[1])) continue;
    add(/\bid="([^"]+)"/.exec(tag[1])?.[1], tag[2]);
    outside = outside.replace(tag[0], '');
  }
  const loader = spans.get('rapier-parts.js') || '';
  const parts = partPins(loader);
  for (const [id, file, length, sri] of parts) {
    if (groups.has('rapier-part-' + id)) continue;
    const body = await readFile(resolve(dirname(path), 'parts', file)).catch(error => error.code === 'ENOENT' ? readFile(resolve(dirname(path), 'editor-assets', file)) : Promise.reject(error));
    assert(body.length === Number(length) && createHash('sha384').update(body).digest('base64') === sri, file + ' is not the part this page pins');
    add('rapier-part-' + id, body.toString('utf8'));
  }
  const inventory = /<script\b[^>]*\bid="rapier-builtin-plugins"[^>]*>([\s\S]*?)<\/script>/.exec(html);
  for (const group of inventory ? JSON.parse(inventory[1]) : []) {
    if (!group.asset || groups.has(group.element)) continue;
    const {file, bytes: length, sri} = group.asset;
    assert(/^rapier-plugin-[a-z-]+-[0-9a-f]{16}\.txt$/.test(file), 'A plug-in asset pin has an unreadable shape: ' + file);
    const body = await readFile(resolve(dirname(path), 'editor-assets', file));
    assert(body.length === length && createHash('sha384').update(body).digest('base64') === sri, file + ' is not the plug-in this page pins');
    add(group.element, body.toString('utf8'));
  }
  assert(spans.size, 'No packed spans found; do not silently inspect source instead.');
  const reader = groups.has('rapier-pack');
  assert(!reader || [...groups.keys()].every(id => id === 'rapier-pack' || id === 'rapier-pack-licenses'), 'Reader and editor packs cannot be mixed');
  return {identity, html, outside, spans, groups, reader};
}

export async function runtime(root, artifact = null) {
  root = resolve(root);
  const {default:acorn} = await import(pathToFileURL(resolve(root, 'agent/vendor/acorn.mjs')));
  const load = async name => readFile(resolve(root, name), 'utf8');
  let spans = new Map(), identity;
  if (artifact) {
    ({spans, identity} = await packedArtifact(root, artifact));
  } else identity={sourceRoot:root};
  const notes=artifact ? spans.get('rapier-editor.js') : await load('notes/notes.js');
  assert(notes,'Notes runtime not found');
  const symbols=new Map();
  if (artifact) for (const profile of ['full']) {
    let maps;
    try { maps=JSON.parse(await load('dist/runtime-symbols-'+profile+'.json')); }
    catch (error) { if (error.code==='ENOENT') continue; throw error; }
    for (const [name,map] of Object.entries(maps)) { const code=spans.get(name); if (code&&hash(code)===map.sha256) symbols.set(code,restoreSymbols(code,map)); }
  }
  const cache=new Map();
  const declaration=(source,name)=>{
    source=symbols.get(source)||source;
    let found=cache.get(source);
    if (!found) {
      found=new Map();
      function walk(n) {
        if(!n||typeof n!=='object')return;
        if((n.type==='FunctionDeclaration'||n.type==='VariableDeclarator')&&n.id?.name&&!found.has(n.id.name))
          found.set(n.id.name,n.type==='VariableDeclarator' ? 'let '+source.slice(n.start,n.end)+';' : source.slice(n.start,n.end));
        for(const v of Object.values(n)) {if(Array.isArray(v))v.forEach(walk);else if(v&&typeof v==='object')walk(v);}
      }
      walk(acorn.parse(source,{ecmaVersion:'latest',sourceType:'script',allowReturnOutsideFunction:true}));
      cache.set(source,found);
    }
    assert(found.has(name),'No declaration '+name); return found.get(name);
  };
  return {root,identity,spans,notes,load,declaration,decl:name=>declaration(notes,name),import: async name=>import(pathToFileURL(resolve(root,name)))};
}
export const hash = bytes => createHash('sha256').update(bytes).digest('hex');
