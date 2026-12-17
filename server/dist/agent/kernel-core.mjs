// SPDX-License-Identifier: AGPL-3.0-only
import {retiredPosterSplices} from '../spec/html-blocks.mjs';
import {parseWill, willTransition, willOffsetBefore as markerOffsetBefore, willRegionsIn, willTouchesMarker, stripOneTerminator} from './will.mjs';
import { changedReferenceRegion, changedWillFraming } from './references.mjs';
import {retireDeletedImageDefinitions, markdownParser} from '../images/assets.mjs';
import {pairMarkers, pairInkSpans, scanInkMarkers} from '../spec/md-marks.mjs';
import { markdownSourcePositions } from '../spec/md-source.mjs';

export const safeInt = value => Number.isSafeInteger(value) && value >= 0;
export function minimalSplice(before, after) {
  let start = 0, left = before.length, right = after.length;
  while (start < left && start < right && before.charCodeAt(start) === after.charCodeAt(start)) start++;
  if (!safeBoundary(before, start) || !safeBoundary(after, start)) start--;
  while (left > start && right > start && before.charCodeAt(left - 1) === after.charCodeAt(right - 1)) { left--; right--; }
  if (!safeBoundary(before, left) || !safeBoundary(after, right)) { left++; right++; }
  return { pos: start, removed: before.slice(start, left), inserted: after.slice(start, right) };
}
function regionVerdict(will, splice) {
  if (will.faults.length) return { law: 'keep', rule: 'before_faulted', faults: willFaults(will) };
  const start = splice.pos, end = start + splice.removed.length;
  const marker = willTouchesMarker(will, start, end);
  if (marker) return { law: marker.law, rule: 'marker_span_touched', ...(safeInt(marker.index) ? { region: marker.index } : {}) };
  for (const region of willRegionsIn(will, start, end)) {
    if (region.law === 'keep') return { law: 'keep', rule: 'law_violated', region: region.index };
    if (region.law !== 'append') continue;
    if (start < region.start || end > region.end) return { law: 'append', rule: 'law_violated', region: region.index };
    const before = stripOneTerminator(will.text.slice(region.start, region.end));
    const after = will.text.slice(region.start, start) + splice.inserted + will.text.slice(end, region.end);
    if (!stripOneTerminator(after).startsWith(before)) return { law: 'append', rule: 'law_violated', region: region.index };
  }
  return null;
}
export function imageDeletionSplices(before, after, splices, actor = 'human') {
  const images = retireDeletedImageDefinitions(before, after, splices), posters = retiredPosterSplices(before, after, splices, images);
  const rows = posters.length ? [...images, ...posters].sort((a, b) => b.pos - a.pos) : images;
  if (!rows.length || actor !== 'agent') return rows;
  const will = parseWill(after);
  return rows.filter(row => !regionVerdict(will, row));
}
export function inkDeletionSplices(before, after, splices, actor = 'human', markers = null) {
  if (!scanInkMarkers(before).some(marker => marker.mark?.id != null)) {
    const raw = scanInkMarkers(after);
    if (!raw.some((marker, index) => index > 0 && raw[index - 1].end === marker.start)) return [];
  }
  return markerDeletionSplices(before, after, splices, actor, 'ink', markers);
}
export function markerTextOffsets(markers) {
  const offsets = new Map();
  let hidden = 0;
  for (const marker of markers) {
    offsets.set(marker.start, marker.start - hidden);
    hidden += marker.end - marker.start;
    offsets.set(marker.end, marker.end - hidden);
  }
  return offsets;
}
export function semanticMarkers(source, kind) {
  const markers = scanInkMarkers(source);
  if (!markers.length) return markers;
  const positions = markdownSourcePositions(source, markdownParser());
  return markers.filter(marker => !positions.isText(marker.start) && positions.isComment(marker.start, marker.end));
}
export function markerDeletionSplices(before, after, rows, actor, kind, semantic = null) {
  const markersBefore = semantic?.before ?? semanticMarkers(before, kind);
  const previous = pairMarkers(before, kind, markersBefore);
  const beforeOffsets = kind === 'ink' ? markerTextOffsets(markersBefore) : null;
  const hasWords = (run, offsets) => offsets ? offsets.get(run.innerEnd) > offsets.get(run.innerStart) : run.innerEnd > run.innerStart;
  const opened = new Set(), closed = new Set();
  for (const run of previous.runs) if (hasWords(run, beforeOffsets)) { opened.add(run.start); closed.add(run.innerEnd); }
  if (!opened.size) return [];
  const unchanged = (start, end) => {
    const from = markerOffsetBefore(rows, start), last = markerOffsetBefore(rows, end - 1);
    return from >= 0 && last === from + end - 1 - start && before.slice(from, from + end - start) === after.slice(start, end) ? from : -1;
  };
  const markersAfter = semantic?.after ?? semanticMarkers(after, kind);
  const afterOffsets = kind === 'ink' ? markerTextOffsets(markersAfter) : null;
  const current = (kind === 'ink' ? pairInkSpans(after, markersAfter) : pairMarkers(after, kind, markersAfter)).runs;
  const intact = run => opened.has(unchanged(run.start, run.innerStart)) && closed.has(unchanged(run.innerEnd, run.end));
  let groups = current.filter(run => run.mark?.id == null && !hasWords(run, afterOffsets) && intact(run)).map(run => [run]);
  if (previous.arrows?.length) {
    const byId = new Map();
    for (const run of current) if (run.mark.id != null) {
      if (!byId.has(run.mark.id)) byId.set(run.mark.id, []);
      byId.get(run.mark.id).push(run);
    }
    for (const arrow of previous.arrows) {
      if ([arrow.tail, arrow.head].some(run => !hasWords(run, beforeOffsets))) continue;
      const present = byId.get(arrow.id) || [];
      const originals = present.filter(run => intact(run) && [arrow.tail.start, arrow.head.start].includes(unchanged(run.start, run.innerStart)));
      if (originals.length === 2 && originals.every(run => hasWords(run, afterOffsets))) continue;
      if (present.length === 2 && present[0].mark.kind !== present[1].mark.kind && present.every(run => hasWords(run, afterOffsets))) continue;
      if (present.length <= 2 && new Set(present.map(run => run.mark.kind)).size === present.length) groups.push(present);
      else if (originals.length) groups.push(originals);
    }
  }
  const markers = run => [{ start: run.start, end: run.innerStart }, { start: run.innerEnd, end: run.end }];
  if (groups.length && actor === 'agent') {
    const will = parseWill(after);
    groups = groups.filter(group => group.every(run => markers(run).every(marker => !regionVerdict(will,
      { pos: marker.start, removed: after.slice(marker.start, marker.end), inserted: '' }))));
  }
  return groups.flat().flatMap(markers).sort((a, b) => b.start - a.start)
    .map(marker => ({ pos: marker.start, removed: after.slice(marker.start, marker.end), inserted: '' }));
}
export function enforceWillReferences(beforeText, afterText, {before = parseWill(beforeText), after = parseWill(afterText),
  restored = new Map(), bodyOnly = false, referenceCheck} = {}) {
  const regions = [];
  for (const region of before.regions) {
    if (region.law === 'edit') continue;
    const was = beforeText.slice(region.start, region.end), following = after.regions[region.index];
    if (!following) return {law: region.law, rule: 'law_violated', region: region.index, ...lawBounds(region)};
    if (restored.has(region.index)) {
      const content = region.start + stripOneTerminator(was).length;
      let from = region.start;
      for (const row of restored.get(region.index).toSorted((a, b) => a.pos - b.pos)) {
        if (row.pos > from) regions.push({...region, start: from, end: row.pos, retained: true});
        from = Math.max(from, row.pos + row.removed.length);
      }
      if (from < content) regions.push({...region, start: from, end: content, retained: true});
      continue;
    }
    const length = region.law === 'append' ? stripOneTerminator(was).length : was.length;
    if (length) regions.push({...region, end: region.start + length});
  }
  if (!regions.length) return null;
  let index;
  try { index = referenceCheck ? referenceCheck(beforeText, afterText, regions)
    : changedReferenceRegion(beforeText, afterText, regions, undefined, bodyOnly); }
  catch (_) { return {law: regions[0].law, rule: 'law_violated', region: regions[0].index, ...lawBounds(before.regions[regions[0].index])}; }
  const region = regions.find(row => row.index === index);
  return region ? {law: region.law, rule: 'law_violated', region: region.index, ...lawBounds(before.regions[region.index])} : null;
}
const lawBounds = region => ({start: region.start, end: region.end});
const willFaults = will => will.faults.slice(0, 4).map(fault => ({ mode: fault.mode, line: fault.line }));
export function enforceWill(beforeText, afterText, splices, {docKind = 'markdown', actor = 'agent', restores = null, referenceCheck, markerSplices = splices} = {}) {
  if (actor !== 'agent' || docKind !== 'markdown') return null;
  const restored = new Map();
  const refusal = willTransition(beforeText, afterText, splices, markerSplices, {restores, restored});
  if (refusal) return refusal;
  const before = parseWill(beforeText), after = parseWill(afterText);
  if (!before.present && !after.present) return null;
  let framed;
  try { framed = changedWillFraming(beforeText, afterText, before.regions, after.regions); }
  catch (_) { framed = before.regions.find(region => region.law !== 'edit')?.index ?? null; }
  if (framed != null) return { law: before.regions[framed].law, rule: 'law_violated', region: framed, ...lawBounds(before.regions[framed]) };
  return enforceWillReferences(beforeText, afterText, {before, after, restored, referenceCheck});
}
export function safeBoundary(text, offset) {
  return safeInt(offset) && offset <= text.length && !(offset > 0 && offset < text.length &&
    (text.charCodeAt(offset - 1) & 0xfc00) === 0xd800 && (text.charCodeAt(offset) & 0xfc00) === 0xdc00);
}
