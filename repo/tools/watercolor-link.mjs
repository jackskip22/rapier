// SPDX-License-Identifier: AGPL-3.0-only
import {readFileSync} from 'node:fs';
import {resolve, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {scriptUnits, link} from './reader-slice.mjs';
import {PARTS} from './parts.mjs';
import {satelliteSlots} from './engine-slots.mjs';
import acorn from '../agent/vendor/acorn.mjs';
import {lexicalBindings} from './engine-census.mjs';
import {rootScripts, FORBIDDEN, ENFORCED, stripNotes} from './watercolor-profile.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = path => readFileSync(resolve(root, path), 'utf8');

function engineText() {
	let text = read('editor/engine.js');
	const modules = new Map();
	for (const [slot, path, selected] of satelliteSlots) {
		if (!modules.has(path)) { const source = read(path); modules.set(path, {source, tree: acorn.parse(source, {ecmaVersion: 'latest', sourceType: 'module'})}); }
		const {source, tree} = modules.get(path);
		const names = node => node.type === 'FunctionDeclaration' ? [node.id.name] : node.type === 'VariableDeclaration' ? node.declarations.map(row => row.id.name) : [];
		const kept = tree.body.filter(node => names(node).length && (!selected || names(node).some(name => selected.includes(name))));
		const marker = '/* RAPIER_' + slot + '_MODULE */';
		if (text.split(marker).length !== 2) throw new Error('editor/engine.js must carry ' + marker + ' once');
		text = text.replace(marker, () => source.slice(kept[0].start, kept.at(-1).end));
	}
	return text;
}

export function measure({strict = false} = {}) {
	const engine = scriptUnits(engineText(), {iife: true, file: 'editor/engine.js'});
	const all = JSON.parse(read('editor/scripts.json')), partScripts = new Set(PARTS.flatMap(part => part.scripts));
	const pools = [engine, ...all.filter(path => !partScripts.has(path)).map(path => scriptUnits(read(path), {iife: false, file: path}))];
	const {parts, scripts} = rootScripts({strict, app: !strict});
	const own = scripts.map(path => '/* ' + path + ' */\n' + stripNotes(read(path))).join('\n');
	const {kept, unresolved} = link({own, pools});
	const keptSet = new Set(kept);
	const poolBytes = pools.reduce((sum, pool) => sum + pool.units.reduce((n, unit) => n + unit.text.length, 0), 0);
	const byPool = {};
	for (const unit of kept) byPool[unit.pool.file] = (byPool[unit.pool.file] || 0) + unit.text.length;
	const families = {};
	for (const [name, pattern] of Object.entries(FORBIDDEN)) {
		const total = pools.flatMap(pool => pool.units).filter(unit => unit.names.some(n => pattern.test(n)));
		const reached = total.filter(unit => keptSet.has(unit));
		families[name] = {enforced: ENFORCED.includes(name), units: total.length, reached: reached.length, reachedBytes: reached.reduce((n, unit) => n + unit.text.length, 0),
			through: [...new Set(kept.filter(unit => !reached.includes(unit) && [...unit.edges].some(next => reached.includes(next))).map(unit => unit.names[0] || '(statement)'))].slice(0, 5),
			examples: reached.slice(0, 4).map(unit => unit.names[0])};
	}
	const readBy = new Map(kept.map(unit => [unit, []]));
	for (const unit of kept) for (const next of unit.edges) if (readBy.has(next) && next !== unit) readBy.get(next).push(unit);
	const entries = kept.filter(unit => !readBy.get(unit).length);
	const why = name => {
		const target = kept.find(unit => unit.names.includes(name));
		if (!target) return null;
		const seen = new Map(entries.map(unit => [unit, null])), queue = [...entries];
		for (let at = 0; at < queue.length; at++) for (const next of queue[at].edges) if (readBy.has(next) && !seen.has(next)) { seen.set(next, queue[at]); queue.push(next); }
		const chain = [];
		for (let unit = target; unit; unit = seen.get(unit)) chain.unshift(unit.names[0] || '(statement)');
		return chain;
	};
	const index = new Map();
	for (const pool of pools) for (const unit of pool.units) for (const name of unit.names) if (!index.has(name)) index.set(name, unit);
	const ownAst = acorn.parse(own, {ecmaVersion: 'latest', sourceType: 'script', locations: true}), ownLexical = lexicalBindings(ownAst);
	const named = new Map();
	for (const node of ownLexical.nodes) if (ownLexical.isReference(node) && !ownLexical.bindingAt(node.name, node) && index.has(node.name)) named.set(node.name, index.get(node.name));
	const closureBytes = unit => { const seen = new Set(), go = x => { if (seen.has(x) || !keptSet.has(x)) return; seen.add(x); x.edges.forEach(go); }; go(unit); return [...seen].reduce((n, x) => n + x.text.length, 0); };
	const hubs = [...named].map(([name, unit]) => [name, closureBytes(unit)]).filter(([, bytes]) => bytes >= 100000).sort((a, b) => b[1] - a[1]);
	const report = {hubs, rootParts: parts, rootScripts: scripts.length, rootBytes: own.length, poolUnits: pools.reduce((n, pool) => n + pool.units.length, 0), poolBytes,
		keptUnits: kept.length, keptBytes: kept.reduce((n, unit) => n + unit.text.length, 0), engineBytes: byPool['editor/engine.js'] || 0, unresolvedGlobals: unresolved.length, unresolvedNames: [...unresolved].map(x => typeof x === 'string' ? x : x.name || String(x)).sort(),
		byPool: Object.fromEntries(Object.entries(byPool).sort((a, b) => b[1] - a[1]).slice(0, 8)), families};
	const dominated = (limit = 25) => {
		const reach = skip => { const seen = new Set(), go = x => { if (seen.has(x) || x === skip || !keptSet.has(x)) return; seen.add(x); x.edges.forEach(go); }; entries.forEach(go); return seen; };
		const size = set => [...set].reduce((n, x) => n + x.text.length, 0), base = reach(null), baseBytes = size(base);
		return kept.filter(unit => !entries.includes(unit)).map(unit => [unit.names[0] || '(statement)', baseBytes - size(reach(unit))])
			.filter(([, bytes]) => bytes > 20000).sort((a, b) => b[1] - a[1]).slice(0, limit);
	};
	const reads = name => { const unit = index.get(name); return unit ? [...unit.edges].filter(x => keptSet.has(x) && x !== unit).map(x => [x.names[0] || '(statement)', closureBytes(x)]).sort((a, b) => b[1] - a[1]).slice(0, 8) : []; };
	Object.defineProperty(report, 'reads', {value: reads, enumerable: false});
	Object.defineProperty(report, 'keptRows', {value: kept.map(unit => [unit.pool.file, unit.names[0] || '(statement)', unit.text.length]).sort((a, b) => b[2] - a[2]), enumerable: false});
	Object.defineProperty(report, 'dominated', {value: dominated, enumerable: false});
	Object.defineProperty(report, 'why', {value: why, enumerable: false});
	return report;
}

if (import.meta.url === 'file://' + process.argv[1]) {
	const args = new Set(process.argv.slice(2)), report = measure({strict: args.has('--strict')});
	const asked = process.argv.indexOf('--why');
	if (args.has('--kept')) { for (const row of report.keptRows) console.log(String(row[2]).padStart(7), row[0].padEnd(22), row[1]); process.exit(0); }
	const readsAsked = process.argv.indexOf('--reads');
	if (readsAsked > 0) { for (const [name, bytes] of report.reads(process.argv[readsAsked + 1])) console.log(String(bytes).padStart(8), name); process.exit(0); }
	if (args.has('--dominated')) { for (const [name, bytes] of report.dominated(40)) console.log(String(bytes).padStart(8), name); process.exit(0); }
	if (asked > 0) { console.log((report.why(process.argv[asked + 1]) || ['(not kept)']).join(' reads ')); process.exit(0); }
	if (args.has('--json')) console.log(JSON.stringify(report, null, 1));
	else {
		console.log(`Watercolor link (source bytes before minify): drawing parts ${report.rootParts.join(', ')}; kept ${report.keptUnits} units, ${report.keptBytes} B of ${report.poolBytes} B pool source; engine.js ${report.engineBytes} B kept.`);
		console.log(`  hubs (${report.hubs.length}): ` + report.hubs.map(([name, bytes]) => name + ' ' + Math.round(bytes / 1000) + ' KB').join(', '));
		for (const [name, row] of Object.entries(report.families))
			console.log(`  ${row.enforced ? 'ENFORCED' : 'report  '} ${name.padEnd(16)} ${String(row.reached).padStart(3)} of ${String(row.units).padStart(3)} units reached, ${String(row.reachedBytes).padStart(6)} B` + (row.reached ? `  e.g. ${row.examples.join(', ')}; read by ${row.through.join(', ')}` : ''));
	}
	const failing = Object.entries(report.families).filter(([, row]) => row.enforced && row.reached);
	if (args.has('--fail') && failing.length) { console.error('Watercolor reaches enforced editor units: ' + failing.map(([name]) => name).join(', ')); process.exit(1); }
}
