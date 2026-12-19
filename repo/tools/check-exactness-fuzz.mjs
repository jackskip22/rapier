import {runExactness, exactnessSummary} from './witnesses/_exactness-lib.mjs';

try {
  const result = await runExactness();
  console.log('PASS exactness-fuzz: ' + exactnessSummary(result));
  console.log(JSON.stringify(result));
  console.log('1 passed, 0 failed');
} catch (error) {
  console.error(error.stack || error);
  console.log('0 passed, 1 failed');
  process.exitCode = 1;
}
