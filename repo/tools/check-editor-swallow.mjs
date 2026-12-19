import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {readFileSync, writeFileSync} from 'node:fs';
import {rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createMarkdownRenderEngine} from './witnesses/_markdown-render-engine.mjs';
import {declarations} from './check-satellite-support.mjs';
import {_splitByTokenStream} from '../editor/source-facts.mjs';

const CHROME = process.env.RAPIER_CHROME || '/opt/google/chrome/chrome';
const readerSource = readFileSync(new URL('./check-reader-swallow.mjs', import.meta.url), 'utf8');
const take = name => {
	const match = readerSource.match(new RegExp('const ' + name + ' = ([\\s\\S]*?);\\n'));
	if (!match) throw new Error('check-reader-swallow.mjs has no ' + name);
	return Function('return (' + match[1] + ')')();
};
const SEED = 25102026;
const FAMILY = take('FAMILY');
const TAGS = take('TAGS');
const ATTR = take('ATTR');
assert.equal(take('SEED'), SEED, 'the reader swallow check moved off seed 25102026');
assert.deepEqual(FAMILY, 'select template textarea title style xmp plaintext noscript iframe noembed noframes script svg math'.split(' '));
const seededSource = readerSource.slice(readerSource.indexOf('function seeded(seed)'), readerSource.indexOf('\nfunction blockHtml'));
const seeded = new Function('TAGS', 'ATTR', seededSource + '\nreturn seeded;')(TAGS, ATTR);

const WORD = /[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*/g;
const started = performance.now();
let checks = 0;
const note = name => { checks++; };

function requiredWords(source) {
	let masked = String(source);
	for (const tag of FAMILY) masked = masked.replace(new RegExp('<' + tag + '\\b[^>]*>[\\s\\S]*?</' + tag + '\\s*>', 'gi'), ' ');
	masked = masked.replace(/<[^>]*>/g, ' ');
	return masked.match(WORD) || [];
}
function missingWords(source, visible) {
	const have = new Set(String(visible || '').match(WORD) || []);
	const gone = [], seen = new Set();
	for (const word of requiredWords(source)) {
		if (seen.has(word) || have.has(word)) { seen.add(word); continue; }
		seen.add(word);
		gone.push(word);
	}
	return gone;
}
function editorBlocks(markdown, parser) {
	const tokens = parser.parse(markdown, {});
	const blocks = [];
	let depth = 0, group = [];
	const flush = () => {
		const maps = group.map(token => token.map).filter(Boolean);
		if (maps.length) {
			const raw = markdown.split('\n').slice(maps[0][0], maps.at(-1)[1]).join('\n');
			if (raw.trim()) blocks.push(raw);
		}
		group = [];
	};
	for (const token of tokens) {
		group.push(token);
		depth += token.nesting || 0;
		if (depth <= 0) { flush(); depth = 0; }
	}
	if (group.length) flush();
	return blocks;
}
function formattedView(engine) {
	const source = readFileSync(new URL('../editor/engine.js', import.meta.url), 'utf8');
	const names = ['FOOTNOTE_DEF_RE', 'FOOTNOTE_REF_RE', 		'renderDisplayMathBlock', '_rapierRenderBlockSpecial', '_rapierRenderBlockMarkup', 'renderBlock', '_rapierFinishSanitizedBlock',
		'_rapierDrawsTrailingSpace', '_rapierRenderedHtmlWithTrailingSpace'];
	const program = declarations(source, names) + '\nObject.assign(globalThis, {' + names.join(',') + '});';
	const w = engine.window;
	w._rapierWillRenderPlate = () => null;
	w.eval(program);
	return raw => w.renderBlock(raw);
}
function inert(html, document) {
	const root = document.createElement('div');
	root.innerHTML = html;
	assert.equal(root.querySelector('script'), null, 'a script element was admitted');
	for (const element of root.querySelectorAll('*')) for (const attribute of [...element.attributes]) {
		assert.ok(!/^on/i.test(attribute.name), 'an event handler was admitted: ' + attribute.name);
		if (/^(?:href|src|xlink:href)$/i.test(attribute.name))
			assert.ok(!/^\s*(?:javascript|vbscript):/i.test(attribute.value), 'a javascript: URL was admitted');
	}
}
function chromeProbe(pages) {
	const payload = JSON.stringify(pages).replaceAll('<', '\\u003c');
	const script = `
const host = document.createElement('div');
document.body.append(host);
const out = {};
for (const [name, page] of Object.entries(pages)) {
  host.innerHTML = page.html;
  let handler = false, jsurl = false;
  for (const element of host.querySelectorAll('*')) for (const attribute of element.attributes) {
    if (/^on/i.test(attribute.name)) handler = true;
    if (/^(?:href|src|xlink:href)$/i.test(attribute.name) && /^\\s*(?:javascript|vbscript):/i.test(attribute.value)) jsurl = true;
  }
  out[name] = {text: host.innerText || '', script: host.querySelectorAll('script').length, handler, jsurl, shapes: host.querySelectorAll('svg rect, svg circle').length, label: host.querySelectorAll('svg text').length, math: host.querySelectorAll('math mi, math mo, math mn').length, raw: /<(?:svg|rect|circle|text|math|mi|mo|mn)\\b/.test(host.innerText || '')};
}
document.getElementById('out').textContent = JSON.stringify(out);
`;
	return '<!doctype html><meta charset="utf-8"><pre id="out"></pre><script>const pages = ' + payload + ';\n' + script + '</script>';
}
function dumpDom(html) {
	return new Promise((resolve, reject) => {
		const profile = join(tmpdir(), 'editor-swallow-chrome-' + process.pid + '-' + Math.random().toString(16).slice(2));
		const page = join(tmpdir(), 'editor-swallow-probe-' + process.pid + '-' + Math.random().toString(16).slice(2) + '.html');
		writeFileSync(page, html);
		const child = spawn(CHROME, ['--headless=new', '--disable-gpu', '--no-sandbox', '--disable-dev-shm-usage', '--user-data-dir=' + profile, '--virtual-time-budget=8000', '--dump-dom', page], {stdio: ['ignore', 'pipe', 'pipe']});
		let stdout = '', stderr = '';
		child.stdout.on('data', chunk => { stdout += chunk; });
		child.stderr.on('data', chunk => { stderr += chunk; });
		const timer = setTimeout(() => { child.kill(); reject(new Error('chrome dump timed out')); }, 60000);
		child.on('exit', () => {
			clearTimeout(timer);
			rm(profile, {recursive: true, force: true}).catch(() => {});
			rm(page, {force: true}).catch(() => {});
			const start = stdout.indexOf('<pre id="out">'), end = stdout.indexOf('</pre>');
			if (start < 0) reject(new Error('chrome probe produced no result: ' + stderr.slice(0, 400)));
			else resolve(JSON.parse(stdout.slice(start + '<pre id="out">'.length, end).replaceAll('&quot;', '"').replaceAll('&amp;', '&').replaceAll('&lt;', '<').replaceAll('&gt;', '>')));
		});
	});
}

const engine = createMarkdownRenderEngine({allowRemote: false});
const render = formattedView(engine);
const fixtures = [];
for (const tag of FAMILY) {
	for (const attr of ATTR) fixtures.push({id: 'sentence-' + tag + '-' + fixtures.length, raw: 'A <' + tag + attr + '> element is described here.'});
	fixtures.push({id: 'list-' + tag, raw: '- item with <' + tag + '> inside'});
	fixtures.push({id: 'table-' + tag, raw: '| cell <' + tag + '> | b |\n|---|---|\n| 1 | 2 |'});
	fixtures.push({id: 'foreign-' + tag, raw: 'Before <svg><' + tag + '> hidden words TAIL-' + tag});
}
fixtures.push({id: 'math-xss', raw: 'Before <math><mtext><table><mglyph><style><img src=x onerror="window.__pwned=1"> After math XSS4-END'});
fixtures.push({id: 'closed-select', raw: 'Pick <select><option>One</option></select> now.'});
fixtures.push({id: 'ordinary', raw: 'Hello **world** and more words.'});
fixtures.push({id: 'javascript-link', raw: 'Click <a href="javascript:alert(1)">here</a> then AFTER-JS.'});

const seededDocs = seeded(SEED);
assert.equal(seededDocs.unseen.length, 0, 'seed ' + SEED + ' did not reach ' + seededDocs.unseen.join(','));
note('seed-coverage');
const blocks = fixtures.map(fixture => ({...fixture, raw: fixture.raw}));
for (const doc of seededDocs.docs) {
	editorBlocks(doc.markdown, engine.parser).forEach((raw, index) => {
		blocks.push({id: 'seed-' + doc.index + '-' + index, raw, seed: doc.index});
	});
}
note('blocks-' + blocks.length);

const pages = {};
const svgAcrossBlank = '# Drawing\n\n<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20">\n<rect width="10" height="10" fill="red"/>\n\n<circle cx="30" cy="10" r="8" fill="blue"/>\n</svg>\n\nAfter words.\n';
const joinedView = source => {
	const split = _splitByTokenStream(source, engine.parser);
	const merged = engine.markdown._rapierMergeForeignBlocks(split, source);
	for (const block of merged) assert.equal(block.raw, source.slice(block._sourceStart, block._sourceEnd), 'a joined block is not its source');
	for (let index = 1; index < merged.length; index++) assert.ok(merged[index]._sourceStart >= merged[index - 1]._sourceEnd, 'joined blocks overlap');
	const ink = rows => rows.map(block => block.raw).join('').replace(/\s+/g, '');
	assert.equal(ink(merged), ink(split), 'a join lost or doubled source text');
	const html = merged.map(block => render(block.raw)).join('');
	inert(html, engine.document);
	return {html, blocks: merged.length};
};
pages.svgBlank = joinedView(svgAcrossBlank);
note('svg-across-blank-render');
const labelAcrossBlank = '# Label\n\n<svg xmlns="http://www.w3.org/2000/svg" width="80" height="20">\n<rect width="10" height="10"/>\n\n<text x="20" y="15">Label</text>\n</svg>\n\nAfter words.\n';
const mathAcrossBlank = '# Math\n\n<math display="block">\n<mi>x</mi>\n\n<mo>=</mo><mn>1</mn>\n</math>\n\nAfter words.\n';
const codeCloser = '# Open\n\n<svg width="10" height="10">\n<rect width="5" height="5"/>\n\nWrite `</svg>` to close it. U-END-codecloser\n\n## Later\n';
pages.labelBlank = joinedView(labelAcrossBlank);
pages.mathBlank = joinedView(mathAcrossBlank);
pages.codeCloser = joinedView(codeCloser);
assert.equal(pages.labelBlank.blocks, 3, 'a labelled svg across a blank line was not joined');
assert.equal(pages.mathBlank.blocks, 3, 'a formula across a blank line was not joined');
assert.equal(pages.codeCloser.blocks, 4, 'a closer written in code joined a drawing');
note('foreign-paragraph-join');
for (const block of blocks) {
	const html = render(block.raw);
	inert(html, engine.document);
	pages[block.id] = {html};
}
note('inert');
const ordinary = pages.ordinary.html;
assert.ok(/<strong\b/.test(ordinary), 'a plain emphasis was rewritten');
assert.ok(!/<script\b/i.test(ordinary), 'a plain paragraph grew a script');
note('ordinary-html');

const shown = await dumpDom(chromeProbe(pages));
const hidden = [];
const mentionsFamily = raw => FAMILY.some(tag => new RegExp('<' + tag + '\\b', 'i').test(raw));
for (const block of blocks) {
	const row = shown[block.id];
	assert.ok(row, 'chrome dropped ' + block.id);
	const gone = block.seed == null || mentionsFamily(block.raw) ? missingWords(block.raw, row.text) : [];
	if (block.id === 'closed-select' && !row.text.includes('One')) gone.push('One');
	if (gone.length || row.script || row.handler || row.jsurl) hidden.push({id: block.id, gone, script: row.script, handler: row.handler, jsurl: row.jsurl, raw: block.raw.slice(0, 160)});
}
if (hidden.length) {
	const byTag = {};
	for (const fail of hidden) {
		const tag = FAMILY.find(name => fail.raw.toLowerCase().includes('<' + name)) || 'other';
		byTag[tag] = (byTag[tag] || 0) + 1;
	}
	console.error('editor formatted view hid source words in ' + hidden.length + ' blocks ' + JSON.stringify(byTag));
	console.error(JSON.stringify(hidden.slice(0, 8), null, 2));
}
assert.equal(hidden.length, 0, hidden.length + ' formatted blocks hid a source word or admitted active content');
note('visible-words');
assert.ok(shown['closed-select'].text.includes('One') && shown['closed-select'].text.includes('now'), 'a closed select lost its option');
note('closed-select');
assert.ok(shown.ordinary.text.includes('Hello') && shown.ordinary.text.includes('world'), 'ordinary words were rewritten');
note('ordinary-words');
assert.equal(shown.svgBlank.shapes, 2, 'an svg across a blank line did not draw');
assert.equal(shown.svgBlank.raw, false, 'an svg across a blank line was left as text');
assert.ok(shown.svgBlank.text.includes('Drawing') && shown.svgBlank.text.includes('After words'), 'words around an svg across a blank line were lost: ' + shown.svgBlank.text.slice(0, 160));
note('svg-across-blank');
assert.equal(shown.labelBlank.shapes, 1, 'a labelled svg across a blank line did not draw');
assert.equal(shown.labelBlank.label, 1, 'the label of an svg across a blank line left the drawing');
assert.equal(shown.labelBlank.raw, false, 'a labelled svg across a blank line was left as text');
assert.ok(shown.labelBlank.text.includes('Label') && shown.labelBlank.text.includes('After words'), 'words around a labelled svg were lost: ' + shown.labelBlank.text.slice(0, 160));
note('label-across-blank');
assert.equal(shown.mathBlank.math, 3, 'a formula across a blank line did not render as one');
assert.equal(shown.mathBlank.raw, false, 'a formula across a blank line was left as text');
assert.ok(shown.mathBlank.text.includes('Math') && shown.mathBlank.text.includes('After words'), 'words around a formula were lost: ' + shown.mathBlank.text.slice(0, 160));
note('math-across-blank');
assert.equal(shown.codeCloser.shapes, 0, 'a closer written in code closed a drawing');
for (const words of ['<svg', '</svg>', 'to close it', 'U-END-codecloser', 'Later'])
	assert.ok(shown.codeCloser.text.includes(words), 'a closer written in code lost ' + words + ': ' + shown.codeCloser.text.slice(0, 160));
note('code-closer-is-words');

engine.close();
console.log('editor-swallow: ' + JSON.stringify({checks, seed: SEED, family: FAMILY, tags: TAGS.length, fixtures: fixtures.length, fuzzDocs: seededDocs.docs.length, blocks: blocks.length, ms: Math.round(performance.now() - started)}));
