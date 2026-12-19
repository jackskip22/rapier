// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, readdirSync, readFileSync} from 'node:fs';
import {basename, dirname, extname, join, relative, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import acorn from '../agent/vendor/acorn.mjs';
import {PUBLIC_DOC_FILES} from './public-documents.mjs';
import {publicationFiles} from './publication-files.mjs';
import {THIRD_PARTY} from './own-comments.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const defaultWorkspace = resolve(here, '../..');

export const BRITISH_WORDS = Object.freeze([
	'ageing', 'aluminium', 'amidst', 'amongst',
	'analogue', 'analogues',
	'analyse', 'analysed', 'analyser', 'analysers', 'analysing',
	'artefact', 'artefacts',
	'authorisation', 'authorisations', 'authorise', 'authorised', 'authorises', 'authorising',
	'behaviour', 'behavioural', 'behaviours', 'misbehaviour',
	'calibre', 'cancelled', 'cancelling',
	'catalogue', 'catalogued', 'catalogues', 'cataloguing',
	'categorisation', 'categorise', 'categorised', 'categorises', 'categorising',
	'centre', 'centred', 'centres', 'centring',
	'characterisation', 'characterise', 'characterised', 'characterises', 'characterising',
	'cheque', 'cheques',
	'colour', 'coloured', 'colourful', 'colouring', 'colourless', 'colours',
	'multicolour', 'multicoloured', 'recolour', 'recoloured', 'recolouring', 'recolours',
	'uncoloured', 'watercolour', 'watercolours',
	'counsellor', 'counsellors',
	'criticise', 'criticised', 'criticises', 'criticising',
	'customisable', 'customisation', 'customisations', 'customise', 'customised', 'customises', 'customising',
	'defence', 'defences',
	'digitisation', 'digitise', 'digitised', 'digitises', 'digitising',
	'draught', 'draughts',
	'emphasise', 'emphasised', 'emphasises', 'emphasising',
	'endeavour', 'endeavoured', 'endeavouring', 'endeavours',
	'enrol', 'enrolment', 'enrolments', 'enrols',
	'equalise', 'equalised', 'equaliser', 'equalising',
	'favour', 'favourable', 'favourably', 'favoured', 'favouring', 'favourite', 'favourited', 'favourites', 'favours', 'unfavourable',
	'fibre', 'fibres',
	'finalisation', 'finalise', 'finalised', 'finalises', 'finalising',
	'flavour', 'flavoured', 'flavouring', 'flavourless', 'flavours',
	'fulfil', 'fulfilment', 'fulfils',
	'generalisation', 'generalise', 'generalised', 'generalises', 'generalising',
	'grey', 'greyed', 'greying', 'greyish', 'greys', 'greyscale',
	'harbour', 'harboured', 'harbouring', 'harbours',
	'honour', 'honourable', 'honoured', 'honouring', 'honours', 'dishonour', 'dishonoured',
	'humour', 'humoured', 'humourless',
	'initialisation', 'initialise', 'initialised', 'initialises', 'initialising', 'uninitialised',
	'instalment', 'instalments',
	'italicise', 'italicised', 'italicises', 'italicising',
	'itemise', 'itemised', 'itemises', 'itemising',
	'jeweller', 'jewellers', 'jewellery',
	'labelled', 'labelling', 'mislabelled', 'unlabelled',
	'labour', 'laboured', 'labourer', 'labourers', 'labouring', 'labours',
	'levelled', 'levelling',
	'licence', 'licenced', 'licences', 'sublicence', 'sublicences', 'unlicenced',
	'litre', 'litres', 'millilitre', 'millilitres',
	'localisation', 'localise', 'localised', 'localises', 'localising',
	'lustre',
	'manoeuvre', 'manoeuvred', 'manoeuvres', 'manoeuvring',
	'marvellous', 'maths',
	'maximisation', 'maximise', 'maximised', 'maximises', 'maximising',
	'meagre',
	'memorise', 'memorised', 'memorises', 'memorising',
	'metre', 'metres', 'centimetre', 'centimetres', 'kilometre', 'kilometres', 'micrometre', 'micrometres', 'millimetre', 'millimetres', 'nanometre', 'nanometres',
	'minimisation', 'minimise', 'minimised', 'minimises', 'minimising',
	'modelled', 'modelling', 'remodelled',
	'modernise', 'modernised', 'modernises', 'modernising',
	'mould', 'moulded', 'moulding', 'moulds', 'mouldy',
	'neighbour', 'neighbourhood', 'neighbourhoods', 'neighbouring', 'neighbourly', 'neighbours',
	'normalisation', 'normalise', 'normalised', 'normalises', 'normalising', 'denormalise', 'denormalised', 'renormalise', 'renormalising',
	'odour', 'odourless', 'odours',
	'offence', 'offences',
	'optimisation', 'optimisations', 'optimise', 'optimised', 'optimiser', 'optimisers', 'optimises', 'optimising', 'unoptimised',
	'organisation', 'organisational', 'organisations', 'organise', 'organised', 'organiser', 'organisers', 'organises', 'organising', 'disorganised', 'reorganise', 'reorganised',
	'paralyse', 'paralysed', 'paralysing',
	'parlour', 'parlours',
	'personalisation', 'personalise', 'personalised', 'personalises', 'personalising',
	'plough', 'ploughed', 'ploughing', 'ploughs',
	'polarisation', 'polarise', 'polarised', 'polarising',
	'practise', 'practised', 'practises', 'practising',
	'pretence', 'pretences',
	'prioritisation', 'prioritise', 'prioritised', 'prioritises', 'prioritising',
	'programme', 'programmes',
	'quantisation', 'quantise', 'quantised', 'quantiser', 'quantisers', 'quantising', 'dequantisation', 'dequantise', 'dequantised',
	'randomisation', 'randomise', 'randomised', 'randomising',
	'rasterisation', 'rasterise', 'rasterised', 'rasteriser', 'rasterisers', 'rasterising',
	'realisation', 'realise', 'realised', 'realises', 'realising',
	'recognisable', 'recognise', 'recognised', 'recognises', 'recognising', 'unrecognised',
	'regularisation', 'regularise', 'regularised',
	'rigour', 'rigours',
	'rumour', 'rumoured', 'rumours',
	'sanitisation', 'sanitise', 'sanitised', 'sanitises', 'sanitising',
	'savour', 'savoured', 'savouring', 'savoury',
	'sceptic', 'sceptical', 'scepticism', 'sceptics',
	'serialisation', 'serialise', 'serialised', 'serialiser', 'serialises', 'serialising', 'deserialisation', 'deserialise', 'deserialised',
	'signalled', 'signalling',
	'skilful', 'skilfully',
	'smoulder', 'smouldered', 'smouldering',
	'sombre',
	'specialisation', 'specialise', 'specialised', 'specialises', 'specialising', 'specialities', 'speciality',
	'spectre',
	'splendour',
	'stabilisation', 'stabilise', 'stabilised', 'stabiliser', 'stabilising',
	'standardisation', 'standardise', 'standardised', 'standardises', 'standardising',
	'storey', 'storeys',
	'stylise', 'stylised',
	'summarise', 'summarised', 'summarises', 'summarising',
	'sulphate', 'sulphates', 'sulphur',
	'symbolise', 'symbolised', 'symbolises', 'symbolising',
	'synchronisation', 'synchronise', 'synchronised', 'synchronises', 'synchronising', 'desynchronise', 'desynchronised', 'unsynchronised',
	'synthesise', 'synthesised', 'synthesiser', 'synthesising',
	'theatre', 'theatres',
	'tokenisation', 'tokenise', 'tokenised', 'tokeniser', 'tokenisers', 'tokenising',
	'totalled', 'totalling',
	'travelled', 'traveller', 'travellers', 'travelling',
	'tumour', 'tumours',
	'tunnelled', 'tunnelling',
	'tyre', 'tyres',
	'unauthorised',
	'utilisation', 'utilise', 'utilised', 'utilises', 'utilising',
	'valour', 'vapour', 'vapours', 'vaporise', 'vaporised',
	'vectorisation', 'vectorise', 'vectorised', 'vectorising',
	'vigour',
	'visualisation', 'visualisations', 'visualise', 'visualised', 'visualises', 'visualising',
	'whilst', 'wilful', 'wilfully', 'woollen',
]);

const BRITISH_SET = new Set(BRITISH_WORDS);
const WORD_TOKEN = /[A-Za-z]+/g;
const IDENT_ADJACENT = /[0-9_$-]/;

function findBritishWords(str) {
	const out = [];
	WORD_TOKEN.lastIndex = 0;
	let m;
	while ((m = WORD_TOKEN.exec(str)) !== null) {
		const word = m[0];
		if (!BRITISH_SET.has(word.toLowerCase())) continue;
		const before = m.index > 0 ? str[m.index - 1] : '';
		const after = m.index + word.length < str.length ? str[m.index + word.length] : '';
		if ((before && IDENT_ADJACENT.test(before)) || (after && IDENT_ADJACENT.test(after))) continue;
		out.push(word);
	}
	return out;
}

const hasBritishCandidate = str => findBritishWords(str).length > 0;

export const ALLOWLIST = Object.freeze([
	{
		file: 'repo/agent/kernel.mjs',
		pattern: /\bPass allowed Note fields: pinned, colour, section, tags, archived or trashed\./,
		reason: '`colour` is the literal wire field identifier in the Note `edit` tool input schema.',
	},
	{
		file: 'repo/draw/agent-paint.mjs',
		pattern: /\b(?:Each stroke is an object with brush, colour,|Set colour to a 6-digit hex color)/,
		reason: '`colour` names the literal JSON property key on a stroke object (`{brush, colour, size, points}`).',
	},
	{
		file: 'repo/images/jxl/v7/examples/astro/service-workers.mjs',
		pattern: /\bcentre centre\b/,
		reason: 'Sharp/Astro image-crop position API token accepted alongside `"center center"`.',
	},
	{
		file: 'repo/images/jxl/v7/examples/emdash/middleware.mjs',
		pattern: /\bcentre centre\b/,
		reason: 'EmDash/Sharp image-crop position API token accepted alongside `"center center"`.',
	},
	{
		file: 'repo/images/jxl/photos/CREDITS.md',
		pattern: /\bOpen Government Licence v3\.0\b|\bkuopio-music-centre-/,
		reason: 'Official UK third-party license title ("Open Government Licence v3.0") and source image filename.',
	},
	{
		file: 'repo/images/jxl/photos/manifest.json',
		pattern: /\bOpen Government Licence v3\.0\b|\bopen-government-licence\b|\bkuopio-music-centre-/,
		reason: 'Quoted third-party UK Crown copyright attribution, official license URL, and source image filename.',
	},
	{
		file: 'repo/kit/conformance/',
		pattern: /\b(?:centre|centred|neighbour)\b/,
		reason: 'Recorded Pretext/Geist glyph-width and line-box conformance test vectors (`09`..`12`) paired with `.expected.json` and `render-corpus.json`.',
	},
	{
		file: 'repo/layout/occlusion.mjs',
		pattern: /\b(?:only a storey declares its support|missing bar\/storey support|cyclic storeys)\b/,
		reason: '`storey` is the internal layout schema role identifier (`entry.role === "storey"`) in `bottom-surfaces.json`.',
	},
	{
		file: 'repo/tools/check-bottom-surfaces.mjs',
		pattern: /missing\/cyclic storey support/,
		reason: '`storey` is the internal layout schema role identifier (`entry.role === "storey"`) in `bottom-surfaces.json`.',
	},
	{
		file: 'repo/math/parser.js',
		pattern: /\bmetre=m\b|\blitre=L\b/,
		reason: 'LaTeX `siunitx` unit macro identifier table (`\\metre`, `\\litre`) alongside `\\meter` and `\\liter`.',
	},
	{
		file: 'repo/shell/native-ops.mjs',
		pattern: /\bcancelled: true\b|\bmay include cancelled\b/,
		reason: '`cancelled` names the native host IPC response boolean property (`{closeToken, cancelled: true}`).',
	},
	{
		file: 'repo/spec/will/vectors.json',
		pattern: /\btravelled here by paste\b/,
		reason: 'Normative `MD16-paste-governs` test vector whose exact UTF-8 `byteSpan` offsets `[19, 65]` and `[86, 101]` are asserted across JS, Python, and Go hosts.',
	},
]);

const BINARY = /\.(?:png|jpe?g|gif|webp|heic|heif|avif|ico|jxl|rgba|wasm|woff2?|ttf|otf|pfb|zip|gz|br|pdf|exe|p12|bin|onnx|tflite|bcmap|jar|mp4|webm|icc|myb|asset|tar|xz|7z|dll|so|dylib|a|o|obj|cur|bmp|tiff?|wav|mp3|ogg|opus|flac|m4a|aac|sqlite3?|db|exr|hdr|jxr|epub|docx|textpack|jex|3gp)$/i;
const SKIP_ARTIFACTS = /^(?:repo\/rapier(?:-reader|-bench)?\.html|repo\/embed\.html|repo\/tools\/engine-ownership\.json|repo\/dist\/|repo\/images\/vendor\/rapier-jxl\/|repo\/shell\/vendor\/(?:rapier-math-|font-subset\/rapier-font-subset)|repo\/images\/jxl\/(?:.*-bytes|visual-lexer-seed.*)\.mjs$|apps\/opus-converter\/Opus\.html|apps\/video-shrinker\/shrinker\.html|apps\/video-shrinker\/build\/generated\/|apps\/video-shrinker\/site\/assets\/converter\.[0-9a-f]+\.html)/;
const STANDARD_THIRD_PARTY_LICENSE = /(?:^|\/)(?:LICENSE|COPYING|THIRD_PARTY_NOTICES|THIRD-PARTY-NOTICES\.txt|FONT-LICENSE\.txt|OFL\.txt|MPL-2\.0\.txt|GPL-3\.0\.txt|LGPL-3\.0\.txt)$/;
const CODE_EXTS = new Set(['.js', '.mjs', '.cjs', '.ts', '.mts', '.cts', '.tsx', '.jsx', '.swift', '.kt', '.kts', '.java', '.c', '.cc', '.cpp', '.h', '.hpp', '.rs', '.py', '.go', '.php']);

function walkFiles(dir, prefix = '') {
	if (!existsSync(dir)) return [];
	const out = [];
	for (const entry of readdirSync(dir, {withFileTypes: true})) {
		if (entry.name === '.git' || entry.name === 'node_modules') continue;
		const rel = prefix ? prefix + '/' + entry.name : entry.name;
		if (entry.isDirectory()) out.push(...walkFiles(join(dir, entry.name), rel));
		else if (entry.isFile()) out.push(rel);
	}
	return out;
}

function isExcludedPath(rel) {
	if (BINARY.test(rel) || SKIP_ARTIFACTS.test(rel)) return true;
	if (/(?:^|\/)(?:package-lock\.json|Cargo\.lock|CHANGELOG\.md)$/.test(rel)) return true;
	if (/\.test\.[mc]?[jt]sx?$/.test(rel) || /Test\.(?:kt|java|swift)$/.test(rel) || /-tests\.h$/.test(rel)) return true;
	if (/^repo\/math\/(?:semantic|typeset|package|adoption)-verify\.mjs$/.test(rel)) return true;
	if (/\/(?:test|tests|__tests__|androidTest|testRapier|WatercolorTests|WatercolorUITests|JPEGXLTests|OpusConverterTests|standin|witnesses|probes|paint-reference|corpus|jxl-laws|vectors|sync-vectors|purity-vectors|fixtures)\//.test('/' + rel)) return true;
	const repoRel = rel.startsWith('repo/') ? rel.slice(5) : rel;
	if (THIRD_PARTY.test(repoRel) || THIRD_PARTY.test(rel)) return true;
	if (STANDARD_THIRD_PARTY_LICENSE.test(rel)) return true;
	if (/\.(?:css|wat|wgsl)$/i.test(rel)) return true;
	return false;
}

export async function collectPublicFiles(workspaceRoot = defaultWorkspace) {
	const repoRoot = join(workspaceRoot, 'repo');
	const selected = new Map();
	const addFile = rel => {
		const norm = rel.replaceAll('\\', '/');
		if (!isExcludedPath(norm) && existsSync(join(workspaceRoot, norm))) selected.set(norm, {kind: 'file'});
	};

	for (const target of ['public', 'plugins', 'jxl', 'will']) {
		for (const row of await publicationFiles(target, repoRoot, {artifacts: false})) {
			if (row.path === 'publication-template.txt' && row.content !== undefined) {
				const srcRel = relative(workspaceRoot, row.source).replaceAll('\\', '/');
				selected.set(srcRel + '#template', {kind: 'template', sourceRel: srcRel, content: String(row.content)});
				continue;
			}
			if (row.source && existsSync(row.source)) {
				const rel = relative(workspaceRoot, row.source).replaceAll('\\', '/');
				if (!rel.startsWith('..')) addFile(rel);
			}
		}
	}

	for (const doc of PUBLIC_DOC_FILES) addFile('docs/' + doc);

	const trees = [
		'apps',
		'repo/editor', 'repo/shell', 'repo/reader', 'repo/draw', 'repo/notes',
		'repo/signature', 'repo/interchange', 'repo/layout', 'repo/security', 'repo/bench',
		'repo/agent', 'repo/mcp', 'repo/server', 'repo/workspace', 'repo/linux',
		'repo/kit', 'repo/math', 'repo/packages', 'repo/spec', 'repo/skills',
		'repo/jxl', 'repo/jxl-figma', 'repo/jxl-obsidian', 'repo/jxl-vscode', 'repo/vscode',
		'repo/images/jxl/v7', 'repo/images/jxl/photos',
		'repo/windows', 'repo/android', 'repo/android-sync',
		'repo/ios', 'repo/ios-jpegxl', 'repo/ios-opus', 'repo/ios-rapier',
		'repo/.claude-plugin', 'repo/.github',
	];
	for (const tree of trees) {
		for (const rel of walkFiles(join(workspaceRoot, tree), tree)) {
			if (rel.startsWith('repo/windows/open-build/')) continue;
			addFile(rel);
		}
	}
	for (const top of [
		'repo/README.md', 'repo/README.reader-plugins.md', 'repo/CLA.md', 'repo/LICENSING.md',
		'repo/CONTRIBUTING.md', 'repo/CONTRIBUTORS.md', 'repo/SECURITY.md', 'repo/AGENTS.md',
		'repo/AGENT-TOOLS.json', 'repo/llms.txt', 'repo/manifest.json', 'repo/licensing.html',
		'repo/plain-storage.html', 'repo/sync-return.html', 'repo/feedback.html', 'repo/drive-picker.html',
		'repo/tools/openai-listing-words.json', 'repo/tools/vendor/jxl-oxide/WHY-THIS-IS-HERE.md',
		'repo/agent/vendor/markdown-readable/SOURCES.json',
	]) addFile(top);

	return [...selected.entries()].sort((a, b) => a[0].localeCompare(b[0]));
}

function lineAt(text, offset) {
	let line = 1;
	for (let i = 0; i < offset && i < text.length; i++) if (text[i] === '\n') line++;
	return line;
}

function isAllowed(rel, lineText) {
	return ALLOWLIST.some(entry =>
		(rel === entry.file || (entry.file.endsWith('/') && rel.startsWith(entry.file))) &&
		entry.pattern.test(lineText)
	);
}

function stripUrlsAndPaths(line) {
	return line
		.replace(/https?:\/\/[^\s)>'"`]+/g, m => ' '.repeat(m.length))
		.replace(/\]\([^)\n]+\)/g, m => ' '.repeat(m.length));
}

function findMatchesInLine(rel, lineNum, rawLine, cleanLine, hits) {
	for (const word of findBritishWords(cleanLine)) {
		if (isAllowed(rel, rawLine)) continue;
		hits.push({file: rel, line: lineNum, word, text: rawLine.trim().slice(0, 180)});
	}
}

function scanMarkdown(rel, text, hits) {
	const withoutComments = text.replace(/<!--[\s\S]*?-->/g, m => m.replace(/[^\n]/g, ' '));
	let inFence = false, fenceChar = '', fenceLen = 0;
	withoutComments.split('\n').forEach((rawLine, idx) => {
		if (!inFence) {
			const open = /^\s*(`{3,}|~{3,})/.exec(rawLine);
			if (open) { inFence = true; fenceChar = open[1][0]; fenceLen = open[1].length; return; }
			if (!hasBritishCandidate(rawLine)) return;
			const clean = stripUrlsAndPaths(rawLine.replace(/`+[^`]*`+/g, m => ' '.repeat(m.length)));
			findMatchesInLine(rel, idx + 1, rawLine, clean, hits);
			return;
		}
		const trimmed = rawLine.trim();
		if (trimmed.length >= fenceLen && [...trimmed].every(ch => ch === fenceChar)) inFence = false;
	});
}

function scanDeclarationComments(rel, text, hits) {
	for (const m of text.matchAll(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g)) {
		if (!hasBritishCandidate(m[0])) continue;
		const startLine = lineAt(text, m.index);
		m[0].split('\n').forEach((rawLine, idx) => {
			if (!hasBritishCandidate(rawLine)) return;
			const clean = stripUrlsAndPaths(rawLine.replace(/`+[^`]*`+/g, s => ' '.repeat(s.length)));
			findMatchesInLine(rel, startLine + idx, rawLine, clean, hits);
		});
	}
}

function looksLikeProseString(val) {
	if (!val || val.length > 20000 || !/\s/.test(val)) return false;
	const trimmed = val.trim();
	if (/^<[a-zA-Z!/]/.test(trimmed) || /<\/[a-zA-Z][^>]*>/.test(trimmed) || /\/>$/.test(trimmed) || /\bdata-[a-z-]+=/i.test(trimmed)) return false;
	if (/(?:\bvec[234][fiu]?\b|\batomic<\w+>|\batomicStore\b|\batomicLoad\b|\bstruct\s+\w+\s*\{|\bturbulence\(|\@compute\b|\@group\b|\bvar\(--|\bfont-family:)/.test(trimmed)) return false;
	if (/(?:\bexport\s+const\b|\bconst\s+\w+\s*=|\blet\s+\w+\s*=|\bif\s*\(|\bObject\.freeze\()/.test(trimmed)) return false;
	if (/^\[rapier(?:-embed)?\]/.test(trimmed) || /^usage:\s/i.test(trimmed)) return false;
	if (/^(?:again-)?cancelled\s*$/.test(trimmed)) return false;
	return true;
}

function extractJsLiterals(text) {
	const opts = {
		ecmaVersion: 'latest', allowHashBang: true, allowReturnOutsideFunction: true,
		allowAwaitOutsideFunction: true, allowImportExportEverywhere: true, allowSuperOutsideMethod: true,
	};
	let ast = null;
	for (const sourceType of ['module', 'script']) {
		try { ast = acorn.parse(text, {...opts, sourceType}); break; } catch {}
	}
	if (!ast) return extractGenericLiterals(text, '.js');
	const out = [];
	const visit = (node, parent = null) => {
		if (!node || typeof node !== 'object') return;
		if (node.type === 'Literal' && typeof node.value === 'string') {
			const isKey = parent?.type === 'Property' && parent.key === node && !parent.computed;
			const isImport = parent?.type === 'ImportDeclaration' || parent?.type === 'ExportNamedDeclaration' || parent?.type === 'ExportAllDeclaration';
			if (!isKey && !isImport) out.push({offset: node.start + 1, value: node.value});
		} else if (node.type === 'TemplateElement') {
			out.push({offset: node.start, value: node.value.raw});
		}
		for (const v of Object.values(node)) {
			if (Array.isArray(v)) v.forEach(ch => visit(ch, node));
			else if (v && typeof v === 'object' && v.type) visit(v, node);
		}
	};
	visit(ast);
	return out;
}

function extractGenericLiterals(text, ext) {
	const out = [], n = text.length;
	for (let i = 0; i < n; i++) {
		const c = text[i], d = text[i + 1];
		if (ext === '.py') {
			if (c === '#') { while (i < n && text[i] !== '\n') i++; continue; }
		} else {
			if (c === '/' && d === '/') { while (i < n && text[i] !== '\n') i++; continue; }
			if (c === '/' && d === '*') { i += 2; while (i < n && !(text[i] === '*' && text[i + 1] === '/')) i++; i++; continue; }
		}
		if (ext === '.rs' && c === 'r' && (d === '#' || d === '"') && (i === 0 || !/\w/.test(text[i - 1]))) {
			let k = i + 1, h = 0;
			while (text[k] === '#') { h++; k++; }
			if (text[k] === '"') {
				const end = text.indexOf('"' + '#'.repeat(h), k + 1);
				if (end >= 0) { out.push({offset: k + 1, value: text.slice(k + 1, end)}); i = end + h; continue; }
			}
		}
		if ((c === '"' || (ext === '.py' && c === "'")) && text.startsWith(c + c + c, i)) {
			const q3 = c + c + c;
			let j = i + 3;
			while (j < n && !text.startsWith(q3, j)) j += text[j] === '\\' ? 2 : 1;
			out.push({offset: i + 3, value: text.slice(i + 3, j)});
			i = j + 2; continue;
		}
		if (c === '"' || (c === "'" && !['.rs', '.swift', '.kt', '.kts', '.java'].includes(ext)) || (c === '`' && ['.js', '.mjs', '.cjs', '.ts', '.mts', '.tsx', '.jsx', '.go'].includes(ext))) {
			let j = i + 1;
			while (j < n) {
				if (text[j] === '\\' && !(c === '`' && ext === '.go')) { j += 2; continue; }
				if (text[j] === c || (c !== '`' && text[j] === '\n')) break;
				j++;
			}
			out.push({offset: i + 1, value: text.slice(i + 1, j)});
			i = j;
		}
	}
	return out;
}

function scanCodeStrings(rel, text, ext, hits) {
	const literals = ['.js', '.mjs', '.cjs'].includes(ext) ? extractJsLiterals(text) : extractGenericLiterals(text, ext);
	for (const lit of literals) {
		if (!looksLikeProseString(lit.value) || !hasBritishCandidate(lit.value)) continue;
		const baseLine = lineAt(text, lit.offset);
		lit.value.split('\n').forEach((rawLine, idx) => {
			if (!hasBritishCandidate(rawLine)) return;
			const clean = stripUrlsAndPaths(rawLine.replace(/`+[^`]*`+/g, s => ' '.repeat(s.length)).replace(/\{"[^"\n]+":[^}\n]+\}/g, s => ' '.repeat(s.length)));
			findMatchesInLine(rel, baseLine + idx, rawLine, clean, hits);
		});
	}
}

function scanHtmlOrXml(rel, text, hits) {
	const noComments = text.replace(/<!--[\s\S]*?-->/g, m => m.replace(/[^\n]/g, ' '));
	if (!hasBritishCandidate(noComments)) return;
	for (const sm of noComments.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
		const attrs = sm[1], body = sm[2];
		if (!hasBritishCandidate(body)) continue;
		const startOffset = sm.index + sm[0].indexOf('>') + 1;
		const baseLine = lineAt(noComments, startOffset) - 1;
		if (/application\/ld\+json/i.test(attrs)) {
			const subHits = [];
			scanJson(rel, body, subHits);
			for (const h of subHits) hits.push({...h, line: baseLine + h.line});
		} else {
			const subHits = [];
			scanCodeStrings(rel, body, '.js', subHits);
			for (const h of subHits) hits.push({...h, line: baseLine + h.line});
		}
	}
	const markup = noComments
		.replace(/<script\b[\s\S]*?<\/script\s*>/gi, m => m.replace(/[^\n]/g, ' '))
		.replace(/<style\b[\s\S]*?<\/style\s*>/gi, m => m.replace(/[^\n]/g, ' '))
		.replace(/<(?:name|id|enumValues)\b[^>]*>[^<]*<\/(?:name|id|enumValues)>/gi, m => m.replace(/[^\n]/g, ' '));
	if (!hasBritishCandidate(markup)) return;
	for (const tm of markup.matchAll(/<[a-zA-Z][^>]*>/g)) {
		if (!hasBritishCandidate(tm[0])) continue;
		for (const am of tm[0].matchAll(/\b(title|alt|aria-label|aria-description|aria-placeholder|placeholder|label|content|data-tip)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) {
			const val = am[2] ?? am[3] ?? '';
			const ln = lineAt(markup, tm.index + am.index);
			findMatchesInLine(rel, ln, am[0], stripUrlsAndPaths(val), hits);
		}
	}
	const visible = markup.replace(/<[^>]+>/g, m => m.replace(/[^\n]/g, ' '));
	visible.split('\n').forEach((rawLine, idx) => {
		if (!rawLine.trim() || !hasBritishCandidate(rawLine)) return;
		findMatchesInLine(rel, idx + 1, rawLine, stripUrlsAndPaths(rawLine), hits);
	});
}

function scanJson(rel, text, hits) {
	text.split('\n').forEach((rawLine, idx) => {
		if (rawLine.length > 10000 || !hasBritishCandidate(rawLine)) return;
		const valuePart = rawLine.replace(/^\s*"(?:\\.|[^"\\])*"\s*:/, m => ' '.repeat(m.length));
		for (const sm of valuePart.matchAll(/"((?:\\.|[^"\\])*)"/g)) {
			const val = sm[1];
			if (!/\s/.test(val) || !hasBritishCandidate(val)) continue;
			if (/^[.#\[]/.test(val.trim())) continue;
			const clean = stripUrlsAndPaths(val.replace(/`+[^`]*`+/g, s => ' '.repeat(s.length)));
			findMatchesInLine(rel, idx + 1, rawLine, clean, hits);
		}
	});
}

export async function americanSpellingHits(workspaceRoot = defaultWorkspace) {
	const files = await collectPublicFiles(workspaceRoot);
	const hits = [];

	for (const [key, info] of files) {
		if (info.kind === 'template') {
			if (!hasBritishCandidate(info.content)) continue;
			info.content.split('\n').forEach((rawLine, idx) => {
				if (!rawLine.trim() || !hasBritishCandidate(rawLine)) return;
				findMatchesInLine(info.sourceRel, idx + 1, rawLine, stripUrlsAndPaths(rawLine), hits);
			});
			continue;
		}
		const rel = key;
		const bytes = readFileSync(join(workspaceRoot, rel));
		if (bytes.subarray(0, 8000).includes(0)) continue;
		const text = bytes.toString('utf8');
		if (!hasBritishCandidate(text)) continue;

		const ext = extname(rel).toLowerCase();
		const base = basename(rel);

		if (rel.endsWith('.d.mts') || rel.endsWith('.d.ts')) {
			scanDeclarationComments(rel, text, hits);
		} else if (ext === '.md' || ext === '.mdc') {
			scanMarkdown(rel, text, hits);
		} else if (['.html', '.htm', '.xml', '.svg'].includes(ext)) {
			scanHtmlOrXml(rel, text, hits);
		} else if (['.json', '.jsonc'].includes(ext)) {
			scanJson(rel, text, hits);
		} else if (CODE_EXTS.has(ext)) {
			scanCodeStrings(rel, text, ext, hits);
		} else if (['.txt', '.rc', '.desktop', '.plist', '.strings', '.yml', '.yaml'].includes(ext) || base === 'LICENSE-MIT') {
			const lines = text.split('\n');
			lines.forEach((rawLine, idx) => {
				if (!hasBritishCandidate(rawLine)) return;
				if (/^\s*#/.test(rawLine) && ['.yml', '.yaml', '.desktop'].includes(ext)) return;
				findMatchesInLine(rel, idx + 1, rawLine, stripUrlsAndPaths(rawLine), hits);
			});
		}
	}
	return hits;
}

test('public prose, documents, licenses, listings, skills, and app/plugin strings use American spelling', async () => {
	const root = process.env.RAPIER_SPELLING_ROOT ? resolve(process.env.RAPIER_SPELLING_ROOT) : defaultWorkspace;
	const files = await collectPublicFiles(root);
	assert.ok(files.length >= 400, `expected comprehensive public file coverage, got ${files.length}`);
	for (const entry of ALLOWLIST) {
		assert.ok(entry.file && entry.pattern instanceof RegExp && entry.reason.length >= 15, `allowlist entry must carry a clear reason: ${JSON.stringify(entry)}`);
	}
	const hits = await americanSpellingHits(root);
	assert.deepEqual(
		hits,
		[],
		`British spelling found in public prose (${hits.length} hit${hits.length === 1 ? '' : 's'}):\n` +
			hits.slice(0, 50).map(h => `  ${h.file}:${h.line} [${h.word}] ${h.text}`).join('\n')
	);
});
