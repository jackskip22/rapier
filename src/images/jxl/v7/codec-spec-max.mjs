// SPDX-License-Identifier: MIT
import {MAX_SPEC as QUEUE} from './queue-spec-max.mjs';
import {moduleRuntime} from './module-runtime.mjs';
import {requireWebGPU} from './webgpu.mjs';
import {runner, helpers, helperFile} from './codec-runner.mjs';
const helper = helperFile('rapier-jxl/max helper', QUEUE.file);
export const MAX_SPEC = Object.freeze({...QUEUE,
  runtime: () => runner('rapier-jxl/max', () => QUEUE.load().then(module => moduleRuntime(module, {name: 'rapier-jxl/max', gpu: requireWebGPU, helpers, helper})))});
