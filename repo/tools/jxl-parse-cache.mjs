// SPDX-License-Identifier: AGPL-3.0-only
import acorn from '../agent/vendor/acorn.mjs';

let text0 = null, ast0 = null, text1 = null, ast1 = null;
export function parseModuleAst(code) {
  if (typeof code !== 'string' || code.length < 16384) return acorn.parse(code, {ecmaVersion: 'latest', sourceType: 'module'});
  if (code === text0) return ast0;
  if (code === text1) return ast1;
  const ast = acorn.parse(code, {ecmaVersion: 'latest', sourceType: 'module'});
  text1 = text0; ast1 = ast0;
  text0 = code; ast0 = ast;
  return ast;
}
