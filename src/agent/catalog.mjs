import {validateInput, agentInputSchema, withoutNulls} from './validate-input.mjs';
export {HUMAN_MESSAGE_CODE_POINTS, clipHumanMessage} from './operation-contracts.mjs';
import {EDITOR_PLUGINS} from './editor.mjs';
import {openaiToolMeta} from './openai-host.mjs';
import {QUALITY, qualityOf, EFFORT, STILL_EFFORT, SLOW_WORDS, ADVANCED} from '../jxl/choices.mjs';
import {WATERCOLOR_CONTROLS, buildWatercolorControls, watercolorControls, RAPIER_WATERCOLOR_LOCKED_ACTS} from './controls.mjs';
export {WATERCOLOR_CONTROLS, buildWatercolorControls, watercolorControls, RAPIER_WATERCOLOR_LOCKED_ACTS};
import {TOOLS as KERNEL_OPERATIONS, HOST_TOOLS as OPERATIONS, SET_VIEW_SCHEMA, SET_PREFERENCES_SCHEMA, READ_ALOUD_SCHEMA, COPY_SCHEMA, OPEN_FILE_SCHEMA, INSTALL_PLUGIN_SCHEMA, MARK, ICONS, MAX_TEXT_BYTES, MAX_EXPORT_BYTES, MAX_FILENAME_CHARS, noteFields} from './operation-contracts.mjs';
export {ICONS, MAX_TEXT_BYTES, MAX_EXPORT_BYTES, MAX_FILENAME_CHARS, validateInput, withoutNulls};
export {SET_VIEW_SCHEMA, SET_PREFERENCES_SCHEMA, READ_ALOUD_SCHEMA, COPY_SCHEMA, OPEN_FILE_SCHEMA, INSTALL_PLUGIN_SCHEMA, MARK};

export const UI_RESOURCE = 'ui://rapier/editor';
export const GUIDE_TOPICS = Object.freeze(['overview', 'draw', 'water', 'blocks']);
const string = (maxLength = 256, description) => ({type: 'string', maxLength, ...(description ? {description} : {})});
const integer = (minimum = 0, maximum = Number.MAX_SAFE_INTEGER) => ({type: 'integer', minimum, ...(maximum === Number.MAX_SAFE_INTEGER ? {} : {maximum})});
const object = (properties = {}, required = []) => ({type: 'object', properties, ...(required.length ? {required} : {}), additionalProperties: false});
const present = key => ({required: [key]});
const lacking = keys => ({type: 'object', propertyNames: {not: {enum: keys}}});
const text = string(MAX_TEXT_BYTES), flag = {type: 'boolean'};
const revision = {type: ['integer', 'string']};
const editRevision = {...revision, description: 'From the latest read or open.'};
const noteRef = {...string(160), minLength: 1};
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
  query: string(2048, 'Literal.'), search: string(2048, 'Find Notes (empty=all), note_ref.'),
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
    document: string(256, 'From open.'), name: string(MAX_FILENAME_CHARS, 'Signed-in, alone.'), url: string(2048, 'Signed-in editor_url, alone.'), text: string(MAX_TEXT_BYTES, 'Markdown.'), filename: string(MAX_FILENAME_CHARS, 'Filename.'), note: {...noteRef, description: '"new" or note_ref.'}, title: string(256, 'Note title.'),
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
    preference: SET_PREFERENCES_SCHEMA.properties.preference, value: {type: ['string', 'boolean'], description: 'Value, or false pauses.'}, note: noteRef, code: string(4, '4-letter code (target:"pair").'),
    close: flag, compare_id: string(128), lifetime: integer(1, 30), after_return_id: string(128),
  }, [], {allOf: [{if: {required: ['target'], properties: {target: {type: 'string', const: 'playback'}}}, then: {required: ['revision', 'value'], properties: {value: {type: 'boolean'}}}}]}),
  tool('export', 'Save or export Rapier', 'Use this when saving or exporting Markdown, HTML, page, TXT, Word DOCX, PDF or SVG, copying, or syncing Notes (pdf needs paired editor). Not for publishing or chat files.', 'durable', {
    format: {...string(32), enum: ['markdown', 'html', 'page', 'txt', 'docx', 'pdf', 'plain', 'formatted', 'complete', 'svg']}, to: {...string(32), enum: ['file', 'save', 'clipboard', 'sync']}, text, ...scope, revision, compare_id: string(128),
  }, [], {allOf: [{if: {required: ['to'], properties: {to: {type: 'string', const: 'sync'}}},
    then: lacking(['text', 'block', 'heading', 'revision', 'compare_id'])}]}),
  tool('convert', 'Convert pictures with Rapier', 'Use this when asked to convert, shrink or resize pictures and video to JPEG XL or SVG, or JXL to JPEG/PNG (a JPEG comes back losslessly). Animations, video, resizing and size fitting use up to effort 9, stills 10. Not for documents or audio.', 'create', {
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
function hostedSchema(entry) {
  if (entry.name === 'convert') {
    const hostedOpts = convertOptions(true);
    return agentInputSchema({...entry.inputSchema, properties: {...entry.inputSchema.properties,
      files: {type: 'array', items: object({download_url: string(8192), file_id: string(256), mime_type: string(128), file_name: string(256)},
        ['download_url', 'file_id']), maxItems: CONVERT_FILES},
      ...hostedOpts}, required: []});
  }
  if (entry.name === 'feedback') return entry.inputSchema;
  if (entry.name === 'open') return {...entry.inputSchema,
    properties: {...entry.inputSchema.properties, note: {...entry.inputSchema.properties.note, description: 'Notes only, no filename.'},
      file: {type: 'object', properties: {name: string(256), resourceUri: string(8192), file_id: {type: 'string'}}}},
    oneOf: [
      lacking(['document', 'name', 'url', 'file', 'note', 'title']),
      {required: ['document'], ...lacking(['name', 'url', 'file', 'filename', 'createToken']),
        if: {required: ['note'], properties: {note: {type: 'string', const: 'new'}}}, then: present('text'),
        else: lacking(['text', 'title'])},
      {required: ['name'], ...lacking(['document', 'url', 'file', 'text', 'filename', 'note', 'title', 'createToken'])},
      {required: ['file'], ...lacking(['document', 'name', 'url', 'text', 'filename', 'note', 'title'])},
      {required: ['url'], ...lacking(['document', 'name', 'file', 'text', 'filename', 'note', 'title', 'createToken'])},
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
const HOSTED_CONVERT = 'Use this when asked to convert, shrink or resize pictures and video to JPEG XL or SVG, or JXL to JPEG/PNG in the converter in this app\'s view (a JPEG comes back losslessly, omit files for picker). Animations, video, resizing and size fitting use up to effort 9, stills 10. Not for documents or audio.';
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
      inputSchema: editor ? entry.inputSchema : hostedSchema(entry),
      annotations: {title: entry.title, ...annotations(effect, 'mcp', entry.name)}, ...security,
      _meta: {...security, 'website.rapier/tool-class': toolClass, ...openai.lead, ui: {visibility: editor ? ['app'] : ['model', 'app'],
        ...((entry.name === 'open' || entry.name === 'convert' && !editor) && uiResource ? {resourceUri: uiResource} : {})},
        ...openai.tail}};
  });
}
