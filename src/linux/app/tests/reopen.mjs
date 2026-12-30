import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {chmod, mkdtemp, writeFile} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';

const elf = resolve(process.argv[2]), rounds = Number(process.argv[3] || 200), {chromium} = await import(process.env.WALK_PLAYWRIGHT || 'playwright-core');
const chrome = [process.env.RAPIER_CHROMIUM, '/usr/bin/google-chrome', '/usr/bin/chromium'].find(path => path && existsSync(path));
const sleep = ms => new Promise(done => setTimeout(done, ms));
const home = await mkdtemp(join(tmpdir(), 'rapier-reopen-')), port = 9471, browser = join(home, 'browser'), file = join(home, 'again.md');
await writeFile(file, '# Again\n\nStill here.\n');
await writeFile(browser, '#!/bin/sh\nexec ' + chrome + (process.getuid() === 0 ? ' --no-sandbox' : '') + ' --remote-debugging-port=' + port + ' "$@"\n'); await chmod(browser, 0o755);
const env = {...process.env, HOME: home, XDG_CONFIG_HOME: join(home, 'config'), XDG_DATA_HOME: join(home, 'data'), XDG_CACHE_HOME: join(home, 'cache'), XDG_STATE_HOME: join(home, 'state'), RAPIER_BROWSER: browser};
const children = [], launch = () => { const child = spawn(elf, [file], {stdio: 'ignore', env}); children.push(child); };
async function shown() {
	let cdp, said = 'nothing opened';
	for (const end = Date.now() + 20000; Date.now() < end; await sleep(50)) {
		try { if (!cdp?.isConnected()) cdp = await chromium.connectOverCDP('http://127.0.0.1:' + port, {timeout: 2000}); } catch { continue; }
		for (const page of cdp.contexts().flatMap(context => context.pages())) {
			const text = await page.evaluate(() => document.body?.innerText || '').catch(() => '');
			if (text.includes('Still here.')) return {cdp, page};
			const error = /ERR_[A-Z_]+/.exec(text); if (error) said = 'error page ' + error[0];
		}
	}
	return {cdp, said};
}
const bad = [];
try {
	launch();
	let now = await shown();
	assert.ok(now.page, 'the first window shows the file: ' + now.said);
	for (let round = 0; round < rounds; round++) {
		await now.page.close().catch(() => {});
		await sleep([0, 5, 10, 20, 30][round % 5]);
		launch();
		await now.cdp.close().catch(() => {});
		now = await shown();
		if (now.page) continue;
		bad.push(round + ': ' + now.said);
		await now.cdp?.close().catch(() => {});
		for (const child of children) child.kill('SIGTERM');
		await sleep(3000);
		launch();
		now = await shown();
		assert.ok(now.page, 'a fresh start after round ' + round);
	}
	await now.cdp.close().catch(() => {});
} finally { for (const child of children) child.kill('SIGTERM'); }
console.log(rounds + ' rounds, ' + bad.length + ' bad ' + JSON.stringify(bad.slice(0, 10)));
assert.equal(bad.length, 0);
process.exit(0);
