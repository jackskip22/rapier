import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {chmod, mkdtemp, writeFile} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';

const elf = resolve(process.argv[2]), {chromium} = await import(process.env.WALK_PLAYWRIGHT || 'playwright-core');
const chrome = [process.env.RAPIER_CHROMIUM, '/usr/bin/google-chrome', '/usr/bin/chromium'].find(path => path && existsSync(path));
const sleep = ms => new Promise(done => setTimeout(done, ms));
for (let round = 0; round < 5; round++) {
	const home = await mkdtemp(join(tmpdir(), 'rapier-reload-')), port = 9400 + round, browser = join(home, 'browser'), file = join(home, 'press.md');
	await writeFile(file, '# Press\n\nA page to press on.\n');
	await writeFile(browser, '#!/bin/sh\nexec ' + chrome + (process.getuid() === 0 ? ' --no-sandbox' : '') + ' --remote-debugging-port=' + port + ' "$@"\n'); await chmod(browser, 0o755);
	const app = spawn(elf, [file], {stdio: 'ignore', env: {...process.env, HOME: home, XDG_CONFIG_HOME: join(home, 'config'), XDG_DATA_HOME: join(home, 'data'), XDG_CACHE_HOME: join(home, 'cache'), XDG_STATE_HOME: join(home, 'state'), RAPIER_BROWSER: browser}});
	let cdp, page;
	try {
		for (let i = 0; i < 600 && !page; i++) {
			try { cdp ??= await chromium.connectOverCDP('http://127.0.0.1:' + port); } catch {}
			page = cdp?.contexts().flatMap(context => context.pages()).find(one => one.url().startsWith('https://rapier.local/'));
			if (!page) await sleep(20);
		}
		assert.ok(page, 'the window opened');
		await sleep(round * 120);
		await page.reload({waitUntil: 'commit'});
		await page.waitForFunction(() => document.body?.classList.contains('rapier-first-ready') && document.body.innerText.includes('A page to press on.'), null, {timeout: 30000});
		await page.locator('#btn-overflow').click();
		await page.waitForFunction(() => document.querySelector('#settings-overlay')?.getAttribute('aria-hidden') === 'false', null, {timeout: 10000})
			.catch(() => assert.fail('round ' + round + ': the first press got no answer'));
		console.log('ok ' + round);
	} finally {
		await cdp?.close().catch(() => {});
		app.kill('SIGTERM'); await new Promise(done => app.exitCode !== null ? done() : app.once('exit', done));
	}
}
process.exit(0);
