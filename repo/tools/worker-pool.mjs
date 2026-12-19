// SPDX-License-Identifier: AGPL-3.0-only
import {Worker} from 'node:worker_threads';
import {availableParallelism} from 'node:os';

export async function workerBatch(module, data, requests, jobs = Math.min(2, availableParallelism())) {
  if (!Number.isSafeInteger(jobs) || jobs < 1 || jobs > 4) throw new Error('worker jobs must be an integer from 1 to 4');
  if (!requests.length) return [];
  const workers = [], results = new Array(requests.length);
  let next = 0, completed = 0;
  try {
    return await new Promise((resolve, reject) => {
      const dispatch = worker => {
        try { if (next < requests.length) { const index = next++; worker.postMessage({index, request: requests[index]}); } }
        catch (error) { reject(error); }
      };
      for (let at = 0; at < Math.min(jobs, requests.length); at++) {
        const worker = new Worker(module, {workerData: data});
        workers.push(worker);
        worker.on('error', reject);
        worker.on('exit', code => { if (completed !== requests.length) reject(new Error('worker exited before completion: ' + code)); });
        worker.on('message', ({index, result, error}) => {
          if (error) { reject(new Error(error)); return; }
          results[index] = result;
          if (++completed === requests.length) resolve(results);
          else dispatch(worker);
        });
        dispatch(worker);
      }
    });
  } finally {
    await Promise.allSettled(workers.map(worker => worker.terminate()));
  }
}
