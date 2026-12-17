// SPDX-License-Identifier: AGPL-3.0-only
const numbers = new WeakMap();
const immutableJSON = new WeakSet();
const frozenIndent2Cache = new WeakMap();
const indent1MapCache = new WeakMap();
const singleKeySplice = new WeakMap();
const own = (value, key) => value != null && Object.hasOwn(value, key);
const object = value => value !== null && typeof value === 'object';
const plainObject = value => {
	const proto = Object.getPrototypeOf(value);
	return proto === Object.prototype || proto === null;
};
const valid = (holder, key) => {
	const fields = object(holder) ? numbers.get(holder) : null, token = fields?.get(String(key));
	if (!token) return null;
	if (own(holder, key) && typeof holder[key] === 'number' && Object.is(holder[key], token.value)) return token;
	fields.delete(String(key));
	if (!fields.size) numbers.delete(holder);
	return null;
};
function keep(holder, key, token) {
	let fields = numbers.get(holder);
	if (!fields) numbers.set(holder, fields = new Map());
	fields.set(String(key), token);
}

export function markImmutableJSON(root) {
	const pending = [root];
	while (pending.length) {
		const value = pending.pop();
		if (!object(value) || immutableJSON.has(value)) continue;
		if (Array.isArray(value)) {
			for (let i = 0; i < value.length; i++) if (object(value[i])) pending.push(value[i]);
		} else {
			const keys = Object.keys(value);
			for (let i = 0; i < keys.length; i++) {
				const child = value[keys[i]];
				if (object(child)) pending.push(value[keys[i]]);
			}
		}
		Object.freeze(value);
		immutableJSON.add(value);
	}
	return root;
}

export function registerSingleKeySplice(target, base, key) {
	if (object(target) && object(base) && typeof key === 'string') {
		let root = base;
		while (!indent1MapCache.has(root)) {
			const parent = singleKeySplice.get(root);
			if (!parent || parent.key !== key) break;
			root = parent.base;
		}
		singleKeySplice.set(target, {base: root, key});
	}
	return target;
}

export function parseJSON(text) {
	text = String(text);
	const value = JSON.parse(text), frames = [], length = text.length;
	let at = 0, root = null;
	const attach = token => {
		const frame = frames.length ? frames[frames.length - 1] : null;
		if (!frame) root = token;
		else {
			const key = frame.array ? String(frame.next++) : frame.key;
			if (token) (frame.fields ||= new Map()).set(key, token);
			else frame.fields?.delete(key);
		}
	};
	while (at < length) {
		const code = text.charCodeAt(at), frame = frames.length ? frames[frames.length - 1] : null;
		if (code === 32 || code === 10 || code === 13 || code === 9 || code === 58) { at++; continue; }
		if (code === 44) { if (frame && !frame.array) frame.keyNext = true; at++; continue; }
		if (code === 125 || code === 93) { const closed = frames.pop(); attach(closed.fields?.size ? closed : null); at++; continue; }
		if (code === 34) {
			let end = at + 1, escaped = false;
			while (text.charCodeAt(end) !== 34) {
				if (text.charCodeAt(end) === 92) { escaped = true; end += 2; }
				else end++;
			}
			end++;
			if (frame && !frame.array && frame.keyNext) {
				frame.key = escaped ? JSON.parse(text.slice(at, end)) : text.slice(at + 1, end - 1);
				frame.keyNext = false;
			} else attach(null);
			at = end; continue;
		}
		if (code === 123 || code === 91) {
			frames.push({fields: null, array: code === 91, next: 0, key: null, keyNext: true});
			at++; continue;
		}
		if (code === 45 || code >= 48 && code <= 57) {
			const start = at;
			while (at < length) {
				const d = text.charCodeAt(at);
				if (d >= 48 && d <= 57 || d === 46 || d === 45 || d === 43 || d === 101 || d === 69) at++;
				else break;
			}
			const literal = text.slice(start, at), number = Number(literal);
			attach({literal, value: number}); continue;
		}
		attach(null); at += code === 102 ? 5 : 4;
	}
	if (root) {
		const pending = [[value, root]];
		while (pending.length) {
			const [container, tokens] = pending.pop();
			if (!object(container) || !tokens?.fields) continue;
			for (const [key, token] of tokens.fields) {
				if (!token || !own(container, key)) continue;
				if (token.fields) pending.push([container[key], token]);
				else if (typeof container[key] === 'number' && Object.is(container[key], token.value)) keep(container, key, token);
			}
		}
	}
	return value;
}

export function inheritJSONField(target, key, source, sourceKey = key) {
	const token = valid(source, sourceKey);
	if (token && own(target, key) && Object.is(target[key], token.value)) keep(target, key, token);
	else if (object(target)) numbers.get(target)?.delete(String(key));
	return target;
}
export function inheritJSON(target, ...sources) {
	if (!object(target)) return target;
	for (const source of sources) {
		if (!object(source)) continue;
		const srcFields = numbers.get(source), dstFields = numbers.get(target);
		if (!srcFields && !dstFields) continue;
		if (srcFields && !dstFields) {
			for (const key of srcFields.keys()) if (own(source, key) && own(target, key) && Object.is(target[key], source[key])) inheritJSONField(target, key, source);
		} else {
			const keys = new Set([...(srcFields?.keys() || []), ...(dstFields?.keys() || [])]);
			for (const key of keys) if (own(source, key) && own(target, key) && Object.is(target[key], source[key])) inheritJSONField(target, key, source);
		}
	}
	return target;
}
export function cloneJSON(value) {
	if (!object(value)) return value;
	if (!Array.isArray(value) && !plainObject(value)) return structuredClone(value);
	const seen = new Map();
	const root = Array.isArray(value) ? new Array(value.length) : {};
	seen.set(value, root);
	const pending = [[value, root]];
	while (pending.length) {
		const [source, target] = pending.pop();
		const srcFields = numbers.get(source);
		if (srcFields) {
			let dstFields = null;
			for (const [key, token] of srcFields) {
				if (own(source, key) && typeof source[key] === 'number' && Object.is(source[key], token.value)) {
					(dstFields ||= new Map()).set(key, token);
				}
			}
			if (dstFields) numbers.set(target, dstFields);
		}
		if (Array.isArray(source)) {
			for (let i = 0; i < source.length; i++) {
				const item = source[i];
				if (!object(item)) { target[i] = item; continue; }
				let copy = seen.get(item);
				if (!copy) {
					if (!Array.isArray(item) && !plainObject(item)) { copy = structuredClone(item); }
					else { copy = Array.isArray(item) ? new Array(item.length) : {}; pending.push([item, copy]); }
					seen.set(item, copy);
				}
				target[i] = copy;
			}
		} else {
			const keys = Object.keys(source);
			for (let i = 0; i < keys.length; i++) {
				const k = keys[i], item = source[k];
				let val = item;
				if (object(item)) {
					val = seen.get(item);
					if (!val) {
						if (!Array.isArray(item) && !plainObject(item)) { val = structuredClone(item); }
						else { val = Array.isArray(item) ? new Array(item.length) : {}; pending.push([item, val]); }
						seen.set(item, val);
					}
				}
				if (k === '__proto__') Object.defineProperty(target, k, {value: val, enumerable: true, configurable: true, writable: true});
				else target[k] = val;
			}
		}
	}
	return root;
}
export function sliceJSON(array, start = 0, end = array.length) {
	const result = array.slice(start, end), number = Number(start);
	const integer = Number.isNaN(number) ? 0 : Math.trunc(number);
	const first = integer < 0 ? Math.max(0, array.length + integer) : Math.min(array.length, integer);
	for (let at = 0; at < result.length; at++) inheritJSONField(result, String(at), array, String(first + at));
	return result;
}
export function appendJSON(array, rows) {
	for (let at = 0; at < rows.length; at++) {
		const key = String(array.length); array.push(rows[at]); inheritJSONField(array, key, rows, String(at));
	}
	return array;
}

export function numberJSON(value, holder = null, key = '', strict = false) {
	const token = valid(holder, key);
	if (token && Object.is(token.value, value)) return token.literal;
	if (!Number.isFinite(value)) throw Object.assign(new Error('A nonfinite JSON number has no retained source literal.'), {code: 'corrupt'});
	if (strict && Object.is(value, -0)) throw Object.assign(new Error('A negative zero has no retained canonical JSON source literal.'), {code: 'corrupt'});
	return Object.is(value, -0) ? '-0' : JSON.stringify(value);
}

function same(a, b, ah = null, ak = '', bh = null, bk = '', seen = new Map()) {
	if (typeof a === 'number' || typeof b === 'number') {
		if (!Object.is(a, b)) return false;
		const x = valid(ah, ak), y = valid(bh, bk);
		return !x || !y || x.literal === y.literal;
	}
	if (Object.is(a, b)) return true;
	if (!object(a) || !object(b) || Array.isArray(a) !== Array.isArray(b)) return false;
	if (seen.get(a)?.has(b)) return true;
	if (!seen.has(a)) seen.set(a, new Set()); seen.get(a).add(b);
	const ka = Object.keys(a), kb = Object.keys(b);
	if (ka.length !== kb.length || Array.isArray(a) && a.length !== b.length) return false;
	for (const key of ka) if (!own(b, key) || !same(a[key], b[key], a, key, b, key, seen)) return false;
	return true;
}
export const equalJSON = (a, b) => same(a, b);
export const equalJSONFields = (a, ak, b, bk = ak) => same(a?.[ak], b?.[bk], a, ak, b, bk);

function jsonKeys(row, sorted) {
	const raw = Object.keys(row);
	let filtered = null;
	for (let i = 0; i < raw.length; i++) {
		const kind = typeof row[raw[i]];
		if (kind === 'undefined' || kind === 'function' || kind === 'symbol') {
			if (!filtered) filtered = raw.slice(0, i);
		} else if (filtered) filtered.push(raw[i]);
	}
	const out = filtered || raw;
	if (sorted && out.length > 1) out.sort();
	return out;
}

function stringifySubtree(value, gap, basePadding, sorted, ancestors) {
	const output = [], stack = [];
	const pushContainer = (row, padding, cacheTarget = null) => {
		if (ancestors.has(row)) throw new TypeError('A cyclic value is not JSON.');
		if (Array.isArray(row)) {
			if (!row.length) { output.push('[]'); return; }
			ancestors.add(row);
			const cacheStart = cacheTarget ? output.length : -1;
			output.push('[');
			stack.push({row, array: true, keys: null, length: row.length, index: 0, padding, indent: gap ? padding + gap : '', cacheTarget, cacheStart});
		} else {
			const keys = jsonKeys(row, sorted);
			if (!keys.length) {
				if (cacheTarget) frozenIndent2Cache.set(cacheTarget, '{}');
				output.push('{}');
				return;
			}
			ancestors.add(row);
			const cacheStart = cacheTarget ? output.length : -1;
			output.push('{');
			stack.push({row, array: false, keys, length: keys.length, index: 0, padding, indent: gap ? padding + gap : '', cacheTarget, cacheStart});
		}
	};
	const useEntryCache = gap === ' ' && !sorted;
	if (useEntryCache && basePadding === '  ' && !Array.isArray(value)) {
		const hit = frozenIndent2Cache.get(value);
		if (hit !== undefined) return hit;
		pushContainer(value, basePadding, immutableJSON.has(value) ? value : null);
	} else {
		pushContainer(value, basePadding);
	}
	while (stack.length) {
		const frame = stack[stack.length - 1];
		if (frame.index >= frame.length) {
			stack.pop();
			ancestors.delete(frame.row);
			output.push((gap ? '\n' + frame.padding : '') + (frame.array ? ']' : '}'));
			if (frame.cacheTarget) frozenIndent2Cache.set(frame.cacheTarget, output.slice(frame.cacheStart).join(''));
			continue;
		}
		const i = frame.index++;
		const k = frame.array ? String(i) : frame.keys[i];
		const child = frame.array ? frame.row[i] : frame.row[k];
		output.push((i ? ',' : '') + (gap ? '\n' + frame.indent : '') + (frame.array ? '' : JSON.stringify(k) + (gap ? ': ' : ':')));
		if (child === null) { output.push('null'); continue; }
		const kind = typeof child;
		if (kind === 'boolean') { output.push(child ? 'true' : 'false'); continue; }
		if (kind === 'string') { output.push(JSON.stringify(child)); continue; }
		if (kind === 'number') { output.push(numberJSON(child, frame.row, k)); continue; }
		if (kind === 'undefined' || kind === 'function' || kind === 'symbol') { output.push('null'); continue; }
		if (kind === 'bigint') throw new TypeError('A BigInt is not a JSON value.');
		if (useEntryCache && frame.indent === '  ') {
			const cached = frozenIndent2Cache.get(child);
			if (cached !== undefined) { output.push(cached); continue; }
			pushContainer(child, frame.indent, immutableJSON.has(child) ? child : null);
			continue;
		}
		pushContainer(child, frame.indent);
	}
	return output.join('');
}

function formatIndent2Child(holder, key, child, ancestors) {
	if (child === null) return 'null';
	const kind = typeof child;
	if (kind === 'boolean') return child ? 'true' : 'false';
	if (kind === 'string') return JSON.stringify(child);
	if (kind === 'number') return numberJSON(child, holder, key);
	if (kind === 'bigint') throw new TypeError('A BigInt is not a JSON value.');
	if (!Array.isArray(child)) {
		const hit = frozenIndent2Cache.get(child);
		if (hit !== undefined) return hit;
	}
	return stringifySubtree(child, ' ', '  ', false, ancestors);
}

function stringifyIndent1Map(map, ancestors) {
	const direct = indent1MapCache.get(map);
	if (direct !== undefined) return direct.text;
	if (ancestors.has(map)) throw new TypeError('A cyclic value is not JSON.');
	const splice = singleKeySplice.get(map);
	if (splice) {
		const baseCached = indent1MapCache.get(splice.base);
		const span = baseCached?.spans?.get(splice.key);
		if (span && own(map, splice.key)) {
			const v = map[splice.key], vk = typeof v;
			if (vk !== 'undefined' && vk !== 'function' && vk !== 'symbol') {
				ancestors.add(map);
				let newSeg;
				try { newSeg = formatIndent2Child(map, splice.key, v, ancestors); }
				finally { ancestors.delete(map); }
				const [start, end] = span;
				const text = baseCached.text.slice(0, start) + newSeg + baseCached.text.slice(end);
				if (immutableJSON.has(map)) {
					indent1MapCache.set(map, {
						text,
						spans: newSeg.length === end - start ? baseCached.spans : null,
					});
				}
				return text;
			}
		}
	}
	const keys = jsonKeys(map, false);
	if (!keys.length) {
		if (immutableJSON.has(map)) indent1MapCache.set(map, {text: '{}', spans: new Map()});
		return '{}';
	}
	ancestors.add(map);
	const parts = ['{'];
	let pos = 1;
	const trackSpans = immutableJSON.has(map);
	const spans = trackSpans ? new Map() : null;
	try {
		for (let i = 0; i < keys.length; i++) {
			const k = keys[i];
			const prefix = (i ? ',\n  ' : '\n  ') + JSON.stringify(k) + ': ';
			parts.push(prefix);
			pos += prefix.length;
			const seg = formatIndent2Child(map, k, map[k], ancestors);
			const end = pos + seg.length;
			if (spans) spans.set(k, [pos, end]);
			parts.push(seg);
			pos = end;
		}
	} finally {
		ancestors.delete(map);
	}
	parts.push('\n }');
	const text = parts.join('');
	if (trackSpans) indent1MapCache.set(map, {text, spans});
	return text;
}

export function stringifyJSON(value, space = 0, sorted = false, holder = null, key = '') {
	const gap = typeof space === 'string' ? space.slice(0, 10) : ' '.repeat(Math.min(10, Math.max(0, Math.trunc(Number(space)) || 0)));
	if (value === null) return 'null';
	const kind0 = typeof value;
	if (kind0 === 'boolean') return value ? 'true' : 'false';
	if (kind0 === 'string') return JSON.stringify(value);
	if (kind0 === 'number') return numberJSON(value, holder, key);
	if (kind0 === 'undefined' || kind0 === 'function' || kind0 === 'symbol') return undefined;
	if (kind0 === 'bigint') throw new TypeError('A BigInt is not a JSON value.');
	const useEntryCache = gap === ' ' && !sorted;
	const output = [], ancestors = new Set(), stack = [];
	const pushContainer = (row, padding, cacheTarget = null) => {
		if (ancestors.has(row)) throw new TypeError('A cyclic value is not JSON.');
		if (Array.isArray(row)) {
			if (!row.length) { output.push('[]'); return; }
			ancestors.add(row);
			const cacheStart = cacheTarget ? output.length : -1;
			output.push('[');
			stack.push({row, array: true, keys: null, length: row.length, index: 0, padding, indent: gap ? padding + gap : '', cacheTarget, cacheStart});
		} else {
			const keys = jsonKeys(row, sorted);
			if (!keys.length) {
				if (cacheTarget) frozenIndent2Cache.set(cacheTarget, '{}');
				output.push('{}');
				return;
			}
			ancestors.add(row);
			const cacheStart = cacheTarget ? output.length : -1;
			output.push('{');
			stack.push({row, array: false, keys, length: keys.length, index: 0, padding, indent: gap ? padding + gap : '', cacheTarget, cacheStart});
		}
	};
	pushContainer(value, '');
	while (stack.length) {
		const frame = stack[stack.length - 1];
		if (frame.index >= frame.length) {
			stack.pop();
			ancestors.delete(frame.row);
			output.push((gap ? '\n' + frame.padding : '') + (frame.array ? ']' : '}'));
			if (frame.cacheTarget) frozenIndent2Cache.set(frame.cacheTarget, output.slice(frame.cacheStart).join(''));
			continue;
		}
		const i = frame.index++;
		const k = frame.array ? String(i) : frame.keys[i];
		const child = frame.array ? frame.row[i] : frame.row[k];
		output.push((i ? ',' : '') + (gap ? '\n' + frame.indent : '') + (frame.array ? '' : JSON.stringify(k) + (gap ? ': ' : ':')));
		if (child === null) { output.push('null'); continue; }
		const kind = typeof child;
		if (kind === 'boolean') { output.push(child ? 'true' : 'false'); continue; }
		if (kind === 'string') { output.push(JSON.stringify(child)); continue; }
		if (kind === 'number') { output.push(numberJSON(child, frame.row, k)); continue; }
		if (kind === 'undefined' || kind === 'function' || kind === 'symbol') { output.push('null'); continue; }
		if (kind === 'bigint') throw new TypeError('A BigInt is not a JSON value.');
		if (useEntryCache && frame.indent === ' ' && !Array.isArray(child) && (immutableJSON.has(child) || singleKeySplice.has(child))) {
			output.push(stringifyIndent1Map(child, ancestors));
			continue;
		}
		if (useEntryCache && frame.indent === '  ') {
			const cached = frozenIndent2Cache.get(child);
			if (cached !== undefined) { output.push(cached); continue; }
			pushContainer(child, frame.indent, immutableJSON.has(child) ? child : null);
			continue;
		}
		pushContainer(child, frame.indent);
	}
	return output.join('');
}
