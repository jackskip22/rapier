// SPDX-License-Identifier: AGPL-3.0-only
// The Watercolor profile (RAPIER_PROFILE=watercolor): tools/build.mjs assembles the page as for the
import {scriptUnits, link} from './reader-slice.mjs';
import {FORBIDDEN, ENFORCED, WATERCOLOR_DROPPED_EFFECTS, STRICT_REFUSED, carriedParts, effectKey} from './watercolor-profile.mjs';

export const WATERCOLOR_FOLDER = 'dist/watercolor';

function fileOf(source) {
	const heads = [...source.matchAll(/^\/\* ([a-z]+\/[a-z0-9-]+\.js) \*\/$/gm)].map(match => [match.index, match[1]]);
	return at => { let file = 'editor/engine.js'; for (const [start, path] of heads) { if (start > at) break; file = path; } return file; };
}

export function linkWatercolor({source, parts, reads = [], dropped: table = WATERCOLOR_DROPPED_EFFECTS, strict = false, strictScripts = []}) {
	const carried = carriedParts({strict});
	const own = [...parts.filter(([id]) => carried.includes(id)).map(([, text]) => text), ...strictScripts.map(([, text]) => text)].join('\n');
	const pool = scriptUnits(source, {iife: false, file: 'core'});
	const file = fileOf(source);
	for (const unit of pool.units) unit.file = file(unit.start);
	const effects = pool.units.filter(unit => !unit.names.length);
	const keys = new Map(effects.map(unit => [unit, effectKey(unit.text)]));
	const present = new Set(keys.values());
	const stale = table.filter(row => !present.has(row.key));
	if (stale.length) throw new Error('tools/watercolor-profile.mjs drops start-up statements the core no longer has: ' + stale.map(row => JSON.stringify(row.key)).join(', '));
	const dropped = new Set(table.map(row => row.key));
	const forbid = pool.units.filter(unit => unit.names.some(name => ENFORCED.some(family => FORBIDDEN[family].test(name)))).flatMap(unit => unit.names);
	const linked = link({own, pools: [pool], forbid, names: [...reads], effects: unit => !strict && !dropped.has(keys.get(unit))});
	const manifest = watercolorManifest(pool, linked.kept, carried);
	checkWatercolorManifest(manifest);
	if (!strict) return {text: linked.text, manifest};
	const text = [linked.text, ...strictScripts.map(([path, script]) => '/* ' + path + ' */\n' + script)].join('\n');
	const notes = linked.kept.filter(unit => unit.names.some(name => STRICT_REFUSED.test(name)));
	if (notes.length) {
		const readBy = new Map(linked.kept.map(unit => [unit, null]));
		for (const unit of linked.kept) for (const next of unit.edges) if (readBy.has(next) && readBy.get(next) === null && next !== unit) readBy.set(next, unit);
		const chain = unit => { const names = []; for (let at = unit, n = 0; at && n < 12; at = readBy.get(at), n++) names.push(at.names[0] || effectKey(at.text).slice(0, 40)); return names.join(' <- '); };
		throw new Error('The strict Watercolor page carries Notes units: ' + notes.slice(0, 6).map(chain).join('; '));
	}
	return {text, manifest: {...manifest, strictScripts: strictScripts.map(([path]) => path)}};
}

export function watercolorManifest(pool, kept, carried) {
	const keptSet = new Set(kept), files = {};
	for (const unit of pool.units) {
		const row = files[unit.file] ||= {units: 0, kept: 0, bytes: 0, keptBytes: 0};
		row.units++; row.bytes += unit.text.length;
		if (keptSet.has(unit)) { row.kept++; row.keptBytes += unit.text.length; }
	}
	const families = Object.fromEntries(Object.entries(FORBIDDEN).map(([family, pattern]) => {
		const units = kept.filter(unit => unit.names.some(name => pattern.test(name)));
		return [family, {enforced: ENFORCED.includes(family), units: units.length, bytes: units.reduce((n, unit) => n + unit.text.length, 0), names: units.flatMap(unit => unit.names).slice(0, 12)}];
	}));
	return {parts: carried, units: kept.length, of: pool.units.length, bytes: kept.reduce((n, unit) => n + unit.text.length, 0), poolBytes: pool.units.reduce((n, unit) => n + unit.text.length, 0),
		effects: {kept: kept.filter(unit => !unit.names.length).length, of: pool.units.filter(unit => !unit.names.length).length},
		files: Object.fromEntries(Object.entries(files).sort((a, b) => b[1].keptBytes - a[1].keptBytes)), families};
}

export function checkWatercolorManifest(manifest) {
	const problems = Object.entries(manifest.families).filter(([, row]) => row.enforced && row.units).map(([family, row]) => family + ' (' + row.names.join(', ') + ')');
	if (problems.length) throw new Error('The Watercolor page carries editor units: ' + problems.join('; '));
	return manifest;
}
