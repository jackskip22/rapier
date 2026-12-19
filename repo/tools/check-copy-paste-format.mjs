// SPDX-License-Identifier: AGPL-3.0-only
import {createRequire} from 'node:module';
import {createServer} from 'node:http';
import {readFileSync, existsSync, statSync} from 'node:fs';
import {join, extname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
const {chromium} = createRequire('/opt/node22/lib/node_modules/')('playwright');
const args = process.argv.slice(2), phone = args.includes('--phone'), dark = args.includes('--dark');
const repo = resolve(process.env.RAPIER_REPO || fileURLToPath(new URL('../', import.meta.url)));
const types = {'.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.css': 'text/css', '.wasm': 'application/wasm'};
const server = createServer((request, response) => {
	const path = join(repo, decodeURIComponent(new URL(request.url, 'http://x').pathname));
	if (!path.startsWith(repo) || !existsSync(path) || !statSync(path).isFile()) { response.writeHead(404); response.end(); return; }
	response.writeHead(200, {'content-type': types[extname(path)] || 'application/octet-stream'}); response.end(readFileSync(path));
});
await new Promise(ok => server.listen(0, '127.0.0.1', ok));
const origin = 'http://127.0.0.1:' + server.address().port;
const failures = [];
const check = (name, ok, detail = '') => { console.log((ok ? 'ok   ' : 'FAIL ') + name + (ok ? '' : ' ' + detail)); if (!ok) failures.push(name); };

const PICTURE = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEklEQVR4nGP4z8DAwMDAxMDAAAAZBgH/bP8tSwAAAABJRU5ErkJggg==';
const PASSAGE = [
	'## Formatted heading',
	'',
	'Some **bold words**, some *italic words* and [a link](https://rapier.website/).',
	'',
	'- first item',
	'- second item',
	'',
	'| Name | Value |',
	'| --- | --- |',
	'| alpha | 1 |',
	'',
	'&nbsp;',
	'',
	'```js',
	'const kept = true;',
	'```',
	'',
	'![a red square](' + PICTURE + ')',
	'',
	'1. numbered one',
	'2. numbered two',
	'',
	'- [ ] a task',
	'- [x] a done task',
	'',
	'- outer item',
	'  - inner item',
	'',
	'Marks: ~~struck~~, ==marked==, ++inserted++, `inline code` and a footnote[^1].',
	'',
	'> [!NOTE]',
	'> a callout line',
	'',
	'---',
	'',
	'# Top heading',
	'',
	'[^1]: the footnote text',
	'',
	'> a quoted line',
].join('\n');
const DOCUMENT = 'START\n\n' + PASSAGE + '\n\nEND\n';
const KINDS = [
	['heading', /^#{1,6} Formatted heading$/m],
	['bold', /(\*\*|__)bold words\1/],
	['italic', /(^|[^*_])(\*|_)italic words\2(?![*_])/],
	['link', /\[a link\]\(https:\/\/rapier\.website\/?\)/],
	['list', /^[-*+] first item$[\s\S]*^[-*+] second item$/m],
	['table', /^\|\s*Name\s*\|\s*Value\s*\|$[\s\S]*^\|\s*alpha\s*\|\s*1\s*\|$/m],
	['code', /^(```|~~~)[^\n]*\nconst kept = true;\n\1$/m],
	['picture', /!\[a red square\]\((data:image\/|[^)]+)/],
	['quote', /^> ?a quoted line$/m],
	['numbered list', /^1[.)] numbered one$[\s\S]*^2[.)] numbered two$/m],
	['task list', /^[-*+] \[ \] a task$[\s\S]*^[-*+] \[x\] a done task$/m],
	['nested list', /^[-*+] outer item\n {2,4}[-*+] inner item$/m],
	['strikethrough', /~~struck~~/],
	['highlight', /==marked==/],
	['inserted', /\+\+inserted\+\+/],
	['inline code', /`inline code`/],
	['footnote', /footnote\[\^1\][\s\S]*^\[\^1\]: the footnote text$/m],
	['callout', /^> \[!NOTE\]\n> a callout line$/m],
	['rule', /^(---|\*\*\*|___)$/m],
	['top heading', /^# Top heading$/m],
	['spacer line', /^\| alpha \| 1 \|\n\n&nbsp;\n\n```js$/m],
];

const browser = await chromium.launch({executablePath: process.env.RAPIER_CHROME || '/opt/pw-browsers/chromium', args: ['--no-sandbox']});
const context = await browser.newContext({...(phone ? {viewport: {width: 390, height: 844}, isMobile: true, hasTouch: true, deviceScaleFactor: 2} : {viewport: {width: 1280, height: 900}}), colorScheme: dark ? 'dark' : 'light'});
await context.grantPermissions(['clipboard-read', 'clipboard-write'], {origin});
const page = await context.newPage(), errors = [];
page.on('pageerror', error => errors.push(String(error.message).slice(0, 300)));
const cdp = await context.newCDPSession(page);
const source = () => page.evaluate(() => rapier.document.source.read());
async function load(text, name = 'case.md') {
	await page.goto(origin + '/rapier.html'); await page.waitForFunction(() => globalThis.RapierAgentBrowser?.status().ready, null, {timeout: 60000});
	await page.setInputFiles('#file-input', {name, mimeType: 'text/markdown', buffer: Buffer.from(text)}); await page.waitForTimeout(2500);
	if (await page.locator('#confirm-accept').isVisible()) { await page.locator('#confirm-accept').click(); await page.waitForTimeout(1200); }
	await remember();
	if (await page.evaluate(() => rapier.view.mode === 'source' && (document.getElementById('view-btn-wysiwyg')?.click(), true))) await page.waitForTimeout(1200);
}
let copied = null;
async function remember() {
	await page.evaluate(() => window.addEventListener('copy', event => { globalThis.__copied = {html: event.clipboardData.getData('text/html'), markdown: event.clipboardData.getData('text/markdown'), plain: event.clipboardData.getData('text/plain')}; }));
}
async function keep() { copied = await page.evaluate(() => globalThis.__copied || null); }
async function chord(letter, command) {
	const code = 'Key' + letter.toUpperCase(), keyCode = letter.toUpperCase().charCodeAt(0);
	await cdp.send('Input.dispatchKeyEvent', {type: 'rawKeyDown', key: letter, code, windowsVirtualKeyCode: keyCode, modifiers: 2, commands: [command]});
	await cdp.send('Input.dispatchKeyEvent', {type: 'keyUp', key: letter, code, windowsVirtualKeyCode: keyCode, modifiers: 2});
	await page.waitForTimeout(1500);
	if (command === 'copy') await keep();
}
async function selectPassage() {
	await page.evaluate(() => {
		const blocks = [...document.querySelectorAll('#editor-blocks .block-wrapper')];
		const first = blocks.find(b => /Formatted heading/.test(b.textContent)), last = blocks.find(b => /a quoted line/.test(b.textContent));
		const range = document.createRange();
		range.setStart(first, 0); range.setEnd(last, last.childNodes.length);
		getSelection().removeAllRanges(); getSelection().addRange(range);
		document.dispatchEvent(new Event('selectionchange'));
	});
	await page.waitForTimeout(400);
}
async function caretAfter(word) {
	await page.evaluate(() => { for (const close of document.querySelectorAll('#toast-root .toast__close')) close.click(); });
	await page.evaluate(word => [...document.querySelectorAll('#editor-blocks .block-wrapper')].find(b => b.textContent.trim() === word).scrollIntoView({block: 'center'}), word);
	await page.waitForTimeout(500);
	const point = () => page.evaluate(word => {
		const block = [...document.querySelectorAll('#editor-blocks .block-wrapper')].find(b => b.textContent.trim() === word);
		const r = block.getBoundingClientRect(); return {x: r.left + Math.min(r.width - 4, 200), y: r.top + r.height / 2};
	}, word);
	let box = await point();
	if (phone) await page.touchscreen.tap(box.x, box.y); else await page.mouse.click(box.x, box.y);
	for (let tries = 0; tries < 3 && !await page.evaluate(word => document.querySelector('#editor-blocks .block-wrapper--editing .block-edit')?.textContent.trim() === word, word); tries++) {
		await page.waitForTimeout(600);
		box = await point();
		if (phone) await page.touchscreen.tap(box.x, box.y); else await page.mouse.click(box.x, box.y);
	}
	await page.waitForFunction(word => document.querySelector('#editor-blocks .block-wrapper--editing .block-edit')?.textContent.trim() === word, word, {timeout: 8000})
		.catch(async error => { console.log(JSON.stringify(box), await page.evaluate(({x, y}) => document.elementsFromPoint(x, y).slice(0, 4).map(e => e.id || e.className).join(' < ') + ' :: ' + rapier.view.mode + ' :: ' + [...document.querySelectorAll('#toast-root .toast')].map(t => t.textContent).join(' | '), box)); throw error; });
	await page.evaluate(() => {
		const edit = document.querySelector('#editor-blocks .block-wrapper--editing .block-edit');
		const walker = document.createTreeWalker(edit, NodeFilter.SHOW_TEXT); let last = null;
		for (let n; (n = walker.nextNode());) last = n;
		getSelection().setBaseAndExtent(last, last.length, last, last.length);
	});
	await page.keyboard.press('Enter');
	await page.waitForTimeout(400);
}
function judge(label, text) {
	for (const [kind, pattern] of KINDS) check(label + ': ' + kind, pattern.test(text), JSON.stringify(text.slice(0, 600)));
	check(label + ': the same Markdown', text.includes(PASSAGE), JSON.stringify(text.slice(0, 1200)));
}
const after = (text, mark) => text.slice(text.lastIndexOf(mark) + mark.length);

await load(DOCUMENT);
await selectPassage();
await chord('c', 'copy');
const flavors = await page.evaluate(async () => { try { const items = await navigator.clipboard.read(); return items.flatMap(item => item.types); } catch (error) { return ['read failed: ' + error.message]; } });
console.log('clipboard after copy: ' + flavors.join(', '));
await caretAfter('END');
await chord('v', 'paste');
judge('same document', after(await source(), 'END'));

await load('OTHER\n', 'other.md');
await caretAfter('OTHER');
await chord('v', 'paste');
judge('another document', after(await source(), 'OTHER'));

await load(DOCUMENT);
await selectPassage();
await chord('c', 'copy');
await page.evaluate(() => document.getElementById('view-btn-source')?.click());
await page.waitForFunction(() => document.getElementById('source-mode')?.hidden === false, null, {timeout: 10000}).catch(() => {});
const sourceBox = await page.evaluate(() => { const ta = document.querySelector('#source-textarea'); if (!ta) return null; ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); return ta.id || ta.className; });
check('the source view opens', !!sourceBox, String(sourceBox));
if (sourceBox) {
	await chord('v', 'paste');
	judge('into the source view', after(await source(), 'END'));
	await page.evaluate(() => { const ta = document.querySelector('#source-textarea'); const at = ta.value.indexOf('## Formatted heading'), end = ta.value.indexOf('> a quoted line') + '> a quoted line'.length; ta.focus(); ta.setSelectionRange(at, end); });
	await chord('c', 'copy');
	await load('THIRD\n', 'third.md');
	await caretAfter('THIRD');
	await chord('v', 'paste');
	judge('from the source view', after(await source(), 'THIRD'));
}
await load(DOCUMENT);
await caretAfter('START');
await chord('a', 'selectAll');
await chord('c', 'copy');
console.log('clipboard after select all: ' + (await page.evaluate(async () => { try { return (await navigator.clipboard.read()).flatMap(i => i.types).join(', '); } catch (e) { return e.message; } })));
await load('FOURTH\n', 'fourth.md');
await caretAfter('FOURTH');
await chord('v', 'paste');
judge('whole document', after(await source(), 'FOURTH'));

await load(DOCUMENT);
await page.evaluate(() => {
	const p = [...document.querySelectorAll('#editor-blocks .block-wrapper')].find(b => /bold words/.test(b.textContent));
	const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT), nodes = []; let text = '';
	for (let n; (n = walker.nextNode());) { nodes.push([n, text.length]); text += n.data; }
	const at = offset => { const [n, base] = nodes.findLast(([, base]) => base <= offset); return [n, offset - base]; };
	const [a, ao] = at(text.indexOf('bold words')), [b, bo] = at(text.indexOf('a link') + 'a link'.length);
	getSelection().setBaseAndExtent(a, ao, b, bo);
	document.dispatchEvent(new Event('selectionchange'));
});
await page.waitForTimeout(400);
await chord('c', 'copy');
await load('FIFTH\n', 'fifth.md');
await caretAfter('FIFTH');
await chord('v', 'paste');
{
	const text = after(await source(), 'FIFTH');
	for (const [kind, pattern] of KINDS.filter(([kind]) => ['bold', 'italic', 'link'].includes(kind))) check('part of a paragraph: ' + kind, pattern.test(text), JSON.stringify(text.slice(0, 300)));
}
async function paste(text) {
	await page.evaluate(text => {
		const clipboard = new DataTransfer();
		clipboard.setData('text/plain', text);
		(document.activeElement || document.body).dispatchEvent(new ClipboardEvent('paste', {bubbles: true, cancelable: true, clipboardData: clipboard}));
	}, text);
	await page.waitForTimeout(1200);
}
async function androidPaste() {
	await page.evaluate(({html, plain}) => {
		const clipboard = new DataTransfer();
		clipboard.setData(html ? 'text/html' : 'text/plain', html || plain);
		(document.activeElement || document.body).dispatchEvent(new ClipboardEvent('paste', {bubbles: true, cancelable: true, clipboardData: clipboard}));
	}, copied);
	await page.waitForTimeout(1500);
}
await load(DOCUMENT);
await selectPassage();
await chord('c', 'copy');
await load('SIXTH\n', 'sixth.md');
await caretAfter('SIXTH');
await androidPaste();
judge('Android, rendered view', after(await source(), 'SIXTH'));
await load(DOCUMENT);
await page.evaluate(() => document.getElementById('view-btn-source')?.click());
await page.waitForFunction(() => document.getElementById('source-mode')?.hidden === false, null, {timeout: 10000}).catch(() => {});
await page.evaluate(() => { const ta = document.querySelector('#source-textarea'); const at = ta.value.indexOf('## Formatted heading'), end = ta.value.indexOf('> a quoted line') + '> a quoted line'.length; ta.focus(); ta.setSelectionRange(at, end); });
await chord('c', 'copy');
await load('SEVENTH\n', 'seventh.md');
await caretAfter('SEVENTH');
await androidPaste();
judge('Android, from the source view', after(await source(), 'SEVENTH'));
async function selectInOpen(from, to) {
	await page.evaluate(([from, to]) => {
		const edit = document.querySelector('#editor-blocks .block-wrapper--editing .block-edit');
		const walker = document.createTreeWalker(edit, NodeFilter.SHOW_TEXT), nodes = []; let text = '';
		for (let n; (n = walker.nextNode());) { nodes.push([n, text.length]); text += n.data; }
		const at = offset => { const [n, base] = nodes.findLast(([, base]) => base <= offset); return [n, offset - base]; };
		const [a, ao] = at(text.indexOf(from)), [b, bo] = at(text.indexOf(to) + to.length);
		getSelection().setBaseAndExtent(a, ao, b, bo);
		document.dispatchEvent(new Event('selectionchange'));
	}, [from, to]);
	await page.waitForTimeout(400);
	const chosen = await page.evaluate(() => getSelection().toString());
	check('selected ' + from + ' … ' + to, chosen.trim().startsWith(from) && chosen.trim().endsWith(to), JSON.stringify(chosen));
}
async function open(word) {
	const box = await page.evaluate(word => {
		const block = [...document.querySelectorAll('#editor-blocks .block-wrapper')].find(b => b.textContent.includes(word));
		const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT); let node;
		while ((node = walker.nextNode()) && !node.data.includes(word));
		block.scrollIntoView({block: 'center'});
		const range = document.createRange(), at = node.data.indexOf(word); range.setStart(node, at); range.setEnd(node, at + 1);
		const r = range.getBoundingClientRect(); return {x: r.left + r.width / 2, y: r.top + r.height / 2};
	}, word);
	if (phone) await page.touchscreen.tap(box.x, box.y); else await page.mouse.click(box.x, box.y);
	await page.waitForFunction(word => document.querySelector('#editor-blocks .block-wrapper--editing .block-edit')?.textContent.includes(word), word, {timeout: 8000});
	await page.waitForTimeout(400);
}
for (const [label, paste] of [['open paragraph', () => chord('v', 'paste')], ['Android, open paragraph', androidPaste]]) {
	await load(DOCUMENT);
	await open('bold words');
	await selectInOpen('Some', 'a link');
	await chord('c', 'copy');
	check(label + ': copied', /\*\*bold words\*\*/.test(copied?.markdown || ''), JSON.stringify(copied).slice(0, 300));
	await caretAfter('END');
	await paste();
	const text = after(await source(), 'END');
	for (const [kind, pattern] of KINDS.filter(([kind]) => ['bold', 'italic', 'link'].includes(kind))) check(label + ': ' + kind, pattern.test(text), JSON.stringify(text.slice(0, 300)));
}
for (const [kind, word, from, to] of [['heading', 'Formatted heading', 'Formatted', 'heading'], ['list', 'first item', 'first', 'item'], ['quote', 'a quoted line', 'a quoted', 'line']]) {
	await load(DOCUMENT);
	await open(word);
	await selectInOpen(from, to);
	await chord('c', 'copy');
	await caretAfter('END');
	await chord('v', 'paste');
	const text = after(await source(), 'END');
	check('open ' + kind + ' copied', text.includes(from), JSON.stringify(text.slice(0, 300)));
}
{
	const filler = Array.from({length: 400}, (_, i) => 'Filler paragraph ' + i + ' with **bold** words.').join('\n\n');
	const long = '# Long heading\n\n- [ ] a task\n  - inner item\n\n' + filler + '\n\n![far picture][far]\n\n> [!NOTE]\n> a callout line\n\n[far]: ' + PICTURE + '\n';
	await load(long, 'long.md');
	await open('Long heading');
	await chord('a', 'selectAll');
	await chord('c', 'copy');
	check('long document: the copy has HTML', !!copied?.html, JSON.stringify(copied).slice(0, 200));
	check('long document: the copy has the last block', /> \[!NOTE\]\n> a callout line/.test(copied?.markdown || ''), JSON.stringify((copied?.markdown || '').slice(-300)));
	await load('EIGHTH\n', 'eighth.md');
	await caretAfter('EIGHTH');
	await androidPaste();
	const text = after(await source(), 'EIGHTH');
	check('long document, Android: the same Markdown', text.includes(long.trim().replace(/\n\n\[far\]:[^\n]*$/, '')) && text.includes('[far]: data:image/png'), JSON.stringify(text.slice(0, 300) + ' ... ' + text.slice(-500)));
}
for (const [label, fill] of [['typed', async () => { await page.keyboard.type('Second line'); }], ['pasted', async () => { await paste('Second line'); }]]) {
	await load('Above\n', 'gap.md');
	await caretAfter('Above');
	await paste('First line\n');
	await fill();
	await page.evaluate(() => document.activeElement?.blur());
	await page.waitForTimeout(800);
	const text = await source();
	check('a line ' + label + ' after a pasted line break stays its own paragraph', /First line\r?\n[ \t]*\r?\nSecond line/.test(text), JSON.stringify(text));
	await page.evaluate(() => document.getElementById('editor-blocks').focus());
	await page.keyboard.press('Control+z'); await page.waitForTimeout(1000);
	const undone = await source();
	await page.keyboard.press('Control+y'); await page.waitForTimeout(1000);
	const redone = await source();
	check('Undo and Redo of the ' + label + ' line', !undone.includes('Second line') && redone === text &&
		await page.evaluate(() => rapier.document.blocks.some(block => block.raw === 'Second line')), JSON.stringify([undone, redone]));
}
check('no page errors', errors.length === 0, errors.join(' | '));
await browser.close(); server.close();
console.log(failures.length ? 'FAILED ' + failures.length : 'PASSED');
process.exit(failures.length ? 1 : 0);
