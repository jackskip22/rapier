const _rapierNotesFieldKey = key => _rapierNotesSearchModule().fieldName(key);
function _rapierNotesFieldWords(value) { return value === true ? 'Yes' : value === false ? 'No' : Array.isArray(value) ? value.map(_rapierNotesFieldWords).join(', ') : value == null ? '' : String(value); }
let _rapierNotesFieldDay;
function _rapierNotesFieldDate(value) {
	if (Array.isArray(value)) return value.map(_rapierNotesFieldDate).join(', ');
	const [year, month, day] = String(value ?? '').split('-').map(Number), date = new Date(year, month - 1, day);
	return date.getMonth() === month - 1 && date.getDate() === day ? (_rapierNotesFieldDay ||= new Intl.DateTimeFormat(undefined, {year: 'numeric', month: '2-digit', day: '2-digit'})).format(date) : _rapierNotesFieldWords(value);
}
function _rapierNotesFieldSaid(value) { const words = _rapierNotesFieldWords(value); return typeof value === 'boolean' ? globalThis.RapierWords?.say(words) ?? words : words; }
function _rapierNotesFieldRead(words) { const s = words.trim(), n = Number(s); return s && Number.isFinite(n) && String(n) === s ? n : s; }
function _rapierNotesFieldSet(id, key, value) {
	const state = _rapierNotes;
	return state.fieldTurn = (state.fieldTurn || Promise.resolve()).then(async () => {
		const notes = state.index.notes, file = notes[state.current]?.id === id ? state.current : Object.keys(notes).find(name => notes[name].id === id);
		const done = !!file && await _rapierNotesWriteField(file, key, value === '' || Array.isArray(value) && !value.length ? undefined : value);
		if (state.open) _rapierNotesRender();
		return done;
	}).catch(error => { showToast('Couldn’t change the field.', 'error', null, error); return false; });
}
function _rapierNotesFieldsFace(sheet, file, button) {
	const state = _rapierNotes, M = _rapierNotesModel(), S = _rapierNotesSearchModule(), F = globalThis.RapierNotesFrontMatter, entry = state.index.notes[file], id = entry.id;
	const own = new Map(F.noteFields(state.texts.get(file) || '').map(([key, value]) => [_rapierNotesFieldKey(key), {key, value}])), rows = new Map();
	const section = M.sectionOf(entry, state.index.sections), sidx = _rapierNotesLib.sidx;
	if (sidx && (state.index.sections || []).some(s => s.name === section))
		for (const {key, values} of S.fieldColumns(sidx, M.sortedSection(state.index, section))) rows.set(_rapierNotesFieldKey(key), {key, value: undefined, values});
	for (const [name, {key, value}] of own) rows.set(name, {key, value, values: rows.get(name)?.values || [value]});
	const again = done => { if (sheet.classList.contains('rapier-notes-sheet--open') && state.sheetMode === 'fields') _rapierNotesOpenSheet(null, 'fields'); return done; };
	const set = (key, value) => _rapierNotesFieldSet(id, key, value).then(done => done || again(done));
	const draw = ({key, value, values}) => {
		const kind = F.fieldKind(values), row = _rapierNotesEl('div', 'rapier-notes-field'), name = _rapierNotesEl('span', 'rapier-notes-field-name', key); name.dir = 'auto';
		row.append(name);
		if (kind === 'yes' || kind === 'choice') {
			const chips = _rapierNotesEl('div', 'rapier-notes-chips'); chips.setAttribute('role', 'group'); chips.setAttribute('aria-label', key);
			for (const choice of kind === 'yes' ? [true, false] : new Set([...values, value].flat().filter(v => !S.fieldEmpty(v)))) {
				const chip = button('field-pick', _rapierNotesFieldSaid(choice), 'rapier-notes-chip'), worn = on => { chip.classList.toggle('rapier-notes-chip--worn', on); chip.setAttribute('aria-pressed', String(on)); };
				chip.dir = 'auto'; chip.dataset.notesField = key + '\n' + choice; worn([value].flat().includes(choice));
				chip.addEventListener('click', () => {
					const on = chip.getAttribute('aria-pressed') !== 'true', list = Array.isArray(value);
					if (!list) for (const other of chips.children) { other.classList.remove('rapier-notes-chip--worn'); other.setAttribute('aria-pressed', 'false'); }
					worn(on);
					void set(key, list ? [...chips.children].filter(c => c.getAttribute('aria-pressed') === 'true').map(c => c._rapierNotesChoice) : on ? choice : undefined);
				});
				chip._rapierNotesChoice = choice; chips.appendChild(chip);
			}
			row.appendChild(chips); return row;
		}
		const input = _rapierNotesEl('input', 'rapier-notes-search'); input.type = kind === 'text' ? 'text' : kind; input.autocomplete = 'off'; input.setAttribute('aria-label', key); input.dataset.notesField = key;
		if (kind === 'text') input.dir = 'auto'; if (kind === 'number') input.step = 'any';
		input.value = _rapierNotesFieldWords(value);
		input.readOnly = Array.isArray(value) && value.some(v => String(v).includes(','));
		input.addEventListener('change', () => { if (input.validity.badInput) return; void set(key, Array.isArray(value) ? input.value.split(',').map(_rapierNotesFieldRead).filter(v => v !== '') : kind === 'number' && input.value ? Number(input.value) : _rapierNotesFieldRead(input.value)); });
		row.appendChild(input); return row;
	};
	for (const field of rows.values()) sheet.appendChild(field.row = draw(field));
	const form = _rapierNotesEl('form', 'rapier-notes-label-form rapier-notes-field-new');
	const field = (word, max) => { const input = _rapierNotesWordBox(word, word, max); input.dir = 'auto'; return input; };
	const name = field('Name', 64), value = field('Value', 256), add = button('field-add', 'Add', 'rapier-notes-btn', null); add.type = 'submit';
	name.dataset.notesFieldNew = ''; form.append(name, value, add); sheet.appendChild(form);
	form.addEventListener('submit', evt => {
		evt.preventDefault();
		const key = name.value.trim(), words = value.value.trim();
		if (!key || !words) { (key ? value : name).focus(); return; }
		if (F.ownsField(key)) { showToast('Couldn’t change the field.', 'info'); return; }
		const at = _rapierNotesFieldKey(key), held = rows.get(at), said = /^(?:yes|true)$/i.test(words) ? true : /^(?:no|false)$/i.test(words) ? false : _rapierNotesFieldRead(words);
		name.value = value.value = ''; name.focus({preventScroll: true});
		void _rapierNotesFieldSet(id, held?.key || key, said).then(done => {
			if (!done) { if (!name.value && !value.value) { name.value = key; value.value = words; } return; }
			if (!form.isConnected) return;
			const field = {key: held?.key || key, value: said, values: [...held?.values || [], said]};
			field.row = draw(field); if (held?.row) held.row.replaceWith(field.row); else sheet.insertBefore(field.row, form);
			rows.set(at, field); form.scrollIntoView({block: 'nearest'});
		});
	});
}
async function _rapierNotesFieldsOpen(file) {
	const state = _rapierNotes;
	await _rapierNotesTexts([file]); if (!state.open || !state.index.notes[file] || state.texts.get(file) == null) return;
	state.fieldsFile = file; _rapierNotesOpenSheet(null, 'fields');
}

const RAPIER_NOTES_TABLE_ROW = 50, RAPIER_NOTES_TABLE_WIDE = 700;
const _rapierNotesTables = new Map();
const _rapierNotesSectionOwn = id => (_rapierNotes.index?.sections || []).find(s => s.name === id);
function _rapierNotesFieldsHead(section, id, files, closed) {
	const own = _rapierNotesSectionOwn(id), notes = _rapierNotesLib.sidx?.notes, table = own?.view === 'table';
	const offered = !!own && !closed && !_rapierNotes.reorder && files.length > 0 && (table || !!notes && files.some(file => notes.get(file)?.props));
	let word = section.querySelector('.rapier-notes-section-view');
	section.classList.toggle('rapier-notes-section--fields', offered);
	if (!offered) { word?.remove(); return false; }
	if (!word) { word = _rapierNotesEl('button', 'rapier-notes-section-view'); word.type = 'button'; word.dataset.notesAct = 'section-view'; word.dataset.notesSectionName = id; section.insertBefore(word, section.querySelector('.rapier-notes-grid')); }
	const says = table ? 'Cards' : 'Table'; if (word.textContent !== says) word.textContent = says;
	return table;
}
function _rapierNotesSectionView(id) { const state = _rapierNotes; return state.viewTurn = (state.viewTurn || Promise.resolve()).then(() => _rapierNotesSectionTurn(id)); }
async function _rapierNotesSectionTurn(id) {
	const state = _rapierNotes, was = state.index;
	state.index = _rapierNotesModel().setSectionView(was, id, _rapierNotesSectionOwn(id)?.view === 'table' ? '' : 'table');
	_rapierNotesRender();
	try { await _rapierNotesWriteIndex(); }
	catch (error) { state.index = was; _rapierNotesRender(); showToast('Couldn’t save the section.', 'error', null, error); }
}
function _rapierNotesTableSort(id, key) {
	const at = _rapierNotesTables.get(id) || {}, same = at.key === key && at.sort;
	_rapierNotesTables.set(id, {key, sort: !same ? 'up' : at.sort === 'up' ? 'down' : ''});
	const grid = _rapierNotes.grids[id]; if (grid?._rapierNotesTable) _rapierNotesTablePaint(grid, id, grid._rapierNotesTable.own);
}
function _rapierNotesTableDrop(grid) { grid._rapierNotesTable = null; grid.classList.remove('rapier-notes-grid--table', 'rapier-notes-grid--wide'); grid.replaceChildren(); }
function _rapierNotesTablePaint(grid, id, files) {
	const S = _rapierNotesSearchModule(), sidx = _rapierNotesLib.sidx, wide = grid.parentElement.clientWidth >= RAPIER_NOTES_TABLE_WIDE;
	const own = files, all = sidx ? S.fieldColumns(sidx, files) : [], at = _rapierNotesTables.get(id) || {}, key = (all.find(c => c.key === at.key) || all[0])?.key;
	if (sidx && at.sort && key === at.key) files = S.sortByField(sidx, files, key, at.sort === 'down');
	let table = grid._rapierNotesTable;
	if (!table?.body.isConnected) {
		const head = _rapierNotesEl('div', 'rapier-notes-table-head'), body = _rapierNotesEl('div', 'rapier-notes-table-body');
		table = grid._rapierNotesTable = {head, body, rows: new Map()};
		grid.style.height = ''; grid.classList.add('rapier-notes-grid--table'); grid.replaceChildren(head, body);
		grid.setAttribute('role', 'group'); body.setAttribute('role', 'list'); body.setAttribute('aria-label', id);
	}
	grid.classList.toggle('rapier-notes-grid--wide', wide);
	table.own = own; table.files = files; table.columns = wide ? all : all.filter(c => c.key === key); table.wide = wide;
	if (wide) {
		const words = c => c.kind === 'text' || c.kind === 'choice';
		grid.style.setProperty('--notes-fields', 'minmax(200px,2fr)' + all.map(c => words(c) ? ' minmax(136px,1.2fr)' : ' minmax(112px,.8fr)').join(''));
		grid.style.setProperty('--notes-fields-w', all.reduce((sum, c) => sum + (words(c) ? 136 : 112), 200) + 'px');
	}
	const names = all.map(({key: name, kind}) => {
		const on = name === key && !!at.sort, b = _rapierNotesEl('button', wide ? 'rapier-notes-table-name' : 'rapier-notes-chip' + (name === key ? ' rapier-notes-chip--worn' : ''), name + (on ? at.sort === 'down' ? ' ↓' : ' ↑' : ''));
		b.type = 'button'; if (!wide) b.dir = 'auto'; b.dataset.notesAct = 'table-sort'; b.dataset.notesSectionName = id; b.dataset.notesField = name; b.dataset.kind = kind; b.setAttribute('aria-pressed', String(name === key && (!wide || on)));
		return b;
	});
	const keep = _rapierNotesKeepFocus(table.head), across = table.head.scrollLeft;
	table.head.replaceChildren(...wide && names.length ? [_rapierNotesEl('span')] : [], ...names); table.head.hidden = !names.length; table.head.scrollLeft = across; keep();
	table.body.style.height = files.length * RAPIER_NOTES_TABLE_ROW - 2 + 'px';
	_rapierNotesTableRows(grid, true);
}
function _rapierNotesTableRow(table, file, locked) {
	const S = _rapierNotesSearchModule(), sidx = _rapierNotesLib.sidx, note = sidx?.notes.get(file);
	const title = locked ? 'Locked note' : _rapierNotesTitle(file) || note?.title || note?.excerpt || file.replace(/\.md$/i, '');
	const values = table.columns.map(({key, kind}) => ({kind, key, words: note ? (kind === 'date' ? _rapierNotesFieldDate : _rapierNotesFieldSaid)(S.fieldValue(sidx, file, key)) : ''}));
	const sign = JSON.stringify([title, table.wide, values]), held = table.rows.get(file);
	if (held?._rapierNotesSign === sign) return held;
	const row = _rapierNotesEl('div', 'rapier-notes-table-row'), open = _rapierNotesEl('button', 'rapier-notes-table-title', title); row._rapierNotesSign = sign; row.setAttribute('role', 'listitem');
	(table.wide ? open : row).dir = 'auto'; open.type = 'button'; open.dataset.notesAct = locked ? 'open-locked' : 'table-open'; if (locked) open.dataset.notesLocked = locked.id; else open.dataset.notesRow = file;
	row.append(open);
	if (values.length && !locked) {
		const fields = _rapierNotesEl('button', 'rapier-notes-table-values'); fields.type = 'button'; fields.dataset.notesAct = 'table-fields'; fields.dataset.notesRow = file;
		fields.setAttribute('aria-label', [title, ...values.filter(v => v.words).map(v => v.key + ' ' + v.words)].join(', '));
		for (const {kind, words} of values) { const cell = _rapierNotesEl('span', '', words); if (kind === 'text' || kind === 'choice') cell.dir = 'auto'; cell.dataset.kind = kind; fields.append(cell); }
		row.append(fields);
	}
	if (held) { const at = [...held.children].indexOf(document.activeElement); held.replaceWith(row); if (at >= 0) row.children[at]?.focus({preventScroll: true}); }
	return row;
}
function _rapierNotesTableRows(grid, fresh = false) {
	const state = _rapierNotes, table = grid._rapierNotesTable; if (!table || grid.parentElement.hidden) return;
	const top = table.body.getBoundingClientRect().top, view = state.scroll.getBoundingClientRect(), {files, rows, body} = table;
	const from = Math.max(0, Math.floor((view.top - top) / RAPIER_NOTES_TABLE_ROW) - 8), to = Math.min(files.length, Math.ceil((view.bottom - top) / RAPIER_NOTES_TABLE_ROW) + 8);
	if (!fresh && table.from === from && table.to === to) return;
	table.from = from; table.to = to;
	const next = new Map(); let after = null;
	for (let i = to - 1; i >= from; i--) {
		const file = files[i], held = !fresh && rows.get(file), row = held || _rapierNotesTableRow(table, file, _rapierNotesLockedKey(file) && state.lockedCards.find(card => RAPIER_NOTES_LOCKED_PREFIX + card.id === file));
		row.style.top = i * RAPIER_NOTES_TABLE_ROW + 'px'; row.setAttribute('aria-posinset', i + 1); row.setAttribute('aria-setsize', files.length);
		if (row.parentElement !== body || row.nextSibling !== after) body.insertBefore(row, after);
		next.set(file, row); after = row;
	}
	for (const row of [...body.children]) if (![...next.values()].includes(row)) row.remove();
	table.rows = next;
}
function _rapierNotesFieldsSettle() {
	const state = _rapierNotes, lib = _rapierNotesLib, M = _rapierNotesModel(); if (!state.open || state.query || !lib.sidx || !state.index.sections?.length || !_rapierNotesSearchModule().hasFields(lib.sidx)) return;
	const shown = id => { const section = state.grids[id]?.parentElement; return !section || section.hidden || section.classList.contains('rapier-notes-section--closed') || section.classList.contains('rapier-notes-section--fields'); };
	const tables = Object.values(state.grids).some(grid => grid._rapierNotesTable);
	let owed = tables;
	if (!owed) for (const [file, note] of lib.sidx.notes) if (note.props && state.index.notes[file]) { const id = M.sectionOf(state.index.notes[file], state.index.sections); if (_rapierNotesSectionOwn(id) && !shown(id)) { owed = true; break; } }
	if (owed) { lib.trustedPaint = true; try { _rapierNotesRender(); } finally { lib.trustedPaint = false; } }
}
