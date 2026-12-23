// SPDX-License-Identifier: AGPL-3.0-only
import {scanLinks} from './links.mjs';
import {sha256State} from '../kit/ledger/hash.mjs';
import {attachmentHref, attachmentKind} from './attachments.mjs';
import {linkedFile} from './note-files.mjs';
import {attachmentFileName, isAttachmentName, isMarkdownNote, isNoteFile} from './model.mjs';

const te = new TextEncoder(), td = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true});
const ALIAS = /^[^\[\]|\\\r\n]*$/;
const EMPTY_MAP = {toLocal: new Map(), toTop: new Map()};
const fold = name => name.normalize('NFC').toLowerCase();
const KEPT = 'attachments/', leafOf = path => path.startsWith(KEPT) && !path.slice(KEPT.length).includes('/') ? path.slice(KEPT.length) : null;
const keptIn = link => { const path = linkedFile(link, ''); return path && leafOf(path); };
const isTopPicture = name => typeof name === 'string' && !isNoteFile(name) && isAttachmentName(name) && attachmentKind(name) === 'Image';

function swap(text, rows) {
	let out = '', at = 0;
	for (const row of rows) { out += text.slice(at, row.start) + row.text; at = row.end; }
	return out + text.slice(at);
}
function mapOnce(text, map, direction) {
	const rows = [];
	for (const link of scanLinks(text)) {
		const raw = text.slice(link.start, link.end);
		if (direction === 'in') {
			const local = link.kind === 'embed' ? map.toLocal.get(link.dest) : undefined;
			if (!local) continue;
			const alias = link.alias || '';
			if (!ALIAS.test(alias) || raw !== '![[' + link.dest + (alias ? '|' + alias : '') + ']]') continue;
			rows.push({start: link.start, end: link.end, text: '![' + alias + '](' + attachmentHref(local) + ')'});
		} else {
			if (link.kind !== 'inline' || !link.image) continue;
			const local = keptIn(link), name = local && map.toTop.get(local);
			if (!name || !ALIAS.test(link.text || '') || raw !== '![' + (link.text || '') + '](' + attachmentHref(local) + ')') continue;
			rows.push({start: link.start, end: link.end, text: '![[' + name + (link.text ? '|' + link.text : '') + ']]'});
		}
	}
	return rows.length ? swap(text, rows) : text;
}
function wikiPictureText(text, map, direction) {
	if (!map.toLocal.size || !text.includes(direction === 'in' ? '![[' : '](attachments/')) return text;
	const mapped = mapOnce(text, map, direction);
	return mapped !== text && mapOnce(mapped, map, direction === 'in' ? 'out' : 'in') === text ? mapped : text;
}
function mapBytes(bytes, map, direction) {
	if (!map.toLocal.size) return bytes;
	let text;
	try { text = td.decode(bytes); } catch { return bytes; }
	const mapped = wikiPictureText(text, map, direction);
	return mapped === text ? bytes : te.encode(mapped);
}
function buildMap(names, pairs) {
	const toLocal = new Map(), toTop = new Map();
	for (const name of names) {
		const local = pairs.get(name) || name;
		toLocal.set(name, local);
		toTop.set(local, name);
	}
	return {toLocal, toTop};
}
const keptLeaves = rows => rows.flatMap(row => { const leaf = leafOf(row.name); return leaf === null ? [] : [{...row, name: leaf}]; });
function resolveAliases(names, prior, kept) {
	const out = new Map(), sorted = [...names].sort();
	const inAttachments = kept ? new Set(kept.map(row => fold(row.name))) : null;
	const blocked = new Set([...(inAttachments || []), ...sorted.map(fold)]);
	for (const name of sorted) {
		const alias = prior.get(name);
		if (alias && !blocked.has(fold(alias))) {
			out.set(name, alias);
			blocked.add(fold(alias));
		} else if (inAttachments?.has(fold(name))) {
			const chosen = attachmentFileName(name.trimStart(), [...blocked]);
			out.set(name, chosen);
			blocked.add(fold(chosen));
		}
	}
	return out;
}

function forward(target, source) {
	for (const [key, desc] of Object.entries(Object.getOwnPropertyDescriptors(source))) if (!Object.hasOwn(target, key)) {
		if (key === 'place' || desc.get) Object.defineProperty(target, key, {get: () => source[key], enumerable: desc.enumerable, configurable: true});
		else if (desc.enumerable) target[key] = desc.value;
	}
	if ('place' in source && !Object.hasOwn(target, 'place')) Object.defineProperty(target, 'place', {get: () => source.place, enumerable: true, configurable: true});
	return target;
}

export function withWikiPictures(store, {disk} = {}) {
	let top = null, liveTop = null, aliases = new Map(), map = EMPTY_MAP, attachmentsChecked = false;
	let loaded = false, loading = null, saving = null, checking = null, place = null, saved = null;
	const fail = code => Object.assign(new Error(code === 'storage' ? 'The picture mapping could not be saved.' : 'The sync folder changed.'), {code});
	const equal = (a, b) => a instanceof Uint8Array && b instanceof Uint8Array && a.length === b.length && a.every((byte, i) => byte === b[i]);
	const hash = async value => { const b = te.encode(value); if (b.byteLength < 65536) { const h = sha256State(); h.update(b); return h.finish(); } return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', b)), byte => byte.toString(16).padStart(2, '0')).join(''); };
	function binding() {
		const current = store.place;
		if (typeof current !== 'string' || !current || place !== null && place !== current) throw fail('connection');
		return place ??= current;
	}
	const payload = (destination, names) => JSON.stringify({version: 1, place: destination, top: names});
	const aliasPayload = (destination, names, pairs) => JSON.stringify({place: destination, top: names, aliases: pairs});
	async function restoreInner() {
		if (!disk) return top !== null;
		binding();
		if (loaded) return top !== null;
		if (loading) return loading;
		loading = (async () => {
			const destination = binding(), bytes = await disk.get('sync-picture-map:' + destination); binding();
			if (!bytes) { loaded = true; return false; }
			let value;
			try { value = JSON.parse(td.decode(bytes)); } catch { loaded = true; return false; }
			if (value?.version !== 1 || value.place !== destination || !Array.isArray(value.top) ||
				value.top.some((name, i) => !isTopPicture(name) || i > 0 && value.top[i - 1] >= name)) { loaded = true; return false; }
			const body = payload(destination, value.top);
			if (value.hash !== await hash(body)) { loaded = true; return false; }
			const nextTop = new Set(value.top), nextAliases = new Map();
			let extra = '';
			if (value.aliases !== undefined || value.aliasHash !== undefined) {
				if (!Array.isArray(value.aliases) || !value.aliases.length || typeof value.aliasHash !== 'string') { loaded = true; return false; }
				for (let i = 0; i < value.aliases.length; i++) {
					const pair = value.aliases[i];
					if (!Array.isArray(pair) || pair.length !== 2 || !nextTop.has(pair[0]) || !isTopPicture(pair[1]) ||
						pair[0] === pair[1] || i > 0 && value.aliases[i - 1][0] >= pair[0]) { loaded = true; return false; }
					nextAliases.set(pair[0], pair[1]);
				}
				const occupied = new Set(value.top.filter(name => !nextAliases.has(name)).map(fold));
				for (const [, local] of value.aliases) {
					const key = fold(local);
					if (occupied.has(key)) { loaded = true; return false; }
					occupied.add(key);
				}
				if (value.aliasHash !== await hash(aliasPayload(destination, value.top, value.aliases))) { loaded = true; return false; }
				extra = ',"aliases":' + JSON.stringify(value.aliases) + ',"aliasHash":"' + value.aliasHash + '"';
			}
			binding(); saved = body + extra; top = nextTop; aliases = nextAliases; map = buildMap(top, aliases); loaded = true; return true;
		})();
		try { return await loading; } finally { loading = null; }
	}
	async function restore() {
		if (saving) await saving.catch(() => {});
		return restoreInner();
	}
	async function remember(rows, kept = null) {
		const previous = saving;
		const work = (async () => {
			if (previous) await previous.catch(() => {});
			if (!loaded) await restoreInner();
			const next = new Set(top || []);
			if (rows) {
				liveTop = new Set();
				for (const row of rows) if (isTopPicture(row.name)) { next.add(row.name); liveTop.add(row.name); }
			}
			if (kept && liveTop) {
				const inAtt = new Set(kept.map(row => fold(row.name)));
				for (const name of [...next]) if (!liveTop.has(name) && !aliases.has(name) && inAtt.has(fold(name))) next.delete(name);
			}
			const nextAliases = resolveAliases(next, aliases, kept);
			top = null; aliases = new Map(); map = EMPTY_MAP; loaded = true;
			if (disk) {
				const destination = binding(), names = [...next].sort(), body = payload(destination, names);
				const pairs = [...nextAliases].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
				const extra = pairs.length ? ',"aliases":' + JSON.stringify(pairs) + ',"aliasHash":"' + await hash(aliasPayload(destination, names, pairs)) + '"' : '';
				const stateKey = body + extra;
				if (stateKey !== saved) {
					saved = null;
					const bytes = te.encode('{"hash":"' + await hash(body) + '",' + body.slice(1, -1) + extra + '}');
					await disk.put('sync-picture-map:' + destination, bytes.slice()); binding();
					if (!equal(await disk.get('sync-picture-map:' + destination), bytes)) throw fail('storage');
					binding(); saved = stateKey;
				}
			}
			top = next; aliases = nextAliases; map = buildMap(top, aliases);
			return {top, map};
		})();
		saving = work;
		try { return await work; } finally { if (saving === work) saving = null; }
	}
	async function noteMap() {
		if (checking) return checking;
		checking = (async () => {
			if (!await restore()) await wrapped.list();
			if (saving) await saving;
			if (top?.size && !attachmentsChecked && typeof store.area === 'function') {
				const remembered = await remember(null, keptLeaves(await store.area('files').list()));
				attachmentsChecked = true;
				return remembered.map;
			}
			return map;
		})();
		try { return await checking; } finally { checking = null; }
	}
	const wrapped = {
		get observedHead() { return store.observedHead; },
		async prepareMapping() { if (!await restore()) await wrapped.list(); },
		async list() {
			if (disk) binding();
			attachmentsChecked = false;
			const rows = await store.list();
			const remembered = await remember(rows);
			return remembered.top.size ? rows.map(row => isMarkdownNote(row.name) ? {name: row.name, rev: row.rev, ...(row.id === undefined ? {} : {id: row.id})} : row) : rows;
		},
		async get(name, operation) {
			const got = await store.get(name, operation);
			return got && isMarkdownNote(name) ? {...got, bytes: mapBytes(got.bytes, await noteMap(), 'in')} : got;
		},
		async put(name, bytes, condition) {
			bytes = bytes.slice();
			return store.put(name, isMarkdownNote(name) ? mapBytes(bytes, await noteMap(), 'out') : bytes, condition);
		},
	};
	forward(wrapped, store);
	if (typeof store.observeCreate === 'function') wrapped.observeCreate = async (name, original, condition) => {
		original = original.slice(); condition = {...condition};
		const current = await noteMap(), note = isMarkdownNote(name);
		const got = await store.observeCreate(name, note ? mapBytes(original, current, 'out') : original, condition);
		return got && note ? {...got, bytes: mapBytes(got.bytes, current, 'in')} : got;
	};
	for (const method of ['enqueueBatch', 'commitBatch']) if (typeof store[method] === 'function') wrapped[method] = async (manifest, bodies) => {
		manifest = structuredClone(manifest); bodies = bodies.map(bytes => bytes.slice());
		await restore();
		const created = new Map(), key = row => row.area + '/' + row.name;
		const mappedLocal = name => top === null || top.has(name) || map.toTop.has(name);
		const refuse = () => { throw Object.assign(new Error('This batch needs the picture mapping before it can be queued.'), {code: 'batch_mapping'}); };
		for (let i = 0; i < manifest.operations.length; i++) {
			const row = manifest.operations[i], bytes = bodies[i], dependencies = row.dependencies || [];
			const earlier = dependency => { const kept = created.get(key(dependency)); return kept?.sha256 === dependency.sha256 && kept.size === dependency.size; };
			const fresh = row.op === 'put' && row.condition?.ifAbsent === true;
			if (dependencies.some(dependency => dependency.area === 'files' && isTopPicture(leafOf(dependency.name)) && !earlier(dependency) && mappedLocal(leafOf(dependency.name)))) refuse();
			if (row.area === 'files' && isTopPicture(leafOf(row.name)) && !fresh && mappedLocal(leafOf(row.name))) refuse();
			if (row.area === 'notes' && isMarkdownNote(row.name)) {
				let text; try { text = td.decode(bytes); } catch {}
				if (text !== undefined) {
					const pictures = scanLinks(text).filter(link => link.image).map(keptIn).filter(name => name && isTopPicture(name));
					const newGraph = fresh && dependencies.every(earlier) && pictures.every(name => dependencies.some(dependency => dependency.area === 'files' && dependency.name === KEPT + name && earlier(dependency)));
					if (!newGraph && (top === null ? pictures.length : wikiPictureText(text, map, 'out') !== text || pictures.some(name => top.has(name)))) refuse();
				}
			}
			if (fresh) created.set(key(row), {sha256: row.sha256, size: bytes.length});
		}
		return store[method](manifest, bodies);
	};
	if (typeof store.area === 'function') wrapped.area = folder => folder !== 'files' ? store.area(folder) : (() => {
		const files = store.area('files');
		async function targetFor(name) {
			const leaf = leafOf(name); if (leaf === null) return [files, name];
			const topName = (await noteMap()).toTop.get(leaf);
			return topName ? [store, topName] : [files, name];
		}
		return forward({
			async list() {
				if (disk) binding();
				const kept = await files.list(), rows = await store.list();
				const remembered = await remember(rows, keptLeaves(kept));
				attachmentsChecked = true;
				const atTop = rows.filter(row => isTopPicture(row.name)).map(row => ({...row, name: KEPT + remembered.map.toLocal.get(row.name)}));
				return [...kept, ...atTop];
			},
			async get(name, operation) {
				const [target, file] = await targetFor(name), got = await target.get(file, operation);
				return got && file !== name && got.name === file ? {...got, name} : got;
			},
			...(typeof files.observeCreate === 'function' ? {
				async observeCreate(name, original, operation) {
					original = original.slice();
					const [target, file] = await targetFor(name), got = await target.observeCreate(file, original, operation);
					return got && file !== name && got.name === file ? {...got, name} : got;
				},
			} : {}),
			async put(name, bytes, condition) {
				bytes = bytes.slice();
				const [target, file] = await targetFor(name);
				if (condition?.copy && (target !== files || (await targetFor(condition.copy.name))[0] !== files)) { condition = {...condition}; delete condition.copy; }
				return target.put(file, bytes, condition);
			},
			async remove(name, condition) {
				const [target, file] = await targetFor(name);
				return target.remove(file, condition);
			},
		}, files);
	})();
	return Object.freeze(wrapped);
}
