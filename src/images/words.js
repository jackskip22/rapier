// SPDX-License-Identifier: AGPL-3.0-only
globalThis.RapierPictureWords = (() => {
	async function reader() {
		if (!await _rapierOcrEnsurePart(true)) return false;
		if (_rapierOcrLive()) return true;
		return new Promise(resolve => {
			const done = answer => { removeEventListener('rapier:ocrplugin', came); removeEventListener('rapier:ocrdismissed', left); resolve(answer); };
			const came = event => { if (event.detail?.status === 'ready') done(true); }, left = () => done(false);
			addEventListener('rapier:ocrplugin', came); addEventListener('rapier:ocrdismissed', left);
			_rapierOcrRequest(true);
		});
	}
	const layout = page => {
		const L = globalThis.RapierPageLayout, {rgba, width, height, reading: {lines}} = page;
		return L.readingPage(page.reading, L.tickBoxes(rgba, width, height, lines), L.ruledTables(rgba, width, height, lines));
	};
	function known(page) {
		const count = (lines, what) => lines.reduce((sum, line) => sum + (line.text.match(what)?.length || 0), 0), sign = /\p{Script=Han}/gu, letter = /[\p{L}\p{N}]/gu, {lines} = page.reading;
		if (count(lines.filter(line => line.score >= globalThis.RapierOcr.OCR_READING.unsure), sign) * 2 >= count(lines, sign)) return page;
		const kept = lines.filter(line => !count([line], sign));
		return count(kept, letter) * 4 < count(lines, letter) * 3 ? null : {...page, reading: {...page.reading, lines: kept}};
	}
	async function scan(canvas) {
		const seen = await _rapierOcr.impl.page(canvas.toDataURL('image/png')), page = seen && known(seen);
		return page?.reading.lines.length ? layout(page) : null;
	}
	const markdown = html => { const inert = document.createElement('template'); inert.innerHTML = html; return turndown.turndown(inert.content).trim(); };
	async function drawing(page) {
		const found = await globalThis.RapierDiagram.figuresAside(page.rgba, page.width, page.height, page.reading.lines).catch(error => { console.warn('[rapier] drawing', error); return null; }), D = globalThis.RapierDrawCore;
		if (found && !found.figures) return {unsure: true};
		const recipe = found?.figures && D._rapierDrawNormalizeAgentRecipe({shapes: globalThis.RapierDiagram.placed(D._rapierDrawLowerFigures(found.figures), found.figures)});
		if (!recipe) return null;
		const alt = D._rapierDrawTextAlternative(recipe, 'Drawing');
		if (!found.rest || !await _rapierPartReady('trace')) return {alt, svg: D._rapierDrawBuildSVG(recipe)};
		const {width, height, scale, rest} = found, traced = await globalThis.RapierSvgTracePart.traceRgba(rest, width, height, {mode: 'line-art'});
		const color = pts => { const [x, y] = pts[pts.length >> 1], at = (Math.min(height - 1, y | 0) * width + Math.min(width - 1, x | 0)) * 4, tone = [...rest.subarray(at, at + 3)]; return tone.some(v => v) && tone.some(v => v < 255) ? {ink: '#' + tone.map(v => v.toString(16).padStart(2, '0')).join('')} : {}; };
		const ink = traced.shapes.filter(shape => shape.recognized === 'ink' && shape.pts.length > 1), first = recipe.strokes.length;
		const joined = {...recipe, canvas: {w: width * scale, h: height * scale}, view: undefined, strokes: [...recipe.strokes, ...ink.map(({pts}) => ({pts: pts.map(([x, y]) => [x * scale, y * scale, 0])}))],
			shapes: [...recipe.shapes, ...ink.map(({pts, cutWidth}, n) => ({id: 'ink' + (n + 1), recognized: 'ink', cut: true, stroke: first + n, cutWidth: Math.max(.5, cutWidth * scale), ...color(pts)}))]};
		return {alt, svg: D._rapierDrawBuildSVG(D._rapierDrawAdmitRecipe(joined))};
	}
	async function readPdf(file, options) {
		const live = _rapierOcrLive(), read = () => globalThis.RapierPdf.readPdf(file, {...options, mode: 'text', readScan: _rapierOcrLive() ? scan : null});
		let result = null, refused = null;
		try { result = await read(); } catch (error) { if (live || error?.code !== 'PDF_NO_TEXT') throw error; refused = error; }
		if (live || result && !(result.stats?.pagesWithText < result.stats?.pages)) return result;
		if (await reader()) { options.checkCurrent?.(); return read(); }
		if (refused) throw refused;
		return result;
	}
	async function insert(at, text, label) {
		const span = [..._rapierExcerptCanonicalBlockSpans().values()].findLast(row => row.start <= at) || {end: at};
		await _rapierWithCompoundTransaction({actor: {kind: 'human'}, transport: 'platform', operation: 'picture.words'}, () =>
			_rapierApplyCanonicalSplices([{pos: span.end, removed: '', inserted: '\n\n' + text}], {keepSourceMode: rapier.view.mode === 'source', retiredImages: []}), {changeSet: {label}});
	}
	async function run(read, at, label) {
		if (_rapierUserMutationBlocked()) return false;
		_rapierSettleInput();
		const stamp = Object.freeze(_rapierMutationStamp()), work = _rapierProgressTask({label, current: () => _rapierMutationStampIsCurrent(stamp)});
		try {
			const text = await read({signal: work.signal, checkCurrent: () => work.check(), onProgress: ({page, pages}) => work.set(page / pages)});
			work.check();
			if (text.svg) return !!await globalThis.RapierEmbeddedImages.insertDrawing(text.svg, {}, label => ({raw: '![' + _rapierEscapeImageAlt(text.alt) + '][' + label + '] <!--md-layout:v1 width=100%-->', target: {afterId: text.afterId}, stamp}));
			if (!/[\p{L}\p{N}]/u.test(text)) { showToast('No words found.', 'info'); return false; }
			await insert(at, text, label);
			return true;
		} catch (error) {
			if (error?.name !== 'AbortError') showToast(error?.code ? String(error.message) : 'Couldn’t read the words.', 'error', null, error);
			return false;
		} finally { work.end(); }
	}
	async function selected() {
		const image = _rapierImageRuntime.image, record = _rapierImageRecord(_rapierImageRuntime.blockId, _rapierImageRuntime.imageIndex), url = image && _rapierOcrImageUrl(image);
		const span = record && _rapierExcerptCanonicalBlockSpans().get(record.block.id);
		if (!url || !span) return false;
		_rapierCloseImageTools();
		if (!await reader()) return false;
		return run(async ({onProgress}) => {
			let page = await _rapierOcr.impl.page(url, {linked: /^https?:/i.test(url), onProgress: part => onProgress({page: part, pages: 1})});
			page &&= known(page);
			if (!page) throw new Error('The picture could not be read');
			const drawn = await drawing(page);
			if (drawn && !drawn.unsure) return {...drawn, afterId: record.block.id};
			if (drawn) page.reading = {...page.reading, lines: page.reading.lines.filter(line => /[\p{L}\p{N}]{2}|^\d$/u.test(line.text))};
			const {lines} = page.reading, letters = lines.reduce((sum, line) => sum + line.text.length, 0);
			if (lines.reduce((sum, line) => sum + line.text.length * line.score, 0) < letters * .75) throw new Error('The words could not be read');
			return markdown(globalThis.RapierPageLayout.pagesHtml([layout(page)]));
		}, span.start, RAPIER_EDITABLE_WORD);
	}
	return Object.freeze({selected, readPdf, pdf: (file, at) => run(async options => { const read = await readPdf(file, options); return read.canonical ?? markdown(read.html); }, at, RAPIER_EDITABLE_WORD)});
})();
