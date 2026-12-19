import {createRequire} from 'node:module';
import {createServer} from 'node:http';
import {readFileSync, existsSync, statSync} from 'node:fs';
import {join, extname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
const {chromium} = createRequire('/opt/node22/lib/node_modules/')('playwright');
const args = process.argv.slice(2), mouse = args.includes('--mouse'), dark = args.includes('--dark');
const only = args.find(arg => !arg.startsWith('--'));
const repo = resolve(process.env.RAPIER_REPO || fileURLToPath(new URL('../', import.meta.url)));
const types = {'.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.css': 'text/css', '.wasm': 'application/wasm'};
const server = createServer((request, response) => {
	const path = join(repo, decodeURIComponent(new URL(request.url, 'http://x').pathname));
	if (!path.startsWith(repo) || !existsSync(path) || !statSync(path).isFile()) { response.writeHead(404); response.end(); return; }
	response.writeHead(200, {'content-type': types[extname(path)] || 'application/octet-stream'}); response.end(readFileSync(path));
});
await new Promise(ok => server.listen(0, '127.0.0.1', ok));
const origin = 'http://127.0.0.1:' + server.address().port;
const tag = (mouse ? 'desktop' : 'phone') + '-' + (dark ? 'dark' : 'light');
const failures = [];
const check = (name, ok, detail = '') => { console.log((ok ? 'ok   ' : 'FAIL ') + tag + ': ' + name + (ok ? '' : ' ' + detail)); if (!ok) failures.push(name); };
const browser = await chromium.launch({executablePath: process.env.RAPIER_CHROME || '/opt/pw-browsers/chromium', args: ['--no-sandbox']});
const context = await browser.newContext({...(mouse ? {viewport: {width: 1280, height: 800}} : {viewport: {width: 390, height: 844}, isMobile: true, hasTouch: true, deviceScaleFactor: 2}), colorScheme: dark ? 'dark' : 'light'});
const page = await context.newPage(), errors = [];
page.on('pageerror', error => errors.push(String(error.message).slice(0, 300)));
const cdp = await context.newCDPSession(page);
const tap = async (x, y) => { if (mouse) await page.mouse.click(x, y); else await page.touchscreen.tap(x, y); await page.waitForTimeout(400); };
const source = () => page.evaluate(() => rapier.document.source.read());
const load = async text => {
	await page.goto(origin + '/rapier.html'); await page.waitForFunction(() => globalThis.RapierAgentBrowser?.status().ready, null, {timeout: 60000});
	await page.setInputFiles('#file-input', {name: 'case.md', mimeType: 'text/markdown', buffer: Buffer.from(text)}); await page.waitForTimeout(2500);
	if (await page.locator('#confirm-accept').isVisible()) { await page.locator('#confirm-accept').click(); await page.waitForTimeout(1200); }
};
async function open(text, nth) {
	await load(text);
	const box = await page.evaluate(nth => { const r = (typeof nth === 'string' ? document.querySelector('#editor-blocks ' + nth) : document.querySelectorAll('#editor-blocks code')[nth]).getBoundingClientRect(); return {x: r.left + r.width / 2, y: r.top + r.height / 2}; }, nth);
	await tap(box.x, box.y);
	await page.waitForFunction(() => !!document.querySelector('#editor-blocks .block-wrapper--editing .block-edit'));
}
async function caretAfterCode(nth, skip = 0) {
	await page.evaluate(([nth, skip]) => {
		const code = typeof nth === 'string' ? document.querySelector('#editor-blocks .block-wrapper--editing .block-edit ' + nth) : document.querySelectorAll('#editor-blocks .block-wrapper--editing .block-edit code')[nth];
		if (skip) { const next = code.nextSibling; getSelection().setBaseAndExtent(next, skip, next, skip); }
		else { const node = code.lastChild; getSelection().setBaseAndExtent(node, node.length, node, node.length); }
		document.dispatchEvent(new Event('selectionchange'));
	}, [nth, skip]);
	await page.waitForTimeout(300);
}
async function type(words, compose) {
	if (compose) {
		for (const word of words.split(/(?<= )/)) {
			for (let i = 1; i <= word.length; i++) await cdp.send('Input.imeSetComposition', {text: word.slice(0, i), selectionStart: i, selectionEnd: i});
			await cdp.send('Input.insertText', {text: word});
			await page.waitForTimeout(60);
		}
	} else await page.keyboard.type(words, {delay: 30});
	await page.waitForTimeout(800);
}
async function leave() {
	await page.keyboard.press('Escape');
	await page.waitForTimeout(1200);
}
async function pressClear() {
	const selector = '#format-toolbar .fmt-btn[data-cmd="clear"]';
	let shown = await page.evaluate(s => { const el = document.querySelector(s); return !!el && el.getClientRects().length > 0 && !!el.offsetParent; }, selector);
	if (!shown && await page.evaluate(s => !!document.querySelector(s)?.closest('#format-toolbar-expanded'), selector)) {
		const r = await page.evaluate(() => { const b = document.querySelector('#fmt-btn-expand').getBoundingClientRect(); return {x: b.left + b.width / 2, y: b.top + b.height / 2}; });
		await tap(r.x, r.y);
	}
	await page.evaluate(s => document.querySelector(s)?.scrollIntoView({inline: 'center', block: 'nearest'}), selector);
	const r = await page.evaluate(s => { const b = document.querySelector(s).getBoundingClientRect(); return {x: b.left + b.width / 2, y: b.top + b.height / 2, w: b.width}; }, selector);
	if (!r.w) throw new Error('the Clear formatting control is not on screen');
	if (mouse) await page.mouse.click(r.x, r.y);
	else await page.touchscreen.tap(r.x, r.y);
	await page.waitForTimeout(500);
}
const undo = async () => { await page.evaluate(() => document.querySelector('[data-action="undo"]')?.click()); await page.waitForTimeout(800); };
const caretInCode = () => page.evaluate(() => { const n = getSelection().anchorNode; return !!(n && (n.nodeType === 1 ? n : n.parentElement)?.closest('code')); });

const welcome = '> [!NOTE]\n> A callout is a quote that starts with `[!NOTE]`, `[!TIP]` or `[!WARNING]`. Apps that don\'t know callouts show a quote.\n';
const para = 'Use `npm test`. Then go.\n';
const cases = process.env.ED3_SHOT || args.includes('--marks') ? [] : [
	['the owner\'s case: Welcome\'s callout, the period deleted, spaces typed', welcome, 2, 1, 1, '   ',
		welcome.replace('`[!WARNING]`.', '`[!WARNING]`   ')],
	['the owner\'s case, then words', welcome, 2, 1, 1, ' see',
		welcome.replace('`[!WARNING]`.', '`[!WARNING]` see')],
	['one space at a code span\'s end, then away', para, 0, 0, 0, ' ', para.replace('`npm test`.', '`npm test` .')],
	['a phone keyboard: the period deleted, a space', para, 0, 1, 1, ' ', para.replace('`npm test`.', '`npm test` '), true],
	['a phone keyboard: the period deleted, a word', para, 0, 1, 1, ' now', para.replace('`npm test`.', '`npm test` now'), true],
	['Clear at the caret after code, then words', para, 0, 0, 0, 'x', para.replace('`npm test`.', '`npm test`x.'), false, true],
	['a phone keyboard in the callout: the period deleted, spaces and a word', welcome, 2, 1, 1, '  see',
		welcome.replace('`[!WARNING]`.', '`[!WARNING]`  see'), true],
	['Clear at the caret after bold, then a letter', 'Use **npm** now.\n', 'strong', 0, 0, 'x', 'Use **npm**x now.\n', false, true],
	['Clear at the caret after italic, then a letter', 'Use *npm* now.\n', 'em', 0, 0, 'x', 'Use *npm*x now.\n', false, true],
	['Clear at the caret after a highlight, then a letter', 'Use ==npm== now.\n', 'mark', 0, 0, 'x', 'Use ==npm==x now.\n', false, true],
];
for (const [name, text, nth, skip, backs, words, wanted, compose, clear] of cases) {
	if (only && !name.includes(only)) continue;
	await open(text, nth);
	await caretAfterCode(nth, skip);
	for (let i = 0; i < backs; i++) { await page.keyboard.press('Backspace'); await page.waitForTimeout(150); }
	if (clear) await pressClear();
	const before = await source();
	await type(words, compose);
	if (typeof nth !== 'string') check(name + ': the caret is out of the code box', !await caretInCode());
	await leave();
	const after = await source();
	check(name + ": source", after === wanted, JSON.stringify(after).replace(/\u00a0/g, "<NBSP>"));
	await undo();
	const back = await source();
	check(name + ': one Undo takes the typing away', back === before || back === text, JSON.stringify(back));
}
if (args.includes('--marks')) {
	const marks = [
		['bold', '**npm**', 'strong'], ['italic', '*npm*', 'em'], ['strike', '~~npm~~', 'del, s'], ['highlight', '==npm==', 'mark'],
		['color', '<span style="color:#e5484d">npm</span>', '[data-md-color]'], ['link', '[npm](https://example.com/)', 'a[href]'],
	];
	const inputs = {
		space: {words: ' ', wanted: m => 'Use ' + m + '  now.\n'},
		word: {words: ' see', wanted: (m, name) => name === 'link' ? 'Use ' + m + ' see now.\n' : 'Use ' + m.replace('npm', 'npm see') + ' now.\n'},
		autospace: {auto: 'see', wanted: (m, name) => name === 'link' ? 'Use ' + m + ' see now.\n' : 'Use ' + m.replace('npm', 'npm see') + ' now.\n'},
		clear: {clear: true, words: ' see', wanted: m => 'Use ' + m + ' see now.\n'},
	};
	const table = [];
	for (const [name, written, selector] of marks) {
		const row = [name];
		for (const [input, how] of Object.entries(inputs)) {
			if (only && only !== name + ':' + input && only !== name) { row.push('-'); continue; }
			const text = 'Use ' + written + ' now.\n';
			await load(text);
			const box = await page.evaluate(() => { const r = document.querySelector('#editor-blocks p').getBoundingClientRect(); return {x: r.left + 8, y: r.top + r.height / 2}; });
			await tap(box.x, box.y);
			await page.waitForFunction(() => !!document.querySelector('#editor-blocks .block-wrapper--editing .block-edit'));
			const placed = await page.evaluate(sel => {
				const el = document.querySelector('#editor-blocks .block-wrapper--editing .block-edit').querySelector(sel);
				if (!el) return false;
				const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT); let last = null;
				for (let n; (n = walker.nextNode());) last = n;
				getSelection().setBaseAndExtent(last, last.length, last, last.length);
				document.dispatchEvent(new Event('selectionchange'));
				return true;
			}, selector);
			await page.waitForTimeout(300);
			if (how.clear) await pressClear();
			const before = await source();
			if (how.auto) {
				await cdp.send('Input.insertText', {text: ' '}); await page.waitForTimeout(80);
				for (let i = 1; i <= how.auto.length; i++) await cdp.send('Input.imeSetComposition', {text: how.auto.slice(0, i), selectionStart: i, selectionEnd: i});
				await cdp.send('Input.insertText', {text: how.auto}); await page.waitForTimeout(800);
			} else await type(how.words, false);
			await leave();
			const after = await source(), wanted = how.wanted(written, name);
			const ok = placed && after === wanted;
			check(name + ' ' + input, ok, JSON.stringify(after).replace(/\u00a0/g, '<NBSP>') + ' wanted ' + JSON.stringify(wanted));
			await undo();
			const back = await source();
			check(name + ' ' + input + ': one Undo', back === before || back === text, JSON.stringify(back));
			row.push(ok ? 'green' : 'RED');
		}
		table.push(row);
	}
	console.log('| mark | ' + Object.keys(inputs).join(' | ') + ' |');
	for (const row of table) console.log('| ' + row.join(' | ') + ' |');
}
if (process.env.ED3_SHOT) {
	await open(welcome, 2); await caretAfterCode(2, 1); await page.keyboard.press('Backspace'); await page.waitForTimeout(200);
	await type('   ', !mouse); await page.waitForTimeout(400);
	const box = await page.evaluate(() => { const r = document.querySelector('#editor-blocks .block-wrapper--editing').getBoundingClientRect(); return {x: 0, y: Math.max(0, r.top - 20), width: innerWidth, height: Math.min(r.height + 40, 400)}; });
	await page.screenshot({path: process.env.ED3_SHOT + '/' + tag + '.png', clip: box});
}
check('no page errors', errors.length === 0, errors.join(' | '));
await browser.close(); server.close();
console.log(failures.length ? failures.length + ' failed' : 'all passed');
process.exit(failures.length ? 1 : 0);
