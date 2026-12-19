// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {dirname, resolve} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';

import {PARTS} from './parts.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export function auditCutPlan({parts, editorScripts, html}) {
	const byId = new Map(parts.map(p => [p.id, p]));
	const partScripts = new Set(parts.flatMap(p => p.scripts || []));
	const problems = [];

	const agentPart = byId.get('agent');
	if (!agentPart || !agentPart.scripts.includes('agent/browser.js') || !agentPart.scripts.includes('editor/agent-bar.js')) {
		problems.push('agent part must hold agent/browser.js and editor/agent-bar.js');
	}
	if (/id="rapier-apps-runtime"/.test(html) || /id="rapier-part-agent"/.test(html)) {
		problems.push('rapier.html must not carry inline rapier-apps-runtime or rapier-part-agent');
	}

	const drawingPart = byId.get('drawing');
	for (const script of ['draw/draw.js', 'draw/paint-tool.js', 'draw/water-tool.js', 'draw/flowchart-editor.js']) {
		if (!drawingPart?.scripts.includes(script)) problems.push(`drawing part missing ${script}`);
	}
	if (/id="rapier-part-drawing"/.test(html)) problems.push('rapier.html must not carry inline rapier-part-drawing');
	for (const coreScript of ['draw/reader.js', 'layout/browser.js', 'layout/actions.js', 'images/browser.js']) {
		if (!editorScripts.includes(coreScript) || partScripts.has(coreScript)) {
			problems.push(`${coreScript} must remain in core rapier.html`);
		}
	}

	const wordPart = byId.get('word');
	if (wordPart?.globals?.RapierDocxFonts !== 'shell/fonts/docx-fonts.mjs') {
		problems.push('word part must own RapierDocxFonts (shell/fonts/docx-fonts.mjs)');
	}
	if (/id="rapier-part-word"/.test(html)) problems.push('rapier.html must not carry inline rapier-part-word');

	const notesPart = byId.get('notes');
	if (!notesPart?.scripts.includes('editor/live.js') || !notesPart?.scripts.includes('notes/sync-ui.js') || notesPart?.globals?.RapierNotesSyncSession !== 'notes/sync-api.mjs') {
		problems.push('notes part must carry editor/live.js, notes/sync-ui.js, and RapierNotesSyncSession');
	}
	if (/id="rapier-part-notes"/.test(html)) problems.push('rapier.html must not carry inline rapier-part-notes');

	return problems;
}

test('rapier.html cut plan holds across PARTS, core scripts, and built rapier.html', async () => {
	const [editorScriptsJson, html] = await Promise.all([
		readFile(resolve(repoRoot, 'editor/scripts.json'), 'utf8'),
		readFile(resolve(repoRoot, 'rapier.html'), 'utf8'),
	]);
	const editorScripts = JSON.parse(editorScriptsJson);
	assert.deepEqual(auditCutPlan({parts: PARTS, editorScripts, html}), []);
	assert.match(html, /id="rapier-editor-runtime"/, 'core editor runtime stays in rapier.html');
	assert.equal((html.match(/id="rapier-part-[a-z0-9-]*"/g) || []).length, 0, 'rapier.html carries zero inline part elements');
});

test('negative control: auditCutPlan fails if agent/drawing/word/notes inline into rapier.html or reader leaves core', () => {
	const editorScripts = ['draw/reader.js', 'layout/browser.js', 'layout/actions.js', 'images/browser.js'];
	assert.ok(
		auditCutPlan({
			parts: PARTS,
			editorScripts,
			html: '<script id="rapier-part-agent"></script>',
		}).some(msg => msg.includes('rapier-part-agent'))
	);
	assert.ok(
		auditCutPlan({
			parts: PARTS.map(p => p.id === 'drawing' ? {...p, scripts: [...p.scripts, 'draw/reader.js']} : p),
			editorScripts,
			html: '<script id="rapier-editor-runtime"></script>',
		}).some(msg => msg.includes('draw/reader.js must remain in core'))
	);
});
