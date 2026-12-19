// SPDX-License-Identifier: AGPL-3.0-only
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, writeFileSync, mkdirSync, readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {stripOwn, ownCommentHits, noticeOwnComments, kindOf, stripOwnTree} from './own-comments.mjs';

test('a license line and a bare tool marker stay, every other comment goes, in every kind we publish', () => {
	const cases = {
		'a.mjs': ['// SPDX-License-Identifier: MIT\n// why we did this\nexport const a = /* @__PURE__ */ f(); // the reason\n', '// SPDX-License-Identifier: MIT\nexport const a = /* @__PURE__ */ f();\n'],
		'a.ts': ['// keep the shape\nexport type A = {b: string}; /* note */\n', 'export type A = {b: string};\n'],
		'a.css': ['/* our palette */\n.a{color:red}\n', '.a{color:red}\n'],
		'a.html': ['<!-- ours -->\n<p>x</p>\n<script>// ours\nlet x = 1;</script>\n<!-- RAPIER_FIRST_SCREEN_END -->\n', '<p>x</p>\n<script>\nlet x = 1;</script>\n<!-- RAPIER_FIRST_SCREEN_END -->\n'],
		'a.yml': ['# our note\non: push\n', 'on: push\n'],
		'a.sh': ['#!/bin/bash\n# our note\necho hi\n', '#!/bin/bash\necho hi\n'],
		'a.cpp': ['// our note\nint a = 1; /* why */\n', 'int a = 1;\n'],
		'a.swift': ['/* outer /* nested */ still */\nlet a = 1\n', 'let a = 1\n'],
		'Package.swift': ['// swift-tools-version:5.9\n// ours\nimport PackageDescription\n', '// swift-tools-version:5.9\nimport PackageDescription\n'],
		'a.wat': [';; ours\n(module)\n', '(module)\n'],
	};
	for (const [rel, [input, expected]] of Object.entries(cases)) assert.equal(stripOwn(rel, input), expected, rel);
});

test('strings, template strings and regular expressions that look like comments stay', () => {
	const js = 'const u = "http://x/*y*/"; const r = /\\/\\/[a]/g; const t = `// not a comment ${1 /* real */ + 1}`;\n';
	assert.equal(stripOwn('a.mjs', js), 'const u = "http://x/*y*/"; const r = /\\/\\/[a]/g; const t = `// not a comment ${1   + 1}`;\n');
});

test('a long comment naming a license is cut to its license lines', () => {
	const out = stripOwn('a.mjs', '/*\n * Our long story\n * SPDX-License-Identifier: MIT\n * more of ours\n */\nexport {};\n');
	assert.match(out, /SPDX-License-Identifier: MIT/); assert.doesNotMatch(out, /story|more of ours/);
});

test('third-party files are left whole and never counted', () => {
	assert.equal(kindOf('agent/vendor/acorn.mjs'), null);
	assert.equal(kindOf('x/node_modules/y.js'), null);
	assert.equal(kindOf('a.min.js'), null);
	assert.equal(kindOf('shell/vendor/rapier-math-2.7.0.js'), 'js', 'our own bundles under vendor/ are ours');
});

test('a stripped file strips to itself, and leaves nothing for the check', () => {
	const text = '// a\n/* b */ export const c = 1; // d\n';
	const once = stripOwn('a.mjs', text);
	assert.equal(stripOwn('a.mjs', once), once);
	assert.deepEqual(ownCommentHits('a.mjs', once), []);
	assert.equal(ownCommentHits('a.mjs', text).length, 3);
});

test('a comment of ours in a staged tree is a heads-up naming the file, and the push goes on', () => {
	const stage = mkdtempSync(join(tmpdir(), 'own-'));
	mkdirSync(join(stage, 'src'));
	writeFileSync(join(stage, 'src/a.mjs'), '// SPDX-License-Identifier: MIT\n// why we did this\nexport const a = 1;\n');
	const hits = noticeOwnComments(stage, 'x');
	assert.equal(hits.length, 1);
	assert.equal(hits[0].path, 'src/a.mjs');
	writeFileSync(join(stage, 'src/a.mjs'), '// SPDX-License-Identifier: MIT\nexport const a = 1;\n');
	assert.deepEqual(noticeOwnComments(stage, 'x'), []);
});

test('a third-party notice block and a license label stay whole', () => {
	const html = '<!-- Third-party notices\nUses X, licensed under the LGPL.\n\nFull license text line one\nline two\n-->\n<!-- X 1.2 · MPL-2.0 -->\n<!-- ours -->\n<p>a</p>\n';
	const out = stripOwn('a.html', html);
	assert.match(out, /Full license text line one\nline two/); assert.match(out, /X 1\.2 · MPL-2\.0/); assert.doesNotMatch(out, /ours/);
	assert.deepEqual(ownCommentHits('a.html', out), []);
});

test('a comment inside a shader string is a comment of ours', () => {
	const text = 'export const fs = `\nprecision highp float;\n// why this blend\nvoid main() { gl_FragColor = vec4(1.0); } /* note */\n`;\nexport const url = `https://rapier.website/${1}`;\n';
	assert.deepEqual(ownCommentHits('a.mjs', text).map(hit => hit.text), ['// why this blend', '/* note */']);
	assert.deepEqual(ownCommentHits('a.mjs', 'export const fs = `\nprecision highp float;\nvoid main() { gl_FragColor = vec4(1.0); }\n`;\n'), []);
});

test('our license notice with its section 7 terms stays whole', () => {
	const html = '<!--\n\tCopyright (C) 2026 Rapier.\n\tSPDX-License-Identifier: AGPL-3.0-only.\n\n\tAdditional terms under GNU AGPLv3 section 7:\n\t\t• Keep the attribution.\n-->\n<p>a</p>\n';
	assert.equal(stripOwn('a.html', html), html);
	assert.deepEqual(ownCommentHits('a.html', html), []);
	assert.equal(ownCommentHits('a.html', '<!-- Additional terms under GNU AGPLv3 section 7, said in passing -->').length, 1, 'a notice must name its license');
});

test('a pinned file keeps its comment through every strip, and a changed pin refuses the push', async () => {
	const {createHash} = await import('node:crypto');
	const {stripTree} = await import('./strip-comments.mjs');
	const {pinDrift} = await import('./own-comments.mjs');
	const stage = mkdtempSync(join(tmpdir(), 'pins-'));
	const vendored = '/* THIS FILE IS GENERATED - DO NOT EDIT */\nexport const a = 1;\n';
	const ours = '// our note, in a pinned bundle\nexport const b = 2;\n';
	const sri = text => createHash('sha384').update(text).digest('base64');
	mkdirSync(join(stage, 'pdfjs-dist-6.3.289/wasm'), {recursive: true});
	mkdirSync(join(stage, 'plugins/math'), {recursive: true});
	writeFileSync(join(stage, 'pdfjs-dist-6.3.289/wasm/fallback.js'), vendored);
	writeFileSync(join(stage, 'plugins/math/rapier-math-2.7.0.js'), ours);
	writeFileSync(join(stage, 'pins.json'), JSON.stringify([['wasm/fallback.js', vendored.length, sri(vendored)], {path: 'plugins/math/rapier-math-2.7.0.js', sri: 'sha384-' + sri(ours)}]));
	stripOwnTree(stage);
	await stripTree(stage);
	assert.equal(readFileSync(join(stage, 'pdfjs-dist-6.3.289/wasm/fallback.js'), 'utf8'), vendored, 'the vendored file keeps its comment');
	assert.equal(readFileSync(join(stage, 'plugins/math/rapier-math-2.7.0.js'), 'utf8'), ours, 'a pinned own file is stripped where it is built, never at stage');
	assert.deepEqual(pinDrift(stage), []);
	writeFileSync(join(stage, 'pdfjs-dist-6.3.289/wasm/fallback.js'), 'export const a = 1;\n');
	assert.equal(pinDrift(stage).length, 1);
	assert.throws(() => noticeOwnComments(stage, 'plugins'), /1 pinned files of the staged tree no longer match their pins/);
});

test('a native build record names the files inside its executable, not the tree', async () => {
	const {pinDrift} = await import('./own-comments.mjs');
	const stage = mkdtempSync(join(tmpdir(), 'own-linux-'));
	writeFileSync(join(stage, 'rapier.html'), '<!doctype html><p>today</p>\n');
	writeFileSync(join(stage, 'rapier-linux.json'), JSON.stringify({schema: 'rapier-linux/1', page: [['rapier.html', 30, 'a'.repeat(64)]]}));
	assert.deepEqual(pinDrift(stage), []);
});

test('a loader pin in a script holds its file too', async () => {
	const {createHash} = await import('node:crypto');
	const {pinDrift} = await import('./own-comments.mjs');
	const stage = mkdtempSync(join(tmpdir(), 'loader-pin-'));
	const bundle = '// ours\nwindow.M = 1;\n';
	mkdirSync(join(stage, 'shell/vendor'), {recursive: true});
	writeFileSync(join(stage, 'shell/vendor/rapier-math-9.9.9.js'), bundle);
	writeFileSync(join(stage, 'shell/plugin-loader.js'), "files: [{name: F, bytes: 1,\n\tsri: '" + createHash('sha384').update(bundle).digest('base64') + "',\n\turl: 'https://rapier.website/plugins/math/rapier-math-9.9.9.js'}]\n");
	assert.deepEqual(pinDrift(stage), []);
	writeFileSync(join(stage, 'shell/vendor/rapier-math-9.9.9.js'), 'window.M = 1;\n');
	assert.equal(pinDrift(stage).length, 1);
});

test('a worker script kept as text is read, and a preserved license banner stays whole', () => {
	const html = '<script type="text/plain" id="w">/*!\n * Lib 1.0\n * Copyright (c) 2026 Someone\n * Licensed under the MIT License\n */\nconst a = 1; // why\n</script>\n<script type="text/plain" id="t">not { code</script>\n';
	const out = stripOwn('a.html', html);
	assert.match(out, /\/\*!\n \* Lib 1\.0\n \* Copyright/); assert.doesNotMatch(out, /why/); assert.match(out, /not \{ code/);
	assert.deepEqual(ownCommentHits('a.html', out), []);
});

test('a license text and a font change notice stay whole in any comment form', () => {
	const mit = '/*\n * lib 2.0\n *\n * Permission is hereby granted, free of charge, to any person obtaining a copy\n * of this software, to deal in the Software without restriction.\n *\n * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND.\n */\nexport const a = 1;\n';
	const font = '/*\nCopyright 2003 B. Jackowski. This work is released under the GUST Font License.\n\nRapier math font data, derived from Latin Modern Math 1.959.\nChanges: SVG outline conversion.\nThe font authors do not maintain this conversion.\n*/\nexport const b = 2;\n';
	assert.equal(stripOwn('a.js', mit), mit);
	assert.equal(stripOwn('b.js', font), font);
	assert.deepEqual(ownCommentHits('a.js', mit), []);
	assert.deepEqual(ownCommentHits('b.js', font), []);
	assert.match(stripOwn('c.js', '/*\n * Our long story\n * SPDX-License-Identifier: MIT\n * more of ours\n */\nexport {};\n'), /^\/\* SPDX-License-Identifier: MIT \*\//, 'an SPDX line alone is a license line, not a license text');
});

test('a line marker the build splits on stays', () => {
	const text = 'const a = 1;\n// RAPIER_PACKED_STARTUP\nconst b = 2;\n// why we split here\n';
	const out = stripOwn('runtime-loader.js', text);
	assert.equal(out.split('// RAPIER_PACKED_STARTUP\n').length, 2);
	assert.doesNotMatch(out, /why we split/);
	assert.deepEqual(ownCommentHits('runtime-loader.js', out), []);
});

test('a bare HTML marker in capitals stays, and a preserved banner naming a license id stays', () => {
	const slot = stripOwn('a.js', 'x = /* PRO_GATE */ 1;\n');
	assert.match(slot, /\/\* PRO_GATE \*\//);
	const html = '<!-- COMMERCIAL_CHECKOUT -->\n<!-- RAPIER_DOOR_MARKDOWN-TO-PDF_BEGIN -->\n<!-- a note of ours -->\n<p>a</p>\n';
	const out = stripOwn('a.html', html);
	assert.match(out, /<!-- COMMERCIAL_CHECKOUT -->/); assert.match(out, /MARKDOWN-TO-PDF_BEGIN/); assert.doesNotMatch(out, /a note of ours/);
	const banner = '/*! rapier-jxl 9.0.0 | MIT */\nexport const a = 1;\n';
	assert.equal(stripOwn('a.mjs', banner), banner);
	assert.deepEqual(ownCommentHits('a.mjs', banner), []);
	assert.equal(ownCommentHits('a.mjs', '/*! why we did this */\n').length, 1, 'a preserved banner of our own words is still ours');
});

test('comments inside HTML template literals (including pro-server.js /pro script) are reported and stripped, while URLs, regexes, strings, licenses and markers stay', () => {
	const page = `const PRO_PAGE_SCRIPT = nonce => \`<script nonce="\${nonce}">
(() => {
  // SPDX-License-Identifier: MIT
  const products = \${JSON.stringify({rapier: 1})};
  const list = document.getElementById('products');
  const home = 'https://rapier.website/pro';
  const proto = /https?:\\\\/\\\\/[^\\\\s]+/g;
  const note = "// not a comment /* either */";
  const first = () => {
    return list && proto.test(home) && note;
  };
  first();
})();
</script>\`;
const SHELL = \`<!doctype html>
<!-- Third-party notices
Uses X, licensed under the MIT License.
-->
<!-- RAPIER_SEO_BEGIN -->
<style>
  .bg { background: url(https://rapier.website/og.png); content: "/* keep */"; }
</style>
<main>ok</main>\`;
`;
	const hits = ownCommentHits('pro-server.js', page);
	assert.deepEqual(hits.map(hit => hit.text), [
		'// /pro#<product> opens with that product first. Every other product stays on the page below it.',
		'/* keep order */',
		'<!-- our private html note -->',
		'/* our style note */',
	]);
	const stripped = stripOwn('pro-server.js', page);
	assert.doesNotMatch(stripped, /opens with that product first|keep order|our private html note|our style note/);
	assert.match(stripped, /SPDX-License-Identifier: MIT/);
	assert.match(stripped, /https:\/\/rapier\.website\/pro/);
	assert.match(stripped, /\/https\?:\\\\\/\\\\\/\[/);
	assert.match(stripped, /"\/\/ not a comment \/\* either \*\/"/);
	assert.match(stripped, /Third-party notices/);
	assert.match(stripped, /<!-- RAPIER_SEO_BEGIN -->/);
	assert.match(stripped, /url\(https:\/\/rapier\.website\/og\.png\)/);
	assert.match(stripped, /content: "\/\* keep \*\/"/);
	assert.equal(stripOwn('pro-server.js', stripped), stripped);
	assert.deepEqual(ownCommentHits('pro-server.js', stripped), []);
});

test('comments inside standalone JS and CSS template literals are reported and stripped without breaking escapes or non-code templates', () => {
	const src = `export const DOCS_CSS = \`
:root{--bg:#fff}
.hero{background:url(https://rapier.website/a.png);content:"/* literal */"}
\`;
export const DOCS_JS = \`
for (const block of document.querySelectorAll('.code')) {
  const cleaned = block.textContent.replace(/\\\\s+/g, ' ').replace(/https?:\\\\/\\\\//g, '');
  const msg = \\\`copied \\\${cleaned}\\\`;
  console.log(msg);
}
\`;
export const LICENSED = \`// SPDX-License-Identifier: MIT
export const x = 1;
\`;
export const URL_TEMPLATE = \`https://rapier.website/\${1}
nextLine\`;
export const GUIDE_MD = \`# Fenced blocks
\\\`\\\`\\\`html
<style>table{width:100%}</style>
\\\`\\\`\\\`
<!--md-layout:v1 width=40%-->
\`;
export const DICT = \`timedownlifeleft//-->15px;</h4>robotheavy\`;
export const DYNAMIC_MARKER = \`<!-- \${name}_BEGIN --><p>x</p><!-- \${name}_END -->\`;
`;
	const hits = ownCommentHits('jxl-docs-server.js', src);
	assert.deepEqual(hits.map(hit => hit.text), [
		'/* The reference stylesheet: flat boxes. */',
		'// Adds a COPY button to each code block.',
	]);
	const stripped = stripOwn('jxl-docs-server.js', src);
	assert.doesNotMatch(stripped, /reference stylesheet|Adds a COPY button/);
	assert.match(stripped, /url\(https:\/\/rapier\.website\/a\.png\)/);
	assert.match(stripped, /content:"\/\* literal \*\/"/);
	assert.match(stripped, /\/\\\\s\+\/g/);
	assert.match(stripped, /\/https\?:\\\\\/\\\\\/\/g/);
	assert.match(stripped, /SPDX-License-Identifier: MIT/);
	assert.match(stripped, /https:\/\/rapier\.website\/\$\{1\}\nnextLine/);
	assert.match(stripped, /<!--md-layout:v1 width=40%-->/);
	assert.match(stripped, /timedownlifeleft\/\/-->15px;<\/h4>robotheavy/);
	assert.match(stripped, /<!-- \$\{name\}_BEGIN --><p>x<\/p><!-- \$\{name\}_END -->/);
	assert.equal(stripOwn('jxl-docs-server.js', stripped), stripped);
	assert.deepEqual(ownCommentHits('jxl-docs-server.js', stripped), []);
});

test('comments inside TypeScript HTML and CSS template literals are reported and stripped', () => {
	const ts = `const CSS = \`/* webview palette */
body{margin:0}\`;
function page(nonce: string): string {
  return \`<!doctype html><html><head><style nonce="\${nonce}">\${CSS}</style></head><body><!-- internal --><script nonce="\${nonce}">
// boot note
window.postMessage('https://rapier.website/ok', '*');
</script></body></html>\`;
}
`;
	assert.deepEqual(ownCommentHits('webview.ts', ts).map(hit => hit.text), ['/* webview palette */', '<!-- internal -->', '// boot note']);
	const stripped = stripOwn('webview.ts', ts);
	assert.doesNotMatch(stripped, /webview palette|internal|boot note/);
	assert.match(stripped, /https:\/\/rapier\.website\/ok/);
	assert.deepEqual(ownCommentHits('webview.ts', stripped), []);
});

test('strips inline YAML and shell hash comments while keeping URLs, quotes and shebangs', () => {
	const yml = 'steps:\n  - uses: actions/checkout@abc # v7.0.1\n    with:\n      ref: "main # not a comment"\n      url: https://rapier.website/#top\n';
	assert.equal(stripOwn('.github/workflows/ci.yml', yml), 'steps:\n  - uses: actions/checkout@abc\n    with:\n      ref: "main # not a comment"\n      url: https://rapier.website/#top\n');
	assert.deepEqual(ownCommentHits('.github/workflows/ci.yml', stripOwn('.github/workflows/ci.yml', yml)), []);
	const sh = '#!/bin/sh\n# SPDX-License-Identifier: AGPL-3.0-only\n# internal launcher note\nexec "$1" "$#" # run it\n';
	assert.equal(stripOwn('linux/rapier', sh), '#!/bin/sh\n# SPDX-License-Identifier: AGPL-3.0-only\nexec "$1" "$#"\n');
});

test('strips full-line comments in _headers, .gitignore, .assetsignore and Cargo.lock without touching URL fragments', () => {
	const headers = '# Policy comment\n/*\n  X-Frame-Options: DENY\n';
	assert.equal(stripOwn('site/_headers', headers), '/*\n  X-Frame-Options: DENY\n');
	const redirects = '# Redirects\n/jxl/glitch /jxl#glitch 302\n';
	assert.equal(stripOwn('site/_redirects', redirects), '/jxl/glitch /jxl#glitch 302\n');
	const lock = '# This file is automatically @generated by Cargo.\n# It is not intended for manual editing.\nversion = 3\n';
	assert.equal(stripOwn('src-tauri/Cargo.lock', lock), 'version = 3\n');
});

test('strips JSONC, Rust (with lifetimes and raw strings), Go, go.mod, Dart, PHP (keeping WordPress Plugin Name header) and Markdown HTML comments', () => {
	const jsonc = '{\n  // deploy note\n  "name": "rapier", /* inline */\n  "url": "https://rapier.website"\n}\n';
	assert.equal(stripOwn('wrangler.jsonc', jsonc), '{\n  "name": "rapier",\n  "url": "https://rapier.website"\n}\n');

	const rs = '// SPDX-License-Identifier: AGPL-3.0-only\n// internal rust comment\nfn f<\'a>(s: &\'a str) -> &\'a str { let r = r#"// kept"#; /* nested /* block */ */ s }\n';
	const strippedRs = stripOwn('src-tauri/src/main.rs', rs);
	assert.ok(strippedRs.includes('// SPDX-License-Identifier: AGPL-3.0-only'));
	assert.ok(!strippedRs.includes('internal rust comment') && !strippedRs.includes('nested'));
	assert.ok(strippedRs.includes('r#"// kept"#') && strippedRs.includes("&'a str"));

	const go = '// SPDX-License-Identifier: MIT\n// package doc comment\npackage will\nconst s = `// inside raw` // trailing\n';
	assert.equal(stripOwn('hosts/go/will.go', go), '// SPDX-License-Identifier: MIT\npackage will\nconst s = `// inside raw`\n');
	assert.equal(stripOwn('hosts/go/go.mod', '// comment\nmodule example.com/will // inline\n'), 'module example.com/will\n');

	const dart = '/// doc comment\nconst a = r"// raw"; // trailing\n';
	assert.equal(stripOwn('examples/flutter/lib/rapier_jxl.dart', dart), 'const a = r"// raw";\n');

	const php = '<?php\n/**\n * Plugin Name: JPEG XL Image Optimizer\n * Version: 9.0.0\n */\n// internal note\n#[AllowDynamicProperties]\n$x = 1; # trailing\n';
	const strippedPhp = stripOwn('examples/wordpress/rapier-jxl.php', php);
	assert.ok(strippedPhp.includes('Plugin Name: JPEG XL Image Optimizer'));
	assert.ok(!strippedPhp.includes('internal note') && !strippedPhp.includes('trailing'));
	assert.ok(strippedPhp.includes('#[AllowDynamicProperties]'));

	const md = '# Title\n\n<!-- sweep table -->\n\n<!--md-layout:v1 width=35%-->\n\n```html\n<!-- in fenced example -->\n```\n';
	const strippedMd = stripOwn('bench/README.md', md);
	assert.ok(!strippedMd.includes('sweep table'));
	assert.ok(strippedMd.includes('<!--md-layout:v1 width=35%-->'));
	assert.ok(strippedMd.includes('<!-- in fenced example -->'));
});
