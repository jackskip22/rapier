// SPDX-License-Identifier: AGPL-3.0-only
import {spawn} from 'node:child_process';
import {mkdir} from 'node:fs/promises';
import {dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const SELF = fileURLToPath(import.meta.url);
const READY = 'RAPIER_WITNESS_LOCK_READY\n';
const CONFLICT = 75;
const DEFAULT_LOCK = '/tmp/claude-0/witness.lock';

export async function acquireWitnessLock({env = process.env} = {}) {
  const path = resolve(env.RAPIER_WITNESS_LOCK || DEFAULT_LOCK);
  const environment = {...env, RAPIER_WITNESS_LOCK: path, RAPIER_WITNESS_LOCKED: '1'};
  const controller = new AbortController();
  if (env.RAPIER_WITNESS_LOCKED === '1') return {
    environment, signal: controller.signal, receipt: {path, ownership: 'inherited'}, release: async () => {},
  };
  await mkdir(dirname(path), {recursive: true});
  const started = Date.now();
  const child = spawn('flock', ['-n', '-E', String(CONFLICT), path, process.execPath, SELF, '--keeper'],
    {detached: true, env, stdio: ['pipe', 'pipe', 'pipe']});
  let output = '', errors = '', ready = false, releasing = false, lost = null, resolveReady, rejectReady;
  const acquired = new Promise((yes, no) => { resolveReady = yes; rejectReady = no; });
  const failure = message => Object.assign(new Error(message), {code: 'RAPIER_WITNESS_LOCK_LOST'});
  const signalLost = error => { lost ||= error; controller.abort(lost); };
  const stop = () => {
    if (!child.pid) return;
    try { process.kill(-child.pid, 'SIGKILL'); } catch (error) { if (error.code !== 'ESRCH') throw error; }
  };
  const timer = setTimeout(() => {
    const error = failure('Witness lock keeper did not acknowledge ownership: ' + path);
    rejectReady(error); stop();
  }, 10_000);
  child.stdout.on('data', bytes => {
    output += bytes.toString('utf8');
    if (!READY.startsWith(output)) {
      const error = failure('Witness lock keeper sent an invalid ownership acknowledgement');
      if (ready) signalLost(error); else rejectReady(error);
      stop(); return;
    }
    if (output === READY && !ready) { ready = true; clearTimeout(timer); resolveReady(); }
  });
  child.stderr.on('data', bytes => { errors = (errors + bytes.toString('utf8')).slice(-4000); });
  child.stdin.on('error', error => { if (!releasing) { if (ready) signalLost(error); else rejectReady(error); } });
  child.once('error', error => { clearTimeout(timer); if (ready) signalLost(error); else rejectReady(error); });
  const closed = new Promise(resolveClosed => child.once('close', (code, signal) => {
    clearTimeout(timer);
    if (!ready) {
      const error = code === CONFLICT
        ? Object.assign(new Error('Shared witness lock is busy: ' + path), {code: 'RAPIER_WITNESS_LOCK_BUSY', exitCode: CONFLICT})
        : failure('Witness lock keeper failed before ownership: ' + String(code ?? signal) + (errors ? '\n' + errors : ''));
      rejectReady(error);
    } else if (!releasing) signalLost(failure('Shared witness lock ownership was lost: ' + path));
    resolveClosed({code, signal});
  }));
  try { await acquired; }
  catch (error) { releasing = true; stop(); await closed; throw error; }
  let released = false;
  return {environment, signal: controller.signal,
    receipt: {path, ownership: 'acquired', keeperPid: child.pid, acquiredAt: new Date().toISOString(), waitMs: Date.now() - started},
    release: async () => {
      if (released) { if (lost) throw lost; return; }
      released = true; releasing = true;
      child.stdin.end();
      const force = setTimeout(stop, 5000);
      const result = await closed;
      clearTimeout(force);
      if (lost) throw lost;
      if (result.code !== 0 || result.signal) throw failure('Witness lock keeper did not close normally: ' + String(result.code ?? result.signal));
    }};
}

if (process.argv[1] && resolve(process.argv[1]) === SELF) {
  if (process.argv.length !== 3 || process.argv[2] !== '--keeper') throw new Error('witness-lock.mjs is an internal lock keeper');
  process.stdout.write(READY);
  for await (const _ of process.stdin) {}
}
