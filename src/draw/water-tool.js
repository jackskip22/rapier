// SPDX-License-Identifier: AGPL-3.0-only
const RAPIER_WATER_DRY_ICON = RAPIER_DRAW_ICON_WRAP('<circle cx="12" cy="12" r="5"></circle><line x1="12" y1="1" x2="12" y2="3"></line><line x1="12" y1="21" x2="12" y2="23"></line><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"></line><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"></line><line x1="1" y1="12" x2="3" y2="12"></line><line x1="21" y1="12" x2="23" y2="12"></line><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"></line><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"></line>');
const RAPIER_WATER_FILL_ICON = RAPIER_DRAW_ICON_WRAP('<path d="M19 11l-8 -8l-8.6 8.6a2 2 0 0 0 0 2.8l5.2 5.2c.8 .8 2 .8 2.8 0l8.6 -8.6z"></path><path d="M5 2l5 5"></path><path d="M2 13h15"></path><path d="M22 20a2 2 0 0 1 -4 0c0 -1.1 2 -3 2 -3s2 1.9 2 3z"></path>');
const RAPIER_WATER_KEY = 'rapier:draw.water';
const RAPIER_WATER_DEFAULT_BRUSH = 'water/round', RAPIER_WATER_DEFAULT_PIGMENT = 'ultramarine';
const _rapierWaterPigmentsOrdered = rows => globalThis.RapierWatercolorOrder.watercolorOrdered(rows);
const _rapierWaterGlyphs = new Map(), _rapierWaterGlyphPending = new Set();
let _rapierWaterGlyphWork = Promise.resolve();
function _rapierWaterEngine() { return globalThis.RapierDrawWater; }
function _rapierWaterSession() { return globalThis.RapierDrawAgentPaint.waterSession(_rapierDrawState.session); }
function _rapierWaterPointerPressure(event, inputKind) {
	if(inputKind!=='pen')return .45;
	return Number.isFinite(event.pressure) && event.pressure>0 ? Math.min(1,event.pressure) : Math.pow(.5,1/.8);
}
function _rapierWaterOwn() {
	if (_rapierDrawState.waterBrushes) return _rapierDrawState.waterBrushes;
	let raw=[]; try { raw=JSON.parse(localStorage.getItem(RAPIER_WATER_KEY + '.brushes') || '[]'); } catch (_) {}
	return _rapierDrawState.waterBrushes = (Array.isArray(raw) ? raw : []).flatMap(row => {
		const water = _rapierWaterEngine().admitWaterBrush(row?.water);
		return water && typeof row.name === 'string' ? [{id:water.brush,name:row.name,water}] : [];
	});
}
function _rapierWaterState() {
	if (_rapierDrawState.waterSettings) return _rapierDrawState.waterSettings;
	let raw = {}; try { raw = JSON.parse(localStorage.getItem(RAPIER_WATER_KEY) || '{}') || {}; } catch (_) {}
	const engine = _rapierWaterEngine(), own = _rapierWaterOwn().find(row => row.id === raw.brush && _rapierWaterProBrushAvailable(row)), brush = engine.WATER_BRUSHES.find(row => row.id === raw.brush && (typeof _rapierWaterCarried !== 'function' || _rapierWaterCarried('brush', row.id)) && _rapierWaterProFree('brush', row.id)) || own?.water || engine.waterBrushById(RAPIER_WATER_DEFAULT_BRUSH);
	return _rapierDrawState.waterSettings = {brush: own?.id || brush.id, tool: 'brush', pigment: engine.admitWaterPigment(raw.pigment) && (!engine.isWaterSpecialtyPigment(raw.pigment) || _rapierWaterProAvailable()) && (typeof _rapierWaterCarried !== 'function' || _rapierWaterCarried('pigment', raw.pigment)) && _rapierWaterProFree('pigment', raw.pigment) ? structuredClone(raw.pigment) : RAPIER_WATER_DEFAULT_PIGMENT,
		paper: engine.waterPaperById(raw.paper) && (!engine.waterPaperById(raw.paper).pro || _rapierWaterProAvailable()) ? raw.paper : 'cold-press', size: Number.isFinite(raw.size) ? engine.waterHandSize(raw.size) : brush.size,
		water: Number.isFinite(raw.water) ? _rapierDrawClamp(raw.water, 0, 1) : brush.water, load: Number.isFinite(raw.load) ? _rapierDrawClamp(raw.load, 0, 1) : brush.load,
		flow: Number.isFinite(raw.flow) ? _rapierDrawClamp(raw.flow, 0, 1) : .45, bleed: Number.isFinite(raw.bleed) ? _rapierDrawClamp(raw.bleed, 0, 1) : .5,
		edge: Number.isFinite(raw.edge) ? _rapierDrawClamp(raw.edge, 0, 1) : .5, granulation: Number.isFinite(raw.granulation) ? _rapierDrawClamp(raw.granulation, 0, 1) : .45,
		dry: Number.isFinite(raw.dry) ? _rapierDrawClamp(raw.dry, 0, 1) : .4,
		strength: raw.strength === 'light' ? 'light' : 'firm', angle: Number.isFinite(raw.angle) ? _rapierDrawClamp(Math.round(raw.angle), 0, 179) : brush.angle, follow: typeof raw.follow === 'boolean' ? raw.follow : brush.follow,
		text: '', textSize: 48, letterSet: 'water-hand', tip: own?.water.tip || null, tipKey: own?.id || null, tipName: own?.name || '', sampling: false};
}
function _rapierWaterReset() {
	const state = _rapierDrawState; state.waterSettings = null; state.waterPanel = null; state.waterAction = null;
	const latest = state.recipe?.shapes.slice().reverse().find(shape => shape.paint?.mode === 'water');
	const paper = state.recipe?.background?.kind === 'paper' ? state.recipe.background.paper : latest?.paint.paper;
	if (paper && (!_rapierWaterEngine().waterPaperById(paper)?.pro || _rapierWaterProAvailable())) _rapierWaterState().paper = paper;
	if (latest && !state.recipe.background) state.waterPaperDeclined = state.session;
	state.waterPalettePanel = false;
}
function _rapierWaterSave() {
	const value = _rapierWaterState(), kept = {};
	for (const key of ['brush','pigment','paper','size','water','load','strength','angle','follow','flow','bleed','edge','granulation','dry']) if (typeof value[key] !== 'object') kept[key] = value[key];
	if (typeof value.pigment === 'object') kept.pigment = _rapierWaterEngine().admitWaterPigment(value.pigment);
	try { localStorage.setItem(RAPIER_WATER_KEY, JSON.stringify(kept)); } catch (_) {}
}
function _rapierWaterSet(key, value) {
	if ((key === 'pigment' || key === 'brush') && typeof _rapierWaterCarried === 'function' && !_rapierWaterCarried(key, value)) { _rapierWaterMoreInRapier(); return; }
	const settings = _rapierWaterState();
	if (key === 'size') value = _rapierWaterEngine().waterHandSize(value);
	settings[key] = value;
	if (key === 'pigment') {
		const ink = _rapierWaterEngine().waterPigmentColour(value);
		if (ink) {
			if (typeof _rapierPaintHeadClear === 'function') _rapierPaintHeadClear(false);
			_rapierDrawState.ink = ink;
			_rapierDrawState.inkChosen = true;
			if (typeof _rapierDrawUpdateInkBtn === 'function') _rapierDrawUpdateInkBtn(false);
		}
	}
	if (key === 'brush') {
		const brush = _rapierWaterEngine().WATER_BRUSHES.find(row => row.id === value);
		if (brush) { settings.size = _rapierWaterEngine().waterHandSize(brush.size); settings.angle = brush.angle; settings.follow = brush.follow; settings.tip = null; settings.tipKey = null; settings.tipName = ''; }
		const own = _rapierWaterOwn().find(row => row.id === value); if (own) { Object.assign(settings, own.water); settings.size = _rapierWaterEngine().waterHandSize(settings.size); settings.tipName=own.name; settings.tipKey=own.id; settings.strength=own.water.firm ? 'firm' : 'light'; }
		settings.tool = 'brush'; settings.sampling = false;
	}
	const background = _rapierDrawState.recipe?.background;
	if (key === 'paper' && background?.kind === 'paper' && background.paper !== value && typeof _rapierBgCommit === 'function') _rapierBgCommit({...background, paper: value});
	_rapierWaterSave(); _rapierWaterUpdate();
}
function _rapierWaterToggleFirmness() { _rapierWaterSet('strength', _rapierWaterState().strength === 'light' ? 'firm' : 'light'); }
function _rapierWaterStrength(id) {
	const engine = _rapierWaterEngine(), stop = engine.WATER_STRENGTHS.find(row => row.id === id); if (!stop) return;
	const settings = _rapierWaterState(); settings.load = stop.load; settings.water = stop.water;
	_rapierWaterSave(); _rapierWaterUpdate();
}
function _rapierWaterPaperDefault(anyTool = false) {
	const state = _rapierDrawState;
	if (!state.recipe || state.recipe.background || state.waterPaperDeclined === state.session || !anyTool && _rapierDrawTool() !== 'water') return null;
	return {kind: 'paper', paper: _rapierWaterState().paper, strength: 1};
}
function _rapierWaterPaperFrame(x, y, height, scale) {
	const water = _rapierWaterEngine(), background = _rapierDrawState.recipe?.background;
	const [ox, oy] = background?.kind === 'paper' && background.origin ? background.origin : [0, 0];
	return {paperScale: water.WATER_PAPER_UNITS / scale, paperOrigin: [Math.round(x - ox * scale), Math.round(-height - (y - oy * scale))], paperSeed: water.WATER_PAPER_SEED};
}
function _rapierWaterAdoptPaper() {
	const paper = _rapierWaterPaperDefault(true);
	if (paper) _rapierDrawState.recipe.background = paper;
}
function _rapierWaterFollowPaper(paper) {
	const settings = _rapierWaterState();
	if (settings.paper === paper) return;
	settings.paper = paper; _rapierWaterSave(); _rapierWaterUpdate();
}
function _rapierWaterDefinition(settings = _rapierWaterState()) {
	return _rapierWaterEngine().waterBrushDefinition(settings.brush, {tool: ['water','lift','pen'].includes(settings.tool) ? settings.tool : 'brush',
		size: _rapierWaterEngine().waterHandSize(settings.size), pigment: structuredClone(settings.pigment), paper: settings.paper, water: settings.water, load: settings.load,
		flow: settings.flow, bleed: settings.bleed, edge: settings.edge, granulation: settings.granulation, dry: settings.dry,
		firm: settings.strength !== 'light', light: 1, angle: settings.angle, follow: settings.follow,
		...(settings.tip ? {tip: structuredClone(settings.tip)} : {}), ...(settings.erase ? {erase: true} : {})});
}
function _rapierWaterInteractiveSettings(settings = _rapierWaterState()) {
	const water = structuredClone(settings), controls = _rapierWaterEngine().WATER_CONTROLS;
	if (typeof _rapierDrawNativeChrome !== 'function' || !_rapierDrawNativeChrome()) {
		for (const key of ['flow','bleed','edge','granulation','dry']) water[key] = controls[key].default;
	}
	return water;
}
function _rapierWaterAdmitSettings(erasing = false) {
	const water = _rapierWaterInteractiveSettings();
	if (erasing) { water.tool = 'lift'; water.erase = true; water.brush = 'water/round'; water.tip = null; water.follow = false; water.strength = 'firm'; water.paper = _rapierPaintTarget('water')?.paint?.paper || water.paper; }
	const definition = _rapierWaterDefinition(water), base = definition.settings[3].base;
	return {mode: 'water', brushId: water.brush, definition, water, color: [0,0,0], radiusOffset: erasing ? Math.log(Math.max(2, _rapierDrawEraseRadius() * RAPIER_PAINT_GRAIN)) - base : 0,
		strength: water.strength, touch: water.strength === 'light' ? 1 : 0, lift: 1, seed: (Math.random() * 0x3fffffff) | 0, erasing,
		held: water.follow ? null : water.angle, clear: erasing};
}
function _rapierWaterToolbarHTML() {
	return [{act: 'waterBrushes', label: 'brush', icon: 'brush'}, {act: 'waterLoad', label: 'water', icon: 'water'}, {act: 'waterPigments', label: 'pigment', icon: ''}, {act: 'waterTools', label: 'tool', icon: 'tool'}].map(({act, label: word, icon}) =>
		'<button type="button" class="rapier-draw-btn rapier-draw-btn--icon" data-draw-setting="' + act + '" data-draw-act="' + act + '" aria-label="' + word + '" data-tip="' + word + '" aria-expanded="false">' +
		(icon ? RAPIER_DRAW_ICONS[icon] : '<span class="rapier-draw-ink-dot" data-water-pigment-dot></span>') + '<span class="rapier-draw-btn-name">' + word + '</span></button>').join('');
}

function _rapierWaterPanelsHTML() {
	return '<div class="rapier-draw-brushes rapier-draw-water-brushes" data-draw-panel="waterBrushes" role="group" aria-label="Watercolor brushes" hidden></div>' +
		'<div class="rapier-draw-brushes rapier-draw-water-tools" data-draw-panel="waterTools" role="group" aria-label="Watercolor tools" hidden></div>' +
		'<div class="rapier-draw-brushes rapier-draw-water-paper" data-draw-panel="waterPaper" role="group" aria-label="Paper" hidden></div>' +
		'<div class="rapier-draw-colours rapier-draw-water-pigments" data-draw-panel="waterPigments" role="group" aria-label="Pigments" hidden></div>' +
		'<div class="rapier-draw-dip rapier-draw-water-load" data-draw-panel="waterLoad" role="group" aria-label="Water and pigment load" hidden>' +
		'<div class="rapier-draw-dip-firmness"><span>Strength</span><div class="rapier-draw-dip-firmness-choices" role="radiogroup" aria-label="Strength">' + _rapierWaterEngine().WATER_STRENGTHS.map(stop =>
			'<button type="button" class="rapier-draw-chip" role="radio" data-water-mix="' + stop.id + '" aria-checked="false" tabindex="-1">' + stop.name + '</button>').join('') + '</div></div>' +
		'</div>' +
		'<input type="file" data-water-tip-input aria-label="Import watercolor brush" accept="image/png,image/jpeg,image/webp,application/json,.json" hidden>' +
		'<div class="rapier-draw-water-lock" data-water-lock role="status" hidden>' + RAPIER_DRAW_ICONS.lock + '<span data-water-lock-name></span>' +
		'<button type="button" class="rapier-draw-water-lock-offer" data-water-lock-offer></button></div>';
}
function _rapierWaterLockName(key, id) {
	const engine = _rapierWaterEngine();
	if (key === 'pigment') return engine.waterPigmentById(id)?.name || (typeof _rapierWaterAllPigments === 'function' ? _rapierWaterAllPigments().find(row => row.id === id)?.name : '') || '';
	const brushes = typeof _rapierWaterAllBrushes === 'function' ? _rapierWaterAllBrushes() : engine.WATER_BRUSHES;
	return (brushes.find(row => row.id === id) || _rapierWaterOwn().find(row => row.id === id))?.name || '';
}
function _rapierWaterLockShow(key, id, panel) {
	if (_rapierWaterWebSite()) { _rapierWaterLockHide(); _rapierWaterMoreInApps(); return; } _rapierDrawState.waterLock = {key, id, panel}; _rapierWaterLockSync(); }
function _rapierWaterLockHide() { if (_rapierDrawState.waterLock) { _rapierDrawState.waterLock = null; _rapierWaterLockSync(); } }
function _rapierWaterLockSync() {
	const state = _rapierDrawState, strip = state.surface?.querySelector('[data-water-lock]');
	if (!strip) return;
	const lock = state.waterLock, row = lock && state.surface.querySelector('[data-draw-panel="' + lock.panel + '"]');
	if (lock && (!row || row.hidden || state.waterPanel !== lock.panel || _rapierDrawTool() !== 'water' || !_rapierWaterChoiceLocked(lock.key, lock.id))) state.waterLock = null;
	if (!state.waterLock) { strip.hidden = true; return; }
	strip.querySelector('[data-water-lock-name]').textContent = _rapierWaterLockName(lock.key, lock.id);
	strip.querySelector('[data-water-lock-offer]').textContent = 'Unlock with ' + (_rapierWatercolorApp() ? 'Watercolor' : 'Rapier') + ' Pro';
	strip.hidden = false;
}
function _rapierWaterLockOffer() {
	if (_rapierWaterWebSite()) { _rapierWaterLockHide(); _rapierWaterMoreInApps(); return; }
	const lock = _rapierDrawState.waterLock;
	if (!lock || _rapierDrawState.finishing) return;
	if (_rapierWatercolorDemo()) _rapierWatercolorProOffer();
	else _rapierWaterProLocked(lock.key === 'pigment' ? 'watercolorColors' : 'watercolorBrushes');
}
function _rapierWaterOpen(panel, force = null) {
	const state = _rapierDrawState, row = state.surface?.querySelector('[data-draw-panel="' + panel + '"]');
	if (!row || state.finishing) return;
	const open = force ?? row.hidden; _rapierDrawCloseSettingPanels(open ? panel : ''); state.waterPanel = open ? panel : null;
	row.hidden = !open; state.surface.querySelector('[data-draw-act="' + panel + '"]')?.setAttribute('aria-expanded', String(open));
	_rapierWaterUpdate();
}
function _rapierWaterIcon(tool) {
	if (tool === 'brush') return RAPIER_DRAW_ICONS.brush;
	if (tool === 'water') return RAPIER_PAINT_ICON_WATER;
	if (tool === 'lift') return RAPIER_DRAW_ICONS.erase;
	if (tool === 'pen') return RAPIER_DRAW_ICONS.pen;
	if (tool === 'trace') return RAPIER_DRAW_ICONS.pen;
	if (tool === 'text') return RAPIER_DRAW_ICONS.type;
	if (tool === 'fill') return RAPIER_WATER_FILL_ICON;
	return RAPIER_WATER_DRY_ICON;
}
function _rapierWaterPigmentColour() {
	const pigment = _rapierWaterState().pigment;
	return _rapierWaterEngine().waterPigmentColour(pigment);
}
function _rapierWaterUpdate() {
	const state = _rapierDrawState, surface = state.surface;
	const focused = document.activeElement, focusPanel = focused?.closest('[data-draw-panel]');
	const focusKey = focusPanel?.dataset.drawPanel.startsWith('water') && focused.matches('button') &&
		['data-water-brush','data-water-tool','data-water-paper','data-water-pigment','data-water-act','data-water-firmness','data-draw-paint-head'].find(key => focused.hasAttribute(key));
	const focusValue = focusKey ? focused.getAttribute(focusKey) : '';
	if (typeof _rapierDrawBackgroundSync === 'function') _rapierDrawBackgroundSync();
	surface?.classList.toggle('rapier-draw-values', !!state.waterValues && _rapierDrawTool() === 'water' && _rapierWaterProAvailable());
	globalThis.RapierControls?.notify?.();
	if (!surface || _rapierDrawTool() !== 'water') { _rapierWaterLockSync(); return; }
	_rapierPaintSyncSet();
	const settings = _rapierWaterState(), engine = _rapierWaterEngine(), panel = state.waterPanel;
	const toolButton = surface.querySelector('[data-draw-act="waterTools"]');
	if (toolButton && toolButton.dataset.waterShown !== settings.tool) {
		toolButton.innerHTML = RAPIER_DRAW_ICONS.tool + '<span class="rapier-draw-btn-name">tool</span>';
		toolButton.dataset.waterShown = settings.tool; toolButton.setAttribute('aria-label','Tool: ' + (globalThis.RapierWords?.say(settings.tool) ?? settings.tool));
	}
	const sizeButton = surface.querySelector('[data-draw-act="nib"]'); if (sizeButton) { sizeButton.querySelector('.rapier-draw-btn-name').textContent = 'size'; sizeButton.setAttribute('aria-label','size'); sizeButton.dataset.tip = 'size'; }
	const dot = surface.querySelector('[data-water-pigment-dot]'); if (dot) dot.style.backgroundColor = _rapierWaterPigmentColour();
	for (const name of ['waterBrushes','waterTools','waterPigments','waterLoad','waterPaper']) {
		const row = surface.querySelector('[data-draw-panel="' + name + '"]'); if (row) row.hidden = panel !== name;
		surface.querySelector('[data-draw-act="' + name + '"]')?.setAttribute('aria-expanded', String(panel === name));
	}
	const chip = (key, value, word, icon, chosen, locked = false) => '<button type="button" class="rapier-draw-chip ' + (key === 'act' ? 'rapier-draw-chip--icon' : 'rapier-draw-chip--glyph rapier-draw-chip--paint') + (chosen ? ' rapier-draw-chip--active' : '') + (locked ? ' rapier-draw-chip--locked' : '') + '" data-water-' + key + '="' + _rapierDrawEscapeAttr(value) + '"' + (key === 'act' ? '' : ' aria-pressed="' + chosen + '"') + ' aria-label="' + _rapierDrawEscapeAttr(word) + '">' + icon + '<span class="rapier-draw-chip-name">' + _rapierDrawEscapeAttr(word) + '</span></button>';
	if (panel === 'waterBrushes') {
		const row = surface.querySelector('.rapier-draw-water-brushes'), scroll = row.scrollLeft, firm = settings.strength !== 'light';
		row.innerHTML = '<button type="button" class="rapier-draw-chip rapier-draw-chip--icon" data-water-firmness aria-pressed="' + !firm + '" aria-label="Brush firmness: ' + (firm ? 'Firm' : 'Light') + '">' +
			(firm ? RAPIER_PAINT_ICON_GAUGE_FIRM : RAPIER_PAINT_ICON_GAUGE_LIGHT) + '<span class="rapier-draw-chip-name">' + (firm ? 'Firm' : 'Light') + '</span></button>' + _rapierPaintHeadChipHTML() + globalThis.RapierWatercolorOrder.watercolorBrushesOrdered(typeof _rapierWaterAllBrushes === 'function' ? _rapierWaterAllBrushes() : engine.WATER_BRUSHES).map(brush => {
			const src = _rapierWaterGlyph(brush.id), art = src ? '<img class="rapier-draw-glyph rapier-draw-glyph--paint" alt="" src="' + src + '">' : '<span class="rapier-draw-glyph"></span>';
			return chip('brush',brush.id,brush.name,art,settings.tool === 'brush' && settings.brush === brush.id && !settings.tip,_rapierWaterChoiceLocked('brush',brush.id));
		}).join('') + _rapierWaterOwn().filter(_rapierWaterProBrushAvailable).map(own => chip('brush',own.id,own.name,(src => src ? '<img class="rapier-draw-glyph rapier-draw-glyph--paint" alt="" src="' + src + '">' : RAPIER_DRAW_ICONS.image)(_rapierWaterGlyph(own.id,true)),settings.tool === 'brush' && settings.brush === own.id)).join('') +
			chip('act','paper','Paper',RAPIER_DRAW_ICONS.canvas,false) + chip('act','add','Add',RAPIER_DRAW_ICONS.upload,false) + chip('act','save','Save',RAPIER_DRAW_ICONS.download,false) + (settings.tip ? chip('act','remove','Remove',RAPIER_DRAW_ICONS.trash,false) : '');
		row.scrollLeft = scroll;
	} else if (panel === 'waterTools') {
		const demo = _rapierWatercolorDemo();
		surface.querySelector('.rapier-draw-water-tools').innerHTML = engine.WATER_TOOLS.filter(tool => tool.id !== 'brush' && tool.id !== 'dry' && (tool.id !== 'trace' || _rapierWaterProOffered())).map(tool => chip('tool',tool.id || tool.tool || tool.kind,tool.name,_rapierWaterIcon(tool.id || tool.tool || tool.kind),settings.tool === (tool.id || tool.tool || tool.kind),demo)).join('') + _rapierWaterProToolsHTML(chip);
	} else if (panel === 'waterPaper') {
		surface.querySelector('.rapier-draw-water-paper').innerHTML = [...engine.WATER_PAPERS, ...((_rapierWaterProAvailable() || _rapierWaterWebSite()) ? engine.WATER_PRO_PAPERS : [])].filter(paper => _rapierWaterCarried('paper', paper.id)).map(paper => chip('paper',paper.id,paper.name,RAPIER_DRAW_ICONS.canvas,settings.paper === paper.id,!_rapierWaterProFree('paper',paper.id))).join('');
	} else if (panel === 'waterPigments') {
		const selected = engine.waterPigmentById(settings.pigment), row = surface.querySelector('.rapier-draw-water-pigments');
		if (state.waterPalettePanel && _rapierWaterProAvailable()) _rapierWaterProPalettesRender(row);
		else row.innerHTML = '<div class="rapier-draw-water-pigment-name"><span>' + _rapierDrawEscapeAttr(selected?.name || 'Mixed pigment') + '</span><button type="button" class="rapier-draw-swatch rapier-draw-swatch--dropper" data-water-act="sample" aria-label="Pick pigment from the painting" aria-pressed="' + settings.sampling + '">' + RAPIER_DRAW_ICONS.dropper + '</button></div><div class="rapier-draw-palette">' + _rapierWaterPigmentsOrdered(typeof _rapierWaterAllPigments === 'function' ? _rapierWaterAllPigments() : engine.WATER_PIGMENTS).map(pigment => '<button type="button" class="rapier-draw-swatch' + (_rapierWaterChoiceLocked('pigment',pigment.id) ? ' rapier-draw-swatch--locked' : '') + '" data-water-pigment="' + pigment.id + '" aria-label="' + _rapierDrawEscapeAttr(pigment.name) + '" data-tip="' + _rapierDrawEscapeAttr(pigment.name) + '" aria-pressed="' + (settings.pigment === pigment.id) + '"><span style="background:' + pigment.colour + '"></span></button>').join('') + '</div>' + _rapierWaterProPigmentsHTML();
	}
	const stop = engine.waterStrengthOf(settings.load, settings.water), stops = [...surface.querySelectorAll('[data-water-mix]')];
	for (const button of stops) { const on = button.dataset.waterMix === stop?.id; button.setAttribute('aria-checked', String(on)); button.tabIndex = on || (!stop && button === stops[0]) ? 0 : -1; }
	if (focusKey && (!focused.isConnected || !_rapierDrawChoiceAvailable(focused))) {
		const row = surface.querySelector('[data-draw-panel="' + focusPanel.dataset.drawPanel + '"]');
		const choice = row?.querySelector('[' + focusKey + '="' + CSS.escape(focusValue) + '"]');
		const trigger = surface.querySelector('[data-draw-act="' + (focusPanel.dataset.drawPanel === 'waterPaper' ? 'waterBrushes' : focusPanel.dataset.drawPanel) + '"]');
		(choice && _rapierDrawChoiceAvailable(choice) ? choice : trigger || state.svgRoot).focus({preventScroll: true});
	}
	_rapierWaterLockSync();
}
function _rapierWaterGlyphDefinition(id, custom, settings = _rapierWaterState()) {
	const preset = _rapierWaterEngine().WATER_BRUSHES.find(row => row.id === id), own = custom && _rapierWaterOwn().find(row => row.id === id);
	return _rapierWaterDefinition(_rapierWaterInteractiveSettings({...settings,...(own ? own.water : preset),pigment:settings.pigment,paper:settings.paper,brush:id,tool:'brush',tip:own ? own.water.tip : null}));
}
function _rapierWaterGlyph(id, custom = false) {
	if (!custom && !_rapierWaterEngine().waterBrushById(id)) return globalThis.RapierWatercolorControls?.waterBrushPreview?.(id) || '';
	const definition = _rapierWaterGlyphDefinition(id,custom), key = JSON.stringify(definition.water);
	const cached = _rapierWaterGlyphs.get(id);
	if (cached?.key === key) return cached.url;
	if (_rapierWaterGlyphPending.has(key)) return '';
	_rapierWaterGlyphPending.add(key);
	_rapierWaterGlyphWork = _rapierWaterGlyphWork.then(async () => {
		let url = '';
		try {
			await new Promise(resolve => typeof requestIdleCallback === 'function' ? requestIdleCallback(resolve) : setTimeout(resolve,0));
			if (!_rapierDrawState.open || _rapierDrawState.waterPanel !== 'waterBrushes' || key !== JSON.stringify(_rapierWaterGlyphDefinition(id,custom).water)) return;
			const client = await _rapierDrawPaintClient('preview','water');
			const {pixels} = await client.request('preview',{width:96,height:60,definition});
			const canvas = document.createElement('canvas'); canvas.width = pixels.width; canvas.height = pixels.height;
			canvas.getContext('2d').putImageData(new ImageData(pixels.data,pixels.width,pixels.height),0,0); url = canvas.toDataURL('image/png');
		} catch (_) {}
		finally { _rapierWaterGlyphPending.delete(key); }
		if (url) _rapierWaterGlyphs.set(id,{key,url});
		if (url && _rapierDrawState.waterPanel === 'waterBrushes' && key === JSON.stringify(_rapierWaterGlyphDefinition(id,custom).water)) {
			for (const button of _rapierDrawState.surface.querySelectorAll('[data-water-brush]')) if (button.dataset.waterBrush === id) {
				const prior = button.querySelector('.rapier-draw-glyph,svg'), art = document.createElement('img');
				art.className = 'rapier-draw-glyph rapier-draw-glyph--paint'; art.alt = ''; art.src = url;
				if (prior) prior.replaceWith(art); else button.prepend(art);
			}
		}
	}).catch(() => { _rapierWaterGlyphPending.delete(key); });
	return '';
}
function _rapierWaterBind(surface) {
	for (const row of surface.querySelectorAll('.rapier-draw-water-brushes,.rapier-draw-water-tools,.rapier-draw-water-paper,.rapier-draw-water-pigments,.rapier-draw-water-load')) {
		_rapierDrawBindTap(row, async event => {
			if (_rapierDrawState.finishing) return;
			const button = event.target.closest('button'); if (!button) return;
			const lockKey = button.dataset.waterPigment != null ? 'pigment' : button.dataset.waterBrush != null ? 'brush' : '';
			if (lockKey && !_rapierWaterCarried(lockKey, button.dataset[lockKey === 'pigment' ? 'waterPigment' : 'waterBrush'])) {
				_rapierWaterLockHide(); _rapierWaterMoreInRapier(); return;
			}
			if (lockKey && _rapierWaterChoiceLocked(lockKey, button.dataset[lockKey === 'pigment' ? 'waterPigment' : 'waterBrush'])) {
				_rapierWaterLockShow(lockKey, button.dataset[lockKey === 'pigment' ? 'waterPigment' : 'waterBrush'], row.dataset.drawPanel); return;
			}
			_rapierWaterLockHide();
			if (_rapierWatercolorDemo() && !_rapierWatercolorFreeChoice(button)) { _rapierWatercolorProOffer(); return; }
			if (button.hasAttribute('data-draw-paint-head')) { _rapierPaintAngleOpen(true); return; }
			if (button.hasAttribute('data-water-firmness')) { _rapierWaterToggleFirmness(); return; }
			if (button.dataset.waterMix) { _rapierWaterStrength(button.dataset.waterMix); return; }
			for (const key of ['brush','paper','pigment']) if (button.dataset['water' + key[0].toUpperCase() + key.slice(1)] != null) {
				await _rapierWaterProChoose(key, button.dataset['water' + key[0].toUpperCase() + key.slice(1)]); return;
			}
			const tool = button.dataset.waterTool, act = button.dataset.waterAct;
			if (act && await _rapierWaterProAction(act, button)) return;
			if (tool) {
				if (tool === 'trace' && _rapierWaterProLocked('trace')) return;
				if (tool === 'dry') { void _rapierWaterRunAction({kind:'dry'}); return; }
				if (tool === 'text') { _rapierWaterTextDialog(); return; }
				_rapierWaterSet('tool',tool); _rapierWaterState().sampling = false; _rapierDrawCloseSettingPanels(); return;
			}
			if (act === 'paper') _rapierWaterOpen('waterPaper');
			else if (act === 'sample') { _rapierWaterState().sampling = true; _rapierDrawCloseSettingPanels(); }
			else if (act === 'add') { const input = surface.querySelector('[data-water-tip-input]'); input.value = ''; input.click(); }
			else if (act === 'save') _rapierWaterSaveBrush();
			else if (act === 'remove') {
				const rows = _rapierWaterOwn().filter(row=>row.id!==_rapierWaterState().brush); _rapierDrawState.waterBrushes=rows;
				try { localStorage.setItem(RAPIER_WATER_KEY+'.brushes',JSON.stringify(rows)); } catch (_) {}
				_rapierWaterSet('brush',RAPIER_WATER_DEFAULT_BRUSH);
				globalThis.RapierControls?.notify?.();
			}
		});
	}
	_rapierDrawBindTap(surface.querySelector('[data-water-lock]'), event => { if (event.target.closest('[data-water-lock-offer]')) _rapierWaterLockOffer(); });
	surface.querySelector('[data-water-tip-input]').addEventListener('change', event => { const file = event.target.files?.[0]; event.target.value = ''; if (file) void _rapierWaterAddBrush(file); });
}
function _rapierWaterTextDialog() {
	if (typeof _rapierDrawNativeChrome === 'function' && _rapierDrawNativeChrome()) {
		globalThis.RapierControls?.requestNativeBrushText?.();
		return;
	}
	const settings = _rapierWaterState();
	_openFieldDialog({title:'Brush text',fields:[{label:'Words',value:settings.text},{label:'Size',value:String(settings.textSize)}],okLabel:'Place',prepare:([text,size]) => {
		const n = Number(size); if (!text || !Number.isFinite(n) || n < 4 || n > 512) throw new Error('Enter words and a size from 4 to 512.');
		globalThis.RapierDrawWaterPaths.waterTextPaths(text,{size:n,set:settings.letterSet}); return {text,size:n};
	},onOk:(_,value) => { settings.text = value.text; settings.textSize = value.size; settings.tool = 'text'; settings.sampling = false; _rapierDrawCloseSettingPanels(); }});
}
function _rapierWaterActionWanted() { const settings = _rapierWaterState(); return settings.sampling || ['fill','trace','text'].includes(settings.tool); }
async function _rapierWaterLayer(material = true) {
	const state = _rapierDrawState, session = state.session;
	const current = () => { if (!state.open || state.session !== session) throw Object.assign(new Error('Drawing changed. Try again.'),{name:'AbortError'}); };
	current();
	await _rapierPaintStartPainter('water');
	current();
	if (_rapierPaintLayerValid(material)) return state.paintLayer;
	const target = _rapierPaintTarget();
	if (target) { _rapierPaintRehydrateFor(target, null, material); if (state.paintRehydrateTask) await state.paintRehydrateTask; }
	current();
	if (_rapierPaintLayerValid(material)) return state.paintLayer;
	if (target?.paint?.mode === 'water') throw new Error('Couldn’t reopen this layer. Painting unchanged.');
	await _rapierPaintCloseLayer(); current();
	let scale = _rapierPaintLayerScale();
	const nominal = _rapierPaintStageUnion(state.recipe);
	while (scale > 1 && nominal.w * nominal.h * scale * scale > RAPIER_WATER_SHEET_PIXELS) scale--;
	if (Math.round(nominal.w * scale) * Math.round(nominal.h * scale) > RAPIER_WATER_SHEET_PIXELS) throw new Error('Canvas too large for this.');
	return _rapierPaintOpenLayer(scale,null,nominal,null,'water');
}
function _rapierWaterToLayer(point, layer) {
	if (layer.frame) {
		const f=layer.frame, dx=point[0]-f.c0[0], dy=point[1]-f.c0[1], det=f.eux*f.evy-f.evx*f.euy;
		return [((dx*f.evy-dy*f.evx)/det+f.pad)/layer.scale,((dy*f.eux-dx*f.euy)/det+f.pad)/layer.scale,...point.slice(2)];
	}
	return [point[0]-(layer.origin?.[0]||0),point[1]-(layer.origin?.[1]||0),...point.slice(2)];
}
async function _rapierWaterActionAt(event, gesture) {
	const state = _rapierDrawState, session = state.session, selected = _rapierWaterState(), settings = _rapierWaterInteractiveSettings(selected), point = _rapierDrawSurfacePoint(event);
	if (settings.sampling) {
		try { const layer = await _rapierWaterLayer(), p = _rapierWaterToLayer(point,layer), sample = await layer.surface.samplePigment(p[0],p[1]);
			if (!state.open || state.session !== session || _rapierDrawTool() !== 'water' || state.waterSettings !== selected || !selected.sampling) return;
			if (!sample || !sample.coefficients?.some(value => value !== 0)) { showToast('No paint here to pick.', 'info'); return; }
			const pigment = {coefficients:sample.coefficients,granulation:sample.granulation,staining:sample.staining,...(sample.source ? {source:sample.source} : {}),...(sample.finish ? {finish:sample.finish} : {})};
			if (!await _rapierWaterProChoose('pigment',pigment)) return;
			_rapierWaterState().sampling = false; _rapierWaterUpdate();
		} catch (error) { if (state.open && state.session === session && error.name !== 'AbortError' && !_rapierDrawWaterUnavailable(error)) showToast(_rapierErrorWords(error, 'That didn’t work. Try again.'),'error'); }
		return;
	}
	try {
		const controls = {size:_rapierWaterEngine().waterHandSize(settings.size),water:settings.water,load:settings.load,firm:settings.strength !== 'light',light:1,angle:settings.angle,follow:settings.follow,flow:settings.flow,bleed:settings.bleed,edge:settings.edge,granulation:settings.granulation,dry:settings.dry};
		const action = {seed:(Math.random()*0x3fffffff)|0,pigment:settings.pigment,paper:settings.paper,brush:settings.brush,controls};
		if (settings.tool === 'fill') Object.assign(action,{kind:'fill',at:point.slice(0,2),tolerance:.25});
		else {
			let captured;
			if (settings.tool === 'trace') { const shape = _rapierDrawShapeById(gesture.downId || _rapierDrawHitShape(point,_rapierDrawHitSlop())); if (!shape) throw new Error('Tap a shape to trace it.'); captured = globalThis.RapierDrawWaterPaths.waterTracePaths(shape,_rapierDrawState.recipe); }
			else { if (!settings.text) { _rapierWaterTextDialog(); return; } captured = globalThis.RapierDrawWaterPaths.waterTextPaths(settings.text,{x:point[0],y:point[1],size:settings.textSize,set:settings.letterSet}); }
			Object.assign(action,{kind:'stroke',tool:'brush',brush:settings.brush,source:settings.tool,paths:captured.paths});
		}
		await _rapierWaterRunAction(action,true,settings.tip ? {brush:settings.brush,tip:settings.tip} : null);
	} catch (error) { if (!_rapierDrawWaterUnavailable(error)) showToast(_rapierErrorWords(error, 'That didn’t work. Try again.'),'error'); }
}
function _rapierWaterRunAction(action, world = false, tip = null) {
	const state = _rapierDrawState; if (state.waterAction || state.finishing || !state.open) return Promise.resolve(false);
	const session = state.session, gesture = {kind:'paint',tool:'water',paint:{discarded:false}};
	const preceding = state.waterStrokes?.at(-1)?.promise, admitted = structuredClone(action), admittedTip = tip ? structuredClone(tip) : null, brushId = _rapierWaterState().brush;
	const task = (async () => {
		await preceding; if (!state.open || state.session !== session) return false;
		await _rapierWaterProAuthorizeActions([admitted, ...(admittedTip ? [{kind:'tip',brush:admittedTip}] : [])]);
		if (!state.open || state.session !== session) return false;
		const layer = await _rapierWaterLayer(admitted.kind !== 'stroke'); if (!state.open || state.session !== session) return false;
		if (await _rapierPaintStrokeCheckpoint(gesture,layer) !== undefined) return false;
		delete layer.warmView; layer.mount?.removeAttribute?.('data-paint-warm'); layer.setPending = true;
		if (world && admitted.at) { const p = _rapierWaterToLayer(admitted.at,layer); _rapierPaintGrowToHold(layer,null,{x:p[0],y:p[1]}); }
		if (world && admitted.paths) {
			const radius = _rapierWaterEngine().waterRadius(admitted.controls.size), bounds = [Infinity,Infinity,-Infinity,-Infinity];
			for (const path of admitted.paths) for (const point of path) { bounds[0]=Math.min(bounds[0],point[0]); bounds[1]=Math.min(bounds[1],point[1]); bounds[2]=Math.max(bounds[2],point[0]); bounds[3]=Math.max(bounds[3],point[1]); }
			for (const corner of [[bounds[0]-radius,bounds[1]-radius],[bounds[2]+radius,bounds[3]+radius]]) { const p = _rapierWaterToLayer(corner,layer); _rapierPaintGrowToHold(layer,null,{x:p[0],y:p[1]}); }
		}
		if (world) { if (admitted.at) admitted.at = _rapierWaterToLayer(admitted.at,layer).slice(0,2); if (admitted.paths) admitted.paths = admitted.paths.map(path => path.map(point => _rapierWaterToLayer(point,layer))); }
		_rapierPaintShowLive(true); if (admittedTip) await layer.surface.applyWater({kind:'tip',brush:admittedTip}); await layer.surface.applyWater(admitted); await _rapierWaterPreflight(layer); _rapierPaintReleaseStroke(gesture);
		layer.brushId = brushId; layer.paintVersion = (layer.paintVersion || 0) + 1;
		const held = _rapierPaintLiftHold(layer); await layer.surface.sync(); _rapierPaintEndDecide(layer,held); await held.promise; _rapierDrawBackupTouch(); return true;
	})().catch(error => { if (state.open && state.session === session) { _rapierPaintReleaseStroke(gesture,true); if (error.name !== 'AbortError' && !_rapierDrawWaterUnavailable(error)) showToast(_rapierErrorWords(error, 'That didn’t work. Try again.'),'error'); } return false; }).finally(() => { if (state.waterAction === task) { state.waterAction = null; _rapierDrawRenderHistory(); } });
	state.waterAction = task; _rapierDrawRenderHistory(); return task;
}
async function _rapierWaterPreflight(layer) {
	const result = await layer.surface.readBounds({metadataOnly:true});
	if (!result.box) return;
	const sheet = result.waterSheet, replay = _rapierPaintWaterReplay(layer,result.waterReplay,result.box,sheet);
	const id = globalThis.RapierDrawAgentPaint.waterReplayEntryId(sheet), reserved = {...replay, entries: replay.entries.map(row => row.id === id ? {...row, actions: [...row.actions, {kind:'advance',ticks:Number.MAX_SAFE_INTEGER}, {kind:'dry'}]} : row)};
	if (!globalThis.RapierDrawAgentPaint.paintReplayFits(reserved)) throw Object.assign(new Error('Layer full. Set it, then paint on a new layer.'),{code:'paint_history_full',recoverable:true});
}
async function _rapierWaterAddBrush(file) {
	const state = _rapierDrawState, session = state.session;
	try {
		let tip, imported = null, name = file.name.replace(/\.[^.]+$/,'');
		if (/\.json$/i.test(file.name)) {
			const raw = JSON.parse(await file.text()), engine = _rapierWaterEngine(); imported = engine.admitWaterBrush(raw.definition);
			if (!imported) throw new Error('Not a watercolor brush.');
			const proPaper = !!engine.waterPaperById(imported.paper)?.pro;
			if (!_rapierWaterCarried('brush', imported.brush) || !_rapierWaterCarried('pigment', imported.pigment) || (_rapierWaterCarriedHost() && proPaper)) { _rapierWaterMoreInRapier(); return; }
			if (typeof _rapierWatercolorDemo === 'function' && _rapierWatercolorDemo()) { _rapierWatercolorProOffer(); return; }
			if (!_rapierWaterProFree('brush', imported.brush) && _rapierWaterProLocked('watercolorBrushes')) return;
			if (!_rapierWaterProFree('pigment', imported.pigment) && _rapierWaterProLocked('watercolorColors')) return;
			if (proPaper && _rapierWaterProLocked('watercolorBrushes')) return;
			if (engine.isWaterSpecialtyPigment(imported.pigment)) await _rapierWaterProAuthorize('pigments');
			if (proPaper) await _rapierWaterProAuthorize('papers');
			tip = imported.tip || null; name = typeof raw.name === 'string' ? raw.name : name;
		}
		else {
			const image = await createImageBitmap(file);
			try {
				if (image.width * image.height > _rapierWaterEngine().WATER_TIP_MAX_PIXELS) throw new Error('Brush picture too large (1 MP max).');
				const canvas = document.createElement('canvas'); canvas.width=image.width; canvas.height=image.height;
				const ctx=canvas.getContext('2d',{willReadFrequently:true}); ctx.drawImage(image,0,0);
				const pixels=ctx.getImageData(0,0,image.width,image.height).data, mask=[];
				for(let i=0;i<pixels.length;i+=4) mask.push(Math.round((1-(.2126*pixels[i]+.7152*pixels[i+1]+.0722*pixels[i+2])/255)*pixels[i+3]));
				tip={width:image.width,height:image.height,mask};
			} finally { image.close(); }
		}
		if (tip) tip = _rapierWaterEngine().admitWaterTip(tip); if (!tip && !imported) throw new Error('The picture has no visible mark.');
		if (!state.open || state.session !== session) return;
		const settings=_rapierWaterState(); if (imported) { for (const key of ['brush','pigment','paper','size','water','load','angle','follow','flow','bleed','edge','granulation','dry']) if (imported[key] != null) settings[key]=imported[key]; settings.size=_rapierWaterEngine().waterHandSize(settings.size); settings.strength=imported.firm ? 'firm' : 'light'; }
		settings.tip=tip; settings.tipKey=tip ? _rapierPaintDigest(JSON.stringify(tip)) : null; settings.tipName=name; settings.tool=imported?.tool || 'brush'; if (!imported) settings.brush='water/round';
		if (tip) {
			settings.brush='water/own-' + settings.tipKey;
			const water=_rapierWaterDefinition(settings).water, rows=_rapierWaterOwn().filter(row=>row.id!==settings.brush); rows.push({id:settings.brush,name,water}); state.waterBrushes=rows;
			try { localStorage.setItem(RAPIER_WATER_KEY + '.brushes',JSON.stringify(rows)); } catch (_) { showToast('Brush ready. Save it to keep a copy.', 'info'); }
		}
		_rapierWaterSave(); _rapierWaterOpen('waterBrushes',true); globalThis.RapierControls?.notify?.();
	} catch(error) { if(state.session===session) showToast('Couldn’t add the brush.','error',null,error); }
}
async function _rapierWaterSaveBrush() {
	const settings=_rapierWaterState(), text=JSON.stringify({name:settings.tipName || _rapierWaterEngine().WATER_BRUSHES.find(row=>row.id===settings.brush)?.name,definition:_rapierWaterDefinition(),tip:settings.tip});
	const name=(settings.tipName||settings.brush.split('/').at(-1)) + '.water.json', blob=new Blob([text],{type:'application/json'});
	const reserve=globalThis.RapierPlatform?.files?.prepareExportArtifact;
	if (typeof reserve==='function') {
		const reserved=await reserve(name);
		if (reserved===null) return false;
		if (typeof reserved==='function') { await reserved(blob,{}); return true; }
	}
	if (typeof _rapierAppsHostSave==='function') { const handed=await _rapierAppsHostSave(blob,name); if (handed!==undefined) return handed===true; }
	const url=URL.createObjectURL(blob), link=document.createElement('a'); link.href=url; link.download=name; link.click(); setTimeout(()=>URL.revokeObjectURL(url),1000);
	return true;
}


function _rapierWaterWebSite() {
	return _rapierWaterHollow() || globalThis.RapierPlatform?.environment?.id === 'web' && globalThis.RapierPlatform?.pro?.offered === true;
}

function _rapierWaterMoreInApps() {
	if (typeof document === 'undefined' || !document.createElement) return;
	if (typeof _rapierDialogRuntime !== 'undefined' && _rapierDialogRuntime.active) return;
	const existing = document.getElementById?.('rapier-wc-apps-overlay');
	if (existing && existing.open !== false && existing.parentElement) return;
	const apps = globalThis.RapierProducts?.WATERCOLOR_APPS || {};
	let badges = apps.badges;
	if (!badges) { try { badges = JSON.parse('RAPIER_WATERCOLOR_APPS_BADGES'); } catch (_) { badges = {}; } }
	const overlay = document.createElement('dialog');
	overlay.id = 'rapier-wc-apps-overlay';
	overlay.className = 'link-dialog__overlay';
	overlay.setAttribute('role', 'dialog');
	overlay.setAttribute('aria-label', 'More in the apps');
	const box = document.createElement('div');
	box.className = 'link-dialog rapier-draw-save rapier-wc-pro-offer rapier-wc-apps-sheet';
	const head = document.createElement('div');
	head.className = 'rapier-wc-pro-head';
	const title = document.createElement('span');
	title.className = 'rapier-wc-pro-title';
	title.textContent = 'More in the apps';
	const closeBtn = document.createElement('button');
	closeBtn.type = 'button';
	closeBtn.className = 'link-dialog__btn rapier-wc-pro-close';
	closeBtn.setAttribute('data-act', 'wc-apps-close');
	closeBtn.setAttribute('aria-label', 'Close');
	closeBtn.textContent = '\u00d7';
	head.appendChild(title);
	head.appendChild(closeBtn);
	box.appendChild(head);
	const list = document.createElement('div');
	list.className = 'rapier-wc-apps-badges';
	const addStoreLink = (href, badge, label, storeKey) => {
		const a = document.createElement('a');
		a.className = 'rapier-wc-apps-badge';
		a.setAttribute('href', href || '');
		a.setAttribute('target', '_blank');
		a.setAttribute('rel', 'noopener noreferrer');
		a.setAttribute('aria-label', label);
		a.setAttribute('data-store', storeKey);
		const img = document.createElement('img');
		img.setAttribute('src', badge?.src || '');
		img.setAttribute('alt', badge?.alt || label);
		a.appendChild(img);
		list.appendChild(a);
	};
	addStoreLink(apps.windows, badges.windows, 'Microsoft Store', 'windows');
	addStoreLink(apps.android, badges.android, 'Google Play', 'android');
	const soon = document.createElement('div');
	soon.className = 'rapier-wc-apps-badge rapier-wc-apps-badge--soon';
	soon.setAttribute('data-store', 'ios');
	soon.setAttribute('aria-disabled', 'true');
	const iosImg = document.createElement('img');
	iosImg.setAttribute('src', badges.ios?.src || '');
	iosImg.setAttribute('alt', badges.ios?.alt || 'App Store');
	const soonWord = document.createElement('span');
	soonWord.className = 'rapier-wc-apps-soon';
	soonWord.textContent = 'Coming soon';
	soon.appendChild(iosImg);
	soon.appendChild(soonWord);
	list.appendChild(soon);
	box.appendChild(list);
	overlay.appendChild(box);
	let dialog = null;
	if (typeof _rapierBeginEngineDialog === 'function') {
		dialog = _rapierBeginEngineDialog(overlay, () => {});
	} else {
		document.body?.appendChild?.(overlay);
		dialog = { cancel() { overlay.remove?.(); } };
	}
	overlay.addEventListener('click', event => {
		if (event.target === overlay || event.target?.closest?.('button[data-act="wc-apps-close"]')) {
			dialog.cancel(true);
		}
	});
	return overlay;
}
