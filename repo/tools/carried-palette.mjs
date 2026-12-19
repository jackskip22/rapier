// SPDX-License-Identifier: AGPL-3.0-only
import {WATERCOLOR_CARRIED, watercolorCarriedBrushes, watercolorCarriedColors} from '../draw/watercolor-order.mjs';
import {WATER_PIGMENT_DATA} from '../draw/water-pigments.mjs';
import {BRUSHES} from '../draw/water-materials.mjs';

export const CARRIED_HOSTS = Object.freeze(Object.keys(WATERCOLOR_CARRIED));
export const IOS_OMITTED_DRAW_TOOLS = Object.freeze(['oil', 'acrylic']);

export function carriedSets(host) {
	if (!CARRIED_HOSTS.includes(host)) throw new Error('RAPIER_CARRIED must be one of ' + CARRIED_HOSTS.join(', ') + '; got ' + JSON.stringify(host));
	return {colors: watercolorCarriedColors(WATER_PIGMENT_DATA, host), brushes: watercolorCarriedBrushes(BRUSHES, host)};
}

const zeros = list => list.split(',').map(() => '0').join(',');

export function carriedSource(path, text, host) {
	if (!host) return text;
	const {colors, brushes} = carriedSets(host);
	const lines = text.split('\n');
	let rows = 0, thinned = 0;
	if (path === 'draw/water-pigments.mjs') {
		for (let at = 0; at < lines.length; at++) {
			const row = /^ \{id:"([^"]+)",/.exec(lines[at]);
			if (!row) continue;
			rows++;
			if (colors.has(row[1])) continue;
			const next = lines[at].replace(/coefficients:\[([^\]]*)\]/, (_, list) => 'coefficients:[' + zeros(list) + ']')
				.replace(/granulation:[-.\d]+/, 'granulation:0').replace(/staining:[-.\d]+/, 'staining:0');
			if (next === lines[at] && !/coefficients:\[0(,0)*\]/.test(next)) throw new Error('carried palette: could not thin ' + row[1]);
			lines[at] = next; thinned++;
		}
		if (rows !== WATER_PIGMENT_DATA.length) throw new Error('carried palette: ' + path + ' has ' + rows + ' rows, Water has ' + WATER_PIGMENT_DATA.length);
	} else if (path === 'draw/water-materials.mjs' || path === 'draw/water-materials-k.mjs') {
		for (let at = 0; at < lines.length; at++) {
			const row = /^ \['([a-z]+)','([^']*)',\{.*\}\](,?)$/.exec(lines[at]);
			if (!row) continue;
			rows++;
			if (brushes.has('water/' + row[1])) continue;
			lines[at] = " ['" + row[1] + "','" + row[2] + "',{}]" + row[3]; thinned++;
		}
		if (rows !== BRUSHES.length) throw new Error('carried palette: ' + path + ' has ' + rows + ' brush rows, Water has ' + BRUSHES.length);
	} else if (path === 'draw/water-specialty.mjs') {
		for (let at = 0; at < lines.length; at++) {
			const row = /^ \['([a-z-]+)',("[^"]*"|'[^']*'),'([^']*)','(#[0-9a-f]{6})',.*,'([a-z]+)'\](,?)$/.exec(lines[at]);
			if (!row) continue;
			rows++;
			lines[at] = " ['" + row[1] + "'," + row[2] + ",'" + row[3] + "','" + row[4] + "',0,0,0,[0,0,0],0,'" + row[5] + "']" + row[6]; thinned++;
		}
		if (!rows) throw new Error('carried palette: ' + path + ' has no specialty rows');
	} else if (path === 'agent/controls.mjs') {
		if (host !== 'ios') return text;
		const omitRe = new RegExp(`^\\tObject\\.freeze\\(\\{id: '(?:${IOS_OMITTED_DRAW_TOOLS.join('|')})',`);
		const kept = lines.filter(line => !omitRe.test(line));
		if (lines.length - kept.length !== IOS_OMITTED_DRAW_TOOLS.length) throw new Error('carried palette: agent/controls.mjs has no single Oil and Acrylic rows to leave out');
		return kept.join('\n');
	} else {
		return text;
	}
	return lines.join('\n');
}
