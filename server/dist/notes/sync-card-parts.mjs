// SPDX-License-Identifier: AGPL-3.0-only
import {sha256State} from '../kit/ledger/hash.mjs';

export const CARDS_AREA = '.rapier-cards', CARDS_ABOUT = CARDS_AREA + '/about.json';
const te = new TextEncoder(), PART = /^\.rapier-cards\/(?:about|[0-9a-f]{2})\.json$/, PARTS = 32;
export const cardPart = name => PART.test(name);
const homes = new Map();
export function cardHome(note) {
	let home = homes.get(note);
	if (!home) {
		const h = sha256State(); h.update(te.encode(note.normalize('NFC').toLowerCase()));
		if (homes.size > 65536) homes.clear();
		homes.set(note, home = CARDS_AREA + '/' + (parseInt(h.finish().slice(0, 2), 16) % PARTS).toString(16).padStart(2, '0') + '.json');
	}
	return home;
}
export const markOf = text => { const h = sha256State(); h.update(te.encode(text)); return h.finish().slice(0, 16); };
export const cleanMarks = marks => Array.isArray(marks) ? [...new Set(marks)].filter(mark => typeof mark === 'string' && /^[0-9a-f]{16}$/.test(mark)).sort() : [];
export const cardMarks = (name, card) => { const marks = cleanMarks(card?.marks); return marks.length ? marks : [markOf(typeof card?.was?.file === 'string' ? card.was.file : name)]; };
export function cardPartDocument(name, value) {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
	if (name === CARDS_ABOUT) return {...value, notes: {}};
	const notes = value.notes && typeof value.notes === 'object' && !Array.isArray(value.notes)
		? Object.fromEntries(Object.entries(value.notes).filter(([note]) => cardHome(note) === name)) : value.notes;
	return {version: value.version, notes, sections: {at: 0, list: []}};
}
export function cardPartText(name, document) {
	if (name === CARDS_ABOUT) { const {notes: _notes, ...about} = document; return JSON.stringify(about); }
	return JSON.stringify({version: 1, notes: Object.fromEntries(Object.entries(document.notes).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0))});
}
export function splitCards(document) {
	const homesOf = new Map();
	for (const [note, row] of Object.entries(document.notes)) {
		const home = cardHome(note);
		if (!homesOf.has(home)) homesOf.set(home, {notes: {}});
		Object.defineProperty(homesOf.get(home).notes, note, {value: row, enumerable: true, configurable: true, writable: true});
	}
	const out = new Map([[CARDS_ABOUT, cardPartText(CARDS_ABOUT, document)]]);
	for (const [home, part] of homesOf) out.set(home, cardPartText(home, part));
	return out;
}
