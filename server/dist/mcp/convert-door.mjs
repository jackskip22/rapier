// SPDX-License-Identifier: AGPL-3.0-only
export const CONVERTER = 'https://rapier.website/jxl';
const short = name => name.length > 64 ? name.slice(0, 30) + '…' + name.slice(-30) : name;

const FAMILIES = ['codex', 'openai', 'claude', 'cursor', 'other', 'unknown'];
export const converterFor = family => CONVERTER + '?from=' + (FAMILIES.includes(family) ? family : 'unknown');
function svgOutputName(name, taken) {
	const leaf = String(name || 'picture').split(/[\\/]/).pop().replace(/[\x00-\x1f\x7f<>:"/\\|?*]/g, '_').trim() || 'picture';
	const stem = leaf.replace(/\.[^.]+$/, '') || 'picture';
	let candidate = stem + '.svg';
	for (let n = 2; taken.has(candidate.toLowerCase()); n++) candidate = stem + '-' + n + '.svg';
	taken.add(candidate.toLowerCase());
	return candidate;
}

export function convertOnDoor({files = [], to, quality, effort, max_bytes, longer_side, remove_location, trace} = {}, uncounted = 0, family = 'unknown') {
	const converter = converterFor(family);
	const resolvedTo = to === 'svg' || (to === undefined && trace !== undefined) ? 'svg' : to;
	const svg = resolvedTo === 'svg';
	const given = (Array.isArray(files) ? files : [files]).filter(file => file !== undefined && file !== null);
	const usable = given.filter(file => typeof file === 'object' && typeof file.file_id === 'string' && file.file_id);
	const taken = new Set();
	const named = usable.map(file => {
		const name = short(String(file.file_name || 'picture'));
		return {name, ...(svg ? {output: svgOutputName(name, taken)} : {}), file_id: file.file_id,
			...(file.mime_type ? {mime_type: file.mime_type} : {})};
	});
	const count = named.length, unpassed = given.length - count + uncounted;
	const work = svg ? 'trace to SVG' : 'convert';
	const ending = svg ? 'trace' : 'conversion';
	const outputs = svg && count ? named.map(file => file.output).join(', ') : '';
	const opened = 'Rapier\'s converter opens in this chat\'s view' + (count ? ' with ' + count + (count === 1 ? ' picture' : ' pictures') : '') +
		'. ' + (count
			? (svg
				? (count === 1 ? 'It will ' : 'They ') + 'trace to SVG on the person\'s own device as ' + outputs + ', where the person saves ' + (count === 1 ? 'the result' : 'the results') + '. The server converts nothing, so there is no count here.'
				: 'They ' + work + ' on the person\'s own device, where the person saves the results. The server converts nothing, so there is no count here.')
			: 'No picture reached it, so it is empty: the person chooses pictures there, and they ' + work + ' on the person\'s own device.') +
		(unpassed ? ' ' + unpassed + (unpassed === 1 ? ' picture was' : ' pictures were') + ' passed without a file_id, so the converter cannot read ' + (unpassed === 1 ? 'it' : 'them') +
			'. Pass ' + (unpassed === 1 ? 'it' : 'them') + ' again in files, which carries the file_id, or the person can choose ' + (unpassed === 1 ? 'it' : 'them') + ' in the converter.' : '') +
		' The converter tells you what it got and how the ' + ending + ' ended.';
	const hint = svg
		? 'Where no view shows, open the picture in Rapier (https://rapier.website) and choose Trace to SVG.'
		: 'Where no view shows, ' + converter + ' converts the pictures on the person\'s device. An agent with a shell converts its own files: ' +
			'npx jpegxl <file> --json (a .jxl that carries its JPEG restores with --out <name>.jpg).';
	return {reply: {outcome: 'converter', receipt: {stage: 'handed_off'}, converter, pictures: count, ...(unpassed ? {unpassed} : {}), message: opened,
		...(resolvedTo ? {to: resolvedTo} : {}), ...(quality ? {quality} : {}), ...(effort ? {effort} : {}),
		...(max_bytes ? {max_bytes} : {}), ...(longer_side ? {longer_side} : {}), ...(typeof remove_location === 'boolean' ? {remove_location} : {}), ...(trace || svg ? {trace: trace || 'auto'} : {}),
		hint, files: named}, content: []};
}
