// SPDX-License-Identifier: AGPL-3.0-only
import {readFileSync, readdirSync, statSync} from 'node:fs';
import {join, relative, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {WATER_PIGMENTS, WATER_BRUSHES} from '../draw/water-data.mjs';
import {WATERCOLOR_FIRST, WATERCOLOR_BRUSH_FIRST} from '../draw/watercolor-order.mjs';
import {cachedCodeIdentitySync, cachedStepSync, keepStepSync, readGateTextSync, runtimeIdentitySync, stepKey} from './build-cache.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const DIRS = ['draw', 'editor', 'agent', 'mcp', 'shell', 'notes', 'windows', 'android', 'ios', 'presets'];
const OWNERS = new Set(['draw/watercolor-order.mjs', 'draw/water-pigments.mjs', 'draw/water-data.mjs']);
const ids = WATER_PIGMENTS.map(row => row.id).join('|').replace(/[-]/g, '\\-');
const LIST = new RegExp('[\'"`](' + ids + ')[\'"`]\\s*[,:]\\s*[\'"`](' + ids + ')[\'"`]');
const brushIds = WATER_BRUSHES.map(row => row.id).join('|').replace(/[-/]/g, '\\$&');
const BRUSH_LIST = new RegExp('[\'"`](' + brushIds + ')[\'"`]\\s*[,:]\\s*[\'"`](' + brushIds + ')[\'"`]');

function* sources(dir) {
	for (const name of readdirSync(dir)) {
		if (name === 'node_modules' || name.startsWith('.')) continue;
		const path = join(dir, name), info = statSync(path);
		if (info.isDirectory()) yield* sources(path);
		else if (/\.(?:m?js|kt|cpp|h|swift)$/.test(name)) yield path;
	}
}

export function watercolorOrderProblems(base = root) {
	const rows = [];
	for (const dir of DIRS) {
		let start; try { start = join(base, dir); statSync(start); } catch { continue; }
		for (const path of sources(start)) {
			const file = relative(base, path).replaceAll('\\', '/');
			if (OWNERS.has(file)) continue;
			const {text, hash} = readGateTextSync(path);
			rows.push({file, text, hash});
		}
	}
	const key = stepKey('watercolor-order', {tool: cachedCodeIdentitySync([import.meta.url]), runtime: runtimeIdentitySync(), files: rows.map(r => [r.file, r.hash])});
	const hit = cachedStepSync(key, Array.isArray);
	if (hit) return hit;
	const problems = [];
	for (const id of WATERCOLOR_FIRST) if (!WATER_PIGMENTS.some(row => row.id === id)) problems.push('draw/watercolor-order.mjs names ' + id + ', which the pigment table does not hold');
	for (const id of WATERCOLOR_BRUSH_FIRST) if (!WATER_BRUSHES.some(row => row.id === id)) problems.push('draw/watercolor-order.mjs names ' + id + ', which the brush table does not hold');
	for (const {file, text} of rows) {
		const match = LIST.exec(text);
		if (match) problems.push(file + ' lists watercolor colors of its own (' + match[0].slice(0, 60) + '): read draw/watercolor-order.mjs');
		const brushes = BRUSH_LIST.exec(text);
		if (brushes) problems.push(file + ' lists watercolor brushes of its own (' + brushes[0].slice(0, 60) + '): read draw/watercolor-order.mjs');
	}
	keepStepSync(key, problems);
	return problems;
}

export function checkWatercolorOrder() {
	const problems = watercolorOrderProblems();
	if (problems.length) throw new Error('One watercolor color order (draw/watercolor-order.mjs):\n  ' + problems.join('\n  '));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
	const problems = watercolorOrderProblems();
	console.log(problems.length ? problems.join('\n') : 'one watercolor color and brush order: draw/watercolor-order.mjs, no other list');
	process.exitCode = problems.length ? 1 : 0;
}
