// SPDX-License-Identifier: AGPL-3.0-only
function _rapierCommitImageSource(blockId, imageIndex, replacement, preservePlacement = true) {
	if (_rapierUserMutationBlocked()) return false;
	const record = _rapierImageRecord(blockId, imageIndex);
	if (!record) { showToast('Picture not found.', 'error'); return false; }
	const { block, image } = record;
	if (preservePlacement && image.placementSource && replacement && !replacement.includes('<!--md-layout:')) {
		replacement += image.placementSource;
	}
	const before = String(block.raw || '');
	const after = before.slice(0, image.start) + replacement + before.slice(image.end);
	if (after === before) return true;
	_rapierCommitBlockEdit(block.id, before, after, {operation: 'document.change-block'});
	block.raw = after;
	block.rendered = renderBlock(after);
	block.dirty = false;
	rapierDirty(block.id);
	const referenceIndexChanged = rebuildReferenceIndex(rapier.document.blocks, [{ ...block, raw: before }], [block]);
	const wrapper = document.querySelector('[data-block-id="' + block.id + '"]');
	if (wrapper) _writeBlockDOM(wrapper, block, { exitEditing: true });
	if (referenceIndexChanged) _rapierRefreshReferenceConsumers(new Set([block.id]));
	_notifyHistoryState();
	_scheduleStatsUpdate();
	const committedImageIndex = record.imageIndex;
	const reselectGuard = Object.freeze(_rapierMutationStamp());
	requestAnimationFrame(() => {
		if (!_rapierMutationStampIsCurrent(reselectGuard) ||
				!rapier.document.blocks.includes(block) ||
				_rapierImageRuntime.blockId !== block.id ||
				_rapierImageRuntime.imageIndex !== committedImageIndex) return;
		const nextWrapper = document.querySelector('[data-block-id="' + block.id + '"]');
		const nextImage = nextWrapper?.querySelectorAll('.block-read [data-rapier-markdown-image]')?.[committedImageIndex];
		if (nextImage) _rapierSelectImage(block, nextImage);
		else _rapierCloseImageTools();
	});
	return true;
}

async function _rapierSetImageWidth(blockId, imageIndex, width) {
    if (_rapierUserMutationBlocked()) return false;

    if (!_rapierSettlePendingDocumentChange()) return false;
    if (_rapierImageRuntime.blockId === Number(blockId) && _rapierImageRuntime.imageIndex === Number(imageIndex) &&
        _rapierImageRuntime.image?.closest('.block-edit')) {
        if (!_rapierSettleSelectedImage()) return false;
        blockId = _rapierImageRuntime.blockId; imageIndex = _rapierImageRuntime.imageIndex;
    }
    const record = _rapierImageRecord(blockId, imageIndex);
    if (!record || !Number.isFinite(width) || width < 0 || width > 100) return false;

    width = Math.round(width * 100) / 100;
    const source = record.block.raw;

    const plan = _rapierPlanImageLayoutChange(record, {width: width || null});
    if (!plan || plan.refuse) {
        showToast(plan?.refuse === 'link' ? 'Move the picture to its own line to resize it.' : 'Move the picture to its own line to resize it.', 'info');
        return false;
    }
    const span = _rapierExcerptCanonicalBlockSpans().get(record.block.id);
    if (!span) return false;
    const reselect = _rapierImageRuntime.blockId === record.block.id && _rapierImageRuntime.imageIndex === record.imageIndex;

    const reselectBase = reselect
        ? Array.from(document.querySelectorAll(':is(#editor-blocks, #editor-blocks > .block-sleep-group) > .block-wrapper')).indexOf(_rapierImageRuntime.image?.closest('.block-wrapper'))
        : -1;
    const reselectOrdinal = reselectBase >= 0 && plan.cut && plan.pictureOffset > 0 ? reselectBase + 1 : reselectBase;
    const reselectImageIndex = plan.cut ? 0 : record.imageIndex;

    const pictureWrapper = reselect && _rapierImageRuntime.image?.isConnected ? _rapierImageRuntime.image.closest(':is(#editor-blocks, #editor-blocks > .block-sleep-group) > .block-wrapper') : null;
    const viewport = pictureWrapper ? _rapierCaptureEditorViewport(pictureWrapper, true, true) : undefined;
    const orderedEdits = plan.edits.sort((a,b) => b.start-a.start);
    const spliceRows = orderedEdits.map(edit => ({
        pos: span.start + edit.start, removed: source.slice(edit.start, edit.end), inserted: edit.text,
    }));

    let committed = false;
    if (!plan.cut) {
        let replacement = source;
        for (const edit of orderedEdits) replacement = replacement.slice(0, edit.start) + edit.text + replacement.slice(edit.end);
        committed = _rapierCommitBlockLayoutInPlace(record.block.id, source, replacement, 'document.resize-image');
    } else {
        const blockIndex = rapier.document.blocks.indexOf(record.block);
        if (blockIndex !== -1 && Array.isArray(plan.pieces) && plan.pieces.length) {
            const newRows = plan.pieces.map((raw, idx) => ({
                id: idx === 0 ? record.block.id : _nextBlockId(), raw,
                type: undefined, order: idx === 0 ? record.block.order : undefined,
                leading: idx === 0 ? (typeof record.block.leading === 'string' ? record.block.leading : null) : '\n\n',
            }));
            committed = _rapierCommitRangesInPlace(
                [{startIndex: blockIndex, blocksBefore: [{id: record.block.id, raw: source, type: record.block.type,
                    order: record.block.order, leading: record.block.leading}], blocksAfter: newRows}],
                spliceRows, 'document.resize-image', newRows.map(row => row.id));
        }
    }
    if (committed !== true) committed = await _rapierCommitSourceProjection(spliceRows,
        'document.resize-image', null, null, viewport);

    if (committed && reselectOrdinal >= 0) {
        const reselectGuard = Object.freeze(_rapierMutationStamp());
        requestAnimationFrame(() => {
            if (!_rapierMutationStampIsCurrent(reselectGuard) || (_rapierImageRuntime.blockId != null &&
                    (_rapierImageRuntime.blockId !== blockId || _rapierImageRuntime.imageIndex !== reselectImageIndex))) return;
            const wrapper = document.querySelectorAll(':is(#editor-blocks, #editor-blocks > .block-sleep-group) > .block-wrapper')[reselectOrdinal];
            const nextBlock = _rapierBoundBlock(wrapper);
            const nextImage = wrapper?.querySelectorAll('.block-read [data-rapier-markdown-image]')?.[reselectImageIndex];
            if (nextBlock && nextImage) _rapierSelectImage(nextBlock, nextImage);
        });
    }
    return committed;
}

function _rapierSelectedImageWidth(record) {
    if (record.image.placement?.width != null) return record.image.placement.width;
    const image = _rapierImageRuntime.image, column = _rapierImageColumnWidth(image);
    return column ? Math.min(100, Math.max(0.01, Math.round(image.getBoundingClientRect().width / column * 10000) / 100)) : 100;
}

function _rapierSetImageAlt(blockId, imageIndex, altText) {
	const record = _rapierImageRecord(blockId, imageIndex);
	if (!record) return false;
	const parts = _rapierRenderModule('render-markdown')._rapierImageAltSourceParts(record.image.altSource);
	const nextAlt = _rapierEscapeImageAlt(String(altText || '').trim()) +
		(parts.width ? '|' + parts.width : '');
	const source = record.block.raw;
	const image = record.image;
	const tail = image.kind === 'reference' && (!image.referenceSource || image.referenceSource === '[]')
		? '][' + image.altSource + ']' + source.slice(image.tokenEnd, image.end)
		: source.slice(image.altEnd, image.end);
	return _rapierCommitImageSource(blockId, imageIndex, source.slice(image.start, image.altStart) + nextAlt + tail);
}

function _rapierEnsureImageUi() {
	if (!_rapierImageRuntime.toolbar) {
		const bar = document.createElement('div');
		bar.className = 'rapier-image-tools';
		bar.hidden = true;
		bar.setAttribute('role', 'toolbar');
		bar.setAttribute('aria-label', 'image tools');
		bar.tabIndex = -1;
		bar.innerHTML =
			'<button type="button" class="rapier-image-tools__btn" data-image-act="view" aria-label="view image">' +
				'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 12s3.5-6 9-6 9 6 9 6-3.5 6-9 6-9-6-9-6Z"/><circle cx="12" cy="12" r="2.5"/></svg></button>' +
			'<button type="button" class="rapier-image-tools__btn" data-image-act="smaller" aria-label="make image smaller">' +
				'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M5 12h14"/></svg></button>' +
			'<button type="button" class="rapier-image-tools__btn rapier-image-tools__size" data-image-act="size" aria-label="set image width">AUTO</button>' +
			'<button type="button" class="rapier-image-tools__btn" data-image-act="larger" aria-label="make image larger">' +
				'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg></button>' +
			'<button type="button" class="rapier-image-tools__btn" data-image-act="edit" aria-label="image description and format" title="Image description and format">' +
				'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + _RAPIER_COMMAND_ICONS.type + '</svg></button>' +
			'<button type="button" class="rapier-image-tools__btn rapier-image-tools__draw" data-image-act="draw" aria-label="edit drawing" hidden></button>' +
			'<button type="button" class="rapier-image-tools__btn rapier-image-tools__trace" data-image-act="trace" aria-label="trace to svg" title="Trace to SVG" hidden>' +
				'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + _RAPIER_COMMAND_ICONS['pen-tool'] + '</svg></button>' +
			'<button type="button" class="rapier-image-tools__btn" data-image-act="element" aria-label="element color" hidden>' +
				'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + _RAPIER_COMMAND_ICONS.droplet + '</svg></button>' +
			'<button type="button" class="rapier-image-tools__btn" data-image-act="save-element" aria-label="Save as Element" title="Save as Element" hidden>' +
				'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + _RAPIER_COMMAND_ICONS.bookmark + '</svg></button>' +
			'<button type="button" class="rapier-image-tools__btn" data-image-act="download" aria-label="download image">' +
				'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="M7 10l5 5 5-5"/><path d="M12 15V3"/></svg></button>' +
			'<button type="button" class="rapier-image-tools__btn" data-image-act="delete" aria-label="delete image">' +
				'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18M8 6V4h8v2M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/></svg></button>' +
			'<button type="button" class="rapier-image-tools__btn" data-image-act="close" aria-label="close image tools">' +
				'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="m6 6 12 12M18 6 6 18"/></svg></button>';
		const brush = document.querySelector('[data-command="insert.draw"] svg');
		if (brush) bar.querySelector('[data-image-act="draw"]').append(brush.cloneNode(true));
		bar.addEventListener('click', event => {
			const action = event.target.closest?.('[data-image-act]')?.dataset.imageAct;
			if (!action) return;
			event.preventDefault();
			_rapierRunImageAction(action);
		});
		document.body.appendChild(bar);
		_rapierImageRuntime.toolbar = bar;
	}
	if (!_rapierImageRuntime.lightbox) {
		const overlay = document.createElement('div');
		overlay.className = 'rapier-image-lightbox';
		overlay.setAttribute('role', 'dialog');
		overlay.setAttribute('aria-modal', 'true');
		overlay.setAttribute('aria-label', 'image preview');
		overlay.innerHTML = '<button type="button" class="rapier-image-lightbox__close" aria-label="close preview">' +
			'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="m6 6 12 12M18 6 6 18"/></svg></button><img alt="">';
		overlay.addEventListener('click', event => {
			if (event.target === overlay || event.target.closest?.('.rapier-image-lightbox__close')) _rapierCloseImagePreview();
		});
		document.body.appendChild(overlay);
		_rapierImageRuntime.lightbox = overlay;
	}
}

function _rapierRefreshImageTools() {
    _rapierEnsureImageUi();
    const record = _rapierImageRecord(_rapierImageRuntime.blockId, _rapierImageRuntime.imageIndex);
    if (!record || !_rapierImageRuntime.image?.isConnected) { _rapierCloseImageTools(); return; }
    const plain = _rapierPlainLayout();
    for (const act of ['smaller', 'size', 'larger']) {
        const btn = _rapierImageRuntime.toolbar.querySelector('[data-image-act="' + act + '"]');
        if (btn) btn.hidden = plain;
    }
    const size = _rapierImageRuntime.toolbar.querySelector('.rapier-image-tools__size');
    if (size) size.textContent = record.image.placement?.width != null ? Math.round(record.image.placement.width) + '%' :
        (_rapierRenderModule('render-markdown')._rapierImageAltSourceParts(record.image.altSource).width ? Math.round(_rapierSelectedImageWidth(record)) + '%' : 'AUTO');
    const drawBtn = _rapierImageRuntime.toolbar.querySelector('.rapier-image-tools__draw');
    if (drawBtn) {
        const present = _rapierDrawOffered();
        drawBtn.hidden = !present || !!record.image.htmlBlock;
        drawBtn.setAttribute('aria-label', present && _rapierDrawImageIsOurs(_rapierImageRuntime.image) ? 'edit drawing' : 'draw on picture');
    }
    const element = _rapierElementImage(_rapierImageRuntime.image);
    _rapierImageRuntime.toolbar.querySelector('[data-image-act="element"]').hidden = !element;
    if (drawBtn && element) drawBtn.hidden = true;
    for (const action of ['view', 'download']) _rapierImageRuntime.toolbar.querySelector('[data-image-act="' + action + '"]').hidden = !!record.image.htmlBlock;
    const selectedCodec = _rapierSelectedImageCodec(record);
    const traceBtn = _rapierImageRuntime.toolbar.querySelector('[data-image-act="trace"]');
    if (traceBtn) {
        traceBtn.hidden = !!record.image.htmlBlock || !selectedCodec || selectedCodec === 'image/svg+xml' ||
            !_rapierPartAvailable('trace') || rapier.document.docKind !== 'markdown';
    }
    _rapierImageRuntime.toolbar.querySelector('[data-image-act="save-element"]').hidden = !!record.image.htmlBlock ||
        selectedCodec !== 'image/svg+xml' || !_rapierPartAvailable('presets') || rapier.document.docKind !== 'markdown';
    const edit = _rapierImageRuntime.toolbar.querySelector('[data-image-act="edit"]');
    edit.setAttribute('aria-label', record.image.htmlBlock ? 'Edit HTML source' : 'image description and format');
    edit.title = record.image.htmlBlock ? 'Edit HTML source' : 'Image description and format';
    if (record.image.htmlBlock && size) {size.textContent = record.image.attrs.height && record.image.attrs.height !== 'auto' ? record.image.attrs.height + ' lines' : 'AUTO'; size.setAttribute('aria-label', 'Set block height');}
    else size?.setAttribute('aria-label', 'set image width');
    if (typeof hideFormatToolbar === 'function') hideFormatToolbar();
    const bar = _rapierImageRuntime.toolbar, opening = bar.hidden;
    bar.hidden = false; _rapierScrollRuntime.place?.();
    if (opening && drawBtn && !drawBtn.hidden && drawBtn.getAttribute('aria-label') === 'edit drawing' && bar.scrollWidth > bar.clientWidth) {
        bar.scrollLeft = Math.max(0, drawBtn.offsetLeft + drawBtn.offsetWidth - bar.clientWidth);
    }
    _rapierScheduleToastLift();
}

function _rapierHandOffFocusToImageTools() {
	const bar = _rapierImageRuntime.toolbar;
	if (!bar || bar.hidden || !bar.isConnected) return;
	const active = document.activeElement;
	if (active && bar.contains(active)) return;
	const editable = !!(active && (active.isContentEditable || active.tagName === 'INPUT' || active.tagName === 'TEXTAREA'));
	if (!editable) return;
	try { active.blur(); } catch (_) {}
	try { bar.focus({preventScroll: true}); } catch (_) {}
}

function _rapierOpenImagePreview() { if (_rapierSheetsPart) _rapierSheetsPart.imagePreview(); else void _rapierPartReady('sheets').then(ready => { if (ready) _rapierSheetsPart.imagePreview(); }); }

async function _rapierChooseRasterFile(target, defaultAlt, options) {
	if (_rapierPictureBlocked()) return false;
	const stamp = _rapierMutationStamp(), loadToken = rapier.identity.loadToken, words = rapier.document.source.read();
	const input = document.createElement('input');
	input.type = 'file';
	input.accept = 'image/png,image/jpeg,image/webp,image/gif,.gif,image/jxl,.jxl,image/avif,.avif,image/heic,image/heif,.heic,.heif,image/svg+xml,.svg';
	if (options && options.camera) { input.accept = 'image/*'; input.setAttribute('capture', 'environment'); }
	input.hidden = true;
	document.body.appendChild(input);
	input.addEventListener('change', async () => {
		const file = input.files && input.files[0];
		try {
			const active = document.activeElement;
			if (file && (active?.isContentEditable || active?.id === 'source-textarea')) { active.blur(); _rapierCheckpointPendingTyping(); }
			const same = () => _rapierMutationStampSharesDocument(stamp) && loadToken === rapier.identity.loadToken && rapier.document.source.read() === words;
			if (file && !_rapierMutationStampFollowed(stamp) && !same()) showToast('Document changed. Choose the picture again.', 'info');
			else if (file) {
				const options = {...target, ...(defaultAlt != null ? {defaultAlt: String(defaultAlt)} : {})};
				await (_rapierIsVectorFile(file) ? _rapierPasteVectorImage(file, options) : _rapierPasteRasterImage(file, options));
			}
		} finally { input.remove(); }
	}, { once: true });
	input.addEventListener('cancel', () => input.remove(), { once: true });

	input.click();
	return true;
}

function _rapierSelectedImageCodec(record) {
    const assets = globalThis.RapierImageAssets, image = _rapierImageRuntime.image;
    const direct = assets.dataImage(image?.getAttribute('data-rapier-image-url') || record.image.destination || '');
    if (direct) return direct.codec;
    const label = image?.getAttribute('data-rapier-asset') || record.image.reference;
    if (!label) return null;
    const row = assets.documentAssets(_rapierSourceText()).assets.get(assets.normalizeLabel(label));
    const data = row && assets.dataImage(row.url);
    return data ? data.codec : null;
}

function _rapierEditSelectedImage() { if (_rapierSheetsPart) _rapierSheetsPart.editImage(); else void _rapierPartReady('sheets').then(ready => { if (ready) _rapierSheetsPart.editImage(); }); }

function _rapierRunImageAction(action) {
    if (action !== 'close' && action !== 'view' && action !== 'download' && _rapierUserMutationBlocked()) return;
    const record = _rapierImageRecord(_rapierImageRuntime.blockId, _rapierImageRuntime.imageIndex);
    if (action === 'close') { _rapierCloseImageTools(); return; }
    if (record?.image.htmlBlock) {
        if (action === 'edit') { _rapierCloseImageTools(); _enterBlockEditAtOffset(record.block.id, 0); return; }
        if (['view', 'draw', 'trace', 'words', 'download'].includes(action)) return;
        if (['size', 'smaller', 'larger'].includes(action)) {
            const stamp = _rapierMutationStamp();
            const setHeight = async height => {
                if (!_rapierMutationStampIsCurrent(stamp)) {showToast('Block changed. Open it again.', 'info'); return;}
                const value = String(height).trim() || 'auto';
                if (value !== 'auto' && (!Number.isFinite(+value) || +value < .5 || +value > 512)) {showToast('Enter auto or 0.5 to 512 lines.', 'info'); return;}
                const edit = globalThis.RapierRenderMarkdown.htmlLayoutEdit(record, {...record.image.layout, lines: value});
                const raw = record.block.raw, span = _rapierExcerptCanonicalBlockSpans().get(record.block.id);
                if (span && document.rapierObjects?.inspect(_rapierImageRuntime.image)?.animated) {
                    const splice = {pos: span.start + edit.start, removed: raw.slice(edit.start, edit.end), inserted: edit.text};
                    const posters = await _rapierDocumentObjects.posterSplices(_rapierSourceText(), [splice], raw.slice(0, edit.start) + edit.text + raw.slice(edit.end));
                    if (!_rapierMutationStampIsCurrent(stamp)) {showToast('Block changed. Open it again.', 'info'); return;}
                    if (!posters) showToast('Couldn’t make a still. Animation kept.', 'info');
                    if (posters?.length) { await _rapierCommitSourceProjection([...posters, splice], 'document.image-layout'); return; }
                }
                _rapierCommitImageSource(record.block.id, record.imageIndex, raw.slice(0, edit.start) + edit.text + raw.slice(edit.end), false);
            };
            if (action === 'size') {
                const open = () => _openFieldDialog({title: 'Block height', fields: [{label: 'Lines', value: record.image.attrs.height || 'auto', placeholder: 'auto'}], okLabel: 'Apply', onOk: values => setHeight(values[0])});
                if (typeof _openFieldDialog === 'function') open();
                else void _rapierPartReady('sheets').then(ready => { if (ready && _rapierMutationStampIsCurrent(stamp) && !_rapierUserMutationBlocked()) open(); });
            }
            else setHeight(Math.max(.5, Math.min(512, (+record.image.attrs.height || 8) + (action === 'larger' ? 1 : -1))));
            return;
        }
    }
    if (action === 'view') { _rapierOpenImagePreview(); return; }
    if (action === 'element') { _rapierComposerAct('recolor'); return; }
    if (action === 'save-element') {
        const image = _rapierImageRuntime.image, name = image?.getAttribute('alt') || '';
        void _rapierPartReady('presets').then(ready => ready && _rapierPresetPart.saveElement(image, name));
        return;
    }
    if (!record) { _rapierCloseImageTools(); return; }
    if (action === 'download') { void globalThis.RapierEmbeddedImages?.downloadOriginal(record); return; }
    if (action === 'smaller' || action === 'larger') {
        void _rapierSetImageWidth(record.block.id, record.imageIndex,
            Math.max(1, Math.min(100, _rapierSelectedImageWidth(record) + (action === 'larger' ? 5 : -5))));
        return;
    }
    if (action === 'size') {
        if (typeof _openFieldDialog !== 'function') {
            const blockId = record.block.id, imageIndex = record.imageIndex, stamp = _rapierMutationStamp();
            void _rapierPartReady('sheets').then(ready => {
                if (ready && _rapierMutationStampIsCurrent(stamp) && _rapierImageRuntime.blockId === blockId && _rapierImageRuntime.imageIndex === imageIndex) _rapierRunImageAction('size');
            });
            return;
        }
        _openFieldDialog({
            title: 'image width',
            fields: [{label: 'percent', placeholder: 'blank = auto', value: record.image.placement?.width != null ||
                _rapierRenderModule('render-markdown')._rapierImageAltSourceParts(record.image.altSource).width ? String(_rapierSelectedImageWidth(record)) : ''}],
            okLabel: 'apply',
            onOk(values) {
                const value = String(values[0] || '').trim().replace(/%$/, '');
                const width = value ? Number(value) : 0;
                if (!Number.isFinite(width) || width < 0 || width > 100 || value && width === 0) {
                    showToast('Enter a width up to 100%.', 'info'); return;
                }
                void _rapierSetImageWidth(record.block.id, record.imageIndex, width);
            },
        });
        return;
    }
    if (action === 'edit') _rapierEditSelectedImage();
    if (action === 'trace') { _rapierTraceSelectedImage(); return; }
    if (action === 'words') { void _rapierPartReady('words', RAPIER_EDITABLE_WORD).then(ready => { if (ready) return globalThis.RapierPictureWords.selected(); }); return; }
    if (action === 'draw' && _rapierDrawOffered()) {
        const ours = _rapierDrawImageIsOurs(_rapierImageRuntime.image);
        void _rapierPartReady('drawing').then(ready => { if (ready) { if (ours) _rapierDrawPart.edit(); else void _rapierDrawPart.onPicture(); } });
    }
    if (action === 'delete') void globalThis.RapierImageFlow?.remove?.();
}

async function _rapierPictureWithoutPlace(bytes, signal) {
    const {withoutLocation} = globalThis.RapierPicturePlace, codec = globalThis.RapierEmbeddedImages.codec;
    try {
        if (globalThis.RapierImageAssets.isJxl(bytes)) try {
            const jpeg = withoutLocation(await codec('restore', bytes.slice(), {}, {signal}));
            return jpeg.removed ? await codec('recompress', jpeg.bytes, {effort: 7}, {signal}) : bytes;
        } catch (error) { if (error?.name === 'AbortError') throw error; }
        return withoutLocation(bytes)?.bytes || bytes;
    } catch (error) {
        if (error?.name === 'AbortError') throw error;
        console.warn('[rapier] the place could not be taken out', error);
        return bytes;
    }
}

async function _rapierNormaliseRaster(file, profile = 'jxl', transform = null, options = {}) {
    const controller = new AbortController(), supplied = options;
    const signal = supplied.signal ? AbortSignal.any([controller.signal, supplied.signal]) : controller.signal;
    const popup = typeof supplied.progress === 'function' ? null : _rapierProgressOpen({
        label: 'Opening image…', after: 500, cancel: () => controller.abort(),
    });
    let fraction = 0;
    options = {...supplied, signal,
        progress(value) {
            if (!Number.isFinite(value)) return;
            fraction = Math.max(fraction, Math.min(1, Math.max(0, value)));
            supplied.progress?.(fraction); popup?.set(fraction);
        },
        status(message) { supplied.status?.(message); popup?.set(fraction, message); },
    };
    try {
        transform = _rapierCanonicalImportedTransform(transform);
        const assets = globalThis.RapierImageAssets;
        const check = () => options.signal?.throwIfAborted();
        check();
        options.status?.('Opening image…');
        const {bytes, isJxl, mime, info, converted = false} = options.input || await _rapierReadRasterFile(file);
        check();
        options.progress(0.05);
        const finish = async (data, width, height) => {
            check();
            options.progress(0.95);
            const asset = await assets.createAsset(data, {width, height}, {title: options.title});
            check();
            options.progress(1);
            return {asset, reference: asset.label, dataUrl: asset.url, bytes: data.length, width, height};
        };
        if ((mime === 'image/gif' || info.animated) && (transform || options.maxDimension > 0 && Math.max(info.width, info.height) > options.maxDimension)) throw new Error('Animated media keeps its original pixels. Resize its document placement instead.');
        if ((isJxl || mime === 'image/gif' || profile === 'original') && !transform && !converted) {
            const {width, height} = assets.imageDimensions(bytes, mime);
            if (!(options.maxDimension > 0 && Math.max(width, height) > options.maxDimension))
                return await finish(bytes, width, height);
        }
        if (mime === 'image/jpeg' && profile === 'jxl' && !transform && _rapierJxlEncoderPresent()) {
            const longest = Math.max(info?.width || 0, info?.height || 0);
            if (!(options.maxDimension > 0 && longest > options.maxDimension)) {
                options.status?.('Carrying the JPEG into the compact image…');
                let carried = null;
                try {
                    const made = await globalThis.RapierEmbeddedImages.codec('recompress', bytes.slice(), {effort: 7}, {
                        signal: options.signal, progress: value => options.progress(0.05 + value * 0.9),
                    });
                    carried = {bytes: made, ...assets.imageDimensions(made, 'image/jxl')};
                }
                catch (error) { if (error?.name === 'AbortError') throw error; }
                check();
                if (carried?.bytes && assets.validCarriedDimensions(carried.width, carried.height)) {
                    options.status?.('Preparing the embedded image…');
                    return await finish(carried.bytes, carried.width, carried.height);
                }
            }
        }
        let decoded = null, canvas = null;
        const releaseDecoded = () => {
            if (decoded?.close) decoded.close();
            if (decoded?.nodeName === 'CANVAS') { decoded.width = 0; decoded.height = 0; }
            else if (decoded?.nodeName === 'IMG') decoded.removeAttribute('src');
            decoded = null;
        };
        try {
            try { decoded = await _rapierDecodeAdded(new Blob([bytes], {type: mime})); }
            catch (error) {
                if (error?.code === 'IMAGE_DAMAGED') throw error;
                if (mime === 'image/heic' || mime === 'image/heif') {
                    if (!globalThis.RapierHeic && typeof _rapierPartReady === 'function') await _rapierPartReady('largephoto').catch(() => {});
                    const heic = globalThis.RapierHeic;
                    if (heic?.isHeic(bytes)) {
                        const longest = Math.max(info?.width || 0, info?.height || 0);
                        if (profile === 'jxl' && !transform && !(options.maxDimension > 0 && longest > options.maxDimension) && _rapierJxlEncoderPresent()) {
                            try {
                                options.status?.('Making the compact image on this device…');
                                const hd = await heic.decodeHeic(bytes, {wide: heic.heicBitDepth(bytes) > 8, signal: options.signal});
                                check();
                                const colorOpts = hd.icc ? {icc: hd.icc} : (hd.cicp || {});
                                const input = {width: hd.width, height: hd.height, data: hd.data, ...(hd.bitDepth === 16 ? {bitDepth: 16} : {}), ...colorOpts};
                                let encoded = await globalThis.RapierEmbeddedImages.codec('encode', input,
                                    {fidelity: {quality: 90}, effort: 7},
                                    {signal: options.signal, progress: value => options.progress(0.05 + value * 0.9)});
                                encoded = globalThis.RapierPicturePlace.withoutLocation(heic.carryHeicMetadata(encoded, {exif: hd.exif, xmp: hd.xmp})).bytes;
                                check();
                                options.status?.('Preparing the embedded image…');
                                return await finish(encoded, hd.width, hd.height);
                            } catch (heicErr) { if (heicErr?.name === 'AbortError') throw heicErr; }
                        } else {
                            try { decoded = await heic.heicToBitmap(bytes, {signal: options.signal}); }
                            catch (heicErr) { if (heicErr?.name === 'AbortError') throw heicErr; }
                        }
                    }
                }
                if (!decoded) {
                    if (converted) throw Object.assign(new Error('This ' + (mime === 'image/avif' ? 'AVIF' : 'HEIC') + ' picture can’t be read here.'), {code: 'IMAGE_UNREADABLE'});
                    if (!isJxl) throw error;
                    check();
                    const readable = globalThis.RapierEmbeddedImages.jxlDisplayable();
                    throw Object.assign(new Error(readable ?
                        'This picture is damaged and can’t be converted.' :
                        _rapierUiHere() + ' can’t read JPEG XL. ' + (window.RapierPlatform?.environment.updateEngine || 'Try another browser.')),
                        {code: readable ? 'IMAGE_DAMAGED' : 'IMAGE_JXL_UNREADABLE'});
                }
            }
            check();
            let width = decoded.naturalWidth || decoded.width, height = decoded.naturalHeight || decoded.height;
            if (!(isJxl && !transform) && !assets.validAssetDimensions(width, height)) throw new Error('This image exceeds the 24 megapixel image limit.');
            if (transform) {
                const transformed = _rapierTransformImportedRaster(decoded, width, height, transform);
                releaseDecoded(); decoded = transformed;
                width = transformed.width; height = transformed.height;
            }
            const scale = options.maxDimension > 0 ? Math.min(1, options.maxDimension / Math.max(width, height)) : 1;
            const resized = scale < 1;
            if (resized) {
                width = Math.max(1, Math.round(width * scale)); height = Math.max(1, Math.round(height * scale));
            }
            if (decoded?.nodeName === 'CANVAS' && !resized) { canvas = decoded; decoded = null; }
            else { canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height; }
            (await _rapierPictureChecks()).checkCanvas();
            const context = canvas.getContext('2d', {alpha: !!transform || mime !== 'image/jpeg', willReadFrequently: true});
            if (!context) throw new Error('Image conversion is unavailable.');
            if (decoded) {
                if (resized) { context.imageSmoothingEnabled = true; context.imageSmoothingQuality = 'high'; }
                context.drawImage(decoded, 0, 0, width, height); releaseDecoded();
            }
            const wantsJxl = profile === 'jxl' || isJxl && resized;
            if (wantsJxl && _rapierJxlEncoderPresent()) {
                options.status?.('Making the compact image on this device…');
                const rgba = context.getImageData(0, 0, width, height);
                canvas.width = 0; canvas.height = 0; canvas = null;
                const choice = {fidelity: mime === 'image/png' ? 'exact' : {quality: 90}, effort: 7};
                if (mime === 'image/png' && options.effort) choice.effort = options.effort;
                const encoded = await globalThis.RapierEmbeddedImages.codec('encode', {width, height, data: rgba.data}, choice,
                    {signal: options.signal, progress: value => options.progress(0.05 + value * 0.9)});
                check();
                options.status?.('Preparing the embedded image…');
                return await finish(encoded, width, height);
            }
            if (profile === 'portable' || wantsJxl && !_rapierJxlEncoderPresent()) {
                options.status?.('Preparing the embedded image…');
                const rgba = context.getImageData(0, 0, width, height);
                let opaque = true;
                for (let at = 3; at < rgba.data.length; at += 4) if (rgba.data[at] !== 255) { opaque = false; break; }
                let output = await _rapierCanvasBlob(canvas, 'image/png', 1);
                if (opaque) {
                    const jpeg = await _rapierCanvasBlob(canvas, 'image/jpeg', 0.92);
                    if (jpeg && output && jpeg.size < output.size) output = jpeg;
                }
                canvas.width = 0; canvas.height = 0; canvas = null;
                check();
                if (!output) throw new Error(_rapierUiHere() + ' could not embed this image.');
                return await finish(new Uint8Array(await output.arrayBuffer()), width, height);
            }
            const outputType = resized && !transform && !converted ? mime : 'image/png';
            const output = await _rapierCanvasBlob(canvas, outputType, 1);
            check();
            if (!output || output.type !== outputType) throw new Error(_rapierUiHere() + ' can’t resize this format. Choose full size or turn off Keep original format.');
            return await finish(new Uint8Array(await output.arrayBuffer()), width, height);
        } finally {
            releaseDecoded();
            if (canvas) { canvas.width = 0; canvas.height = 0; }
        }
    } finally {
        popup?.end();
    }
}

async function _rapierRasterAsIs(read, error) {
    if (read.converted || error?.name === 'AbortError' || error?.code === 'IMAGE_DAMAGED') return null;
    try {
        const asset = await globalThis.RapierImageAssets.createAsset(read.bytes, null, {title: ''});
        console.warn('[rapier] the picture is kept as it is', error);
        return {asset, reference: asset.label, dataUrl: asset.url, bytes: asset.byteLength, width: asset.width, height: asset.height};
    } catch (_) { return null; }
}

function _rapierImageDescription(file, target) {
    const captured = {...target, sourceSelection: target.sourceSelection ? {...target.sourceSelection} : null,
        replaceImage: target.replaceImage ? {...target.replaceImage} : null};
    const current = captured.replaceImage && _rapierImageRecord(captured.replaceImage.blockId, captured.replaceImage.imageIndex);
    if (captured.replaceImage && !current) return null;
    const filenameAlt = String(file.name || '').replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ');
    const alt = String(target.defaultAlt ?? (current ? _rapierRenderModule('render-markdown')._rapierImageAltText(_rapierRenderModule('render-markdown')._rapierImageAltSourceParts(current.image.altSource).alt) :
        (/^(image|blob|clipboard|pasted image)$/i.test(filenameAlt) ? '' : filenameAlt)));
    return {captured, current, alt};
}

async function _rapierPasteRasterImage(file, target = {}) {
    try { if (_rapierEmbed.active) _rapierEmbedPictureLimit(file.size); } catch (error) { showToast(error.message, 'error'); return false; }
    if (_rapierPictureBlocked()) return false;
    if (rapier.document.docKind !== 'markdown') { showToast('Pictures work only in Markdown.', 'info'); return false; }

    const opening = target.direct?.progress ? null : _rapierProgressOpen({label: 'Opening image', after: 500});
    const reading = _rapierReadRasterFile(file).then(value => ({value}), error => ({error}));
    const loadToken = rapier.identity.loadToken;
    let stamp, read;
    const holds = () => { const now = _rapierMutationStampFollowed(stamp); if (now) stamp = now; return !!now; };
    try {
        const settled = await _rapierWithSettledExternalDocument(() => Object.freeze(_rapierMutationStamp()), {quiet: true});
        if (!settled.settled || loadToken !== rapier.identity.loadToken) return false;
        if (target.nativePasteStamp && !_rapierMutationStampFollowed(target.nativePasteStamp)) return false;
        stamp = settled.value;
        read = await reading;
        if (!target.direct && typeof _openFieldDialog !== 'function' && !await _rapierPartReady('sheets')) {
            if (typeof target.deliver === 'function') target.deliver(null);
            return false;
        }
    } finally { opening?.end(); }
    if (!holds()) return false;
    if (read.error) { showToast('Couldn’t read that picture.', 'error', null, read.error); return false; }
    const description = _rapierImageDescription(file, target);
    if (!description) return false;
    const {captured, current, alt} = description;
    if (target.direct) {
        const profile = target.direct.profile === 'original' ? 'original' : _rapierDefaultImageProfile();
        try {
            const {signal, progress} = target.direct;
            const result = await _rapierNormaliseRaster(file, profile, null, {input: read.value, title: current?.image.title || '', maxDimension: 0, signal, progress});
            const normalized = await globalThis.RapierEmbeddedImages.prepare(result, {signal});
            signal?.throwIfAborted();
            if (!holds() || _rapierUserMutationBlocked() || target.direct.fresh && !target.direct.fresh()) { showToast('Picture changed. Open it again.', 'info'); return false; }
            const raw = '![' + _rapierEscapeImageAlt(alt.trim()) + '][' + normalized.reference + ']';
            const done = await globalThis.RapierEmbeddedImages.insert(normalized, raw, captured, stamp);
            if (!done) showToast('Document changed. Choose the picture again.', 'info');
            return done;
        } catch (error) {
            if (error?.name !== 'AbortError') showToast('Couldn’t change the picture format.', 'error', null, error);
            return false;
        }
    }
    const fitLimit = 1600, prepared = new Map();
    const nativeIntake = window.RapierPlatform?.environment?.native === true && Number.isSafeInteger(Number(target.nativeIntake?.nativeIntakeId)) &&
        Number(target.nativeIntake?.nativeIntakeId) > 0 ? target.nativeIntake : null;
    const keepHere = !nativeIntake && !_rapierEmbed.active && !_rapierNotesOwnTheDocument() && window.RapierPlatform?.recovery?.ownsStore !== true;
    const keepInNote = !nativeIntake && !_rapierEmbed.active && !captured.replaceImage && _rapierNotesOwnTheDocument();
    let nativeRetired = false, inNote = null, inNoteReference = '';
    let keeping = null;
    const keepOriginal = (convertedAsset = null) => {
        if (!keepHere) return Promise.resolve(null);
        if (!keeping) keeping = (async () => {
            const assets = globalThis.RapierImageAssets;
            const asset = convertedAsset || await assets.createAsset(read.value.bytes, null, {title: current?.image.title || ''});
            const text = '![' + _rapierEscapeImageAlt(String(dialog.inputs[0].value || '').trim()) + '][' + asset.reference + ']\n\n' + asset.block + '\n';
            const name = String(file.name || 'picture').replace(/\.[^.]*$/, '') + '.md';
            const filename = _rapierDocumentNameIsAdmissible(name) ? name : 'picture.md', documentAuthority = 'picture:' + crypto.randomUUID();
            const ledger = RapierLedger.exportLedger({text, metadata: {filename, docKind: 'markdown'}, records: [], documentAuthority, revision: 0, complete: true});
            const record = await _rapierParkHeldRecovery({text, filename, docKind: 'markdown', ledger, documentAuthority, documentRevision: 0,
                sourceRootId: ledger.head.root, historyComplete: true}, {setAside: true, picture: true});
            if (!record) throw new Error('This picture could not be kept for recovery. Keep this page open and try again.');
            return record;
        })().catch(error => { keeping = null; throw error; });
        return keeping;
    };
    const retireOriginal = async (discard = false) => {
        if (inNote) {
            const name = inNote; inNote = null;
            if (discard) await _rapierNotesOriginals.drop(name);
            else _rapierNotesOriginals.place(name, inNoteReference);
            return;
        }
        const record = nativeIntake ? null : await keeping?.catch(() => null);
        if (nativeIntake ? nativeRetired : !record) return;
        const fresh = () => discard ? holds() : _rapierMutationStampSharesDocument(stamp);
        if (!fresh()) {
            if (nativeIntake?.purpose === 'clipboard') { window.RapierPlatform.files.clearIntake(nativeIntake); nativeRetired = true; }
            return;
        }
        if (!discard) {
            try { if (await rapierFlushDirty({snapshot: true, durable: true}) !== true) return; }
            catch (_) { return; }
        }
        if (!fresh()) return;
        if (nativeIntake) {
            _rapierMarkExternalIntakeAccepted(nativeIntake);
            try { window.RapierPlatform?.files?.clearIntake?.(nativeIntake); nativeRetired = true; } catch (_) {}
        } else await _rapierClearHeldRecovery(record, fresh);
    };
    let active = null, previewVersion = 0;
    const choiceKey = (profile, size) => (read.value.isJxl ? 'jxl' : profile) + ':' +
        (size === 'fit' && Math.max(read.value.info.width, read.value.info.height) > fitLimit ? 'fit' : 'full');
    async function prepareChoice(profile, size, progress) {
        dialog.signal.throwIfAborted();
        const key = choiceKey(profile, size);
        if (prepared.has(key)) { progress?.(1); return prepared.get(key); }
        if (active?.key === key) { if (progress) { active.progress = progress; progress(active.fraction); } return active.promise; }
        const previous = active;
        previous?.controller.abort();
        const job = {key, controller: new AbortController(), progress, fraction: 0};
        job.promise = (previous ? previous.promise.catch(() => {}) : Promise.resolve()).then(async () => {
            job.controller.signal.throwIfAborted();
            if (!holds()) throw new Error('Document changed; choose the image again.');
            if (!read.value.converted) await keepOriginal();
            job.controller.signal.throwIfAborted();
            if (!holds()) throw new Error('Document changed; choose the image again.');
            const result = await _rapierNormaliseRaster(file, profile, null, {
                input: read.value, title: current?.image.title || '', maxDimension: size === 'fit' ? fitLimit : 0,
                signal: job.controller.signal, progress: fraction => { job.fraction = fraction; job.progress?.(fraction); },
            });
            if (read.value.converted) await keepOriginal(result.asset);
            job.controller.signal.throwIfAborted();
            if (!holds()) throw new Error('Document changed; choose the image again.');
            prepared.set(key, result);
            return result;
        }).finally(() => { if (active === job) active = null; });
        active = job;
        return job.promise;
    }
    const largePhoto = !read.value.isJxl && read.value.mime !== 'image/gif' && !read.value.info.animated
        && (read.value.info.width || 0) * (read.value.info.height || 0) > 5e6;
    const dialog = _openFieldDialog({
        ariaLabel: captured.replaceImage ? 'Replace image' : 'Embed image',
        fields: [
            {label: 'image description', placeholder: 'what the picture shows', value: alt},
            {label: 'Keep original image format', type: 'toggle', advanced: true,
                value: (target.storage || RapierPreferences.read('imageStorage')) === 'original',
                description: (_rapierJxlEncoderPresent() ?
                    'Pictures are saved as JPEG XL: small files at full quality. GitHub and Obsidian don\u2019t show JPEG XL yet; keep the original format for files you post there.' :
                    'Pictures are saved as PNG, or JPEG for photos. Keep the original format to keep the file exactly.') +
                    (read.value.info.auxiliaryPictures || read.value.info.cameraMotion ?
                        ' This photo carries extra pictures or motion; only Full size with the original format keeps them.' : '')},
            {label: 'image size', type: 'choice', advanced: !largePhoto, value: largePhoto && RapierPreferences.read('downsizeLargeImages') !== false ? 'fit' : 'full', options: [
                {value: 'full', label: 'Full size', detail: 'Original dimensions'},
                {value: 'fit', label: 'Fit to document', detail: 'Up to 1600 pixels'},
            ]},
        ],
        okLabel: captured.replaceImage ? 'replace' : 'embed', progress: 'Saving picture',
        initialFocus: 'submit', restoreFocus: false, onEnd: target.onEnd,
        async prepare(values, processing) {
            previewVersion++;
            const abort = () => active?.controller.abort(processing.signal?.reason);
            processing.signal?.throwIfAborted();
            processing.signal?.addEventListener('abort', abort, {once: true});
            try {
                if (keepInNote && !inNote) inNote = await _rapierNotesOriginals.keep(file, {alt: String(values[0] || '').trim(), original: !!values[1], fit: values[2] === 'fit',
                    after: rapier.document.blocks.find(block => block.id === captured.afterId)?.raw || ''}).catch(() => null);
                processing.signal?.throwIfAborted();
                const normalized = await prepareChoice(values[1] ? 'original' : _rapierDefaultImageProfile(), values[2], processing.progress);
                processing.signal?.throwIfAborted();
                return await globalThis.RapierEmbeddedImages.prepare(normalized, processing);
            } catch (error) {
                const asIs = keepInNote && !processing.signal?.aborted && holds() ? await _rapierRasterAsIs(read.value, error) : null;
                if (asIs) return globalThis.RapierEmbeddedImages.prepare(asIs, processing);
                if (inNote) await retireOriginal(true);
                throw error;
            } finally { processing.signal?.removeEventListener('abort', abort); }
        },
        async onOk(values, normalized) {
            inNoteReference = normalized.reference;
            _rapierSettleInput();
            if (!holds() || _rapierUserMutationBlocked()) {
                showToast('Document changed. Choose the picture again.', 'info');
                if (nativeIntake?.purpose === 'clipboard' || inNote) await retireOriginal(true);
                if (typeof target.deliver === 'function') target.deliver(null);
                return;
            }
            const profile = values[1] ? 'original' : _rapierDefaultImageProfile();
            try {
                if (!holds()) {
                    showToast('Document changed. Choose the picture again.', 'info');
                    if (typeof target.deliver === 'function') target.deliver(null);
                    return;
                }
                const raw = '![' + _rapierEscapeImageAlt(String(values[0] || '').trim()) + '][' + normalized.reference + ']';
                if (typeof target.deliver === 'function') {
                    target.deliver({normalized, raw, stamp, profile, animated: !!read.value?.info?.animated, retire: retireOriginal});
                    return;
                }
                if (await globalThis.RapierEmbeddedImages.insert(normalized, raw, captured, stamp)) {
                    RapierPreferences.write('imageStorage', profile);
                    await retireOriginal();
                    _rapierFocusAfterInsertedImage(raw);
                } else showToast('Document changed. Choose the picture again.', 'info');
            } catch (error) {
                if (typeof target.deliver === 'function') target.deliver(null);
                showToast('Couldn’t add the picture.', 'error', null, error);
            }
        },
        onCancel() {
            if (typeof target.deliver === 'function') target.deliver(null);
            void retireOriginal(true);
        },
    });
    const choices = Array.from(dialog.inputs[2].querySelectorAll('input'));
    const detail = (choice, result, error = '') => {
        const note = choice.closest('label').querySelector('[data-choice-detail]');
        note.dataset.said ??= note.textContent;
        if (result) {
            const asset = result.asset;

            const bytes = asset.block.length + _rapierSourceEncoder.encode(asset.title).length - asset.title.length;
            const size = bytes < 1024 ? bytes + ' B' : bytes < 1048576 ? (bytes / 1024).toFixed(1) + ' KiB' : (bytes / 1048576).toFixed(1) + ' MiB';
            note.textContent = result.width + ' × ' + result.height + ' · ' + size + ' embedded';
        } else note.textContent = error || note.dataset.said;
        note.toggleAttribute('data-error', !!error);
    };
    async function previewChoices() {
        if (dialog.signal.aborted || dialog.advanced.getAttribute('aria-expanded') !== 'true') return;
        const version = ++previewVersion, profile = dialog.inputs[1].checked ? 'original' : _rapierDefaultImageProfile();
        const ordered = choices.toSorted((a, b) => Number(b.checked) - Number(a.checked));
        for (const choice of choices) detail(choice, prepared.get(choiceKey(profile, choice.value)));
        for (const choice of ordered) {
            const popup = prepared.has(choiceKey(profile, choice.value)) ? null : dialog.progress({label: 'Checking sizes', after: 500});
            try {
                const result = await prepareChoice(profile, choice.value, popup?.set);
                if (version !== previewVersion || dialog.signal.aborted) return;
                detail(choice, result);
            } catch (error) {
                if (version !== previewVersion || dialog.signal.aborted) return;
                detail(choice, null, String(error.message || error));
            } finally { popup?.end(); }
        }
    }
    dialog.advanced.addEventListener('click', () => { void previewChoices(); });
    dialog.inputs[1].addEventListener('change', () => { void previewChoices(); });
    dialog.inputs[2].addEventListener('change', () => { void previewChoices(); });
    dialog.signal.addEventListener('abort', () => { previewVersion++; active?.controller.abort(); prepared.clear(); }, {once: true});
    return true;
}

async function _rapierReadVectorFile(file) {
    const assets = globalThis.RapierImageAssets;
    const bytes = await _rapierReadImageFileBytes(file);
    const info = assets.inspectSVG(bytes);
    return {bytes, info};
}

async function _rapierNormaliseVector(file, options = {}) {
    const assets = globalThis.RapierImageAssets;
    const check = () => options.signal?.throwIfAborted();
    check();
    const {bytes, info} = options.input || await _rapierReadVectorFile(file);
    check();
    const asset = await assets.createAsset(bytes, {width: info.width, height: info.height},
        {title: options.title || '', codec: 'image/svg+xml'});
    check();
    return {asset, reference: asset.label, dataUrl: asset.url, bytes: asset.byteLength, width: asset.width, height: asset.height};
}

async function _rapierPasteVectorImage(file, target = {}) {
    try { if (_rapierEmbed.active) _rapierEmbedPictureLimit(file.size); } catch (error) { showToast(error.message, 'error'); return false; }
    if (_rapierPictureBlocked()) return false;
    if (rapier.document.docKind !== 'markdown') { showToast('Pictures work only in Markdown.', 'info'); return false; }

    const reading = _rapierReadVectorFile(file).then(value => ({value}), error => ({error}));
    const loadToken = rapier.identity.loadToken;
    const settled = await _rapierWithSettledExternalDocument(() => Object.freeze(_rapierMutationStamp()), {quiet: true});
    if (!settled.settled || loadToken !== rapier.identity.loadToken) return false;
        if (target.nativePasteStamp && !_rapierMutationStampFollowed(target.nativePasteStamp)) return false;
    let stamp = settled.value;
    const holds = () => { const now = _rapierMutationStampFollowed(stamp); if (now) stamp = now; return !!now; };
    const read = await reading;
    if (typeof _openFieldDialog !== 'function' && !await _rapierPartReady('sheets')) {
        if (typeof target.deliver === 'function') target.deliver(null);
        return false;
    }
    if (!holds()) return false;
    if (read.error) { showToast('Couldn’t read that picture.', 'error', null, read.error); return false; }
    const description = _rapierImageDescription(file, target);
    if (!description) return false;
    const {captured, current, alt} = description;
    const nativeIntake = target.nativeIntake?.purpose === 'clipboard' ? target.nativeIntake : null;
    let retired = false;
    const retire = async (discard = false) => {
        if (!nativeIntake || retired) return;
        if (!discard && _rapierMutationStampSharesDocument(stamp)) {
            if (await rapierFlushDirty({snapshot: true, durable: true}) !== true) return;
            if (_rapierMutationStampSharesDocument(stamp)) _rapierMarkExternalIntakeAccepted(nativeIntake);
        }
        window.RapierPlatform.files.clearIntake(nativeIntake); retired = true;
    };
    let prepared = null;
    _openFieldDialog({
        ariaLabel: captured.replaceImage ? 'Replace image' : 'Embed image',
        fields: [{label: 'image description', placeholder: 'what the picture shows', value: alt}],
        okLabel: captured.replaceImage ? 'replace' : 'embed', progress: 'Saving picture',
        initialFocus: 'submit', restoreFocus: false, onEnd: target.onEnd,
        async prepare(values, processing) {
            if (!holds()) throw new Error('Document changed; choose the image again.');
            if (!prepared) {
                const normalized = await _rapierNormaliseVector(file, {
                    input: read.value, title: current?.image.title || '', signal: processing.signal,
                });
                if (!holds()) throw new Error('Document changed; choose the image again.');
                prepared = await globalThis.RapierEmbeddedImages.prepare(normalized, processing);
            }
            return prepared;
        },
        async onOk(values, normalized) {
            _rapierSettleInput();
            if (!holds() || _rapierUserMutationBlocked()) {
                showToast('Document changed. Choose the picture again.', 'info');
                await retire(true);
                if (typeof target.deliver === 'function') target.deliver(null);
                return;
            }
            try {
                if (!holds()) {
                    showToast('Document changed. Choose the picture again.', 'info');
                    if (typeof target.deliver === 'function') target.deliver(null);
                    return;
                }
                const raw = '![' + _rapierEscapeImageAlt(String(values[0] || '').trim()) + '][' + normalized.reference + ']';
                if (typeof target.deliver === 'function') {
                    target.deliver({normalized, raw, stamp, retire});
                    return;
                }
                if (await globalThis.RapierEmbeddedImages.insert(normalized, raw, captured, stamp)) {
                    await retire();
                    _rapierFocusAfterInsertedImage(raw);
                } else showToast('Document changed. Choose the picture again.', 'info');
            } catch (error) {
                if (typeof target.deliver === 'function') target.deliver(null);
                showToast('Couldn’t add the picture.', 'error', null, error);
            }
        },
        onCancel() {
            if (typeof target.deliver === 'function') target.deliver(null);
            void retire(true);
        },
    });
    return true;
}

function _rapierTraceSelectedImage() {
    if (_rapierUserMutationBlocked()) return false;
    if (rapier.document.docKind !== 'markdown') { showToast('Pictures work only in Markdown.', 'info'); return false; }
    if (!_rapierPartAvailable('trace')) { showToast('SVG trace is unavailable here.', 'info'); return false; }
    const record = _rapierImageRecord(_rapierImageRuntime.blockId, _rapierImageRuntime.imageIndex);
    if (!record || record.image.htmlBlock) { showToast('Picture not found.', 'info'); return false; }
    const codec = _rapierSelectedImageCodec(record);
    if (!codec || codec === 'image/svg+xml') return false;
    if (typeof _openFieldDialog !== 'function') {
        const blockId = record.block.id, imageIndex = record.imageIndex, stamp = _rapierMutationStamp(), loadToken = rapier.identity.loadToken;
        void _rapierPartReady('sheets').then(ready => {
            if (ready && _rapierMutationStampIsCurrent(stamp) && loadToken === rapier.identity.loadToken &&
                _rapierImageRuntime.blockId === blockId && _rapierImageRuntime.imageIndex === imageIndex) _rapierTraceSelectedImage();
        });
        return true;
    }
    const image = _rapierImageRuntime.image;
    const blockId = record.block.id, imageIndex = record.imageIndex;
    const id = image?.getAttribute('data-rapier-asset') || image?.getAttribute('data-rapier-image-url') || record.image.reference || record.image.destination;
    const alt = image?.getAttribute('alt') ??
        _rapierRenderModule('render-markdown')._rapierImageAltText(_rapierRenderModule('render-markdown')._rapierImageAltSourceParts(record.image.altSource).alt);
    const title = record.image.title || '';
    const stamp = Object.freeze(_rapierMutationStamp()), occurrence = record.image.source, loadToken = rapier.identity.loadToken;
    const fresh = () => {
        const now = _rapierImageRecord(blockId, imageIndex);
        return _rapierMutationStampIsCurrent(stamp) && loadToken === rapier.identity.loadToken && !!now && now.image.source === occurrence;
    };
    _openFieldDialog({
        title: 'Trace to SVG',
        fields: [
            {type: 'select', label: 'Mode', value: 'color', options: [
                {value: 'color', label: 'Color'},
                {value: 'line-art', label: 'Line art'},
                {value: 'bw', label: 'Black & white'},
                {value: 'coloring', label: 'Coloring page'},
                {value: 'poster', label: 'Poster'},
                {value: 'silhouette', label: 'Silhouette'},
            ]},
            {type: 'range', label: 'Detail', min: 1, max: 5, step: 1, value: 5},
            {type: 'select', label: 'Place', value: 'replace', options: [
                {value: 'replace', label: 'Replace picture'},
                {value: 'beside', label: 'Beside picture'},
            ]},
        ],
        okLabel: 'trace',
        progress: 'Tracing picture',
        initialFocus: 'submit',
        async prepare(values, processing) {
            if (!fresh()) throw new Error('Picture changed. Try again.');
            const ready = await _rapierPartReady('trace');
            processing.signal?.throwIfAborted();
            if (!ready || !globalThis.RapierSvgTracePart) throw new Error('Couldn’t load SVG trace.');
            if (!fresh()) throw new Error('Picture changed. Try again.');
            const row = await globalThis.RapierEmbeddedImages.portable(_rapierSourceText(), id, {png: true});
            processing.signal?.throwIfAborted();
            const mode = values[0] || 'color';
            const detail = Math.max(1, Math.min(5, Math.round(Number(values[1]) || 5)));
            const traced = await globalThis.RapierSvgTracePart.traceSource(row.url, {mode, detail}, {
                signal: processing.signal,
                progress: fraction => processing.progress?.(fraction),
            });
            processing.signal?.throwIfAborted();
            if (!fresh()) throw new Error('Picture changed. Try again.');
            const bytes = new TextEncoder().encode(traced.svg);
            const width = traced.naturalWidth || traced.width, height = traced.naturalHeight || traced.height;
            const normalized = await _rapierNormaliseVector(null, {
                input: {bytes, info: {width, height}},
                title,
                signal: processing.signal,
            });
            processing.signal?.throwIfAborted();
            return globalThis.RapierEmbeddedImages.prepare(normalized, processing);
        },
        async onOk(values, prepared) {
            _rapierSettleInput();
            if (!fresh() || _rapierUserMutationBlocked()) {
                showToast('Picture changed. Try again.', 'info');
                return;
            }
            try {
                const raw = '![' + _rapierEscapeImageAlt(String(alt || '').trim()) + '][' + prepared.reference + ']';
                const target = values[2] === 'beside'
                    ? {afterId: blockId}
                    : {replaceImage: {blockId, imageIndex}};
                if (await globalThis.RapierEmbeddedImages.insert(prepared, raw, target, stamp)) {
                    _rapierFocusAfterInsertedImage(raw);
                } else {
                    showToast('Picture changed. Try again.', 'info');
                }
            } catch (error) {
                showToast('Couldn’t trace the picture.', 'error', null, error);
            }
        },
    });
    return true;
}
