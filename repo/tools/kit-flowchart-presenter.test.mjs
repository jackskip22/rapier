// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {renderFlowchart} from '../draw/flowchart-core.mjs';
import {presentNativeFlowchart} from '../kit/render.mjs';

const BEFORE = `function before(drawing) {
	const winners = new Map();
	for (const style of drawing.querySelectorAll('style')) {
		const sheet = new CSSStyleSheet(); sheet.replaceSync(style.textContent);
		for (const media of Array.from(sheet.cssRules)) {
			if (String(media.conditionText || '').replace(/\\s/g, '') !== '(prefers-color-scheme:dark)') continue;
			for (const rule of Array.from(media.cssRules || [])) {
				if (!rule.selectorText || !rule.style) continue;
				for (const selector of rule.selectorText.split(',')) {
					const rank = (selector.match(/\\[/g) || []).length;
					const elements = [...(drawing.matches(selector) ? [drawing] : []), ...drawing.querySelectorAll(selector)];
					for (const element of elements) {
						let properties = winners.get(element);
						if (!properties) winners.set(element, properties = new Map());
						for (const property of ['fill', 'stroke', 'color', 'stop-color']) {
							const dark = rule.style.getPropertyValue(property), light = element.getAttribute(property);
							if (!dark || !light || (properties.get(property)?.rank ?? -1) > rank) continue;
							properties.set(property, {light, dark, rank});
						}
					}
				}
			}
		}
		style.remove();
	}
	for (const [element, properties] of winners) for (const [property, pair] of properties)
		element.style.setProperty(property, 'light-dark(' + pair.light + ', ' + pair.dark + ')', 'important');
	drawing.classList.add('rapier-native-flowchart');
	drawing.setAttribute('role', 'img');
	drawing.setAttribute('aria-roledescription', 'flowchart');
	drawing.style.width = drawing.getAttribute('width') + 'px';
	drawing.style.maxWidth = 'none';
}`;

const sanitized = '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="60" viewBox="0 0 300 60"><style>@media (prefers-color-scheme: dark) {\n  [fill="#121212"] { fill: rgb(250, 250, 250); }\n  [stroke="#121212"] { stroke: rgb(250, 250, 250); }\n  [fill="#f0f0f0"] { fill: rgb(51, 51, 51); }\n}</style>' +
  '<rect width="120" height="60" fill="#f0f0f0" stroke="#121212"/><text x="8" y="30" fill="#121212">Plan</text></svg>';
const charts = [
  sanitized,
  renderFlowchart('flowchart LR\n  A[Plan] --> B[Build] --> C[Verify] --> D[Ship]').svg,
  renderFlowchart('flowchart LR\n  A[Plan] --> B[Build] --> C[Verify] --> D[Stage] --> E[Review] --> F[Ship]').svg,
  renderFlowchart('flowchart TD\n  A[Start] --> B{Check}\n  B -->|yes| C[Done]\n  B -->|no| A').svg,
  '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="40" viewBox="0 0 200 40" fill="#121212"><style>@media (prefers-color-scheme: dark){rect{fill:#111}[fill="#f0f0f0"]{fill:#333333 !important}g [stroke="#121212"],text{stroke:#fafafa;color:#eee}}</style>' +
    '<g><rect width="90" height="40" fill="#f0f0f0" stroke="#121212"/><text x="4" y="20" color="#000" fill="#121212">A</text></g></svg>',
];

async function inChrome(script) {
  const chrome = [process.env.RAPIER_CHROME, '/home/user/cft/chrome/linux-155.0.8059.39/chrome-linux64/chrome'].find(file => file && fs.existsSync(file));
  assert.ok(chrome, 'RAPIER_CHROME names the pinned Chrome for Testing');
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'kit-flowchart-'));
  const proc = spawn(chrome, ['--headless=new', '--no-sandbox', '--disable-gpu', '--no-first-run', '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank'], {stdio: ['ignore', 'ignore', 'pipe']});
  try {
    const browser = await new Promise((resolve, reject) => {
      let text = '';
      proc.stderr.on('data', chunk => { text += chunk; const found = /DevTools listening on (ws:\S+)/.exec(text); if (found) resolve(found[1]); });
      proc.once('exit', code => reject(new Error('Chrome exited ' + code)));
    });
    const targets = await (await fetch('http://' + browser.split('/')[2] + '/json/list')).json();
    const socket = new WebSocket(targets.find(target => target.type === 'page').webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
    const reply = await new Promise(resolve => {
      socket.onmessage = event => { const message = JSON.parse(event.data); if (message.id === 1) resolve(message); };
      socket.send(JSON.stringify({id: 1, method: 'Runtime.evaluate', params: {expression: script, awaitPromise: true, returnByValue: true}}));
    });
    socket.close();
    assert.equal(reply.result?.exceptionDetails, undefined, JSON.stringify(reply.result?.exceptionDetails));
    return reply.result.result.value;
  } finally {
    proc.kill('SIGKILL');
    fs.rmSync(profile, {recursive: true, force: true});
  }
}

test('the kit presenter gives the drawing the editor presenter gave before, on Draw charts and ranked dark rules', async () => {
  const pairs = await inChrome(`(() => {
    const kit = ${presentNativeFlowchart.toString()};
    ${BEFORE}
    const make = markup => { const t = document.createElement('template'); t.innerHTML = markup; return t.content.firstElementChild; };
    return ${JSON.stringify(charts)}.map(markup => { const a = make(markup), b = make(markup); before(a); kit(b); return [a.outerHTML, b.outerHTML]; });
  })()`);
  assert.equal(pairs.length, charts.length);
  for (const [index, [before, after]] of pairs.entries()) {
    assert.equal(after, before, 'chart ' + index + ' is presented exactly as before');
    assert.match(after, /aria-roledescription="flowchart"/);
    assert.match(after, /max-width: none/);
    assert.doesNotMatch(after, /<style/);
  }
  assert.match(pairs[0][1], /fill: light-dark\(rgb\(240, 240, 240\), rgb\(51, 51, 51\)\)/, 'the sanitized form keeps its dark paint');
  assert.match(pairs[1][1], /width: 540px/, 'a wide chart keeps its natural width, so it scrolls sideways as before');
});

test('the editor presents native flowcharts through the kit presenter and keeps no copy of its own', () => {
  const engine = fs.readFileSync(new URL('../editor/engine.js', import.meta.url), 'utf8');
  const body = /function _rapierPresentNativeFlowchart\(drawing\) \{([\s\S]*?)\n\}/.exec(engine)?.[1] || '';
  assert.match(body, /presentNativeFlowchart\)\(drawing\)/);
  assert.doesNotMatch(body, /CSSStyleSheet|light-dark/);
});
