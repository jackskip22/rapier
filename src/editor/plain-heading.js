// SPDX-License-Identifier: AGPL-3.0-only
const _RAPIER_PLAIN_HEADING = /^(#{1,6}) ([\p{L}\p{N}]+(?: [\p{L}\p{N}]+)*)[\r\n]*$/u;

function _rapierPlainHeadingPoint(block, raw) {
	const found = block.type === 'heading' ? _RAPIER_PLAIN_HEADING.exec(raw) : null;
	if (!found) return null;
	const level = found[1].length, text = found[2];
	return {tag: 'h' + level, level, direct: true, base: _rapierHeadingSlugBase(text), title: text.slice(0, 100),
		textIntegrity: _rapierTextIntegrity(text), originalId: '', id: '', originalName: null, name: null,
		item: false, ref: false, label: null, originalHref: null, href: null, roles: 0, text};
}
