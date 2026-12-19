#!/usr/bin/env node
// SPDX-License-Identifier: MIT
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, extname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..');
const workspaceRoot = resolve(repoRoot, '..');

const APP_SPECS = Object.freeze({
	watercolor: {
		id: 'watercolor',
		displayName: 'Watercolor',
		dir: join(repoRoot, 'ios'),
		swiftRoots: ['Watercolor'],
		intentsFiles: ['Watercolor/Generated/WatercolorIntents.swift'],
		stagedHtml: [
			{
				label: 'Watercolor/WebBundle/rapier.html',
				diskCandidates: [
					join(repoRoot, 'ios', 'Watercolor', 'WebBundle', 'rapier.html'),
					join(repoRoot, 'dist', 'watercolor-strict', 'rapier.html'),
					join(repoRoot, 'dist', 'watercolor', 'rapier.html'),
					join(repoRoot, 'rapier.html'),
				],
				gitPath: 'repo/rapier.html',
				kind: 'watercolor-html',
			},
		],
	},
	'opus-converter': {
		id: 'opus-converter',
		displayName: 'Opus Converter',
		dir: join(repoRoot, 'ios-opus'),
		swiftRoots: ['OpusConverter', 'OpusShareExtension', 'Shared'],
		intentsFiles: ['OpusConverter/Generated/OpusIntents.swift'],
		stagedHtml: [
			{
				label: 'OpusConverter/WebBundle/Opus.html',
				diskCandidates: [
					join(repoRoot, 'ios-opus', 'OpusConverter', 'WebBundle', 'Opus.html'),
					join(workspaceRoot, 'apps', 'opus-converter', 'Opus.html'),
				],
				gitPath: 'apps/opus-converter/Opus.html',
				kind: 'opus-html',
			},
		],
	},
	jpegxl: {
		id: 'jpegxl',
		displayName: 'JPEG XL',
		dir: join(repoRoot, 'ios-jpegxl'),
		swiftRoots: ['JPEGXL', 'JPEGXLShareExtension', 'Shared'],
		intentsFiles: ['JPEGXL/Intents/ConvertToJPEGXLIntent.swift'],
		stagedHtml: [
			{
				label: 'JPEGXL/EngineWeb/encoder.html',
				diskCandidates: [join(repoRoot, 'ios-jpegxl', 'JPEGXL', 'EngineWeb', 'encoder.html')],
				gitPath: 'repo/ios-jpegxl/JPEGXL/EngineWeb/encoder.html',
				kind: 'plain-html',
			},
			{
				label: 'JPEGXL/EngineWeb/trim.html',
				diskCandidates: [join(repoRoot, 'ios-jpegxl', 'JPEGXL', 'EngineWeb', 'trim.html')],
				gitPath: 'repo/ios-jpegxl/JPEGXL/EngineWeb/trim.html',
				kind: 'jxl-trim-html',
			},
		],
	},
});

const APP_ALIASES = Object.freeze({
	watercolor: 'watercolor',
	ios: 'watercolor',
	'opus-converter': 'opus-converter',
	opus: 'opus-converter',
	'ios-opus': 'opus-converter',
	jpegxl: 'jpegxl',
	jxl: 'jpegxl',
	'ios-jpegxl': 'jpegxl',
});


function readFromDiskOrGit(diskCandidates, gitPath) {
	for (const candidate of diskCandidates) {
		if (candidate && existsSync(candidate)) {
			const isStaged = candidate.includes('/WebBundle/') || candidate.includes('/EngineWeb/');
			return {
				text: readFileSync(candidate, 'utf8'),
				source: isStaged ? `staged file (${relative(workspaceRoot, candidate)})` : `source file (${relative(workspaceRoot, candidate)})`,
				isStaged,
			};
		}
	}
	if (gitPath) {
		try {
			const text = execFileSync('git', ['show', `HEAD:${gitPath}`], {
				cwd: workspaceRoot,
				encoding: 'utf8',
				maxBuffer: 32 * 1024 * 1024,
				stdio: ['ignore', 'pipe', 'ignore'],
			});
			return { text, source: `canonical source via git HEAD:${gitPath} (WebBundle not staged in this checkout)`, isStaged: false };
		} catch {
			return null;
		}
	}
	return null;
}

function collectSwiftFiles(appDir, roots) {
	const files = [];
	function walk(dir) {
		if (!existsSync(dir)) return;
		const entries = readdirSync(dir).sort();
		for (const entry of entries) {
			const full = join(dir, entry);
			const st = statSync(full);
			if (st.isDirectory()) {
				if (entry.endsWith('Tests') || entry === 'WebBundle' || entry === 'Fixtures') continue;
				walk(full);
			} else if (st.isFile() && extname(entry) === '.swift') {
				files.push(full);
			}
		}
	}
	for (const root of roots) {
		walk(join(appDir, root));
	}
	return files.sort();
}


function unquoteYaml(raw) {
	const trimmed = raw.trim();
	if (trimmed.length >= 2 && trimmed[0] === '"' && trimmed[trimmed.length - 1] === '"') {
		return trimmed
			.slice(1, -1)
			.replace(/\\"/g, '"')
			.replace(/\\n/g, ' ')
			.replace(/\\\\/g, '\\');
	}
	if (trimmed.length >= 2 && trimmed[0] === "'" && trimmed[trimmed.length - 1] === "'") {
		return trimmed.slice(1, -1).replace(/''/g, "'");
	}
	return trimmed;
}

function extractProjectYmlInfo(appDir) {
	const ymlPath = join(appDir, 'project.yml');
	if (!existsSync(ymlPath)) return [];
	const lines = readFileSync(ymlPath, 'utf8').split(/\r?\n/);

	const results = [];
	let inTargets = false;
	let currentTarget = null;
	let targetIsTest = false;
	let inInfoProps = false;
	let infoPropsIndent = -1;
	let inDocTypes = false;
	let inUTTypes = false;

	const record = (target, key, value, lineNo) => {
		const cleaned = unquoteYaml(value);
		if (!cleaned || cleaned.startsWith('$(')) return;
		results.push({ target, key, value: cleaned, line: lineNo });
	};

	for (let i = 0; i < lines.length; i++) {
		const line = lines[i];
		const trimmed = line.trim();
		if (!trimmed || trimmed.startsWith('#')) continue;
		const indent = line.length - line.trimStart().length;

		if (indent === 0) {
			inTargets = trimmed === 'targets:';
			currentTarget = null;
			inInfoProps = false;
			inDocTypes = false;
			inUTTypes = false;
			continue;
		}
		if (!inTargets) continue;

		if (indent === 2 && trimmed.endsWith(':')) {
			currentTarget = trimmed.slice(0, -1);
			targetIsTest = /Tests$/.test(currentTarget);
			inInfoProps = false;
			inDocTypes = false;
			inUTTypes = false;
			continue;
		}
		if (!currentTarget || targetIsTest) continue;

		if (indent === 4 && trimmed.startsWith('type:')) {
			if (trimmed.includes('testing')) targetIsTest = true;
			continue;
		}
		if (indent === 6 && trimmed === 'properties:') {
			inInfoProps = true;
			infoPropsIndent = indent;
			inDocTypes = false;
			inUTTypes = false;
			continue;
		}
		if (inInfoProps && indent <= infoPropsIndent) {
			inInfoProps = false;
			inDocTypes = false;
			inUTTypes = false;
		}
		if (!inInfoProps) continue;

		if (indent === 8) {
			inDocTypes = trimmed === 'CFBundleDocumentTypes:';
			inUTTypes = trimmed === 'UTImportedTypeDeclarations:' || trimmed === 'UTExportedTypeDeclarations:';
			const kv = /^([A-Za-z0-9_]+):\s*(.+)$/.exec(trimmed);
			if (kv) {
				const [, key, val] = kv;
				if (key === 'CFBundleDisplayName' || key === 'CFBundleName' || /^NS[A-Za-z0-9]+UsageDescription$/.test(key)) {
					record(currentTarget, key, val, i + 1);
				}
			}
			continue;
		}

		if (inDocTypes) {
			const m = /^-?\s*CFBundleTypeName:\s*(.+)$/.exec(trimmed);
			if (m) record(currentTarget, 'CFBundleTypeName', m[1], i + 1);
		}
		if (inUTTypes) {
			const m = /^-?\s*UTTypeDescription:\s*(.+)$/.exec(trimmed);
			if (m) record(currentTarget, 'UTTypeDescription', m[1], i + 1);
		}
	}

	return results;
}


function stripDebugConditionalBlocks(source) {
	const lines = source.split(/\r?\n/);
	const stack = [];
	const out = [];
	for (const line of lines) {
		const trimmed = line.trim();
		if (/^#if\b/.test(trimmed)) {
			const cond = trimmed.slice(3).trim();
			const isDebugOnly = /^DEBUG(\s|$|&&)/.test(cond) && !cond.startsWith('!DEBUG');
			stack.push({ isDebugOnly, skipping: isDebugOnly });
			out.push('');
			continue;
		}
		if (/^#elseif\b/.test(trimmed)) {
			if (stack.length > 0) {
				const top = stack[stack.length - 1];
				const cond = trimmed.slice(7).trim();
				top.skipping = /^DEBUG(\s|$|&&)/.test(cond);
			}
			out.push('');
			continue;
		}
		if (/^#else\b/.test(trimmed)) {
			if (stack.length > 0) {
				const top = stack[stack.length - 1];
				if (top.isDebugOnly) top.skipping = false;
			}
			out.push('');
			continue;
		}
		if (/^#endif\b/.test(trimmed)) {
			stack.pop();
			out.push('');
			continue;
		}
		const suppressed = stack.some((s) => s.skipping);
		out.push(suppressed ? '' : line);
	}
	return out.join('\n');
}

function decodeSwiftEscapes(raw) {
	let out = '';
	for (let i = 0; i < raw.length; i++) {
		const ch = raw[i];
		if (ch !== '\\' || i + 1 >= raw.length) {
			out += ch;
			continue;
		}
		const next = raw[i + 1];
		if (next === 'n') { out += ' '; i++; }
		else if (next === 'r') { out += ' '; i++; }
		else if (next === 't') { out += ' '; i++; }
		else if (next === '"') { out += '"'; i++; }
		else if (next === "'") { out += "'"; i++; }
		else if (next === '\\') { out += '\\'; i++; }
		else if (next === '0') { i++; }
		else if (next === 'u' && raw[i + 2] === '{') {
			const close = raw.indexOf('}', i + 3);
			if (close !== -1) {
				const hex = raw.slice(i + 3, close);
				const cp = Number.parseInt(hex, 16);
				if (Number.isFinite(cp)) {
					out += String.fromCodePoint(cp);
					i = close;
					continue;
				}
			}
			out += ch;
		} else {
			out += next;
			i++;
		}
	}
	return out;
}

function normalizeDisplayText(text) {
	return text.replace(/\s+/g, ' ').trim();
}

function tokenizeSwift(source) {
	const tokens = [];
	const n = source.length;
	let i = 0;
	let line = 1;

	const advance = () => {
		const ch = source[i++];
		if (ch === '\n') line++;
		return ch;
	};

	const readStringLiteral = (hashCount, isMultiline, startLine) => {
		const parts = [];
		const nestedStrings = [];
		let cur = '';
		const closeHashes = '#'.repeat(hashCount);

		const flushCur = () => {
			if (cur) {
				parts.push({ type: 'lit', value: decodeSwiftEscapes(cur) });
				cur = '';
			}
		};

		while (i < n) {
			if (isMultiline) {
				if (source.startsWith('"""' + closeHashes, i)) {
					i += 3 + hashCount;
					break;
				}
			} else if (source[i] === '"' && source.startsWith(closeHashes, i + 1)) {
				i += 1 + hashCount;
				break;
			}

			if (source[i] === '\\' && source.startsWith(closeHashes, i + 1)) {
				const afterEscape = i + 1 + hashCount;
				if (source[afterEscape] === '(') {
					flushCur();
					i = afterEscape + 1;
					let depth = 1;
					let exprStart = i;
					while (i < n && depth > 0) {
						const c = source[i];
						if (c === '(') { depth++; advance(); }
						else if (c === ')') { depth--; if (depth > 0) advance(); else i++; }
						else if (c === '"') {
							const beforeStr = source.slice(exprStart, i).trimEnd();
							const isCmpBefore = /(?:==|!=)$/.test(beforeStr);
							advance();
							const inner = readStringLiteral(0, false, line);
							const afterStr = source.slice(i).trimStart();
							const isCmpAfter = /^(?:==|!=)/.test(afterStr);
							if (!isCmpBefore && !isCmpAfter) {
								if (inner.rendered) nestedStrings.push(inner.rendered);
								for (const s of inner.nestedStrings) nestedStrings.push(s);
							}
						} else {
							advance();
						}
					}
					const exprText = source.slice(exprStart, i - 1).trim();
					parts.push({ type: 'interp', expr: exprText });
					continue;
				}
				if (hashCount === 0 && afterEscape < n) {
					cur += source[i] + source[afterEscape];
					if (source[afterEscape] === '\n') line++;
					i = afterEscape + 1;
					continue;
				}
			}

			const ch = advance();
			cur += ch;
		}
		flushCur();

		const rendered = normalizeDisplayText(
			parts
				.map((p) => {
					if (p.type === 'lit') return p.value;
					const compact = p.expr.replace(/\s+/g, ' ');
					if (compact === '.applicationName') return '{applicationName}';
					if (compact.length <= 40 && !compact.includes('?')) {
						return `{${compact}}`;
					}
					return '{…}';
				})
				.join('')
		);
		const staticOnly = normalizeDisplayText(
			parts
				.filter((p) => p.type === 'lit')
				.map((p) => p.value)
				.join(' ')
		);
		return {
			kind: 'string',
			rendered,
			staticOnly,
			hasInterpolation: parts.some((p) => p.type === 'interp'),
			nestedStrings,
			line: startLine,
		};
	};

	while (i < n) {
		const ch = source[i];

		if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
			advance();
			continue;
		}

		if (ch === '/' && source[i + 1] === '/') {
			while (i < n && source[i] !== '\n') advance();
			continue;
		}

		if (ch === '/' && source[i + 1] === '*') {
			i += 2;
			let depth = 1;
			while (i < n && depth > 0) {
				if (source[i] === '/' && source[i + 1] === '*') { i += 2; depth++; }
				else if (source[i] === '*' && source[i + 1] === '/') { i += 2; depth--; }
				else advance();
			}
			continue;
		}

		if (ch === '#') {
			let j = i;
			while (j < n && source[j] === '#') j++;
			if (source[j] === '"') {
				const hashes = j - i;
				const startLine = line;
				const isMulti = source.startsWith('"""', j);
				i = j + (isMulti ? 3 : 1);
				tokens.push(readStringLiteral(hashes, isMulti, startLine));
				continue;
			}
		}

		if (ch === '"') {
			const startLine = line;
			const isMulti = source.startsWith('"""', i);
			i += isMulti ? 3 : 1;
			tokens.push(readStringLiteral(0, isMulti, startLine));
			continue;
		}

		if (/[A-Za-z_@]/.test(ch)) {
			const startLine = line;
			let start = i;
			advance();
			while (i < n && /[A-Za-z0-9_]/.test(source[i])) advance();
			tokens.push({ kind: 'ident', value: source.slice(start, i), line: startLine });
			continue;
		}

		if (ch === '`') {
			const startLine = line;
			advance();
			let start = i;
			while (i < n && source[i] !== '`') advance();
			const val = source.slice(start, i);
			if (i < n) advance();
			tokens.push({ kind: 'ident', value: val, line: startLine });
			continue;
		}

		if (/[0-9]/.test(ch)) {
			const startLine = line;
			let start = i;
			while (i < n && /[0-9._xXa-fA-F]/.test(source[i])) advance();
			tokens.push({ kind: 'number', value: source.slice(start, i), line: startLine });
			continue;
		}

		const startLine = line;
		advance();
		tokens.push({ kind: 'punct', value: ch, line: startLine });
	}

	return tokens;
}


const SWIFTUI_VIEW_CALLS = new Set([
	'Text', 'Label', 'Button', 'Toggle', 'Picker', 'Section',
	'NavigationLink', 'Link', 'ShareLink', 'TextField', 'SecureField',
	'TextEditor', 'Stepper', 'DisclosureGroup', 'LabeledContent',
	'Tab', 'ContentUnavailableView', 'Menu', 'ProgressView', 'Gauge',
	'ControlGroup',
]);

const SWIFTUI_MODIFIER_CALLS = new Set([
	'navigationTitle', 'navigationSubtitle', 'alert', 'confirmationDialog',
	'help', 'prompt', 'badge',
	'accessibilityLabel', 'accessibilityHint', 'accessibilityValue', 'accessibilityAction',
]);

const UIKIT_CALLS = new Set([
	'UIAlertController', 'UIAlertAction', 'UIAction', 'UIMenu',
	'UIKeyCommand', 'UIBarButtonItem', 'setTitle',
]);

const INTENT_CALLS = new Set([
	'IntentDescription', 'DisplayRepresentation', 'IntentDialog', 'AppShortcut',
	'TypeDisplayRepresentation',
]);

const CUSTOM_UI_HELPER_CALLS = new Set([
	'WatercolorInfoButton', 'aboutRow', 'row', 'glitchActionButton',
	'sliderRow', 'optionToggle', 'styleChip', 'postLocalNotice',
	'makeAction', 'Entry', 'NSLocalizedString', 'OpusLicenseText',
	'WatercolorDrawToolOption', 'JXLGlitchSegment', 'OpusSqueezeItem',
]);

const SKIP_ARG_LABELS = new Set([
	'systemImage', 'systemImageName', 'image', 'tag', 'id', 'identifier',
	'accessibilityIdentifier', 'accessibilityID', 'surfaceID', 'surface',
	'stateKey', 'optionKey', 'symbol', 'icon', 'iconName', 'relativePath',
	'path', 'url', 'destination', 'href', 'for', 'of', 'in', 'code',
	'domain', 'key', 'format', 'mimeType', 'typeIdentifier', 'uti',
	'defaultFilename', 'filename', 'action', 'controlId', 'controlID',
	'identifierPrefix', 'group', 'category', 'file', 'function',
]);

const ALLOWED_ARG_LABELS_BY_CALL = Object.freeze({
	LabeledContent: new Set(['', 'value']),
	TextField: new Set(['', 'prompt']),
	SecureField: new Set(['', 'prompt']),
	ContentUnavailableView: new Set(['', 'description']),
	UIAlertController: new Set(['title', 'message']),
	UIAlertAction: new Set(['title']),
	UIAction: new Set(['title', 'subtitle']),
	UIMenu: new Set(['title', 'subtitle']),
	UIKeyCommand: new Set(['title', 'discoverabilityTitle']),
	UIBarButtonItem: new Set(['title']),
	setTitle: new Set(['']),
	accessibilityAction: new Set(['named']),
	IntentDescription: new Set(['', 'categoryName']),
	DisplayRepresentation: new Set(['', 'title', 'subtitle']),
	IntentDialog: new Set(['', 'stringLiteral']),
	AppShortcut: new Set(['phrases', 'shortTitle']),
	WatercolorInfoButton: new Set(['about', 'text']),
	aboutRow: new Set(['']),
	row: new Set(['']),
	glitchActionButton: new Set(['']),
	sliderRow: new Set(['title']),
	optionToggle: new Set(['']),
	styleChip: new Set(['']),
	postLocalNotice: new Set(['']),
	makeAction: new Set(['title']),
	Entry: new Set(['title', 'summary']),
	NSLocalizedString: new Set(['']),
	OpusLicenseText: new Set(['title']),
	WatercolorDrawToolOption: new Set(['label']),
	JXLGlitchSegment: new Set(['name', 'detail']),
});

const USER_FACING_PROP_NAMES = new Set([
	'text', 'placeholder', 'title', 'subtitle', 'discoverabilityTitle',
	'accessibilityLabel', 'accessibilityHint', 'accessibilityValue',
	'errorDescription', 'failureReason', 'recoverySuggestion',
	'outOfSpaceMessage', 'slowEffortWarning', 'statusMessage', 'statusText',
	'captureStatusText', 'problemText', 'errorMessage', 'warning',
	'notice', 'note', 'copy', 'detail', 'details', 'summary', 'label',
	'hint', 'emptyMessage', 'shortTitle', 'displayName', 'displayTitle',
	'heading', 'bodyText', 'message', 'prompt', 'actionTitle', 'cancelTitle',
	'confirmTitle', 'confirmMessage', 'recoveryMessage', 'buttonTitle',
	'description', 'typeDisplayRepresentation', 'caseDisplayRepresentations',
	'caption', 'footer', 'header', 'reason', 'explanation',
	'rowLine', 'addedMessage', 'advancedSummary', 'badge',
	'cellAccessibilityValue', 'glitchActionHint', 'kindLabel', 'submitLabel',
]);

const NON_VISIBLE_PROP_ASSIGNMENTS = new Set([
	'accessibilityIdentifier', 'accessibilityID', 'identifier', 'id',
	'key', 'code', 'errorCode', 'domain', 'url', 'href', 'path',
	'filePath', 'sourceFilePath', 'outputFilePath', 'filename', 'defaultFilename',
	'systemImage', 'systemImageName', 'symbol', 'icon', 'iconName',
	'mimeType', 'typeIdentifier', 'surfaceID', 'surface', 'cacheKey',
	'rawValue', 'bundleIdentifier', 'groupIdentifier', 'appGroupIdentifier',
	'urlScheme', 'host', 'handlerName', 'prefix', 'suffix', 'extension',
	'pathExtension', 'restorationIdentifier', 'reuseIdentifier',
]);

function isUserFacingMemberName(name) {
	if (USER_FACING_PROP_NAMES.has(name)) return true;
	if (NON_VISIBLE_PROP_ASSIGNMENTS.has(name)) return false;
	return /(?:Title|Subtitle|Label|Message|Text|Note|Notice|Hint|Warning|Description|Summary|Prompt|Copy|Caption|Detail|Header|Footer|Announcement|DisplayName|DisplayRepresentation|ButtonLabel|ErrorText)$/.test(name);
}

function isTechnicalNoise(str) {
	if (!str) return true;
	const s = str.trim();
	if (!s) return true;
	const withoutBraces = s.replace(/\{[^}]*\}/g, '').trim();
	if (!/[A-Za-z]/.test(withoutBraces)) return true;
	if (/^(https?:|mailto:|file:|opus-app:|rapier-app:|jxl-app:|data:)/i.test(s)) return true;
	if (/^(wc|jxl|opus|native|phone|control|option|uitest)[.-][a-z0-9._-]+$/i.test(s)) return true;
	if (/^(app|group|com)\.[a-z0-9._-]+$/i.test(s)) return true;
	if (/^(image|audio|video|application|text)\/[a-z0-9.+-]+$/i.test(s)) return true;
	if (/^\.?[a-z0-9_-]+\.(html|mjs|js|css|json|txt|png|jpg|jpeg|jxl|svg|wav|mp3|opus|m4a|flac|mov|mp4|pdf|hdr|gif|zip|icon|xcconfig)$/i.test(s)) return true;
	if (/^[a-z0-9_.-]+\/[a-z0-9_./-]+$/i.test(s) && !s.includes(' ')) return true;
	if (/^[a-z0-9]+(\.[a-z0-9]+)+$/.test(s)) return true;
	if (/^#[0-9a-fA-F]{3,8}$/.test(s)) return true;
	if (/^[A-Z][A-Z0-9_]{2,}$/.test(s) && !['HDR', 'PNG', 'JPG', 'JPEG', 'JXL', 'RAW', 'DNG', 'MP3', 'WAV', 'FLAC', 'AAC', 'M4A', 'ZIP', 'OK', 'ON', 'OFF', 'URL', 'GPS', 'EXIF', 'XMP', 'SVG', 'PDF', 'RGB', 'XYB', 'AA'].includes(s)) return true;
	if (/^[a-z]+_[a-z0-9_]+$/.test(s)) return true;
	if (/^[a-z]+[A-Z][A-Za-z0-9]*$/.test(s) && !['iOS', 'iPad', 'iPhone', 'iPadOS', 'iCloud', 'macOS', 'visionOS', 'mHz', 'kHz'].includes(s)) return true;
	if (/^-[A-Za-z0-9-]+$/.test(s)) return true;
	if (/^\s*[\[{<]/.test(s) && /[}\]>]\s*$/.test(s)) return true;
	if (/\b(window\.|document\.|function\(|=>|var |const |let |return |SELECT |Content-Type|Cache-Control|Access-Control)\b/.test(s)) return true;
	return false;
}

function isLikelyUserWordInModel(str) {
	if (isTechnicalNoise(str)) return false;
	const s = str.trim();
	const withoutBraces = s.replace(/\{[^}]*\}/g, '').trim();
	if (/^[a-z0-9-]+$/.test(withoutBraces)) {
		const allowedLower = new Set(['trim', 'lossless', 'waiting', 'converting', 'skipped', 'mono', 'stereo', 'powered by']);
		return allowedLower.has(withoutBraces);
	}
	if (/^(JXL|OPUS|WATER|RAPIER)_[A-Z_]+/.test(s)) return false;
	if (!/[A-Za-z]{2,}/.test(withoutBraces)) return false;
	return true;
}

function findMatchingParen(tokens, openIdx) {
	let depth = 0;
	for (let i = openIdx; i < tokens.length; i++) {
		if (tokens[i].kind === 'punct') {
			if (tokens[i].value === '(') depth++;
			else if (tokens[i].value === ')') {
				depth--;
				if (depth === 0) return i;
			}
		}
	}
	return tokens.length - 1;
}

function splitCallArgs(tokens, openIdx, closeIdx) {
	const args = [];
	let curStart = openIdx + 1;
	let pDepth = 0, bDepth = 0, cDepth = 0;

	const pushArg = (start, end) => {
		if (start >= end) return;
		let label = '';
		let valStart = start;
		if (
			start + 1 < end &&
			tokens[start].kind === 'ident' &&
			tokens[start + 1].kind === 'punct' &&
			tokens[start + 1].value === ':'
		) {
			label = tokens[start].value;
			valStart = start + 2;
		}
		args.push({ label, start: valStart, end });
	};

	for (let i = openIdx + 1; i < closeIdx; i++) {
		const t = tokens[i];
		if (t.kind === 'punct') {
			if (t.value === '(') pDepth++;
			else if (t.value === ')') pDepth--;
			else if (t.value === '[') bDepth++;
			else if (t.value === ']') bDepth--;
			else if (t.value === '{') cDepth++;
			else if (t.value === '}') cDepth--;
			else if (t.value === ',' && pDepth === 0 && bDepth === 0 && cDepth === 0) {
				pushArg(curStart, i);
				curStart = i + 1;
			}
		}
	}
	pushArg(curStart, closeIdx);
	return args;
}

function extractStringsInRange(tokens, start, end) {
	const found = [];
	const nonVisibleCalls = new Set([
		'accessibilityIdentifier', 'systemImage', 'stringValue', 'boolValue', 'numberValue',
		'rangeValue', 'control', 'controls', 'invoke', 'selectedOptionId', 'options',
		'Image', 'UIImage', 'Color', 'URL', 'NSPredicate', 'NSRegularExpression',
		'UserDefaults', 'Data', 'Key', 'Notification', 'object', 'string', 'forKey',
		'localizedCaseInsensitiveContains', 'hasPrefix', 'hasSuffix', 'replacingOccurrences',
		'joined', 'components', 'split', 'DateFormatter', 'String',
	]);

	for (let i = start; i < end; i++) {
		const t = tokens[i];
		if (
			t.kind === 'ident' &&
			nonVisibleCalls.has(t.value) &&
			i + 1 < end &&
			tokens[i + 1].kind === 'punct' &&
			tokens[i + 1].value === '('
		) {
			const close = findMatchingParen(tokens, i + 1);
			if (t.value === 'String' && i + 3 < close && tokens[i + 2].value === 'localized') {
				continue;
			}
			i = Math.min(close, end - 1);
			continue;
		}
		if (
			t.kind === 'ident' &&
			SKIP_ARG_LABELS.has(t.value) &&
			i + 1 < end &&
			tokens[i + 1].kind === 'punct' &&
			tokens[i + 1].value === ':'
		) {
			i += 2;
			if (i < end && tokens[i].kind === 'string') continue;
		}
		if (t.kind === 'string') {
			const prev = i > start ? tokens[i - 1] : null;
			const next = i + 1 < end ? tokens[i + 1] : null;
			const isComparison =
				(prev?.kind === 'punct' && prev.value === '=' && i - 2 >= start && tokens[i - 2]?.kind === 'punct' && (tokens[i - 2].value === '=' || tokens[i - 2].value === '!')) ||
				(next?.kind === 'punct' && (next.value === '=' || next.value === '!') && i + 2 < end && tokens[i + 2]?.value === '=');
			if (isComparison) continue;

			if (t.rendered) found.push({ text: t.rendered, line: t.line, rawToken: t });
			for (const nested of t.nestedStrings) {
				if (nested && !isTechnicalNoise(nested)) {
					found.push({ text: nested, line: t.line, rawToken: t });
				}
			}
		}
	}
	return found;
}

function extractSwiftWords(source, relPath) {
	const cleaned = stripDebugConditionalBlocks(source);
	const tokens = tokenizeSwift(cleaned);
	const entries = [];
	const claimedStringIndices = new Set();

	const declStack = [];
	let braceDepth = 0;
	let pendingDecl = null;

	let currentMember = null;

	const currentScope = () => {
		if (declStack.length === 0) return '(top-level)';
		return declStack.map((d) => d.name).join('.');
	};

	const addEntry = (role, text, line, strict = false) => {
		if (!text) return;
		const cleanedText = normalizeDisplayText(text);
		if (!cleanedText) return;
		if (strict ? !isLikelyUserWordInModel(cleanedText) : isTechnicalNoise(cleanedText)) return;
		entries.push({
			file: relPath,
			scope: currentScope(),
			role,
			text: cleanedText,
			line,
		});
	};

	const claimRangeStrings = (start, end) => {
		for (let k = start; k < end; k++) {
			if (tokens[k].kind === 'string') claimedStringIndices.add(k);
		}
	};

	for (let i = 0; i < tokens.length; i++) {
		const tok = tokens[i];

		if (
			tok.kind === 'ident' &&
			(tok.value === 'struct' || tok.value === 'class' || tok.value === 'enum' || tok.value === 'actor' || tok.value === 'extension')
		) {
			const next = tokens[i + 1];
			if (next && next.kind === 'ident') {
				pendingDecl = `${tok.value} ${next.value}`;
			}
		}

		if (
			tok.kind === 'ident' &&
			(tok.value === 'var' || tok.value === 'let' || tok.value === 'func') &&
			tokens[i + 1]?.kind === 'ident' &&
			(declStack.length === 0 ? braceDepth === 0 : braceDepth === declStack[declStack.length - 1].braceDepth)
		) {
			currentMember = { name: tokens[i + 1].value, braceDepth };
		}

		if (tok.kind === 'punct' && tok.value === '{') {
			braceDepth++;
			if (pendingDecl) {
				declStack.push({ name: pendingDecl, braceDepth });
				pendingDecl = null;
			}
			continue;
		}
		if (tok.kind === 'punct' && tok.value === '}') {
			if (declStack.length > 0 && declStack[declStack.length - 1].braceDepth === braceDepth) {
				declStack.pop();
			}
			if (currentMember && currentMember.braceDepth >= braceDepth) {
				currentMember = null;
			}
			braceDepth = Math.max(0, braceDepth - 1);
			continue;
		}

		if (tok.kind === 'ident' && tok.value === '@Parameter' && tokens[i + 1]?.value === '(') {
			const close = findMatchingParen(tokens, i + 1);
			const args = splitCallArgs(tokens, i + 1, close);
			for (const arg of args) {
				if (arg.label === 'title' || arg.label === 'description') {
					for (const s of extractStringsInRange(tokens, arg.start, arg.end)) {
						addEntry(`@Parameter.${arg.label}`, s.text, s.line, false);
					}
					claimRangeStrings(arg.start, arg.end);
				}
			}
			continue;
		}

		if (tok.kind === 'ident' && tokens[i + 1]?.kind === 'punct' && tokens[i + 1].value === '(') {
			const callName = tok.value;
			const isDotCall = i > 0 && tokens[i - 1].kind === 'punct' && tokens[i - 1].value === '.';

			const isView = !isDotCall && SWIFTUI_VIEW_CALLS.has(callName);
			const isModifier = isDotCall && SWIFTUI_MODIFIER_CALLS.has(callName);
			const isUIKit = UIKIT_CALLS.has(callName);
			const isIntent = !isDotCall && INTENT_CALLS.has(callName);
			const isHelper = CUSTOM_UI_HELPER_CALLS.has(callName);

			if (isView || isModifier || isUIKit || isIntent || isHelper) {
				const close = findMatchingParen(tokens, i + 1);
				const args = splitCallArgs(tokens, i + 1, close);
				const allowedLabels = ALLOWED_ARG_LABELS_BY_CALL[callName];

				for (let aIdx = 0; aIdx < args.length; aIdx++) {
					const arg = args[aIdx];
					if (SKIP_ARG_LABELS.has(arg.label)) {
						claimRangeStrings(arg.start, arg.end);
						continue;
					}
					if (allowedLabels) {
						if (!allowedLabels.has(arg.label)) continue;
					} else if (isView || isModifier) {
						if (arg.label !== '' && !['title', 'titleKey', 'prompt', 'named', 'message', 'description'].includes(arg.label)) {
							continue;
						}
					}
					const role = isModifier ? `.${callName}` : callName;
					for (const s of extractStringsInRange(tokens, arg.start, arg.end)) {
						addEntry(role, s.text, s.line, false);
					}
					claimRangeStrings(arg.start, arg.end);
				}
				continue;
			}

			if (isDotCall && callName === 'post' && i >= 2 && tokens[i - 2]?.value === 'UIAccessibility') {
				const close = findMatchingParen(tokens, i + 1);
				const args = splitCallArgs(tokens, i + 1, close);
				for (const arg of args) {
					if (arg.label === 'argument') {
						for (const s of extractStringsInRange(tokens, arg.start, arg.end)) {
							addEntry('VoiceOver announcement', s.text, s.line, false);
						}
						claimRangeStrings(arg.start, arg.end);
					}
				}
				continue;
			}

			if (
				callName === 'accessibilityIdentifier' ||
				callName === 'Image' ||
				callName === 'UIImage' ||
				callName === 'URL' ||
				callName === 'NSPredicate' ||
				callName === 'invoke' ||
				callName === 'stringValue' ||
				callName === 'boolValue' ||
				callName === 'control'
			) {
				const close = findMatchingParen(tokens, i + 1);
				claimRangeStrings(i + 1, close);
				continue;
			}
		}

		if (
			tok.kind === 'ident' &&
			NON_VISIBLE_PROP_ASSIGNMENTS.has(tok.value) &&
			tokens[i + 1]?.kind === 'punct' &&
			tokens[i + 1].value === '=' &&
			tokens[i + 2]?.value !== '='
		) {
			const startLine = tokens[i + 1].line;
			let endIdx = i + 2;
			while (endIdx < tokens.length && tokens[endIdx].line === startLine) endIdx++;
			claimRangeStrings(i + 2, endIdx);
			continue;
		}

		if (
			tok.kind === 'ident' &&
			isUserFacingMemberName(tok.value) &&
			tokens[i - 1]?.value !== 'case'
		) {
			let eqIdx = -1;
			if (tokens[i + 1]?.kind === 'punct' && tokens[i + 1].value === '=' && tokens[i + 2]?.value !== '=') {
				eqIdx = i + 1;
			} else if (tokens[i + 1]?.kind === 'punct' && tokens[i + 1].value === ':') {
				for (let k = i + 2; k < Math.min(tokens.length, i + 8); k++) {
					if (tokens[k].kind === 'punct' && tokens[k].value === '=' && tokens[k + 1]?.value !== '=') {
						eqIdx = k;
						break;
					}
					if (tokens[k].kind === 'punct' && (tokens[k].value === '{' || tokens[k].value === ',' || tokens[k].value === ')')) break;
				}
			}

			if (eqIdx !== -1) {
				let endIdx = eqIdx + 1;
				let prevLine = tokens[eqIdx].line;
				let pDepth = 0, bDepth = 0;
				while (endIdx < tokens.length) {
					const t = tokens[endIdx];
					if (pDepth === 0 && bDepth === 0 && t.line > prevLine) {
						const prevTok = tokens[endIdx - 1];
						const prevContinues =
							prevTok?.kind === 'punct' && ['=', '?', ':', '+', '&', '|', ','].includes(prevTok.value);
						const nextContinues =
							t.kind === 'punct' && ['?', ':', '+', '.', '&', '|'].includes(t.value);
						if (!prevContinues && !nextContinues) break;
					}
					if (t.kind === 'punct') {
						if (t.value === '(') pDepth++;
						else if (t.value === ')') { if (pDepth === 0) break; pDepth--; }
						else if (t.value === '[') bDepth++;
						else if (t.value === ']') { if (bDepth === 0) break; bDepth--; }
						else if ((t.value === '}' || t.value === ';') && pDepth === 0 && bDepth === 0) break;
					}
					prevLine = t.line;
					endIdx++;
				}
				const role =
					tok.value === 'accessibilityLabel' || tok.value === 'accessibilityHint' || tok.value === 'accessibilityValue'
						? `.${tok.value}`
						: tok.value;
				const strict = !['text', 'placeholder', 'accessibilityLabel', 'accessibilityHint', 'accessibilityValue', 'errorDescription', 'outOfSpaceMessage', 'slowEffortWarning'].includes(tok.value);
				for (const s of extractStringsInRange(tokens, eqIdx + 1, endIdx)) {
					addEntry(role, s.text, s.line, strict);
				}
				claimRangeStrings(eqIdx + 1, endIdx);
				continue;
			}
		}

		if (
			tok.kind === 'string' &&
			!claimedStringIndices.has(i) &&
			currentMember &&
			isUserFacingMemberName(currentMember.name)
		) {
			const prev = i > 0 ? tokens[i - 1] : null;
			const next = i + 1 < tokens.length ? tokens[i + 1] : null;
			const isTernaryTrue = prev?.kind === 'punct' && prev.value === '?';
			const isCaseLabel = prev?.kind === 'ident' && prev.value === 'case';
			const isDictKey =
				next?.kind === 'punct' &&
				next.value === ':' &&
				!isTernaryTrue &&
				(prev?.kind === 'punct' && (prev.value === '[' || prev.value === ',' || prev.value === '{'));
			const isComparison =
				(prev?.kind === 'punct' && prev.value === '=' && i >= 2 && (tokens[i - 2]?.value === '=' || tokens[i - 2]?.value === '!')) ||
				(next?.kind === 'punct' && (next.value === '=' || next.value === '!') && tokens[i + 2]?.value === '=');
			if (!isCaseLabel && !isDictKey && !isComparison) {
				addEntry(currentMember.name, tok.rendered, tok.line, true);
				for (const nested of tok.nestedStrings) {
					addEntry(currentMember.name, nested, tok.line, true);
				}
				claimedStringIndices.add(i);
			}
		}
	}

	const seen = new Set();
	const deduped = [];
	for (const item of entries) {
		const key = `${item.scope}\u0000${item.role}\u0000${item.text}`;
		if (seen.has(key)) continue;
		seen.add(key);
		deduped.push(item);
	}
	return deduped;
}


function decodeHtmlEntities(str) {
	return str
		.replace(/&nbsp;/gi, ' ')
		.replace(/&amp;/gi, '&')
		.replace(/&lt;/gi, '<')
		.replace(/&gt;/gi, '>')
		.replace(/&quot;/gi, '"')
		.replace(/&#39;|&apos;/gi, "'")
		.replace(/&middot;/gi, '·')
		.replace(/&times;/gi, '×')
		.replace(/&mdash;/gi, '—')
		.replace(/&ndash;/gi, '–')
		.replace(/&hellip;/gi, '…')
		.replace(/&minus;/gi, '−')
		.replace(/&#(\d+);/g, (_m, n) => String.fromCodePoint(Number(n)))
		.replace(/&#x([0-9a-f]+);/gi, (_m, h) => String.fromCodePoint(Number.parseInt(h, 16)));
}

function extractVisibleHtmlStrings(html) {
	const items = [];
	const seen = new Set();
	const push = (role, raw) => {
		const text = normalizeDisplayText(decodeHtmlEntities(raw));
		if (!text || !/[A-Za-z]/.test(text)) return;
		const display = text.length > 500 ? `${text.slice(0, 140)}… (${text.length} chars)` : text;
		const effectiveRole = text.length > 500 && role === 'text' ? 'license / long text' : role;
		const key = `${effectiveRole}\u0000${display}`;
		if (seen.has(key)) return;
		seen.add(key);
		items.push({ role: effectiveRole, text: display });
	};

	const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
	if (titleMatch) push('<title>', titleMatch[1]);

	let bodyHtml = html
		.replace(/<!--[\s\S]*?-->/g, ' ')
		.replace(/<(script|style|svg|title)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ');

	bodyHtml = bodyHtml.replace(/<pre\b[^>]*>([\s\S]*?)<\/pre>/gi, (_m, inner) => {
		const plain = normalizeDisplayText(decodeHtmlEntities(inner.replace(/<[^>]+>/g, ' ')));
		if (plain.length > 300) {
			push('license text', `${plain.slice(0, 120)}… (${plain.length} chars)`);
			return ' ';
		}
		return ` ${plain} `;
	});

	const attrRe = /\b(aria-label|placeholder|title|alt)\s*=\s*"([^"]+)"/gi;
	let attrMatch;
	while ((attrMatch = attrRe.exec(bodyHtml)) !== null) {
		push(attrMatch[1].toLowerCase(), attrMatch[2]);
	}

	const withoutHead = bodyHtml.replace(/<head\b[^>]*>[\s\S]*?<\/head>/i, ' ');
	const textParts = withoutHead.split(/<[^>]+>/);
	for (const part of textParts) {
		push('text', part);
	}
	return items;
}

function stripOpusCanonicalForIos(htmlText) {
	return String(htmlText)
		.replace(/<p\b[^>]*\bid="family-line"[^>]*>[\s\S]*?<\/p>/g, '<p class="sheet-note" id="family-line" hidden></p>')
		.replace(/<a\b[^>]*\bid="about-coffee"[^>]*>[\s\S]*?<\/a>/g, '<a id="about-coffee" hidden></a>')
		.replace(
			/<p\b[^>]*\bid="about-pro"[^>]*>[\s\S]*?<\/p>/g,
			'<p id="about-pro">Opus Converter is free. Conversion happens locally. Saved or shared media goes only to the destination you choose.</p>'
		)
		.replace(
			/<p\b[^>]*\bid="about-diagnostics"[^>]*>[\s\S]*?<\/p>/g,
			'<p id="about-diagnostics">Nothing is uploaded automatically.</p>'
		)
		.replace(
			/<p>The Android host also uses AndroidX[\s\S]*?<\/p>\s*<details><summary>AndroidX and Kotlin[^<]*<\/summary>[\s\S]*?<\/details>/gi,
			''
		);
}

function extractOpusConfigWords(htmlText) {
	const match = /<script\b[^>]*\bid="config-source"[^>]*>([\s\S]*?)<\/script>/i.exec(htmlText);
	if (!match) return [];
	const sandbox = {};
	sandbox.globalThis = sandbox;
	try {
		vm.runInNewContext(match[1], sandbox, { filename: 'Opus.html#config-source' });
	} catch {
		return [];
	}
	const cfg = sandbox.OpusConfig;
	if (!cfg || typeof cfg.buildControls !== 'function') return [];

	const items = [];
	const seen = new Set();
	const push = (role, value) => {
		const text = normalizeDisplayText(String(value || ''));
		if (!text || !/[A-Za-z]/.test(text)) return;
		const key = `${role}\u0000${text}`;
		if (seen.has(key)) return;
		seen.add(key);
		items.push({ role, text });
	};

	const reg = cfg.buildControls({ host: 'ios' });
	for (const group of reg.groups || []) push('control group', group.label);
	for (const ctrl of reg.controls || []) {
		push('control label', ctrl.label);
		if (ctrl.placeholder) push('placeholder', ctrl.placeholder);
		if (ctrl.hint) push('hint', ctrl.hint);
	}
	for (const [optGroup, list] of Object.entries(reg.options || {})) {
		if (!Array.isArray(list)) continue;
		for (const opt of list) {
			if (opt?.label) push(`option (${optGroup})`, opt.label);
		}
	}
	for (const spec of cfg.METADATA_SPECS || []) {
		if (spec?.label) push('metadata field', spec.label);
		if (spec?.placeholder) push('metadata placeholder', spec.placeholder);
	}
	for (const step of cfg.TRIM_STEP_SPECS || []) {
		if (step?.label) push('trim step', step.label);
	}
	return items;
}

function extractJxlTrimWebWords() {
	const sections = [];

	const trimMjs = readFromDiskOrGit(
		[join(repoRoot, 'ios-jpegxl', 'JPEGXL', 'EngineWeb', 'trim.mjs')],
		'repo/ios-jpegxl/JPEGXL/EngineWeb/trim.mjs'
	);
	if (trimMjs) {
		const items = [];
		const prefixM = /prefix:\s*'([^']+)'/.exec(trimMjs.text);
		const labelM = /label:\s*'([^']+)'/.exec(trimMjs.text);
		if (prefixM && labelM) {
			items.push({ role: 'credit', text: normalizeDisplayText(prefixM[1] + labelM[1]) });
		}
		const errM = /message:\s*error\?\.message\s*\|\|\s*'([^']+)'/.exec(trimMjs.text);
		if (errM) items.push({ role: 'error', text: errM[1] });
		if (items.length) sections.push({ title: 'JPEGXL/EngineWeb/trim.mjs', source: trimMjs.source, items });
	}

	const videoTrim = readFromDiskOrGit(
		[
			join(repoRoot, 'ios-jpegxl', 'JPEGXL', 'EngineWeb', 'vendor', 'video-trim.mjs'),
			join(repoRoot, 'family', 'video-trim.mjs'),
		],
		'repo/family/video-trim.mjs'
	);
	if (videoTrim) {
		const items = [];
		const seen = new Set();
		const push = (role, text) => {
			const cleaned = normalizeDisplayText(text);
			if (!cleaned || !/[A-Za-z]/.test(cleaned)) return;
			const key = `${role}\u0000${cleaned}`;
			if (seen.has(key)) return;
			seen.add(key);
			items.push({ role, text: cleaned });
		};

		for (const tmplMatch of videoTrim.text.matchAll(/export const (VIDEO_[A-Z_]+_HTML)\s*=\s*`([\s\S]*?)`;/g)) {
			for (const entry of extractVisibleHtmlStrings(tmplMatch[2])) {
				push(entry.role, entry.text);
			}
		}
		const stepsM = /VIDEO_TRIM_STEP_LABELS\s*=\s*Object\.freeze\(\[([^\]]+)\]\)/.exec(videoTrim.text);
		if (stepsM) {
			for (const m of stepsM[1].matchAll(/'([^']+)'/g)) push('step label', m[1]);
		}
		for (const m of videoTrim.text.matchAll(/(?:textContent|ariaLabel|setAttribute\('aria-label',)\s*=?\s*'([^']+)'/g)) {
			push('dynamic UI text', m[1]);
		}
		for (const m of videoTrim.text.matchAll(/showError\('([^']+)'\)|errorNote\.textContent\s*=\s*'([^']+)'/g)) {
			push('error', m[1] || m[2]);
		}
		if (items.length) {
			sections.push({ title: 'JPEGXL/EngineWeb/vendor/video-trim.mjs (shared Video Trim sheet)', source: videoTrim.source, items });
		}
	}
	return sections;
}

function extractWatercolorBridgedVocabulary() {
	const sections = [];

	const readNames = (relGitPath, regex, role) => {
		const doc = readFromDiskOrGit([join(workspaceRoot, relGitPath)], relGitPath);
		if (!doc) return null;
		const items = [];
		const seen = new Set();
		for (const m of doc.text.matchAll(regex)) {
			const val = normalizeDisplayText(m[1]);
			if (val && !seen.has(val)) {
				seen.add(val);
				items.push({ role, text: val });
			}
		}
		return items.length ? { source: doc.source, items } : null;
	};

	const pigments = readNames('repo/draw/water-pigments.mjs', /\bname:\s*"([^"]+)"/g, 'pigment');
	if (pigments) sections.push({ title: 'Bridged Watercolor Pigments (draw/water-pigments.mjs)', ...pigments });

	const brushes = readNames('repo/draw/water-materials.mjs', /\[\s*'[^']+'\s*,\s*'([^']+)'\s*,/g, 'brush');
	if (brushes) sections.push({ title: 'Bridged Watercolor Brushes (draw/water-materials.mjs)', ...brushes });

	const papers = readNames('repo/draw/paper-field.mjs', /\bname:\s*'([^']+)'/g, 'paper');
	if (papers) sections.push({ title: 'Bridged Watercolor Papers (draw/paper-field.mjs)', ...papers });

	const waterDataDoc = readFromDiskOrGit([join(repoRoot, 'draw', 'water-data.mjs')], 'repo/draw/water-data.mjs');
	if (waterDataDoc) {
		const items = [];
		const seen = new Set();
		const push = (role, raw) => {
			const val = normalizeDisplayText(raw);
			if (val && !seen.has(`${role}\0${val}`)) {
				seen.add(`${role}\0${val}`);
				items.push({ role, text: val });
			}
		};
		const strBlock = /WATER_STRENGTHS\s*=\s*freeze\(\[([\s\S]*?)\]\);/.exec(waterDataDoc.text);
		if (strBlock) {
			for (const m of strBlock[1].matchAll(/\bname:\s*'([^']+)'/g)) push('strength', m[1]);
		}
		const toolBlock = /WATER_TOOLS\s*=\s*freeze\(\[([\s\S]*?)\]\);/.exec(waterDataDoc.text);
		if (toolBlock) {
			for (const m of toolBlock[1].matchAll(/\bname:\s*'([^']+)'\s*,\s*description:\s*'([^']+)'/g)) {
				push('water tool', m[1]);
				push('water tool description', m[2]);
			}
		}
		if (items.length) {
			sections.push({ title: 'Bridged Watercolor Strengths & Tools (draw/water-data.mjs)', source: waterDataDoc.source, items });
		}
	}

	return sections;
}


function escapeMd(text) {
	return text.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

function generateReport(appKey) {
	const spec = APP_SPECS[appKey];
	const infoEntries = extractProjectYmlInfo(spec.dir);
	const swiftFiles = collectSwiftFiles(spec.dir, spec.swiftRoots);

	const intentPaths = new Set(spec.intentsFiles.map((f) => join(spec.dir, f)));
	const intentGroups = [];
	const swiftGroups = [];

	for (const fullPath of swiftFiles) {
		const relPath = relative(spec.dir, fullPath);
		const source = readFileSync(fullPath, 'utf8');
		const words = extractSwiftWords(source, relPath);
		if (words.length === 0) continue;
		if (intentPaths.has(fullPath)) {
			intentGroups.push({ relPath, words });
		} else {
			swiftGroups.push({ relPath, words });
		}
	}

	const webSections = [];
	for (const htmlSpec of spec.stagedHtml) {
		const doc = readFromDiskOrGit(htmlSpec.diskCandidates, htmlSpec.gitPath);
		if (!doc) {
			webSections.push({
				title: htmlSpec.label,
				source: 'not present on disk or in git HEAD',
				items: [],
			});
			continue;
		}
		if (htmlSpec.kind === 'opus-html') {
			const adapted = doc.isStaged ? doc.text : stripOpusCanonicalForIos(doc.text);
			webSections.push({
				title: `${htmlSpec.label} (HTML visible text)`,
				source: doc.source,
				items: extractVisibleHtmlStrings(adapted),
			});
			const cfgItems = extractOpusConfigWords(adapted);
			if (cfgItems.length) {
				webSections.push({
					title: `${htmlSpec.label} (bridged control registry config-source)`,
					source: doc.source,
					items: cfgItems,
				});
			}
		} else {
			webSections.push({
				title: htmlSpec.label,
				source: doc.source,
				items: extractVisibleHtmlStrings(doc.text),
			});
		}
	}

	if (appKey === 'jpegxl') {
		webSections.push(...extractJxlTrimWebWords());
	} else if (appKey === 'watercolor') {
		webSections.push(...extractWatercolorBridgedVocabulary());
	}

	const totalSwiftWords = swiftGroups.reduce((sum, g) => sum + g.words.length, 0);
	const totalIntentWords = intentGroups.reduce((sum, g) => sum + g.words.length, 0);
	const totalWebWords = webSections.reduce((sum, s) => sum + s.items.length, 0);

	const out = [];
	out.push(`# Visible Words — ${spec.displayName} (iOS)`);
	out.push('');
	out.push(`Generated by \`node repo/tools/ios-words.mjs ${spec.id}\` from \`${relative(workspaceRoot, spec.dir)}\`.`);
	out.push('');
	out.push(`- Info.plist / project.yml strings: ${infoEntries.length}`);
	out.push(`- App Shortcuts & Intents strings: ${totalIntentWords}`);
	out.push(`- Swift views, extensions & model strings: ${totalSwiftWords} across ${swiftGroups.length} files`);
	out.push(`- Staged HTML & bridged web UI strings: ${totalWebWords}`);
	out.push('');

	out.push('## 1. Info.plist (Display Name, Purpose Strings & File Types)');
	out.push('');
	if (infoEntries.length === 0) {
		out.push('_None found._');
		out.push('');
	} else {
		const byTarget = new Map();
		for (const e of infoEntries) {
			if (!byTarget.has(e.target)) byTarget.set(e.target, []);
			byTarget.get(e.target).push(e);
		}
		for (const [target, list] of byTarget) {
			out.push(`### Target: \`${target}\` (\`project.yml\`)`);
			out.push('');
			for (const item of list) {
				out.push(`- \`${item.key}\` (L${item.line}): ${escapeMd(item.value)}`);
			}
			out.push('');
		}
	}

	out.push('## 2. App Shortcuts & App Intents');
	out.push('');
	if (intentGroups.length === 0) {
		out.push('_None found._');
		out.push('');
	} else {
		for (const group of intentGroups) {
			out.push(`### \`${group.relPath}\``);
			out.push('');
			const byScope = new Map();
			for (const w of group.words) {
				if (!byScope.has(w.scope)) byScope.set(w.scope, []);
				byScope.get(w.scope).push(w);
			}
			for (const [scope, list] of byScope) {
				out.push(`#### \`${scope}\``);
				out.push('');
				for (const item of list) {
					out.push(`- [${item.role}] (L${item.line}): ${escapeMd(item.text)}`);
				}
				out.push('');
			}
		}
	}

	out.push('## 3. Swift Views, Controllers, Extensions & Models');
	out.push('');
	for (const group of swiftGroups) {
		out.push(`### \`${group.relPath}\``);
		out.push('');
		const byScope = new Map();
		for (const w of group.words) {
			if (!byScope.has(w.scope)) byScope.set(w.scope, []);
			byScope.get(w.scope).push(w);
		}
		for (const [scope, list] of byScope) {
			out.push(`#### \`${scope}\``);
			out.push('');
			for (const item of list) {
				out.push(`- [${item.role}] (L${item.line}): ${escapeMd(item.text)}`);
			}
			out.push('');
		}
	}

	out.push('## 4. Staged HTML & Bridged Web UI');
	out.push('');
	for (const sec of webSections) {
		out.push(`### ${sec.title}`);
		out.push('');
		out.push(`_Source: ${sec.source}_`);
		out.push('');
		if (sec.items.length === 0) {
			out.push('_No visible text found._');
			out.push('');
		} else {
			for (const item of sec.items) {
				out.push(`- [${item.role}]: ${escapeMd(item.text)}`);
			}
			out.push('');
		}
	}

	return out.join('\n');
}

function main(argv) {
	const rawArg = (argv[0] || '').trim().toLowerCase();
	const appKey = APP_ALIASES[rawArg];
	if (!appKey) {
		process.stderr.write(
			'Usage: node repo/tools/ios-words.mjs <watercolor|opus-converter|jpegxl>\n'
		);
		process.exit(1);
	}
	process.stdout.write(generateReport(appKey));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	main(process.argv.slice(2));
}

export { generateReport, extractSwiftWords, extractProjectYmlInfo, extractVisibleHtmlStrings };
