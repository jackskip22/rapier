// SPDX-License-Identifier: AGPL-3.0-only
(function () {
	'use strict';

	const listeners = new Set();
	let revision = 0;
	let lastStateJson = '';
	let lastStateSnapshot = null;
	let lastAnnouncedHash = '';
	let framePending = false;
	let hostUnsubscribe = null;
	const wells = Array(6).fill(null);
	let lastFindMix = null;
	let pendingConfirm = null;
	let pendingTextEdit = null;
	let textEditSeq = 0;
	let brushTextRequestSeq = 0;
	let nativeProgress = null;

	function deepFreeze(value) {
		if (value && typeof value === 'object' && !Object.isFrozen(value)) {
			Object.freeze(value);
			for (const item of Object.values(value)) deepFreeze(item);
		}
		return value;
	}

	function scheduleFrame(fn) {
		if (typeof globalThis.requestAnimationFrame === 'function') {
			globalThis.requestAnimationFrame(fn);
			return;
		}
		setTimeout(fn, 16);
	}

	function registryModule() {
		return globalThis.RapierWatercolorControls || null;
	}

	function drawState() {
		try {
			if (typeof _rapierDrawState !== 'undefined' && _rapierDrawState) return _rapierDrawState;
		} catch (_) {}
		return globalThis._rapierDrawPart?.state || globalThis._rapierDrawState || null;
	}

	function waterEngine() {
		try {
			if (typeof _rapierWaterEngine === 'function') return _rapierWaterEngine();
		} catch (_) {}
		return globalThis.RapierDrawWater || null;
	}

	function drawIcons() {
		try {
			if (typeof RAPIER_DRAW_ICONS !== 'undefined' && RAPIER_DRAW_ICONS) return RAPIER_DRAW_ICONS;
		} catch (_) {}
		return globalThis.RAPIER_DRAW_ICONS || null;
	}

	function isWatercolorApp() {
		try {
			if (typeof _rapierWatercolorApp === 'function') return _rapierWatercolorApp() === true;
		} catch (_) {}
		return globalThis.RapierPlatform?.environment?.app === 'watercolor';
	}

	function isCarriedHost() {
		try {
			if (typeof _rapierWaterCarriedHost === 'function') return _rapierWaterCarriedHost() === 'ios';
		} catch (_) {}
		const env = globalThis.RapierPlatform?.environment;
		return env?.id === 'ios' && isWatercolorApp();
	}

	function isNativeChrome() {
		try {
			if (typeof _rapierDrawNativeChrome === 'function') return _rapierDrawNativeChrome() === true;
		} catch (_) {}
		return globalThis.RapierPlatform?.environment?.chrome === 'native';
	}

	function isDemoLocked() {
		try {
			if (typeof _rapierWatercolorDemo === 'function') return _rapierWatercolorDemo() === true;
		} catch (_) {}
		const platform = globalThis.RapierPlatform;
		if (!isWatercolorApp() || platform?.environment?.store !== true) return false;
		try { return !globalThis.RapierPro.proStateUnlocked(platform.pro.state()); } catch (_) { return true; }
	}

	function hasPurchaseControls() {
		return globalThis.RapierPlatform?.environment?.id !== 'ios';
	}

	function waterOwner() {
		try {
			if (typeof _rapierWaterOwner === 'function') return _rapierWaterOwner();
		} catch (_) {}
		return globalThis.RapierPlatform?.water || null;
	}

	function isStoreWatercolor() {
		const env = globalThis.RapierPlatform?.environment;
		return env?.app === 'watercolor' && env?.store === true;
	}

	function waterProOffered() {
		try {
			if (typeof _rapierWaterProOffered === 'function') return _rapierWaterProOffered() === true;
		} catch (_) {}
		return typeof waterOwner()?.authorize === 'function' || isCarriedHost() || isStoreWatercolor();
	}

	function waterProAvailable() {
		try {
			if (typeof _rapierWaterProAvailable === 'function') return _rapierWaterProAvailable() === true;
		} catch (_) {}
		return waterOwner()?.available === true || isCarriedHost() || (isStoreWatercolor() && !isDemoLocked());
	}

	function hasVideoExport() {
		const owner = waterOwner();
		if (owner?.shareVideo) return true;
		return isCarriedHost() && typeof globalThis.RapierPlatform?.host?.share === 'function';
	}

	function choiceLocked(key, id) {
		try {
			if (typeof _rapierWaterChoiceLocked === 'function') return _rapierWaterChoiceLocked(key, id) === true;
		} catch (_) {}
		if (isCarriedHost()) {
			const order = globalThis.RapierWatercolorOrder;
			const engine = waterEngine();
			if (order && engine) {
				if (key === 'pigment') return !order.watercolorCarriedColors(mergedPigments(engine) || engine.WATER_PIGMENTS, 'ios').has(id);
				if (key === 'brush') return !order.watercolorCarriedBrushes(mergedBrushes(engine) || engine.WATER_BRUSHES, 'ios').has(id);
			}
		}
		if (!isDemoLocked() && !(waterProOffered() && !waterProAvailable())) return false;
		const order = globalThis.RapierWatercolorOrder;
		const engine = waterEngine();
		if (!order || !engine) return false;
		const tier = order.watercolorFreeTier(globalThis.RapierPlatform?.environment);
		if (key === 'pigment') return !order.watercolorFreeColors(engine.WATER_PIGMENTS, tier).has(id);
		if (key === 'brush') return !order.watercolorFreeBrushes(engine.WATER_BRUSHES, tier).has(id);
		return false;
	}

	function ownBrushes() {
		try {
			if (typeof _rapierWaterOwn === 'function') return _rapierWaterOwn() || [];
		} catch (_) {}
		return drawState()?.waterBrushes || [];
	}

	function ownBrushAvailable(row) {
		try {
			if (typeof _rapierWaterProBrushAvailable === 'function') return _rapierWaterProBrushAvailable(row) === true;
		} catch (_) {}
		return true;
	}

	function readWaterSettings() {
		try {
			if (typeof _rapierWaterState === 'function' && waterEngine()) return _rapierWaterState();
		} catch (_) {}
		return drawState()?.waterSettings || null;
	}

	function readProSnapshot() {
		const platform = globalThis.RapierPlatform;
		try {
			const raw = platform?.pro?.state?.();
			if (raw && typeof raw === 'object') {
				return {
					unlocked: globalThis.RapierPro.proStateUnlocked(raw),
					pending: globalThis.RapierPro.proStateWaits(raw),
				};
			}
		} catch (_) {}
		return {
			unlocked: !isDemoLocked(),
			pending: false,
		};
	}

	function readDocumentName() {
		try {
			if (typeof globalThis.RapierDocumentPort?.filename?.() === 'string') return globalThis.RapierDocumentPort.filename();
		} catch (_) {}
		try {
			if (typeof _rapierWatercolorFile !== 'undefined' && typeof _rapierWatercolorFile?.name === 'string') return _rapierWatercolorFile.name;
		} catch (_) {}
		return '';
	}

	function readDirty() {
		const state = drawState();
		if (!state?.open) return false;
		try {
			if (isWatercolorApp() && typeof _rapierWatercolorUnsaved === 'function') return _rapierWatercolorUnsaved() === true;
			if (typeof _rapierDrawChangedSinceOpen === 'function') return _rapierDrawChangedSinceOpen() === true;
		} catch (_) {}
		return false;
	}

	function readCanUndo() {
		const state = drawState();
		if (!state?.open || state.finishing) return false;
		if (state.resize) return true;
		const layer = state.paintLayer;
		return !!(
			(typeof RapierLedger !== 'undefined' && state.ledger ? RapierLedger.drawingUndoCount(state) : state.undoStack?.length) ||
			state.waterAction ||
			layer?.pendingOverflow ||
			layer?.pendingLift ||
			layer?.pendingCommit ||
			layer?.previousFlip?.pendingCommit ||
			layer?.surface?.wetState ||
			layer?.dryFinishing
		);
	}

	function readCanRedo() {
		const state = drawState();
		if (!state?.open || state.finishing || state.resize) return false;
		return !!((typeof RapierLedger !== 'undefined' && state.ledger ? RapierLedger.drawingRedoCount(state) : state.redoStack?.length) > 0);
	}

	function readBusy() {
		const state = drawState();
		if (!state?.open) return false;
		if (state.finishing || state.watercolorSaving || state.replay) return true;
		try {
			if (typeof _rapierDrawBusy === 'function') return _rapierDrawBusy().human === true;
		} catch (_) {}
		return !!state.waterAction;
	}

	function mergeRows(base, engineRows) {
		if (!base && !engineRows) return undefined;
		const seen = new Set();
		const out = [];
		for (const list of [base, engineRows]) {
			if (!Array.isArray(list)) continue;
			for (const row of list) {
				if (row && typeof row.id === 'string' && !seen.has(row.id)) {
					seen.add(row.id);
					out.push(row);
				}
			}
		}
		return out.length ? out : undefined;
	}

	function mergedPigments(engine) {
		return mergeRows(registryModule()?.WATER_PIGMENT_SOURCE || null, engine?.WATER_PIGMENT_DATA || engine?.WATER_PIGMENTS || null);
	}

	function mergedBrushes(engine) {
		return mergeRows(registryModule()?.WATER_BRUSH_SOURCE || null, engine?.WATER_BRUSHES || null);
	}

	function describe() {
		const mod = registryModule();
		if (!mod || typeof mod.buildWatercolorControls !== 'function') {
			throw new Error('RapierWatercolorControls is unavailable on this page.');
		}
		const state = drawState();
		const engine = waterEngine();
		const demo = isDemoLocked();
		const carriedIos = isCarriedHost();
		const specialtyOffered = waterProOffered();
		const specialtyUnlocked = waterProAvailable();
		const open = state ? state.open === true : true;
		const finishing = state?.finishing === true;
		const resizing = !!state?.resize;
		const hasVideo = hasVideoExport();
		const proSupported = globalThis.RapierPlatform?.pro?.supported === true || globalThis.RapierPlatform?.environment?.store === true;
		const proSnap = readProSnapshot();

		const customBrushes = ownBrushes().filter(ownBrushAvailable).map(row => ({
			id: row.id,
			name: row.name,
			water: row.water,
			preview: mod.waterBrushPreview(row.water?.tip),
		}));

		const pigments = mergedPigments(engine);
		const brushes = mergedBrushes(engine);
		const staticReg = mod.buildWatercolorControls({
			...(pigments ? {pigments} : {}),
			...(brushes ? {brushes} : {}),
			...(engine?.WATER_PAPERS ? {papers: engine.WATER_PAPERS} : {}),
			...(engine?.WATER_PRO_PAPERS ? {proPapers: engine.WATER_PRO_PAPERS} : {}),
			...(engine?.WATER_STRENGTHS ? {strengths: engine.WATER_STRENGTHS} : {}),
			...(engine?.WATER_TOOLS ? {tools: engine.WATER_TOOLS} : {}),
			...(engine?.WATER_CONTROLS ? {controls: engine.WATER_CONTROLS} : {}),
			customBrushes,
			icons: drawIcons(),
			includeSpecialty: specialtyOffered,
			freeTier: globalThis.RapierWatercolorOrder ? typeof _rapierWaterFreeTier === 'function' ? _rapierWaterFreeTier() : globalThis.RapierWatercolorOrder.watercolorFreeTier(globalThis.RapierPlatform?.environment) : (carriedIos ? 'ios' : 'watercolor'),
		});

		const options = {
			pigments: staticReg.options.pigments.map(opt => ({
				...opt,
				locked: opt.specialty ? !specialtyUnlocked || choiceLocked('pigment', opt.id) : (demo ? !opt.free : choiceLocked('pigment', opt.id)),
			})),
			brushes: staticReg.options.brushes.map(opt => ({
				...opt,
				locked: opt.custom ? demo : (demo ? !opt.free : choiceLocked('brush', opt.id)),
			})),
			papers: staticReg.options.papers.map(opt => ({
				...opt,
				locked: opt.specialty ? !specialtyUnlocked : (demo ? !opt.free : false),
			})),
			strengths: staticReg.options.strengths.map(opt => ({
				...opt,
				locked: false,
			})),
			tools: staticReg.options.tools.map(opt => ({
				...opt,
				locked: opt.specialty ? !specialtyUnlocked : (demo ? !opt.free : false),
			})),
			...(staticReg.options.drawTools ? {
				drawTools: staticReg.options.drawTools.map(opt => ({
					...opt,
					locked: demo ? !opt.free : false,
				})),
			} : {}),
		};

		const controls = staticReg.controls.filter(ctrl => hasPurchaseControls() || ctrl.group !== 'pro').map(ctrl => {
			let locked = false;
			let enabled = open && !finishing;

			if (ctrl.id === 'pro.buy') {
				locked = false;
				enabled = open && !finishing && proSupported && !proSnap.unlocked && !proSnap.pending;
			} else if (ctrl.id === 'pro.restore') {
				locked = false;
				enabled = open && !finishing && proSupported && !proSnap.pending;
			} else if (ctrl.id === 'timelapse') {
				locked = demo || (specialtyOffered && !specialtyUnlocked);
				enabled = open && !finishing && !resizing && (locked || hasVideo);
			} else if (ctrl.id === 'redo' || ctrl.id === 'clear') {
				locked = ctrl.proRequired === true && demo;
				enabled = open && !finishing && !resizing;
			} else if (ctrl.id === 'undo') {
				locked = false;
				enabled = open && !finishing;
			} else if (ctrl.proRequired === true) {
				locked = demo;
				enabled = open && !finishing && !resizing;
			} else {
				locked = false;
				enabled = open && !finishing && !resizing;
			}

			return {
				...ctrl,
				enabled,
				locked,
			};
		});

		const live = {
			version: staticReg.version,
			app: staticReg.app,
			freeCounts: staticReg.freeCounts,
			groups: staticReg.groups.filter(group => hasPurchaseControls() || group.id !== 'pro'),
			controls,
			options,
		};
		const hash = mod.controlRegistryHash(live);
		return deepFreeze({...live, hash});
	}

	function pigmentHex(engine, pigment) {
		try {
			return pigment && typeof engine?.waterPigmentColour === 'function' ? engine.waterPigmentColour(pigment) || '' : '';
		} catch (_) {
			return '';
		}
	}

	function serializePalettes(engine, currentDraw) {
		const rows = currentDraw?.waterPalettes?.palettes;
		if (!Array.isArray(rows) || !rows.length) return [];
		return rows.map(palette => ({
			id: String(palette.id || ''),
			name: String(palette.name || ''),
			entries: Array.isArray(palette.entries) ? palette.entries.map(entry => ({
				id: String(entry.id || ''),
				name: String(entry.name || ''),
				hex: pigmentHex(engine, entry.pigment),
			})) : [],
		}));
	}

	function readBackgroundInfo(currentDraw) {
		try {
			const bg = typeof _rapierBgCurrent === 'function' && currentDraw?.open
				? _rapierBgCurrent()
				: currentDraw?.recipe?.background;
			if (!bg) return {kind: 'none', strength: 1};
			return {
				kind: typeof bg.kind === 'string' && bg.kind ? bg.kind : 'none',
				strength: Number.isFinite(bg.strength) ? Math.max(0, Math.min(1, bg.strength)) : 1,
			};
		} catch (_) {
			return {kind: 'paper', strength: 1};
		}
	}

	function formatMixWords(mix) {
		if (typeof _rapierWaterProRecipe === 'function') {
			return _rapierWaterProRecipe(mix);
		}
		const [a, b] = mix.amounts;
		const [p, q] = mix.paints;
		const total = a + (b || 0);
		const say = !q
			? p.name
			: Math.max(a, b) / Math.min(a, b) < 1.25
				? 'Equal parts ' + p.name + ' and ' + q.name
				: Math.max(a, b) / Math.min(a, b) > 4
					? (a > b ? p.name : q.name) + ' with a touch of ' + (a > b ? q.name : p.name)
					: Math.round(2 * Math.max(a, b) / Math.min(a, b)) / 2 + ' parts ' + (a > b ? p.name : q.name) + ' to 1 of ' + (a > b ? q.name : p.name);
		const detail = (total < 0.25 ? 'Pale wash' : total < 0.6 ? 'Light wash' : total < 1.2 ? 'Mid wash' : 'Strong paint') +
			(mix.distance < 2 ? ', matches' : mix.distance < 5 ? ', close' : ', nearest your paints reach');
		return {say, detail};
	}

	function computeMixesForHex(engine, currentDraw, rawHex) {
		const cleaned = String(rawHex || '').trim();
		const hex = cleaned.startsWith('#') ? cleaned.slice(0, 7) : '#' + cleaned.slice(0, 6);
		if (!/^#[0-9a-fA-F]{6}$/.test(hex) || typeof engine?.waterMixes !== 'function') return null;
		const activePalette = currentDraw?.waterPalettes?.palettes?.find(row => row.id === currentDraw?.waterPaletteId) || null;
		let paints = [];
		if (activePalette && activePalette.entries?.length) {
			paints = activePalette.entries.map(entry => ({
				name: entry.name,
				pigment: entry.pigment,
				...(typeof entry.pigment === 'string'
					? {id: entry.pigment, coefficients: engine.waterPigmentById(entry.pigment)?.coefficients}
					: {coefficients: entry.pigment?.coefficients}),
			})).filter(row => row.coefficients);
		} else {
			const all = typeof _rapierWaterAllPigments === 'function' ? _rapierWaterAllPigments() : (engine.WATER_PIGMENTS || []);
			const ordered = globalThis.RapierWatercolorOrder ? globalThis.RapierWatercolorOrder.watercolorOrdered(all) : all;
			paints = ordered.filter(row =>
				!choiceLocked('pigment', row.id) &&
				engine.waterPigmentById(row.id)
			).map(row => ({
				id: row.id,
				name: row.name,
				pigment: row.id,
				coefficients: engine.waterPigmentById(row.id).coefficients,
			}));
		}
		const rgb = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255);
		const mixes = engine.waterMixes(rgb, paints) || [];
		const options = mixes.map((mix, index) => {
			const words = formatMixWords(mix);
			return {
				index,
				label: words.say,
				detail: words.detail,
				hex: pigmentHex(engine, {coefficients: mix.coefficients, source: 'raster'}),
			};
		});
		return {
			hex: hex.toUpperCase(),
			label: activePalette ? activePalette.name : 'Water paints',
			options,
			mixes,
		};
	}

	function decodeBase64Bytes(b64) {
		const raw = String(b64 || '').replace(/^data:[^,]*,/, '');
		if (typeof Buffer === 'function') {
			return new Uint8Array(Buffer.from(raw, 'base64'));
		}
		const bin = atob(raw);
		const out = new Uint8Array(bin.length);
		for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
		return out;
	}

	function makeUploadedFile(payload) {
		const parsed = typeof payload === 'string' ? JSON.parse(payload) : payload;
		if (!parsed || typeof parsed !== 'object') return null;
		const type = String(parsed.mime || parsed.type || 'application/octet-stream');
		const rawName = String(parsed.name || 'upload.bin');
		const name = (type === 'application/json' || typeof parsed.text === 'string') && !/\.json$/i.test(rawName)
			? rawName + '.water.json'
			: rawName;
		const bytes = typeof parsed.text === 'string'
			? new TextEncoder().encode(parsed.text)
			: decodeBase64Bytes(parsed.base64 || parsed.dataUrl || '');
		if (typeof File === 'function') {
			return new File([bytes], name, {type});
		}
		const blob = new Blob([bytes], {type});
		Object.defineProperty(blob, 'name', {value: name});
		return blob;
	}

	async function useWell(engine, value) {
		const [action, rawIndex, pigmentId] = String(value || '').split(':');
		const index = Number(rawIndex);
		if (!Number.isInteger(index) || index < 0 || index >= wells.length) return {ok: false, reason: 'invalid'};
		if (action === 'rinse') {
			wells[index] = null;
			return {ok: true};
		}
		if (action === 'add') {
			const brush = readWaterSettings()?.pigment;
			const added = pigmentId ? pigmentId : brush;
			if (!added || typeof engine?.admitWaterPigment !== 'function' || !engine.admitWaterPigment(added)) return {ok: false, reason: 'invalid'};
			if (pigmentId && choiceLocked('pigment', pigmentId)) return {ok: false, reason: 'locked'};
			const pigment = wells[index] ? engine.mixWaterPigments(wells[index].pigment, added, .25) : structuredClone(added);
			wells[index] = {pigment, hex: pigmentHex(engine, pigment)};
			return {ok: true};
		}
		if (action === 'load') {
			if (!wells[index]) return {ok: false, reason: 'empty'};
			const mix = structuredClone(wells[index].pigment);
			if (typeof _rapierWaterProChoose === 'function') {
				if (!await _rapierWaterProChoose('pigment', mix)) return {ok: false, reason: 'locked'};
			} else if (typeof _rapierWaterSet === 'function') {
				_rapierWaterSet('pigment', mix);
			} else {
				return {ok: false, reason: 'unavailable'};
			}
			if (typeof _rapierWaterUpdate === 'function') _rapierWaterUpdate();
			return {ok: true};
		}
		return {ok: false, reason: 'invalid'};
	}

	function readRecoveryOffer(currentDraw) {
		const offer = currentDraw?.backupOffer;
		if (!offer || typeof offer.message !== 'string' || !offer.message || typeof offer.action !== 'string' || !offer.action) {
			return null;
		}
		if (currentDraw.finishing) return null;
		if (currentDraw.open) {
			if (currentDraw.editing || (typeof RapierLedger !== 'undefined' && currentDraw.ledger ? RapierLedger.drawingHasHistory(currentDraw) : (currentDraw.undoStack?.length || currentDraw.redoStack?.length))) return null;
			try {
				if (typeof _rapierDrawCanvasBlank === 'function' && !_rapierDrawCanvasBlank(true)) return null;
			} catch (_) {}
		}
		return offer;
	}

	function readShownDrawTool(currentDraw) {
		if (!currentDraw?.open || typeof _rapierDrawTool !== 'function') return 'water';
		const raw = _rapierDrawTool();
		if (raw === 'pen') return 'brush';
		if (raw === 'paint' && typeof _rapierPaintSetIs === 'function' && !_rapierPaintSetIs('brushes')) {
			return _rapierPaintSetIs('acrylic') ? 'acrylic' : 'oil';
		}
		return raw || 'water';
	}

	function layerLabelForShape(shape, index) {
		if (shape.recognized === 'paint') {
			return (shape.paint?.mode === 'water' ? 'Watercolor ' : 'Paint ') + (index + 1);
		}
		if (shape.recognized === 'text') {
			const words = String(shape.label || '').trim();
			return words ? 'Text: ' + words.slice(0, 18) : 'Text ' + (index + 1);
		}
		if (shape.recognized === 'image') return 'Image ' + (index + 1);
		if (shape.recognized === 'ink') return 'Pen ' + (index + 1);
		const names = {
			rect: 'Box', ellipse: 'Oval', circle: 'Circle', triangle: 'Triangle',
			diamond: 'Diamond', star: 'Star', hexagon: 'Hexagon', pentagon: 'Pentagon',
			octagon: 'Octagon', line: 'Line', arrow: 'Arrow',
		};
		return (names[shape.recognized] || 'Shape') + ' ' + (index + 1);
	}

	function readLayers(currentDraw) {
		const shapes = Array.isArray(currentDraw?.recipe?.shapes) ? currentDraw.recipe.shapes : [];
		const selectedSet = new Set(typeof _rapierDrawSelection === 'function' && currentDraw?.open ? _rapierDrawSelection() : (currentDraw?.selection || []));
		const grouped = [];
		for (let i = 0; i < shapes.length; i++) {
			const shape = shapes[i];
			const ids = [shape.id];
			if (shape.recognized === 'paint' && shape.paint?.group) {
				while (i + 1 < shapes.length && shapes[i + 1].recognized === 'paint' && shapes[i + 1].paint?.group === shape.paint.group) {
					i++;
					ids.push(shapes[i].id);
				}
			}
			const kind = shape.recognized === 'paint'
				? (shape.paint?.mode === 'water' ? 'water' : 'paint')
				: String(shape.recognized || 'shape');
			grouped.push({
				id: shape.id,
				ids,
				name: layerLabelForShape(shape, grouped.length),
				kind,
				hidden: !!shape.hidden,
				opacity: Number.isFinite(shape.opacity) ? shape.opacity : 1,
				locked: !!shape.locked,
				live: false,
				selected: ids.some(id => selectedSet.has(id)) || currentDraw?.paintChosenId === shape.id,
			});
		}
		if (currentDraw?.paintLayer && !currentDraw.paintLayer.closed) {
			const mode = currentDraw.paintLayer.mode === 'water' ? 'water' : 'paint';
			grouped.push({
				id: '__live__',
				ids: [],
				name: mode === 'water' ? 'Live Watercolor' : 'Live Paint',
				kind: mode,
				hidden: false,
				opacity: 1,
				locked: false,
				live: true,
				selected: true,
			});
		}
		return grouped.reverse();
	}

	function readPaintBrushes(currentDraw) {
		const raw = globalThis.RapierDrawBrushes?.RAPIER_PAINT_BRUSHES;
		if (!Array.isArray(raw)) return [];
		const list = raw.filter(entry => entry && entry.selectable !== false);
		const filtered = list.filter(entry => {
			if (typeof _rapierPaintInSet === 'function') {
				try { return _rapierPaintInSet(entry.id); } catch (_) {}
			}
			return true;
		});
		return filtered.map(entry => ({
			id: String(entry.id),
			name: String(entry.name || entry.id),
			isTool: typeof _rapierPaintIsTool === 'function' ? _rapierPaintIsTool(entry.id) : false,
		}));
	}

	function readDrawInk(currentDraw) {
		try {
			if (typeof _rapierDrawDisplayInk === 'function' && typeof _rapierDrawShapeInk === 'function') {
				return String(_rapierDrawDisplayInk(_rapierDrawShapeInk({ink: currentDraw?.ink})) || '#1c1c1e');
			}
		} catch (_) {}
		return typeof currentDraw?.ink === 'string' && currentDraw.ink ? currentDraw.ink : '#1c1c1e';
	}

	function readEffectState(currentDraw) {
		const type = typeof _rapierDrawEffectsType === 'function' ? _rapierDrawEffectsType() : (currentDraw?.effectsType || 'copier');
		const targets = typeof _rapierDrawEffectsTargets === 'function' ? _rapierDrawEffectsTargets() : [];
		const existing = targets.find(t => t?.effect)?.effect || currentDraw?.recipe?.effect || null;
		const activeType = existing?.type || type;
		const strength = existing && Number.isFinite(existing.strength) ? existing.strength : (existing ? 0.6 : 0);
		return {type: activeType, active: !!existing, strength};
	}

	function readSelectionSummary(currentDraw) {
		if (!currentDraw?.open || !currentDraw.recipe) return null;
		const ids = typeof _rapierDrawSelection === 'function' ? _rapierDrawSelection() : (currentDraw.selection || []);
		if (!Array.isArray(ids) || !ids.length) return null;
		const shapes = ids.map(id => currentDraw.recipe.shapes.find(s => s.id === id)).filter(Boolean);
		if (!shapes.length) return null;
		const top = shapes[shapes.length - 1];
		const locked = typeof _rapierDrawSelectionLocked === 'function'
			? _rapierDrawSelectionLocked(shapes)
			: shapes.every(s => !!s.locked);
		const stroke = typeof _rapierDrawShapeStroke === 'function' ? _rapierDrawShapeStroke(top, currentDraw.recipe) : null;
		let inkHex = '';
		try {
			if (typeof _rapierDrawDisplayInk === 'function' && typeof _rapierDrawShapeInk === 'function') {
				inkHex = String(_rapierDrawDisplayInk(_rapierDrawShapeInk(top)) || '');
			}
		} catch (_) {}
		const nib = typeof _rapierDrawShapeNib === 'function'
			? _rapierDrawShapeNib(top, currentDraw.recipe)
			: (Number.isFinite(top.nib) ? top.nib : 9);
		return {
			count: shapes.length,
			ids: shapes.map(s => s.id),
			locked: !!locked,
			kind: String(top.recognized || 'shape'),
			label: shapes.length === 1 ? String(top.label || '') : '',
			isText: shapes.length === 1 && top.recognized === 'text',
			isPaint: shapes.every(s => s.recognized === 'paint' || s.recognized === 'ornament'),
			opacity: Number.isFinite(top.opacity) ? top.opacity : 1,
			ink: inkHex,
			nib,
			grouped: shapes.some(s => !!s.group),
			canGroup: shapes.length > 1,
			canToggleClean: shapes.length === 1 && top.recognized !== 'text' && top.recognized !== 'ink' && top.recognized !== 'paint' && !!stroke,
			asDrawn: !!top.asDrawn,
		};
	}

	function computeRawState() {
		const engine = waterEngine();
		const settings = readWaterSettings();
		const currentDraw = drawState();
		const mod = registryModule();
		const defaults = mod?.WATERCOLOR_CONTROLS;
		const getDefault = id => defaults?.controls.find(c => c.id === id)?.default;

		const sizeVal = settings && engine?.waterHandUi
			? engine.waterHandUi(settings.size)
			: (settings?.size ?? getDefault('size') ?? 50);
		const waterVal = settings?.water ?? getDefault('water') ?? 0.6;
		const loadVal = settings?.load ?? getDefault('load') ?? 0.5;
		const stop = engine?.waterStrengthOf ? engine.waterStrengthOf(loadVal, waterVal) : null;
		const pigmentVal = typeof settings?.pigment === 'string'
			? settings.pigment
			: settings?.pigment
				? 'mixed'
				: (getDefault('pigment') ?? 'ultramarine');
		const bgInfo = readBackgroundInfo(currentDraw);
		const zoomK = Number.isFinite(currentDraw?.view?.k) ? currentDraw.view.k : 1;
		const activeDrawTool = readShownDrawTool(currentDraw);
		const rawDrawTool = typeof _rapierDrawTool === 'function' && currentDraw?.open ? _rapierDrawTool() : 'water';
		const penMode = rawDrawTool === 'pen' ? 'pen' : (['writing', 'fine', 'pen'].includes(currentDraw?.penMode) ? currentDraw.penMode : 'brush');
		const selectionSummary = readSelectionSummary(currentDraw);
		const hasSelection = !!selectionSummary;
		const layers = readLayers(currentDraw);
		const paintBrushId = typeof _rapierPaintBrushId === 'function' && currentDraw?.open ? _rapierPaintBrushId() : (currentDraw?.paintBrush || '');
		const paintDip = typeof _rapierPaintDip === 'function' && paintBrushId ? _rapierPaintDip(paintBrushId) : [1, 0];
		const paintSize = typeof _rapierPaintSize === 'function' ? _rapierPaintSize() : (currentDraw?.paintSize ?? 50);
		const textStyle = typeof _rapierDrawTextDefaults === 'function' ? _rapierDrawTextDefaults() : (currentDraw?.textDefaults || {});
		const effectState = readEffectState(currentDraw);
		const paintHead = rawDrawTool === 'paint' && typeof _rapierPaintHead === 'function' ? _rapierPaintHead() : null;
		const headAngle = paintHead && Number.isFinite(paintHead.angle) ? paintHead.angle : (settings?.angle ?? getDefault('angle') ?? 45);
		const headFollow = paintHead ? !!paintHead.follow : (typeof settings?.follow === 'boolean' ? settings.follow : false);
		const recoveryOffer = readRecoveryOffer(currentDraw);
		const nativeNotice = currentDraw?.nativeNotice;
		const noticeMessage = nativeNotice && typeof nativeNotice.message === 'string' && !currentDraw?.finishing
			? nativeNotice.message
			: '';
		const noticeSeq = noticeMessage && Number.isFinite(nativeNotice.seq) ? nativeNotice.seq : 0;

		return {
			values: {
				pigment: pigmentVal,
				brush: settings?.brush ?? getDefault('brush') ?? 'water/round',
				paper: settings?.paper ?? getDefault('paper') ?? 'cold-press',
				strength: stop ? stop.id : '',
				tool: settings?.tool ?? getDefault('tool') ?? 'brush',
				size: sizeVal,
				water: waterVal,
				load: loadVal,
				flow: settings?.flow ?? getDefault('flow') ?? 0.45,
				bleed: settings?.bleed ?? getDefault('bleed') ?? 0.5,
				edge: settings?.edge ?? getDefault('edge') ?? 0.5,
				granulation: settings?.granulation ?? getDefault('granulation') ?? 0.45,
				dry: settings?.dry ?? getDefault('dry') ?? 0.4,
				angle: headAngle,
				firm: settings ? settings.strength !== 'light' : true,
				follow: headFollow,
				sample: settings?.sampling === true,
				pigmentHex: pigmentHex(engine, settings?.pigment),
				wells: wells.map(well => well?.hex || '').join(','),
				brushText: String(settings?.text || ''),
				brushTextSize: Number.isFinite(settings?.textSize) ? settings.textSize : 48,
				values: !!currentDraw?.waterValues,
				mix: !!currentDraw?.waterMixing,
				findingMix: !!currentDraw?.dropper,
				findMixHex: lastFindMix?.hex || '',
				findMixLabel: lastFindMix?.label || '',
				findMixOptions: lastFindMix ? JSON.stringify(lastFindMix.options) : '',
				palettesJson: JSON.stringify(serializePalettes(engine, currentDraw)),
				activePaletteId: String(currentDraw?.waterPaletteId || ''),
				customBrush: !!settings?.tip,
				customBrushName: String(settings?.tipName || ''),
				jxlQuality: typeof _rapierDrawRemembered === 'function' ? _rapierDrawRemembered('jxlQuality') : 'lossless',
			canvasDark: currentDraw?.recipe?.paper === 'black',
				backgroundKind: bgInfo.kind,
				backgroundStrength: bgInfo.strength,
				adaptive: currentDraw?.recipe ? !currentDraw.recipe.frame : true,
				crop: currentDraw?.recipe ? !currentDraw.recipe.frame && currentDraw.recipe.crop !== false && currentDraw.crop !== false : true,
				resizing: !!currentDraw?.resize,
				resizePreset: String(currentDraw?.resize?.preset || 'free'),
				drawTool: activeDrawTool,
				penMode,
				drawInk: readDrawInk(currentDraw),
				drawNib: activeDrawTool === 'erase' ? (currentDraw?.eraseNib ?? currentDraw?.nib ?? 9) : (currentDraw?.nib ?? 9),
				drawSmooth: Number.isFinite(currentDraw?.smooth) ? currentDraw.smooth : 25,
				eraseEdge: typeof _rapierDrawEraseSoftness === 'function' ? _rapierDrawEraseSoftness() : (currentDraw?.eraseSoftness ?? 0),
				shapeKind: typeof _rapierDrawShapeKind === 'function' ? _rapierDrawShapeKind() : (currentDraw?.shapeKind || 'rect'),
				optSnap: currentDraw?.snap !== false,
				optRepeat: !!currentDraw?.repeatShape,
				optProportions: !!currentDraw?.proportions,
				optCenter: !!currentDraw?.resizeFromCenter,
				textSize: Number.isFinite(textStyle.textSize) ? textStyle.textSize : 24,
				textFont: String(textStyle.textFont || 'sans'),
				textBold: !!textStyle.textBold,
				textItalic: !!textStyle.textItalic,
				textUnderline: !!textStyle.textUnderline,
				textAlign: String(textStyle.labelAlign || 'start'),
				textCase: String(textStyle.textCase || ''),
				paintBrushId,
				paintBrushesJson: JSON.stringify(readPaintBrushes(currentDraw)),
				paintSize,
				paintDipLoad: Number.isFinite(paintDip[0]) ? paintDip[0] : 1,
				paintDipWater: Number.isFinite(paintDip[1]) ? paintDip[1] : 0,
				effectType: effectState.type,
				effectActive: effectState.active,
				effectStrength: effectState.strength,
				layerCount: layers.length,
				layersJson: JSON.stringify(layers),
				hasSelection,
				selectionJson: selectionSummary ? JSON.stringify(selectionSummary) : '',
				zoomPercent: Math.max(20, Math.min(800, Math.round(zoomK * 100))),
				replayActive: !!currentDraw?.replay,
				recoveryMessage: recoveryOffer ? recoveryOffer.message : '',
				recoveryAction: recoveryOffer ? recoveryOffer.action : '',
				noticeMessage,
				noticeSeq,
				confirmJson: pendingConfirm ? JSON.stringify(pendingConfirm) : '',
				textEditJson: pendingTextEdit ? JSON.stringify(pendingTextEdit.publicPayload) : '',
				brushTextRequestSeq,
				progressJson: nativeProgress ? JSON.stringify(nativeProgress.publicPayload) : '',
			},
			canUndo: readCanUndo(),
			canRedo: readCanRedo(),
			dirty: readDirty(),
			busy: readBusy(),
			...(hasPurchaseControls() ? {pro: readProSnapshot()} : {}),
			document: {
				name: readDocumentName(),
			},
		};
	}

	function state() {
		const current = computeRawState();
		const serialized = JSON.stringify(current);
		if (serialized !== lastStateJson || !lastStateSnapshot) {
			revision += 1;
			lastStateJson = serialized;
			lastStateSnapshot = deepFreeze({
				revision,
				...current,
			});
		}
		return lastStateSnapshot;
	}

	function flushSubscribers() {
		framePending = false;
		if (!listeners.size) return;
		const nextState = state();
		let nextDesc = null;
		try {
			const desc = describe();
			if (desc.hash !== lastAnnouncedHash) {
				lastAnnouncedHash = desc.hash;
				nextDesc = desc;
			}
		} catch (_) {}
		for (const callback of Array.from(listeners)) {
			try {
				callback(nextState, nextDesc);
			} catch (_) {}
		}
	}

	function notify() {
		if (!hostUnsubscribe && isNativeChrome() && drawState()?.open) connectHost();
		if (!listeners.size || framePending) return;
		framePending = true;
		scheduleFrame(flushSubscribers);
	}

	function subscribe(callback) {
		if (typeof callback !== 'function') throw new TypeError('RapierControls.subscribe requires a callback function.');
		if (!listeners.size) {
			try { lastAnnouncedHash = describe().hash; } catch (_) {}
		}
		listeners.add(callback);
		return function unsubscribe() {
			listeners.delete(callback);
		};
	}

	function clampRange(value, min, max, integer = false) {
		const num = Number(value);
		if (!Number.isFinite(num)) return null;
		const bounded = Math.min(max, Math.max(min, num));
		return integer ? Math.round(bounded) : Math.round(bounded * 10000) / 10000;
	}

	async function exportTimelapseDirect(rawSpec) {
		const currentDraw = drawState();
		if (!currentDraw?.open) return {ok: false, reason: 'closed'};
		const owner = waterOwner();
		const shareFn = owner?.shareVideo || (typeof globalThis.RapierPlatform?.host?.share === 'function'
			? (blob, name) => globalThis.RapierPlatform.host.share(blob, name, 'video/mp4')
			: null);
		if (!shareFn) return {ok: false, reason: 'unavailable'};
		let framing = 'square';
		let duration = 15;
		if (typeof rawSpec === 'string' && rawSpec.includes(':')) {
			const [f, d] = rawSpec.split(':');
			if (f === 'square' || f === 'portrait') framing = f;
			const num = Number(d);
			if (Number.isFinite(num) && num >= 3 && num <= 59) duration = num;
		}
		if (typeof _rapierWaterProAuthorize === 'function') await _rapierWaterProAuthorize('video');
		const session = currentDraw.session;
		const check = () => {
			if (!currentDraw.open || currentDraw.session !== session) {
				throw Object.assign(new Error('Video canceled'), {name: 'AbortError'});
			}
			return true;
		};
		const videoMod = globalThis.RapierDrawWaterVideo;
		if (!videoMod || typeof _rapierWaterProSettle !== 'function' || typeof _rapierWaterProScene !== 'function') {
			return {ok: false, reason: 'unavailable'};
		}
		const frame = await videoMod.waterVideoFrame(framing);
		check();
		const settledRecipe = await _rapierWaterProSettle(check);
		const scene = _rapierWaterProScene(settledRecipe, frame);
		const result = await videoMod.exportDrawingVideo({
			...scene,
			framing,
			duration,
		});
		check();
		const shared = await shareFn(result.blob, 'drawing.mp4');
		return shared === false ? {ok: false, reason: 'cancelled'} : {ok: true, value: true};
	}

	async function invoke(id, value) {
		const controlId = typeof id === 'string' ? id : '';
		if (!controlId) return {ok: false, reason: 'invalid'};

		const currentDraw = drawState();
		if (currentDraw && (!currentDraw.open || currentDraw.finishing)) {
			if (controlId !== 'recovery.open' && controlId !== 'recovery.dismiss' && controlId !== 'notice.dismiss' && controlId !== 'confirm.resolve') {
				return {ok: false, reason: !currentDraw.open ? 'closed' : 'busy'};
			}
		}

		const engine = waterEngine();
		const demo = isDemoLocked();

		try {
			switch (controlId) {
				case 'pigment': {
					if (typeof value !== 'string' || !value) return {ok: false, reason: 'invalid'};
					const known = engine?.waterPigmentById ? engine.waterPigmentById(value) : null;
					const inRegistry = registryModule()?.buildWatercolorControls({includeSpecialty: true}).options.pigments.find(p => p.id === value);
					if (!known && !inRegistry) return {ok: false, reason: 'invalid'};
					if (choiceLocked('pigment', value)) {
						if (typeof _rapierWaterCarried === 'function' && !_rapierWaterCarried('pigment', value) && typeof _rapierWaterMoreInRapier === 'function') _rapierWaterMoreInRapier();
						return {ok: false, reason: 'locked'};
					}
					const isSpec = engine?.isWaterSpecialtyPigment ? engine.isWaterSpecialtyPigment(value) : !!inRegistry?.specialty;
					if (isSpec) {
						if (!waterProOffered()) return {ok: false, reason: 'unavailable'};
						if (!waterProAvailable()) return {ok: false, reason: 'locked'};
					}
					if (typeof _rapierWaterProChoose === 'function' && known) {
						const ok = await _rapierWaterProChoose('pigment', value);
						if (!ok) return {ok: false, reason: 'rejected'};
					} else if (typeof _rapierWaterSet === 'function') {
						_rapierWaterSet('pigment', value);
					} else {
						return {ok: false, reason: 'unavailable'};
					}
					notify();
					return {ok: true, value: state().values.pigment};
				}

				case 'brush': {
					if (typeof value !== 'string' || !value) return {ok: false, reason: 'invalid'};
					const preset = engine?.waterBrushById ? engine.waterBrushById(value) : null;
					const own = ownBrushes().find(row => row.id === value) || null;
					const inRegistry = registryModule()?.buildWatercolorControls().options.brushes.find(b => b.id === value);
					if (!preset && !own && !inRegistry) return {ok: false, reason: 'invalid'};
					if (own && (demo || !ownBrushAvailable(own))) {
						return {ok: false, reason: demo || waterProOffered() ? 'locked' : 'unavailable'};
					}
					if (!own && (choiceLocked('brush', value) || !preset)) {
						if (typeof _rapierWaterCarried === 'function' && !_rapierWaterCarried('brush', value) && typeof _rapierWaterMoreInRapier === 'function') _rapierWaterMoreInRapier();
						return {ok: false, reason: 'locked'};
					}
					if (typeof _rapierDrawTool === 'function' && _rapierDrawTool() !== 'water' && typeof _rapierDrawSetTool === 'function') {
						await _rapierDrawSetTool('water');
					}
					if (typeof _rapierWaterProChoose === 'function' && (preset || own)) {
						const ok = await _rapierWaterProChoose('brush', value);
						if (!ok) return {ok: false, reason: 'rejected'};
					} else if (typeof _rapierWaterSet === 'function') {
						_rapierWaterSet('brush', value);
					} else {
						return {ok: false, reason: 'unavailable'};
					}
					notify();
					return {ok: true, value: state().values.brush};
				}

				case 'paper': {
					if (typeof value !== 'string' || !value) return {ok: false, reason: 'invalid'};
					const paper = engine?.waterPaperById ? engine.waterPaperById(value) : null;
					if (!paper) return {ok: false, reason: 'invalid'};
					const freePaper = engine?.WATER_PAPERS?.[0]?.id || 'cold-press';
					if (demo && value !== freePaper) return {ok: false, reason: 'locked'};
					if (paper.pro) {
						if (!waterProOffered()) return {ok: false, reason: 'unavailable'};
						if (!waterProAvailable()) return {ok: false, reason: 'locked'};
					}
					if (typeof _rapierWaterProChoose === 'function') {
						const ok = await _rapierWaterProChoose('paper', value);
						if (!ok) return {ok: false, reason: 'rejected'};
					} else if (typeof _rapierWaterSet === 'function') {
						_rapierWaterSet('paper', value);
					} else {
						return {ok: false, reason: 'unavailable'};
					}
					notify();
					return {ok: true, value: state().values.paper};
				}

				case 'strength': {
					if (typeof value !== 'string' || !value) return {ok: false, reason: 'invalid'};
					const stop = engine?.WATER_STRENGTHS?.find(row => row.id === value);
					if (!stop) return {ok: false, reason: 'invalid'};
					if (typeof _rapierWaterStrength !== 'function') return {ok: false, reason: 'unavailable'};
					_rapierWaterStrength(value);
					notify();
					return {ok: true, value: state().values.strength};
				}

				case 'tool': {
					if (typeof value !== 'string' || !value || value === 'dry') return {ok: false, reason: 'invalid'};
					const tool = engine?.WATER_TOOLS?.find(row => row.id === value);
					if (!tool) return {ok: false, reason: 'invalid'};
					if (demo && value !== 'brush') return {ok: false, reason: 'locked'};
					if (value === 'trace') {
						if (!waterProOffered()) return {ok: false, reason: 'unavailable'};
						if (!waterProAvailable()) return {ok: false, reason: 'locked'};
					}
					if (typeof _rapierDrawTool === 'function' && _rapierDrawTool() !== 'water' && typeof _rapierDrawSetTool === 'function') {
						await _rapierDrawSetTool('water');
					}
					if (typeof _rapierWaterSet !== 'function') return {ok: false, reason: 'unavailable'};
					_rapierWaterSet('tool', value);
					const settings = readWaterSettings();
					if (settings) settings.sampling = false;
					if (typeof _rapierDrawCloseSettingPanels === 'function') _rapierDrawCloseSettingPanels();
					notify();
					return {ok: true, value: state().values.tool};
				}

				case 'brushText': {
					if (demo) return {ok: false, reason: 'locked'};
					const settings = readWaterSettings();
					if (!settings) return {ok: false, reason: 'unavailable'};
					let text = '';
					let size = settings.textSize || 48;
					if (typeof value === 'string') {
						if (value.trim().startsWith('{')) {
							const parsed = JSON.parse(value);
							text = String(parsed.text || '');
							if (parsed.size != null) size = Number(parsed.size);
						} else if (/^\d+:/.test(value)) {
							const idx = value.indexOf(':');
							size = Number(value.slice(0, idx));
							text = value.slice(idx + 1);
						} else {
							text = value;
						}
					}
					if (!text.trim() || !Number.isFinite(size) || size < 4 || size > 512) {
						return {ok: false, reason: 'Enter words and a size from 4 to 512.'};
					}
					const roundedSize = Math.round(size);
					if (globalThis.RapierDrawWaterPaths?.waterTextPaths) {
						globalThis.RapierDrawWaterPaths.waterTextPaths(text, {size: roundedSize, set: settings.letterSet});
					}
					if (typeof _rapierDrawTool === 'function' && _rapierDrawTool() !== 'water' && typeof _rapierDrawSetTool === 'function') {
						await _rapierDrawSetTool('water');
					}
					settings.text = text;
					settings.textSize = roundedSize;
					settings.tool = 'text';
					settings.sampling = false;
					if (typeof _rapierWaterUpdate === 'function') _rapierWaterUpdate();
					notify();
					return {ok: true, value: state().values.brushText};
				}

				case 'dryWash': {
					if (demo) return {ok: false, reason: 'locked'};
					if (typeof _rapierWaterRunAction !== 'function') return {ok: false, reason: 'unavailable'};
					const dried = await _rapierWaterRunAction({kind: 'dry'});
					notify();
					return {ok: true, value: !!dried};
				}

				case 'values': {
					if (demo) return {ok: false, reason: 'locked'};
					if (!currentDraw) return {ok: false, reason: 'unavailable'};
					currentDraw.waterValues = typeof value === 'boolean' ? value : !currentDraw.waterValues;
					if (typeof _rapierWaterUpdate === 'function') _rapierWaterUpdate();
					notify();
					return {ok: true, value: state().values.values};
				}

				case 'mix': {
					if (demo) return {ok: false, reason: 'locked'};
					if (!currentDraw) return {ok: false, reason: 'unavailable'};
					const nextMix = typeof value === 'boolean' ? value : !currentDraw.waterMixing;
					if (nextMix && typeof _rapierWaterProAuthorize === 'function') {
						await _rapierWaterProAuthorize('pigments');
					}
					currentDraw.waterMixing = nextMix;
					if (typeof _rapierWaterUpdate === 'function') _rapierWaterUpdate();
					notify();
					return {ok: true, value: state().values.mix};
				}

				case 'findMix.start': {
					if (demo) return {ok: false, reason: 'locked'};
					if (typeof _rapierDrawOpenDropper !== 'function' || !engine) return {ok: false, reason: 'unavailable'};
					lastFindMix = null;
					await _rapierDrawOpenDropper('water', hex => {
						const result = computeMixesForHex(engine, drawState(), hex);
						if (result && result.options.length) {
							lastFindMix = result;
						}
						notify();
					});
					notify();
					return {ok: true, value: true};
				}

				case 'findMix.cancel': {
					currentDraw?.dropper?.close?.(false);
					lastFindMix = null;
					notify();
					return {ok: true, value: false};
				}

				case 'findMix.hex': {
					if (demo) return {ok: false, reason: 'locked'};
					if (!engine) return {ok: false, reason: 'unavailable'};
					const result = computeMixesForHex(engine, currentDraw, value);
					if (!result || !result.options.length) return {ok: false, reason: 'empty'};
					lastFindMix = result;
					notify();
					return {ok: true, value: result.hex};
				}

				case 'findMix.use': {
					if (demo) return {ok: false, reason: 'locked'};
					const index = Number(value);
					if (!lastFindMix || !Number.isInteger(index) || index < 0 || index >= lastFindMix.mixes.length || !engine) {
						return {ok: false, reason: 'invalid'};
					}
					const mix = lastFindMix.mixes[index];
					const [a, b] = mix.amounts, total = a + (b || 0);
					const base = mix.paints[1]
						? engine.mixWaterPigments(mix.paints[0].pigment, mix.paints[1].pigment, total > 0 ? b / total : 0.5)
						: engine.mixWaterPigments(mix.paints[0].pigment, mix.paints[0].pigment, 0);
					const chosen = {...base, coefficients: mix.coefficients.map((v, i) => i < 7 ? Math.max(-10000, Math.min(10000, v / 0.45)) : 0)};
					if (typeof _rapierWaterProChoose === 'function') {
						const ok = await _rapierWaterProChoose('pigment', chosen, false);
						if (!ok) return {ok: false, reason: 'rejected'};
					} else if (typeof _rapierWaterSet === 'function') {
						_rapierWaterSet('pigment', chosen);
					}
					if (typeof _rapierWaterStrength === 'function') _rapierWaterStrength('cream');
					lastFindMix = null;
					notify();
					return {ok: true, value: state().values.pigment};
				}

				case 'palette.load': {
					if (demo || typeof _rapierWaterProReadPalettes !== 'function' || !currentDraw) {
						return {ok: false, reason: demo ? 'locked' : 'unavailable'};
					}
					const record = await _rapierWaterProReadPalettes();
					currentDraw.waterPalettes = record;
					if (!currentDraw.waterPaletteId && record.palettes[0]) {
						currentDraw.waterPaletteId = record.palettes[0].id;
					}
					notify();
					return {ok: true, value: state().values.palettesJson};
				}

				case 'palette.select': {
					if (!currentDraw) return {ok: false, reason: 'unavailable'};
					currentDraw.waterPaletteId = typeof value === 'string' ? value : '';
					currentDraw.waterPaletteEntry = null;
					notify();
					return {ok: true, value: state().values.activePaletteId};
				}

				case 'palette.new': {
					if (demo || typeof _rapierWaterProChange !== 'function' || !currentDraw) {
						return {ok: false, reason: demo ? 'locked' : 'unavailable'};
					}
					const rawName = String(value || '').trim() || ('Palette ' + ((currentDraw.waterPalettes?.palettes?.length || 0) + 1));
					const validName = typeof _rapierWaterProName === 'function' ? _rapierWaterProName(rawName) : rawName.slice(0, 80);
					const pigment = structuredClone(readWaterSettings()?.pigment || 'ultramarine');
					const entryName = engine?.waterPigmentById?.(pigment)?.name || 'Mix';
					const newId = globalThis.crypto?.randomUUID ? globalThis.crypto.randomUUID() : ('pal-' + Date.now());
					const entryId = globalThis.crypto?.randomUUID ? globalThis.crypto.randomUUID() : ('ent-' + Date.now());
					await _rapierWaterProChange(rows => {
						rows.push({id: newId, name: validName, entries: [{id: entryId, name: entryName, pigment}]});
					});
					currentDraw.waterPaletteId = newId;
					currentDraw.waterPaletteEntry = entryId;
					notify();
					return {ok: true, value: newId};
				}

				case 'palette.keep': {
					if (demo || typeof _rapierWaterProChange !== 'function' || !currentDraw) {
						return {ok: false, reason: demo ? 'locked' : 'unavailable'};
					}
					if (!currentDraw.waterPaletteId) {
						return invoke('palette.new', value);
					}
					const pigment = structuredClone(readWaterSettings()?.pigment || 'ultramarine');
					const rawName = String(value || '').trim() || (engine?.waterPigmentById?.(pigment)?.name || 'Mix');
					const validName = typeof _rapierWaterProName === 'function' ? _rapierWaterProName(rawName) : rawName.slice(0, 80);
					const paletteId = currentDraw.waterPaletteId;
					const entryId = globalThis.crypto?.randomUUID ? globalThis.crypto.randomUUID() : ('ent-' + Date.now());
					await _rapierWaterProChange(rows => {
						const target = rows.find(row => row.id === paletteId) || rows[0];
						if (!target) throw new Error('Create a palette first.');
						target.entries.push({id: entryId, name: validName, pigment});
					});
					currentDraw.waterPaletteEntry = entryId;
					notify();
					return {ok: true, value: entryId};
				}

				case 'palette.use': {
					if (!currentDraw?.waterPalettes) return {ok: false, reason: 'unavailable'};
					const [paletteId, entryId] = String(value || '').split(':');
					const palette = currentDraw.waterPalettes.palettes.find(row => row.id === paletteId);
					const entry = palette?.entries?.find(row => row.id === entryId);
					if (!entry) return {ok: false, reason: 'invalid'};
					if (typeof _rapierWaterProChoose === 'function') {
						const ok = await _rapierWaterProChoose('pigment', structuredClone(entry.pigment));
						if (!ok) return {ok: false, reason: 'rejected'};
					} else if (typeof _rapierWaterSet === 'function') {
						_rapierWaterSet('pigment', structuredClone(entry.pigment));
					}
					currentDraw.waterPaletteId = palette.id;
					currentDraw.waterPaletteEntry = entry.id;
					notify();
					return {ok: true, value: entry.id};
				}

				case 'palette.rename': {
					if (demo || typeof _rapierWaterProChange !== 'function' || !currentDraw) return {ok: false, reason: 'unavailable'};
					const parsed = typeof value === 'string' && value.startsWith('{') ? JSON.parse(value) : {};
					const paletteId = String(parsed.id || currentDraw.waterPaletteId || '');
					const validName = typeof _rapierWaterProName === 'function' ? _rapierWaterProName(parsed.name) : String(parsed.name || '').trim().slice(0, 80);
					if (!paletteId || !validName) return {ok: false, reason: 'invalid'};
					await _rapierWaterProChange(rows => {
						const target = rows.find(row => row.id === paletteId);
						if (target) target.name = validName;
					});
					notify();
					return {ok: true, value: validName};
				}

				case 'palette.delete': {
					if (demo || typeof _rapierWaterProChange !== 'function' || !currentDraw) return {ok: false, reason: 'unavailable'};
					const paletteId = String(value || currentDraw.waterPaletteId || '');
					await _rapierWaterProChange(rows => {
						const idx = rows.findIndex(row => row.id === paletteId);
						if (idx >= 0) rows.splice(idx, 1);
					});
					if (currentDraw.waterPaletteId === paletteId) {
						currentDraw.waterPaletteId = currentDraw.waterPalettes?.palettes?.[0]?.id || null;
					}
					notify();
					return {ok: true, value: true};
				}

				case 'palette.deleteEntry': {
					if (demo || typeof _rapierWaterProChange !== 'function' || !currentDraw) return {ok: false, reason: 'unavailable'};
					const [paletteId, entryId] = String(value || '').split(':');
					await _rapierWaterProChange(rows => {
						const target = rows.find(row => row.id === paletteId);
						const idx = target ? target.entries.findIndex(row => row.id === entryId) : -1;
						if (idx >= 0) target.entries.splice(idx, 1);
					});
					notify();
					return {ok: true, value: true};
				}

				case 'brush.add': {
					if (demo) return {ok: false, reason: 'locked'};
					if (typeof _rapierWaterAddBrush !== 'function') return {ok: false, reason: 'unavailable'};
					if (value) {
						const file = makeUploadedFile(value);
						if (!file) return {ok: false, reason: 'invalid'};
						await _rapierWaterAddBrush(file);
						notify();
						return {ok: true, value: state().values.brush};
					}
					const input = currentDraw?.surface?.querySelector?.('[data-water-tip-input]');
					if (!input) return {ok: false, reason: 'unavailable'};
					input.value = '';
					input.click();
					return {ok: true, value: true};
				}

				case 'brush.save': {
					if (demo) return {ok: false, reason: 'locked'};
					if (typeof _rapierWaterSaveBrush !== 'function') return {ok: false, reason: 'unavailable'};
					const saved = await _rapierWaterSaveBrush();
					notify();
					return saved === false ? {ok: false, reason: 'cancelled'} : {ok: true, value: true};
				}

				case 'brush.remove': {
					if (demo) return {ok: false, reason: 'locked'};
					const settings = readWaterSettings();
					if (!settings?.tip || !currentDraw) return {ok: false, reason: 'invalid'};
					const rows = ownBrushes().filter(row => row.id !== settings.brush);
					currentDraw.waterBrushes = rows;
					try { localStorage.setItem('rapier:draw.water.brushes', JSON.stringify(rows)); } catch (_) {}
					if (typeof _rapierWaterSet === 'function') _rapierWaterSet('brush', 'water/round');
					notify();
					return {ok: true, value: state().values.brush};
				}

				case 'size': {
					const clamped = clampRange(value, 0, 100);
					if (clamped === null) return {ok: false, reason: 'invalid'};
					if (typeof _rapierDrawSetSetting === 'function' && typeof _rapierDrawTool === 'function' && _rapierDrawTool() === 'water') {
						_rapierDrawSetSetting('nib', clamped);
					} else if (typeof _rapierWaterSet === 'function') {
						_rapierWaterSet('size', engine?.waterHandFromUi ? engine.waterHandFromUi(clamped) : clamped);
					} else {
						return {ok: false, reason: 'unavailable'};
					}
					notify();
					return {ok: true, value: state().values.size};
				}

				case 'water':
				case 'load':
				case 'flow':
				case 'bleed':
				case 'edge':
				case 'granulation':
				case 'dry': {
					const clamped = clampRange(value, 0, 1);
					if (clamped === null) return {ok: false, reason: 'invalid'};
					if (typeof _rapierWaterSet !== 'function') return {ok: false, reason: 'unavailable'};
					_rapierWaterSet(controlId, clamped);
					notify();
					return {ok: true, value: state().values[controlId]};
				}

				case 'angle': {
					const clamped = clampRange(value, 0, 179, true);
					if (clamped === null) return {ok: false, reason: 'invalid'};
					if (typeof _rapierDrawTool === 'function' && _rapierDrawTool() === 'paint' && typeof _rapierPaintHeadTurn === 'function') {
						_rapierPaintHeadTurn(clamped);
						if (typeof _rapierPaintHeadSave === 'function') _rapierPaintHeadSave();
						if (typeof _rapierPaintAngleSync === 'function') _rapierPaintAngleSync();
						notify();
						return {ok: true, value: state().values.angle};
					}
					if (typeof _rapierWaterSet !== 'function') return {ok: false, reason: 'unavailable'};
					_rapierWaterSet('follow', false);
					_rapierWaterSet('angle', clamped);
					if (typeof _rapierPaintSyncAngle === 'function') _rapierPaintSyncAngle();
					notify();
					return {ok: true, value: state().values.angle};
				}

				case 'firm': {
					if (typeof value !== 'boolean') return {ok: false, reason: 'invalid'};
					if (typeof _rapierWaterSet !== 'function') return {ok: false, reason: 'unavailable'};
					_rapierWaterSet('strength', value ? 'firm' : 'light');
					notify();
					return {ok: true, value: state().values.firm};
				}

				case 'follow': {
					if (typeof value !== 'boolean') return {ok: false, reason: 'invalid'};
					if (typeof _rapierDrawTool === 'function' && _rapierDrawTool() === 'paint' && typeof _rapierPaintHead === 'function') {
						const head = _rapierPaintHead();
						head.follow = value;
						if (typeof _rapierPaintHeadSave === 'function') _rapierPaintHeadSave();
						if (typeof _rapierPaintAngleSync === 'function') _rapierPaintAngleSync();
						notify();
						return {ok: true, value: state().values.follow};
					}
					if (typeof _rapierWaterSet !== 'function') return {ok: false, reason: 'unavailable'};
					_rapierWaterSet('follow', value);
					if (typeof _rapierPaintSyncAngle === 'function') _rapierPaintSyncAngle();
					notify();
					return {ok: true, value: state().values.follow};
				}

				case 'sample': {
					if (typeof value !== 'boolean') return {ok: false, reason: 'invalid'};
					if (demo) return {ok: false, reason: 'locked'};
					const settings = readWaterSettings();
					if (!settings) return {ok: false, reason: 'unavailable'};
					settings.sampling = value;
					if (typeof _rapierWaterUpdate === 'function') _rapierWaterUpdate();
					notify();
					return {ok: true, value: state().values.sample};
				}

				case 'canvas.paper': {
					if (demo || !currentDraw?.recipe || typeof _rapierDrawCommand !== 'function') return {ok: false, reason: 'unavailable'};
					const darkNow = typeof _rapierDrawDarkPaper === 'function' ? _rapierDrawDarkPaper() : currentDraw.recipe.paper === 'black';
					const next = value === 'black' || value === true ? 'black' : value === 'white' || value === false ? 'white' : (darkNow ? 'white' : 'black');
					await _rapierDrawCommand(() => { currentDraw.recipe.paper = next; });
					if (typeof _rapierPaintSyncPaper === 'function') _rapierPaintSyncPaper();
					if (typeof _rapierDrawSyncCanvasMenu === 'function') _rapierDrawSyncCanvasMenu();
					notify();
					return {ok: true, value: state().values.canvasDark};
				}

				case 'background.kind': {
					if (demo || !currentDraw?.recipe || typeof _rapierBgCommit !== 'function') return {ok: false, reason: 'unavailable'};
					const settings = readWaterSettings();
					const kind = String(value || 'none');
					if (kind === 'none') {
						currentDraw.waterPaperDeclined = currentDraw.session;
						_rapierBgCommit(null);
					} else if (kind === 'paper') {
						delete currentDraw.waterPaperDeclined;
						const currentStrength = readBackgroundInfo(currentDraw).strength || 1;
						_rapierBgCommit({kind: 'paper', paper: settings?.paper || 'cold-press', strength: currentStrength});
					} else if (typeof _rapierBgAsKind === 'function') {
						delete currentDraw.waterPaperDeclined;
						const currentBg = typeof _rapierBgCurrent === 'function' ? _rapierBgCurrent() : currentDraw.recipe.background;
						const nextBg = _rapierBgAsKind(kind, currentBg);
						if (!nextBg) return {ok: false, reason: 'invalid'};
						_rapierBgCommit(nextBg);
					} else {
						return {ok: false, reason: 'unavailable'};
					}
					notify();
					return {ok: true, value: state().values.backgroundKind};
				}

				case 'background.strength': {
					const clamped = clampRange(value, 0, 1);
					if (clamped === null || demo || !currentDraw?.recipe || typeof _rapierBgCommit !== 'function') {
						return {ok: false, reason: clamped === null ? 'invalid' : 'unavailable'};
					}
					const settings = readWaterSettings();
					delete currentDraw.waterPaperDeclined;
					_rapierBgCommit({kind: 'paper', paper: settings?.paper || 'cold-press', strength: clamped});
					notify();
					return {ok: true, value: state().values.backgroundStrength};
				}

				case 'canvas.adaptive': {
					if (demo || !currentDraw?.recipe || typeof _rapierDrawSetAdaptive !== 'function') return {ok: false, reason: 'unavailable'};
					const target = typeof value === 'boolean' ? value : !!currentDraw.recipe.frame;
					await _rapierDrawSetAdaptive(target);
					notify();
					return {ok: true, value: state().values.adaptive};
				}

				case 'canvas.resize': {
					if (demo || !currentDraw?.open) return {ok: false, reason: 'unavailable'};
					const cmd = String(value || 'start');
					if (cmd === 'start') {
						if (typeof _rapierDrawResizeStart !== 'function') return {ok: false, reason: 'unavailable'};
						_rapierDrawResizeStart();
					} else if (cmd === 'done') {
						if (typeof _rapierDrawResizeDone === 'function') await _rapierDrawResizeDone(false);
					} else if (cmd === 'cancel') {
						if (typeof _rapierDrawResizeDone === 'function') await _rapierDrawResizeDone(true);
					} else if (cmd.startsWith('preset:')) {
						const preset = cmd.slice('preset:'.length);
						if (!currentDraw.resize && typeof _rapierDrawResizeStart === 'function') _rapierDrawResizeStart();
						if (typeof _rapierDrawResizePreset === 'function') _rapierDrawResizePreset(preset);
					} else {
						return {ok: false, reason: 'invalid'};
					}
					notify();
					return {ok: true, value: state().values.resizing};
				}

				case 'canvas.addImage': {
					if (demo || !currentDraw?.open) return {ok: false, reason: 'unavailable'};
					if (value && typeof _rapierDrawImportImages === 'function') {
						const file = makeUploadedFile(value);
						if (!file) return {ok: false, reason: 'invalid'};
						await _rapierDrawImportImages([file]);
						notify();
						return {ok: true, value: true};
					}
					if (currentDraw.imageInput) {
						currentDraw.imageInput.value = '';
						currentDraw.imageInput.click();
						return {ok: true, value: true};
					}
					return {ok: false, reason: 'unavailable'};
				}

				case 'drawTool': {
					if (typeof value !== 'string' || !value) return {ok: false, reason: 'invalid'};
					if (value !== 'water' && demo) return {ok: false, reason: 'locked'};
					if (globalThis.__rapierNativeCameraActive || nativeCamera) handleNativeCamera('end');
					if (value === 'image') {
						return invoke('canvas.addImage', null);
					}
					if (typeof _rapierDrawSetTool !== 'function') return {ok: false, reason: 'unavailable'};
					let target = value;
					if (value === 'paint' || value === 'oil' || value === 'acrylic') {
						if (typeof _rapierPaintSetSet === 'function') {
							_rapierPaintSetSet(value === 'paint' ? 'brushes' : value);
						}
						target = 'paint';
					} else if (value === 'brush') {
						target = typeof _rapierDrawPenMode === 'function' ? _rapierDrawPenMode() : 'brush';
					}
					const allowed = ['select', 'brush', 'pen', 'paint', 'water', 'shape', 'text', 'erase', 'effects'];
					if (!allowed.includes(target)) return {ok: false, reason: 'invalid'};
					await _rapierDrawSetTool(target);
					notify();
					return {ok: true, value: state().values.drawTool};
				}

				case 'canvas.selectTool': {
					if (demo || typeof _rapierDrawSetTool !== 'function') return {ok: false, reason: 'unavailable'};
					const targetTool = typeof value === 'string' && value ? value : 'water';
					return invoke('drawTool', targetTool);
				}

				case 'selection.delete': {
					if (demo || typeof _rapierDrawEditSelection !== 'function') return {ok: false, reason: 'unavailable'};
					await _rapierDrawEditSelection({type: 'delete'});
					notify();
					return {ok: true, value: true};
				}

				case 'selection.duplicate': {
					if (demo || typeof _rapierDrawEditSelection !== 'function') return {ok: false, reason: 'unavailable'};
					const ids = typeof _rapierDrawSelection === 'function' ? _rapierDrawSelection() : [];
					if (!ids.length) return {ok: false, reason: 'empty'};
					const newIds = ids.map((_, idx) => typeof _rapierDrawNextId === 'function' ? _rapierDrawNextId() : ('s-' + Date.now() + '-' + idx));
					await _rapierDrawEditSelection({type: 'duplicate', dx: 18, dy: 18, newIds});
					notify();
					return {ok: true, value: true};
				}

				case 'selection.arrange': {
					if (demo || typeof _rapierDrawEditSelection !== 'function') return {ok: false, reason: 'unavailable'};
					const op = String(value || '');
					if (!['front', 'forward', 'backward', 'back', 'group', 'ungroup', 'lock', 'unlock', 'unlockAll'].includes(op)) {
						return {ok: false, reason: 'invalid'};
					}
					await _rapierDrawEditSelection({type: op});
					notify();
					return {ok: true, value: op};
				}

				case 'selection.flip': {
					if (demo || typeof _rapierDrawEditSelection !== 'function') return {ok: false, reason: 'unavailable'};
					const axis = value === 'y' ? 'y' : 'x';
					await _rapierDrawEditSelection({type: 'flip', axis});
					notify();
					return {ok: true, value: axis};
				}

				case 'selection.opacity': {
					if (demo || typeof _rapierDrawEditSelection !== 'function') return {ok: false, reason: 'unavailable'};
					const clamped = clampRange(value, 0.05, 1);
					if (clamped === null) return {ok: false, reason: 'invalid'};
					await _rapierDrawEditSelection({type: 'set_look', opacity: clamped >= 0.995 ? null : clamped});
					notify();
					return {ok: true, value: clamped};
				}

				case 'selection.ink': {
					if (demo || typeof _rapierDrawEditSelection !== 'function') return {ok: false, reason: 'unavailable'};
					const ink = String(value || '').trim();
					if (!ink) return {ok: false, reason: 'invalid'};
					await _rapierDrawEditSelection({type: 'set_look', ink});
					notify();
					return {ok: true, value: ink};
				}

				case 'selection.nib': {
					if (demo || typeof _rapierDrawEditSelection !== 'function') return {ok: false, reason: 'unavailable'};
					const clamped = clampRange(value, 2, 24, true);
					if (clamped === null) return {ok: false, reason: 'invalid'};
					await _rapierDrawEditSelection({type: 'set_look', nib: clamped});
					notify();
					return {ok: true, value: clamped};
				}

				case 'selection.scale': {
					if (demo || typeof _rapierDrawEditSelection !== 'function' || !currentDraw?.recipe) return {ok: false, reason: 'unavailable'};
					const ids = typeof _rapierDrawSelection === 'function' ? _rapierDrawSelection() : [];
					if (!ids.length) return {ok: false, reason: 'empty'};
					const box = typeof _rapierDrawSelectionBox === 'function' ? _rapierDrawSelectionBox(currentDraw.recipe, ids) : null;
					if (!box) return {ok: false, reason: 'unavailable'};
					const factor = value === 'smaller' ? (1 / 1.15) : 1.15;
					const width = Math.max(8, (box.maxX - box.minX) * factor);
					const height = Math.max(8, (box.maxY - box.minY) * factor);
					await _rapierDrawEditSelection({type: 'resize', width, height, anchor: {x: 0.5, y: 0.5}});
					notify();
					return {ok: true, value: factor};
				}

				case 'selection.rotate': {
					if (demo || typeof _rapierDrawEditSelection !== 'function') return {ok: false, reason: 'unavailable'};
					const deg = Number(value);
					if (!Number.isFinite(deg)) return {ok: false, reason: 'invalid'};
					await _rapierDrawEditSelection({type: 'rotate', angle: deg * Math.PI / 180});
					notify();
					return {ok: true, value: deg};
				}

				case 'selection.label': {
					if (demo || typeof _rapierDrawEditSelection !== 'function') return {ok: false, reason: 'unavailable'};
					const text = typeof value === 'string' ? value : '';
					await _rapierDrawEditSelection({type: 'set_label', label: text});
					notify();
					return {ok: true, value: text};
				}

				case 'selection.toggleClean': {
					if (demo || typeof _rapierDrawEditSelection !== 'function') return {ok: false, reason: 'unavailable'};
					const summary = readSelectionSummary(currentDraw);
					if (!summary) return {ok: false, reason: 'empty'};
					await _rapierDrawEditSelection({type: summary.asDrawn ? 'clean' : 'unclean'});
					notify();
					return {ok: true, value: !summary.asDrawn};
				}

				case 'selection.clear': {
					if (typeof _rapierDrawSetSelection === 'function') _rapierDrawSetSelection([]);
					if (typeof _rapierDrawRenderAll === 'function') _rapierDrawRenderAll();
					notify();
					return {ok: true, value: true};
				}

				case 'selection.selectAll': {
					if (!currentDraw?.recipe || typeof _rapierDrawSetSelection !== 'function') return {ok: false, reason: 'unavailable'};
					const allIds = currentDraw.recipe.shapes.filter(s => !s.hidden).map(s => s.id);
					_rapierDrawSetSelection(allIds);
					if (typeof _rapierDrawRenderAll === 'function') _rapierDrawRenderAll();
					notify();
					return {ok: true, value: allIds.length};
				}

				case 'layers.add': {
					if (demo || !currentDraw?.open) return {ok: false, reason: 'unavailable'};
					if (currentDraw.paintLayer && typeof _rapierPaintRequestSetLayer === 'function') {
						await _rapierPaintRequestSetLayer();
					}
					currentDraw.paintChosenId = null;
					notify();
					return {ok: true, value: state().values.layerCount};
				}

				case 'layers.toggleHidden': {
					if (demo || !currentDraw?.recipe || typeof _rapierDrawCommand !== 'function') return {ok: false, reason: 'unavailable'};
					const targetId = String(value || '');
					const layer = readLayers(currentDraw).find(row => row.id === targetId && !row.live);
					if (!layer) return {ok: false, reason: 'invalid'};
					const idSet = new Set(layer.ids);
					const nextHidden = !layer.hidden;
					await _rapierDrawCommand(() => {
						for (const shape of currentDraw.recipe.shapes) {
							if (!idSet.has(shape.id)) continue;
							if (nextHidden) shape.hidden = true;
							else delete shape.hidden;
						}
					});
					if (nextHidden && typeof _rapierDrawSetSelection === 'function' && typeof _rapierDrawSelection === 'function') {
						_rapierDrawSetSelection(_rapierDrawSelection().filter(id => !idSet.has(id)));
					}
					if (typeof _rapierDrawRenderAll === 'function') _rapierDrawRenderAll();
					notify();
					return {ok: true, value: nextHidden};
				}

				case 'layers.opacity': {
					if (demo || !currentDraw?.recipe || typeof _rapierDrawCommand !== 'function') return {ok: false, reason: 'unavailable'};
					const parsed = typeof value === 'string' && value.trim().startsWith('{') ? JSON.parse(value) : null;
					const targetId = String(parsed?.id || '');
					const opacity = clampRange(parsed?.opacity, 0.05, 1);
					const layer = readLayers(currentDraw).find(row => row.id === targetId && !row.live);
					if (!layer || opacity === null) return {ok: false, reason: 'invalid'};
					const idSet = new Set(layer.ids);
					await _rapierDrawCommand(() => {
						for (const shape of currentDraw.recipe.shapes) {
							if (!idSet.has(shape.id)) continue;
							if (opacity >= 0.995) delete shape.opacity;
							else shape.opacity = opacity;
						}
					});
					if (typeof _rapierDrawRenderAll === 'function') _rapierDrawRenderAll();
					notify();
					return {ok: true, value: opacity};
				}

				case 'layers.move': {
					if (demo || !currentDraw?.recipe || typeof _rapierDrawCommand !== 'function') return {ok: false, reason: 'unavailable'};
					const parsed = typeof value === 'string' && value.trim().startsWith('{') ? JSON.parse(value) : null;
					const targetId = String(parsed?.id || '');
					const toIndex = Number(parsed?.toIndex);
					const committed = readLayers(currentDraw).filter(row => !row.live);
					const fromIndex = committed.findIndex(row => row.id === targetId);
					if (fromIndex < 0 || !Number.isInteger(toIndex)) return {ok: false, reason: 'invalid'};
					const bounded = Math.max(0, Math.min(committed.length - 1, toIndex));
					if (bounded === fromIndex) return {ok: true, value: bounded};
					const reordered = committed.slice();
					const [moved] = reordered.splice(fromIndex, 1);
					reordered.splice(bounded, 0, moved);
					const orderedIds = reordered.slice().reverse().flatMap(row => row.ids);
					await _rapierDrawCommand(() => {
						const byId = new Map(currentDraw.recipe.shapes.map(shape => [shape.id, shape]));
						const nextShapes = orderedIds.map(id => byId.get(id)).filter(Boolean);
						if (nextShapes.length === currentDraw.recipe.shapes.length) {
							currentDraw.recipe.shapes = nextShapes;
						}
					});
					if (typeof _rapierDrawRenderAll === 'function') _rapierDrawRenderAll();
					notify();
					return {ok: true, value: bounded};
				}

				case 'layers.delete': {
					if (demo || !currentDraw?.recipe) return {ok: false, reason: 'unavailable'};
					const targetId = String(value || '');
					const layer = readLayers(currentDraw).find(row => row.id === targetId && !row.live);
					if (!layer) return {ok: false, reason: 'invalid'};
					if (typeof _rapierDrawEditSelection === 'function') {
						await _rapierDrawEditSelection({type: 'delete'}, layer.ids);
					} else if (typeof _rapierDrawCommand === 'function') {
						const idSet = new Set(layer.ids);
						await _rapierDrawCommand(() => {
							currentDraw.recipe.shapes = currentDraw.recipe.shapes.filter(shape => !idSet.has(shape.id));
						});
					}
					if (typeof _rapierDrawRenderAll === 'function') _rapierDrawRenderAll();
					notify();
					return {ok: true, value: true};
				}

				case 'layers.select': {
					if (!currentDraw?.recipe) return {ok: false, reason: 'unavailable'};
					const targetId = String(value || '');
					const layer = readLayers(currentDraw).find(row => row.id === targetId && !row.live);
					if (!layer) return {ok: false, reason: 'invalid'};
					if (layer.kind === 'water' || layer.kind === 'paint') {
						currentDraw.paintChosenId = layer.id;
					}
					if (typeof _rapierDrawSetSelection === 'function') {
						_rapierDrawSetSelection(layer.ids);
					}
					if (typeof _rapierDrawRenderAll === 'function') _rapierDrawRenderAll();
					notify();
					return {ok: true, value: layer.id};
				}

				case 'pen.mode': {
					if (demo || typeof _rapierDrawSetTool !== 'function') return {ok: false, reason: 'unavailable'};
					const mode = value === 'ink' ? 'brush' : ['brush', 'writing', 'fine', 'pen'].includes(value) ? value : 'brush';
					await _rapierDrawSetTool(mode);
					notify();
					return {ok: true, value: state().values.penMode};
				}

				case 'draw.ink': {
					const ink = typeof value === 'string' ? value.trim() : '';
					if (!ink) return {ok: false, reason: 'invalid'};
					if (typeof _rapierDrawSetColour === 'function') {
						_rapierDrawSetColour('next', ink);
					} else if (currentDraw) {
						currentDraw.ink = ink;
						currentDraw.inkChosen = true;
					}
					notify();
					return {ok: true, value: state().values.drawInk};
				}

				case 'draw.nib': {
					const clamped = clampRange(value, 2, 24, true);
					if (clamped === null) return {ok: false, reason: 'invalid'};
					if (typeof _rapierDrawSetSetting === 'function') _rapierDrawSetSetting('nib', clamped);
					else if (currentDraw) currentDraw.nib = clamped;
					notify();
					return {ok: true, value: state().values.drawNib};
				}

				case 'draw.smooth': {
					const clamped = clampRange(value, 0, 100, true);
					if (clamped === null) return {ok: false, reason: 'invalid'};
					if (typeof _rapierDrawSetSetting === 'function') _rapierDrawSetSetting('smooth', clamped);
					else if (currentDraw) currentDraw.smooth = clamped;
					notify();
					return {ok: true, value: state().values.drawSmooth};
				}

				case 'erase.edge': {
					const clamped = clampRange(value, 0, 100, true);
					if (clamped === null) return {ok: false, reason: 'invalid'};
					if (typeof _rapierDrawSetEraseSoftness === 'function') _rapierDrawSetEraseSoftness(clamped);
					else if (currentDraw) currentDraw.eraseSoftness = clamped;
					notify();
					return {ok: true, value: state().values.eraseEdge};
				}

				case 'shape.kind': {
					const kind = String(value || '');
					if (!kind) return {ok: false, reason: 'invalid'};
					if (typeof _rapierDrawSetShapeKind === 'function') _rapierDrawSetShapeKind(kind);
					else if (currentDraw) currentDraw.shapeKind = kind;
					notify();
					return {ok: true, value: state().values.shapeKind};
				}

				case 'draw.option': {
					const parsed = typeof value === 'string' && value.trim().startsWith('{') ? JSON.parse(value) : null;
					const key = String(parsed?.key || '');
					const on = !!parsed?.value;
					if (!currentDraw || !['snap', 'repeatShape', 'proportions', 'resizeFromCenter'].includes(key)) {
						return {ok: false, reason: 'invalid'};
					}
					currentDraw[key] = on;
					if (typeof _rapierDrawRemember === 'function') _rapierDrawRemember(key, on);
					notify();
					return {ok: true, value: on};
				}

				case 'text.place': {
					if (demo || !currentDraw?.open || !currentDraw.svgRoot || typeof _rapierDrawCreateText !== 'function') {
						return {ok: false, reason: 'unavailable'};
					}
					const words = String(value || '').trim();
					if (!words) return {ok: false, reason: 'invalid'};
					const vb = currentDraw.svgRoot.viewBox?.baseVal;
					const pt = vb && vb.width > 0
						? [vb.x + vb.width / 2, vb.y + vb.height / 2]
						: [currentDraw.recipe.canvas.w / 2, currentDraw.recipe.canvas.h / 2];
					_rapierDrawCreateText(pt, pt, words);
					if (typeof _rapierDrawFinishText === 'function') _rapierDrawFinishText(false);
					notify();
					return {ok: true, value: words};
				}

				case 'text.setting': {
					const parsed = typeof value === 'string' && value.trim().startsWith('{') ? JSON.parse(value) : null;
					if (!parsed || typeof parsed.key !== 'string' || typeof _rapierDrawSetTextDefault !== 'function') {
						return {ok: false, reason: 'invalid'};
					}
					_rapierDrawSetTextDefault(parsed.key, parsed.value, true);
					notify();
					return {ok: true, value: true};
				}

				case 'paint.brush': {
					if (demo || typeof value !== 'string' || !value) return {ok: false, reason: 'invalid'};
					if (typeof _rapierPaintSetBrush !== 'function') return {ok: false, reason: 'unavailable'};
					_rapierPaintSetBrush(value);
					notify();
					return {ok: true, value: state().values.paintBrushId};
				}

				case 'paint.size': {
					const clamped = clampRange(value, 0, 100, true);
					if (clamped === null) return {ok: false, reason: 'invalid'};
					if (typeof _rapierPaintSetSize === 'function') _rapierPaintSetSize(clamped);
					else if (currentDraw) currentDraw.paintSize = clamped;
					notify();
					return {ok: true, value: state().values.paintSize};
				}

				case 'paint.dip': {
					const parsed = typeof value === 'string' && value.trim().startsWith('{') ? JSON.parse(value) : null;
					const load = clampRange(parsed?.load, 0, 1);
					const water = clampRange(parsed?.water, 0, 1);
					if (load === null || water === null || typeof _rapierPaintSetDip !== 'function' || typeof _rapierPaintBrushId !== 'function') {
						return {ok: false, reason: 'invalid'};
					}
					_rapierPaintSetDip(_rapierPaintBrushId(), load, water);
					notify();
					return {ok: true, value: true};
				}

				case 'effect.type': {
					if (demo || !currentDraw?.open) return {ok: false, reason: 'unavailable'};
					const type = ['copier', 'refraction', 'liquid'].includes(value) ? value : '';
					if (!type) return {ok: false, reason: 'invalid'};
					currentDraw.effectsType = type;
					if (typeof _rapierDrawEffectsChange === 'function' && globalThis.RapierDrawCore?.effectPreset) {
						const preset = globalThis.RapierDrawCore.effectPreset(type);
						if (preset) _rapierDrawEffectsChange(preset);
					}
					notify();
					return {ok: true, value: type};
				}

				case 'effect.strength': {
					const clamped = clampRange(value, 0, 1);
					if (clamped === null || demo || typeof _rapierDrawEffectsChange !== 'function' || !globalThis.RapierDrawCore?.effectPreset) {
						return {ok: false, reason: clamped === null ? 'invalid' : 'unavailable'};
					}
					const type = readEffectState(currentDraw).type;
					const targets = typeof _rapierDrawEffectsTargets === 'function' ? _rapierDrawEffectsTargets() : [];
					const current = targets.find(t => t?.effect)?.effect || currentDraw?.recipe?.effect || globalThis.RapierDrawCore.effectPreset(type);
					if (current) {
						_rapierDrawEffectsChange({...current, type, strength: clamped});
					}
					notify();
					return {ok: true, value: clamped};
				}

				case 'effect.clear': {
					if (demo || typeof _rapierDrawEffectsChange !== 'function') return {ok: false, reason: 'unavailable'};
					_rapierDrawEffectsChange(null);
					notify();
					return {ok: true, value: false};
				}

				case 'zoom': {
					if (!currentDraw?.svgRoot) return {ok: false, reason: 'unavailable'};
					if (globalThis.__rapierNativeCameraActive || nativeCamera) handleNativeCamera('end');
					const rect = currentDraw.svgRoot.getBoundingClientRect();
					const cmd = String(value || 'fit');
					if (cmd === 'fit') {
						if (typeof _rapierDrawViewBaseReset === 'function') {
							_rapierDrawViewBaseReset(rect, typeof _rapierDrawBarsRoom === 'function' ? _rapierDrawBarsRoom() : 0);
							if (typeof _rapierDrawApplyView === 'function') _rapierDrawApplyView();
							if (typeof _rapierDrawUpdateHandles === 'function') _rapierDrawUpdateHandles();
						}
					} else if ((cmd === 'in' || cmd === 'out') && typeof _rapierDrawZoomAt === 'function') {
						_rapierDrawZoomAt(rect.left + rect.width / 2, rect.top + rect.height / 2, cmd === 'in' ? 1.25 : 0.8);
					} else {
						return {ok: false, reason: 'invalid'};
					}
					notify();
					return {ok: true, value: state().values.zoomPercent};
				}

				case 'set': {
					if (currentDraw?.resize) await _rapierDrawResizeDone(false);
					if (typeof _rapierPaintRequestSetLayer === 'function') {
						await _rapierPaintRequestSetLayer();
					}
					notify();
					return {ok: true, value: true};
				}

				case 'well': {
					const result = await useWell(engine, value);
					notify();
					return result;
				}

				case 'undo': {
					if (currentDraw?.resize && typeof _rapierDrawResizeDone === 'function') {
						await _rapierDrawResizeDone(true);
						notify();
						return {ok: true, value: true};
					}
					if (typeof _rapierDrawUndo !== 'function') return {ok: false, reason: 'unavailable'};
					const res = await _rapierDrawUndo(false);
					notify();
					return res === false ? {ok: false, reason: 'empty'} : {ok: true, value: true};
				}

				case 'redo': {
					if (currentDraw?.resize) return {ok: false, reason: 'busy'};
					if (typeof _rapierDrawUndo !== 'function') return {ok: false, reason: 'unavailable'};
					const res = await _rapierDrawUndo(true);
					notify();
					return res === false ? {ok: false, reason: 'empty'} : {ok: true, value: true};
				}

				case 'clear': {
					if (currentDraw?.resize) return {ok: false, reason: 'busy'};
					if (typeof _rapierDrawRequestClear !== 'function') return {ok: false, reason: 'unavailable'};
					const alreadyBlank = typeof _rapierDrawCanvasBlank === 'function' &&
						_rapierDrawCanvasBlank() &&
						!(typeof RapierLedger !== 'undefined' && currentDraw?.ledger ? RapierLedger.drawingHasHistory(currentDraw) : (currentDraw?.undoStack?.length || currentDraw?.redoStack?.length));
					if (!alreadyBlank) {
						const task = Promise.resolve(_rapierDrawRequestClear()).finally(() => notify());
						if (!pendingConfirm) await task;
					}
					notify();
					return {ok: true, value: !alreadyBlank};
				}

				case 'new': {
					if (demo) return {ok: false, reason: 'locked'};
					if (typeof _rapierWatercolorKeepsUnsaved === 'function' && _rapierWatercolorKeepsUnsaved()) {
						return {ok: false, reason: 'unsaved'};
					}
					if (typeof _rapierWatercolorNew !== 'function') return {ok: false, reason: 'unavailable'};
					const created = await _rapierWatercolorNew();
					notify();
					return created === false ? {ok: false, reason: 'blocked'} : {ok: true, value: true};
				}

				case 'open': {
					if (demo) return {ok: false, reason: 'locked'};
					if (typeof _rapierWatercolorKeepsUnsaved === 'function' && _rapierWatercolorKeepsUnsaved()) {
						return {ok: false, reason: 'unsaved'};
					}
					if (typeof _rapierWatercolorOpen !== 'function') return {ok: false, reason: 'unavailable'};
					const opened = await _rapierWatercolorOpen();
					notify();
					return opened === false ? {ok: false, reason: 'cancelled'} : {ok: true, value: true};
				}

				case 'save': {
					if (isWatercolorApp() && isNativeChrome() && typeof _rapierWatercolorSave === 'function') {
						const saved = await _rapierWatercolorSave();
						notify();
						return saved ? {ok: true, value: true} : {ok: false, reason: 'cancelled'};
					}
					if (typeof _rapierDrawSavePainting === 'function') {
						await _rapierDrawSavePainting();
						notify();
						return {ok: true, value: true};
					}
					return {ok: false, reason: 'unavailable'};
				}

				case 'saveAs': {
					if (demo) return {ok: false, reason: 'locked'};
					if (typeof _rapierWatercolorSaveAs === 'function') {
						const saved = await _rapierWatercolorSaveAs();
						notify();
						return saved ? {ok: true, value: true} : {ok: false, reason: 'cancelled'};
					}
					return {ok: false, reason: 'unavailable'};
				}

				case 'export': {
					const format = /^jxl(?::(?:lossless|veryhigh|high))?$/.test(String(value)) || value === 'png' || value === 'jpeg' || value === 'ora' || value === 'svg' ? value : '';
					if (!format) return {ok: false, reason: 'invalid'};
					if (demo && !format.startsWith('jxl')) return {ok: false, reason: 'locked'};
					if (typeof _rapierWatercolorExport !== 'function') return {ok: false, reason: 'unavailable'};
					const exported = await _rapierWatercolorExport(format);
					notify();
					return exported ? {ok: true, value: format} : {ok: false, reason: 'cancelled'};
				}

				case 'print': {
					if (demo) return {ok: false, reason: 'locked'};
					const hostPrint = globalThis.RapierPlatform?.host?.print;
					if (typeof hostPrint === 'function') {
						const res = await hostPrint({name: readDocumentName() || 'Painting'});
						notify();
						return res?.started === false ? {ok: false, reason: 'cancelled'} : {ok: true, value: true};
					}
					if (typeof globalThis.print === 'function') {
						globalThis.print();
						return {ok: true, value: true};
					}
					return {ok: false, reason: 'unavailable'};
				}

				case 'share': {
					const format = value === 'svg' || value === 'jxl' || value === 'png' ? value : 'png';
					if (demo && !String(format).startsWith('jxl')) return {ok: false, reason: 'locked'};
					if (typeof _rapierWatercolorShare !== 'function') return {ok: false, reason: 'unavailable'};
					const shared = await _rapierWatercolorShare(format);
					notify();
					return shared ? {ok: true, value: true} : {ok: false, reason: 'cancelled'};
				}

				case 'timelapse': {
					if (demo) return {ok: false, reason: 'locked'};
					if (!hasVideoExport()) {
						return {ok: false, reason: waterProOffered() && !waterProAvailable() ? 'locked' : 'unavailable'};
					}
					if (waterProOffered() && !waterProAvailable()) return {ok: false, reason: 'locked'};
					if (isNativeChrome() || (typeof value === 'string' && value.includes(':'))) {
						const out = await exportTimelapseDirect(value);
						notify();
						return out;
					}
					if (typeof _rapierWaterProVideo !== 'function') return {ok: false, reason: 'unavailable'};
					await _rapierWaterProVideo();
					notify();
					return {ok: true, value: true};
				}

				case 'timelapse.play': {
					if (demo) return {ok: false, reason: 'locked'};
					if (!currentDraw?.open || typeof _rapierWaterProPlay !== 'function') return {ok: false, reason: 'unavailable'};
					const session = currentDraw.session;
					if (typeof _rapierWaterProSettle === 'function') {
						await _rapierWaterProSettle(() => currentDraw.open && currentDraw.session === session);
					}
					_rapierWaterProPlay(session);
					notify();
					return {ok: true, value: state().values.replayActive};
				}

				case 'replay.faster': {
					if (typeof _rapierDrawReplayFaster !== 'function') return {ok: false, reason: 'unavailable'};
					_rapierDrawReplayFaster();
					notify();
					return {ok: true, value: true};
				}

				case 'replay.skip': {
					if (typeof _rapierDrawReplayEnd !== 'function') return {ok: false, reason: 'unavailable'};
					_rapierDrawReplayEnd('skipped');
					notify();
					return {ok: true, value: false};
				}

				case 'recovery.open': {
					if (typeof _rapierDrawOfferRecovery !== 'function') return {ok: false, reason: 'unavailable'};
					if (typeof _rapierDrawBackupOfferDismiss === 'function') _rapierDrawBackupOfferDismiss();
					else if (currentDraw) currentDraw.backupOffer = null;
					notify();
					await _rapierDrawOfferRecovery(true);
					notify();
					return {ok: true, value: true};
				}

				case 'recovery.dismiss': {
					if (typeof _rapierDrawBackupOfferDismiss === 'function') _rapierDrawBackupOfferDismiss();
					else if (currentDraw) currentDraw.backupOffer = null;
					notify();
					return {ok: true, value: false};
				}

				case 'notice.dismiss': {
					if (typeof _rapierDrawNativeNoticeDismiss === 'function') _rapierDrawNativeNoticeDismiss();
					else if (currentDraw) currentDraw.nativeNotice = null;
					notify();
					return {ok: true, value: false};
				}

				case 'confirm.resolve': {
					let requestId = pendingConfirm?.requestId || '';
					let accepted = false;
					if (typeof value === 'string' && value.trim().startsWith('{')) {
						const parsed = JSON.parse(value);
						if (typeof parsed.requestId === 'string' && parsed.requestId) requestId = parsed.requestId;
						accepted = parsed.accepted === 'secondary' || parsed.accepted === 'third' ? parsed.accepted : !!parsed.accepted;
					} else if (value === 'secondary' || value === 'third') {
						accepted = value;
					} else {
						accepted = value === true || value === 'true';
					}
					if (!requestId) return {ok: false, reason: 'empty'};
					if (pendingConfirm?.requestId === requestId) pendingConfirm = null;
					if (typeof rapierResolveConfirm === 'function') {
						rapierResolveConfirm(requestId, accepted);
					}
					if (listeners.size) flushSubscribers();
					else notify();
					return {ok: true, value: accepted};
				}

				case 'textEdit.resolve': {
					let requestId = pendingTextEdit?.publicPayload?.requestId || '';
					let accepted = false;
					let text = '';
					if (typeof value === 'string' && value.trim().startsWith('{')) {
						const parsed = JSON.parse(value);
						if (typeof parsed.requestId === 'string' && parsed.requestId) requestId = parsed.requestId;
						accepted = parsed.accepted === true;
						text = typeof parsed.text === 'string' ? parsed.text : '';
					} else if (typeof value === 'string') {
						accepted = true;
						text = value;
					}
					if (!requestId) return {ok: false, reason: 'empty'};
					const entry = pendingTextEdit?.publicPayload?.requestId === requestId ? pendingTextEdit : null;
					if (entry) pendingTextEdit = null;
					if (entry && typeof _rapierDrawResolveNativeTextEdit === 'function') {
						_rapierDrawResolveNativeTextEdit(entry, accepted, text);
					}
					if (listeners.size) flushSubscribers();
					else notify();
					return {ok: true, value: accepted};
				}

				case 'progress.cancel': {
					const active = nativeProgress;
					if (!active) return {ok: false, reason: 'empty'};
					nativeProgress = null;
					try { active.cancel?.(); } catch (_) {}
					if (listeners.size) flushSubscribers();
					else notify();
					return {ok: true, value: true};
				}

				case 'pro.buy':
				case 'pro.restore': {
					if (!hasPurchaseControls()) return {ok: false, reason: 'unknown_control'};
					if (typeof _rapierWatercolorBuy !== 'function') return {ok: false, reason: 'unavailable'};
					const isRestore = controlId === 'pro.restore';
					const unlocked = await _rapierWatercolorBuy(isRestore);
					notify();
					if (unlocked) return {ok: true, value: true};
					const snap = readProSnapshot();
					return {ok: false, reason: snap.pending ? 'pending' : (isRestore ? 'not_found' : 'cancelled')};
				}

				default:
					return {ok: false, reason: 'unknown_control'};
			}
		} catch (error) {
			notify();
			return {ok: false, reason: String(error?.code || error?.message || 'failed')};
		}
	}

	function connectHost() {
		const host = globalThis.RapierPlatform?.host;
		if (!host || (typeof host.publishControlsDescribe !== 'function' && typeof host.publishControlsState !== 'function')) {
			return false;
		}
		if (hostUnsubscribe) return true;
		try {
			const initialDesc = describe();
			lastAnnouncedHash = initialDesc.hash;
			host.publishControlsDescribe?.(initialDesc);
			host.publishControlsState?.(state());
		} catch (_) {}
		hostUnsubscribe = subscribe((nextState, nextDesc) => {
			if (nextDesc) host.publishControlsDescribe?.(nextDesc);
			host.publishControlsState?.(nextState);
		});
		return true;
	}

	if (typeof globalThis.addEventListener === 'function') {
		for (const eventName of ['rapier:pro-changed', 'rapier:platform-state', 'rapier:file-changed']) {
			globalThis.addEventListener(eventName, notify);
		}
	}

	if (isNativeChrome() && drawState()?.open) connectHost();

	function openNativeConfirm(payload) {
		if (!isNativeChrome() || !payload || typeof payload.requestId !== 'string' || !payload.requestId) {
			return false;
		}
		pendingConfirm = {
			requestId: payload.requestId,
			title: String(payload.title || 'Confirm'),
			message: String(payload.message || ''),
			confirmLabel: String(payload.confirmLabel || 'Continue'),
			secondaryLabel: payload.secondaryLabel ? String(payload.secondaryLabel) : '',
			thirdLabel: payload.thirdLabel ? String(payload.thirdLabel) : '',
			destructive: !!payload.destructive,
		};
		if (listeners.size) flushSubscribers();
		else notify();
		return true;
	}

	function openNativeTextEdit(payload) {
		if (!isNativeChrome() || !payload || typeof payload.shapeId !== 'string' || !payload.shapeId) {
			return false;
		}
		textEditSeq += 1;
		const requestId = 'textedit-' + textEditSeq;
		pendingTextEdit = {
			shapeId: payload.shapeId,
			before: payload.before || null,
			selection: Array.isArray(payload.selection) ? payload.selection.slice() : [],
			session: payload.session,
			publicPayload: {
				requestId,
				shapeId: payload.shapeId,
				initialText: String(payload.initialText || ''),
				isNew: !!payload.isNew,
				isText: !!payload.isText,
			},
		};
		if (listeners.size) flushSubscribers();
		else notify();
		return true;
	}

	function requestNativeBrushText() {
		if (!isNativeChrome()) return false;
		brushTextRequestSeq += 1;
		if (listeners.size) flushSubscribers();
		else notify();
		return true;
	}

	function setNativeProgress(payload) {
		if (!isNativeChrome()) return false;
		if (!payload) {
			if (!nativeProgress) return true;
			nativeProgress = null;
		} else {
			const fraction = typeof payload.fraction === 'number' && Number.isFinite(payload.fraction)
				? Math.min(1, Math.max(0, payload.fraction))
				: null;
			nativeProgress = {
				cancel: typeof payload.cancel === 'function' ? payload.cancel : null,
				publicPayload: {
					label: String(payload.label || ''),
					fraction,
					cancellable: typeof payload.cancel === 'function',
				},
			};
		}
		if (listeners.size) flushSubscribers();
		else notify();
		return true;
	}

	let nativeCamera = null;
	let nativeCameraLastPercent = 100;

	function handleNativeCamera(op, x, y, scale) {
		const currentDraw = drawState();
		if (op === 'end') {
			nativeCamera = null;
			globalThis.__rapierNativeCameraActive = false;
			if (currentDraw) {
				currentDraw.canvasTouches?.clear();
				if (!currentDraw.gesture) {
					currentDraw.pointerId = null;
					currentDraw.secondPointerId = null;
				}
			}
			if (currentDraw?.open && currentDraw.svgRoot) {
				if (typeof _rapierDrawCameraSettle === 'function') _rapierDrawCameraSettle();
				else if (typeof _rapierDrawApplyView === 'function') _rapierDrawApplyView();
				if (typeof _rapierDrawUpdateHandles === 'function') _rapierDrawUpdateHandles();
				notify();
			}
			return true;
		}
		if (!currentDraw?.open || !currentDraw.svgRoot || typeof _rapierDrawView !== 'function' || typeof _rapierDrawViewBase !== 'function') {
			return false;
		}
		if (op === 'begin') {
			const rect = typeof _rapierDrawStageRect === 'function' ? _rapierDrawStageRect() : currentDraw.svgRoot.getBoundingClientRect();
			if (!rect || !rect.width || !rect.height) return false;
			globalThis.__rapierNativeCameraActive = true;
			const gesture = currentDraw.gesture;
			if (gesture) {
				if (gesture.kind === 'paint' && typeof _rapierPaintReleaseStroke === 'function') {
					_rapierPaintReleaseStroke(gesture, true);
				} else if (gesture.before && typeof _rapierDrawRestoreRecipe === 'function') {
					currentDraw.recipe = _rapierDrawRestoreRecipe(gesture.before);
					if (gesture.beforeBranch && typeof RapierLedger !== 'undefined') RapierLedger.drawingRestoreBranch(currentDraw, gesture.beforeBranch);
					else {
						if (gesture.beforeUndo) currentDraw.undoStack = gesture.beforeUndo;
						if (gesture.beforeRedo) currentDraw.redoStack = gesture.beforeRedo;
					}
				}
				if (typeof _rapierDrawCancelGesture === 'function') _rapierDrawCancelGesture();
			}
			currentDraw.canvasTouches?.clear();
			currentDraw.pointerId = null;
			currentDraw.secondPointerId = null;
			if (typeof _rapierDrawClearLivePaint === 'function') _rapierDrawClearLivePaint();
			if (typeof _rapierDrawEndMarquee === 'function') _rapierDrawEndMarquee();
			if (typeof _rapierDrawHidePressRing === 'function') _rapierDrawHidePressRing();
			const view = _rapierDrawView();
			nativeCamera = {
				startX: Number.isFinite(x) ? x : rect.left + rect.width / 2,
				startY: Number.isFinite(y) ? y : rect.top + rect.height / 2,
				view: {x: view.x, y: view.y, k: view.k},
				rect: {left: rect.left, top: rect.top, width: rect.width, height: rect.height},
			};
			nativeCameraLastPercent = Math.round(view.k * 100);
			return true;
		}
		if (op === 'update') {
			if (!nativeCamera) return false;
			const rect = nativeCamera.rect;
			const start = nativeCamera.view;
			const base = _rapierDrawViewBase();
			const factor = Number.isFinite(scale) && scale > 0 ? scale : 1;
			const k = Math.min(8, Math.max(0.2, start.k * factor));
			const span0 = {w: base.w / start.k, h: base.h / start.k};
			const t0 = Math.min(rect.width / span0.w, rect.height / span0.h);
			const off0 = {x: (rect.width - span0.w * t0) / 2, y: (rect.height - span0.h * t0) / 2};
			const anchorX = (nativeCamera.startX - rect.left - off0.x) / t0 + start.x;
			const anchorY = (nativeCamera.startY - rect.top - off0.y) / t0 + start.y;
			const span1 = {w: base.w / k, h: base.h / k};
			const t1 = Math.min(rect.width / span1.w, rect.height / span1.h);
			const off1 = {x: (rect.width - span1.w * t1) / 2, y: (rect.height - span1.h * t1) / 2};
			const curX = Number.isFinite(x) ? x : nativeCamera.startX;
			const curY = Number.isFinite(y) ? y : nativeCamera.startY;
			const v = _rapierDrawView();
			v.k = k;
			v.x = anchorX - (curX - rect.left - off1.x) / t1;
			v.y = anchorY - (curY - rect.top - off1.y) / t1;
			if (typeof _rapierDrawCameraMove === 'function') _rapierDrawCameraMove();
			else if (typeof _rapierDrawApplyView === 'function') _rapierDrawApplyView();
			if (typeof _rapierDrawUpdateHandles === 'function') _rapierDrawUpdateHandles();
			const pct = Math.round(k * 100);
			if (pct !== nativeCameraLastPercent) {
				nativeCameraLastPercent = pct;
				notify();
			}
			return true;
		}
		return false;
	}

	globalThis.__rapierNativeCamera = handleNativeCamera;

	globalThis.RapierControls = Object.freeze({
		describe,
		state,
		subscribe,
		invoke,
		notify,
		connectHost,
		openNativeConfirm,
		openNativeTextEdit,
		requestNativeBrushText,
		setNativeProgress,
		camera: handleNativeCamera,
	});
})();
