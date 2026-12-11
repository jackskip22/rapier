// SPDX-License-Identifier: AGPL-3.0-only
import {readFile, writeFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';
import {mcpDescriptors, UI_RESOURCE, CONVERT_QUALITIES, CONVERT_DEFAULT_QUALITY, CONVERT_QUALITY_MIN, CONVERT_QUALITY_MAX, CONVERT_EFFORT} from '../agent/catalog.mjs';

export const AGENTS_PAGE = resolve(fileURLToPath(new URL('../', import.meta.url)), '../docs/agents.md');
const COUNT = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve'];
const code = word => '`' + word + '`';
const list = words => words.length < 2 ? words.join('') : words.slice(0, -1).join(', ') + ' or ' + words.at(-1);

export const toolLines = (tools = mcpDescriptors({uiResource: UI_RESOURCE})) => [
	(COUNT[tools.length] || String(tools.length)) + ' tools. Each line is the tool\'s own description, word for word.', '',
	...tools.map(tool => '- **' + code(tool.name) + '**: ' + tool.description)];
export const settingsLine = () => '- **Settings.** ' + code('quality') + ': ' +
	list(CONVERT_QUALITIES.map(mode => code(mode) + (mode === CONVERT_DEFAULT_QUALITY ? ' (default)' : ''))) +
	', or a number from ' + CONVERT_QUALITY_MIN + ' to ' + CONVERT_QUALITY_MAX + '. ' + code('effort') + ': ' + CONVERT_EFFORT.min + ' to ' +
	CONVERT_EFFORT.max + ' (default ' + CONVERT_EFFORT.start + '). Higher is smaller and slower. ' + CONVERT_EFFORT.long + ' and ' +
	CONVERT_EFFORT.max + ' take a while, longer on a slower machine.';

export function agentsPage(text) {
	const lines = text.split('\n');
	const count = lines.findIndex(line => / tools\. Each line is the tool's own description, word for word\.$/.test(line));
	if (count < 0) throw new Error('docs/agents.md: the tool list\'s first line ("... tools. Each line is the tool\'s own description, word for word.") is missing');
	let end = count + 1;
	while (end < lines.length && (lines[end] === '' || lines[end].startsWith('- **`'))) end++;
	while (end > count + 1 && lines[end - 1] === '') end--;
	lines.splice(count, end - count, ...toolLines());
	const settings = lines.findIndex(line => line.startsWith('- **Settings.** `quality`'));
	if (settings < 0) throw new Error('docs/agents.md: the converter\'s "- **Settings.**" line is missing');
	lines[settings] = settingsLine();
	return lines.join('\n');
}

export async function checkAgentsPage({write = false} = {}) {
	const text = await readFile(AGENTS_PAGE, 'utf8'), next = agentsPage(text);
	if (next === text) return {changed: false};
	if (write) { await writeFile(AGENTS_PAGE, next); return {changed: true}; }
	throw new Error('docs/agents.md differs from the catalog (agent/catalog.mjs): run node repo/tools/agents-page.mjs --write');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	console.log(JSON.stringify(await checkAgentsPage({write: process.argv.includes('--write')})));
}
