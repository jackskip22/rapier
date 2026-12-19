// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';
import acorn from '../agent/vendor/acorn.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..');

function findFn(src, name) {
	const ast = acorn.parse(src, {ecmaVersion: 'latest', sourceType: 'script'});
	const stack = [ast];
	while (stack.length) {
		const n = stack.pop();
		if (!n || typeof n !== 'object') continue;
		if (n.type === 'FunctionDeclaration' && n.id?.name === name) return src.slice(n.start, n.end);
		for (const v of Object.values(n)) {
			if (Array.isArray(v)) for (let i = v.length - 1; i >= 0; i--) if (v[i] && typeof v[i] === 'object') stack.push(v[i]);
			else if (v && typeof v === 'object' && v.type) stack.push(v);
		}
	}
	return '';
}

function makePopoverHarness() {
	const drawSrc = readFileSync(resolve(repoRoot, 'draw/draw.js'), 'utf8');
	const pieces = [
		findFn(drawSrc, '_rapierDrawSyncPopover'),
		findFn(drawSrc, '_rapierDrawSetToolMenu'),
		findFn(drawSrc, '_rapierDrawSetCanvasMenu'),
		findFn(drawSrc, '_rapierDrawBindTap'),
	].filter(Boolean).join('\n');

	const openPopovers = new Set();
	let popoverPointerDownTarget = null;

	function makeElem(tag, {classes = [], attrs = {}, parent = null} = {}) {
		const classSet = new Set(classes);
		const attrMap = new Map(Object.entries(attrs));
		const listeners = new Map();
		const el = {
			tagName: tag.toUpperCase(),
			parentElement: parent,
			children: [],
			hidden: false,
			disabled: false,
			dataset: {},
			classList: {
				add: (...cs) => cs.forEach(c => classSet.add(c)),
				remove: (...cs) => cs.forEach(c => classSet.delete(c)),
				toggle: (c, force) => {
					const on = force === undefined ? !classSet.has(c) : !!force;
					if (on) classSet.add(c); else classSet.delete(c);
					return on;
				},
				contains: c => classSet.has(c),
			},
			setAttribute: (k, v) => attrMap.set(k, String(v)),
			getAttribute: k => attrMap.has(k) ? attrMap.get(k) : null,
			focus: () => { doc.activeElement = el; },
			querySelector: () => null,
			contains(node) {
				for (let cur = node; cur; cur = cur.parentElement) if (cur === el) return true;
				return false;
			},
			closest(sel) {
				for (let cur = el; cur; cur = cur.parentElement) {
					if (sel === 'button' && cur.tagName === 'BUTTON') return cur;
					if (sel === '[data-draw-act]' && cur.dataset?.drawAct) return cur;
				}
				return null;
			},
			matches(sel) {
				if (sel === ':popover-open') return openPopovers.has(el);
				return false;
			},
			addEventListener(type, fn) {
				if (!listeners.has(type)) listeners.set(type, []);
				listeners.get(type).push(fn);
			},
			dispatch(type, props = {}) {
				const evt = {
					type,
					target: props.target || el,
					pointerType: props.pointerType || 'touch',
					pointerId: props.pointerId ?? 1,
					button: props.button ?? 0,
					clientX: props.clientX ?? 36,
					clientY: props.clientY ?? 26,
					defaultPrevented: false,
					propagationStopped: false,
					preventDefault() { this.defaultPrevented = true; },
					stopPropagation() { this.propagationStopped = true; },
				};
				for (let cur = el; cur && !evt.propagationStopped; cur = cur.parentElement) {
					for (const fn of (cur._listeners?.get(type) || [])) fn(evt);
				}
				if (type === 'pointerdown') {
					if (openPopovers.size > 0) popoverPointerDownTarget = topmostPopover(evt.target);
				} else if (type === 'pointerup') {
					if (openPopovers.size > 0 && topmostPopover(evt.target) === popoverPointerDownTarget) {
						popoverPointerDownTarget = null;
						for (const pop of [...openPopovers]) pop.hidePopover();
					}
				}
				return evt;
			},
			showPopover() {
				if (openPopovers.has(el)) return;
				openPopovers.add(el);
			},
			hidePopover() {
				if (!openPopovers.has(el)) return;
				openPopovers.delete(el);
				setTimeout(() => {
					for (const fn of (listeners.get('toggle') || [])) fn({type: 'toggle', newState: 'closed'});
				}, 0);
			},
			_listeners: listeners,
		};
		if (parent) parent.children.push(el);
		return el;
	}

	function topmostPopover(node) {
		for (const pop of [...openPopovers].reverse()) if (pop.contains(node)) return pop;
		return null;
	}

	const surface = makeElem('div', {classes: ['rapier-draw-surface']});
	const head = makeElem('div', {classes: ['rapier-draw-head'], parent: surface});
	const toolTrigger = makeElem('button', {attrs: {'aria-expanded': 'false'}, parent: head});
	toolTrigger.dataset.drawAct = 'toolMenu';
	const toolTriggerIcon = makeElem('svg', {parent: toolTrigger});
	const canvasTrigger = makeElem('button', {attrs: {'aria-expanded': 'false'}, parent: head});
	canvasTrigger.dataset.drawAct = 'canvas';
	const toolMenu = makeElem('div', {classes: ['rapier-draw-tool-menu'], attrs: {popover: 'auto'}, parent: surface});
	const canvasMenu = makeElem('div', {classes: ['rapier-draw-tool-menu', 'rapier-draw-canvas-menu'], attrs: {popover: 'auto'}, parent: surface});
	const stage = makeElem('div', {classes: ['rapier-draw-stage'], parent: surface});

	surface.querySelector = sel => {
		if (sel === '.rapier-draw-tool-menu:not(.rapier-draw-canvas-menu)') return toolMenu;
		if (sel === '.rapier-draw-canvas-menu') return canvasMenu;
		if (sel === '[data-draw-act="toolMenu"]') return toolTrigger;
		if (sel === '[data-draw-act="canvas"]') return canvasTrigger;
		return null;
	};

	const doc = {activeElement: surface};
	const entered = [];
	const state = {open: true, surface, toolMenuOpen: false, canvasMenuOpen: false, menu: {hidden: false}, echoTap: null};

	const ctx = vm.createContext({
		_rapierDrawState: state,
		document: doc,
		setTimeout,
		clearTimeout,
		_rapierDrawToolLockHide: () => {},
		_rapierDrawSyncCanvasMenu: () => {},
		_rapierDrawMenuEnter: m => entered.push(m),
		_rapierDrawUpdateMenu: () => {},
	});
	vm.runInContext(pieces, ctx);

	toolMenu.addEventListener('toggle', e => { if (e.newState === 'closed' && state.toolMenuOpen) ctx._rapierDrawSetToolMenu(false); });
	canvasMenu.addEventListener('toggle', e => { if (e.newState === 'closed' && state.canvasMenuOpen) ctx._rapierDrawSetCanvasMenu(false); });
	ctx._rapierDrawBindTap(head, evt => {
		const act = evt.target.closest('[data-draw-act]')?.dataset.drawAct;
		if (act === 'toolMenu') ctx._rapierDrawSetToolMenu(!state.toolMenuOpen);
		else if (act === 'canvas') {
			ctx._rapierDrawSetToolMenu(false);
			ctx._rapierDrawSetCanvasMenu(!state.canvasMenuOpen);
		}
	});

	return {ctx, state, head, toolTrigger, toolTriggerIcon, canvasTrigger, toolMenu, canvasMenu, stage, entered};
}

const tick = () => new Promise(r => setTimeout(r, 10));

test('touch tap on toolMenu and canvas triggers survives pointerup popover light-dismiss and toggles cleanly', async () => {
	const h = makePopoverHarness();

	h.head.dispatch('pointerdown', {target: h.toolTriggerIcon, pointerType: 'touch', pointerId: 2});
	h.head.dispatch('pointerup', {target: h.toolTriggerIcon, pointerType: 'touch', pointerId: 2});
	await tick();
	assert.equal(h.state.toolMenuOpen, true, 'toolMenuOpen stays true after touch tap');
	assert.equal(h.toolMenu.matches(':popover-open'), true, 'toolMenu is :popover-open');
	assert.equal(h.toolTrigger.getAttribute('aria-expanded'), 'true');
	assert.equal(h.entered.includes(h.toolMenu), true, '_rapierDrawMenuEnter ran once popover opened');

	h.head.dispatch('pointerdown', {target: h.canvasTrigger, pointerType: 'touch', pointerId: 3});
	h.head.dispatch('pointerup', {target: h.canvasTrigger, pointerType: 'touch', pointerId: 3});
	await tick();
	assert.equal(h.state.toolMenuOpen, false);
	assert.equal(h.toolMenu.matches(':popover-open'), false);
	assert.equal(h.state.canvasMenuOpen, true, 'canvasMenuOpen stays true after touch tap');
	assert.equal(h.canvasMenu.matches(':popover-open'), true, 'canvasMenu is :popover-open');

	h.stage.dispatch('pointerdown', {target: h.stage, pointerType: 'touch', pointerId: 4});
	h.stage.dispatch('pointerup', {target: h.stage, pointerType: 'touch', pointerId: 4});
	await tick();
	assert.equal(h.canvasMenu.matches(':popover-open'), false, 'outside tap light-dismisses canvasMenu');
	assert.equal(h.state.canvasMenuOpen, false, 'toggle listener syncs canvasMenuOpen=false');

	h.ctx._rapierDrawSetToolMenu(true);
	assert.equal(h.toolMenu.matches(':popover-open'), true, 'non-pointerup open is synchronous');
});
