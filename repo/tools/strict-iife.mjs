// SPDX-License-Identifier: MIT
export function strictIIFE(bytes, globalName) {
  const source = Buffer.from(bytes).toString('utf8');
  const opening = globalName ? 'var ' + globalName + '=(()=>{' : '\n(()=>{';
  if (source.indexOf(opening) < 0 || source.indexOf(opening) !== source.lastIndexOf(opening))
    throw new Error('The pinned compiler IIFE shape changed: ' + (globalName || 'anonymous'));
  return Buffer.from(source.replace(opening, opening + '"use strict";'));
}
