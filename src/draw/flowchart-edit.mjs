// SPDX-License-Identifier: AGPL-3.0-only
import {editFlowchartLabel as _specEditFlowchartLabel, nextFlowchartId, addFlowchartBox, connectFlowchartBoxes, deleteFlowchartBox, deleteFlowchartEdge, setFlowchartShape, setFlowchartDirection, setFlowchartEdgeLabel, addFlowchartSubgraph, deleteFlowchartSubgraph, renameFlowchartSubgraph, moveFlowchartBoxes} from "../spec/flowchart-edit.mjs";
import {parseFlowchart as _specParseFlowchart} from "../spec/flowchart-parse.mjs";
import {_rapierDrawBuildSVG, _rapierDrawReadRecipeFromSVGText, _rapierDrawShapeBBoxIn} from "./core.mjs";
import {_editLineage, _renderedLayouts, flowchartPlaceLine, lowerFlowchart, normSource, parseFlowchart, rememberFlowchartLayout} from "./flowchart-core.mjs";
import {flowchartSourceFromRecipe, sameFlowchartDrawing} from "./flowchart-raise.mjs";
function moveFlowchartBox(source, id, x, y) {
  const parsed = parseFlowchart(source);
  if (!parsed.ok) return parsed;
  if (!parsed.graph.nodes.some(node => node.id === id) || !Number.isFinite(x) || !Number.isFinite(y)) return {ok: false, code: 'edit_target', reason: 'That box is not in this flowchart.'};
  const found = flowchartPlaceLine(source), places = new Map(found?.places || []), ids = new Set(parsed.graph.nodes.map(node => node.id));
  places.set(id, {x: Math.max(0, Math.min(999999, Math.round(x))), y: Math.max(0, Math.min(999999, Math.round(y)))});
  const line = '%% rapier-at ' + [...places].filter(([name]) => ids.has(name)).map(([name, at]) => name + '=' + at.x + ',' + at.y).join(' ');
  if (found && found.text === line) return {ok: true, source, splice: null};
  let splice;
  if (found) splice = {pos: found.start, removed: found.text, inserted: line};
  else {
    const end = source.replace(/\s+$/, '').length, eol = /\r\n|\n|\r/.exec(source)?.[0] || '\n';
    const last = source.slice(0, end).split(/\r\n|\n|\r/).at(-1), indent = /^[ \t]*/.exec(last)[0];
    splice = {pos: end, removed: '', inserted: eol + indent + line};
  }
  const next = source.slice(0, splice.pos) + splice.inserted + source.slice(splice.pos + splice.removed.length);
  return parseFlowchart(next).ok ? {ok: true, source: next, splice} : {ok: false, code: 'edit_target', reason: 'That box is not in this flowchart.'};
}
function editFlowchartLabel(source, target, value, ...rest) {
  const result = _specEditFlowchartLabel(source, target, value, ...rest);
  if (result.ok && result.source) {
    const baseKey = normSource(source), nextKey = normSource(result.source);
    if (_renderedLayouts.has(baseKey)) {
      _editLineage.set(nextKey, _renderedLayouts.get(baseKey));
    }
  }
  return result;
}
const drawable = (edit, keepLayout = true, keeps = null) => (source, ...args) => {
  const result = edit(source, ...args);
  if (!result.ok || result.splice === null) return result;
  const baseKey = normSource(source), nextKey = normSource(result.source);
  const prior = keepLayout && baseKey ? _renderedLayouts.get(baseKey) : null;
  if (prior) { _renderedLayouts.delete(baseKey); _renderedLayouts.set(baseKey, prior); }
  if (prior && nextKey) _editLineage.set(nextKey, prior);
  const parsed = parseFlowchart(result.source);
  const lowered = lowerFlowchart(parsed.graph, prior ? {prior} : null);
  if (lowered.ok && nextKey) rememberFlowchartLayout(result.source, lowered.recipe, parsed.graph);
  if (lowered.ok && keeps && !keeps(lowered.recipe, ...args)) return {ok: false, code: 'flowchart_place', reason: 'A box cannot stand on another box.'};
  return lowered.ok ? result : {ok: false, code: lowered.code, reason: lowered.reason};
};
const clearOfBoxes = (recipe, id) => {
  const boxes = recipe.shapes.filter(shape => !['line', 'arrow', 'text'].includes(shape.recognized) && shape.geom);
  const box = shape => _rapierDrawShapeBBoxIn(shape, recipe), mine = boxes.find(shape => shape.id === id);
  if (!mine) return true;
  const a = box(mine);
  return boxes.every(shape => shape === mine || (b => a.maxX <= b.minX || b.maxX <= a.minX || a.maxY <= b.minY || b.maxY <= a.minY)(box(shape)));
};
function raiseFlowchart(recipe, options = null) {
  const directions = options?.direction ? [options.direction] : ['TD', 'LR', 'BT', 'RL'];
  let fallback = null;
  for (const direction of directions) {
    const result = flowchartSourceFromRecipe(recipe, direction);
    if (!result.ok) return result;
    const parsed = _specParseFlowchart(result.source);
    if (!parsed.ok) return {ok: false, code: 'flowchart_not_representable'};
    const lowered = lowerFlowchart(parsed.graph);
    if (!lowered.ok) continue;
    const rebuilt = _rapierDrawReadRecipeFromSVGText(_rapierDrawBuildSVG(lowered.recipe));
    if (rebuilt && !fallback && sameFlowchartDrawing(recipe, rebuilt, false)) fallback = {...result, graph: parsed.graph, positionsKept: false};
    if (rebuilt && sameFlowchartDrawing(recipe, rebuilt)) return {...result, graph: parsed.graph, positionsKept: true};
  }
  if (fallback && !options?.direction) {
    let x = 0, y = 0;
    const boxes = new Map(recipe.shapes.filter(shape => !['line','arrow','text'].includes(shape.recognized))
      .map(shape => [shape.id, _rapierDrawShapeBBoxIn(shape, recipe)]));
    for (const shape of recipe.shapes) {
      const a = boxes.get(shape.bind?.start?.to), b = boxes.get(shape.bind?.end?.to);
      if (a && b) { x += b.minX + b.maxX - a.minX - a.maxX; y += b.minY + b.maxY - a.minY - a.maxY; }
    }
    const direction = Math.abs(x) > Math.abs(y) ? x < 0 ? 'RL' : 'LR' : y < 0 ? 'BT' : 'TD';
    if (direction !== fallback.graph.direction) return raiseFlowchart(recipe, {direction});
  }
  return fallback || {ok: false, code: 'flowchart_not_representable'};
}
const flowchartEdits = Object.freeze({addBox: drawable(addFlowchartBox), connect: drawable(connectFlowchartBoxes), deleteBox: drawable(deleteFlowchartBox),
  deleteEdge: drawable(deleteFlowchartEdge), shape: drawable(setFlowchartShape), direction: drawable(setFlowchartDirection, false), edgeLabel: drawable(setFlowchartEdgeLabel),
  addGroup: drawable(addFlowchartSubgraph, false), deleteGroup: drawable(deleteFlowchartSubgraph, false),
  groupLabel: drawable(renameFlowchartSubgraph), moveGroup: drawable(moveFlowchartBoxes, false), move: drawable(moveFlowchartBox, true, clearOfBoxes)});
export {editFlowchartLabel, flowchartEdits, nextFlowchartId, raiseFlowchart};
