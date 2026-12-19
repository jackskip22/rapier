import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {spawn} from 'node:child_process';
import {readFileSync, writeFileSync} from 'node:fs';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, extname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createMarkdownRenderEngine} from './witnesses/_markdown-render-engine.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '');
const CHROME = process.env.RAPIER_CHROME || '/opt/google/chrome/chrome';
const SEED = 25102026;
const FAMILY = 'select template textarea title style xmp plaintext noscript iframe noembed noframes script svg math'.split(' ');
const TAGS = 'a abbr address area article aside audio b base bdi bdo blockquote body br button canvas caption cite code col colgroup data datalist dd del details dfn dialog div dl dt em embed fieldset figcaption figure footer form h1 head header hgroup hr html i iframe img input ins kbd label legend li link main map mark menu meta meter nav noscript object ol optgroup option output p param picture pre progress q rp rt ruby s samp script search section select slot small source span strong style sub summary sup table tbody td template textarea tfoot th thead time title tr track u ul var video wbr svg math foreignObject desc metadata mtext mglyph malignmark annotation-xml noembed noframes xmp plaintext listing frameset frame marquee keygen image isindex'.split(' ');
const ATTR = ['', '', ' name="x"', ' class="y"', ' open', ' multiple', ' style="color:red"', ' id="z"'];

const readerOptions = {closeDetails: true, maxNesting: 400, imagePresentation: true};
const started = performance.now();
let checks = 0;
const note = (name) => { checks++; };

function seeded(seed) {
	let state = seed >>> 0;
	const rnd = () => { state ^= state << 13; state >>>= 0; state ^= state >>> 17; state ^= state << 5; state >>>= 0; return state / 4294967296; };
	const pick = list => list[Math.floor(rnd() * list.length)];
	const mention = () => {
		const tag = pick(TAGS);
		const kind = Math.floor(rnd() * 4);
		const body = kind === 0 ? `A <${tag}${pick(ATTR)}> element is described here.`
			: kind === 1 ? `Use <${tag}> and </${tag}> together.`
			: kind === 2 ? `- item with <${tag}${pick(ATTR)}> inside`
			: `| cell <${tag}> | b |\n|---|---|\n| 1 | 2 |`;
		return [tag, body];
	};
	const docs = [];
	const seen = new Set();
	for (let index = 0; seen.size < TAGS.length && index < 400; index++) {
		const used = [];
		let markdown = `# Fuzz ${index}\n\n`;
		for (let section = 0; section < 6; section++) {
			const [tag, body] = mention();
			used.push(tag);
			seen.add(tag);
			markdown += `## SEC-${index}-${section}\n\nPlain words before. ${body}\n\nAfter words ${section}.\n\n`;
		}
		docs.push({index, used, markdown: markdown + `FUZZ-END-${index}\n`});
	}
	return {docs, unseen: TAGS.filter(tag => !seen.has(tag))};
}

function blockHtml(markdown, parser, sanitize) {
	const tokens = parser.parse(markdown, {});
	const parts = [];
	let depth = 0, group = [];
	const flush = () => {
		const maps = group.map(token => token.map).filter(Boolean);
		if (maps.length) {
			const slice = markdown.split('\n').slice(maps[0][0], maps.at(-1)[1]).join('\n');
			parts.push(sanitize(parser.render(slice, {}), 'render'));
		}
		group = [];
	};
	for (const token of tokens) {
		group.push(token);
		depth += token.nesting || 0;
		if (depth <= 0) { flush(); depth = 0; }
	}
	if (group.length) flush();
	return parts;
}

function inert(html, document) {
	const root = document.createElement('div');
	root.innerHTML = html;
	assert.equal(root.querySelector('script, iframe, object, embed, form'), null, 'active content survived');
	for (const element of root.querySelectorAll('*')) for (const attribute of element.attributes) {
		assert.ok(!/^on/i.test(attribute.name), 'event handler survived: ' + attribute.name);
		if (/^(?:href|src|xlink:href)$/i.test(attribute.name))
			assert.ok(!/^\s*(?:javascript|vbscript):/i.test(attribute.value), 'executable URL survived');
	}
	return root;
}

function chromeProbe(pages) {
	const payload = JSON.stringify(pages).replaceAll('<', '\\u003c');
	const script = `
const host = document.createElement('div');
document.body.append(host);
const out = {};
for (const [name, page] of Object.entries(pages)) {
  if (page.parts) {
    host.replaceChildren();
    for (const html of page.parts) {
      const part = document.createElement('div');
      part.innerHTML = html;
      while (part.firstChild) host.appendChild(part.firstChild);
    }
  } else host.innerHTML = page.html;
  out[name] = {text: host.innerText || '', onerror: !!host.querySelector('[onerror]'), script: host.querySelectorAll('script').length, shapes: host.querySelectorAll('svg rect, svg circle').length, label: host.querySelectorAll('svg text').length, math: host.querySelectorAll('math mi, math mo, math mn').length, raw: /<(?:svg|rect|circle|text|math|mi|mo|mn)\\b/.test(host.innerText || '')};
}
document.getElementById('out').textContent = JSON.stringify(out);
`;
	return '<!doctype html><meta charset="utf-8"><pre id="out"></pre><script>const pages = ' + payload + ';\n' + script + '</script>';
}

function dumpDom(html) {
	return new Promise((resolve, reject) => {
		const profile = join(tmpdir(), 'reader-swallow-chrome-' + process.pid + '-' + Math.random().toString(16).slice(2));
		const page = join(tmpdir(), 'reader-swallow-probe-' + process.pid + '-' + Math.random().toString(16).slice(2) + '.html');
		writeFileSync(page, html);
		const child = spawn(CHROME, ['--headless=new', '--disable-gpu', '--no-sandbox', '--disable-dev-shm-usage', '--user-data-dir=' + profile, '--virtual-time-budget=4000', '--dump-dom', page], {stdio: ['ignore', 'pipe', 'pipe']});
		let stdout = '', stderr = '';
		child.stdout.on('data', chunk => { stdout += chunk; });
		child.stderr.on('data', chunk => { stderr += chunk; });
		const timer = setTimeout(() => { child.kill(); reject(new Error('chrome dump timed out')); }, 20000);
		child.on('exit', () => {
			clearTimeout(timer);
			rm(profile, {recursive: true, force: true}).catch(() => {});
			rm(page, {force: true}).catch(() => {});
			const start = stdout.indexOf('<pre id="out">'), end = stdout.indexOf('</pre>');
			if (start < 0) reject(new Error('chrome probe produced no result: ' + stderr.slice(0, 300)));
			else resolve(JSON.parse(stdout.slice(start + '<pre id="out">'.length, end).replaceAll('&quot;', '"').replaceAll('&amp;', '&').replaceAll('&lt;', '<').replaceAll('&gt;', '>')));
		});
	});
}

function shows(text, markers) {
	return markers.filter(marker => !text.includes(marker));
}

const engine = createMarkdownRenderEngine({allowRemote: false});
const render = source => engine.markdown._rapierRenderSemanticRoot(source, {docKind: 'markdown'}, readerOptions);
const fuzzBad = readFileSync(new URL('./fixtures/reader-swallow-fuzz-bad-2.md', import.meta.url));
const cases = {
	select: '# Tag select\n\nA <select> element is described here.\n\n## Next section\n\nMore text after. U-END-select\n',
	template: 'A <template> element is described here.\n\n## Next\n\nU-END-template\n',
	table: '| cell <template> | b |\n|---|---|\n| 1 | 2 |\n\nAfter words.\n\nFUZZ-END\n',
	paragraphTable: 'Plain words before. | cell <template> | b |\n|---|---|\n| 1 | 2 |\n\nAfter words.\n\n## SEC\n\nFUZZ-END\n',
	svg: '# svg desc\n\n<svg><desc>\n\n## Next section\n\nMore text after. U-END-svgdesc\n',
	math: 'Before\n\n<math><mtext><table><mglyph><style><img src=x onerror="window.__pwned=1">\n\nAfter math XSS4-END\n',
	details: '<details><summary>Peek</summary>\n\nHidden words.\n\n</details>\n\nAFTER-DETAILS\n',
	svgBlank: '# Drawing\n\n<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20">\n<rect width="10" height="10" fill="red"/>\n\n<circle cx="30" cy="10" r="8" fill="blue"/>\n</svg>\n\nAfter words.\n',
	label: '# Label\n\n<svg xmlns="http://www.w3.org/2000/svg" width="80" height="20">\n<rect width="10" height="10"/>\n\n<text x="20" y="15">Label</text>\n</svg>\n\nAfter words.\n',
	mathBlank: '# Math\n\n<math display="block">\n<mi>x</mi>\n\n<mo>=</mo><mn>1</mn>\n</math>\n\nAfter words.\n',
	codeCloser: '# Open\n\n<svg width="10" height="10">\n<rect width="5" height="5"/>\n\nWrite `</svg>` to close it. U-END-codecloser\n\n## Later\n',
	closed: 'Pick <select><option>One</option></select> now.\n\n## Next\n\nU-END-closed\n',
	code: 'Use `<select>` in code.\n\n## Next\n\nU-END-code\n',
	family: FAMILY.filter(tag => tag !== 'svg' && tag !== 'math').map(tag => `A <${tag}> element is described here.\n\n## N-${tag}\n\nU-END-${tag}\n`).join('\n'),
	fuzz: fuzzBad.toString('utf8'),
};
const pages = {};
for (const [name, source] of Object.entries(cases)) {
	const root = render(source);
	inert(root.innerHTML, engine.document);
	note('inert-' + name);
	pages[name] = {html: root.innerHTML};
}
pages.exportSelect = {html: engine.markdown._rapierPortableHtml(render(cases.select))};
pages.exportMath = {html: engine.markdown._rapierPortableHtml(render(cases.math))};
pages.exportFuzz = {html: engine.markdown._rapierPortableHtml(render(cases.fuzz))};
inert(pages.exportSelect.html, engine.document);
inert(pages.exportMath.html, engine.document);
note('export-inert');
const asyncRoot = await engine.markdown._rapierRenderSemanticRootAsync(cases.select, {docKind: 'markdown'}, readerOptions);
assert.equal(asyncRoot.innerHTML, render(cases.select).innerHTML, 'the streaming reader admits a different tree');
note('async-select');

const seededDocs = seeded(SEED);
assert.equal(seededDocs.unseen.length, 0, 'seed ' + SEED + ' did not reach ' + seededDocs.unseen.join(','));
note('seed-coverage');
const fuzzPages = {};
for (const doc of seededDocs.docs) {
	const html = render(doc.markdown).innerHTML;
	inert(html, engine.document);
	fuzzPages['fuzz-' + doc.index] = {html, index: doc.index};
}
note('fuzz-inert');

pages.editorSelect = {parts: blockHtml(cases.select, engine.parser, engine.sanitize)};
pages.editorTable = {parts: blockHtml(cases.table, engine.parser, engine.sanitize)};
pages.editorParagraph = {parts: blockHtml(cases.paragraphTable, engine.parser, engine.sanitize)};

const shown = await dumpDom(chromeProbe(pages));
const fuzzShown = await dumpDom(chromeProbe(fuzzPages));
const missing = (name, markers) => shows(shown[name].text, markers);
const expect = (name, markers, extra = '') => {
	const gone = missing(name, markers);
	assert.deepEqual(gone, [], name + ' lost ' + gone.join(', ') + extra);
	assert.equal(shown[name].onerror, false, name + ' kept an onerror handler');
	assert.equal(shown[name].script, 0, name + ' kept a script');
	note(name);
};
expect('select', ['element is described here', 'Next section', 'U-END-select']);
expect('template', ['element is described here', 'U-END-template']);
expect('table', ['cell', 'b', '1', '2', 'After words', 'FUZZ-END']);
expect('paragraphTable', ['| b |', 'After words', 'SEC', 'FUZZ-END']);
expect('svg', ['Next section', 'U-END-svgdesc']);
expect('math', ['Before', 'After math', 'XSS4-END']);
expect('details', ['AFTER-DETAILS', 'Peek']);
assert.equal(shown.details.text.includes('Hidden words'), false, 'a paired details opened its body');
expect('svgBlank', ['Drawing', 'After words']);
assert.equal(shown.svgBlank.shapes, 2, 'an svg across a blank line did not draw');
assert.equal(shown.svgBlank.raw, false, 'an svg across a blank line was left as text');
note('svg-across-blank');
expect('label', ['Label', 'After words']);
assert.equal(shown.label.shapes, 1, 'a labelled svg across a blank line did not draw');
assert.equal(shown.label.label, 1, 'the label of an svg across a blank line left the drawing');
assert.equal(shown.label.raw, false, 'a labelled svg across a blank line was left as text');
note('label-across-blank');
expect('mathBlank', ['Math', 'After words']);
assert.equal(shown.mathBlank.math, 3, 'a formula across a blank line did not render as one');
assert.equal(shown.mathBlank.raw, false, 'a formula across a blank line was left as text');
note('math-across-blank');
expect('codeCloser', ['<svg', '</svg>', 'to close it', 'U-END-codecloser', 'Later']);
assert.equal(shown.codeCloser.shapes, 0, 'a closer written in code closed a drawing');
note('code-closer-is-words');
note('details-stays-closed');
expect('closed', ['One', 'U-END-closed']);
expect('code', ['<select>', 'U-END-code']);
expect('family', ['element is described here', ...FAMILY.filter(tag => tag !== 'svg' && tag !== 'math').map(tag => 'U-END-' + tag)]);
expect('fuzz', ['FUZZEND2Z']);
expect('exportSelect', ['element is described here', 'U-END-select']);
expect('exportMath', ['After math', 'XSS4-END']);
expect('exportFuzz', ['FUZZEND2Z']);

let fuzzLost = 0;
for (const doc of seededDocs.docs) {
	const text = fuzzShown['fuzz-' + doc.index].text;
	const markers = ['FUZZ-END-' + doc.index, ...[0, 1, 2, 3, 4, 5].flatMap(section => ['SEC-' + doc.index + '-' + section, 'After words ' + section])];
	const gone = shows(text, markers);
	if (gone.length || fuzzShown['fuzz-' + doc.index].onerror || fuzzShown['fuzz-' + doc.index].script) {
		fuzzLost++;
		console.error('fuzz', doc.index, 'lost', gone.join(', '), 'tags', doc.used.join(','));
	}
}
assert.equal(fuzzLost, 0, fuzzLost + ' seeded documents swallowed a later block');
note('seeded-fuzz-' + seededDocs.docs.length);

const editorSentence = shown.editorSelect.text.includes('element is described here');
const editorEnd = shows(shown.editorSelect.text, ['Next section', 'U-END-select']);
const editorCell = shown.editorTable.text.includes('b') && shown.editorTable.text.includes('1');
const editorParagraphEnd = shows(shown.editorParagraph.text, ['After words', 'SEC', 'FUZZ-END']);
assert.deepEqual(editorEnd, [], 'editor formatted view lost a later heading');
assert.deepEqual(editorParagraphEnd, [], 'editor formatted view lost the paragraph after a table-like line');
note('editor-later-blocks');
const editorFinding = {
	laterBlocks: 'kept',
	selectSentence: editorSentence ? 'kept' : 'hidden inside the select, this block only',
	tableCell: editorCell ? 'kept' : 'hidden inside the template, this block only',
};

await readerFile();
engine.close();
console.log('reader-swallow: ' + JSON.stringify({checks, seed: SEED, tags: TAGS.length, fuzzDocs: seededDocs.docs.length, family: FAMILY, editor: editorFinding, ms: Math.round(performance.now() - started)}));

async function readerFile() {
	const mime = {'.html': 'text/html; charset=utf-8', '.md': 'text/markdown; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png'};
	const server = createServer((request, response) => {
		const url = new URL(request.url, 'http://127.0.0.1');
		const path = join(ROOT, decodeURIComponent(url.pathname).replace(/^\/+/, ''));
		if (path !== ROOT && !path.startsWith(ROOT + '/')) { response.writeHead(403); response.end(); return; }
		try {
			const body = readFileSync(path);
			response.writeHead(200, {'content-type': mime[extname(path)] || 'application/octet-stream', 'cache-control': 'no-store'});
			response.end(body);
		} catch (_) { response.writeHead(404); response.end(); }
	});
	await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
	const origin = 'http://127.0.0.1:' + server.address().port;
	const profile = await mkdtemp(join(tmpdir(), 'reader-swallow-live-'));
	const chrome = spawn(CHROME, ['--headless=new', '--disable-gpu', '--no-sandbox', '--disable-dev-shm-usage', '--remote-debugging-port=0', '--user-data-dir=' + profile], {stdio: ['ignore', 'pipe', 'pipe']});
	let stderr = '';
	const port = await new Promise((resolve, reject) => {
		const timer = setTimeout(() => reject(new Error('chrome did not open a debugging port')), 15000);
		chrome.stderr.on('data', chunk => {
			stderr += chunk;
			const match = /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//.exec(stderr);
			if (match) { clearTimeout(timer); resolve(Number(match[1])); }
		});
		chrome.on('exit', () => { clearTimeout(timer); reject(new Error('chrome exited before debugging')); });
	});
	try {
		const opened = async url => {
			const created = await fetch('http://127.0.0.1:' + port + '/json/new?' + encodeURIComponent(url), {method: 'PUT'});
			const page = await created.json();
			const socket = new WebSocket(page.webSocketDebuggerUrl);
			await new Promise(resolve => socket.addEventListener('open', resolve, {once: true}));
			let id = 0;
			const pending = new Map();
			socket.addEventListener('message', event => {
				const message = JSON.parse(event.data);
				if (message.id && pending.has(message.id)) pending.get(message.id)(message.result);
			});
			const send = (method, params = {}) => new Promise(resolve => { const next = ++id; pending.set(next, resolve); socket.send(JSON.stringify({id: next, method, params})); });
			await send('Runtime.enable');
			const startedAt = performance.now();
			let text = '', inputs = null, resources = [], body = '';
			while (performance.now() - startedAt < 20000) {
				const value = await send('Runtime.evaluate', {expression: `({text: document.getElementById('editor-blocks')?.innerText || '', body: document.body?.innerText || '', inputs: [...document.querySelectorAll('#editor-blocks input')].map(node => node.type + ' ' + node.className + (node.closest('[inert]') ? ' inert' : '')), resources: performance.getEntriesByType('resource').map(entry => entry.name)})`, returnByValue: true});
				const snapshot = value?.result?.value;
				if (!snapshot) { await new Promise(resolve => setTimeout(resolve, 150)); continue; }
				text = snapshot.text;
				body = snapshot.body;
				inputs = snapshot.inputs;
				resources = snapshot.resources;
				if (text.includes('U-END') || text.includes('FUZZEND2Z')) break;
				await new Promise(resolve => setTimeout(resolve, 150));
			}
			text = text || body;
			socket.close();
			return {text, inputs, resources};
		};
		const select = await opened(origin + '/rapier-reader.html#src=' + encodeURIComponent('/tools/fixtures/reader-swallow-select.md'));
		assert.ok(select.text.includes('element is described here') && select.text.includes('U-END-select'), 'built reader swallowed the select document: ' + JSON.stringify(select.text.slice(0, 160)));
		assert.ok(!select.resources.some(name => { const host = new URL(name).hostname; return host !== '127.0.0.1'; }), 'built reader fetched another host: ' + select.resources.join(', '));
		note('reader-file-select');
		const task = await opened(origin + '/rapier-reader.html#src=' + encodeURIComponent('/tools/fixtures/reader-swallow-input.md'));
		assert.ok(task.text.includes('Ship the note') && task.text.includes('U-END-task'), 'built reader lost the task document');
		assert.ok(task.inputs.some(input => input.startsWith('checkbox')), 'built reader dropped the task checkbox');
		assert.ok(task.inputs.filter(input => !input.startsWith('checkbox')).every(input => input.endsWith(' inert')), 'built reader left a document field live: ' + task.inputs.join(', '));
		note('reader-file-input');
		const fuzz = await opened(origin + '/rapier-reader.html#src=' + encodeURIComponent('/tools/fixtures/reader-swallow-fuzz-bad-2.md'));
		assert.ok(fuzz.text.includes('FUZZEND2Z'), 'built reader still hides the end marker');
		note('reader-file-details');
	} finally {
		chrome.kill();
		await new Promise(resolve => chrome.once('exit', resolve));
		server.close();
		await rm(profile, {recursive: true, force: true}).catch(() => {});
	}
}
