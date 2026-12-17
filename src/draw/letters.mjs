// SPDX-License-Identifier: AGPL-3.0-only
const LETTER_PATH = /^(?:M\d+ \d+(?:[lc]-?\d+(?: -?\d+|-\d+)*)*z)+$/, LETTER_ID = /^[a-z][a-z0-9-]{0,31}$/, CAPITALS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
export const LETTER_LIMITS = Object.freeze({ glyph: 8000, set: 160000 });

export function admitLetterSet(raw) {
	try {
		if (raw instanceof Uint8Array || raw instanceof ArrayBuffer) raw = new TextDecoder('utf-8', { fatal: true }).decode(raw);
		if (typeof raw === 'string') { if (raw.length > LETTER_LIMITS.set + 8192) return null; raw = JSON.parse(raw); }
	} catch (_) { return null; }
	if (!raw || typeof raw !== 'object' || !LETTER_ID.test(raw.id) || typeof raw.name !== 'string' || !/^[\p{L}\p{N} ]{1,24}$/u.test(raw.name)) return null;
	const whole = (n, min, max) => Number.isInteger(n) && n >= min && n <= max;
	if (raw.em !== 1000 || !whole(raw.bearing, 0, 200) || !whole(raw.space, 100, 1000) || !raw.glyphs || typeof raw.glyphs !== 'object') return null;
	const glyphs = {};
	let bytes = 0;
	for (const [letter, glyph] of Object.entries(raw.glyphs)) {
		if (!/^[A-Z]$/.test(letter) || !Array.isArray(glyph) || !whole(glyph[0], 2 * raw.bearing + 1, 4000) || typeof glyph[1] !== 'string' || glyph[1].length > LETTER_LIMITS.glyph || !LETTER_PATH.test(glyph[1])) return null;
		bytes += glyph[1].length;
		glyphs[letter] = Object.freeze([glyph[0], glyph[1]]);
	}
	if (Object.keys(glyphs).length !== 26 || bytes > LETTER_LIMITS.set) return null;
	const text = value => typeof value === 'string' && value.length <= 400 ? value : '';
	return Object.freeze({ id: raw.id, name: raw.name, em: 1000, bearing: raw.bearing, space: raw.space, source: text(raw.source), books: Array.isArray(raw.books) ? Object.freeze(raw.books.map(text).filter(Boolean)) : Object.freeze([]), glyphs: Object.freeze(glyphs) });
}

export function letterGlyph(set, character) {
	return set && /^[A-Za-z]$/.test(character) ? set.glyphs[character.toUpperCase()] : null;
}

const CATALOGUE = [{"id":"field","name":"Field","bearing":30,"space":300,"advances":[1046,1045,1047,1058,1050,1017,1060,1026,1040,1071,1061,1056,1062,1079,1074,1032,1057,1052,1035,1026,1048,1062,1034,1061,1048,1042],"bytes":96902,"sha384":"VFsCE/7zS6Kkq/EW1/7NfYHVGoVXNUm0pWHdtJmzXwhWgJWBSKhNHuU0ODuGCar0"},{"id":"relief","name":"Relief","bearing":20,"space":300,"advances":[1165,1025,1046,1068,1058,1065,1094,1163,775,1086,1067,1073,1375,1135,1021,1011,885,1117,936,1151,1064,1131,1460,1015,1025,1041],"bytes":95172,"sha384":"tQctBake2gu7B/v5/1jC6XFt5smV5uVg7W7GdJXsJZBZ62Zc7crSP3zRkZPgQqgq"},{"id":"leaf","name":"Leaf","bearing":20,"space":300,"advances":[1049,1043,1058,1025,1032,1039,1039,1036,1055,1040,1042,1073,1032,1055,1058,1027,1031,1027,1043,1047,1033,1036,1036,1106,1064,999],"bytes":134918,"sha384":"DtSKWtWhiitlNOfjx9o5Jf0FYcpWLw4nmWAjo1eAA3FOvs2OjB2hddHlRCnrtZ7g"},{"id":"arabesque","name":"Arabesque","bearing":20,"space":300,"advances":[1033,1035,1030,1038,1042,1029,1044,1026,1019,1032,908,1033,1044,1057,1060,1030,1038,1025,1033,1078,1056,1039,1055,1040,902,1046],"bytes":136035,"sha384":"Zx2z2bEpD4VNkIccLejcUY68eqAFraPEN7hqsqkcVqHOKGvsSMqbLLiXXklvZINl"},{"id":"silhouette","name":"Silhouette","bearing":30,"space":300,"advances":[839,739,707,770,780,739,797,799,693,693,721,692,699,782,779,711,914,787,809,773,741,686,748,764,807,795],"bytes":159609,"sha384":"yJFqFaXJbR2Q11MIpd9hm7VfgQTh3tTgzzTo16dE7XC++oPW4rjC8VPGzQL6ysGm"},{"id":"gothic","name":"Gothic","bearing":20,"space":300,"advances":[1076,1062,1050,1068,1053,1061,1046,1046,1060,1060,1068,1047,1029,1037,1043,1063,1057,1069,1063,1062,1079,1079,1064,1056,1061,1058],"bytes":133989,"sha384":"1Z4TVWlUCBFMbokiOOv0bH+kpv5URb0ZXcKViavW4AzXAPHJHYUwptkpbtewmRHu"},{"id":"sugar","name":"Sugar","bearing":20,"space":300,"advances":[1308,1130,1124,1120,1120,1115,1119,1179,742,1112,1113,1123,1595,1106,1115,1126,1058,1122,1112,1102,1208,1319,1745,1137,1110,1135],"bytes":98129,"sha384":"pKFipDD9EjCMjWgTouGXD9Qb67Ce6egwEm7+I/jRB0ceWcoXWJqMFVld8aDjrTto"},{"id":"illuminated-1490","name":"Illuminated 1490","bearing":25,"space":300,"advances":[1164,1027,1043,956,861,770,988,1075,482,601,943,801,1103,1156,1137,761,1048,1036,829,1037,1064,1136,1358,1195,1063,1152],"bytes":150674,"sha384":"ip8RRkR+l19u9ra74hla3wQTTbrbbfa1dDREkyUYVbgmpY/3aZBAjnCHVp2QCCRd"},{"id":"tuscan-1845","name":"Tuscan 1845","bearing":25,"space":300,"advances":[1344,1065,937,1170,1079,1083,1095,1277,748,655,1298,1016,1418,1215,899,1022,1030,1271,877,1137,1280,1336,1736,1338,1250,1180],"bytes":148919,"sha384":"45c0TGPQ5Ykv1pt1EJskYIFzlmvTCymrMfauLN7dXdzJHZwKfjDUNqUr3SRDuw2L"},{"id":"renaissance-alphabet","name":"Renaissance alphabet","bearing":25,"space":300,"advances":[1210,1169,987,1133,1038,968,1305,1249,563,557,1203,1019,1435,955,1118,998,969,1207,974,959,1060,1382,2188,1249,1070,1173],"bytes":153801,"sha384":"uC1wBOUEyddvcYKtZFm1ZJkmjcRD/3zQeYqJ3F6Dt1I2GcvcIDkf1dusUzCwCpBE"}];
export const LETTER_SETS = Object.freeze(CATALOGUE.map(entry => Object.freeze({ ...entry, advances: Object.freeze(entry.advances) })));
const HELD = new Map(), KEPT = new Map(), SHOWN = new Map();

export function holdLetterSet(raw) {
	const set = admitLetterSet(raw);
	if (!set || !LETTER_SETS.some(entry => entry.id === set.id)) return null;
	HELD.set(set.id, set); SHOWN.delete(set.id);
	return set;
}
export function letterSetHeld(id) { return HELD.has(id); }

export function keepLetterGlyph(id, letter, path) {
	if (HELD.has(id) || !LETTER_SETS.some(entry => entry.id === id) || letter.length !== 1 || !CAPITALS.includes(letter) || typeof path !== 'string' || path.length > LETTER_LIMITS.glyph || !LETTER_PATH.test(path)) return false;
	if (!KEPT.has(id)) KEPT.set(id, new Map());
	if (!KEPT.get(id).has(letter)) { KEPT.get(id).set(letter, path); SHOWN.delete(id); }
	return true;
}

export function letterSet(id) {
	if (HELD.has(id)) return HELD.get(id);
	if (SHOWN.has(id)) return SHOWN.get(id);
	const entry = LETTER_SETS.find(item => item.id === id);
	if (!entry) return null;
	const kept = KEPT.get(id), shown = Object.freeze({ id, name: entry.name, em: 1000, bearing: entry.bearing, space: entry.space,
		glyphs: Object.freeze(Object.fromEntries([...CAPITALS].map((c, i) => [c, Object.freeze([entry.advances[i], kept?.get(c) || null])]))) });
	SHOWN.set(id, shown);
	return shown;
}
