import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const engine = readFileSync(new URL('../editor/engine.js', import.meta.url), 'utf8');
const ui = readFileSync(new URL('../editor/ui.html', import.meta.url), 'utf8');
const slice = name => {
	const at = engine.indexOf('function ' + name + '(');
	assert.ok(at >= 0, name + ' is in engine.js');
	return engine.slice(at, engine.indexOf('\n}\n', at) + 3);
};
const SOURCE = slice('_rapierInstallOffered') + slice('_rapierInstallPaint');
const NATIVE = ['windows', 'android', 'ios', 'macos', 'linux', 'native', 'benchmark', 'speedracer'];

function page({source = SOURCE, id = 'web', install = true, framed = false, embed = {}, appsHost = false, display = 'browser', answer = 'accept'} = {}) {
	const listeners = {}, calls = [];
	const button = {clicks: [], addEventListener(type, fn) { if (type === 'click') this.clicks.push(fn); }, textContent: 'Install app'};
	const row = {hidden: true, dataset: {}, querySelector: selector => selector === '#settings-install' ? button : null};
	const top = {};
	const window = {RapierPlatform: {environment: {id}}, self: framed ? {} : top, top, addEventListener(type, fn) { (listeners[type] ||= []).push(fn); }};
	const navigator = {};
	if (install) navigator.install = () => {
		calls.push(1);
		return answer === 'accept' ? Promise.resolve() : Promise.reject(new DOMException('The user cancelled', 'AbortError'));
	};
	const matchMedia = query => ({matches: query.split(',').some(part => part.includes('display-mode: ' + display + ')'))});
	const context = vm.createContext({window, navigator, matchMedia, globalThis: {RAPIER_APPS_HOST: appsHost},
		_rapierEmbed: {active: false, local: false, ...embed}, document: {getElementById: name => name === 'settings-install-row' ? row : null}});
	vm.runInContext(source + '\nthis.paint = _rapierInstallPaint;', context);
	return {
		row, calls, paint: () => context.paint(),
		press: async () => { for (const fn of button.clicks) fn(); await new Promise(resolve => setTimeout(resolve, 0)); },
		fire: type => { for (const fn of listeners[type] || []) fn(); },
	};
}

const CASES = [
	['absent without navigator.install', source => {
		const p = page({source, install: false}); p.paint();
		assert.equal(p.row.hidden, true);
	}, src => src.replace("typeof navigator.install === 'function' && ", '')],
	['present with navigator.install in the website\'s own tab', source => {
		const p = page({source}); p.paint();
		assert.equal(p.row.hidden, false);
	}, src => src.replace("platform.environment.id === 'web'", "platform.environment.id === 'webx'")],
	['the press calls install once and a resolved install hides the row', async source => {
		const p = page({source}); p.paint();
		await p.press();
		assert.equal(p.calls.length, 1);
		assert.equal(p.row.hidden, true);
		p.paint();
		assert.equal(p.row.hidden, true, 'installed stays hidden through the next paint');
		await p.press();
		assert.equal(p.calls.length, 1, 'a hidden row never asks again');
	}, src => src.replace('navigator.install().then(done, () => {})', 'navigator.install(), navigator.install().then(done, () => {})')],
	['a refusal or a cancel changes nothing', async source => {
		const p = page({source, answer: 'refuse'}); p.paint();
		await p.press();
		assert.equal(p.calls.length, 1);
		assert.equal(p.row.hidden, false, 'the row stays');
		assert.deepEqual(p.row.dataset, {wired: 'true'}, 'nothing is marked');
	}, src => src.replace('navigator.install().then(done, () => {})', 'navigator.install().then(done, done)')],
	['the appinstalled event hides the row', source => {
		const p = page({source}); p.paint();
		p.fire('appinstalled');
		assert.equal(p.row.hidden, true);
		p.paint();
		assert.equal(p.row.hidden, true);
	}, src => src.replace("window.addEventListener('appinstalled', done);", '')],
	['hidden when the page runs standalone', source => {
		const p = page({source, display: 'standalone'}); p.paint();
		assert.equal(p.row.hidden, true);
	}, src => src.replace('(display-mode: standalone), ', '')],
	['hidden in a window-controls-overlay window', source => {
		const p = page({source, display: 'window-controls-overlay'}); p.paint();
		assert.equal(p.row.hidden, true);
	}, src => src.replace(', (display-mode: window-controls-overlay)', '')],
	['absent in every native shell and the bench', source => {
		for (const id of NATIVE) {
			const p = page({source, id}); p.paint();
			assert.equal(p.row.hidden, true, id);
		}
	}, src => src.replace(" && platform.environment.id === 'web'", '')],
	['absent in a frame', source => {
		const p = page({source, framed: true}); p.paint();
		assert.equal(p.row.hidden, true);
	}, src => src.replace(' && window.self === window.top', '')],
	['absent in an embed and a local embed', source => {
		for (const embed of [{active: true}, {local: true}]) {
			const p = page({source, embed}); p.paint();
			assert.equal(p.row.hidden, true, JSON.stringify(embed));
		}
	}, src => src.replace('!_rapierEmbed.active && !_rapierEmbed.local && ', '')],
	['absent in the apps host', source => {
		const p = page({source, appsHost: true}); p.paint();
		assert.equal(p.row.hidden, true);
	}, src => src.replace(' && globalThis.RAPIER_APPS_HOST !== true', '')],
];

for (const [name, run, mutate] of CASES) {
	test(name, () => run(SOURCE));
	test(name + ': fails when the source is changed', async () => {
		const changed = mutate(SOURCE);
		assert.notEqual(changed, SOURCE, 'the change applies');
		await assert.rejects(async () => run(changed), assert.AssertionError);
	});
}

test('Settings opens with the row first, hidden until the engine shows it, and its words are exactly Install app', () => {
	const body = ui.slice(ui.indexOf('<div class="settings-panel__body">'));
	const row = /<div class="settings-action-row" id="settings-install-row" hidden>\s*<button type="button" class="settings-action-btn" id="settings-install">([^<]*)<\/button>\s*<\/div>/.exec(body);
	assert.ok(row, 'the row is in the Settings panel');
	assert.equal(row[1], 'Install app');
	assert.ok(body.indexOf('settings-install-row') < body.indexOf('settings-stats-row'), 'at the top of the panel');
	assert.match(engine, /refs\.settingsAttribution\.hidden = [^\n]*\n\t_rapierInstallPaint\(\);/, 'every Settings render paints it');
});
