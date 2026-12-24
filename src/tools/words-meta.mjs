// SPDX-License-Identifier: AGPL-3.0-only
export const wordsMeta = files => '<meta name="rapier-words" content="' + files.map(file => [file, file.opening].filter(Boolean).map((row, index) => (index ? '' : file.language + ' ') + row.name + ' ' + row.integrity).join(' ')).join(', ') + '">\n';
export function namedWords(page) {
	const content = /<meta name="rapier-words" content="([^"]*)">/.exec(page)?.[1] || '';
	return content.split(',').filter(Boolean).flatMap(row => { const [language, ...rest] = row.trim().split(' '); return rest.flatMap((file, index) => index % 2 ? [] : [{language, file, integrity: rest[index + 1]}]); });
}
