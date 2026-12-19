// SPDX-License-Identifier: AGPL-3.0-only
(() => {
	const convertedWords = count => count + (count === 1 ? ' file' : ' files') + ' converted';
	const C = globalThis.RapierJxlConvert;
	const LANES = Math.max(2, Math.min(4, Number(globalThis.navigator?.hardwareConcurrency) || 2));
	const QUALITY_WORDS = Object.freeze({high: 'High', veryhigh: 'Very high', lossless: 'Lossless'});
	const START_MODE = 'high';
	const JXL_VERSION = (() => { try { return JSON.parse('RAPIER_JXL_VERSION'); } catch (_) { return null; } })();
	const UPLOAD_KB = (() => { try { return JSON.parse('RAPIER_JXL_UPLOAD_KB'); } catch (_) { return null; } })();
	const ANDROID_APP = 'https://play.google.com/store/apps/details?id=app.rapier&referrer=utm_source%3Djxl-page';
	let view = null, revision = 0;
	const make = (tag, cls, text) => { const node = document.createElement(tag); if (cls) node.className = cls; if (text !== undefined) node.textContent = text; return node; };
	const size = bytes => bytes < 1024 ? bytes + ' B' : bytes < 1048576 ? (bytes / 1024).toFixed(bytes < 10240 ? 1 : 0) + ' KB' : bytes < 1073741824 ? (bytes / 1048576).toFixed(bytes < 10485760 ? 2 : 1) + ' MB' : (bytes / 1073741824).toFixed(2) + ' GB';
	const percent = r => { const change = Math.round((1 - r.size / r.before) * 100); return change > 0 ? change + '% smaller' : change < 0 ? -change + '% larger' : 'same size'; };

	const anchor = (label, href) => { const link = make('a', '', label); link.href = href; link.target = '_blank'; link.rel = 'noopener'; return link; };
	function about() {
		const list = _rapierInfoSheetShow('rapier-jxl', C.ABOUT);
		for (const [label, href] of C.LINKS) { const item = make('li'); item.append(anchor(label, href)); list.append(item); }
	}
	const ADVANCED = Object.freeze({
		sides: Object.freeze(C.ADVANCED.sides.map(side => [side, side ? String(side) : 'Original']))});
	function arrowKeys(group, buttons) {
		group.addEventListener('keydown', event => {
			const step = {ArrowRight: 1, ArrowLeft: -1, ArrowDown: 1, ArrowUp: -1}[event.key];
			if (!step) return;
			const list = buttons(), at = list.findIndex(button => button.hasAttribute('data-active')), next = list[(at + step + list.length) % list.length];
			event.preventDefault(); next.click(); next.focus();
		});
	}
	function advancedPart() {
		const node = make('div', 'settings-disclosure-shell rapier-jxl-view__advanced rapier-jxl-view__full'), id = 'rapier-jxl-advanced';
		const title = make('button', 'settings-disclosure-title rapier-jxl-view__advanced-title'), glyph = make('span', 'settings-disclosure-title__glyph');
		title.type = 'button'; title.setAttribute('aria-expanded', 'false'); title.setAttribute('aria-controls', id); glyph.setAttribute('aria-hidden', 'true');
		title.append(make('span', 'rapier-jxl-view__label', 'Advanced'), glyph);
		const shell = make('div', 'settings-disclosure'), inner = make('div', 'settings-disclosure__inner'), body = make('div', 'rapier-jxl-view__advanced-body');
		shell.id = id; shell.dataset.open = 'false'; shell.setAttribute('aria-hidden', 'true'); shell.inert = true;
		const part = {node, title, shell, onChange: null};
		const joined = (label, choices, chosen) => {
			const group = make('div', 'theme-switcher theme-switcher--joined theme-switcher--onoff');
			group.setAttribute('role', 'radiogroup'); group.setAttribute('aria-label', label);
			for (const [value, words] of choices) {
				const button = make('button', 'theme-switcher__btn onoff-btn', words);
				button.type = 'button'; button.dataset.value = String(value); button.setAttribute('role', 'radio');
				group.append(button);
			}
			const control = {group, value: null, set(value) {
				control.value = value;
				for (const each of group.children) if (each.getAttribute('role') === 'radio') { const on = each.dataset.value === String(value); each.toggleAttribute('data-active', on); each.setAttribute('aria-checked', String(on)); each.tabIndex = on ? 0 : -1; }
				_rapierSwitchSlide(group);
			}};
			group.addEventListener('click', event => {
				const button = event.target.closest('button[data-value]');
				if (!button || Number(button.dataset.value) === control.value) return;
				control.set(Number(button.dataset.value)); chosen();
			});
			arrowKeys(group, () => [...group.children]);
			return control;
		};
		const onoff = (label, chosen, under) => {
			const stack = make('div', 'settings-switch-stack'), group = make('div', 'theme-switcher theme-switcher--joined theme-switcher--onoff');
			const button = make('button', 'theme-switcher__btn onoff-btn');
			group.dataset.switchLabel = label; group.setAttribute('role', 'group'); group.setAttribute('aria-label', label);
			button.type = 'button'; button.setAttribute('role', 'switch');
			let below = null;
			const control = {on: false, set(on) {
				control.on = on;
				button.textContent = label + ': ' + (on ? 'On' : 'Off'); button.toggleAttribute('data-active', on); button.setAttribute('aria-checked', String(on));
				if (below) { below.dataset.open = String(on); below.inert = !on; if (on) _rapierSwitchSlide(under); }
			}};
			group.append(button); stack.append(group);
			if (under) { below = make('div', 'settings-disclosure settings-switch-stack__under'); const holder = make('div', 'settings-disclosure__inner'); holder.append(under); below.append(holder); stack.append(below); }
			button.addEventListener('click', () => { control.set(!control.on); chosen(); });
			control.set(false);
			control.node = stack;
			return control;
		};
		const labelled = (words, ...nodes) => { const box = make('div', 'rapier-jxl-view__part'); box.append(make('p', 'rapier-jxl-view__label', words), ...nodes); return box; };
		const changed = () => part.onChange?.(part.read());
		const limitField = make('input', 'navigator-outline-filter rapier-jxl-view__limit');
		limitField.type = 'text'; limitField.inputMode = 'decimal'; limitField.autocomplete = 'off'; limitField.spellcheck = false;
		limitField.placeholder = 'No limit'; limitField.setAttribute('aria-label', 'Size limit');
		part.limit = {value: 0, field: limitField, set(bytes) { part.limit.value = bytes; limitField.value = bytes ? C.bytesWords(bytes) : ''; limitField.removeAttribute('aria-invalid'); }};
		const typed = () => {
			const bytes = C.limitOf(limitField.value);
			if (bytes === null) { limitField.setAttribute('aria-invalid', 'true'); return; }
			if (bytes === part.limit.value) { part.limit.set(bytes); return; }
			part.limit.set(bytes); changed();
		};
		limitField.addEventListener('change', typed);
		limitField.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); typed(); limitField.blur(); } });
		part.side = joined('Longer side', ADVANCED.sides, changed);
		part.location = onoff('Remove location', changed);
		part.read = () => ({limit: part.limit.value, side: part.side.value, location: !part.location.on});
		part.set = ({limit, side, location} = {}) => {
			if (limit !== undefined) part.limit.set(limit);
			if (side !== undefined) part.side.set(side);
			if (location !== undefined) part.location.set(!location);
		};
		part.limit.set(0); part.side.set(0);
		body.append(labelled('Size limit:', limitField), labelled('Longer side:', part.side.group), part.location.node);
		inner.append(body); shell.append(inner); node.append(title, shell);
		title.addEventListener('click', () => {
			const open = shell.dataset.open !== 'true';
			shell.dataset.open = String(open); shell.inert = !open; shell.setAttribute('aria-hidden', String(!open)); title.setAttribute('aria-expanded', String(open));
			if (open) for (const group of body.querySelectorAll('.theme-switcher')) _rapierSwitchSlide(group);
		});
		return part;
	}
	const STORED = Object.freeze({quality: 'jxlQuality', effort: 'jxlEffort', limit: 'jxlSizeLimit', side: 'jxlLongerSide', removeLocation: 'jxlRemoveLocation'});
	const SESSION_KEY = 'rapier:jxl:session', SESSION_OPEN = 'rapier:jxl:open', SESSION_DB = 'rapier:jxl-session', SESSION_STORE = 'sessions';
	let sessionDb = null;
	const sessionBags = () => {
		const out = [];
		try { if (typeof localStorage === 'object' && localStorage) out.push(localStorage); } catch (_) {}
		try { if (typeof sessionStorage === 'object' && sessionStorage && !out.includes(sessionStorage)) out.push(sessionStorage); } catch (_) {}
		return out;
	};
	const sessionRead = key => { for (const bag of sessionBags()) { try { const v = bag.getItem(key); if (v) return v; } catch (_) {} } return null; };
	const sessionWrite = (key, val) => { for (const bag of sessionBags()) { try { if (val === null) bag.removeItem(key); else bag.setItem(key, val); } catch (_) {} } };
	function openSessionDb() {
		if (typeof indexedDB !== 'object' || !indexedDB) return Promise.resolve(null);
		sessionDb ||= new Promise(resolve => {
			try {
				const req = indexedDB.open(SESSION_DB, 1);
				req.onupgradeneeded = () => { if (!req.result.objectStoreNames.contains(SESSION_STORE)) req.result.createObjectStore(SESSION_STORE); };
				req.onsuccess = () => resolve(req.result);
				req.onerror = () => { sessionDb = null; resolve(null); };
			} catch (_) { sessionDb = null; resolve(null); }
		});
		return sessionDb;
	}
	const blobBytesOf = async blob => blob && typeof blob.arrayBuffer === 'function' ? new Uint8Array(await blob.arrayBuffer()) : null;
	function saveSession(self) {
		if (!self || self !== view) return;
		const bags = sessionBags();
		if (!bags.length || typeof indexedDB !== 'object' || !indexedDB) return;
		let id = sessionRead(SESSION_KEY);
		const liveRows = self.rows.filter(r => !r.removed && r.file && !r.file._rapierHosted && !r.file._rapierAutoSave);
		if (!liveRows.length && !id) { sessionWrite(SESSION_OPEN, null); return; }
		if (!id) id = 's-' + Date.now() + '-' + Math.random().toString(36).slice(2);
		sessionWrite(SESSION_KEY, id);
		sessionWrite(SESSION_OPEN, liveRows.length ? '1' : null);
		if (self._savingSession) { self._saveSessionAgain = true; return; }
		const tab = self.maker?.tab || 'still', to = self.to;
		const snap = liveRows.map(r => {
			const key = rowKey(self, r);
			const done = r.state === 'done' && r.result ? r.result : r.results.get(key) || null;
			return {
				row: r, file: r.file, name: r.name, outputName: r.outputName, customName: !!r.customName,
				side: r.side, location: r.location, crop: r.crop, cropPreview: r.cropPreview,
				doneKey: done ? key : null, done,
			};
		});
		self._savingSession = true;
		void (async () => {
			try {
				const rows = await Promise.all(snap.map(async s => {
					const fileBytes = s.row._idbFileBytes ||= await blobBytesOf(s.file);
					const cropPreviewBytes = s.cropPreview ? await blobBytesOf(s.cropPreview) : null;
					let result = null;
					if (s.done) {
						const {blob, ...rest} = s.done;
						const blobBytes = s.done._idbBlobBytes || await blobBytesOf(blob);
						if (blobBytes) try { Object.defineProperty(s.done, '_idbBlobBytes', {value: blobBytes, configurable: true}); } catch (_) {}
						result = {...rest, blobBytes, blobType: blob?.type || 'image/jxl'};
					}
					return {
						fileBytes, fileType: s.file?.type || '', lastModified: s.file?.lastModified || 0,
						name: s.name, outputName: s.outputName, customName: s.customName,
						side: s.side, location: s.location, crop: s.crop,
						cropPreviewBytes, cropPreviewType: s.cropPreview?.type || 'image/png',
						doneKey: s.doneKey, result,
					};
				}));
				const db = await openSessionDb();
				if (!db) return;
				await new Promise(resolve => {
					let settled = false;
					const fin = () => { if (!settled) { settled = true; resolve(); } };
					try {
						const tx = db.transaction(SESSION_STORE, 'readwrite');
						const req = tx.objectStore(SESSION_STORE).put({tab, to, rows}, id);
						tx.oncomplete = tx.onerror = tx.onabort = fin;
						if (req) req.onsuccess = req.onerror = fin;
					} catch (_) { fin(); }
				});
			} catch (_) {}
			finally {
				self._savingSession = false;
				if (self._saveSessionAgain && self === view) { self._saveSessionAgain = false; saveSession(self); }
			}
		})();
	}
	function clearSession() {
		try {
			const id = sessionRead(SESSION_KEY);
			sessionWrite(SESSION_KEY, null);
			sessionWrite(SESSION_OPEN, null);
			if (id) void openSessionDb().then(db => {
				if (!db) return;
				try { db.transaction(SESSION_STORE, 'readwrite').objectStore(SESSION_STORE).delete(id); } catch (_) {}
			});
		} catch (_) {}
	}
	async function restoreSession(self) {
		try {
			if (!self || self !== view || !sessionBags().length) return;
			const id = sessionRead(SESSION_KEY);
			if (!id) return;
			const db = await openSessionDb();
			if (!db || self !== view || self.rows.length) return;
			const record = await new Promise(resolve => {
				try {
					const req = db.transaction(SESSION_STORE, 'readonly').objectStore(SESSION_STORE).get(id);
					req.onsuccess = () => resolve(req.result || null);
					req.onerror = () => resolve(null);
				} catch (_) { resolve(null); }
			});
			if (!record || self !== view || self.rows.length) return;
			if (record.to === 'svg' && self.to !== 'svg') configure({to: 'svg'});
			if (record.tab && record.tab !== 'still') self.maker?.show?.(record.tab, {address: false});
			if (Array.isArray(record.rows) && record.rows.length) {
				const hydrated = record.rows.map(r => {
					const file = r.file instanceof Blob ? r.file : r.fileBytes ? new File([r.fileBytes], r.name || 'picture', {type: r.fileType || '', lastModified: r.lastModified || Date.now()}) : null;
					const cropPreview = r.cropPreview instanceof Blob ? r.cropPreview : r.cropPreviewBytes ? new Blob([r.cropPreviewBytes], {type: r.cropPreviewType || 'image/png'}) : null;
					let result = null;
					if (r.result) {
						if (r.result.blob instanceof Blob) result = r.result;
						else if (r.result.blobBytes) {
							const {blobBytes, blobType, ...rest} = r.result;
							result = {...rest, blob: new Blob([blobBytes], {type: blobType || 'image/jxl'})};
						}
					}
					return {...r, file, cropPreview, result};
				}).filter(r => r.file);
				if (hydrated.length) enqueue(self, hydrated.map(r => r.file), null, 0, hydrated);
			}
		} catch (_) {}
	}
	const stored = field => { try { return typeof RapierPreferences === 'object' ? RapierPreferences.read(STORED[field]) : undefined; } catch (_) { return undefined; } };
	const store = (field, value) => { try { if (typeof RapierPreferences === 'object') RapierPreferences.write(STORED[field], value); } catch (_) {} };
	function build() {
		const root = make('div', 'rapier-jxl-view'), title = make('div', 'rapier-jxl-view__title', 'JPEG XL converter');
		root.setAttribute('role', 'dialog'); root.setAttribute('aria-modal', 'true'); root.setAttribute('aria-label', 'JPEG XL converter');
		const bar = make('div', 'rapier-jxl-view__bar'), shut = make('button', 'navigator-close');
		shut.type = 'button'; shut.setAttribute('aria-label', 'close');
		shut.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>';
		const info = make('button', 'settings-info-btn'), heading = make('div', 'rapier-jxl-view__heading');
		info.type = 'button'; info.setAttribute('aria-label', 'about rapier-jxl'); info.setAttribute('aria-haspopup', 'dialog');
		info.innerHTML = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="10"></circle><line x1="12" y1="16" x2="12" y2="12"></line><line x1="12" y1="8" x2="12.01" y2="8"></line></svg>';
		heading.append(title);
		bar.append(heading, shut);
		const alone = typeof _rapierConverterAlone === 'function' && _rapierConverterAlone();
		const modeRow = !alone && typeof _rapierCreateModeSelector === 'function' ? _rapierCreateModeSelector({labeled: false, host: 'jxl'}) : null;
		const strip = make('div', 'rapier-jxl-view__strip'), stripHead = make('div', 'rapier-jxl-view__heading'), menu = make('div', 'rapier-jxl-view__menu');
		const kebab = make('button', 'icon-btn rapier-jxl-view__kebab');
		kebab.type = 'button'; kebab.setAttribute('aria-label', 'modes'); kebab.setAttribute('aria-expanded', 'false'); kebab.setAttribute('aria-controls', 'rapier-jxl-menu');
		const glyph = document.getElementById('btn-overflow')?.querySelector('svg');
		if (glyph) kebab.append(glyph.cloneNode(true));
		else kebab.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/></svg>';
		menu.id = 'rapier-jxl-menu'; menu.hidden = true;
		stripHead.append(make('div', 'rapier-jxl-view__title', 'JPEG XL converter'), info);
		strip.append(stripHead, kebab);
		if (modeRow) { menu.append(modeRow); bar.hidden = true; }
		else { strip.hidden = true; if (alone) { bar.hidden = true; root.classList.add('rapier-jxl-view--alone'); } else heading.append(info); }
		const body = make('div', 'rapier-jxl-view__body');
		const pick = make('label', 'settings-action-btn rapier-jxl-view__pick'), input = make('input'), pickText = C.pickLabel(make('span'));
		pick.append(pickText, input);
		input.type = 'file'; input.accept = 'image/*,video/*,.jxl,.exr,.hdr,.dng,.heic,.heif'; input.multiple = true;
		const group = make('div', 'theme-switcher theme-switcher--joined theme-switcher--onoff');
		group.setAttribute('role', 'radiogroup'); group.setAttribute('aria-label', 'Quality');
		const modes = Object.keys(C.QUALITY).map(mode => {
			const button = make('button', 'theme-switcher__btn onoff-btn', QUALITY_WORDS[mode]);
			button.type = 'button'; button.dataset.mode = mode; button.setAttribute('role', 'radio'); button.setAttribute('aria-checked', String(mode === START_MODE));
			button.toggleAttribute('data-active', mode === START_MODE);
			button.tabIndex = mode === START_MODE ? 0 : -1;
			return button;
		});
		group.append(...modes);
		const switchOf = (label, cls) => { const node = make('div', 'theme-switcher theme-switcher--joined theme-switcher--onoff' + (cls ? ' ' + cls : '')); if (label) { node.setAttribute('role', 'radiogroup'); node.setAttribute('aria-label', label); } return node; };
		const choose = (text, cls) => { const button = make('button', 'theme-switcher__btn onoff-btn' + (cls ? ' ' + cls : ''), text); button.type = 'button'; return button; };
		const quick = make('div', 'rapier-jxl-view__quick'), openers = switchOf('', 'rapier-jxl-view__openers');
		const qualityOpen = choose(''), effortOpen = choose('');
		for (const opener of [qualityOpen, effortOpen]) { opener.setAttribute('aria-haspopup', 'true'); opener.setAttribute('aria-expanded', 'false'); }
		openers.append(qualityOpen, effortOpen);
		const qualityDrop = switchOf('Quality', 'rapier-jxl-view__drop'), effortDrop = switchOf('Effort', 'rapier-jxl-view__drop');
		for (const mode of Object.keys(C.QUALITY)) { const button = choose(QUALITY_WORDS[mode]); button.dataset.mode = mode; button.setAttribute('role', 'radio'); qualityDrop.append(button); }
		for (let level = C.STILL_EFFORT.min; level <= C.STILL_EFFORT.max; level++) { const button = choose(String(level)); button.dataset.effort = String(level); button.setAttribute('role', 'radio'); effortDrop.append(button); }
		qualityDrop.hidden = effortDrop.hidden = true;
		quick.append(openers, qualityDrop, effortDrop);
		const effortRow = make('div', 'rapier-jxl-view__effort'), slider = make('input'), seek = make('span', 'rapier-draw-seek'), track = make('span', 'rapier-draw-seek-track'), head = document.createElementNS('http://www.w3.org/2000/svg', 'svg'), ring = document.createElementNS('http://www.w3.org/2000/svg', 'circle'), level = make('output', 'rapier-jxl-view__effort-level');
		effortRow.setAttribute('role', 'group'); effortRow.setAttribute('aria-label', 'Effort');
		slider.type = 'range'; slider.min = String(C.STILL_EFFORT.min); slider.max = String(C.STILL_EFFORT.max); slider.step = '1'; slider.value = String(C.STILL_EFFORT.start); slider.setAttribute('aria-label', 'Effort');
		track.setAttribute('aria-hidden', 'true'); head.setAttribute('class', 'rapier-draw-seek-head'); head.setAttribute('viewBox', '0 0 24 24'); head.setAttribute('aria-hidden', 'true');
		for (const [name, value] of [['cx', '12'], ['cy', '12'], ['r', '10']]) ring.setAttribute(name, value);
		head.append(ring); seek.append(track, head, level, slider);
		effortRow.classList.add('rapier-jxl-view__effort--range');
		effortRow.append(make('span', 'rapier-jxl-view__end', 'Fast'), seek, make('span', 'rapier-jxl-view__end', 'Small'));
		const quality = make('div', 'rapier-jxl-view__part'), effort = make('div', 'rapier-jxl-view__part');
		quality.append(make('p', 'rapier-jxl-view__label', 'Quality:'), group);
		quality.classList.add('rapier-jxl-view__full'); effort.classList.add('rapier-jxl-view__full');
		const effortLabel = make('p', 'rapier-jxl-view__label', 'Effort:');
		effort.append(effortLabel, effortRow);
		C.liftToLabel(seek, level, effortLabel);
		const advanced = advancedPart();
		const status = make('div', 'rapier-jxl-view__status'), line = make('div', 'rapier-progress__bar rapier-jxl-view__line'), cancel = make('button', 'settings-action-btn', 'Cancel');
		cancel.type = 'button'; status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite');
		const summary = make('div', 'rapier-jxl-view__summary'), count = make('div', 'rapier-jxl-view__count');
		summary.append(count, cancel);
		const list = make('ul', 'rapier-jxl-view__list'), all = make('button', 'settings-action-btn rapier-jxl-view__all', 'Download all as zip');
		all.type = 'button';
		const help = make('p', 'rapier-jxl-view__note');
		const files = make('div', 'rapier-jxl-view__files');
		files.append(line, summary, help, list, all);
		const fold = make('div', 'rapier-jxl-view__fold');
		fold.append(pick, files, quick, quality, effort, advanced.node);
		const links = make('div', 'rapier-tool-footer rapier-jxl-view__links'), linkLine = make('p', 'rapier-tool-footer__line');
		const release = JXL_VERSION ? [['rapier-jxl ' + JXL_VERSION, 'https://github.com/jackskip22/rapier-jxl/releases/tag/v' + JXL_VERSION]] : [];
		const android = typeof _rapierAndroidBrowser === 'function' && _rapierAndroidBrowser() ? [['Android app', ANDROID_APP]] : [];
		linkLine.append(...[...release, ...C.LINKS, ...android].map(([label, href]) => anchor(label, href)));
		links.append(linkLine);
		const more = make('section', 'rapier-jxl-view__more'), moreTitle = make('h2', 'rapier-jxl-view__title', C.COMPARE.title), facts = make('ul', 'rapier-jxl-view__facts');
		moreTitle.id = 'rapier-jxl-compare'; more.setAttribute('aria-labelledby', moreTitle.id);
		for (const fact of C.COMPARE.lines.filter(line => !(alone && /on your device/i.test(line)))) facts.append(make('li', 'rapier-jxl-view__note', UPLOAD_KB ? fact.replace('{upload}', UPLOAD_KB) : fact.replace(' about {upload} KB,', '')));
		more.append(moreTitle, facts, make('p', 'rapier-jxl-view__note', C.COMPARE.basis));
		const scene = make('section', 'rapier-jxl-view__more'), sceneTitle = make('h2', 'rapier-jxl-view__title', C.SCENE.title), stage = make('div', 'rapier-jxl-scene__stage');
		sceneTitle.id = 'rapier-jxl-scene'; scene.setAttribute('aria-labelledby', sceneTitle.id);
		scene.append(sceneTitle, make('p', 'rapier-jxl-view__note', C.SCENE.note), stage);
		const clipBlock = spec => {
			const local = spec.local !== false;
			const section = make('section', 'rapier-jxl-view__more'), title = make('h2', 'rapier-jxl-view__title', spec.title), slot = make('div', 'rapier-jxl-view__example rapier-jxl-view__example--full'), note = make('p', 'rapier-jxl-view__note' + (local ? '' : ' rapier-jxl-view__note--center'));
			title.id = spec.id; section.setAttribute('aria-labelledby', title.id);
			section.append(title, slot);
			if (spec.credit) section.append(make('p', 'rapier-jxl-view__note', spec.credit));
			section.append(note);
			return {spec, section, slot, note, shown: null, near: null};
		};
		const example = clipBlock({...C.EXAMPLE, id: 'rapier-jxl-example'}), clip = clipBlock({...C.CLIP, id: 'rapier-jxl-clip'});
		const localNote = make('p', 'rapier-jxl-view__note', C.LOCAL_NOTE.join(' '));
		const big = {section: make('section', 'rapier-jxl-view__more'), title: make('h2', 'rapier-jxl-view__title', C.BIG.title), row: make('div', 'rapier-jxl-view__bigbar'),
			load: make('button', 'settings-action-btn', C.BIG.button), info: make('button', 'settings-info-btn'), box: make('div', 'rapier-jxl-view__big'), note: make('p', 'rapier-jxl-view__note rapier-jxl-view__note--center'), timer: 0, url: null, playing: false};
		big.title.id = C.BIG.id; big.section.setAttribute('aria-labelledby', big.title.id);
		big.load.type = 'button'; big.info.type = 'button'; big.info.setAttribute('aria-label', 'about progressive JPEG XL'); big.info.setAttribute('aria-haspopup', 'dialog');
		big.info.innerHTML = info.innerHTML;
		big.box.hidden = big.note.hidden = true; big.note.setAttribute('aria-live', 'polite');
		big.box.style.aspectRatio = C.BIG.width + ' / ' + C.BIG.height;
		big.row.append(big.load, big.box, big.info); big.section.append(big.title, big.row, big.note);
		_rapierJxlMakerPart.tabs(body, [fold, localNote, example.section, links, more, big.section, clip.section, _rapierToolAlso('/jxl')], [scene, _rapierToolAlso('/jxl')]);
		if (modeRow) body.prepend(strip, menu);
		root.append(bar, body);
		return {alone, info, root, title, shut, bar, strip, stripHead, kebab, menu, headingBox: heading, hasModes: !!modeRow, input, group, modes, qualityBox: quality, effortBox: effort, quick: {root: quick, qualityOpen, effortOpen, qualityDrop, effortDrop}, to: 'jxl', trace: '', effort: C.EFFORT.start, quality: C.QUALITY[START_MODE], limit: 0, side: 0, location: true, advanced, slider, seek, level, line, count, cancel, list, all, help, pick, pickText, more, scene, stage, clips: [example, clip], big, showing: null, following: null, pickPicture: null, rows: [], archived: {count: 0, done: 0, before: 0, after: 0}, takenNames: new Set(), nextWaiting: 0, lastOverall: 0, mode: START_MODE, look: '', smallerOnly: false, compare: null, before: false, running: false, controller: null, inert: [], wasFocus: null};
	}

	function clearPicture(self) {
		const row = self.showing;
		self.showing = null;
		row?.picture?.close();
		if (row) row.picture = null;
		self.pickPicture?.remove();
		self.pickPicture = null;
		filled(self);
		paintCompare(self);
	}
	function showPicture(self, row, manual = false) {
		if (self !== view || row.removed) return;
		if (self.showing !== row) {
			clearPicture(self); self.showing = row; self.before = false;
			row.picture = C.createPicture(shown => {
				if (self !== view || self.showing !== row || row.removed) return;
				const previous = self.pickPicture;
				if (!shown) { previous?.remove(); self.pickPicture = null; filled(self); return; }
				if (previous?.getAttribute('src') === shown.url) return;
				const image = make('img', 'rapier-jxl-view__pick-picture');
				image.alt = row.name; image.decoding = 'async'; image.src = shown.url;
				if (previous) previous.replaceWith(image); else self.pick.prepend(image);
				self.pickPicture = image;
				filled(self);
			});
			if (row.state === 'done') void row.picture.finish(row.result.blob);
			else void row.picture.source(row.file);
		}
		if (manual) self.pick.scrollIntoView({block: 'nearest'});
		paintCompare(self);
	}
	function hasWaitingRows(self) {
		for (let i = self.nextWaiting || 0; i < self.rows.length; i++) if (self.rows[i].state === 'waiting') return true;
		return false;
	}
	function followPicture(self, row) {
		if (self !== view || row.removed || row.state !== 'working' || self.following?.run === row.attempt) return;
		if (self.showing && (row.file?._rapierAutoSave || hasWaitingRows(self))) return;
		self.following = {row, run: row.attempt}; showPicture(self, row);
	}
	function sourcePicture(row) {
		if (!row.removed && row.owner === view && row.file) void row.picture?.source(row.file);
	}
	function finishPicture(row, blob) {
		if (row.removed || row.owner !== view) return;
		if (row.file && undrawable(row.file) && row.thumb) void row.thumb.finish(blob);
		if (row.file?._rapierAutoSave && (hasWaitingRows(row.owner) || row.owner.batchPending)) return;
		if (!row.owner.showing) showPicture(row.owner, row);
		else { if (row.owner.showing === row) row.owner.before = false; void row.picture?.finish(blob); }
	}
	function filled(of) {
		of.pick.toggleAttribute('data-filled', !!of.pickPicture || of.rows.some(row => row.state === 'working' || row.state === 'waiting'));
	}

	function paint(row) {
		const note = row.noteNode, download = row.downloadButton;
		let text = '';
		const r = row.result;
		const fileBytes = row.file ? row.file.size : row.size;
		if (row.state === 'waiting') text = size(fileBytes) + ' · waiting';
		else if (row.state === 'working') text = size(fileBytes) + (row.say ? ' · ' + row.say : '') + (row.progress > 0 && row.progress < 1 ? ' · ' + Math.round(row.progress * 100) + '%' : '');
		else if (row.state === 'failed' || row.state === 'stopped') text = row.say;
		else if (r.back) text = size(r.before) + ' → ' + size(r.size);
		else if (r.svg) text = size(r.before) + ' → ' + size(r.size) + ' · SVG';
		else if (r.frames) text = size(r.before) + ' → ' + size(r.size) + (r.video ? '' : ' · ' + percent(r)) + C.mediaNote(r);
		else if (unsaved(row)) text = size(r.before) + ' → ' + size(r.size) + ' · no smaller, so not saved';
		else if (r.jpegOut) text = size(r.before) + ' → ' + size(r.size) + ' · ' + percent(r) + ' · JPEG';
		else text = size(r.before) + ' → ' + size(r.size) + ' · ' + percent(r) + (r.side ? ' · ' + r.side + ' px' : '') + (r.located ? ' · location removed' : '') + (r.exact ? ' · restores your JPEG exactly' + (r.exactKept ? ' · lossy is no smaller' : '') : r.fallback ? ' · made lossless: ' + (globalThis.RapierPlatform?.environment?.native ? 'this device' : 'this browser') + ' could not open the smaller file' : r.jpeg ? (r.before > C.CARRY_BYTES ? ' · over ' + C.CARRY_BYTES / 1048576 + ' MB, so made from its pixels' : ' · ' + (r.mode === 'lossless' ? 'made from its pixels, so the JPEG can\'t be restored' : 'lossy')) : r.note === 'bits8' ? ' · kept at 8 bits' : r.note === 'colors' ? ' · converted to sRGB' : r.mode === 'lossless' ? ' · lossless' : '') + (r.refused ? ' · ' + (globalThis.RapierPlatform?.environment?.native ? 'this device' : 'this browser') + ' cannot open this file' : '');
		note.textContent = text;
		if (row.node) row.node.dataset.state = row.state;
		if (row.cropButton) row.cropButton.hidden = row.state === 'failed' || !isStillRow(row);
		if (row.editButton) row.editButton.hidden = row.state === 'failed';
		download.hidden = row.state !== 'done' || unsaved(row);
		if (row.customName && row.outputName && row.nameButton.textContent !== row.outputName) row.nameButton.textContent = row.outputName;
		row.nameButton.disabled = row.state !== 'done';
		media(row);
		if (row.owner?.showing === row) paintCompare(row.owner);
	}
	const unsaved = row => !!row.owner?.smallerOnly && row.state === 'done' && !!row.result && !row.result.back && !row.crop && row.result.size >= row.result.before;
	function paintCompare(of) {
		const box = of.compare;
		if (!box) return;
		const row = of.showing, r = row?.state === 'done' ? row.result : null;
		box.hidden = !r || !!r.frames || !!r.svg || !!r.back || !row.file;
		if (box.hidden) of.before = false;
		for (const button of box.children) {
			if (button.dataset.compare === 'after') button.textContent = r?.jpegOut ? 'JPEG' : 'JPEG XL';
			const on = (button.dataset.compare === 'before') === of.before;
			button.toggleAttribute('data-active', on);
			button.setAttribute('aria-checked', String(on));
		}
		_rapierSwitchSlide(box);
	}
	function compareTo(of, before) {
		const row = of.showing;
		if (!row || row.state !== 'done' || !row.picture || of.before === before) return;
		of.before = before;
		if (before) void row.picture.source(row.file); else void row.picture.finish(row.result.blob);
		paintCompare(of);
	}
	function compareBox(of) {
		const box = make('div', 'theme-switcher theme-switcher--joined theme-switcher--onoff rapier-jxl-view__compare');
		box.setAttribute('role', 'radiogroup'); box.setAttribute('aria-label', 'Compare');
		for (const [which, words] of [['before', 'Before'], ['after', 'JPEG XL']]) {
			const button = make('button', 'theme-switcher__btn onoff-btn', words);
			button.type = 'button'; button.dataset.compare = which; button.setAttribute('role', 'radio');
			button.addEventListener('click', () => compareTo(of, which === 'before'));
			box.append(button);
		}
		box.hidden = true;
		of.pick.after(box);
		return box;
	}
	function media(row) {
		const r = row.state === 'done' && row.result?.frames && !row.result.back ? row.result : null;
		if (row.shown?.result === r) return;
		row.shown?.node.remove(); row.shown?.end(); row.shown = null;
		if (!r) return;
		row.shown = {...C.showMade(r.blob, 'rapier-jxl-view__media', row.outputName), result: r};
		row.node.append(row.shown.node);
	}
	function overall(of = view, throttled = false) {
		if (!of) return;
		const now = performance.now();
		if (throttled && of.rows.length >= 24 && now - (of.lastOverall || 0) < 60) return;
		of.lastOverall = now;
		const a = of.archived || {count: 0, done: 0, before: 0, after: 0}, rows = of.rows;
		let liveDone = 0, liveFailed = 0, settled = a.count, working = false, partProgress = 0, before = a.before, after = a.after;
		for (let i = 0; i < rows.length; i++) {
			const row = rows[i], st = row.state;
			if (st === 'waiting') working = true;
			else if (st === 'working') { working = true; partProgress += row.progress || 0; }
			else {
				settled++;
				if (st === 'done' && row.result && !unsaved(row)) { liveDone++; before += row.result.before; after += row.result.size; }
				else if (st === 'failed') liveFailed++;
			}
		}
		const prep = !!of.batchPending || (of.preparing || 0) > 0;
		const total = a.count + rows.length, doneCount = a.done + liveDone;
		const fraction = total ? (settled + partProgress) / total : 0;
		of.line.style.setProperty('--rapier-progress', String(Math.min(1, fraction)));
		of.line.hidden = !(working || prep);
		of.line.toggleAttribute('data-running', (working && fraction < 0.02) || (prep && !working));
		of.count.textContent = !total ? (prep ? 'Reading the picture' : '') : (working ? settled + ' of ' + total : doneCount + ' of ' + total + ' converted') + (doneCount ? ' · ' + size(before) + ' → ' + size(after) : '') + (!working && liveFailed ? ' · ' + liveFailed + ' failed' : '');
		of.cancel.hidden = !of.running;
		if (working && !of.follow) {
			const words = (of.to === 'svg' ? 'Tracing ' : 'Converting ') + (total > 1 ? Math.min(settled + 1, total) + ' of ' + total : 'picture');
			if (!of.box) { of.box = _rapierProgressOpen({label: words, cancel: () => of.cancel.click()}); of.box.now(); }
			of.box.set(Math.min(1, fraction), words);
		} else if (of.box) { of.box.end(); of.box = null; }
		if (of.box) { of.line.hidden = true; of.count.parentElement.hidden = true; } else of.count.parentElement.hidden = false;
		of.all.hidden = liveDone < 2;
		of.pick.toggleAttribute('data-filled', !!of.pickPicture || working);
	}

	const PART = 'jxlcomplete', held = () => ['ready', 'carried', 'stored'].includes(RapierParts.status(PART)?.status);
	const unavailable = error => Object.assign(new Error(/^Google Play /.test(String(error?.message)) ? error.message : _rapierErrorWords(error, 'Not converted: needs JPEG XL complete')), {shown: true});
	function completeFor(self, row) {
		return async () => {
			if (!held()) await RapierParts.check(PART).catch(() => {});
			if (window.RapierPlatform?.environment.id === 'android' || ['carried', 'downloading', 'installing'].includes(RapierParts.status(PART)?.status)) { await _rapierPartWait(PART).catch(error => { throw unavailable(error); }); return; }
			if (held()) return;
			if (self.declined) throw Object.assign(new Error('Not converted: needs JPEG XL complete'), {shown: true});
			self.asking ||= (async () => {
				const bytes = RapierParts.pin(PART)?.bytes || 0;
				const yes = await rapierConfirm({title: 'Download JPEG XL complete?', message: '• ' + size(bytes) + ', once.\n• Converts videos and animations.\n• Works offline after.', confirmLabel: 'Download', plain: true}) === true;
				if (!yes) { self.declined = true; return false; }
				const popup = _rapierProgressOpen({label: 'Downloading JPEG XL complete'});
				const follow = ({detail: {id, status, progress}}) => {
					if (id !== PART) return;
					if (status === 'downloading') popup.set(progress > 0 ? progress : null, 'Downloading JPEG XL complete' + (progress > 0 ? ' · ' + Math.floor(progress * 100) + '%' : ''));
					else if (status === 'installing') popup.set(null, 'Starting JPEG XL complete');
				};
				addEventListener('rapier:part', follow);
				try { await RapierParts.need(PART); }
				catch (error) { popup.end(); throw unavailable(error); }
				finally { removeEventListener('rapier:part', follow); }
				if (row) { self.follow = {row, popup}; follow1(self, row); } else popup.end();
				return true;
			})().finally(() => { self.asking = null; });
			if (!await self.asking && !held()) throw Object.assign(new Error('Not converted: needs JPEG XL complete'), {shown: true});
		};
	}
	function follow1(self, row) {
		const follow = self.follow;
		if (!follow || follow.row !== row) return;
		if (row.state === 'working') follow.popup.set(row.progress > 0 && row.progress < 1 ? row.progress : null, 'Converting ' + row.name + (row.say ? ' · ' + row.say : ''));
		else { follow.popup.end(); self.follow = null; }
	}

	async function run() {
		const self = view;
		if (!self) return;
		if (self.running) { self.pumpLanes?.(); return; }
		self.running = true; self.controller = new AbortController();
		const signal = self.controller.signal;
		let out = false, activeLanes = 0, wakeDone = null, heavyGate = Promise.resolve();
		const takeHeavy = row => {
			if (!((row.file?.size || 0) > 524288) || ((self.quality === 100 || row.file?._rapierCarryJpeg) && !self.limit && !(row.side ?? self.side) && !row.crop && /\.(?:jpe?g|jpe|jfif)$/i.test(row.name || ''))) return null;
			let release;
			const prev = heavyGate;
			heavyGate = new Promise(done => { release = done; });
			return prev.then(() => release);
		};
		const lane = async () => {
			while (!out && !signal.aborted) {
				while (self.nextWaiting < self.rows.length && self.rows[self.nextWaiting].state !== 'waiting') self.nextWaiting++;
				const row = self.rows[self.nextWaiting];
				if (!row) return;
				row.state = 'working'; row.progress = 0; row.say = ''; row.stop = new AbortController();
				const attempt = row.attempt = {};
				const current = () => self === view && row.attempt === attempt && row.state === 'working' && !row.removed && !signal.aborted && !row.stop?.signal.aborted;
				paint(row); overall(self, true);
				if (!self.following) followPicture(self, row);
				let releaseHeavy = null;
				try {
					const waitHeavy = takeHeavy(row);
					if (waitHeavy) releaseHeavy = await waitHeavy;
					signal.throwIfAborted(); row.stop.signal.throwIfAborted();
					const key = rowKey(self, row), {to, quality, look, effort, limit, trace} = self, side = row.side ?? self.side, location = row.location ?? self.location, crop = row.crop || null;
					const made = await C.convert(row.file, {to, trace, quality, look, effort, maxBytes: limit, side, location, crop, complete: completeFor(self, row), signal: AbortSignal.any([signal, row.stop.signal]),
						say: text => { row.say = text; paint(row); follow1(self, row); },
						progress: value => {
							if (current() && value > 0 && (!row.progress || !self.following)) followPicture(self, row);
							row.progress = value; paint(row); overall(self, true); follow1(self, row);
						}});
					const {also, ...kept} = made;
					row.results.set(key, kept);
					if (also && to === 'jxl' && (!limit || also.size <= limit)) row.results.set(rowKey({to: 'jxl', effort, limit, side, location, look}, row, 100), also);
					if (kept.ext && !row.outputName.toLowerCase().endsWith(kept.ext)) {
						self.takenNames.delete(row.outputName.toLowerCase());
						const stem = row.customName ? row.outputName.replace(/\.(?:jxl|jpe?g|png|svg)$/i, '') : row.name;
						row.outputName = C.outputName(row.customName ? stem + kept.ext : stem, self.takenNames, kept.ext);
					}
					const now = row.results.get(rowKey(self, row));
					if (now) { row.result = now; row.state = 'done'; finishPicture(row, now.blob); saveSession(self); }
					else { row.state = 'waiting'; self.nextWaiting = Math.min(self.nextWaiting, self.rows.indexOf(row)); sourcePicture(row); }
				} catch (error) {
					row.picture?.stop();
					if (error?.name === 'AbortError') { row.state = 'stopped'; row.say = 'Canceled'; }
					else if (error?.code === 'IMAGE_CANCELLED' && (row.again = (row.again || 0) + 1) <= 3) { row.state = 'waiting'; self.nextWaiting = Math.min(self.nextWaiting, self.rows.indexOf(row)); }
					else if (C.exhausted(error)) {
						out = true; row.state = 'stopped'; row.say = 'Not converted: this device ran out of memory';
						self.help.textContent = 'This device ran out of memory. The files that finished are kept. Choose the rest again, a few at a time.';
					} else { row.state = 'failed'; row.say = C.refusal(error, row.file); }
				} finally { releaseHeavy?.(); }
				row.stop = null; row.attempt = null;
				if (row.removed) row.results.clear();
				paint(row); overall(self, true); follow1(self, row);
			}
		};
		self.pumpLanes = () => {
			while (!out && !signal.aborted && activeLanes < LANES) {
				while (self.nextWaiting < self.rows.length && self.rows[self.nextWaiting].state !== 'waiting') self.nextWaiting++;
				if (self.nextWaiting >= self.rows.length) break;
				activeLanes++;
				void lane().finally(() => {
					activeLanes--;
					if (!out && !signal.aborted) self.pumpLanes?.();
					if (activeLanes === 0) wakeDone?.();
				});
			}
		};
		try {
			await new Promise(done => {
				wakeDone = done;
				self.pumpLanes();
				if (activeLanes === 0) done();
			});
		}
		finally {
			self.pumpLanes = null;
			for (const row of self.rows) if (row.state === 'waiting') { row.picture?.stop(); row.state = 'stopped'; row.say = signal.aborted ? 'Canceled' : 'Not converted'; paint(row); }
			self.running = false; self.controller = null; overall(self);
			if (!signal.aborted) document.getElementById('sr-live')?.replaceChildren(document.createTextNode(convertedWords(self.rows.filter(row => row.state === 'done').length)));
			self.lastRunCanceled = signal.aborted;
			publishSettled(self);
		}
	}

	function publishSettled(self) {
		saveSession(self);
		if (self === view) try {
			const settings = settingsOf(self);
			self.settled?.(self.rows.map(row => {
				const result = row.state === 'done' && row.result === row.results.get(rowKey(self, row)) ? row.result : null;
				return {file: row.file, name: row.name, outputName: row.outputName, state: row.state, say: row.say, ...(result ? {before: result.before, size: result.size} : {})};
			}), {settings, canceled: self.lastRunCanceled, revision: self.revision});
		} catch (_) {}
	}

	const rowKey = (of, row, quality = of.quality) => [of.to === 'svg' ? 'svg' + (of.trace ? ':' + of.trace : '') : of.to === 'jpeg' ? 'jpeg' : quality, of.to !== 'jxl' ? '' : of.effort, of.to !== 'jxl' ? 0 : of.limit, of.to === 'jpeg' ? 0 : row ? row.side ?? of.side : of.side, of.to !== 'jxl' ? true : (row ? row.location ?? of.location : of.location), row?.crop ? C.cropKey(row.crop) : '', of.to !== 'jxl' ? '' : of.look || ''].join('|');
	const settingsOf = of => ({...(of.to === 'svg' ? {to: 'svg', ...(of.trace ? {trace: of.trace} : {})} : of.to === 'jpeg' ? {to: 'jpeg'} : {}), quality: of.quality, effort: of.effort, maxBytes: of.limit, side: of.side, location: of.location});
	function changed(of, closed = false) {
		if (of !== view) return;
		of.revision = ++revision;
		try { of.changed?.(settingsOf(of), {revision: of.revision, closed}); } catch (_) {}
	}
	function remake() {
		changed(view);
		for (const row of view.rows) {
			if (row.state === 'working') continue;
			const hit = row.results.get(rowKey(view, row));
			if (hit) { row.result = hit; row.state = 'done'; finishPicture(row, hit.blob); }
			else if (row.file) { row.state = 'waiting'; view.nextWaiting = 0; sourcePicture(row); }
			paint(row);
		}
		overall(); void run();
	}
	function seekTo(of) {
		const {min, max, long, slow} = C.STILL_EFFORT, value = C.effortOf(of.slider.value, C.STILL_EFFORT);
		of.seek.style.setProperty('--seek-frac', String((value - min) / (max - min)));
		of.seek.classList.toggle('rapier-jxl-view__seek--slow', value === slow);
		of.seek.classList.toggle('rapier-jxl-view__seek--long', value === long);
		of.level.textContent = String(value);
		of.slider.setAttribute('aria-valuetext', 'Effort ' + value);
	}

	const SVG_NS = 'http://www.w3.org/2000/svg';
	function featherIcon(kind) {
		const svg = document.createElementNS(SVG_NS, 'svg');
		svg.setAttribute('width', '20'); svg.setAttribute('height', '20'); svg.setAttribute('viewBox', '0 0 24 24');
		svg.setAttribute('fill', 'none'); svg.setAttribute('stroke', 'currentColor'); svg.setAttribute('stroke-width', '2');
		svg.setAttribute('stroke-linecap', 'round'); svg.setAttribute('stroke-linejoin', 'round'); svg.setAttribute('aria-hidden', 'true');
		const specs = kind === 'crop'
			? [['path', {d: 'M6.13 1L6 16a2 2 0 0 0 2 2h15'}], ['path', {d: 'M1 6.13L16 6a2 2 0 0 1 2 2v15'}]]
			: kind === 'edit'
			? [['path', {d: 'M17 3a2.828 2.828 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5L17 3z'}]]
			: [['line', {x1: '18', y1: '6', x2: '6', y2: '18'}], ['line', {x1: '6', y1: '6', x2: '18', y2: '18'}]];
		for (const [tag, attrs] of specs) {
			const el = document.createElementNS(SVG_NS, tag);
			for (const [k, val] of Object.entries(attrs)) el.setAttribute(k, val);
			svg.append(el);
		}
		return svg;
	}

	function add(files) {
		if (!view || !files.length) return;
		const self = view, L = typeof _rapierLargePhotoPart === 'object' ? _rapierLargePhotoPart : null;
		self.help.textContent = '';
		const hosted = files.every(f => f?._rapierHosted || f?._rapierAutoSave);
		const candidates = L && self.to !== 'svg' && !hosted && !(self.side > 0 && self.side <= C.RECOMMENDED_SIDE)
			&& files.some(f => f && f.size >= 4096 && !/^video\//.test(f.type || '') && !/\.(?:mp4|m4v|mov|webm|ogv|mkv|avi|jxl|gif|svg|dng)$/i.test(f.name || ''));
		if (!candidates) { enqueue(self, files, null, 0); return; }
		void (async () => {
			const reading = _rapierProgressOpen({label: files.length > 1 ? 'Reading pictures' : 'Reading picture'});
			reading.now();
			let checks;
			try {
				checks = await Promise.all(files.map(async file => {
					const info = await L.inspectLarge(file);
					return info ? {file, ...info} : null;
				}));
			} finally { reading.end(); }
			const large = checks.filter(Boolean);
			if (view !== self) return;
			if (!large.length) { enqueue(self, files, null, 0); return; }
			const choice = await L.ask(large, self.root);
			if (!choice || view !== self) return;
			enqueue(self, files, new Set(large.map(item => item.file)), choice.downsize ? C.RECOMMENDED_SIDE : 0);
		})();
	}

	function reencodeRow(self, row) {
		if (view !== self || row.removed || !row.file) return;
		if (row.state === 'working') row.stop?.abort();
		const hit = row.results.get(rowKey(self, row));
		if (hit) {
			row.result = hit; row.state = 'done'; finishPicture(row, hit.blob);
		} else {
			row.state = 'waiting';
			const at = self.rows.indexOf(row);
			if (at >= 0) self.nextWaiting = Math.min(self.nextWaiting, at);
			if (row.cropPreview) void row.picture?.finish(row.cropPreview);
			else sourcePicture(row);
		}
		paint(row); changed(self); overall(self, self.running);
		if (!self.running && row.state === 'done') publishSettled(self);
		else void run();
	}

	function isStillRow(row) {
		const file = row.file;
		if (!file || row.result?.frames || row.result?.back) return false;
		return !/^video\//.test(file.type || '') && !/\.(?:mp4|m4v|mov|webm|ogv|mkv|avi|jxl|gif|svg|dng)$/i.test(file.name || '');
	}

	function openRowDetails(self, row) {
		if (view !== self || row.removed || !row.file) return;
		const overlay = make('dialog', 'link-dialog__overlay'), titleId = 'rapier-jxl-row-details-title';
		overlay.style.setProperty('z-index', '2150');
		overlay.setAttribute('role', 'dialog'); overlay.setAttribute('aria-labelledby', titleId);
		const dialog = make('div', 'link-dialog');
		const title = make('div', 'link-dialog__title', 'Image details');
		title.id = titleId;
		const nameLabel = make('label', 'link-dialog__label', 'File name');
		nameLabel.htmlFor = 'rapier-jxl-row-name-input';
		const nameInput = make('input', 'link-dialog__input');
		nameInput.id = 'rapier-jxl-row-name-input'; nameInput.type = 'text'; nameInput.spellcheck = false;
		nameInput.value = row.outputName;
		dialog.append(title, nameLabel, nameInput);

		const still = isStillRow(row);
		let chosenSide = row.side ?? self.side, locToggle = null;
		if (still) {
			const sideLabel = make('div', 'link-dialog__label', 'Longer side');
			const sideGroup = make('div', 'theme-switcher theme-switcher--joined theme-switcher--onoff');
			sideGroup.setAttribute('role', 'radiogroup'); sideGroup.setAttribute('aria-label', 'Longer side');
			const sideOptions = [[0, 'Original'], [C.RECOMMENDED_SIDE, String(C.RECOMMENDED_SIDE)], ...C.ADVANCED.sides.filter(s => s > 0).map(s => [s, String(s)])];
			const syncSide = val => {
				chosenSide = val;
				for (const btn of sideGroup.children) if (btn.getAttribute('role') === 'radio') {
					const on = Number(btn.dataset.value) === val;
					btn.toggleAttribute('data-active', on);
					btn.setAttribute('aria-checked', String(on));
					btn.tabIndex = on ? 0 : -1;
				}
				_rapierSwitchSlide(sideGroup);
			};
			for (const [val, words] of sideOptions) {
				const btn = make('button', 'theme-switcher__btn onoff-btn', words);
				btn.type = 'button'; btn.dataset.value = String(val); btn.setAttribute('role', 'radio');
				btn.addEventListener('click', () => syncSide(val));
				sideGroup.append(btn);
			}
			arrowKeys(sideGroup, () => [...sideGroup.children]);
			syncSide(chosenSide);

			const locWrap = make('label', 'link-dialog__toggle');
			locToggle = make('input');
			locToggle.type = 'checkbox'; locToggle.setAttribute('role', 'switch');
			locToggle.checked = !(row.location ?? self.location);
			locWrap.append(locToggle, make('span', '', 'Remove location'));
			dialog.append(sideLabel, sideGroup, locWrap);
		}

		const actions = make('div', 'link-dialog__actions');
		const cancelBtn = make('button', 'link-dialog__btn', 'Cancel'), saveBtn = make('button', 'link-dialog__btn link-dialog__btn--primary', 'Save');
		cancelBtn.type = saveBtn.type = 'button';
		actions.append(make('span', 'link-dialog__spacer'), cancelBtn, saveBtn);
		dialog.append(actions); overlay.append(dialog);

		const priorFocus = document.activeElement;
		let closed = false;
		const closeDetails = () => {
			if (closed) return;
			closed = true; if (overlay.open) overlay.close?.(); overlay.remove();
			try { priorFocus?.focus?.({preventScroll: true}); } catch (_) {}
		};
		const applyDetails = () => {
			if (view !== self || row.removed) { closeDetails(); return; }
			const ext = row.result?.ext || (self.to === 'svg' ? '.svg' : /\.jxl$/i.test(row.name) ? '.png' : '.jxl');
			const rawName = nameInput.value.trim().replace(/[\x00-\x1f\x7f<>:"/\\|?*]/g, '_');
			if (rawName && rawName !== row.outputName) {
				self.takenNames.delete(row.outputName.toLowerCase());
				const withExt = rawName.toLowerCase().endsWith(ext) ? rawName : rawName.replace(/\.(?:jxl|jpe?g|png|svg)$/i, '') + ext;
				row.outputName = C.outputName(withExt, self.takenNames, ext);
				row.customName = true;
				row.nameButton.textContent = row.outputName;
			}
			let needsEncode = false;
			if (still) {
				const nextLoc = !locToggle.checked;
				if (chosenSide !== (row.side ?? self.side)) { row.side = chosenSide; needsEncode = true; }
				if (nextLoc !== (row.location ?? self.location)) { row.location = nextLoc; needsEncode = true; }
			}
			closeDetails();
			saveSession(self);
			if (needsEncode) reencodeRow(self, row);
		};
		cancelBtn.addEventListener('click', closeDetails);
		saveBtn.addEventListener('click', applyDetails);
		overlay.addEventListener('pointerdown', event => { if (event.target === overlay) closeDetails(); });
		overlay.addEventListener('cancel', event => { event.preventDefault(); closeDetails(); });
		overlay.addEventListener('keydown', event => {
			if (event.key === 'Enter' && event.target === nameInput) { event.preventDefault(); applyDetails(); }
		});
		document.body.append(overlay);
		overlay.showModal?.();
		if (still) for (const g of dialog.querySelectorAll('.theme-switcher')) _rapierSwitchSlide(g);
		nameInput.focus({preventScroll: true});
	}

	async function openRowCrop(self, row) {
		if (view !== self || row.removed || !isStillRow(row) || !_rapierJxlCropPart) return;
		const outcome = await _rapierJxlCropPart.open(row.file, row.crop, self.root);
		if (!outcome || view !== self || row.removed) return;
		row.crop = outcome.crop;
		row.cropPreview = outcome.preview || null;
		thumbPaint(row);
		saveSession(self);
		reencodeRow(self, row);
	}

	function thumbShow(self, row) {
		if (self !== view || row.removed || !row.file || row.thumb) return;
		row.thumb = C.createPicture(shown => {
			if (self !== view || row.removed) return;
			row.thumbImg?.remove(); row.thumbImg = null;
			if (!shown) return;
			const img = make('img', 'rapier-jxl-view__thumb-img');
			img.alt = ''; img.decoding = 'async'; img.src = shown.url;
			row.thumbNode.append(img); row.thumbImg = img;
		});
		thumbPaint(row);
	}
	const undrawable = file => file.type === 'image/x-exr' || /\.(?:exr|hdr|jxr)$/i.test(file.name || '');
	function thumbPaint(row) {
		if (!row.thumb || !row.file) return;
		if (row.cropPreview) void row.thumb.finish(row.cropPreview);
		else if (!undrawable(row.file)) void row.thumb.source(row.file);
		else if (row.state === 'done' && row.result) void row.thumb.finish(row.result.blob);
	}
	function thumbHide(self, row, leaving = false) {
		row.thumb?.close(); row.thumb = null; row.thumbImg?.remove(); row.thumbImg = null;
		if (leaving && row.thumbNode) self.thumbsNear?.unobserve?.(row.thumbNode);
	}
	function thumbsNear(self) {
		if (self.thumbsNear !== undefined) return self.thumbsNear;
		self.thumbRows = new WeakMap();
		self.thumbsNear = typeof IntersectionObserver === 'function' ? new IntersectionObserver(entries => {
			for (const entry of entries) {
				const row = self.thumbRows.get(entry.target);
				if (!row) continue;
				if (entry.isIntersecting) thumbShow(self, row); else thumbHide(self, row);
			}
		}, {root: self.list.closest('.rapier-jxl-view__body'), rootMargin: '50% 0px'}) : null;
		return self.thumbsNear;
	}

	function enqueue(self, files, largeSet, largeSide, restored = null) {
		if (view !== self || !files.length) return;
		const fragment = document.createDocumentFragment();
		for (let idx = 0; idx < files.length; idx++) {
			const file = files[idx], saved = restored?.[idx] || null;
			if (!file) continue;
			const rowSide = saved ? saved.side ?? null : largeSet?.has(file) ? largeSide : null;
			const row = {file, size: file.size, owner: self, side: rowSide, location: saved ? saved.location ?? null : null, crop: saved?.crop || null, cropPreview: saved?.cropPreview || null, customName: !!saved?.customName, state: 'waiting', progress: 0, say: '', results: new Map(), result: null, picture: null, thumb: null, thumbImg: null};
			const node = make('li', 'rapier-jxl-view__row'), thumb = make('div', 'rapier-jxl-view__thumb'), thumbBar = make('div', 'rapier-jxl-view__thumb-bar');
			const cropBtn = make('button', 'rapier-jxl-view__thumb-btn rapier-jxl-view__crop');
			const editBtn = make('button', 'rapier-jxl-view__thumb-btn rapier-jxl-view__edit');
			const remove = make('button', 'navigator-close rapier-jxl-view__thumb-btn');
			cropBtn.type = editBtn.type = remove.type = 'button';
			cropBtn.setAttribute('aria-label', 'Crop ' + file.name);
			editBtn.setAttribute('aria-label', 'Edit details for ' + file.name);
			remove.setAttribute('aria-label', 'Remove ' + file.name);
			cropBtn.append(featherIcon('crop')); editBtn.append(featherIcon('edit')); remove.append(featherIcon('close'));
			const cropSlot = make('div', 'rapier-jxl-view__thumb-slot');
			cropSlot.append(cropBtn);
			cropBtn.hidden = !isStillRow(row);
			thumbBar.append(cropSlot, editBtn, remove);
			thumb.append(thumbBar);

			const main = make('div', 'rapier-jxl-view__row-main'), text = make('div', 'rapier-jxl-view__row-text'), actions = make('div', 'rapier-jxl-view__row-actions');
			const download = make('button', 'settings-action-btn rapier-jxl-view__row-download', 'Download');
			const name = make('button', 'rapier-jxl-view__row-name', file.name);
			name.type = 'button'; name.disabled = true; name.setAttribute('aria-label', 'Show ' + file.name);
			name.addEventListener('click', () => { if (row.state === 'done') showPicture(self, row, true); });
			const note = make('div', 'rapier-jxl-view__row-note');
			row.nameButton = name; row.noteNode = note; row.downloadButton = download; row.cropButton = cropBtn; row.editButton = editBtn;
			text.append(name, note);
			download.type = 'button'; download.hidden = true;
			download.addEventListener('click', () => save(row.result.blob, row.outputName, {mtime: row.file?.lastModified || 0, sourceName: row.name, custom: !!row.customName}));
			cropBtn.addEventListener('click', () => void openRowCrop(self, row));
			editBtn.addEventListener('click', () => openRowDetails(self, row));
			remove.addEventListener('click', () => {
				row.removed = true; row.stop?.abort();
				thumbHide(self, row, true); row.cropPreview = null;
				if (self.following?.row === row) self.following = null;
				if (self.showing === row) clearPicture(self);
				const at = self.rows.indexOf(row);
				self.takenNames.delete(row.outputName.toLowerCase());
				if (self.nextWaiting > at) self.nextWaiting--;
				self.rows.splice(at, 1); node.remove(); row.shown?.end(); row.results.clear(); row.result = null; row.file = null; row._idbFileBytes = null; overall(self);
				changed(self); saveSession(self);
				if (!self.running && self.rows.length) publishSettled(self);
				(self.list.children[at]?.querySelector('.navigator-close') || self.pick.querySelector('input'))?.focus();
			});
			row.thumbNode = thumb;
			const near = thumbsNear(self);
			if (near) { self.thumbRows.set(thumb, row); near.observe(thumb); }
			actions.append(download); main.append(text, actions); node.append(thumb, main); fragment.append(node);
			row.node = node; row.name = saved?.name || file.name;
			if (saved?.outputName) {
				const ext = saved.result?.ext || defaultExt(self, file);
				row.outputName = C.outputName(saved.outputName, self.takenNames, ext);
				if (row.customName) row.nameButton.textContent = row.outputName;
			} else row.outputName = C.outputName(row.name, self.takenNames, defaultExt(self, file));
			if (saved?.result && saved.doneKey === rowKey(self, row)) {
				row.results.set(saved.doneKey, saved.result);
				row.result = saved.result;
				row.state = 'done';
			}
			self.rows.push(row); paint(row);
			if (row.state === 'done') finishPicture(row, row.result.blob);
		}
		self.list.append(fragment); changed(self); overall(self, self.running); saveSession(self);
		if (self.rows.some(r => r.state === 'waiting')) void run();
		else if (!self.running && self.rows.length) publishSettled(self);
	}
	async function save(blob, name, meta = {}) {
		if (typeof window.RapierMcpApp?.saveFile === 'function') {
			if (!await window.RapierMcpApp.saveFile(blob, name)) showToast('Couldn’t save ' + name, 'error');
			return;
		}
		if (typeof window.RapierPlatform?.files?.exportArtifact !== 'function') {
			const link = make('a'), url = URL.createObjectURL(blob);
			link.href = url; link.download = name;
			if (meta?.mtime > 0) link.dataset.mtime = String(Math.trunc(meta.mtime));
			if (meta?.sourceName) link.dataset.sourceName = meta.sourceName;
			if (meta?.custom) link.dataset.customName = '1';
			document.body.append(link); link.click(); link.remove();
			setTimeout(() => URL.revokeObjectURL(url), /iPhone|iPad|iPod/.test(navigator.userAgent) || navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1 ? 60000 : 4000);
			return;
		}
		const place = {}, saved = await _download(blob, name, place);
		if (saved === null) showToast('Couldn’t save ' + name, 'error');
		else if (saved === true && place.where) showToast('Saved ' + (place.name || name) + place.where, 'success');
	}
	function saveAll() {
		const readyRows = view.rows.filter(row => row.state === 'done' && !unsaved(row));
		const done = readyRows.map(row => ({name: row.outputName, blob: row.result.blob, crc: row.result.crc, size: row.result.size, mtime: row.file?.lastModified || 0}));
		const zips = C.zipSeries(done);
		const zipMtime = readyRows[0]?.file?.lastModified || 0;
		void (async () => { for (const [at, zip] of zips.entries()) {
			if (at) await new Promise(next => setTimeout(next, 600));
			const base = view.to === 'svg' ? 'rapier-svg' : 'rapier-jxl';
			await save(zip.blob, zips.length === 1 ? base + '.zip' : base + '-' + (at + 1) + '.zip', {mtime: zipMtime});
		} })();
	}

	function adopt(fresh) {
		const early = document.querySelector('[data-rapier-early-part="jxl"]');
		if (!early) return fresh;
		early._rapierEarlyRetire?.();
		const chosen = [...early.querySelector('input[type="file"]')?.files || []];
		early.remove();
		fresh.chosen = chosen;
		for (const sheet of document.querySelectorAll('style[data-rapier-early-sheet]')) sheet.remove();
		const held = [early, ...early.querySelectorAll('[data-rapier-early-inert]')];
		for (const node of held) { node.inert = false; delete node.dataset.rapierEarlyInert; }
		early.removeAttribute('data-rapier-early-part');
		for (const node of early.querySelectorAll('[style=""]')) node.removeAttribute('style');
		overall(fresh);
		if (!early.isEqualNode(fresh.root)) return fresh;
		const at = node => {
			const steps = [];
			for (; node !== fresh.root; node = node.parentNode) steps.unshift(Array.prototype.indexOf.call(node.parentNode.childNodes, node));
			return steps.reduce((parent, index) => parent.childNodes[index], early);
		};
		const kept = {...fresh, root: early};
		for (const [key, value] of Object.entries(fresh)) {
			if (key !== 'root' && value instanceof Node) kept[key] = at(value);
			else if (Array.isArray(value) && value.length && value.every(item => item instanceof Node)) kept[key] = value.map(at);
		}
		kept.big = Object.fromEntries(Object.entries(fresh.big).map(([key, value]) => [key, value instanceof Node ? at(value) : value]));
		return kept;
	}

	function open() {
		if (view) return;
		if (!_rapierJxlEncoderPresent()) {
			document.querySelector('[data-rapier-early-part="jxl"]')?.remove();
			showToast('This copy has no JPEG XL encoder.', 'error');
			return;
		}
		view = adopt(build());
		view.revision = ++revision;
		const {root} = view;
		view.wasFocus = document.activeElement;
		for (const node of document.body.children) if (!node.inert && node.id !== 'toast-root' && node.id !== 'sr-live') { node.inert = true; view.inert.push(node); }
		document.body.append(root);
		view.maker = _rapierJxlMakerPart.bind(root, {save, complete: state => face.complete(state)});
		_rapierSwitchSlide(view.group);
		const notices = document.getElementById('toast-root');
		if (notices) { view.notices = {root: notices, home: notices.parentElement}; root.append(notices); if (typeof _rapierScheduleToastLift === 'function') _rapierScheduleToastLift(); }
		if (typeof _rapierBackHold === 'function') _rapierBackHold();
		if (typeof _rapierDoorPathMark === 'function') _rapierDoorPathMark('jxl', true);
		if (typeof _rapierRenderDocumentHead === 'function') _rapierRenderDocumentHead();
		document.documentElement.classList.remove('rapier-jxl-start');
		view.input.addEventListener('change', () => { add([...view.input.files]); view.input.value = ''; });
		view.shut.addEventListener('click', close);
		if (typeof _rapierRenderModeSelector === 'function') _rapierRenderModeSelector();
		const showMenu = show => { view.menu.hidden = !show; view.kebab.setAttribute('aria-expanded', String(show)); if (show) for (const group of view.menu.querySelectorAll('.theme-switcher, .settings-mode-row')) _rapierSwitchSlide?.(group); };
		view.kebab.addEventListener('click', () => showMenu(view.menu.hidden));
		root.addEventListener('pointerdown', event => { if (!view.menu.hidden && !view.menu.contains(event.target) && !view.kebab.contains(event.target)) showMenu(false); });
		root.addEventListener('keydown', event => { if (event.key === 'Escape' && !view.menu.hidden) { event.stopPropagation(); showMenu(false); view.kebab.focus(); } }, true);
		view.info.addEventListener('click', about);
		view.cancel.addEventListener('click', () => { view.controller?.abort(); view.following = null; clearPicture(view); });
		view.all.addEventListener('click', saveAll);
		for (const button of view.modes) button.addEventListener('click', () => {
			if (button.dataset.mode === view.mode) return;
			setQuality(view, C.QUALITY[button.dataset.mode]);
			remake();
		});
		view.advanced.onChange = read => { remember(read); remake(); };
		{
			const limit = stored('limit');
			view.advanced.set({limit: Number.isSafeInteger(limit) && limit >= C.ADVANCED.limitRange[0] && limit <= C.ADVANCED.limitRange[1] ? limit : 0,
				side: C.ADVANCED.sides.includes(stored('side')) ? stored('side') : 0, location: stored('removeLocation') !== true});
			Object.assign(view, view.advanced.read());
			setQuality(view, stored('quality') ?? C.QUALITY[START_MODE], false);
			const savedEffort = stored('effort');
			if (Number.isInteger(savedEffort) && savedEffort >= C.STILL_EFFORT.min && savedEffort < C.STILL_EFFORT.slow) {
				view.effort = savedEffort;
				view.slider.value = String(savedEffort);
			}
		}
		const {qualityOpen, effortOpen, qualityDrop, effortDrop} = view.quick;
		const toggle = (drop, opener) => { const show = drop.hidden; dropQuick(view); drop.hidden = !show; opener.toggleAttribute('data-active', show); opener.setAttribute('aria-expanded', String(show)); };
		qualityOpen.addEventListener('click', () => toggle(qualityDrop, qualityOpen));
		effortOpen.addEventListener('click', () => toggle(effortDrop, effortOpen));
		qualityDrop.addEventListener('click', event => { const mode = event.target.closest('[data-mode]')?.dataset.mode; if (!mode) return; dropQuick(view); view.modes.find(button => button.dataset.mode === mode)?.click(); });
		effortDrop.addEventListener('click', event => {
			const level = Number(event.target.closest('[data-effort]')?.dataset.effort); if (!level) return; dropQuick(view);
			if (level === C.STILL_EFFORT.slow && level !== view.effort) { const of = view; void slowChosen().then(yes => { if (yes && view === of) configure({effort: level}); }); return; }
			if (level < C.STILL_EFFORT.slow) store('effort', level);
			configure({effort: level});
		});
		root.addEventListener('pointerdown', event => { if (!view.quick.root.contains(event.target)) dropQuick(view); });
		paintQuick(view);
		view.slider.addEventListener('input', () => seekTo(view));
		view.slider.addEventListener('change', () => void effortChosen(view));
		seekTo(view);
		view.group.addEventListener('keydown', event => {
			const step = {ArrowRight: 1, ArrowLeft: -1, ArrowDown: 1, ArrowUp: -1}[event.key];
			if (!step) return;
			const at = view.modes.findIndex(button => button.hasAttribute('data-active')), next = view.modes[(at + step + view.modes.length) % view.modes.length];
			event.preventDefault(); next.click(); next.focus();
		});
		root.addEventListener('keydown', event => { if (event.key !== 'Escape' || event.defaultPrevented || document.querySelector('dialog.link-dialog__overlay[open], #rapier-jxl-large-photo.open, .rapier-video-trim-backdrop, #rapier-converter-pro.open, #rapier-converter-feedback.open, #rapier-converter-copies.open, #rapier-converter-smaller-jpeg.open, .rapier-jxl-view__tip[data-open]')) return; event.preventDefault(); if (!dropQuick(view) && !view.alone) close(); });
		root.addEventListener('dragover', event => { if (event.dataTransfer?.types.includes('Files')) { event.preventDefault(); view.pick.toggleAttribute('data-over', true); } });
		root.addEventListener('dragleave', event => { if (!root.contains(event.relatedTarget)) view.pick.removeAttribute('data-over'); });
		root.addEventListener('drop', event => { if (!event.dataTransfer?.files.length) return; event.preventDefault(); view.pick.removeAttribute('data-over'); add([...event.dataTransfer.files]); });
		root.addEventListener('paste', event => { const files = C.pastedFiles(event.clipboardData); if (files.length) { event.preventDefault(); add(files); } });
		sceneWhenNear(view);
		for (const block of view.clips) clipWhenNear(view, block);
		bigWhenPressed(view);
		overall();
		view.pick.querySelector('input').focus({preventScroll: true});
		if (typeof _rapierWhenRuntime === 'function' && typeof _rapierInflateVendor === 'function')
			queueMicrotask(() => { if (view) _rapierWhenRuntime('rapier-jxl-worker').then(() => _rapierInflateVendor('rapier-jxl-worker')).catch(() => {}); });
		if (view.chosen?.length) { const chosen = view.chosen; view.chosen = null; view.input.value = ''; add(chosen); }
		else void restoreSession(view);
	}
	function sceneWhenNear(self) {
		if (!_rapierPartAvailable('jxlscene')) { self.scene.hidden = true; return; }
		self.near = new IntersectionObserver(entries => {
			if (!entries.some(entry => entry.isIntersecting)) return;
			self.near.disconnect(); self.near = null;
			RapierParts.check('jxlscene').catch(() => {}).then(() => RapierParts.need('jxlscene')).then(() => {
				if (view === self && !self.mounted) self.mounted = _rapierJxlScenePart.mount(self.scene, self.stage, save);
			}, () => { if (view === self) self.stage.replaceWith(make('p', 'rapier-jxl-view__note', C.SCENE.missing)); });
		}, {root: self.stage.closest('.rapier-jxl-view__body'), rootMargin: '100% 0px'});
		self.near.observe(self.stage);
	}
	function clipWhenNear(self, block) {
		const {spec} = block;
		if (!_rapierPartAvailable(spec.part)) { block.section.hidden = true; return; }
		block.near = new IntersectionObserver(entries => {
			if (!entries.some(entry => entry.isIntersecting)) return;
			block.near.disconnect();
			RapierParts.check(spec.part).catch(() => {}).then(() => RapierParts.need(spec.part)).then(() => {
				if (view !== self || block.shown) return;
				const E = globalThis[spec.global], bytes = Uint8Array.from(atob(E.JXL), c => c.charCodeAt(0));
				block.shown = C.showMade(new Blob([bytes], {type: 'image/jxl'}), 'rapier-jxl-view__media', spec.alt);
				block.slot.replaceChildren(block.shown.node);
				block.note.textContent = spec.caption ?? 'GIF ' + size(E.GIF_BYTES) + ' → JPEG XL ' + size(bytes.length) + ' · ' + percent({size: bytes.length, before: E.GIF_BYTES});
			}, error => {
				if (view !== self) return;
				if (error?.cause?.code === 'part_not_carried') block.section.hidden = true;
				else block.slot.replaceChildren(make('p', 'rapier-jxl-view__note', spec.missing));
			});
		}, {root: block.section.closest('.rapier-jxl-view__body'), rootMargin: '100% 0px'});
		block.near.observe(block.section);
	}
	function bigWhenPressed(self) {
		const big = self.big, spec = C.BIG;
		if (!_rapierPartAvailable(spec.part)) { big.section.hidden = true; return; }
		big.info.addEventListener('click', () => _rapierInfoSheetShow('Progressive JPEG XL', spec.about));
		big.load.addEventListener('click', () => {
			if (big.playing) return;
			big.playing = true; big.load.hidden = true; stopBig(big);
			big.box.hidden = big.note.hidden = false; big.box.replaceChildren(); big.note.textContent = 'Loading';
			void globalThis.RapierEmbeddedImages.whenJxlDisplayKnown?.().then(native => { if (native !== true) return RapierParts.need('jxlcomplete'); }).catch(() => {});
			RapierParts.check(spec.part).catch(() => {}).then(() => RapierParts.need(spec.part)).then(() => {
				if (view !== self) return;
				const E = globalThis[spec.global], bytes = text => Uint8Array.from(atob(text), c => c.charCodeAt(0));
				const passes = [[E.AT[0], bytes(E.EIGHTH), '1:8'], [E.AT[1], bytes(E.QUARTER), '1:4'], [E.AT[2], bytes(E.JXL), spec.width + ' × ' + spec.height]];
				const total = E.AT[2], start = performance.now();
				let shown = -1;
				const tick = () => {
					if (view !== self) return;
					const got = Math.min(total, Math.round((performance.now() - start) / 1000 * spec.rate));
					let pass = shown;
					while (pass + 1 < passes.length && got >= passes[pass + 1][0]) pass++;
					if (pass > shown) { shown = pass; void showBig(self, passes[pass][1]); }
					big.note.textContent = size(got) + ' of ' + size(total) + (shown >= 0 ? ' · ' + passes[shown][2] : '');
					if (got < total) big.timer = setTimeout(tick, 100);
					else { big.timer = 0; big.playing = false; }
				};
				tick();
			}, error => {
				if (view !== self) return;
				big.playing = false; big.load.hidden = false; big.box.hidden = true;
				if (error?.cause?.code === 'part_not_carried') big.section.hidden = true;
				else big.note.textContent = spec.missing;
			});
		});
	}
	async function showBig(self, bytes) {
		const big = self.big, images = globalThis.RapierEmbeddedImages, seq = big.seq = (big.seq || 0) + 1;
		let blob;
		try { blob = await images.previewBlob(bytes, {maxPixels: C.BIG.width * C.BIG.height}); } catch (error) { console.warn('JPEG XL pass', error?.code, error?.message); return; }
		if (view !== self || big.seq !== seq || !blob) return;
		const url = URL.createObjectURL(blob), image = make('img');
		image.alt = C.BIG.alt; image.src = url;
		try { await image.decode(); } catch (_) { URL.revokeObjectURL(url); if (!big.url) big.note.textContent = C.SHOW_REFUSED; return; }
		if (view !== self || big.seq !== seq) { URL.revokeObjectURL(url); return; }
		const first = !big.zoomed, region = bigRegion(big);
		placeBig(image, region, !first);
		big.box.replaceChildren(image);
		if (big.url) URL.revokeObjectURL(big.url);
		big.url = url;
		if (!first) return;
		big.zoomed = true;
		placeBig(image, region, true);
		if (!globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
			const [hold, length] = C.BIG.zoom;
			image.animate([{transform: 'translate(0px, 0px) scale(' + region.whole + ')'}, {transform: 'translate(' + region.left + 'px, ' + region.top + 'px) scale(1)'}],
				{delay: hold, duration: length, easing: 'ease-in-out', fill: 'backwards'});
		}
		let across = big.box.getBoundingClientRect().width;
		big.resize = new ResizeObserver(() => {
			const shown = big.box.querySelector('img'), now = big.box.getBoundingClientRect().width;
			if (!shown || now === across) return;
			across = now;
			for (const motion of shown.getAnimations()) motion.finish();
			placeBig(shown, bigRegion(big), true);
		});
		big.resize.observe(big.box);
	}
	function bigRegion(big) {
		const spec = C.BIG, ratio = globalThis.devicePixelRatio || 1, box = big.box.getBoundingClientRect();
		const width = spec.width / ratio, height = spec.height / ratio, snap = value => Math.round(value * ratio) / ratio;
		const at = (side, size, focus) => snap(Math.min(0, Math.max(side - size, side / 2 - focus / ratio)));
		return {width, height, left: at(box.width, width, spec.focus[0]), top: at(box.height, height, spec.focus[1]), whole: box.width / width};
	}
	function placeBig(image, region, zoomed) {
		Object.assign(image.style, {width: region.width + 'px', height: region.height + 'px', maxWidth: 'none', transformOrigin: '0 0',
			transform: zoomed ? 'translate(' + region.left + 'px, ' + region.top + 'px)' : 'scale(' + region.whole + ')'});
	}
	function stopBig(big) {
		clearTimeout(big.timer); big.timer = 0; big.seq = (big.seq || 0) + 1;
		big.resize?.disconnect(); big.resize = null; big.zoomed = false;
		if (big.url) URL.revokeObjectURL(big.url);
		big.url = null;
	}
	function close() {
		if (!view) return;
		clearSession();
		changed(view, true);
		view.controller?.abort();
		view.near?.disconnect(); view.thumbsNear?.disconnect(); for (const block of view.clips) block.near?.disconnect(); view.mounted?.unmount();
		const done = view;
		view = null;
		done.follow?.popup.end(); done.box?.end(); done.box = null;
		clearPicture(done); done.following = null;
		for (const row of done.rows) { row.removed = true; row.shown?.end(); thumbHide(done, row); row.results.clear(); row.result = null; }
		for (const block of done.clips) block.shown?.end();
		stopBig(done.big);
		if (done.notices?.root.parentElement === done.root) done.notices.home.append(done.notices.root);
		done.maker?.unbind();
		done.root.remove();
		for (const node of done.inert) node.inert = false;
		if (typeof _rapierDoorPathMark === 'function') _rapierDoorPathMark('jxl', false);
		if (typeof _rapierBackHold === 'function') _rapierBackHold();
		if (typeof _rapierRenderModeSelector === 'function') _rapierRenderModeSelector();
		if (typeof _rapierRenderDocumentHead === 'function') _rapierRenderDocumentHead();
		if (typeof renderRestore === 'function') renderRestore();
		if (done.wasFocus?.isConnected && !done.wasFocus.closest?.('[inert]')) try { done.wasFocus.focus({preventScroll: true}); } catch (_) {}
	}
	const slowChosen = async () => await rapierConfirm({title: 'Effort 10', message: C.SLOW_WORDS, confirmLabel: 'Use effort 10', plain: true, bare: true, danger: false}) === true;
	async function effortChosen(of) {
		let chosen = C.effortOf(of.slider.value, C.STILL_EFFORT);
		if (chosen === C.STILL_EFFORT.slow && chosen !== of.effort) {
			const yes = await slowChosen();
			if (view !== of) return;
			if (!yes) { chosen = C.STILL_EFFORT.slow - 1; of.slider.value = String(chosen); seekTo(of); }
		}
		if (chosen < C.STILL_EFFORT.slow) store('effort', chosen);
		of.effort = chosen; paintQuick(of); remake();
	}
	function remember({limit, side, location}) {
		const sideChanged = side !== view.side, locChanged = location !== view.location;
		Object.assign(view, {limit, side, location});
		if (sideChanged) for (const row of view.rows) row.side = null;
		if (locChanged) for (const row of view.rows) row.location = null;
		store('limit', limit); store('side', side); store('removeLocation', !location);
	}
	function lightQuality(of, value) {
		const mode = Object.keys(C.QUALITY).find(each => C.QUALITY[each] === value) ?? null;
		for (const each of of.modes) { const on = each.dataset.mode === mode; each.toggleAttribute('data-active', on); each.setAttribute('aria-checked', String(on)); each.tabIndex = on ? 0 : -1; }
		if (!of.modes.some(b => b.tabIndex === 0) && of.modes[0]) of.modes[0].tabIndex = 0;
		_rapierSwitchSlide(of.group);
		return mode;
	}
	function setQuality(of, value, remember = true) {
		of.quality = C.qualityOf(value);
		of.mode = lightQuality(of, of.quality);
		paintQuick(of);
		if (remember) store('quality', of.quality);
	}
	function configure({to, mode, quality, effort, maxBytes, side, location, trace, look, smallerOnly, compare} = {}) {
		if (!view) return;
		let again = false;
		const nextTo = to === 'svg' || to === 'jxl' || to === 'jpeg' ? to : undefined;
		if (nextTo && nextTo !== view.to) {
			view.to = nextTo;
			const svg = nextTo === 'svg';
			const headingText = svg ? 'Trace to SVG' : 'JPEG XL converter';
			view.title.textContent = headingText;
			if (view.hasModes) { view.strip.hidden = svg; view.menu.hidden = true; view.bar.hidden = !svg; if (svg) view.headingBox.append(view.info); else view.stripHead.append(view.info); }
			view.root.setAttribute('aria-label', headingText);
			dropQuick(view);
			view.quick.root.hidden = view.qualityBox.hidden = view.effortBox.hidden = view.advanced.node.hidden = nextTo !== 'jxl';
			if (nextTo === 'jxl') _rapierSwitchSlide(view.group);
			for (const row of view.rows) if (!row.customName) {
				selfTakenDelete(view, row.outputName);
				row.outputName = C.outputName(row.name, view.takenNames, defaultExt(view, row.file));
			}
			again = true;
		}
		if (trace !== undefined && C.TRACE_WORDS.includes(trace) && trace !== view.trace) { view.trace = trace; again = true; }
		if (look !== undefined && (look === 'auto' ? 'auto' : '') !== view.look) { view.look = look === 'auto' ? 'auto' : ''; again = true; }
		if (smallerOnly !== undefined && !!smallerOnly !== view.smallerOnly) { view.smallerOnly = !!smallerOnly; for (const row of view.rows) paint(row); overall(); }
		if (compare && !view.compare) view.compare = compareBox(view);
		const asked = typeof quality === 'number' ? C.qualityOf(quality) : C.QUALITY[quality] ?? C.QUALITY[mode];
		if (asked !== undefined && asked !== view.quality) { setQuality(view, asked); again = true; }
		const advanced = {...maxBytes !== undefined && {limit: Number.isSafeInteger(maxBytes) && maxBytes >= C.ADVANCED.limitRange[0] && maxBytes <= C.ADVANCED.limitRange[1] ? maxBytes : 0}, ...side !== undefined && {side: C.ADVANCED.sides.includes(side) ? side : 0}, ...location !== undefined && {location: !!location}};
		if (Object.keys(advanced).length) {
			view.advanced.set(advanced);
			const read = view.advanced.read();
			if (read.limit !== view.limit || read.side !== view.side || read.location !== view.location) { remember(read); again = true; }
		}
		if (effort !== undefined && C.effortOf(effort, C.STILL_EFFORT) !== view.effort) {
			view.slider.value = String(C.effortOf(effort, C.STILL_EFFORT)); seekTo(view);
			view.effort = C.effortOf(effort, C.STILL_EFFORT); paintQuick(view); again = true;
		}
		if (again) remake();
	}
	function paintQuick(of) {
		const {qualityOpen, effortOpen, qualityDrop, effortDrop} = of.quick;
		qualityOpen.textContent = 'Quality: ' + (QUALITY_WORDS[of.mode] ?? of.quality);
		effortOpen.textContent = 'Effort: ' + of.effort;
		for (const button of qualityDrop.children) if (button.getAttribute('role') === 'radio') { const on = button.dataset.mode === of.mode; button.toggleAttribute('data-active', on); button.setAttribute('aria-checked', String(on)); button.tabIndex = on ? 0 : -1; }
		for (const button of effortDrop.children) if (button.getAttribute('role') === 'radio') { const on = Number(button.dataset.effort) === of.effort; button.toggleAttribute('data-active', on); button.setAttribute('aria-checked', String(on)); button.tabIndex = on ? 0 : -1; }
	}
	function dropQuick(of) {
		let was = false;
		for (const [drop, opener] of [[of.quick.qualityDrop, of.quick.qualityOpen], [of.quick.effortDrop, of.quick.effortOpen]]) {
			if (!drop.hidden) was = true;
			drop.hidden = true; opener.removeAttribute('data-active'); opener.setAttribute('aria-expanded', 'false');
		}
		return was;
	}
	function release(node, archive = true) {
		if (!view || !node) return false;
		const at = view.rows.findIndex(row => row.node === node);
		if (at < 0) return false;
		const row = view.rows[at];
		if (row.state === 'waiting' || row.state === 'working') return false;
		if (view.showing === row) clearPicture(view);
		if (view.following?.row === row) view.following = null;
		if (archive) {
			view.archived.count++;
			if (row.state === 'done' && row.result && !unsaved(row)) {
				view.archived.done++;
				view.archived.before += row.result.before;
				view.archived.after += row.result.size;
			}
		}
		selfTakenDelete(view, row.outputName);
		row.removed = true;
		row.shown?.end(); row.shown = null;
		row.picture?.close(); row.picture = null;
		thumbHide(view, row, true);
		row.results.clear(); row.result = null; row.file = null; row._idbFileBytes = null;
		view.rows.splice(at, 1);
		if (view.nextWaiting > at) view.nextWaiting--;
		node.remove();
		if (!archive) overall(view);
		saveSession(view);
		return true;
	}
	const defaultExt = (of, file) => of.to === 'svg' ? '.svg' : of.to === 'jpeg' ? '.jpg' : file?.type === 'image/jxl' || /\.jxl$/i.test(file?.name || '') ? '.png' : /\.dng$/i.test(file?.name || '') ? '.jxl.dng' : '.jxl';
	const selfTakenDelete = (of, name) => { if (name) of.takenNames?.delete(name.toLowerCase()); };
	const batchPending = flag => { if (view) { view.batchPending = !!flag; overall(view); } };
	const preparing = (delta = 0) => { if (view) { view.preparing = Math.max(0, (view.preparing || 0) + delta); overall(view); } };
	const say = text => { if (view) view.help.textContent = text; };
	const face = Object.freeze({open, close, save, configure, say, release, batchPending, preparing, settled: fn => { if (view) view.settled = fn; }, changed: fn => { if (view) view.changed = fn; }, add: files => add([...files]), has: file => !!view?.rows.some(row => row.file === file),
		complete: state => completeFor(state, null)(),
		ownsInputTarget: node => !!view && node instanceof Element && view.root.isConnected && view.root.contains(node) && !node.closest('[inert]'),
		get state() { return Object.freeze({open: !!view, settings: view ? settingsOf(view) : null, revision}); }});
	_rapierJxlPart = face;
	if (_rapierJxlDoor?.born) _rapierBootFactsPublished.then(open, open);
})();
