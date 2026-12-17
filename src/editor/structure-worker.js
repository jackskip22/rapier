// SPDX-License-Identifier: AGPL-3.0-only
/* RAPIER_STRUCTURE_MODULE */

function _rapierStructureWorkerBody() {
	let generation = 0;
	self.onmessage = function (event) {
		const data = event.data || {};
		if (data.type === 'boot') {
			generation = Number(data.generation || 0);
			self.postMessage(JSON.stringify({ type: 'ready', generation }));
			return;
		}
		if (data.type !== 'analyze' || Number(data.generation || 0) !== generation) return;
		let analysis;
		try { analysis = self.__rapierStructureAnalyze(data.request); }
		catch (error) {
			analysis = {
				ok: false, engine: 'acorn@8.19.0', status: 'unavailable', complete: false,
				unavailable: 'structure_worker_failure',
				failure: String((error && error.message) || error).slice(0, 240),
			};
		}
		const limit = Math.max(512, Number(data.request && data.request.limits &&
			data.request.limits.resultBytes || 1048576));
		const reply = value => JSON.stringify({ type: 'result', generation, jobId: data.jobId, analysis: value });
		if (!analysis.budget || typeof analysis.budget !== 'object') analysis.budget = { limits: {}, used: {} };
		if (!analysis.budget.used || typeof analysis.budget.used !== 'object') analysis.budget.used = {};
		analysis.budget.used.resultBytes = 0;
		const rest = new TextEncoder().encode(reply(analysis)).byteLength - 1;
		let size = rest + 1;
		while (size !== rest + String(size).length) size = rest + String(size).length;
		analysis.budget.used.resultBytes = size;
		self.postMessage(size <= limit ? reply(analysis) : reply({
			ok: true, engine: 'acorn@8.19.0', status: 'bounded', complete: false,
			unavailable: 'result_too_large', truncated: true,
			omissions: [{ domain: 'result_bytes', reason: 'result_byte_budget', observed: size,
				emitted: 0, omitted: size, exact: true, unit: null }],
		}));
	};
}

async function _buildStructureWorkerSource() {
	let inflated = globalThis._rapierAcornSource;
	if (typeof inflated !== 'string') {
		try {
			await RapierParts.need('acorn');
			inflated = globalThis._rapierAcornSource;
		}
		catch (_) { return null; }
	}
	if (typeof inflated !== 'string') return null;
	return inflated
		+ '\n;self.__rapierStructureAnalyze=' + _rapierStructureAnalyze.toString() + ';'
		+ '\n;(' + _rapierStructureWorkerBody.toString() + ')();';
}

const _RAPIER_STRUCTURE_BOOT_MS = 5000;
const _RAPIER_STRUCTURE_WAITER_LIMIT = 64;
function _rapierStructureUnbucket(job) {
	if (!job) return;
	const runtime = _rapierStructureRuntime;
	const bucket = runtime.byKey.get(job.key);
	if (!Array.isArray(bucket)) return;
	const at = bucket.indexOf(job);
	if (at >= 0) bucket.splice(at, 1);
	if (!bucket.length) runtime.byKey.delete(job.key);
}

function _rapierStructureSyncDiscovery() {
	try { _rapierWebMcpSync(); } catch (_) {}
	try { _rapierAgentBarRender(); } catch (_) {}
}

function _rapierStructureSetLive(value) {
	_rapierStructureRuntime.live = value ? 1 : 0;
	try { _rapierAgentBarRender(); } catch (_) {}
}

function _rapierStructureRequestKey(request) {
	const source = request && request.mode === 'receipt'
		? String(request.before?.source || '') + '\u0000' + String(request.after?.source || '')
		: String(request && request.source || '');
	const integrity = _rapierTextIntegrity(source);
	return JSON.stringify([
		String(request && request.mode || ''), String(request && request.kind || ''),
		String(request && request.dialect || ''), integrity.chars, integrity.fnv, integrity.adler,
		String(request && request.query || ''), request && request.kinds || null,
		request && request.within || null, request && request.at || null,
		request && request.target || null, request && request.identity || null,
		request && request.globals || null, request && request.limits || null,
		Number(request && request.matchOffset || 0), Number(request && request.matchLimit || 0),
	]);
}

function _rapierStructureSameRequest(left, right) {
	return String(left && left.source || '') === String(right && right.source || '') &&
		String(left && left.before?.source || '') === String(right && right.before?.source || '') &&
		String(left && left.after?.source || '') === String(right && right.after?.source || '') &&
		JSON.stringify(left && left.before?.identity || null) === JSON.stringify(right && right.before?.identity || null) &&
		JSON.stringify(left && left.after?.identity || null) === JSON.stringify(right && right.after?.identity || null) &&
		String(left && left.mode || '') === String(right && right.mode || '') &&
		String(left && left.kind || '') === String(right && right.kind || '') &&
		String(left && left.dialect || '') === String(right && right.dialect || '') &&
		String(left && left.query || '') === String(right && right.query || '') &&
		JSON.stringify(left && left.kinds || null) === JSON.stringify(right && right.kinds || null) &&
		JSON.stringify(left && left.within || null) === JSON.stringify(right && right.within || null) &&
		JSON.stringify(left && left.at || null) === JSON.stringify(right && right.at || null) &&
		JSON.stringify(left && left.target || null) === JSON.stringify(right && right.target || null) &&
		Number(left && left.matchOffset || 0) === Number(right && right.matchOffset || 0) &&
		Number(left && left.matchLimit || 0) === Number(right && right.matchLimit || 0) &&
		JSON.stringify(left && left.identity || null) === JSON.stringify(right && right.identity || null) &&
		JSON.stringify(left && left.globals || null) === JSON.stringify(right && right.globals || null) &&
		JSON.stringify(left && left.limits || null) === JSON.stringify(right && right.limits || null);
}

function _rapierStructureSettleJob(job, value) {
	if (!job) return;
	clearTimeout(job.timer);
	job.timer = null;
	_rapierStructureUnbucket(job);
	const waiters = job.waiters.splice(0);
	for (const waiter of waiters) {
		if (waiter.abort && waiter.signal) {
			try { waiter.signal.removeEventListener('abort', waiter.abort); } catch (_) {}
		}
		waiter.resolve(value);
	}
}

function _rapierStructureFailQueue(reason) {
	const value = _rapierStructureUnavailable(reason);
	const queued = _rapierStructureRuntime.queue.splice(0);
	for (const job of queued) _rapierStructureSettleJob(job, value);
}

let _rapierStructureBuilding = null;

function _rapierStructureCreateWorker() {
	const runtime = _rapierStructureRuntime;
	if (runtime.worker) return Promise.resolve(true);
	if (globalThis.RapierWorkerExecution.workerStartupRefused('rapier-structure')) {
		runtime.phase = 'unavailable'; runtime.lastFailure = 'worker_api_unavailable';
		_rapierStructureFailQueue('structure_worker_unavailable');
		_rapierStructureSyncDiscovery();
		return Promise.resolve(false);
	}
	if (_rapierStructureBuilding) return _rapierStructureBuilding;
	_rapierStructureBuilding = (async function attempt() {
		let worker = null;
		try {
			const source = await _buildStructureWorkerSource();
			if (!source) throw new Error('worker source unavailable');
			worker = globalThis.RapierWorkerExecution.createWorkerExecution({source, name: 'rapier-structure'});
			runtime.generation += 1;
			const generation = runtime.generation;
			runtime.phase = runtime.lastFailure ? 'recovering' : 'starting';
			runtime.worker = worker;
			worker.onmessage = event => _rapierStructureWorkerMessage(event, worker, generation);
			worker.onerror = () => {
				if (runtime.worker === worker && runtime.generation === generation) {
					_rapierStructureRestart('structure_worker_crashed');
				}
			};
			worker.onmessageerror = () => {
				if (runtime.worker === worker && runtime.generation === generation) {
					_rapierStructureRestart('structure_worker_message_error');
				}
			};
			worker.postMessage({ type: 'boot', generation });
			clearTimeout(runtime.bootTimer);
			runtime.bootTimer = setTimeout(() => {
				if (runtime.worker === worker && runtime.generation === generation && runtime.phase !== 'ready') {
					_rapierStructureRestart('structure_worker_boot_timeout');
				}
			}, _RAPIER_STRUCTURE_BOOT_MS);
			_rapierStructureSyncDiscovery();
			return true;
		} catch (_) {
			clearTimeout(runtime.bootTimer); runtime.bootTimer = null;
			runtime.worker = null; runtime.phase = 'unavailable';

			if (worker) { try { worker.terminate(); } catch (_) {} }
			runtime.lastFailure = 'structure_worker_unavailable';
			_rapierStructureFailQueue('structure_worker_unavailable');
			_rapierStructureSyncDiscovery();
			return false;
		} finally {
			_rapierStructureBuilding = null;
		}
	})();
	return _rapierStructureBuilding;
}

async function _rapierStructureRestart(reason) {
	const runtime = _rapierStructureRuntime;
	const failedBeforeReady = runtime.phase === 'starting' || runtime.phase === 'recovering';
	runtime.startFailures = failedBeforeReady ? runtime.startFailures + 1 : 0;
	clearTimeout(runtime.bootTimer); runtime.bootTimer = null;
	const active = runtime.active;
	runtime.active = null;
	_rapierStructureSetLive(false);
	if (active) _rapierStructureSettleJob(active, _rapierStructureUnavailable(reason));
	const worker = runtime.worker;
	runtime.worker = null;
	if (worker) { try { worker.terminate(); } catch (_) {} }
	runtime.phase = 'recovering';
	runtime.lastFailure = String(reason || 'structure_worker_crashed');
	_rapierStructureSyncDiscovery();
	if (runtime.startFailures >= 2) {
		runtime.phase = 'unavailable';
		_rapierStructureFailQueue(reason);
		_rapierStructureSyncDiscovery();
		return;
	}
	if (await _rapierStructureCreateWorker()) return;
	_rapierStructureFailQueue(reason);
}

function _rapierStructureWorkerMessage(event, worker, generation) {
	const runtime = _rapierStructureRuntime;
	if (worker !== runtime.worker || generation !== runtime.generation) return;
	let data;
	try {
		if (typeof event.data !== 'string') throw new Error('non-string worker reply');
		data = JSON.parse(event.data);
	} catch (_) {
		_rapierStructureRestart('structure_worker_message_error');
		return;
	}
	if (Number(data.generation || 0) !== generation) return;
	if (data.type === 'ready') {
		clearTimeout(runtime.bootTimer); runtime.bootTimer = null;
		runtime.startFailures = 0;
		runtime.phase = 'ready'; runtime.lastFailure = '';
		_rapierStructureSyncDiscovery();
		_rapierStructureStartNext();
		return;
	}
	const active = runtime.active;
	if (data.type !== 'result' || !active || Number(data.jobId || 0) !== active.id) return;
	const limit = Math.max(512, Number(active.request && active.request.limits &&
		active.request.limits.resultBytes || _RAPIER_STRUCTURE_LIMITS.resultBytes));
	if (new Blob([event.data]).size > limit) {
		_rapierStructureRestart('structure_result_too_large');
		return;
	}
	runtime.active = null;
	_rapierStructureSetLive(false);
	_rapierStructureSettleJob(active, data.analysis || _rapierStructureUnavailable('structure_worker_failure'));
	_rapierStructureStartNext();
}

function _rapierStructureStartNext() {
	const runtime = _rapierStructureRuntime;
	if (runtime.phase !== 'ready' || runtime.active || !runtime.worker) return;
	let job = null;
	while (runtime.queue.length && !job) {
		const candidate = runtime.queue.shift();
		if (candidate.waiters.length) job = candidate;
		else _rapierStructureUnbucket(candidate);
	}
	if (!job) return;
	runtime.active = job;
	_rapierStructureSetLive(true);
	const chars = String(job.request.source || '').length +
		String(job.request.before?.source || '').length + String(job.request.after?.source || '').length;
	const timeout = Math.min(60000, 5000 + Math.ceil(chars / (1024 * 1024)) * 4000);
	job.timer = setTimeout(() => {
		if (_rapierStructureRuntime.active === job) _rapierStructureRestart('structure_timeout');
	}, timeout);
	try {
		runtime.worker.postMessage({
			type: 'analyze', generation: runtime.generation, jobId: job.id, request: job.request,
		});
	} catch (_) {
		_rapierStructureRestart('structure_worker_unavailable');
	}
}

function _rapierStructureCancelWaiter(job, waiter) {
	const at = job.waiters.indexOf(waiter);
	if (at < 0) return;
	job.waiters.splice(at, 1);
	waiter.resolve(_rapierStructureCancelled());
	if (job.waiters.length) return;
	if (_rapierStructureRuntime.active === job) {

		_rapierStructureUnbucket(job);
		_rapierStructureRestart('structure_cancelled');
		return;
	}
	const queued = _rapierStructureRuntime.queue.indexOf(job);
	if (queued >= 0) _rapierStructureRuntime.queue.splice(queued, 1);
	_rapierStructureUnbucket(job);
}

function _rapierStructureOffThread(request, signal) {
	if (signal && signal.aborted) return Promise.resolve(_rapierStructureCancelled());
	const runtime = _rapierStructureRuntime;
	const preliminary = _rapierStructureRequestKey(request);
	const bucket = runtime.byKey.get(preliminary) || [];
	let job = bucket.find(candidate => _rapierStructureSameRequest(candidate.request, request)) || null;
	if (!job) {
		if (runtime.queue.length + (runtime.active ? 1 : 0) >= 5) {
			return Promise.resolve(_rapierStructureUnavailable('structure_busy'));
		}
		const id = ++runtime.sequence;
		job = {
			id, key: preliminary, request, waiters: [], timer: null,
			invocationIds: new Set(request && request.invocationId ? [String(request.invocationId)] : []),
		};
		bucket.push(job);
		runtime.byKey.set(preliminary, bucket);
		runtime.queue.push(job);
	}
	if (request && request.invocationId) job.invocationIds.add(String(request.invocationId));
	if (job.waiters.length >= _RAPIER_STRUCTURE_WAITER_LIMIT) {
		return Promise.resolve(_rapierStructureUnavailable('structure_busy'));
	}
	const promise = new Promise(resolve => {
		const waiter = { resolve, signal, abort: null };
		job.waiters.push(waiter);
		if (signal && typeof signal.addEventListener === 'function') {
			waiter.abort = () => _rapierStructureCancelWaiter(job, waiter);
			signal.addEventListener('abort', waiter.abort, { once: true });
		}
	});
	if (runtime.phase === 'cold' || runtime.phase === 'unavailable') _rapierStructureCreateWorker();
	else _rapierStructureStartNext();
	return promise;
}
