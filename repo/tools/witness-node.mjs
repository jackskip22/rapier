// SPDX-License-Identifier: AGPL-3.0-only
import {fork} from 'node:child_process';
import {mkdtempSync, rmSync, mkdirSync, writeFileSync, renameSync, readFileSync, readdirSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {tmpdir, availableParallelism} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {serialWitness} from './witness-node-meta.mjs';
import {WITNESSES} from './verification.mjs';
import {acquireWitnessLock} from './witness-lock.mjs';

const SELF = fileURLToPath(import.meta.url);
const REPO_ROOT = resolve(dirname(SELF), '..');
const TIMEOUT_MS = Number(process.env.RAPIER_WITNESS_TIMEOUT_MS) || 120_000;
const TIMEOUT_SET = process.env.RAPIER_WITNESS_TIMEOUT_MS != null;
const BROWSER_NEEDED = Symbol('browser-needed');
const STALL_MS = 30_000;
function groupTicks(group) {
	let ticks = 0;
	try {
		for (const pid of readdirSync('/proc')) {
			if (!/^[0-9]+$/.test(pid)) continue;
			let stat;
			try { stat = readFileSync('/proc/' + pid + '/stat', 'utf8'); } catch { continue; }
			const field = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
			if (Number(field[2]) === group) ticks += Number(field[11]) + Number(field[12]) + Number(field[13]) + Number(field[14]);
		}
	} catch { return null; }
	return ticks;
}

async function row(name, dir) {
	if (typeof process.send !== 'function') throw new Error("--row requires the parent runner's IPC channel");
	process.channel.ref();
	const send = process.send.bind(process);
	delete process.send;
	const report = message => new Promise((resolve, reject) => send(message, error => error ? reject(error) : resolve()));
	const started = Date.now();
	const issued = [];
	let browserNeeded = false;
	const needsBrowser = () => {
		browserNeeded = true;
		const e = new Error('this witness needs a browser capability; run it under tools/witness.mjs');
		e[BROWSER_NEEDED] = true; throw e;
	};
	const mint = (verdict, detail) => { const token = Object.freeze({verdict, detail: String(detail ?? '')}); issued.push(token); return token; };
	const t = {
		pass: (detail = '') => mint('pass', detail),
		fail: (detail = '') => mint('fail', detail),
		inapplicable: (detail = '') => mint('inapplicable', detail),
		origin: null,
		get url() { return needsBrowser(); },
		shard: 0,
		staticRel: 'dist/witness/static',
		staticDir: join(REPO_ROOT, 'dist', 'witness', 'static'),
		buildRoot: REPO_ROOT,
		open: async () => needsBrowser(),
		sibling: async () => needsBrowser(),
		closePage: async () => needsBrowser(),
		get htmlPath() { return needsBrowser(); },
		shot: needsBrowser,
	};
	let outcome, budgetSent = false;
	try {
		const mod = await import(pathToFileURL(join(dir, name + '.mjs')).href);
		const asked = Number(mod.timeoutMs);
		const budget = TIMEOUT_SET ? TIMEOUT_MS : Math.max(TIMEOUT_MS, Number.isFinite(asked) && asked > 0 ? asked : 0);
		await report({budget});
		budgetSent = true;
		if (typeof mod.default !== 'function') throw new Error('witness has no default export function');
		const result = await Promise.resolve().then(() => mod.default(null, t)).then(value => ({value}), error => ({error}));
		const raced = result.value;
		if (issued.length > 1) outcome = {verdict: 'error', detail: 'witness issued ' + issued.length + ' verdicts'};
		else if (result.error && !result.error[BROWSER_NEEDED]) throw result.error;
		else if (browserNeeded) outcome = issued.some(v => v.verdict === 'fail')
			? {verdict: 'error', detail: 'witness required a browser and issued a failure'}
			: {verdict: 'skip', detail: 'browser'};
		else if (issued.length === 1 && raced === issued[0]) outcome = {verdict: raced.verdict, detail: raced.detail};
		else outcome = {verdict: 'missing', detail: 'witness returned no original minted verdict'};
	} catch (e) {
		outcome = {verdict: 'error', detail: String(e && e.stack || e)};
	}
	if (!budgetSent) await report({budget: TIMEOUT_MS});
	await Promise.all([process.stdout, process.stderr].map(stream => new Promise(resolve => stream.write('', resolve))));
	await report({outcome, ms: Date.now() - started});
	process.exit(0);
}

function killGroup(child) {
	if (!child?.pid) return;
	try { process.kill(-child.pid, 'SIGKILL'); }
	catch (error) { if (error.code !== 'ESRCH') throw error; }
}

const exactKeys = (value, keys) => value && typeof value === 'object' && !Array.isArray(value)
	&& Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const verdicts = new Set(['pass', 'fail', 'inapplicable', 'skip', 'missing', 'error']);
const isVerdict = message => exactKeys(message, ['outcome', 'ms'])
	&& Number.isFinite(message.ms) && message.ms >= 0
	&& exactKeys(message.outcome, ['verdict', 'detail'])
	&& verdicts.has(message.outcome.verdict) && typeof message.outcome.detail === 'string';

function startRow(name, dir, scratch, worker = SELF, cwd = REPO_ROOT, environment = process.env) {
	let stop;
	const done = new Promise((resolveRow, rejectRow) => {
		const started = Date.now(), output = [];
		const child = fork(worker, ['--row', name, '--dir', dir], {
			execPath: process.execPath, execArgv: [], detached: true,
			cwd,
			stdio: ['inherit', 'pipe', 'pipe', 'ipc'],
			env: {...environment, TMPDIR: scratch},
		});
		let timer, deadline, label, budgetSeen = false, verdictSeen = false, result = null, lastOutput = 0;
		child.stdout.on('data', bytes => { lastOutput = performance.now(); output.push({stream: 'stdout', bytes}); });
		child.stderr.on('data', bytes => { lastOutput = performance.now(); output.push({stream: 'stderr', bytes}); });
		const finish = (outcome, ms = Date.now() - started) => {
			result = {outcome, ms}; clearTimeout(timer);
			try { killGroup(child); } catch (error) { rejectRow(error); }
		};
		const timeout = () => finish({verdict: 'timeout', detail: label});
		const arm = (ms, phase) => {
			clearTimeout(timer);
			deadline = performance.now() + ms;
			label = name + ': ' + phase + ' exceeded ' + ms + ' ms';
			timer = setTimeout(timeout, ms);
		};
		const watch = ms => {
			if (TIMEOUT_SET) { arm(ms, 'body'); return; }
			clearTimeout(timer);
			const begun = performance.now();
			let ticks = groupTicks(child.pid), active = begun;
			deadline = begun + 4 * ms;
			label = name + ': body exceeded ' + 4 * ms + ' ms (four budgets) while still running';
			const check = () => {
				const now = performance.now(), used = groupTicks(child.pid);
				if ((used !== null && used !== ticks) || lastOutput > active) active = now;
				ticks = used;
				if (now >= deadline) { timeout(); return; }
				if (now - begun >= ms && now - active >= STALL_MS) { label = name + ': body exceeded ' + ms + ' ms and then did nothing for ' + STALL_MS + ' ms'; timeout(); return; }
				timer = setTimeout(check, Math.min(5_000, deadline - now));
			};
			timer = setTimeout(check, Math.min(ms, 5_000));
		};
		stop = () => finish({verdict: 'error', detail: 'interrupted'});
		arm(TIMEOUT_MS, 'import');
		child.on('message', message => {
			if (result) {
				if (verdictSeen) finish({verdict: 'error', detail: 'row process sent more than one verdict message'});
				return;
			}
			if (performance.now() >= deadline) { timeout(); return; }
			if (!budgetSeen && exactKeys(message, ['budget']) && Number.isFinite(message.budget)
				&& (TIMEOUT_SET ? message.budget === TIMEOUT_MS : message.budget >= TIMEOUT_MS)) {
				budgetSeen = true; watch(message.budget);
			} else if (budgetSeen && isVerdict(message)) {
				verdictSeen = true; finish(message.outcome, message.ms);
			} else finish({verdict: 'error', detail: 'row process sent an invalid or out-of-order IPC message'});
		});
		child.on('error', error => finish({verdict: 'error', detail: String(error.stack || error)}));
		child.once('close', (code, signal) => {
			clearTimeout(timer);
			try { killGroup(child); } catch (error) { rejectRow(error); return; }
			resolveRow({...result || {outcome: {verdict: 'error', detail: "the row's process ended with no verdict: exit code " + code + ' / signal ' + signal}, ms: Date.now() - started}, wallMs: Date.now() - started, output});
		});
	});
	return {done, stop: () => stop?.()};
}

async function sweep(names, missing, dir, jobs, {onResult = () => {}, quiet = false, worker = SELF, cwd = REPO_ROOT,
	environment = process.env, signal = null} = {}) {
	const started = Date.now(), records = new Map();
	let scratch, interrupted = null, fatal = null;
	const live = new Set(), results = new Array(names.length);
	const serial = names.map(name => serialWitness(join(dir, name + '.mjs')));
	const order = names.map((_, index) => index).sort((a, b) => Number(serial[a]) - Number(serial[b]) || a - b);
	const interrupt = signal => { interrupted ||= signal; for (const row of live) row.stop(); };
	const onInt = () => interrupt('SIGINT'), onTerm = () => interrupt('SIGTERM');
	const onLockLost = () => { fatal ||= signal.reason || new Error('Shared witness lock ownership was lost'); interrupt('SIGTERM'); };
	process.on('SIGINT', onInt); process.on('SIGTERM', onTerm);
	if (signal?.aborted) onLockLost();
	else signal?.addEventListener('abort', onLockLost, {once: true});
	let failed = 0, passed = 0, skipped = 0, inapplicable = 0, printed = 0;
	const printReady = () => {
		while (!interrupted && results[printed]) {
			const name = names[printed], {outcome, ms, output} = results[printed];
			results[printed++] = null;
			if (!quiet) for (const part of output) process[part.stream].write(part.bytes);
			if (outcome.verdict === 'pass') passed++;
			else if (outcome.verdict === 'inapplicable') inapplicable++;
			else if (outcome.verdict === 'skip') skipped++;
			else failed++;
			if (!quiet) console.log(outcome.verdict.toUpperCase().padEnd(7), name.padEnd(40), String(ms).padStart(6), 'ms ', outcome.detail.replace(/\s+/g, ' ').slice(0, 220));
		}
	};
	const start = index => {
		const row = startRow(names[index], dir, scratch, worker, cwd, environment);
		live.add(row);
		row.done = row.done.then(result => {
			const record = {name: names[index], ...result.outcome, ms: result.ms, wallMs: result.wallMs, serial: serial[index]};
			records.set(record.name, record);
			onResult(record);
			results[index] = result; printReady();
		}, error => {
			fatal ||= error; interrupt('SIGTERM');
		}).finally(() => live.delete(row));
		return row.done;
	};
	try {
		scratch = mkdtempSync(join(tmpdir(), 'rapier-witness-node-'));
		if (!quiet) console.log('SCRATCH', scratch);
		for (const index of order) {
			if (interrupted) break;
			if (serial[index]) {
				await Promise.all([...live].map(row => row.done));
				if (!interrupted) await start(index);
			} else {
				if (live.size >= jobs) await Promise.race([...live].map(row => row.done));
				if (!interrupted) start(index);
			}
		}
		await Promise.all([...live].map(row => row.done));
		if (!interrupted) for (const w of missing) { failed++; if (!quiet) console.log('MISSING', w); }
	} finally {
		for (const row of live) row.stop();
		await Promise.all([...live].map(row => row.done));
		if (scratch) rmSync(scratch, {recursive: true, force: true});
		process.removeListener('SIGINT', onInt); process.removeListener('SIGTERM', onTerm);
		signal?.removeEventListener('abort', onLockLost);
	}
	if (fatal) throw fatal;
	if (interrupted && !quiet) console.error('INTERRUPTED', interrupted);
	if (!quiet) console.log('\n' + passed + ' passed, ' + failed + ' failed, ' + skipped + ' skipped (browser)'
		+ (inapplicable ? ', ' + inapplicable + ' inapplicable' : ''));
	const rows = names.map(name => records.get(name) || {name, verdict: 'missing', detail: 'interrupted before a result', ms: 0, wallMs: 0});
	rows.push(...missing.map(name => ({name, verdict: 'missing', detail: 'not in verification.mjs', ms: 0, wallMs: 0})));
	return {schema: 1, node: process.version, startedAt: new Date(started).toISOString(), jobs,
		ms: Date.now() - started, rows, passed, failed, skipped, inapplicable, interrupted,
		exitCode: interrupted ? (interrupted === 'SIGINT' ? 130 : 143) : failed ? 1 : 0};
}

async function lockedSweep(names, missing, dir, jobs, options = {}) {
	if (!names.length) return {...await sweep(names, missing, dir, jobs, options), lock: {ownership: 'not-required', reason: 'no executable rows'}};
	const lease = await acquireWitnessLock();
	try {
		const result = await sweep(names, missing, dir, jobs, {...options, environment: lease.environment, signal: lease.signal});
		if (lease.signal.aborted) throw lease.signal.reason;
		return {...result, lock: lease.receipt};
	} finally { await lease.release(); }
}

export async function runNodeWitnesses(names, {jobs = availableParallelism(), onResult, quiet, repoRoot = REPO_ROOT} = {}) {
	if (!Array.isArray(names) || names.some(name => typeof name !== 'string')) throw new Error('row names must be an array of strings');
	if (!Number.isSafeInteger(jobs) || jobs < 1) throw new Error('jobs must be a positive integer');
	const root = resolve(repoRoot), registry = join(root, 'tools/verification.mjs');
	const identity = createHash('sha256').update(readFileSync(registry)).digest('hex');
	const all = root === REPO_ROOT ? WITNESSES : (await import(pathToFileURL(registry).href + '?source=' + identity)).WITNESSES;
	if (!Array.isArray(all) || all.some(name => typeof name !== 'string' || !/^[a-z0-9-]+$/.test(name))
		|| new Set(all).size !== all.length) throw new Error('invalid witness registry');
	const wanted = new Set(names), missing = names.filter(name => !all.includes(name));
	return lockedSweep(all.filter(name => wanted.has(name)), [...new Set(missing)],
		join(root, 'tools', 'witnesses'), jobs, {onResult, quiet, worker: join(root, 'tools/witness-node.mjs'), cwd: root});
}

async function main() {
	const args = process.argv.slice(2);
	const option = flag => {
		const at = args.indexOf(flag);
		if (at < 0) return null;
		if (!args[at + 1] || args[at + 1].startsWith('--')) throw new Error(flag + ' needs a value');
		return args.splice(at, 2)[1];
	};
	const dir = resolve(option('--dir') || join(REPO_ROOT, 'tools', 'witnesses'));
	const name = option('--row');
	const requestedJobs = option('--jobs');
	const receiptPath = option('--receipt');
	const exactAt = args.indexOf('--exact'), exact = exactAt >= 0;
	if (exact) args.splice(exactAt, 1);
	const jobs = requestedJobs === null ? availableParallelism() : Number(requestedJobs);
	if (!Number.isSafeInteger(jobs) || jobs < 1) throw new Error('--jobs requires a positive integer');
	if (dir !== join(REPO_ROOT, 'tools', 'witnesses')) throw new Error('checks must come from tools/verification.mjs');
	const all = WITNESSES;
	if (name !== null) {
		if (args.length || requestedJobs !== null || receiptPath !== null || exact || !all.includes(name)) throw new Error('--row needs exactly one existing row');
		await row(name, dir); return;
	}
	if (args.some(a => a.startsWith('--'))) throw new Error('unknown option: ' + args.find(a => a.startsWith('--')));
	const wanted = args;
	const matches = (name, asked) => name === asked || (!exact && name.startsWith(asked));
	const names = wanted.length ? all.filter(n => wanted.some(w => matches(n, w))) : all;
	const missing = wanted.filter(w => !all.some(n => matches(n, w)));
	const result = await lockedSweep(names, missing, dir, jobs);
	if (receiptPath !== null) {
		const path = resolve(receiptPath), temporary = path + '.' + process.pid + '.tmp';
		mkdirSync(dirname(path), {recursive: true});
		writeFileSync(temporary, JSON.stringify(result, null, 2) + '\n');
		renameSync(temporary, path);
	}
	process.exitCode = result.exitCode;
}

if (process.argv[1] && resolve(process.argv[1]) === SELF) {
	try { await main(); }
	catch (error) { console.error('ERROR', String(error.stack || error)); process.exitCode = 1; }
}
