// SPDX-License-Identifier: AGPL-3.0-only
import {decodeEntities} from './pictures.mjs';

const RULES = [
	[/^`([^`]+)`/, match => [{text: match[1], code: true}]],
	[/^\[([^\]]+)\]\(<?([^)\s>]+)>?(?:\s+"[^"]*")?\)/, (match, style) => {
		const words = parse(match[1], style), shown = words.map(run => run.text).join('');
		return shown === match[2] || 'mailto:' + shown === match[2] ? words : [...words, {...style, text: ` (${match[2]})`}];
	}],
	[/^(~~)(?=\S)(.+?)(?<=\S)~~(?!~)/, (match, style) => parse(match[2], {...style, strike: true})],
	[/^(\*\*\*|___)(?=\S)(.+?)(?<=\S)\1(?!\w)/, (match, style) => parse(match[2], {...style, bold: true, italic: true})],
	[/^(\*\*)(?=\S)((?:[^*]|\*(?!\*))+?)(?<=\S)\*\*(?!\*)/, (match, style) => parse(match[2], {...style, bold: true})],
	[/^(\*)(?=[^\s*])((?:[^*]|\*\*[^*]+\*\*)*?[^\s*]|(?:[^*]|\*\*[^*]+\*\*)*\*\*[^*]+\*\*)\*(?!\*)/, (match, style) => parse(match[2], {...style, italic: true})],
	[/^(__)(?=\S)(.+?)(?<=\S)__(?![\p{L}\p{N}_])/u, (match, style) => parse(match[2], {...style, bold: true})],
	[/^(_)(?=[^\s_])([^_]*?)(?<=\S)_(?![\p{L}\p{N}_])/u, (match, style) => parse(match[2], {...style, italic: true})],
];

function parse(source, style) {
	const runs = [];
	const add = run => {
		const last = runs.at(-1);
		if (last && Boolean(last.bold) === Boolean(run.bold) && Boolean(last.italic) === Boolean(run.italic) && Boolean(last.code) === Boolean(run.code) && Boolean(last.strike) === Boolean(run.strike)) last.text += run.text;
		else runs.push({...run});
	};
	for (let at = 0; at < source.length;) {
		const char = source[at], next = source[at + 1];
		if (char === '\\' && next && /[!-/:-@[-`{-~]/.test(next)) { add({...style, text: next}); at += 2; continue; }
		const row = /^(?:_{4,}|\*{4,}|~{3,})/.exec(source.slice(at, at + 2000))?.[0];
		if (row) { add({...style, text: row}); at += row.length; continue; }
		if ('`[*_~'.includes(char) && !(char === '_' && /[\p{L}\p{N}_]/u.test(source[at - 1] || ''))) {
			const rest = source.slice(at);
			let match = null;
			const rule = RULES.find(([pattern]) => match = pattern.exec(rest));
			if (rule) { for (const run of rule[1](match, style)) add(run.code ? {...style, ...run} : run); at += match[0].length; continue; }
		}
		add({...style, text: char});
		at++;
	}
	return runs;
}

export function asWritten(text, strip) {
	const kept = [], keep = value => '\ue000' + (kept.push(value) - 1) + '\ue001';
	return strip(String(text ?? '')
		.replace(/(?<![\\`])(`+)(?!`)(.+?)(?<!`)\1(?!`)/g, code => keep(code))
		.replace(/\\[!-/:-@[-`{-~]/g, mark => keep(mark))
		.replace(/<((?:https?|mailto):[^<>\s]+)>/gi, '$1'))
		.replace(/&(?:#\d{1,7}|#x[0-9a-f]{1,6}|[a-z][a-z0-9]*);/gi, entity => { const read = decodeEntities(entity); return /^[\\`*_[\]~]$/.test(read) ? keep('\\' + read) : read; })
		.replace(/\ue000(\d+)\ue001/g, (whole, at) => kept[at] ?? whole);
}

export const inlineRuns = source => parse(String(source ?? ''), {});
export const plainInline = source => inlineRuns(source).map(run => run.text).join('');
