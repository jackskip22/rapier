import {runWorkerEnvelopes, runWorkerFaults} from './vectors/worker-fuzz.mjs';
const options = process.env.RAPIER_FUZZ_DEEP === '1' ? {seeds: Array.from({length: 24}, (_, i) => 41233 + i * 7919)} : {};
let passed = 0, failed = 0;
for (const [name, run] of [['worker-envelopes', runWorkerEnvelopes], ['worker-fault-schedules', runWorkerFaults]]) {
  try { console.log('PASS ' + name + ' ' + JSON.stringify(await run(options))); passed++; }
  catch (error) { console.error('FAIL ' + name + '\n' + error.stack); failed++; }
}
console.log(`${passed} passed, ${failed} failed`);
process.exitCode = failed ? 1 : 0;
