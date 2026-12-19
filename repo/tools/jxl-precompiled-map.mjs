// SPDX-License-Identifier: MIT
import {createHash} from 'node:crypto';

const sha256 = text => createHash('sha256').update(text).digest('hex');
const starts = text => {
  const lines = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === '\n') lines.push(i + 1);
  return lines;
};
const position = (lines, offset) => {
  let lo = 0, hi = lines.length;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >>> 1;
    if (lines[mid] <= offset) lo = mid; else hi = mid;
  }
  return {line: lo + 1, column: offset - lines[lo]};
};

export function precompiledMap(map, before, after, edits, file, {SourceMapConsumer, SourceMapGenerator}) {
  if (map.x_rapier_sha256 !== sha256(before) || map.x_rapier_utf8_bytes !== Buffer.byteLength(before)
      || map.x_rapier_utf16_units !== before.length) throw new Error(file + ': original map does not match its emitted file');
  const ordered = [...edits].sort((a, b) => a.start - b.start);
  let end = 0, rebuilt = '';
  for (const edit of ordered) {
    if (!Number.isInteger(edit.start) || !Number.isInteger(edit.end) || edit.start < end || edit.end <= edit.start
        || edit.end > before.length || typeof edit.replacement !== 'string') throw new Error(file + ': invalid payload replacement');
    rebuilt += before.slice(end, edit.start) + edit.replacement; end = edit.end;
  }
  rebuilt += before.slice(end);
  if (rebuilt !== after) throw new Error(file + ': map replacements differ from emitted code');
  const fromLines = starts(before), toLines = starts(after), consumer = new SourceMapConsumer(map);
  const generator = new SourceMapGenerator({file});
  const move = offset => {
    let delta = 0;
    for (const edit of ordered) {
      if (offset <= edit.start) break;
      if (offset < edit.end) return null;
      delta += edit.replacement.length - (edit.end - edit.start);
    }
    return offset + delta;
  };
  try {
    consumer.eachMapping(mapping => {
      const start = fromLines[mapping.generatedLine - 1];
      if (start === undefined) throw new Error(file + ': original map line is outside its file');
      const offset = start + mapping.generatedColumn;
      const lineEnd = fromLines[mapping.generatedLine] === undefined ? before.length : fromLines[mapping.generatedLine] - 1;
      if (offset > lineEnd) throw new Error(file + ': original map column is outside its line');
      const moved = move(offset);
      if (moved === null) return;
      generator.addMapping({generated: position(toLines, moved),
        ...(mapping.source !== null && mapping.originalLine !== null && {source: mapping.source,
          original: {line: mapping.originalLine, column: mapping.originalColumn},
          ...(mapping.name !== null && {name: mapping.name})})});
    });
    for (const source of consumer.sources) generator.setSourceContent(source, consumer.sourceContentFor(source, true));
  } finally { consumer.destroy(); }
  return {...generator.toJSON(), x_rapier_sha256: sha256(after), x_rapier_source_commit: map.x_rapier_source_commit,
    x_rapier_utf8_bytes: Buffer.byteLength(after), x_rapier_utf16_units: after.length,
    x_rapier_precompiled_from_sha256: map.x_rapier_sha256};
}
