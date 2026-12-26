import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const read = (name) => JSON.parse(readFileSync(join(here, name), 'utf8'));
const catalog = read('Shared/Localizable.xcstrings');
const swift = ['JPEGXL', 'Shared', 'JPEGXLShareExtension'].flatMap((folder) =>
	readdirSync(join(here, folder), { recursive: true }).filter((name) => name.endsWith('.swift') && !/Harness/.test(name)).map((name) => join(here, folder, name)));

function literal(text, at) {
	let i = at + 1, key = '';
	while (text[i] !== '"') {
		if (text[i] === '\\' && text[i + 1] === '(') {
			let depth = 1;
			i += 2;
			while (depth) {
				if (text[i] === '"') { i = literal(text, i).end; continue; }
				depth += (text[i] === '(') - (text[i] === ')');
				i += 1;
			}
			key += '%';
		} else if (text.startsWith('\\u{', i)) {
			const end = text.indexOf('}', i);
			key += String.fromCodePoint(Number.parseInt(text.slice(i + 3, end), 16));
			i = end + 1;
		} else if (text[i] === '\\') {
			key += { n: '\n', '"': '"', '\\': '\\' }[text[i + 1]] ?? text[i + 1];
			i += 2;
		} else {
			key += text[i];
			i += 1;
		}
	}
	return { end: i + 1, key };
}
const bare = (key) => key.replace(/%(?:\d+\$)?(?:@|lld)/g, '%').replaceAll('%%', '%');

test('every text a person reads is in the string catalog', () => {
	const known = new Set(Object.keys(catalog.strings).map(bare));
	const missing = [];
	for (const file of swift) {
		const text = readFileSync(file, 'utf8');
		for (const start of text.matchAll(/(?:String\(localized: |\bplain: |\b(?:Text|Button|Label|Toggle|Picker|Section|TextField|Menu|LabeledContent)\(|\.(?:accessibilityLabel|accessibilityHint|navigationTitle|alert)\()"/g)) {
			if (text.slice(text.lastIndexOf('\n', start.index) + 1, start.index).includes('//')) continue;
			const { key } = literal(text, start.index + start[0].length - 1);
			if (key && !known.has(key)) missing.push(`${file.slice(here.length + 1)}: ${key}`);
		}
	}
	assert.deepEqual(missing, []);
});

test('no English text stands beside a value where it would not be put into another language', () => {
	const found = [];
	for (const file of swift) {
		readFileSync(file, 'utf8').split('\n').forEach((line, at) => {
			const shown = /(?:\b(?:Text|Label|Button)|\.(?:accessibilityLabel|accessibilityHint|accessibilityValue|navigationTitle))\(/.test(line);
			if (shown && /\? "[^"]*[A-Za-z]{3}[^"]*" : (?!["(])|\?\? "[^"]*[A-Za-z]{3}/.test(line) && !/systemImage/.test(line)) found.push(`${file.slice(here.length + 1)}:${at + 1} ${line.trim()}`);
		});
	}
	assert.deepEqual(found, []);
});

test('a translated text holds the same values as the English one', () => {
	const values = (text) => [...text.matchAll(/%(?:(\d+)\$)?(@|lld|#@\w+@|arg)/g)].map((m) => m[2]).sort().join(' ');
	for (const name of ['Shared/Localizable.xcstrings', 'JPEGXL/InfoPlist.xcstrings', 'JPEGXLShareExtension/InfoPlist.xcstrings']) {
		const { sourceLanguage, strings } = read(name);
		assert.equal(sourceLanguage, 'en');
		for (const [key, { localizations = {} }] of Object.entries(strings)) {
			for (const [language, { stringUnit }] of Object.entries(localizations)) {
				if (language === 'en' || !stringUnit) continue;
				assert.equal(values(stringUnit.value), values(key), `${name} ${language}: ${key}`);
				assert.ok(stringUnit.value.trim(), `${name} ${language}: ${key} is empty`);
			}
		}
	}
});
