import {checkKernelModel} from './vectors/kernel-model.mjs';
const result = await checkKernelModel();
console.log(JSON.stringify(result, null, 2));
process.exitCode = result.ok ? 0 : 1;
