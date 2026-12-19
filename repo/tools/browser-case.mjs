// SPDX-License-Identifier: AGPL-3.0-only
import {request} from 'node:http';
import {AsyncLocalStorage} from 'node:async_hooks';

const admitted = new AsyncLocalStorage();
export const inBrowserCase = () => !!admitted.getStore();

export function acquireBrowserCase(address) {
  const url = new URL(address);
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.username || url.password)
    throw new Error('browser case budget must be a loopback HTTP address');
  return new Promise((resolve, reject) => {
    const req = request(url, {agent: false});
    req.once('error', reject);
    req.once('response', res => {
      if (res.statusCode !== 200) { res.resume(); reject(new Error('browser case budget refused: ' + res.statusCode)); return; }
      let released = false, failure;
      res.on('error', error => { if (!released) failure ||= error; });
      res.once('close', () => { if (!released) failure ||= new Error('browser case budget closed during a proof'); });
      res.resume();
      resolve({check: () => { if (failure) throw failure; }, release: () => { released = true; res.destroy(); req.destroy(); }});
    });
    req.end();
  });
}

export async function browserCase(run) {
  const address = process.env.RAPIER_BROWSER_CASES;
  if (!address || inBrowserCase()) return run();
  const lease = await acquireBrowserCase(address);
  try { const value = await admitted.run(true, run); lease.check(); return value; }
  finally { lease.release(); }
}
