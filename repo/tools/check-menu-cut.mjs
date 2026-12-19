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
await context.grantPermissions(['clipboard-read', 'clipboard-write'], {origin});
const page = await context.newPage(), errors = [], toasts = [];
page.on('pageerror', error => errors.push(String(error.message).slice(0, 300)));
const cdp = await context.newCDPSession(page);
const tap = async (x, y) => { if (mouse) await page.mouse.click(x, y); else await page.touchscreen.tap(x, y); await page.waitForTimeout(400); };
const source = () => page.evaluate(() => rapier.document.source.read());
const load = async text => {
	await page.goto(origin + '/rapier.html'); await page.waitForFunction(() => globalThis.RapierAgentBrowser?.status().ready, null, {timeout: 60000});
	await page.setInputFiles('#file-input', {name: 'case.md', mimeType: 'text/markdown', buffer: Buffer.from(text)}); await page.waitForTimeout(2500);
	if (await page.locator('#confirm-accept').isVisible()) { await page.locator('#confirm-accept').click(); await page.waitForTimeout(1200); }
	await page.evaluate(() => { globalThis.__toasts = []; new MutationObserver(() => { for (const t of document.querySelectorAll('.toast, #toast, [role="status"]')) if (t.textContent) globalThis.__toasts.push(t.textContent.trim()); }).observe(document.body, {subtree: true, childList: true, characterData: true}); });
};
async function open(text) {
	await load(text);
	const box = await page.evaluate(() => { const r = document.querySelector('#editor-blocks p').getBoundingClientRect(); return {x: r.left + 8, y: r.top + r.height / 2}; });
	await tap(box.x, box.y);
	await page.waitForFunction(() => !!document.querySelector('#editor-blocks .block-wrapper--editing .block-edit'));
}
async function caretAtEnd() {
	await page.evaluate(() => {
		const edit = document.querySelector('#editor-blocks .block-wrapper--editing .block-edit');
		const walker = document.createTreeWalker(edit, NodeFilter.SHOW_TEXT); let last = null;
		for (let n; (n = walker.nextNode());) last = n;
		getSelection().setBaseAndExtent(last, last.length, last, last.length);
	});
}
async function select(words) {
	await page.evaluate(words => {
		const edit = document.querySelector('#editor-blocks .block-wrapper--editing .block-edit');
		const walker = document.createTreeWalker(edit, NodeFilter.SHOW_TEXT), nodes = [];
		let text = '';
		for (let node; (node = walker.nextNode());) { nodes.push([node, text.length]); text += node.data; }
		const from = text.indexOf(words), to = from + words.length;
		const at = offset => { const [node, base] = nodes.findLast(([, base]) => base <= offset); return [node, offset - base]; };
		const [a, ao] = at(from), [b, bo] = at(to);
		getSelection().setBaseAndExtent(a, ao, b, bo);
		document.dispatchEvent(new Event('selectionchange'));
	}, words);
	await page.waitForTimeout(400);
}
async function menuCut() {
	await cdp.send('Input.dispatchKeyEvent', {type: 'rawKeyDown', key: 'Unidentified', commands: ['cut']});
	await cdp.send('Input.dispatchKeyEvent', {type: 'keyUp', key: 'Unidentified'});
	await page.waitForTimeout(900);
}
const undo = async () => { await page.evaluate(() => document.querySelector('[data-action="undo"]')?.click()); await page.waitForTimeout(800); };

const text = 'Keep these words and cut that one here.\n';
for (const [name, words, compose, typed] of [
	['a long-pressed word', 'that'],
	['words across a space', 'that one'],
	['a word while the keyboard holds a typed word open', 'that', 'ok'],
	['the word the keyboard holds open', ' okay', ' okay'],
	['a word cut at once after typing', 'that', null, ' go'],
]) {
	if (only && !name.includes(only)) continue;
	await open(text);
	if (compose) {
		await caretAtEnd();
		for (let i = 1; i <= compose.length; i++) await cdp.send('Input.imeSetComposition', {text: compose.slice(0, i), selectionStart: i, selectionEnd: i});
		await page.waitForTimeout(300);
	}
	if (typed) { await caretAtEnd(); await page.keyboard.type(typed); }
	await select(words);
	const whole = text.replace(/\n$/, (compose || typed || '') + '\n');
	await menuCut();
	const after = await source(), clip = await page.evaluate(() => navigator.clipboard.readText().catch(() => null));
	const wanted = whole.replace(words, '');
	const said = await page.evaluate(() => [...new Set(globalThis.__toasts.filter(t => /cut|copied/i.test(t)))].join(' | '));
	check(name + ': the clipboard holds the words', String(clip).trim() === words.trim(), JSON.stringify(clip));
	check(name + ': the words leave the page', after === wanted, JSON.stringify(after) + (said ? ' said: ' + said : ''));
	await undo();
	const back = await source();
	check(name + ': one Undo gives them back', back === whole, JSON.stringify(back));
}
check('no page errors', errors.length === 0, errors.join(' | '));
await browser.close(); server.close();
console.log(failures.length ? failures.length + ' failed' : 'all passed');
process.exit(failures.length ? 1 : 0);
