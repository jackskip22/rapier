// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {measure} from './watercolor-link.mjs';
import {FORBIDDEN, ENFORCED, HUBS_CEILING, STRICT_HUBS_CEILING, CUT_HUBS, STRICT_REFUSED, STRICT_MARKUP, STRICT_ABSENT_IDS, WATERCOLOR_APP_ABSENT_IDS, strictMarkup, rootScripts, stripNotes} from './watercolor-profile.mjs';

test('the Watercolor roots are Drawing and partshared without Sheets', () => {
	const {parts, scripts} = rootScripts();
	assert.ok(parts.includes('drawing') && parts.includes('partshared'));
	assert.equal(parts.includes('sheets'), false, 'Watercolor never carries the editor Sheets part');
	assert.ok(scripts.includes('draw/draw.js'));
	assert.ok(scripts.includes('draw/watercolor-app.js'), 'Windows/Android profile includes the Watercolor app shell');
	assert.equal(rootScripts({strict: true}).scripts.includes('draw/watercolor-app.js'), false, 'iOS strict carries no Windows/Android app shell');
	assert.equal(rootScripts({strict: true}).scripts.includes('editor/feedback.js'), false, 'iOS strict carries no web Feedback script');
});

test('the link report is repeatable and each forbidden family matches real units', () => {
	const first = measure(), second = measure();
	assert.deepEqual(first, second, 'the same sources give the same report');
	assert.ok(first.keptUnits > 0 && first.keptBytes < first.poolBytes, 'the link keeps part of the editor, never all of it');
	for (const name of Object.keys(FORBIDDEN)) assert.ok(first.families[name].units > 0, name + ' matches no editor unit: its pattern is dead');
	for (const name of ENFORCED) assert.equal(first.families[name].reached, 0, name + ' is enforced but still reached in watercolor');
	const strict = measure({strict: true});
	for (const name of ENFORCED) assert.equal(strict.families[name].reached, 0, name + ' is enforced but still reached in watercolor-strict');
});

test('neither Watercolor profile reaches any editor hub', () => {
	const {hubs} = measure();
	assert.ok(hubs.length <= HUBS_CEILING, `${hubs.length} hubs, the ceiling is ${HUBS_CEILING}: ` + hubs.map(([name]) => name).join(', '));
	assert.equal(hubs.length, HUBS_CEILING, 'a cut lowers HUBS_CEILING in the same commit (tools/watercolor-profile.mjs)');
	for (const name of CUT_HUBS) assert.ok(!hubs.some(([hub]) => hub === name), name + ' is named again');
	const strict = measure({strict: true});
	assert.ok(strict.hubs.length <= STRICT_HUBS_CEILING, `${strict.hubs.length} strict hubs, the ceiling is ${STRICT_HUBS_CEILING}: ` + strict.hubs.map(([name]) => name).join(', '));
	assert.equal(strict.hubs.length, STRICT_HUBS_CEILING);
});

test('neither Watercolor profile reads Notes text: fenced spans are stripped and what is left parses and names no Notes identifier', async () => {
	const {readFileSync} = await import('node:fs');
	const acorn = (await import('../agent/vendor/acorn.mjs')).default;
	const found = [];
	const paths = [...new Set([...rootScripts({strict: false}).scripts, ...rootScripts({strict: true}).scripts])];
	for (const path of paths) {
		const text = stripNotes(readFileSync(new URL('../' + path, import.meta.url), 'utf8'));
		const comments = [];
		acorn.parse(text, {ecmaVersion: 'latest', sourceType: 'script', onComment: (block, body, start, end) => comments.push([start, end])});
		let code = text;
		for (const [start, end] of comments.reverse()) code = code.slice(0, start) + ' '.repeat(end - start) + code.slice(end);
		for (const [at, line] of code.split('\n').entries()) if (STRICT_REFUSED.test(line)) found.push(path + ':' + (at + 1) + ': ' + line.trim().slice(0, 100));
	}
	assert.deepEqual(found, [], 'Notes text in the Watercolor link:\n' + found.join('\n'));
});

test('a fenced parameter takes its callers\' fenced argument with it: no strict call passes more arguments than the stripped signature has', async () => {
	const {readFileSync} = await import('node:fs');
	const top = text => { const out = []; let depth = 0, quote = '', at = 0;
		for (let i = 0; i < text.length; i++) { const c = text[i];
			if (quote) { if (c === '\\') i++; else if (c === quote) quote = ''; continue; }
			if (c === '"' || c === '\'' || c === '`') { quote = c; continue; }
			if ('([{'.includes(c)) depth++; else if (')]}'.includes(c)) depth--;
			else if (c === ',' && depth === 0) { out.push(text.slice(at, i)); at = i + 1; } }
		const last = text.slice(at); if (last.trim()) out.push(last); return out; };
	const closing = (text, open) => { let depth = 0, quote = ''; for (let i = open; i < text.length; i++) { const c = text[i];
		if (quote) { if (c === '\\') i++; else if (c === quote) quote = ''; continue; }
		if (c === '"' || c === '\'' || c === '`') quote = c; else if (c === '(') depth++; else if (c === ')' && --depth === 0) return i; } return -1; };
	const sources = rootScripts({strict: true}).scripts.map(path => [path, readFileSync(new URL('../' + path, import.meta.url), 'utf8')]);
	const fenced = new Map();
	for (const [, text] of sources) for (const m of text.matchAll(/function\s+([A-Za-z_$][\w$]*)\s*\(/g)) {
		const open = m.index + m[0].length - 1, end = closing(text, open); if (end < 0) continue;
		const params = text.slice(open + 1, end); if (!params.includes('/*@notes*/')) continue;
		fenced.set(m[1], top(stripNotes(params)).length);
	}
	assert.ok(fenced.size > 0, 'no function carries a fenced parameter: the check is dead');
	const bad = [];
	for (const [path, text] of sources) { const stripped = stripNotes(text);
		for (const [name, count] of fenced) for (const m of stripped.matchAll(new RegExp('(?<![\\w$.])' + name + '\\s*\\(', 'g'))) {
			if (/function\s+$/.test(stripped.slice(Math.max(0, m.index - 12), m.index))) continue;
			const open = m.index + m[0].length - 1, end = closing(stripped, open); if (end < 0) continue;
			const given = top(stripped.slice(open + 1, end)).length;
			if (given > count) bad.push(`${path}: ${name}(…) passes ${given}, the strict signature takes ${count}`);
		} }
	assert.deepEqual(bad, []);
});

test('neither Watercolor page reads editor markup it does not carry', async () => {
	const {readFileSync} = await import('node:fs');
	const ui = readFileSync(new URL('../editor/ui.html', import.meta.url), 'utf8');
	const editorIds = new Set([...ui.matchAll(/\bid="([^"]+)"/g)].map(m => m[1]));
	for (const [label, strict, markupOptions, absent] of [
		['watercolor-strict (iOS)', true, STRICT_MARKUP, STRICT_ABSENT_IDS],
		['watercolor (Windows/Android)', false, {app: true}, WATERCOLOR_APP_ABSENT_IDS],
	]) {
		const carriedHtml = strictMarkup(ui, markupOptions);
		const carried = new Set([...carriedHtml.matchAll(/\bid="([^"]+)"/g)].map(m => m[1]));
		const bad = [];
		for (const path of rootScripts({strict}).scripts) {
			const text = stripNotes(readFileSync(new URL('../' + path, import.meta.url), 'utf8'));
			for (const m of text.matchAll(/getElementById\(\s*['"]([\w-]+)['"]\s*\)|querySelector(?:All)?\(\s*['"]#([\w-]+)/g)) {
				const id = m[1] || m[2];
				if (editorIds.has(id) && !carried.has(id) && !absent.includes(id)) bad.push(`${label}: ${path} reads #${id}`);
			}
			for (const m of text.matchAll(/_rapierDrawSourceGlyph(?:Body)?\(\s*['"]([^'"]+)['"]/g)) if (/^[#\[]/.test(m[1])) bad.push(`${label}: ${path} copies a glyph from the editor markup by ${m[1]}`);
		}
		assert.deepEqual([...new Set(bad)], []);
	}
});
