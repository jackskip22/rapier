import {spawn} from 'node:child_process';
import {createServer} from 'node:http';
import {mkdtemp, writeFile, rm} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const readerPath = resolve(process.argv[2] || join(root, 'rapier-reader.html'));
const chrome = process.env.RAPIER_CHROME || '/opt/pw-browsers/chrome-for-testing-154.0.8037.57/chrome-linux64/chrome';
const VOICE = `# ภาษาไทย ทดสอบการตัดคำ

## हिन्दी परीक्षण

क्षत्रिय श्रृंखला द्वारा प्रस्तुत अनुच्छेद।

## עברית

בְּרֵאשִׁית בָּרָא אֱלֹהִים אֵת הַשָּׁמַיִם וְאֵת הָאָרֶץ.

<ruby>漢<rt>かん</rt>字<rt>じ</rt></ruby>を読む。

<ruby>漢<rp>(</rp><rt>かん</rt><rp>)</rp>字<rp>(</rp><rt>じ</rt><rp>)</rp></ruby>を読む。

<div lang="he">English letters stay Hebrew.</div>

VOICE-END
`;
const DOCUMENT_LANG = `---
lang: de
---

Hello from the document.

ภาษาไทยในเอกสาร
`;
const MEDIA = `# Remote media

<video src="https://example.org/v.mp4" controls></video>

<audio src="https://example.org/a.mp3" controls autoplay></audio>

<video controls><source src="https://example.org/s.webm"><track src="https://example.org/t.vtt" default></video>

<video src="clip.mp4" controls></video>

MEDIA-END
`;

const checks = [];
const check = (name, ok, detail) => { checks.push({name, ok: !!ok, detail}); console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail == null ? '' : ' ' + JSON.stringify(detail))); };

function listen() {
	return new Promise(ok => {
		const server = createServer((req, res) => {
			const path = new URL(req.url, 'http://127.0.0.1').pathname;
			if (path === '/rapier-reader.html') {
				res.writeHead(200, {'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store'});
				res.end(readerHtml);
				return;
			}
			res.writeHead(404, {'content-type': 'text/plain; charset=utf-8'});
			res.end('not found');
		});
		server.listen(0, '127.0.0.1', () => ok(server));
	});
}

let readerHtml;
const cdp = {id: 0, pending: new Map(), requests: [], exceptions: []};

function send(ws, method, params = {}, sessionId) {
	const id = ++cdp.id;
	return new Promise((ok, fail) => {
		cdp.pending.set(id, message => {
			cdp.pending.delete(id);
			if (message.error) fail(new Error(method + ': ' + JSON.stringify(message.error)));
			else ok(message.result || {});
		});
		const packet = {id, method, params};
		if (sessionId) packet.sessionId = sessionId;
		ws.send(JSON.stringify(packet));
	});
}

async function chromeReady(port) {
	for (let attempt = 0; attempt < 80; attempt++) {
		try {
			const response = await fetch('http://127.0.0.1:' + port + '/json/version');
			if (response.ok) return response.json();
		} catch (_) {}
		await new Promise(ok => setTimeout(ok, 50));
	}
	throw new Error('Chrome did not open a debugging port');
}

async function evaluate(ws, sessionId, expression) {
	const result = await send(ws, 'Runtime.evaluate', {expression, awaitPromise: true, returnByValue: true}, sessionId);
	if (result.exceptionDetails) throw new Error(result.exceptionDetails.text || JSON.stringify(result.exceptionDetails));
	return result.result?.value;
}

async function waitFor(ws, sessionId, expression, label) {
	const started = Date.now();
	let last = null;
	while (Date.now() - started < 20000) {
		last = await evaluate(ws, sessionId, expression);
		if (last) return last;
		if (await evaluate(ws, sessionId, 'document.body.classList.contains("rapier-boot-failed")')) throw new Error('reader did not start');
		await new Promise(ok => setTimeout(ok, 50));
	}
	throw new Error('timed out waiting for ' + label + ': ' + JSON.stringify(last));
}

async function openDocument(ws, sessionId, file) {
	cdp.requests.length = 0;
	await evaluate(ws, sessionId, 'window.__utt.length = 0');
	const doc = await send(ws, 'DOM.getDocument', {depth: 1}, sessionId);
	const found = await send(ws, 'DOM.querySelector', {nodeId: doc.root.nodeId, selector: '#file-input'}, sessionId);
	if (!found.nodeId) throw new Error('the reader has no file input');
	await send(ws, 'DOM.setFileInputFiles', {nodeId: found.nodeId, files: [file]}, sessionId);
}

async function main() {
	if (!existsSync(readerPath)) throw new Error('reader not found: ' + readerPath);
	if (!existsSync(chrome)) throw new Error('Chrome not found: ' + chrome);
	readerHtml = await (await import('node:fs/promises')).readFile(readerPath);
	const server = await listen();
	const port = server.address().port;
	const origin = 'http://127.0.0.1:' + port;
	const profile = await mkdtemp(join(tmpdir(), 'rapier-reader-voice-'));
	const docs = await mkdtemp(join(tmpdir(), 'rapier-reader-docs-'));
	const voiceFile = join(docs, 'voice.md'), langFile = join(docs, 'lang.md'), mediaFile = join(docs, 'media.md');
	await writeFile(voiceFile, VOICE);
	await writeFile(langFile, DOCUMENT_LANG);
	await writeFile(mediaFile, MEDIA);
	const debug = 9222 + (process.pid % 1000);
	const browser = spawn(chrome, [
		'--headless=new', '--disable-gpu', '--no-sandbox', '--disable-dev-shm-usage',
		'--no-first-run', '--disable-extensions', '--remote-debugging-port=' + debug,
		'--user-data-dir=' + profile, 'about:blank',
	], {stdio: ['ignore', 'pipe', 'pipe']});
	let browserLog = '';
	browser.stderr.on('data', chunk => { browserLog += chunk; });
	try {
		const version = await chromeReady(debug);
		const ws = new WebSocket(version.webSocketDebuggerUrl);
		await new Promise((ok, fail) => { ws.addEventListener('open', ok, {once: true}); ws.addEventListener('error', fail, {once: true}); });
		ws.addEventListener('message', event => {
			const message = JSON.parse(event.data);
			if (message.id && cdp.pending.has(message.id)) cdp.pending.get(message.id)(message);
			const url = message.method === 'Network.requestWillBeSent' && message.params?.request?.url;
			if (url && /example\.org/i.test(url)) cdp.requests.push(url);
			if (message.method === 'Runtime.exceptionThrown') cdp.exceptions.push(message.params?.exceptionDetails?.exception?.description || message.params?.exceptionDetails?.text || 'exception');
		});
		const {targetId} = await send(ws, 'Target.createTarget', {url: 'about:blank'});
		const {sessionId} = await send(ws, 'Target.attachToTarget', {targetId, flatten: true});
		await send(ws, 'Page.enable', {}, sessionId);
		await send(ws, 'Network.enable', {}, sessionId);
		await send(ws, 'Runtime.enable', {}, sessionId);
		await send(ws, 'Page.addScriptToEvaluateOnNewDocument', {source: `
			localStorage.setItem('rapier:preference:show-play-button', 'true');
			window.__utt = [];
			window.__speechHook = '';
			const synth = window.speechSynthesis;
			try {
				synth.speak = function(utterance) {
					window.__utt.push({lang: utterance && utterance.lang || '', text: utterance && utterance.text || ''});
					setTimeout(() => { try { utterance.onend && utterance.onend({}); } catch (error) {} }, 0);
				};
				synth.cancel = function() {};
				synth.pause = function() {};
				synth.resume = function() {};
				window.__speechHook = 'wrapped';
			} catch (error) { window.__speechHook = String(error); }
		`}, sessionId);
		await send(ws, 'Page.navigate', {url: origin + '/rapier-reader.html'}, sessionId);
		await waitFor(ws, sessionId, '!!document.getElementById("file-input") && !!document.getElementById("btn-read-aloud")', 'reader controls');

		await openDocument(ws, sessionId, voiceFile);
		await waitFor(ws, sessionId, 'document.body.innerText.includes("VOICE-END")', 'voice document');
		check('voice document makes no external request', cdp.requests.length === 0, cdp.requests.slice());

		const find = async query => evaluate(ws, sessionId, `(() => {
			const input = document.getElementById('find-input');
			if (document.getElementById('find-bar').hidden) document.getElementById('btn-find').click();
			input.value = ${JSON.stringify(query)};
			input.dispatchEvent(new Event('input', {bubbles: true}));
			const count = document.getElementById('find-count')?.textContent || '';
			const highlight = CSS.highlights?.get('rapier-find-current');
			const range = highlight && highlight.size ? [...highlight][0] : null;
			let base = null;
			if (range) { const frag = range.cloneContents(); frag.querySelectorAll('rt,rp,rtc').forEach(node => node.remove()); base = frag.textContent; }
			return {count, base};
		})()`);
		const kanji = await find('漢字');
		const across = await find('字を');
		const reading = await find('かん');
		const hebrew = await find('בְּרֵאשִׁית');
		const thai = await find('ภาษา');
		check('find 漢字 across ruby', kanji.count === '1/2' && kanji.base === '漢字', kanji);
		check('find 字を across the reading', across.count === '1/2' && across.base === '字を', across);
		check('find the ruby reading on its own', reading.count === '1/2' && reading.base === 'かん', reading);
		check('find Hebrew with nikud', hebrew.count === '1/1' && hebrew.base === 'בְּרֵאשִׁית', hebrew);
		check('find Thai', thai.count === '1/1' && thai.base === 'ภาษา', thai);

		const aloud = await evaluate(ws, sessionId, `document.getElementById('btn-read-aloud') && !document.getElementById('btn-read-aloud').hidden`);
		check('read aloud control is available', aloud === true, aloud);
		const settleSpeech = async () => {
			const started = Date.now();
			let stable = 0, last = -1;
			while (Date.now() - started < 8000) {
				const count = await evaluate(ws, sessionId, 'window.__utt.length');
				if (count > 0 && count === last) { if (++stable >= 3) return; }
				else stable = 0;
				last = count;
				await new Promise(ok => setTimeout(ok, 80));
			}
		};
		if (aloud) {
			cdp.exceptions.length = 0;
			await evaluate(ws, sessionId, `document.getElementById('btn-read-aloud').click()`);
			await settleSpeech();
		}
		const spoken = aloud ? await evaluate(ws, sessionId, `({host: document.getElementById('editor-blocks').lang, hook: window.__speechHook, rows: window.__utt.map(row => ({lang: row.lang, text: row.text.slice(0, 80)}))})`) : {host: '', rows: []};
		spoken.exceptions = cdp.exceptions.slice(0, 4);
		const row = predicate => spoken.rows.find(predicate) || null;
		const thaiRow = row(item => item.text.includes('ภาษาไทย'));
		const hindiRow = row(item => item.text.includes('हिन्दी'));
		const hebrewRow = row(item => item.text.includes('בְּרֵאשִׁית') || item.text.includes('בראשית'));
		const rubyRows = spoken.rows.filter(item => item.text.includes('漢字') || item.text.includes('漢'));
		const authored = row(item => item.text.includes('English letters'));
		const latin = row(item => item.text.startsWith('Ruby') || item.text.includes('VOICE-END'));
		check('Thai block language', thaiRow?.lang === 'th', {row: thaiRow, hook: spoken.hook, count: spoken.rows.length, first: spoken.rows[0] || null});
		check('Hindi block language', hindiRow?.lang === 'hi', hindiRow);
		check('Hebrew block language', hebrewRow?.lang === 'he', hebrewRow);
		check('ruby is spoken as its base', rubyRows.length === 2 && rubyRows.every(item => item.text.startsWith('漢字を読む') && !item.text.includes('かん') && item.lang === 'ja'), rubyRows);
		check('authored lang wins over the script', authored?.lang === 'he', authored);
		check('Latin block uses the page language', !!latin && latin.lang === spoken.host && spoken.host.startsWith('en'), {host: spoken.host, latin});

		await openDocument(ws, sessionId, langFile);
		await waitFor(ws, sessionId, 'document.body.innerText.includes("Hello from the document")', 'document language');
		await evaluate(ws, sessionId, `window.__utt.length = 0; document.getElementById('btn-read-aloud').click()`);
		await settleSpeech();
		const documentSpeech = await evaluate(ws, sessionId, `({host: document.getElementById('editor-blocks').lang, rows: window.__utt.map(row => ({lang: row.lang, text: row.text.slice(0, 40)}))})`);
		const hello = documentSpeech.rows.find(item => item.text.includes('Hello from the document'));
		const thaiDocument = documentSpeech.rows.find(item => item.text.includes('ภาษาไทยในเอกสาร'));
		check('document lang is the authored tag', documentSpeech.host === 'de' && hello?.lang === 'de', {host: documentSpeech.host, hello});
		check('a Thai block in a German document is Thai', thaiDocument?.lang === 'th', thaiDocument);

		await openDocument(ws, sessionId, mediaFile);
		await waitFor(ws, sessionId, 'document.body.innerText.includes("MEDIA-END")', 'media document');
		await new Promise(ok => setTimeout(ok, 400));
		const before = await evaluate(ws, sessionId, `({
			video: [...document.querySelectorAll('#editor-blocks video')].map(element => ({src: element.getAttribute('src'), remote: element.getAttribute('data-rapier-remote-src'), controls: element.hasAttribute('controls'), inert: element.inert, paused: element.paused, next: element.nextElementSibling?.textContent || ''})),
			audio: [...document.querySelectorAll('#editor-blocks audio')].map(element => ({src: element.getAttribute('src'), remote: element.getAttribute('data-rapier-remote-src'), controls: element.hasAttribute('controls'), inert: element.inert, paused: element.paused, autoplay: element.hasAttribute('autoplay'), next: element.nextElementSibling?.textContent || ''})),
			sources: [...document.querySelectorAll('#editor-blocks source, #editor-blocks track')].map(element => element.tagName + ':' + (element.getAttribute('src') || '')),
			buttons: [...document.querySelectorAll('#editor-blocks [data-rapier-remote-allow]')].map(element => element.textContent),
		})`);
		const remoteVideo = before.video.filter(row => row.remote);
		const localVideo = before.video.filter(row => !row.remote);
		check('blocked remote media makes no external request', cdp.requests.length === 0, cdp.requests.slice());
		check('a local video stays a player', localVideo.length === 1 && localVideo[0].src === 'clip.mp4' && localVideo[0].controls && !localVideo[0].inert && localVideo[0].next !== 'Load all remote content', localVideo);
		check('blocked video and audio stay players', remoteVideo.length === 2 && remoteVideo.every(row => !row.src && row.controls) && before.audio.length === 1 && !before.audio[0].src && before.audio[0].controls && before.sources.every(row => !/example\.org/.test(row)), {remoteVideo, audio: before.audio, sources: before.sources});
		check('blocked video and audio show Load all remote content', before.buttons.length === 3 && before.buttons.every(text => text === 'Load all remote content') && remoteVideo.every(row => row.next === 'Load all remote content') && before.audio[0].next === 'Load all remote content', before.buttons);
		check('a blocked player cannot play', remoteVideo.every(row => row.inert && row.paused) && before.audio[0].inert && before.audio[0].paused && !before.audio[0].autoplay, {remoteVideo, audio: before.audio});
		if (before.buttons.length) {
			await evaluate(ws, sessionId, `document.querySelector('#editor-blocks [data-rapier-remote-allow]').click()`);
			await waitFor(ws, sessionId, `[...document.querySelectorAll('#editor-blocks video')].some(element => (element.getAttribute('src') || '').includes('example.org/v.mp4'))`, 'remote video after load');
			await new Promise(ok => setTimeout(ok, 300));
		}
		const after = await evaluate(ws, sessionId, `({
			video: [...document.querySelectorAll('#editor-blocks video')].map(element => element.getAttribute('src') || [...element.querySelectorAll('source')].map(source => source.getAttribute('src')).join(',')),
			audio: [...document.querySelectorAll('#editor-blocks audio')].map(element => element.getAttribute('src')),
			buttons: document.querySelectorAll('#editor-blocks [data-rapier-remote-allow]').length,
		})`);
		check('Load all remote content restores the media', after.video.some(src => src.includes('https://example.org/v.mp4')) && after.video.some(src => src.includes('https://example.org/s.webm')) && after.audio.includes('https://example.org/a.mp3') && after.buttons === 0, after);
		check('the load is what allows the request', cdp.requests.length > 0 && cdp.requests.every(url => /example\.org/i.test(url)), cdp.requests.slice(0, 8));
		ws.close();
	} catch (error) {
		check('check ran', false, String(error && error.stack || error));
	} finally {
		try { browser.kill(); } catch (_) {}
		await new Promise(ok => { browser.once('exit', ok); setTimeout(ok, 1500); });
		server.close();
		await rm(profile, {recursive: true, force: true}).catch(() => {});
		await rm(docs, {recursive: true, force: true}).catch(() => {});
	}
	const failed = checks.filter(row => !row.ok);
	console.log(JSON.stringify({reader: readerPath, checks: checks.length, failed: failed.length}));
	if (failed.length) process.exitCode = 1;
}

await main();
