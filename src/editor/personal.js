const _rapierPersonal = globalThis.__rapierServerRenderHost === true ? null : (() => {
	let applying = false, pendingBrushes = 0;
	const pendingPreferences = new Map(), pendingDrawing = new Map();
	const transient = globalThis.RapierBenchSession?.active === true || globalThis.RapierPlatform?.host?.lockedNotes === true || RAPIER_STORAGE_FORBIDDEN === true;
	const drawKeys = () => ({..._rapierDrawPart?.keys(), exportDialect: 'rapier:export.pandocDialect'});
	async function apply(profile) {
		if (transient) return;
		applying = true;
		try {
			const keys = drawKeys(), brushes = [];
			for (const [key, row] of Object.entries(profile.records)) {
				const value = row.value;
				if (key.startsWith('preference/')) {
					const name = key.slice(11), spec = RapierStorage.preferences[name];
					if (!spec || pendingPreferences.has(name) || value == null || typeof value !== typeof spec.fallback || spec.values && !spec.values.includes(value) || spec.pattern && !new RegExp(spec.pattern).test(value)) continue;
					if (name === 'defaultDocumentFont' && value.startsWith('f')) {
						const key = 'font/' + value, asset = profile.records[key]?.value;
						try {
							if (!asset) throw new Error('Default font missing from your fonts.');
							_rapierPersonalStore.validateAsset(key, profile.blobs[asset.content]);
						} catch (error) { showToast(_rapierErrorWords(error, 'Couldn’t apply the default font.'), 'error'); continue; }
					}
					if (RapierPreferences.read(name) !== value) RapierPreferences.write(name, value);
				} else if (key.startsWith('drawing/') && _rapierDrawPart) {
					const name = key.slice(8), storageKey = keys[name];
					if (pendingDrawing.has(name)) continue;
					if (storageKey && (typeof value === 'string' || value === null)) {
						if (value === null) localStorage.removeItem(storageKey); else localStorage.setItem(storageKey, value);
						if (name === 'textDefaults') _rapierDrawPart.state.textDefaults = null;
					}
					else if (name === 'paintFits' && typeof value === 'string') _rapierDrawPart.fits(value);
				} else if (key.startsWith('brush/') && value && _rapierDrawPart) { const brush = profile.blobs[value.content]; _rapierPersonalStore.validateAsset(key, brush); brushes.push(brush); }
			}
			if (!pendingBrushes && _rapierDrawPart && Object.keys(profile.records).some(key => key.startsWith('brush/')))
				_rapierDrawPart.brushes(row => typeof row?.id !== 'string' || !Object.hasOwn(profile.records, 'brush/' + row.id), brushes);
			_rapierDrawPart?.applied();
			globalThis._rapierNotesPart?.applied();
		} finally { applying = false; }
	}
	const owner = _rapierPersonalStore;
	owner.subscribe(async profile => { await apply(profile); plugins.scan(); plugins.fulfil(); });
	const travels = globalThis.RapierPersonal.personalTravels;
	const changed = () => { if (!transient) globalThis._rapierNotesPart?.sync?.changed?.('settings'); };
	const report = error => showToast(_rapierErrorWords(error, 'Couldn’t save your settings.'), 'error');
	const plugins = (() => {
		const KEYS = ['math', 'mermaid', 'ocr', 'letters-field', 'letters-relief', 'letters-leaf', 'letters-arabesque', 'letters-silhouette', 'letters-gothic', 'letters-sugar', 'letters-illuminated-1490', 'letters-tuscan-1845', 'letters-renaissance-alphabet', 'pdf'], DECLINED = 'rapier:plugin:declined';
		const declined = () => { try { return new Set(JSON.parse(localStorage.getItem(DECLINED) || '[]')); } catch (_) { return new Set(); } };
		const mark = (key, on) => { try { const set = declined(); if (on) set.add(key); else set.delete(key); localStorage.setItem(DECLINED, JSON.stringify([...set])); } catch (_) {} };
		const provider = key => key === 'pdf' ? globalThis.RapierPdfPlugin : _rapierProviders[key];
		const here = key => { const p = provider(key); return !p ? 'none' : key === 'pdf' ? (p.state().installed ? 'ready' : p.state().downloading || p.state().error ? 'busy' : 'absent') : p.status; };
		const wished = key => owner.values('plugin/')[key] === true;
		const activeWish = key => !transient && wished(key) && !declined().has(key);
		function record(key) { if (transient) return; mark(key, false); if (!wished(key)) owner.set('plugin/' + key, true).then(changed).catch(report); }
		function fulfil() { if (transient || typeof window.RapierPlatform?.resources?.ensure === 'function') return; for (const key of KEYS) {
			if (key === 'ocr' && !_rapierProviders.ocr && wished(key) && !declined().has(key) && typeof RapierParts !== 'undefined' && RapierParts.has('ocr')) {
				void RapierParts.need('ocr').then(() => { const p = _rapierProviders.ocr; if (p && p.status === 'absent') Promise.resolve(p.install()).catch(() => {}); }, () => {});
				continue;
			}
			if (key === 'pdf' && !globalThis.RapierPdfPlugin && wished(key) && !declined().has(key) && typeof RapierParts !== 'undefined' && RapierParts.has('pdf')) {
				void RapierParts.need('pdf').then(() => { const p = globalThis.RapierPdfPlugin; if (p && here(key) === 'absent') Promise.resolve(p.install()).catch(() => {}); }, () => {});
				continue;
			}
			if (wished(key) && !declined().has(key) && here(key) === 'absent') Promise.resolve(provider(key).install()).catch(() => {});
		} }
		for (const key of KEYS) if (key !== 'pdf') addEventListener('rapier:' + key + 'plugin', event => { if (event.detail?.installed) record(key); else if (event.detail?.status === 'absent') fulfil(); });
		return {record, fulfil, activeWish, decline: key => { if (!transient) mark(key, true); }, scan: () => { if (!transient) for (const key of KEYS) if (here(key) === 'ready') record(key); }};
	})();
	for (const field of Object.keys(RapierStorage.preferences)) if (travels('preference/' + field)) RapierPreferences.subscribe(field, value => {
		if (applying) return;
		const token = {}; pendingPreferences.set(field, token);
		owner.set('preference/' + field, value).then(changed).catch(report).finally(() => { if (pendingPreferences.get(field) === token) pendingPreferences.delete(field); });
	});
	const ready = owner.ready.then(async () => {
		if (transient) return;
		const {records} = await owner.snapshot();
		for (const field of Object.keys(RapierStorage.preferences)) if (travels('preference/' + field) && !records['preference/' + field] && RapierPreferences.chosen(field)) await owner.set('preference/' + field, RapierPreferences.read(field));
		await recordDrawing(records);
		plugins.scan();
	});
	async function recordDrawing(records) {
		for (const [field, key] of Object.entries(drawKeys())) { const value = localStorage.getItem(key); if (value !== null && !records['drawing/' + field]) await owner.set('drawing/' + field, value); }
		if (_rapierDrawPart) for (const row of _rapierDrawPart.ownBrushes()) if (!records['brush/' + row.id]) await owner.putAsset('brush/' + row.id, {id: row.id, name: row.name, notes: row.notes, myb: row.myb});
	}
	addEventListener('rapier:part', event => {
		if (!transient && (event.detail?.id === 'ocr' || event.detail?.id === 'pdf') && event.detail.status === 'ready') { plugins.scan(); return; }
		if (transient || event.detail?.id !== 'drawing' || event.detail.status !== 'ready') return;
		ready.then(async () => { const profile = await owner.snapshot(); await apply(profile); await recordDrawing(profile.records); }).catch(report);
	});
	ready.catch(report);
	if (!transient) Promise.all([ready, _rapierBootFactsPublished]).then(() => (globalThis.requestIdleCallback || setTimeout)(async () => {
		const host = globalThis.RapierPlatform?.environment;
		try {
			await owner.firstDay(new Date().toISOString().slice(0, 10));
			if (host?.native) { await host.ready(); if (host.firstDay) await owner.firstDay(host.firstDay); }
		} catch (_) {}
	}), () => {});
	return Object.freeze({...owner, ready,
		declinePlugin: plugins.decline,
		pluginWished: plugins.activeWish,
		async restore(entry) { await ready; const out = await owner.restore(entry); changed(); return out; },
		async snapshot() { await ready; return owner.snapshot(); },
		fonts() { return Object.values(owner.values('font/')).filter(Boolean); },
		async addFont(font) { await ready; await owner.putAsset('font/' + font.id, font); changed(); },
		rememberDrawing(key, value) {
			if (applying) return;
			const token = {}; pendingDrawing.set(key, token);
			void owner.set('drawing/' + key, value).then(changed).catch(report).finally(() => { if (pendingDrawing.get(key) === token) pendingDrawing.delete(key); });
		},
		async brushes(rows, before) {
			pendingBrushes++;
			try {
				await ready;
				const body = row => ({id: row.id, name: row.name, notes: row.notes, myb: row.myb});
				for (const row of rows) { const prior = before.find(old => old.id === row.id); if (!prior || JSON.stringify(body(prior)) !== JSON.stringify(body(row))) await owner.putAsset('brush/' + row.id, body(row)); }
				for (const row of before) if (!rows.some(next => next.id === row.id)) await owner.set('brush/' + row.id, null);
				changed();
			} finally { pendingBrushes--; }
		}
	});
})();
