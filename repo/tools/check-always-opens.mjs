import {readFileSync, mkdtempSync, writeFileSync, rmSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {join, resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';

const args = process.argv.slice(2);
const repo = resolve(args.find(arg => !arg.startsWith('--') && args[args.indexOf(arg) - 1] !== '--chrome') || '.');
const chromeAt = args.indexOf('--chrome');
const executablePath = chromeAt >= 0 ? args[chromeAt + 1] : process.env.RAPIER_CHROME || undefined;
const requestedJobs = Number(process.env.RAPIER_CHECK_JOBS || 2);
if (!Number.isSafeInteger(requestedJobs) || requestedJobs < 1 || requestedJobs > 8) throw new Error('RAPIER_CHECK_JOBS must be an integer from 1 to 8');
const jobs = Math.min(2, requestedJobs);
const {chromium} = await import(process.env.PLAYWRIGHT_MODULE || 'playwright').catch(() => import('/opt/node22/lib/node_modules/playwright/index.mjs'));
const {wrap, carry} = await import(pathToFileURL(join(repo, 'skills/rapier-html/wrap.mjs')).href);

const carried = readFileSync(join(repo, 'dist/chatgpt/rapier.html'), 'utf8');
const site = readFileSync(join(repo, 'rapier.html'), 'utf8');
const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 60"><metadata id="rapier-draw">{}</metadata><rect width="50" height="40"/></svg>';
const text = '# Always opens\n\nEvery word stays: <exact> & "quoted" \\ back\\slash, $e^{i\\pi}+1=0$.\n\n```mermaid\nsequenceDiagram\n  A->>B: hi\n```\n\n' +
	'![drawing](data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64') + ')\n';
const dir = mkdtempSync(join(tmpdir(), 'rapier-always-opens-'));
const write = (name, html) => { const path = join(dir, name); writeFileSync(path, html); return pathToFileURL(path).href; };
const variants = {
	site: write('rapier.html', site),
	base: write('base.rapier.html', wrap(carry(carried, []), text, 'always.md')),
	draw: write('draw.rapier.html', wrap(carry(carried, ['drawing']), text, 'always.md')),
	math: write('math.rapier.html', wrap(carry(carried, ['math']), text, 'always.md')),
	mermaid: write('mermaid.rapier.html', wrap(carry(carried, ['mermaid']), text, 'always.md')),
	all: write('all.rapier.html', wrap(carry(carried, ['drawing', 'math', 'mermaid']), text, 'always.md')),
};
const allHtml = readFileSync(new URL(variants.all), 'utf8');
const damage = (html, id) => {
	const open = html.indexOf('<script type="application/rapier-runtime" id="' + id + '">');
	if (open < 0) throw new Error('no ' + id + ' in the page');
	const body = html.indexOf('*/\n', open) + 3, end = html.indexOf('\n/* RAPIER_VENDOR_GROUP_END */', body);
	const middle = body + Math.floor((end - body) / 2);
	return html.slice(0, middle) + html.slice(middle + 4000);
};
const unslotted = allHtml.replace(/("id":"letters"[^\]]*?"files":\[)/, '$1{"id":"rapier-letters-unknown","name":"unknown.json","version":"x","bytes":1,"sri":"x"},');
const faults = {
	'damaged letters': write('damaged-letters.rapier.html', damage(allHtml, 'rapier-plugin-letters')),
	'damaged math': write('damaged-math.rapier.html', damage(allHtml, 'rapier-plugin-math')),
	'unknown letter set': write('unknown-letters.rapier.html', unslotted),
};
const program = write('damaged-editor.rapier.html', damage(allHtml, 'rapier-editor-runtime'));
const steps = ['host', 'personal', 'lease', 'recovery', 'launch', 'platform', 'embed', 'share', 'shortcut', 'restore'];
const storage = `(() => {
	const no = () => { throw new DOMException('drill', 'SecurityError'); };
	try { Object.defineProperty(window, 'indexedDB', {get: no}); } catch (_) {}
	try { Object.defineProperty(window, 'localStorage', {get: no}); } catch (_) {}
	try { Object.defineProperty(window, 'sessionStorage', {get: no}); } catch (_) {}
})();`;

const browser = await chromium.launch({executablePath, headless: true, args: ['--no-sandbox']});
const refusals = [], passes = [];
async function opens(label, url, {init, expectPlain = false} = {}) {
	const context = await browser.newContext({viewport: {width: 412, height: 900}, acceptDownloads: true});
	const page = await context.newPage();
	if (init) await page.addInitScript(init);
	try {
		await page.goto(url);
		if (expectPlain) {
			await page.waitForSelector('#rapier-plain-editor textarea', {timeout: 30000});
			const value = await page.$eval('#rapier-plain-editor textarea', area => area.value);
			if (value !== text) throw new Error('the plain editor does not hold the exact document');
			const [download] = await Promise.all([page.waitForEvent('download', {timeout: 10000}),
				page.click('#rapier-plain-editor button:text-is("Save")')]);
			const saved = readFileSync(await download.path(), 'utf8');
			if (saved !== text) throw new Error('Save did not write the exact document');
		} else {
			await page.waitForFunction(() => document.querySelectorAll('#editor-blocks .block-wrapper').length > 0 || document.body.classList.contains('rapier-boot-failed'), null, {timeout: 45000});
			if (await page.evaluate(() => document.body.classList.contains('rapier-boot-failed')))
				throw new Error('Rapier could not start: ' + await page.evaluate(() => document.getElementById('rapier-boot-failure-detail')?.textContent || ''));
		}
		passes.push(label);
	} catch (error) {
		refusals.push(label + ': ' + String(error.message || error).split('\n')[0]);
	} finally { await context.close(); }
}
const cases = [
	...Object.entries(variants).map(([name, url]) => ['opens: ' + name, url]),
	...Object.entries(faults).map(([name, url]) => ['opens with ' + name, url]),
	...steps.map(step => ['opens when ' + step + ' fails', variants.all,
		{init: `globalThis.RapierBootFaults = {${JSON.stringify(step)}: () => Promise.reject(new Error('drill'))};`}]),
	['opens when browser storage throws', variants.all, {init: storage}],
	['opens the document as plain text when the editor is damaged', program, {expectPlain: true}],
];
let next = 0;
await Promise.all(Array.from({length: jobs}, async () => {
	for (;;) { const at = next++; if (at >= cases.length) return; await opens(...cases[at]); }
}));
await browser.close();
rmSync(dir, {recursive: true, force: true});
for (const label of passes) console.log('ok   ' + label);
for (const label of refusals) console.log('FAIL ' + label);
if (refusals.length) { console.error('refused: Rapier did not open in ' + refusals.length + ' case(s)'); process.exit(1); }
const expose = spawnSync(process.execPath, [join(repo, 'tools/check-expose-gc.mjs'), repo], {stdio: 'inherit'});
if (expose.status) process.exit(expose.status || 1);
console.log('Rapier opened in all ' + passes.length + ' cases');
