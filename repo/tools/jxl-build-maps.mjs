// SPDX-License-Identifier: AGPL-3.0-only
import {createRequire} from 'node:module';
import {mkdir, writeFile} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {createHash} from 'node:crypto';
import acorn from '../agent/vendor/acorn.mjs';

const parse = text => acorn.parse(text, {ecmaVersion: 'latest', sourceType: 'module'}).body;
const starts = text => { const out = [0]; for (let i = 0; i < text.length; i++) if (text[i] === '\n') out.push(i + 1); return out; };
const at = (lines, offset) => {
  let lo = 0, hi = lines.length;
  while (lo + 1 < hi) { const mid = (lo + hi) >>> 1; if (lines[mid] <= offset) lo = mid; else hi = mid; }
  return {line: lo + 1, column: offset - lines[lo]};
};

export function moduleMaps(terserRoot, output) {
  const {SourceMapConsumer, SourceMapGenerator} = createRequire(join(terserRoot, 'package.json'))('@jridgewell/source-map');
  const maps = new Map(), dir = resolve(output), sourceCommit = process.env.JXL_SOURCE_SHA ?? null;
  if (sourceCommit !== null && !/^[0-9a-f]{40}$/.test(sourceCommit)) throw new Error('JXL_SOURCE_SHA must be a full committed source SHA.');
  const copySources = (consumer, generator) => {
    for (const source of consumer.sources) generator.setSourceContent(source, consumer.sourceContentFor(source, true));
  };
  const put = (generator, mapping, generated) => generator.addMapping({generated,
    ...(mapping.source !== null && mapping.originalLine !== null && {source: mapping.source,
      original: {line: mapping.originalLine, column: mapping.originalColumn}, ...(mapping.name !== null && {name: mapping.name})})});
  return {
    set(file, map) { maps.set(file, map); },
    options(file, strippedHashbang) {
      let content = maps.get(file);
      if (!content) return undefined;
      if (strippedHashbang) {
        const consumer = new SourceMapConsumer(content), generator = new SourceMapGenerator({file});
        consumer.eachMapping(m => { if (m.generatedLine > 1) put(generator, m, {line: m.generatedLine - 1, column: m.generatedColumn}); });
        copySources(consumer, generator); consumer.destroy(); content = generator.toJSON();
      }
      return {content, asObject: true, includeSources: true};
    },
    async write(file, before, after, map, keyed, joined) {
      if (!map) return;
      const original = parse(before), packed = parse(after), available = new Map();
      for (const node of packed) {
        const key = after.slice(node.start, node.end), list = available.get(key) ?? [];
        list.push(node); available.set(key, list);
      }
      const moves = original.map(node => {
        const target = available.get(before.slice(node.start, node.end))?.shift();
        if (!target || node.type !== target.type || node.directive !== target.directive) throw new Error(file + ': declaration layout changed mapped statement bytes');
        return {start: node.start, end: node.end, to: target.start};
      });
      if (original.length !== packed.length) throw new Error(file + ': declaration layout changed mapped statement count');
      const output = keyed?.code ?? joined?.code ?? after;
      const fromLines = starts(before), toLines = starts(joined ? after : output);
      const move = offset => {
        let lo = 0, hi = moves.length;
        while (lo < hi) { const mid = (lo + hi) >>> 1; if (moves[mid].start <= offset) lo = mid + 1; else hi = mid; }
        const entry = moves[lo - 1];
        if (!entry) return offset + ((packed[0]?.start ?? 0) - (original[0]?.start ?? 0));
        if (offset <= entry.end) return entry.to + offset - entry.start;
        if (lo === moves.length) return (packed.at(-1)?.end ?? 0) + offset - entry.end;
        return entry.to + entry.end - entry.start;
      };
      const consumer = new SourceMapConsumer(map); let generator = new SourceMapGenerator({file});
      consumer.eachMapping(m => {
        const packedOffset = move(fromLines[m.generatedLine - 1] + m.generatedColumn);
        put(generator, m, at(toLines, keyed && !joined ? keyed.position(packedOffset) : packedOffset));
      });
      copySources(consumer, generator); consumer.destroy();
      if (joined) {
        const layout = new SourceMapConsumer(generator.toJSON()), printing = new SourceMapConsumer(joined.map);
        const joinedLines = starts(joined.code), outputLines = starts(output);
        generator = new SourceMapGenerator({file});
        printing.eachMapping(m => {
          const offset = joinedLines[m.generatedLine - 1] + m.generatedColumn;
          const origin = m.source !== null && m.originalLine !== null
            ? layout.originalPositionFor({line: m.originalLine, column: m.originalColumn}) : null;
          put(generator, {source: origin?.source ?? null, originalLine: origin?.line ?? null,
            originalColumn: origin?.column ?? null, name: origin?.name ?? null},
          at(outputLines, keyed ? keyed.position(offset) : offset));
        });
        copySources(layout, generator); layout.destroy(); printing.destroy();
      }
      const mapped = {...generator.toJSON(), x_rapier_sha256: createHash('sha256').update(output).digest('hex'), x_rapier_source_commit: sourceCommit,
        x_rapier_utf8_bytes: Buffer.byteLength(output), x_rapier_utf16_units: output.length};
      await mkdir(dir, {recursive: true});
      await writeFile(join(dir, file + '.map'), JSON.stringify(mapped));
    }
  };
}
