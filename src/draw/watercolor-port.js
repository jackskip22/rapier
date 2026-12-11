// SPDX-License-Identifier: AGPL-3.0-only
(() => {
	const doc = {authority: '', epoch: 0, loadToken: 0, revision: 0, generation: 0, filename: '', docKind: 'svg', source: ''};
	let serial = 0;
	function load(source = '', filename = '', docKind = 'svg') {
		serial += 1;
		Object.assign(doc, {authority: 'watercolor:' + Date.now().toString(36) + ':' + serial, epoch: doc.epoch + 1, loadToken: doc.loadToken + 1,
			revision: 0, generation: 0, filename: String(filename), docKind, source: String(source)});
	}
	load();
	const stamp = () => Object.freeze({documentEpoch: doc.epoch, documentAuthority: doc.authority, documentRevision: doc.revision,
		docGeneration: doc.generation, loadToken: doc.loadToken});
	const same = (a, b) => !!a && !!b && a.documentEpoch === b.documentEpoch && a.documentAuthority === b.documentAuthority &&
		a.documentRevision === b.documentRevision && a.docGeneration === b.docGeneration && a.loadToken === b.loadToken;
	globalThis.RapierDocumentPort = Object.freeze({
		authority: () => doc.authority, epoch: () => doc.epoch, loadToken: () => doc.loadToken, rootId: () => 'watercolor-' + doc.loadToken,
		filename: () => doc.filename, docKind: () => doc.docKind, metadata: () => ({filename: doc.filename, docKind: doc.docKind}),
		blocks: () => [], blockSpans: () => new Map(), imageRecord: () => null, imageInsertionTarget: () => null, history: () => ({branch: [], cursor: 0, ledger: []}),
		scheduleRenderWindow() {}, backHold() {},
		async save(options = {}) {
			const files = globalThis.RapierPlatform?.files, authority = doc.authority, revision = doc.revision, generation = doc.generation;
			const name = doc.filename || 'Painting.svg';
			const receipt = (saved, status, extra) => Object.freeze({status, saved, confirmed: saved, verified: saved, filename: name, documentAuthority: authority,
				generation, documentRevision: revision, ...extra});
			const write = files?.saveInPlace || files?.saveAs;
			if (!write) return options.returnReceipt === true ? receipt(false, 'unavailable') : false;
			let result;
			try {
				result = await write.call(files, new Blob([doc.source], {type: 'image/svg+xml'}), name, {documentAuthority: authority, purpose: 'save',
					fileGeneration: files.generation?.(authority) ?? null, check: () => { if (doc.authority !== authority) throw new DOMException('Canceled', 'AbortError'); }});
			} catch (error) {
				return options.returnReceipt === true ? receipt(false, error?.name === 'AbortError' ? 'cancelled' : 'failed') : false;
			}
			const saved = result?.confirmed === true && result?.verified === true && doc.authority === authority;
			if (saved && result.destinationName && result.destinationName !== doc.filename) doc.filename = String(result.destinationName);
			if (saved && options.quiet !== true && typeof showToast === 'function') showToast('Saved ' + (doc.filename || name), 'success');
			return options.returnReceipt === true ? receipt(saved, saved ? 'confirmed' : String(result?.status || 'failed'), {fileGeneration: result?.fileGeneration}) : saved;
		},
		async openDocument() {
			const files = globalThis.RapierPlatform?.files;
			let picked = null;
			try { picked = await files?.open?.(); } catch (_) { return false; }
			if (!picked?.blob) return false;
			const name = String(picked.name || 'painting.svg'), text = await picked.blob.text();
			const prior = doc.authority;
			load(text, name, /\.svg$/i.test(name) ? 'svg' : 'other');
			try { files.detach?.(prior); } catch (_) {}
			if (picked.handle) { try { await files.acceptOpened?.({handle: picked.handle, name, generation: picked.generation, documentAuthority: doc.authority}); } catch (_) {} }
			window.dispatchEvent(new CustomEvent('rapier:document-admitted', {detail: {filename: name}}));
			return true;
		},
		async newDocument(name = 'Painting.svg') {
			const prior = doc.authority;
			load('', /\.svg$/i.test(String(name)) ? name : 'Painting.svg', 'svg');
			try { globalThis.RapierPlatform?.files?.detach?.(prior); } catch (_) {}
			return true;
		},
		flush: async () => true,
		offerAndroidApp: () => false,
		stamp, stampIsCurrent: value => same(value, stamp()), mutationBlocked: () => false,
		sourceText: () => doc.source,
		commitSplices(splices, options = {}) {
			let text = doc.source;
			for (const splice of splices || []) {
				if (!splice || text.slice(splice.pos, splice.pos + String(splice.removed ?? '').length) !== String(splice.removed ?? '')) return false;
				text = text.slice(0, splice.pos) + String(splice.inserted ?? '') + text.slice(splice.pos + String(splice.removed ?? '').length);
			}
			const metadata = options.metadata || {};
			if (metadata.filename?.after !== undefined) doc.filename = String(metadata.filename.after);
			if (metadata.docKind?.after !== undefined) doc.docKind = metadata.docKind.after;
			doc.source = text; doc.revision += 1; doc.generation += 1;
			return true;
		},
	});
})();
