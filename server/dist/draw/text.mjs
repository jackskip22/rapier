// SPDX-License-Identifier: AGPL-3.0-only
import { fontAdvance, fontFamily, fontMetrics } from './font.mjs';
import { SANS_STACK } from '../spec/md-marks.mjs';
import { houseFace, houseFont, keepHouseGlyph } from './house.mjs';
import { PAPER_OCTAVES } from './grain.mjs';
import { advanceFontBytes } from './letter-font.mjs';
import { keepLetterGlyph, letterGlyph, letterSet, letterSetHeld } from './letters.mjs';
import { measuredLines } from '../layout/line-plan.mjs';

const DRAW_TEXT_MAX = 4096;
const number = n => typeof n === 'number' && Number.isFinite(n);
const fmt = n => String(Math.round(n * 1000) / 1000);
const fmt6 = n => String(Math.round(n * 1e6) / 1e6);
const escape = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const box = (x, y, w, h) => ({ minX: x, minY: y, maxX: x + w, maxY: y + h, w, h });
const clamp = (n, a, b) => Math.max(a, Math.min(b, n));
const MONO_FIGURES = ["M300 8Q256 8 216-5Q176-18 144-45Q112-72 89-115Q66-158 53-218Q40-277 40-355Q40-433 53-492Q66-552 89-595Q112-638 144-665Q176-692 216-705Q256-718 300-718Q344-718 384-705Q424-692 456-665Q488-638 511-595Q534-552 547-492Q560-433 560-355Q560-277 547-218Q534-158 511-115Q488-72 456-45Q424-18 384-5Q344 8 300 8ZM300-641Q268-641 241-632Q213-622 190-602Q168-582 151-548Q135-515 126-467Q117-420 117-355Q117-290 126-243Q135-195 151-162Q168-128 190-108Q213-88 241-78Q268-69 300-69Q332-69 359-78Q387-88 410-108Q432-128 449-162Q465-195 474-243Q483-290 483-355Q483-420 474-467Q465-515 449-548Q432-582 410-602Q387-622 359-632Q332-641 300-641ZM300-533L372-414L300-177L228-414Z","M284-710L360-710L360 0L284 0ZM88-77L544-77L544 0L88 0ZM88-607L322-607L322-530L88-530ZM284-710L284-607L172-607Q206-607 228-612Q249-616 261-628Q274-639 278-659Q284-679 284-710Z","M80-528Q80-570 96-606Q112-640 141-666Q170-691 210-704Q250-718 300-718Q350-718 390-704Q430-691 459-666Q488-640 504-606Q520-570 520-528L442-528Q442-554 432-574Q422-595 403-610Q384-625 358-633Q332-641 300-641Q268-641 242-633Q216-625 197-610Q178-595 168-574Q158-554 158-528L158-502L80-502ZM307-269Q289-259 269-247Q250-236 230-222Q210-208 193-193Q176-177 162-159Q148-141 141-120Q133-100 133-76L56-76Q56-108 65-136Q74-164 89-188Q104-212 125-233Q146-254 169-272Q193-290 218-306Q244-322 269-336Q286-346 306-358Q326-370 346-383Q365-396 382-412Q400-428 414-446Q427-464 435-485Q442-506 442-529L520-529Q520-496 511-468Q502-440 486-416Q471-392 450-372Q430-350 406-332Q382-314 357-299Q332-283 307-269ZM56-77L544-77L544 0L56 0Z","M300-718Q350-718 390-704Q430-691 459-666Q488-640 504-606Q520-570 520-528Q520-485 504-450Q488-415 459-390Q430-365 390-351Q350-338 300-338L300-414Q332-414 358-423Q384-431 403-446Q422-460 432-482Q442-502 442-528Q442-554 432-574Q422-595 403-610Q384-625 358-633Q332-641 300-641Q272-641 248-634Q224-628 206-616Q187-604 175-588Q164-571 160-550L82-550Q86-588 103-619Q120-650 149-672Q178-694 216-706Q254-718 300-718ZM544-204Q544-166 533-133Q522-100 500-74Q479-48 449-30Q419-12 382-2Q344 8 300 8Q252 8 211-4Q170-16 139-38Q108-60 88-90Q68-122 60-160L140-160Q150-132 172-112Q194-91 227-80Q260-69 300-69Q338-69 368-78Q399-88 421-106Q443-124 455-148Q467-173 467-204Q467-234 455-258Q443-283 421-301Q399-318 368-328Q338-338 300-338L300-414Q344-414 382-405Q419-395 449-377Q479-358 500-332Q522-306 533-274Q544-242 544-204ZM241-414L301-414L301-338L241-338Z","M381-710L458-710L458 0L381 0ZM56-237L544-237L544-160L56-160ZM160-236L56-236Q104-290 149-346Q194-402 234-460Q274-519 309-581Q344-644 374-710L458-710Q430-646 397-584Q364-522 327-461Q290-401 248-344Q206-288 160-236Z","M140-164Q152-135 175-114Q198-92 229-80Q261-69 300-69Q338-69 370-80Q401-92 423-113Q446-134 458-164Q470-194 470-230Q470-266 458-296Q446-326 423-347Q401-368 370-380Q338-391 300-391Q261-391 229-380Q198-368 175-346Q152-325 140-296L68-324Q80-358 102-384Q124-411 154-430Q184-448 221-458Q258-468 300-468Q344-468 382-457Q420-446 451-425Q482-404 503-375Q524-346 536-310Q547-273 547-230Q547-187 536-150Q524-114 503-85Q482-56 451-35Q420-14 382-3Q344 8 300 8Q258 8 221-2Q184-12 154-30Q124-49 102-76Q80-102 68-136ZM87-710L164-710L140-296L65-326ZM87-710L498-710L498-633L87-633Z","M300-468Q344-468 382-457Q419-446 449-425Q479-404 500-375Q522-346 533-310Q544-273 544-230Q544-187 533-150Q522-114 500-85Q479-56 449-35Q419-14 382-3Q344 8 300 8Q256 8 218-3Q181-14 151-35Q121-56 100-85Q78-114 67-150Q56-187 56-230Q56-266 64-297Q72-328 86-355Q102-382 123-402Q144-424 172-438Q199-452 231-460Q264-468 300-468ZM300-69Q338-69 368-80Q399-92 421-113Q443-134 455-164Q467-194 467-230Q467-266 455-296Q443-326 421-347Q399-368 368-380Q338-391 300-391Q262-391 232-380Q201-368 179-347Q157-326 145-296Q133-266 133-230Q133-194 145-164Q157-134 179-113Q201-92 232-80Q262-69 300-69ZM56-480Q56-523 67-560Q78-596 100-625Q121-654 151-675Q181-696 218-707Q256-718 300-718Q346-718 384-706Q422-694 453-672Q484-650 504-620Q526-588 536-550L454-550Q441-578 419-598Q397-619 367-630Q336-641 300-641Q262-641 232-630Q201-618 179-597Q157-576 145-546Q133-516 133-480L133-230L56-230Z","M56-710L544-710L544-633L56-633ZM281 0L202 0Q219-83 243-166Q266-248 298-329Q329-410 368-486Q406-563 452-634L544-634Q480-536 430-434Q378-331 341-223Q304-115 281 0Z","M300-338Q272-338 244-344Q217-350 192-361Q166-372 145-389Q124-406 108-428Q92-450 84-475Q75-501 75-531Q75-574 91-608Q107-642 137-667Q166-692 208-705Q250-718 300-718Q350-718 392-705Q434-692 463-667Q493-642 509-608Q525-574 525-531Q525-501 516-475Q508-450 492-428Q476-406 455-389Q434-372 408-361Q383-350 356-344Q328-338 300-338ZM300-641Q266-641 239-634Q212-626 192-612Q173-598 162-577Q152-557 152-531Q152-504 162-482Q173-461 192-446Q212-430 239-422Q266-414 300-414Q334-414 361-422Q388-430 408-446Q427-461 438-482Q448-504 448-531Q448-557 438-577Q427-598 408-612Q388-626 361-634Q334-641 300-641ZM300 8Q254 8 216-2Q176-11 146-29Q114-47 92-72Q70-98 59-130Q47-162 47-199Q47-232 57-262Q66-290 84-314Q102-338 126-357Q150-376 178-388Q206-402 238-408Q268-414 300-414Q332-414 362-408Q394-402 422-388Q450-376 474-357Q498-338 516-314Q534-290 543-262Q553-232 553-199Q553-162 541-130Q530-98 508-72Q486-47 454-29Q424-11 384-2Q346 8 300 8ZM300-338Q260-338 228-328Q196-318 172-300Q149-282 136-257Q124-232 124-199Q124-169 136-145Q149-120 172-104Q196-87 228-78Q260-69 300-69Q340-69 372-78Q404-87 428-104Q451-120 464-145Q476-169 476-199Q476-232 464-257Q451-282 428-300Q404-318 372-328Q340-338 300-338Z","M300-242Q256-242 218-253Q181-264 151-285Q121-306 100-335Q78-364 67-400Q56-437 56-480Q56-523 67-560Q78-596 100-625Q121-654 151-675Q181-696 218-707Q256-718 300-718Q344-718 382-707Q419-696 449-675Q479-654 500-625Q522-596 533-560Q544-523 544-480Q544-444 536-413Q528-382 514-355Q498-328 477-308Q456-286 428-272Q401-258 369-250Q336-242 300-242ZM300-641Q262-641 232-630Q201-618 179-597Q157-576 145-546Q133-516 133-480Q133-444 145-414Q157-384 179-363Q201-342 232-330Q262-319 300-319Q338-319 368-330Q399-342 421-363Q443-384 455-414Q467-444 467-480Q467-516 455-546Q443-576 421-597Q399-618 368-630Q338-641 300-641ZM544-230Q544-187 533-150Q522-114 500-85Q479-56 449-35Q419-14 382-3Q344 8 300 8Q254 8 216-4Q178-16 147-38Q116-60 96-90Q74-122 64-160L146-160Q159-132 181-112Q203-91 233-80Q264-69 300-69Q338-69 368-80Q399-92 421-113Q443-134 455-164Q467-194 467-230L467-480L544-480Z"];
const glyphFmt = n => String(Math.round(n * 100) / 100);
const monoFigures = (digits, x, baseline, size) => digits.split('').map((digit, i) => MONO_FIGURES[digit].replace(/(-?\d+) (-?\d+)|(-?\d+)(-?\d+)/g, (all, a, b, c, d) => glyphFmt(x + (i * 600 + +(a ?? c)) * size / 1000) + ' ' + glyphFmt(baseline + +(b ?? d) * size / 1000))).join('');
const textLimit = () => { throw Object.assign(new Error('Drawing text exceeds the geometry limit'), { code: 'drawing_geometry_limit' }); };

function admitText(raw, kind) {
	const out = {};
	if (raw.textWrap != null) { if (raw.textWrap !== 'balance') return null; out.textWrap = raw.textWrap; }
	if (raw.label != null) {
		if (typeof raw.label !== 'string' || raw.label.length > DRAW_TEXT_MAX || /[\ud800-\udfff\ufffe\uffff]/u.test(raw.label)) return null;
		const value = raw.label.replace(/\r\n?/g, '\n').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, ' ');
		if (value) out.label = value;
	}
	for (const [key, min, max] of [['textSize', 6, 512], ['lineHeight', 1, 2.5], ['letterSpacing', -.2, .6], ['labelWidth', 6, 65536], ['labelPos', 0, 1]]) {
		if (raw[key] == null) continue;
		if (!number(raw[key]) || raw[key] < min || raw[key] > max) return null;
		out[key] = raw[key];
	}
	for (const [key, values] of [['labelAlign', ['start', 'middle', 'end']], ['labelVAlign', ['top', 'middle', 'bottom']]]) {
		if (raw[key] == null) continue;
		if (!values.includes(raw[key])) return null;
		if (raw[key] !== (key === 'labelAlign' && kind === 'text' ? 'start' : 'middle')) out[key] = raw[key];
	}
	if (raw.textFont != null) {
		if (typeof raw.textFont !== 'string' || !/^(?:sans|serif|mono|f[0-9a-f]{24}|letters:[a-z][a-z0-9-]{0,31})$/.test(raw.textFont)) return null;
		if (raw.textFont !== 'sans') out.textFont = raw.textFont;
	}
	if (raw.labelBeside && (!['arrow', 'line'].includes(kind) || raw.route !== 'auto')) return null;
	for (const key of ['textBold', 'textItalic', 'textUnderline', 'labelBeside']) {
		if (raw[key] != null && typeof raw[key] !== 'boolean') return null;
		if (raw[key]) out[key] = true;
	}
	if (raw.wordSpacing != null) {
		if (!number(raw.wordSpacing) || raw.wordSpacing < -.2 || raw.wordSpacing > 1) return null;
		out.wordSpacing = raw.wordSpacing;
	}
	for (const [key, values] of [['textCase', ['upper', 'lower', 'small']], ['textFigures', ['oldstyle', 'lining', 'tabular']], ['textEffect', ['pressed', 'garden']]]) {
		if (raw[key] == null) continue;
		if (!values.includes(raw[key]) || key === 'textEffect' && kind !== 'text') return null;
		out[key] = raw[key];
	}
	if (raw.textEffectSeed != null) {
		if (kind !== 'text' || !Number.isInteger(raw.textEffectSeed) || raw.textEffectSeed < 0 || raw.textEffectSeed > GARDEN_SEED_MAX) return null;
		out.textEffectSeed = raw.textEffectSeed;
	}
	for (const key of ['effectFlower', 'effectStem']) {
		if (raw[key] == null) continue;
		if (kind !== 'text' || typeof raw[key] !== 'string' || !/^#[\da-f]{6}$/i.test(raw[key])) return null;
		out[key] = raw[key].toLowerCase();
	}
	if (raw.textKern != null) {
		if (typeof raw.textKern !== 'boolean') return null;
		if (!raw.textKern) out.textKern = false;
	}
	if (raw.labelIn === true && !['text', 'line', 'arrow', 'arc', 'parabola', 'ink'].includes(kind)) out.labelIn = true;
	if (raw.step != null) {
		if (!Number.isInteger(raw.step) || raw.step < 1 || raw.step > 99 || !out.labelIn) return null;
		out.step = raw.step;
	}
	return out;
}

function clusters(text) {
	const out = [];
	let i = 0, join = false, regional = false;
	for (const c of text) {
		const cp = c.codePointAt(0), mark = /\p{Mark}/u.test(c) || cp >= 0xfe00 && cp <= 0xfe0f || cp >= 0xe0100 && cp <= 0xe01ef || cp >= 0x1f3fb && cp <= 0x1f3ff;
		const flag = cp >= 0x1f1e6 && cp <= 0x1f1ff;
		if (out.length && (mark || join || cp === 0x200d || flag && regional)) {
			out.at(-1).text += c;
			out.at(-1).end += c.length;
		} else out.push({ text: c, start: i, end: i + c.length });
		join = cp === 0x200d;
		regional = flag && !regional;
		i += c.length;
	}
	return out;
}

function fallbackAdvance(text, family) {
	let total = 0;
	for (const unit of clusters(text)) {
		let sum = 0, widest = 0, joined = false, flags = 0;
		for (const c of unit.text) {
			const n = c.codePointAt(0);
			if (n === 0x200d) { joined = true; continue; }
			if (/\p{Mark}|\p{Default_Ignorable_Code_Point}/u.test(c) || n >= 0x1f3fb && n <= 0x1f3ff) continue;
			if (n >= 0x1f1e6 && n <= 0x1f1ff) flags++;
			const width = family === 'mono' ? .6 : c === '\t' ? 1.28 : c === ' ' || c === '\u00a0' || c === '\u202f' ? .32 : /[ilI.,'`!|:;]/.test(c) ? .28 : /[ftr()\[\]{}]/.test(c) ? .4 : /[mwMW@#%&]/.test(c) ? .86 : /[A-Z]/.test(c) ? .66 : /[0-9]/.test(c) ? .56 : n >= 0x2e80 && n <= 0xd7af || n >= 0xf900 && n <= 0xfaff || n >= 0xff01 && n <= 0xff60 || n >= 0xffe0 && n <= 0xffe6 || n >= 0x1f000 ? 1 : family === 'serif' ? .51 : .54;
			sum += width;
			widest = Math.max(widest, width);
		}
		total += joined || flags === 2 ? widest : sum;
	}
	return total;
}

const KINSOKU_CLOSE = /^[、。，．：；！？）］｝〉》」』】〕〗〙〟’”…‥・ー々]/, KINSOKU_OPEN = /[（［｛〈《「『【〔〖〘〝‘“]$/;
function textTokens(text, start) {
	const out = [];
	let current = null;
	for (const unit of clusters(text)) {
		const n = unit.text.codePointAt(0), space = /^[ \t\u1680\u2000-\u2006\u2008-\u200a\u205f\u3000]+$/.test(unit.text), soft = unit.text === '\u200b';
		const breakable = n >= 0x2e80 && n <= 0xd7af || n >= 0xf900 && n <= 0xfaff || n >= 0xff01 && n <= 0xff60 || n >= 0x20000 && n <= 0x3ffff;
		const glue = KINSOKU_CLOSE.test(unit.text) || KINSOKU_OPEN.test(current?.text || '') || /^[\u00a0\u2007\u202f\u2060]/.test(unit.text) || /[\u00a0\u2007\u202f\u2060]$/.test(current?.text || '');
		if (!current || current.space !== space || !glue && (soft || breakable || current.breakAfter)) {
			current = { text: '', start: start + unit.start, end: start + unit.end, space, breakAfter: false };
			out.push(current);
		}
		current.text += unit.text;
		current.end = start + unit.end;
		current.breakAfter = soft || breakable || /[-\u2010\u2013]$/.test(unit.text);
	}
	return out;
}

function wrapText(text, width, measure, balance = 0, lineHeight = 0) {
	const paragraphs = text.split(/[\n\u2028\u2029]/), rows = [], groups = [];
	let offset = 0, longest = 0;
	for (const paragraph of paragraphs) {
		const tokens = textTokens(paragraph, offset);
		for (const token of tokens) {
			token.width = measure(token.text);
			if (!token.space) longest = Math.max(longest, token.width);
		}
		groups.push({ text: paragraph, start: offset, tokens });
		offset += paragraph.length + 1;
	}
	const limit = width ? Math.max(width, longest) : Infinity;
	for (const group of groups) {
		if (!width || !group.tokens.length) {
			rows.push({ text: group.text, start: group.start, end: group.start + group.text.length, width: measure(group.text) });
			continue;
		}
		if (balance && group.tokens.some(token => !token.space)) {
			const planned = measuredLines(group.tokens, limit, lineHeight, balance);
			if (!planned) textLimit();
			rows.push(...planned); continue;
		}
		let current = '', lineStart = group.start, end = group.start, advance = 0, pending = '', pendingWidth = 0;
		const flush = () => { rows.push({ text: current, start: lineStart, end, width: advance }); current = ''; advance = 0; pending = ''; pendingWidth = 0; };
		for (const token of group.tokens) {
			if (token.space) { pending += token.text; pendingWidth += token.width; continue; }
			if (current && advance + pendingWidth + token.width > limit + .001) { flush(); lineStart = token.start; }
			if (!current && !advance && lineStart === group.start) { current = pending; advance = pendingWidth; }
			else if (current) { current += pending; advance += pendingWidth; }
			current += token.text;
			advance += token.width;
			end = token.end;
			pending = '';
			pendingWidth = 0;
		}
		if (pending) { current += pending; advance += pendingWidth; end = group.start + group.text.length; }
		flush();
	}
	return { lines: rows, longest, wrapWidth: width ? Math.max(width, longest) : 0 };
}

function pathData(points) {
	const lengths = [0];
	for (let i = 1; i < points.length; i++) lengths.push(lengths[i - 1] + Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]));
	return { points, lengths, total: lengths.at(-1) || 0 };
}

function along(data, fraction) {
	const d = data.total * fraction;
	for (let i = 1; i < data.points.length; i++) {
		if (data.lengths[i] < d) continue;
		const a = data.points[i - 1], b = data.points[i], t = (d - data.lengths[i - 1]) / (data.lengths[i] - data.lengths[i - 1] || 1);
		return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
	}
	return data.points.at(-1);
}

function endClearance(points, width, height, inset) {
	if (!(inset > 0)) return 0;
	const start = points[0], hx = width / 2 + inset, hy = height / 2 + inset;
	let length = 0;
	for (let i = 1; i < points.length; i++) {
		const a = points[i - 1], b = points[i], dx = b[0] - a[0], dy = b[1] - a[1], segment = Math.hypot(dx, dy);
		if (Math.abs(b[0] - start[0]) > hx || Math.abs(b[1] - start[1]) > hy) {
			const tx = dx ? (start[0] + Math.sign(dx) * hx - a[0]) / dx : Infinity;
			const ty = dy ? (start[1] + Math.sign(dy) * hy - a[1]) / dy : Infinity;
			return length + segment * clamp(Math.min(tx, ty), 0, 1);
		}
		length += segment;
	}
	return length;
}

function rotatedBox(rect, origin, rotation) {
	const c = Math.cos(rotation), s = Math.sin(rotation);
	const points = [[rect.minX, rect.minY], [rect.maxX, rect.minY], [rect.maxX, rect.maxY], [rect.minX, rect.maxY]].map(p => [origin.x + (p[0] - origin.x) * c - (p[1] - origin.y) * s, origin.y + (p[0] - origin.x) * s + (p[1] - origin.y) * c]);
	const xs = points.map(p => p[0]), ys = points.map(p => p[1]), minX = Math.min(...xs), minY = Math.min(...ys);
	return { polygon: points, bounds: box(minX, minY, Math.max(...xs) - minX, Math.max(...ys) - minY) };
}

function pressed(shape, size, painted) {
	const depth = clamp(1 + size * .018, 1.2, 4.5), margin = depth * 4 + 2, id = 'rapier-pressed-' + String(shape.id || 'text').replace(/[^\w-]/g, '_');
	let seed = 7;
	for (const c of String(shape.id || '')) seed = (Math.imul(seed, 31) + c.charCodeAt(0)) % 9973;
	const [[, w0], [, w1], [, w2]] = PAPER_OCTAVES, shift = (input, deviation, d, out) => '<feGaussianBlur in="' + input + '" stdDeviation="' + fmt(depth * deviation) + '"/><feOffset dx="' + fmt(depth * d) + '" dy="' + fmt(depth * d) + '" result="' + out + '"/>';
	const matrix = (input, rows, out) => '<feColorMatrix in="' + input + '" values="' + rows + '" result="' + out + '"/>';
	return '<defs><filter id="' + id + '" filterUnits="userSpaceOnUse" x="' + fmt(painted.minX - margin) + '" y="' + fmt(painted.minY - margin) + '" width="' + fmt(painted.w + margin * 2) + '" height="' + fmt(painted.h + margin * 2) + '" color-interpolation-filters="sRGB">' +
		PAPER_OCTAVES.map(([cell], i) => '<feTurbulence type="fractalNoise" baseFrequency="' + fmt(1 / cell) + '" seed="' + (seed + i) + '" result="t' + i + '"/>').join('') +
		'<feDisplacementMap in="SourceGraphic" in2="t0" scale="' + fmt(Math.min(depth * .12, .5)) + '" xChannelSelector="R" yChannelSelector="G" result="bitten"/>' +
		'<feComposite in="t1" in2="t2" operator="arithmetic" k2="' + fmt(w1 * 1.4) + '" k3="' + fmt(w2 * 3) + '" result="m"/><feComposite in="t0" in2="m" operator="arithmetic" k2="' + fmt(w0 * .5) + '" k3="1"/>' +
		matrix('', '0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 -.45 0 0 0 1.22', 'density').replace(' in=""', '') +
		matrix('bitten', '.9 0 0 0 0 0 .9 0 0 0 0 0 .9 0 0 0 0 0 1 0', 'well') + '<feComposite in="well" in2="density" operator="in" result="ink"/>' +
		matrix('bitten', '0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 -1 1', 'hole') +
		shift('hole', .4, .6, 'fall') + '<feComposite in="fall" in2="bitten" operator="arithmetic" k1=".6" result="shade"/>' +
		shift('hole', .15, -.42, 'rise') + '<feComposite in="rise" in2="bitten" operator="in" result="rim"/>' +
		matrix('bitten', '.5 0 0 0 .5 0 .5 0 0 .5 0 0 .5 0 .5 0 0 0 1 0', 'lifted') + '<feComposite in="lifted" in2="rim" operator="in" result="light"/>' +
		shift('bitten', .8, -.4, 'above') + matrix('above', '0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 .1 0', 'aboveA') + '<feComposite in="aboveA" in2="bitten" operator="out" result="slope"/>' +
		'<feMerge><feMergeNode in="slope"/><feMergeNode in="ink"/><feMergeNode in="shade"/><feMergeNode in="light"/></feMerge></filter></defs><g filter="url(#' + id + ')">';
}


const GARDEN_COLOURS = Object.freeze({ flower: Object.freeze(['#b3202a', '#ee5a62']), stem: Object.freeze(['#2f5b3d', '#5a8fe0']) });
const GARDEN_SEED_MAX = 2147483647;
const gardenHash = text => { let h = 2166136261; for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619); return h >>> 0; };
const gardenRandom = seed => { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; };
function gardenLetter(ch) {
	const c = ch[0];
	if (/[A-Z]/.test(c)) return { top: .72, feet: /[IJLT]/.test(c) ? [.5] : /[MWNHKUAVXYZ]/.test(c) ? [.2, .8] : [.3, .7] };
	if (/[0-9]/.test(c)) return { top: .7, feet: [.5] };
	if (/[bdfhklt]/.test(c)) return { top: .74, feet: /[fklt]/.test(c) ? [.4] : [.3, .7] };
	if (/[ij]/.test(c)) return { top: .72, feet: [.5] };
	if (/[mnhru]/.test(c)) return { top: .52, feet: [.25, .75] };
	if (/[a-z]/.test(c)) return { top: .52, feet: [.35, .65] };
	return { top: .3, feet: [.5] };
}
function gardenCurve(points) {
	let d = 'M' + fmt(points[0][0]) + ' ' + fmt(points[0][1]);
	for (let i = 0; i < points.length - 1; i++) {
		const p0 = points[Math.max(0, i - 1)], p1 = points[i], p2 = points[i + 1], p3 = points[Math.min(points.length - 1, i + 2)];
		d += 'C' + fmt(p1[0] + (p2[0] - p0[0]) / 6) + ' ' + fmt(p1[1] + (p2[1] - p0[1]) / 6) + ' ' + fmt(p2[0] - (p3[0] - p1[0]) / 6) + ' ' + fmt(p2[1] - (p3[1] - p1[1]) / 6) + ' ' + fmt(p2[0]) + ' ' + fmt(p2[1]);
	}
	return d;
}
function gardenAt(points, u) {
	const n = points.length - 1, i = Math.min(n - 1, Math.floor(u * n)), t = u * n - i;
	const p0 = points[Math.max(0, i - 1)], p1 = points[i], p2 = points[i + 1], p3 = points[Math.min(n, i + 2)];
	const out = [0, 0].map((_, k) => {
		const b1 = p1[k] + (p2[k] - p0[k]) / 6, b2 = p2[k] - (p3[k] - p1[k]) / 6, m = 1 - t;
		return [m * m * m * p1[k] + 3 * m * m * t * b1 + 3 * m * t * t * b2 + t * t * t * p2[k], 3 * m * m * (b1 - p1[k]) + 6 * m * t * (b2 - b1) + 3 * t * t * (p2[k] - b2)];
	});
	return { x: out[0][0], y: out[1][0], angle: Math.atan2(out[1][1], out[0][1]) };
}
function gardenLeaf(x, y, angle, length, width, bend, flip) {
	const s = flip ? -1 : 1, k = Math.cos(angle), n = Math.sin(angle), L = length, W = width * length, B = -bend * length;
	const at = (px, py) => fmt(L * px) + ' ' + fmt(py * W + B * px * px);
	const half = side => 'M0 0C' + at(.2, side * 1.15) + ' ' + at(.62, side * 1.02) + ' ' + at(1, 0) + 'Q' + at(.5, 0) + ' 0 0Z';
	return { matrix: 'matrix(' + fmt(k) + ' ' + fmt(n) + ' ' + fmt(-n * s) + ' ' + fmt(k * s) + ' ' + fmt(x) + ' ' + fmt(y) + ')', upper: half(-1), lower: half(1), rib: 'M' + at(.08, 0) + 'Q' + at(.5, 0) + ' ' + at(.93, 0) };
}
function garden(shape, size, painted, lines, lineHeight) {
	const flower = shape.effectFlower || GARDEN_COLOURS.flower[0], stem = shape.effectStem || GARDEN_COLOURS.stem[0];
	const rand = gardenRandom(gardenHash((shape.label || '') + '|' + Math.round(size)) ^ Math.imul((shape.textEffectSeed || 0) + 1, 2654435761));
	const between = (a, b) => a + (b - a) * rand();
	let minX = painted.minX, minY = painted.minY, maxX = painted.maxX, maxY = painted.maxY;
	const touch = (x, y, pad = 0) => { minX = Math.min(minX, x - pad); minY = Math.min(minY, y - pad); maxX = Math.max(maxX, x + pad); maxY = Math.max(maxY, y + pad); };
	const words = [];
	lines.forEach((line, row) => {
		let word = null;
		for (const cell of line.cells || []) {
			if (/^\s+$/.test(cell.ch)) { word = null; continue; }
			if (!word) words.push(word = { row, y: line.y, cells: [] });
			word.cells.push(cell);
		}
	});
	const letters = words.reduce((sum, word) => sum + word.cells.length, 0);
	if (!letters) return null;
	const roseTips = [];
	let quota = letters === 1 ? 1 : Math.max(1, Math.min(120, Math.ceil(letters * (letters > 60 ? .26 : letters > 24 ? .34 : .5)))), left = words.length, planted = 0;
	const share = letters <= 12 ? 1 : clamp(12 / letters + .2, .35, 1);
	const w0 = clamp(size * .05, 1, 9), WHITE = '#fff';
	const ribs = [], frontLines = [], veins = [], stemTone = [], leafTone = [], leafPale = [], roseMarkup = [], frontStem = [], frontLeaf = [], frontLeafPale = [], frontRose = [], thin = [];
	const leaf = (list, listPale, x, y, angle, length, width, bend, flip) => {
		const l = gardenLeaf(x, y, angle, length, width, bend, flip);
		list.push('<path transform="' + l.matrix + '" d="' + l.upper + l.lower + '"/>');
		(list === frontLeaf ? frontLines : ribs).push('<path transform="' + l.matrix + '" d="' + l.rib + '" stroke-width="' + fmt(Math.max(.35, length * .04)) + '"/>');
		touch(x + Math.cos(angle) * length, y + Math.sin(angle) * length, length * .3);
	};
	const rose = (list, x, y, heading, R) => {
		const spin = rand() * Math.PI * 2, squash = between(.84, 1), tilt = heading + Math.PI / 2 + between(-.4, .4), cos = Math.cos(tilt), sin = Math.sin(tilt);
		let out = '<g fill="' + stem + '">';
		for (const side of [-1.2, -.5, .5, 1.2]) { const l = gardenLeaf(x, y, heading + Math.PI + side + between(-.12, .12), R * between(1.2, 1.5), .28, .12, side < 0); out += '<path transform="' + l.matrix + '" d="' + l.upper + l.lower + '"/>'; }
		out += '</g>';
		out += '<g transform="matrix(' + fmt(cos) + ' ' + fmt(sin * squash) + ' ' + fmt(-sin) + ' ' + fmt(cos * squash) + ' ' + fmt(x) + ' ' + fmt(y) + ')" fill="' + flower + '" stroke="' + WHITE + '" stroke-width="' + fmt(Math.max(.4, R * .032)) + '" stroke-opacity=".92" stroke-linejoin="round" stroke-linecap="round">';
		const rings = [[5, 1, .2], [5, .76, .24], [4, .54, .28], [3, .33, .3]];
		let turn = spin;
		for (const [n, r, shade] of rings) {
			for (let i = 0; i < n; i++) {
				const a = turn + i / n * Math.PI * 2 + between(-.05, .05), ca = Math.cos(a), sa = Math.sin(a), rr = R * r * between(.96, 1.03), w = rr * Math.sin(Math.PI / n) * 1.5, point = (px, py) => fmt(ca * px - sa * py) + ' ' + fmt(sa * px + ca * py);
				out += '<path d="M0 0C' + point(rr * .12, -w * .5) + ' ' + point(rr * .55, -w * 1.1) + ' ' + point(rr * .84, -w) + 'C' + point(rr * 1.06, -w * .95) + ' ' + point(rr * 1.08, w * .95) + ' ' + point(rr * .84, w) + 'C' + point(rr * .55, w * 1.1) + ' ' + point(rr * .12, w * .5) + ' 0 0Z"/>' +
					'<path stroke="none" fill="' + stem + '" fill-opacity="' + shade + '" d="M0 0C' + point(rr * .08, -w * .4) + ' ' + point(rr * .3, -w * .85) + ' ' + point(rr * .5, -w * .8) + 'C' + point(rr * .36, -w * .1) + ' ' + point(rr * .36, w * .1) + ' ' + point(rr * .5, w * .8) + 'C' + point(rr * .3, w * .85) + ' ' + point(rr * .08, w * .4) + ' 0 0Z"/>';
			}
			turn += Math.PI / n + .35;
		}
		const curl = []; for (let i = 0; i <= 18; i++) { const a = spin + i / 18 * Math.PI * 3.4, r = R * .3 * (1 - i / 19); curl.push([Math.cos(a) * r, Math.sin(a) * r]); }
		out += '<path fill="none" stroke-opacity="1" stroke-width="' + fmt(Math.max(.4, R * .045)) + '" d="' + gardenCurve(curl) + '"/></g>';
		list.push(out);
		touch(x, y, R * 1.4);
	};
	const bud = (list, x, y, heading, size0) => {
		const length = size0 * .24 * between(.85, 1.2), half = length * .36, ca = Math.cos(heading), sa = Math.sin(heading), point = (px, py) => fmt(x + ca * px - sa * py) + ' ' + fmt(y + sa * px + ca * py);
		let out = '<g fill="' + stem + '">';
		for (const side of [-.62, .62]) { const l = gardenLeaf(x, y, heading + side, length * .95, .3, .1, side < 0); out += '<path transform="' + l.matrix + '" d="' + l.upper + l.lower + '"/>'; }
		out += '</g><path fill="' + flower + '" d="M' + point(-length * .05, 0) + 'C' + point(length * .1, -half * 1.3) + ' ' + point(length * .62, -half * 1.1) + ' ' + point(length, 0) + 'C' + point(length * .62, half * 1.1) + ' ' + point(length * .1, half * 1.3) + ' ' + point(-length * .05, 0) + 'Z"/>' +
			'<path fill="none" stroke="' + WHITE + '" stroke-opacity=".92" stroke-linecap="round" stroke-width="' + fmt(Math.max(.35, length * .05)) + '" d="M' + point(length * .1, 0) + 'Q' + point(length * .5, half * .5) + ' ' + point(length * .9, 0) + '"/>';
		list.push(out);
		touch(x + ca * length, y + sa * length, length);
	};
	for (const word of words) {
		left--;
		const count = word.cells.length, want = count === 1 ? 1 : Math.min(6, Math.ceil(count / 1.7));
		let take = Math.min(want, quota);
		if (quota < left + 1 && rand() > quota / (left + 1)) take = 0;
		if (!take) continue;
		quota -= take;
		const first = word.cells[0].x0, last = word.cells[count - 1].x1, centre = (first + last) / 2, span = Math.max(1, last - first);
		let roses = 0;
		for (let j = 0; j < take; j++) {
			planted++;
			const index = clamp(Math.floor((j + .5 + (rand() - .5) * .6) / take * count), 0, count - 1), cell = word.cells[index], info = gardenLetter(cell.ch);
			const foot = info.feet[Math.floor(rand() * info.feet.length)], x0 = cell.x0 + (cell.x1 - cell.x0) * foot, y0 = word.y + size * .01;
			const radius = Math.max(2.6, size * between(.26, .38)), band = word.row > 0 ? lineHeight - size * .94 : Infinity, roseR = band < size * .9 ? Math.min(radius, Math.max(2.2, band * .46)) : radius;
			const outward = clamp((x0 - centre) / (span / 2), -1, 1), drift = outward * size * .22 + between(-.16, .16) * size, wave = size * between(.05, .12), phase = rand() * Math.PI * 2;
			let height;
			if (word.row > 0) height = lineHeight - size * .2 - Math.min(band, size * .9) / 2 + between(-.05, .05) * size;
			else {
				const tipX = x0 + drift, near = word.cells.filter(c => c.x1 >= tipX - roseR && c.x0 <= tipX + roseR), over = Math.max(.3, ...(near.length ? near : [cell]).map(c => gardenLetter(c.ch).top));
				height = over * size + roseR * .95 + size * between(.04, .55);
			}
			const front = planted > 1 && rand() < .2, width = front ? w0 * .72 : w0, pick = rand() / share;
			let kind = front && word.row > 0 ? 1 : planted === 1 || pick < (roses ? .5 : .8) ? 0 : pick < .8 ? 1 : 2;
			const build = h => { const out = []; for (let k = 0; k <= 4; k++) { const t = k / 4; out.push([x0 + drift * Math.pow(t, 1.35) + Math.sin(phase + t * Math.PI * 1.7) * wave * t, y0 - h * t]); } return out; };
			const bloom = at => [at.x + Math.cos(at.angle) * roseR * .45, at.y + Math.sin(at.angle) * roseR * .45];
			const clear = at => { const [bx, by] = bloom(at); return roseTips.every(q => Math.hypot(q.x - bx, q.y - by) > (q.r + roseR) * 1.05); };
			let points = build(height);
			if (kind === 0) {
				for (let tries = 0; tries < 4 && !clear(gardenAt(points, 1)) && word.row === 0; tries++) points = build(height += roseR * 1.1);
				if (!clear(gardenAt(points, 1))) kind = 1;
			}
			const samples = []; for (let k = 0; k <= 15; k++) samples.push(gardenAt(points, k / 15));
			const runs = [[0, 6, 1], [6, 11, .8], [11, 15, .62]];
			for (const [a, b, scale] of runs) (front ? frontStem : stemTone).push('<path stroke-width="' + fmt(width * scale) + '" d="' + gardenCurve(samples.slice(a, b + 1).map(p => [p.x, p.y])) + '"/>');
			for (const p of samples) touch(p.x, p.y, width);
			if (width >= 2.6) (front ? frontLines : veins).push('<path stroke-width="' + fmt(width * .2) + '" stroke-opacity=".6" d="' + gardenCurve(samples.slice(1, 11).map(p => [p.x, p.y])) + '"/>');
			const tip = samples[15], heading = tip.angle;
			const leaves = front ? 1 : clamp(Math.floor(height / (size * .24)), 2, 6);
			let side = rand() < .5 ? -1 : 1;
			for (let i = 0; i < leaves; i++) {
				const u = clamp(.2 + .66 * (i + .5) / leaves + between(-.05, .05), .12, .88), at = gardenAt(points, u), length = Math.max(3, size * (.32 - .1 * u) * between(.85, 1.2));
				leaf(front ? frontLeaf : leafTone, front ? frontLeafPale : leafPale, at.x, at.y, at.angle + side * between(.7, 1.15), length, between(.3, .4), between(.06, .18), side < 0);
				side = -side;
			}
			if (!front && rand() < .3) {
				const u = between(.35, .75), at = gardenAt(points, u), turn = rand() < .5 ? -1 : 1, rr = size * between(.07, .11), curl = [];
				for (let i = 0; i <= 20; i++) { const a = at.angle + turn * (Math.PI / 2 - i / 20 * Math.PI * 3.4), r = rr * (1 - i / 22); curl.push([at.x + Math.cos(at.angle + turn * Math.PI / 2) * rr + Math.cos(a - turn * Math.PI) * r, at.y + Math.sin(at.angle + turn * Math.PI / 2) * rr + Math.sin(a - turn * Math.PI) * r]); }
				thin.push('<path d="' + gardenCurve(curl) + '"/>'); for (const p of curl) touch(p[0], p[1], width);
			}
			if (kind === 0) { roses++; const [bx, by] = bloom(tip); roseTips.push({ x: bx, y: by, r: roseR }); rose(front ? frontRose : roseMarkup, bx, by, heading, roseR); }
			else if (kind === 1) bud(front ? frontRose : roseMarkup, tip.x, tip.y, heading, size);
			else leaf(leafTone, leafPale, tip.x, tip.y, heading + between(-.2, .2), Math.max(3, size * between(.14, .2)), .36, .1, rand() < .5);
			if (!front && word.row === 0 && height > size * .9 && rand() < .5) {
				const at = gardenAt(points, between(.3, .6)), dir = rand() < .5 ? -1 : 1, a0 = at.angle + dir * between(.6, .95), up = ((-Math.PI / 2 - a0 + 3 * Math.PI) % (Math.PI * 2)) - Math.PI, a1 = a0 + up * .55, run = size * between(.28, .5);
				const p1 = [at.x + Math.cos(a0) * run * .5, at.y + Math.sin(a0) * run * .5], p2 = [p1[0] + Math.cos(a1) * run * .5, p1[1] + Math.sin(a1) * run * .5];
				const shoot = [[at.x, at.y], p1, p2], mid = gardenAt(shoot, .5), tipEnd = gardenAt(shoot, 1), small = roseR * .58, flowerAt = [tipEnd.x + Math.cos(tipEnd.angle) * small * .45, tipEnd.y + Math.sin(tipEnd.angle) * small * .45];
				stemTone.push('<path stroke-width="' + fmt(w0 * .55) + '" d="' + gardenCurve(shoot) + '"/>');
				leaf(leafTone, leafPale, mid.x, mid.y, mid.angle - dir * between(.7, 1), Math.max(3, size * between(.14, .2)), .34, .1, dir > 0);
				touch(p2[0], p2[1], w0);
				if (small >= 2.4 && roseTips.every(q => Math.hypot(q.x - flowerAt[0], q.y - flowerAt[1]) > (q.r + small) * 1.05)) { roseTips.push({ x: flowerAt[0], y: flowerAt[1], r: small }); rose(roseMarkup, flowerAt[0], flowerAt[1], tipEnd.angle, small); }
				else bud(roseMarkup, tipEnd.x, tipEnd.y, tipEnd.angle, size * .8);
			}
		}
	}
	const group = (list, attrs) => list.length ? '<g ' + attrs + '>' + list.join('') + '</g>' : '';
	const stems = 'fill="none" stroke="' + stem + '" stroke-linecap="round" stroke-linejoin="round"', white = 'fill="none" stroke="' + WHITE + '" stroke-opacity=".92" stroke-linecap="round"';
	const back = '<g data-garden="back">' + group(thin, 'fill="none" stroke="' + stem + '" stroke-width="' + fmt(Math.max(.5, w0 * .45)) + '" stroke-linecap="round"') + group(stemTone, stems) + group(veins, white) + group(leafTone, 'fill="' + stem + '"') + group(ribs, white) + roseMarkup.join('') + '</g>';
	const front = frontStem.length || frontRose.length ? '<g data-garden="front">' + group(frontStem, stems) + group(frontLeaf, 'fill="' + stem + '"') + group(frontLines, white) + frontRose.join('') + '</g>' : '';
	return { back, front, reach: box(minX, minY, maxX - minX, maxY - minY) };
}

function letterLine(line, letters, size, tracking, words, family, color) {
	const k = letters ? size / letters.em : 0;
	let x = line.x, paths = '', type = '';
	for (const unit of clusters(line.text)) {
		const glyph = letterGlyph(letters, unit.text), em = glyph ? glyph[0] / letters.em : unit.text === ' ' && letters ? letters.space / letters.em : fallbackAdvance(unit.text, 'serif');
		if (glyph?.[1]) paths += '<path transform="matrix(' + fmt(k) + ' 0 0 ' + fmt(k) + ' ' + fmt(x + letters.bearing * k) + ' ' + fmt(line.y - size) + ')" d="' + glyph[1] + '"/>';
		else if (!/^\s+$/u.test(unit.text)) type += '<text x="' + fmt(x) + '" y="' + fmt(line.y) + '" font-family="' + escape(family) + '" font-size="' + fmt(size) + '" fill="' + escape(color) + '" textLength="' + fmt(em * size) + '" lengthAdjust="spacingAndGlyphs">' + escape(unit.text) + '</text>';
		x += (em + tracking + (/^[ \u00a0]$/.test(unit.text) ? words : 0)) * size;
	}
	return (paths ? '<g fill="' + escape(color) + '" fill-rule="evenodd">' + paths + '</g>' : '') + type;
}

const HOUSE_REST = SANS_STACK;
function houseLine(line, face, slant, heavy, size, tracking, words, color) {
	const k = size / face.units;
	let x = line.x, paths = '', type = '';
	for (const unit of clusters(line.text)) {
		const glyphs = Array.from(unit.text, c => face.glyph(c)), whole = glyphs.every(Boolean);
		const em = whole ? glyphs.reduce((sum, glyph) => sum + glyph.advance, 0) : fallbackAdvance(unit.text, 'sans');
		if (whole) {
			let pen = x;
			const characters = Array.from(unit.text);
			for (const [at, glyph] of glyphs.entries()) {
				paths += '<path transform="matrix(' + fmt6(k) + ' 0 ' + fmt6(slant * k) + ' ' + fmt6(-k) + ' ' + fmt(pen) + ' ' + fmt(line.y) + ')" data-c="' + characters[at].codePointAt(0) + '" data-w="' + fmt6(glyph.advance) + '" d="' + glyph.path() + '"/>';
				pen += glyph.advance * size;
			}
		} else if (!/^\s+$/u.test(unit.text)) type += '<text x="' + fmt(x) + '" y="' + fmt(line.y) + '" font-family="' + escape(HOUSE_REST) + '" font-size="' + fmt(size) + '" fill="' + escape(color) + '" textLength="' + fmt(em * size) + '" lengthAdjust="spacingAndGlyphs">' + escape(unit.text) + '</text>';
		x += (em + tracking + (/^[ \u00a0]$/.test(unit.text) ? words : 0)) * size;
	}
	const weight = heavy ? ' stroke="' + escape(color) + '" stroke-width="' + fmt(.03 * face.units) + '"' : '';
	return (paths ? '<g fill="' + escape(color) + '"' + weight + '>' + paths + '</g>' : '') + type;
}

function restoreLetters(recipe, svg, restored) {
	if (typeof svg !== 'string' || !Array.isArray(recipe?.shapes)) return recipe;
	for (const shape of recipe.shapes) {
		if (houseFont(shape?.textFont) && typeof shape.id === 'string') {
			const start = svg.indexOf('<g data-shape-id="' + escape(shape.id) + '"'), end = svg.indexOf('<g data-shape-id="', start + 1);
			if (start >= 0) for (const [, point, advance, outline] of svg.slice(start, end < 0 ? svg.length : end).matchAll(/ data-c="(\d{1,7})" data-w="([\d.]{1,12})" d="([^"]*)"/g))
			{
				const letter = {bold: !!shape.textBold, point: Number(point), advance: Number(advance)};
				if (keepHouseGlyph(shape.textFont, letter.bold, letter.point, letter.advance, outline)) restored?.(shape.textFont, letter, outline);
			}
			continue;
		}
		const id = /^letters:([a-z][a-z0-9-]{0,31})$/.exec(shape?.textFont || '')?.[1];
		if (!id || letterSetHeld(id) || typeof shape.label !== 'string' || typeof shape.id !== 'string') continue;
		const start = svg.indexOf('<g data-shape-id="' + escape(shape.id) + '"');
		if (start < 0) continue;
		const end = svg.indexOf('<g data-shape-id="', start + 1), own = svg.slice(start, end < 0 ? svg.length : end);
		const paths = [...own.matchAll(/<g fill="[^"]*" fill-rule="evenodd">((?:<path transform="matrix\([^)"]*\)" d="[^"]*"\/>)+)<\/g>/g)].flatMap(run => [...run[1].matchAll(/ d="([^"]*)"/g)].map(m => m[1]));
		const serif = new Set([...own.matchAll(/<text [^>]*>([A-Za-z])<\/text>/g)].map(m => m[1].toUpperCase()));
		const drawn = clusters(shape.label.replace(/\u200b/g, '')).map(unit => unit.text).filter(c => /^[A-Za-z]$/.test(c) && !serif.has(c.toUpperCase()));
		if (drawn.length === paths.length) drawn.forEach((c, i) => {
			const letter = c.toUpperCase(), path = paths[i];
			if (keepLetterGlyph(id, letter, path)) restored?.(id, letter, path);
		});
	}
	return recipe;
}

function letterInputFont(id) {
	const letters = letterSet(id);
	if (!letters) return null;
	const advances = new Map(), put = c => { const glyph = letterGlyph(letters, c); advances.set(c.codePointAt(0), 1000 * (glyph ? glyph[0] / letters.em : c === ' ' ? letters.space / letters.em : fallbackAdvance(c, 'serif'))); };
	for (let n = 0x20; n < 0x7f; n++) put(String.fromCharCode(n));
	for (let n = 0xa1; n < 0x250; n++) put(String.fromCharCode(n));
	advances.set(0xa0, 1000 * letters.space / letters.em); advances.set(0x200b, 0);
	return advanceFontBytes(advances, 'rapier-letters-' + id);
}

function layoutText(shape, context = {}) {
	const text = shape.label || '', standalone = shape.recognized === 'text', arrow = shape.recognized === 'arrow' || shape.recognized === 'line';
	if (typeof text !== 'string' || text.length > DRAW_TEXT_MAX || /[\ud800-\udfff\ufffe\uffff]/u.test(text)) textLimit();
	const size = shape.textSize ?? (standalone ? 24 : 14), multiplier = shape.lineHeight ?? 1.25, tracking = shape.letterSpacing ?? 0, font = shape.textFont || 'sans', fonts = context.fonts;
	if (!number(size) || size < 6 || size > 512 || !number(multiplier) || multiplier < 1 || multiplier > 2.5 || !number(tracking) || tracking < -.2 || tracking > .6) textLimit();
	const house = houseFont(font), face = house ? houseFace(font, !!shape.textBold) : null;
	const lettered = !house && font.startsWith('letters:'), letters = lettered ? letterSet(font.slice(8)) : null;
	const lineHeight = Math.round(size * multiplier), family = fontFamily(lettered ? 'serif' : house ? 'sans' : font, fonts), metrics = lettered ? { ascent: 1, descent: .1, lineGap: 0 } : face ? { ascent: face.ascent, descent: face.descent, lineGap: 0 } : !house && fontMetrics(font, fonts) || { ascent: .8, descent: .2, lineGap: 0 };
	const ascent = number(metrics.ascent) && metrics.ascent > 0 ? metrics.ascent : .8, descent = number(metrics.descent) && metrics.descent >= 0 ? metrics.descent : .2;
	const baseline = (lineHeight - size * (ascent + descent)) / 2 + size * ascent;
	const ink = metrics.ink, padLeft = Math.max(size * .12, ink && number(ink.minX) ? -ink.minX * size : 0), padRight = Math.max(size * (shape.textItalic ? .32 : .12), ink && number(ink.maxX) ? (ink.maxX - .3) * size : 0);
	const padTop = Math.max(size * .1, ink && number(ink.minY) ? -ink.minY * size - baseline : 0), padBottom = Math.max(size * .1, ink && number(ink.maxY) ? ink.maxY * size - (lineHeight - baseline) : 0);
	const textCase = lettered ? '' : shape.textCase, words = shape.wordSpacing || 0;
	const cache = new Map(), display = value => {
		const shown = value.replace(/\t/g, '    ').replace(/\u200b/g, '');
		return textCase === 'upper' ? shown.toUpperCase() : textCase === 'lower' ? shown.toLowerCase() : shown;
	};
	const letterAdvance = value => { let em = 0; for (const c of value) { const glyph = letterGlyph(letters, c); em += glyph ? glyph[0] / letters.em : c === ' ' && letters ? letters.space / letters.em : fallbackAdvance(c, 'serif'); } return em; };
	const houseAdvance = value => clusters(value).reduce((sum, unit) => { const glyphs = Array.from(unit.text, c => face.glyph(c)); return sum + (glyphs.every(Boolean) ? glyphs.reduce((em, glyph) => em + glyph.advance, 0) : fallbackAdvance(unit.text, 'sans')); }, 0);
	const advance = value => { if (lettered) return letterAdvance(value); if (house) return face ? houseAdvance(value) : fallbackAdvance(value, 'sans'); const precise = fontAdvance(value, font, fonts); return number(precise) && precise >= 0 ? precise : fallbackAdvance(value, font); };
	const measure = value => {
		if (cache.has(value)) return cache.get(value);
		const shown = display(value);
		let em;
		if (textCase === 'small') {
			let small = '', rest = '';
			for (const c of shown) { if (c !== c.toUpperCase() && c === c.toLowerCase()) small += c.toUpperCase(); else rest += c; }
			em = advance(rest) + .7 * advance(small);
		} else em = advance(shown);
		const width = Math.max(0, em * size * (shape.textBold && !lettered && !house ? 1.04 : 1) + clusters(shown).length * size * tracking + (words ? (shown.match(/[ \u00a0]/g) || []).length * size * words : 0));
		if (!number(width) || width > 65536) textLimit();
		cache.set(value, width);
		return width;
	};
	const g = shape.geom || {}, supplied = context.box || box(g.cx || 0, g.cy || 0, 0, 0);
	const frame = context.frame || { cx: (supplied.minX + supplied.maxX) / 2, cy: (supplied.minY + supplied.maxY) / 2, w: supplied.w ?? supplied.maxX - supplied.minX, h: supplied.h ?? supplied.maxY - supplied.minY };
	const inside = !standalone && !arrow && shape.labelIn;
	const step = inside && Number.isInteger(shape.step) ? shape.step : 0, stepSize = step ? Math.round(size * 1.6) : 0;
	const stepBlock = step ? Math.round(stepSize * .71 + size * .5) : 0;
	const room = step ? 12 : 8, insetLeft = inside ? room + padLeft : 0, insetRight = inside ? room + padRight : 0, insetTop = inside ? room + padTop + stepBlock : 0, insetBottom = inside ? room + padBottom : 0;
	const align = arrow ? 'middle' : shape.labelAlign || (standalone ? 'start' : 'middle'), alignFactor = align === 'start' ? 0 : align === 'end' ? 1 : .5;
	let width = 0, path = null;
	if (standalone) width = g.w > 0 ? Math.max(16, g.w) : 0;
	else if (arrow && context.path?.length > 1) {
		path = pathData(context.path);
		const xs = context.path.map(p => p[0]), ys = context.path.map(p => p[1]), spanX = Math.max(...xs) - Math.min(...xs), spanY = Math.max(...ys) - Math.min(...ys);
		width = spanX >= spanY ? Math.max(size * 2, spanX - 48) : size * 16;
	} else if (inside) width = Math.max(size, frame.w - insetLeft - insetRight);
	else width = shape.labelWidth || size * 20;
	if (shape.labelWidth) width = width ? Math.min(width, shape.labelWidth) : shape.labelWidth;
	if (!number(width) || width < 0 || width > 65536) textLimit();
	const wrapped = wrapText(text, width, measure, shape.textWrap === 'balance' ? size : 0, lineHeight), lines = wrapped.lines;
	const measuredWidth = Math.max(0, ...lines.map(line => line.width)), height = Math.max(size, lines.length * lineHeight);
	const contentWidth = standalone ? Math.max(16, g.w > 0 ? wrapped.wrapWidth : 0, measuredWidth) : Math.max(size / 2, measuredWidth);
	if (contentWidth > 65536 || height > 65536) textLimit();
	let x, y, rotation = 0, origin, labelRange = [0, 1], fraction = shape.labelPos ?? .5;
	if (standalone) {
		x = g.cx - contentWidth / 2;
		y = g.cy - height / 2;
		rotation = g.rot || 0;
		origin = { x: g.cx, y: g.cy };
	} else if (path) {
		const insets = context.insets || {}, start = endClearance(path.points, contentWidth, height, insets.start || 0), end = endClearance(path.points.slice().reverse(), contentWidth, height, insets.end || 0);
		labelRange = path.total ? [start / path.total, 1 - end / path.total] : [.5, .5];
		if (labelRange[0] > labelRange[1]) labelRange = [.5, .5];
		fraction = clamp(fraction, ...labelRange);
		const point = along(path, fraction);
		x = point[0] - contentWidth / 2;
		y = point[1] - height / 2;
		origin = { x: point[0], y: point[1] };
	} else if (inside) {
		x = frame.cx - frame.w / 2 + insetLeft + (frame.w - insetLeft - insetRight - contentWidth) * alignFactor;
		const vertical = shape.labelVAlign || 'middle';
		y = frame.cy - frame.h / 2 + insetTop + (frame.h - insetTop - insetBottom - height) * (vertical === 'top' ? 0 : vertical === 'bottom' ? 1 : .5);
		rotation = frame.rot || 0;
		origin = { x: frame.cx, y: frame.cy };
	} else {
		const anchor = context.anchor || { x: supplied.maxX + 6, y: supplied.minY - 6, anchor: 'start' };
		x = anchor.x - contentWidth * (anchor.anchor === 'end' ? 1 : anchor.anchor === 'middle' ? .5 : 0);
		y = anchor.y - (anchor.middle ? height / 2 : height);
		origin = { x: x + contentWidth / 2, y: y + height / 2 };
	}
	if (![x, y, rotation, origin.x, origin.y].every(number)) textLimit();
	const rect = box(x, y, contentWidth, height), transformed = rotatedBox(rect, origin, rotation);
	const painted = box(x - padLeft, y - padTop, contentWidth + padLeft + padRight, height + padTop + padBottom), bounds = rotatedBox(painted, origin, rotation).bounds;
	if (![bounds.minX, bounds.minY, bounds.maxX, bounds.maxY].every(n => number(n) && Math.abs(n) <= 65536) || bounds.w > 65536 || bounds.h > 65536) textLimit();
	let markup = '';
	const color = context.color || '#121212';
	const features = (shape.textKern === false ? 'font-kerning:none;' : '') + (shape.textFigures ? 'font-variant-numeric:' + { oldstyle: 'oldstyle-nums', lining: 'lining-nums', tabular: 'tabular-nums' }[shape.textFigures] + ';' : '');
	const cutout = arrow && text ? box(painted.minX - 4, painted.minY - 3, painted.w + 8, painted.h + 6) : null;
	if (cutout && context.background) markup += '<rect x="' + fmt(cutout.minX) + '" y="' + fmt(cutout.minY) + '" width="' + fmt(cutout.w) + '" height="' + fmt(cutout.h) + '" rx="2" fill="' + escape(context.background) + '"/>';
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i];
		line.x = x + (contentWidth - line.width) * alignFactor;
		line.y = y + baseline + i * lineHeight;
		const carets = [{ offset: line.start, x: 0 }];
		let cx = 0;
		for (const unit of clusters(line.text)) { cx += measure(unit.text); carets.push({ offset: line.start + unit.end, x: cx }); }
		line.carets = carets;
		if (shape.textEffect === 'garden') line.cells = clusters(line.text).map((unit, i) => ({ ch: display(unit.text) || unit.text, x0: line.x + carets[i].x, x1: line.x + carets[i + 1].x }));
		line.text = display(line.text);
		if (!line.text) continue;
		if (lettered) markup += letterLine(line, letters, size, tracking, words, family, color);
		else if (face) markup += houseLine(line, face, shape.textItalic ? .2 : 0, shape.textBold && (house.faces[0].range || house.faces.length < 2), size, tracking, words, color);
		else markup += '<text x="' + fmt(line.x) + '" y="' + fmt(line.y) + '" font-family="' + escape(family) + '" font-size="' + fmt(size) + '" fill="' + escape(color) + '" xml:space="preserve"' +
			(shape.textBold ? ' font-weight="700"' : '') + (shape.textItalic ? ' font-style="italic"' : '') +
			(tracking ? ' letter-spacing="' + fmt(tracking) + 'em"' : '') + (words ? ' word-spacing="' + fmt(words) + 'em"' : '') +
			(textCase === 'small' ? ' font-variant="small-caps"' : '') + (features ? ' style="' + features + '"' : '') +
			(line.width > 0 ? ' textLength="' + fmt(line.width) + '" lengthAdjust="spacingAndGlyphs"' : '') + '>' + escape(line.text) + '</text>';
		if (shape.textUnderline && line.width > 0) markup += '<path d="M' + fmt(line.x) + ' ' + fmt(line.y + size * .12) + 'h' + fmt(line.width) + '" stroke="' + escape(color) + '" stroke-width="' + fmt(Math.max(.6, size * .055)) + '"/>';
	}
	let stepBottom = 0;
	if (step) {
		const top = frame.cy - frame.h / 2 + room + padTop, figures = String(step).padStart(2, '0'), wide = figures.length * stepSize * .6;
		const at = align === 'start' ? x : align === 'end' ? x + contentWidth - wide : x + (contentWidth - wide) / 2;
		stepBottom = top + stepSize * .71;
		markup = '<path d="' + monoFigures(figures, at, top + stepSize * .71, stepSize) + '" fill="' + escape(context.stepColor || color) + '"/>' + markup;
	}
	if (standalone && shape.textEffect === 'pressed' && markup) markup = pressed(shape, size, painted) + markup + '</g>';
	let reach = null;
	if (standalone && shape.textEffect === 'garden' && markup) { const grown = garden(shape, size, painted, lines, lineHeight); if (grown) { markup = grown.back + markup + grown.front; reach = grown.reach; } }
	if (rotation && markup) markup = '<g transform="rotate(' + fmt(rotation * 180 / Math.PI) + ' ' + fmt(origin.x) + ' ' + fmt(origin.y) + ')">' + markup + '</g>';
	return { markup, bounds, ...(reach ? { reach: rotatedBox(reach, origin, rotation).bounds } : {}), box: rect, polygon: transformed.polygon, center: { x: x + contentWidth / 2, y: y + height / 2 }, origin, rotation, width: contentWidth, height, wrapWidth: wrapped.wrapWidth, measuredWidth, measuredHeight: height,
		requiredWidth: text ? wrapped.longest + insetLeft + insetRight : 0, requiredHeight: text || step ? height + insetTop + insetBottom : 0, lines, lineHeight, fontFamily: family, fontSize: size, cutout, labelRange, labelPos: fraction,
		baseline, align, ...(step ? {stepBlock, stepBottom} : {}) };
}

export { DRAW_TEXT_MAX, GARDEN_COLOURS, admitText, layoutText, letterInputFont, restoreLetters };
