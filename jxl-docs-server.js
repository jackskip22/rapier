// SPDX-License-Identifier: AGPL-3.0-only
// Server-rendered reference pages for /jxl/docs/, built on demand from the latest published jpegxl package.
// Every signature, option and doc line comes from the package's types, every size from its README Modules table
// (or sizes.json when passed locally), every example from the README, CLI help and plug-in READMEs.
// Runs in Cloudflare Workers and Node with no dependencies, no third-party scripts and no third-party fonts.

// --- renderer begin ---
const SITE = 'https://rapier.website/jxl/docs/';
const CACHE_ORIGIN = 'https://rapier.website/__jxl_docs_cache/';
const NPM_DIST_TAGS = 'https://registry.npmjs.org/-/package/jpegxl/dist-tags';
const JSDELIVR_META = 'https://data.jsdelivr.com/v1/packages/npm/jpegxl';
const JSDELIVR_FILE = (version, rel) => `https://cdn.jsdelivr.net/npm/jpegxl@${version}/${rel}`;
const GITHUB_FILE = (version, rel) => `https://raw.githubusercontent.com/jackskip22/rapier-jxl/v${version}/${rel}`;

const REAL_NAME = 'jpegxl';
const SOURCE_NAME = 'rapier-jxl';
const PAGE_LIMIT = 60 * 1024;
const FRESH_MS = 60_000;
const REVALIDATE_GAP_MS = 2_000;
const UPSTREAM_TIMEOUT_MS = 2_500;
const STALE_TTL_SECONDS = 7 * 86_400;
const IMMUTABLE_TTL_SECONDS = 31_536_000;
const MAX_ISOLATE_PAGES = 64;
const MAX_ISOLATE_VERSIONS = 2;

const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const SLUG_RE = /^[a-z0-9-]+$/;
const SAFE_REL_RE = /^[A-Za-z0-9._/-]+$/;

const HTML_CSP = "default-src 'none'; style-src 'self'; script-src 'self'; font-src data:; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'self'";

// Editorial grouping: which entry sits in which group, which README section shows it, and published plug-ins.
const GROUPS = [
  ['Encode', ['rapier', 'max', 'upload', 'capture', 'capture-complete', 'animation', 'jpeg', 'format']],
  ['Read and check', ['decode', 'hdr', 'metadata', 'verify', 'polyfill']],
  ['Serve and run', ['serve', 'resumable', 'page-rects', 'svg-jxl']],
];
const README_SECTION = {
  './rapier': 'Encode', upload: 'Upload', capture: 'Screenshots', 'capture-complete': 'Screenshots', jpeg: 'JPEG, decoding, metadata',
  decode: 'JPEG, decoding, metadata', metadata: 'JPEG, decoding, metadata', serve: 'Serving', resumable: 'Resumable encoding',
  polyfill: 'Browsers',
};
const PLUGINS = [
  {slug: 'snapdom', name: 'SnapDOM', source: 'examples/snapdom/README.md', url: 'https://snapdom.dev/plugins/jxl/', into: 'capture'},
  {slug: 'emdash', name: 'EmDash', source: 'examples/emdash/README.md', url: 'https://plugins.emdashcms.com/plugins/@rapier.website/jxl', readmeSection: 'EmDash'},
  {slug: 'astro', name: 'Astro', url: ''},
  {slug: 'vscode', name: 'VS Code', url: ''},
  {slug: 'obsidian', name: 'Obsidian', url: ''},
  {slug: 'figma', name: 'Figma', url: ''},
];
const PLATFORM_INPUT = {Blob: 'An image file the browser can decode, read in sRGB or its own space.'};
const ERROR_ACTION = {
  'The call': 'Fix the options.', 'The input': 'Change the input.', 'A bound': 'Raise the bound or send less.',
  'The host': 'Set up the host.', 'The lifecycle': 'Check how the call or module was closed.',
  'Not done by this version': 'Ask for something this version does.', Ours: 'Report it.',
};
export const SHARED = ['signal', 'onProgress', 'maxPixels', 'readAs', 'webgpu'];

const encoder = new TextEncoder();
const esc = text => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const squash = text => text.replace(/\s+/g, ' ').trim();
const kb = bytes => {
  const k = bytes / 1024;
  return 'about ' + (k >= 100 ? Math.round(k / 10) * 10 : k >= 10 ? Math.round(k) : Math.round(k * 10) / 10) + ' KB';
};
const firstSentence = text => {
  const flat = squash(text);
  const at = flat.search(/[.!?](\s|$)/);
  return at < 0 ? flat : flat.slice(0, at + 1);
};
const cut = (text, max) => text.length <= max ? text : text.slice(0, text.lastIndexOf(' ', max - 1)).replace(/[,;:(\s]+$/, '') + '…';

function normalizeRel(path) {
  const parts = String(path || '').replace(/\\/g, '/').split('/');
  const out = [];
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (!out.length) return null;
      out.pop();
    } else out.push(part);
  }
  const joined = out.join('/');
  return joined && SAFE_REL_RE.test(joined) ? joined : null;
}

function dirRel(path) {
  const at = path.lastIndexOf('/');
  return at < 0 ? '' : path.slice(0, at);
}

function resolveRel(from, spec) {
  const base = dirRel(from);
  return normalizeRel(base ? base + '/' + spec : spec);
}

// Package name uses where a reader types or a resolver reads the package name.
function nameUses(from, to) {
  const n = from.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&');
  return [
    [new RegExp(`(\\b(?:from|import|require|resolve|declare module)\\s*\\(?\\s*)(['"\`])${n}(?=[/'"\`])`, 'g'), `$1$2${to}`],
    [new RegExp(`\\b((?:npm (?:install|i)|npx|pnpm (?:add|dlx)|yarn (?:add|dlx)|bun add|bunx)(?: -{1,2}[\\w-]+)*) ${n}\\b`, 'g'), `$1 ${to}`],
    [new RegExp(`\`${n}(/[\\w./-]+)\``, 'g'), `\`${to}$1\``],
    [new RegExp(`\`${n}(@\\d[\\w.-]*)\``, 'g'), `\`${to}$1\``],
    [new RegExp(`("dependencies"|"devDependencies"|"peerDependencies")(\\s*:\\s*\\{[^}]*?)"${n}"(\\s*:\\s*"\\d)`, 'g'), `$1$2"${to}"$3`],
    [new RegExp(`\\bnode_modules/${n}\\b`, 'g'), `node_modules/${to}`],
    [new RegExp(`\\bnpm:${n}\\b`, 'g'), `npm:${to}`],
    [new RegExp(`\\b(cdn\\.jsdelivr\\.net/npm|unpkg\\.com|esm\\.sh|esm\\.run)/${n}\\b`, 'g'), `$1/${to}`],
    [new RegExp(`\\bnpmjs\\.com/package/${n}\\b`, 'g'), `npmjs.com/package/${to}`],
    [new RegExp(`\\bimg\\.shields\\.io/npm/(\\w+)/${n}\\b`, 'g'), `img.shields.io/npm/$1/${to}`],
  ];
}

// Splits `src` at depth 0 into items; `doc` is the /** */ comment right before each item.
function items(src, separators, closeAt = false) {
  const out = [];
  let depth = 0, parts = [], seg = 0, doc = '', pending = '', i = 0, started = false;
  const pushSeg = end => { if (end > seg) parts.push(src.slice(seg, end)); };
  const joined = () => parts.length === 1 ? parts[0] : parts.join('');
  const flush = () => {
    const t = joined().trim();
    if (t) out.push({text: t, doc});
    parts = []; doc = ''; started = false;
  };
  const len = src.length;
  while (i < len) {
    const c = src[i];
    if (c === '/' && i + 1 < len) {
      const next = src[i + 1];
      if (next === '*') {
        pushSeg(i);
        const end = src.indexOf('*/', i + 2);
        const close = end < 0 ? len : end + 2;
        const body = src.slice(i, close);
        if (body.startsWith('/**')) pending = body;
        if (depth > 0) parts.push(body);
        i = close; seg = i; continue;
      }
      if (next === '/') {
        pushSeg(i);
        const end = src.indexOf('\n', i + 2);
        i = end < 0 ? len : end; seg = i; continue;
      }
    }
    if (c === "'" || c === '"' || c === '`') {
      let j = i + 1;
      while (j < len && src[j] !== c) j += src[j] === '\\' ? 2 : 1;
      if (!started) { started = true; doc = pending; pending = ''; }
      i = j < len ? j + 1 : len; continue;
    }
    if (!started && c > ' ') { started = true; doc = pending; pending = ''; }
    if (c === '{' || c === '[' || c === '(' || (c === '<' && i > 0 && /[\w$]/.test(src[i - 1]))) depth++;
    else if (c === '}' || c === ']' || c === ')' || (c === '>' && depth > 0 && src[i - 1] !== '=')) depth--;
    if (depth === 0 && separators.includes(c)) {
      if (c === '\n') {
        pushSeg(i); seg = i;
        const cur = joined();
        if (/[|&:,?=>(<{\[]\s*$/.test(cur) || /^\s*[|&?:)\]}.]/.test(src.slice(i + 1, i + 40)) || !cur.trim()) { i++; continue; }
        flush(); i++; seg = i; continue;
      }
      pushSeg(i); flush(); i++; seg = i; continue;
    }
    i++;
    if (closeAt && c === '}' && depth === 0) {
      pushSeg(i); seg = i;
      if (/^(export\s+)?(declare\s+)?(interface|class|namespace)\b/.test(joined().trim())) flush();
    }
  }
  pushSeg(len); flush();
  return out;
}

const plain = text => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/[ \t]*\n[ \t]*\n/g, '\n');
const docText = doc => doc.replace(/^\/\*\*+/, '').replace(/\*+\/$/, '').split('\n').map(line => line.replace(/^\s*\* ?/, '')).join('\n').trim();

function splitDoc(doc) {
  const prose = [], examples = [];
  let current = null;
  for (const line of String(doc || '').split('\n')) {
    const trimmed = line.trim();
    const match = /^@example(?:\s+(.*))?$/.exec(trimmed);
    if (match) {
      if (current !== null) examples.push(current.join('\n').trim());
      current = match[1] ? [match[1]] : [];
    } else if (current !== null) {
      if (/^@\w+/.test(trimmed)) { examples.push(current.join('\n').trim()); current = null; prose.push(line); }
      else current.push(line);
    } else prose.push(line);
  }
  if (current !== null) examples.push(current.join('\n').trim());
  return {prose: prose.join('\n').trim(), examples: examples.filter(Boolean)};
}

function specFile(from, spec) {
  if (!spec || !spec.startsWith('.')) return null;
  const resolved = resolveRel(from, spec);
  if (!resolved) return null;
  if (/\.d\.m?ts$/.test(resolved)) return resolved;
  return resolved.replace(/\.m?js$/, '') + '.d.mts';
}

async function loadModule(ctx, file) {
  const rel = normalizeRel(file);
  if (!rel) return {file: '', decls: new Map(), from: [], imports: new Map()};
  if (ctx.modules.has(rel)) return ctx.modules.get(rel);
  const mod = {file: rel, decls: new Map(), from: [], imports: new Map()};
  ctx.modules.set(rel, mod);
  const src = await ctx.readText(rel);
  if (!src) return mod;
  for (const {text, doc} of items(src, ';', true)) {
    let m;
    if ((m = /^import\s+(?:type\s+)?\{([^}]*)\}\s+from\s+['"](.+)['"]$/s.exec(text))) {
      for (const part of m[1].split(',')) {
        const [orig, local] = part.trim().replace(/^type\s+/, '').split(/\s+as\s+/);
        if (orig) mod.imports.set(local || orig, {orig, from: m[2]});
      }
    } else if ((m = /^export\s+(type\s+)?\{([^}]*)\}\s+from\s+['"](.+)['"]$/s.exec(text))) {
      const allType = !!m[1];
      mod.from.push({
        typeOnly: allType,
        names: m[2].split(',').map(part => part.trim()).filter(Boolean).map(part => {
          const isType = allType || /^type\s+/.test(part);
          const [orig, as] = part.replace(/^type\s+/, '').split(/\s+as\s+/);
          return {orig, as: as || orig, typeOnly: isType};
        }),
        from: m[3],
      });
    } else if ((m = /^export\s+\*\s+from\s+['"](.+)['"]$/.exec(text))) {
      mod.from.push({typeOnly: false, names: null, from: m[1]});
    } else if ((m = /^(export\s+)?(?:declare\s+)?(function|const|let|class|interface|type|enum)\s+([A-Za-z_$][\w$]*)/.exec(text))) {
      const kind = m[2], name = m[3];
      const prior = mod.decls.get(name);
      if (prior && kind === 'function') { prior.signatures.push(plain(text)); continue; }
      mod.decls.set(name, {name, kind, exported: !!m[1], doc: docText(doc), text: plain(text), raw: text, signatures: [plain(text)], file: rel});
    } else if ((m = /^export\s+(?:declare\s+)?(type\s+)?\{([^}]*)\}$/.exec(text))) {
      const allType = !!m[1];
      mod.from.push({
        typeOnly: allType,
        names: m[2].split(',').map(part => part.trim()).filter(Boolean).map(part => {
          const isType = allType || /^type\s+/.test(part);
          const [orig, as] = part.replace(/^type\s+/, '').split(/\s+as\s+/);
          return {orig, as: as || orig, typeOnly: isType};
        }),
        from: null,
      });
    }
  }
  return mod;
}

async function resolveName(ctx, file, name, depth = 0) {
  if (depth > 6 || !file) return null;
  const mod = await loadModule(ctx, file);
  if (mod.decls.has(name)) return mod.decls.get(name);
  for (const re of mod.from) {
    const hit = re.names === null ? {orig: name} : re.names.find(entry => entry.as === name);
    if (!hit) continue;
    if (re.from === null) {
      const via = mod.imports.get(hit.orig);
      if (via && via.from.startsWith('.')) {
        const found = await resolveName(ctx, specFile(mod.file, via.from), via.orig, depth + 1);
        if (found) return found;
      }
      continue;
    }
    const found = await resolveName(ctx, specFile(mod.file, re.from), hit.orig, depth + 1);
    if (found) return found;
  }
  const via = mod.imports.get(name);
  if (via && via.from.startsWith('.')) return resolveName(ctx, specFile(mod.file, via.from), via.orig, depth + 1);
  return null;
}

const VALUE_KINDS = new Set(['function', 'const', 'let', 'class', 'enum']);

async function exportsOf(ctx, file) {
  const mod = await loadModule(ctx, file), seen = new Set(), out = [], values = new Set();
  const add = async (name, declFile, typeOnly) => {
    if (seen.has(name)) return;
    seen.add(name);
    const decl = await resolveName(ctx, declFile, name);
    if (decl) {
      out.push(decl);
      if (!typeOnly && VALUE_KINDS.has(decl.kind)) values.add(name);
    }
  };
  for (const decl of mod.decls.values()) if (decl.exported) await add(decl.name, mod.file, false);
  for (const re of mod.from) {
    if (re.names) {
      for (const entry of re.names) await add(entry.as, mod.file, entry.typeOnly);
    } else if (re.from) {
      const subFile = specFile(mod.file, re.from);
      const sub = await loadModule(ctx, subFile);
      for (const decl of sub.decls.values()) if (decl.exported) await add(decl.name, subFile, re.typeOnly);
    }
  }
  return {decls: out, values: [...values].sort((a, b) => a < b ? -1 : a > b ? 1 : 0)};
}

async function membersOf(ctx, decl, seen = new Set(), depth = 0) {
  if (!decl || depth > 4) return [];
  const key = decl.file + ':' + decl.name;
  if (depth === 0 && ctx.members.has(key)) return ctx.members.get(key);
  if (seen.has(key)) return [];
  seen.add(key);
  const out = [], body = decl.raw;
  if (decl.kind === 'interface') {
    const open = body.indexOf('{'), head = body.slice(0, open), inner = body.slice(open + 1, body.lastIndexOf('}'));
    const ext = /\bextends\s+([\s\S]+)$/.exec(head);
    if (ext) {
      for (const name of ext[1].split(',').map(part => part.trim().replace(/<.*$/s, '')))
        out.push(...await membersOf(ctx, await resolveName(ctx, decl.file, name), seen, depth + 1));
    }
    for (const {text, doc} of items(inner, ';,\n')) {
      const m = /^(readonly\s+)?([A-Za-z_$][\w$]*)(\?)?\s*:\s*([\s\S]+)$/.exec(text);
      if (m) out.push({name: m[2], optional: !!m[3], type: squash(plain(m[4])), doc: docText(doc)});
    }
  } else if (decl.kind === 'type') {
    const pieces = rhs => items(rhs, '&|').map(piece => piece.text.trim());
    const walk = async (rhs, level) => {
      for (let piece of pieces(rhs)) {
        while (/^\(.*\)$/s.test(piece)) piece = piece.slice(1, -1).trim();
        if (/^\{[\s\S]*\}$/.test(piece)) {
          for (const {text, doc} of items(piece.slice(1, -1), ';,\n')) {
            const m = /^(readonly\s+)?([A-Za-z_$][\w$]*)(\?)?\s*:\s*([\s\S]+)$/.exec(text);
            if (m) out.push({name: m[2], optional: !!m[3], type: squash(plain(m[4])), doc: docText(doc)});
          }
        } else if (/^[A-Z][\w$]*/.test(piece) && level < 4) {
          const head = /^[A-Z][\w$]*/.exec(piece)[0];
          const generic = /^(?:Omit|Pick|Partial|Required|Readonly)<\s*([A-Z][\w$]*)/.exec(piece);
          let taken = await membersOf(ctx, await resolveName(ctx, decl.file, generic ? generic[1] : head), seen, depth + 1);
          const keyed = /^(Omit|Pick)<[^,]+,\s*([\s\S]*)>$/.exec(piece);
          if (keyed) {
            const keys = new Set([...keyed[2].matchAll(/'([^']+)'/g)].map(k => k[1]));
            taken = taken.filter(member => keys.has(member.name) === (keyed[1] === 'Pick'));
          }
          out.push(...taken);
        } else if (/^\(/.test(piece) || /^\{/.test(piece)) await walk(piece, level + 1);
      }
    };
    await walk(body.slice(body.indexOf('=') + 1).replace(/;\s*$/, ''), 0);
  }
  for (const member of out) {
    const m = /^([A-Z][\w$]*)\['(\w+)'\]$/.exec(member.type);
    if (!m) continue;
    const found = (await membersOf(ctx, await resolveName(ctx, decl.file, m[1]), new Set(), depth + 1)).find(entry => entry.name === m[2]);
    if (found) { member.type = found.type; member.doc = member.doc || found.doc; }
  }
  const byName = new Map();
  for (const member of out) if (!byName.has(member.name) || (!byName.get(member.name).doc && member.doc)) byName.set(member.name, member);
  const result = [...byName.values()];
  if (depth === 0) ctx.members.set(key, result);
  return result;
}

async function optionTypes(ctx, decl) {
  const text = squash(decl.signatures.join(' ')), names = new Set();
  for (const m of text.matchAll(/\boptions\??\s*:\s*([A-Z][A-Za-z0-9]*)/g)) names.add(m[1]);
  const result = [];
  for (const name of names) {
    const found = await resolveName(ctx, decl.file, name);
    const members = found ? await membersOf(ctx, found) : [];
    if (members.length) result.push({name, members});
  }
  return result;
}

async function sharedOptions(ctx) {
  if (ctx.shared) return ctx.shared;
  const file = 'types/types.d.mts', found = new Map();
  for (const name of ['JobOptions', 'EncodingExecution'])
    for (const member of await membersOf(ctx, await resolveName(ctx, file, name)))
      if (SHARED.includes(member.name)) found.set(member.name, member);
  const missing = SHARED.filter(name => !found.has(name) || !found.get(name).doc);
  if (missing.length) throw new Error('Shared options with no doc in the types: ' + missing.join(', '));
  return ctx.shared = found;
}

function inline(text, links = true) {
  const parts = text.split(/(`[^`]+`)/);
  return parts.map(part => {
    if (part.startsWith('`') && part.endsWith('`') && part.length > 1) return '<code>' + esc(part.slice(1, -1)) + '</code>';
    let html = esc(part);
    html = html.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    html = html.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (all, label, href) => links && /^https:\/\//.test(href) ? `<a href="${href}">${label}</a>` : label);
    return html;
  }).join('');
}

function code(text, lang = '') {
  return `<div class="code"><pre><code${lang ? ` class="language-${esc(lang)}"` : ''}>${esc(text.replace(/\n+$/, ''))}</code></pre></div>`;
}

function markdown(src, {level = 2, skipTitle = false} = {}) {
  const lines = src.replace(/\r/g, '').split('\n'), out = [];
  let i = 0, titleSeen = false;
  const list = (tag, re) => {
    const rows = [];
    while (i < lines.length && re.test(lines[i])) {
      let row = lines[i].replace(re, ''); i++;
      while (i < lines.length && /^\s{2,}\S/.test(lines[i]) && !re.test(lines[i])) row += ' ' + lines[i++].trim();
      rows.push('<li>' + inline(row) + '</li>');
    }
    out.push(`<${tag}>${rows.join('')}</${tag}>`);
  };
  while (i < lines.length) {
    const line = lines[i];
    let m;
    if (!line.trim()) { i++; continue; }
    if ((m = /^```(\w*)/.exec(line))) {
      const body = []; i++;
      while (i < lines.length && !lines[i].startsWith('```')) body.push(lines[i++]);
      i++; out.push(code(body.join('\n'), m[1])); continue;
    }
    if ((m = /^(#{1,4})\s+(.*)$/.exec(line))) {
      i++;
      if (m[1].length === 1 && !titleSeen && skipTitle) { titleSeen = true; continue; }
      const n = Math.min(6, level + m[1].length - 2);
      out.push(`<h${n}>${inline(m[2], false)}</h${n}>`); continue;
    }
    if (/^\|/.test(line) && /^\|[\s:|-]+\|?$/.test(lines[i + 1] || '')) {
      const cells = row => row.replace(/^\||\|$/g, '').split('|').map(cell => cell.trim());
      const head = cells(line); i += 2; const rows = [];
      while (i < lines.length && /^\|/.test(lines[i])) rows.push(cells(lines[i++]));
      out.push('<ul class="rows">' + rows.map(row => `<li>${row.map((cell, k) => `<p>${head[k] ? `<span class="label">${inline(head[k], false)}</span> ` : ''}${inline(cell)}</p>`).join('')}</li>`).join('') + '</ul>'); continue;
    }
    if (/^\s*[-*]\s+/.test(line)) { list('ul', /^\s*[-*]\s+/); continue; }
    if (/^\s*\d+\.\s+/.test(line)) { list('ol', /^\s*\d+\.\s+/); continue; }
    const para = [];
    while (i < lines.length && lines[i].trim() && !/^(```|#{1,4}\s|\|\s|\s*[-*]\s|\s*\d+\.\s)/.test(lines[i])) para.push(lines[i++]);
    if (para.length) out.push('<p>' + inline(para.join(' ')) + '</p>'); else i++;
  }
  return out.join('\n');
}

function sectionsOf(src) {
  const out = new Map(); let title = null, body = [];
  for (const line of src.split('\n')) {
    const m = /^## (.*)$/.exec(line);
    if (m) { if (title) out.set(title, body.join('\n').trim()); title = m[1].trim(); body = []; }
    else if (title) body.push(line);
  }
  if (title) out.set(title, body.join('\n').trim());
  return out;
}

const docBlocks = doc => {
  const {prose, examples} = splitDoc(doc);
  return (prose ? `<p>${inline(squash(prose))}</p>` : '') + examples.map(ex => code(ex, 'js')).join('');
};
const memberRow = member => `<li><p><span class="name">${esc(member.name)}${member.optional ? '?' : ''}</span> <span class="type">${esc(cut(member.type, 160))}</span></p>${member.doc ? docBlocks(member.doc) : ''}</li>`;
const choice = (href, label, note = '') => `<a class="choice" href="${esc(href)}"><span>${esc(label)}</span>${note ? `<span class="choice__note">${esc(note)}</span>` : ''}</a>`;
const section = (id, head, inner) => `<section id="${id}">\n<h2>${esc(head)}</h2>\n${inner}\n</section>`;
const contents = list => `<nav class="contents" aria-label="On this page">${list.map(([id, label]) => choice('#' + id, label)).join('')}</nav>`;
const rowList = rows => `<ul class="rows">${rows.join('')}</ul>`;
const typeBlock = text => `<div class="code"><pre><code>${esc(text)}</code></pre></div>`;

function shell({slug, title, description, body}) {
  const url = SITE + (slug === 'index' ? '' : slug + '.html');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
<link rel="canonical" href="${url}">
<meta name="color-scheme" content="light dark">
<link rel="stylesheet" href="/fonts.css">
<link rel="stylesheet" href="/jxl/docs/docs.css">
<script src="/jxl/docs/docs.js" defer></script>
</head>
<body>
<header class="bar"><a class="bar__title" href="/jxl/docs/">rapier-jxl docs</a><a class="bar__link" href="/jxl">Converter</a></header>
<main>
${body}
</main>
<footer class="foot"><a href="https://github.com/jackskip22/rapier-jxl">GitHub</a><a href="https://www.npmjs.com/package/jpegxl">npm</a><a href="/jxl/docs/">All docs</a></footer>
</body>
</html>
`;
}

// Parse module Brotli sizes from the published README's Modules table (with fallback to its inline summary lines).
export function parseReadmeSizes(readme) {
  const sizes = new Map();
  for (const m of readme.matchAll(/^\|\s*`(?:jpegxl|rapier-jxl)(?:\/([a-z0-9-]+))?`\s*\|[^|]+\|\s*(?:about\s+)?(\d+(?:,\d{3})*)\s*KB\s*\|/gm)) {
    const entry = m[1] ? './' + m[1] : '.';
    const brotliKb = Number(m[2].replace(/,/g, ''));
    if (Number.isFinite(brotliKb) && brotliKb > 0) sizes.set(entry, {brotliKb});
  }
  if (!sizes.size) {
    const line = /^Brotli 11 size of each module's file:\s*(.*)$/m.exec(readme)?.[1] || '';
    for (const m of line.matchAll(/`([a-z0-9-]+)`\s+(?:about\s+)?(\d+(?:,\d{3})*)\s*KB/g)) {
      const entry = m[1] === 'jpegxl' || m[1] === 'rapier-jxl' ? '.' : './' + m[1];
      const brotliKb = Number(m[2].replace(/,/g, ''));
      if (Number.isFinite(brotliKb) && brotliKb > 0) sizes.set(entry, {brotliKb});
    }
  }
  return sizes;
}

// Extract HELP_TEXT from either unminified cli.mjs or minified dist/cli.mjs.
export function extractCliHelp(src, commandName) {
  let raw = /export const HELP_TEXT = `([\s\S]*?)`;/.exec(src)?.[1];
  let escaped = false;
  if (!raw) {
    raw = /`(Usage:[\s\S]*?)`/.exec(src)?.[1];
    escaped = true;
  }
  if (!raw) return null;
  let help = raw.replace(/\$\{[^}]+\}/g, commandName);
  if (escaped) help = help.replace(/\\n/g, '\n').replace(/\\t/g, '\t').replace(/\\r/g, '\r').replace(/\\([\\`$])/g, '$1');
  return help;
}

const slugOf = entry => entry === '.' ? 'rapier-jxl' : entry.slice(2);
const entryName = entry => entry === '.' ? 'rapier-jxl' : 'rapier-jxl/' + entry.slice(2);
const entryOfSlug = slug => slug === 'rapier-jxl' ? '.' : './' + slug;

function normalizedExports(pkgExports) {
  const out = {};
  for (const [key, value] of Object.entries(pkgExports || {})) {
    if (!value || typeof value !== 'object' || typeof value.types !== 'string') continue;
    const runtime = value.import || value.default || value.node || value.browser || value.runtime || '';
    out[key] = {types: value.types, runtime, values: Array.isArray(value.values) ? value.values : null};
  }
  return out;
}

function weight(ctx, entry) {
  if (ctx.sizes?.files) {
    const run = entry === './cli' ? './dist/cli.mjs' : ctx.exports[entry]?.runtime;
    const file = run && run.split('/').pop();
    const hit = file && ctx.sizes.files[file];
    if (hit) return {gzip: hit.gzip, brotli: hit.brotli};
  }
  return ctx.readmeSizes.get(entry) || null;
}

const shortWeight = w => !w ? '' : w.brotliKb !== undefined ? `about ${w.brotliKb} KB` : kb(w.brotli);
const weightLine = w => {
  if (!w) return '';
  const br = shortWeight(w) + ' Brotli';
  return w.gzip !== undefined ? `${br}, ${kb(w.gzip)} gzip` : br;
};

function extraEntries(ctx) {
  const known = new Set(GROUPS.flatMap(([, entries]) => entries).map(entry => entry === '.' ? '.' : './' + entry));
  return Object.keys(ctx.exports).filter(key => !known.has(key) && key !== './emdash' && key !== './package.json').sort();
}

export async function createDocsContext({readText, sizes = null, exports: explicitExports = null, name: explicitName = null, version: explicitVersion = null}) {
  const [pkgText, readme] = await Promise.all([readText('package.json'), readText('README.md')]);
  if (!pkgText) throw new Error('package.json not found in package');
  if (!readme) throw new Error('README.md not found in package');
  const pkg = JSON.parse(pkgText);
  const exports = normalizedExports(explicitExports || pkg.exports);
  const version = explicitVersion || sizes?.version || pkg.version;
  if (!version) throw new Error('package version missing');
  const name = explicitName || (pkg.name === SOURCE_NAME ? REAL_NAME : pkg.name || REAL_NAME);
  return {
    readText, pkg, exports, version, name, readme,
    sections: sectionsOf(readme),
    sizes,
    readmeSizes: parseReadmeSizes(readme),
    modules: new Map(),
    members: new Map(),
    shared: null,
  };
}

async function optionTable(ctx, typeName, members) {
  const shared = await sharedOptions(ctx);
  const isShared = member => shared.has(member.name) && (!member.doc || member.doc === shared.get(member.name).doc);
  const own = members.filter(member => !isShared(member)), also = members.filter(isShared);
  return `<h4>${esc(typeName)}</h4>` + (own.length ? rowList(own.map(memberRow)) : '') +
    (also.length ? `<p class="meta">Also takes ${also.map(member => `<a href="options.html#${esc(member.name)}">${esc(member.name)}</a>`).join(', ')}: <a href="options.html">shared options</a>.</p>` : '');
}

async function optionsPage(ctx) {
  const shared = await sharedOptions(ctx);
  const rows = SHARED.map(name => {
    const member = shared.get(name);
    return memberRow(member).replace('<li>', `<li id="${esc(name)}">`);
  });
  const body = [
    '<h1>shared options</h1>',
    '<p class="lede">These options mean the same in every function that takes them. Each function\'s page lists its own options first and links here for the rest.</p>',
    contents([['options', 'Options']]),
    section('options', 'options', rowList(rows)),
  ].join('\n');
  return {slug: 'options', title: 'rapier-jxl shared options | rapier-jxl', description: 'The options every rapier-jxl function shares: signal, onProgress, maxPixels, readAs and webgpu.', body};
}

async function entryPage(ctx, entry) {
  const info = ctx.exports[entry];
  if (!info) return null;
  const name = entryName(entry), slug = slugOf(entry);
  const {decls, values: inferred} = await exportsOf(ctx, info.types);
  const values = info.values || inferred;
  const byName = new Map(decls.map(decl => [decl.name, decl]));
  const callables = values.map(value => byName.get(value)).filter(Boolean);
  const lead = [...callables].sort((a, b) => decls.indexOf(a) - decls.indexOf(b)).find(decl => splitDoc(decl.doc).prose) || decls.find(decl => splitDoc(decl.doc).prose);
  const intro = lead ? firstSentence(splitDoc(lead.doc).prose) : '';
  const w = weight(ctx, entry);
  const parts = [], toc = [];
  const importLine = `import {${values.join(', ')}} from '${name}';`;
  parts.push(`<h1>${esc(name)}</h1>`);
  if (intro) parts.push(`<p class="lede">${inline(intro)}</p>`);
  parts.push(section('import', 'import', code(importLine, 'js') + (w ? `<p class="meta">${esc(weightLine(w))}. One file, no dependencies.</p>` : '')));
  toc.push(['import', 'Import']);
  const readmeBody = README_SECTION[entry] && ctx.sections.get(README_SECTION[entry]);
  if (readmeBody) { parts.push(section('example', 'example', markdown(readmeBody, {level: 3}))); toc.push(['example', 'Example']); }
  if (callables.length) {
    const blocks = [];
    for (const decl of callables) {
      const opts = await optionTypes(ctx, decl);
      const memberRows = (await Promise.all(opts.map(({name: typeName, members}) => optionTable(ctx, typeName, members)))).join('');
      const {prose, examples} = splitDoc(decl.doc);
      blocks.push(`<article id="fn-${esc(decl.name)}"><h3>${esc(decl.name)}</h3>${prose ? `<p>${inline(squash(prose))}</p>` : ''}${typeBlock(squash(decl.signatures.map(s => s.replace(/^export\s+/, '')).join(';\n')))}${examples.map(ex => code(ex, 'js')).join('')}${memberRows}</article>`);
    }
    parts.push(section('api', 'api', blocks.join('\n'))); toc.push(['api', 'API']);
  }
  const types = decls.filter(decl => !values.includes(decl.name) && (decl.kind === 'interface' || decl.kind === 'type') && decl.exported !== false);
  if (types.length) {
    parts.push(section('types', 'types', rowList(types.map(decl => `<li id="type-${esc(decl.name)}"><p><span class="name">${esc(decl.name)}</span></p>${decl.doc ? docBlocks(decl.doc) : ''}</li>`))));
    toc.push(['types', 'Types']);
  }
  for (const plugin of PLUGINS.filter(p => p.url && p.into === slug)) {
    const source = await ctx.readText(plugin.source);
    if (!source) continue;
    const heading = /^# (.*)$/m.exec(source)?.[1] || plugin.name;
    parts.push(section(plugin.slug, heading, `<p class="actions">${choice(plugin.url, plugin.name + ' page')}</p>` + markdown(source, {level: 3, skipTitle: true})));
    toc.push([plugin.slug, plugin.name]);
  }
  parts.push(section('errors', 'errors', '<p>Codes identify refusals raised by rapier-jxl, while caller callback errors and abort reasons pass through unchanged. <a href="errors.html">Every code, and what to do</a>.</p>'));
  toc.push(['errors', 'Errors']);
  return {
    slug,
    title: `${name} reference | rapier-jxl`,
    description: cut(`${name}: ${intro || ctx.pkg.description || ''}`, 160),
    body: [parts[0], intro ? parts[1] : '', contents(toc), ...parts.slice(intro ? 2 : 1)].join('\n'),
  };
}

async function cliPage(ctx) {
  const [cli, skill] = await Promise.all([ctx.readText('dist/cli.mjs'), ctx.readText('skills/rapier-jxl/SKILL.md')]);
  const help = cli && extractCliHelp(cli, ctx.name);
  if (!help) throw new Error('dist/cli.mjs: HELP_TEXT not found');
  const jsonSection = skill && sectionsOf(skill.replace(/^---[\s\S]*?---\n/, '').replace(/\n(## `--json`)/, '\n## json')).get('json');
  if (!jsonSection?.trim()) throw new Error('skills/rapier-jxl/SKILL.md: --json section not found');
  const section1 = ctx.sections.get('Command line');
  const flags = [...help.matchAll(/^\s+(?:(-\w), )?(--[\w-]+)(?: (<[^>]+>))?\s{2,}(.+)$/gm)].map(([, short, long, arg, text]) => `<li><p><span class="name">${esc(long)}${arg ? ' ' + esc(arg) : ''}</span>${short ? ` <span class="type">${esc(short)}</span>` : ''}</p><p>${inline(text.trim())}</p></li>`);
  const w = weight(ctx, './cli');
  const toc = [['run', 'Run'], ['options', 'Options'], ['json', 'JSON'], ['help', 'Help text']];
  const parts = [
    '<h1>rapier-jxl command line</h1>',
    `<p class="lede">${inline(firstSentence(help.split('\n\n')[1] || 'Encode images to JPEG XL.'))} ${inline((help.split('\n\n')[1] || '').split('\n').slice(1).join(' '))}</p>`,
    contents(toc),
    section('run', 'run', code('npx rapier-jxl <file|folder...> [options]', 'sh') + (section1 ? markdown(section1.replace(/`--quality[\s\S]*$/m, '').trim(), {level: 3}) : '')),
    section('options', 'options', rowList(flags)),
    section('json', 'json', markdown(jsonSection, {level: 3})),
    section('help', 'help text', code(help.trim(), 'text') + (w ? `<p class="meta">${esc(weightLine(w))}.</p>` : '')),
  ];
  return {slug: 'cli', title: 'rapier-jxl command line | rapier-jxl', description: 'Convert PNG, JPEG and GIF files or folders to JPEG XL with npx rapier-jxl. JPEGs recompress losslessly and restore exactly.', body: parts.join('\n')};
}

async function pluginPage(ctx, plugin) {
  const source = await ctx.readText(plugin.source);
  if (!source) return null;
  const heading = /^# (.*)$/m.exec(source)?.[1] || plugin.name;
  const sectionBody = plugin.readmeSection && ctx.sections.get(plugin.readmeSection);
  const parts = [`<h1>${esc(heading)}</h1>`];
  if (plugin.url) parts.push(`<p class="actions">${choice(plugin.url, plugin.name + ' page')}</p>`);
  parts.push(markdown(source, {level: 2, skipTitle: true}));
  if (sectionBody) parts.push(section('package', 'with the package', markdown(sectionBody, {level: 3})));
  const lead = source.split('\n').find(line => line.trim() && !line.startsWith('#') && !line.startsWith('```') && !line.startsWith('|'));
  return {slug: plugin.slug, title: `${heading} | rapier-jxl`, description: cut(squash((lead || heading).replace(/[`*]/g, '')), 160), body: parts.join('\n')};
}

async function formatsPage(ctx) {
  const pool = ['types/types.d.mts', 'types/result.d.mts', 'types/format.d.mts'];
  const find = async name => {
    for (const file of pool) {
      const d = await resolveName(ctx, file, name);
      if (d) return d;
    }
    return null;
  };
  const union = async name => {
    const decl = await find(name);
    if (!decl) return [];
    const rhs = decl.text.slice(decl.text.indexOf('=') + 1);
    return rhs.split(/\s*\|\s*(?![^<{(]*[>})])/).map(part => part.trim()).filter(Boolean);
  };
  const member = async (type, field) => {
    const decl = await find(type);
    return decl && (await membersOf(ctx, decl)).find(entry => entry.name === field);
  };
  const parts = [], toc = [];
  parts.push('<h1>formats</h1>');
  parts.push('<p class="lede">What goes in, what comes out, and what each entry weighs.</p>');
  const inputs = await union('ImageInput'), inRows = [];
  for (const raw of inputs) {
    const type = raw.replace(/\s+/g, ' '), decl = await find(type);
    const words = decl?.doc ? firstSentence(splitDoc(decl.doc).prose) : PLATFORM_INPUT[type];
    inRows.push(`<li><p><span class="name">${esc(type)}</span></p>${words ? `<p>${inline(words)}</p>` : ''}</li>`);
  }
  parts.push(section('in', 'goes in', rowList(inRows))); toc.push(['in', 'Goes in']);
  const samples = await find('Samples'), sampleRows = [];
  const fields = ['bitDepth', 'sampleFormat', 'transferFunction', 'colorSpace', 'intensityTarget', 'alphaPremultiplied', 'icc'];
  if (samples) sampleRows.push(`<li><p><span class="name">samples</span> <span class="type">${esc(squash(samples.text.slice(samples.text.indexOf('=') + 1)))}</span></p>${samples.doc ? docBlocks(samples.doc) : ''}</li>`);
  for (const field of fields) {
    const entry = (await member('EncodeOptions', field)) || (await member('SampleDescription', field));
    if (entry) sampleRows.push(`<li><p><span class="name">${esc(field)}</span> <span class="type">${esc(cut(entry.type, 120))}</span></p>${entry.doc ? docBlocks(entry.doc) : ''}</li>`);
  }
  parts.push(section('depth', 'depth, color and HDR', rowList(sampleRows))); toc.push(['depth', 'Depth and color']);
  const featRows = [];
  const featMembers = (await member('EncodeOptions', 'features')) ? await membersOf(ctx, await resolveName(ctx, pool[0], 'EncodeOptions')) : [];
  const featType = (featMembers.find(entry => entry.name === 'features') || {}).type;
  const featName = featType && /([A-Z][A-Za-z0-9]*)/.exec(featType)?.[1];
  const featDecl = featName && await find(featName);
  if (featDecl) for (const entry of await membersOf(ctx, featDecl)) featRows.push(`<li><p><span class="name">${esc(entry.name)}</span> <span class="type">${esc(cut(entry.type, 120))}</span></p>${entry.doc ? docBlocks(entry.doc) : ''}</li>`);
  if (featRows.length) { parts.push(section('features', 'features', rowList(featRows))); toc.push(['features', 'Features']); }
  const [result, skillText] = await Promise.all([find('ImageResult'), ctx.readText('skills/rapier-jxl/SKILL.md')]);
  const outRows = [];
  const keptMatch = skillText && /^`kept`: (.*)$/m.exec(skillText);
  const keptNote = keptMatch?.[1].replace(/\.$/, '') ? '`kept`: ' + keptMatch[1] : '';
  const fmt = await member('ResultDescription', 'format'), keptField = result && /kept:\s*('jpeg-bytes'[^;]*)/.exec(result.text);
  if (fmt) outRows.push(`<li><p><span class="name">format</span> <span class="type">${esc(fmt.type)}</span></p>${fmt.doc ? docBlocks(fmt.doc) : ''}</li>`);
  if (keptField) outRows.push(`<li><p><span class="name">kept</span> <span class="type">${esc(squash(keptField[1]))}</span></p>${keptNote ? `<p>${inline(keptNote)}</p>` : ''}</li>`);
  if (result?.doc) outRows.unshift(`<li>${docBlocks(result.doc)}</li>`);
  parts.push(section('out', 'comes out', rowList(outRows))); toc.push(['out', 'Comes out']);
  const weights = [];
  const listed = [...GROUPS.flatMap(([, entries]) => entries.map(e => e === '.' ? '.' : './' + e)), ...extraEntries(ctx)];
  for (const key of listed) {
    if (!ctx.exports[key]) continue;
    const w = weight(ctx, key);
    if (w) weights.push(`<li><p><span class="name">${esc(entryName(key))}</span></p><p>${esc(weightLine(w))}</p></li>`);
  }
  parts.push(section('size', 'what each entry weighs', `<p>Measured from the build, version ${esc(ctx.version)}. One file each, minified.</p>` + rowList(weights))); toc.push(['size', 'Size']);
  const [h1, lede, ...rest] = parts;
  return {slug: 'formats', title: 'JPEG XL formats: what rapier-jxl reads and writes | rapier-jxl', description: 'The pictures rapier-jxl takes in, the sample depths, color and HDR it keeps, the files it writes, and what each entry weighs.', body: [h1, lede, contents(toc), ...rest].join('\n')};
}

async function errorsPage(ctx) {
  const decl = await resolveName(ctx, 'types/types.d.mts', 'ErrorCode');
  if (!decl) throw new Error('types/types.d.mts: ErrorCode not found');
  const codes = [...decl.text.matchAll(/'(JXL_[A-Z_]+)'/g)].map(m => m[1]);
  const prose = squash(splitDoc(decl.doc).prose), meaning = new Map();
  const splitDepth0 = (text, re) => {
    const out = []; let depth = 0, from = 0;
    for (let k = 0; k < text.length; k++) {
      if (text[k] === '(') depth++;
      else if (text[k] === ')') depth--;
      else if (depth === 0) {
        const m = re.exec(text.slice(k));
        if (m && m.index === 0) { out.push(text.slice(from, k)); k += m[0].length - 1; from = k + 1; }
      }
    }
    out.push(text.slice(from));
    return out.map(part => part.trim()).filter(Boolean);
  };
  const sentences = splitDepth0(prose, /^\.\s+(?=[A-Z])/);
  for (const sentence of sentences) {
    const lead = /^([A-Z][A-Za-z ]*?):\s+(.*?)\.?$/s.exec(sentence);
    if (!lead || /\bJXL_/.test(lead[1])) continue;
    let last = null;
    for (const part of splitDepth0(lead[2], /^,\s+/)) {
      const codeName = /\b(JXL_[A-Z_]+)\b/.exec(part)?.[1];
      if (codeName) {
        const paren = /\(([^)]*(?:\([^)]*\))?[^)]*)\)/.exec(part)?.[1];
        const tail = part.replace(/^.*?\bJXL_[A-Z_]+\b/, '').replace(/\([\s\S]*\)/, '').replace(/^\s*where\s+/, 'when ').trim();
        last = {group: lead[1], note: paren || tail}; meaning.set(codeName, last);
      } else if (last && !last.note) last.note = part;
      else if (last) last.note += ', ' + part;
    }
  }
  const groups = [];
  for (const codeName of codes) {
    const entry = meaning.get(codeName) || {group: 'Other', note: ''};
    let group = groups.find(g => g.name === entry.group);
    if (!group) groups.push(group = {name: entry.group, codes: []});
    group.codes.push({code: codeName, note: entry.note});
  }
  const rowsOf = group => rowList(group.codes.map(({code: codeName, note}) => {
    const words = note ? `<p>${inline(note.charAt(0).toUpperCase() + note.slice(1) + '.')}</p>` : '';
    return `<li id="${codeName.toLowerCase()}"><p><span class="name">${codeName}</span></p>${words}</li>`;
  }));
  const blocks = groups.map(group => section(group.name.toLowerCase().replace(/\W+/g, '-'), group.name.toLowerCase(), (ERROR_ACTION[group.name] ? `<p>${esc(ERROR_ACTION[group.name])}</p>` : '') + rowsOf(group)));
  const parts = [
    '<h1>errors</h1>',
    `<p class="lede">${inline(firstSentence(prose))} ${inline(sentences.find(sentence => /^A code keeps/.test(sentence)) || '')}</p>`,
    code("try {\n  await encode(picture);\n} catch (error) {\n  if (error.code === 'JXL_INPUT') showMessage(error.message);\n  else throw error;\n}", 'js'),
    ...blocks,
  ];
  return {slug: 'errors', title: 'rapier-jxl error codes | rapier-jxl', description: 'Every JXL_ error code rapier-jxl throws, what it means and what a caller does next.', body: parts.join('\n')};
}

function indexPage(ctx) {
  const blocks = [];
  for (const [group, entries] of GROUPS) {
    const links = entries.map(entry => {
      const key = entry === '.' ? '.' : './' + entry;
      if (!ctx.exports[key]) return '';
      const w = weight(ctx, key);
      return choice(slugOf(key) + '.html', entryName(key), shortWeight(w));
    }).join('');
    if (links) blocks.push(section(group.toLowerCase().replace(/\W+/g, '-'), group.toLowerCase(), `<nav class="choices">${links}</nav>`));
  }
  const extras = extraEntries(ctx);
  if (extras.length) {
    const links = extras.map(key => choice(slugOf(key) + '.html', entryName(key), shortWeight(weight(ctx, key)))).join('');
    blocks.push(section('more-entries', 'more entries', `<nav class="choices">${links}</nav>`));
  }
  blocks.push(section('tools', 'tools and plug-ins', `<nav class="choices">${choice('cli.html', 'rapier-jxl CLI')}${PLUGINS.filter(p => p.url).map(p => choice(p.into ? p.into + '.html#' + p.slug : p.slug + '.html', p.name)).join('')}</nav>`));
  blocks.push(section('more', 'formats and errors', `<nav class="choices">${choice('options.html', 'Shared options')}${choice('formats.html', 'Formats')}${choice('errors.html', 'Errors')}</nav>`));
  const intro = firstSentence(ctx.readme.split('\n').find(line => /^JPEG XL in /.test(line)) || ctx.pkg.description || '');
  const body = ['<h1>rapier-jxl</h1>', `<p class="lede">${esc(intro)} Version ${esc(ctx.version)}.</p>`, code('npm install jpegxl', 'sh'), ...blocks].join('\n');
  return {slug: 'index', title: 'rapier-jxl documentation: JPEG XL in JavaScript | rapier-jxl', description: cut(`${intro} Reference for every rapier-jxl entry, the CLI, the plug-ins, formats and errors.`, 160), body};
}

export const DOCS_CSS = `/* The rapier-jxl reference: Rapier's own parts (editor/styles: the bar, the choice box, the row, Geist Mono capitals,
   large lowercase Geist heads) arranged for reading. Flat boxes, no lines, no shadows, square corners. */
:root{--bg:#fff;--surface:#f7f6f3;--surface-2:#f1f0ee;--hover:#e6e4e0;--text:#121212;--text-2:#444;--icon:#000;--sans:'Geist',system-ui,sans-serif;--mono:'Geist Mono',ui-monospace,monospace;--s1:4px;--s2:8px;--s3:12px;--s4:16px;--s6:24px;--s8:32px;--track:.055em;color-scheme:light}
@media (prefers-color-scheme:dark){:root{--bg:#000;--surface:#0d0d0d;--surface-2:#121212;--hover:#1a1a1a;--text:#fafafa;--text-2:#a1a1a1;--icon:#fff;color-scheme:dark}}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--bg);color:var(--text);font:400 1rem/1.55 var(--sans)}
a{color:inherit;text-decoration:underline;text-underline-offset:.2em}
.bar{position:sticky;top:0;z-index:2;display:flex;align-items:center;justify-content:space-between;gap:var(--s2);min-height:48px;padding:0 var(--s4);background:var(--bg)}
.bar a{font:560 .875rem/1 var(--mono);letter-spacing:var(--track);text-transform:uppercase;text-decoration:none}
.bar__title{font-size:1.125rem}
main{display:flex;flex-direction:column;gap:var(--s6);max-width:720px;margin:0 auto;padding:var(--s2) var(--s4) var(--s8)}
section,article{display:flex;flex-direction:column;gap:var(--s3);min-width:0}
h1,h2{margin:0;font:560 2rem/1.1 var(--sans);text-transform:lowercase;overflow-wrap:anywhere}
h2{font-size:1.5rem;margin-top:var(--s4)}
h3{margin:var(--s4) 0 0;font:560 .875rem/1.4 var(--mono);letter-spacing:var(--track);text-transform:uppercase;overflow-wrap:anywhere}
h4{margin:var(--s2) 0 0;font:560 .875rem/1.4 var(--mono);letter-spacing:var(--track);color:var(--text-2);overflow-wrap:anywhere}
p,ul,ol{margin:0}
ul,ol{padding-left:1.25em}
li+li{margin-top:var(--s1)}
.lede{font-size:1.125rem}
.meta,.choice__note{font:400 .875rem/1.4 var(--sans);color:var(--text-2)}
code{font:400 .875em/1.4 var(--mono)}
.code{display:flex;align-items:flex-start;gap:var(--s2);background:var(--surface-2)}
.code pre{flex:1 1 auto;min-width:0;margin:0;padding:var(--s4);overflow-x:auto;font:400 .8125rem/1.5 var(--mono);tab-size:2}
.code code{font:inherit}
.copy{flex:none;margin:var(--s2) var(--s2) 0 0;min-height:36px;padding:0 var(--s3);border:0;border-radius:0;background:var(--bg);color:var(--text);font:560 .75rem/1 var(--mono);letter-spacing:var(--track);text-transform:uppercase;cursor:pointer;touch-action:manipulation}
.copy:hover{background:var(--hover)}
.contents,.choices{display:flex;flex-direction:column;gap:6px}
.contents{flex-direction:row;flex-wrap:wrap}
.contents .choice{flex:1 1 140px}
.choice{display:flex;align-items:center;justify-content:space-between;gap:var(--s2);min-height:48px;padding:var(--s2) var(--s4);background:var(--surface-2);color:var(--text);font:560 .875rem/1.3 var(--mono);letter-spacing:var(--track);text-transform:uppercase;text-decoration:none;touch-action:manipulation;overflow-wrap:anywhere}
.choice:hover,.choice:focus-visible{background:var(--hover);outline:none}
.choice__note{text-transform:none;letter-spacing:0;white-space:nowrap}
@media (min-width:720px){.choices{display:grid;grid-template-columns:repeat(2,minmax(0,1fr))}}
.rows{list-style:none;padding:0;display:flex;flex-direction:column;gap:var(--s2)}
.rows>li{margin:0;padding:var(--s2) var(--s4);background:var(--surface-2);display:flex;flex-direction:column;gap:2px;min-width:0}
.rows p{overflow-wrap:anywhere}
.name,.label{font:560 .875rem/1.3 var(--mono)}
.type{font:400 .8125rem/1.3 var(--mono);color:var(--text-2)}
.label{letter-spacing:var(--track);text-transform:uppercase}
.actions{display:flex}
.foot{display:flex;flex-wrap:wrap;gap:var(--s4);max-width:720px;margin:0 auto;padding:var(--s4) var(--s4) var(--s8);font:400 .875rem/1.4 var(--sans)}
`;

export const DOCS_JS = `// Adds a COPY button to each code block. The pages read without it. No request, no storage.
for (const block of document.querySelectorAll('.code')) {
  const button = document.createElement('button');
  button.type = 'button'; button.className = 'copy'; button.textContent = 'Copy';
  button.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(block.querySelector('pre').innerText); button.textContent = 'Copied'; }
    catch (_) { const range = document.createRange(); range.selectNodeContents(block.querySelector('pre')); const selection = getSelection(); selection.removeAllRanges(); selection.addRange(range); button.textContent = 'Selected'; }
    setTimeout(() => { button.textContent = 'Copy'; }, 1500);
  });
  block.append(button);
}
`;

const KEEP = /rapier-jxl(?=\.html)|(?<=github\.com\/jackskip22\/)rapier-jxl|(?<=skills\/)rapier-jxl/g;
const named = (html, name) => html.replace(/(<code\b[^>]*>)([\s\S]*?)(<\/code>)/g, (_, open, body, close) => {
  let text = body.replace(/&(amp|lt|gt|quot);/g, (_, entity) => ({amp: '&', lt: '<', gt: '>', quot: '"'})[entity]);
  for (const [pattern, replacement] of nameUses(SOURCE_NAME, name)) text = text.replace(pattern, replacement);
  text = text.replace(/(['"])rapier-jxl(?=\/[\w./-]+\1)/g, '$1\0');
  return open + esc(text) + close;
}).replace(KEEP, '\0').replaceAll('rapier-jxl', name).replaceAll('\0', 'rapier-jxl');

function finishPage(page, name) {
  const html = named(shell(page), name);
  if (/rapier-plugins/i.test(html)) throw new Error(`${page.slug}: names the rapier-plugins repository`);
  const bytes = encoder.encode(html).byteLength;
  if (bytes > PAGE_LIMIT) throw new Error(`${page.slug}.html is ${bytes} bytes, above the ${PAGE_LIMIT} byte limit`);
  return html;
}

export function docSlugs(ctx) {
  const seen = new Set(), out = ['index'];
  const add = slug => { if (!seen.has(slug)) { seen.add(slug); out.push(slug); } };
  for (const [, entries] of GROUPS) for (const entry of entries) {
    const key = entry === '.' ? '.' : './' + entry;
    if (ctx.exports[key]) add(slugOf(key));
  }
  for (const key of extraEntries(ctx)) add(slugOf(key));
  add('cli');
  for (const plugin of PLUGINS) if (plugin.url && !plugin.into) add(plugin.slug);
  add('options'); add('formats'); add('errors');
  return out;
}

export async function renderDocPage(ctx, slug) {
  let page = null;
  if (slug === 'index') page = indexPage(ctx);
  else if (slug === 'cli') page = await cliPage(ctx);
  else if (slug === 'options') page = await optionsPage(ctx);
  else if (slug === 'formats') page = await formatsPage(ctx);
  else if (slug === 'errors') page = await errorsPage(ctx);
  else {
    const plugin = PLUGINS.find(p => p.url && !p.into && p.slug === slug);
    if (plugin) page = await pluginPage(ctx, plugin);
    else {
      const entry = entryOfSlug(slug);
      if (ctx.exports[entry] && entry !== './emdash' && entry !== './package.json') page = await entryPage(ctx, entry);
    }
  }
  if (!page) return null;
  return {slug: page.slug, html: finishPage(page, ctx.name), version: ctx.version};
}

export async function renderAllPages(options) {
  const ctx = await createDocsContext(options);
  const files = new Map(), pages = [];
  for (const slug of docSlugs(ctx)) {
    const rendered = await renderDocPage(ctx, slug);
    if (!rendered) continue;
    pages.push({slug: rendered.slug, html: rendered.html});
    files.set(slug === 'index' ? 'index.html' : slug + '.html', rendered.html);
  }
  files.set('docs.css', DOCS_CSS);
  files.set('docs.js', DOCS_JS);
  return {files, pages, version: ctx.version};
}
// --- renderer end ---

// Pure-JS SHA-256 (FIPS 180-4) so asset ETags and renderer revisions match identically in Node and Workers.
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);
const SHA256_H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
const rotr = (v, n) => (v >>> n) | (v << (32 - n));

export function sha256Hex(text) {
  const msg = encoder.encode(String(text));
  const bitLen = msg.length * 8;
  const padded = new Uint8Array(((msg.length + 9 + 63) >> 6) << 6);
  padded.set(msg);
  padded[msg.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(padded.length - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(padded.length - 4, bitLen >>> 0, false);
  let [h0, h1, h2, h3, h4, h5, h6, h7] = SHA256_H;
  const w = new Uint32Array(64);
  for (let off = 0; off < padded.length; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(off + i * 4, false);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + t1) >>> 0;
      d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
  }
  return [h0, h1, h2, h3, h4, h5, h6, h7].map(n => n.toString(16).padStart(8, '0')).join('');
}

const RENDERER_BEGIN = '// --- renderer begin ---';
const RENDERER_END = '// --- renderer end ---';

// Digest of the renderer block above, verified by tests and staging checks so any template edit moves the revision.
export const DOCS_TEMPLATE_HASH = 'bc6bec53249f3c87';

export function verifyRendererSourceHash(sourceText) {
  const start = sourceText.indexOf(RENDERER_BEGIN);
  const end = sourceText.indexOf(RENDERER_END, start + RENDERER_BEGIN.length);
  if (start < 0 || end < 0) return {ok: false, actual: null, expected: DOCS_TEMPLATE_HASH};
  const block = sourceText.slice(start, end + RENDERER_END.length);
  const actual = sha256Hex(block).slice(0, 16);
  return {ok: actual === DOCS_TEMPLATE_HASH, actual, expected: DOCS_TEMPLATE_HASH};
}

export function assetEtag(kind, text) {
  return `"jxl-docs-${kind}-${sha256Hex(text).slice(0, 16)}"`;
}

export function computeDocsRendererRev({templateHash = DOCS_TEMPLATE_HASH, css = DOCS_CSS, js = DOCS_JS, csp = HTML_CSP} = {}) {
  return sha256Hex(JSON.stringify([templateHash, css, js, csp])).slice(0, 16);
}

export const DOCS_CSS_ETAG = assetEtag('css', DOCS_CSS);
export const DOCS_JS_ETAG = assetEtag('js', DOCS_JS);
export const DOCS_RENDERER_REV = computeDocsRendererRev();

function matchesIfNoneMatch(headerValue, etag) {
  if (!headerValue || !etag) return false;
  const norm = value => value.trim().replace(/^W\//, '');
  const target = norm(etag);
  return headerValue.split(',').some(part => {
    const trimmed = part.trim();
    return trimmed === '*' || norm(trimmed) === target;
  });
}

// ---------------------------------------------------------------- Worker HTTP handler and caching

function defaultCache() {
  return typeof caches !== 'undefined' && caches?.default ? caches.default : null;
}

function scheduleWrite(ctx, promise) {
  const guarded = Promise.resolve(promise).catch(() => {});
  if (ctx?.waitUntil) { ctx.waitUntil(guarded); return Promise.resolve(); }
  return guarded;
}

async function fetchWithTimeout(fetcher, url, timeoutMs) {
  const init = {headers: {accept: '*/*'}};
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') init.signal = AbortSignal.timeout(timeoutMs);
  return fetcher(url, init);
}

async function notFound(request, env, url) {
  if (env?.ASSETS?.fetch) {
    try {
      const page = await env.ASSETS.fetch(new Request(new URL('/404.html', url), {method: request.method === 'HEAD' ? 'HEAD' : 'GET'}));
      if (page.ok) {
        const headers = new Headers(page.headers);
        headers.set('cache-control', 'no-cache');
        return new Response(request.method === 'HEAD' ? null : page.body, {status: 404, headers});
      }
      try { await page.body?.cancel(); } catch (_) {}
    } catch (_) {}
  }
  return new Response(request.method === 'HEAD' ? null : '<!doctype html><html lang="en"><meta charset="utf-8"><title>Page not found</title><h1>Page not found</h1></html>\n', {
    status: 404,
    headers: {'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff'},
  });
}

export function createJxlDocsHandler({
  css = DOCS_CSS,
  js = DOCS_JS,
  csp = HTML_CSP,
  templateHash = DOCS_TEMPLATE_HASH,
  renderPage = renderDocPage,
} = {}) {
  const rendererRev = computeDocsRendererRev({templateHash, css, js, csp});
  const cssEtag = assetEtag('css', css);
  const jsEtag = assetEtag('js', js);
  const isolate = {
    latest: null,
    filesByVersion: new Map(),
    pages: new Map(),
    lastBySlug: new Map(),
  };

  function rememberVersionFiles(version) {
    let store = isolate.filesByVersion.get(version);
    if (store) return store;
    store = new Map();
    isolate.filesByVersion.set(version, store);
    while (isolate.filesByVersion.size > MAX_ISOLATE_VERSIONS) {
      const oldest = isolate.filesByVersion.keys().next().value;
      isolate.filesByVersion.delete(oldest);
    }
    return store;
  }

  function rememberPage(key, value) {
    isolate.pages.delete(key);
    isolate.pages.set(key, value);
    while (isolate.pages.size > MAX_ISOLATE_PAGES) {
      const oldest = isolate.pages.keys().next().value;
      isolate.pages.delete(oldest);
    }
  }

  function reset() {
    isolate.latest = null;
    isolate.filesByVersion.clear();
    isolate.pages.clear();
    isolate.lastBySlug.clear();
  }

  async function resolveLatestVersion({fetcher, cache, ctx, now, noCache, freshMs, revalidateGapMs, timeoutMs}) {
    let held = isolate.latest;
    const cacheKey = new Request(CACHE_ORIGIN + 'latest.json');
    if (!held && cache) {
      try {
        const hit = await cache.match(cacheKey);
        if (hit?.ok) {
          const parsed = await hit.json();
          if (SEMVER_RE.test(parsed?.version || '') && Number.isFinite(parsed?.checkedAt)) held = isolate.latest = parsed;
        }
      } catch (_) {}
    }
    const age = held ? now - held.checkedAt : Infinity;
    if (held && ((!noCache && age < freshMs) || (noCache && age < revalidateGapMs))) {
      return {version: held.version, degraded: false};
    }
    const sources = [
      async () => {
        const res = await fetchWithTimeout(fetcher, NPM_DIST_TAGS, timeoutMs);
        if (!res.ok) throw new Error('npm dist-tags HTTP ' + res.status);
        return (await res.json())?.latest;
      },
      async () => {
        const res = await fetchWithTimeout(fetcher, JSDELIVR_META, timeoutMs);
        if (!res.ok) throw new Error('jsdelivr meta HTTP ' + res.status);
        return (await res.json())?.tags?.latest;
      },
    ];
    for (const probe of sources) {
      try {
        const found = await probe();
        if (typeof found === 'string' && SEMVER_RE.test(found)) {
          const record = {version: found, checkedAt: now};
          isolate.latest = record;
          if (cache) {
            await scheduleWrite(ctx, cache.put(cacheKey, new Response(JSON.stringify(record), {
              headers: {'content-type': 'application/json; charset=utf-8', 'cache-control': `public, max-age=${STALE_TTL_SECONDS}`},
            })));
          }
          return {version: found, degraded: false};
        }
      } catch (_) {}
    }
    if (held?.version) return {version: held.version, degraded: true};
    return null;
  }

  function createVersionLoader(version, {fetcher, cache, ctx, timeoutMs}) {
    const versionFiles = rememberVersionFiles(version);
    const perRequest = new Map();
    return async relPath => {
      const rel = normalizeRel(relPath);
      if (!rel) return null;
      if (perRequest.has(rel)) return perRequest.get(rel);
      if (versionFiles.has(rel)) return versionFiles.get(rel);
      const cacheKey = new Request(CACHE_ORIGIN + `v/${version}/${rel}`);
      if (cache) {
        try {
          const hit = await cache.match(cacheKey);
          if (hit?.ok) {
            const text = await hit.text();
            versionFiles.set(rel, text);
            perRequest.set(rel, text);
            return text;
          }
        } catch (_) {}
      }
      let notFoundCount = 0;
      let lastError = null;
      for (const url of [JSDELIVR_FILE(version, rel), GITHUB_FILE(version, rel)]) {
        try {
          const res = await fetchWithTimeout(fetcher, url, timeoutMs);
          if (res.ok) {
            const text = await res.text();
            versionFiles.set(rel, text);
            perRequest.set(rel, text);
            if (cache) {
              await scheduleWrite(ctx, cache.put(cacheKey, new Response(text, {
                headers: {'content-type': 'text/plain; charset=utf-8', 'cache-control': `public, max-age=${IMMUTABLE_TTL_SECONDS}, immutable`},
              })));
            }
            return text;
          }
          if (res.status === 404) notFoundCount++;
          else lastError = new Error('upstream HTTP ' + res.status);
          try { await res.body?.cancel(); } catch (_) {}
        } catch (error) {
          lastError = error;
        }
      }
      if (notFoundCount === 2) { perRequest.set(rel, null); return null; }
      throw lastError || new Error('upstream unavailable for ' + rel);
    };
  }

  function htmlHeaders({version, renderer, slug, degraded = false, stale = false}) {
    const headers = {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': degraded || stale ? 'no-store' : 'public, max-age=60, s-maxage=60, stale-while-revalidate=300, stale-if-error=86400',
      'content-security-policy': csp,
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      'x-jxl-docs-version': version,
      'x-jxl-docs-renderer': renderer,
    };
    if (!degraded && !stale && renderer === rendererRev) {
      headers.etag = `"jxl-docs-${version}-${renderer}-${slug}"`;
    }
    if (stale) headers['x-jxl-docs-stale'] = '1';
    return headers;
  }

  function staticResponse(body, contentType, etag, request) {
    const headers = {
      'content-type': contentType,
      'cache-control': 'public, max-age=60, s-maxage=60, stale-while-revalidate=86400',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      'x-jxl-docs-renderer': rendererRev,
      etag,
    };
    if (matchesIfNoneMatch(request.headers.get('if-none-match'), etag)) return new Response(null, {status: 304, headers});
    return new Response(request.method === 'HEAD' ? null : body, {status: 200, headers});
  }

  async function readStaleFallback(slug, cache) {
    const mem = isolate.lastBySlug.get(slug);
    if (mem) return mem;
    if (!cache) return null;
    try {
      const hit = await cache.match(new Request(CACHE_ORIGIN + `last/${slug}.html`));
      if (hit?.ok) {
        const html = await hit.text();
        const version = hit.headers.get('x-jxl-docs-version') || 'unknown';
        const renderer = hit.headers.get('x-jxl-docs-renderer') || 'unknown';
        const record = {html, version, renderer};
        isolate.lastBySlug.set(slug, record);
        return record;
      }
    } catch (_) {}
    return null;
  }

  async function serve(request, env, ctx, options = {}) {
    const url = new URL(request.url);
    const method = request.method.toUpperCase();
    if (method !== 'GET' && method !== 'HEAD') {
      return new Response('Method not allowed', {status: 405, headers: {allow: 'GET, HEAD', 'cache-control': 'no-store'}});
    }
    const pathname = url.pathname;
    if (pathname === '/jxl/docs') {
      return Response.redirect(url.origin + '/jxl/docs/' + url.search, 308);
    }
    if (!pathname.startsWith('/jxl/docs/')) return notFound(request, env, url);
    const tail = pathname.slice('/jxl/docs/'.length);
    if (tail === 'docs.css') return staticResponse(css, 'text/css; charset=utf-8', cssEtag, request);
    if (tail === 'docs.js') return staticResponse(js, 'text/javascript; charset=utf-8', jsEtag, request);

    let slug;
    if (tail === '' || tail === 'index.html') slug = 'index';
    else if (tail.endsWith('.html') && !tail.includes('/')) {
      slug = tail.slice(0, -'.html'.length);
      if (!SLUG_RE.test(slug)) return notFound(request, env, url);
    } else return notFound(request, env, url);

    const fetcher = options.fetcher || fetch;
    const cache = options.cache !== undefined ? options.cache : defaultCache();
    const now = (options.now || Date.now)();
    const freshMs = options.freshMs ?? FRESH_MS;
    const revalidateGapMs = options.revalidateGapMs ?? REVALIDATE_GAP_MS;
    const timeoutMs = options.timeoutMs ?? UPSTREAM_TIMEOUT_MS;
    const noCache = /\bno-cache\b/i.test(request.headers.get('pragma') || '') || /(?:^|,)\s*no-store\b/i.test(request.headers.get('cache-control') || '');

    const respondHtml = (html, version, actualRenderer, degraded, stale) => {
      const isStale = stale || actualRenderer !== rendererRev;
      const headers = htmlHeaders({version, renderer: actualRenderer, slug, degraded, stale: isStale});
      if (!degraded && !isStale && headers.etag && matchesIfNoneMatch(request.headers.get('if-none-match'), headers.etag)) {
        return new Response(null, {status: 304, headers});
      }
      return new Response(method === 'HEAD' ? null : html, {status: 200, headers});
    };

    const resolved = await resolveLatestVersion({fetcher, cache, ctx, now, noCache, freshMs, revalidateGapMs, timeoutMs});
    if (!resolved) {
      const stale = await readStaleFallback(slug, cache);
      if (stale) return respondHtml(stale.html, stale.version, stale.renderer, true, true);
      return new Response(method === 'HEAD' ? null : 'Documentation temporarily unavailable.\n', {
        status: 503,
        headers: {'content-type': 'text/plain; charset=utf-8', 'retry-after': '30', 'cache-control': 'no-store'},
      });
    }

    const {version, degraded} = resolved;
    const pageMemKey = `${rendererRev}:${version}:${slug}`;
    const pageCacheKey = new Request(CACHE_ORIGIN + `page/${rendererRev}/${version}/${slug}.html`);
    const lastCacheKey = new Request(CACHE_ORIGIN + `last/${slug}.html`);

    const memHit = isolate.pages.get(pageMemKey);
    if (memHit) return respondHtml(memHit, version, rendererRev, degraded, false);

    if (cache) {
      try {
        const hit = await cache.match(pageCacheKey);
        if (hit?.ok && hit.headers.get('x-jxl-docs-renderer') === rendererRev) {
          const html = await hit.text();
          rememberPage(pageMemKey, html);
          return respondHtml(html, version, rendererRev, degraded, false);
        }
      } catch (_) {}
    }

    try {
      const readText = createVersionLoader(version, {fetcher, cache, ctx, timeoutMs});
      const docsCtx = await createDocsContext({readText, version});
      const rendered = await renderPage(docsCtx, slug);
      if (!rendered) return notFound(request, env, url);
      rememberPage(pageMemKey, rendered.html);
      isolate.lastBySlug.set(slug, {html: rendered.html, version, renderer: rendererRev});
      if (cache) {
        const writes = Promise.all([
          cache.put(pageCacheKey, new Response(rendered.html, {
            headers: {
              'content-type': 'text/html; charset=utf-8',
              'cache-control': `public, max-age=${IMMUTABLE_TTL_SECONDS}, immutable`,
              'x-jxl-docs-version': version,
              'x-jxl-docs-renderer': rendererRev,
            },
          })),
          cache.put(lastCacheKey, new Response(rendered.html, {
            headers: {
              'content-type': 'text/html; charset=utf-8',
              'cache-control': `public, max-age=${STALE_TTL_SECONDS}`,
              'x-jxl-docs-version': version,
              'x-jxl-docs-renderer': rendererRev,
            },
          })),
        ]);
        await scheduleWrite(ctx, writes);
      }
      return respondHtml(rendered.html, version, rendererRev, degraded, false);
    } catch (_) {
      const stale = await readStaleFallback(slug, cache);
      if (stale) return respondHtml(stale.html, stale.version, stale.renderer, true, true);
      return new Response(method === 'HEAD' ? null : 'Documentation temporarily unavailable.\n', {
        status: 503,
        headers: {'content-type': 'text/plain; charset=utf-8', 'retry-after': '30', 'cache-control': 'no-store'},
      });
    }
  }

  return {rendererRev, cssEtag, jsEtag, serve, reset};
}

const defaultHandler = createJxlDocsHandler();
export const serveJxlDocs = defaultHandler.serve;
export const resetDocsRuntimeCache = defaultHandler.reset;
