// SPDX-License-Identifier: MIT
import {RAPIER_SPEC as QUEUE} from './queue-spec-rapier.mjs';
import {moduleRuntime} from './module-runtime.mjs';
import {requireWebGPU} from './webgpu.mjs';
import {runner, helpers, helperFile} from './codec-runner.mjs';
const helper = helperFile('rapier-jxl/rapier helper', QUEUE.file);
export const RAPIER_SPEC = Object.freeze({...QUEUE,
  runtime: () => runner('rapier-jxl/rapier', () => QUEUE.load().then(module => moduleRuntime(module, {name: 'rapier-jxl/rapier', gpu: requireWebGPU, helpers, helper})))});
