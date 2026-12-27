import {validateInput, agentInputSchema, withoutNulls} from './validate-input.mjs';
import {VISUAL_LIMITS} from './visual.mjs';
import {FIND_KINDS} from './structure-request.mjs';
import {PREFERENCE_DEFINITIONS} from '../shell/preferences.mjs';
import {EDITOR_LIMITS, EDITOR_ACTIONS, EDITOR_PLUGINS, EDITOR_COPY_FORMATS, PREFERENCE_SCHEMAS} from './editor.mjs';
import {MAX_TEXT_BYTES} from '../kit/limits.mjs';
import {HUMAN_MESSAGE_CODE_POINTS, count as messageCount, clipHumanMessage} from './human-message.mjs';
import {openaiToolMeta} from './openai-host.mjs';
import {QUALITY, qualityOf, EFFORT, STILL_EFFORT, SLOW_WORDS, ADVANCED} from '../jxl/choices.mjs';
import {WATERCOLOR_CONTROLS, buildWatercolorControls, watercolorControls, RAPIER_WATERCOLOR_LOCKED_ACTS} from './controls.mjs';

export {HUMAN_MESSAGE_CODE_POINTS, clipHumanMessage};
export {WATERCOLOR_CONTROLS, buildWatercolorControls, watercolorControls, RAPIER_WATERCOLOR_LOCKED_ACTS};
export {MAX_TEXT_BYTES, validateInput, withoutNulls};

export const MAX_EXPORT_BYTES = 16 * 1024 * 1024;
export const MAX_FILENAME_CHARS = 256;
export const UI_RESOURCE = 'ui://rapier/editor';
export const GUIDE_TOPICS = Object.freeze(['overview', 'draw', 'water', 'blocks']);

const string = (maxLength = 256, description) => ({type: 'string', maxLength, ...(description ? {description} : {})});
const integer = (minimum = 0, maximum = Number.MAX_SAFE_INTEGER) => ({type: 'integer', minimum, ...(maximum === Number.MAX_SAFE_INTEGER ? {} : {maximum})});
const object = (properties = {}, required = []) => ({type: 'object', properties, ...(required.length ? {required} : {}), additionalProperties: false});
const present = key => ({required: [key]});
const lacking = keys => ({type: 'object', propertyNames: {not: {enum: keys}}});
const text = string(MAX_TEXT_BYTES), flag = {type: 'boolean'};
const noteRef = {...string(160), minLength: 1};

const editText = string(262144);
const ref = string(128);
const act_id = string(256);
const operationId = {...string(128), minLength: 1};
const turn_id = {...string(160), minLength: 1, pattern: '\\S'};
const opInteger = (minimum, maximum) => ({type: 'integer', minimum, maximum});
const opObject = (properties = {}, required = []) => ({type: 'object', properties, required, additionalProperties: false});
const opPresent = key => ({properties: {[key]: {}}, required: [key]});
const authoredObject = (properties, required = []) => ({...opObject(properties, required), 'x-rapier-strict': true});
const preferenceValue = {type: ['string', 'boolean'], maxLength: EDITOR_LIMITS.preferenceChars};
const preferenceNames = Object.keys(PREFERENCE_SCHEMAS);
const preferenceSnapshot = opObject(PREFERENCE_SCHEMAS, preferenceNames);
const editorView = {type: 'string', enum: ['formatted', 'source', 'notes']};
export const SET_VIEW_SCHEMA = opObject({view: editorView}, ['view']);
export const SET_PREFERENCES_SCHEMA = {...opObject({preference: {type: 'string', enum: preferenceNames.filter(name => PREFERENCE_DEFINITIONS[name].agent !== false)}, value: preferenceValue}, ['preference', 'value']),
  oneOf: preferenceNames.filter(name => PREFERENCE_DEFINITIONS[name].agent !== false).map(name => ({properties: {preference: {type: 'string', const: name}, value: PREFERENCE_SCHEMAS[name]}}))};
const editorPassage = {
  text: {...string(EDITOR_LIMITS.textChars, 'Exactly one of text or context_handle.'), minLength: 1},
  context_handle: {...string(128, 'Inspected passage, at most 4,096 characters.'), minLength: 1}};
const passageChoice = {oneOf: [{...opPresent('text'), not: opPresent('context_handle')}, {...opPresent('context_handle'), not: opPresent('text')}]};
export const READ_ALOUD_SCHEMA = {...authoredObject(editorPassage), ...passageChoice};
export const COPY_SCHEMA = {...authoredObject({...editorPassage,
  format: {type: 'string', enum: EDITOR_COPY_FORMATS, description: 'complete requires context_handle and carries embedded resources.'}}), ...passageChoice, allOf: [{if: {properties: {format: {type: 'string', const: 'complete'}}, required: ['format']}, then: opPresent('context_handle')}]};
export const OPEN_FILE_SCHEMA = authoredObject();
export const INSTALL_PLUGIN_SCHEMA = authoredObject({plugin: {type: 'string', enum: EDITOR_PLUGINS,
  description: 'Named built-in only. See guide topic device.'}}, ['plugin']);
const receiptStatus = {type: 'string', enum: ['applied', 'waiting', 'done', 'declined', 'unavailable']};
const editorReceipt = opObject({id: ref, status: receiptStatus,
  preference: {type: 'string', enum: preferenceNames}, action: {type: 'string', enum: EDITOR_ACTIONS}, value: preferenceValue,
  previous: preferenceValue, superseded: {type: 'boolean'}, current: preferenceValue, reason: string(96)}, ['status']);
const kinds = {type: 'string', enum: ['markdown', 'text', 'code']};
const ids = {type: 'array', items: ref, minItems: 1, maxItems: 128, uniqueItems: true};
const cursor = string(128);
const within = string(128);
const editBatch = opObject({edits: {type: 'array', minItems: 1, maxItems: 16, items: opObject({
  context_handle: ref, text: editText, placement: {type: 'string', enum: ['replace', 'before', 'after']}}, ['context_handle', 'text'])},
  label: string(120), note: string(240), turn_id}, ['edits']);
const EXPORT_FORMATS = ['markdown', 'html', 'txt', 'page', 'docx', 'pdf', 'svg'];
const document = string(128);
export const RESULT_SCHEMA = {type: 'object', properties: {outcome: {type: 'string'}, reason: {type: 'string'}}, additionalProperties: true};
const rows = item => ({type: 'array', items: item});
const drawingId = {...string(64), minLength: 1, pattern: '^[A-Za-z0-9_-]+$'};
const shapeIds = {...ids, items: drawingId};
const drawingNumber = (minimum, maximum) => ({type: ['number', 'null'], minimum, maximum});
const drawingChoice = values => ({type: ['string', 'null'], enum: [...values, null]});
const drawingFlag = {type: ['boolean', 'null']};
const drawingEffect = {type: ['object', 'null'], additionalProperties: true};
const drawingLook = {
  effect: drawingEffect,
  brush: {...string(24), type: ['string', 'null']},
  pen: drawingChoice(['ink', 'writing', 'fine']),
  style: {...string(16), type: ['string', 'null']},
  ink: {type: ['string', 'null'], maxLength: 16},
  border: {type: ['string', 'null'], maxLength: 16},
  dash: drawingChoice(['dashed', 'dotted']),
  nib: {type: ['integer', 'null'], minimum: 2, maximum: 24},
  smooth: {type: ['integer', 'null'], minimum: 0, maximum: 100},
  textFont: {type: ['string', 'null'], maxLength: 64},
  textSize: drawingNumber(6, 512), textBold: drawingFlag, textItalic: drawingFlag, textUnderline: drawingFlag,
  lineHeight: drawingNumber(1, 2.5), letterSpacing: drawingNumber(-.2, .6), wordSpacing: drawingNumber(-.2, 1),
  textCase: drawingChoice(['upper', 'lower', 'small']), textKern: drawingFlag,
  textFigures: drawingChoice(['oldstyle', 'lining', 'tabular']), textWrap: drawingChoice(['balance']),
  labelWidth: drawingNumber(6, 65536), labelIn: drawingFlag, labelPos: drawingNumber(0, 1),
  labelAlign: drawingChoice(['start', 'middle', 'end']), labelVAlign: drawingChoice(['top', 'middle', 'bottom']),
  step: {type: ['integer', 'null'], minimum: 1, maximum: 99},
  opacity: drawingNumber(.05, 1), textEffect: drawingChoice(['pressed', 'garden']),
  textEffectSeed: {type: ['integer', 'null'], minimum: 0, maximum: 2147483647},
  effectFlower: {type: ['string', 'null'], pattern: '^#[0-9a-fA-F]{6}$'}, effectStem: {type: ['string', 'null'], pattern: '^#[0-9a-fA-F]{6}$'},
};
const drawingPoint = {type: 'array', minItems: 2, maxItems: 2, items: {type: 'number', minimum: -65536, maximum: 65536}};
const drawingGeometry = authoredObject({
  ...Object.fromEntries(['cx', 'cy', 'w', 'h', 'r', 'rx', 'ry', 'x1', 'y1', 'x2', 'y2'].map(key => [key, drawingNumber(-65536, 65536)])),
  rot: drawingNumber(-65536, 65536), a0: drawingNumber(-65536, 65536), a1: drawingNumber(-65536, 65536),
  inner: drawingNumber(.15, .75), points: {type: ['integer', 'null'], enum: [5, 6, null]},
  p: {type: ['array', 'null'], maxItems: 2048, items: drawingPoint},
});
const drawingProperties = authoredObject({...drawingLook,
  label: {type: ['string', 'null'], maxLength: 4096},
  headStart: drawingChoice(['none', 'arrow', 'triangle', 'dot', 'diamond', 'bar']), headEnd: drawingChoice(['none', 'arrow', 'triangle', 'dot', 'diamond', 'bar']),
  route: drawingChoice(['straight', 'curved', 'elbow', 'auto']), bend: drawingNumber(-65536, 65536),
  curveT: drawingNumber(-65536, 65536), elbow: drawingNumber(0, 1), angle: drawingFlag, len: drawingFlag,
  inner: drawingNumber(.15, .75), corner: {...drawingNumber(0, .5), exclusiveMinimum: 0}, flat: drawingFlag, geom: drawingGeometry,
});
const drawingAnchor = {...authoredObject({to: drawingId, ax: {type: 'number', minimum: 0, maximum: 1}, ay: {type: 'number', minimum: 0, maximum: 1}}, ['to', 'ax', 'ay']), type: ['object', 'null']};
const drawingOperations = {type: 'array', maxItems: 64, items: authoredObject({
  type: {type: 'string', enum: ['create', 'move', 'resize', 'rotate', 'set_look', 'set_label', 'set_step', 'connect', 'properties', 'group', 'ungroup', 'lock', 'unlock', 'unlockAll', 'delete', 'front', 'back', 'forward', 'backward', 'duplicate', 'align', 'distribute', 'flip', 'clean', 'unclean']},
  ...drawingLook, label: {type: 'string', maxLength: 4096},
  ids: {...shapeIds, minItems: 0}, group: drawingId,
  figures: {type: 'array', minItems: 1, maxItems: 128, items: {type: 'object', additionalProperties: true}},
  direction: {type: 'string', enum: ['down', 'across', 'up', 'back']},
  dx: {type: 'number', minimum: -65536, maximum: 65536}, dy: {type: 'number', minimum: -65536, maximum: 65536},
  width: {type: 'number', exclusiveMinimum: 0, maximum: 65536}, height: {type: 'number', exclusiveMinimum: 0, maximum: 65536},
  anchor: authoredObject({x: {type: 'number', enum: [0, .5, 1]}, y: {type: 'number', enum: [0, .5, 1]}}, ['x', 'y']), local: {type: 'boolean'},
  angle: {type: 'number', minimum: -65536, maximum: 65536}, pivot: drawingPoint,
  start: drawingAnchor, end: drawingAnchor,
  properties: drawingProperties,
  newIds: {...ids, items: drawingId},
  alignment: {type: 'string', enum: ['left', 'center', 'right', 'top', 'middle', 'bottom']}, axis: {type: 'string', enum: ['x', 'y']},
}, ['type'])};
const record = {type: 'object', additionalProperties: true};
const drawFigures = {type: 'array', maxItems: 128, items: record};
const dial = (type, extra = {}) => ({type, ...extra});
const drawDials = opObject({background: dial(['object', 'null'], {additionalProperties: true}),
  paper: dial(['string', 'null'], {enum: ['white', 'black', null]}),
  effect: drawingEffect,
  canvas: opObject({w: {type: 'number', minimum: 1, maximum: 65536}, h: {type: 'number', minimum: 1, maximum: 65536}}, ['w', 'h']),
  frame: {...opObject({x: {type: 'number', minimum: -65536, maximum: 65536}, y: {type: 'number', minimum: -65536, maximum: 65536}, w: {type: 'number', minimum: 1, maximum: 65536}, h: {type: 'number', minimum: 1, maximum: 65536}}, ['x', 'y', 'w', 'h']), type: ['object', 'null']},
  crop: dial(['boolean', 'null']),
  light: {type: 'number'}, smooth: opInteger(0, 100), nib: opInteger(2, 24)});
const drawShapesPatch = opObject({set: drawDials, add: {type: 'array', maxItems: 128, items: record}, replace: {type: 'array', maxItems: 128, items: record}, remove: {...ids, items: drawingId}});
const svgValueMap = (names, numeric = false) => ({type: 'object', minProperties: 1, maxProperties: 64,
  propertyNames: names ? {type: 'string', enum: names} : {type: 'string', pattern: '^[A-Za-z_][A-Za-z0-9_.:-]*$'},
  additionalProperties: {type: numeric ? ['string', 'number', 'null'] : ['string', 'null'], maxLength: 16384}});
const node_edits = {type: 'array', minItems: 1, maxItems: 128, items: authoredObject({
  id: {type: 'string', maxLength: 1024, pattern: '^svg:0(?:\\.[0-9]+)*$'},
  text: string(16384),
  attributes: svgValueMap(null),
  style: svgValueMap(['alignment-baseline', 'baseline-shift', 'clip-path', 'clip-rule', 'color', 'color-interpolation', 'color-interpolation-filters', 'direction', 'display', 'dominant-baseline', 'fill', 'fill-opacity', 'fill-rule', 'filter', 'flood-color', 'flood-opacity', 'font-family', 'font-size', 'font-size-adjust', 'font-stretch', 'font-style', 'font-variant', 'font-weight', 'image-rendering', 'letter-spacing', 'lighting-color', 'marker-start', 'marker-mid', 'marker-end', 'mask', 'opacity', 'overflow', 'paint-order', 'pointer-events', 'shape-rendering', 'stop-color', 'stop-opacity', 'stroke', 'stroke-dasharray', 'stroke-dashoffset', 'stroke-linecap', 'stroke-linejoin', 'stroke-miterlimit', 'stroke-opacity', 'stroke-width', 'text-anchor', 'text-decoration', 'text-rendering', 'transform', 'transform-box', 'transform-origin', 'unicode-bidi', 'vector-effect', 'visibility', 'white-space', 'word-spacing', 'writing-mode']),
  geometry: svgValueMap(['x', 'y', 'x1', 'y1', 'x2', 'y2', 'cx', 'cy', 'r', 'rx', 'ry', 'fx', 'fy', 'fr', 'width', 'height', 'dx', 'dy', 'd', 'points', 'pathLength', 'transform', 'viewBox', 'preserveAspectRatio', 'rotate', 'textLength', 'lengthAdjust', 'startOffset', 'offset', 'refX', 'refY', 'markerWidth', 'markerHeight', 'orient', 'gradientTransform', 'patternTransform'], true),
}, ['id'])};
const drawAlt = {...string(240), minLength: 1};
const noteReminder = {...opObject({at: opInteger(1, 8640000000000000),
  repeat: {type: 'string', enum: ['daily', 'weekly', 'monthly', 'yearly', 'weekdays', 'custom']},
  every: opInteger(1, 2147483647), unit: {type: 'string', enum: ['days', 'weeks', 'months', 'years']},
  snoozeMinutes: opInteger(1, 2147483647)}, ['at']), type: ['object', 'null']};
export const noteFields = {pinned: flag, colour: {type: 'string', enum: ['', 'red', 'orange', 'yellow', 'green', 'teal', 'blue', 'purple', 'pink', 'brown']},
  section: string(48),
  tags: {type: 'array', items: string(128), maxItems: 64},
  archived: flag, trashed: flag, reminder: noteReminder};
const EFFECT_CLASSES = Object.freeze({read: 'read', view: 'write', write: 'write', create: 'write', durable: 'sensitive-write', destructive: 'sensitive-write'});
function conciseInput(schema) {
  if (!schema || typeof schema !== 'object') return schema;
  const value = {...schema};
  delete value.description;
  if (value.required?.length === 0) delete value.required;
  for (const key of ['properties', '$defs']) if (schema[key]) value[key] = Object.fromEntries(Object.entries(schema[key]).map(([name, child]) => [name, conciseInput(child)]));
  for (const key of ['oneOf', 'anyOf', 'allOf']) if (schema[key]) value[key] = schema[key].map(conciseInput);
  for (const key of ['items', 'additionalProperties', 'propertyNames', 'not', 'if', 'then', 'else']) if (schema[key] && typeof schema[key] === 'object') value[key] = conciseInput(schema[key]);
  return value;
}
const _tool = (name, title, description, effect, inputSchema = opObject()) => {
  if (!Object.hasOwn(EFFECT_CLASSES, effect)) throw new Error('Undeclared tool effect');
  return Object.freeze({name, title, description, effect, class: EFFECT_CLASSES[effect], inputSchema: conciseInput(inputSchema),
    outputSchema: RESULT_SCHEMA});
};
const agentName = string(64);
const documentTool = (name, title, description, effect, inputSchema = opObject()) =>
  _tool(name, title, description, effect, agentInputSchema({...inputSchema, properties: {...inputSchema.properties, agent: agentName, operation_id: operationId}}));
const tag = value => ({type: 'string', const: value});
const target = (kind, properties = {}, required = []) => opObject({kind: tag(kind), ...properties}, ['kind', ...required]);
const actTarget = {oneOf: [target('act', {act_id}, ['act_id']), target('turn', {turn_id}, ['turn_id'])]};
const range = {start: opInteger(0, MAX_TEXT_BYTES), end: opInteger(0, MAX_TEXT_BYTES)};
const locator = {ref, context_handle: ref, ...range};
const readTarget = {oneOf: [target('source', locator), target('drawing', {...locator, objectId: drawingId}), target('svg', locator),
  {...target('comparison', {context_handle: ref, change_id: ref}), oneOf: [{...opPresent('context_handle'), not: opPresent('change_id')}, {...opPresent('change_id'), not: opPresent('context_handle')}]}, target('return', {return_id: ref, start: range.start}, ['return_id'])]};
const foreground = opObject({binding: string(256), generation: opInteger(0, Number.MAX_SAFE_INTEGER)}, ['binding', 'generation']);
export const KERNEL_OPERATIONS = Object.freeze([
  documentTool('editor.set_view', 'Set the editor view', 'Request formatted, source or Notes view. Later human navigation wins. Inspect the presentation receipt.', 'view', SET_VIEW_SCHEMA),
  documentTool('editor.set_preferences', 'Set a device preference', 'Change one permitted device preference. Returns previous/current values and supersession. Human-only controls are excluded.', 'write', SET_PREFERENCES_SCHEMA),
  documentTool('editor.read_aloud', 'Read a passage aloud', 'Start supported device speech. Inspect its actual completion or activation requirement.', 'view', READ_ALOUD_SCHEMA),
  documentTool('editor.copy', 'Copy a passage', 'Replace the device clipboard when supported. Complete excerpts require an inspected handle.', 'write', COPY_SCHEMA),
  documentTool('editor.open_file', 'Choose a device file', 'Ask the person to select a local file. A done receipt confirms the picker request, not import or save.', 'destructive', OPEN_FILE_SCHEMA),
  documentTool('editor.record_audio', 'Ask for a recording', 'Ask the person to record audio into the open note. They confirm, then use the recorder. A done receipt confirms the recorder opened, not that anything was recorded or kept.', 'create', authoredObject()),
  documentTool('editor.add_attachment', 'Ask for an attachment', 'Ask the person to choose files to attach to the open note. They confirm, then choose. A done receipt confirms the picker request, not that anything was attached.', 'create', authoredObject()),
  documentTool('editor.install_plugin', 'Install a built-in plugin', 'Install one supported built-in plugin from verified resources.', 'create', INSTALL_PLUGIN_SCHEMA),
  documentTool('document.inspect_visual', 'Inspect rendered pixels', 'Read a revision-bound PNG from an actual settled editor, or an unavailable/stale result. Grants no edit authority.', 'read', opObject({expectedRevision: opInteger(0, Number.MAX_SAFE_INTEGER), scope: {type: 'string', enum: ['viewport', 'page', 'focus', 'selection']}}, ['expectedRevision'])),
  documentTool('comments.read', 'Read anchored discussions', 'Read threads, exact messages, status and anchor currentness.', 'read', opObject({status: {type: 'string', enum: ['open', 'resolved', 'all']}, thread_id: ref, cursor})),
  documentTool('comments.write', 'Discuss inspected work', 'Create, reply to, resolve or reopen an anchored discussion. Changes document data. Sends no external message.', 'write', {...opObject({action: {type: 'string', enum: ['create', 'reply', 'resolve', 'reopen']}, thread_id: ref, text: string(4096), context_handle: ref, anchor: {type: 'string', enum: ['document', 'text', 'image', 'drawing']}, object_id: drawingId, recipient: string(64), turn_id, label: string(120)}, ['action']),
    oneOf: [{properties: {action: {type: 'string', const: 'create'}, text: {}}, required: ['text'], not: opPresent('thread_id')}, {properties: {action: {type: 'string', const: 'reply'}, thread_id: {}, text: {}}, required: ['thread_id', 'text'], not: {anyOf: ['context_handle', 'anchor', 'object_id'].map(opPresent)}}, {properties: {action: {type: 'string', enum: ['resolve', 'reopen']}, thread_id: {}}, required: ['thread_id'], not: {anyOf: ['text', 'recipient', 'context_handle', 'anchor', 'object_id'].map(opPresent)}}]}),
  documentTool('document.observe', 'Observe current work', 'Immediate human-first state: identity, foreground work, changes and pending receipts. Optional facets have bounded coverage. Omitted data has a read route.', 'read', opObject({since: cursor, facets: {type: 'array', items: {type: 'string', enum: ['changes', 'receipts', 'capabilities', 'structure', 'drawing', 'comments', 'comparison', 'history', 'returns', 'brief', 'images', 'layout', 'paint']}, uniqueItems: true}, budget_bytes: {...opInteger(2048, 12288), default: 6144}})),
  documentTool('document.outline', 'Map document structure', 'Bounded headings or code declarations with temporary read refs. Refs locate content. They do not authorize edits.', 'read', opObject({within, cursor, limit: opInteger(1, Number.MAX_SAFE_INTEGER)})),
  documentTool('document.read', 'Read exact content', 'Inspect source, native drawing, imported SVG, comparison or returned text. Only fully disclosed content grants its typed authority. Follow continuations.', 'read', {...opObject({target: readTarget, cursor, limit: opInteger(256, Number.MAX_SAFE_INTEGER),
    paintSample: authoredObject({objectId: drawingId, point: {type: 'array', minItems: 2, maxItems: 2, items: {type: 'number', minimum: -1000000, maximum: 1000000}}}, ['objectId', 'point'])}),
    oneOf: [{...opPresent('target'), not: opPresent('cursor')}, {...opPresent('cursor'), not: opPresent('target')}]}),
  documentTool('document.find', 'Find source or differences', 'Search an explicit source or comparison scope. Exact disclosed source matches may already carry edit handles. Previews do not.', 'read', opObject({query: string(512), scope: {type: 'string', enum: ['source', 'comparison']}, case_sensitive: flag, within, cursor, limit: opInteger(1, Number.MAX_SAFE_INTEGER), kind: {type: 'string', enum: [...FIND_KINDS.code, ...FIND_KINDS.markdown]}}, ['query', 'scope'])),
  documentTool('document.edit', 'Edit inspected text', 'Apply inspected edits immediately and atomically as one act. Returned insertion handles exclude unchanged edges.', 'write', editBatch),
  documentTool('document.undo', 'Undo an act', 'Reverse a specific act or turn through retained history while preserving later work.', 'write', opObject({target: actTarget}, ['target'])),
  documentTool('comparison.present', 'Present a comparison', 'Show an alternative or retained act/turn, or close the comparison. Presentation leaves source unchanged.', 'write', {...opObject({action: {type: 'string', enum: ['open', 'show', 'close']}, text, name: string(256), target: actTarget, compare_id: ref}, ['action']),
    oneOf: [{properties: {action: {type: 'string', const: 'open'}, text: {}}, required: ['text'], not: {anyOf: ['target', 'compare_id'].map(opPresent)}}, {properties: {action: {type: 'string', const: 'show'}, target: {}}, required: ['target'], not: {anyOf: ['text', 'name', 'compare_id'].map(opPresent)}}, {properties: {action: {type: 'string', const: 'close'}}, not: {anyOf: ['text', 'name', 'target'].map(opPresent)}}]}),
  documentTool('document.replace', 'Replace the working document', 'Broad replacement guarded by current identity and revision. Keeps document identity and history. Returns its act. Use edit for passage changes.', 'destructive', opObject({text, filename: string(MAX_FILENAME_CHARS), docKind: kinds, expected_document_id: string(256), expected_revision: opInteger(0, Number.MAX_SAFE_INTEGER), turn_id, label: string(120)}, ['text', 'expected_document_id', 'expected_revision'])),
  documentTool('editor.reveal', 'Reveal inspected work', 'Request a quiet reveal of an inspected passage, drawing or comparison difference. Inspect actual or pending presentation.', 'view', opObject({context_handle: ref}, ['context_handle'])),
  documentTool('editor.point', 'Point to inspected work', 'Temporary shared pointer, possibly requesting reveal. Later human navigation wins. Receipt says shown/deferred/expired.', 'view', opObject({target: {oneOf: [target('source', {context_handle: ref}, ['context_handle']), target('act', {act_id}, ['act_id']), target('comparison', {change_id: ref}, ['change_id'])]}, words: {...string(160), minLength: 1, pattern: '\\S'}, lifetime: {...opInteger(1, 30), default: 6}}, ['target', 'words'])),
  documentTool('document.create_return', 'Create a return channel', 'Create one expiring one-use channel for an independently edited page. Does not export, overwrite source or grant ongoing access.', 'create'),
  documentTool('document.wait_for_user', 'Wait for the person', 'One bounded wait for message, selection or retained return. Not an ongoing subscription or a wake after this turn.', 'view', opObject({mode: {type: 'string', enum: ['selection', 'message']}, after_return_id: ref, timeout_ms: {...opInteger(1000, 120000), default: 20000}})),
  documentTool('document.save', 'Save to the bound destination', 'Save the current document and report the actual destination and verified revision. Hosted storage is not a device or attachment save.', 'durable', opObject({expected_revision: opInteger(0, Number.MAX_SAFE_INTEGER)})),
  documentTool('document.export', 'Export an independent file', 'Create Markdown, offline editor HTML, text, rendered page, Word or PDF. Word/PDF need an editor. MCP returns resource_link.uri for download or optional resources/read retrieval.', 'create', {...opObject({format: {type: 'string', enum: EXPORT_FORMATS}, compare_id: {...ref, minLength: 1}}, ['format']),
    oneOf: [{properties: {format: {type: 'string', const: 'html'}}}, {properties: {format: {type: 'string', enum: EXPORT_FORMATS.filter(value => value !== 'html')}}, not: opPresent('compare_id')}]}),
  documentTool('document.draw', 'Create or edit native drawing', 'One native vector/paint act. Create needs alt: omit context_handle to append, or inspect a nonempty block to insert after it. shapes patches require an existing drawing read. Water uses paint figures with mode water and path-point geometry, not figure x/y/w/h. See drawing/paint guides. Accepted material work is not committed or presented.', 'write', opObject({target: {oneOf: [target('create', {context_handle: ref}), target('edit', {recipe_handle: ref}, ['recipe_handle'])]},
    presentation: opObject({open: flag, replay: flag}), recipe: record, figures: drawFigures,
    direction: {type: 'string', enum: ['down', 'across', 'up', 'back']}, shapes: drawShapesPatch, operations: drawingOperations, alt: drawAlt, label: string(120), turn_id}, ['target'])),
  documentTool('svg.edit', 'Edit imported SVG', 'Change inspected foreign-tree nodes while preserving untouched bytes, definitions and safe references. Requires the complete SVG read handle.', 'write', opObject({svg_handle: ref, node_edits, alt: drawAlt, label: string(120), turn_id}, ['svg_handle', 'node_edits'])),
  documentTool('notes.find', 'Find notes', 'Search the configured Notes store and return owner-issued NoteRefs, custody and completeness. Locked/unavailable is not an empty library.', 'read', opObject({query: string(2048), cursor, limit: opInteger(1, Number.MAX_SAFE_INTEGER)})),
  documentTool('notes.read', 'Read a note version', 'Read exact version-consistent note text and current control fields. Only a whole current read establishes this caller’s private source/controls update base. Partial and historical reads do not.', 'read', opObject({note_ref: noteRef, version: opInteger(1, Number.MAX_SAFE_INTEGER), cursor, start: range.start, limit: opInteger(256, Number.MAX_SAFE_INTEGER)}, ['note_ref'])),
  documentTool('notes.open', 'Open the original note', 'Open an original note in its local editor with foreground guards. Preserves identity/history/custody. Never grants document access or enrolls a store.', 'view', opObject({note_ref: noteRef, expected_foreground: foreground}, ['note_ref', 'expected_foreground'])),
  documentTool('notes.write', 'Create or update a note', 'Create or directly update a note. Existing targets require a complete current read. Conflicts leave the note unchanged.', 'write', opObject({target: {oneOf: [target('create'), target('note', {note_ref: noteRef}, ['note_ref'])]}, text, title: string(200), turn_id, label: string(120)}, ['target', 'text'])),
  documentTool('notes.set', 'Set note controls', 'Change allowed note controls after a whole current notes.read. Freshness is checked under the Notes lease. The source revision remains its digest. The retained Notes act owns selective Undo where authorized. Skills and permanent deletion remain human-only. Reminders are device-owned.', 'write', opObject({note_ref: noteRef, ...noteFields, turn_id, label: string(120)}, ['note_ref'])),
  documentTool('notes.history', 'List retained note versions', 'List retained version metadata with completeness. Use notes.read to inspect bytes. Listing does not restore them.', 'read', opObject({note_ref: noteRef, cursor, limit: opInteger(1, Number.MAX_SAFE_INTEGER)}, ['note_ref'])),
  documentTool('notes.sync', 'Sync configured Notes', 'Keep the open document in the connected Notes library, or run the page Notes sync. Never sign in or enroll implicitly.', 'write', opObject({action: {type: 'string', const: 'now'}}, ['action'])),
]);

const editorKey = string(512);
const opRevision = opInteger(0, Number.MAX_SAFE_INTEGER);
const canonicalSplice = opObject({pos: opInteger(0, MAX_TEXT_BYTES), removed: text, inserted: text}, ['pos', 'removed', 'inserted']);
const metadataPair = value => opObject({before: value, after: value}, ['before', 'after']);
const authoredPlacement = opObject({basis: {...rows(string(256)), uniqueItems: true}, source: {type: 'string', pattern: '^[a-f0-9]{64}$'},
  splices: {...rows(canonicalSplice), maxItems: 64}}, ['basis', 'source', 'splices']);
const canonicalAct = opObject({authored: authoredPlacement, id: string(256), baseRevision: opRevision, revision: opRevision,
  author: opObject({kind: {type: 'string', enum: ['human', 'agent', 'system']}, id: string(160), name: string(120)}, ['kind', 'id']),
  operation: string(96), createdAt: {...opRevision, type: ['integer', 'null']}, label: {type: ['string', 'null'], maxLength: 120},
  affectedBlockIds: rows(opRevision), turnId: string(160),
  sourceTransactionId: {type: ['string', 'null'], maxLength: 256}, sourceTransactionIds: {...rows(string(256)), maxItems: 1024, uniqueItems: true},
  reverts: string(256), reapplies: string(256), splices: {...rows(canonicalSplice), maxItems: 64},
  metadata: {...opObject({filename: metadataPair(string(512)), docKind: metadataPair(kinds)}), minProperties: 1}},
  ['id', 'baseRevision', 'revision', 'author', 'operation', 'createdAt', 'splices']);
const sourceRange = {...opObject({start: opInteger(0, MAX_TEXT_BYTES), end: opInteger(0, MAX_TEXT_BYTES), objectId: drawingId}, ['start', 'end']), type: ['object', 'null']};
const visualFact = opObject({documentId: string(256), revision: opRevision, scope: {type: 'string', enum: ['viewport', 'page', 'focus', 'selection']}, drawing: record, outcome: {type: 'string', enum: ['ok', 'refused']}, reason: string(128), sourceRange,
  image: opObject({mimeType: {const: 'image/png', type: 'string'}, data: string(Math.ceil(VISUAL_LIMITS.imageBytes / 3) * 4), width: opInteger(1, VISUAL_LIMITS.edge), height: opInteger(1, VISUAL_LIMITS.edge)}, ['mimeType', 'data', 'width', 'height'])}, ['documentId', 'revision', 'scope', 'outcome']);
const exportFact = {...opObject({documentId: string(256), revision: opRevision, format: {type: 'string', enum: ['docx', 'pdf', 'page']},
  outcome: {type: 'string', enum: ['ok', 'refused', 'pending']}, expiresAt: opRevision, leaseSequence: opRevision, reason: string(128), cause: string(32), picture: string(256), alt: string(256), part: string(64),
  artifact: opObject({mimeType: string(128), data: string(Math.ceil(MAX_EXPORT_BYTES / 3) * 4), filename: string(MAX_FILENAME_CHARS),
    pages: opInteger(1, Number.MAX_SAFE_INTEGER), issues: {...rows(opObject({code: string(128), severity: string(32), count: messageCount, message: string(512)}, ['code'])), maxItems: 32}},
  ['mimeType', 'data', 'filename'])}, ['documentId', 'revision', 'format', 'outcome']),
  oneOf: [{properties: {outcome: {const: 'pending'}}, required: ['expiresAt', 'leaseSequence'], not: {anyOf: ['artifact', 'reason', 'cause', 'picture', 'alt'].map(opPresent)}},
    {properties: {outcome: {enum: ['ok', 'refused']}}, not: {anyOf: ['expiresAt', 'leaseSequence'].map(opPresent)}}]};
const editorFact = opObject({kind: {type: 'string', const: 'editor'}, documentId: ref, revision: opInteger(0, Number.MAX_SAFE_INTEGER),
  operation: {type: 'string', enum: ['editor.set_preferences', 'document.device_action']}, receipt: editorReceipt},
  ['kind', 'documentId', 'revision', 'operation', 'receipt']);
const OPERATIONS = Object.freeze([
  {..._tool('document.sync', 'Refresh the editor', "Resumes prepared authorized material work, then returns the editor's workspace snapshot, or unchanged while afterRevision and afterVersion still hold.", 'write', opObject({document, editorKey, afterRevision: opInteger(0, Number.MAX_SAFE_INTEGER), afterVersion: opInteger(0, Number.MAX_SAFE_INTEGER), saved: opObject({file_id: string(128), revision: opRevision}, ['file_id', 'revision'])}, ['document', 'editorKey'])), visibility: ['app']},
  {..._tool('document.commit', 'Save the person’s edits', "Commits the editor's source edits from its acknowledged revision, rebasing over concurrent changes while preserving both authors' insertions.", 'write', opObject({document, editorKey, expectedRevision: opInteger(0, Number.MAX_SAFE_INTEGER), text,
    splices: {...rows(canonicalSplice), maxItems: 65536},
    acts: {...rows(canonicalAct), minItems: 1, maxItems: 1024},
    filename: string(512), docKind: kinds, turn_id, label: string(120), commitId: string(128), hydration_id: string(128)}, ['document', 'editorKey', 'expectedRevision', 'text', 'commitId'])), visibility: ['app']},
  {..._tool('document.connect_agents', 'Reconnect agents', 'Shares a disconnected connected workspace again through its authenticated editor.', 'destructive', opObject({document, editorKey, expectedRevision: opRevision, expectedVersion: opRevision, operation_id: operationId}, ['document', 'editorKey', 'expectedRevision', 'expectedVersion', 'operation_id'])), visibility: ['app']},
  {..._tool('document.human_context', 'Update the person’s context', "Updates the editor's selection, focus, settled drawing, view, device preferences and editing lease for one document revision.", 'write', opObject({document, editorKey, expectedRevision: opRevision, contextId: ref, sequence: opRevision, visible: flag, editing: flag, ahead: flag, view: editorView, selection: sourceRange, focus: sourceRange, navigationSequence: opRevision, water: {type: 'string', enum: ['verified', 'unavailable', 'unknown']}, drawingReceipts: {type: 'array', items: record}, objects: {type: 'array', maxItems: 64, items: opObject({start: opRevision, playing: flag}, ['start', 'playing'])}, drawing: {type: ['object', 'null'], additionalProperties: true}, editor: opObject({preferences: preferenceSnapshot}, ['preferences'])}, ['document', 'editorKey', 'expectedRevision', 'contextId', 'sequence', 'visible', 'editing'])), visibility: ['app']},
  {..._tool('document.visual_ack', 'Return a visual observation', "Supplies the editor's rendered observation for an exact pending visual request.", 'write', opObject({document, editorKey, expectedRevision: opRevision, visualId: ref, fact: visualFact}, ['document', 'editorKey', 'expectedRevision', 'visualId', 'fact'])), visibility: ['app']},
  {..._tool('document.export_ack', 'Return an exported file', "Supplies the open editor's standalone page, Word or PDF file for an exact pending export request.", 'write', opObject({document, editorKey, expectedRevision: opRevision, exportId: ref, fact: exportFact}, ['document', 'editorKey', 'expectedRevision', 'exportId', 'fact'])), visibility: ['app']},
  {..._tool('document.material_ack', 'Return prepared material', "Supplies private rendered pixels or a material sample and resumes the authorized operation. Prepared drawing or Undo may then commit.", 'write', opObject({document, editorKey, expectedRevision: opRevision, materialId: ref,
    fact: opObject({kind: {type: 'string', const: 'material'}, documentId: string(256), revision: opRevision, job: {...string(64), pattern: '^[a-f0-9]{64}$'}, outcome: {type: 'string', enum: ['ok', 'refused']}, value: record, reason: string(128)}, ['kind', 'documentId', 'revision', 'job', 'outcome'])}, ['document', 'editorKey', 'expectedRevision', 'materialId', 'fact'])), visibility: ['app']},
  {..._tool('document.editor_ack', 'Return an editor receipt', "Records the editor's receipt for one exact preference or device request, including the person's later choice of a preference.", 'write', opObject({document, editorKey, expectedRevision: opRevision, editorId: ref, fact: editorFact}, ['document', 'editorKey', 'expectedRevision', 'editorId', 'fact'])), visibility: ['app']},
  {..._tool('document.human_message', 'Send the person\'s message', "Carries the words the person typed in the agent row, with the selection or drawing they pointed at and its revision, to the connected agent: a waiting ask returns them, otherwise the agent's next read. Never written into the document.", 'write', opObject({document, editorKey, text: {...string(HUMAN_MESSAGE_CODE_POINTS), minLength: 1}, referent: {type: ['object', 'null'], additionalProperties: true}}, ['document', 'editorKey', 'text'])), visibility: ['app']},
  {..._tool('document.view_ack', 'Acknowledge editor presentation', "Records whether the editor presented or refused a requested passage or difference, and when a shown pointer ends.", 'write', opObject({document, editorKey, expectedRevision: opRevision, viewId: ref, status: {type: 'string', enum: ['presented', 'refused', 'expired']}, reason: string(160)}, ['document', 'editorKey', 'expectedRevision', 'viewId', 'status'])), visibility: ['app']},
  {..._tool('document.rotate_capability', 'Disconnect agents', "Revokes existing agent access to the workspace when the person disconnects agents, preserving its content, history and collaboration controls. The replacement document value returns sealed to the editor, which shares it again when the person chooses. Every paired browser but the one asking is unpaired.", 'destructive', opObject({document, editorKey}, ['document', 'editorKey'])), visibility: ['app']},
  _tool('editor.pair', 'Pair a browser', 'Submit the person-provided browser code. Owner approval and target-browser ALLOW remain human decisions. See the device guide.', 'destructive', opObject({document, code: {...string(4), pattern: '^[A-Za-z]{4}$'}}, ['document', 'code'])),
  {..._tool('document.pair_pending', 'List waiting browsers', "Lists the browsers waiting to pair with this document: each request's id, code and expiry. Returns no secret.", 'read', opObject({document, editorKey}, ['document', 'editorKey'])), visibility: ['app']},
  {..._tool('document.pair_confirm', 'Approve a waiting browser', "Approves offering this document to the one waiting browser named by its request id and code. That browser's own allow then collects edit access for a day. This grants nothing by itself.", 'write', opObject({document, editorKey, requestId: {type: 'string', pattern: '^[a-f0-9]{64}$'}, code: {type: 'string', pattern: '^[A-HJ-NP-Z]{4}$'}}, ['document', 'editorKey', 'requestId', 'code'])), visibility: ['app']},
  {..._tool('document.pair_status', 'Manage browser pairing', "Returns pairing state or collects allow/cancel. Owner approval and the target browser's allow are required before issuing browser access. Polling grants no session.", 'destructive', opObject({document, decision: {type: 'string', enum: ['allow', 'cancel']}}, ['document'])), visibility: ['app']},
  {..._tool('document.restore', 'Hand the editor\u2019s copy back', "Gives a Door object that holds no copy of this document the open editor's own copy, at the editor's revision.", 'write', opObject({document, editorKey, documentId: string(256), revision: opRevision, filename: string(512), docKind: kinds, text, line: string(64), lines: opObject({path: {type: 'array', maxItems: 32, items: string(64)}, acts: {type: 'array', maxItems: 256, items: string(16)}}, ['path', 'acts']),
    identity: opObject({prefix: string(64), ownerKey: string(64), capabilityHash: string(64), bearer: {type: 'boolean'}}, ['prefix', 'ownerKey', 'capabilityHash'])}, ['document', 'editorKey', 'documentId', 'revision', 'filename', 'text'])), visibility: ['app']},
  {..._tool('document.delete', 'Delete this workspace', "Permanently deletes the workspace and its history when the person chooses Delete in the editor.", 'destructive', opObject({document, editorKey}, ['document', 'editorKey'])), visibility: ['app']},
]);

export const MARK = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.33" stroke-linecap="round" stroke-linejoin="round"><path d="M5.5 6h3v8M5.5 14h6M8.5 9.5C8.5 7.3 10 6 12.3 6h2.2v1.5"/></svg>';
const MARK_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAAAAACPAi4CAAAA0ElEQVR42mNgGAWjYBSMAlqBWW/ewsCzGpAAW0D3jmsvoEJvZhHSn/UfGVgyaEz/hiLyP4uAAY0oqkOa/qODdgIGaLxBVr35P8kGMIgEh0DAW7iei9Pyo8BCu4gxAA5gBiwwhguRY8DvECQhcgzwRBZaCRSoIM2AVhQh0wf/j/CQZMA/ITRBBRKSJMiADZSkaZABVZQaEEupASGjBowaMHINQClUocwQS+L1oxbrcFBDtAGNWPX/f0a0AVnYDThJVuWKACctGUbBKBgFo4DmAADvTlu35Gko9QAAAABJRU5ErkJggg==';
export const ICONS = Object.freeze([
  Object.freeze({src: 'data:image/svg+xml;base64,' + btoa(MARK), mimeType: 'image/svg+xml', sizes: Object.freeze(['any'])}),
  Object.freeze({src: MARK_PNG, mimeType: 'image/png', sizes: Object.freeze(['64x64'])}),
]);

const revision = {type: ['integer', 'string']};
const editRevision = {...revision, description: 'From the latest read or open.'};
const heading = {oneOf: [string(1024), {type: 'array', items: string(256), maxItems: 32}]};
const scope = {block: string(128), heading};
const identity = {agent: string(64), operation_id: {...string(128), minLength: 1}};
const turn = {turn_id: string(160, 'Group for undo.'), label: string(120)};
const change = {oneOf: [object({old: text, new: text, ...scope}, ['old', 'new']), object({after: text, insert: text, ...scope}, ['after', 'insert']), object({text}, ['text'])]};
const tool = (name, title, description, effect, properties, required = [], constraints = {}) => {
  const inputSchema = agentInputSchema({...object({...properties, ...identity}, required), ...constraints});
  if (properties.note) inputSchema.properties.note = {...properties.note};
  return Object.freeze({name, title, description, effect,
    class: effect === 'read' ? 'read' : ['show', 'export'].includes(name) ? 'sensitive-write' : effect === 'view' ? 'presentation' : 'write', inputSchema});
};

const readSelection = {
  note: {...noteRef, description: 'note_ref or [[Title]].'}, ...scope, heading: {...heading, description: 'Title or path.'}, lines: {type: 'array', items: integer(1), minItems: 2, maxItems: 2, description: '1-based [a,b].'},
  query: string(2048, 'Literal.'), kind: string(24), search: string(2048, 'Find Notes (empty=all), note_ref.'),
  as: {...string(32), enum: ['text', 'image', 'outline']}, versions: {...flag, description: 'Note only.'}, version: integer(1), cursor: string(256, 'next_cursor, alone.'), limit: integer(1, 32768),
  state: flag, preferences: {...flag, description: 'With state.'}, history: flag, since: string(256), comparison: flag, return_id: string(128),
  after_revision: {...integer(0), description: 'Wait past revision.'}, wait_ms: {...integer(0, 20000), description: 'Needs after_revision.'},
};

export const FEEDBACK_MAX_TEXT = 500, FEEDBACK_MAX_HOST = 40;
export const FEEDBACK_TOOLS = Object.freeze(['open', 'read', 'edit', 'undo', 'show', 'export', 'convert', 'feedback']);
export const FEEDBACK_DESCRIPTION = 'Use this when reporting in one short line where Rapier failed a request. Not for edits, chat, document text or personal details.';
export const CONVERT_FILES = 32, CONVERT_BYTES = 32 * 1024 * 1024, CONVERT_PIXELS = 400_000_000;
export const CONVERT_QUALITIES = Object.freeze(Object.keys(QUALITY));
export const CONVERT_DEFAULT_QUALITY = CONVERT_QUALITIES.find(mode => QUALITY[mode] === qualityOf());
export const CONVERT_QUALITY_MIN = qualityOf(-1), CONVERT_QUALITY_MAX = qualityOf(Infinity);
export const CONVERT_EFFORT = STILL_EFFORT, CONVERT_DEFAULT_EFFORT = STILL_EFFORT.start;
export const CONVERT_LIMITS = ADVANCED.limits, CONVERT_SIDES = Object.freeze(ADVANCED.sides.filter(Boolean));
if (!CONVERT_DEFAULT_QUALITY) throw new Error('The default converter quality is not a named mode in jxl/choices.mjs');
const convertSlowWords = () => {
  const match = /^A (.+?) (can take [^,]+),/.exec(SLOW_WORDS);
  const slow = STILL_EFFORT.long && STILL_EFFORT.long !== STILL_EFFORT.slow ? STILL_EFFORT.long + '-' + STILL_EFFORT.slow + ' slow, ' : '';
  return slow + (match ? STILL_EFFORT.slow + ' ' + match[2] + ' (' + match[1] + ')' : STILL_EFFORT.slow + ' slow');
};
const convertQualityWords = (hosted = false) => {
  const modes = hosted ? CONVERT_QUALITIES.join(', ')
    : CONVERT_QUALITIES.map(mode => mode === CONVERT_DEFAULT_QUALITY ? mode + ' (default)' : mode).join(', ');
  return modes + ' or ' + CONVERT_QUALITY_MIN + '-' + CONVERT_QUALITY_MAX + '.';
};
const convertEffortWords = (hosted = false) => {
  const start = hosted ? STILL_EFFORT.start + ' fresh' : 'default ' + STILL_EFFORT.start;
  return 'effort ' + STILL_EFFORT.min + '-' + STILL_EFFORT.max + ' (' + start + ', 9-10 slow).';
};
export const CONVERT_WORDS = convertQualityWords(false) + ' ' + convertEffortWords(false);
const convertOptions = (hosted = false) => ({
  to: {...string(8), enum: ['jxl', 'svg']},
  quality: {oneOf: [{...string(16), enum: CONVERT_QUALITIES}, integer(CONVERT_QUALITY_MIN, CONVERT_QUALITY_MAX)], description: convertQualityWords(hosted)},
  effort: {...integer(STILL_EFFORT.min, STILL_EFFORT.max), description: convertEffortWords(hosted)},
  max_bytes: {type: 'integer', enum: CONVERT_LIMITS},
  longer_side: {type: 'integer', enum: CONVERT_SIDES},
  remove_location: {type: 'boolean'},
  trace: {type: 'string', enum: ['auto', 'small', 'photo', 'logo', 'text']},
});
const convertFile = object({name: {...string(256), minLength: 1, description: 'Filename with extension.'},
  data: {type: 'string', maxLength: Math.ceil(CONVERT_BYTES / 3) * 4, contentEncoding: 'base64', description: 'Exact bytes, base64.'}}, ['name', 'data']);

export const TOOLS = Object.freeze([
  tool('open', 'Open Rapier', 'Use this when creating or reopening a document, plan, page, diagram (figures kind/id/label), drawing, math, watercolor, signature (rapier-signature id=sig_1): create with all text and filename in one call, document or signed-in name/url reopens, file alone imports, note:"new" needs document (pair: show target:"pair"). Not for finding Notes, edits or pictures. Share editor_url only when no view shows.', 'create', {
    document: string(256, 'From open.'), name: string(MAX_FILENAME_CHARS, 'Signed-in, alone.'), url: string(2048, 'Signed-in editor_url, alone.'), text: string(MAX_TEXT_BYTES, 'Markdown.'), filename: string(MAX_FILENAME_CHARS, 'Filename.'), revision: string(128), note: {...noteRef, description: '"new" or note_ref.'}, title: string(256, 'Note title.'),
    file: object({name: string(256), resourceUri: string(8192)}, ['name', 'resourceUri']), createToken: string(128),
  }),
  tool('read', 'Read Rapier', 'Use this when finding or reading Notes (search, note) or a document, outline, image, history or state:true, all with document from open (call open first if none, or guide alone). Not for edits.', 'read', {
    ...readSelection, guide: {...string(32, 'Topic, alone.'), enum: GUIDE_TOPICS},
  }, [], {allOf: [{if: present('guide'), then: lacking(Object.keys(readSelection))}]}),
  tool('edit', 'Edit Rapier', 'Use this when editing text, Notes, drawings, diagrams, math, watercolors or signatures with changes after reading (read guide draw or water first, paint with operation_id). Not for pictures.', 'write', {
    revision: editRevision, changes: {type: 'array', items: change, minItems: 1, maxItems: 32}, note: noteRef, ...turn,
    fields: {...object({...noteFields, reminder: {type: ['object', 'null'], description: 'App only.'}}), description: 'Note fields.'},
    filename: string(MAX_FILENAME_CHARS),
  }, ['revision']),
  tool('undo', 'Undo Rapier work', 'Use this when undoing your act or turn_id, not both, keeping later work. Not for human edits.', 'write', {
    act: string(256, 'From edit/open/history.'), turn_id: string(160, 'Whole turn.')}),
  tool('show', 'Show or ask in Rapier', 'Use this when highlighting, comparing, reading aloud, asking, setting view or preferences, or pairing with target:"pair" and code. Not for edits or exports.', 'view', {
    target: {...string(48), enum: ['passage', 'block', 'pointer', 'read_aloud', 'playback', 'comparison', 'view', 'preferences', 'plugin', 'file', 'record', 'attachment', 'return', 'note', 'ask', 'pair']}, text: string(MAX_TEXT_BYTES, 'Passage, comparison text or act.'), ...scope, revision, act: string(256), turn_id: string(160), name: string(256, 'Title/plugin (math, mermaid, pdf, ocr, letters-*).'), words: string(160, 'Pointer label.'),
    view: {...string(32), enum: ['formatted', 'source', 'notes']}, question: string(4096), wait: {...string(32, 'ask: message default.'), enum: ['selection', 'message']}, timeout_ms: {...integer(1000, 120000), default:20000},
    preference: SET_PREFERENCES_SCHEMA.properties.preference, value: {type: ['string', 'boolean'], description: 'Value, or false pauses.'}, note: noteRef, code: string(9, 'Shown code (target:"pair").'),
    close: flag, compare_id: string(128), lifetime: integer(1, 30), after_return_id: string(128), lines: {type: 'array', items: {}},
  }, [], {allOf: [{if: {required: ['target'], properties: {target: {type: 'string', const: 'playback'}}}, then: {required: ['revision', 'value'], properties: {value: {type: 'boolean'}}}}]}),
  tool('export', 'Save or export Rapier', 'Use this when saving or exporting Markdown, HTML, page, TXT, Word DOCX, PDF or SVG, copying, or syncing Notes. Not for publishing or chat files.', 'durable', {
    format: {...string(32), enum: ['markdown', 'html', 'page', 'txt', 'docx', 'pdf', 'plain', 'formatted', 'complete', 'svg']}, to: {...string(32), enum: ['file', 'save', 'clipboard', 'sync']}, text, ...scope, revision, compare_id: string(128),
  }, [], {allOf: [{if: {required: ['to'], properties: {to: {type: 'string', const: 'sync'}}},
    then: lacking(['text', 'block', 'heading', 'revision', 'compare_id'])}]}),
  tool('convert', 'Convert pictures with Rapier', 'Use this when asked to convert, shrink or resize pictures and video to JPEG XL or SVG, or JXL to JPEG/PNG (lossless gives the JPEG back). Animations, video, resizing and size fitting use up to effort 9, stills 10. Not for documents or audio.', 'create', {
    files: {type: 'array', items: convertFile, minItems: 1, maxItems: CONVERT_FILES, description: 'Up to ' + CONVERT_BYTES / 1048576 + ' MB and ' + CONVERT_PIXELS / 1e6 + ' MP total.'}, ...convertOptions(false),
  }, ['files']),
  tool('feedback', 'Tell the Rapier team', FEEDBACK_DESCRIPTION, 'report', {
    text: {...string(FEEDBACK_MAX_TEXT), minLength: 1, description: 'Request and failure.'},
    tool: {...string(16), enum: FEEDBACK_TOOLS}, host: {...string(FEEDBACK_MAX_HOST), description: 'Assistant or app.'},
  }, ['text']),
]);

export const EDITOR_TOOLS = Object.freeze(OPERATIONS
  .map(entry => ({...entry, visibility: ['app']})));
export const HUMAN_OPERATIONS = KERNEL_OPERATIONS.filter(entry => ['comments.write', 'comments.read', 'document.read', 'comparison.present'].includes(entry.name));
export const getOwnedOperation = name => KERNEL_OPERATIONS.find(entry => entry.name === name);
export const getHumanOperation = name => HUMAN_OPERATIONS.find(entry => entry.name === name);
export const HOST_TOOLS = EDITOR_TOOLS;
export const DOOR_ONLY_TOOLS = Object.freeze(['feedback']);
export const PAGE_TOOLS = Object.freeze(TOOLS.filter(entry => !DOOR_ONLY_TOOLS.includes(entry.name)).map(entry => entry.name !== 'open' ? entry : Object.freeze({...entry,
  description: 'Use this when reading this page or opening or creating a Note. Not for device files (use show target:file).',
  inputSchema: {...entry.inputSchema,
    properties: Object.fromEntries(Object.entries(entry.inputSchema.properties).filter(([key]) =>
      !['document', 'name', 'url', 'file', 'filename', 'createToken'].includes(key))),
    allOf: [
      {if: {anyOf: ['text', 'title'].map(present)}, then: {required: ['note'], properties: {note: {const: 'new'}}}},
      {if: {required: ['note'], properties: {note: {const: 'new'}}}, then: present('text')},
    ],
  },
})));
export const publishedSchema = ({allOf, oneOf, ...schema}) => schema;
export const getTool = name => TOOLS.find(entry => entry.name === name) || EDITOR_TOOLS.find(entry => entry.name === name);
export function inputGuide(name, {mcp = false} = {}) {
  const entry = (mcp ? TOOLS : PAGE_TOOLS).find(tool => tool.name === name);
  return entry ? structuredClone(mcp ? hostedSchema(entry) : entry.inputSchema) : null;
}
const chatFile = object({download_url: string(8192), file_id: string(256), mime_type: string(128), file_name: string(256)}, ['download_url', 'file_id']);
function hostedSchema(entry, chatFiles = false) {
  if (entry.name === 'convert') {
    const hostedOpts = convertOptions(true);
    return agentInputSchema({...entry.inputSchema, properties: {...entry.inputSchema.properties,
      files: {type: 'array', items: chatFile, maxItems: CONVERT_FILES},
      ...hostedOpts}, required: []});
  }
  if (entry.name === 'feedback') return entry.inputSchema;
  if (entry.name === 'open') return {...entry.inputSchema,
    properties: {...entry.inputSchema.properties, note: {...entry.inputSchema.properties.note, description: 'Notes only, no filename.'},
      ...(chatFiles ? {chat_file: chatFile} : {})},
    oneOf: [
      lacking(['document', 'name', 'url', 'file', 'chat_file', 'note', 'title']),
      {required: ['document'], ...lacking(['name', 'url', 'file', 'chat_file', 'createToken']),
        if: {required: ['note'], properties: {note: {type: 'string', const: 'new'}}}, then: present('text'),
        else: lacking(['title'])},
      {required: ['name'], ...lacking(['document', 'url', 'file', 'chat_file', 'text', 'filename', 'note', 'title', 'createToken'])},
      ...['file', 'chat_file'].map(key => ({required: [key], ...lacking(['document', 'name', 'url', key === 'file' ? 'chat_file' : 'file', 'text', 'filename', 'note', 'title'])})),
      {required: ['url'], ...lacking(['document', 'name', 'file', 'chat_file', 'text', 'filename', 'note', 'title', 'createToken'])},
    ]};
  const properties = {document: string(256, entry.name === 'read' ? 'From open (not guide/cursor).' : undefined), ...entry.inputSchema.properties};
  return {...entry.inputSchema, properties, required: [...(entry.name === 'read' ? [] : ['document']), ...(entry.inputSchema.required || [])],
    ...(entry.name === 'read' ? {oneOf: [
      {required: ['guide'], ...lacking(['document', ...Object.keys(readSelection)])},
      {anyOf: ['document', 'cursor'].map(present), not: present('guide')},
    ]} : entry.name === 'undo' ? {oneOf: ['act', 'turn_id'].map(present)} : {})};
}
export function annotations(effect, host = 'mcp', name = '') {
  if (host === 'webmcp') return {readOnlyHint: effect === 'read', untrustedContentHint: true, consequentialHint: effect !== 'read'};
  return {readOnlyHint: effect === 'read', destructiveHint: name === 'show' || ['write', 'durable', 'destructive'].includes(effect),
    idempotentHint: effect === 'read', openWorldHint: OPEN_WORLD.has(name)};
}
export const OPEN_WORLD = new Set(['open', 'show', 'export', 'feedback']);
export const HOSTED_CONVERT_WORDS = convertQualityWords(true) + ' ' + convertEffortWords(true);
if (HOSTED_CONVERT_WORDS === CONVERT_WORDS) throw new Error('The hosted convert words did not change');
const HOSTED_CONVERT = 'Use this when asked to convert, shrink or resize pictures and video to JPEG XL or SVG, or JXL to JPEG/PNG in the converter in this app\'s view (lossless gives the JPEG back, omit files for picker). Animations, video, resizing and size fitting use up to effort 9, stills 10. Not for documents or audio.';
export function mcpDescriptors({uiResource, auth = 'anonymous', editor = false} = {}) {
  if (!['anonymous', 'oauth', 'server-bearer'].includes(auth)) throw new TypeError('Unknown MCP authentication profile');
  return (editor ? EDITOR_TOOLS : TOOLS).map(entry => {
    const {effect, class: toolClass, visibility, ...descriptor} = entry;
    const oauth2 = {type: 'oauth2', scopes: effect === 'read' ? ['rapier:read'] : ['rapier:read', 'rapier:write']};
    const security = auth === 'server-bearer' ? {} : {securitySchemes: auth !== 'anonymous' ? [oauth2]
      : entry.name === 'open' && !editor ? [{type: 'noauth'}, oauth2] : [{type: 'noauth'}]};
    const hostedOpen = entry.name === 'open' && !editor && uiResource;
    const openai = openaiToolMeta({name: entry.name, editor, uiResource});
    return {...descriptor, ...(entry.name === 'convert' && !editor ? {description: HOSTED_CONVERT} : {}),
      ...(hostedOpen ? {description: descriptor.description.replace('Share editor_url only when no view shows.',
        'Open in chat, no link, fullscreen to edit, keep private document value, editor_url only with no view.')} : {}),
      inputSchema: editor ? entry.inputSchema : hostedSchema(entry, Boolean(uiResource)),
      annotations: {title: entry.title, ...annotations(effect, 'mcp', entry.name)}, ...security,
      _meta: {...security, 'website.rapier/tool-class': toolClass, ...openai.lead, ui: {visibility: editor ? ['app'] : ['model', 'app'],
        ...((entry.name === 'open' || entry.name === 'convert' && !editor) && uiResource ? {resourceUri: uiResource} : {}),
        ...(hostedOpen ? {entrypoints: [{type: 'global'}, {type: 'thread'}]} : {})},
        ...openai.tail}};
  });
}
