// SPDX-License-Identifier: AGPL-3.0-only
import {readFile, readdir, stat} from 'node:fs/promises';
import {dirname, join, relative, resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {checkAgentsPage} from './agents-page.mjs';
import {cachedCodeIdentity, cachedStep, keepStep, readGateText, runtimeIdentity, stepKey} from './build-cache.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(HERE, '..');

async function exists(path) {
	try { await stat(path); return true; } catch (_) { return false; }
}

async function walk(directory, skip = () => false) {
	if (!await exists(directory)) return [];
	const out = [];
	for (const entry of await readdir(directory, {withFileTypes: true})) {
		const full = join(directory, entry.name);
		if (skip(full, entry)) continue;
		if (entry.isDirectory()) out.push(...await walk(full, skip));
		else if (entry.isFile()) out.push(full);
	}
	return out.sort();
}

export function stripJsComments(source) {
	let out = '', i = 0;
	const n = source.length, templateBraces = [];
	const readTemplateChunk = () => {
		while (i < n) {
			const c = source[i];
			if (c === '\\' && i + 1 < n) { out += source[i] + source[i + 1]; i += 2; continue; }
			if (c === '`') { out += source[i++]; return; }
			if (c === '$' && source[i + 1] === '{') { out += '${'; i += 2; templateBraces.push(1); return; }
			out += source[i++];
		}
	};
	while (i < n) {
		const c = source[i], next = source[i + 1];
		if (c === '/' && next === '/') {
			while (i < n && source[i] !== '\n') { out += ' '; i++; }
			continue;
		}
		if (c === '/' && next === '*') {
			out += '  '; i += 2;
			while (i < n && !(source[i] === '*' && source[i + 1] === '/')) {
				out += source[i] === '\n' ? '\n' : ' ';
				i++;
			}
			if (i < n) { out += '  '; i += 2; }
			continue;
		}
		if (c === "'" || c === '"') {
			const quote = c; out += source[i++];
			while (i < n && source[i] !== quote) {
				if (source[i] === '\\' && i + 1 < n) { out += source[i] + source[i + 1]; i += 2; continue; }
				out += source[i++];
			}
			if (i < n) out += source[i++];
			continue;
		}
		if (c === '`') {
			out += source[i++];
			readTemplateChunk();
			continue;
		}
		if (templateBraces.length) {
			if (c === '{') { templateBraces[templateBraces.length - 1]++; out += source[i++]; continue; }
			if (c === '}') {
				if (--templateBraces[templateBraces.length - 1] === 0) {
					templateBraces.pop();
					out += source[i++];
					readTemplateChunk();
					continue;
				}
			}
		}
		out += source[i++];
	}
	return out;
}

const lineAt = (text, index) => {
	let line = 1;
	for (let i = 0; i < index; i++) if (text.charCodeAt(i) === 10) line++;
	return line;
};
const cleanSnippet = value => String(value).replace(/\s+/g, ' ').trim().slice(0, 96);

async function loadCanonicalChoices(root) {
	const convertPath = join(root, 'jxl/choices.mjs');
	if (!await exists(convertPath)) throw new Error('jxl/choices.mjs is missing');
	try {
		const mod = await import(pathToFileURL(convertPath).href);
		return {
			modes: Object.keys(mod.QUALITY),
			effort: mod.STILL_EFFORT,
			limits: [...mod.ADVANCED.limits],
			sides: mod.ADVANCED.sides.filter(Boolean),
			liveConvert: mod,
		};
	} catch (error) {
		if (error?.code !== 'ERR_MODULE_NOT_FOUND') throw error;
		const text = stripJsComments(await readFile(convertPath, 'utf8'));
		const qMatch = /export\s+const\s+QUALITY\s*=\s*Object\.freeze\(\{([^}]+)\}\)/.exec(text);
		const eMatch = /export\s+const\s+STILL_EFFORT\s*=\s*Object\.freeze\(\{([^}]+)\}\)/.exec(text);
		if (!qMatch || !eMatch) throw error;
		const modes = [...qMatch[1].matchAll(/([A-Za-z_]\w*)\s*:/g)].map(m => m[1]);
		const num = key => Number(new RegExp('\\b' + key + '\\s*:\\s*(\\d+)').exec(eMatch[1])?.[1]);
		return {modes, effort: {min: num('min'), max: num('max'), start: num('start')}, limits: null, sides: null, liveConvert: null};
	}
}

function declaresCatalogSource(markdown) {
	const lines = markdown.replace(/^\uFEFF/, '').split(/\r?\n/);
	let at = 0;
	if (/^---\s*$/.test(lines[0] || '')) {
		const close = lines.indexOf('---', 1);
		if (close > 0) at = close + 1;
	}
	while (at < lines.length && !lines[at].trim()) at++;
	const window = lines.slice(0, Math.min(lines.length, at + 3)).join('\n');
	return /(?:agent\/catalog\.mjs|jxl\/choices\.mjs)/.test(window);
}

function scanProseChoices(text, {relPath, readInstead, choices, allowCurrentGenerated = false, baseLine = 1}) {
	const failures = [];
	const record = (index, what, raw) => failures.push(
		`${relPath}:${baseLine + lineAt(text, index) - 1}: ${what} written out (${cleanSnippet(raw)}); read ${readInstead} instead.`);
	const modeWords = [...new Set([...choices.modes.map(m => m.toLowerCase()), 'veryhigh', 'very high', 'lossless', 'medium', 'high'])];

	for (const match of text.matchAll(/(?<![.\w])(?:<code>|`|['"])?\bquality\b(?:<\/code>|`|['"])?\s*:\s*([^\n.;]{4,140})/gi)) {
		const clause = match[1].toLowerCase();
		const hits = modeWords.filter(word => new RegExp(`(?<![a-z0-9_])${word.replace(' ', '\\s+')}(?![a-z0-9_])`).test(clause));
		if (hits.length < 2) continue;
		const hasStale = hits.includes('medium') || !choices.modes.every(mode => hits.includes(mode.toLowerCase()));
		if (!allowCurrentGenerated || hasStale) record(match.index, hasStale && allowCurrentGenerated ? 'stale converter quality list' : 'converter quality word list', match[0]);
	}

	const standaloneQualityList = /\b(?:high|very\s*high|lossless|medium)\b(?:\s*\([^)\n]{1,24}\))?(?:\s*(?:,|\/|\bor\b|\band\b)\s*(?:<code>|`|['"])?\b(?:high|very\s*high|lossless|medium)\b(?:<\/code>|`|['"])?(?:\s*\([^)\n]{1,24}\))?){1,4}/gi;
	for (const match of text.matchAll(standaloneQualityList)) {
		const lower = match[0].toLowerCase();
		const hasConverterSpecific = /\bvery\s*high\b/.test(lower)
			|| (/\blossless\b/.test(lower) && /\bhigh\b/.test(lower) && /\b(?:medium|very\s*high)\b/.test(lower));
		if (!hasConverterSpecific) continue;
		const preceding = text.slice(Math.max(0, match.index - 24), match.index);
		if (/\bquality\b(?:<\/code>|`|['"])?\s*:\s*$/i.test(preceding)) continue;
		const hasStale = /\bmedium\b/.test(lower) || !choices.modes.every(mode => new RegExp(`\\b${mode === 'veryhigh' ? 'very\\s*high' : mode}\\b`).test(lower));
		if (!allowCurrentGenerated || hasStale) record(match.index, hasStale && allowCurrentGenerated ? 'stale converter quality list' : 'converter quality word list', match[0]);
	}

	const effortRange = /(?:--)?\befforts?\b(?:<\/code>|`|['"])?[\s:]*(?:<code>|`)?(\d+)\s*(?:[-–—]|to)\s*(\d+)/gi;
	for (const match of text.matchAll(effortRange)) {
		const min = Number(match[1]), max = Number(match[2]);
		const matchesCurrent = min === choices.effort.min && max === choices.effort.max;
		if (!allowCurrentGenerated || !matchesCurrent) {
			record(match.index, !matchesCurrent && allowCurrentGenerated ? 'stale converter effort range' : 'converter effort range', match[0]);
		}
	}
	return failures;
}

function scanJsSource(rawSource, {relPath, readInstead, choices, isCatalog = false, isKernel = false}) {
	const text = stripJsComments(rawSource);
	const failures = [];
	const record = (index, what, raw, target = readInstead) => failures.push(
		`${relPath}:${lineAt(text, index)}: ${what} written out (${cleanSnippet(raw)}); read ${target} instead.`);

	if (isCatalog && !/from\s+['"]\.\.\/jxl\/choices\.mjs['"]/.test(text)) {
		failures.push(`${relPath}:1: converter choices are not imported; read jxl/choices.mjs instead.`);
	}

	for (const match of text.matchAll(/(\[[^[\]]{4,240}\]|\{[^{}]{6,240}\})/g)) {
		const body = match[1];
		const tokens = ['high', 'veryhigh', 'lossless', 'medium'].filter(word =>
			new RegExp(`(?:['"\`]${word}['"\`]|\\b${word}\\s*:)`).test(body));
		if (tokens.length >= 2 && (tokens.includes('veryhigh') || tokens.includes('lossless'))) {
			record(match.index, 'converter quality word list', body);
		}
	}

	for (const match of text.matchAll(/\beffort\s*:\s*(?:integer\(\s*\d+\s*,\s*\d+\s*\)|\{[^{}]{0,120}\bminimum\s*:\s*\d+[^{}]{0,120}\bmaximum\s*:\s*\d+)/g)) {
		record(match.index, 'converter effort range', match[0]);
	}

	if (isCatalog) {
		for (const match of text.matchAll(/\bquality\s*:[^{}\n]{0,120}\binteger\(\s*\d+\s*,\s*\d+\s*\)/g)) {
			record(match.index, 'converter quality number range', match[0]);
		}
		for (const match of text.matchAll(/['"`][^'"`\n]*\bnumber\s+\d+\s*-\s*\d+[^'"`\n]*['"`]/g)) {
			record(match.index, 'converter quality number range', match[0]);
		}
	}
	for (const match of text.matchAll(/\bCONVERT_LIMITS\s*=\s*(?:Object\.freeze\(\s*)?\[[^\]]+\]/g)) {
		record(match.index, 'converter max_bytes list', match[0], 'jxl/choices.mjs (ADVANCED.limits)');
	}
	for (const match of text.matchAll(/\bCONVERT_SIDES\s*=\s*(?:Object\.freeze\(\s*)?\[[^\]]+\]/g)) {
		record(match.index, 'converter longer_side list', match[0], 'jxl/choices.mjs (ADVANCED.sides)');
	}

	if (isKernel) {
		for (const match of text.matchAll(/\binput\.quality\s*(?:\|\||\?\?)\s*['"`][^'"`]+['"`]/g)) {
			record(match.index, 'converter default quality', match[0], 'agent/catalog.mjs (from jxl/choices.mjs)');
		}
		for (const match of text.matchAll(/\binput\.effort\s*(?:\|\||\?\?)\s*\d+\b/g)) {
			record(match.index, 'converter default effort', match[0], 'agent/catalog.mjs (from jxl/choices.mjs)');
		}
	}

	failures.push(...scanProseChoices(text, {relPath, readInstead, choices, allowCurrentGenerated: false}));
	return failures;
}

async function checkCatalogLiveParity(root, choices) {
	if (!choices.liveConvert) return [];
	const catalogPath = join(root, 'agent/catalog.mjs');
	let catalog;
	try { catalog = await import(pathToFileURL(catalogPath).href); }
	catch (error) {
		if (error?.code === 'ERR_MODULE_NOT_FOUND') return [];
		throw error;
	}
	const failures = [];
	const coreConvert = catalog.TOOLS?.find(entry => entry.name === 'convert');
	const mcpConvert = catalog.mcpDescriptors?.({uiResource: catalog.UI_RESOURCE})?.find(entry => entry.name === 'convert');
	for (const [label, entry] of [['TOOLS convert', coreConvert], ['mcpDescriptors convert', mcpConvert]]) {
		if (!entry) { failures.push(`agent/catalog.mjs:1: missing ${label}; read jxl/choices.mjs instead.`); continue; }
		const props = entry.inputSchema?.properties || {};
		const qualityEnum = props.quality?.oneOf?.[0]?.enum;
		if (JSON.stringify(qualityEnum) !== JSON.stringify(choices.modes)) {
			failures.push(`agent/catalog.mjs:1: ${label} quality enum ${JSON.stringify(qualityEnum)} does not match Object.keys(QUALITY) in jxl/choices.mjs.`);
		}
		if (props.effort?.minimum !== choices.effort.min || props.effort?.maximum !== choices.effort.max) {
			failures.push(`agent/catalog.mjs:1: ${label} effort bounds ${props.effort?.minimum}-${props.effort?.maximum} do not match STILL_EFFORT in jxl/choices.mjs.`);
		}
		if (JSON.stringify(props.max_bytes?.enum) !== JSON.stringify(choices.limits)) {
			failures.push(`agent/catalog.mjs:1: ${label} max_bytes enum does not match ADVANCED.limits in jxl/choices.mjs.`);
		}
		if (JSON.stringify(props.longer_side?.enum) !== JSON.stringify(choices.sides)) {
			failures.push(`agent/catalog.mjs:1: ${label} longer_side enum does not match ADVANCED.sides in jxl/choices.mjs.`);
		}
		const expectedRange = `effort ${choices.effort.min}-${choices.effort.max}`;
		const described = [entry.description, props.quality?.description, props.effort?.description].filter(Boolean).join(' ');
		if (!described.includes(expectedRange) || !choices.modes.every(mode => described.includes(mode))) {
			failures.push(`agent/catalog.mjs:1: ${label} description and option descriptions do not reflect QUALITY and STILL_EFFORT from jxl/choices.mjs.`);
		}
	}
	return failures;
}

async function resolveAgentsGuideFile(root) {
	const workerPath = join(root, 'door-worker.js');
	if (await exists(workerPath)) {
		const worker = await readFile(workerPath, 'utf8');
		const match = /['"]\/agents['"]\s*:[\s\S]{0,200}?\bfile\s*:\s*['"]([^'"]+)['"]/.exec(worker);
		if (match) return match[1];
	}
	return 'agents.md';
}

export async function checkConverterChoices({root = REPO_ROOT, checkBuilt = false} = {}) {
	const convertPath = join(root, 'jxl/choices.mjs');
	if (!await exists(convertPath)) throw new Error('jxl/choices.mjs is missing');
	const catalogPath = join(root, 'agent/catalog.mjs');
	if (!await exists(catalogPath)) throw new Error('agent/catalog.mjs is missing');
	const agentFiles = (await walk(join(root, 'agent'), full => relative(root, full).startsWith('agent/vendor'))).filter(f => /\.(?:mjs|js)$/.test(f));
	const guideFile = await resolveAgentsGuideFile(root);
	const agentsDocPath = join(root, '..', 'docs', guideFile);
	const hasAgentsDoc = await exists(agentsDocPath);
	const toolFiles = (await walk(join(root, 'tools'))).filter(file => {
		const relPath = relative(root, file).replace(/\\/g, '/');
		return relPath !== 'tools/check-converter-choices.mjs' && /^tools\/(?:seo-page|.*agents?.*)\.(?:mjs|js)$/i.test(relPath);
	});
	const builtAgents = join(root, 'door-agents.built.html');
	const hasBuiltAgents = (!hasAgentsDoc || checkBuilt) && await exists(builtAgents);
	const skillFiles = (await walk(join(root, 'skills'), full => /(?:^|\/)node_modules(?:\/|$)/.test(full))).filter(f => /\.(?:mjs|js|mts|ts|md)$/i.test(f));
	const readMap = new Map();
	const allReadPaths = [convertPath, ...agentFiles, ...toolFiles, ...skillFiles,
		...(hasAgentsDoc ? [agentsDocPath] : []), ...(hasBuiltAgents ? [builtAgents] : []),
		...(await exists(join(root, 'door-worker.js')) ? [join(root, 'door-worker.js')] : [])];
	await Promise.all([...new Set(allReadPaths)].map(async file => {
		const {text: raw, hash} = await readGateText(file);
		readMap.set(file, {raw, hash});
	}));
	const [tool, runtime] = await Promise.all([
		cachedCodeIdentity([import.meta.url, new URL('../jxl/choices.mjs', import.meta.url), new URL('../agent/catalog.mjs', import.meta.url)]),
		runtimeIdentity(),
	]);
	const wholeKey = stepKey('converter-choices', {
		tool, runtime, checkBuilt, guideFile, hasAgentsDoc, hasBuiltAgents,
		files: [...readMap.entries()].map(([file, row]) => [relative(root, file).replace(/\\/g, '/'), row.hash]).sort(),
	});
	const hit = await cachedStep(wholeKey, Array.isArray);
	if (hit) return hit;

	const failures = [];
	const choices = await loadCanonicalChoices(root);

	for (const file of agentFiles) {
		const relPath = relative(root, file).replace(/\\/g, '/');
		const raw = readMap.get(file).raw;
		failures.push(...scanJsSource(raw, {
			relPath,
			readInstead: 'jxl/choices.mjs',
			choices,
			isCatalog: relPath === 'agent/catalog.mjs',
			isKernel: relPath === 'agent/kernel.mjs',
		}));
	}
	failures.push(...await checkCatalogLiveParity(root, choices));

	if (hasAgentsDoc) {
		try { await checkAgentsPage(); }
		catch (error) { failures.push(String(error.message || error)); }
	}
	for (const file of toolFiles) {
		const relPath = relative(root, file).replace(/\\/g, '/');
		const raw = readMap.get(file).raw;
		failures.push(...scanJsSource(raw, {relPath, readInstead: 'agent/catalog.mjs (from jxl/choices.mjs)', choices}));
	}
	if (hasBuiltAgents) {
		const html = readMap.get(builtAgents).raw;
		const seo = /<section id="rapier-seo">[\s\S]*?<\/section>/.exec(html);
		if (seo) {
			failures.push(...scanProseChoices(seo[0], {
				relPath: 'door-agents.built.html',
				readInstead: 'agent/catalog.mjs (generate docs/' + guideFile + ' from agent/catalog.mjs)',
				choices,
				allowCurrentGenerated: true,
				baseLine: lineAt(html, seo.index),
			}));
		}
	}

	for (const file of skillFiles) {
		const relPath = relative(root, file).replace(/\\/g, '/');
		const raw = readMap.get(file).raw;
		if (/\.(?:mjs|js|mts|ts)$/.test(relPath)) {
			failures.push(...scanJsSource(raw, {relPath, readInstead: 'agent/catalog.mjs (from jxl/choices.mjs)', choices}));
		} else if (/\.md$/i.test(relPath)) {
			failures.push(...scanProseChoices(raw, {
				relPath,
				readInstead: 'agent/catalog.mjs (from jxl/choices.mjs)',
				choices,
				allowCurrentGenerated: declaresCatalogSource(raw),
			}));
		}
	}

	const unique = [...new Set(failures)];
	await keepStep(wholeKey, unique);
	return unique;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const args = process.argv.slice(2);
	const rootAt = args.indexOf('--root');
	const root = rootAt >= 0 && args[rootAt + 1] ? resolve(args[rootAt + 1]) : REPO_ROOT;
	const checkBuilt = args.includes('--built');
	const failures = await checkConverterChoices({root, checkBuilt});
	if (failures.length) {
		console.error(failures.join('\n'));
		process.exit(1);
	}
}
