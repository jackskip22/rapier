// SPDX-License-Identifier: AGPL-3.0-only
import {createHTTP, refuse, retryAfter} from './provider-http.mjs';
import {sha256State} from '../kit/ledger/hash.mjs';
import {s3Bucket, signV4, encodeObjectKey, canonicalQuery, readS3XML, s3XMLScalar, EMPTY_SHA256} from './s3-wire.mjs';
import {copySource, plainConflict, plainName, areaName, plainBytes, plainFolder, sameBytes, PLAIN_MAX_BYTES} from './plain-store.mjs';
import {plainPoll} from './plain-poll.mjs';
import {createPlainDestination} from './plain-destination.mjs';

const te = new TextEncoder(), td = new TextDecoder('utf-8', {fatal: true});
const escapeXML = v => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const hex = bytes => [...new Uint8Array(bytes)].map(b => b.toString(16).padStart(2, '0')).join('');
const sha256 = async bytes => bytes instanceof Uint8Array && bytes.byteLength < 65536 ? (() => { const h = sha256State(); h.update(bytes); return h.finish(); })() : hex(await crypto.subtle.digest('SHA-256', bytes));
const CHECK = '.rapier-plain-check';
const MARKER = '.rapier-sync';
const ETAG = /^"[\x21\x23-\x7e\x80-\xff]{1,200}"$/;
const MULTIPART_LIMIT = 8 * 1024 * 1024;
const COPY_FLOOR = 1024 * 1024;
const AREAS = new Set(['files', '.rapier-cards', '.rapier-settings', '.rapier/history', '.rapier/removed']);

export function createS3PlainStore(options = {}) { return s3PlainStore(options); }

function s3PlainStore(options, shared = null) {
	const {fetch: fetchFn, accessKeyId, secretAccessKey, sessionToken, region, signal, clock = () => new Date()} = options;
	if (typeof fetchFn !== 'function') refuse('fetch', 'an injected fetch is required');
	if (typeof accessKeyId !== 'string' || !accessKeyId || typeof secretAccessKey !== 'string' || !secretAccessKey) refuse('auth', 'a bucket key and its secret are required');
	if (!/^[a-z0-9-]{1,63}$/.test(region || '')) refuse('config', 'enter the bucket\'s region (auto for Cloudflare R2)');
	const place = s3Bucket(options), prefix = plainFolder(options.folder).join('/') + '/';
	const area = options.area;
	const checkedName = value => plainName(value, {area});
	const http = createHTTP({fetch: fetchFn, signal, timeoutMs: options.timeoutMs ?? 30000, wait: options.wait});
	async function request(method, name, {body, query = [], headers: extra = {}, read = method === 'GET', max = PLAIN_MAX_BYTES} = {}) {
		const path = place.path + (name === null ? '' : prefix + name), qs = canonicalQuery(query);
		const url = place.origin + encodeObjectKey(path) + (qs ? '?' + qs : '');
		const hash = body ? await sha256(body) : EMPTY_SHA256;
		let signedAt = 0;
		return http.retry(() => http.request(url, {origin: place.origin, method, body, allowHTTP: place.origin.startsWith('http:'), exactTarget: true, maxBytes: max,
			prepare: async () => {
				const now = clock(); signedAt = now.getTime();
				const date = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
				const headers = {host: new URL(place.origin).host, 'x-amz-date': date, 'x-amz-content-sha256': hash, ...extra,
					...(body ? {'content-type': 'text/markdown; charset=utf-8'} : {}), ...(sessionToken ? {'x-amz-security-token': sessionToken} : {})};
				const signed = await signV4({method, path, query, headers, payloadHash: hash, region, accessKeyId, secretAccessKey});
				delete headers.host;
				headers.authorization = signed.authorization;
				return headers;
			},
			inspect: response => {
				if (response.status === 401) refuse('auth', 'the bucket refused this key; give it read and write access to the folder');
				if (response.status === 507) refuse('quota', 'the bucket is full; notes are kept');
				if (response.status === 413) refuse('too_large', 'the file is too large for this bucket; notes are kept');
				return response.status === 403 || response.status === 400 || response.status === 404 || read && response.status === 200;
			}}), response => {
				if (response.status === 429) return {error: Object.assign(new Error('the bucket is slowing requests down; notes are kept'), {code: 'rate'}), delay: retryAfter(response)};
				if (response.status >= 500 && response.status !== 507) return {error: Object.assign(new Error('the bucket is refusing requests for now; notes are kept'), {code: 'server'}), delay: retryAfter(response)};
				if (response.status === 403 || response.status === 400 || response.status === 404) {
					let xmlCode = '';
					try { xmlCode = s3XMLScalar(readS3XML(td.decode(response.bytes), 'Error'), 'Code') || ''; } catch {}
					if (xmlCode === 'SlowDown' || xmlCode === 'RequestLimitExceeded') return {error: Object.assign(new Error('the bucket is slowing requests down; notes are kept'), {code: 'rate'}), delay: retryAfter(response)};
					const serverNow = Date.parse(response.headers.get('date') || '');
					if (xmlCode === 'RequestTimeTooSkewed' || !xmlCode && response.status === 403 && Number.isFinite(serverNow) && Math.abs(serverNow - signedAt) > 15 * 60 * 1000) refuse('clock', 'this device clock is out of date. notes are kept');
					if (xmlCode === 'QuotaExceeded') refuse('quota', 'the bucket is full; notes are kept');
					if (xmlCode === 'EntityTooLarge') refuse('too_large', 'the file is too large for this bucket; notes are kept');
					if (['InvalidAccessKeyId', 'SignatureDoesNotMatch', 'ExpiredToken', 'InvalidToken', 'TokenRefreshRequired'].includes(xmlCode)) refuse('auth', 'the bucket refused this key; give it read and write access to the folder');
					if (xmlCode === 'NoSuchBucket') refuse('bucket', 'bucket');
					if (response.status === 403) refuse('permission', 'the bucket refused this key; give it read and write access to the folder');
				}
				return null;
			}, method === 'GET' || method === 'HEAD');
	}
	const unconfirmed = status => refuse(status === 507 ? 'quota' : 'http', `the bucket did not confirm the change (HTTP ${status}); the note is kept`);
	const tagOf = response => { const tag = response.headers.get('etag')?.trim(); if (!ETAG.test(tag || '')) refuse('etag', 'the bucket gave no ETag; the file cannot be changed safely'); return tag; };
	async function read(file) {
		const res = await request('GET', checkedName(file));
		if (res.status === 404) return null;
		if (res.status !== 200) unconfirmed(res.status);
		return {bytes: res.bytes, rev: tagOf(res)};
	}
	const copyTo = (from, to, rev) => request('PUT', to, {read: true, headers: {'x-amz-copy-source': encodeObjectKey(place.bucket + '/' + prefix + from), 'x-amz-copy-source-if-match': rev, 'if-none-match': '*',
		...(/\.r2\.cloudflarestorage\.com$/i.test(new URL(place.origin).hostname) ? {'cf-copy-destination-if-none-match': '*'} : {})}});
	async function proveCopy() {
		const names = [0, 1].map(() => CHECK + '-' + crypto.randomUUID()), bodies = [new Uint8Array([0, 13, 10]), new Uint8Array([255, 10])], tags = [];
		try {
			for (let i = 0; i < 2; i++) {
				const made = await request('PUT', names[i], {body: bodies[i], headers: {'if-none-match': '*'}});
				if (![200, 201].includes(made.status)) return false; tags[i] = tagOf(made);
			}
			if (![409, 412].includes((await copyTo(names[0], names[1], tags[0])).status)) return false;
			const kept = await request('GET', names[1]);
			return kept.status === 200 && tagOf(kept) === tags[1] && sameBytes(kept.bytes, bodies[1]);
		} catch (error) { if (error?.unanswered === true || ['permission', 'auth'].includes(error?.code)) return false; throw error; }
		finally {
			for (const name of names) try { const left = await request('HEAD', name); if (left.status === 200) await request('DELETE', name, {headers: {'if-match': tagOf(left)}}); } catch {}
		}
	}
	async function copied(file, copy) {
		shared.copies ??= proveCopy(); shared.copies.catch(() => { shared.copies = null; });
		if (!await shared.copies) return null;
		const res = await copyTo(copy.name, file, copy.rev);
		if (res.status !== 200) return null;
		let tag = ''; try { tag = s3XMLScalar(readS3XML(td.decode(res.bytes), 'CopyObjectResult'), 'ETag') || ''; } catch {}
		if (!ETAG.test(tag)) return null;
		return {rev: tag, ...(tag === copy.rev && /^"[0-9a-f]+"$/i.test(tag) ? {same: true} : {})};
	}
	const destination = shared?.destination || createPlainDestination({disk: options.disk, place: options.place,
		identity: () => ['s3', place.endpoint, place.bucket, prefix], read: () => read(MARKER),
		stat: async () => {
			const res = await request('HEAD', MARKER);
			if (res.status === 404) return null;
			if (res.status !== 200) unconfirmed(res.status);
			return {rev: tagOf(res)};
		},
		write: async bytes => {
			const res = await request('PUT', MARKER, {body: bytes, headers: {'if-none-match': '*'}});
			if ([404, 409, 412].includes(res.status)) throw plainConflict();
			if (![200, 201].includes(res.status)) unconfirmed(res.status);
			return {rev: tagOf(res)};
		}});
	let ready = null, admitted = false;
	function connect() {
		if (shared && shared.connect !== connect) return shared.connect();
		if (admitted) destination.place;
		ready ??= (async () => {
			await destination.connect({create: false});
			if ((await destination.cursor())?.proof === true) { admitted = true; return true; }
			destination.beginPass();
			try {
				const probe = CHECK + '-' + crypto.randomUUID();
				const original = new Uint8Array([0, 13, 10]), changed = new Uint8Array([255, 10, 0]);
				const unsafe = () => refuse('conditional', 'this bucket does not enforce conditional writes and removal');
				await destination.beforeWrite();
				const first = await request('PUT', probe, {body: original, headers: {'if-none-match': '*'}});
				if (first.status === 412) throw plainConflict();
				if (![200, 201].includes(first.status)) unconfirmed(first.status);
				let current = tagOf(first), expected = original;
				const unchanged = async () => {
					const back = await request('GET', probe);
					if (back.status !== 200 || tagOf(back) !== current || !sameBytes(back.bytes, expected)) unsafe();
				};
				await unchanged();
				for (const headers of [{'if-none-match': '*'}, {'if-match': '"rapier-check-' + crypto.randomUUID() + '"'}]) {
					const again = await request('PUT', probe, {body: changed, headers});
					if (again.status !== 412) unsafe();
					await unchanged();
				}
				const denied = await request('DELETE', probe, {headers: {'if-match': '"rapier-check-' + crypto.randomUUID() + '"'}});
				if (denied.status !== 412) unsafe();
				await unchanged();
				const stale = current, replaced = await request('PUT', probe, {body: changed, headers: {'if-match': current}});
				if (![200, 201].includes(replaced.status)) unsafe();
				current = tagOf(replaced); expected = changed;
				if (current === stale) unsafe();
				await unchanged();
				for (const method of ['PUT', 'DELETE']) {
					const late = await request(method, probe, {headers: {'if-match': stale}, ...(method === 'PUT' ? {body: original} : {})});
					if (late.status !== 412) unsafe();
					await unchanged();
				}
				const removed = await request('DELETE', probe, {headers: {'if-match': current}});
				if (![200, 204].includes(removed.status)) unconfirmed(removed.status);
				if ((await request('GET', probe)).status !== 404) unsafe();
				await destination.save({proof: true}); admitted = true;
				return true;
			} finally { destination.endPass(); }
		})();
		ready.catch(() => { ready = null; });
		return ready;
	}
	if (!shared) {
		let rows = [];
		const scan = async () => {
			const out = [], seen = new Set(), cursors = new Set();
			let cursor = null;
			for (let pages = 0; pages < 1000; pages++) {
				const query = [['list-type', '2'], ['encoding-type', 'url'], ['max-keys', '1000'], ['prefix', prefix]];
				if (cursor) query.push(['continuation-token', cursor]);
				const res = await request('GET', null, {query, max: 4 * 1024 * 1024});
				if (res.status === 404) refuse('bucket', 'bucket');
				if (res.status !== 200) unconfirmed(res.status);
				let xml; try { xml = readS3XML(td.decode(res.bytes)); } catch (error) { if (error?.code) throw error; refuse('response', 'your storage sent an unreadable folder list. try syncing again'); }
				const encoded = s3XMLScalar(xml, 'EncodingType') === 'url', decode = value => { try { return encoded ? decodeURIComponent(value.replace(/\+/g, '%20')) : value; } catch { refuse('response', 'your storage listed an unreadable file name'); } };
				if (s3XMLScalar(xml, 'Name', true) !== place.bucket || decode(s3XMLScalar(xml, 'Prefix', true)) !== prefix) refuse('authority', 'your storage returned files for another folder');
				for (const row of xml.children.filter(child => child.name === 'Contents')) {
					const key = decode(s3XMLScalar(row, 'Key', true));
					if (!key.startsWith(prefix)) refuse('authority', 'your storage listed a file outside the sync folder');
					const name = key.slice(prefix.length);
					if (!name || name.endsWith('/')) continue;
					if (seen.has(name)) refuse('listing', 'your storage listed one file twice'); seen.add(name);
					const size = Number(s3XMLScalar(row, 'Size', true)), rev = s3XMLScalar(row, 'ETag', true);
					if (!Number.isSafeInteger(size) || size < 0 || !ETAG.test(rev)) refuse('response', 'your storage listed a file without a readable size or version');
					out.push({path: name, rev, size});
				}
				const more = s3XMLScalar(xml, 'IsTruncated', true);
				if (more === 'false') return out;
				const next = s3XMLScalar(xml, 'NextContinuationToken');
				if (more !== 'true' || !next || next === cursor || cursors.has(next)) refuse('cursor', 'your storage did not finish listing the folder. try syncing again');
				cursors.add(next); cursor = next;
			}
			refuse('too_large', 'the folder has too many files to list in one sync');
		};
		shared = {connect, admitted: () => admitted, destination, poll: plainPoll(async () => {
			await connect();
			const next = await scan();
			await destination.check(next.find(row => row.path === MARKER));
			http.check(); rows = next;
		}), rows: () => rows, prefix};
	}
	const areas = new Map();
	return Object.freeze({
		pause: http.pause, connect, prefix,
		get place() {
			if (!shared.admitted()) refuse('connection', 'connect the storage folder first.');
			return area ? JSON.stringify([...JSON.parse(destination.place), area + '/']) : destination.place;
		},
		get marker() { return destination.marker; },
		async destinationIdentity({create = false} = {}) {
			await destination.connect({create}); await connect();
			return Object.freeze({marker: destination.marker, storePlace: destination.place});
		},
		markerRows() {
			const row = shared.rows().find(row => row.path === MARKER);
			return row ? [{name: MARKER, rev: row.rev, size: row.size}] : [];
		},
		async beginPoll() {
			await connect(); destination.beginPass();
			try { await shared.poll.begin(); } catch (error) { destination.endPass(); throw error; }
		},
		endPoll() { shared.poll.end(); destination.endPass(); },
		area: name => {
			if (area || !AREAS.has(name)) refuse('authority', 'area');
			if (!areas.has(name)) areas.set(name, s3PlainStore({...options, area: name, folder: name === 'files' ? options.folder : prefix + name}, shared));
			return areas.get(name);
		},
		async list() {
			http.check(); await connect(); await shared.poll.read(); http.check();
			return shared.rows().filter(row => row.path !== MARKER).flatMap(({path, rev, size}) => { const name = areaName(path, area); return name ? [{name, rev, size}] : []; });
		},
		async get(file) {
			checkedName(file);
			await connect();
			return read(file);
		},
		async put(file, bytes, condition = {}) {
			if (checkedName(file) === MARKER) refuse('authority', 'the destination marker cannot be changed');
			plainBytes(bytes); await connect();
			const headers = condition.ifAbsent === true ? {'if-none-match': '*'} : ETAG.test(condition.ifRev || '') ? {'if-match': condition.ifRev} : refuse('conditional', 'a file is written only as new or over the ETag last read');
			destination.beginPass();
			try {
				await destination.beforeWrite();
				const copy = copySource(condition), kept = copy && bytes.length >= COPY_FLOOR && await copied(file, copy);
				if (kept) return kept;
				if (bytes.length > MULTIPART_LIMIT) {
					const multipartWrite = async (target, payload, condHeaders) => {
						const initRes = await request('POST', target, {query: [['uploads', '']], read: true});
						if (initRes.status !== 200) unconfirmed(initRes.status);
						const uploadId = s3XMLScalar(readS3XML(td.decode(initRes.bytes), 'InitiateMultipartUploadResult'), 'UploadId', true);
						const parts = [];
						try {
							for (let at = 0, partNumber = 1; at < payload.length; at += MULTIPART_LIMIT, partNumber++) {
								const chunk = payload.subarray(at, Math.min(at + MULTIPART_LIMIT, payload.length));
								let partRes, tries = 0;
								for (;;) {
									try {
										partRes = await request('PUT', target, {query: [['partNumber', String(partNumber)], ['uploadId', uploadId]], body: chunk});
										break;
									} catch (error) {
										if (!['network', 'timeout', 'server'].includes(error?.code) || ++tries > 4) throw error;
										await http.wait(200 * 2 ** (tries - 1));
									}
								}
								if (partRes.status !== 200) unconfirmed(partRes.status);
								parts.push({partNumber, etag: tagOf(partRes)});
							}
							const xmlBody = '<CompleteMultipartUpload>' + parts.map(p => `<Part><PartNumber>${p.partNumber}</PartNumber><ETag>${escapeXML(p.etag)}</ETag></Part>`).join('') + '</CompleteMultipartUpload>';
							const done = await request('POST', target, {query: [['uploadId', uploadId]], body: te.encode(xmlBody), headers: condHeaders, read: true});
							if ([404, 409, 412].includes(done.status)) return done;
							if (done.status !== 200) unconfirmed(done.status);
							const rootXml = readS3XML(td.decode(done.bytes), 'CompleteMultipartUploadResult');
							const completedTag = s3XMLScalar(rootXml, 'ETag') || done.headers.get('etag')?.trim();
							if (!ETAG.test(completedTag || '')) refuse('etag', 'the bucket gave no multipart ETag');
							return {status: 200, rev: completedTag};
						} catch (error) {
							await request('DELETE', target, {query: [['uploadId', uploadId]]}).catch(() => {});
							throw error;
						}
					};
					if (!shared.multipartProved) {
						const mpProbe = CHECK + '-mp-' + crypto.randomUUID(), one = Uint8Array.of(1);
						const seeded = await request('PUT', mpProbe, {body: one, headers: {'if-none-match': '*'}});
						if (![200, 201].includes(seeded.status)) unconfirmed(seeded.status);
						try {
							const denied = await multipartWrite(mpProbe, one, {'if-none-match': '*'});
							if (denied.status !== 412) refuse('conditional', 'this bucket does not enforce preconditions on multipart completion');
							const stale = await multipartWrite(mpProbe, one, {'if-match': '"' + '0'.repeat(32) + '"'});
							if (stale.status !== 412) refuse('conditional', 'this bucket does not enforce preconditions on multipart completion');
						} finally {
							await request('DELETE', mpProbe, {headers: {'if-match': tagOf(seeded)}}).catch(() => {});
						}
						shared.multipartProved = true;
					}
					const done = await multipartWrite(file, bytes, headers);
					if ([404, 409, 412].includes(done.status)) throw plainConflict();
					return {rev: done.rev};
				}
				const res = await request('PUT', file, {body: bytes, headers});
				if ([404, 409, 412].includes(res.status)) throw plainConflict();
				if (![200, 201].includes(res.status)) unconfirmed(res.status);
				return {rev: tagOf(res)};
			} finally { destination.endPass(); }
		},
		async remove(file, {ifRev} = {}) {
			if (checkedName(file) === MARKER) refuse('authority', 'the destination marker cannot be changed');
			await connect();
			if (!ETAG.test(ifRev || '')) refuse('conditional', 'a file is removed only at the ETag last read');
			destination.beginPass();
			try {
				await destination.beforeWrite();
				const res = await request('DELETE', file, {headers: {'if-match': ifRev}});
				if (res.status === 404) return false;
				if ([409, 412].includes(res.status)) throw plainConflict();
				if (![200, 204].includes(res.status)) unconfirmed(res.status);
				return true;
			} finally { destination.endPass(); }
		},
	});
}
