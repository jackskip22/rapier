// SPDX-License-Identifier: AGPL-3.0-only
import {fail, isProviderRefusal, refuse} from './provider-http.mjs';
import {plainConflict, plainName, plainIgnoredName, plainBytes} from './plain-store.mjs';

const CHUNK = 128 * 1024, MAX_BYTES = 150000000;
const ID = /^[a-f0-9]{32}$/, REV = /^[\x21-\x7e]{1,256}$/;
const GIT_SHA = /^[a-f0-9]{40}$/;
const hex = bytes => [...new Uint8Array(bytes)].map(b => b.toString(16).padStart(2, '0')).join('');
const sha256 = async bytes => hex(await crypto.subtle.digest('SHA-256', bytes));
const SHA = /^[a-f0-9]{64}$/, OUTBOX_STATES = new Set(['staged', 'queued', 'held', 'verified', 'retired', 'acknowledged']);
const MAX_BATCH_FILES = 512, MAX_DEPENDENCIES = 64, MAX_BATCH_BYTES = 512 * 1024 * 1024;
const unreadable = () => refuse('response', 'rapier sync answered in an unreadable form');
export function companionGitHubPlace(value) {
	if (typeof value !== 'string' || new TextEncoder().encode(value).length > 4096) unreadable();
	let root; try { root = JSON.parse(value); } catch { unreadable(); }
	if (!Array.isArray(root) || root.length !== 5 || root[0] !== 'companion' || typeof root[1] !== 'string' || !ID.test(root[1]) ||
		typeof root[2] !== 'string' || !ID.test(root[2]) ||
		root[4] !== 'notes' || !Array.isArray(root[3]) || root[3].length !== 5 || root[3][0] !== 'github' ||
		typeof root[3][1] !== 'string' || !/^[1-9][0-9]{0,15}$/.test(root[3][1]) || !Number.isSafeInteger(Number(root[3][1])) ||
		typeof root[3][2] !== 'string' || !/^[^\x00-\x1f\x7f]{1,250}$/.test(root[3][2]) ||
		typeof root[3][3] !== 'string' || !/^[^\x00-\x1f\x7f]{1,1024}$/.test(root[3][3]) || root[3][4] !== root[2] || JSON.stringify(root) !== value) unreadable();
	return Object.freeze({destination: root[1], marker: root[2], place: value});
}
function censusReply(answer, place) {
	if (!answer || typeof answer !== 'object' || Array.isArray(answer) || Object.keys(answer).sort().join(',') !== 'areas,expectedHead,place' ||
		answer.place !== place || typeof answer.expectedHead !== 'string' || !GIT_SHA.test(answer.expectedHead) ||
		!answer.areas || typeof answer.areas !== 'object' || Array.isArray(answer.areas) || !['notes', 'files'].every(area => Object.hasOwn(answer.areas, area)) || !Object.keys(answer.areas).every(area => ['notes', 'files', '.rapier-cards', '.rapier-settings'].includes(area))) unreadable();
	const areas = {};
	for (const area of Object.keys(answer.areas)) {
		const rows = answer.areas[area], seen = new Set();
		if (!Array.isArray(rows) || rows.length > 100000) unreadable();
		const listed = [];
		for (const row of rows) {
			const keys = row && typeof row === 'object' && !Array.isArray(row) ? Object.keys(row).sort().join(',') : '';
			if (keys !== 'name,rev,size' && keys !== 'name,rev' || typeof row.name !== 'string' || !row.name || row.name.length > (area === 'files' ? 1024 : 255) ||
				!row.name.isWellFormed() || row.name.split('/').some(part => !part || part === '.' || part === '..') || area !== 'files' && row.name.includes('/') || /[\\\x00-\x1f\x7f]/.test(row.name) ||
				row.name === '.rapier-sync' || typeof row.rev !== 'string' || !GIT_SHA.test(row.rev) || seen.has(row.name)) unreadable();
			if (keys === 'name,rev') {
				try { plainName(row.name, {area: area === 'notes' ? '' : area}); unreadable(); }
				catch (error) { if (error.code !== 'authority') throw error; }
			} else if (!Number.isSafeInteger(row.size) || row.size < 0) unreadable();
			seen.add(row.name);
			if (!plainIgnoredName(row.name.slice(row.name.lastIndexOf('/') + 1))) listed.push(Object.freeze(keys === 'name,rev' ? {name: row.name, rev: row.rev} : {name: row.name, rev: row.rev, size: row.size}));
		}
		areas[area] = Object.freeze(listed);
	}
	return Object.freeze({place, expectedHead: answer.expectedHead, areas: Object.freeze(areas)});
}
function writeCondition(condition) {
	if (!condition || typeof condition !== 'object' || Array.isArray(condition)) refuse('conditional', 'a file is written only as new or over the revision last read');
	const revision = Object.hasOwn(condition, 'ifRev');
	if (condition.ifAbsent === true && !revision) return {ifAbsent: true};
	if (condition.ifAbsent !== true && revision && typeof condition.ifRev === 'string' && REV.test(condition.ifRev)) return {ifRev: condition.ifRev};
	refuse('conditional', 'a file is written only as new or over the revision last read');
}
function batchPosition(row) {
	if (!ID.test(row.batchId || '') || !Number.isSafeInteger(row.batchSize) || row.batchSize < 1 || row.batchSize > MAX_BATCH_FILES ||
		!Number.isSafeInteger(row.batchIndex) || row.batchIndex < 0 || row.batchIndex >= row.batchSize) unreadable();
	return {batchId: row.batchId, batchIndex: row.batchIndex, batchSize: row.batchSize};
}
function declaredDependencies(values) {
	if (!Array.isArray(values) || values.length > MAX_DEPENDENCIES) unreadable();
	const seen = new Set(), declarations = values.map(value => {
		if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).sort().join(',') !== 'area,name,sha256,size' ||
			!['files', '.rapier-settings'].includes(value.area) || !SHA.test(value.sha256 || '') || !Number.isSafeInteger(value.size) || value.size < 0 || value.size > MAX_BYTES) unreadable();
		const name = plainName(value.name, {area: value.area}), key = value.area + '/' + name;
		if (seen.has(key)) unreadable(); seen.add(key);
		return Object.freeze({area: value.area, name, sha256: value.sha256, size: value.size});
	});
	if (new TextEncoder().encode(JSON.stringify(declarations)).length > 32768) unreadable();
	return Object.freeze(declarations);
}
function outboxReceipt(row) {
	if (!row || typeof row !== 'object' || Array.isArray(row) || !ID.test(row.operationId || '') ||
		!['put', 'remove'].includes(row.op) || !Number.isSafeInteger(row.size) || row.size < 0 || row.size > MAX_BYTES || !SHA.test(row.sha256 || '') || !OUTBOX_STATES.has(row.state)) unreadable();
	const revision = row.op === 'remove' ? row.rev === null : typeof row.rev === 'string' && REV.test(row.rev);
	if (row.rev !== undefined && (!['verified', 'retired', 'acknowledged'].includes(row.state) || !revision)) unreadable();
	if (row.state === 'verified' && !revision) unreadable();
	if (row.state === 'held' ? !['CONFLICT', 'NOT_CONFIGURED', 'UNCONFIRMED', 'AUTHORITY', 'DEPENDENCY', 'TOO_LARGE'].includes(row.code) : row.code !== undefined) unreadable();
	return {operationId: row.operationId, op: row.op, size: row.size, sha256: row.sha256, state: row.state, ...batchPosition(row),
		...(row.rev !== undefined ? {rev: row.rev} : {}), ...(row.code !== undefined ? {code: row.code} : {})};
}
const CODES = Object.freeze({READ_ONLY: 'read_only', ICLOUD_EMPTY: 'icloud_empty', NOT_CONFIGURED: 'config', CONFIG: 'config', PRO_REQUIRED: 'pro_required', AUTH: 'auth', PERMISSION: 'permission', RATE: 'rate', DAILY_LIMIT: 'daily_limit', QUOTA: 'quota',
	SERVER: 'server', HTTP: 'http', CASE: 'case', RESPONSE: 'response', NETWORK: 'network', UNCONFIRMED: 'network', VERIFY: 'unconfirmed', PAUSED: 'cancelled', RETIRED: 'retired', BUSY: 'rate',
	TOO_LARGE: 'too_large', SIZE: 'too_large', DIGEST: 'response', PROTOCOL: 'protocol', CAPABILITY: 'capability', AUTHORITY: 'authority', REDIRECT: 'authority', DEPENDENCY: 'dependency',
	MISSING_ROOT: 'missing_root', BUCKET: 'missing_root', COLLECTION: 'collection', CONDITIONAL: 'conditional', DELETE_UNAVAILABLE: 'conditional', LISTING: 'listing', CURSOR: 'cursor', PROVIDER: 'provider', STORAGE: 'storage'});

export function companionRefusal(error) {
	if (isProviderRefusal(error)) return error;
	const code = /\(([A-Z_]{1,32})\)$/.exec(String(error?.message || ''))?.[1] || error?.refused;
	if (code === 'CONFLICT') return plainConflict();
	if (code === 'CAPABILITY') return fail('capability', 'update rapier sync. nothing was sent.');
	if (code === 'NOT_CONFIGURED') return fail('config', 'open rapier sync and choose a folder; nothing was sent.');
	return fail(CODES[code] || 'network', 'rapier sync did not finish this file; your notes are kept.');
}

export function createCompanionPlainStore({call, destination, marker, service, area = 'notes', cancellation, outbox: durableOutbox = false,
	place, initialCensus, initialResume, readOnly = service === 'icloud'} = {}) {
	if (typeof call !== 'function') refuse('config', 'this device has no rapier sync seam');
	const readOnlyRefusal = () => Promise.reject(Object.assign(new Error('icloud is read only here.'), {code: 'read_only'}));
	if (!ID.test(destination || '') || !ID.test(marker || '')) refuse('config', 'open rapier sync and choose a folder');
	if (!['notes', 'files', '.rapier-cards', '.rapier-settings', '.rapier/history', '.rapier/removed'].includes(area)) refuse('config', 'only notes, attachments and recordings sync');
	const checked = name => plainName(name, {area: area === 'notes' ? '' : area});
	const caseInsensitive = service === 'dropbox' || service === 'onedrive';
	const itemPattern = service === 'dropbox' ? /^id:[A-Za-z0-9_-]{1,256}$/ : /^[A-Za-z0-9!._-]{1,256}$/;
	const itemId = value => typeof value === 'string' && itemPattern.test(value) && value !== '.' && value !== '..' ? value : unreadable();
	const ownedTemp = (name, operationId) => service === 'dropbox' && typeof operationId === 'string' && ID.test(operationId) && name === '.rapier-case-' + operationId;
	function moveName(name, operationId) {
		if (ownedTemp(name, operationId)) return name;
		const file = plainName(name);
		if (file.toLowerCase() === '.rapier-sync') refuse('authority', 'the destination marker is not a sync file');
		return file;
	}
	function moveRow(row, id, operationId) {
		if (itemId(row.id) !== id || !REV.test(row.rev || '') || !Number.isSafeInteger(row.size) || row.size < 0) unreadable();
		return {name: moveName(row.name, operationId), rev: row.rev, size: row.size, id};
	}
	const owner = cancellation || {paused: false, epoch: 0, pending: new Set(), pauseFlight: null};
	const github = place === undefined ? null : companionGitHubPlace(place);
	if (github && (github.destination !== destination || github.marker !== marker)) refuse('authority', 'the approved GitHub destination changed');
	if (initialCensus !== undefined) {
		if (!github || cancellation || !initialResume || !Number.isSafeInteger(initialResume.verifiedObjects) || initialResume.verifiedObjects < 0 ||
			!Number.isSafeInteger(initialResume.keptObjects) || initialResume.keptObjects < 0) unreadable();
		owner.census = censusReply(initialCensus, place); owner.resumed = true; owner.resumeReceipt = Object.freeze({...initialResume});
	}
	const guard = (ticket, allowPaused = false) => { if (ticket !== owner.epoch || owner.paused && !allowPaused) refuse('cancelled', 'sync is paused; local work is kept'); };
	function track(action) {
		const task = Promise.resolve().then(action);
		owner.pending.add(task);
		task.then(() => owner.pending.delete(task), () => owner.pending.delete(task));
		return task;
	}
	const run = action => { const ticket = owner.epoch; return track(async () => { guard(ticket); const answer = await action(ticket); guard(ticket); return answer; }); };
	const local = action => {
		const ticket = owner.epoch, stopped = owner.pauseFlight;
		return track(async () => { if (stopped) await stopped; guard(ticket, true); const answer = await action(ticket); guard(ticket, true); return answer; });
	};
	function pause() {
		owner.paused = true; owner.epoch++; owner.resumed = false; owner.census = null;
		const native = owner.pauseFlight || Promise.resolve().then(() => call('pause', {}));
		const drained = Promise.allSettled([...owner.pending]);
		owner.pauseFlight = Promise.allSettled([native, drained]).then(([result]) => { if (result.status === 'rejected') throw result.reason; });
		owner.pauseFlight.catch(() => {});
		return owner.pauseFlight;
	}
	function resume() {
		if (github && owner.resumed && !owner.paused && owner.resumeReceipt) return Promise.resolve(owner.resumeReceipt);
		const ticket = owner.epoch, stopped = owner.pauseFlight;
		return track(async () => {
			if (stopped) await stopped;
			guard(ticket, true); owner.paused = false; owner.pauseFlight = null;
			const answer = await ask('resume', {area: 'notes'}, ticket);
			if (!Number.isSafeInteger(answer.verifiedObjects) || answer.verifiedObjects < 0 || !Number.isSafeInteger(answer.keptObjects) || answer.keptObjects < 0) refuse('response', 'rapier sync answered in an unreadable form');
			owner.resumed = true; owner.resumeReceipt = Object.freeze({...answer}); owner.census = null;
			return answer;
		});
	}
	async function ask(operation, args, ticket, allowPaused = false) {
		guard(ticket, allowPaused);
		let answer;
		try { answer = await call(operation, ['plain.github.census', 'plain.github.batch.commit'].includes(operation) ? {destination, ...args} : {destination, area, ...args}); }
		catch (error) {
			guard(ticket, allowPaused);
			throw companionRefusal(error);
		}
		try { guard(ticket, allowPaused); } catch (error) {
			if (['plain.get.begin', 'plain.put.begin', 'plain.enqueue.begin', 'plain.outbox.get.begin'].includes(operation) && ID.test(answer?.transfer || '')) {
				try { await call('cancel', {transfer: answer.transfer}); } catch {}
			}
			throw error;
		}
		return answer && typeof answer === 'object' && !Array.isArray(answer) ? answer : refuse('response', 'rapier sync answered in an unreadable form');
	}
	const transferId = value => typeof value === 'string' && ID.test(value) ? value : refuse('response', 'rapier sync answered in an unreadable form');
	const census = ticket => {
		if (owner.census) return Promise.resolve(owner.census);
		if (owner.censusFlight) return owner.censusFlight;
		const flight = (async () => {
			const answer = await ask('plain.github.census', {}, ticket);
			const complete = censusReply(answer, place); guard(ticket); owner.census = complete; return complete;
		})();
		owner.censusFlight = flight;
		const clear = () => { if (owner.censusFlight === flight) owner.censusFlight = null; }; flight.then(clear, clear);
		return flight;
	};
	function batchInput(batch, inputs) {
		if (!batch || typeof batch !== 'object' || Array.isArray(batch) || !ID.test(batch.id || '') ||
			!Array.isArray(batch.operations) || batch.operations.length < 1 || batch.operations.length > MAX_BATCH_FILES ||
			!Array.isArray(inputs) || inputs.length !== batch.operations.length) unreadable();
		if (github && (batch.place !== place || typeof batch.expectedHead !== 'string' || !GIT_SHA.test(batch.expectedHead)))
			refuse('conditional', 'the GitHub batch needs its original observed place and head');
		let total = 0;
		for (const bytes of inputs) { plainBytes(bytes, MAX_BYTES); total += bytes.length; if (total > MAX_BATCH_BYTES) unreadable(); }
		if (github && inputs.length > 1 && total > 8 * 1024 * 1024) refuse('too_large', 'the core-declared GitHub batch exceeds its packing allowance');
		const seen = new Set();
		return {id: batch.id, ...(github ? {place: batch.place, expectedHead: batch.expectedHead} : {}), operations: batch.operations.map((operation, index) => {
			if (!operation || typeof operation !== 'object' || Array.isArray(operation)) unreadable();
			const {id: operationId, op, name, area: target, sha256: expected} = operation;
			plainName(name, {area: target === 'notes' ? '' : target}); if (name === ".rapier-sync") refuse("authority", "the destination marker is not a sync file");
			const when = writeCondition(operation.condition);
			if (!['put', 'remove'].includes(op) || !['notes', 'files', '.rapier-cards', '.rapier-settings'].includes(target) || !SHA.test(expected || '') ||
				Object.keys(operation.condition).length !== 1 || op === 'remove' && !when.ifRev || !ID.test(operationId || '') || seen.has(operationId)) unreadable();
			seen.add(operationId);
			return {operationId, op, name, area: target, sha256: expected, when,
				dependencies: declaredDependencies(operation.dependencies), bytes: Uint8Array.from(inputs[index])};
		})};
	}
	function admitBatch(batch, inputs, single) {
		let prepared;
		try { prepared = batchInput(batch, inputs); } catch (error) { return Promise.reject(error); }
		return run(async ticket => {
			for (const operation of prepared.operations) if (await sha256(operation.bytes) !== operation.sha256) refuse('response', 'the file did not arrive whole');
			const staged = [];
			for (let batchIndex = 0; batchIndex < prepared.operations.length; batchIndex++) {
				const operation = prepared.operations[batchIndex], {bytes, when, operationId, op, name, area: target, sha256: digest, dependencies} = operation;
				const position = {batchId: prepared.id, batchIndex, batchSize: prepared.operations.length};
				const transfer = transferId((await ask('plain.enqueue.begin', {op, name, area: target, size: bytes.length, sha256: digest, operationId, dependencies, ...position, ...when}, ticket)).transfer);
				try {
					for (let at = 0; at < bytes.length; at += CHUNK) {
						const chunk = bytes.subarray(at, Math.min(bytes.length, at + CHUNK));
						const got = await ask('plain.put.chunk', {transfer, offset: at, bytes: chunk}, ticket);
						if (got.offset !== at + chunk.length) refuse('response', 'rapier sync did not receive this file whole');
					}
					const done = await ask('plain.enqueue.end', {transfer}, ticket), receipt = outboxReceipt(done);
					if (receipt.operationId !== operationId || receipt.op !== op || receipt.sha256 !== digest || receipt.size !== bytes.length ||
						receipt.batchId !== prepared.id || receipt.batchIndex !== batchIndex || receipt.batchSize !== prepared.operations.length || done.queued !== (receipt.state === 'queued')) unreadable();
					staged.push(receipt);
				} catch (error) { try { await call('cancel', {transfer}); } catch {} throw error; }
			}
			const done = await ask(github ? 'plain.github.batch.commit' : 'plain.batch.commit',
				{batchId: prepared.id, operationIds: prepared.operations.map(operation => operation.operationId),
					...(github ? {place: prepared.place, expectedHead: prepared.expectedHead} : {})}, ticket);
			if (github && Object.keys(done).sort().join(',') !== 'batchId,committed,count' ||
				done.committed !== true || done.batchId !== prepared.id || done.count !== prepared.operations.length) unreadable();
			if (single) {
				const row = staged[0], state = row.state === 'staged' ? 'queued' : row.state;
				return Object.freeze({...row, state, queued: state === 'queued'});
			}
			return Object.freeze({batchId: prepared.id, committed: true, count: prepared.operations.length});
		});
	}
	const enqueueBatch = (batch, inputs) => readOnly ? readOnlyRefusal() : admitBatch(batch, inputs, false);
	const enqueue = (operation, input) => readOnly ? readOnlyRefusal() : admitBatch({id: operation?.id, operations: [operation]}, [input], true);
	const custodyPage = () => local(async ticket => {
		const answer = await ask('plain.outbox.list', {}, ticket, true);
		if (Object.keys(answer).some(key => key !== 'jobs' && key !== 'retirements' && !(github && ['publications', 'refusals'].includes(key))) ||
			!Array.isArray(answer.jobs) || answer.jobs.length > 100000 || !Array.isArray(answer.retirements) || answer.retirements.length > 100000) unreadable();
		const seen = new Set();
		const jobs = answer.jobs.map(job => {
			const receipt = outboxReceipt(job);
			if (seen.has(receipt.operationId) || !['notes', 'files', '.rapier-cards', '.rapier-settings'].includes(job.area) || typeof job.ifAbsent !== 'boolean') unreadable();
			seen.add(receipt.operationId);
			const when = writeCondition(job);
			if (receipt.op === 'remove' && !when.ifRev) unreadable();
			return Object.freeze({...receipt, area: job.area, name: plainName(job.name, {area: job.area === 'notes' ? '' : job.area}), dependencies: declaredDependencies(job.dependencies), ifAbsent: when.ifAbsent === true, ...(when.ifRev ? {ifRev: when.ifRev} : {})});
		});
		const batches = new Set(), proofMembers = new Set();
		const retirements = answer.retirements.map(batch => {
			if (!batch || typeof batch !== 'object' || Array.isArray(batch) || Object.keys(batch).sort().join(',') !== 'batchId,operations,reason' ||
				batch.reason !== 'never_dispatched' || typeof batch.batchId !== 'string' || !ID.test(batch.batchId) || batches.has(batch.batchId) ||
				!Array.isArray(batch.operations) || batch.operations.length < 1 || batch.operations.length > MAX_BATCH_FILES) unreadable();
			batches.add(batch.batchId);
			const operations = batch.operations.map(member => {
				if (!member || typeof member !== 'object' || Array.isArray(member) || Object.keys(member).sort().join(',') !== 'id,sha256' ||
					typeof member.id !== 'string' || !ID.test(member.id) || typeof member.sha256 !== 'string' || !SHA.test(member.sha256) || seen.has(member.id)) unreadable();
				seen.add(member.id); proofMembers.add(member.id); if (seen.size > 100000) unreadable();
				return Object.freeze({id: member.id, sha256: member.sha256});
			});
			return Object.freeze({batchId: batch.batchId, reason: 'never_dispatched', operations: Object.freeze(operations)});
		});
		const jobsById = new Map(jobs.map(job => [job.operationId, job]));
		if (answer.publications !== undefined && (!Array.isArray(answer.publications) || answer.publications.length < 1 || answer.publications.length > 100000)) unreadable();
		const publications = (answer.publications || []).map(value => {
			if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).sort().join(',') !== 'commit,expectedHead,id,place,receipts,tree' ||
				typeof value.id !== 'string' || !ID.test(value.id) || batches.has(value.id) || value.place !== place ||
				typeof value.expectedHead !== 'string' || !GIT_SHA.test(value.expectedHead) || typeof value.commit !== 'string' || !GIT_SHA.test(value.commit) ||
				typeof value.tree !== 'string' || !GIT_SHA.test(value.tree) ||
				!Array.isArray(value.receipts) || value.receipts.length < 1 || value.receipts.length > MAX_BATCH_FILES) unreadable();
			batches.add(value.id);
			const receipts = value.receipts.map(receipt => {
				if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt) || Object.keys(receipt).sort().join(',') !== 'id,rev,sha256' ||
					typeof receipt.id !== 'string' || !ID.test(receipt.id) || proofMembers.has(receipt.id) ||
					!(receipt.rev === null && receipt.sha256 === null || typeof receipt.rev === 'string' && GIT_SHA.test(receipt.rev) && typeof receipt.sha256 === 'string' && SHA.test(receipt.sha256))) unreadable();
				proofMembers.add(receipt.id);
				if (proofMembers.size > 100000) unreadable();
				const job = jobsById.get(receipt.id);
				if (job && (job.state !== 'verified' || job.batchId !== value.id || job.rev !== receipt.rev ||
					(job.op === 'remove' ? receipt.sha256 !== null : receipt.sha256 !== job.sha256))) unreadable();
				return Object.freeze({id: receipt.id, rev: receipt.rev, sha256: receipt.sha256});
			});
			return Object.freeze({id: value.id, place: value.place, expectedHead: value.expectedHead, commit: value.commit, tree: value.tree, receipts: Object.freeze(receipts)});
		});
		const refusalMembers = new Set();
		if (answer.refusals !== undefined && (!Array.isArray(answer.refusals) || answer.refusals.length < 1 || answer.refusals.length > 100000)) unreadable();
		const refusals = (answer.refusals || []).map(proof => {
			if (!proof || typeof proof !== 'object' || Array.isArray(proof) || Object.keys(proof).sort().join(',') !== 'evidence,expectedHead,id,operations,place,reason' ||
				typeof proof.id !== 'string' || !ID.test(proof.id) || batches.has(proof.id) || proof.place !== place ||
				typeof proof.expectedHead !== 'string' || !GIT_SHA.test(proof.expectedHead) || proof.reason !== 'head_changed' || proof.evidence !== 'preflight' ||
				!Array.isArray(proof.operations) || proof.operations.length < 1 || proof.operations.length > MAX_BATCH_FILES) unreadable();
			batches.add(proof.id);
			let hasHeldMember = false;
			const operations = proof.operations.map((member, index) => {
				if (!member || typeof member !== 'object' || Array.isArray(member) || Object.keys(member).sort().join(',') !== 'id,sha256' ||
					typeof member.id !== 'string' || !ID.test(member.id) || proofMembers.has(member.id) || typeof member.sha256 !== 'string' || !SHA.test(member.sha256)) unreadable();
				proofMembers.add(member.id); refusalMembers.add(member.id);
				if (proofMembers.size > 100000) unreadable();
				const job = jobsById.get(member.id);
				if (job) {
					if (job.state !== 'held' || job.code !== 'CONFLICT' || job.batchId !== proof.id || job.sha256 !== member.sha256 ||
						job.batchIndex !== index || job.batchSize !== proof.operations.length) unreadable();
					hasHeldMember = true;
				}
				return Object.freeze({id: member.id, sha256: member.sha256});
			});
			if (!hasHeldMember) unreadable();
			return Object.freeze({id: proof.id, place, expectedHead: proof.expectedHead, reason: proof.reason, evidence: proof.evidence, operations: Object.freeze(operations)});
		});
		return {jobs, retirements, publications, refusals, refusalMembers};
	});
	const outbox = async () => (await custodyPage()).jobs;
	const receipts = async () => {
		const {jobs, retirements, refusalMembers} = await custodyPage();
		if (github && jobs.some(row => row.state === 'held' && row.code === 'UNCONFIRMED')) throw fail('unconfirmed', 'GitHub has not confirmed the queued changes.');
		return jobs.flatMap(row => row.state === 'verified' ?
		[Object.freeze({id: row.operationId, rev: row.rev, sha256: row.op === 'remove' ? null : row.sha256})] :
		(row.state === 'held' && !refusalMembers.has(row.operationId) || row.state === 'retired') ? [Object.freeze({id: row.operationId, reason: row.code?.toLowerCase() || 'retired'})] : [])
			.concat(retirements.flatMap(batch => batch.operations.map(member => Object.freeze({id: member.id, reason: 'never_dispatched'}))));
	};
	const outboxBytes = (operationId, expected) => local(async ticket => {
		transferId(operationId);
		if (!expected || !Number.isSafeInteger(expected.size) || expected.size < 0 || expected.size > MAX_BYTES || !SHA.test(expected.sha256 || '')) unreadable();
		const {size, sha256: digest} = expected;
		const begun = await ask('plain.outbox.get.begin', {operationId}, ticket, true), transfer = transferId(begun.transfer);
		try {
			if (begun.operationId !== operationId || begun.size !== size || begun.sha256 !== digest || begun.rev !== undefined) unreadable();
			const bytes = new Uint8Array(size);
			for (let at = 0; at < size; at += CHUNK) {
				const count = Math.min(CHUNK, size - at), got = await ask('plain.get.chunk', {transfer, offset: at, size: count}, ticket, true);
				if (got.offset !== at || !(got.bytes instanceof Uint8Array) || got.bytes.length !== count) refuse('response', 'rapier sync did not return this file whole');
				bytes.set(got.bytes, at);
			}
			if (await sha256(bytes) !== digest) refuse('response', 'the file did not arrive whole');
			guard(ticket, true);
			return bytes;
		} finally { try { await call('plain.get.end', {transfer}); } catch {} }
	});
	const acknowledgeOutbox = (operationId, digest, disposition) => local(async ticket => {
		transferId(operationId);
		if (!SHA.test(digest || '') || !['verified', 'kept'].includes(disposition)) unreadable();
		const answer = await ask('plain.outbox.ack', {operationId, sha256: digest, disposition}, ticket, true);
		if (answer.acknowledged !== true || answer.operationId !== operationId || answer.sha256 !== digest) unreadable();
		return true;
	});
	const retireOutbox = (operationId, digest) => local(async ticket => {
		transferId(operationId);
		if (!SHA.test(digest || '')) unreadable();
		const answer = await ask('plain.outbox.retire', {operationId, sha256: digest}, ticket, true);
		if (answer.retired !== true || answer.operationId !== operationId || answer.sha256 !== digest) unreadable();
		return true;
	});
	function retireUnsentBatch(batch) {
		let prepared;
		try {
			if (!batch || typeof batch !== 'object' || Array.isArray(batch) || Object.keys(batch).sort().join(',') !== 'id,operations' ||
				typeof batch.id !== 'string' || !ID.test(batch.id) || !Array.isArray(batch.operations) ||
				batch.operations.length < 1 || batch.operations.length > MAX_BATCH_FILES) unreadable();
			const seen = new Set();
			prepared = {batchId: batch.id, operationIds: [], sha256s: []};
			for (const operation of batch.operations) {
				if (!operation || typeof operation !== 'object' || Array.isArray(operation) || Object.keys(operation).sort().join(',') !== 'id,sha256' ||
					typeof operation.id !== 'string' || !ID.test(operation.id) || typeof operation.sha256 !== 'string' || !SHA.test(operation.sha256) || seen.has(operation.id)) unreadable();
				seen.add(operation.id); prepared.operationIds.push(operation.id); prepared.sha256s.push(operation.sha256);
			}
		} catch (error) { return Promise.reject(error); }
		return local(async ticket => {
			const answer = await ask('plain.batch.retire', prepared, ticket, true);
			if (Object.keys(answer).sort().join(',') !== 'batchId,count,retired' || typeof answer.retired !== 'boolean' ||
				answer.batchId !== prepared.batchId || answer.count !== prepared.operationIds.length) unreadable();
			return answer.retired;
		});
	}
	const result = {
		place: github ? JSON.stringify([...JSON.parse(place).slice(0, 4), area]) : `companion:${destination}:${marker}:${area}`,
		...(github ? {batchReceipts: async () => (await custodyPage()).publications, batchRefusals: async () => (await custodyPage()).refusals} : {}),
		caseInsensitive: service === undefined ? undefined : caseInsensitive,
		pause, resume, ...(readOnly ? {readOnly: true} : {}),
		...(caseInsensitive ? {
			caseRenameTemp: service === 'dropbox',
			locate: (id, {operationId} = {}) => run(async ticket => {
				itemId(id);
				if (operationId !== undefined && (typeof operationId !== 'string' || !ID.test(operationId))) unreadable();
				const row = await ask('plain.locate', {id, ...(operationId === undefined ? {} : {operationId})}, ticket);
				return row.missing === true && Object.keys(row).length === 1 ? null : moveRow(row, id, operationId);
			}),
			move: (from, to, {id, ifRev, operationId} = {}) => run(async ticket => {
				if (typeof operationId !== 'string' || !ID.test(operationId) || typeof ifRev !== 'string' || !REV.test(ifRev))
					refuse('conditional', 'a rename needs its journaled operation and original file revision');
				const row = await ask('plain.move', {from: moveName(from, operationId), to: moveName(to, operationId), id: itemId(id), ifRev, operationId}, ticket);
				if (row.name !== to) unreadable();
				return moveRow(row, id, operationId);
			}),
		} : {}),
		...(durableOutbox === true ? {enqueue, enqueueBatch, receipts, outbox, outboxBytes, acknowledgeOutbox, retireOutbox, retireUnsentBatch} : {}),
		async beginPoll() { if (!owner.resumed) await resume(); if (github) await run(ticket => census(ticket)); owner.polling = true; owner.resumed = false; },
		endPoll() { owner.polling = false; owner.resumed = false; owner.census = null; },
		area: area === 'notes' ? name => createCompanionPlainStore({call, destination, marker, service, area: name, cancellation: owner, outbox: durableOutbox, place, readOnly}) : undefined,
		list: () => run(async ticket => {
			if (!owner.polling) { if (!owner.resumed) await resume(); owner.resumed = false; }
			if (github && ['notes', 'files', '.rapier-cards', '.rapier-settings'].includes(area)) return ((await census(ticket)).areas[area] || []).map(row => ({...row}));
			const page = await ask('plain.list', {}, ticket);
			if (!Array.isArray(page.files) || page.files.length > 100000) refuse('response', 'the listing is not readable');
			const seen = new Set(), out = [];
			for (const row of page.files) {
				if (!row || typeof row.name !== 'string' || !row.name || row.name.length > (area === 'files' ? 1024 : 255) || !row.name.isWellFormed() ||
					row.name.split('/').some(part => !part || part === '.' || part === '..') || area !== 'files' && row.name.includes('/') || /[\\\x00-\x1f\x7f]/.test(row.name) || !REV.test(row.rev || '') || seen.has(row.name))
					refuse('authority', 'the listing named a file outside the folder');
				if (row.size === undefined) {
					try { plainName(row.name, {area: area === 'notes' ? '' : area}); refuse('authority', 'the listing named a file outside the folder'); }
					catch (error) { if (error.code !== 'authority') throw error; }
				} else if (!Number.isSafeInteger(row.size) || row.size < 0) refuse('authority', 'the listing named a file outside the folder');
				seen.add(row.name);
				if (row.name.toLowerCase() === '.rapier-sync' || plainIgnoredName(row.name.slice(row.name.lastIndexOf('/') + 1))) continue;
				out.push({name: row.name, rev: row.rev, ...(row.size === undefined ? {} : {size: row.size}), ...(caseInsensitive ? {id: itemId(row.id)} : {})});
			}
			return out;
		}),
		get: name => run(async ticket => {
			checked(name);
			const begun = await ask('plain.get.begin', {name}, ticket);
			if (begun.missing === true) return null;
			const transfer = transferId(begun.transfer);
			try {
				if (!Number.isSafeInteger(begun.size) || begun.size < 0 || begun.size > MAX_BYTES || !REV.test(begun.rev || '') || !/^[a-f0-9]{64}$/.test(begun.sha256 || '')) refuse('response', 'rapier sync answered in an unreadable form');
				const bytes = new Uint8Array(begun.size);
				for (let at = 0; at < begun.size; at += CHUNK) {
					const count = Math.min(CHUNK, begun.size - at), got = await ask('plain.get.chunk', {transfer, offset: at, size: count}, ticket);
					if (got.offset !== at || !(got.bytes instanceof Uint8Array) || got.bytes.length !== count) refuse('response', 'rapier sync did not return this file whole');
					bytes.set(got.bytes, at);
				}
				if (await sha256(bytes) !== begun.sha256) refuse('response', 'the file did not arrive whole');
				if (caseInsensitive && begun.name !== name) unreadable();
				return {bytes, rev: begun.rev, ...(caseInsensitive ? {name: begun.name, id: itemId(begun.id)} : {})};
			} finally { try { await call('plain.get.end', {transfer}); } catch {} }
		}),
		put: (name, bytes, condition = {}) => readOnly ? readOnlyRefusal() : run(async ticket => {
			checked(name); plainBytes(bytes, MAX_BYTES);
			const when = writeCondition(condition);
			const digest = await sha256(bytes);
			const transfer = transferId((await ask('plain.put.begin', {name, size: bytes.length, sha256: digest, ...when}, ticket)).transfer);
			try {
				for (let at = 0; at < bytes.length; at += CHUNK) {
					const chunk = bytes.subarray(at, Math.min(bytes.length, at + CHUNK)), got = await ask('plain.put.chunk', {transfer, offset: at, bytes: chunk}, ticket);
					if (got.offset !== at + chunk.length) refuse('response', 'rapier sync did not receive this file whole');
				}
				const done = await ask('plain.put.end', {transfer}, ticket);
				if (done.sha256 !== digest || done.size !== bytes.length || !REV.test(done.rev || '')) refuse('response', 'rapier sync confirmed another file');
				return {rev: done.rev};
			} catch (error) { try { await call('cancel', {transfer}); } catch {} throw error; }
		}),
		remove: (name, {ifRev} = {}) => readOnly ? readOnlyRefusal() : run(async ticket => {
			checked(name);
			if (!REV.test(ifRev || '')) refuse('conditional', 'a file is removed only at the revision last read');
			const done = await ask('plain.remove', {name, ifRev}, ticket);
			if (typeof done.removed !== 'boolean') refuse('response', 'rapier sync answered in an unreadable form');
			return done.removed;
		}),
	};
	if (github) Object.defineProperty(result, 'observedHead', {enumerable: true, get: () => owner.census?.expectedHead ?? null});
	return Object.freeze(result);
}
