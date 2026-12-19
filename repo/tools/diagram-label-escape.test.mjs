import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {existsSync, mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {chromePath} from './witness.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function resolveChromiumBinary() {
	if (process.env.RAPIER_CHROME && existsSync(process.env.RAPIER_CHROME)) return process.env.RAPIER_CHROME;
	if (existsSync('/usr/lib/chromium/chromium')) return '/usr/lib/chromium/chromium';
	return chromePath();
}

async function runInChromium(html, expression) {
	const profile = mkdtempSync(join(tmpdir(), 'rapier-diagram-escape-'));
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
		const {targetId} = await send('Target.createTarget', {url: 'about:blank'});
		const {sessionId} = await send('Target.attachToTarget', {targetId, flatten: true});
		await send('Page.enable', {}, sessionId);
		await send('Runtime.enable', {}, sessionId);
		await send('Emulation.setDeviceMetricsOverride', {width: 900, height: 600, deviceScaleFactor: 2, mobile: false}, sessionId);
		const tree = await send('Page.getFrameTree', {}, sessionId);
		await send('Page.setDocumentContent', {frameId: tree.frameTree.frame.id, html}, sessionId);
		const r = await send('Runtime.evaluate', {expression, awaitPromise: true, returnByValue: true}, sessionId);
		if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
		return r.result.value;
	} finally {
		if (proc.exitCode === null) {
			const exited = new Promise(r => proc.once('exit', r));
			try { proc.kill('SIGKILL'); } catch {}
			await Promise.race([exited, new Promise(r => setTimeout(r, 2000))]);
		}
		try { rmSync(profile, {recursive: true, force: true, maxRetries: 5, retryDelay: 100}); } catch {}
	}
}

test('Escape on an existing diagram label restores the label it had, and Enter keeps the edit', {timeout: 30_000}, async () => {
	const coreModuleUrl = new URL('../draw/core.mjs', import.meta.url);
	const flowchartModuleUrl = new URL('../draw/flowchart.mjs', import.meta.url);
	const {_rapierDrawTextLayout} = await import(coreModuleUrl.href);
	const {parseFlowchart, editFlowchartLabel, renderFlowchart} = await import(flowchartModuleUrl.href);
	const editorSrc = readFileSync(join(repoRoot, 'draw/flowchart-editor.js'), 'utf8');

	const initialBody = 'flowchart LR\n  Start[Original label] --> Check{Review}\n  Check -- yes --> Finish';
	const initialFence = '```mermaid\n' + initialBody + '\n```';
	const initialRender = renderFlowchart(initialBody);
	assert.equal(initialRender.ok, true);

	const html = '<!doctype html><html><body><div class="block-wrapper"><div class="diagram-block" style="position:relative"></div></div></body></html>';

	const result = await runInChromium(html, `(async () => {
		const editorSrc = ${JSON.stringify(editorSrc)};
		const initialFence = ${JSON.stringify(initialFence)};
		const initialSvg = ${JSON.stringify(initialRender.svg)};
		const initialLabels = ${JSON.stringify(initialRender.labels)};
		const initialRecipe = ${JSON.stringify(initialRender.recipe)};

		const parseBody = body => {
			const lines = body.split(/\\r?\\n/);
			const startMatch = /Start\\[(?:"([^"]+)"|([^\\]]+))\\]/.exec(body);
			const edgeMatch = /Check -- (?:"([^"]+)"|([^-\\n]+?)) --> Finish/.exec(body);
			const finishMatch = /--> Finish(?:\\[(?:"([^"]+)"|([^\\]]+))\\])?/.exec(body);
			return {
				startLabel: startMatch ? (startMatch[1] ?? startMatch[2]) : '',
				edgeLabel: edgeMatch ? (edgeMatch[1] ?? edgeMatch[2]).trim() : '',
				finishLabel: finishMatch ? (finishMatch[1] ?? finishMatch[2] ?? 'Finish') : '',
				lines,
			};
		};

		globalThis.RapierFlowchart = {
			parseFlowchart(source, labelsOut) {
				const parsed = parseBody(source);
				if (labelsOut) {
					const idx = source.indexOf(' -- ');
					labelsOut.edges = new Map([[0, {start: idx >= 0 ? idx + 4 : 0}]]);
				}
				return {
					ok: true,
					graph: {
						nodes: [
							{id: 'Start', label: parsed.startLabel},
							{id: 'Check', label: 'Review'},
							{id: 'Finish', label: parsed.finishLabel},
						],
						edges: [{from: 'Check', to: 'Finish', label: parsed.edgeLabel}],
					},
				};
			},
			editFlowchartLabel(source, target, nextValue) {
				if (!String(nextValue).trim()) return {ok: false, reason: 'Label cannot be empty'};
				if (target.kind === 'node' && target.id === 'Start') {
					const updated = source.replace(/Start\\[(?:"[^"]+"|[^\\]]+)\\]/, 'Start["' + nextValue + '"]');
					return {ok: true, source: updated, splice: {pos: updated.indexOf('Start[')}};
				}
				if (target.kind === 'edge' && target.id === 0) {
					const pos = source.indexOf(' -- ') + 4;
					const updated = source.replace(/Check -- (?:"[^"]+"|[^-\\n]+?) --> Finish/, 'Check -- "' + nextValue + '" --> Finish');
					return {ok: true, source: updated, splice: {pos}};
				}
				return {ok: false, reason: 'Unknown target'};
			},
		};

		globalThis.RapierDrawCore = {
			_rapierDrawTextLayout: shape => ({
				box: {minX: 10, minY: 10},
				width: 100,
				height: 24,
				fontFamily: 'sans-serif',
				fontSize: 14,
				lineHeight: 20,
				align: 'middle',
				text: shape.label,
			}),
		};

		const block = {id: 'b1', raw: initialFence, rendered: null};
		const commits = [];
		let currentSource = block.raw;
		globalThis.rapier = {identity: {authority: 'doc-1'}, document: {blocks: [block]}};
		globalThis._rapierUserMutationBlocked = () => false;
		globalThis._leaveAllEditingBlocks = () => {};
		globalThis._rapierBoundBlock = () => block;
		globalThis._rapierCommitBlockEdit = (id, before, after) => {
			if (currentSource !== before) return false;
			currentSource = after;
			commits.push({id, before, after});
			return true;
		};
		globalThis.renderBlock = s => s;
		globalThis.rapierDirty = () => {};
		globalThis._notifyHistoryState = () => {};
		globalThis._scheduleStatsUpdate = () => {};
		globalThis._rapierCaptureEditorViewport = () => ({});
		globalThis._rapierRestoreEditorViewport = () => {};
		globalThis.showToast = () => {};

		function mountDiagram() {
			const wrapper = document.querySelector('.block-wrapper');
			wrapper.textContent = '';
			const d = document.createElement('div');
			d.className = 'diagram-block';
			d.style.position = 'relative';
			const doc = new DOMParser().parseFromString(initialSvg, 'image/svg+xml');
			const svg = document.importNode(doc.documentElement, true);
			const parsed = parseBody(block.raw.replace(/^\\\`\\\`\\\`mermaid\\n|\\n\\\`\\\`\\\`$/g, ''));
			const recipe = structuredClone(initialRecipe);
			for (const [shapeId, target] of Object.entries(initialLabels)) {
				const sh = recipe.shapes.find(s => s.id === shapeId);
				const g = svg.querySelector('[data-shape-id="' + shapeId + '"]');
				if (sh && target.kind === 'node' && target.id === 'Start') {
					sh.label = parsed.startLabel;
					const t = g?.querySelector('text');
					if (t) t.textContent = parsed.startLabel;
				}
				if (sh && target.kind === 'edge' && target.id === 0) {
					sh.label = parsed.edgeLabel;
					const t = g?.querySelector('text');
					if (t) t.textContent = parsed.edgeLabel;
				}
			}
			d.appendChild(svg);
			wrapper.appendChild(d);
			const body = block.raw.replace(/^\\\`\\\`\\\`mermaid\\n|\\n\\\`\\\`\\\`$/g, '');
			globalThis.RapierFlowchartEditor.bind(d, body, recipe, initialLabels);
			return d;
		}

		globalThis._writeBlockDOM = () => { mountDiagram(); };
		globalThis._rapierFillDiagram = async () => {};

		(0, eval)(editorSrc);
		let diagram = mountDiagram();
		const findShapeGroup = (d, kind, id) => [...d.querySelectorAll('[data-shape-id]')].find(g => {
			const t = initialLabels[g.dataset.shapeId];
			return t && t.kind === kind && t.id === id;
		});

		await globalThis.RapierFlowchartEditor.open(diagram, findShapeGroup(diagram, 'node', 'Start'));
		let textarea = diagram.querySelector('textarea.rapier-diagram-label');
		textarea.value = 'Discarded quick edit';
		textarea.dispatchEvent(new Event('input', {bubbles: true}));
		textarea.dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape', bubbles: true, cancelable: true}));
		const afterFastEscape = {
			editing: globalThis.RapierFlowchartEditor.editing(),
			raw: block.raw,
			sourceStore: currentSource,
			commits: commits.length,
			svgText: findShapeGroup(document.querySelector('.diagram-block'), 'node', 'Start')?.textContent.trim(),
		};

		diagram = document.querySelector('.diagram-block');
		await globalThis.RapierFlowchartEditor.open(diagram, findShapeGroup(diagram, 'node', 'Start'));
		textarea = diagram.querySelector('textarea.rapier-diagram-label');
		textarea.value = 'Flushed intermediate edit';
		textarea.dispatchEvent(new Event('input', {bubbles: true}));
		await new Promise(r => setTimeout(r, 680));
		const rawMidEdit = block.raw;
		textarea.dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape', bubbles: true, cancelable: true}));
		const afterDelayedEscape = {
			editing: globalThis.RapierFlowchartEditor.editing(),
			rawMidEdit,
			raw: block.raw,
			sourceStore: currentSource,
			svgText: findShapeGroup(document.querySelector('.diagram-block'), 'node', 'Start')?.textContent.trim(),
		};

		diagram = document.querySelector('.diagram-block');
		await globalThis.RapierFlowchartEditor.open(diagram, findShapeGroup(diagram, 'edge', 0));
		textarea = diagram.querySelector('textarea.rapier-diagram-label');
		textarea.value = 'discarded edge';
		textarea.dispatchEvent(new Event('input', {bubbles: true}));
		textarea.dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape', bubbles: true, cancelable: true}));
		const afterEdgeEscape = {
			raw: block.raw,
			edgeSvgText: findShapeGroup(document.querySelector('.diagram-block'), 'edge', 0)?.textContent.trim(),
		};

		diagram = document.querySelector('.diagram-block');
		await globalThis.RapierFlowchartEditor.open(diagram, findShapeGroup(diagram, 'node', 'Start'));
		textarea = diagram.querySelector('textarea.rapier-diagram-label');
		textarea.value = 'Confirmed label';
		textarea.dispatchEvent(new Event('input', {bubbles: true}));
		textarea.dispatchEvent(new KeyboardEvent('keydown', {key: 'Enter', bubbles: true, cancelable: true}));
		const afterEnter = {
			editing: globalThis.RapierFlowchartEditor.editing(),
			raw: block.raw,
			sourceStore: currentSource,
			svgText: findShapeGroup(document.querySelector('.diagram-block'), 'node', 'Start')?.textContent.trim(),
		};

		return {afterFastEscape, afterDelayedEscape, afterEdgeEscape, afterEnter};
	})()`);

	assert.equal(result.afterFastEscape.editing, false);
	assert.equal(result.afterFastEscape.raw, initialFence);
	assert.equal(result.afterFastEscape.sourceStore, initialFence);
	assert.equal(result.afterFastEscape.commits, 0);
	assert.equal(result.afterFastEscape.svgText, 'Original label');

	assert.equal(result.afterDelayedEscape.editing, false);
	assert.match(result.afterDelayedEscape.rawMidEdit, /Flushed intermediate edit/);
	assert.equal(result.afterDelayedEscape.raw, initialFence);
	assert.equal(result.afterDelayedEscape.sourceStore, initialFence);
	assert.equal(result.afterDelayedEscape.svgText, 'Original label');

	assert.equal(result.afterEdgeEscape.raw, initialFence);
	assert.equal(result.afterEdgeEscape.edgeSvgText, 'yes');

	assert.equal(result.afterEnter.editing, false);
	assert.match(result.afterEnter.raw, /Start\["Confirmed label"\]/);
	assert.equal(result.afterEnter.sourceStore, result.afterEnter.raw);
	assert.equal(result.afterEnter.svgText, 'Confirmed label');
	assert.equal(parseFlowchart(result.afterEnter.raw.replace(/^```mermaid\n|\n```$/g, '')).graph.nodes.find(n => n.id === 'Start').label, 'Confirmed label');
	assert.equal(typeof editFlowchartLabel, 'function');
	assert.equal(typeof _rapierDrawTextLayout, 'function');
});
