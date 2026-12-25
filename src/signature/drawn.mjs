// SPDX-License-Identifier: AGPL-3.0-only
import {splitOpeningFrontmatter} from '../spec/frontmatter.mjs';
import {PAGE_BREAK_MARKER} from '../spec/md-marks.mjs';
import {readDocumentSettings} from '../spec/document-settings.mjs';
import {parseLayout} from '../spec/md-layout.mjs';
import {codeFence} from './lines.mjs';

const OWN_NOTES = new RegExp(/^<!-- rapier-word:v1\r?\n\{.*\}\r?\n-->[ \t]*$|(!\[[^\]\n]*\](?:\[[^\]\n]*\]|\([^)\n]*\)))?[ \t]*(<!--md-layout:v1[^>\n]*-->)/.source + '|^' + PAGE_BREAK_MARKER + '[ \\t]*$', 'gm');

export function drawnMarkdown(markdown) {
	const source = String(markdown || ''), {frontmatter, body} = splitOpeningFrontmatter(source);
	const words = frontmatter === null ? null : unseenWords(frontmatter, body), text = words === null ? source : words.map(line => line + '\n\n').join('') + body, code = codeRanges(text);
	return text.replace(OWN_NOTES, (note, picture, layout, at) => picture || layout && !parseLayout(layout) || code.some(([from, to]) => at >= from && at < to) ? note : '');
}

function codeRanges(text) {
	const kept = text.split('\n'), lines = kept.map(line => line.replace(/\r$/, '')), ranges = [];
	for (let i = 0, at = 0; i < lines.length; i++) {
		const from = at, end = codeFence(lines, i)?.end ?? -1;
		at += kept[i].length + 1;
		while (i < end) at += kept[++i].length + 1;
		if (end >= 0) ranges.push([from, at]);
	}
	return ranges;
}

export function numberNotes(lines, mark) {
	const code = new Set();
	for (let i = 0; i < lines.length; i++) for (const end = codeFence(lines, i)?.end ?? -1; i <= end; i++) { code.add(i); if (i === end) break; }
	const notes = lines.map((line, at) => code.has(at) ? '' : /^\s*\[\^([^\]]+)\]:/.exec(line)?.[1]).filter(Boolean);
	if (!notes.length) return lines;
	return lines.map((line, at) => code.has(at) ? line : line.replace(/\[\^([^\]]+)\](:?)/g, (whole, id, colon) => notes.includes(id) ? mark(notes.indexOf(id) + 1) + (colon && !line.trim().indexOf(whole) ? '' : colon) : whole));
}

function unseenWords(header, body) {
	if (/(^|\s)#/.test(header)) return null;
	const settings = Object.keys(readDocumentSettings('')), stands = body.replace(/<!--[\s\S]*?(?:-->|(?![\s\S]))|^ {0,3}\[[^\]\n]+\]:[ \t].*$/gm, '').toLowerCase();
	const written = [];
	let list = null;
	for (const line of header.trimEnd().split(/\r\n|\r|\n/).slice(1, -1)) {
		if (!line.trim()) continue;
		const item = /^[ \t]*-[ \t]+(.*)$/.exec(line);
		if (item) {
			if (!list) return null;
			list.values.push(item[1]);
			continue;
		}
		const [, key, value = ''] = /^([a-z][a-z-]*):(?:[ \t]+(.*))?$/.exec(line) || [];
		list = null;
		if (['title', 'subtitle', 'tags', 'tag', 'aliases', 'alias'].includes(key)) {
			const row = {key, values: value.startsWith('[') && value.endsWith(']') ? value.slice(1, -1).split(',') : value.trim() ? [value] : []};
			written.push(row);
			if (!row.values.length && !['title', 'subtitle'].includes(key)) list = row;
			continue;
		}
		if (key === 'word-template') continue;
		const name = key?.startsWith('rapier-') && key.endsWith('font') ? key.slice(7) : key;
		if (!settings.includes(name) || readDocumentSettings('---\n' + name + ': ' + value + '\n---\n')[name] == null) return null;
	}
	const lines = [];
	for (const {key, values} of written) {
		const words = values.map(word => word.trim().replace(/^(["'])(.*)\1$/, '$2')).filter(Boolean);
		if (words.some(word => /[<>[\]\\`|]/.test(word))) return null;
		if (words.some(word => !stands.includes(word.toLowerCase()))) lines.push(key[0].toUpperCase() + key.slice(1) + ': ' + words.join(', '));
	}
	return lines;
}
