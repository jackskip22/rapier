const _rapierNotesPdf = {pages: new Map(), asked: false};
const RAPIER_NOTES_PDF_FILE = /\.pdf$/i, RAPIER_NOTES_PDF_SCAN = 60, RAPIER_NOTES_PDF_SIDE = 2048;
const _rapierNotesPdfReady = () => !!globalThis.RapierPdfPlugin?.state().installed;
const _rapierNotesPdfLetters = text => text.match(/[\p{L}\p{N}]/gu)?.length || 0;
async function _rapierNotesPdfKey(file) {
	const ends = new Blob([file.slice(0, 65536), file.slice(-65536), String(file.size)]);
	return 'pdf:' + await RapierBundleIO.digestSha384(new Uint8Array(await ends.arrayBuffer()));
}
async function _rapierNotesPdfDocument(file, background = false) {
	const session = await globalThis.RapierPdfPlugin.createSession({background}), {api} = session;
	let loading;
	const wait = work => Promise.race([work, session.failure]), close = () => { loading?.destroy().catch(() => {}); session.close(); };
	try {
		const range = new api.PDFDataRangeTransport(file.size, null);
		range.requestDataRange = (from, to) => void file.slice(from, to).arrayBuffer().then(bytes => range.onDataRange(from, new Uint8Array(bytes)), close);
		loading = api.getDocument({range, worker: session.worker, ...session.options, disableAutoFetch: true, disableStream: true, enableXfa: false, verbosity: 0});
		return {api, pdf: await wait(loading.promise), wait, close};
	} catch (error) { close(); throw error; }
}
async function _rapierNotesPdfPaint(open, page, scale) {
	const viewport = page.getViewport({scale}), canvas = document.createElement('canvas');
	canvas.width = Math.ceil(viewport.width); canvas.height = Math.ceil(viewport.height);
	const task = page.render({canvas, viewport, background: '#ffffff'});
	try { await open.wait(task.promise); } catch (error) { task.cancel(); throw error; }
	return canvas;
}
async function _rapierNotesPdfLines(open, page) {
	const {width, height, transform} = page.getViewport({scale: 1}), lines = [];
	const {items, styles} = await open.wait(page.getTextContent()), ruler = new OffscreenCanvas(1, 1).getContext('2d');
	let line = null;
	for (const item of items) {
		if (item.str) {
			const [a, b, c, d, x, y] = open.api.Util.transform(transform, item.transform), across = Math.hypot(a, b) || 1, size = Math.hypot(c, d);
			const ux = a / across, uy = b / across, from = line ? (x - line.x) * ux + (y - line.y) * uy : 0;
			if (!line || line.ux * ux + line.uy * uy < .99 || Math.abs((y - line.y) * ux - (x - line.x) * uy) > Math.max(size, line.size) * .6 || from < line.end - size)
				lines.push(line = {text: '', x, y, ux, uy, size, vx: c / size, vy: d / size, end: 0, at: []});
			const start = Math.max(line.end, line.text ? from : 0);
			ruler.font = '20px ' + (styles[item.fontName]?.fontFamily || 'sans-serif');
			const edges = [0]; for (const letter of item.str) { const wide = ruler.measureText(letter).width; for (let k = 0; k < letter.length; k++) edges.push(edges.at(-1) + wide / letter.length); }
			for (let k = 0; k < item.str.length; k++) line.at.push([edges[k], edges[k + 1]].map(edge => start + item.width * edge / (edges.at(-1) || 1)));
			line.text += item.str; line.end = start + item.width; line.size = Math.max(line.size, size);
		}
		if (item.hasEOL) line = null;
	}
	return lines.filter(({text, end, size}) => text.trim() && end > 0 && size > 0).map(({text, x, y, ux, uy, vx, vy, size, end, at}) => {
		const corner = (along, up) => [(x + ux * along + vx * size * up) / width, (y + uy * along + vy * size * up) / height];
		return {text, quad: [corner(0, .85), corner(end, .85), corner(end, -.25), corner(0, -.25)], spans: at.map(([from, to]) => [from / end, to / end])};
	});
}
const _rapierNotesPdfText = lines => lines.map(line => line.text).join('\n').replace(/(\p{L})[-\u00ad\u2010]\s*\n(?=\p{Ll})/gu, '$1');
async function _rapierNotesPdfScan(open, page, read) {
	const {width, height} = page.getViewport({scale: 1}), canvas = await _rapierNotesPdfPaint(open, page, RAPIER_NOTES_PDF_SIDE / Math.max(width, height));
	try { return await read(canvas.toDataURL('image/png')); } finally { canvas.width = canvas.height = 0; }
}
async function _rapierNotesPdfRest(current) {
	while (current() && (document.hidden || _rapierOcrBusy() || globalThis.RapierPdfPlugin.state().reading)) await new Promise(done => setTimeout(done, 250));
	return current();
}
async function _rapierNotesPdfRead(path, current) {
	const file = await _rapierNotesStore.readFile(path);
	if (!file || !current()) return '';
	const store = RapierBundleIO.store('ocr-readings'), key = await _rapierNotesPdfKey(file);
	const pages = _rapierNotesPdf.pages.get(path)?.key === key ? _rapierNotesPdf.pages.get(path).pages : (await store.get(key).catch(() => null))?.pages || [];
	const wanted = () => !pages.length || pages.some(words => words === null || words === false && _rapierOcrLive());
	let open = null, changed = false;
	if (_rapierNotesPdfReady() && wanted() && await _rapierNotesPdfRest(current)) try {
		open = await _rapierNotesPdfDocument(file, true);
		if (!pages.length) pages.push(...Array(open.pdf.numPages).fill(null));
		for (let at = 0; at < pages.length; at++) {
			if (pages[at] !== null && !(pages[at] === false && _rapierOcrLive())) continue;
			while (document.hidden || _rapierOcrBusy()) { if (!current()) break; await new Promise(done => setTimeout(done, 250)); }
			if (!current()) break;
			const page = await open.wait(open.pdf.getPage(at + 1));
			let words = _rapierNotesPdfText(await _rapierNotesPdfLines(open, page));
			if (_rapierNotesPdfLetters(words) < RAPIER_NOTES_PDF_SCAN) {
				const reading = _rapierOcrLive() ? await _rapierNotesPdfScan(open, page, url => _rapierOcrReading(url)) : null;
				const seen = reading ? _rapierOcrModule().pictureText(reading) : '';
				if (_rapierNotesPdfLetters(seen) > _rapierNotesPdfLetters(words)) words = seen;
				else if (!reading) words = words || false;
			}
			page.cleanup(); pages[at] = words; changed = true;
		}
	} catch (error) {
		if (!open && !globalThis.RapierPdfPlugin.state().reading) { pages.push(''); changed = true; }
		else if (!pages.length || pages.includes(null)) setTimeout(() => _rapierOcrWalkAll(), 1000);
	} finally { open?.close(); }
	if (changed) await store.put(key, {pages}).catch(() => {});
	_rapierNotesPdf.pages.set(path, {key, pages});
	return pages.filter(Boolean).join('\n');
}
function _rapierNotesPdfHit(note, query, only = '') {
	const S = globalThis.RapierNotesSearch, text = _rapierNotes.texts.get(note);
	if (typeof text !== 'string' || !query) return null;
	const q = S.parseQuery(query), needles = [...q.phrases, ...q.words].map(S.fold).filter(Boolean);
	let best = null;
	for (const path of new Set(_rapierNotesFilesIn(text, note).map(row => row.path))) if (!only || path === only) (_rapierNotesPdf.pages.get(path)?.pages || []).forEach((words, at) => {
		const said = words && S.fold(words.replace(/\s+/g, ' ')), count = said ? needles.filter(needle => said.includes(needle)).length : 0;
		if (count > (best?.count || 0)) best = {path, page: at + 1, count, needles: [...q.phrases, ...q.words]};
	});
	return best;
}
async function _rapierNotesPdfAdded(paths) {
	const owner = _rapierAttachmentsOwner();
	if (_rapierNotesPdf.asked || _rapierNotesPdfReady() || !paths.some(path => RAPIER_NOTES_PDF_FILE.test(path))) return;
	if (!await _rapierPdfPart() || await globalThis.RapierPdfPlugin.checkInstalled()) return;
	if (typeof _rapierDocumentImport === 'undefined') await RapierParts.need('convert');
	if (!owner || owner !== _rapierAttachmentsOwner() || _rapierNotesPdf.asked) return;
	_rapierNotesPdf.asked = true; await _rapierInstallPdfImportPlugin();
}

const _rapierNotesPdfRow = path => _rapierAttachmentsOwner() && !_rapierNotes.readOnly && _rapierNotesFilesIn(_rapierSourceText(), _rapierNotes.current).find(row => row.path === path) || null;
async function _rapierNotesPdfToText(path, file, sheet) {
	if (!await _rapierPartReady('words', RAPIER_EDITABLE_WORD)) return;
	if (sheet.open) await new Promise(done => { sheet.addEventListener('close', done, {once: true}); sheet.close(); });
	const row = _rapierNotesPdfRow(path);
	if (row) await globalThis.RapierPictureWords.pdf(file, row.start);
}

async function _rapierNotesPdfOpen(path, {page: first = 1, needles = []} = {}) {
	if (!await _rapierPdfPart('PDF import')) return false;
	if (!await globalThis.RapierPdfPlugin.checkInstalled()) { await _rapierInstallPdfImportPlugin(); if (!_rapierNotesPdfReady()) return false; }
	const file = await _rapierNotesStore.readFile(path);
	if (!file) return false;
	let open;
	try { open = await _rapierNotesPdfDocument(file); } catch (_) { return false; }
	const M = needles.length && await _rapierOcrEnsurePart().catch(() => false) ? _rapierOcrModule() : null, fold = globalThis.RapierNotesSearch.fold;
	const sheet = _rapierAttachmentsDialog(_rapierAttachmentsLeaf(path)), pages = _rapierNotesEl('div', 'rapier-pdf-pages');
	sheet.classList.add('rapier-pdf-sheet'); pages.tabIndex = 0;
	const head = _rapierNotesEl('div', 'rapier-pdf-head');
	head.append(sheet.firstChild, _rapierAttachmentsButton('Share', () => _rapierAttachmentsHand(path)), _rapierAttachmentsButton('Close', () => sheet.close()));
	sheet.append(head, pages);
	let zoom = 1, turn = 0, settle = 0;
	const show = async leaf => {
		const mine = leaf._turn = ++turn, page = await open.wait(open.pdf.getPage(leaf._page)), {width, height} = page.getViewport({scale: 1});
		leaf.style.aspectRatio = width + '/' + height;
		const dots = Math.min(leaf.clientWidth * devicePixelRatio, 4096, Math.sqrt(16e6 * width / height)), canvas = await _rapierNotesPdfPaint(open, page, dots / width);
		if (leaf._turn !== mine || !sheet.open) return;
		leaf.querySelector('canvas')?.remove(); leaf.prepend(canvas); leaf._dots = dots;
		if (leaf._read) return; leaf._read = true;
		const text = _rapierNotesEl('div', 'textLayer'); text.style.setProperty('--total-scale-factor', 'calc(100cqw / ' + width + 'px)'); leaf.append(text);
		await open.wait(new open.api.TextLayer({textContentSource: page.streamTextContent(), container: text, viewport: page.getViewport({scale: 1})}).render());
		if (!M) return;
		let lines = await _rapierNotesPdfLines(open, page);
		if (_rapierNotesPdfLetters(_rapierNotesPdfText(lines)) < RAPIER_NOTES_PDF_SCAN) lines = (await _rapierNotesPdfScan(open, page, url => _rapierOcrCached(url)))?.lines || lines;
		for (const quad of needles.flatMap(needle => M.pictureMarks({lines}, needle, fold))) {
			const mark = _rapierNotesEl('span', 'rapier-ocr-mark');
			mark.style.clipPath = 'polygon(' + quad.map(([x, y]) => (x * 100).toFixed(2) + '% ' + (y * 100).toFixed(2) + '%').join(', ') + ')';
			mark._top = quad[0][1]; leaf.append(mark);
		}
		const mark = leaf._page === first && leaf.querySelector('.rapier-ocr-mark');
		if (mark && !pages._moved) pages.scrollTop = leaf.offsetTop + mark._top * leaf.clientHeight - pages.clientHeight / 3;
	};
	const near = new IntersectionObserver(rows => {
		for (const {target, isIntersecting} of rows) {
			if (isIntersecting) { if (!target.querySelector('canvas')) void show(target).catch(() => {}); }
			else { target._turn = 0; const canvas = target.querySelector('canvas'); if (canvas) { canvas.width = 0; canvas.remove(); } }
		}
	}, {root: pages, rootMargin: '100% 0px'});
	const grow = (next, x, y) => {
		next = Math.max(1, Math.min(6, next)); if (next === zoom) return;
		const box = pages.getBoundingClientRect(), left = x - box.left, top = y - box.top, by = next / zoom;
		zoom = next; pages.style.setProperty('--zoom', zoom);
		pages.scrollLeft = (pages.scrollLeft + left) * by - left; pages.scrollTop = (pages.scrollTop + top) * by - top;
		clearTimeout(settle); settle = setTimeout(() => { for (const leaf of pages.children) if (leaf.querySelector('canvas') && leaf._dots < Math.min(4096, leaf.clientWidth * devicePixelRatio)) void show(leaf).catch(() => {}); }, 200);
	};
	let pinch = null;
	const apart = ([a, b]) => ({far: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY), x: (a.clientX + b.clientX) / 2, y: (a.clientY + b.clientY) / 2});
	pages.addEventListener('touchstart', event => { pages._moved = true; pinch = event.touches.length === 2 ? {...apart(event.touches), zoom} : null; }, {passive: true});
	pages.addEventListener('touchmove', event => { if (!pinch || event.touches.length !== 2) return; event.preventDefault(); const now = apart(event.touches); grow(pinch.zoom * now.far / pinch.far, now.x, now.y); }, {passive: false});
	pages.addEventListener('wheel', event => { pages._moved = true; if (!event.ctrlKey) return; event.preventDefault(); grow(zoom * Math.exp(-event.deltaY / 200), event.clientX, event.clientY); }, {passive: false});
	pages.addEventListener('dblclick', event => grow(zoom > 1 ? 1 : 2, event.clientX, event.clientY));
	sheet.addEventListener('close', () => { clearTimeout(settle); near.disconnect(); open.close(); }, {once: true});
	const {width, height} = (await open.wait(open.pdf.getPage(first))).getViewport({scale: 1});
	for (let at = 1; at <= open.pdf.numPages; at++) { const leaf = _rapierNotesEl('div', 'rapier-pdf-page'); leaf._page = at; leaf.style.aspectRatio = width + '/' + height; pages.append(leaf); }
	pages.scrollTop = pages.children[first - 1]?.offsetTop || 0;
	for (const leaf of pages.children) near.observe(leaf);
	pages.focus({preventScroll: true});
	return true;
}
