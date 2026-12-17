// SPDX-License-Identifier: MIT
function mathRenderWithMathML(source, options = {}) {
  const prepared = mathPrepare(source), displayMode = !!options?.displayMode;
  const semantics = mathSemanticPrepared(prepared, {displayMode});
  return {...mathRenderPrepared(prepared, {...options, displayMode}), semantics};
}

import {mathPrepare} from './source.js';
import {mathRenderPrepared} from './api.js';
import {mathSemanticPrepared} from './semantic-api.js';
export {mathRenderWithMathML};
