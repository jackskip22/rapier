// SPDX-License-Identifier: AGPL-3.0-only
function _rapierFeel(kind, on, ms = 0) {
	const feel = window.RapierPlatform?.host?.feel;
	if (!feel) { if (ms) try { navigator.vibrate?.(ms); } catch (_) {} return; }
	const gap = {tick: 66, press: 60, lift: 200, done: 2000, stop: 500}[kind];
	if (!gap) return;
	const at = _rapierFeel.at || (_rapierFeel.at = {}), now = performance.now();
	if (now - at[kind] < gap) return;
	at[kind] = now;
	try { feel(kind, on); } catch (_) {}
}
const RAPIER_FEEL_WAIT_MS = 5000;
function _rapierFeelRow(control) {
	return control.getAttribute('role') === 'switch' || control.dataset?.value === undefined ? null : control.closest?.('[data-switch]') || null;
}
function _rapierFeelState(control) {
	const row = _rapierFeelRow(control);
	if (row) return row.querySelector('button[data-value][data-active]')?.dataset.value ?? '';
	return control.getAttribute('aria-checked') ?? control.getAttribute('aria-pressed') ?? String(control.hasAttribute?.('data-active') === true);
}
function _rapierFeelAgain(control) {
	const names = Object.keys(control.dataset || {}).filter(name => !['active', 'tip', 'walk', 'value'].includes(name));
	const group = control.closest?.('[data-switch]')?.dataset.switch, value = control.dataset?.value;
	const attribute = (name, held) => '[data-' + name.replace(/[A-Z]/g, letter => '-' + letter.toLowerCase()) + '="' + CSS.escape(held) + '"]';
	const selector = group ? '[data-switch="' + CSS.escape(group) + '"] button' + (control.getAttribute('role') === 'switch' ? '' : attribute('value', value))
		: control.id ? '#' + CSS.escape(control.id) : names.map(name => attribute(name, control.dataset[name])).join('');
	return () => control.isConnected === false && selector ? document.querySelector(selector) : control;
}
function _rapierFeelWatch(control, kind) {
	control._rapierFeelStop?.();
	const was = _rapierFeelState(control), find = _rapierFeelAgain(control);
	let timer = 0;
	const observer = new MutationObserver(() => {
		const now = find();
		if (!now) return;
		const is = _rapierFeelState(now);
		if (is === was) return;
		stop();
		if (kind === 'row') {
			if (is === 'on' || is === 'off') _rapierFeel('press', is === 'on');
			else _rapierFeel('tick');
		} else if (kind === 'press') _rapierFeel('press', is === 'true');
		else if (kind === 'tick' || is === 'true') _rapierFeel('tick');
	});
	const stop = () => { observer.disconnect(); clearTimeout(timer); };
	control._rapierFeelStop = stop;
	observer.observe(document.documentElement, {subtree: true, childList: true, attributes: true, attributeFilter: ['aria-checked', 'aria-pressed', 'data-active']});
	timer = setTimeout(stop, RAPIER_FEEL_WAIT_MS);
}
function _rapierFeelWhen(happened, kind) {
	clearTimeout(_rapierFeelWhen.timer);
	const until = performance.now() + RAPIER_FEEL_WAIT_MS;
	const look = () => {
		if (happened()) _rapierFeel(kind);
		else if (performance.now() < until) _rapierFeelWhen.timer = setTimeout(look, 40);
	};
	_rapierFeelWhen.timer = setTimeout(look, 0);
}
function _rapierFeelClick(event) {
	if (!event.isTrusted) return;
	const control = event.target?.closest?.('[role="switch"],[role="radio"],[role="menuitemradio"],[role="menuitemcheckbox"],[role="checkbox"],input[type="checkbox"],[data-water-pigment],[data-draw-colour-value],[data-switch] button[data-value]');
	if (!control || control.classList?.contains('mode-switch__btn')) return;
	const now = performance.now();
	if (now - control._rapierFeltAt < 700) return;
	const role = control.getAttribute('role');
	if (control.matches('input[type="checkbox"]')) {
		const on = control.checked;
		setTimeout(() => { if (control.checked === on && !event.defaultPrevented) _rapierFeel('press', on); }, 0);
	} else if (_rapierFeelRow(control)) _rapierFeelWatch(control, 'row');
	else if (role === 'switch' || role === 'menuitemcheckbox') _rapierFeelWatch(control, 'press');
	else if (role === 'checkbox') _rapierFeelWatch(control, 'tick');
	else if (control.getAttribute('aria-checked') !== 'true' && control.getAttribute('aria-pressed') !== 'true') _rapierFeelWatch(control, 'choice');
}
function _rapierFeelTap(event) {
	_rapierFeelClick(event);
	const control = event.target?.closest?.('button');
	if (control) control._rapierFeltAt = performance.now();
}
function _rapierFeelNotch(input) {
	const min = Number(input.min) || 0, max = input.max === '' ? 100 : Number(input.max), step = Number(input.step) || 1;
	const run = max - min, notch = run / step <= 20 ? step : run / 10;
	return notch > 0 ? Math.floor((Number(input.value) - min) / notch + 1e-9) : 0;
}
function _rapierFeelSlider(event) {
	const input = event.target;
	if (!event.isTrusted || input?.type !== 'range' || input.matches('.rapier-recording-bar,.compare-block input')) return;
	const notch = _rapierFeelNotch(input), was = input._rapierFeelNotch;
	input._rapierFeelNotch = notch;
	if (event.type === 'input' && was !== undefined && was !== notch) _rapierFeel('tick');
}
document.addEventListener('click', _rapierFeelClick, true);
for (const type of ['pointerdown', 'keydown', 'input']) document.addEventListener(type, _rapierFeelSlider, true);
