// SPDX-License-Identifier: AGPL-3.0-only
import {readFileSync} from 'node:fs';

export const LANGUAGES = Object.freeze({
	ko: {folder: 'korean', css: 'korean.css', page: {lang: 'ko', family: 'Rapier Korean', weight: '400 600', range: 'U+AC00-D7A3'}},
	ja: {folder: 'japanese', css: 'japanese.css', page: {lang: 'ja', family: 'Rapier Japanese', weight: '400 600', range: 'U+2E80-9FFF,U+F900-FAFF,U+FF00-FFEF'}},
	zh: {folder: 'chinese', css: 'chinese.css', page: {lang: 'zh', family: 'Rapier Chinese', weight: '400 600', range: 'U+2E80-9FFF'}},
	ru: {folder: 'russian', css: 'russian.css', page: {lang: 'ru', family: 'Rapier Russian', weight: '400 600', range: 'U+400-45F'}},
});
const read = (name, language = 'ko') => readFileSync(new URL('../jxl/' + LANGUAGES[language].folder + '/' + name, import.meta.url), 'utf8');
export const koreanWords = (language = 'ko') => JSON.parse(read('words.json', language));
export const KOREAN_FONTS = Object.freeze(['hangul.woff2']);
export function koreanScript(fonts, groups, table = koreanWords(), language = 'ko') {
	const words = Object.assign({}, ...groups.map(group => table[group]));
	const css = read(LANGUAGES[language].css, language).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\s*\n\s*/g, '')
		.replace(/url\((headline(?:-\d+)?\.woff2)\)/g, (_, name) => 'url(data:font/woff2;base64,' + readFileSync(new URL('../jxl/' + LANGUAGES[language].folder + '/' + name, import.meta.url)).toString('base64') + ')');
	const js = read('korean.js').replace(/^\s*(?:\/\/.*)?\n/gm, '').replace('KOREAN_WORDS', () => JSON.stringify(words)).replace('KOREAN_CSS', () => JSON.stringify(css)).replace('KOREAN_FONTS', () => JSON.stringify(fonts)).replace('KOREAN_LANGUAGE', () => JSON.stringify(LANGUAGES[language].page));
	return js;
}
