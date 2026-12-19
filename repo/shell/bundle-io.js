// SPDX-License-Identifier: AGPL-3.0-only
const RapierBundleIO = (function () {
	'use strict';

	function bytes(value) {
		if (!value) return null;
		if (value instanceof Uint8Array) return value;
		if (value instanceof ArrayBuffer) return new Uint8Array(value);
		if (ArrayBuffer.isView(value)) {
			return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
		}
		if (value && value.bytes) return bytes(value.bytes);
		return null;
	}

	async function resourceBytes(value, label) {
		var content = value && typeof value === 'object' &&
			Object.hasOwn(value, 'content') ? value.content : value;
		if (content instanceof Blob) return new Uint8Array(await content.arrayBuffer());
		var normalized = bytes(content);
		if (!normalized) throw new Error('The platform returned invalid ' + String(label || 'resource') + ' bytes');
		return normalized;
	}

	function toBase64(value) {
		var data = bytes(value);
		if (!data) return '';
		var binary = '';
		var chunk = 0x8000;
		for (var i = 0; i < data.length; i += chunk) {
			binary += String.fromCharCode.apply(null, data.subarray(i, i + chunk));
		}
		return btoa(binary);
	}

	function fromBase64(value) {
		var binary = atob(String(value || ''));
		var out = new Uint8Array(binary.length);
		for (var i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
		return out;
	}

	function exactBuffer(value) {
		var data = bytes(value);
		if (!data) return null;
		return data.byteOffset === 0 && data.byteLength === data.buffer.byteLength
			? data.buffer
			: data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
	}

	function digestSha384(value) {
		var data = bytes(value);
		if (!data) return Promise.reject(new Error('invalid bundle bytes'));
		if (!(window.crypto && crypto.subtle && typeof crypto.subtle.digest === 'function')) {
			return Promise.reject(new Error('secure hash API unavailable'));
		}
		return crypto.subtle.digest('SHA-384', exactBuffer(data)).then(function (digest) {
			return toBase64(new Uint8Array(digest));
		});
	}

	function verifySha384(value, expectedBase64, options) {
		var opts = options || {};
		var data = bytes(value);
		if (!data) return Promise.reject(new Error(String(opts.invalidMessage || 'invalid bundle bytes')));
		if (Number.isFinite(opts.byteLength) && data.byteLength !== opts.byteLength) {
			return Promise.reject(new Error(String(opts.sizeMessage || 'unexpected bundle size')));
		}
		data = new Uint8Array(data);
		return digestSha384(data).then(function (actual) {
			if (actual !== expectedBase64) {
				var suffix = opts.source ? (' from ' + String(opts.source)) : '';
				throw new Error('SHA-384 mismatch' + suffix);
			}
			return data;
		});
	}

	function shortUrl(url) {
		try {
			var parsed = new URL(url, location.href);
			return parsed.host ? (parsed.host + parsed.pathname) : parsed.pathname;
		} catch (_) { return String(url); }
	}

	function sameOriginUrl(file) {
		try {
			if (!window.location || !location.origin || location.origin === 'null') return null;
			return new URL(file, location.href).href;
		} catch (_) { return null; }
	}

	function hostedUrl(file) {
		if (globalThis.RAPIER_ASSET_BASE === undefined) return null;
		var base = new URL(globalThis.RAPIER_ASSET_BASE), target = new URL(file, base);
		if (!/^https?:$/.test(base.protocol) || base.username || base.password || base.search || base.hash ||
			!base.pathname.endsWith('/') || target.origin !== base.origin || !target.pathname.startsWith(base.pathname) || target.search || target.hash)
			throw new Error('The editor asset directory is invalid');
		return target.href;
	}

	var pluginDirectory = (function () {
		var value = null;
		try { value = new URLSearchParams(location.search).get('plugins'); } catch (_) {}
		if (value === null) return null;
		var named = URL.parse(value.replace(/\/?$/, '/'), location.href);
		var fail = function (why) { return { error: 'The plug-in directory ' + JSON.stringify(value) + ' ' + why }; };
		var found = !value ? fail('is empty: name the directory that holds the plug-in files')
			: !named || !/^https?:$/.test(named.protocol) || named.username || named.password || named.search || named.hash ? fail('is not an http or https directory address')
			: named.origin !== location.origin ? fail('is on another origin (' + named.origin + '). This page reads plug-ins only from its own origin, ' + location.origin + ': serve the directory from there')
			: { url: named.href };
		if (found.error) { try { console.warn('[rapier] ' + found.error); } catch (_) {} }
		return found;
	})();

	function pluginUrl(file) {
		if (!pluginDirectory) return null;
		if (pluginDirectory.error) throw new Error(pluginDirectory.error);
		if (!file) throw new Error('The plug-in directory is set, but this plug-in file has no name in it');
		return new URL(String(file), pluginDirectory.url).href;
	}

	function fetchBytes(url, timeoutMs, options) {
		var opts = options || {};
		var bound = Number.isFinite(opts.length) ? opts.length : -1;
		var wrongSize = function (short) { return new Error((short ? 'incomplete download from ' : 'unexpected size from ') + shortUrl(url)); };
		var unavailable = function (error) { throw Object.assign(error, {bundleFetchUnavailable: true}); };
		var signal = opts.signal && typeof AbortSignal.any === 'function' ? AbortSignal.any([opts.signal, AbortSignal.timeout(timeoutMs)]) : (opts.signal || AbortSignal.timeout(timeoutMs));
		return fetch(url, {
			method: 'GET',
			mode: 'cors',
			credentials: 'omit',
			referrerPolicy: 'no-referrer',
			cache: opts.cache || 'default',
			signal: signal,
		}).catch(unavailable).then(function (response) {
			if (!response.ok) unavailable(new Error('HTTP ' + response.status + ' from ' + shortUrl(url)));
			var declared = Number(response.headers && response.headers.get && response.headers.get('Content-Length'));
			if (bound >= 0 && Number.isFinite(declared) && declared > bound) throw wrongSize(false);
			if (bound < 0 || !response.body || typeof response.body.getReader !== 'function') return response.arrayBuffer().catch(unavailable);
			var reader = response.body.getReader(), out = new Uint8Array(bound), at = 0;
			function pump() {
				return reader.read().catch(unavailable).then(function (step) {
					if (step.done) return out;
					if (at + step.value.length > bound) { reader.cancel().catch(function () {}); throw wrongSize(false); }
					out.set(step.value, at); at += step.value.length;
					if (typeof opts.onBytes === 'function') opts.onBytes(at);
					return pump();
				});
			}
			return pump().then(function (held) { if (at !== bound) throw wrongSize(true); return held; });
		}).then(function (buffer) {
			var held = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
			if (bound >= 0 && held.byteLength !== bound) throw wrongSize(held.byteLength < bound);
			return held;
		});
	}

	var CACHE_WAIT_MS = 20000;
	var cacheDb = null, cacheDbKnown = null, cacheDbProbe = null;
	function cacheExists() {
		if (cacheDb || cacheDbKnown === true) return Promise.resolve(true);
		if (cacheDbKnown === false) return Promise.resolve(false);
		var idb = null;
		try { idb = typeof indexedDB === 'undefined' ? null : indexedDB; } catch (_) {
			cacheDbKnown = false;
			return Promise.resolve(false);
		}
		if (!idb || typeof idb.databases !== 'function') {
			cacheDbKnown = !!idb;
			return Promise.resolve(!!idb);
		}
		if (!cacheDbProbe) {
			cacheDbProbe = Promise.resolve().then(function () { return idb.databases(); }).then(
				function (list) {
					cacheDbKnown = Array.isArray(list) && list.some(function (entry) { return entry && entry.name === 'rapier:cache'; });
					return cacheDbKnown;
				},
				function () { cacheDbKnown = true; return true; }
			);
		}
		return cacheDbProbe;
	}
	function openCache() {
		cacheDbKnown = true;
		if (cacheDb) return cacheDb;
		cacheDb = new Promise(function (resolve, reject) {
			var request = indexedDB.open('rapier:cache', 1);
			request.onupgradeneeded = function () { request.result.createObjectStore('files'); };
			request.onsuccess = function () { resolve(request.result); };
			request.onerror = function () { reject(request.error || new Error('IndexedDB open failed')); };
		});
		cacheDb.catch(function () { cacheDb = null; });
		return cacheDb;
	}
	function bounded(promise) {
		return new Promise(function (resolve, reject) {
			var timer = setTimeout(function () {
				cacheDb = null; cacheDbProbe = null;
				reject(new Error('IndexedDB did not answer'));
			}, CACHE_WAIT_MS);
			promise.then(function (value) { clearTimeout(timer); resolve(value); }, function (error) { clearTimeout(timer); reject(error); });
		});
	}
	function store(resource) {
		var prefix = resource + '/';
		function run(mode, act) {
			return openCache().then(function (db) {
				return new Promise(function (resolve, reject) {
					var tx = db.transaction('files', mode), request = act(tx.objectStore('files'));
					tx.oncomplete = function () { resolve(request.result); };
					tx.onerror = tx.onabort = function () { reject(tx.error || new Error('IndexedDB refused the cache')); };
				});
			});
		}
		var rows = {
			get: function (key) { return cacheExists().then(function (ok) { return ok ? run('readonly', function (s) { return s.get(prefix + key); }).then(function (value) { return value || null; }) : null; }); },
			has: function (key) { return cacheExists().then(function (ok) { return ok ? run('readonly', function (s) { return s.count(prefix + key); }).then(function (n) { return n > 0; }) : false; }); },
			put: function (key, value) { return run('readwrite', function (s) { return s.put(value, prefix + key); }).then(function () { return true; }); },
			remove: function (key) { return run('readwrite', function (s) { return s.delete(prefix + key); }).then(function () { return true; }); },
			keys: function () {
				return cacheExists().then(function (ok) {
					if (!ok) return [];
					return run('readonly', function (s) { return s.getAllKeys(IDBKeyRange.bound(prefix, prefix + '\uffff')); })
						.then(function (rows) { return rows.map(function (row) { return row.slice(prefix.length); }); });
				});
			},
		};
		var wrapped = {};
		Object.keys(rows).forEach(function (name) { wrapped[name] = function () { return bounded(rows[name].apply(null, arguments)); }; });
		return Object.freeze(wrapped);
	}

	return Object.freeze({
		bytes: bytes,
		digestSha384: digestSha384,
		fetchBytes: fetchBytes,
		fromBase64: fromBase64,
		pluginUrl: pluginUrl,
		hostedUrl: hostedUrl,
		resourceBytes: resourceBytes,
		sameOriginUrl: sameOriginUrl,
		shortUrl: shortUrl,
		store: store,
		toBase64: toBase64,
		verifySha384: verifySha384,
	});
})();
