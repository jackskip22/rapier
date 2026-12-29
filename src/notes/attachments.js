const _rapierAttachments = {observer: null, frame: 0, rows: new Map(), dialogs: new Set(), intake: Promise.resolve(), batches: new Set(), failures: new Set(), bound: false};
const RAPIER_ATTACHMENT_GROUND = '#editor-blocks, #rapier-notes-surface, .rapier-image-tools, .rapier-attachment-keeping';
function _rapierAttachmentsModel() { return globalThis.RapierNotesAttachments; }
function _rapierAttachmentsOwner() {
	return _rapierNotes.mode && !_rapierNotes.open && _rapierNotes.current ? rapier.identity.authority || '' : '';
}
function _rapierAttachmentsError(error) { showToast(String(error?.message || error), 'error'); }
function _rapierAttachmentsButton(word, action) {
	const b = _rapierNotesEl('button', 'rapier-notes-btn', word); b.type = 'button';
	b.addEventListener('click', event => {
		event.preventDefault(); event.stopPropagation();
		if (b.disabled) return;
		b.disabled = true;
		try { Promise.resolve(action()).catch(_rapierAttachmentsError).finally(() => { b.disabled = false; }); }
		catch (error) { b.disabled = false; _rapierAttachmentsError(error); }
	});
	return b;
}
function _rapierAttachmentsDialog(title) {
	const d = _rapierNotesEl('dialog', 'rapier-recording-sheet rapier-attachment-sheet'); d.setAttribute('aria-label', title);
	d.appendChild(_rapierNotesEl('h2', 'rapier-notes-sheet-name', title));
	d.addEventListener('close', () => { _rapierAttachments.dialogs.delete(d); d.remove(); }, {once: true});
	d.addEventListener('click', event => {
		if (event.target !== d) return;
		const box = d.getBoundingClientRect();
		if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) d.close();
	});
	_rapierAttachments.dialogs.add(d); document.body.appendChild(d); d.showModal(); return d;
}
async function _rapierAttachmentsDownload(file, name) {
	if (typeof globalThis.RapierPlatform?.files?.exportArtifact === 'function' && typeof _download === 'function') {
		const place = {}, saved = await _download(file, name, place);
		if (saved === null) showToast('Could not save ' + name, 'error');
		else if (saved === true && place.where) showToast('Saved ' + (place.name || name) + place.where, 'success');
		return saved;
	}
	const url = URL.createObjectURL(file), a = document.createElement('a');
	a.href = url; a.download = name; a.rel = 'noopener'; a.hidden = true;
	document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 60000);
	showToast('Download started', 'info');
	return true;
}
const _rapierAttachmentsLeaf = path => path.slice(path.lastIndexOf('/') + 1);
async function _rapierAttachmentsOpen(path, at) {
	if (!await _rapierNotesUnlock()) return;
	const name = _rapierAttachmentsLeaf(path), stat = await _rapierNotesStore.fileStat(path);
	if (!stat) throw new Error(name + ' is missing. The link was kept. Restore the file from a backup, or add the original and link it again.');
	if (RAPIER_NOTES_PDF_FILE.test(path) && await _rapierNotesPdfOpen(path, at)) return;
	return _rapierAttachmentsHand(path);
}
async function _rapierAttachmentsHand(path) {
	const name = _rapierAttachmentsLeaf(path);
	const open = globalThis.RapierPlatform?.host?.openAttachment;
	if (typeof open === 'function') {
		const result = await open(path);
		if (!result?.opened) throw new Error('No app opened ' + name + '. Your file is still in Notes. Use Backup to export it, or install an app that can open this kind of file.');
		return;
	}
	const d = _rapierAttachmentsDialog(name), status = _rapierNotesEl('p', '', 'Preparing the file on this device.'); d.appendChild(status);
	try {
		const source = await _rapierNotesStore.readFile(path);
		if (!source) throw new Error('File missing. Restore it from a backup.');
		if (!d.open) return;
		const file = new File([source], name, {type: _rapierAttachmentsModel().attachmentMime(name)});
		let share = false;
		try { share = typeof navigator.share === 'function' && navigator.canShare?.({files: [file]}) === true; } catch (_) {}
		status.textContent = share ? 'Choose an app through your device’s share menu, or save a copy to open from Files. The original stays in Notes.' : _rapierNotesWords().Device + ' cannot hand this file directly to an app. Save a copy, then open it from Files. The original stays in Notes.';
		if (share) d.appendChild(_rapierAttachmentsButton('Open or share', async () => {
			try { await navigator.share({files: [file], title: name}); d.close(); }
			catch (error) { if (error?.name !== 'AbortError') throw new Error('Couldn’t open. Use Save file.'); }
		}));
		d.appendChild(_rapierAttachmentsButton('Save file', () => _rapierAttachmentsDownload(file, name)));
	} catch (error) { if (d.open) status.textContent = String(error?.message || error); else throw error; }
}
async function _rapierAttachmentsEdit(owner, transform, stood) {
	await _rapierNotesFlush();
	if (!owner || owner !== _rapierAttachmentsOwner()) throw new Error('Note closed. Add the file again.');
	const source = _rapierSourceText(), next = transform(source);
	if (next !== source && !await _rapierNotesApplyText(next, 'notes.attachment', 'File link', {stood})) throw new Error('Note changed. Add the file again.');
	await _rapierNotesAutosave(); await _rapierNotesFlush(); _rapierAttachmentsInit();
}
async function _rapierAttachmentsLink(path, owner) {
	const note = _rapierNotes.current;
	if (!await _rapierNotesStore.fileStat(path)) throw new Error('File missing.');
	await _rapierAttachmentsEdit(owner, text => _rapierAttachmentsModel().addAttachmentLine(text, {path}, note));
	showToast('File linked', 'success');
}
async function _rapierAttachmentsDelete(path, row) {
	if (!await _rapierNotesUnlock()) return;
	await _rapierNotesFlush();
	const review = await _rapierNotesStore.reviewFileDeletion(path);
	const sheet = row.closest?.('dialog'); sheet?.close();
	try {
		if (!await rapierConfirm(_rapierAttachmentsModel().attachmentDeletionQuestion(review))) return;
		await _rapierNotesFlush();
		await _rapierNotesStore.deleteFile(review, {confirmed: true});
		row.remove();
		for (const [link, view] of _rapierAttachments.rows) if (view.entry.path === path) {
			view.ui.remove(); link.classList.remove('rapier-attachment-link'); _rapierAttachments.rows.delete(link);
		}
		_rapierAttachmentsInit();
		showToast(review.name + ' deleted', 'info');
	} finally { if (sheet) await _rapierAttachmentsShelf(); }
}
function _rapierAttachmentsRow(entry, {owner = '', unlink = false, link = false, deletion = false, references = null, player = true, place = () => null} = {}) {
	const note = _rapierNotes.current;
	const A = _rapierAttachmentsModel(), row = _rapierNotesEl('span', 'rapier-attachment-row'); row.contentEditable = 'false';
	row.dataset.attachmentName = entry.name; row.dataset.attachmentPath = entry.path;
	const unlinkRow = () => _rapierAttachmentsEdit(owner, text => A.removeAttachmentLink(text, entry, note, {has: _rapierNotesHasFile}));
	const details = _rapierNotesEl('span', 'rapier-attachment-details'), name = _rapierNotesEl('strong', 'rapier-attachment-name', entry.label || entry.name);
	if (entry.label && entry.label !== entry.name) name.title = entry.name;
	const meta = _rapierNotesEl('span', 'rapier-attachment-meta', (globalThis.RapierWords?.say(A.attachmentKind(entry.name)) ?? A.attachmentKind(entry.name)) + ' · Reading size');
	details.append(name, meta); row.appendChild(details);
	const audio = player && A.attachmentKind(entry.name) === 'Audio' && typeof _rapierRecorderFileView === 'function' ? _rapierRecorderFileView(entry.path, entry.label, unlink && owner ? () => [
		['Open', RAPIER_NOTES_ICONS.page, () => _rapierAttachmentsOpen(entry.path)],
		unlink && owner ? ['Unlink', RAPIER_NOTES_ICONS.link, async () => { await unlinkRow(); showToast('Link removed. File stays in Saved files.', 'info'); }] : null] : null) : null;
	const kebab = !!audio && unlink && !!owner;
	const open = _rapierAttachmentsButton('Open', () => _rapierAttachmentsOpen(entry.path, place() || undefined)); if (!kebab) row.appendChild(open);
	if (link && owner) row.appendChild(_rapierAttachmentsButton('Link', () => _rapierAttachmentsLink(entry.path, owner)));
	if (unlink && owner && !kebab) row.appendChild(_rapierAttachmentsButton('Unlink', async () => {
		await unlinkRow();
		showToast('Link removed. File stays in Saved files.', 'info');
	}));
	if (deletion) {
		details.appendChild(_rapierNotesEl('span', 'rapier-attachment-meta', A.attachmentReferenceWords(references)));
		row.appendChild(_rapierAttachmentsButton('Delete forever', () => _rapierAttachmentsDelete(entry.path, row)));
	}
	if (audio) { row.classList.add('rapier-attachment-audio'); row.appendChild(audio); }
	row.addEventListener('pointerdown', event => event.stopPropagation());
	row.addEventListener('click', event => event.stopPropagation());
	row.addEventListener('keydown', event => {
		if ((event.key === 'Enter' || event.key === ' ') && event.target.closest('button')) { event.preventDefault(); event.stopPropagation(); event.target.closest('button').click(); }
	});
	void _rapierNotesStore.fileStat(entry.path).then(stat => {
		if (!row.isConnected) return;
		meta.textContent = (globalThis.RapierWords?.say(A.attachmentKind(entry.name)) ?? A.attachmentKind(entry.name)) + ' · ' + (stat ? A.attachmentSizeWords(stat.size) : 'Missing file — restore it from a backup');
		open.disabled = !stat;
	}).catch(error => { if (row.isConnected) meta.textContent = 'File unavailable: ' + String(error?.message || error); });
	return row;
}
async function _rapierAttachmentsShelf() {
	try {
		if (!await _rapierNotesUnlock()) return;
		const owner = _rapierAttachmentsOwner(), d = _rapierAttachmentsDialog('Saved files');
		if (typeof _rapierRecorderShelfClose === 'function') d.addEventListener('close', () => _rapierRecorderShelfClose(), {once: true});
		const status = _rapierNotesEl('p', '', 'Reading saved files'); d.appendChild(status);
		await _rapierNotesFlush();
		let references;
		try { references = await _rapierNotesStore.fileReferences(); }
		catch (error) { d.appendChild(_rapierNotesEl('p', '', String(error?.message || error))); }
		const byName = (a, b) => _rapierAttachmentsLeaf(a).localeCompare(_rapierAttachmentsLeaf(b)) || a.localeCompare(b), isRecording = globalThis.RapierNotesNoteFiles.isRecordingFile;
		const all = (await _rapierNotesStore.fileNames()).sort(byName), names = all.filter(path => !isRecording(path)), recordings = all.filter(isRecording);
		if (!d.open) return;
		const counted = [[names.length, 'file'], [recordings.length, 'recording']].filter(([n]) => n).map(([n, word]) => n.toLocaleString('en') + ' ' + word + (n === 1 ? '' : 's'));
		status.textContent = counted.length ? counted.join(globalThis.RapierWords?.say(' and ') ?? ' and ') : 'No saved files';
		if (names.length && recordings.length) d.appendChild(_rapierNotesEl('h3', 'rapier-attachment-heading', 'Files'));
		let cursor = 0;
		const more = _rapierAttachmentsButton('Show more files', () => { show(); });
		const show = () => { for (let end = Math.min(cursor + 40, names.length); cursor < end; cursor++) d.insertBefore(_rapierAttachmentsRow({path: names[cursor], name: _rapierAttachmentsLeaf(names[cursor])}, {owner, link: true, deletion: true, references: references?.files.get(names[cursor]) || (references ? {live: [], trash: [], history: []} : null)}), more); more.hidden = cursor >= names.length; };
		d.appendChild(more); show();
		if (recordings.length) {
			d.appendChild(_rapierNotesEl('h3', 'rapier-attachment-heading', 'Recordings'));
			for (const name of recordings) d.appendChild(_rapierAttachmentsRecordingRow(name, references ? references.files.get(name) || {live: [], trash: [], history: []} : null, references?.lengths.get(name) ?? null));
		}
	} catch (error) { _rapierAttachmentsError(error); }
}
function _rapierAttachmentsRecordingRow(path, references, seconds = null) {
	const name = _rapierAttachmentsLeaf(path), A = _rapierAttachmentsModel(), row = _rapierNotesEl('span', 'rapier-attachment-row rapier-attachment-recording'); row.contentEditable = 'false';
	row.dataset.recordingFile = path;
	const used = references ? [...new Set([...references.live, ...references.trash].map(r => r.file.replace(/\.md$/i, '')))] : null;
	const where = used == null ? 'where it is used could not be read' : used.length ? 'in ' + used.join(', ') : 'in no note';
	const details = _rapierNotesEl('span', 'rapier-attachment-details'), meta = _rapierNotesEl('span', 'rapier-attachment-meta', 'Recording · ' + where);
	details.append(_rapierNotesEl('strong', 'rapier-attachment-name', name), meta); row.appendChild(details);
	if (typeof _rapierRecorderShelfView === 'function') row.appendChild(_rapierRecorderShelfView(path, seconds).el);
	row.appendChild(_rapierAttachmentsButton('Save', async () => { const file = await _rapierNotesStore.readFile(path); if (!file) throw new Error(name + ' is missing from the notes folder.'); _rapierAttachmentsDownload(file, name); }));
	if (used && !used.length) { const forever = _rapierAttachmentsButton('Delete forever', () => _rapierAttachmentsDeleteRecording(path, row)); forever.classList.add('rapier-attachment-apart'); row.appendChild(forever); }
	row.addEventListener('pointerdown', event => event.stopPropagation());
	row.addEventListener('click', event => event.stopPropagation());
	void _rapierNotesStore.fileStat(path).then(stat => {
		if (row.isConnected) meta.textContent = 'Recording · ' + (stat ? A.attachmentSizeWords(stat.size) : 'missing') + ' · ' + where;
	}).catch(error => { if (row.isConnected) meta.textContent = 'Recording unavailable: ' + String(error?.message || error); });
	return row;
}
async function _rapierAttachmentsDeleteRecording(path, row) {
	const name = _rapierAttachmentsLeaf(path);
	if (!await _rapierNotesUnlock()) return;
	await _rapierNotesFlush();
	const review = await _rapierNotesStore.reviewFileDeletion(path);
	if (review.live.length || review.trash.length) throw new Error([...new Set([...review.live, ...review.trash].map(r => r.file.replace(/\.md$/i, '')))].join(', ') + ' still uses this recording. Delete it from the note first.');
	const sheet = row.closest?.('dialog'); sheet?.close();
	try {
		const past = review.history.length, notes = [...new Set(review.history.map(h => h.file.replace(/\.md$/i, '')))].join(', ');
		const plays = past ? ' ' + (past === 1 ? 'An earlier version of ' + notes + ' plays it; it will open without it.' : past + ' earlier versions of ' + notes + ' play it; they will open without it.') : '';
		if (!await rapierConfirm({title: 'Delete this recording forever?', message: name + ', ' + _rapierAttachmentsModel().attachmentSizeWords(review.size) + '.' + plays + ' No undo.', confirmLabel: 'Delete forever', destructive: true})) return;
		await _rapierNotesFlush();
		await _rapierNotesStore.deleteRecording(review, {confirmed: true});
		showToast(name + ' deleted', 'info');
		void _rapierNotesStorageAnswer(false);
	} finally { if (sheet) await _rapierAttachmentsShelf(); }
}
async function _rapierAttachmentsNote(file) {
	const M = _rapierNotesModel(), notes = _rapierNotes.index.notes;
	let text;
	try { text = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(await file.arrayBuffer()); }
	catch (_) { throw new Error('Couldn’t read ' + file.name + '.'); }
	const wanted = M.noteFileName(file.name.replace(/\.md$/i, ''), []), same = Object.keys(notes).find(name => !notes[name].trashed && M.noteNameKey(name) === M.noteNameKey(wanted));
	if (same && await _rapierNotesStore.read(same) === text) return same;
	const made = await _rapierNotesWriteNew(text, M.noteFileName(file.name.replace(/\.md$/i, ''), Object.keys(notes)), _rapierNotesPlaceFirst());
	_rapierNotesAdmit(made, text); return made;
}
async function _rapierAttachmentsAdd(files, {fresh = false, owner = _rapierAttachmentsOwner(), stood} = {}) {
	const A = _rapierAttachmentsModel(), decision = A.attachmentIntake(files, {streaming: true});
	if (decision.refusal) throw new Error(decision.refusal);
	if (!await _rapierNotesUnlock()) return;
	const kind = await _rapierNotesStorageKind();
	if (kind === 'fault') throw new Error('Couldn’t open your notes folder.');
	if (kind === 'memory') throw new Error('This ' + _rapierNotesWords().pane + '’s storage is temporary, so it cannot keep files. Nothing was added.');
	if (!fresh && (!owner || _rapierAttachmentsOwner() !== owner)) throw new Error('Open the note first.');
	const M = _rapierNotesModel(), kept = [], notes = [], controller = new AbortController();
	let note = fresh ? '' : _rapierNotes.current, folder = '';
	const sheet = _rapierAttachmentsDialog('Keeping files'), status = _rapierNotesEl('p', '', 'Preparing the file copy');
	sheet.className += ' rapier-attachment-keeping';
	const progress = _rapierNotesEl('progress', ''); sheet.append(status, progress);
	let settled = false;
	const cancel = () => { if (!settled) { controller.abort(); status.textContent = 'Canceling the unfinished copy'; } };
	sheet.addEventListener('cancel', event => { event.preventDefault(); cancel(); });
	sheet.addEventListener('close', cancel);
	sheet.appendChild(_rapierAttachmentsButton('Cancel', cancel));
	const check = () => { if (controller.signal.aborted) throw new Error('Canceled'); };
	try {
		for (const file of decision.files) {
			if (!fresh && _rapierAttachmentsOwner() !== owner) throw new Error('Note closed. Add the file again.');
			check();
			if (M.isMarkdownNote(file.name)) { const made = await _rapierAttachmentsNote(file); kept.push({path: made, label: file.name}); notes.push(made); continue; }
			note ||= M.noteFileName(file.name.replace(/\.[^.]*$/, ''), Object.keys(_rapierNotes.index.notes));
			const {path, folder: place} = await _rapierNotesStore.addFile(note, file.name, file, {deferSync: true, ...(fresh ? {fresh, folder} : {}), signal: controller.signal, onProgress: state => {
				check();
				const phase = state.phase === 'verifying' ? 'Verifying' : state.phase === 'hashing' ? 'Reading' : 'Copying';
				status.textContent = phase + ' ' + file.name + ' — ' + A.attachmentSizeWords(state.done) + ' of ' + A.attachmentSizeWords(state.total);
				progress.max = Math.max(1, state.total); progress.value = state.done;
			}});
			folder ||= place; kept.push({path, label: file.name});
		}
		check(); settled = true; sheet.close();
		if (fresh && notes.length === kept.length) await _rapierNotesOpenNote(notes[0]);
		else if (fresh) {
			const source = kept.reduce((text, entry) => A.addAttachmentLine(text, entry, note), '');
			const file = await _rapierNotesWriteNew(source, note, {..._rapierNotesPlaceFirst(), ...(folder ? {files: folder} : {})}); _rapierNotesAdmit(file, source);
			await _rapierNotesOpenNote(file);
		} else await _rapierAttachmentsEdit(owner, text => kept.reduce((source, entry) => A.addAttachmentLine(source, entry, note), text), stood);
		showToast(kept.length + (kept.length === 1 ? ' file added' : ' files added') + (decision.large ? ' (' + A.attachmentSizeWords(decision.bytes) + ')' : ''), 'success');
		void _rapierNotesPdfAdded(kept.map(entry => entry.path)).catch(() => {});
	} catch (error) {
		if (kept.length && typeof _rapierNotesSyncUi !== 'undefined') _rapierNotesSyncUi.changed('saved');
		throw Object.assign(new Error(String(error?.message || error) + (kept.length ? ' ' + (kept.length === 1 ? '1 copied file stays' : kept.length + ' copied files stay') + ' in Saved files.' : '')), {notesAttachmentCanceled: controller.signal.aborted});
	} finally { settled = true; if (sheet.open) sheet.close(); }
}
function _rapierAttachmentsState() {
	const S = _rapierAttachments;
	return Object.freeze({intake: S.intake, pending: S.batches.size, refused: S.failures.size});
}
async function _rapierAttachmentsSettle() {
	const S = _rapierAttachments;
	for (;;) {
		const intake = S.intake;
		await Promise.allSettled([...S.batches].map(batch => batch.work));
		if (S.failures.size) {
			const error = S.failures.values().next().value.error;
			throw Object.assign(new Error(String(error?.message || error), {cause: error}), {code: 'notes_attachment_failed', notesAttachmentHeld: true});
		}
		if (intake === S.intake && !S.batches.size) return _rapierAttachmentsState();
	}
}
function _rapierAttachmentsQueue(files, options) {
	const S = _rapierAttachments;
	if (typeof _rapierNativeCloseSealed === 'function' && _rapierNativeCloseSealed()) {
		const refused = Promise.reject(Object.assign(new Error('Note closed. Add the file again.'), {code: 'notes_closing'}));
		void refused.catch(_rapierAttachmentsError); return refused;
	}
	const batch = {files: Array.from(files), options: {...options, stood: _activeBlockEditContext()?.block.id ?? rapier.view.caret?.blockId}, work: null, error: null};
	const work = batch.work = S.intake.catch(() => {}).then(() => _rapierAttachmentsAdd(batch.files, batch.options));
	S.batches.add(batch); S.intake = work;
	const done = error => {
		S.batches.delete(batch);
		if (error && !error.notesAttachmentCanceled) { batch.error = error; S.failures.add(batch); }
		if (typeof _rapierBackHold === 'function') _rapierBackHold();
	};
	void work.then(() => done(), done);
	if (typeof _rapierBackHold === 'function') _rapierBackHold();
	void work.catch(_rapierAttachmentsError); return work;
}
async function _rapierAttachmentsPick() {
	try {
		if (!await _rapierNotesUnlock()) return;
		const owner = _rapierAttachmentsOwner();
		if (!owner) throw new Error('Open a note first.');
		const input = document.createElement('input'); input.type = 'file'; input.multiple = true; input.hidden = true;
		document.body.appendChild(input);
		input.addEventListener('cancel', () => input.remove(), {once: true});
		input.addEventListener('change', () => { const files = Array.from(input.files || []); input.remove(); if (files.length) void _rapierAttachmentsQueue(files, {fresh: false, owner}); }, {once: true});
		input.click();
	} catch (error) { _rapierAttachmentsError(error); }
}
function _rapierAttachmentsPictureNext(file) {
	const S = _rapierAttachments, owner = _rapierAttachmentsOwner();
	const work = S.intake = S.intake.catch(() => {}).then(async () => {
		if (!await _rapierPartReady('paste', 'Paste')) return;
		const now = _rapierAttachmentsOwner(), inSource = rapier.view.mode === 'source';
		if (!now || owner && owner !== now) throw new Error('Note closed. Add the file again.');
		if (!inSource && !_resolvePasteTarget().wrapper) _rapierAdoptPasteTarget({target: document.getElementById('editor-blocks')});
		await new Promise((onEnd, fail) => _rapierReplayQueuedPaste({selectedRaster: file, inSource, onEnd}).then(asked => asked || onEnd(), fail));
	});
	void work.catch(_rapierAttachmentsError);
}
function _rapierAttachmentsTransferEvent(event) {
	if (!_rapierNotes.mode || !event.target?.closest?.(RAPIER_ATTACHMENT_GROUND)) return;
	const transfer = event.clipboardData || event.dataTransfer;
	const directory = Array.from(transfer?.items || []).some(item => item.kind === 'file' && item.webkitGetAsEntry?.()?.isDirectory);
	const files = _rapierAttachmentsModel()?.attachmentTransfer(transfer) || [];
	const picture = !directory && !files.length && event.target.closest('.rapier-attachment-keeping') && _rapierRasterClipboardFile(transfer);
	if (picture) { event.preventDefault(); event.stopImmediatePropagation(); _rapierAttachmentsPictureNext(picture); return; }
	if (!directory && !files.length) return;
	event.preventDefault(); event.stopImmediatePropagation();
	if (directory) { showToast('Can’t add folders. Add their files instead.', 'info'); return; }
	void _rapierAttachmentsQueue(files, {fresh: _rapierNotes.open, owner: _rapierAttachmentsOwner()});
}
function _rapierAttachmentsClose() {
	_rapierAttachmentsRest();
	for (const d of _rapierAttachments.dialogs) d.close();
}
function _rapierAttachmentsRest() {
	const S = _rapierAttachments; S.observer?.disconnect();
	if (S.frame) cancelAnimationFrame(S.frame); S.frame = 0;
	for (const [link, row] of S.rows) { row.ui.remove(); link.classList.remove('rapier-attachment-link'); }
	S.rows.clear();
}
function _rapierAttachmentsScan() {
	const S = _rapierAttachments, A = _rapierAttachmentsModel(), host = document.getElementById('editor-blocks'), owner = _rapierAttachmentsOwner();
	if (!host || !A || !owner) { _rapierAttachmentsRest(); return; }
	S.observer?.disconnect();
	try {
		const found = new Map(), seen = new Set();
		const note = _rapierNotes.current;
		for (const entry of _rapierNotesFilesIn(_rapierSourceText(), note)) { const rows = found.get(entry.path) || []; rows.push(entry); found.set(entry.path, rows); }
		for (const link of host.querySelectorAll('.block-wrapper:not(.block-wrapper--editing) > .block-read a[href]')) {
			const href = link.getAttribute('href'), path = _rapierNotesFileAt(href, note);
			if (/#t=\d+$/.test(href)) { found.get(path)?.shift(); continue; }
			const entry = found.get(path)?.shift();
			if (!entry) continue;
			let row = S.rows.get(link);
			if (row && (row.entry.raw !== entry.raw || row.entry.start !== entry.start || row.owner !== owner)) { row.ui.remove(); S.rows.delete(link); row = null; }
			if (!row) { const ui = _rapierAttachmentsRow(entry, {owner, unlink: true}); link.classList.add('rapier-attachment-link'); link.after(ui); row = {ui, entry, owner}; S.rows.set(link, row); }
			seen.add(link);
		}
		for (const [link, row] of S.rows) if (!seen.has(link)) { row.ui.remove(); link.classList.remove('rapier-attachment-link'); S.rows.delete(link); }
	} finally { S.observer?.observe(host, {childList: true, subtree: true}); }
}
function _rapierAttachmentsInit() {
	const S = _rapierAttachments, host = document.getElementById('editor-blocks'); if (!host) return;
	if (!S.observer) S.observer = new MutationObserver(records => {
		if (records.every(record => record.target.nodeType === 1 && record.target.closest('.rapier-attachment-row, .rapier-recording-row'))) return;
		if (!S.frame) S.frame = requestAnimationFrame(() => { S.frame = 0; _rapierAttachmentsScan(); });
	});
	_rapierAttachmentsScan();
}
function _rapierAttachmentsCard(host, file, text) {
	const rows = _rapierNotesFilesIn(text, file), names = [...new Set(rows.map(row => row.path))];
	for (const name of names.slice(0, 2)) host.appendChild(_rapierAttachmentsRow(rows.find(row => row.path === name), {player: false, place: () => _rapierNotesPdfHit(file, _rapierNotes.query, name)}));
	if (names.length > 2) host.appendChild(_rapierAttachmentsButton((names.length - 2) + ' more files', () => _rapierNotesOpenNote(file)));
}
function _rapierAttachmentsBind() {
	if (_rapierAttachments.bound) return; _rapierAttachments.bound = true;
	document.addEventListener('paste', _rapierAttachmentsTransferEvent, true);
	document.addEventListener('drop', _rapierAttachmentsTransferEvent, true);
	document.addEventListener('dragover', event => {
		if (_rapierNotes.mode && event.target?.closest?.(RAPIER_ATTACHMENT_GROUND) && Array.from(event.dataTransfer?.types || []).includes('Files')) event.preventDefault();
	}, true);
}
_rapierAttachmentsBind();
