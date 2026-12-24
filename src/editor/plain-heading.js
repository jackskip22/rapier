// SPDX-License-Identifier: AGPL-3.0-only
const _RAPIER_PLAIN_HEADING = /^(#{1,6}) ([\p{L}\p{N}]+(?: [\p{L}\p{N}]+)*)[\r\n]*$/u;

function _rapierPlainHeadingPoint(block, raw) {
	const found = block.type === 'heading' ? _RAPIER_PLAIN_HEADING.exec(raw) : null;
	if (!found) return null;
	const level = found[1].length, text = found[2];
	return {tag: 'h' + level, level, direct: true, base: _rapierHeadingSlugBase(text), plain: _rapierHeadingSlugBase(text, true), title: text.slice(0, 100),
		textIntegrity: _rapierTextIntegrity(text), originalId: '', id: '', originalName: null, name: null,
		item: false, ref: false, label: null, originalHref: null, href: null, roles: 0, text};
}

const _rapierHashWords = words => words.replace(/^([^\n]*[ \t])?(#+[ \t]*)(?=\n|$)/, '$1\\$2');
const _rapierHeadingLine = (level, words) => '#'.repeat(level) + ' ' + _rapierHashWords(words.replace(/[ \t]*\n+[ \t]*/g, ' '));
function _rapierHashesTypedOn(source, edited) {
	const ended = /^( {0,3}#{1,6} (?:.*[ \t])?)\\#+[ \t]*$/.exec(source), at = ended?.[1].length;
	return ended && edited.startsWith(ended[1] + '\\#') && !/^#+[ \t]*(?:\n|$)/.test(edited.slice(at + 1)) ? ended[1] + edited.slice(at + 1) : edited;
}
