// SPDX-License-Identifier: AGPL-3.0-only
import {markdownItConstructor} from '../agent/vendor/markdown-runtime.mjs';
import {markdownPlugins} from '../agent/markdown-plugins.mjs';
import {createMarkdownRenderer} from '../kit/render-markdown.mjs';
import {parseMarkdownWork} from '../kit/parse-work.mjs';
import {RAPIER_MARKDOWN_SPEC, RAPIER_HIGHLIGHT_COLORS, applyMarkdownSpec, installMarkdownMath,
  sourceCharEscaped, splitOpeningFrontmatter, parseInkBody, normalizeFontFamily, fontFamilyCss} from '../agent/markdown-spec.mjs';
import {parseAssets, parseAssetsWork, packAssetIndex, installMarkdownImages, dataImage} from '../spec/md-assets.mjs';
import {readFontAssets} from '../spec/document-fonts.mjs';
import {installMarkdownLayout, parseLayout, parseLayoutAttribute, imageStyle} from '../layout/markdown.mjs';
import {visibleSourceProjectionWork, _rapierVisibleMarkText, _rapierFindFlexibleSeparatorHits} from './visible-source.mjs';
import {textRoot} from '../kit/ledger/hash.mjs';
import {_splitByTokenStream} from './source-facts.mjs';
import {_rapierNormalizePlainTextPaste} from './plain-paste.mjs';
import {_rapierScanSourceHeadings} from '../agent/markdown-headings.mjs';

const spec = {RAPIER_MARKDOWN_SPEC, RAPIER_HIGHLIGHT_COLORS, applyMarkdownSpec, installMarkdownMath,
  sourceCharEscaped, splitOpeningFrontmatter, parseInkBody, normalizeFontFamily, fontFamilyCss};
const assets = {documentAssets: (source, parser) => parseAssets(source, parser, splitOpeningFrontmatter(source).bodyOffset),
  installMarkdownImages, dataImage};
const layout = {installMarkdownLayout, parseLayout, parseLayoutAttribute, imageStyle};

export function sourceAssetSummary(source, floor = 0, parser, index = null) {
  if (!source.includes(']:')) return null;
  const parsed = index || assets.documentAssets(source, parser);
  const blocks = [...parsed.blocks, ...readFontAssets(source, parser).blocks.map(row => ({...row, font: true}))]
    .sort((a, b) => a.start - b.start);
  const opening = spec.splitOpeningFrontmatter(source), rows = [];
  let end = source.length;
  for (let index = blocks.length - 1; index >= 0; index--) {
    const row = blocks[index];
    if (!row.active || !row.topLevel || row.start < Math.max(floor, opening.bodyOffset) || !row.font && (row.status !== 'unverified' ||
        parsed.assets.get(row.id)?.status !== 'unverified') || !/^[ \t\r\n]*$/.test(source.slice(row.end, end))) break;
    rows.push(row); end = row.start;
  }
  if (!rows.length) return null;
  const recordStart = end;
  while (end > Math.max(floor, opening.bodyOffset) && /[ \t\r\n]/.test(source[end - 1])) end--;
  if (end <= opening.bodyOffset && !floor) return null;
  return {start: end, recordStart, count: new Set(rows.map(row => row.id)).size, records: rows.length,
    bytes: new TextEncoder().encode(source.slice(end)).length};
}

export function installSourceWorker(scope) {
  let parser = null, input = null, parts = [], find = null, parse = null;
  const work = {signal: scope.signal, yield: scope.yield || (() => Promise.resolve())};
  const queue = [], canceled = new Set();
  let active = false, currentDrain = Promise.resolve();
  const rememberCancel = id => {
    canceled.add(id);
    while (canceled.size > 512) canceled.delete(canceled.keys().next().value);
  };
  const parseSignature = data => JSON.stringify([
    Boolean(data.plainText),
    Boolean(data.twoPhase),
    Boolean(data.timeBlockOnly),
    data.references || null,
  ]) + '\0' + String(data.markdown || '');
  const hasNewerParse = () => queue.some(item => item?.reqId !== undefined && !item.headingsOnly && !canceled.has(item.reqId));
  const ensureParser = () => {
    if (parser) return parser;
    const renderer = createMarkdownRenderer({window: {markdownit: markdownItConstructor(), ...markdownPlugins},
      globalThis: {RapierImageAssets: {...assets, configureParser() {}}, RapierMarkdownSpec: spec, RapierMarkdownLayout: layout},
      RAPIER_MARKDOWN_SPEC: spec.RAPIER_MARKDOWN_SPEC,
      RAPIER_HIGHLIGHT_COLOR_BY_MARKER: Object.fromEntries(Object.entries(spec.RAPIER_HIGHLIGHT_COLORS).map(([key, value]) => [value, key])),
      _rapierApplyMarkdownSpec: spec.applyMarkdownSpec, _rapierInstallMarkdownMath: spec.installMarkdownMath,
      _rapierSourceCharEscaped: spec.sourceCharEscaped, _rapierSplitOpeningFrontmatter: spec.splitOpeningFrontmatter});
    renderer.initMarkdownIt(); parser = renderer.parser();
    return parser;
  };
  const progress = fraction => scope.postMessage({id: input?.id, progress: fraction});
  const drain = async () => {
    active = true;
    try {
      while (queue.length) {
        const data = queue.shift();
        if (!data) continue;
        if (data.reqId !== undefined && canceled.has(data.reqId)) {
          canceled.delete(data.reqId);
          continue;
        }
        if (data.reqId !== undefined && !data.headingsOnly) {
          if (data.supersede === true && queue.some(later => later?.reqId !== undefined && !later.headingsOnly && later.supersede === true && !canceled.has(later.reqId))) {
            continue;
          }
          const sig = parseSignature(data), targets = [data.reqId];
          for (let i = queue.length - 1; i >= 0; i--) {
            const candidate = queue[i];
            if (candidate?.reqId !== undefined && !candidate.headingsOnly && !canceled.has(candidate.reqId) && parseSignature(candidate) === sig) {
              targets.push(candidate.reqId);
              queue.splice(i, 1);
            }
          }
          targets.sort((a, b) => a - b);
          await (parse ||= blockParser(ensureParser(), work, {canceled, hasNewerParse}))(data, scope, targets);
          continue;
        }
        await receive(data);
      }
    } finally {
      active = false;
      if (queue.length) currentDrain = drain();
    }
  };
  scope.onmessage = event => {
    const data = event?.data || {};
    if (data.cancelReqId !== undefined) {
      rememberCancel(data.cancelReqId);
      for (let i = queue.length - 1; i >= 0; i--) {
        if (queue[i]?.reqId === data.cancelReqId) queue.splice(i, 1);
      }
      return currentDrain;
    }
    queue.push(data);
    if (!active) currentDrain = drain();
    return currentDrain;
  };
  const receive = async data => {
    work.signal?.throwIfAborted();
    if (data.reqId !== undefined) return (parse ||= blockParser(ensureParser(), work, {canceled, hasNewerParse}))(data, scope, [data.reqId]);
    if (data.operation === 'begin') { input = data; parts = []; find = null; return; }
    if (data.operation === 'part') { if (input) parts.push(String(data.text || '')); return; }
    if (data.operation === 'find' && find) input = {...data, kind: 'find', surface: find.surface};
    else if (data.operation !== 'finish' || !input) return;
    try {
      const source = find ? find.source : parts.join(''); parts = [];
      progress(.3);
      await work.yield();
      if (input.kind === 'prepare') {
        const floor = Math.max(0, Number(input.floor) || 0);
        const bodyOffset = spec.splitOpeningFrontmatter(source).bodyOffset;
        const index = input.includeAssets === false ? null : await parseAssetsWork(source,
          source.includes(']:') ? ensureParser() : null, bodyOffset, work);
        const summary = input.includeAssets === false ? null
          : sourceAssetSummary(source, floor, ensureParser(), index);
        progress(.75);
        let starts = new Uint32Array(Math.min(65536, source.length + 1)), count = 1, collapsed = 0;
        let lf = source.indexOf('\n'), cr = source.indexOf('\r');
        let sourceStarts = cr >= 0 ? new Uint32Array(starts.length) : null;
        while (lf >= 0 || cr >= 0) {
          let next;
          if (cr >= 0 && (lf < 0 || cr < lf)) {
            next = cr + 1;
            if (lf === next) { next++; collapsed++; lf = source.indexOf('\n', next); }
            cr = source.indexOf('\r', next);
          } else { next = lf + 1; lf = source.indexOf('\n', next); }
          if (count === starts.length) {
            const grown = new Uint32Array(Math.min(source.length + 1, starts.length * 2));
            grown.set(starts); starts = grown;
            if (sourceStarts) {
              const raw = new Uint32Array(starts.length); raw.set(sourceStarts); sourceStarts = raw;
            }
          }
          if (sourceStarts) sourceStarts[count] = next;
          starts[count++] = next - collapsed;
          if (count % 256 === 0) await work.yield();
        }
        if (count !== starts.length) {
          starts = starts.slice(0, count);
          if (sourceStarts) sourceStarts = sourceStarts.slice(0, count);
        }
        const imageHashes = index?.blocks.filter(row => row.topLevel).map(row => ({
          start: row.start, end: row.end, hash: textRoot(row.source).split(':')[1],
        })) || [];
        const result = {summary, starts: starts.buffer, sourceStarts: sourceStarts?.buffer || null,
          projectedLength: source.length - collapsed, bodyOffset, imageHashes,
          imageIndex: index ? packAssetIndex(index, bodyOffset) : null};
        scope.postMessage({result}, sourceStarts ? [starts.buffer, sourceStarts.buffer] : [starts.buffer]);
      } else {
        const reused = !!find;
        const visible = reused ? find.visible : input.surface === 'source' ? null : input.hidden
          ? {source, parser: ensureParser(), hidden: input.hidden, read: _rapierVisibleMarkText(source, input.hidden)}
          : await visibleSourceProjectionWork(source, ensureParser(), work);
        find = {source, visible, surface: input.surface};
        progress(.75);
        const read = visible?.read;
        const found = _rapierFindFlexibleSeparatorHits(read?.text ?? source, input.query, Infinity,
          read?.hidden ?? visible?.hidden ?? null);
        const hits = read ? found.hits.map(read.hit) : found.hits;
        const offsets = new Uint32Array(hits.length * 2);
        hits.forEach((hit, index) => { offsets[index * 2] = hit.start; offsets[index * 2 + 1] = hit.end; });
        const result = {hits: offsets.buffer, shown: hits.map(hit => hit.shown ?? null),
          overflow: found.overflow, flexible: found.flexible};
        const transfer = [offsets.buffer];
        if (!reused) {
          const kinds = [], hidden = visible?.hidden || [], ranges = new Uint32Array(hidden.length * 3);
          hidden.forEach((row, index) => {
            let kind = kinds.indexOf(row.kind);
            if (kind < 0) { kind = kinds.length; kinds.push(row.kind); }
            ranges[index * 3] = row.start; ranges[index * 3 + 1] = row.end; ranges[index * 3 + 2] = kind;
          });
          Object.assign(result, {hidden: ranges.buffer, kinds});
          transfer.push(ranges.buffer);
        }
        scope.postMessage({id: input.id, result}, transfer);
      }
    } catch (error) { scope.postMessage({id: input?.id, error: String(error?.message || error)}); }
    finally { input = null; parts = []; }
  };
}

function blockParser(md, work, control = null) {
  let completed = null;
  const split = (markdown, env, tokens, lineOffsets) => _splitByTokenStream(markdown, md, env, tokens, lineOffsets);
  const encodeSplit = blocks => {
    const blockTypes = [], typeIndexes = Object.create(null), blockSpans = new Int32Array(blocks.length * 3);
    blocks.forEach((block, index) => {
      const type = String(block.type || 'paragraph');
      let typeIndex = typeIndexes[type];
      if (typeIndex == null) { typeIndex = typeIndexes[type] = blockTypes.length; blockTypes.push(type); }
      blockSpans[index * 3] = typeIndex;
      blockSpans[index * 3 + 1] = Number(block._sourceStart || 0);
      blockSpans[index * 3 + 2] = Number(block._sourceEnd || 0);
    });
    return {
      blockTypes,
      blockSpans,
      facts: blocks._rapierFacts || [],
      projectionMetrics: blocks._rapierProjectionMetrics || {blocks: blocks.length, tokens: 0, inlineCandidates: 0, nodes: blocks.length},
    };
  };
  const coordinates = source => {
    const lines = [0];
    if (source.indexOf('\r') < 0) {
      for (let at = source.indexOf('\n'); at >= 0; at = source.indexOf('\n', at + 1)) lines.push(at + 1);
      return {lines, normalized: lines};
    }
    const normalized = [0];
    let collapsed = 0;
    const len = source.length;
    for (let i = 0; i < len; i++) {
      const c = source.charCodeAt(i);
      if (c === 0x0d) {
        if (i + 1 < len && source.charCodeAt(i + 1) === 0x0a) { collapsed++; i++; }
        lines.push(i + 1); normalized.push(i + 1 - collapsed);
      } else if (c === 0x0a) {
        lines.push(i + 1); normalized.push(i + 1 - collapsed);
      }
    }
    return {lines, normalized};
  };
  const lineAt = (lines, offset) => {
    let low = 0, high = lines.length;
    while (low < high) { const mid = (low + high) >>> 1; if (lines[mid] < offset) low = mid + 1; else high = mid; }
    return lines[low] === offset ? low : -1;
  };
  const groups = (source, tokens, positions) => {
    const out = [];
    for (let index = 0; index < tokens.length;) {
      const token = tokens[index], first = index;
      if (token.level !== 0 || token.nesting === -1 || !token.map) return null;
      if (token.nesting === 1) {
        do { index++; } while (index < tokens.length && !(tokens[index].level === 0 && tokens[index].nesting === -1));
        if (index === tokens.length) return null;
      }
      index++;
      const start = positions.lines[token.map[0]] ?? source.length;
      const end = positions.lines[token.map[1]] ?? source.length;
      out.push({first, stop: index, start, end, line: token.map[0], endLine: token.map[1]});
    }
    return out;
  };
  const moveToken = (token, lineDelta, charDelta) => {
    if (!lineDelta && !charDelta) return token;
    const oldMap = token.map, oldMeta = token.meta;
    const map = lineDelta && oldMap ? [oldMap[0] + lineDelta, oldMap[1] + lineDelta] : oldMap;
    let meta = oldMeta;
    if (charDelta && oldMeta?.mdLayoutSource) {
      const srcTarget = oldMeta.mdLayoutSource;
      const target = {...srcTarget};
      if (Number.isFinite(target.start)) target.start += charDelta;
      if (Number.isFinite(target.end)) target.end += charDelta;
      if (Number.isFinite(target.insert)) target.insert += charDelta;
      if (target.marker) target.marker = {...target.marker, start: target.marker.start + charDelta, end: target.marker.end + charDelta};
      meta = {...oldMeta, mdLayoutSource: target};
    }
    if (map === oldMap && meta === oldMeta) return token;
    const moved = Object.assign(Object.create(Object.getPrototypeOf(token)), token);
    if (token._rapierInlineProbeId) Object.defineProperty(moved, '_rapierInlineProbeId', {value: token._rapierInlineProbeId, configurable: true});
    moved.map = map;
    moved.meta = meta;
    return moved;
  };
  const fingerprint = (record, group) => JSON.stringify(record.tokens.slice(group.first, group.stop)
    .map(token => moveToken(token, -group.line, -(record.positions.normalized[group.line] || 0))));
  const record = (source, tokens, env, references) => {
    const positions = coordinates(source);
    return {source, tokens, env, references, positions, groups: groups(source, tokens, positions)};
  };
  const fullParse = async (source, references, key, reuse) => {
    const env = {references: {...references}};
    const tokens = await parseMarkdownWork(md, source, env, work);
    reuse.parsedChars += source.length; reuse.windows++;
    return record(source, tokens, env, key);
  };
  const parseCompleted = async (source, references, key, reuse) => {
    const old = completed;
    const full = reason => { reuse.invalidation = reason; return fullParse(source, references, key, reuse); };
    if (!old || !old.groups) return full('no_complete_parse');
    if (old.references !== key) return full('supplied_definitions');
    if (old.source === source) { reuse.blocks = old.groups.length; return old; }
    if (/\[\^|\^\[/.test(old.source) || /\[\^|\^\[/.test(source)) return full('footnotes');
    if (splitOpeningFrontmatter(old.source).frontmatter !== splitOpeningFrontmatter(source).frontmatter) return full('frontmatter');
    const prior = old.groups;
    if (!prior.length) return full('no_source_blocks');
    let prefix = 0, before = old.source.length, after = source.length;
    while (prefix < before && prefix < after && old.source.charCodeAt(prefix) === source.charCodeAt(prefix)) prefix++;
    while (before > prefix && after > prefix && old.source.charCodeAt(before - 1) === source.charCodeAt(after - 1)) { before--; after--; }
    const delta = source.length - old.source.length;
    let touched = prior.findIndex(group => group.end >= prefix);
    if (touched < 0) touched = prior.length - 1;
    const from = Math.max(0, touched - 2), start = from ? prior[from].start : 0;
    const firstLine = from ? prior[from].line : 0, firstChar = old.positions.normalized[firstLine] || 0;
    let anchor = Math.max(from, prior.findIndex(group => group.start >= before));
    if (anchor < from || prior[anchor]?.start < before) anchor = prior.length;
    let until = Math.min(prior.length, anchor + 3);
    if (!from && anchor === prior.length) return full('changed_all_source_blocks');
    const positions = coordinates(source);
    for (;;) {
      const stop = until === prior.length ? source.length : prior[until].start + delta;
      const oldStop = until === prior.length ? old.source.length : prior[until].start;
      const fragment = source.slice(start, stop);
      if (old.source.slice(start, oldStop).includes(']:') || fragment.includes(']:')) return full('definitions');
      const env = {...old.env, references: {...old.env.references}, __rapierInlineCandidates: []};
      if (old.env.abbreviations) env.abbreviations = {...old.env.abbreviations};
      const parsed = await parseMarkdownWork(md, fragment, env, work);
      reuse.parsedChars += fragment.length; reuse.windows++;
      const local = record(fragment, parsed, env, key);
      let join = -1, localJoin = -1;
      if (local.groups) {
        for (let index = anchor; index + 1 < until; index++) {
          if (until < prior.length && index + 2 >= until) break;
          const first = prior[index], second = prior[index + 1];
          const candidate = local.groups.findIndex(group => group.start + start === first.start + delta);
          if (candidate < 0 || candidate + 1 >= local.groups.length) continue;
          const a = local.groups[candidate], b = local.groups[candidate + 1];
          if (a.end + start !== first.end + delta || b.start + start !== second.start + delta || b.end + start !== second.end + delta ||
              fragment.slice(a.start, a.end) !== old.source.slice(first.start, first.end) ||
              fragment.slice(b.start, b.end) !== old.source.slice(second.start, second.end) ||
              fingerprint(local, a) !== fingerprint(old, first) || fingerprint(local, b) !== fingerprint(old, second)) continue;
          join = index; localJoin = candidate; break;
        }
      }
      if (join >= 0 || until === prior.length) {
        const newStop = join < 0 ? parsed.length : local.groups[localJoin].first;
        const tokens = old.tokens.slice(0, prior[from].first);
        for (const token of parsed.slice(0, newStop)) tokens.push(moveToken(token, firstLine, firstChar));
        if (join >= 0) {
          const suffix = prior[join], nextLine = lineAt(positions.lines, suffix.start + delta);
          if (nextLine < 0) return full('changed_line_boundary');
          const lineDelta = nextLine - suffix.line;
          const charDelta = positions.normalized[nextLine] - old.positions.normalized[suffix.line];
          for (const token of old.tokens.slice(suffix.first)) tokens.push(moveToken(token, lineDelta, charDelta));
        }
        const oldCands = old.env.__rapierInlineCandidates, newCands = env.__rapierInlineCandidates;
        if (oldCands?.length || newCands?.length) {
          const ids = new Set();
          for (let i = 0; i < tokens.length; i++) {
            const tok = tokens[i];
            if (tok._rapierInlineProbeId) ids.add(tok._rapierInlineProbeId);
            const ch = tok.children;
            if (ch && ch._rapierInlineProbeId) ids.add(ch._rapierInlineProbeId);
          }
          const combined = [];
          if (oldCands) for (let i = 0; i < oldCands.length; i++) if (ids.has(oldCands[i].inlineId)) combined.push(oldCands[i]);
          if (newCands) for (let i = 0; i < newCands.length; i++) if (ids.has(newCands[i].inlineId)) combined.push(newCands[i]);
          env.__rapierInlineCandidates = combined;
        } else {
          env.__rapierInlineCandidates = [];
        }
        reuse.blocks = from + (join < 0 ? 0 : prior.length - join);
        return {source, tokens, env, references: key, positions, groups: groups(source, tokens, positions)};
      }
      until = Math.min(prior.length, Math.max(until + 3, from + (until - from) * 2));
    }
  };
  const blockTokens = async (markdown, env) => {
    const tokens = await parseMarkdownWork(md, markdown, env, work, true);
    for (let i = 1; i < tokens.length; i++) {
      if (tokens[i].type === 'inline' && tokens[i - 1].type === 'heading_open') {
        tokens[i].children = [];
        md.inline.parse(tokens[i].content, md, env, tokens[i].children);
      }
      if (i % 128 === 0) await work.yield();
    }
    return tokens;
  };
  return async (data, scope, targets = [data.reqId]) => {
    const reqId = data.reqId;
    if (data.headingsOnly) {
      const scanned = _rapierScanSourceHeadings(String(data.markdown || ''), Number(data.limit) || 0);
      scope.postMessage({reqId, headings: scanned.buffer, headingsTotal: scanned.total}, [scanned.buffer]);
      return;
    }
    let markdown = data.markdown || '', encoded = null, error = null;
    const timing = {received: performance.now(), parseMs: 0, blockOnlyMs: 0, twoPhase: data.twoPhase === true};
    const reuse = {blocks: 0, parsedChars: 0, windows: 0, invalidation: null};
    const references = data.references || Object.create(null), referenceKey = JSON.stringify(references);
    let parsed = null;
    try {
      if (data.plainText) markdown = _rapierNormalizePlainTextPaste(markdown);
      const t0 = performance.now();
      if (data.twoPhase && !(completed?.groups && completed.references === referenceKey)) {
        const env = {references: {...references}};
        encoded = encodeSplit(split(markdown, env, await blockTokens(markdown, env)));
      } else {
        parsed = await parseCompleted(markdown, references, referenceKey, reuse);
        parsed.split ||= encodeSplit(split(markdown, parsed.env, parsed.tokens, parsed.positions?.lines));
        encoded = parsed.split;
        timing.reuse = reuse;
      }
      timing.parseMs = performance.now() - t0;
      if (data.timeBlockOnly) {
        const t1 = performance.now(), state = new md.core.State(markdown, md, {});
        for (const rule of md.core.ruler.__rules__) { if (rule.name === 'inline') break; if (rule.enabled) rule.fn(state); }
        timing.blockOnlyMs = performance.now() - t1;
        timing.blockOnlyTokens = state.tokens.length;
      }
    } catch (err) {
      error = String(err?.message || err);
    }
    if (parsed && !error) completed = parsed;
    encoded ||= {blockTypes: [], blockSpans: new Int32Array(0), facts: [], projectionMetrics: {blocks: 0, tokens: 0, inlineCandidates: 0, nodes: 0}};
    const liveTargets = targets.filter(id => !control?.canceled.has(id));
    for (const id of targets) if (control?.canceled.has(id)) control.canceled.delete(id);
    if (!liveTargets.length) return;
    const metrics = {...encoded.projectionMetrics, timing};
    liveTargets.forEach((targetId, idx) => {
      const spans = idx + 1 === liveTargets.length && !parsed?.split ? encoded.blockSpans : encoded.blockSpans.slice();
      scope.postMessage({reqId: targetId, phase: data.twoPhase ? 1 : 0, blockTypes: encoded.blockTypes, blockSpans: spans.buffer,
        facts: encoded.facts, metrics, source: data.plainText ? markdown : null, error}, [spans.buffer]);
    });
    if (!data.twoPhase || error) return;
    if (parsed?.split) {
      const phase2Targets = liveTargets.filter(id => !control?.canceled.has(id));
      for (const targetId of phase2Targets) {
        scope.postMessage({reqId: targetId, phase: 2, facts: parsed.split.facts, metrics: {timing: {inlineMs: 0, reuse}}});
      }
      return;
    }
    if (control?.hasNewerParse()) {
      for (const targetId of liveTargets) scope.postMessage({reqId: targetId, phase: 2, facts: null});
      return;
    }
    try {
      const t2 = performance.now();
      const fullParsed = await parseCompleted(markdown, references, referenceKey, reuse);
      fullParsed.split ||= encodeSplit(split(markdown, fullParsed.env, fullParsed.tokens, fullParsed.positions?.lines));
      completed = fullParsed;
      const inlineMs = performance.now() - t2;
      for (const targetId of liveTargets) {
        if (control?.canceled.has(targetId)) { control.canceled.delete(targetId); continue; }
        scope.postMessage({reqId: targetId, phase: 2, facts: fullParsed.split.facts, metrics: {timing: {inlineMs, reuse}}});
      }
    } catch (err) {
      const msg = String(err?.message || err);
      for (const targetId of liveTargets) {
        if (control?.canceled.has(targetId)) { control.canceled.delete(targetId); continue; }
        scope.postMessage({reqId: targetId, phase: 2, facts: null, error: msg});
      }
    }
  };
}

export async function requestSourceWork(source, request, {createWorker, signal, onProgress, yield: pause} = {}) {
  if (signal?.aborted) throw Object.assign(new Error('Canceled'), {name: 'AbortError'});
  const worker = createWorker();
  let settle, fail, finished = false;
  const completion = new Promise((resolve, reject) => { settle = resolve; fail = reject; });
  const abort = () => { finished = true; fail(Object.assign(new Error('Canceled'), {name: 'AbortError'})); };
  signal?.addEventListener('abort', abort, {once: true});
  worker.onmessage = event => {
    const data = event.data || {};
    if (typeof data.progress === 'number') { onProgress?.(data.progress); return; }
    finished = true;
    if (data.error) fail(new Error(data.error)); else settle(data.result);
  };
  worker.onerror = event => { finished = true; fail(new Error(event.message || 'Source worker failed')); };
  const feed = async () => {
    worker.postMessage({operation: 'begin', ...request});
    let started = performance.now();
    for (let at = 0; at < source.length; at += 65536) {
      if (signal?.aborted || finished) return;
      worker.postMessage({operation: 'part', text: source.slice(at, at + 65536)});
      if (performance.now() - started >= 8) {
        onProgress?.(.25 * Math.min(1, (at + 65536) / source.length));
        await (pause ? pause() : new Promise(resolve => setTimeout(resolve, 0)));
        started = performance.now();
      }
    }
    if (!signal?.aborted && !finished) worker.postMessage({operation: 'finish'});
  };
  void feed().catch(error => { finished = true; fail(error); });
  try { return await completion; }
  finally { finished = true; signal?.removeEventListener('abort', abort); worker.terminate(); }
}

function sourceFindSession(source, surface, parser, createWorker) {
  const worker = createWorker();
  let active = null, queued = null, ready = false, serial = 0;
  const cancelled = () => Object.assign(new Error('Canceled'), {name: 'AbortError'});
  const session = {source, surface, parser, disposed: false, metadata: null, visible: null,
    dispose(error = cancelled()) {
      if (session.disposed) return;
      session.disposed = true;
      active?.finish(error); queued?.finish(error);
      active = queued = null;
      session.metadata = session.visible = session.source = session.parser = null;
      worker.terminate();
    },
    request(query, task) {
      if (session.disposed || task.signal?.aborted) return Promise.reject(cancelled());
      return new Promise((resolve, reject) => {
        active?.finish(cancelled()); queued?.finish(cancelled());
        const entry = {id: ++serial, query, task, settled: false,
          finish(error, result) {
            if (entry.settled) return;
            entry.settled = true;
            task.signal?.removeEventListener('abort', abort);
            if (error) reject(error); else resolve(result);
          }};
        const abort = () => { entry.finish(cancelled()); if (queued === entry) queued = null; };
        task.signal?.addEventListener('abort', abort, {once: true});
        queued = entry;
        dispatch();
      });
    }};
  const progress = fraction => {
    const entry = queued || active;
    if (entry && !entry.settled) entry.task.set(.75 * fraction);
  };
  const dispatch = () => {
    if (session.disposed || active || !queued) return;
    active = queued; queued = null;
    if (ready) {
      try { worker.postMessage({operation: 'find', id: active.id, query: active.query}); }
      catch (error) { session.dispose(error); }
      return;
    }
    const feed = async () => {
      worker.postMessage({operation: 'begin', kind: 'find', surface, id: active.id, query: active.query});
      let started = performance.now();
      for (let at = 0; at < source.length; at += 65536) {
        if (session.disposed) return;
        worker.postMessage({operation: 'part', text: source.slice(at, at + 65536)});
        if (performance.now() - started >= 4) {
          progress(.25 * Math.min(1, (at + 65536) / source.length));
          await new Promise(resolve => setTimeout(resolve, 0));
          started = performance.now();
        }
      }
      if (!session.disposed) worker.postMessage({operation: 'finish'});
    };
    void feed().catch(error => session.dispose(error));
  };
  worker.onmessage = event => {
    const data = event.data || {};
    if (session.disposed || !active || data.id !== active.id) return;
    if (typeof data.progress === 'number') { progress(data.progress); return; }
    if (data.error) { session.dispose(new Error(data.error)); return; }
    if (data.result.hidden) session.metadata = {hidden: data.result.hidden, kinds: data.result.kinds};
    ready = true;
    active.finish(null, data.result); active = null;
    dispatch();
  };
  worker.onerror = event => session.dispose(new Error(event.message || 'Source worker failed'));
  return session;
}

export async function sourceFindIndex(source, query, surface, memo, task, {parser, createWorker, now} = {}) {
  task.check();
  let session = memo?.worker;
  if (!session || session.disposed || session.source !== source || session.parser !== parser || session.surface !== surface) {
    session?.dispose();
    session = sourceFindSession(source, surface, parser, createWorker);
    if (memo) memo.worker = session;
  }
  try {
    const response = await session.request(query, task);
    task.check();
    const offsets = new Uint32Array(response.hits), hits = [];
    if (surface !== 'source' && !session.visible) {
      const metadata = session.metadata;
      const hiddenOffsets = new Uint32Array(metadata.hidden), hidden = [];
      let started = now();
      for (let at = 0; at < hiddenOffsets.length; at += 3) {
        hidden.push({start: hiddenOffsets[at], end: hiddenOffsets[at + 1], kind: metadata.kinds[hiddenOffsets[at + 2]]});
        if (now() - started >= 8) { await task.yield(.6 + .1 * at / Math.max(1, hiddenOffsets.length)); started = now(); }
      }
      task.check();
      const visible = {source, parser, hidden, get read() {
        const read = _rapierVisibleMarkText(source, hidden);
        Object.defineProperty(visible, 'read', {value: read, enumerable: true});
        return read;
      }};
      session.visible = visible;
      session.metadata = null;
    }
    for (let at = 0; at < offsets.length; at += 2) hits.push({start: offsets[at], end: offsets[at + 1],
      ...(response.shown[at / 2] == null ? {} : {shown: response.shown[at / 2]})});
    const visible = session.visible;
    if (memo && memo.visible !== visible) { memo.visible = visible; memo.spans = null; memo.blocks = new Map(); }
    return {hits, visible, overflow: response.overflow, flexible: response.flexible,
      maps: {projections: new Map(), ordinals: new Map(), shownHits: new Map()}};
  } finally { if (!memo) session.dispose(); }
}
