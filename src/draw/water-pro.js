// SPDX-License-Identifier: AGPL-3.0-only
let _rapierIosWaterOwner = null;
function _rapierWaterOwner() {
	const hostWater = globalThis.RapierPlatform?.water;
	if (hostWater && (hostWater.available === true || typeof hostWater.authorize === 'function' || typeof hostWater.readPalettes === 'function' || typeof hostWater.shareVideo === 'function')) {
		return hostWater;
	}
	if (_rapierWaterCarriedHost() !== 'ios') return hostWater || null;
	if (_rapierIosWaterOwner) return _rapierIosWaterOwner;
	const storageKey = 'rapier:draw.water.palettes';
	let memoryRecord = {revision: 'ios-0', palettes: []};
	const readLocal = () => {
		try {
			const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(storageKey) : null;
			if (raw) {
				const parsed = JSON.parse(raw);
				if (typeof parsed?.revision === 'string' && Array.isArray(parsed.palettes)) return parsed;
			}
		} catch (_) {}
		return structuredClone(memoryRecord);
	};
	const writeLocal = next => {
		memoryRecord = structuredClone(next);
		try { if (typeof localStorage !== 'undefined') localStorage.setItem(storageKey, JSON.stringify(next)); } catch (_) {}
		return structuredClone(next);
	};
	return _rapierIosWaterOwner = Object.freeze({
		available: true,
		authorize: async () => ({authorized: true}),
		shareVideo: async (blob, name = 'drawing.mp4') => {
			const share = globalThis.RapierPlatform?.host?.share;
			return typeof share === 'function' ? !!(await share(blob, name, 'video/mp4')) : false;
		},
		readPalettes: async () => {
			const hostRead = globalThis.RapierPlatform?.host?.readPalettes;
			if (typeof hostRead === 'function') {
				const remote = await hostRead();
				if (typeof remote?.revision === 'string' && Array.isArray(remote.palettes)) return writeLocal(remote);
			}
			return readLocal();
		},
		writePalettes: async ({revision, palettes}) => {
			const hostWrite = globalThis.RapierPlatform?.host?.writePalettes;
			if (typeof hostWrite === 'function') {
				const saved = await hostWrite({revision, palettes});
				if (typeof saved?.revision === 'string' && Array.isArray(saved.palettes)) return writeLocal(saved);
			}
			const current = readLocal();
			if (revision && current.revision !== revision) throw new Error('This palette changed. Open Palettes again.');
			const nextRevision = 'ios-' + (Number(String(current.revision).replace(/^ios-/, '')) + 1 || Date.now());
			return writeLocal({revision: nextRevision, palettes: structuredClone(palettes)});
		},
	});
}
function _rapierWaterProAvailable() {
	if (_rapierWaterOwner()?.available === true) return true;
	const env = globalThis.RapierPlatform?.environment;
	return env?.app === 'watercolor' && env?.store === true && typeof _rapierWatercolorDemo === 'function' && !_rapierWatercolorDemo();
}
function _rapierWaterHollow() { return true; }
function _rapierWaterProOffered() {
	const env = globalThis.RapierPlatform?.environment;
	return _rapierWaterHollow() || typeof _rapierWaterOwner()?.authorize === 'function' || (env?.app === 'watercolor' && env?.store === true) || (env?.id === 'web' && globalThis.RapierPlatform?.pro?.offered === true);
}
function _rapierWaterProLocked(feature) {
	if (!_rapierWaterProOffered() || _rapierWaterProAvailable()) return false;
	if (globalThis.RapierPlatform?.environment?.id === 'web' || _rapierWaterHollow() && typeof _rapierWaterOwner()?.authorize !== 'function') {
		if (typeof _rapierWaterMoreInApps === 'function') _rapierWaterMoreInApps();
		return true;
	}
	const detail = {feature, source: 'water-' + feature};
	if (!_rapierRequireFeature(feature, detail)) return true;
	if (typeof _rapierUiOpenProSheet === 'function') _rapierUiOpenProSheet(detail);
	return true;
}
function _rapierWaterFreeTier() { return _rapierWaterHollow() ? 'web' : globalThis.RapierWatercolorOrder.watercolorFreeTier(globalThis.RapierPlatform?.environment); }
function _rapierWaterProFree(key, value) {
	if (_rapierWaterProAvailable() || !_rapierWaterProOffered()) return true;
	const order = globalThis.RapierWatercolorOrder, engine = _rapierWaterEngine();
	const tier = _rapierWaterFreeTier();
	if (key === 'pigment') return typeof value === 'string' ? order.watercolorFreeColors(engine.WATER_PIGMENTS, tier).has(value) : !value?.finish;
	if (key === 'brush') return !engine.WATER_BRUSHES.some(row => row.id === value) || order.watercolorFreeBrushes(engine.WATER_BRUSHES, tier).has(value);
	if (key === 'paper') return _rapierWaterHollow() || globalThis.RapierPlatform?.environment?.id === 'web' ? value === 'cold-press' : !engine.waterPaperById(value)?.pro;
	return true;
}
function _rapierWaterCarriedHost() {
	const environment = globalThis.RapierPlatform?.environment;
	return environment?.id === 'linux' ? 'linux' : environment?.id === 'ios' && environment?.app === 'watercolor' ? 'ios' : '';
}
const _rapierWaterListed = (rows, carried) => _rapierWaterCarriedHost() === 'linux' ? rows.filter(row => globalThis.RapierWatercolorOrder[carried](rows, 'linux').has(row.id)) : rows;
function _rapierWaterAllPigments() {
	const engine = _rapierWaterEngine(), base = globalThis.RapierWatercolorControls?.WATER_PIGMENT_SOURCE;
	if (!Array.isArray(base) || !base.length) return _rapierWaterListed(engine.WATER_PIGMENTS, 'watercolorCarriedColors');
	const seen = new Set(), out = [];
	for (const list of [base, engine.WATER_PIGMENTS]) for (const row of Array.isArray(list) ? list : [])
		if (row && typeof row.id === 'string' && !seen.has(row.id)) { seen.add(row.id); out.push(row); }
	return _rapierWaterListed(out, 'watercolorCarriedColors');
}
function _rapierWaterAllBrushes() {
	const engine = _rapierWaterEngine(), base = globalThis.RapierWatercolorControls?.WATER_BRUSH_SOURCE;
	if (!Array.isArray(base) || !base.length) return _rapierWaterListed(engine.WATER_BRUSHES, 'watercolorCarriedBrushes');
	const seen = new Set(), out = [];
	for (const list of [base, engine.WATER_BRUSHES]) for (const row of Array.isArray(list) ? list : [])
		if (row && typeof row.id === 'string' && !seen.has(row.id)) { seen.add(row.id); out.push(row); }
	return _rapierWaterListed(out, 'watercolorCarriedBrushes');
}
function _rapierWaterCarried(key, value) {
	const host = _rapierWaterCarriedHost();
	if (!host) return true;
	const order = globalThis.RapierWatercolorOrder;
	if (key === 'pigment') return typeof value === 'string' ? order.watercolorCarriedColors(_rapierWaterAllPigments(), host).has(value) : !value?.finish;
	if (key === 'brush') {
		const own = typeof value === 'string' && value.startsWith('water/own-');
		return own || (typeof value === 'string' && order.watercolorCarriedBrushes(_rapierWaterAllBrushes(), host).has(value));
	}
	if (key === 'paper') return host !== 'linux' || value === 'cold-press';
	return true;
}
const RAPIER_WATER_MORE_IN_RAPIER = 'Rapier exclusive';
function _rapierWaterMoreInRapier() {
	if (globalThis.RapierPlatform?.environment?.chrome !== 'native') showToast(RAPIER_WATER_MORE_IN_RAPIER, 'info');
}
function _rapierWaterChoiceLocked(key, id) {
	if (!_rapierWaterCarried(key, id)) return true;
	if (typeof _rapierWatercolorDemo === 'function' && _rapierWatercolorDemo()) {
		const free = _rapierWatercolorFree();
		return !(key === 'pigment' ? free.pigments : free.brushes).has(id);
	}
	return !_rapierWaterProFree(key, id);
}
function _rapierWaterProBrushAvailable(row) {
	const water = row?.water, engine = _rapierWaterEngine();
	return !water || (_rapierWaterCarried('pigment', water.pigment) && (!_rapierWaterCarriedHost() || !engine.waterPaperById(water.paper)?.pro) && (_rapierWaterProAvailable() || (_rapierWaterProFree('pigment', water.pigment) && !engine.isWaterSpecialtyPigment(water.pigment) && !engine.waterPaperById(water.paper)?.pro)));
}
function _rapierWaterProError(error) { if (error?.name !== 'AbortError') showToast(_rapierErrorWords(error, 'That didn’t work. Try again.'), 'error'); }
function _rapierWaterProOpenDialog(options) { return null; }
function _rapierWaterProCancelDialog() { return null; }
async function _rapierWaterProAuthorize(feature) { throw new Error('Available in the apps.'); }
async function _rapierWaterProAuthorizeActions(actions, options = {}) {
	const engine = _rapierWaterEngine(), features = new Set();
	const inspect = value => {
		if (engine.isWaterSpecialtyPigment(value?.pigment)) features.add('pigments');
		if (engine.waterPaperById(value?.paper)?.pro) features.add('papers');
		if (value?.kind === 'trace' || value?.source === 'trace') features.add('trace');
	};
	inspect(options);
	for (const action of Array.isArray(actions) ? actions : []) {
		inspect(action);
		if (action?.kind === 'tip') inspect(action.brush?.water || action.brush);
	}
	for (const feature of features) await _rapierWaterProAuthorize(feature);
}
function _rapierWaterProRefuseAgent(actions, options = {}) {
	if (_rapierWaterEngine().waterProFeature(actions, options.paper))
		throw Object.assign(new Error('Specialty pigments, Pro papers and Trace are Android-only.'), {code:'water_pro_unavailable'});
}
async function _rapierWaterProChoose(key, value, mix = true) {
	const state = _rapierDrawState, session = state.session, engine = _rapierWaterEngine();
	const choice = state.waterProChoice = (state.waterProChoice || 0) + 1;
	if (!_rapierWaterCarried(key, value)) { _rapierWaterMoreInRapier(); return false; }
	if (!_rapierWaterProFree(key, value)) { _rapierWaterProLocked(key === 'pigment' ? 'watercolorColors' : 'watercolorBrushes'); return false; }
	try {
		if (key === 'pigment' && engine.isWaterSpecialtyPigment(value)) await _rapierWaterProAuthorize('pigments');
		if (key === 'pigment' && mix && state.waterMixing && _rapierWaterProAvailable()) { await _rapierWaterProAuthorize('pigments'); value = engine.mixWaterPigments(_rapierWaterState().pigment,value,.25); }
		if (key === 'paper' && engine.waterPaperById(value)?.pro) await _rapierWaterProAuthorize('papers');
		if (key === 'brush') {
			const water = _rapierWaterOwn().find(row => row.id === value)?.water;
			if (water && engine.isWaterSpecialtyPigment(water.pigment)) await _rapierWaterProAuthorize('pigments');
			if (water && engine.waterPaperById(water.paper)?.pro) await _rapierWaterProAuthorize('papers');
		}
		if (!state.open || state.session !== session || state.waterProChoice !== choice) return false;
		_rapierWaterSet(key, structuredClone(value)); return true;
	} catch (error) { _rapierWaterProError(error); return false; }
}
function _rapierWaterProPigmentsHTML() {
	if (!_rapierWaterProOffered()) return '';
	const engine = _rapierWaterEngine(), chosen = _rapierWaterState().pigment;
	return '<div class="rapier-draw-water-pigment-name"><span>Specialty pigments</span></div><div class="rapier-draw-palette">' +
		engine.WATER_SPECIALTY_PIGMENTS.map(pigment => '<button type="button" class="rapier-draw-swatch' + (_rapierWaterChoiceLocked('pigment', pigment.id) ? ' rapier-draw-swatch--locked' : '') + '" data-water-pigment="' + pigment.id + '" aria-label="' + _rapierDrawEscapeAttr(pigment.name) + '" data-tip="' + _rapierDrawEscapeAttr(pigment.name) + '" aria-pressed="' + (chosen === pigment.id) + '"><span style="background:' + pigment.colour + '"></span></button>').join('') +
		'</div><div class="rapier-draw-water-palette-actions">' + (_rapierWaterOwner()?.readPalettes ? '<button type="button" class="rapier-draw-chip" data-water-act="palettes">Palettes</button>' : '') + '<button type="button" class="rapier-draw-chip" data-water-act="mix" aria-pressed="' + !!_rapierDrawState.waterMixing + '">Mix</button><button type="button" class="rapier-draw-chip" data-water-act="find">Find mix</button></div>';
}
async function _rapierWaterProReadPalettes() { return []; }
async function _rapierWaterProChange(change) { return null; }
function _rapierWaterProName(value) { return null; }
function _rapierWaterProPalette(rows, id) { return null; }
function _rapierWaterProOrder(rows, id, position) { return null; }
function _rapierWaterProPosition(rows, id) { return null; }
function _rapierWaterProPaletteDialog({title,fields,prepare,commit,onKeep,secondaryActions = []}) { return null; }
function _rapierWaterProNewPalette() { return null; }
function _rapierWaterProKeepPigment() { return null; }
function _rapierWaterProEditPalette() { return null; }
function _rapierWaterProEditEntry() { return null; }
function _rapierWaterProPalettesRender(root) { if (root) root.replaceChildren(); }
async function _rapierWaterProSettle(current) { return null; }
function _rapierWaterProScene(recipe, {width: W, height: H}) {
	const ink = {x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity};
	for (const shape of recipe.shapes) { try { const b = _rapierDrawShapeBBoxIn(shape, recipe); ink.x0 = Math.min(ink.x0, b.minX); ink.y0 = Math.min(ink.y0, b.minY); ink.x1 = Math.max(ink.x1, b.maxX); ink.y1 = Math.max(ink.y1, b.maxY); } catch (_) {} }
	const box = recipe.frame || (Number.isFinite(ink.x0) ? {x: ink.x0, y: ink.y0, w: ink.x1 - ink.x0, h: ink.y1 - ink.y0} : _rapierDrawStartFrame(recipe));
	const [vx, vy, vw, vh] = [box.x, box.y, Math.max(1, box.w), Math.max(1, box.h)], pad = recipe.frame ? 0 : Math.max(vw, vh) * .08;
	const grow = Math.max((vw + 2 * pad) / W, (vh + 2 * pad) / H), view = {x: vx + (vw - W * grow) / 2, y: vy + (vh - H * grow) / 2, w: W * grow, h: H * grow}, s = 1 / grow;
	const at = ([x, y]) => [(x - view.x) * s, (y - view.y) * s];
	const render = async sub => {
		const text = _rapierPaintShowable(_rapierDrawBuildSVG(sub, _rapierDrawMeasuredView, true)).replace(/prefers-color-scheme:\s*dark/g, 'not all')
			.replace(/viewBox="[^"]*" width="[^"]*" height="[^"]*"/, 'viewBox="' + [view.x, view.y, view.w, view.h].map(_rapierDrawFmt).join(' ') + '" width="' + W + '" height="' + H + '"');
		const url = URL.createObjectURL(new Blob([text], {type: 'image/svg+xml'})), image = new Image();
		try { image.src = url; await image.decode(); return await createImageBitmap(image); } finally { URL.revokeObjectURL(url); }
	};
	const {background, ...bare} = recipe;
	const ground = async () => {
		const board = new OffscreenCanvas(W, H), context = board.getContext('2d');
		context.fillStyle = recipe.paper === 'black' ? '#000000' : '#ffffff'; context.fillRect(0, 0, W, H);
		if (background) context.drawImage(await render({...recipe, frame: view, shapes: []}), 0, 0);
		return board;
	};
	const steps = [];
	for (const shape of recipe.shapes) {
		const image = () => render({...bare, effect: undefined, shapes: [shape]}), replay = shape.paint?.mode === 'water' ? shape.paint.replay : null;
		let plays = false;
		if (replay) try { plays = !!globalThis.RapierDrawWaterVideo.waterVideoPlan(replay); } catch (_) {}
		if (plays) {
			const f = _rapierDrawShapePolygon(shape, recipe), [w, h] = shape.paint.px;
			if (f) { steps.push({kind: 'water', replay, image, matrix: [(f[1][0] - f[0][0]) / w * s, (f[1][1] - f[0][1]) / w * s, (f[3][0] - f[0][0]) / h * s, (f[3][1] - f[0][1]) / h * s, (f[0][0] - view.x) * s, (f[0][1] - view.y) * s]}); continue; }
		}
		const travel = _rapierDrawReplayTravel(shape, recipe);
		if (!travel) continue;
		if (shape.recognized === 'paint' || shape.recognized === 'text') {
			let box = null;
			try { box = _rapierDrawShapeBBoxIn(shape, recipe); } catch (_) {}
			if (!box) continue;
			const [x0, y0] = at([box.minX, box.minY]), [x1, y1] = at([box.maxX, box.maxY]);
			steps.push({kind: 'reveal', box: {x: x0, y: y0, w: x1 - x0, h: y1 - y0}, image});
		} else steps.push({kind: 'mark', line: travel.line.map(at), colour: _rapierDrawShapeInk(shape), width: Math.max(1, _rapierDrawStrokeHalf(shape, recipe) * 2 * s), image});
	}
	const waterClient = typeof _rapierDrawPaintClient === 'function' ? async () => {
		const client = await _rapierDrawPaintClient('human', 'water');
		return client && {request: (op, payload, signal) => client.request(op, payload, [], null, signal ? {signal} : undefined).catch(error => {
			if (error?.name !== 'AbortError' && !error?.recoverable && typeof _rapierDrawPaintRelease === 'function') _rapierDrawPaintRelease(client);
			throw error;
		})};
	} : null;
	return {steps, ground, final: () => render(recipe), ...(waterClient ? {waterClient} : {})};
}
function _rapierWaterProPlay(session) { return null; }
function _rapierWaterProRecipe(mix) { return null; }
async function _rapierWaterProFind() { return null; }
function _rapierWaterProToolsHTML(chip) {
	if (!_rapierWaterProOffered()) return '';
	const on = !!_rapierDrawState.waterValues;
	return (_rapierWaterOwner()?.shareVideo ? chip('act','video','Time-lapse',RAPIER_DRAW_ICONS.download,false) : '') +
		chip('act','values','Values',RAPIER_DRAW_ICON_WRAP('<circle cx="12" cy="12" r="8"/><path d="M12 4a8 8 0 0 0 0 16z" fill="currentColor"/>'),on).replace('<button ','<button aria-pressed="' + on + '" ');
}
async function _rapierWaterProVideo() { return null; }
async function _rapierWaterProAction(act,button) {
	if (!['palettes','mix','find','values','video','paletteBack','paletteNew','paletteKeep','paletteEdit','paletteEntryEdit','palettePick','palettePigment'].includes(act)) return false;
	_rapierWaterProLocked({video:'video', mix:'mixing', find:'mixing', values:'values'}[act] || 'palettes');
	return true;
}
function _rapierWaterProChanged() {
	const state = _rapierDrawState;
	if (!_rapierWaterProAvailable()) {
		_rapierWaterProCancelDialog();
		state.waterProChoice = (state.waterProChoice || 0) + 1; state.waterPalettePanel = false; state.waterPalettes = null; state.waterValues = false;
		const settings = state.waterSettings, engine = _rapierWaterEngine();
		if (settings && engine) {
			if (engine.isWaterSpecialtyPigment(settings.pigment) || !_rapierWaterCarried('pigment', settings.pigment) || !_rapierWaterProFree('pigment', settings.pigment)) settings.pigment = RAPIER_WATER_DEFAULT_PIGMENT;
			if (engine.waterPaperById(settings.paper)?.pro) settings.paper = 'cold-press';
			if (settings.tool === 'trace') settings.tool = 'brush';
			const own = _rapierWaterOwn().find(row => row.id === settings.brush);
			if (own && !_rapierWaterProBrushAvailable(own)) { settings.tipKey = null; _rapierWaterSet('brush',RAPIER_WATER_DEFAULT_BRUSH); }
			else if (!_rapierWaterCarried('brush', settings.brush) || !_rapierWaterProFree('brush', settings.brush)) _rapierWaterSet('brush',RAPIER_WATER_DEFAULT_BRUSH);
			else _rapierWaterSave();
		}
	}
	if (state.open) { _rapierWaterUpdate(); if (_rapierBgOpen()) _rapierBgSyncPanel(); }
	globalThis.RapierControls?.notify?.();
}
globalThis.addEventListener?.('rapier:pro-changed', _rapierWaterProChanged);
