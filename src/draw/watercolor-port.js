// SPDX-License-Identifier: AGPL-3.0-only
function _rapierCheckExternalBoundFile() {
	const files = globalThis.RapierPlatform?.files;
	const authority = globalThis.RapierDocumentPort?.authority?.() || '';
	if (!authority || typeof files?.checkExternalChange !== 'function') return Promise.resolve(false);
	if (typeof files.hasWritable === 'function' && !files.hasWritable(authority)) return Promise.resolve(false);
	return Promise.resolve(files.checkExternalChange(authority)).catch(() => false);
}

(() => {
	const doc = {authority: '', epoch: 0, loadToken: 0, revision: 0, generation: 0, filename: '', docKind: 'ora', source: '', ledger: null};
	function ledgerMetadata(filename, docKind) {
		const cleanName = typeof filename === 'string' && filename.trim() ? filename.trim() : (docKind === 'svg' ? 'Painting.svg' : 'Painting.ora');
		const cleanKind = ['ora', 'svg', 'drawing'].includes(docKind) ? docKind : (/\.svg$/i.test(cleanName) ? 'svg' : 'ora');
		return {filename: cleanName, docKind: cleanKind};
	}
	const KEEP_DB = 'rapier-watercolor', KEEP_STORE = 'current';
	const keepKey = () => 'current' + (globalThis.__RAPIER_NATIVE_WINDOW > 1 ? '#' + globalThis.__RAPIER_NATIVE_WINDOW : '');
	let serial = 0, openTicket = 0, closing = false;
	function load(source = '', filename = '', docKind = 'ora', authority = '', carriedLedger = null) {
		serial += 1;
		const nextAuthority = String(authority || '') || ('watercolor:' + Date.now().toString(36) + ':' + serial);
		const srcText = String(source);
		let ledger = null;
		const rl = globalThis.RapierLedger;
		if (rl?.exportLedger && rl?.readLedger) {
			const meta = ledgerMetadata(filename, docKind);
			if (carriedLedger?.format === 'rapier-ledger/2') {
				try { ledger = rl.readLedger(carriedLedger, srcText).ledger; } catch (_) { ledger = null; }
			}
			if (!ledger) {
				try {
					ledger = rl.exportLedger({
						text: srcText,
						metadata: meta,
						records: [],
						documentAuthority: nextAuthority,
						revision: 0,
						root: rl.textRoot(srcText),
						complete: true,
					});
				} catch (_) { ledger = null; }
			}
		}
		Object.assign(doc, {authority: nextAuthority, epoch: doc.epoch + 1, loadToken: doc.loadToken + 1,
			revision: ledger ? ledger.head.revision : 0, generation: 0, filename: String(filename), docKind, source: srcText, ledger});
	}
	load();
	const stamp = () => Object.freeze({documentEpoch: doc.epoch, documentAuthority: doc.authority, documentRevision: doc.revision,
		docGeneration: doc.generation, loadToken: doc.loadToken});
	const same = (a, b) => !!a && !!b && a.documentEpoch === b.documentEpoch && a.documentAuthority === b.documentAuthority &&
		a.documentRevision === b.documentRevision && a.docGeneration === b.docGeneration && a.loadToken === b.loadToken;
	const publishTitle = name => { try { globalThis.RapierPlatform?.host?.publishTitle?.(name || ''); } catch (_) {} };
	const publishDirty = dirty => { try { void globalThis.RapierPlatform?.host?.publishDirty?.(!!dirty); } catch (_) {} };

	function openKeepDb() {
		if (typeof indexedDB === 'undefined') return Promise.resolve(null);
		return new Promise(resolve => {
			try {
				const req = indexedDB.open(KEEP_DB, 1);
				req.onupgradeneeded = () => { try { if (!req.result.objectStoreNames.contains(KEEP_STORE)) req.result.createObjectStore(KEEP_STORE); } catch (_) {} };
				req.onsuccess = () => resolve(req.result);
				req.onerror = () => resolve(null);
			} catch (_) { resolve(null); }
		});
	}
	async function keepSave(record) {
		const db = await openKeepDb();
		if (!db) return;
		await new Promise(resolve => {
			try {
				const tx = db.transaction(KEEP_STORE, 'readwrite');
				tx.oncomplete = () => { try { db.close(); } catch (_) {} resolve(); };
				tx.onerror = tx.onabort = () => { try { db.close(); } catch (_) {} resolve(); };
				tx.objectStore(KEEP_STORE).put(record, keepKey());
			} catch (_) { try { db.close(); } catch (_) {} resolve(); }
		});
	}
	async function keepClear() {
		const db = await openKeepDb();
		if (!db) return;
		await new Promise(resolve => {
			try {
				const tx = db.transaction(KEEP_STORE, 'readwrite');
				tx.oncomplete = () => { try { db.close(); } catch (_) {} resolve(); };
				tx.onerror = tx.onabort = () => { try { db.close(); } catch (_) {} resolve(); };
				tx.objectStore(KEEP_STORE).delete(keepKey());
			} catch (_) { try { db.close(); } catch (_) {} resolve(); }
		});
	}
	async function keepRead() {
		const db = await openKeepDb();
		if (!db) return null;
		return await new Promise(resolve => {
			try {
				const tx = db.transaction(KEEP_STORE, 'readonly');
				const req = tx.objectStore(KEEP_STORE).get(keepKey());
				req.onsuccess = () => { try { db.close(); } catch (_) {} resolve(req.result || null); };
				req.onerror = () => { try { db.close(); } catch (_) {} resolve(null); };
			} catch (_) { try { db.close(); } catch (_) {} resolve(null); }
		});
	}

	function backHold() {
		const host = globalThis.RapierPlatform?.host;
		if (typeof host?.publishBackState !== 'function') return;
		const consumes = (typeof _rapierShellHasOpenDialog === 'function' && _rapierShellHasOpenDialog()) ||
			(typeof _rapierDrawPart !== 'undefined' && typeof _rapierDrawPart?.backConsumes === 'function' && !!_rapierDrawPart.backConsumes());
		try { host.publishBackState(consumes); } catch (_) {}
	}
	function handleBack() {
		if (typeof _rapierShellHandleBack === 'function' && _rapierShellHandleBack()) { backHold(); return true; }
		if (typeof _rapierDrawPart !== 'undefined' && typeof _rapierDrawPart?.back === 'function' && _rapierDrawPart.back()) { backHold(); return true; }
		return false;
	}
	function recipeReader() {
		return globalThis.RapierDrawCore?._rapierDrawReadRecipeFromSVGText || globalThis._rapierDrawReadSVGRecipe || null;
	}
	function isPaintingSvg(name, text, contentType = '') {
		const isVector = /\.svg$/i.test(String(name || '')) || String(contentType || '').toLowerCase().split(';')[0].trim() === 'image/svg+xml';
		if (!isVector || typeof text !== 'string' || !text) return false;
		const reader = recipeReader();
		if (typeof reader !== 'function') return true;
		try { return !!reader(text); } catch (_) { return false; }
	}
	async function bindOpened(files, picked, name) {
		if (picked.handle && typeof files?.acceptOpened === 'function') {
			try { await files.acceptOpened({handle: picked.handle, name, generation: picked.generation, documentAuthority: doc.authority}); } catch (_) {}
		} else if ((picked.path || Number(picked.nativeIntakeId) > 0) && typeof files?.acceptOpened === 'function') {
			try {
				await files.acceptOpened({
					path: picked.path || '',
					name,
					generation: picked.generation,
					documentAuthority: doc.authority,
					nativeDocumentAuthority: picked.documentAuthority || '',
					fileGeneration: picked.fileGeneration ?? null,
					nativeIntakeId: Number(picked.nativeIntakeId) || 0,
					editablePage: false,
				});
			} catch (_) {}
		}
	}
	function holdOpen() {
		return typeof _rapierDrawPart !== 'undefined' && typeof _rapierDrawPart?.holdWatercolorOpen === 'function' && _rapierDrawPart?.state?.open
			? _rapierDrawPart.holdWatercolorOpen() : () => {};
	}
	async function admitPayload(picked, opts = {}) {
		if (!picked || typeof picked !== 'object') return false;
		const files = globalThis.RapierPlatform?.files;
		const isBoot = opts.boot === true || opts.fromBoot === true;
		const dispatch = opts.dispatch !== false;
		const preserveAuthority = String(opts.preserveAuthority || '');
		const blob = picked.blob instanceof Blob ? picked.blob
			: (typeof picked.text === 'string' ? new Blob([picked.text], {type: picked.contentType || 'text/plain'}) : null);
		if (!blob && typeof picked.text !== 'string') {
			if (!isBoot) { try { files?.clearIntake?.(picked); } catch (_) {} }
			return false;
		}
		const name = String(picked.name || 'Painting.ora');
		const mime = String(picked.contentType || blob?.type || '').toLowerCase().split(';')[0].trim();
		let text = '', kind = 'other';
		if (/\.ora$/i.test(name) || mime === 'image/openraster') {
			try {
				await globalThis.RapierParts?.need?.('archive');
				const ora = await globalThis.RapierImageArchive?.readOpenRaster?.(blob);
				if (!ora) {
					if (!isBoot) {
						try { files?.clearIntake?.(picked); } catch (_) {}
						if (typeof showToast === 'function') showToast('Not a painting.', 'info');
					}
					return false;
				}
				if (!ora.editable) {
					if (!isBoot && !holdOpen()) {
						try { files?.clearIntake?.(picked); } catch (_) {}
						return false;
					}
					const prior = doc.authority;
					load('', name, 'ora', preserveAuthority);
					if (!preserveAuthority) {
						try { await files?.detach?.(prior); } catch (_) {}
						await bindOpened(files, picked, name);
					}
					try { files?.clearIntake?.(picked); } catch (_) {}
					return !!(await globalThis._rapierWatercolorOpenPicture?.(new Blob([ora.bytes], {type: 'image/png'}), name, {keepBinding: !!(picked.handle || picked.path), keepOraName: true}));
				}
				text = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(ora.bytes);
				kind = 'ora';
			} catch (_) {
				if (!isBoot) {
					try { files?.clearIntake?.(picked); } catch (_) {}
					if (typeof showToast === 'function') showToast('Not a painting.', 'info');
				}
				return false;
			}
		} else if (blob && globalThis._rapierWatercolorPictureCandidate?.(name, mime)) {
			const opened = (isBoot || !!holdOpen()) && !!(await globalThis._rapierWatercolorOpenPicture?.(blob, name));
			if (opened || !isBoot) { try { files?.clearIntake?.(picked); } catch (_) {} }
			return opened;
		} else if (/\.svg$/i.test(name) || mime === 'image/svg+xml') {
			try { text = typeof picked.text === 'string' ? picked.text : await blob.text(); } catch (_) { text = ''; }
			if (!recipeReader() && typeof globalThis.RapierParts?.need === 'function') {
				try { await globalThis.RapierParts.need('drawing'); } catch (_) {}
			}
			if (!isPaintingSvg(name, text, mime)) {
				if (!isBoot) {
					try { files?.clearIntake?.(picked); } catch (_) {}
					if (typeof showToast === 'function') showToast('Not a painting.', 'info');
				}
				return false;
			}
			kind = 'svg';
		} else {
			if (!isBoot) {
				try { files?.clearIntake?.(picked); } catch (_) {}
				if (typeof showToast === 'function') showToast('Not a painting.', 'info');
			}
			return false;
		}
		const releaseHold = isBoot ? null : holdOpen();
		if (!isBoot && !releaseHold) {
			try { files?.clearIntake?.(picked); } catch (_) {}
			return false;
		}
		try {
			const prior = doc.authority;
			load(text, name, kind, preserveAuthority);
			if (!preserveAuthority) {
				try { await files?.detach?.(prior); } catch (_) {}
				await bindOpened(files, picked, name);
			}
			try { files?.clearIntake?.(picked); } catch (_) {}
			await keepSave({authority: doc.authority, filename: doc.filename, docKind: doc.docKind, source: doc.source, ...(doc.ledger ? {ledger: doc.ledger} : {})});
			publishTitle(name);
			publishDirty(false);
		} finally {
			try { releaseHold?.(); } catch (_) {}
		}
		if (dispatch && typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
			window.dispatchEvent(new CustomEvent('rapier:document-admitted', {detail: {filename: name}}));
		}
		backHold();
		return true;
	}

	function sayNotSaved(code) {
		if (typeof showToast === 'function') showToast(code === 'external_file_changed' ? 'File changed elsewhere. Use Save As.' : 'Couldn’t save the painting.', 'error');
	}
	async function takeFile(result, name, quiet) {
		doc.filename = String(result.destinationName || name);
		doc.docKind = /\.svg$/i.test(doc.filename) ? 'svg' : 'ora';
		try { result.applyBinding?.(); } catch (_) {}
		await keepSave({authority: doc.authority, filename: doc.filename, docKind: doc.docKind, source: doc.source, ...(doc.ledger ? {ledger: doc.ledger} : {})});
		publishTitle(doc.filename);
		publishDirty(false);
		if (quiet !== true && typeof showToast === 'function') showToast('Saved ' + doc.filename, 'success');
	}

	globalThis.RapierDocumentPort = Object.freeze({
		authority: () => doc.authority, epoch: () => doc.epoch, loadToken: () => doc.loadToken, rootId: () => 'watercolor-' + doc.loadToken,
		filename: () => doc.filename, docKind: () => doc.docKind, metadata: () => ({filename: doc.filename, docKind: doc.docKind}),
		blocks: () => [], blockSpans: () => new Map(), imageRecord: () => null, imageInsertionTarget: () => null,
		ledger: () => doc.ledger,
		history: () => {
			const rl = globalThis.RapierLedger;
			if (doc.ledger && rl?.historyEnvelope) {
				try { return rl.historyEnvelope(doc.ledger); } catch (_) {}
			}
			return {branch: [], cursor: 0, ledger: doc.ledger?.records || []};
		},
		scheduleRenderWindow() {}, backHold,
		async save(options = {}) {
			const files = globalThis.RapierPlatform?.files, authority = doc.authority, revision = doc.revision, generation = doc.generation;
			const name = options.suggestedName || doc.filename || 'Painting.ora';
			const receipt = (saved, status, extra) => Object.freeze({status, saved, confirmed: saved, verified: saved, filename: name, documentAuthority: authority,
				generation, documentRevision: revision, ...extra});
			const inPlace = options.forceSaveAs !== true && typeof files?.saveInPlace === 'function' &&
				(typeof files?.hasWritable === 'function' ? files.hasWritable(authority) === true : true);
			const write = options.forceSaveAs === true
				? files?.saveAs
				: (inPlace ? files.saveInPlace : (files?.saveAs || (typeof files?.hasWritable === 'function' ? null : files?.saveInPlace)));
			if (typeof write !== 'function') return options.returnReceipt === true ? receipt(false, 'unavailable') : false;
			const payload = options.blob instanceof Blob ? options.blob : new Blob([doc.source], {type: /\.svg$/i.test(name) ? 'image/svg+xml' : 'image/openraster'});
			let result;
			try {
				result = await write.call(files, payload, name, {
					documentAuthority: authority,
					documentGeneration: generation,
					documentRevision: revision,
					purpose: inPlace ? 'saveInPlace' : 'saveAs',
					fileGeneration: files.generation?.(authority) ?? null,
					check: () => { if (doc.authority !== authority) throw new DOMException('Canceled', 'AbortError'); },
				});
			} catch (error) {
				if (error?.nativeSaveTerminal && typeof error.acknowledge === 'function') {
					try { await error.acknowledge(true); } catch (_) {}
				}
				if (options.quiet !== true && error?.name !== 'AbortError') sayNotSaved(error?.code);
				return options.returnReceipt === true ? receipt(false, error?.name === 'AbortError' ? 'cancelled' : 'failed') : false;
			}
			const saved = result?.confirmed === true && result?.verified === true && doc.authority === authority;
			if (saved) {
				await takeFile(result, name, options.quiet);
				if (typeof result.acknowledge === 'function') { try { await result.acknowledge(true); } catch (_) {} }
			} else {
				if (typeof result?.acknowledge === 'function' && result.status && result.status !== 'pending') {
					try { await result.acknowledge(false); } catch (_) {}
				}
				if (options.quiet !== true && String(result?.status || '') !== 'cancelled') sayNotSaved(result?.errorCode);
			}
			return options.returnReceipt === true ? receipt(saved, saved ? 'confirmed' : String(result?.status || 'failed'), {fileGeneration: result?.fileGeneration}) : saved;
		},
		async openDocument() {
			const files = globalThis.RapierPlatform?.files;
			const ticket = ++openTicket, token = doc.loadToken;
			let picked = null;
			try { picked = await files?.open?.(); } catch (_) { return false; }
			if (!picked) return false;
			if (ticket !== openTicket || token !== doc.loadToken) {
				try { files?.clearIntake?.(picked); } catch (_) {}
				return false;
			}
			return await admitPayload(picked, {dispatch: true});
		},
		openPayload: admitPayload,
		async restoreBoot() {
			const files = globalThis.RapierPlatform?.files;
			if (files?.hasPendingBoot?.()) {
				let boot = null;
				try { boot = await files.takeBoot?.(); } catch (_) { boot = null; }
				const file = boot?.file || boot;
				if (file && await admitPayload(file, {dispatch: false, fromBoot: true, boot: true})) return true;
			}
			const boundAuthority = String(files?.currentAuthority?.() || '');
			if (boundAuthority && typeof files?.readCurrent === 'function') {
				let current = null;
				try { current = await files.readCurrent(boundAuthority); } catch (_) { current = null; }
				if (current) {
					if (await admitPayload(current, {dispatch: false, fromBoot: true, boot: true, preserveAuthority: boundAuthority})) return false;
					try { files.clearIntake?.(current); } catch (_) {}
				}
			}
			const kept = await keepRead();
			if (kept?.source) {
				const authority = kept.authority && (!boundAuthority || kept.authority === boundAuthority) ? String(kept.authority) : '';
				load(kept.source, kept.filename, /\.svg$/i.test(String(kept.filename || '')) ? 'svg' : 'ora', authority, kept.ledger || null);
				publishTitle(kept.filename);
				publishDirty(false);
			}
			return false;
		},
		async newDocument(name = '') {
			const prior = doc.authority;
			const nextName = /\.(?:ora|svg)$/i.test(String(name || '')) ? String(name) : '';
			load('', nextName, /\.svg$/i.test(nextName) ? 'svg' : 'ora');
			try { await globalThis.RapierPlatform?.files?.detach?.(prior); } catch (_) {}
			await keepClear();
			publishTitle('');
			publishDirty(false);
			backHold();
			return true;
		},
		flush: async () => true,
		offerAndroidApp: () => false,
		stamp, stampIsCurrent: value => same(value, stamp()), mutationBlocked: () => false,
		sourceText: () => doc.source,
		commitSplices(splices, options = {}) {
			const prevSource = doc.source;
			let text = prevSource;
			const cleanSplices = [];
			for (const splice of splices || []) {
				const removed = String(splice?.removed ?? ''), inserted = String(splice?.inserted ?? '');
				if (!splice || text.slice(splice.pos, splice.pos + removed.length) !== removed) return false;
				text = text.slice(0, splice.pos) + inserted + text.slice(splice.pos + removed.length);
				if (removed.length || inserted.length) cleanSplices.push({pos: splice.pos, removed, inserted});
			}
			const metadata = options.metadata || {};
			if (metadata.filename?.after !== undefined) doc.filename = String(metadata.filename.after);
			if (metadata.docKind?.after !== undefined) doc.docKind = metadata.docKind.after;
			const rl = globalThis.RapierLedger;
			if (doc.ledger && rl?.exportLedger && rl?.rootAfter) {
				try {
					const beforeMeta = doc.ledger.head.metadata;
					const afterMeta = ledgerMetadata(doc.filename, doc.docKind);
					const metaEffect = rl._rapierMetadataDelta ? rl._rapierMetadataDelta(beforeMeta, afterMeta) : null;
					if (cleanSplices.length || metaEffect) {
						let afterHash = doc.ledger.head.root;
						for (const sp of cleanSplices) afterHash = rl.rootAfter(afterHash, sp);
						const nextRev = doc.ledger.head.revision + 1;
						const rec = {
							beforeHash: doc.ledger.head.root,
							afterHash,
							splices: cleanSplices,
							...(metaEffect ? {metadata: metaEffect} : {}),
							...(options.changeSet?.label ? {changeSet: {label: String(options.changeSet.label)}} : {}),
							transaction: {
								id: doc.authority.slice(0, 48) + ':wc:' + nextRev,
								documentAuthority: doc.ledger.documentAuthority,
								baseRevision: doc.ledger.head.revision,
								revision: nextRev,
								actor: {kind: 'human', id: 'local'},
								transport: 'platform',
								operation: String(options.operation || 'watercolor.commit'),
								requestId: null,
								sourceTransactionId: null,
								affectedBlockIds: [],
								parent: doc.ledger.records.at(-1)?.transaction.id ?? null,
								reverts: null,
								reapplies: null,
								createdAt: Date.now(),
							},
						};
						doc.ledger = rl.exportLedger({
							text,
							metadata: afterMeta,
							records: [...doc.ledger.records, rec],
							documentAuthority: doc.ledger.documentAuthority,
							revision: nextRev,
							root: afterHash,
							complete: doc.ledger.complete,
						});
					}
				} catch (_) {}
			}
			doc.source = text; doc.revision = doc.ledger ? doc.ledger.head.revision : (doc.revision + 1); doc.generation += 1;
			return true;
		},
	});

	if (typeof window !== 'undefined') {
		window.Rapier = Object.freeze({
			document: Object.freeze({authority: () => doc.authority, openPayload: admitPayload}),
			shell: Object.freeze({handleBack}),
		});
		if (typeof window.addEventListener === 'function') {
			window.addEventListener('rapier:platform-open', event => {
				if (event?.detail) void admitPayload(event.detail, {external: true, dispatch: true});
			});
			window.addEventListener('rapier:platform-save-recovered', event => {
				const {intent, result, waitUntil} = event.detail;
				const written = intent.documentAuthority === doc.authority && intent.documentRevision === doc.revision && intent.documentGeneration === doc.generation;
				waitUntil(written ? takeFile(result, doc.filename).then(() => {
					if (typeof _rapierDrawPart !== 'undefined') _rapierDrawPart?.watercolorSavedLate?.();
					return true;
				}) : true);
			});
			window.addEventListener('rapier:platform-open-failed', event => {
				const detail = event?.detail || {};
				const name = String(detail.name || '').trim();
				const message = String(detail.message || '').trim();
				if (typeof showToast === 'function') showToast(message || (name ? 'Couldn’t open ' + name : 'Couldn’t open the painting.'), 'error');
			});
			window.addEventListener('rapier:file-changed', async event => {
				const detail = event?.detail || {};
				const eventAuthority = String(detail.documentAuthority || '').trim();
				if (!eventAuthority || eventAuthority !== doc.authority) return;
				if (detail.missing === true) {
					try { await globalThis.RapierPlatform?.files?.detach?.(eventAuthority); } catch (_) {}
					if (eventAuthority !== doc.authority) return;
					if (typeof showToast === 'function') showToast('File moved or deleted. Use Save to keep it.', 'warning');
				}
			});
			window.addEventListener('rapier:platform-close-requested', async () => {
				if (closing) return;
				closing = true;
				try {
					const host = globalThis.RapierPlatform?.host;
					const android = globalThis.RapierPlatform?.environment?.id === 'android';
					if (!android && typeof _rapierShellHandleBack === 'function') {
						for (let step = 0; step < 8 && _rapierShellHasOpenDialog(); step++) {
							if (!_rapierShellHandleBack()) break;
							await new Promise(done => requestAnimationFrame(() => done()));
						}
					}
					if (typeof _rapierDrawPart !== 'undefined' && typeof _rapierDrawPart?.leaveForClose === 'function') {
						if (!await _rapierDrawPart.leaveForClose()) return;
					}
					if (typeof host?.settlePersistence === 'function') {
						try { await host.settlePersistence(); } catch (_) {}
					}
					if (typeof host?.approveClose === 'function') {
						host.approveClose({sealed: true});
					}
				} catch (error) {
					if (typeof showToast === 'function') showToast('Couldn’t leave.', 'error', null, error);
				} finally {
					closing = false;
					backHold();
				}
			});
		}
	}
})();
