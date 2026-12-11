// SPDX-License-Identifier: AGPL-3.0-only
function _rapierOutlineHeadingLevel(raw) {
	const text = String(raw || '');
	const atx = /^ {0,3}(#{1,6})(?:[ \t]|$)/.exec(text);
	if (atx) return atx[1].length;
	const firstBreak = text.indexOf('\n');
	if (firstBreak < 0) return 0;
	const rule = text.slice(text.lastIndexOf('\n') + 1);
	if (!text.slice(0, firstBreak).trim() || !/^ {0,3}(?:=+|-+)[ \t]*$/.test(rule)) return 0;
	return rule.trim().charAt(0) === '=' ? 1 : 2;
}

function _rapierOutlineTrimmedEnd(text, start, stop) {
	let end = Math.max(start, Math.min(Number(stop), text.length));
	while (end > start && /[ \t\r\n]/.test(text.charAt(end - 1))) end -= 1;
	return end;
}

function _rapierSourcePassagesOf(text) {
	const passages = [];
	let fence = '';
	let start = -1;
	let lineStart = 0;
	const flush = stop => {
		if (start < 0) return;
		const end = _rapierOutlineTrimmedEnd(text, start, stop);
		const raw = text.slice(start, end);
		if (raw) passages.push({ blockId: null, raw, level: _rapierOutlineHeadingLevel(raw), start });
		start = -1;
	};
	while (lineStart <= text.length) {
		const nextBreak = text.indexOf('\n', lineStart);
		const line = text.slice(lineStart, nextBreak < 0 ? text.length : nextBreak);
		const fenceMark = /^ {0,3}(`{3,}|~{3,})/.exec(line);
		if (fence) {
			if (fenceMark && fenceMark[1].charAt(0) === fence.charAt(0) &&
					fenceMark[1].length >= fence.length && !line.slice(fenceMark[0].length).trim()) fence = '';
		} else if (fenceMark) {
			if (start < 0) start = lineStart;
			fence = fenceMark[1];
		} else if (!line.trim()) {
			flush(lineStart);
		} else if (start < 0) {
			start = lineStart;
		}
		if (nextBreak < 0) break;
		lineStart = nextBreak + 1;
	}
	flush(text.length);
	return passages;
}

function _rapierScanSourceHeadings(text, limit) {
	const passages = _rapierSourcePassagesOf(String(text || ''));
	const cap = Math.max(0, Number(limit) || 0);
	let total = 0;
	const kept = [];
	for (const passage of passages) {
		if (!passage.level) continue;
		total += 1;
		if (kept.length < cap) kept.push(passage);
	}
	const buffer = new Int32Array(kept.length * 3);
	for (let index = 0; index < kept.length; index++) {
		const passage = kept[index];
		buffer[index * 3] = passage.start;
		buffer[index * 3 + 1] = passage.start + passage.raw.length;
		buffer[index * 3 + 2] = passage.level;
	}
	return { buffer: buffer.buffer, total };
}

export {
	_rapierOutlineHeadingLevel,
	_rapierOutlineTrimmedEnd,
	_rapierSourcePassagesOf,
	_rapierScanSourceHeadings
};
