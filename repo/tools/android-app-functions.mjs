import {createHash} from 'node:crypto';
import {readFile, writeFile} from 'node:fs/promises';
import {PAGE_TOOLS, publishedSchema} from '../agent/catalog.mjs';

const ASSETS = new URL('../android/app/src/rapier/assets/', import.meta.url);
const LIST = 'app.rapier.AgentFunctions#listTools', CALL = 'app.rapier.AgentFunctions#callTool';
const PREFIX = 'app.rapier.AgentFunctions#';
const TYPE = {boolean: 1, object: 3, double: 4, long: 6, string: 8, array: 10};
const STRING = TYPE.string;
// Google's schema for the dynamic index (Apache-2.0; its notice is in the app's licenses), byte for byte from AndroidX AppFunctions.
const SCHEMA = 'app_functions_schema.xsd';
const SCHEMA_SOURCE = 'https://dl.google.com/android/maven2/androidx/appfunctions/appfunctions/1.0.0-rc01/appfunctions-1.0.0-rc01.aar!/assets/app_functions_schema.xsd';
const SCHEMA_SHA256 = 'b7f312f14e73e3321d0b41314e9ad1c78adacb635ee187a81cc59240fbecdc58';
const esc = text => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const el = (name, ...body) => body.length === 1 && typeof body[0] !== 'object' ? `<${name}>${esc(body[0])}</${name}>` : `<${name}>${body.flat().join('')}</${name}>`;
const text = (description, more = []) => el('dataTypeMetadata', el('type', STRING), el('isNullable', 'false'), el('description', description), ...more);
const reply = description => el('response',
  el('valueType', el('type', STRING), el('isNullable', 'false'), el('description', description)), el('description', description));
const fn = (id, description, parameters, answer) => el('appfunction', el('id', id), el('enabledByDefault', 'true'),
  el('description', description), ...parameters, reply(answer), el('isCompatEnforcementEnabled', 'false'), el('functionId', id));
const parameter = (name, required, description, more) => el('parameters', el('name', name), el('isRequired', String(required)),
  text(description, more), el('description', description));

const tools = PAGE_TOOLS.map(tool => tool.name);

function typed(schema) {
  const description = schema.description ? String(schema.description) : '';
  if (schema.oneOf) {
    const variants = schema.oneOf.map(typed);
    if (variants.every(v => v.kind === 'object')) {
      const properties = {};
      for (const v of variants) Object.assign(properties, v.properties);
      const required = variants.map(v => v.required).reduce((a, b) => a.filter(name => b.includes(name)));
      return {kind: 'object', properties, required, description};
    }
    const list = variants.find(v => v.kind === 'array');
    if (list && variants.every(v => v.kind === 'array' || v.kind === list.item.kind)) return {...list, description: description || list.description};
    return {kind: 'string', description};
  }
  let type = schema.type, nullable = false;
  if (Array.isArray(type)) {
    nullable = type.includes('null');
    const rest = type.filter(t => t !== 'null');
    type = rest.length === 1 ? rest[0] : rest.includes('string') ? 'string' : rest[0];
  }
  const base = {nullable, description};
  if (type === 'array') return {...base, kind: 'array', item: typed(schema.items || {type: 'string'})};
  if (type === 'object') return {...base, kind: 'object', required: schema.required || [],
    properties: Object.fromEntries(Object.entries(schema.properties || {}).map(([name, value]) => [name, typed(value)]))};
  const kind = type === 'integer' ? 'long' : type === 'number' ? 'double' : type === 'boolean' ? 'boolean' : 'string';
  return {...base, kind, values: kind === 'string' && Array.isArray(schema.enum) ? schema.enum.map(String) : []};
}
function typeXml(tag, t) {
  return el(tag, el('type', TYPE[t.kind]),
    ...(t.kind === 'array' ? [typeXml('itemType', t.item)] : []),
    ...(t.kind === 'object' ? Object.entries(t.properties).map(([name, value]) => el('properties', el('name', name), typeXml('dataTypeMetadata', value))) : []),
    ...(t.kind === 'object' ? t.required.map(name => el('required', name)) : []),
    el('isNullable', String(!!t.nullable)),
    ...(t.description ? [el('description', t.description)] : []),
    ...(t.values || []).map(value => el('enumValues', value)));
}
function shape(t) {
  if (t.kind === 'array') return {list: true, ...shape(t.item)};
  if (t.kind === 'object') return {properties: Object.fromEntries(Object.entries(t.properties).map(([name, value]) => [name, shape(value)]))};
  return {};
}
const typedTools = PAGE_TOOLS.map(tool => ({tool, input: typed(publishedSchema(tool.inputSchema))}));
const toolFunctions = typedTools.map(({tool, input}) => fn(PREFIX + tool.name, `${tool.title}. ${tool.description}`,
  Object.entries(input.properties).map(([name, value]) => el('parameters', el('name', name),
    el('isRequired', String(input.required.includes(name))), typeXml('dataTypeMetadata', value),
    ...(value.description ? [el('description', value.description)] : []))),
  'JSON: {"ok":true,"result":{...}} or {"ok":false,"error":"..."}; the error no_page means Rapier is not open.'));
const shapes = JSON.stringify(Object.fromEntries(typedTools.map(({tool, input}) => [tool.name, shape(input).properties]))) + '\n';
const toolLines = PAGE_TOOLS.map(tool => `${tool.name}: ${tool.title}. ${String(tool.description).split(/(?<=\.)\s/)[0]}`).join(' ');
const v2 = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' + el('appfunctions',
  fn(LIST, 'Lists the tools Rapier offers for the document open in it, each with its title, description and input schema.', [],
    'JSON: {"tools":[{name,title,description,inputSchema,annotations}]}. Empty while Rapier is not open.'),
  fn(CALL, 'Runs one of Rapier\'s tools on the document open in Rapier. Nothing leaves the phone.', [
    parameter('name', true, 'The tool to run. ' + toolLines, tools.map(name => el('enumValues', name))),
    parameter('arguments', false, 'The tool\'s arguments as one JSON object, following its input schema from listTools. Empty means {}.'),
  ], 'JSON: {"ok":true,"result":{...}} or {"ok":false,"error":"..."}; the error no_page means Rapier is not open.'),
  ...toolFunctions,
) + '\n';
const v1 = '<?xml version="1.0" encoding="utf-8" standalone="yes"?>\n' + el('appfunctions', ...[LIST, CALL, ...tools.map(name => PREFIX + name)].map(id => el('appfunction', el('function_id', id), el('enabled_by_default', 'true')))) + '\n';

const files = {'app_functions.xml': v1, 'app_functions_v2.xml': v2, 'app_functions_tools.json': shapes};
const schema = await readFile(new URL(SCHEMA, ASSETS)).catch(() => null);
if (!schema || createHash('sha256').update(schema).digest('hex') !== SCHEMA_SHA256) {
  console.error(`${SCHEMA} is not Google's file (${SCHEMA_SOURCE}, sha256 ${SCHEMA_SHA256})`); process.exit(1);
}
if (process.argv.includes('--check')) {
  for (const [name, body] of Object.entries(files)) {
    const have = await readFile(new URL(name, ASSETS), 'utf8').catch(() => null);
    if (have !== body) { console.error(`${name} disagrees with the catalog: run node tools/android-app-functions.mjs`); process.exit(1); }
  }
  console.log('app functions index agrees with the catalog: ' + tools.join(', '));
} else {
  for (const [name, body] of Object.entries(files)) await writeFile(new URL(name, ASSETS), body);
  console.log('wrote ' + Object.keys(files).join(', ') + ': ' + tools.join(', '));
}
