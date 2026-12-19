// SPDX-License-Identifier: AGPL-3.0-only
import {brotliCompressSync, constants} from 'node:zlib';
import {parseModuleAst} from './jxl-parse-cache.mjs';

const brotli = text => brotliCompressSync(text, {params: {
  [constants.BROTLI_PARAM_QUALITY]: 11, [constants.BROTLI_PARAM_MODE]: constants.BROTLI_MODE_TEXT}}).length;
const positions = new Set(['start', 'end', 'loc', 'range']);
function expanded(text) {
  const ast = parseModuleAst(text), body = ast.body.flatMap(node => node.type === 'VariableDeclaration'
    ? node.declarations.map(declaration => ({...node, declarations: [declaration]})) : [node]);
  return JSON.stringify({...ast, body}, function(key, value) {
    if (positions.has(key) || key === 'raw' && this.type === 'Literal') return undefined;
    return typeof value === 'bigint' ? {bigintValue: value.toString()} : value;
  });
}

export async function joinedModuleDeclarations(text, file, terser, comments) {
  const options = {module: true, ecma: 2020, compress: false, mangle: false};
  const parsed = await terser.minify({[file]: text}, {...options, format: {ast: true, code: false}});
  const body = []; let joins = 0;
  for (const node of parsed.ast.body) {
    const previous = body.at(-1);
    if (['Var', 'Let', 'Const'].includes(node.TYPE) && node.TYPE === previous?.TYPE) {
      previous.definitions.push(...node.definitions); previous.end = node.end; joins++;
    } else body.push(node);
  }
  if (!joins) return null;
  parsed.ast.body = body;
  const joined = await terser.minify(parsed.ast, {...options, format: {comments},
    sourceMap: {asObject: true, includeSources: false}});
  if (expanded(text) !== expanded(joined.code)) throw new Error(file + ': declaration join changed the expanded AST');
  const before = brotli(text), after = brotli(joined.code);
  return after < before ? {...joined, joins, beforeBrotli: before, afterBrotli: after} : null;
}
