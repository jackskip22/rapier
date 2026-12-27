// SPDX-License-Identifier: AGPL-3.0-only
import {folderBackupSource, check} from './backup-folder.mjs';
import {writeBackupStream} from './backup-stream.mjs';
import {createBackupSink} from './backup-sink.mjs';
import {backupStageRecord} from './backup-lifecycle.mjs';
import {createHistoryReferenceScanner} from './trash.mjs';

const STAGING_WRITE_BYTES = 64 * 1024;

const failure = error => ({name: String(error?.name || 'Error'), message: String(error?.message || error).slice(0, 1024),
	...(error instanceof AggregateError ? {causes: error.errors.map(failure)} : {})});
const cancelled = () => new Error('backup was canceled');
const FULL = 'the browser\'s storage for this site is full';
const storageFull = cause => Object.assign(new Error(FULL), {name: 'QuotaExceededError', ...(cause ? {cause} : {})});
const synchronous = (value, method) => { if (value !== undefined) throw new Error('backup needs synchronous ' + method); };

function syncFile(handle, modified, pause) {
	const size = handle.getSize();
	if (!Number.isSafeInteger(size) || size < 0) throw new Error('backup sync handle returned an invalid size');
	return {size, lastModified: modified, slice(start, end) { return {async arrayBuffer() {
		const bytes = new Uint8Array(Math.max(0, Math.min(size, end) - start));
		for (let at = 0; at < bytes.length;) {
			await pause();
			const count = handle.read(bytes.subarray(at), {at: start + at});
			if (!Number.isSafeInteger(count) || count <= 0 || count > bytes.length - at) throw new Error('backup sync read did not complete');
			at += count;
		}
		return bytes.buffer;
	}}; }};
}

export function createBackupWorker({postMessage, root = () => navigator.storage.getDirectory(), now = () => performance.now(), yieldTask = () => new Promise(resolve => setTimeout(resolve, 0))}) {
	let active = null, lastId = 0;
	const run = async (request, job) => {
		const {id, names, options} = request, signal = job.controller.signal;
		let access, writable, sink, snapshot, removed = false, closed = false, lastYield = now(), lastProgress = -Infinity, phase;
		const send = (operation, value = {}) => postMessage({id, operation, ...value});
		const pause = async () => {
			if (now() - lastYield >= 50) { await yieldTask(); lastYield = now(); }
			check(signal);
		};
		const progress = value => {
			const time = now();
			if (value.phase !== phase || time - lastProgress >= 250) {
				phase = value.phase; lastProgress = time; send('progress', {value});
			}
		};
		const close = async () => {
			if (closed) return;
			if (writable) { closed = true; await writable.abort?.(); writable = null; }
			else if (access) { synchronous(access.close(), 'close'); closed = true; }
		};
		try {
			const at = async parts => { let dir = await root(); for (const part of parts) dir = await dir.getDirectoryHandle(part); return dir; };
			const directory = await at(request.path), staging = await at(request.staging), archive = await staging.getFileHandle('archive.partial');
			const hasWritable = typeof archive?.createWritable === 'function';
			if (!hasWritable && typeof archive?.createSyncAccessHandle !== 'function') { send('unavailable'); return; }
			if (!Array.isArray(names) || !names.length || names.length > 65533) throw new Error('backup worker needs the complete bounded folder inventory');
			let inside = null;
			try { inside = await directory.resolve(archive); } catch (_) {}
			if (inside?.length) throw new Error('backup staging must be outside the source folder');
			if (hasWritable) writable = await archive.createWritable();
			else access = await archive.createSyncAccessHandle();
			const buffer = new Uint8Array(STAGING_WRITE_BYTES);
			let buffered = 0, written = 0;
			const flush = async () => {
				if (writable) {
					if (buffered > 0) {
						await pause();
						try { await writable.write(buffer.subarray(0, buffered).slice()); }
						catch (error) { throw error?.name === 'QuotaExceededError' ? storageFull(error) : error; }
						written += buffered; buffered = 0;
					}
					return;
				}
				for (let at = 0; at < buffered;) {
					await pause();
					let count;
					try { count = access.write(buffer.subarray(at, buffered), {at: written}); }
					catch (error) { throw error?.name === 'QuotaExceededError' ? storageFull(error) : error; }
					if (count === 0) throw storageFull();
					if (!Number.isSafeInteger(count) || count < 0 || count > buffered - at) throw new Error('backup sync write did not complete');
					at += count; written += count;
				}
				buffered = 0;
			};
			sink = createBackupSink({
				async write(bytes) {
					for (let at = 0; at < bytes.length;) {
						const count = Math.min(buffer.length - buffered, bytes.length - at);
						buffer.set(bytes.subarray(at, at + count), buffered);
						buffered += count; at += count;
						if (buffered === buffer.length) await flush();
					}
				},
				async endMember(size) { if (size >= buffer.length) await flush(); },
				async close() {
					await flush();
					if (writable) {
						try { await writable.close(); }
						catch (error) { throw error?.name === 'QuotaExceededError' ? storageFull(error) : error; }
						closed = true; writable = null;
					} else {
						synchronous(access.truncate(sink.bytes), 'truncate'); synchronous(access.flush(), 'flush');
					}
					snapshot = new File([await archive.getFile()], request.name, {type: 'application/zip'});
					if (snapshot.size !== sink.bytes) throw new Error('backup snapshot size differs from staging');
				},
				async file() { return snapshot || syncFile(access, 0, pause); },
				async abort() { buffered = 0; await close(); },
				async remove() { await close(); await staging.removeEntry(archive.name); removed = true; }
			});
			async function* source() {
				const acquire = async name => {
					check(signal);
					if (typeof name !== 'string' || !name || /[\\\0]/.test(name) || name.split('/').some(p => !p || p === '.' || p === '..')) throw new Error('backup path is not relative');
					const parts = name.split('/'), leaf = parts.pop(); let dir = directory;
					for (const part of parts) dir = await dir.getDirectoryHandle(part);
					const fileHandle = await dir.getFileHandle(leaf), handle = await fileHandle.createSyncAccessHandle();
					try {
						const file = await fileHandle.getFile(), view = syncFile(handle, file.lastModified || 0, pause);
						if (view.size !== file.size) throw new Error('a backup source changed size: ' + name);
						return {name, file, view, handle};
					} catch (error) {
						try { synchronous(handle.close(), 'close'); }
						catch (cleanup) { throw new AggregateError([error, cleanup], 'backup source release failed'); }
						throw error;
					}
				};
				const pending = []; let next = 0, failure;
				const admit = () => pending.push(acquire(names[next++]).then(value => ({value}), error => ({error})));
				try {
					while (next < Math.min(4, names.length)) admit();
					while (pending.length) {
						const result = await pending.shift();
						if (result.error) throw result.error;
						const {name, file, view, handle} = result.value;
						try {
							await pause();
							yield* folderBackupSource(null, {inventory: [{name, size: view.size, modified: view.lastModified, file: view}], stamp: options.stamp, signal});
							if (handle.getSize() !== file.size) throw new Error('a backup source changed size: ' + name);
						} finally { synchronous(handle.close(), 'close'); }
						if (next < names.length) admit();
					}
				} catch (error) { failure = error; }
				finally {
					const errors = failure ? [failure] : [];
					for (const result of await Promise.all(pending)) {
						if (result.error) errors.push(result.error);
						else try { synchronous(result.value.handle.close(), 'close'); } catch (error) { errors.push(error); }
					}
					if (errors.length > 1) throw new AggregateError(errors, 'backup source preparation or release failed');
					if (errors.length) throw errors[0];
				}
			}
			const result = await writeBackupStream(source(), sink, {...options, signal, onProgress: progress, assertCurrent: () => new Promise(resolve => {
				job.current = resolve; send('check');
			})});
			await close();
			send('prepared', {file: snapshot, bytes: result.bytes, files: result.files, payloadBytes: result.payloadBytes, digest: sink.digest});
		} catch (error) {
			try { await close(); } catch (cleanup) { error = new AggregateError([error, cleanup], 'backup handle release failed'); }
			send('failed', {error: failure(error), disposition: removed ? 'removed' : 'retain'});
		}
	};
	return async request => {
		const id = request?.id;
		if (!Number.isSafeInteger(id) || id < 1) return;
		if (request.operation === 'cancel' && active?.id === id) {
			active.controller.abort(cancelled()); active.current?.(false); active.current = null; return;
		}
		if (request.operation === 'current' && active?.id === id && active.current) {
			active.current(request.current === true); active.current = null; return;
		}
		if (request.operation !== 'prepare' || id <= lastId) return;
		lastId = id;
		if (active) { postMessage({id, operation: 'failed', error: failure(new Error('backup worker is busy')), disposition: 'untouched'}); return; }
		const job = active = {id, controller: new AbortController(), current: null};
		try { await run(request, job); } finally { active = null; }
	};
}

export function createBackupWorkerClient({postMessage, assertCurrent, onProgress}) {
	let active = null, nextId = 0, retired = false;
	const finish = (job, value, error) => {
		job.signal?.removeEventListener('abort', job.cancel); active = null;
		if (error) job.reject(error); else job.resolve(value);
	};
	const stop = (job, error) => {
		retired = true;
		try { postMessage({id: job.id, operation: 'cancel'}); }
		catch (cleanup) { error = new AggregateError([error, cleanup], 'backup cancellation could not reach the worker'); }
		error.disposition = 'retain'; finish(job, null, error);
	};
	return {
		prepare(request, {signal} = {}) {
			if (retired) return Promise.reject(new Error('backup worker client is retired'));
			if (active) return Promise.reject(new Error('backup worker client is busy'));
			if (signal?.aborted) return Promise.reject(signal.reason || cancelled());
			request = {...request, names: [...request.names], options: {...request.options}};
			return new Promise((resolve, reject) => {
				const job = active = {id: ++nextId, request, resolve, reject, signal, phase: 'starting'};
				job.cancel = () => {
					try { postMessage({id: job.id, operation: 'cancel'}); }
					catch (error) { retired = true; error.disposition = 'retain'; finish(job, null, error); }
				};
				signal?.addEventListener('abort', job.cancel, {once: true});
				try { postMessage({...request, id: job.id, operation: 'prepare'}); }
				catch (error) { finish(job, null, error); }
			});
		},
		fail(error) {
			retired = true;
			if (active) stop(active, error);
		},
		async receive(message) {
			const job = active;
			if (!job || message?.id !== job.id) return false;
			try {
				if (message.operation === 'progress') { if (job.phase === 'starting') job.phase = 'preparing'; onProgress?.(message.value); return true; }
				if (message.operation === 'check') {
					if (job.phase !== 'starting' && job.phase !== 'preparing') return false;
					job.phase = 'checking';
					const current = await assertCurrent();
					if (active !== job) return false;
					const accepted = current === true && !job.signal?.aborted;
					job.phase = accepted ? 'certifying' : 'refused';
					postMessage({id: job.id, operation: 'current', current: accepted}); return true;
				}
				if (message.operation === 'unavailable') {
					if (job.phase !== 'starting') throw new Error('backup capability absence arrived after work started');
					if (job.signal?.aborted) finish(job, null, Object.assign(cancelled(), {cause: job.signal.reason, disposition: 'untouched'}));
					else finish(job, {status: 'unavailable'});
					return true;
				}
				if (message.operation === 'failed') {
					const error = Object.assign(new Error(message.error?.message || 'backup worker failed'), {...(message.error?.name === 'QuotaExceededError' ? {name: 'QuotaExceededError'} : {}), disposition: message.disposition === 'removed' || message.disposition === 'untouched' ? message.disposition : 'retain'});
					finish(job, null, error); return true;
				}
				if (message.operation !== 'prepared') return false;
				if (job.phase !== 'certifying') throw new Error('backup worker completed without the current snapshot acknowledgement');
				const {request} = job, record = backupStageRecord({name: request.name, stamp: new Date(request.options.stamp).toISOString(), files: request.names.length, bytes: message.bytes, digest: message.digest});
				if (!(message.file instanceof File) || message.file.size !== record.bytes || message.file.name !== record.name || message.file.type !== 'application/zip' || message.files !== record.files + 1) throw new Error('backup worker completion does not identify its exact File');
				finish(job, {status: job.signal?.aborted ? 'cancelled' : 'prepared', record, file: job.signal?.aborted ? null : message.file}); return true;
			} catch (error) {
				if (active === job) stop(job, error);
				return false;
			}
		}
	};
}

export function installBackupWorker(scope = globalThis) {
	if (typeof scope.document !== 'undefined') throw new Error('backup sync storage needs a dedicated worker');
	const receive = createBackupWorker({postMessage: message => scope.postMessage(message)}), scan = createHistoryReferenceScanner();
	scope.onmessage = ({data}) => {
		if (data?.operation === 'history-scan') {
			try {
				if (!Number.isSafeInteger(data.id) || data.id < 1 || !['clear', 'add', 'reset', 'bytes'].includes(data.action)) throw new Error('Invalid history reference request');
				const found = scan[data.action](data.action === 'add' ? data.hashes : data.bytes) || [];
				scope.postMessage({operation: 'history-scan-result', id: data.id, found});
			} catch (error) { scope.postMessage({operation: 'history-scan-result', id: data.id, error: String(error?.message || error)}); }
			return;
		}
		receive(data).catch(error => scope.setTimeout(() => { throw error; }, 0));
	};
}
