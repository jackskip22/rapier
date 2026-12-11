// SPDX-License-Identifier: MIT
import {stripWireTask, stripTransfers, stripReplyValid} from './unified-meter-strip-transport.mjs';

export function stripOffload(pool = null) {
  let ended = false;
  const memo = new WeakMap();
  const submit = task => {
    if (ended || !pool || task?.kind !== 'unified-meter-strip') return undefined;
    let pending = memo.get(task);
    if (!pending) {
      const wire = stripWireTask(task);
      pending = pool.run(wire, [], stripTransfers(wire), result => stripReplyValid(task, result));
      pending.catch(() => {});
      memo.set(task, pending);
    }
    return pending;
  };
  return {
    step(steps, reply) {
      if (pool?.failure) throw pool.failure;
      return steps.next(reply);
    },
    prefetch(tasks) { if (!ended) for (const task of tasks) submit(task); },
    async run(task) {
      const pending = submit(task);
      if (!pending) return undefined;
      pool.promote?.(pending);
      try { return await pending; }
      finally { memo.delete(task); }
    },
    end() { ended = true; },
  };
}

export function stripJob(steps, {pool = null, driven, signal} = {}) {
  if (typeof driven !== 'function') throw new TypeError('inject production job-drive.driven');
  const offload = stripOffload(pool);
  const job = (async function* () {
    let complete = false, failed = false;
    try {
      yield* driven(steps, signal, job, undefined, offload);
      complete = true;
    } catch (error) {
      failed = true;
      throw error;
    } finally {
      offload.end();
      let cleanupFailed = false, cleanupError;
      try { pool?.release(!complete); }
      catch (error) { cleanupFailed = true; cleanupError = error; }
      try { await pool?.close(); }
      catch (error) {
        if (!cleanupFailed) { cleanupFailed = true; cleanupError = error; }
      }
      if (!failed && cleanupFailed) throw cleanupError;
    }
  })();
  job.bytes = null;
  job.hurry = false;
  return job;
}
