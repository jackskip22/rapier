const _rapierHouseFaces = [];
let _rapierHouseShown = [[], true];
function _rapierHouseShadow(assets, welcome = _rapierIsBuiltInWelcomeDocument()) {
	_rapierHouseShown = [assets, welcome];
	const own = new Set(assets.map(asset => String(asset.family).toLowerCase()));
	for (const [name, face, italic] of _rapierHouseFaces) own.has(name) || italic && welcome ? document.fonts.delete(face) : document.fonts.add(face);
}
const _rapierFontBase = globalThis.RAPIER_FONT_BASE ??= globalThis.location?.pathname?.startsWith('/embed/') ? '../' : '';
const _rapierFontApp = ['linux', 'windows'].includes(globalThis.__RAPIER_NATIVE_PLATFORM_ID);
const _rapierHouseFace = (name, path, descriptors) => new FontFace(name, 'url(' + _rapierFontBase + path + ')' + (_rapierFontApp ? ',url(https://rapier.website/' + path + ')' : ''), {display: 'swap', ...descriptors});
function _rapierHouseAdd(name, path, descriptors, italic = false) {
	const make = () => _rapierHouseFace(name, path, descriptors);
	_rapierHouseFaces.push([name.toLowerCase(), make(), italic, make, path]);
	return _rapierHouseFaces.at(-1)[1];
}
function _rapierHouseStandIns(name, descriptors) {
	if (_rapierFontApp) for (const [path, unicodeRange] of globalThis.RapierDrawHouse.STAND_INS) if (unicodeRange !== 'U+0-2FFF' || !/mono/i.test(name)) _rapierHouseAdd(name, path, {...descriptors, unicodeRange}, descriptors.style === 'italic');
}
if (typeof FontFace === 'function' && globalThis.__rapierServerRenderHost !== true && globalThis.location?.protocol !== 'file:') for (const font of (globalThis.RapierDrawHouse?.HOUSE_FONTS || []).filter(font => !font.declared)) {
	for (const weight of new Set(font.faces.map(face => face.weight))) _rapierHouseStandIns(font.name, {weight});
	for (const face of font.faces) _rapierHouseAdd(font.name, face.path, {weight: face.weight, ...(face.range ? {unicodeRange: face.range} : {})});
}
if (_rapierHouseFaces.length) {
	const cuts = new Map(), stood = new Set();
	for (const cut of globalThis.RapierDrawHouse.FONT_CUTS) for (const {family, also, weight} of globalThis.RapierCodecs.modules['shell/fonts/docx-fonts.mjs'].DOCX_FONTS)
		if (family === cut.family) for (const name of [family, also]) {
			const descriptors = {weight: String(weight), style: cut.style}, stand = name + weight + cut.style;
			if (family === 'Gothic Web Mono' && !stood.has(stand)) { stood.add(stand); _rapierHouseStandIns(name, descriptors); }
			cuts.set(_rapierHouseAdd(name, cut.path, {...descriptors, unicodeRange: cut.range}, cut.style === 'italic'), family + cut.style);
		}
	let said = false;
	const tried = new Set(), missed = () => _rapierHouseFaces.filter(row => row[1].status === 'error');
	const again = async () => {
		const paths = new Set(missed().map(row => row[4]));
		if (!paths.size) return void (said = false);
		await Promise.all([...paths].map(path => fetch('https://rapier.website/' + path, {cache: 'reload'}).catch(() => null)));
		const names = new Set(missed().map(row => row[0]));
		for (const row of _rapierHouseFaces) if (names.has(row[0])) { document.fonts.delete(row[1]); if (row[1].status === 'error') row[1] = row[3](); }
		_rapierHouseShadow(..._rapierHouseShown);
	};
	if (_rapierFontApp) for (const name of ['online', 'focus']) window.addEventListener(name, again);
	document.fonts.addEventListener('loadingerror', event => {
		if (_rapierFontApp) {
			const paths = _rapierHouseFaces.filter(row => event.fontfaces.includes(row[1])).map(row => row[4]);
			if (paths.some(path => !tried.has(path))) { for (const path of paths) tried.add(path); void again(); return; }
			if (paths.length && !said) showToast('', 'error', null, globalThis.RapierDrawHouse.fontUnavailable());
			said ||= paths.length > 0;
			return;
		}
		const lost = new Set(event.fontfaces.map(face => cuts.get(face)).filter(Boolean));
		for (let at = _rapierHouseFaces.length; lost.size && at--;) if (lost.has(cuts.get(_rapierHouseFaces[at][1]))) document.fonts.delete(_rapierHouseFaces.splice(at, 1)[0][1]);
	});
}
function _rapierHouseChipCss(name) { return "'" + name + " name',sans-serif"; }
_rapierHouseShadow([], true);

function _rapierFontSplices(before, after) {
	const lines = (from, to) => {
		const whole = _rapierPrefixSuffixDiff(from, to), was = whole.removed.split('\n'), now = whole.inserted.split('\n');
		if (was.length !== now.length) return [whole];
		let pos = whole.pos;
		return was.flatMap((line, at) => {
			const row = _rapierPrefixSuffixDiff(line, now[at]), start = pos;
			pos += now[at].length + 1;
			return line === now[at] ? [] : [{...row, pos: start + row.pos}];
		});
	};
	const head = source => /^---\r?\n(?:[\s\S]*?\r?\n)?---\r?\n/.exec(source)?.[0] || '';
	const was = head(before), now = head(after);
	if (was === now || before.slice(was.length) === after.slice(now.length)) return lines(before, after);
	const between = now + before.slice(was.length);
	return [_rapierPrefixSuffixDiff(before, between), ...lines(between, after)];
}

const _rapierDocumentFonts = (() => {
	const spec = globalThis.RapierMarkdownSpec, fonts = globalThis.RapierDrawFonts;
	const previewFaces = new Map();
	let documentFaces = [], documentFonts = [], documentAssets = [], authority = '', prepared = null, materialized = null, refreshSource = null, ticket = 0, choiceTicket = 0, libraryRevision = 0;
	let libraryReady = !_rapierPersonalStore;
	const houses = () => globalThis.RapierDrawHouse?.HOUSE_NAMES || [];
	const preference = 'defaultDocumentFont', builtins = Object.freeze({serif: 'Serif', mono: 'Mono', hand: 'Hand', ...Object.fromEntries(houses().map(name => [name, name]))});
	const shelf = () => _rapierPersonalStore ? Object.values(_rapierPersonalStore.values('font/')).filter(Boolean) : [];
	const available = () => [...new Map([...shelf(), ...documentFonts].map(font => [font.id, font])).values()];
	const documentKey = () => JSON.stringify([rapier.identity.authority, rapier.identity.epoch, rapier.identity.loadToken]);
	function defaultChoice() {
		if (globalThis.__rapierServerRenderHost === true || !_rapierFeatureAllowed('defaultDocumentFont')) return undefined;
		const value = RapierPreferences.read(preference);
		if (value) return value;
		if (_rapierPersonalStore && _rapierPersonalStore.values('preference/')[preference] === '') return null;
		return RapierPreferences.chosen(preference) ? null : undefined;
	}
	const stateKey = () => JSON.stringify([defaultChoice() ?? null, defaultChoice() === undefined, libraryRevision]);
	function defaultFamily() {
		const value = defaultChoice();
		return typeof value === 'string' && /^f[0-9a-f]{24}$/.test(value) ? 'rapier-' + value : value;
	}
	function defaultLabel() {
		const value = RapierPreferences.read(preference);
		if (!value) return 'Factory default';
		if (Object.hasOwn(builtins, value)) return builtins[value];
		const font = available().find(font => font.id === value);
		try { return font ? fonts.admitFonts([font], [value])[0].family : 'Unavailable font'; }
		catch (_) { return 'Unavailable font'; }
	}
	function preferenceChanged() {
		const next = stateKey();
		if (prepared?.state === next && refreshSource?.state === next) return;
		prepared = null; materialized = null; refreshSource = null; ticket++; choiceTicket++;
		prunePreviews();
	}
	const descriptors = font => {
		const weight = font.axes?.find(axis => axis.tag === 'wght'), width = font.axes?.find(axis => axis.tag === 'wdth');
		return {style: font.style || 'normal', weight: weight ? weight.min + ' ' + weight.max : String(font.weight || 400),
			stretch: width ? width.min + '% ' + width.max + '%' : (font.stretch || 100) + '%'};
	};
	function prunePreviews() {
		const current = new Map(available().map(font => [font.id, font]));
		for (const [id, entry] of previewFaces) {
			try {
				const font = fonts.admitFonts([current.get(id)])[0];
				if (font !== entry.font) fonts.admitFonts([entry.font, font]);
				entry.font = font;
			} catch (_) {
				previewFaces.delete(id);
				if (entry.face) document.fonts.delete(entry.face);
			}
		}
	}
	async function preview(font) {
		font = fonts.admitFonts([font])[0];
		const prior = previewFaces.get(font.id);
		if (prior) {
			if (prior.font !== font) fonts.admitFonts([prior.font, font]);
			prior.font = font;
			return prior.pending;
		}
		const entry = {font, face: null};
		entry.pending = (async () => {
			const face = await new FontFace(fonts.fontFaceFamily(font), fonts.fontBytes(font), descriptors(font)).load();
			if (previewFaces.get(font.id) === entry) { document.fonts.add(face); entry.face = face; }
			return face;
		})();
		previewFaces.set(font.id, entry);
		entry.pending.catch(() => { if (previewFaces.get(font.id) === entry) previewFaces.delete(font.id); });
		return entry.pending;
	}
	async function chooseDefault(value, {current = () => true} = {}) {
		if (!_rapierRequireFeature('defaultDocumentFont', {source: 'default-document-font'})) return false;
		if (typeof value !== 'string' || !(value === '' || Object.hasOwn(builtins, value) || /^f[0-9a-f]{24}$/.test(value)))
			throw new TypeError('Choose a font from your library or reset to the factory default.');
		const mine = ++choiceTicket, stamp = Object.freeze(_rapierMutationStamp());
		const active = () => mine === choiceTicket && current() === true && _rapierMutationStampIsCurrent(stamp) &&
			_rapierFeatureAllowed('defaultDocumentFont');
		await _rapierPersonalStore.ready;
		if (!active()) return false;
		if (/^f[0-9a-f]{24}$/.test(value)) {
			const chosen = available().find(font => font.id === value);
			if (!chosen) throw new Error('Font missing. Add its file to your fonts.');
			const font = fonts.admitFonts([chosen], [value])[0];
			await preview(font);
			if (!active()) return false;
			if (!shelf().some(row => row.id === value)) {
				await _rapierPersonalStore.putAsset('font/' + value, font);
				if (!active()) return false;
			}
		}
		if (!active()) return false;
		RapierPreferences.write(preference, value);
		if (RapierPreferences.read(preference) !== value) throw new Error('Couldn’t save the default font.');
		const appliedState = stateKey();
		try { await _rapierPersonalStore.set('preference/' + preference, value); }
		catch (_) { throw new Error('Font kept here, but not synced. Try again.'); }
		if (stateKey() !== appliedState) { preferenceChanged(); _rapierApplyDocumentSettings(); renderSettings(); }
		globalThis._rapierNotesPart?.sync?.changed?.('settings');
		return true;
	}
	async function add(files) {
		const result = await fonts.importFonts(files);
		await _rapierPersonalStore.ready;
		const accepted = [], refused = result.refused.slice();
		for (let font of result.fonts) {
			try {
				await preview(font);
				const prior = !font.license && shelf().find(value => value.id === font.id && value.license);
				if (prior) font = fonts.admitFonts([prior, font])[0];
				await _rapierPersonalStore.putAsset('font/' + font.id, font);
				accepted.push(font);
			} catch (error) { refused.push({name: font.name || font.family, reason: String(error.message || error)}); }
		}
		prunePreviews();
		if (accepted.length) { libraryRevision++; preferenceChanged(); globalThis._rapierNotesPart?.sync?.changed?.('settings'); }
		if (accepted.length && rapier.document.docKind === 'markdown') {
			const source = _rapierSourceText(), assets = spec.readFontAssets(source, md).assets;
			const used = new Set([...spec.documentFontUsage(source, md).keys()].map(family => family.toLowerCase()));
			const affects = accepted.some(font => {
				const family = (font.family || font.name).toLowerCase();
				if (!used.has(family)) return false;
				const carried = assets.filter(asset => asset.family.toLowerCase() === family);
				return !carried.length || carried.some(asset => asset.sourceId === font.id && spec.fontAssetKey(asset) === spec.fontAssetKey(font));
			});
			if (affects) {
				refreshSource = null;
				void refresh(source);
			}
		}
		if (accepted.length) _rapierApplyDocumentSettings();
		return {fonts: accepted, refused};
	}
	async function resetDefault() {
		const spec = RapierStorage.preferences[preference], host = globalThis.RapierPlatform?.preferences, absent = {};
		if (host?.ownsStore === true) {
			await host.write(spec.key, spec.fallback);
			if (host.read(spec.key, absent) !== spec.fallback) throw Object.assign(new Error('font_default_not_reset'), {code: 'font_default_not_reset'});
		} else {
			localStorage.removeItem(spec.key);
			if (localStorage.getItem(spec.key) !== null) throw Object.assign(new Error('font_default_not_reset'), {code: 'font_default_not_reset'});
		}
		await _rapierPersonalStore.set('preference/' + preference, null);
	}
	async function removeFromDocument(ids) {
		if (rapier.document.docKind !== 'markdown') return true;
		const source = _rapierSourceText(), parsed = spec.readFontAssets(source, md);
		if (parsed.refused.length || !parsed.assets.length) return true;
		const idSet = new Set(ids);
		const matchedKeys = new Set(documentAssets.filter(row => idSet.has(row.id)).map(row => row.key));
		const matches = asset => idSet.has(asset.sourceId) || ids.some(id => asset.family === 'rapier-' + id) || matchedKeys.has(spec.fontAssetKey(asset));
		const removed = parsed.assets.filter(matches);
		if (!removed.length) return true;
		if (_rapierUserMutationBlocked()) throw new Error('This document is read-only.');
		const remaining = parsed.assets.filter(asset => !matches(asset));
		const keptFamilies = new Set([
			...remaining.map(asset => asset.family.toLowerCase()),
			...shelf().filter(font => !idSet.has(font.id)).map(font => (font.family || font.name || '').toLowerCase()),
		]);
		const removedFamilies = new Set(removed.map(asset => asset.family.toLowerCase()).filter(fam => fam && !keptFamilies.has(fam)));
		let next = source;
		if (removedFamilies.size) {
			const cuts = [];
			for (const pair of spec.typographySourceRanges(next, md)) {
				const fam = pair.style?.family?.name?.toLowerCase();
				if (!fam || !removedFamilies.has(fam)) continue;
				const rest = {};
				if (pair.style.size) rest.size = pair.style.size;
				if (pair.style.color) rest.color = pair.style.color;
				if (Object.keys(rest).length) cuts.push({start: pair.start, end: pair.innerStart, text: spec.typography.open(rest)});
				else cuts.push({start: pair.start, end: pair.innerStart, text: ''}, {start: pair.innerEnd, end: pair.end, text: ''});
			}
			for (const cut of cuts.sort((a, b) => b.start - a.start)) next = next.slice(0, cut.start) + cut.text + next.slice(cut.end);
			const settings = spec.readDocumentSettings(next);
			for (const key of ['mainfont', 'sansfont', 'monofont', 'defaultfont']) {
				const fam = settings[key]?.family?.toLowerCase();
				if (fam && removedFamilies.has(fam)) next = spec.writeDocumentFontSetting(next, key, null);
			}
		}
		next = spec.writeFontAssets(next, remaining, md);
		if (next === source) return true;
		return await _rapierCommitSourceProjection([_rapierPrefixSuffixDiff(source, next)],
			'document.remove-font', null, null, _rapierCaptureEditorViewport());
	}
	async function remove(ids, {document: removeDoc = false} = {}) {
		await _rapierPersonalStore.ready;
		try {
			if (removeDoc && !await removeFromDocument(ids)) return false;
			if (ids.includes(RapierPreferences.read(preference))) await resetDefault();
			for (const id of ids) await _rapierPersonalStore.removeAsset('font/' + id);
			if (ids.length) globalThis._rapierNotesPart?.sync?.changed?.('settings');
		} finally {
			prunePreviews(); libraryRevision++; preferenceChanged();
			if (removeDoc) { refreshSource = null; await refresh(_rapierSourceText()); }
			_rapierApplyDocumentSettings(); renderSettings();
		}
		return true;
	}
	async function refresh(source) {
		if (globalThis.__rapierServerRenderHost === true) return;
		const key = documentKey();
		if (authority !== key) {
			authority = key; prepared = null; materialized = null; refreshSource = null; ticket++;
			for (const face of documentFaces) document.fonts.delete(face);
			documentFaces = []; documentFonts = []; documentAssets = [];
			_rapierHouseShadow([]);
			prunePreviews();
		}
		const parsed = rapier.document.docKind === 'markdown' ? spec.readFontAssets(source, md) : {assets: [], refused: []};
		const assets = parsed.assets, signature = JSON.stringify([assets.map(asset =>
			[spec.fontAssetKey(asset), asset.url, asset.sourceId, asset.weightRange, asset.axes, asset.license, asset.origin, asset.subsetted]),
			spec.readDocumentSettings(source).defaultfont, parsed.refused]);
		const state = stateKey();
		if (refreshSource?.signature === signature && refreshSource.state === state) return;
		refreshSource = {signature, state};
		const mine = ++ticket, nextFaces = [], session = fonts.fontSession(), read = asset => session.read(asset);
		const active = () => ticket === mine && documentKey() === key && stateKey() === state;
		try {
			await _rapierPersonalStore.ready;
			if (!active()) return;
			if (parsed.refused.length) throw new Error(parsed.refused.map(row => row.name + ': ' + row.reason).join('\n'));
			const library = shelf(), records = [], assetMap = [], selected = defaultChoice();
			const inherited = spec.readDocumentSettings(source).defaultfont;
			const inheritedId = /^rapier-(f[0-9a-f]{24})$/.exec(inherited?.family || '')?.[1];
			for (const asset of assets) {
				const exactId = inheritedId && asset.family === inherited.family ? inheritedId :
					asset.family === 'rapier-' + selected ? selected : null;
				const embedded = exactId ? await read(asset) : null;
				if (exactId && (asset.sourceId !== exactId || embedded.id !== exactId ||
					spec.fontAssetKey({...fonts.fontMetadata([embedded])[0], family: asset.family}) !== spec.fontAssetKey(asset)))
					throw new Error('The inherited font asset does not match its selected identity or metadata.');
				const matching = library.filter(font => font.id === asset.sourceId);
				const admitted = matching.length ? fonts.admitFonts(matching, [asset.sourceId])[0] : null;
				const original = admitted && spec.fontAssetKey({...fonts.fontMetadata([admitted])[0],
					family: asset.family === 'rapier-' + admitted.id ? asset.family : admitted.family}) === spec.fontAssetKey(asset) ? admitted : null;
				const font = original || embedded || await read(asset);
				if (!active()) return;
				records.push(font);
				assetMap.push({key: spec.fontAssetKey(asset), id: font.id});
				const face = await new FontFace(asset.family, fonts.fontBytes(font), descriptors(asset)).load();
				if (!active()) return;
				nextFaces.push(face);
			}
			if (typeof selected === 'string' && /^f[0-9a-f]{24}$/.test(selected)) {
				const font = library.find(font => font.id === selected);
				if (font) await preview(fonts.admitFonts([font], [selected])[0]);
				else if (!assets.some(asset => asset.family === 'rapier-' + selected && asset.sourceId === selected))
					throw new Error('Font missing. Add its file to your fonts.');
			}
			if (!active()) return;
			for (const face of nextFaces) document.fonts.add(face);
			for (const face of documentFaces) document.fonts.delete(face);
			documentFaces = nextFaces; documentFonts = records; documentAssets = assetMap;
			_rapierHouseShadow(assets);
			prunePreviews();
		} catch (error) {
			if (active()) { refreshSource = null; showToast(_rapierErrorWords(error, 'Couldn’t load the font.'), 'error'); }
		}
	}
	function isPrepared(source) {
		if (rapier.document.docKind !== 'markdown') return true;
		if (!libraryReady) return false;
		if (prepared?.source === source && prepared.document === documentKey() && prepared.state === stateKey()) return true;
		const parsed = spec.readFontAssets(source, md);
		const own = new Set(shelf().map(font => String(font.family || font.name).toLowerCase()));
		return defaultChoice() == null && !spec.readDocumentSettings(source).defaultfont &&
			![...spec.documentFontUsage(source, md, undefined, {house: true}).keys()].some(name => !spec.houseFontName(name) || own.has(name.toLowerCase())) &&
			!parsed.assets.length && !parsed.refused.length;
	}
	async function materialize(source, {force = false, comparison = false} = {}) {
		if (comparison) source = RapierLedgerCarried.readBase(source);
		if (globalThis.__rapierServerRenderHost === true) {
			if (!globalThis.RapierExportFonts && typeof RapierParts !== 'undefined' && RapierParts.has('share')) await RapierParts.need('share');
			return globalThis.RapierExportFonts[comparison ? 'materializeComparisonFonts' : 'materializeDocumentFonts'](source, {parser: md});
		}
		await _rapierPersonalStore.ready;
		if (!comparison && !force && !prepared?.waits && isPrepared(source)) return source;
		if (!globalThis.RapierExportFonts && typeof RapierParts !== 'undefined' && RapierParts.has('share')) await RapierParts.need('share');
		const writer = globalThis.RapierExportFonts[comparison ? 'materializeComparisonFonts' : 'materializeDocumentFonts'];
		const state = stateKey(), key = documentKey(), catalog = shelf();
		const fields = ['id', 'format', 'data', 'family', 'name', 'license', 'origin', 'subsetted'];
		const matches = (snapshot, values = catalog) => snapshot.length === values.length && snapshot.every((row, index) =>
			fields.every((field, at) => row[at] === values[index]?.[field]));
		if (!materialized || materialized.source !== source || materialized.document !== key || materialized.state !== state || !matches(materialized.catalog)) {
			const held = {source, document: key, state, catalog: catalog.map(font => fields.map(field => font?.[field]))};
			held.pending = writer(source, {parser: md, catalog, ...(comparison ? {} : {defaultFont: defaultChoice()})});
			materialized = held;
			held.pending.catch(() => { if (materialized === held) materialized = null; });
		}
		const held = materialized;
		try {
			const next = await held.pending;
			if (state !== stateKey()) throw new Error('The default font changed. Try again.');
			if (!matches(held.catalog, shelf())) throw new Error('The font library changed. Try again.');
			return next;
		} finally { if (materialized === held) materialized = null; }
	}
	async function prepare() {
		if (rapier.document.docKind !== 'markdown') return true;
		const requested = documentKey();
		await _rapierPersonalStore?.ready;
		if (documentKey() !== requested) return false;
		const captured = await _rapierCaptureSettledExternalDocument({openWord: true});
		if (!captured || documentKey() !== requested) return false;
		const state = stateKey(), key = documentKey();
		const same = () => _rapierMutationStampIsCurrent(captured.stamp) && stateKey() === state && _rapierSourceText() === captured.canonical;
		const current = () => same() && !rapier.composition.block && !rapier.composition.source;
		const next = await materialize(captured.canonical);
		if (!same()) return false;
		if (next === captured.canonical) { prepared = {source: next, document: key, state}; return true; }
		if (rapier.undo.cursor < rapier.undo.branch.length) { prepared = {source: captured.canonical, document: key, state, waits: true, file: next}; return true; }
		const splices = _rapierFontSplices(captured.canonical, next);
		if (!current()) {
			if (!rapier.composition.block || rapier.composition.source || !_rapierSettleComposingWord() || !same()) return false;
			rapier.composition.block = false;
			try {
				if (captured.canonical.includes('md-comments:') || _rapierUserMutationBlocked(false) || !_rapierProjectSplicesInPlace(splices, true)) return false;
				void _rapierApplyCanonicalSplices(splices, {operation: 'document.embed-fonts', derive: false});
			} finally { rapier.composition.block = true; }
			if (_rapierSourceText() !== next) return false;
			prepared = {source: next, document: key, state};
			return true;
		}
		const done = !captured.canonical.includes('md-comments:') && !_rapierUserMutationBlocked(false) && _rapierProjectSplicesInPlace(splices, true)
			? !!await _rapierApplyCanonicalSplices(splices, {operation: 'document.embed-fonts', derive: false})
			: await _rapierCommitSourceProjection(splices, 'document.embed-fonts', null, null, _rapierCaptureEditorViewport(), null, current);
		const after = _rapierSourceText();
		if (done && documentKey() === key && stateKey() === state &&
				(after === next || Number(rapier.revision.settled) === captured.stamp.documentRevision + 1))
			prepared = {source: after, document: key, state};
		return done;
	}
	if (_rapierPersonalStore) {
		_rapierPersonalStore.ready.then(() => { libraryReady = true; }).catch(() => {});
		_rapierPersonalStore.subscribe(() => {
			libraryRevision++; preferenceChanged();
			queueMicrotask(() => { _rapierApplyDocumentSettings(); renderSettings(); });
		});
	}
	const fileSource = source => prepared?.waits && isPrepared(source) && prepared.source === source ? prepared.file : source;
	return Object.freeze({add, remove, fonts: available,
		installed: (family = null) => shelf().filter(font => family === null || font.origin?.family === family).map(font => fonts.admitFonts([font])[0]),
		ready: _rapierPersonalStore?.ready,
		preview, refresh, materialize, prepare, isPrepared, fileSource,
		chooseDefault, defaultFamily, defaultLabel, preferenceChanged, stateKey,
		prepared(source) { prepared = {source, document: documentKey(), state: stateKey()}; }, descriptors});
})();

function _rapierTypographyRuns(raw, options = null) {
	const probe = _rapierRenderedMarkProbe(raw, 'bold', !!options?.tableCell);
	return probe ? {...probe, ...globalThis.RapierMarkdownSpec.typography.runs(probe.root)} : null;
}

function _rapierFontRuns(raw, options = null) {
	const probe = _rapierTypographyRuns(raw, options);
	return probe ? {...probe, paint: probe.paint.map(style => style.family?.name || null)} : null;
}

function _rapierPlanTypography(raw, patch, start, end, options = null) {
	const source = String(raw || ''), spec = globalThis.RapierMarkdownSpec, typed = spec.typography;
	let wanted;
	try { wanted = typed.normalize(patch, true); } catch (_) { return null; }
	const before = _rapierTypographyRuns(source, options), keys = Object.keys(wanted);
	if (!before || !keys.length || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start >= end || end > before.text.length) return null;
	const boundary = at => !(at > 0 && at < before.text.length && ((/[\ud800-\udbff]/.test(before.text[at - 1]) && /[\udc00-\udfff]/.test(before.text[at])) || /^(?:\p{M}|\u200d)/u.test(before.text.slice(at)) || before.text[at - 1] === '\u200d'));
	if (!boundary(start) || !boundary(end)) return null;
	const same = (key, a, b) => key === 'size' ? (a ? typed.size(a).points : null) === (b ? typed.size(b).points : null)
		: key === 'family' ? (a?.css || null) === (b?.css || null) : (a || null) === (b || null);
	const literal = new Set();
	for (const leaf of before.leaves) if (leaf.blocked) for (let at = leaf.start; at < leaf.end; at++) literal.add(at);
	const desired = before.paint.map((style, at) => {
		if (at < start || at >= end || literal.has(at)) return style;
		const next = {...style};
		for (const key of keys) { if (wanted[key] === null) delete next[key]; else next[key] = wanted[key]; }
		return next;
	});
	if (desired.every((style, at) => keys.every(key => same(key, style[key], before.paint[at][key])))) return source;
	const semantics = _rapierCutSemantics(source, options), map = semantics && _rapierCutSourceMap(source, before.text, semantics.formulas, true, semantics.tokens, true);
	if (!map || map.from[start] == null || map.to[end - 1] == null) return null;
	const ranges = value => {
		const offset = options?.tableCell ? 2 : 0, wrapped = offset ? '| ' + value + ' |\n| --- |' : value;
		return spec.typographySourceRanges(wrapped, md).filter(pair => pair.start >= offset && pair.end <= offset + value.length)
			.map(pair => ({...pair, start: pair.start - offset, innerStart: pair.innerStart - offset, innerEnd: pair.innerEnd - offset, end: pair.end - offset}));
	};
	let pairs;
	try { pairs = ranges(source); } catch (_) { return null; }
	const removed = pairs.filter(pair => pair.innerStart < map.to[end - 1] && pair.innerEnd > map.from[start] && keys.some(key => pair.style[key]));
	const cuts = removed.flatMap(pair => [{start: pair.start, end: pair.innerStart}, {start: pair.innerEnd, end: pair.end}]).sort((a, b) => b.start - a.start);
	let bare = source;
	for (const cut of cuts) bare = bare.slice(0, cut.start) + bare.slice(cut.end);
	const remaining = _rapierTypographyRuns(bare, options), bareSemantics = _rapierCutSemantics(bare, options);
	if (!remaining || remaining.text !== before.text || !bareSemantics) return null;
	const bareMap = _rapierCutSourceMap(bare, before.text, bareSemantics.formulas, true, bareSemantics.tokens, true);
	if (!bareMap) return null;
	const edits = [];
	for (const leaf of remaining.leaves) {
		let at = leaf.start;
		while (at < leaf.end) {
			const delta = {};
			for (const key of ['size', 'color', 'family']) if (!same(key, desired[at][key], remaining.paint[at][key])) {
				if (!desired[at][key]) return null;
				delta[key] = desired[at][key];
			}
			let stop = at + 1;
			while (stop < leaf.end && ['size', 'color', 'family'].every(key =>
				same(key, desired[stop][key], desired[at][key]) && same(key, remaining.paint[stop][key], remaining.paint[at][key]))) stop++;
			if (Object.keys(delta).length && !/^[\r\n]*$/.test(before.text.slice(at, stop))) {
				const from = bareMap.from[at], to = bareMap.to[stop - 1];
				if (from == null || to == null || to <= from || !boundary(at) || !boundary(stop)) return null;
				const content = bare.slice(from, to);
				const lead = /^[\r\n]*/.exec(content)[0], trail = /[\r\n]*$/.exec(content)[0];
				const core = content.slice(lead.length, content.length - trail.length);
				if (core) edits.push({from, to, value: lead + typed.wrap(delta, core) + trail});
			}
			at = stop;
		}
	}
	let next = bare;
	for (const edit of edits.sort((a, b) => b.from - a.from)) next = next.slice(0, edit.from) + edit.value + next.slice(edit.to);
	const after = _rapierTypographyRuns(next, options);
	const fingerprint = value => _rapierOtherSemanticsFingerprint(options?.tableCell ? '| ' + value + ' |\n| --- |' : value, 'typography');
	return after && after.text === before.text && fingerprint(next) === fingerprint(source) &&
		after.paint.every((style, at) => before.text[at] === '\n' || ['size', 'color', 'family'].every(key => same(key, style[key], desired[at][key]))) ? next : null;
}

function _rapierPlanFont(raw, family, start, end, options = null) {
	return _rapierPlanTypography(raw, {family}, start, end, options);
}

const _rapierFontPicker = (() => {
	let session = null;
	const row = () => document.getElementById('font-row');
	const wait = on => row()?.toggleAttribute('inert', on);
	const chosen = held => session === held && _rapierMutationStampIsCurrent(held.stamp) && _rapierSourceText() === held.before &&
		rapier.view.restoreToken === held.intent && !rapier.composition.block && !rapier.composition.source;
	const current = held => chosen(held) && _rapierUi.picker === 'heading';
	function cancel() {
		if (session?.busy) { session.closed = true; return; }
		session = null; wait(false);
	}
	function family(held, records) {
		const spec = globalThis.RapierMarkdownSpec, names = new Set();
		const read = node => {
			const css = getComputedStyle(node).fontFamily, name = spec.typography.familyCss(css)?.name || css, own = records.find(font => 'rapier-' + font.id === name);
			names.add(own ? own.family || own.name : name);
		};
		if (held.whole) {
			const named = spec.readDocumentSettings(held.before)?.mainfont?.family;
			if (named) return named;
			read(_editorHostEl());
			return [...names][0];
		}
		const range = held.format.range, common = range.commonAncestorContainer, walker = document.createTreeWalker(common, NodeFilter.SHOW_TEXT);
		for (let node = common.nodeType === Node.TEXT_NODE ? common : walker.nextNode(); node; node = walker.nextNode()) {
			if (range.intersectsNode(node) && node.data.slice(node === range.startContainer ? range.startOffset : 0, node === range.endContainer ? range.endOffset : node.length).trim()) read(node.parentElement);
		}
		return names.size === 1 ? [...names][0] : '';
	}
	function paint(held) {
		const spec = globalThis.RapierMarkdownSpec, records = [];
		for (const raw of _rapierDocumentFonts.fonts()) {
			try { records.push(globalThis.RapierDrawFonts.admitFonts([raw])[0]); }
			catch (_) {   }
		}
		const own = new Map(records.map(font => [font.family || font.name, font])), house = globalThis.RapierDrawHouse.HOUSE_NAMES.filter(name => !own.has(name)), now = family(held, records).toLowerCase();
		const choices = [['sans', 'Sans'], ['serif', 'Serif'], ['mono', 'Mono'], ['hand', 'Hand'], ['system', 'System'], ...house.map(name => [name, name]), ...[...own.keys()].sort((a, b) => a.localeCompare(b)).map(name => [name, name])];
		row().setAttribute('aria-label', held.whole ? 'font for the document' : 'font for the selected text');
		row().replaceChildren(...choices.map(([value, label]) => {
			const button = document.createElement('button'), on = value.toLowerCase() === now;
			Object.assign(button, {type: 'button', className: 'fmt-btn fmt-btn--font', tabIndex: -1, textContent: label});
			Object.assign(button.dataset, {action: 'pick-font', value});
			button.setAttribute('role', 'menuitemradio'); button.setAttribute('aria-checked', String(on));
			button.toggleAttribute('data-active', on);
			button.style.fontFamily = own.has(value) ? 'rapier-' + own.get(value).id + ',' + spec.fontFamilyCss(value) : house.includes(value) ? _rapierHouseChipCss(value) : spec.fontFamilyCss(value);
			return button;
		}));
	}
	function open(event = null) {
		if (_rapierUi.picker === 'heading') { _rapierUiClosePicker('heading', false); return true; }
		if (_rapierUserMutationBlocked() || rapier.document.docKind !== 'markdown') return false;
		_rapierRestoreToolbarSelection();
		const format = _rapierFormatSelectionState({marks: true}), segments = format && _rapierHighlightSegments(format);
		const words = segments?.some(segment => segment.start < segment.end) &&
			(rapier.view.mode === 'edit' || rapier.view.mode === 'read' && format.wrappers.length >= 2);
		const caret = !words && window.getSelection()?.rangeCount ? window.getSelection().getRangeAt(0).cloneRange() : null;
		const held = words ? {format, segments, range: format.range.cloneRange(), intent: rapier.view.restoreToken, bookmark: _rapierSelectionBookmark(format, segments), before: _rapierSourceText(),
			stamp: Object.freeze(_rapierMutationStamp()), viewport: _rapierCaptureEditorViewport(), busy: false}
			: {whole: true, range: caret || document.createRange(), intent: rapier.view.restoreToken, before: _rapierSourceText(),
				stamp: Object.freeze(_rapierMutationStamp()), viewport: _rapierCaptureEditorViewport(), busy: false};
		session = held;
		if (_rapierPartAvailable('partshared')) void RapierParts.need('partshared').catch(() => {});
		paint(held);
		refreshFormatToolbar();
		_rapierUiOpenPicker('heading', event);
		const on = row().querySelector('[data-active]');
		if (on) row().scrollLeft = on.offsetLeft - row().offsetLeft - (row().clientWidth - on.offsetWidth) / 2;
		void _rapierPersonalStore.ready.then(() => { if (current(held) && !held.busy) paint(held); });
		return true;
	}
	function selectionChanged(selection) {
		if (!session || _rapierUi.picker !== 'heading') return;
		const range = _rapierSelectionContext(selection)?.range, held = session.range;
		const nativeCollapse = range?.collapsed && session.busy;
		if (!current(session) || range && !nativeCollapse && (range.startContainer !== held.startContainer || range.startOffset !== held.startOffset ||
			range.endContainer !== held.endContainer || range.endOffset !== held.endOffset)) _rapierUiClosePicker('heading', false);
	}
	async function choose(button) {
		const held = session;
		if (!held || held.busy || _rapierUserMutationBlocked()) return false;
		if (!current(held)) { showToast('Document changed. Open Fonts again.', 'error'); return false; }
		const family = button.hasAttribute('data-active') ? null : button.dataset.value, fontState = _rapierDocumentFonts.stateKey();
		held.busy = true; wait(true);
		if (held.whole) try {
			const candidate = globalThis.RapierMarkdownSpec.writeDocumentFontSetting(held.before, 'mainfont', family);
			const portable = await _rapierDocumentFonts.materialize(candidate, {force: true});
			if (!chosen(held) || fontState !== _rapierDocumentFonts.stateKey()) return false;
			_rapierUiClosePicker('heading', false);
			rapierFocusEditingHost();
			if (held.range.startContainer?.isConnected) { const selection = window.getSelection(); selection.removeAllRanges(); selection.addRange(held.range); }
			if (portable === held.before) return true;
			const admitted = () => _rapierMutationStampIsCurrent(held.stamp) && _rapierSourceText() === held.before &&
				fontState === _rapierDocumentFonts.stateKey() && !rapier.composition.block && !rapier.composition.source;
			if (!await _rapierCommitSourceProjection([_rapierPrefixSuffixDiff(held.before, portable)], 'document.typography', null, null, held.viewport, null, admitted)) return false;
			const after = _rapierSourceText();
			if (after === portable || Number(rapier.revision.settled) === held.stamp.documentRevision + 1) _rapierDocumentFonts.prepared(after);
			_rapierRestoreEditorViewport(held.viewport);
			return true;
		} catch (error) { if (_rapierMutationStampSharesDocument(held.stamp)) showToast(_rapierErrorWords(error, 'Couldn’t change the font.'), 'error'); return false; }
		finally { held.busy = false; if (session === held && held.closed) session = null; if (!session?.busy) wait(false); }
		try {
			if (held.segments.some(segment => segment.cells) && typeof _rapierPlanTableCells !== 'function' && !await _rapierPartReady('tables', 'Tables')) return false;
			const splices = [], spans = _rapierCurrentBodyBlockSpans();
			for (let index = 0; index < held.segments.length; index++) {
				const segment = held.segments[index], block = held.format.blocksBefore[index];
				if (segment.start >= segment.end) continue;
				const changed = segment.cells ? _rapierPlanTableCells(block.raw, segment.cells, (cell, words, start, end) => _rapierPlanFont(cell, family, start, end, {tableCell: true}))
					: _rapierPlanFont(block.raw, family, segment.start, segment.end);
				if (changed == null) throw new Error('Select the words within one paragraph or table cell.');
				const span = spans.find(row => row.id === block.id);
				if (!span) throw new Error('Document changed. Open Fonts again.');
				if (changed !== block.raw) splices.push({pos: _rapierCanonicalOffsetOfBody(span.start), removed: block.raw, inserted: changed});
			}
			splices.sort((a, b) => b.pos - a.pos);
			const candidate = _rapierTransformSplices(held.before, splices);
			const portable = await _rapierDocumentFonts.materialize(candidate, {force: true});
			if (portable !== candidate) splices.push(_rapierPrefixSuffixDiff(candidate, portable));
			if (!chosen(held) || fontState !== _rapierDocumentFonts.stateKey()) return false;
			const admitted = () => _rapierMutationStampIsCurrent(held.stamp) && _rapierSourceText() === held.before &&
				rapier.view.restoreToken === held.intent &&
				fontState === _rapierDocumentFonts.stateKey() && !rapier.composition.block && !rapier.composition.source;
			_rapierUiClosePicker('heading', false);
			rapierFocusEditingHost();
			_rapierRestoreSelectionBookmark(held.bookmark);
			const places = [held.bookmark?.startId, held.bookmark?.endId].map(id => rapier.document.blocks.findIndex(block => block.id === id));
			if (splices.length && !await _rapierCommitSourceProjection(splices, 'document.typography', null, null, held.viewport, null, admitted)) return false;
			const after = _rapierSourceText();
			const [first, last] = places.map(place => rapier.document.blocks[place]?.id);
			if (first != null && last != null) {
				Object.assign(held.bookmark, {startId: first, endId: last});
				rapier.view.caret = {blockId: last, offset: held.bookmark.endOffset, at: _rapierNow(), authority: rapier.identity.authority};
			}
			if (_rapierMutationStampSharesDocument(held.stamp) && (after === portable || Number(rapier.revision.settled) === held.stamp.documentRevision + 1) && fontState === _rapierDocumentFonts.stateKey()) {
				_rapierDocumentFonts.prepared(after);
				_rapierRestoreSelectionBookmark(held.bookmark);
				_rapierRestoreEditorViewport(held.viewport);
			}
			return true;
		} catch (error) { if (_rapierMutationStampSharesDocument(held.stamp)) showToast(_rapierErrorWords(error, 'Couldn’t change the font.'), 'error'); return false; }
		finally { held.busy = false; if (session === held && held.closed) session = null; if (!session?.busy) wait(false); }
	}
	return Object.freeze({open, choose, cancel, selectionChanged, ownsFocus: () => !!session?.busy && current(session)});
})();

function _rapierFontCommand() {
	return { id: 'document.font', label: 'Font', family: 'size', group: 'format', glyph: 'T', keywords: ['typeface', 'family'],
		section: true, run: () => _rapierFontPicker.open() };
}

function _rapierFontSheetOpen(options = null) {
	if (options?.default !== true) return _rapierFontPicker.open();
	if (!_rapierRequireFeature('defaultDocumentFont', {source: 'default-document-font'})) return false;
	let before = _rapierSourceText(), stamp = Object.freeze(_rapierMutationStamp());
	let busy = false;
	const el = (tag, cls, text) => { const node = document.createElement(tag); if (cls) node.className = cls; if (text != null) node.textContent = text; return node; };
	const overlay = el('dialog', 'settings-overlay rapier-font-overlay open'), panel = el('section', 'settings-panel rapier-pop rapier-font-sheet');
	overlay.setAttribute('aria-labelledby', 'rapier-font-title');
	const body = el('div', 'settings-panel__body'), title = el('h2', 'settings-panel__title', 'Default document font'); title.id = 'rapier-font-title';
	const list = el('div', 'rapier-font-choices'), status = el('p', 'rapier-font-status');
	status.setAttribute('role', 'status'); status.hidden = true;
	const actions = el('div'); actions.setAttribute('data-pop-row', '');
	const add = el('button', 'rapier-draw-chip', 'Add font'), done = el('button', 'rapier-draw-chip', 'Cancel');
	add.type = done.type = 'button'; add.dataset.pop = 'affirm'; done.dataset.pop = 'affirm'; actions.append(add, done);
	const input = el('input'); input.type = 'file'; input.multiple = true; input.hidden = true;
	input.accept = '.ttf,.otf,.woff,.woff2,.ttc,.otc,.zip,font/ttf,font/otf,font/woff,font/woff2,application/zip';
	body.append(title, list, status, actions, input); panel.append(body); overlay.append(panel);
	const dialog = _rapierBeginEngineDialog(overlay);
	dialog.blocking = () => busy;
	const note = value => { status.hidden = !value; status.textContent = value || ''; };
	const close = () => { if (!busy) dialog.close(true); };
	done.addEventListener('click', close);
	async function choose(family) {
		if (busy) return;
		if (!_rapierMutationStampIsCurrent(stamp) || _rapierSourceText() !== before) { note('Document changed. Open Fonts again.'); return; }
		busy = true; panel.setAttribute('aria-busy', 'true');
		const progress = _rapierProgressOver(overlay), popup = progress.open({label: 'Preparing font', after: 500});
		try {
			const changed = await _rapierDocumentFonts.chooseDefault(family, {current: () => overlay.isConnected &&
				_rapierMutationStampIsCurrent(stamp) && _rapierSourceText() === before});
			if (changed) dialog.close(false);
			else note('The document changed. Open Default document font again.');
		} catch (error) { if (overlay.isConnected) note(_rapierErrorWords(error, 'Couldn’t add the font.')); else showToast(_rapierErrorWords(error, 'Couldn’t add the font.'), 'error'); }
		finally { busy = false; panel.removeAttribute('aria-busy'); popup.end(); progress.release(); }
	}
	async function removeFont(font) {
		if (busy) return;
		busy = true; panel.setAttribute('aria-busy', 'true'); note('');
		try {
			const removed = await _rapierDocumentFonts.remove([font.id], {document: true});
			if (removed) { before = _rapierSourceText(); stamp = Object.freeze(_rapierMutationStamp()); paint(); }
			else note('Document changed. Open Fonts again.');
		} catch (error) { if (overlay.isConnected) note(_rapierErrorWords(error, 'Couldn’t remove ' + (font.family || font.name) + '.')); }
		finally { busy = false; panel.removeAttribute('aria-busy'); }
	}
	function paint() {
		list.replaceChildren();
		const selectedFont = RapierPreferences.read('defaultDocumentFont');
		const row = (id, label, font, parent) => {
			const button = el('button', 'rapier-draw-chip rapier-font-choice'); button.type = 'button'; button.dataset.fontId = id;
			const name = el('span', 'rapier-font-name', label); button.append(name);
			name.style.fontFamily = font ? globalThis.RapierDrawFonts.fontFaceFamily(font) : globalThis.RapierDrawHouse?.houseFont(id) ? _rapierHouseChipCss(id) : globalThis.RapierMarkdownSpec.fontFamilyCss(id || 'sans');
			if (font) {
				void _rapierDocumentFonts.preview(font).catch(() => {});
				button.append(el('span', 'rapier-font-detail', (font.axes?.length ? 'Variable' : font.subfamily || String(font.weight || 400)) + ' · ' + font.id.slice(-6)));
			}
			button.setAttribute('aria-pressed', String(selectedFont === id));
			button.addEventListener('click', () => void choose(id));
			if (!font) { parent.append(button); return; }
			const wrap = el('div', 'rapier-font-row');
			const drop = el('button', 'rapier-draw-chip rapier-font-remove', 'Remove');
			drop.type = 'button'; drop.dataset.fontRemove = font.id; drop.setAttribute('aria-label', 'Remove ' + label);
			drop.addEventListener('click', () => void removeFont(font));
			wrap.append(button, drop);
			parent.append(wrap);
		};
		const defaults = el('div', 'rapier-font-defaults');
		for (const [id, label] of [['', 'Factory default'], ['serif', 'Serif'], ['mono', 'Mono'], ['hand', 'Hand'], ...(globalThis.RapierDrawHouse?.HOUSE_NAMES || []).map(name => [name, name])]) row(id, label, null, defaults);
		list.append(defaults);
		const records = [];
		for (const raw of _rapierDocumentFonts.fonts()) {
			try { records.push(globalThis.RapierDrawFonts.admitFonts([raw])[0]); }
			catch (_) { note('A font in your library is unreadable. Add its original file again.'); }
		}
		records.sort((a, b) => a.family.localeCompare(b.family) || a.id.localeCompare(b.id));
		if (records.length) list.append(el('h3', 'rapier-font-section', 'Your fonts'));
		for (const font of records) row(font.id, font.family || font.name, font, list);
	}
	add.addEventListener('click', () => { if (!busy) { input.value = ''; input.click(); } });
	input.addEventListener('change', async () => {
		const files = [...(input.files || [])]; input.value = '';
		if (!files.length || busy) return;
		busy = true; panel.setAttribute('aria-busy', 'true'); note('');
		const progress = _rapierProgressOver(overlay), popup = progress.open({label: 'Adding fonts', after: 500});
		try {
			const result = await _rapierDocumentFonts.add(files);
			paint(); note(result.refused.map(row => row.name + ': ' + row.reason).join('\n'));
		} catch (error) { note(String(error.message || error)); }
		finally { busy = false; panel.removeAttribute('aria-busy'); popup.end(); progress.release(); }
	});
	paint(); _rapierPopArrange(actions);
	void _rapierPersonalStore.ready.then(() => { if (overlay.isConnected) paint(); });
	done.focus({preventScroll: true});
	return true;
}
