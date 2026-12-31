import {noteFileName, orderAfter} from './model.mjs';
import {readZipEntries, zipOversizeSkip} from './zip.mjs';
import {importTags, literalInline, literalLine} from './import.mjs';
import {parseFrontMatter, serializeFrontMatter, ownsField} from './frontmatter.mjs';
import {readImportText, reportCharacterChange, finishImportCharacters, literalImportSource} from './import-characters.mjs';

const ID_SUFFIX = / [0-9a-f]{32}$/i;
const stripId = name => name.replace(ID_SUFFIX, '');
function splitExt(name) { const m = /^(.*)(\.[^./]*)$/.exec(name); return m ? [m[1], m[2]] : [name, '']; }
function basename(path) { const s = String(path).split(/[\\/]/); return s.at(-1); }

const IMAGE_MIME = {png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', bmp: 'image/bmp', heic: 'image/heic', heif: 'image/heic'};
function imageMime(ext) { return IMAGE_MIME[ext.replace(/^\./, '').toLowerCase()] || null; }
const trimPropertySpace = text => String(text).replace(/^[ \t\r\n\f]+|[ \t\r\n\f]+$/g, '');
function oneLine(s) { return trimPropertySpace(String(s).replace(/[ \t\r\n\f]+/g, ' ')); }

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
function notionDay(v) {
	const m = /^([A-Za-z]+) (\d{1,2}), (\d{4})(?: (\d{1,2}):(\d{2}) (AM|PM))?$/.exec(v), month = m ? MONTHS.indexOf(m[1].toLowerCase()) : -1;
	if (month < 0) return null;
	const two = n => String(n).padStart(2, '0'), day = m[3] + '-' + two(month + 1) + '-' + two(m[2]);
	return m[4] ? day + 'T' + two(Number(m[4]) % 12 + (m[6] === 'PM' ? 12 : 0)) + ':' + m[5] : day;
}
function columnReading(values) {
	const readings = [v => v === 'Yes' ? true : v === 'No' ? false : null, v => Number.isFinite(Number(v)) && String(Number(v)) === v ? Number(v) : null, notionDay];
	return values.length && readings.find(read => values.every(v => read(v) !== null)) || (v => v);
}
function withFields(text, row) {
	const parsed = parseFrontMatter(text), held = new Set(parsed.fields.map(field => field.key));
	const put = new Map(row.properties.filter(p => p.field && !held.has(p.key)).map(p => [p.key, p.value]));
	if (put.size) try { text = serializeFrontMatter(parsed, put); } catch (_) { put.clear(); }
	return {text, owned: p => p.field && put.has(p.key)};
}
function withoutSaid(body, properties, owned) {
	const pieces = body.match(/[^\r\n]*(?:\r\n|\r|\n)|[^\r\n]+$/g) || [], left = properties.filter(p => !owned(p));
	for (let at = pieces.findIndex(piece => piece.trim()) + 1; at && at < pieces.length; at++) {
		const line = pieces[at].trim(); if (!line) continue;
		const said = properties.find(p => p.said === line); if (!said) break;
		if (owned(said)) pieces[at] = ''; else if (left.includes(said)) left.splice(left.indexOf(said), 1);
	}
	return {body: pieces.join(''), lines: left.map(p => p.line)};
}

function parseCsv(text) {
	const rows = []; let row = [], field = '', quoted = false;
	const s = String(text).replace(/\r\n?/g, '\n');
	for (let i = 0; i < s.length; i++) {
		const c = s[i];
		if (quoted) { if (c === '"') { if (s[i + 1] === '"') { field += '"'; i++; } else quoted = false; } else field += c; }
		else if (c === '"') quoted = true;
		else if (c === ',') { row.push(field); field = ''; }
		else if (c === '\n') { row.push(field); rows.push(row); row = []; field = ''; }
		else field += c;
	}
	if (quoted) throw new Error('unterminated quoted CSV field');
	if (field.length || row.length) { row.push(field); rows.push(row); }
	return rows;
}

const CREATED_HEADER = /^(?:created|created time|creation date)$/i;
const MODIFIED_HEADER = /^(?:updated|modified|edited|last edited time|last edited|updated time|modified time)$/i;
function dateFromRow(headers, values, pattern) {
	for (let i = 0; i < headers.length; i++) {
		if (!pattern.test(headers[i])) continue;
		if (!/(?:Z|[+-]\d{2}:?\d{2})$/i.test(values[i] || '')) continue;
		const t = Date.parse(values[i]);
		if (Number.isFinite(t)) return t;
	}
	return undefined;
}

const calloutsAsQuotes = text => text.replace(/^<aside>[ \t]*\r?\n([\s\S]*?)^<\/aside>[ \t]*$/gm, (whole, inner) => {
	const eol = /\r\n/.test(whole) ? '\r\n' : '\n', lines = inner.split(/\r?\n/);
	while (lines.length && !lines.at(-1).trim()) lines.pop();
	return lines.length ? lines.map(line => line ? '> ' + line : '>').join(eol) : whole;
});

export async function importNotion(entries, options) {
	const list = Array.isArray(entries) ? entries : [];
	const existing = Array.isArray(options && options.existing) ? options.existing.filter(n => typeof n === 'string') : [];
	const lastOrder = typeof (options && options.lastOrder) === 'string' ? options.lastOrder : '';
	const skipped = [];

	const collected = [];
	for (const e of list) {
		if (!e || typeof e.name !== 'string') continue;
		if (/\.zip$/i.test(e.name) && e.bytes && e.text === undefined) {
			const start = collected.length;
			try {
				for await (const z of readZipEntries(e.bytes)) collected.push({...z, rootId: e.rootId});
			} catch (error) { collected.length = start; skipped.push({name: e.name, why: 'could not be read as a zip: ' + String((error && error.message) || error)}); }
		} else if (e.oversize || e.text !== undefined || e.bytes !== undefined) collected.push({...e});
	}
	const named = collected.filter(e => { if (!e.oversize) return true; skipped.push(zipOversizeSkip(e)); return false; });
	for (const e of named) {
		e.name = e.name.replace(/\\/g, '/'); e.sourceName = e.sourceName || e.name;
		e.characterWarnings = [];
		if (/\.(md|csv)$/i.test(e.name)) {
			try { e.text = readImportText(e, e.characterWarnings); }
			catch (error) { skipped.push({name: e.sourceName, why: error.message}); }
		}
	}
	if (named.length && named.every(e => e.name.includes('/'))) {
		const first = named[0].name.split('/')[0];
		if (named.every(e => e.name.split('/')[0] === first)) for (const e of named) e.name = e.name.slice(first.length + 1);
	}

	const mdEntries = named.filter(e => /\.md$/i.test(e.name) && typeof e.text === 'string');
	let csvEntries = named.filter(e => /\.csv$/i.test(e.name) && typeof e.text === 'string');
	const views = [];
	for (const all of csvEntries.filter(e => /[ _][0-9a-f]{32}_all\.csv$/i.test(e.name))) {
		all.name = all.name.replace(/_all\.csv$/i, '.csv');
		const view = csvEntries.find(e => e !== all && e.name === all.name);
		if (view) views.push({view, all});
	}
	csvEntries = csvEntries.filter(e => !views.some(row => row.view === e));
	const pictureEntries = named.filter(e => e.bytes && imageMime(splitExt(basename(e.name))[1]));

	const pictures = pictureEntries.map(e => ({name: e.sourceName, sourceName: e.sourceName, rootId: e.rootId ?? '', bytes: e.bytes, mime: imageMime(splitExt(e.name)[1])}));
	for (const e of named) if (!mdEntries.includes(e) && !csvEntries.includes(e) && !pictureEntries.includes(e)) skipped.push({name: e.sourceName, rootId: e.rootId ?? '', byteLength: e.bytes?.length, attachment: true, why: 'unsupported attachment retained in source export'});
	const mdByTitle = new Map();
	for (const page of mdEntries) {
		const title = stripId(splitExt(basename(page.name))[0]);
		if (!mdByTitle.has(title)) mdByTitle.set(title, []);
		mdByTitle.get(title).push(page);
	}
	function categoryFor(path, ownTitle) {
		const parts = path.split('/'); parts.pop();
		if (!parts.length) return '';
		let name = stripId(parts.at(-1));
		if (name === ownTitle) { parts.pop(); if (!parts.length) return ''; name = stripId(parts.at(-1)); }
		return name;
	}

	const claims = new Map(), standalone = [], damagedCsv = [];
	for (const csv of csvEntries) {
		let rows; try { rows = parseCsv(csv.text); } catch (error) {
			damagedCsv.push({entry: csv, why: 'CSV structure is damaged: ' + String(error?.message || error)}); continue;
		}
		if (!rows.length) { skipped.push({name: csv.name, why: 'empty CSV'}); continue; }
		const headers = rows[0].map(h => trimPropertySpace(h));
		if (!headers.length || !headers[0]) { skipped.push({name: csv.name, why: 'no column to use as a title'}); continue; }
		const dbTitle = stripId(splitExt(basename(csv.name))[0]);
		const reads = headers.map((_, i) => columnReading(rows.slice(1).map(row => trimPropertySpace(row[i] || '')).filter(Boolean)));
		const lineWarnings = [];
		reportCharacterChange(csv.text, csv.text.replace(/\r\n?/g, '\n'), lineWarnings, 'CSV line endings');
		for (const [rowIndex, values] of rows.slice(1).entries()) {
			if (!values.some(value => trimPropertySpace(value))) continue;
			const title = trimPropertySpace(values[0] || '') || 'Untitled row ' + (rowIndex + 2);
			const warnings = [...(csv.characterWarnings || []), ...(trimPropertySpace(values[0] || '') ? [] : [{code: 'row_untitled', message: 'Row has no title; its remaining values were kept in a separately named note.'}])];
			warnings.push(...lineWarnings);
			warnings.push({code: 'database_properties', message: 'Relations and formulas came as plain text.'});
			const properties = [], tags = [], names = new Set();
			for (let i = 1; i < Math.max(headers.length, values.length); i++) {
				const v = values[i] || '', word = trimPropertySpace(v), key = headers[i] || '';
				if (!v) continue;
				const field = !!word && !!key && !names.has(key) && !/[\r\n]/.test(word) && !/^tags?$/i.test(key) && !ownsField(key);
				names.add(key);
				properties.push({key, field, value: field ? reads[i](word) : null, said: key + ': ' + word, line: literalLine(key || 'Column ' + (i + 1)) + ': ' + v.split('\n').map(literalLine).join('  \n')});
			}
			for (let i = 1; i < Math.min(headers.length, values.length); i++) if (/^tags?$/i.test(headers[i])) { const names = String(values[i] || '').split(','); for (const name of names) reportCharacterChange(name, trimPropertySpace(name), warnings, 'CSV tag display name'); tags.push(...names.map(tag => trimPropertySpace(tag)).filter(Boolean)); }
			if (values.length > headers.length) warnings.push({code: 'csv_extra_columns', message: 'Values beyond the named columns were kept by column number.'});
			const created = dateFromRow(headers, values, CREATED_HEADER), modified = dateFromRow(headers, values, MODIFIED_HEADER);
			const queue = mdByTitle.get(title) || [];
			const directory = csv.name.replace(/\.csv$/i, '') + '/';
			const candidates = queue.filter(page => page.name.slice(0, page.name.lastIndexOf('/') + 1) === directory);
			const md = candidates.length === 1 ? candidates[0] : null;
			if (md) queue.splice(queue.indexOf(md), 1);
			if (md) claims.set(md, {properties, tags, created, modified, sourceName: csv.sourceName, warnings});
			else standalone.push({title: oneLine(title), sourceItem: 'row:' + (rowIndex + 2), properties, tags, created, modified, category: dbTitle, sourceName: csv.sourceName, rootId: csv.rootId ?? '', warnings: [...warnings, {code: candidates.length > 1 ? 'row_ambiguous' : 'row_unmatched', message: 'CSV row kept as a separate note because its own page could not be identified uniquely.'}]});
		}
	}

	const pool = existing.slice(), built = [], seenSections = new Set(), sections = [];
	function addSection(name) { if (name && !seenSections.has(name.toLowerCase())) { seenSections.add(name.toLowerCase()); sections.push(name); } }
	for (const row of damagedCsv) built.push({...literalImportSource({...row.entry, name: row.entry.sourceName}, pool, row.why, [...(row.entry.characterWarnings || [])], 'csv'), created: -Infinity});

	for (const e of mdEntries) {
		try {
			const ownTitle = stripId(splitExt(basename(e.name))[0]);
			const claim = claims.get(e), fielded = claim ? withFields(String(e.text), claim) : {text: String(e.text)};
			const front = parseFrontMatter(fielded.text), said = claim ? withoutSaid(front.body, claim.properties, fielded.owned) : {body: front.body, lines: []};
			let text = calloutsAsQuotes(said.body);
			const warnings = [...(e.characterWarnings || [])];
			if (/<(?:aside|table|iframe|object|embed)\b/i.test(text)) warnings.push({code: 'html_retained', message: 'Rich block retained as its original HTML; editor-specific presentation may differ.'});
			warnings.push(...(claim?.warnings || []));
			if (said.lines.length) {
				const eol = /\r\n|\r|\n/.exec(text)?.[0] || '\n';
				const first = /[^\r\n]*\S[^\r\n]*(?:\r\n|\r|\n|$)/.exec(text);
				const at = first ? first.index + first[0].length : text.length;
				const prefix = text.slice(0, at), rest = text.slice(at);
				text = prefix + (prefix && !/[\r\n]$/.test(prefix) ? eol : '') + eol
					+ said.lines.join('\n').replace(/\n/g, eol) + eol + (rest && !/^[\r\n]/.test(rest) ? eol : '') + rest;
			}
			text = (front.present ? front.bom + front.block : '') + text;
			const category = categoryFor(e.name, ownTitle);
			if (category) addSection(category);
			const file = noteFileName(text, pool); pool.push(file);
			const entry = {order: '', pinned: false, skill: false, archived: false, trashed: false, colour: ''};
			if (category) entry.category = category;
			const modified = claim && claim.modified;
			if (modified !== undefined) entry.modified = modified;
			built.push({file, text: importTags(text, claim?.tags || [], warnings, e.name), entry, sourceName: e.sourceName, rootId: e.rootId ?? '', propertySourceName: claim?.sourceName, warnings, created: claim?.created ?? -Infinity});
		} catch (_) { skipped.push({name: e.name, why: 'could not be read'}); }
	}
	for (const row of standalone) {
		try {
			const fielded = withFields('# ' + literalInline(row.title) + '\n', row), lines = row.properties.filter(p => !fielded.owned(p)).map(p => p.line);
			const text = fielded.text + (lines.length ? '\n' + lines.join('\n') + '\n' : '');
			if (row.category) addSection(row.category);
			const file = noteFileName(text, pool); pool.push(file);
			const entry = {order: '', pinned: false, skill: false, archived: false, trashed: false, colour: ''};
			if (row.category) entry.category = row.category;
			if (row.modified !== undefined) entry.modified = row.modified;
			built.push({file, text: importTags(text, row.tags, row.warnings, row.title), entry, sourceName: row.sourceName, sourceItem: row.sourceItem, rootId: row.rootId, warnings: row.warnings, created: row.created ?? -Infinity});
		} catch (_) { skipped.push({name: row.title, why: 'could not be read'}); }
	}

	const byNewest = built.toSorted((a, b) => b.created - a.created);
	let last = lastOrder;
	for (const n of byNewest) { last = orderAfter(last); n.entry.order = last; if (Number.isFinite(n.created) && n.entry.created === undefined) n.entry.created = Math.round(n.created); }

	const read = csv => built.filter(note => note.propertySourceName === csv.sourceName || note.sourceName === csv.sourceName).map(note => note.file);
	return finishImportCharacters({notes: built.map(({created, ...note}) => note), skipped, sections, pictures, consumed: [...views.map(({view, all}) => ({name: view.sourceName, rootId: view.rootId ?? '', files: read(all)})), ...csvEntries.filter(csv => read(csv).length).map(csv => ({name: csv.sourceName, rootId: csv.rootId ?? '', files: read(csv)}))]});
}
