// SPDX-License-Identifier: MIT
import {DECODE_SPEC as QUEUE} from './queue-spec-decode.mjs';
import {simpleRuntime} from './decode-runtime.mjs';
import {runner, helperFile} from './codec-runner.mjs';
const helper = helperFile('rapier-jxl/decode band helper', QUEUE.file);
export const DECODE_SPEC = Object.freeze({...QUEUE,
  runtime: () => runner('rapier-jxl/decode', () => Promise.all([QUEUE.load(), import('./decode-helpers.mjs')])
    .then(([module, {withDecodeBands}]) => withDecodeBands(simpleRuntime(module, 'rapier-jxl/decode'), helper)))});
