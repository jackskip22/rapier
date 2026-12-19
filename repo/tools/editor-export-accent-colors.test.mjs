import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {existsSync, mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {_rapierCodeHtml} from '../editor/code-tokens.mjs';
import {createRenderStyles} from '../kit/render-styles.mjs';
import {styleText} from './style-text.mjs';
import {chromePath} from './witness.mjs';

const SAMPLE_CODE = [
	'/' + '/ Calculate Fibonacci value',
	'export function fibonacci(count) {',
	'  const active = true;',
	'  const label = "rapier";',
	'  let total = 42;',
	'  return active ? total : count;',
	'}',
].join('\n');

function resolveChromiumBinary() {
	if (process.env.RAPIER_CHROME && existsSync(process.env.RAPIER_CHROME)) return process.env.RAPIER_CHROME;
	if (existsSync('/usr/lib/chromium/chromium')) return '/usr/lib/chromium/chromium';
	return chromePath();
}

function buildExportedAccentHtml(theme, accent = '#12A594') {
	const contentCss = styleText('spec/markdown-style.css');
	const highlightCss = styleText('editor/styles/rapier-highlight.css');
	const styles = createRenderStyles({
		_rapierArtifactAccent: () => accent,
		_rapierStyleText: id => id === 'rapier-content-style' ? contentCss : id === 'rapier-highlight-style' ? highlightCss : '',
	});
	const css = styles._rapierArtifactStyles(theme, false, false);
	const codeHtml = _rapierCodeHtml(SAMPLE_CODE, 'js');
	const bodyClass = theme === 'light' ? 'light' : '';
	return '<!DOCTYPE html>\n'
		+ `<html lang="en" data-rapier-theme="${theme}" data-highlights="accent" data-invert-image-alpha="on">\n`
		+ '<head>\n<meta charset="UTF-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n'
		+ `<style>${css}</style>\n</head>\n`
		+ `<body class="${bodyClass}"><main class="rapier-page md-render" data-md-theme="${theme}">`
		+ '<h1>Exported Accent Code Palette</h1>'
		+ `<pre><code class="tok language-js">${codeHtml}</code></pre>`
		+ '</main></body>\n</html>';
}

function relativeLuminance([r, g, b]) {
	const lin = c => {
		const v = Math.max(0, Math.min(1, c / 255));
		return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
	};
	return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

async function withCdpPipe(fn) {
	const profile = mkdtempSync(join(tmpdir(), 'rapier-accent-export-'));
	const proc = spawn(resolveChromiumBinary(), [
		'--headless=new',
		'--no-sandbox',
		'--disable-gpu',
		'--disable-dev-shm-usage',
		'--hide-scrollbars',
		'--disable-field-trial-config',
		'--remote-debugging-pipe',
		'--user-data-dir=' + profile,
		'about:blank',
	], {stdio: ['ignore', 'pipe', 'pipe', 'pipe', 'pipe']});
	const toBrowser = proc.stdio[3];
	const fromBrowser = proc.stdio[4];
	let buf = '';
	let id = 0;
	const pending = new Map();
	fromBrowser.on('data', chunk => {
		buf += chunk.toString('utf8');
		let nul;
		while ((nul = buf.indexOf('\0')) >= 0) {
			const line = buf.slice(0, nul);
			buf = buf.slice(nul + 1);
			if (!line) continue;
			const msg = JSON.parse(line);
			if (msg.id && pending.has(msg.id)) {
				pending.get(msg.id)(msg);
				pending.delete(msg.id);
			}
		}
	});
	const send = (method, params = {}, sessionId) => new Promise((ok, no) => {
		const cur = ++id;
		pending.set(cur, m => m.error ? no(new Error(method + ': ' + m.error.message)) : ok(m.result));
		toBrowser.write(JSON.stringify({id: cur, method, params, ...(sessionId ? {sessionId} : {})}) + '\0');
	});
	try {
		return await fn(send);
	} finally {
		if (proc.exitCode === null) {
			const exited = new Promise(r => proc.once('exit', r));
			try { proc.kill('SIGKILL'); } catch {}
			await Promise.race([exited, new Promise(r => setTimeout(r, 2000))]);
		}
		try { rmSync(profile, {recursive: true, force: true, maxRetries: 5, retryDelay: 100}); } catch {}
	}
}

async function inspectPage(send, html, systemScheme) {
	const {targetId} = await send('Target.createTarget', {url: 'about:blank'});
	const {sessionId} = await send('Target.attachToTarget', {targetId, flatten: true});
	try {
		await send('Page.enable', {}, sessionId);
		await send('Runtime.enable', {}, sessionId);
		await send('Emulation.setDeviceMetricsOverride', {width: 820, height: 420, deviceScaleFactor: 2, mobile: false}, sessionId);
		await send('Emulation.setEmulatedMedia', {features: [{name: 'prefers-color-scheme', value: systemScheme}]}, sessionId);
		const tree = await send('Page.getFrameTree', {}, sessionId);
		await send('Page.setDocumentContent', {frameId: tree.frameTree.frame.id, html}, sessionId);
		const r = await send('Runtime.evaluate', {
			awaitPromise: true,
			returnByValue: true,
			expression: `(() => {
				const probe = sel => {
					const el = document.querySelector(sel);
					if (!el) return null;
					const cs = getComputedStyle(el);
					const cv = document.createElement('canvas');
					cv.width = 1; cv.height = 1;
					const ctx = cv.getContext('2d');
					ctx.fillStyle = cs.color;
					ctx.fillRect(0, 0, 1, 1);
					const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
					return {color: cs.color, rgb: [r, g, b]};
				};
				return {
					prefersDark: matchMedia('(prefers-color-scheme: dark)').matches,
					plain: probe('.md-render pre code'),
					keyword: probe('.tok-keyword'),
					fn: probe('.tok-function'),
					string: probe('.tok-string'),
					number: probe('.tok-number'),
					constant: probe('.tok-constant'),
					comment: probe('.tok-comment'),
				};
			})()`,
		}, sessionId);
		if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
		return r.result.value;
	} finally {
		await send('Target.closeTarget', {targetId}).catch(() => {});
	}
}

test('exported HTML with the Accent palette shows light colors on a light page when the system is dark, and dark colors on a dark page when the system is light', {timeout: 30_000}, async () => {
	const lightHtml = buildExportedAccentHtml('light');
	const darkHtml = buildExportedAccentHtml('dark');
	const systemHtml = buildExportedAccentHtml('system');

	await withCdpPipe(async send => {
		const lightOnLight = await inspectPage(send, lightHtml, 'light');
		const lightOnDark = await inspectPage(send, lightHtml, 'dark');
		const darkOnDark = await inspectPage(send, darkHtml, 'dark');
		const darkOnLight = await inspectPage(send, darkHtml, 'light');
		const systemOnLight = await inspectPage(send, systemHtml, 'light');
		const systemOnDark = await inspectPage(send, systemHtml, 'dark');

		assert.equal(lightOnDark.prefersDark, true);
		assert.equal(darkOnLight.prefersDark, false);

		for (const token of ['keyword', 'fn', 'string', 'number', 'constant', 'comment']) {
			assert.notDeepEqual(lightOnDark[token].rgb, lightOnDark.plain.rgb, `light page on dark system must color ${token} with Accent palette rather than plain text`);
			assert.notDeepEqual(darkOnLight[token].rgb, darkOnLight.plain.rgb, `dark page on light system must color ${token} with Accent palette rather than plain text`);
			assert.deepEqual(lightOnDark[token].rgb, lightOnLight[token].rgb, `light page ${token} color must match regardless of system prefers-color-scheme`);
			assert.deepEqual(darkOnLight[token].rgb, darkOnDark[token].rgb, `dark page ${token} color must match regardless of system prefers-color-scheme`);
			assert.deepEqual(systemOnLight[token].rgb, lightOnLight[token].rgb, `system page on light device ${token} must match light Accent color`);
			assert.deepEqual(systemOnDark[token].rgb, darkOnDark[token].rgb, `system page on dark device ${token} must match dark Accent color`);
			const lumLight = relativeLuminance(lightOnDark[token].rgb);
			const lumDark = relativeLuminance(darkOnLight[token].rgb);
			assert.ok(lumLight < 0.15, `light page ${token} must have dark-ink light-mode luminance (<0.15), got ${lumLight.toFixed(4)} (${lightOnDark[token].rgb})`);
			assert.ok(lumDark > 0.25 && lumDark > lumLight * 2.5, `dark page ${token} must have bright-ink dark-mode luminance (>0.25), got ${lumDark.toFixed(4)} (${darkOnLight[token].rgb})`);
		}
	});
});
