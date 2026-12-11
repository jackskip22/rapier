// SPDX-License-Identifier: AGPL-3.0-only
const RELAY_PAGE = '/plain-storage.html';
const fail = (code, message) => Object.assign(new Error(message), {code});
const NULL_BODY = new Set([101, 103, 204, 205, 304]);

export function publicStorageHost(hostname) {
	const host = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
	if (!host || host === 'localhost' || /\.(?:localhost|local|internal|home\.arpa)$/.test(host)) return false;
	if (host.includes(':')) return !(host === '::' || host === '::1' || /^fe[89ab]/.test(host) || /^f[cd]/.test(host) || host.startsWith('::ffff:') || host.startsWith('64:ff9b:'));
	const quad = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(host);
	if (!quad) return true;
	const [a, b] = [Number(quad[1]), Number(quad[2])];
	return !(a === 0 || a === 10 || a === 127 || a >= 224 || a === 169 && b === 254 || a === 172 && b >= 16 && b <= 31 || a === 192 && b === 168 || a === 100 && b >= 64 && b <= 127);
}
export const publicStorageAddress = address => address.protocol === 'https:' && !address.username && !address.password && publicStorageHost(address.hostname);

export function createPlainRelay({document, window, origin, timeoutMs = 15000} = {}) {
	if (!document?.createElement || typeof window?.addEventListener !== 'function' || !/^https:\/\//.test(origin || '')) throw fail('unavailable', 'plain files on webdav or s3 need rapier.website.');
	const frames = new Map(), answers = new Map(), pulls = new Map(), ready = new Map();
	let sequence = 0;
	window.addEventListener('message', event => {
		const data = event.data;
		if (event.origin !== origin || !data || typeof data !== 'object') return;
		if (data.type === 'rapier-plain-storage-ready') { for (const [frame, done] of ready) if (frame.contentWindow === event.source && data.target === frame.dataset.target) { ready.delete(frame); done(); } return; }
		const waiting = data.type === 'rapier-plain-storage-answer' ? answers.get(data.id) : data.type === 'rapier-plain-storage-chunk' ? pulls.get(data.id) : null;
		if (!waiting || waiting.frame.contentWindow !== event.source) return;
		(data.type === 'rapier-plain-storage-answer' ? answers : pulls).delete(data.id);
		waiting.resolve(data);
	});
	function frameFor(target, signal) {
		if (window.navigator?.onLine === false) return Promise.reject(fail('network', 'sync is waiting for a connection.'));
		if (signal?.aborted) return Promise.reject(new DOMException('The request was aborted.', 'AbortError'));
		if (!frames.has(target)) frames.set(target, new Promise((resolve, reject) => {
			const frame = document.createElement('iframe');
			frame.hidden = true; frame.title = ''; frame.setAttribute('aria-hidden', 'true'); frame.dataset.target = target;
			let loadTimer = null;
			const drop = error => {
				clearTimeout(timer); clearTimeout(loadTimer);
				ready.delete(frame); frame.remove(); frames.delete(target);
				reject(error);
			};
			const relayError = () => fail('relay', 'the storage page did not open. try again on rapier.website.');
			const timer = setTimeout(() => drop(relayError()), timeoutMs);
			frame.addEventListener?.('error', () => drop(relayError()), {once: true});
			frame.addEventListener?.('load', () => {
				if (ready.has(frame)) loadTimer = setTimeout(() => { if (ready.has(frame)) drop(relayError()); }, 100);
			}, {once: true});
			ready.set(frame, () => { clearTimeout(timer); clearTimeout(loadTimer); resolve(frame); });
			frame.src = RELAY_PAGE + '#' + encodeURIComponent(target);
			document.body.append(frame);
		}));
		const pending = frames.get(target);
		if (!signal) return pending;
		return new Promise((resolve, reject) => {
			if (signal.aborted) { reject(new DOMException('The request was aborted.', 'AbortError')); return; }
			const onAbort = () => reject(new DOMException('The request was aborted.', 'AbortError'));
			signal.addEventListener('abort', onAbort, {once: true});
			pending.then(
				value => { signal.removeEventListener?.('abort', onAbort); resolve(value); },
				error => { signal.removeEventListener?.('abort', onAbort); reject(error); },
			);
		});
	}
	const headersOf = headers => headers == null ? {} : typeof headers.entries === 'function' && !Array.isArray(headers) ? Object.fromEntries(headers.entries())
		: Array.isArray(headers) ? Object.fromEntries(headers) : {...headers};
	return async function relayFetch(url, init = {}) {
		const address = new URL(String(url));
		if (!publicStorageAddress(address)) throw fail('authority', 'the storage address must be a public https server, with no name or password in it.');
		const signal = init.signal, frame = await frameFor(address.origin, signal), id = ++sequence;
		const post = message => frame.contentWindow.postMessage({...message, id}, origin);
		let body = init.body;
		if (typeof body === 'string') body = new TextEncoder().encode(body);
		const buffer = body == null ? null : body instanceof ArrayBuffer ? body.slice(0) : new Uint8Array(body.buffer, body.byteOffset, body.byteLength).slice().buffer;
		const aborted = () => new DOMException('The request was aborted.', 'AbortError');
		let stream = null, finished = false;
		const stop = () => { if (finished) return; finished = true; answers.delete(id); pulls.delete(id); post({type: 'rapier-plain-storage-cancel'}); };
		const answer = await new Promise((resolve, reject) => {
			if (signal?.aborted) { reject(aborted()); return; }
			const abort = () => { stop(); reject(aborted()); };
			signal?.addEventListener('abort', abort, {once: true});
			answers.set(id, {frame, resolve: value => resolve(value)});
			frame.contentWindow.postMessage({type: 'rapier-plain-storage-fetch', id, url: address.href, method: init.method || 'GET',
				headers: headersOf(init.headers), body: buffer, redirect: init.redirect}, origin, buffer ? [buffer] : []);
		});
		if (answer.failed) { finished = true; throw new TypeError('Failed to fetch'); }
		if (answer.kind === 'opaqueredirect') { finished = true; return Object.freeze({status: 0, type: 'opaqueredirect', redirected: false, url: '', headers: new Headers(), body: null}); }
		if (NULL_BODY.has(answer.status) || answer.empty) { stop(); return new Response(null, {status: answer.status, headers: answer.headers}); }
		stream = new ReadableStream({
			pull: controller => new Promise(resolve => {
				if (finished) { controller.error(aborted()); resolve(); return; }
				pulls.set(id, {frame, resolve: piece => {
					if (piece.failed) { finished = true; controller.error(new TypeError('Failed to fetch')); }
					else if (piece.done) { finished = true; controller.close(); }
					else controller.enqueue(new Uint8Array(piece.chunk));
					resolve();
				}});
				post({type: 'rapier-plain-storage-pull'});
			}),
			cancel: () => stop(),
		}, {highWaterMark: 0});
		signal?.addEventListener('abort', () => { stop(); if (!stream.locked) void stream.cancel().catch(() => {}); }, {once: true});
		return new Response(stream, {status: answer.status, headers: answer.headers});
	};
}
