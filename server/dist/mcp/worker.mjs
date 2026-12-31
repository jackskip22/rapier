import {clientFamily, agentFamily} from './use-observation.mjs';
import {parseJsonStream, parseJsonChunks, JSON_STRING_LIMIT, jsonStringExceedsBytes} from './incremental-json.mjs';
import {jsonBodyInit, jsonResponse, preparedJson, preparedJsonResponse} from './json-transport.mjs';
import {jsonRecord} from './json-record.mjs';
import {admitOwnedJson} from '../agent/json-value.mjs';
import {transposeAuthored, authoredPlacement, authoredHistory, authoredBasis} from '../kit/ledger/transport.mjs';
import {sourceFacts} from '../kit/ledger/source.mjs';
import {sha256} from '../kit/ledger/hash.mjs';
import {agentActorId} from '../kit/ledger/format.mjs';
import {_rapierValidAuthored, _rapierValidMetadata, _rapierValidMetadataEffect, _rapierMetadataDelta, _rapierTransformMetadata,
  _rapierReplayMetadata, _rapierHasHistoryEffect} from '../kit/ledger/journal-records.mjs';
import { createKernel, createState, documentEdit, canonicalJson, serializeJson, admissibleText, minimalSplice, signedRefusal, signedStands, underSignature, standsRow, signsStill, unseenBy, paperBefore, asWritten, unsign, transformSplices, waitTimeout, exportFilename, exportFidelity, admitExportArtifact, showTarget, LIMITS, HINTS } from '../agent/kernel.mjs';
import {fencedBlocks} from '../agent/text-surface.mjs';
import {prepareDoorLetters} from './letters.mjs';
import {inputErrorResult, modelReply, parseReply} from '../agent/page-result.mjs';
import {decodeDataImage, normalizeLabel, encodeBase64, svgDataPrefix} from '../images/assets.mjs';
import { sourceEdits, mergeSource, liveOrder, replay, pageJournal } from '../kernel/live-merge.mjs';
import { paintAgentStrokes, agentPaintSheetHolds, agentPaintBrushRegistry, agentStrokesFault, replayAgentPainting, sampleAgentPainting, validatePaintRaster } from '../draw/agent-paint.mjs';
import { VERSION } from '../version.mjs';
import { mcpServer, CURRENT_DOOR } from '../tools/discovery.mjs';
import { convertOnDoor } from './convert-door.mjs';
import { checkFeedback, storeFeedback, FEEDBACK_REPLY } from './feedback-door.mjs';
import { INSTRUCTIONS, GUIDE_RESOURCES, guideResource, guideResult, PROMPTS, promptResult } from '../agent/guide.mjs';
import { RETURN_ORIGIN } from '../skills/rapier-html/return-address.mjs';
import { wrap, portableNeeds } from '../skills/rapier-html/wrap.mjs';
import {exportTemplate} from './export-template.mjs';
import {withWaterEditorLink} from './water-refusal.mjs';
import {browserWhere} from './browser-where.mjs';
import {meter, routeClass, personOf, callerOf, takeDailyShare} from './governor.mjs';
import { parseFlowchart } from '../spec/flowchart.mjs';
import {packedSource, picturesWritten, withoutTakenOut} from '../spec/word-record.mjs';
import {withoutLocation, withoutPreview} from '../jxl/meta.mjs';
import { GUIDE_TOPICS, HOST_TOOLS, TOOLS, HUMAN_OPERATIONS, ICONS, MAX_TEXT_BYTES, MAX_EXPORT_BYTES, MAX_FILENAME_CHARS, UI_RESOURCE, clipHumanMessage, getTool, getHumanOperation, inputGuide, mcpDescriptors, publishedSchema, validateInput, withoutNulls } from '../agent/catalog.mjs';
import { analyzeDocument } from '../agent/structure.mjs';
import { analyzeMarkdown, checkMarkdownReferences } from '../agent/markdown-server.mjs';
import { resolveCaller, validateOrigin, WORKER_PRESENCE, sealForEditor, fromBase64url } from '../agent/door-identity.mjs';
import {UNIQUE_ADDRESS, DOCUMENT_ADDRESS, documentObject} from './document-address.mjs';
export {documentObject};
import {sealWords, openWords, WORDS_LINK} from './words-link.mjs';
import { mintEditorKey, verifyEditorKey, mintEditorTicket, verifyEditorTicket, editorSecretUsable, classifyEditorSecret, editorSecretKeyMaterial, editorSecretHmacKey, EDITOR_KEY_LIFETIME_MS, CLIENT_SESSION_PATTERN, mintClientSession, clientSessionApps, clientSessionHost } from './editor-keys.mjs';
import { visualResult, sameVisualDrawing, DRAWING_PREVIEW_CHARS, DRAWING_PREVIEW_TOTAL_CHARS } from '../agent/visual.mjs';
import {openaiResourceMeta} from '../agent/openai-host.mjs';
import {editorResult, editorFailure, editorHoldable, editorPreferences, EDITOR_LIMITS, EDITOR_TOOL_ACTIONS} from '../agent/editor.mjs';
import { createRequestWait, createRequestLifetime, responsiveJson, REQUEST_CANCELLED } from './request-lifetime.mjs';
import { sealReturn, openReturn, ownedReturn, returnIsOf, senderOf, isReturnLine, closedLine, ReturnLines, RETURN_WAIT_MS } from './returns.mjs';
import {TaskLifetime, TASK_EXTENSION, TASK_TTL_MS} from './task-lifetime.mjs';
import {keepingNothing} from './memory-storage.mjs';
import {AgentsOff} from './agents-off.mjs';
import { exportRenderer } from './export-port.mjs';
import {verifyWordExport, unavailableExport} from './export-artifact.mjs';
import {nameForCall} from '../agent/agent-names.mjs';
import {timedHop, noteHop} from './hops.mjs';
import {handleOAuth, oauthChallenge, oauthForbidden, oauthOrigin, HOUSE_STYLE, validGrantReference, oauthGrantCurrent} from './oauth.mjs';
import {handleNotesGrant, consumeNotesGrantCode, bindOwnerNotesGrant, ownerNotesGrant, NOTES_CODE} from './notes-grant.mjs';
import {createDoorNotesHost} from './notes-door.mjs';
import {changeSignal, validWait, waitInObject} from './waited-read.mjs';
import {oauthStoreRequest} from './oauth-store.mjs';
import {GrantVerdicts, watchGrant, tellRevoked} from './grant-watch.mjs';
import { PAIRED_PATH, PAIRED_PREVIEW, PAIR_CODE, PAIR_CODE_MS, PAIR_WAITS_MS, PAIR_SESSION_MS, PAIR_ALONE_MS, PAGE_CSP, FONT_BASE_FLAG, sessionCookie, pendingCookie, readCookie, setCookies, newCode, newSecret, mintSession, verifySession, pageFlagText } from './paired.mjs';
import {PairingStore} from './pairing-store.mjs';
import {DOOR_LIMITS, MAX_RPC_BODY_BYTES, MAX_RPC_DEPTH, RPC_BODY_TIMEOUT_MS, getKnownDoorRows, setKnownDoorRows, peekDoorRows, takeIsolateToolCall, scheduleToolCallWrites} from './limits.mjs';
export {MAX_RPC_BODY_BYTES} from './limits.mjs';
import {WritePace, PACED_OPERATIONS, PACE_WORDS} from './write-pace.mjs';
import {LiveSessions, LIVE_PROTOCOL, LIVE_LIMITS} from './live-session.mjs';
import {createCommitFence} from '../agent/commit-fence.mjs';
import {viewChanged, sourceHash} from './custody-wire.mjs';
import {PageRelay, IN_BROWSER} from './page-relay.mjs';
import {copyStamp, handedBack, stampedCopy, storedText, stampNames} from './copy-stamp.mjs';
import {names, open as openStamp, fingerprintOf} from './stamp.mjs';
import {FILE_ROUTE, fileAddress, openFileAddress, fileRequest} from './file-door.mjs';
import {queuedConflict} from './page-queue.mjs';
import {chatFile, plainName} from './chat-file.mjs';
import {PRIVATE_LIVE_PROTOCOL, PRIVATE_LIVE_LIMITS, privateSecret} from '../kernel/live-private-wire.mjs';
import {MATERIAL_LIMITS, materialDescription, materialMatches, admitMaterialResult} from '../agent/material.mjs';

export const PROTOCOL_VERSION = '2025-11-25';
export const MODERN_PROTOCOL_VERSION = '2026-07-28';
export const PROTOCOL_VERSIONS = Object.freeze([MODERN_PROTOCOL_VERSION, PROTOCOL_VERSION]);
const LEGACY_VERSIONS = Object.freeze([PROTOCOL_VERSION, '2025-06-18', '2025-03-26', '2024-11-05']);
const DOORS = new Set(['/mcp', '/muse', '/editor']);
const META_VERSION = 'io.modelcontextprotocol/protocolVersion', META_CLIENT = 'io.modelcontextprotocol/clientCapabilities', META_SERVER = 'io.modelcontextprotocol/serverInfo';
const UNSUPPORTED_VERSION = -32022, HEADER_MISMATCH = -32020;
export { UI_RESOURCE, INSTRUCTIONS };
const UI_MIME = 'text/html;profile=mcp-app';
export const DESCRIPTORS = Object.freeze(mcpDescriptors({ uiResource: UI_RESOURCE }));
const SERVER_DESCRIPTORS = Object.freeze(mcpDescriptors({uiResource: UI_RESOURCE, auth: 'server-bearer'}));
const TOOL_BY_NAME = new Map([...DESCRIPTORS, ...mcpDescriptors({editor: true}), ...HUMAN_OPERATIONS.map(entry => ({...entry, inputSchema: {...entry.inputSchema, properties: {document: {type: 'string'}, ...entry.inputSchema.properties}, required: ['document', ...(entry.inputSchema.required || [])]}, annotations: {readOnlyHint: entry.effect === 'read'}}))].map(tool => [tool.name, tool]));
const EDITOR_ONLY_TOOLS = new Set(HOST_TOOLS.filter(tool => tool.visibility?.includes('app')).map(tool => tool.name));
const EDITOR_REQUEST_TOOLS = new Set(['editor.set_view', 'editor.set_preferences', ...Object.keys(EDITOR_TOOL_ACTIONS)]);
const MUSE_WAIT_MS = 14000;
const museDescriptor = tool => { const {ui, ...meta} = tool._meta || {}; return {...tool, _meta: meta}; };
const published = tool => admitOwnedJson(Object.freeze({...tool, inputSchema: publishedSchema(tool.inputSchema)}));
const MUSE_DESCRIPTORS = admitOwnedJson(Object.freeze(mcpDescriptors({auth: 'oauth'}).filter(tool => !EDITOR_ONLY_TOOLS.has(tool.name)).map(museDescriptor).map(published)));
const PUBLISHED_DESCRIPTORS = admitOwnedJson(Object.freeze(DESCRIPTORS.map(published)));
const PUBLISHED_HOST_DESCRIPTORS = admitOwnedJson(Object.freeze(DESCRIPTORS.filter(tool => !EDITOR_ONLY_TOOLS.has(tool.name)).map(published)));
const PUBLISHED_SERVER_DESCRIPTORS = admitOwnedJson(Object.freeze(SERVER_DESCRIPTORS.map(published)));
const PUBLISHED_SERVER_HOST_DESCRIPTORS = admitOwnedJson(Object.freeze(SERVER_DESCRIPTORS.filter(tool => !EDITOR_ONLY_TOOLS.has(tool.name)).map(published)));
const INITIALIZE_CAPABILITIES = admitOwnedJson(Object.freeze({ prompts: {listChanged: false}, tools: { listChanged: false }, resources: { subscribe: false, listChanged: false }, extensions: { 'io.modelcontextprotocol/ui': { mimeTypes: [UI_MIME] }, 'io.modelcontextprotocol/skills': {} } }));
const PAIR_BROWSER = 'editor.pair', PAIR_STATUS = 'document.pair_status';
const NOTES_IN_TEXT = 'A code from Notes has eight letters: call show again with all eight in text.';
const MUSE_EXPORT_TEXT_CHARS = 60000;
const ANONYMOUS = Object.freeze({source: 'anonymous', scopes: Object.freeze(['rapier:read', 'rapier:write'])});
const remotePrincipal = input => 'remote:' + input.capabilityHash + (input.connectionKey ? ':connection:' + input.connectionKey : input.access ? ':access:' + input.access.principalId : '');
const editorSecret = env => (editorSecretUsable(env.EDITOR_KEY_SECRET) ? env.EDITOR_KEY_SECRET : '');
export function deployment(env, {authentication = env.ACCESS_PROFILE === true ? 'access' : 'oauth'} = {}) {
  if (!['oauth', 'server-bearer', 'access'].includes(authentication)) throw new TypeError('Unknown deployment authentication profile');
  const missing = [], invalid = [];
  if (!env.DOCUMENTS?.get || !env.DOCUMENTS?.idFromName) missing.push('DOCUMENTS');
  if (!env.ASSETS?.fetch) missing.push('ASSETS');
  if (authentication === 'oauth' && !(env.BUDGET?.get && env.BUDGET?.idFromName) && (!env.OAUTH_KV?.get || !env.OAUTH_KV?.put)) missing.push('OAUTH_KV');
  const development = env.ALLOW_UNMETERED_CREATE === 'true';
  const budget = !!(env.BUDGET?.get && env.BUDGET?.idFromName);
  if (!budget && !development) missing.push('BUDGET');
  const secret = classifyEditorSecret(env.EDITOR_KEY_SECRET);
  if (authentication !== 'access' && !secret.usable) (secret.reason === 'malformed' ? invalid : missing).push('EDITOR_KEY_SECRET');
  if (authentication === 'access' && (env.ACCESS_PROFILE !== true || typeof env.accessCurrent !== 'function' || typeof env.accessLease !== 'function' || typeof env.accessRefreshNeeded !== 'function')) missing.push('CLOUDFLARE_ACCESS');
  if (authentication === 'oauth') {
    let authorityOrigin;
    try { authorityOrigin = oauthOrigin(env); } catch { invalid.push('OAUTH_ORIGIN'); }
    if (env.RETURN_ORIGIN && env.RETURN_ORIGIN !== authorityOrigin) invalid.push('RETURN_ORIGIN');
  }
  for (const [name, local] of [['UI_ORIGIN', true], ['FILE_DOWNLOAD_ORIGINS', false], ['ALLOWED_ORIGINS', true], ['RETURN_ORIGIN', true]]) {
    for (const value of String(env[name] || '').split(',').map(part => part.trim()).filter(Boolean)) {
      try { if (name !== 'FILE_DOWNLOAD_ORIGINS' || !FILE_ORIGIN_PATTERN.test(value)) configuredOrigin(value, name, local); } catch (error) { invalid.push(name); break; }
    }
  }
  return { ready: !missing.length && !invalid.length && !development, development, missing, invalid, documents: !missing.includes('DOCUMENTS'), assets: !missing.includes('ASSETS'), budget, editorKey: secret.usable, editorSecret: secret.usable ? secret.form : null, unmeteredCreate: development };
}
const WORKSPACE_HANDLE = /^rpr_[A-Za-z0-9_-]{43}(?:[A-Za-z0-9_-]{43})?$/;
const EXPORT_HANDLE = /^rpexp_(u?[a-f0-9]{64})\.(export_[a-f0-9]{32})$/;
const EXPORT_CAPABILITY = /^rpexp_(u?[a-f0-9]{64})\.([A-Za-z0-9_-]{43})$/;
const LISTEN_MS = 600000, LISTEN_BEAT_MS = 25000;
function untilChanged(line) {
  let beat, end;
  const over = () => { clearInterval(beat); clearTimeout(end); try { line.close(1000, 'heard'); } catch {} };
  return new ReadableStream({
    start(page) {
      const ink = new TextEncoder(), said = word => { over(); try { if (word) page.enqueue(ink.encode(word)); page.close(); } catch {} };
      line.accept();
      line.addEventListener('message', () => said('changed')); line.addEventListener('close', () => said('changed'));
      page.enqueue(ink.encode('\n'));
      beat = setInterval(() => { try { page.enqueue(ink.encode('\n')); } catch { over(); } }, LISTEN_BEAT_MS);
      end = setTimeout(said, LISTEN_MS);
    }, cancel: over});
}
const RETURN_CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type, X-Rapier-Name' };
const MAX_RETURNS = 16;
const returnReply = (value, status = 200) => json(value, status);
const returnRefused = (reason, status) => returnReply({ accepted: false, reason }, status);
const CANNOT_SEND = 'Can’t send. Save the file and give it to your agent.';
const RETURN_BODY_MS = 120000;
const NO_RETURN = 'No copy is here. Ask the person to press Send back and keep that page open, then read return_id again.';
const CHUNK_CHARS = 32768;
const HISTORY_PART_CHARS = 4096;
const JOURNAL_PART_CHARS = 32768;
const STATE_PART_CHARS = 32768;
const RECORDS = Object.freeze({'state:': {field: 'parts', ids: 'partIds', spare: 'partSpare'},
  'human:': {field: 'contextParts', ids: 'contextIds', spare: 'contextSpare'},
  'journal:': {field: 'journalParts', ids: 'journalIds', spare: 'journalSpare'},
  'material:': {field: 'materialParts', ids: 'materialIds', spare: 'materialSpare'}});
const PART_ID_CHARS = 6;
const partKey = (prefix, slot) => prefix + '#' + slot;
export function recordKeys(head, prefix, {spare = false} = {}) {
  const record = RECORDS[prefix];
  if (!Array.isArray(head?.[record.ids])) return Array.from({length: head?.[record.field] || 0}, (_, index) => prefix + index);
  return [...head[record.ids], ...(spare ? head[record.spare] || [] : [])].map(slot => partKey(prefix, slot));
}
const DOOR_WRITE_BUDGET_WORDS = 'The Rapier server reached its daily save limit, so this change was not saved there. It saves again after midnight UTC, and edits through the person\'s open Rapier page keep working.';
const DOCUMENT_WRITE_BUDGET_WORDS = 'This document reached its daily save limit on the Rapier server, so this change was not saved there. It saves again after midnight UTC, and edits through the person\'s open Rapier page keep working.';
const keptReceipt = row => {
  if (!row || typeof row.operation !== 'string' || getTool(row.operation)?.effect !== 'read' || !row.output || typeof row.output !== 'object' || row.output.kept === false) return row;
  const {documentRevision, revision} = row.output;
  return {...row, output: {kept: false, documentRevision, revision, digest: sha256(JSON.stringify(row.output))}};
};
const WORKSPACE_STATE_FORMAT = 'rapier-workspace/2';
const MAX_RECEIPTS = 64;
const MAX_UI_BYTES = 16 * 1024 * 1024;
const VIEW_LEASE_MS = 15000;
const VIEW_AWAIT_MS = 5 * 60 * 1000;
const HUMAN_MESSAGE_KEEP = 5;
const ASK_KEPT_MS = 10 * 60 * 1000;

function admitHumanReferent(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const revision = Number(value.revision);
  const raw = value.target;
  if (!Number.isSafeInteger(revision) || revision < 0) return { target: null, revision: 0 };
  if (raw == null) return { target: null, revision };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { target: null, revision };
  const kind = raw.kind === 'drawing' || raw.kind === 'selection' ? raw.kind : null;
  if (!kind) return { target: null, revision };
  const target = { kind };
  if (raw.blockId != null) {
    const n = Number(raw.blockId);
    target.blockId = Number.isSafeInteger(n) ? n : String(raw.blockId).slice(0, 128);
  }
  if (kind === 'selection') {
    const start = Number(raw.start), end = Number(raw.end);
    if (Number.isSafeInteger(start) && Number.isSafeInteger(end) && start >= 0 && end >= start) {
      target.start = start;
      target.end = end;
    }
    if (raw.endBlockId != null) {
      const n = Number(raw.endBlockId);
      target.endBlockId = Number.isSafeInteger(n) ? n : String(raw.endBlockId).slice(0, 128);
    }
    if (typeof raw.hold === 'string') target.hold = raw.hold.slice(0, 80);
  } else if (Array.isArray(raw.figureIds)) {
    const figureIds = raw.figureIds.map(id => String(id).slice(0, 128)).filter(Boolean).slice(0, 64);
    if (figureIds.length) target.figureIds = figureIds;
  }
  return { target, revision };
}

function humanReferentHolds(target, state) {
  if (!target || typeof target !== 'object') return false;
  if (target.kind === 'drawing') return false;
  if (target.kind !== 'selection') return false;
  if (target.blockId != null) return false;
  const start = Number(target.start), end = Number(target.end);
  const text = String(state?.text || '');
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start || end > text.length) return false;
  if (Object.hasOwn(target, 'hold') && text.slice(start, end).slice(0, 80) !== String(target.hold || '')) return false;
  return true;
}

function resolveHumanReferent(referent, state) {
  if (!referent) return null;
  const target = referent.target && typeof referent.target === 'object' ? { ...referent.target } : null;
  const revision = Number(referent.revision);
  const out = { target, revision: Number.isSafeInteger(revision) ? revision : 0 };
  const current = Number(state?.revision);
  if (Number.isSafeInteger(revision) && Number.isSafeInteger(current) && revision !== current && !humanReferentHolds(target, state))
    out.stale = true;
  return out;
}

function deliverHumanMessage(row, state, extra = {}) {
  const referent = resolveHumanReferent(row.referent, state);
  return {
    text: String(row.text || ''),
    ...(row.truncated === true ? { truncated: true } : {}),
    ...(referent ? { referent } : {}),
    ...extra,
  };
}

const EXPORT_LEASE_MS = 90000;
const DAY = 86400000;
const REQUEST_LEASE_MS = 300000;
const MATERIAL_RETRY_WAIT_MS = 15000;
const PAGE_LATE = 'Rapier\'s page did not answer in time, so try again.';
const FIRST_REPORT_WAIT_MS = 8000;
const FIRST_REPORT_WINDOW_MS = 30000;
const APPS_FIRST_REPORT_WAIT_MS = 2500;
const APPS_FIRST_REPORT_WINDOW_MS = 12000;
const CLOCK_SKEW_MS = 60000;
const REQUEST_SESSION = CLIENT_SESSION_PATTERN;
const TASK_HANDLE = /^rptask_[A-Za-z0-9_-]{43}$/;
const TASK_METHODS = new Set(['tasks/get', 'tasks/update', 'tasks/cancel']);
const taskTool = (name, args) => name === 'show' && args?.target === 'ask' || name === 'read' && args?.as === 'image' ||
  name === 'export' && ['pdf', 'docx'].includes(args?.format);
const taskHosting = (env, authority) => ['anonymous', 'oauth'].includes(authority.source) &&
  !!editorSecret(env) && typeof env.DOCUMENTS?.get === 'function' && typeof env.DOCUMENTS?.idFromName === 'function';
const encoder = new TextEncoder();

const instructions = INSTRUCTIONS;

const PUBLIC_FAILURE = Symbol('public failure');
const failure = (code, message, details = {}) => Object.assign(new Error(message), { code, details, [PUBLIC_FAILURE]: true });
const plain = value => value && typeof value === 'object' && !Array.isArray(value);
const assertRequestActive = authority => {
  if (Array.isArray(authority)) { for (const item of authority) assertRequestActive(item); }
  else authority?.signal?.throwIfAborted();
};
const json = jsonResponse;
const rpcError = (id, code, message, status = 200, data) => json({ jsonrpc: '2.0', ...(id != null ? { id } : {}), error: { code, message, ...(data ? { data } : {}) } }, status);
const bounded = (value, fallback, min, max) => Number.isFinite(Number(value)) ? Math.min(max, Math.max(min, Math.floor(Number(value)))) : fallback;

function contentBytes(text) {
  let bytes = 0;
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    if (code < 0x80) bytes++;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff && text.charCodeAt(index + 1) >= 0xdc00 && text.charCodeAt(index + 1) <= 0xdfff) { bytes += 4; index++; }
    else bytes += 3;
  }
  return bytes;
}

async function digest(value) {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value))), byte => byte.toString(16).padStart(2, '0')).join('');
}

function holdsDrawing(text) {
  if (/<metadata id="rapier-draw"/.test(text)) return true;
  for (const match of text.matchAll(/data:image\/svg\+xml(?:;base64)?,[^\s"'<>)]{16,}/gi)) {
    if (svgDataPrefix(match[0], 16384).includes('<metadata id="rapier-draw"')) return true;
  }
  return false;
}

const fileSource = async (text, docKind) => docKind === 'markdown' && /<!-- (?:rapier-word|md-comments):v|rapier-ledger/.test(text) ? packedSource(withoutTakenOut(text)) : text;

function pictureWithoutPlace(url) {
  const comma = url.indexOf(',') + 1;
  let placed, small;
  try {
    const given = decodeDataImage(url);
    placed = withoutLocation(given); small = withoutPreview(placed?.bytes || given);
  } catch { return url; }
  if (!placed?.removed && !small.removed) return url;
  return url.slice(0, comma) + encodeBase64(small.bytes);
}
const EXPORT_HEADERS = Object.freeze({'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': 'sandbox', 'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex'});
function exportedFile(request, headers, {name, mimeType, bytes: size}, bytes) {
  const said = encodeURIComponent(name).replace(/['()*]/g, char => '%' + char.charCodeAt(0).toString(16).toUpperCase());
  return new Response(request.method === 'HEAD' ? null : bytes, {headers: {...headers, 'Content-Type': mimeType + (mimeType.startsWith('text/') ? '; charset=utf-8' : ''),
    'Content-Length': String(size), 'Content-Disposition': "attachment; filename*=UTF-8''" + said}});
}
async function exportFile(env, { format, filename, docKind, text, source, selectionText, base, file: supplied, signal }) {
  signal?.throwIfAborted();
  if (!supplied && ['markdown', 'html'].includes(format)) text = await fileSource(text, docKind);
  if (!supplied && format === 'html' && docKind === 'markdown') text = await picturesWritten(text, pictureWithoutPlace);
  let file;
  if (supplied) file = supplied;
  else if (format === 'markdown') file = { name: exportFilename(filename, format), mimeType: docKind === 'markdown' ? 'text/markdown' : 'text/plain', bytes: encoder.encode(text) };
  else if (format === 'html') {
    try {
      if (!env.ASSETS?.fetch) return { reason: 'export_page_unavailable' };
      const carries = docKind === 'markdown' ? [...(holdsDrawing(text) ? ['drawing'] : []),
        ...portableNeeds(text, {base: typeof base === 'string' ? base : base?.text, flowchart: fence => parseFlowchart(fence).ok === true})] : [];
      const carried = await exportTemplate(env.ASSETS, carries, async etag => {
        const response = await env.ASSETS.fetch(new Request('https://rapier.internal/rapier.html', {signal,
          ...(etag ? {headers: {'If-None-Match': etag}} : {})}));
        if (response?.status === 304 && etag) {
          if (response.headers.has('Content-Type') && !/^text\/html(?:;|$)/i.test(response.headers.get('Content-Type'))) throw new Error('export page type changed');
          return {unchanged: true, etag: response.headers.get('ETag')};
        }
        if (!response?.ok || !/^text\/html(?:;|$)/i.test(response.headers.get('Content-Type') || '')) throw new Error('export page unavailable');
        return {page: await readTextBody(response, MAX_EXPORT_BYTES, 'export page', 'EXPORT_PAGE_TOO_LARGE', false, signal), etag: response.headers.get('ETag')};
      }, signal);
      const options = {...(base ? {base} : {}), ...(['markdown', 'text', 'code'].includes(docKind) ? {kind: docKind} : {})};
      let bytes = encoder.encode(wrap(carried, text, filename, options));
      if (bytes.byteLength > MAX_EXPORT_BYTES) bytes = encoder.encode(wrap(carried, text, filename, {...options, readable: ''}));
      file = { name: exportFilename(filename, format), mimeType: 'text/html', bytes, fidelity: {...exportFidelity(format, docKind), carries} };
    } catch (error) {
      return error?.code === 'EXPORT_PAGE_TOO_LARGE' ? { reason: 'export_too_large', limitBytes: MAX_EXPORT_BYTES } : { reason: 'export_page_unavailable' };
    }
  } else if (format === 'txt') {
    const renderer = env.EXPORT_RENDERER || exportRenderer();
    if (!renderer) return { reason: 'export_render_unavailable' };
    try {
      const rendered = await renderer.renderText(text, { filename, docKind });
      file = { name: exportFilename(filename, format), mimeType: 'text/plain',
        bytes: encoder.encode(rendered.text), ...(rendered.fidelity ? { fidelity: rendered.fidelity } : {}) };
    } catch (error) { return { reason: error?.code === 'export_render_limit' ? 'export_render_limit' : 'export_render_unavailable' }; }
  } else if (format === 'svg') {
    try {
      const {exportSvgFromMarkdown} = await import('./svg-export.mjs');
      file = await exportSvgFromMarkdown({text, source, selectionText, filename, docKind, signal});
      if (!file?.bytes) return {reason: file?.reason || 'export_unavailable'};
    } catch (error) {
      if (error?.name === 'AbortError') throw error;
      return {reason: 'export_render_unavailable'};
    }
  } else return { reason: 'export_format_invalid' };
  signal?.throwIfAborted();
  file.fidelity ||= exportFidelity(format, docKind);
  return file.bytes.byteLength > MAX_EXPORT_BYTES
    ? { reason: 'export_too_large', limitBytes: MAX_EXPORT_BYTES, byteLength: file.bytes.byteLength } : file;
}
async function clipboardText(env, {format, text, filename, docKind}) {
  if (format === 'markdown' || format === 'complete' || docKind !== 'markdown') return {text: await fileSource(text, docKind)};
  const renderer = env.EXPORT_RENDERER || exportRenderer();
  if (format === 'plain') return renderer ? {text: (await renderer.renderText(text, {filename, docKind})).text} : null;
  return typeof renderer?.renderHtml === 'function' ? renderer.renderHtml(text, {filename, docKind}) : null;
}
const base64url = bytes => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const exportHandle = (address, grant) => 'rpexp_' + address + '.' + grant.id;
async function exportToken(address, grant, env) {
  const key = await editorSecretHmacKey(editorSecret(env), 'rapier-export-v1:');
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(grant.id + ':' + grant.owner)));
  return 'rpexp_' + address + '.' + base64url(mac);
}
async function createExportGrant(file, owner, address, env, bearer = false, authority = null) {
  const grant = {id: file.id || mintId('export_'), owner, name: file.name, mimeType: file.mimeType,
    bytes: file.bytes.byteLength, parts: Math.ceil(file.bytes.byteLength / CHUNK_CHARS), expiresAt: Date.now() + DAY,
    sha256: Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', file.bytes)), byte => byte.toString(16).padStart(2, '0')).join('')};
  if (bearer || address && editorSecret(env)) grant.hash = await digest(await exportToken(address, grant, env));
  if (!bearer && authority && Object.keys(authority).length) grant.authority = authority;
  return grant;
}
function newCapability(env) {
  const capability = 'rpr_' + base64url(crypto.getRandomValues(new Uint8Array(32))).slice(0, 43);
  if (typeof env?.DOCUMENTS?.newUniqueId !== 'function') return capability;
  const id = String(env.DOCUMENTS.newUniqueId());
  return /^[a-f0-9]{64}$/.test(id) ? capability + base64url(Uint8Array.from(id.match(/../g), pair => parseInt(pair, 16))) : capability;
}
const ADDRESS_CHARS = 'rpr_'.length + 22, HANDLE_CHARS = 'rpr_'.length + 43;
const objectIdOf = handle => typeof handle === 'string' && handle.length === HANDLE_CHARS + 43
  ? Array.from(fromBase64url(handle.slice(HANDLE_CHARS)), byte => byte.toString(16).padStart(2, '0')).join('') : null;
const workspaceAddress = async (handle, ownerKey) => {
  const id = objectIdOf(handle);
  return id ? 'u' + id : digest(ownerKey + ':' + handle.slice(0, ADDRESS_CHARS));
};

const anonymousOwner = handle => digest('bearer:' + handle.slice(0, ADDRESS_CHARS));
const objectIdSuffix = head => UNIQUE_ADDRESS.test(head?.objectAddress || '')
  ? base64url(Uint8Array.from(head.objectAddress.slice(1).match(/../g), pair => parseInt(pair, 16))) : '';
async function linkCapability(head, env) {
  if (env.ACCESS_PROFILE === true) return head.prefix +
    base64url(Uint8Array.from((await digest('access-owner-link:' + head.ownerKey + ':' + head.capabilityHash)).match(/../g), byte => parseInt(byte, 16))).slice(0, 21) +
    objectIdSuffix(head);
  const key = await editorSecretHmacKey(editorSecret(env), 'rapier-owner-link:');
  const tag = new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(head.ownerKey + ':' + head.capabilityHash)));
  return head.prefix + base64url(tag).slice(0, 21) + objectIdSuffix(head);
}
const OWNER_NAME_KEPT_MS = 30 * DAY, MAX_EXPIRED_OWNER_DOCUMENTS = 256, OWNER_SAVED_COPY_MS = 30 * DAY, SAVED_NOTE_MS = 60000;
const SAVED_FILE_ID = /^(?:sediment:\/\/)?[A-Za-z0-9_.:-]{1,128}$/;
const savedCopyOf = value => plain(value) && typeof value.fileId === 'string' && SAVED_FILE_ID.test(value.fileId) &&
  Number.isSafeInteger(value.revision) && value.revision >= 0 && Number.isSafeInteger(value.at) ? {fileId: value.fileId, revision: value.revision, at: value.at} : null;
const ownerRowKeepUntil = row => Math.max(Number.isSafeInteger(row?.lastUsedAt) ? row.lastUsedAt + OWNER_NAME_KEPT_MS : row?.expiredAt ?? row?.expiresAt ?? 0,
  savedCopyOf(row?.saved) ? Math.max(row.lastUsedAt || 0, row.saved.at) + OWNER_SAVED_COPY_MS : 0);
const ownerDocumentsObject = (env, ownerKey) =>
  env?.BUDGET?.get && env?.BUDGET?.idFromName && /^[a-f0-9]{64}$/.test(ownerKey || '')
    ? env.BUDGET.get(env.BUDGET.idFromName('owner-documents:' + ownerKey))
    : null;
const OWNER_NOTE_RETRY_MS = [0, 120, 400];
async function noteOwnerDocument(env, ownerKey, entry) {
  const object = ownerDocumentsObject(env, ownerKey);
  if (!object) return false;
  for (const wait of OWNER_NOTE_RETRY_MS) {
    if (wait) await new Promise(resolve => setTimeout(resolve, wait));
    try {
      if ((await object.fetch(new Request('https://rapier.internal/owner-documents', {
        method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(entry),
      }))).ok) return true;
    } catch {}
  }
  return false;
}
async function listOwnerDocuments(env, ownerKey) {
  const object = ownerDocumentsObject(env, ownerKey);
  if (!object) return null;
  const response = await object.fetch(new Request('https://rapier.internal/owner-documents', {
    method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({op: 'list'}),
  }));
  return response.ok ? (await parseJsonStream(response, {inlineBytes: 65536}))?.documents || [] : null;
}
const KEPT_VERDICT_MS = 10 * 60000, KEPT_MISS_MS = 5 * 60000, KEPT_VERDICTS = new Map();
const keptAuthority = async authority => Object.freeze({...ANONYMOUS, scopes: authority.scopes, kept: true, keeper: await digest(authority.ownerId)});
async function bearerWorkspace(env, document, {withGone = false} = {}) {
  const ownerKey = await anonymousOwner(document), address = await workspaceAddress(document, ownerKey);
  try {
    const response = await documentObject(env, address).fetch(new Request('https://rapier.internal/task/authority', {
      method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({ownerKey, capabilityHash: await digest(document)})}));
    const answer = response.ok ? await response.json() : null;
    return answer?.admitted === true && answer.bearer === true ? {address, filename: answer.filename, expiresAt: answer.expiresAt} : withGone && answer?.gone === true ? {gone: true} : null;
  } catch { return null; }
}
async function keptKey(env, usage) {
  const secret = editorSecret(env); if (!secret) return null;
  return crypto.subtle.importKey('raw', await crypto.subtle.digest('SHA-256', editorSecretKeyMaterial(secret, 'rapier-kept-document-v1:')), {name: 'AES-GCM'}, false, [usage]);
}
async function sealKept(env, document) {
  const key = await keptKey(env, 'encrypt'); if (!key) return null;
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = new Uint8Array(await crypto.subtle.encrypt({name: 'AES-GCM', iv}, key, encoder.encode(document)));
  const sealed = new Uint8Array(iv.length + cipher.length);
  sealed.set(iv, 0); sealed.set(cipher, iv.length);
  return base64url(sealed);
}
async function openKept(env, sealed) {
  try {
    const key = await keptKey(env, 'decrypt'), bytes = fromBase64url(sealed);
    if (!key || bytes.length <= 12) return null;
    const document = new TextDecoder().decode(await crypto.subtle.decrypt({name: 'AES-GCM', iv: bytes.slice(0, 12)}, key, bytes.slice(12)));
    return WORKSPACE_HANDLE.test(document) ? document : null;
  } catch { return null; }
}
async function keptDocument(env, authority, document) {
  if (authority?.source !== 'oauth' || typeof authority.ownerId !== 'string' || !authority.ownerId || !WORKSPACE_HANDLE.test(document || '')) return false;
  const ownerKey = await digest(authority.ownerId), cacheKey = ownerKey + ':' + await digest(document), now = Date.now();
  const known = KEPT_VERDICTS.get(cacheKey);
  if (known && known.until > now) return known.kept;
  const found = await bearerWorkspace(env, document);
  const keeping = found && typeof found.filename === 'string' && found.filename && Number.isSafeInteger(found.expiresAt) &&
    (!authority.grantUnchecked || await oauthGrantCurrent(authority.grant, env));
  if (keeping) {
    const kept = await sealKept(env, document);
    if (kept) await noteOwnerDocument(env, ownerKey, {op: 'put', address: found.address, name: found.filename, lastUsedAt: now, expiresAt: found.expiresAt, kept});
  }
  if (KEPT_VERDICTS.size >= 4096) KEPT_VERDICTS.delete(KEPT_VERDICTS.keys().next().value);
  KEPT_VERDICTS.set(cacheKey, {kept: !!found, until: now + (found ? KEPT_VERDICT_MS : KEPT_MISS_MS)});
  return !!found;
}
async function keptRowNow(env, row) {
  const document = typeof row?.kept === 'string' ? await openKept(env, row.kept) : null, found = document && await bearerWorkspace(env, document, {withGone: true});
  return found?.gone ? {gone: true} : found ? {document, filename: found.filename, expiresAt: found.expiresAt} : null;
}
const keptRowDocument = async (env, row) => (await keptRowNow(env, row))?.document || null;
const MAX_KEPT_NAME_REFRESH = 24;
const toolChallengeOf = (challenge, description) => /\berror="/.test(challenge || '') ? challenge
  : `${challenge}, error="invalid_token", error_description="${description}"`;
function connectable(result, request, env, door, authority) {
  if (door !== '/mcp' || authority?.source !== 'anonymous' || env.ACCESS_PROFILE === true) return result;
  let challenge;
  try { challenge = oauthOrigin(env) && oauthChallenge(request, env).headers.get('WWW-Authenticate'); } catch { return result; }
  return challenge ? {...result, _meta: {...result._meta, 'mcp/www_authenticate': [toolChallengeOf(challenge, 'Connect Rapier to reopen your documents in any chat.')]}} : result;
}
const MAX_OPEN_NAME_MATCHES = 10;
function matchOwnerDocumentsByName(rows, wanted) {
  const exact = rows.filter(row => row.name === wanted);
  if (exact.length) return exact;
  const entity = {amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' '};
  const fold = value => value.replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z]+));/gi, (all, dec, hex, name) =>
    dec ? String.fromCodePoint(Math.min(Number(dec), 0x10ffff)) : hex ? String.fromCodePoint(Math.min(parseInt(hex, 16), 0x10ffff)) : entity[name.toLowerCase()] ?? all)
    .normalize('NFC').replace(/[\u2010-\u2015\u2212]/g, '-').replace(/\s+/g, ' ').trim().toLowerCase();
  const wantedFold = fold(wanted);
  const folded = rows.filter(row => typeof row.name === 'string' && fold(row.name) === wantedFold);
  if (folded.length) return folded;
  const stem = value => fold(value).replace(/\.md$/, '');
  const wantedStem = stem(wanted);
  if (!wantedStem) return [];
  const hasMdOrNone = value => !/\.[a-z0-9]{1,8}$/i.test(value) || /\.md$/i.test(value);
  return rows.filter(row => typeof row.name === 'string' && hasMdOrNone(wanted) && hasMdOrNone(row.name) && stem(row.name) === wantedStem);
}
const signedInOwnerAuthority = (authority, env) =>
  Boolean(authority && typeof authority.ownerId === 'string' && authority.ownerId &&
    (['oauth', 'server'].includes(authority.source) || env?.ACCESS_PROFILE === true && ['access', 'browser'].includes(authority.source)));
const LEGACY_MISS_MS = 10 * 60_000, legacyMisses = new Map();
async function adoptLegacyDocument(env, address) {
  if (typeof env?.DOOR_LEGACY_ORIGIN !== 'string' || typeof env?.DOOR_FORWARD_SECRET !== 'string' || env.DOOR_FORWARD_SECRET.length < 32 ||
      !/^[a-f0-9]{64}$/.test(address || '') || !env.DOCUMENTS?.get) return false;
  const missed = legacyMisses.get(address);
  if (missed && missed > Date.now()) return false;
  try {
    const response = await fetch(new Request(new URL('/__rapier/legacy-export', env.DOOR_LEGACY_ORIGIN), {method: 'POST', redirect: 'manual',
      headers: {'Content-Type': 'application/json', 'X-Rapier-Forward-Secret': env.DOOR_FORWARD_SECRET}, body: JSON.stringify({address})}));
    const held = response.ok ? await response.json() : null;
    if (!Array.isArray(held?.rows)) { legacyMisses.set(address, Date.now() + LEGACY_MISS_MS); return false; }
    const imported = await documentObject(env, address).fetch(new Request('https://rapier.internal/legacy-import', {
      method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({rows: held.rows})}));
    return imported.ok && (await imported.json())?.imported === true;
  } catch { return false; }
}

async function ownerDocumentsNamed(env, authority, wanted, request) {
  const ownerKey = await digest(authority.ownerId);
  const listed = await listOwnerDocuments(env, ownerKey);
  if (listed === null) return null;
  const now = Date.now(), liveRows = [], expiredRows = [], savedRows = [];
  const keptNow = new Map();
  await Promise.all(listed.filter(row => plain(row) && typeof row.kept === 'string' && !row.expiredAt && /^u?[a-f0-9]{64}$/.test(row.address || ''))
    .sort((a, b) => (b.lastUsedAt || 0) - (a.lastUsedAt || 0)).slice(0, MAX_KEPT_NAME_REFRESH).map(async row => {
      const current = await keptRowNow(env, row);
      keptNow.set(row.address, current);
      if (!current || typeof current.filename !== 'string' || !current.filename || !Number.isSafeInteger(current.expiresAt)) return;
      if (current.filename === row.name && current.expiresAt === row.expiresAt) return;
      await noteOwnerDocument(env, ownerKey, {op: 'put', address: row.address, name: current.filename, lastUsedAt: row.lastUsedAt, expiresAt: current.expiresAt, kept: row.kept});
      row.name = current.filename; row.expiresAt = current.expiresAt;
    }));
  for (const row of listed) {
    if (!plain(row) || typeof row.name !== 'string' || !/^u?[a-f0-9]{64}$/.test(row.address || '')) continue;
    if (row.expiredAt || !(row.expiresAt > now) && typeof row.kept !== 'string') {
      expiredRows.push({...row, expiredAt: row.expiredAt ?? row.expiresAt ?? now});
      if (savedCopyOf(row.saved)) savedRows.push(row);
    } else liveRows.push(row);
  }
  const liveCandidates = matchOwnerDocumentsByName(liveRows, wanted)
    .sort((a, b) => (b.lastUsedAt || 0) - (a.lastUsedAt || 0));
  const admitted = [];
  let disconnected = false;
  for (const row of liveCandidates) {
    const keptState = typeof row.kept !== 'string' ? null : keptNow.has(row.address) ? keptNow.get(row.address) : await keptRowNow(env, row);
    const keptValue = keptState?.document;
    const resolved = typeof row.kept !== 'string' ? await resolveOwnerLink(env, row.address, authority, undefined, {byName: true})
      : keptValue ? {document: keptValue, kept: true} : keptState?.gone && savedCopyOf(row.saved) ? {gone: true}
      : row.expiresAt > now ? {disconnected: true} : {expired: true, expiresAt: row.expiresAt};
    if (resolved?.document) {
      const editorUrl = authority.source === 'server' && env.LOCAL_EDITOR_PAGE !== true ? null : new URL('/d/' + pageId(row.address), request.url).href;
      admitted.push({
        document: resolved.document,
        filename: typeof resolved.filename === 'string' && resolved.filename ? resolved.filename : row.name,
        lastUsedAt: Number.isSafeInteger(row.lastUsedAt) ? row.lastUsedAt : now,
        editorUrl, kept: resolved.kept === true,
      });
    } else if (resolved?.expired) {
      const expiredAt = Number.isSafeInteger(resolved.expiresAt) ? resolved.expiresAt : row.expiresAt ?? now;
      await noteOwnerDocument(env, ownerKey, {op: 'expire', address: row.address, name: row.name, lastUsedAt: row.lastUsedAt, expiresAt: row.expiresAt, expiredAt});
      expiredRows.push({...row, expiredAt});
      if (savedCopyOf(row.saved)) savedRows.push(row);
    } else if (resolved?.gone) {
      if (savedCopyOf(row.saved)) savedRows.push(row);
      else await noteOwnerDocument(env, ownerKey, {op: 'delete', address: row.address});
    } else if (resolved?.disconnected) {
      disconnected = true;
    }
  }
  return {admitted, expiredRows, savedRows, disconnected, ownerKey};
}

async function resolveOwnerLink(env, address, authority, capabilityHash, {byName = false} = {}) {
  if (!signedInOwnerAuthority(authority, env)) return null;
  const ownerKey = await digest(authority.ownerId), connectionKey = authority.source === 'oauth' ? await digest(authority.connectionId) : undefined;
  const ask = () => documentObject(env, address).fetch(new Request('https://rapier.internal/owner-link', {method: 'POST',
    body: JSON.stringify({ownerKey, connectionKey, oauthGrant: authority.grant, capabilityHash, workspaceAddress: address, ...(byName ? {byName: true} : {}), ...(authority.access ? {access: authority.access} : {})})}));
  let response = await ask();
  if (response.ok) {
    const answer = await response.json();
    if (answer?.gone && await adoptLegacyDocument(env, address)) response = await ask(); else return answer;
  }
  return response.ok ? response.json() : null;
}

const pageId = address => (UNIQUE_ADDRESS.test(address) ? 'wu_' : 'ws_') +
  base64url(Uint8Array.from(address.slice(UNIQUE_ADDRESS.test(address) ? 1 : 0).match(/../g), pair => parseInt(pair, 16)));
const pageAddress = id => (id.startsWith('wu_') ? 'u' : '') +
  Array.from(fromBase64url(id.slice('ws_'.length)), byte => byte.toString(16).padStart(2, '0')).join('');
async function rotatedCapability(capability, env) {
  if (env.ACCESS_PROFILE === true) return capability.slice(0, ADDRESS_CHARS) +
    base64url(Uint8Array.from((await digest('access-rotation:' + capability)).match(/../g), byte => parseInt(byte, 16))).slice(0, 21) +
    capability.slice(HANDLE_CHARS);
  const key = await editorSecretHmacKey(editorSecret(env), 'rapier-rotation-v1:');
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(capability)));
  return capability.slice(0, ADDRESS_CHARS) + base64url(mac).slice(0, 43 - 22) + capability.slice(HANDLE_CHARS);
}
const ROTATE = 'document.rotate_capability';
const OWN_ROUND = new Set(['document.sync', 'document.commit']);

const CREATE_TOKEN = /^[A-Za-z0-9_-]{1,128}$/;
function createTokenRefusal(token) {
  if (!CREATE_TOKEN.test(token)) return 'createToken must be 1 to 128 URL-safe characters (A-Z a-z 0-9 _ -).';
  return null;
}
function secretTokenRefusal(token) {
  if (!/^[A-Za-z0-9_-]{22,128}$/.test(token)) return 'Without a connection, a createToken must be 22 to 128 URL-safe characters (A-Z a-z 0-9 _ -) that you generated at random.';
  if (new Set(token).size < 8) return 'Generate createToken at random: this one has too few distinct characters to keep the workspace private.';
  return null;
}
async function tokenCapability(token, env, ownerNamespace) {
  const payload = encoder.encode(ownerNamespace ? 'rapier-create:' + ownerNamespace + ':' + token : 'rapier-create-v2:' + token);
  const secret = editorSecret(env);
  let raw;
  if (secret) {
    const key = await editorSecretHmacKey(secret, 'rapier-create-v2:');
    raw = new Uint8Array(await crypto.subtle.sign('HMAC', key, payload));
  } else {
    raw = new Uint8Array(await crypto.subtle.digest('SHA-256', payload));
  }
  return 'rpr_' + base64url(raw).slice(0, 43);
}
async function takeIdOf(capability) {
  return 'take_' + (await digest(String(capability ?? '').slice(0, ADDRESS_CHARS))).slice(0, 32);
}
const mintId = prefix => prefix + crypto.randomUUID().replaceAll('-', '');

function snapshot(state, collaboration, viewIntent, visualIntent, exportIntent, editorIntent) {
  const compare = state.compare ? { id: state.compare.id, revision: state.compare.revision, baseline: state.compare.baseline, incoming: state.compare.incoming, name: state.compare.name, ...(state.compare.turnId ? {turnId: state.compare.turnId} : {}), changes: state.compare.changes.map(({ id, start, end, incomingStart, incomingEnd, removed, inserted }) => ({ id, start, end, incomingStart, incomingEnd, removed, inserted })) } : null;
  if (collaboration?.drawingIntent?.drawingPatch) {
    const {drawingPatch, ...drawingIntent} = collaboration.drawingIntent;
    collaboration = {...collaboration, drawingIntent};
  }
  return { documentId: state.documentId, revision: state.revision, text: state.text, filename: state.filename, docKind: state.docKind, journal: pageJournal(state.text, state.journal), historyComplete: state.history.complete === true, compare, collaboration, viewIntent: viewIntent || null, ...(visualIntent ? {visualIntent} : {}), ...(exportIntent ? {exportIntent} : {}), ...(editorIntent ? {editorIntent} : {}) };
}

function snapshotJournalRow(row) {
  return {
    id: row.id,
    revision: row.revision,
    baseRevision: row.baseRevision,
    actor: row.actor,
    authorKind: row.author?.kind,
    authorId: row.author?.id,
    createdAt: row.createdAt,
    splices: row.splices.map(s => ({pos: s.pos, removed: s.removed, inserted: s.inserted})),
  };
}

function sameJournalRow(row, snap) {
  if (!row || row.id !== snap.id || row.revision !== snap.revision || row.baseRevision !== snap.baseRevision ||
      row.actor !== snap.actor || !row.author || row.author.kind !== snap.authorKind || row.author.id !== snap.authorId ||
      row.createdAt !== snap.createdAt || !Array.isArray(row.splices) || row.splices.length !== snap.splices.length) return false;
  for (let i = 0; i < snap.splices.length; i++) {
    const a = row.splices[i], b = snap.splices[i];
    if (!a || a.pos !== b.pos || a.removed !== b.removed || a.inserted !== b.inserted) return false;
  }
  return true;
}

function workspaceMetadata(state, start = null, prior = null) {
  const head = {filename: state?.filename, docKind: state?.docKind};
  if (!_rapierValidMetadata(head) || !Array.isArray(state?.journal) || typeof state.text !== 'string' ||
      !Number.isSafeInteger(state.revision) || state.revision < 0) throw failure('CORRUPT_WORKSPACE', 'The stored document history is invalid.');
  let stopAt = 0;
  if (prior && prior.documentId === state.documentId && state.journal.length >= prior.rows.length) {
    let prefixMatches = true;
    for (let i = 0; i < prior.rows.length; i++) {
      if (!sameJournalRow(state.journal[i], prior.rows[i])) { prefixMatches = false; break; }
    }
    if (prefixMatches) stopAt = prior.rows.length;
  }
  let source = state.text, revision = state.revision;
  for (let index = state.journal.length - 1; index >= stopAt; index--) {
    const row = state.journal[index];
    if (!row || row.revision !== revision || row.revision < 1 || row.baseRevision !== revision - 1 ||
        !row.author || row.author.kind !== row.actor || typeof row.author.id !== 'string' || !row.author.id ||
        !(row.createdAt === null || Number.isSafeInteger(row.createdAt) && row.createdAt >= 0))
      throw failure('CORRUPT_WORKSPACE', 'The stored canonical act is incomplete.');
    source = transformSplices(source, row.splices, true);
    if (source === null) throw failure('CORRUPT_WORKSPACE', 'The stored document source does not replay.');
    revision = row.baseRevision;
  }
  if (stopAt > 0) {
    if (source !== prior.text || revision !== prior.revision)
      throw failure('CORRUPT_WORKSPACE', 'The stored document source does not replay.');
    if (stopAt === state.journal.length && prior.effectStamp === journalEffectStamp(state.journal) &&
        prior.start && prior.head && prior.head.filename === head.filename && prior.head.docKind === head.docKind &&
        (start === null || canonicalJson(start) === canonicalJson(prior.start))) {
      sourceFacts(state.text);
      return {start: prior.start, head: prior.head, verified: prior};
    }
    source = prior.sourceStart;
    revision = prior.baseRevision;
  }
  if (start === null) {
    start = {...head};
    for (let index = state.journal.length - 1; start && index >= 0; index--)
      start = _rapierTransformMetadata(start, state.journal[index].metadata, true);
  }
  const records = state.journal.map(row => ({splices: row.splices, ...(Object.hasOwn(row, 'authored') ? {authored: row.authored} : {}), ...(row.metadata ? {metadata: row.metadata} : {}), transaction: row}));
  try { if (records.some(row => Object.hasOwn(row, 'authored'))) authoredHistory(source, records); }
  catch (_) { throw failure('CORRUPT_WORKSPACE', 'The stored authored placement does not replay.'); }
  const replayed = start && _rapierReplayMetadata(start, records);
  if (!replayed || canonicalJson(replayed) !== canonicalJson(head)) throw failure('CORRUPT_WORKSPACE', 'The stored document metadata does not replay.');
  sourceFacts(state.text);
  const nextPrior = {
    documentId: state.documentId,
    text: state.text,
    revision: state.revision,
    sourceStart: source,
    baseRevision: revision,
    start,
    head,
    effectStamp: journalEffectStamp(state.journal),
    rows: stopAt > 0 && state.journal.length === prior.rows.length
      ? prior.rows
      : stopAt > 0
        ? prior.rows.concat(state.journal.slice(stopAt).map(snapshotJournalRow))
        : state.journal.map(snapshotJournalRow),
  };
  return {start, head, verified: nextPrior};
}

function journalEffectStamp(journal) {
  let stamp = '';
  for (const row of journal) {
    stamp += (row.operation || '') + '\u0002' + (row.reverts || '') + '\u0002' + (row.reapplies || '') + '\u0002' +
      (row.sourceTransactionId || '') + '\u0002' + (Array.isArray(row.sourceTransactionIds) ? row.sourceTransactionIds.join('\u0001') : '') + '\u0002' +
      (row.metadata === undefined ? '' : canonicalJson(row.metadata)) + '\u0002' +
      (row.authored === undefined ? '' : canonicalJson(row.authored)) + '\n';
  }
  return stamp;
}

function requireWorkspaceFormat(head) {
  if (head?.stateFormat !== WORKSPACE_STATE_FORMAT)
    throw failure('UNSUPPORTED_WORKSPACE_FORMAT', 'This workspace uses an unsupported history format. Open a new workspace from an exported copy.');
}

const VERIFIED_STATES = new WeakMap();

export function readWorkspaceState(head, envelope) {
  requireWorkspaceFormat(head);
  if (!plain(envelope) || envelope.format !== WORKSPACE_STATE_FORMAT)
    throw failure('UNSUPPORTED_WORKSPACE_FORMAT', 'The stored workspace uses an unsupported history format.');
  if (!plain(envelope.state) || !_rapierValidMetadata(envelope.metadata?.start) || !_rapierValidMetadata(envelope.metadata?.head))
    throw failure('CORRUPT_WORKSPACE', 'The stored workspace metadata is incomplete.');
  const metadata = workspaceMetadata(envelope.state, envelope.metadata.start);
  if (canonicalJson(metadata.head) !== canonicalJson(envelope.metadata.head))
    throw failure('CORRUPT_WORKSPACE', 'The stored workspace metadata does not match its head.');
  VERIFIED_STATES.set(envelope.state, metadata.verified);
  return envelope.state;
}

function retainEditorReceipt(head, request, receipt) {
  const held = (head.editorReceipts || []).filter(row => row.receipt.id !== receipt.id &&
    !(['applied', 'held'].includes(receipt.status) && receipt.preference && row.receipt.preference === receipt.preference));
  const metadata = {kind: 'editor', id: request.id, documentId: request.documentId, revision: request.revision,
    operation: request.operation, ...(request.preference ? {preference: request.preference, value: request.value} : {action: request.action}),
    ...(request.page_id !== undefined ? {page_id: request.page_id} : {}),
    ...(request.offset !== undefined ? {offset: request.offset, limit: request.limit} : {})};
  head.editorReceipts = [...held, {request: metadata, receipt}].slice(-EDITOR_LIMITS.receipts);
}

function returnedEditorFact(row) {
  return {...row.request, receipt: row.receipt};
}

function agentReport(head) {
  const call = head?.agentCall;
  return call ? { agent: { id: call.id, ago: Math.max(0, Date.now() - call.at), operation: call.operation, ...(call.kind ? { kind: call.kind } : {}), ...(call.name ? { name: call.name } : {}) } } : {};
}


function pairingReport(head) {
  const now = Date.now(), pairing = head.pairing;
  if (pairing?.confirmedUntil > now) return !head.bearer && pairing.ownerRequired
    ? {status: 'owner_approval_required', next: 'The person approves at owner_approval_url, then chooses ALLOW. Their typing reaches you only after that.'}
    : {status: 'awaiting_allow', next: 'The person chooses ALLOW on the page. Their typing stays in their browser until then.'};
  if (head.pairedAt) return head.collaboration?.presence?.active && head.collaboration.presence.expiresAt > now
    ? {status: 'paired', page: 'reporting', pairedAt: new Date(head.pairedAt).toISOString()}
    : {status: 'paired', page: 'silent', pairedAt: new Date(head.pairedAt).toISOString(),
      next: 'The paired page is not reporting, so its unsent typing stays in that browser until it does: wait for it with read {document, after_revision, wait_ms}.'};
  if (pairing?.codeUntil > now) return {status: 'code_shown', next: 'The person\'s page shows a code. show {target:"pair", code} pairs it.'};
  return {status: 'none'};
}

function drawingTurn(value) {
  return value ? Object.fromEntries(['id', 'transactionId', 'documentId', 'revision', 'status', 'presentation', 'occurrence', 'reference', 'reason']
    .filter(field => value[field] !== undefined).map(field => [field, value[field]])) : null;
}

function materialWait(value, editorUrl, named = true, apps = false) {
  const seconds = MATERIAL_LIMITS.lifetimeMs / 1000;
  const retry = named ? 'retry this exact call with the same operation_id'
    : 'read the document (this call had no operation_id, so retrying it would paint again, and the painting is done once it is in the text)';
  const pairing = value.pairing?.status, then = ' Then ' + retry + ' within ' + seconds + ' seconds. After that it expires and nothing is drawn.';
  return {...(editorUrl ? {editor_url: editorUrl} : {}), wait_ms: MATERIAL_LIMITS.lifetimeMs, next: value.collaboration?.presence?.active
    ? 'An open editor is painting this. To collect the result, ' + retry + ' within ' + seconds + ' seconds.'
    : pairing === 'code_shown' ? 'An editor is open but not paired. Ask for its code and send show {target:"pair", code}' + then
    : pairing === 'awaiting_allow' || pairing === 'owner_approval_required' ? 'An editor is pairing. ' + value.pairing.next.replace(/\.$/, '') + then
    : pairing === 'paired' ? 'The paired editor is not reporting, so wait for it with read {document, after_revision, wait_ms}' + then
    : apps ? 'No editor is open yet, so call open {document}, which shows Rapier\'s view in this chat to paint it, then ' + retry +
      ' within ' + seconds + ' seconds. Give editor_url only when read {state:true} shows human.water "unavailable" or no view shows.'
    : 'No editor is open. ' + (editorUrl ? 'The person opens editor_url (or an MCP Apps host shows the editor)' : 'An MCP Apps host shows the editor') + ' within ' + seconds +
      ' seconds to finish this paint. Then ' + retry + '. After that it expires and nothing is drawn.'};
}

function materialReport(head) {
  const intent = head.materialIntent;
  if (intent?.status === 'pending' && intent.expiresAt > Date.now())
    return {status: 'waiting', expires_in_ms: intent.expiresAt - Date.now(), next: 'Waiting for a visible editor.'};
  if (intent?.status === 'refused' || head.materialEnded) {
    const ended = head.materialEnded;
    const reason = intent?.reason || ended.reason;
    const field = intent?.field || ended?.field;
    return {status: reason === 'material_request_expired' ? 'expired' : 'ended', reason,
      ...(field ? {field} : {}),
      next: 'Nothing was drawn. Reread the target, then retry with a new operation_id once an editor is open.'};
  }
  return null;
}

function collaborationSummary(value) {
  const presence = value.presence;
  return {...(value.drawingIntent ? {drawingIntent: drawingTurn(value.drawingIntent)} : {}), agentPresence: value.agentPresence,
    presence: presence ? {active: presence.active, editing: presence.editing, revision: presence.revision, expiresAt: presence.expiresAt} : null};
}

function collaborationContext(value) {
  const {agentPresence, ...context} = collaborationSummary(value);
  return context;
}


function envelope(value, head, meta = {}, { modelFacing = false, fallbackCollaboration = true } = {}) {
  if (head) meta = {...meta, editorIssuedAt: head.editorIssuedAt ?? head.createdAt,
    ...(head.fileHydration ? {fileHydration: {id: head.fileHydration.id, baseRevision: head.fileHydration.baseRevision,
      status: head.fileHydration.status === 'pending' && head.revision !== head.fileHydration.baseRevision ? 'superseded' : head.fileHydration.status}} : {})};
  if (head?.line && meta.snapshot) meta = {...meta, snapshot: {...meta.snapshot, line: head.line, lineBase: head.lineBase, ...(head.lines ? {lines: head.lines} : {}), ...(unnamed(head) ? {unnamed: true} : {})}};
  const isError = value.isError || ['refused', 'invalid', 'conflict', 'yielded', 'target_gone'].includes(value.outcome);
  let collaboration = value.collaboration ?? (fallbackCollaboration ? modelFacing ? head?.collaborationContext : head?.collaboration : undefined);
  if (modelFacing && collaboration?.drawingIntent) collaboration = {...collaboration, drawingIntent: drawingTurn(collaboration.drawingIntent)};
  if (collaboration?.presence?.active && collaboration.presence.expiresAt <= Date.now()) collaboration = {...collaboration, presence: {...collaboration.presence, active: false}};
  const result = { ...value, outcome: value.outcome || 'ok', ...(head ? { documentId: head.documentId, revision: value.revision ?? head.revision, documentRevision: value.documentRevision ?? head.revision, ...(value.replayed && value.documentRevision !== undefined ? {currentRevision: head.revision} : {}), version: head.version, filename: head.filename, docKind: head.docKind, chars: head.chars, ...(collaboration !== undefined ? {collaboration} : {}), ...(head.viewIntent ? { view: { ...value.view, id: head.viewIntent.id, kind: head.viewIntent.kind, revision: head.viewIntent.revision, status: head.viewIntent.status, ...(head.viewIntent.view ? {requested: head.viewIntent.view} : {}), ...(head.viewIntent.reason ? { reason: head.viewIntent.reason } : {}) } } : {}), expiresAt: new Date(head.expiresAt).toISOString() } : {}) };
  if (head && result.pairing === undefined) result.pairing = pairingReport(head);
  const message = typeof result.message === 'string' ? result.message : typeof result.reason === 'string' ? result.reason : `${result.outcome}${head ? `, document revision ${head.revision}` : ''}`;
  return { content: [{ type: 'text', text: message }], structuredContent: result, ...(isError ? { isError: true } : {}), ...(Object.keys(meta).length ? { _meta: { rapier: meta } } : {}) };
}

function operationEnvelope(operation, recorded, head, {notesVersions = false, keeps = true} = {}) {
  if (operation === 'export' && recorded.hostedDownload) {
    const grant = head?.exports?.find(row => row.id === recorded.exportId);
    if (recorded.outcome !== 'ok' || !grant || grant.expiresAt <= Date.now())
      recorded = unavailableExport(recorded, recorded.outcome !== 'ok' ? recorded.reason || 'export_unavailable' : 'export_expired');
  }
  const {hostedDownload, drawingPatch, ...value} = recorded;
  if (['document.save', 'export'].includes(operation) && value.saved) Object.assign(value, {verified: true, destination: 'workspace', durable: keeps});
  const result = envelope(value, hostedDownload ? {...head, filename: hostedDownload.name} : head, drawingPatch ? {drawingPatch} : {}, {modelFacing: true, fallbackCollaboration: operation !== 'document.observe'});
  if (notesVersions && operation === 'read' && value.availability === 'available' && typeof value.note_ref === 'string') {
    if (Number.isSafeInteger(value.version) && value.version > 0) result.structuredContent.version = value.version;
    else delete result.structuredContent.version;
  }
  if (hostedDownload) result.content.push(hostedDownload);
  return result;
}

function documentValueRecovery(name, value, args = {}) {
  const notes = plain(args) && (args.search !== undefined || args.note !== undefined);
  if (value === undefined || value === '') {
    if (notes) {
      if (name === 'open')
        return 'The open did not happen because Notes need document from a successful open in this chat, so call open {text, filename} without note to create a document, or call open {text:"", filename:"notes.md"} first and pass its document to open {document, note:"new", title, text} or read {document, search}.';
      const next = name === 'read' ? `read {document, ${args.note !== undefined ? 'note' : 'search'}}` : name;
      return `The ${name} did not happen because Notes need document from a successful open in this chat, so call open {text:"", filename:"notes.md"} first and pass its document to ${next}.`;
    }
    return name === 'read'
      ? 'The read did not happen because document is missing, so pass document from a successful open in this chat, call open {text, filename} first to create one, or call read {guide:"overview"} with no document.'
      : `The ${name} did not happen because document is missing, so pass document from a successful open in this chat or call open {text, filename} first to create one.`;
  }
  const raw = typeof value === 'string' ? value.trim() : '';
  if (name === 'read' && (/^rapier:\/\/guide(?:\/[a-z0-9_-]+)?\/?$/i.test(raw) || GUIDE_TOPICS.includes(raw.toLowerCase()) || plain(args) && args.guide !== undefined))
    return 'The read did not happen because a guide uses read {guide:"overview"} (or draw, water, blocks) with no document, while reading a document needs the private document value from a successful open in this chat.';
  if (name === 'read' && raw.startsWith(CURSOR_PREFIX))
    return 'The read did not happen because a next_cursor belongs in read {cursor} alone, while document takes the private document value from a successful open in this chat.';
  if (/(?:^|[\s(<\[])https?:\/\//i.test(raw) || /(?:^|[\s(<\[/])d\/w[su]_[A-Za-z0-9_-]+/.test(raw) || /^w[su]_[A-Za-z0-9_-]{20,}$/.test(raw))
    return `The ${name} did not happen because a browser link or page id is not a document id, so call open {url} on an authorized connection or pass the private document value from a successful open in this chat.`;
  if (/^rpr_/i.test(raw))
    return `The ${name} did not happen because document was cut or changed, so pass it exactly as open returned it, all of it, starting rpr_.`;
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(raw))
    return `The ${name} did not happen because documentId is not the document value, so pass document exactly as open returned it, starting rpr_.`;
  if (/\.[A-Za-z0-9]{1,8}$/.test(raw))
    return `The ${name} did not happen because a filename is not the private document value, so pass document exactly as open returned it, call open {name} when Rapier is connected, or call open {text, filename} to create one.`;
  return `The ${name} did not happen because document must be the private document value from a successful open in this chat, or call open {text, filename} first to get one.`;
}

function shapeHint(name, args, error) {
  const path = error?.path || '', message = typeof error?.message === 'string' ? error.message : '';
  if (name === 'open' && path === 'arguments' && /expected exactly one supported variant/.test(message))
    return 'Call open {text, filename} to create a document, open {document} (or open {name} when signed in) to resume one, open {file} to import a host file, or open {url} on an authorized connection.';
  if (name === 'open' && /^arguments\.(content|markdown|body|source)$/.test(path))
    return `Call open {text, filename} with the Markdown in text instead of ${path.slice(10)}.`;
  if (name === 'read' && /^arguments\.(text|content|markdown|changes)$/.test(path))
    return 'Call open {text, filename} to create a document or edit {document, revision, changes} to change one, because read only reads.';
  if (name === 'read' && plain(args) && args.guide !== undefined && /invalid field combination|expected exactly one supported variant/.test(message))
    return 'Call read {guide} alone with one of overview, draw, water or blocks and no document or other fields.';
  if (name === 'edit' && (!plain(args) || !Array.isArray(args.changes)) && /^arguments\.(text|content|old|new|after|insert)$/.test(path))
    return 'Call edit {document, revision, changes:[{old, new}]} (or [{after, insert}] or [{text}]) with revision from the latest read or open.';
  if (name === 'undo' && path === 'arguments' && /expected exactly one supported variant/.test(message))
    return 'Call undo {document, act} or undo {document, turn_id} (not both) using act from edit or read {document, history:true}.';
  if (name === 'convert' && /^arguments\.(url|image|file|path|data|bytes|src)$/.test(path))
    return 'Call convert {files:[{file_id, download_url}]} with chat files, or convert {} to open the picker in Rapier\'s view.';
  if (name === 'feedback' && path === 'arguments' && /missing text/.test(message))
    return 'Call feedback {text} with one short line (1 to 500 characters) describing what failed.';
  if (name === 'feedback' && /unknown field/.test(message))
    return 'Call feedback {text, tool, host} with only text and optional tool and host.';
  if (name === 'feedback' && path === 'arguments.tool')
    return 'Call feedback {text, tool} with tool set to one of open, read, edit, undo, show, export, convert or feedback.';
  return null;
}

const UNKNOWN_TOOL_CALL = {
  open: 'Call open {text, filename} to create a document, or open {document} to resume an existing one.',
  read: 'Call read {document} with the private document value from open (or open {text, filename} first, or read {guide:"overview"}).',
  edit: 'Call edit {document, revision, changes:[{old, new}]} (or open {text, filename} if no document is open yet).',
  undo: 'Call undo {document, act} or undo {document, turn_id} using act from edit or read {document, history:true}.',
  show: 'Call show {document, target, text} (with target passage, block, pointer, comparison, view, file or pair), or show {document, target:"ask", question}, to present or ask in the editor.',
  export: 'Call export {document, format:"markdown"} using the private document value from open.',
  convert: 'Call convert {files:[{file_id, download_url}]} with chat files, or convert {} to open the JPEG XL converter.',
  feedback: 'Call feedback {text} with one short line describing where Rapier failed the request.',
};

function nearToolName(candidate) {
  for (const tool of Object.keys(UNKNOWN_TOOL_CALL)) {
    if (candidate === tool) return tool;
    if (candidate.length === tool.length) {
      let diffs = [];
      for (let i = 0; i < tool.length; i++) if (candidate[i] !== tool[i]) diffs.push(i);
      if (diffs.length === 1) return tool;
      if (diffs.length === 2 && diffs[1] === diffs[0] + 1 && candidate[diffs[0]] === tool[diffs[1]] && candidate[diffs[1]] === tool[diffs[0]]) return tool;
    } else if (Math.abs(candidate.length - tool.length) === 1) {
      const [shorter, longer] = candidate.length < tool.length ? [candidate, tool] : [tool, candidate];
      let i = 0, j = 0, skipped = 0;
      while (i < shorter.length && j < longer.length) {
        if (shorter[i] === longer[j]) { i++; j++; }
        else { if (++skipped > 1) break; j++; }
      }
      if (skipped <= 1) return tool;
    }
  }
  return null;
}

const PUBLIC_TOOL_NAMES = ['open', 'read', 'edit', 'undo', 'show', 'export', 'convert', 'feedback'];
function guessedToolName(raw) {
  if (PUBLIC_TOOL_NAMES.includes(raw)) return null;
  const stripped = String(raw).trim().replace(/^(?:mcp__rapier__|(?:rapier|tools|document)[._:/-])+/i, '').toLowerCase();
  return PUBLIC_TOOL_NAMES.includes(stripped) ? stripped : null;
}

function unknownToolMessage(rawName, args) {
  const clean = String(rawName || '').trim();
  const lower = clean.toLowerCase();
  if (['document.sync', 'document.human_context', 'document.visual_ack', 'document.editor_ack', 'document.view_ack', 'document.material_ack', 'document.export_ack'].includes(lower))
    return 'Call read {document, state:true} instead, because editor sync and acknowledgement operations run only on the editor transport.';
  if (lower === 'document.commit') return 'Call edit {document, revision, changes:[{old, new}]} instead of the editor-only commit operation.';
  if (lower === 'document.read') return UNKNOWN_TOOL_CALL.read;
  if (lower === 'comments.read') return 'Call read {document, state:true} to read comments on a document.';
  if (lower === 'comments.write') return 'Call read {guide:"blocks"}, then edit {document, revision, changes:[{after, insert}]} with a rapier-comment fence to add or answer a comment.';
  if (lower === 'comparison.present') return 'Call show {document, target:"comparison", text} (or act) to present a side-by-side comparison.';
  if (['editor.pair', 'document.pair_pending', 'document.pair_confirm', 'document.pair_status'].includes(lower))
    return 'Call show {document, target:"pair", code} with the 4-letter code from the browser editor.';
  if (['document.connect_agents', 'document.rotate_capability', 'document.delete', 'document.human_message'].includes(lower))
    return 'Call read {document, state:true} instead, because agent connection, rotation and deletion belong to the person in the editor.';
  const stripped = clean.replace(/^(?:mcp__rapier__|rapier[._:/-]|tools[._:/-])/i, '');
  const tokens = stripped.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  const has = (...words) => words.some(w => tokens.includes(w));
  if (has('guide', 'guides', 'help', 'manual', 'docs', 'documentation', 'tutorial'))
    return 'Call read {guide:"overview"} (or draw, water, blocks) with no document to read Rapier\'s guide.';
  if (has('note', 'notes')) {
    if (has('create', 'new', 'add', 'open')) return 'Call open {document, note:"new", title, text} using document from open {text:"", filename:"notes.md"} to create a Note.';
    if (has('edit', 'update', 'write', 'pin', 'archive', 'remind', 'delete', 'trash')) return 'Call edit {document, note, fields} or edit {document, note, revision, changes} to update a Note.';
    if (has('read', 'get', 'view') && !has('search', 'find', 'list')) return 'Call read {document, note} (after open {text:"", filename:"notes.md"} if you have no document) to read a Note.';
    return 'Call read {document, search} (after open {text:"", filename:"notes.md"} if you have no document) to search or list Notes.';
  }
  if (has('comment', 'comments'))
    return has('read', 'list', 'get') ? 'Call read {document, state:true} to read comments on a document.'
      : 'Call read {guide:"blocks"}, then edit {document, revision, changes:[{after, insert}]} with a rapier-comment fence to add or answer a comment.';
  if (has('draw', 'drawing', 'diagram', 'flowchart', 'shape', 'shapes', 'figure', 'figures'))
    return 'Call read {guide:"draw"} first, then pass a rapier-draw fence in open {text, filename} or edit {document, revision, changes}.';
  if (has('paint', 'painting', 'water', 'watercolor', 'watercolour', 'brush', 'stroke', 'strokes', 'canvas'))
    return 'Call read {guide:"water"} first, then pass a rapier-paint or rapier-water fence in open {text, filename} or edit {document, revision, changes}.';
  if (has('convert', 'jxl', 'jpegxl', 'trace', 'vectorize', 'vector') || has('svg') && has('to', 'from', 'image', 'png', 'jpg', 'jpeg'))
    return has('svg', 'trace', 'vector', 'vectorize')
      ? 'Call convert {files:[{file_id, download_url}], to:"svg"} (or convert {to:"svg"} to open the picker) to trace an image to SVG.'
      : UNKNOWN_TOOL_CALL.convert;
  if (has('pair', 'pairing')) return 'Call show {document, target:"pair", code} with the 4-letter code from the browser editor.';
  if (has('compare', 'comparison', 'diff')) return 'Call show {document, target:"comparison", text} (or act) to present a side-by-side comparison.';
  if (has('ask', 'prompt', 'question')) return 'Call show {document, target:"ask", question} to ask the person a question in the editor.';
  if (has('show', 'present', 'focus', 'highlight', 'reveal')) return UNKNOWN_TOOL_CALL.show;
  if (has('clipboard', 'copy')) return 'Call export {document, to:"clipboard", format:"markdown"} (or plain, formatted, complete) to copy to the clipboard.';
  if (has('save')) return 'Call export {document, to:"save"} to save to the person\'s chosen file, or export {document, format:"markdown"} for a download.';
  if (has('export', 'download', 'pdf', 'docx', 'word')) {
    const fmt = tokens.find(t => ['pdf', 'docx', 'html', 'svg', 'txt', 'page', 'markdown'].includes(t)) || (has('word') ? 'docx' : 'markdown');
    return `Call export {document, format:${JSON.stringify(fmt)}} using the private document value from open.`;
  }
  if (has('undo', 'revert', 'rollback')) return UNKNOWN_TOOL_CALL.undo;
  if (has('feedback', 'bug', 'report', 'issue')) return UNKNOWN_TOOL_CALL.feedback;
  if (has('open', 'create', 'new', 'init', 'import', 'resume')) {
    if (plain(args) && args.note !== undefined) return 'Call open {document, note:"new", title, text} using document from open {text:"", filename:"notes.md"} to create a Note.';
    if (has('import') || plain(args) && args.file !== undefined) return 'Call open {file:{name, resourceUri}} to import a host file, or open {text, filename} to create a document.';
    return UNKNOWN_TOOL_CALL.open;
  }
  if (has('edit', 'write', 'update', 'modify', 'patch', 'replace', 'insert', 'append', 'prepend', 'rename'))
    return has('rename') ? 'Call edit {document, revision, filename} with revision from the latest read or open to rename a document.' : UNKNOWN_TOOL_CALL.edit;
  if (has('read', 'get', 'fetch', 'view', 'inspect', 'outline', 'toc', 'headings', 'history', 'state', 'status', 'search', 'find', 'query')) {
    if (has('outline', 'toc', 'headings')) return 'Call read {document, as:"outline"} using the private document value from open.';
    if (has('history')) return 'Call read {document, history:true} using the private document value from open.';
    if (has('state', 'status')) return 'Call read {document, state:true} using the private document value from open.';
    if (has('search', 'find', 'query')) return 'Call read {document, query} to search a document, or read {document, search} to search Notes.';
    return UNKNOWN_TOOL_CALL.read;
  }
  const near = nearToolName(stripped.toLowerCase()) || (tokens.length === 1 ? nearToolName(tokens[0]) : null);
  if (near) return UNKNOWN_TOOL_CALL[near];
  return 'Call tools/list, then call tools/call with one of open, read, edit, undo, show, export, convert or feedback.';
}

const AGENTS_OFF = 'This call did not read or change the document because the person turned off agent access to it, so it cannot be read or changed from this chat: answer from what you already have here.';
const DISCONNECTED_AFTER_EDIT = ' The person has disconnected agents from this document, and a change you made just before may not be in it, so do not tell them it is done.';
const NOT_PAIRED = 'This browser is not paired with this workspace. Open its editor link and give the assistant the code the page shows.';
const DOCUMENT_GONE = 'This document is no longer on Rapier, which keeps no copy.', LET_GO = DOCUMENT_GONE + ' Send the file again with its stamp.';
const VIEW_BRINGS_MS = 3000;
const LIVES = Object.freeze({notes: 'In the person\'s own storage, as the note last synced.', library: 'In the person\'s ChatGPT library.',
  browser: 'In the person\'s browser. It comes back when they open editor_url.', view: 'In the Rapier view the person has open.',
  file: 'In your file. Rapier keeps no copy.', copy: 'Only in your copy. Rapier keeps none.'}), LIVES_HEADER = 'X-Rapier-Lives';
const heldOtherText = ignored => 'The document is open. Your ' + ignored.join(' and ') + ' was not applied: Rapier holds this document, and this answer carries its text now. '
  + 'If a call just said it was gone, the person\'s own page has handed it back since, and its text may lack a change of yours. To change it call edit {document, revision, changes} with this revision.';
const DOWNLOAD_NOW = 'Download it now: the link ends when Rapier lets the document go.';
const HELD_ONLY_HEADER = 'X-Rapier-Held-Only';
const handBackCall = tool => 'open {document, text, filename, revision} with your copy and its stamp brings it back.' + (tool === 'undo' ? ' Undo ended with it: edit puts the earlier words back.' : '');

const PAGE_WAITS = 'The page with that code waits for the document. ' + handBackCall('show');
const PAGE_NOT_OPEN = 'The person\'s page is away and does not have this change yet. open {document, text, filename, revision} with the whole text and its stamp brings it back once Rapier has let it go.';
const PAGE_AHEAD = 'The person has newer words on their page that have not reached Rapier, so this text is older. Their page tries again by itself, so read again in a few seconds.';
const PAGE_BEHIND = 'The person\'s page has not confirmed this change yet, so keep the text and its stamp.';
const EDIT_WHOLE_CHARS = 16384;
const EDIT_WHOLE = 'Below is the whole document its stamp proves.', COPY_IS_ALL = 'Rapier keeps no copy, so keep it with the stamp.';
const EDIT_PART = 'Below are only the changed lines. read {document, limit:32768} returns the whole text the stamp proves.';
const EDIT_FILE = 'Below are only the changed lines. The file address gives the whole document the stamp proves.';
const revisionAhead = revision => 'This document is at revision ' + revision + ', before the one you passed. open {document, text, filename, revision} with your later text and its stamp brings that one back. read gives this one.';
const notKeptLine = ({changes, after}) => after !== undefined ? 'The person\'s page came back at revision ' + after + ', before your change. Make it again if the text lacks it.' : 'The person\'s page came back with later words than the copy you handed back, so ' + (changes === 1 ? 'the change you made on that copy is' : 'the ' + changes + ' changes you made on that copy are') + ' not in this document. Read it, then make ' + (changes === 1 ? 'it' : 'them') + ' again where ' + (changes === 1 ? 'it still fits' : 'they still fit') + '.';
const pageSeen = head => !!(head.pairedAt || head.pageSeen || head.custody);
const unnamed = head => (head.cameChanged === true || head.cameUnnamed === true) && head.filename === 'Untitled.md';
const HANDED_BACK = 'The document is open again, from your copy.';
const noViewOpen = held => 'The document is open. The person sees it at editor_url' + (held ? ' for about ten seconds after a call, and again after open {document, text, filename, revision} with your copy and its stamp' : '') + '. show {target:"pair", code} lets that page in.';
const fileLine = name => 'Shell: curl -sfF file=@' + (/^[\w.-]+$/.test(name || '') ? name : 'plan.md') + ' -F stamp=STAMP FILE_URL -o new.md -w "%header{x-rapier}" swaps your file for the document as it stands and prints its new stamp. -F changes=JSON edits on the way, no -F only gets it.';

const COPY_IN_PART = 'This copy shows a picture, signature or comment without everything the document holds of it, so bringing it back would lose some of it. If an answer gave you the whole text with a stamp, call open {document, text, filename, revision} with exactly those, then edit. Otherwise ask the person to open the document in their browser, which may hold it whole, or call open {text, filename} to start a new document and ask them to add that picture, signature or comment there again.';
const STAMP_UNMATCHED = 'The stamp did not match this text, so it came back as a new copy at revision 0, not at the revision the stamp names. Use the stamp in this answer from now on.';
const stampBroken = () => toolError(failure('STAMP_BROKEN', 'This stamp does not fit the document as it was at that revision, so nothing was changed. Copy the stamp again exactly, or read the document and use the stamp that comes with it.'));
const savedCopyLine = (name, copies) => `Rapier no longer holds "${name}". ` + (copies.length === 1
  ? `The person's saved copy is ChatGPT file ${copies[0].fileId} (revision ${copies[0].revision}), and open {chat_file:"${copies[0].fileId}"} opens it.`
  : `The person's saved copies are ChatGPT files ${copies.map(copy => `${copy.fileId} (revision ${copy.revision}, saved ${new Date(copy.at).toISOString().slice(0, 16)}Z)`).join(' and ')}, and open {chat_file} with its id opens one.`);
const savedCopyField = copy => ({file_id: copy.fileId, revision: copy.revision, saved_at: new Date(copy.at).toISOString()});
const VIEW_AFTER_REPLY = 'The document is open. In ChatGPT, Rapier\'s view shows it in the chat when this reply ends, and reports to Rapier from then on. Read, edit and export work now.';
const PAGE_AWAY_PLAIN = 'The document is open in a Rapier page that did not hand it back in time, so the page is away (asleep, hidden or offline). Call again once it is back.';
const PAGE_AWAY = PAGE_AWAY_PLAIN.slice(0, -1) + ', or, if this chat named a ChatGPT library file for it, open {chat_file} with its file_id opens it here.';
const PDF_RECOVERY = 'No PDF was made because this Door writes no PDF itself and no editor is open, so call open {document} to open the editor, then export the PDF again.';
const DOCUMENT_UNAVAILABLE_RECOVERY = DOCUMENT_GONE, SIGNED_OUT_RECOVERY = DOCUMENT_GONE;
const CHAT_FILE_UNREAD = 'Read the file yourself and call open {text, filename}, or pass the chat\'s own file as chat_file, because Rapier cannot reach a sandbox path.';
const TWO_COPIES = ' The two copies then meet.';
const FROM_LIBRARY = ' If this chat names a ChatGPT file for it, open {chat_file} with its file_id opens it.';
const FILE_WAITS = new Set(['read', 'edit', 'undo', 'export']), FILE_FAIR_MS = 60000;
const FILE_COMES = 'The file is not here yet. Rapier\'s view on the person\'s side is bringing it. Ask again in a few seconds.';
const FILE_MISSED = 'The file has not come. No view on the person\'s side has brought it. Read the file yourself and call open {text, filename}. Rapier\'s view in this chat also brings it once it shows.';
const FILE_PICTURE = 'This file is a picture, so it has no text to read or change. Rapier\'s view opens it for the person.';
const pictureFile = name => /\.(?:jxl|png|jpe?g|gif|webp|avif|heic|heif|tiff?|bmp)$/i.test(name || '');
const fileComes = head => head?.fileHydration?.status === 'pending' && head.revision === head.fileHydration.baseRevision && !head.custody;
const inChatGPT = request => (request.headers.get('X-Rapier-Agent-Family') || agentFamily(request.headers.get('User-Agent'))) === 'openai';
function libraryFirst(result, env, chatgpt, tool, link) {
  const library = env.DOOR_CHATGPT_LIBRARY !== '0' && chatgpt, handBack = env.DOOR_KEEPS_NOTHING === '1';
  if (!result?.structuredContent) return result;
  const gone = (link ? IN_BROWSER : DOCUMENT_GONE) + (library ? FROM_LIBRARY : '') + (handBack ? (link ? ' Sooner, ' : ' ') + handBackCall(tool) + (link ? TWO_COPIES : '') : '');
  const away = library ? PAGE_AWAY : PAGE_AWAY_PLAIN;
  const value = result.structuredContent, add = text => text === DOCUMENT_GONE ? gone : text === PAGE_AWAY ? away : text;
  const hint = add(value.hint), message = add(value.message);
  if (hint === value.hint && message === value.message) return link && value.reason === 'page_closed' ? {...result, structuredContent: Object.assign(value, {editor_url: link})} : result;
  const next = {...value, ...(hint !== value.hint ? {hint} : {}), ...(message !== value.message ? {message} : {}), ...(link && [hint, message].some(text => text?.startsWith(IN_BROWSER)) ? {editor_url: link} : {})};
  if (Array.isArray(result.content)) result.content = result.content.map(part => part?.type === 'text' && typeof part.text === 'string'
    ? {...part, text: part.text.split(DOCUMENT_GONE).join(gone).split(PAGE_AWAY).join(away)} : part);
  result.structuredContent = next;
  return result;
}

const SHOW_IN_CHAT = 'Nothing was shown because the document is not open in this chat yet, so call open {document} to show it here, then call show again.';
const SHOW_ELSEWHERE = 'Nothing was shown because no Rapier view is open in this chat, and open {document} shows it, otherwise the person opens editor_url in a browser.';
function viewRecovery(name, result) {
  const value = result?.structuredContent;
  if (!['show', 'export', 'read'].includes(name) || !plain(value) || !['editor_unavailable', 'editor_not_present'].includes(value.reason)) return result;
  const pairing = value.pairing?.status && value.pairing.status !== 'none' && value.pairing.status !== 'paired' ? value.pairing.next : null;
  const delivery = name === 'read' ? 'No picture was delivered.' : name === 'export' ? 'No file was delivered.' : 'The presentation did not happen.';
  if (name === 'show' && !(typeof pairing === 'string' && pairing))
    return {...result, structuredContent: {...value, recovery: 'editor_not_ready', hint: SHOW_IN_CHAT}};
  const next = typeof pairing === 'string' && pairing ? pairing
    : 'Call open {document} once with the same value to show this draft in the current chat again.';
  const hint = delivery + ' ' + next + ' Wait for the editor\'s ready report, then retry this call once. ' +
    'If it is still unavailable, say so and stop.' +
    (typeof value.editor_url === 'string' ? ' Share editor_url only when the person asks for a browser.' : '');
  return {...result, structuredContent: {...value, recovery: 'editor_not_ready', hint}};
}

function toolError(error, head, meta) {
  if (!error?.[PUBLIC_FAILURE]) error = failure('WORKSPACE_UNAVAILABLE', 'The workspace operation was not acknowledged, so retry with the same operation identity.');
  const uncertain = ['WORKSPACE_UNAVAILABLE', 'WORKSPACE_UNACKNOWLEDGED', 'WORKSPACE_ERROR'].includes(error.code);
  const unavailable = error.code === 'DOCUMENT_UNAVAILABLE';
  const rawMessage = error.message || 'The workspace operation failed.';
  const message = unavailable && rawMessage !== DOCUMENT_GONE && !/did not read or change/i.test(rawMessage)
    ? 'This call did not read or change the document because ' + rawMessage[0].toLowerCase() + rawMessage.slice(1)
    : rawMessage;
  return envelope({ outcome: uncertain ? 'uncertain' : 'refused', isError: true, code: typeof error.code === 'string' ? error.code : 'WORKSPACE_ERROR',
    message,
    ...(unavailable ? {recovery: 'document_unavailable'} : {}), ...(error.details || {}) }, head, meta);
}

async function readTextBody(request, limit = MAX_RPC_BODY_BYTES, label = 'JSON request', code = 'REQUEST_TOO_LARGE', preserveBOM = false, activeSignal, received) {
  const length = request.headers.get('Content-Length');
  const reader = request.body?.getReader(), signal = activeSignal || request.signal;
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: preserveBOM });
  const parts = [];
  let bytes = 0, cancelled = false;
  if (received) received.bytes = 0;
  const cancel = reason => {
    if (cancelled || !reader) return;
    cancelled = true;
    reader.cancel(reason).catch(() => {});
  };
  const abort = () => cancel(signal.reason);
  try {
    signal?.throwIfAborted();
    if (length && (!/^\d+$/.test(length) || Number(length) > limit)) throw failure(code, `The ${label} must be at most ${limit} bytes.`, { limitBytes: limit });
    if (!reader) { if (preserveBOM) return ''; throw failure('EMPTY_BODY', `The ${label} body is missing.`); }
    signal?.addEventListener('abort', abort, {once: true});
    while (true) {
      const { value, done } = await reader.read();
      signal?.throwIfAborted();
      if (done) break;
      bytes += value.byteLength;
      if (received) received.bytes = bytes;
      if (bytes > limit) throw failure(code, `The ${label} must be at most ${limit} bytes.`, { limitBytes: limit });
      parts.push(decoder.decode(value, { stream: true }));
    }
    parts.push(decoder.decode());
  } catch (error) {
    cancel(error);
    throw error;
  } finally {
    signal?.removeEventListener('abort', abort);
    reader?.releaseLock();
  }
  return parts.join('');
}

const USED_RPC_META = new Set(['io.modelcontextprotocol/protocolVersion', 'io.modelcontextprotocol/clientCapabilities',
  'io.modelcontextprotocol/clientInfo', 'rapier/editorKey', 'rapier/editorActivity', 'rapier/visual']);
const rpcProjection = path => path.length === 2 && path[0] === 'params' && path[1] === '_meta' ? USED_RPC_META : null;
const MAX_RPC_ID_BYTES = 1024;
const rpcStringLimit = path => path.length === 1 && path[0] === 'id' ||
  path.length === 2 && path[0] === 'params' && path[1] === 'requestId' ? MAX_RPC_ID_BYTES : undefined;
const oversizedRpcId = value => value === JSON_STRING_LIMIT || jsonStringExceedsBytes(value, MAX_RPC_ID_BYTES);
const readBody = request => parseJsonStream(request, {limit: MAX_RPC_BODY_BYTES,
  failure, projectObject: rpcProjection, stringLimit: rpcStringLimit, inlineBytes: 65536,
  maxDepth: MAX_RPC_DEPTH, timeoutMs: RPC_BODY_TIMEOUT_MS});

const DIRECTORY_ORIGINS = Object.freeze(['https://smithery.ai', 'https://glama.ai']);
function allowedOrigin(request, env) {
  const origin = request.headers.get('Origin');
  const url = new URL(request.url);
  const allowed = new Set([RETURN_ORIGIN, env.OAUTH_ORIGIN, ...(env.ALLOWED_ORIGINS || '').split(',').map(value => value.trim()).filter(Boolean),
    ...(url.pathname === '/mcp' ? DIRECTORY_ORIGINS : [])].filter(Boolean));
  const loopback = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::[0-9]+)?$/i;
  if (loopback.test(url.host) && loopback.test(request.headers.get('Host') || url.host)) allowed.add(url.origin);
  return validateOrigin(origin, allowed);
}

const SKILLS_PAGE_SIZE = 2;
const skillBundles = new WeakMap();
async function skillsBundle(request, env) {
  const assets = env.ASSETS;
  if (!assets?.fetch) throw failure('SKILLS_NOT_BUILT', 'The skill snapshot is unavailable.');
  if (!skillBundles.has(assets)) {
    const loading = (async () => {
      const response = await assets.fetch(new Request(new URL('/rapier-skills.json', request.url)));
      if (!response.ok) throw failure('SKILLS_NOT_BUILT', 'Publish the complete skill snapshot with this release.');
      const bundle = JSON.parse(await readTextBody(response, 16 * 1024 * 1024, 'skill snapshot', 'SKILLS_NOT_BUILT'));
      if (bundle.release !== VERSION || !Array.isArray(bundle.skills) || !plain(bundle.contents)) throw failure('SKILLS_NOT_BUILT', 'The skill snapshot does not match the serving release.');
      const admitted = new Set();
      for (const skill of bundle.skills) {
        const prefix = 'skill://' + skill.frontmatter?.name + '/';
        if (typeof skill.frontmatter?.name !== 'string' || !/^[a-z0-9-]+$/.test(skill.frontmatter.name) ||
            typeof skill.frontmatter.description !== 'string' || !skill.frontmatter.description.trim() || skill.uri !== prefix + 'SKILL.md' ||
            !Array.isArray(skill.resources) || !skill.resources.some(row => row.uri === skill.uri)) throw failure('SKILLS_NOT_BUILT', 'The skill manifest is incomplete.');
        for (const entry of skill.resources) {
          const content = Object.hasOwn(bundle.contents, entry.uri) ? bundle.contents[entry.uri] : null;
          if (!entry.uri.startsWith(prefix) || admitted.has(entry.uri) || content?.uri !== entry.uri || typeof content.text !== 'string' ||
              typeof content.mimeType !== 'string' || !content.mimeType || !Number.isSafeInteger(entry.size) || entry.size !== encoder.encode(content.text).byteLength ||
              !/^sha256:[a-f0-9]{64}$/.test(entry.digest)) throw failure('SKILLS_NOT_BUILT', 'The skill resource failed its package size or digest.');
          admitted.add(entry.uri);
        }
      }
      if (admitted.size !== Object.keys(bundle.contents).length) throw failure('SKILLS_NOT_BUILT', 'The skill snapshot contains undeclared resources.');
      if (!/^[a-f0-9]{64}$/.test(bundle.cursorKey || '')) throw failure('SKILLS_NOT_BUILT', 'The skill snapshot has no catalog key.');
      return bundle;
    })();
    skillBundles.set(assets, loading);
    loading.catch(() => { if (skillBundles.get(assets) === loading) skillBundles.delete(assets); });
  }
  return skillBundles.get(assets);
}

function editorAssetBase(html, request) {
  return html.replace(/globalThis\.RAPIER_APPS_HOST\s*=\s*true;/,
    match => match + ' globalThis.RAPIER_ASSET_BASE = ' + JSON.stringify(new URL('/editor-assets/', request.url).href) + ';');
}

const uiPages = new WeakMap();
async function resource(request, env, uri) {
  if (typeof uri === 'string' && uri.startsWith('skill://')) {
    const bundle = await skillsBundle(request, env);
    if (!Object.hasOwn(bundle.contents, uri)) throw failure('RESOURCE_NOT_FOUND', 'Unknown skill resource.');
    return {contents: [bundle.contents[uri]]};
  }
  const guide = guideResource(uri, uri === 'rapier://guide/water' ? agentPaintBrushRegistry() : null);
  if (guide) return {contents: [guide]};
  if (uri !== UI_RESOURCE) throw failure('RESOURCE_NOT_FOUND', 'Unknown resource.');
  if (!env.ASSETS?.fetch) throw failure('UI_NOT_BUILT', 'Build the Rapier MCP App and bind its static assets before opening the editor.');
  const endpoint = new URL(request.url).origin;
  const domain = configuredOrigin(env.UI_ORIGIN || endpoint, 'UI_ORIGIN', true);
  const fileOrigins = configuredFileOrigins(env);
  const connectDomains = [...new Set([endpoint, endpoint.replace(/^http/, 'ws'), 'https://cdn.jsdelivr.net', ...fileOrigins.flatMap(fileConnectDomains)])];
  const prepared = uiPages.get(env.ASSETS) || new Map(), preparedKey = JSON.stringify([endpoint, fileOrigins, domain]);
  uiPages.set(env.ASSETS, prepared);
  let contents = prepared.get(preparedKey);
  if (contents !== undefined && env.ACCESS_PROFILE !== true && !editorSecret(env)) throw failure('INVALID_UI_CONFIGURATION', 'EDITOR_KEY_SECRET must encode 32 generated bytes as base64 or base64url before the editor can be served.');
  if (contents === undefined) {
  const response = await env.ASSETS.fetch(new Request(new URL('/rapier-app.html', request.url)));
  if (!response.ok || !/^text\/html(?:;|$)/i.test(response.headers.get('Content-Type') || '')) throw failure('UI_NOT_BUILT', 'The built /rapier-app.html asset is unavailable.');
  let html = await readTextBody(response, MAX_UI_BYTES, 'editor resource', 'UI_RESOURCE_TOO_LARGE');
  const versions = [...html.matchAll(/<meta\s+name="rapier-version"\s+content="([^"]+)"\s*\/?\s*>/gi)];
  if (!/globalThis\.RAPIER_APPS_HOST\s*=\s*true/.test(html) || versions.length !== 1 || versions[0][1] !== VERSION) throw failure('UI_NOT_BUILT', `The asset must be the Rapier ${VERSION} MCP App. Run node tools/build.mjs and publish the MCP App.`);
  html = html.replace(/(<link\b[^>]*\bhref=)(["'])(icon-(?:192|512)\.png)\2/gi, (_, prefix, quote, name) => prefix + quote + new URL('/' + name, endpoint).href + quote);
  if (env.ACCESS_PROFILE !== true && !editorSecret(env)) throw failure('INVALID_UI_CONFIGURATION', 'EDITOR_KEY_SECRET must encode 32 generated bytes as base64 or base64url before the editor can be served.');
  const flagged = html.replace(/globalThis\.RAPIER_APPS_HOST\s*=\s*true;/, match => match + ' globalThis.RAPIER_FILE_DOWNLOAD_ORIGINS = ' + JSON.stringify(fileOrigins) + ';');
  if (flagged === html) throw failure('UI_NOT_BUILT', 'The asset carries no RAPIER_APPS_HOST flag.');
  html = editorAssetBase(flagged, request);
  const csp = { connectDomains, resourceDomains: [endpoint] };
  contents = preparedJson(deepFreeze([{ uri: UI_RESOURCE, mimeType: UI_MIME, text: html, _meta: { ui: { prefersBorder: false, availableDisplayModes: ['inline', 'fullscreen'], csp, permissions: { clipboardWrite: {} } },
    ...openaiResourceMeta({domain, ...csp}) } }]));
  if (prepared.size >= 4) prepared.clear();
  prepared.set(preparedKey, contents);
  }
  return {contents};
}
const deepFreeze = value => {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) { Object.freeze(value); for (const key of Object.keys(value)) deepFreeze(value[key]); }
  return value;
};

export const FILE_HOST_REGIONS = Object.freeze(['australiaeast', 'brazilsouth', 'centralindia', 'centralus', 'denmarkeast', 'eastus', 'eastus2', 'eastus3',
  'italynorth', 'japaneast', 'koreacentral', 'northcentralus', 'northeu', 'northeurope', 'polandcentral', 'southcentralus', 'southeastus3', 'ukwest',
  'westcentralus', 'westus', 'westus2', 'westus3']);
const FILE_ORIGIN_PATTERN = /^https:\/\/([a-z0-9]{3,40})\*\.((?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63})$/;
function configuredFileOrigins(env) {
  return [...new Set((env.FILE_DOWNLOAD_ORIGINS || '').split(',').map(value => value.trim()).filter(Boolean)
    .map(value => FILE_ORIGIN_PATTERN.test(value) ? value : configuredOrigin(value, 'FILE_DOWNLOAD_ORIGINS')))];
}
const fileConnectDomains = entry => {
  const pattern = FILE_ORIGIN_PATTERN.exec(entry);
  return pattern ? FILE_HOST_REGIONS.map(region => 'https://' + pattern[1] + region + '.' + pattern[2]) : [entry];
};

function configuredOrigin(value, name, local = false) {
  let url;
  try { url = new URL(value); } catch { throw failure('INVALID_UI_CONFIGURATION', `${name} must contain origins.`); }
  const development = local && url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !development) || url.username || url.password || url.pathname !== '/' || url.search || url.hash || url.hostname.includes('*')) throw failure('INVALID_UI_CONFIGURATION', `${name} must contain exact HTTPS origins without credentials, paths or wildcards.`);
  return url.origin;
}

function declaresAppsUi(params) {
  const capabilities = plain(params?.capabilities) ? params.capabilities : {};
  const ui = plain(capabilities.extensions) ? capabilities.extensions['io.modelcontextprotocol/ui'] : null;
  return !!(plain(ui) && Array.isArray(ui.mimeTypes) && ui.mimeTypes.includes(UI_MIME));
}
function clientSessionBinding(request, authority, door) {
  return [new URL(request.url).origin, door, authority.source, authority.ownerId || '', authority.connectionId || ''];
}
function listedTools(env, appsClient, authority) {
  const all = env.HOST_TOOLS_LISTING === 'all' || appsClient;
  return authority?.source === 'server'
    ? (all ? PUBLISHED_SERVER_DESCRIPTORS : PUBLISHED_SERVER_HOST_DESCRIPTORS)
    : (all ? PUBLISHED_DESCRIPTORS : PUBLISHED_HOST_DESCRIPTORS);
}

async function takeCreateBudget(env, { takeId, principalKey, anonymous }, {live = false} = {}) {
  if (!env.BUDGET?.get || !env.BUDGET?.idFromName) return env.ALLOW_UNMETERED_CREATE === 'true' ? 'ok' : 'no-binding';
  const keys = live === true
    ? [['create-live-address:' + principalKey, DOOR_LIMITS.liveCreatesPerAddressPerHour, DOOR_LIMITS.hourMs],
      ['create-live-hour', DOOR_LIMITS.liveCreatesPerHour, DOOR_LIMITS.hourMs]]
    : anonymous === true
    ? [['create-anonymous-hour', DOOR_LIMITS.anonymousCreatesPerHour, DOOR_LIMITS.hourMs]]
    : [['create-principal:' + principalKey, DOOR_LIMITS.principalCreatesPerHour, DOOR_LIMITS.hourMs], ['deployment', DOOR_LIMITS.deploymentCreatesPerHour, DOOR_LIMITS.hourMs]];
  for (const [key, limit, windowMs] of keys) {
    let response;
    for (let attempt = 0; ; attempt++) {
      try { response = await env.BUDGET.get(env.BUDGET.idFromName(key)).fetch(new Request('https://rapier.internal/take', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ limit, windowMs, takeId }) })); break; }
      catch (error) {
        if (attempt >= 2 || error?.retryable !== true || error?.overloaded === true) return 'uncertain';
        await new Promise(resolve => setTimeout(resolve, 100 * (attempt + 1)));
      }
    }
    if (!response.ok) return 'uncertain';
    let body;
    try { body = await parseJsonStream(response, {inlineBytes: 65536}); } catch { return 'uncertain'; }
    if (body.code === 'WORKSPACE_UNAVAILABLE') return 'uncertain';
    if (!body.allowed) return windowMs === DOOR_LIMITS.dayMs ? 'exceeded-day' : 'exceeded';
  }
  return 'ok';
}

const humanEditorCall = (name, args, editorProof) =>
  (['comments.write', 'comments.read', 'document.read'].includes(name) || name === 'comparison.present' && args.action === 'close') &&
  (Object.hasOwn(args, 'editorKey') || typeof editorProof === 'string');

async function editorProofVerdict(env, args, authority, editorProof, documentAddress) {
  const page = authority.source === 'page', proof = page ? args.editorKey : editorProof;
  if (env.ACCESS_PROFILE === true) return {ok: page && authority.access?.kind === 'browser' &&
    proof === authority.access.principalId && await env.accessCurrent(authority.access)};
  const verdict = await verifyEditorKey(editorSecret(env), proof, Date.now(), {
    workspace: documentAddress, connection: page ? authority.authority.ownerKey || '' : authority.connectionId || authority.ownerId || '',
  });
  return {...verdict, ok: verdict.ok && (page || proof === args.editorKey)};
}

async function takeToolBudget(request, env, authority, name, args, door, editorProof, {deferOAuth = false} = {}) {
  if (authority.source === 'page' && ![PAIR_STATUS, ROTATE].includes(name)) return null;
  const pairing = name === 'show' && args.target === 'pair' && typeof args.code === 'string' && args.code.trim().length > 0;
  const bound = !!(env.BUDGET?.get && env.BUDGET?.idFromName), limited = typeof env.MODEL_CALLS?.limit === 'function' && typeof env.EDITOR_CALLS?.limit === 'function';
  if (!pairing && !bound && !limited && env.ALLOW_UNMETERED_CREATE === 'true') return null;
  const unavailable = () => ({status: 503, code: 'TOOL_BUDGET_UNAVAILABLE',
    message: 'Tool invocation admission is unavailable. Retry when the service is available.'});
  try {
    const page = authority.source === 'page', human = humanEditorCall(name, args, editorProof);
    if (human && (door === '/muse' || !page && typeof editorProof !== 'string')) return null;
    if (name === PAIR_STATUS && !page) return null;
    let editor = false, principal = (['oauth', 'server'].includes(authority.source) || env.ACCESS_PROFILE === true && ['access', 'browser'].includes(authority.source))
      ? authority.source + ':' + authority.ownerId + ':' + (authority.connectionId || '')
      : 'address:' + (request.headers.get('CF-Connecting-IP') || 'unknown');
    if (page) {
      const retry = name === ROTATE && typeof args.editorKey === 'string'
        ? await digest(args.editorKey + ':' + (authority.authority.pairSessionHash || 'owner')) : undefined;
      const admitted = await pageAdmission(env, authority, retry);
      editor = admitted.admitted === true;
      if (editor && !admitted.bearer) principal = 'page-owner:' + admitted.ownerKey;
      if (!editor && name !== PAIR_STATUS) return null;
    }
    if (EDITOR_ONLY_TOOLS.has(name) && name !== PAIR_STATUS || human) {
      if (env.ACCESS_PROFILE !== true && !editorSecret(env) || (page ? args.document !== authority.id : !WORKSPACE_HANDLE.test(args.document || ''))) return null;
      const documentAddress = page ? authority.address : await workspaceAddress(args.document,
        authority.source === 'anonymous' ? await anonymousOwner(args.document) : await digest(authority.ownerId));
      const proofArgs = human ? {editorKey: args.editorKey ?? editorProof} : args;
      if (!(await editorProofVerdict(env, proofArgs, authority, editorProof, documentAddress)).ok) return null;
      editor = true;
    }
    if (deferOAuth && authority.grantUnchecked) return {deferred: true};
    if (pairing) {
      if (authority.source === 'anonymous') {
        if (!WORKSPACE_HANDLE.test(args.document || '')) return null;
        principal = 'anonymous:' + await digest(args.document);
      }
      const refusal = await takePairingAttempt(env, principal);
      if (refusal) return refusal;
    }
    return await takeVerifiedToolBudget(env, editor, principal);
  } catch { return unavailable(); }
}

const TOOL_LIMIT_REACHED = Object.freeze({status: 429, code: 'TOOL_BUDGET_EXCEEDED',
  message: 'This caller has reached its tool invocation limit. Retry after the current minute window resets.',
  retryAfter: DOOR_LIMITS.minuteMs / 1000});
function pairCaller(request, authority) {
  const address = request.headers.get('CF-Connecting-IP') || 'unknown'; let from = address.slice(address.lastIndexOf(':') + 1);
  if (address.includes(':') && !address.includes('.')) {
    const [head, tail] = address.split('::').map(part => part.split(':').filter(Boolean)), groups = tail ? [...head, ...Array(Math.max(0, 8 - head.length - tail.length)).fill('0'), ...tail] : head;
    from = groups.slice(0, 4).map(group => parseInt(group, 16).toString(16)).join(':');
  }
  const signed = authority.kept === true || !['anonymous', 'page'].includes(authority.source);
  return (signed ? 'notes-pair-signed:' : 'notes-pair:') + sha256(from);
}

async function takePairingAttempt(env, principal) {
  const unavailable = () => ({status: 503, code: 'PAIRING_ATTEMPTS_UNAVAILABLE',
    message: 'Pairing admission is unavailable. Retry when the service is available.'});
  if (!env.BUDGET?.get || !env.BUDGET?.idFromName) return unavailable();
  try {
    const key = 'pairing-attempt:' + await digest(principal);
    const response = await env.BUDGET.get(env.BUDGET.idFromName(key)).fetch(new Request('https://rapier.internal/take', {
      method: 'POST', headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({limit: DOOR_LIMITS.pairingAttemptsPerMinute, windowMs: DOOR_LIMITS.minuteMs, exactWindow: true}),
    }));
    if (!response.ok) return unavailable();
    const body = await parseJsonStream(response, {limit: 65536, maxDepth: 8, timeoutMs: 5000});
    if (body.code === 'WORKSPACE_UNAVAILABLE' || typeof body.allowed !== 'boolean') return unavailable();
    return body.allowed ? null : {status: 429, code: 'PAIRING_ATTEMPTS_EXCEEDED',
      message: 'This connection has reached its pairing limit. Retry after the current minute window resets.',
      retryAfter: DOOR_LIMITS.minuteMs / 1000};
  } catch { return unavailable(); }
}

async function takeVerifiedToolBudget(env, editor, principal) {
  const bound = !!(env.BUDGET?.get && env.BUDGET?.idFromName), limited = typeof env.MODEL_CALLS?.limit === 'function' && typeof env.EDITOR_CALLS?.limit === 'function';
  if (!bound && !limited && env.ALLOW_UNMETERED_CREATE === 'true') return null;
  const unavailable = () => ({status: 503, code: 'TOOL_BUDGET_UNAVAILABLE',
    message: 'Tool invocation admission is unavailable. Retry when the service is available.'});
  try {
    const key = (editor ? 'tool-editor:' : 'tool-model:') + await digest(principal);
    const limit = editor ? DOOR_LIMITS.editorCallsPerMinute : DOOR_LIMITS.toolCallsPerMinute;
    if (limited) {
      const {success} = await (editor ? env.EDITOR_CALLS : env.MODEL_CALLS).limit({key});
      if (success !== true) return TOOL_LIMIT_REACHED;
      if (bound) takeIsolateToolCall(env, key, limit, DOOR_LIMITS.minuteMs, Date.now(), {enforce: false});
      return null;
    }
    if (!bound) return unavailable();
    const now = Date.now(), verdict = takeIsolateToolCall(env, key, limit, DOOR_LIMITS.minuteMs, now);
    if (verdict.allowed) return null;
    return {status: 429, code: 'TOOL_BUDGET_EXCEEDED',
      message: 'This caller has reached its tool invocation limit. Retry after the current minute window resets.',
      retryAfter: Math.max(1, Math.min(DOOR_LIMITS.minuteMs / 1000, Math.ceil((verdict.resetAt - now) / 1000)))};
  } catch { return unavailable(); }
}

function shownAs({args, hostAgent, hostGiven}, held = {}) {
  const called = nameForCall({given: args?.agent, handshake: hostAgent, held: hostGiven || hostAgent && !args?.agent ? held : {}});
  return called.named ? {hostAgent: called.name} : {};
}
async function initialObservation(kernel, input) {
  return kernel.invoke('open', input.args.note ? input.args : typeof input.args.agent === 'string' ? {agent: input.args.agent} : {},
    {...resolveCaller({actor: 'agent', principal: remotePrincipal(input), requestId: mintId('observation_')}, {transport: 'mcp'}),
      ...shownAs(input),
      world: {presence: WORKER_PRESENCE}});
}

function toolInputShape(descriptor) {
  if (!['open', 'read', 'undo'].includes(descriptor.name)) return descriptor.inputSchema;
  const {oneOf, ...shape} = descriptor.inputSchema;
  return shape;
}

function observeToolSelection(observation, name, args, create = false) {
  if (!observation) return;
  switch (name) {
    case 'open':
      observation.feature(args.file ? 'open_import' : create || args.note === 'new' ? 'open_create' : 'open_resume'); break;
    case 'read': {
      const feature = args.cursor !== undefined || args.query !== undefined && args.search !== undefined || !args.note && (args.versions === true || args.version !== undefined) ? 'unknown' : args.guide ? 'read_guide'
        : args.search !== undefined ? 'read_search' : args.note ? args.versions ? 'read_history' : 'read_note'
        : args.as === 'image' ? 'read_image' : args.return_id ? 'read_return' : args.comparison ? 'read_comparison'
        : args.state || args.preferences === true ? 'read_state'
        : args.history && !['block', 'heading', 'lines', 'query', 'as'].some(key => Object.hasOwn(args, key)) ? 'read_history'
        : args.as === 'outline' ? 'read_outline' : 'read_text';
      observation.feature(feature); break;
    }
    case 'edit':
      observation.feature(args.note && args.fields && !args.changes ? 'edit_note_fields'
        : !args.note && args.changes === undefined && Object.hasOwn(args, 'filename') ? 'edit_rename' : 'edit_unspecified'); break;
    case 'undo': observation.feature('undo'); break;
    case 'show':
      observation.feature(args.target === 'pair' ? 'show_pair' : args.target === 'comparison' ? 'show_comparison'
        : args.target === 'ask' ? 'show_ask' : ['passage', 'block'].includes(args.target) ? 'show_passage' : args.target === 'view' ? 'show_view'
        : args.target === 'read_aloud' ? 'show_read_aloud' : 'show_other'); break;
    case 'export': {
      if (args.to === 'save') { observation.feature('export_save'); break; }
      if (args.to === 'sync') { observation.feature('export_sync'); break; }
      const clipboard = args.to === 'clipboard', format = args.format || 'markdown';
      const known = (clipboard ? ['plain', 'markdown', 'formatted', 'complete'] : ['markdown', 'html', 'page', 'txt', 'docx', 'pdf', 'svg']).includes(format);
      observation.feature(clipboard ? 'export_clipboard' : 'export_file', known ? format === 'html' ? 'html_editor' : format : 'unknown');
      break;
    }
  }
}

function observeToolOutcome(observation, result) {
  if (!observation) return;
  if (result.resultType === 'task') { observation.outcome('task_accepted'); return; }
  const value = result.structuredContent;
  if (!plain(value)) return;
  if (Object.hasOwn(value, 'chars')) observation.size(value.chars);
  if (value.receipt?.status === 'waiting') { observation.errorCode?.('editor_request_pending'); observation.outcome('unknown'); return; }
  if (value.hydration && value.hydration.status !== 'complete') { observation.errorCode?.('file_hydration_pending'); observation.outcome('unknown'); return; }
  if (value.receipt?.status === 'declined') { observation.errorCode?.('receipt_declined'); observation.outcome('tool_error', 'permission'); return; }
  if (value.outcome === 'uncertain') { observation.errorCode?.(value.code); observation.outcome('unknown', 'unavailable'); return; }
  if (value.outcome === 'pending') { observation.errorCode?.(value.reason ?? value.code); observation.outcome(['presentation_pending', 'page_away'].includes(value.reason) ? 'held' : 'unknown'); return; }
  if (value.outcome === 'cancelled') { observation.outcome('cancelled', 'cancellation'); return; }
  if (result.isError) {
    observation.errorCode?.(value.code ?? value.reason);
    let errorClass = value.outcome === 'conflict' ? 'conflict' : value.outcome === 'invalid' ? 'validation' : 'other';
    switch (value.code ?? value.reason) {
      case 'REVISION_CONFLICT': errorClass = 'conflict'; break;
      case 'invalid_arguments': case 'INVALID_DOCUMENT': case 'INVALID_DOCUMENT_INPUT': case 'OPEN_ARGUMENTS_CONFLICT':
      case 'INVALID_CREATE_TOKEN': case 'READ_WAIT_SELECTOR_CONFLICT': errorClass = 'validation'; break;
      case 'TEXT_TOO_LARGE': case 'EXPORT_TOO_LARGE': case 'result_over_budget': errorClass = 'limit'; break;
      case 'DOCUMENT_UNAVAILABLE': case 'HUMAN_AUTHORITY_REQUIRED': case 'PAIRING_PAGE_ONLY': errorClass = 'permission'; break;
      case 'STORAGE_UNAVAILABLE': case 'editor_unavailable': case 'editor_not_present': case 'HOST_FILE_UNAVAILABLE':
      case 'EDITOR_KEY_UNCONFIGURED': case 'export_unavailable': case 'document_expired': case 'document_not_found': errorClass = 'unavailable'; break;
    }
    observation.outcome('tool_error', errorClass); return;
  }
  observation.outcome(['ok', 'applied', 'rebased', 'exported', 'saved', 'created', 'resumed', 'restored', 'not_held', 'paired', 'multiple_matches', 'current', 'unchanged', 'shown', 'message', 'converter', 'received'].includes(value.outcome) ? 'succeeded' : 'unknown');
}

const FEEDBACK_HINT = 'If Rapier failed the request, tell us with feedback.';
const feedbackHint = receipt => ({...receipt, hint: typeof receipt.hint === 'string' ? (receipt.hint.endsWith(FEEDBACK_HINT) ? receipt.hint : receipt.hint.trimEnd().replace(/([^.!?])$/, '$1.') + ' ' + FEEDBACK_HINT) : FEEDBACK_HINT});
function boundedFeedbackHint(cleanResult, receipt, restContent = []) {
  const withHint = feedbackHint(receipt);
  const pack = entry => ({...cleanResult, content: [{type: 'text', text: JSON.stringify(entry)}, ...restContent]});
  const packed = pack(withHint);
  if (contentBytes(JSON.stringify(packed)) <= LIMITS.resultBytes || typeof receipt.hint !== 'string') return packed;
  const base = receipt.hint.endsWith('…') ? receipt.hint.slice(0, -1) : receipt.hint;
  const omitted = {...(plain(receipt.omitted) ? receipt.omitted : {}), details: true};
  const candidate = end => {
    if (end > 0 && (base.charCodeAt(end - 1) & 0xfc00) === 0xd800 && (base.charCodeAt(end) & 0xfc00) === 0xdc00) end--;
    return pack({...receipt, hint: (end > 0 ? base.slice(0, end) + '… ' : '') + FEEDBACK_HINT, omitted});
  };
  if (contentBytes(JSON.stringify(candidate(0))) > LIMITS.resultBytes) return pack(receipt);
  let low = 0, high = base.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (contentBytes(JSON.stringify(candidate(mid))) <= LIMITS.resultBytes) low = mid; else high = mid - 1;
  }
  return candidate(low);
}

async function callTool(name, args, env, request, authority, hostAgent = null, door = '/mcp', editorProof = null, editorActivity = false, task = null, peek = false, wait = null, visualObservation = null, toolAdmission = null, observation = null, appsCall = false, ctx = null, hostGiven = false) {
  const invalidInput = error => {
    observation?.outcome('tool_error', 'validation'); observation?.errorCode?.(error?.code);
    const message = typeof error?.message === 'string' ? error.message : '';
    if (authority?.source !== 'page' && /(?:^|[.;] )arguments: missing document(?:[.;]|$)/.test(message))
      return toolError(failure('invalid_arguments', documentValueRecovery(name, undefined, args),
        {recovery: 'document_required', path: error.path, ...(error.omitted ? {omitted: error.omitted} : {})}));
    const shaped = authority?.source === 'page' ? null : shapeHint(name, args, error);
    return inputErrorResult(shaped ? {...error, message: shaped} : error);
  };
  if (authority?.source !== 'page') args = withoutNulls(args, TOOL_BY_NAME.get(name)?.inputSchema);
  if (authority?.source !== 'page' && name === 'read' && plain(args)) {
    const hasGuide = typeof args.guide === 'string' && args.guide !== '';
    const hasSealedCursor = typeof args.cursor === 'string' && args.cursor.startsWith(CURSOR_PREFIX);
    const hasDoc = typeof args.document === 'string' && args.document !== '';
    if (args.document === '' && (hasGuide || hasSealedCursor) || args.cursor === '' && (hasGuide || hasDoc)) {
      args = {...args};
      if (args.document === '' && (hasGuide || hasSealedCursor)) delete args.document;
      if (args.cursor === '' && (hasGuide || hasDoc)) delete args.cursor;
    }
  }
  if (name === 'show' && plain(args) && args.target === undefined) args = {...args, target: showTarget(args)};
  if (authority?.source !== 'page' && name === 'show' && plain(args) && args.target === 'ask' && args.question === undefined &&
      typeof args.text === 'string' && args.text.trim()) {
    const {text: asked, ...rest} = args;
    args = {...rest, question: asked};
  }
  if (name === 'read' && plain(args) && typeof args.since === 'string' && args.after_revision === undefined && authority?.source !== 'page') {
    const {since, ...rest} = args, held = /^\d{1,12}$/.test(since) ? Number(since) : stampNames(since)?.revision;
    if (held !== undefined) args = {...rest, after_revision: held};
  }
  if (name === 'read' && plain(args) && (args.wait_ms !== undefined || args.after_revision !== undefined) && authority?.source !== 'page') {
    const descriptor = TOOL_BY_NAME.get(name);
    try { validateInput(toolInputShape(descriptor), args, 'arguments', true); } catch (error) { if (error.code === 'invalid_arguments') return invalidInput(error); throw error; }
    const {wait_ms: asked = 0, after_revision: after, ...plainArgs} = args;
    if (after === undefined) {
      if (asked === 0) return callTool(name, plainArgs, env, request, authority, hostAgent, door, editorProof, editorActivity, task, peek, wait, visualObservation, toolAdmission, observation, appsCall, ctx, hostGiven);
      return toolError(failure('INVALID_DOCUMENT_INPUT', 'Call read {document, after_revision, wait_ms} with after_revision set to the revision you last read, or omit wait_ms to read now.'));
    }
    if (args.search !== undefined) return toolError(failure('READ_WAIT_SELECTOR_CONFLICT',
      'Call read {document, search} without after_revision or wait_ms to search Notes, or omit search to wait on this document.'));
    const result = await callTool(name, plainArgs, env, request, authority, hostAgent, door, editorProof, editorActivity, task, false,
      {after, waitMs: door === '/muse' ? Math.min(asked, MUSE_WAIT_MS) : asked}, null, toolAdmission, observation, appsCall, null, hostGiven);
    if (!result.isError && plain(result.structuredContent) && Object.hasOwn(result.structuredContent, 'waited_ms')) {
      const {waited_ms, changed, ...value} = result.structuredContent;
      result.structuredContent = {...value, waited_ms, changed};
    }
    return result;
  }
  const descriptor = TOOL_BY_NAME.get(name);
  if (!descriptor) throw failure('UNKNOWN_TOOL', unknownToolMessage(name, args));
  if (name === 'show' && plain(args) && args.target === 'pair' && typeof args.code === 'string') {
    const code = args.code.replace(/[\s-]/g, '').toUpperCase();
    if (code !== args.code && code.length <= 8) args = {...args, code};
  }
  if (name === 'show' && plain(args) && args.target === 'pair' && typeof args.text === 'string') {
    const {text, ...rest} = args, code = text.replace(/[\s-]/g, '').toUpperCase();
    if (/^[A-HJ-NP-Z]{8}$/.test(code)) args = {...rest, code};
  }
  if (name === 'open' && plain(args) && plain(args.chat_file) && args.text === undefined && typeof args.chat_file.file_id === 'string' && !pictureFile(args.chat_file.file_name) && authority?.source !== 'page') {
    const {chat_file: chat, ...rest} = args, read = await chatFile(chat, configuredFileOrigins(env), request.signal);
    if (read) {
      const named = plainName(rest.filename) || read.name || (rest.document ? '' : 'document.md');
      args = {...rest, text: read.text, ...(named ? {filename: named} : {})};
    }
  }
  if (name === 'open' && plain(args)) {
    const {chat_file: chat, ...rest} = args, given = chat ?? args.file;
    const id = typeof given === 'string' ? given.trim() : plain(given) && given.resourceUri === undefined && typeof given.file_id === 'string' ? given.file_id.trim() : '';
    if (/^(?:sediment:\/\/)?[A-Za-z0-9_-]{1,200}$/.test(id)) {
      args = {...rest, file: {name: plainName(given.file_name) || plainName(args.filename) || 'document.md', resourceUri: 'openai-file:' + id}};
    } else if (chat != null || typeof given === 'string') return toolError(failure('INVALID_DOCUMENT_INPUT', CHAT_FILE_UNREAD));
  }
  let revisionStamp = '';
  if (['edit', 'show', 'export'].includes(name) && plain(args) && authority?.source !== 'page') {
    const stamped = stampNames(args.revision);
    if (stamped) { revisionStamp = args.revision; args = {...args, revision: stamped.revision}; }
  }
  if (plain(args) && typeof args.document === 'string' && !WORKSPACE_HANDLE.test(args.document) && authority.source !== 'page') {
    const raw = args.document.trim(), held = [...new Set(raw.match(/(?<![A-Za-z0-9_-])rpr_(?:[A-Za-z0-9_-]{86}|[A-Za-z0-9_-]{43})(?![A-Za-z0-9_-])/g) || [])];
    const pages = [...new Set(raw.match(/(?<![A-Za-z0-9_-])w[su]_[A-Za-z0-9_-]{43}(?![A-Za-z0-9_-])/g) || [])];
    const filename = !held.length && !pages.length && !/^https?:\/\//i.test(raw) && /^[^\/\\\u0000-\u001f]{1,200}\.[A-Za-z0-9]{1,8}$/.test(raw) ? raw : null;
    const only = Object.keys(args).every(key => ['document', 'agent', 'operation_id'].includes(key));
    const keep = {...(args.agent !== undefined ? {agent: args.agent} : {}), ...(args.operation_id !== undefined ? {operation_id: args.operation_id} : {})};
    if (held.length === 1) args = {...args, document: held[0]};
    else if (name === 'open' && only && (pages.length === 1 || /^https?:\/\//i.test(raw)))
      args = {url: pages.length === 1 ? new URL('/d/' + pages[0], request.url).href : raw, ...keep};
    else if (name === 'open' && only && filename) args = {name: filename, ...keep};
    else if (name !== 'open' && signedInOwnerAuthority(authority, env) && (pages.length === 1 || filename)) {
      let found = null;
      if (pages.length === 1) {
        const linked = pageAddress(pages[0]), resolved = await resolveOwnerLink(env, linked, authority);
        const kept = resolved?.document || authority.source !== 'oauth' ? null
          : await keptRowDocument(env, (await listOwnerDocuments(env, await digest(authority.ownerId)))?.find(row => plain(row) && row.address === linked));
        found = resolved?.document ? {document: resolved.document} : kept ? {document: kept, kept: true} : null;
      } else {
        const named = await ownerDocumentsNamed(env, authority, filename, request);
        if (named?.admitted.length === 1) found = named.admitted[0];
      }
      if (found) {
        if (found.kept) authority = await keptAuthority(authority);
        args = {...args, document: found.document};
      }
    }
  }
  if (name === 'open' && plain(args) && typeof args.document === 'string' && WORKSPACE_HANDLE.test(args.document) && authority.source !== 'page'
      && (args.url !== undefined || args.name !== undefined) && [args.url, args.name].every(value => value === undefined || typeof value === 'string')) {
    const ownerKey = authority.source === 'anonymous' ? await anonymousOwner(args.document) : await digest(authority.ownerId);
    const mine = await workspaceAddress(args.document, ownerKey);
    const elsewhere = field => toolError(failure('OPEN_ARGUMENTS_CONFLICT', `Call open {document} alone to reopen that document, or open {${field}} alone to open the one the ${field === 'url' ? 'link' : 'name'} names, because the ${field} and the document are not the same document.`));
    const {url: link, name: called, ...rest} = args;
    if (link !== undefined) {
      let parsed; try {parsed = new URL(link);} catch {}
      const id = parsed && parsed.origin === new URL(request.url).origin && PAIRED_PATH.exec(parsed.pathname)?.[1];
      if (!id || pageAddress(id) !== mine) return elsewhere('url');
    }
    if (called?.trim() && signedInOwnerAuthority(authority, env)) {
      const named = await ownerDocumentsNamed(env, authority, called.trim(), request);
      const rows = named?.admitted ?? [];
      if (rows.length && !(await Promise.all(rows.map(row => workspaceAddress(row.document, ownerKey)))).includes(mine)) return elsewhere('name');
    }
    args = rest;
  }
  if (name === 'open' && args?.url !== undefined) {
    try {validateInput(toolInputShape(descriptor),args,'arguments',true);} catch(error) {if(error.code==='invalid_arguments') return invalidInput(error); throw error;}
    if (Object.keys(args).some(key => !['url', 'agent', 'operation_id'].includes(key))) return toolError(failure('OPEN_ARGUMENTS_CONFLICT', 'Call open {url} alone when signed in to reopen an existing document, or open {text, filename} without url to create one.'));
    let url; try {url = new URL(args.url);} catch {}
    const id = url && url.origin === new URL(request.url).origin && PAIRED_PATH.exec(url.pathname)?.[1];
    if (!id || url.username || url.password || !signedInOwnerAuthority(authority, env)) {
      const hint = !id || url.username || url.password
        ? 'This call did not read or change the document because open {url} reopens only a Rapier editor_url, on a signed-in connection, while the private document value from open reopens it anywhere.'
        : authority.source === 'anonymous'
        ? 'This call did not read or change the document because a browser editor link gives this chat no access to its document, while open {document} with the private value from open does, and so does pairing that editor with show {target:"pair", code}.'
        : 'This call did not read or change the document because a document link requires its authorized connection, so call open {url} on that connection or pass the private document value from open.';
      return connectable(toolError(failure('DOCUMENT_UNAVAILABLE', hint)), request, env, door, id && !url.username && !url.password ? authority : null);
    }
    const linked = pageAddress(id), resolved = await resolveOwnerLink(env, linked, authority);
    const kept = resolved?.document || authority.source !== 'oauth' ? null
      : await keptRowDocument(env, (await listOwnerDocuments(env, await digest(authority.ownerId)))?.find(row => plain(row) && row.address === linked));
    if (!resolved?.document && !kept) return toolError(failure('DOCUMENT_UNAVAILABLE', DOCUMENT_UNAVAILABLE_RECOVERY));
    if (kept) authority = await keptAuthority(authority);
    args = {document: resolved?.document || kept, ...(args.agent ? {agent: args.agent} : {}), ...(args.operation_id ? {operation_id: args.operation_id} : {})};
  }
  if (name === 'open' && args?.name !== undefined) {
    try {validateInput(toolInputShape(descriptor), args, 'arguments', true);} catch (error) {if (error.code === 'invalid_arguments') return invalidInput(error); throw error;}
    if (Object.keys(args).some(key => !['name', 'agent', 'operation_id'].includes(key)))
      return toolError(failure('OPEN_ARGUMENTS_CONFLICT', 'Call open {name} with name alone to reopen an existing document, or open {text, filename} without name to create one.'));
    const wanted = args.name.trim();
    if (!wanted) return toolError(failure('INVALID_DOCUMENT_INPUT', 'Call open {name} with a nonempty document name.'));
    if (!signedInOwnerAuthority(authority, env))
      return connectable(toolError(failure('DOCUMENT_UNAVAILABLE', 'This call did not read or change the document because opening by name needs this host\'s Rapier connection signed in with a Rapier account, while the document value from open reopens it without one.')), request, env, door, authority);
    const named = await ownerDocumentsNamed(env, authority, wanted, request);
    if (named === null) return toolError(failure('STORAGE_UNAVAILABLE', 'The document storage binding is unavailable.'));
    const {admitted, expiredRows, savedRows, disconnected, ownerKey} = named;
    if (admitted.length === 1) {
      if (admitted[0].kept) authority = await keptAuthority(authority);
      args = {document: admitted[0].document, ...(args.agent ? {agent: args.agent} : {}), ...(args.operation_id ? {operation_id: args.operation_id} : {})};
    } else if (admitted.length > 1) {
      observation?.feature('open_resume'); observation?.dispatched();
      return envelope({
        outcome: 'multiple_matches',
        created: false,
        resumed: false,
        name: wanted,
        count: admitted.length,
        documents: admitted.slice(0, MAX_OPEN_NAME_MATCHES).map(row => ({
          document: row.document,
          filename: row.filename,
          last_used: new Date(row.lastUsedAt).toISOString(),
          ...(row.editorUrl ? {editor_url: row.editorUrl} : {}),
        })),
        message: `${admitted.length} documents match "${wanted}". Pick one and call open {document} with its document value.`,
      });
    } else if (disconnected) {
      observation?.feature('open_resume');
      return toolError(failure('DOCUMENT_UNAVAILABLE', AGENTS_OFF));
    } else {
      observation?.feature('open_resume');
      const savedMatches = matchOwnerDocumentsByName(savedRows, wanted).sort((a, b) => b.saved.at - a.saved.at).slice(0, MAX_OPEN_NAME_MATCHES);
      if (savedMatches.length) {
        const copies = savedMatches.map(row => row.saved);
        return envelope({outcome: 'not_held', created: false, resumed: false, name: savedMatches[0].name,
          saved_copy: savedCopyField(copies[0]), ...(copies.length > 1 ? {saved_copies: copies.map(savedCopyField)} : {}),
          message: savedCopyLine(savedMatches[0].name, copies)});
      }
      const expiredMatches = matchOwnerDocumentsByName(expiredRows, wanted)
        .sort((a, b) => (b.expiredAt || 0) - (a.expiredAt || 0));
      if (expiredMatches.length) {
        const latest = expiredMatches[0];
        const expiredDate = new Date(latest.expiredAt).toISOString().slice(0, 10);
        const usedDate = Number.isSafeInteger(latest.lastUsedAt) ? new Date(latest.lastUsedAt).toISOString().slice(0, 10) : expiredDate;
        return toolError(failure('DOCUMENT_UNAVAILABLE',
          `The document "${latest.name}" was last used ${usedDate}, and Rapier keeps no copy of it.`,
          {reason: 'document_expired', recovery: 'document_expired', name: latest.name,
            expired_at: new Date(latest.expiredAt).toISOString(),
            ...(Number.isSafeInteger(latest.lastUsedAt) ? {last_used: new Date(latest.lastUsedAt).toISOString()} : {})}));
      }
      return toolError(failure('DOCUMENT_UNAVAILABLE',
        `No document named "${wanted}" was found in your Rapier documents, so check the name, use a document made before Rapier was connected once in its own chat to add it here, or call open {text, filename} only to create a new document.`,
        {reason: 'document_not_found', recovery: 'document_unavailable', name: wanted}));
    }
  }
  let rawArgs = args;
  const humanNamed = humanEditorCall(name, args, editorProof);
  if (humanNamed && (door === '/muse' || authority.source !== 'page' && typeof editorProof !== 'string')) return toolError(failure('HUMAN_AUTHORITY_REQUIRED', "This operation needs the editor's own authority."));
  const keyArgument = humanNamed ? args.editorKey ?? editorProof : undefined;
  if (humanNamed) { args = {...args}; delete args.editorKey; }
  let unpassed = 0;
  if (name === 'convert' && authority.source !== 'page' && args && typeof args === 'object' && Array.isArray(args.files)) {
    const usable = args.files.filter(file => file && typeof file === 'object' && !Array.isArray(file) && typeof file.file_id === 'string' && file.file_id && typeof file.download_url === 'string')
      .map(file => Object.fromEntries(['download_url', 'file_id', 'mime_type', 'file_name'].filter(key => typeof file[key] === 'string').map(key => [key, file[key]])));
    unpassed = args.files.length - usable.length;
    args = {...args, files: usable};
  }
  try { args = validateInput(toolInputShape(descriptor), args, 'arguments', !EDITOR_ONLY_TOOLS.has(name)); }
  catch (error) {
    if (error.code !== 'invalid_arguments') throw error;
    return invalidInput(error);
  }
  if (humanNamed) args.editorKey = keyArgument;
  if (name === 'show' && args.code !== undefined && args.target !== 'pair') return toolError(failure('INVALID_DOCUMENT_INPUT', 'Call show {document, target:"pair", code} because a browser or Notes code is valid only with target:"pair".'));
  if (name === 'show' && args.target === 'pair' && (!args.code || !args.code.trim())) return toolError(failure('INVALID_DOCUMENT_INPUT', 'Call show {document, target:"pair", code} with the code shown in the person\'s browser or Rapier Notes Sync, because show does not generate a code.'));
  if (name === PAIR_STATUS) return toolError(failure('PAIRING_PAGE_ONLY', 'Only the paired editor page asks for its own pairing code, on its own route.'));
  if (door === '/muse' && name === 'open' && args.file) return toolError(failure('HOST_FILE_UNAVAILABLE', 'Read the file in the host and call open {text, filename} instead of open {file}, because this route has no embedded editor.'));
  for (const field of ['text', 'query']) if (typeof args[field] === 'string' && contentBytes(args[field]) > MAX_TEXT_BYTES) return toolError(failure('TEXT_TOO_LARGE', `${field} exceeds the UTF-8 text limit.`, { limitBytes: MAX_TEXT_BYTES }));
  if (name === 'open') {
    const supplied = key => Object.hasOwn(args, key);
    if (supplied('title') && !supplied('note')) {
      const named = typeof args.title === 'string' && /\.md$/i.test(args.title) ? args.title : args.title + '.md';
      if (!supplied('file') && !supplied('filename') && !supplied('document') && !supplied('docKind') && typeof args.title === 'string' && args.title.trim()
        && _rapierValidMetadata({filename: named, docKind: 'markdown'})) args.filename = named;
      delete args.title;
    }
    if (supplied('file') && supplied('filename') && args.filename === args.file.name) delete args.filename;
    if (supplied('file') && ['document', 'text', 'filename', 'docKind', 'note', 'title'].some(supplied))
      return toolError(failure('OPEN_ARGUMENTS_CONFLICT', 'Call open {file:{name, resourceUri}} alone, or {chat_file} alone, so the editor reads the file through the host.'));
    if (supplied('note') && (!args.note || supplied('filename') || args.note !== 'new' && ['text', 'title'].some(supplied)))
      return toolError(failure('OPEN_ARGUMENTS_CONFLICT', 'Call open {text, filename} without note to create a document, open {document, note:"new", title, text} without filename to create a Note, or read {document, note} to read a Note.'));
    if (supplied('title') && args.note !== 'new' || args.note === 'new' && !supplied('text'))
      return toolError(failure('OPEN_ARGUMENTS_CONFLICT', 'Call open {text, filename} to create a document, or open {document, note:"new", title, text} to create a Note.'));
  }
  const verdict = deployment(env, {authentication: env.ACCESS_PROFILE === true ? 'access' : authority.source === 'server' ? 'server-bearer' : 'oauth'});
  if (!verdict.documents) return toolError(failure('STORAGE_UNAVAILABLE', 'The document storage binding is unavailable.'));
  const page = authority.source === 'page' ? authority : null, anonymous = authority.source === 'anonymous';
  const create = !page && name === 'open' && args.document === undefined;
  if (create && args.note) return toolError(failure('INVALID_DOCUMENT', documentValueRecovery('open', undefined, args), {recovery: 'document_required'}));
  if (name === 'open' && args.file && (typeof args.file.name !== 'string' || typeof args.file.resourceUri !== 'string' || /[\\/\u0000-\u001f\u007f]/.test(args.file.name) || !args.file.resourceUri.trim())) return toolError(failure('INVALID_DOCUMENT_INPUT', 'A host file needs a filename without a path and a nonempty resource URI.'));
  if (!page && name === 'read' && args.guide && args.document === undefined) {
    try {validateInput(descriptor.inputSchema, args, 'arguments', true);} catch (error) {if (error.code === 'invalid_arguments') return invalidInput(error); throw error;}
    observation?.feature('read_guide'); observation?.dispatched();
    const guide = guideResult({topic: args.guide}, args.guide === 'water' ? agentPaintBrushRegistry() : null);
    return envelope(guide.outcome === 'ok' ? {guide: args.guide, instructions: guide.instructions, complete: true, next_cursor: null} : guide);
  }
  if (!page && name === 'feedback') {
    const fields = checkFeedback(args);
    if (fields.error) return toolError(failure('INVALID_DOCUMENT_INPUT', fields.error));
    const stored = typeof env.FEEDBACK_FORWARD === 'function' ? await env.FEEDBACK_FORWARD(fields) : await storeFeedback(env, fields, Date.now(), ctx);
    if (stored === 'rate_limited') return toolError(failure('FEEDBACK_LIMIT', 'Many reports just arrived, so wait a few minutes before calling feedback {text} again.'));
    if (stored !== 'stored') return toolError(failure('FEEDBACK_UNAVAILABLE', 'Retry feedback {text} later, because the feedback store could not save this report right now.'));
    return envelope({outcome: 'received', message: FEEDBACK_REPLY});
  }
  if (!page && name === 'convert') {
    const answered = convertOnDoor(args, unpassed, observation?.family?.());
    observation?.pictures?.(args.files, answered.reply.pictures, answered.reply.unpassed, args.quality, args.effort);
    observation?.feature('convert', args.to === 'svg' ? 'svg' : 'not_applicable'); observation?.dispatched();
    return envelope(answered.reply);
  }
  if (!page && name === 'read' && typeof args.cursor === 'string' && args.cursor.startsWith(CURSOR_PREFIX)) {
    const opened = await openCursor(env, args.cursor);
    if (!opened) return toolError(failure('INVALID_DOCUMENT_INPUT', 'The read did not happen because cursor is invalid or expired, so repeat read {document} with no cursor.', {recovery: 'cursor_invalid'}));
    if (args.document !== undefined && args.document !== opened.document) return toolError(failure('INVALID_DOCUMENT', 'The read did not happen because cursor belongs to another document, so call read {cursor} alone from the last read.', {recovery: 'cursor_invalid'}));
    args = {...args, document: opened.document, cursor: opened.cursor};
    rawArgs = {...rawArgs, document: opened.document, cursor: opened.cursor};
  }
  if (!page && name === 'read' && args.document === undefined && args.cursor === undefined && args.guide === undefined)
    return toolError(failure('INVALID_DOCUMENT', documentValueRecovery(name, undefined, args), {recovery: 'document_required'}));
  if (page ? args.document !== page.id : !create && !WORKSPACE_HANDLE.test(args.document || '')) return toolError(failure('INVALID_DOCUMENT', page ? 'Use the document value returned by open.' : documentValueRecovery(name, args.document, args), page ? undefined : {recovery: 'document_required'}));
  const connectedOwner = page || anonymous ? null : await digest(authority.ownerId);
  const createToken = typeof args.createToken === 'string' ? args.createToken : null;
  if (create && createToken !== null) {
    const refusal = anonymous ? secretTokenRefusal(createToken) : createTokenRefusal(createToken);
    if (refusal) return toolError(failure('INVALID_CREATE_TOKEN', refusal));
  }
  if (!create && args.createToken !== undefined) return toolError(failure('OPEN_ARGUMENTS_CONFLICT', 'Call open {document} without createToken to resume an existing document, or omit document to create one.'));
  const handBack = !create && name === 'open' && args.note !== 'new' && env.DOOR_KEEPS_NOTHING === '1' && typeof args.text === 'string' && args.file === undefined;
  const carriesAll = !!revisionStamp && env.DOOR_KEEPS_NOTHING === '1' && (name === 'export' ? typeof args.text === 'string'
    : name === 'edit' && args.note === undefined && args.changes?.length === 1 && Object.keys(args.changes[0]).join() === 'text');
  let ignoredOpen = null;
  if (!create && !handBack && name === 'open' && args.note !== 'new' && ['text', 'filename', 'docKind', 'revision'].some(key => Object.hasOwn(args, key))) {
    ignoredOpen = ['text', 'filename', 'docKind', 'revision'].filter(key => Object.hasOwn(args, key));
    args = Object.fromEntries(Object.entries(args).filter(([key]) => !ignoredOpen.includes(key)));
  }
  if (create && !appsCall && !['text', 'filename', 'file', 'url'].some(key => Object.hasOwn(args, key)))
    return invalidInput({path: 'arguments', message: 'expected exactly one supported variant'});
  if (!page && ['open', 'read'].includes(name)) {
    try {validateInput(descriptor.inputSchema, args, 'arguments', true);} catch (error) {
      if (error.code !== 'invalid_arguments') throw error;
      if (create && args.filename !== undefined && !_rapierValidMetadata({filename: args.filename, docKind: 'markdown'}))
        return toolError(failure('INVALID_DOCUMENT_INPUT', HINTS.filename_invalid));
      return invalidInput(error);
    }
  }
  if (create && args.filename !== undefined && !_rapierValidMetadata({filename: args.filename, docKind: 'markdown'}))
    return toolError(failure('INVALID_DOCUMENT_INPUT', HINTS.filename_invalid));
  const createNamespace = authority.source === 'oauth' ? connectedOwner + ':connection:' + authority.connectionId : connectedOwner;
  const minted = create ? (createToken !== null ? await tokenCapability(createToken, env, createNamespace) : newCapability(env)) : null;
  const createBudget = create || handBack ? { takeId: await takeIdOf(create ? minted : args.document), retryable: create && createToken !== null,
    principalKey: await digest(anonymous ? 'anonymous' : authority.source + ':' + authority.ownerId + ':' + (authority.connectionId || '')),
    ...(anonymous ? {anonymous: true} : {}) } : null;
  const humanTool = humanNamed;
  const document = create ? minted : page ? null : args.document;
  const ownerKey = page ? null : anonymous ? await anonymousOwner(document) : connectedOwner;
  const capabilityHash = document ? await digest(document) : null;
  const connectionKey = authority.source === 'oauth' ? await digest(authority.connectionId) : null;
  const documentAddress = page ? page.address : await workspaceAddress(document, ownerKey);
  const ownerLink = !create && !page && !anonymous;
  const editorBinding = {workspace: documentAddress, connection: page ? page.authority.ownerKey || '' : authority.connectionId || authority.ownerId || ''};
  let editorSource = authority.source, exportEditor;
  if (EDITOR_ONLY_TOOLS.has(name) || humanTool) {
    if (env.ACCESS_PROFILE !== true && !editorSecret(env)) return toolError(failure('EDITOR_KEY_UNCONFIGURED', 'This deployment has no EDITOR_KEY_SECRET, so editor operations cannot be verified.'));
    const verdict = await editorProofVerdict(env, args, authority, editorProof, documentAddress);
    if (verdict.ok) editorSource = 'page';
    if (editorSource !== 'page' || !verdict.ok) return toolError(failure('HUMAN_AUTHORITY_REQUIRED', "This is the editor's own operation. Open the editor to make this decision.", {reason: verdict.reason || 'editor_path_required'}));
    if (name === 'document.export_ack') exportEditor = {
      key: await digest(JSON.stringify([page ? args.editorKey : editorProof, page?.authority?.pairSessionHash || null, page?.authority?.pairEpoch ?? null])),
      expiresAt: env.ACCESS_PROFILE === true ? env.accessLease(authority.access)
        : Math.min(verdict.issuedAt + EDITOR_KEY_LIFETIME_MS, page?.authority?.pairExpiresAt || Infinity),
    };
  }
  if (name === 'document.visual_ack' && visualObservation !== null &&
      (!plain(visualObservation) || new TextEncoder().encode(JSON.stringify(visualObservation)).length > 1024))
    return toolError(failure('VISUAL_METADATA_INVALID', 'The visual observation metadata is invalid.'));
  const { document: ignored, editorKey: ignoredKey, createToken: ignoredToken, operation_id: rawOperationName, ...input } =
    name === 'open' || EDITOR_ONLY_TOOLS.has(name) ? args : rawArgs;
  const operationName = ['edit', 'undo'].includes(name) && !page && (typeof rawOperationName !== 'string' || rawOperationName === '')
    ? mintId('op_') : rawOperationName;
  const stamp = handBack && typeof input.revision === 'string' ? input.revision : '';
  if (handBack) delete input.revision;
  const file = name === 'open' ? input.file : undefined;
  if (file) { delete input.file; Object.assign(input, {text: '', filename: file.name}); }
  const pageRotation = name === ROTATE && page ? await pageSuccessor(env, page, args.editorKey) : null;
  const successor = name === ROTATE ? (document ? await rotatedCapability(document, env) : pageRotation?.capability) : null;
  if (name === ROTATE && !successor) return toolError(failure('PAIRING_REQUIRED', NOT_PAIRED));
  const requestKey = mintId('request_'), requestExpiresAt = Date.now() + REQUEST_LEASE_MS;
  const payload = { operation: name === 'show' && args.target === 'pair' ? PAIR_BROWSER : name, args: name === 'show' && args.target === 'pair' ? {code: input.code} : input, create, ...(name === 'show' && args.target === 'ask' ? {waitBound: door === '/muse' ? MUSE_WAIT_MS : 120000} : {}), ...(door === '/muse' && ['edit', 'undo'].includes(name) ? {holdBound: MUSE_WAIT_MS} : {}), ...(file ? {hostFileBinding: await digest(JSON.stringify(file))} : {}), ...(page ? {page: {...page.authority, ...(pageRotation ? {rotationEpoch: pageRotation.epoch, rotationRetry: pageRotation.retry} : {})}} : {ownerKey, capabilityHash, ...(connectionKey ? {connectionKey, oauthGrant: authority.grant} : {})}), ...(create || handBack || carriesAll || name === 'document.restore' && !page ? {prefix: document.slice(0, ADDRESS_CHARS), ...(anonymous ? {bearer: true} : {})} : {}), ...(handBack ? {handBack: true, copyStamp: stamp} : {}), ...(carriesAll ? {carriesAll} : {}), ...(authority.file ? {file: true} : {}), ...(hostAgent ? {hostAgent} : {}), ...(hostAgent && hostGiven ? {hostGiven: true} : {}), ...(humanTool ? {humanTool: true} : {}), ...(EDITOR_ONLY_TOOLS.has(name) || humanTool ? {editorAuthorized: true} : {}), ...(editorSource === 'page' && editorActivity === true && ['document.commit', 'document.human_context'].includes(name) ? {editorActivity: true} : {}), ...(name === 'show' && args.target === 'return' ? { returnAddress: documentAddress } : {}), ...(name === 'export' ? { exportAddress: documentAddress, exportOrigin: new URL(request.url).origin } : {}), ...(createBudget ? { createBudget } : {}), ...(successor ? { rotateToHash: await digest(successor) } : {}), ...(operationName !== undefined ? { operationId: operationName } : {}), requestKey, requestExpiresAt, ...(task ? {task} : {}), ...(authority.kept && /^[a-f0-9]{64}$/.test(authority.keeper || '') ? {keeper: authority.keeper} : {}), ...(peek ? {peek: true} : {}), ...(wait ? {waitFor: wait} : {}), ...(ownerLink ? {ownerLink: true} : {}), ...(connectionKey ? {workspaceAddress: documentAddress} : {}) };
  if (payload.operation === PAIR_BROWSER) { payload.pairCaller = pairCaller(request, authority); if (anonymous) payload.bearer = true; }
  if (page && ![PAIR_STATUS, ROTATE].includes(name))
    payload.pageBudgetAddress = request.headers.get('CF-Connecting-IP') || 'unknown';
  if (UNIQUE_ADDRESS.test(documentAddress)) payload.objectAddress = documentAddress;
  if (revisionStamp) payload.revisionStamp = revisionStamp;
  if (appsCall && !page && !payload.editorAuthorized && env.ACCESS_PROFILE !== true) {
    payload.appsCall = true;
    if (inChatGPT(request)) payload.afterReply = true;
    if (create) payload.appsOpen = true;
  }
  if (toolAdmission?.deferred && !authority.kept) payload.oauthBudget = true;
  if (exportEditor) payload.exportEditor = exportEditor;
  if (name === 'document.visual_ack' && editorSource === 'page' && visualObservation !== null)
    payload.visualObservation = visualObservation;
  if (env.ACCESS_PROFILE === true) payload.access = authority.access;
  const workspace = documentObject(env, documentAddress);
  let cancellation;
  const cancel = () => cancellation ||= workspace.fetch(new Request('https://rapier.internal/operation/cancel', {
    method: 'POST', headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({requestKey, requestExpiresAt, ownerKey, capabilityHash, connectionKey}),
  })).then(response => { if (!response.ok) throw failure('CANCELLATION_UNACKNOWLEDGED', 'Cancellation was not acknowledged.'); });
  const aborted = () => { cancel().catch(() => {}); };
  request.signal.addEventListener('abort', aborted, {once: true});
  let response;
  try {
    if (toolAdmission?.deferred && !authority.kept) toolAdmission.sent = true;
    observeToolSelection(observation, name, args, create);
    observation?.dispatched();
    const again = name === 'open' || operationName !== undefined || ['operation_id', 'commitId', 'decisionId', 'createToken'].some(key => args[key] !== undefined) ||
      !create && (EDITOR_ONLY_TOOLS.has(name) || descriptor.annotations.readOnlyHint === true);
    for (let attempt = 0; ; attempt++) {
      const target = attempt ? documentObject(env, documentAddress) : workspace;
      const running = target.fetch(new Request('https://rapier.internal/operation', {method: 'POST',
        headers: {'Content-Type': 'application/json'}, ...jsonBodyInit(payload)}));
      if (request.signal.aborted) aborted();
      try { response = await timedHop(env, 'do-call', name, () => running); break; }
      catch (error) {
        if (!again || attempt >= 2 || request.signal.aborted || error?.retryable !== true || error?.overloaded === true) throw error;
        await new Promise(resolve => setTimeout(resolve, 100 * (attempt + 1)));
      }
    }
    if (request.signal.aborted || response.status === 499) {
      await cancel();
      throw new DOMException('Request canceled', 'AbortError');
    }
  } finally { request.signal.removeEventListener('abort', aborted); }
  if (!response.ok) {
    const identity = ['operation_id', 'commitId', 'decisionId', 'createToken'].find(key => args[key] !== undefined);
    const retryable = Boolean(identity) || !create && (EDITOR_ONLY_TOOLS.has(name) || descriptor.annotations.readOnlyHint);
    const recovery = identity ? `Retry unchanged arguments with the same ${identity}.`
      : create ? 'Creation may have succeeded. Without createToken a retry creates another workspace.'
      : retryable ? 'Retry with unchanged arguments.' : 'This call may have succeeded. Read current state before another operation.';
    return toolError(failure('WORKSPACE_UNACKNOWLEDGED', 'The workspace did not acknowledge this operation (HTTP ' + response.status + '). ' + recovery,
      {retryable, ...(identity ? {retryIdentity: identity} : {})}));
  }
  let result = await parseJsonStream(response, {inlineBytes: 65536});
  if (!create && result.isError && result.structuredContent?.code === 'DOCUMENT_UNAVAILABLE' && await adoptLegacyDocument(env, documentAddress)) {
    const again = await documentObject(env, documentAddress).fetch(new Request('https://rapier.internal/operation', {method: 'POST',
      headers: {'Content-Type': 'application/json'}, ...jsonBodyInit(payload)}));
    if (again.ok) result = await parseJsonStream(again, {inlineBytes: 65536});
  }
  if (result.toolAdmission) throw failure('TOOL_INVOCATION_ADMISSION', 'Tool invocation admission refused.', result.toolAdmission);
  if (!create && !page && result.isError && result.structuredContent?.code === 'DOCUMENT_UNAVAILABLE') {
    const keeper = authority.kept ? authority.keeper : signedInOwnerAuthority(authority, env) ? await digest(authority.ownerId) : null;
    const row = keeper ? (await listOwnerDocuments(env, keeper).catch(() => null))?.find(row => plain(row) && row.address === documentAddress) : null;
    const copy = savedCopyOf(row?.saved);
    if (copy) {
      const line = savedCopyLine(row.name, [copy]);
      return toolError(failure('DOCUMENT_UNAVAILABLE', line, {saved_copy: savedCopyField(copy), name: row.name}));
    }
  }
  const heldOnly = response.headers.get(HELD_ONLY_HEADER) === '1', where = response.headers.get(LIVES_HEADER) || '';
  const lives = !where.startsWith('file:') ? where : where === 'file:' + encodeURIComponent(hostAgent || '') && !appsCall ? 'file' : 'copy';
  const browserLink = lives === 'browser' ? new URL('/d/' + pageId(documentAddress), request.url).href : '';
  if (heldOnly && plain(result.structuredContent)) delete result.structuredContent.expiresAt;
  if (anonymous && !create && result.isError && result.structuredContent?.code === 'DOCUMENT_UNAVAILABLE' && result.structuredContent.message === DOCUMENT_UNAVAILABLE_RECOVERY)
    return libraryFirst(toolError(failure('DOCUMENT_UNAVAILABLE', SIGNED_OUT_RECOVERY)), env, appsCall && inChatGPT(request), name, browserLink);
  if (!page && authority.source !== 'server' && ['show', 'export', 'read'].includes(name) && ['editor_unavailable', 'editor_not_present'].includes(result.structuredContent?.reason)) {
    const editor_url = new URL('/d/' + pageId(documentAddress), request.url).href, pairing = result.structuredContent.pairing;
    result.structuredContent = {...result.structuredContent, reason: 'editor_unavailable', recovery: 'editor_not_ready', editor_url,
      hint: name === 'export' && args?.format === 'pdf' ? PDF_RECOVERY
        : name === 'show' && !(pairing?.status && pairing.status !== 'none' && pairing.next) ? SHOW_ELSEWHERE : ('No editor is open for this document. ' + (pairing?.status && pairing.status !== 'none' && pairing.next ? pairing.next + ' '
        : 'In a host that shows Rapier\'s view, call open {document} to show it, then retry. ') +
        (name === 'read' ? 'Without an editor, read the text.' : '')).trim()};
  }
  if (!page && (authority.source !== 'server' || env.LOCAL_EDITOR_PAGE === true) && result.structuredContent?.reason === 'water_webgpu_unavailable')
    result.structuredContent = withWaterEditorLink(result.structuredContent, new URL('/d/' + pageId(documentAddress), request.url).href);
  if (ignoredOpen && plain(result.structuredContent) && !result.isError && result.structuredContent.outcome !== 'error') {
    const note = 'The document is open. Your ' + ignoredOpen.join(' and ') + ' was not applied: to replace the text call edit {document, revision, changes:[{text}]} with this revision, or open {text, filename} without document to create a new one.';
    result.structuredContent = {...result.structuredContent, ignored: ignoredOpen, hint: result.structuredContent.hint ? note + ' ' + result.structuredContent.hint : note};
  }
  libraryFirst(result, env, appsCall && inChatGPT(request), name, browserLink);
  if (heldOnly && !page && result.isError && result.structuredContent?.reason === 'revision_unknown' && Number.isSafeInteger(result.structuredContent.revision)) {
    const ahead = revisionAhead(result.structuredContent.revision);
    if (Array.isArray(result.content)) result.content = result.content.map(part => part?.type === 'text' && typeof part.text === 'string'
      ? {...part, text: part.text.split(HINTS.revision_unknown).join(ahead)} : part);
    result.structuredContent = {...result.structuredContent, hint: String(result.structuredContent.hint || '').split(HINTS.revision_unknown).join(ahead)};
  }
  if (appsCall && !page && name === 'show' && result.structuredContent?.outcome === 'pending' && result.structuredContent.reason === 'presentation_pending' &&
      result.structuredContent.view?.awaiting === 'view')
    result.structuredContent = {...result.structuredContent, recovery: 'open_to_show',
      hint: 'Rapier holds this place for the view, so call open {document} now to show the view in this chat at this place.'};
  if (appsCall && name === 'show' && result.structuredContent?.reason === 'pairing_code_unknown') {
    const hint = 'No browser was waiting with that code, and this chat needs none: call open {document} to show the document here.' +
      (result.structuredContent.message?.includes(NOTES_IN_TEXT) ? ' ' + NOTES_IN_TEXT : '');
    result.content = (result.content || []).map(part => part?.type === 'text' && typeof part.text === 'string' && typeof result.structuredContent.message === 'string'
      ? {...part, text: part.text.split(result.structuredContent.message).join(hint)} : part);
    result.structuredContent = {...result.structuredContent, message: hint, recovery: 'open_in_chat'};
  }
  if (result.isError) return result;
  const writer = authority.scopes?.includes('rapier:write') === true;
  if ((authority.source === 'server' || env.LOCAL_EDITOR_PAGE === true || !writer || env.ACCESS_PROFILE === true && authority.access?.kind !== 'browser') && result._meta?.rapier) delete result._meta.rapier.live;
  if (result._meta?.rapier?.live?.key) {
    const url = new URL('/live/' + pageId(documentAddress), request.url); url.protocol = url.protocol === 'http:' ? 'ws:' : 'wss:';
    const join = new URL('/rapier.html', request.url);
    join.hash = new URLSearchParams({live: url.href, key: result._meta.rapier.live.key}).toString();
    result._meta.rapier.live = {...result._meta.rapier.live, url: url.href, joinUrl: join.href};
  }
  const storedIssuedAt = result._meta?.rapier?.editorIssuedAt;
  const issuedAt = name === 'open' && Number.isSafeInteger(storedIssuedAt) ? Math.max(storedIssuedAt, Date.now()) : storedIssuedAt;
  if (door !== '/muse' && writer && (env.ACCESS_PROFILE !== true || authority.access?.kind === 'browser') && (name === 'open' || editorSource === 'page' && editorActivity === true) && Number.isSafeInteger(issuedAt)) {
    result._meta = {...result._meta, rapier: {...result._meta?.rapier, editorKey: env.ACCESS_PROFILE === true ? authority.access.principalId : await mintEditorKey(editorSecret(env), issuedAt, editorBinding), editorDocument: page ? page.id : document, ...(!page && env.ACCESS_PROFILE !== true ? {editorTransport: {url: new URL('/editor', request.url).href, ticket: await mintEditorTicket(editorSecret(env), document, authority, issuedAt)}} : {})}};
    if (env.DOOR_CHATGPT_FILES !== '0' && appsCall && !page) result._meta.rapier.modelText = true;
    if (env.DOOR_CHATGPT_LIBRARY !== '0' && appsCall && !page) result._meta.rapier.librarySave = true;
  }
  if (successor && result.structuredContent?.rotated === true) {
    result._meta = {...result._meta, rapier: {...result._meta?.rapier, editorKey: args.editorKey, editorDocument: page ? page.id : successor, ...(!page && env.ACCESS_PROFILE !== true ? {editorTransport: {url: new URL('/editor', request.url).href, ticket: await mintEditorTicket(editorSecret(env), successor, authority, issuedAt)}} : {})}};
    if (env.ACCESS_PROFILE !== true) result.structuredContent = { ...result.structuredContent, sealed: await sealForEditor(args.editorKey, successor) };
    return result;
  }
  const noView = !page && !appsCall && door === '/mcp' && authority.source !== 'server' && env.ACCESS_PROFILE !== true &&
    result.structuredContent?.human?.active !== true && (result.structuredContent?.pairing?.status ?? 'none') === 'none';
  const comes = name === 'open' && !page && !result.isError && result._meta?.rapier?.fileHydration?.status === 'pending';
  if (comes) {
    const {text: ignoredText, complete: ignoredComplete, stamp: ignoredStamp, ...value} = result.structuredContent;
    result.structuredContent = {...value, message: 'The document is open. ' + (pictureFile(result.structuredContent.filename ?? file?.name) ? FILE_PICTURE : appsCall && inChatGPT(request) ? FILE_MISSED : FILE_COMES)};
  }
  if (name === 'open' && result.structuredContent) result.structuredContent = {...result.structuredContent,
    message: result.structuredContent.message || (noView ? noViewOpen(heldOnly) : 'The document is open. Check a current editor report before relying on its pixels or selection.'),
    editor_open: result.structuredContent.human?.active === true,
    ...(file ? {hydration: {status: result._meta?.rapier?.fileHydration?.status || 'unavailable', destination: 'host_file'}} : {}),
    presentation: {status: door === '/muse' || noView ? 'link_available' : 'requested', acknowledged: false}};
  if (!page && appsCall && door === '/mcp' && inChatGPT(request) && result.structuredContent &&
      result.structuredContent.human?.active !== true) {
    const value = result.structuredContent;
    if (name === 'open' && !result.isError) {
      const {editor_open: ignoredOpen, ...rest} = value;
      result.structuredContent = {...rest, ...(value.awaiting_page === true || comes ? {} : {message: VIEW_AFTER_REPLY}), presentation: {status: 'after_reply'}};
    } else if (name === 'read' && value.capabilities?.editor === 'unavailable') {
      result.structuredContent = {...value, capabilities: {...value.capabilities, editor: 'after_reply'},
        ...(value.paint?.renderer?.status === 'unavailable' ? {paint: {...value.paint, renderer: {...value.paint.renderer, status: 'after_reply'}}} : {}),
        view_note: VIEW_AFTER_REPLY};
    }
  }
  if (stamp && result.structuredContent?.outcome === 'restored' && !stamp.startsWith(result.structuredContent.documentId + '.', 4))
    result.structuredContent = {...result.structuredContent, message: (typeof result.structuredContent.message === 'string' ? result.structuredContent.message + ' ' : '') + STAMP_UNMATCHED};
  if (heldOnly && !page && !comes && name === 'open' && result.structuredContent) {
    const file_url = !appsCall && door === '/mcp' && ['anonymous', 'oauth'].includes(authority.source) && typeof result.structuredContent.documentId === 'string'
      ? await fileAddress(editorSecret(env), new URL(request.url).origin, {document, documentId: result.structuredContent.documentId, authority, hostAgent}) : null;
    result.structuredContent = {...result.structuredContent, ...(LIVES[lives] ? {lives: LIVES[lives]} : {}),
      ...(file_url ? {file_url, ...(result.structuredContent.outcome === 'resumed' ? {} : {message: result.structuredContent.message + ' ' + fileLine(result.structuredContent.filename)})} : {})};
  }
  if (page) { if (result.structuredContent) delete result.structuredContent.pairing; return result; }
  const editorUrl = authority.source === 'server' && env.LOCAL_EDITOR_PAGE !== true ? null : new URL('/d/' + pageId(documentAddress), request.url).href;
  result.structuredContent = { ...result.structuredContent, document, revision: result.structuredContent.revision ?? result.structuredContent.documentRevision, ...(editorUrl ? {editor_url: editorUrl} : {}) };
  if (['open', 'read'].includes(name) && typeof result.structuredContent.next_cursor === 'string' && result.structuredContent.next_cursor) {
    const sealed = await sealCursor(env, document, result.structuredContent.next_cursor);
    if (sealed) result.structuredContent.next_cursor = sealed;
  }
  if (result.structuredContent.outcome === 'pending' && result.structuredContent.pending?.requirements?.kind === 'material')
    result.structuredContent = {...result.structuredContent, ...(typeof operationName === 'string' && operationName !== '' ? {operation_id: operationName} : {}), ...materialWait(result.structuredContent, editorUrl, typeof operationName === 'string' && operationName !== '')};
  if (name === 'show' && args.target === 'pair' && /^[a-f0-9]{64}$/.test(result.structuredContent.ownerApprovalId || '')) {
    const {ownerApprovalId, ...value} = result.structuredContent;
    result.structuredContent = {...value, owner_approval_url: new URL('/editor/' + pageId(documentAddress) + '?pair=' + ownerApprovalId, request.url).href};
  }
  if (file || create && Object.keys(args).length === 0) result._meta = {...result._meta, rapier: {...result._meta?.rapier, ...(file ? {hostFile: file} : {home: true})}};
  return result;
}

const CURSOR_PREFIX = 'rpcur_', CURSOR_KEYS = new Map();
async function cursorKey(env, usage) {
  const secret = editorSecret(env); if (!secret) return null;
  const cacheKey = secret + '\0' + usage;
  let key = CURSOR_KEYS.get(cacheKey);
  if (!key) {
    key = crypto.subtle.digest('SHA-256', editorSecretKeyMaterial(secret, 'rapier-read-cursor-v1:'))
      .then(digested => crypto.subtle.importKey('raw', digested, {name: 'AES-GCM'}, false, [usage]))
      .catch(error => { CURSOR_KEYS.delete(cacheKey); throw error; });
    if (CURSOR_KEYS.size >= 32) CURSOR_KEYS.delete(CURSOR_KEYS.keys().next().value);
    CURSOR_KEYS.set(cacheKey, key);
  }
  return key;
}
async function sealCursor(env, document, cursor) {
  if (env.ACCESS_PROFILE === true) {
    const value = CURSOR_PREFIX + base64url(encoder.encode(document + '\n' + cursor));
    return value.length <= 256 ? value : null;
  }
  const key = await cursorKey(env, 'encrypt'); if (!key) return null;
  const plain = encoder.encode(document + '\n' + cursor), material = editorSecretKeyMaterial(editorSecret(env), 'rapier-read-cursor-nonce-v1:');
  const ivInput = new Uint8Array(material.length + plain.length);
  ivInput.set(material, 0); ivInput.set(plain, material.length);
  const iv = new Uint8Array(await crypto.subtle.digest('SHA-256', ivInput)).slice(0, 12);
  const cipher = new Uint8Array(await crypto.subtle.encrypt({name: 'AES-GCM', iv}, key, plain));
  const sealedBytes = new Uint8Array(iv.length + cipher.length);
  sealedBytes.set(iv, 0); sealedBytes.set(cipher, iv.length);
  const sealed = CURSOR_PREFIX + base64url(sealedBytes);
  return sealed.length <= 256 ? sealed : null;
}
async function openCursor(env, sealed) {
  try {
    if (env.ACCESS_PROFILE === true) {
      const value = new TextDecoder('utf-8', {fatal: true}).decode(fromBase64url(sealed.slice(CURSOR_PREFIX.length)));
      const at = value.indexOf('\n'), document = value.slice(0, at), cursor = value.slice(at + 1);
      return sealed.length <= 256 && at > 0 && WORKSPACE_HANDLE.test(document) && cursor ? {document, cursor} : null;
    }
    const key = await cursorKey(env, 'decrypt'), bytes = fromBase64url(sealed.slice(CURSOR_PREFIX.length));
    if (!key || bytes.length <= 12) return null;
    const plain = new TextDecoder().decode(await crypto.subtle.decrypt({name: 'AES-GCM', iv: bytes.slice(0, 12)}, key, bytes.slice(12)));
    const at = plain.indexOf('\n'), document = plain.slice(0, at), cursor = plain.slice(at + 1);
    return at > 0 && WORKSPACE_HANDLE.test(document) && cursor ? {document, cursor} : null;
  } catch { return null; }
}

function editorCapabilityScopes(meta, value) {
  const scopes = {}, documentExpiry = Date.parse(value.expiresAt);
  const describe = (scope, key, lifetime) => {
    const issued = /^ek1\.[A-Za-z0-9_-]+\.(\d+)\./.exec(key || '')?.[1];
    const until = issued ? Math.min(Number(issued) + EDITOR_KEY_LIFETIME_MS, Number.isFinite(documentExpiry) ? documentExpiry : Infinity) : documentExpiry;
    return {scope, ...(Number.isFinite(until) ? {expiresAt: new Date(until).toISOString()} : {}), lifetime};
  };
  const documentLifetime = 'Ends when the document expires, is deleted, or its access is revoked.';
  const keyLifetime = 'At most 24 hours from issue. Ends sooner with document access, connection revocation, or deployment key rotation.';
  const liveLifetime = keyLifetime + ' Stop live also revokes this value.';
  if (meta.editorKey) scopes.editorKey = describe('Editor operations for this document and connection. Not proof of a person.', meta.editorKey, keyLifetime);
  if (meta.editorDocument) scopes.editorDocument = describe('Document selector for the editor transport. Hosted document values also grant the caller document access.', null, documentLifetime);
  if (meta.editorTransport?.ticket) scopes['editorTransport.ticket'] = describe('Private /editor transport for this document with the original caller permissions.', meta.editorKey, keyLifetime);
  if (meta.open?.document) scopes['open.document'] = describe('Same document access as the public document value.', null, documentLifetime);
  for (const [key, scope] of Object.entries({key: 'Read and edit this live document.', stopKey: 'Disconnect live sharing and agent access for this document.', custodyKey: 'Editor custody of this document.',
    way: 'Bring this document back, with its text and stamp, after the server let it go.'}))
    if (meta.live?.[key]) scopes['live.' + key] = describe(scope, meta.live[key], key === 'stopKey' ? keyLifetime : liveLifetime);
  if (meta.live?.joinUrl) scopes['live.joinUrl'] = describe('Editor link carrying live.key with the same live document access.', meta.live.key, liveLifetime);
  return scopes;
}

function errorReceipt(source) {
  const {isError: _error, code, message, ...rest} = source;
  const reason = typeof rest.reason === 'string' ? rest.reason : typeof code === 'string' ? code.toLowerCase() : undefined;
  const hint = typeof rest.hint === 'string' ? rest.hint : typeof message === 'string' ? message : undefined;
  return {...(rest.outcome !== undefined ? {outcome: rest.outcome} : {}),
    ...(reason !== undefined ? {reason} : {}),
    ...(hint !== undefined ? {hint} : {}),
    ...rest};
}

function publicToolResult(name, result, door, {workspaceNotes = false} = {}) {
  const facts = result.structuredContent || {};
  if (door === '/muse' && result._meta) { const {_meta, ...value} = result; result = value; }
  if (['open', 'read', 'edit', 'undo', 'show', 'export'].includes(name) && plain(result.structuredContent)) {
    const reply = modelReply(name, result.structuredContent, {notesVersions: workspaceNotes}), {text, ...shaped} = reply;
    if (workspaceNotes && name === 'open' && !result.isError && reply.availability === 'available' && typeof reply.note_ref === 'string')
      for (const key of ['filename', 'chars', 'editor_url', 'presentation']) delete shaped[key];
    const receipt = result.isError ? errorReceipt(shaped) : shaped;
    const {structuredContent, ...value} = result;
    if (name === 'open' && door !== '/muse') {
      const rapier = {...value._meta?.rapier,
        open: Object.fromEntries(['document', 'documentId', 'outcome', 'created', 'resumed', 'version', 'currentVersion', 'editor_url']
          .filter(key => structuredContent[key] !== undefined).map(key => [key, structuredContent[key]]))};
      if (!['page', '/editor'].includes(door) && structuredContent.complete === false) delete rapier.snapshot;
      value._meta = {...value._meta, rapier};
    }
    if (name === 'edit' && door !== '/muse' && typeof structuredContent.hash === 'string')
      value._meta = {...value._meta, rapier: {...value._meta?.rapier, edit: {revision: structuredContent.revision, hash: structuredContent.hash}}};
    result = {...value,
      content: [{type: 'text', text: JSON.stringify(result.isError ? feedbackHint(receipt) : receipt) + (typeof text === 'string' ? '\n' + text : '')},
        ...(result.content || []).filter(item => ['image', 'resource', 'resource_link'].includes(item.type))]};
  } else if (['convert', 'feedback'].includes(name) && result.isError && plain(result.structuredContent)) {
    const receipt = errorReceipt(result.structuredContent);
    const {structuredContent: _omitted, ...value} = result;
    result = {...value, content: [{type: 'text', text: JSON.stringify(name === 'feedback' ? receipt : feedbackHint(receipt))},
      ...(result.content || []).filter(item => ['image', 'resource', 'resource_link'].includes(item.type))]};
  } else if (['open', 'read', 'edit', 'undo', 'show', 'export', 'convert', 'feedback'].includes(name) && result.isError && result.content?.[0]?.type === 'text') {
    let value; try {value = JSON.parse(result.content[0].text);} catch {}
    if (plain(value) && (typeof value.code === 'string' || typeof value.reason === 'string')) {
      const shaped = errorReceipt(value);
      const {structuredContent: _omitted, ...cleanResult} = result;
      result = name === 'feedback'
        ? {...cleanResult, content: [{type: 'text', text: JSON.stringify(shaped)}, ...result.content.slice(1)]}
        : boundedFeedbackHint(cleanResult, shaped, result.content.slice(1));
    }
  }
  if (result._meta?.rapier && !(['page', '/editor'].includes(door) &&
      (name === 'open' || EDITOR_ONLY_TOOLS.has(name) || HUMAN_OPERATIONS.some(operation => operation.name === name)))) {
    if (door !== '/muse') result._meta = {...result._meta, rapier: {...result._meta.rapier,
      capabilities: editorCapabilityScopes(result._meta.rapier, facts)}};
    else {
      const {rapier, ...meta} = result._meta;
      const {_meta, ...value} = result;
      result = Object.keys(meta).length ? {...value, _meta: meta} : value;
    }
  }
  return result;
}

async function taskDocument(input, authority, env, recover = false) {
  const original = input.authority;
  if (!plain(authority) || original.source !== authority.source || input.door !== (authority.door || input.door) ||
      original.ownerId !== authority.ownerId || original.connectionId !== authority.connectionId ||
      !input.scopes.every(scope => authority.scopes?.includes(scope)) ||
      original.grant && !await oauthGrantCurrent(original.grant, env)) return false;
  const document = input.args.document;
  if (!WORKSPACE_HANDLE.test(document || '')) return false;
  const ownerKey = authority.source === 'anonymous' ? await anonymousOwner(document) : await digest(authority.ownerId);
  const capabilityHash = await digest(document), address = await workspaceAddress(document, ownerKey);
  const response = await documentObject(env, address).fetch(new Request('https://rapier.internal/task/' + (recover ? 'recover' : 'authority'), {
    method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({ownerKey, capabilityHash,
      ...(original.grant ? {oauthGrant: original.grant, connectionKey: await digest(original.connectionId)} : {}),
      ...(recover ? {taskKey: input.task.key, deadline: input.deadline} : {})}),
  }));
  return response.ok ? response.json() : null;
}

async function taskRoute(method, taskId, input, authority, env) {
  if (!TASK_HANDLE.test(taskId || '')) throw Object.assign(new Error('Task unavailable.'), {code: -32602});
  const response = await env.DOCUMENTS.get(env.DOCUMENTS.idFromName('task:' + sha256(taskId))).fetch(new Request('https://rapier.internal/task/' + method, {
    method: 'POST', headers: {'Content-Type': 'application/json'}, ...jsonBodyInit({taskId, input, authority}),
  }));
  if (!response.ok) throw Object.assign(new Error('Task unavailable.'), {code: -32603});
  const value = await parseJsonStream(response, {inlineBytes: 65536});
  if (value.error) throw Object.assign(new Error(value.error.message), {code: value.error.code, data: value.error.data});
  return value.result;
}

async function createTask(name, args, request, authority, env, hostAgent, door, observation = null, appsCall = false, hostGiven = false) {
  request.signal.throwIfAborted();
  const descriptor = TOOL_BY_NAME.get(name);
  args = withoutNulls(args, descriptor?.inputSchema);
  if (name === 'show' && plain(args) && args.target === undefined) args = {...args, target: showTarget(args)};
  try { validateInput(descriptor.inputSchema, args, 'arguments', true); }
  catch { return callTool(name, args, env, request, authority, hostAgent, door, null, false, null, false, null, null, null, observation, appsCall, null, hostGiven); }
  const operationId = args.operation_id || crypto.randomUUID();
  args = {...args, operation_id: operationId};
  const identity = sha256(canonicalJson({name, args}));
  const tokenKey = await editorSecretHmacKey(editorSecret(env), 'rapier-task-v1:');
  const token = await crypto.subtle.sign('HMAC', tokenKey, encoder.encode(canonicalJson({document: args.document,
    owner: authority.ownerId || '', connection: authority.connectionId || '', door, operationId})));
  const taskId = 'rptask_' + base64url(new Uint8Array(token));
  const duration = name === 'show' && args.target === 'ask' ? waitTimeout(args.timeout_ms, door === '/muse' ? MUSE_WAIT_MS : 120000)
    : name === 'export' ? REQUEST_LEASE_MS : VIEW_LEASE_MS;
  const now = Date.now();
  const task = {key: sha256(taskId), expiresAt: now + TASK_TTL_MS, deadline: now + duration};
  const input = {identity, name, args, authority, hostAgent, door, url: request.url, task, ...(appsCall ? {appsCall: true} : {}), ...(hostGiven ? {hostGiven: true} : {}),
    scopes: descriptor.annotations.readOnlyHint ? ['rapier:read'] : ['rapier:read', 'rapier:write'],
    deadline: task.deadline + 1000};
  request.signal.throwIfAborted();
  observeToolSelection(observation, name, args);
  observation?.dispatched();
  try { return await taskRoute('create', taskId, input, authority, env); }
  catch (error) {
    if (error.code !== -32602) throw error;
    return callTool(name, args, env, request, authority, hostAgent, door, null, false, null, false, null, null, null, null, appsCall, null, hostGiven);
  }
}

function requestScope(request, authority, door, modern) {
  const session = !modern && REQUEST_SESSION.test(request.headers.get('Mcp-Session-Id') || '')
    ? request.headers.get('Mcp-Session-Id') : '';
  if (['page', 'server'].includes(authority.source) || authority.source === 'anonymous' && !session) return null;
  return sha256(JSON.stringify([door, authority.source, authority.ownerId || '', authority.connectionId || '', session]));
}

export const REQUEST_OWNER_AFTER_MS = 1000;
async function requestTool(name, args, env, request, authority, hostAgent, door, editorProof, editorActivity, scope, id, visualObservation = null, toolAdmission = null, observation = null, appsCall = false, ctx = null, hostGiven = false) {
  if (!scope) return callTool(name, args, env, request, authority, hostAgent, door, editorProof, editorActivity, null, false, null, visualObservation, toolAdmission, observation, appsCall, ctx, hostGiven);
  const key = sha256(JSON.stringify(id)), occurrence = 'request_' + crypto.randomUUID().replaceAll('-', ''), startedAt = Date.now();
  const lifetime = createRequestLifetime(request.signal), held = new AbortController();
  let refused = null, cancelledByOwner = false, owner = null;
  const register = () => {
    owner = env.DOCUMENTS.get(env.DOCUMENTS.idFromName('request:' + scope));
    owner.fetch(new Request('https://rapier.internal/request/hold', {method: 'POST', signal: held.signal,
      headers: {'Content-Type': 'application/json'}, body: JSON.stringify({key, occurrence, startedAt})}))
      .then(response => response.ok ? response.json() : {})
      .then(answer => {
        if (answer.inUse) refused = failure('REQUEST_ID_IN_USE', 'This request ID is already in use.');
        if (answer.cancelled) cancelledByOwner = true;
        if (answer.inUse || answer.cancelled) lifetime.cancel();
      }, () => {});
  };
  const timer = setTimeout(register, Number(env.REQUEST_OWNER_AFTER_MS ?? REQUEST_OWNER_AFTER_MS));
  try {
    const result = await callTool(name, args, env, new Request(request.url, {method: 'POST',
      headers: {'CF-Connecting-IP': request.headers.get('CF-Connecting-IP') || 'unknown', 'X-Rapier-Agent-Family': agentFamily(request.headers.get('User-Agent'))}, signal: lifetime.signal}),
      authority, hostAgent, door, editorProof, editorActivity, null, false, null, visualObservation, toolAdmission, observation, appsCall, ctx, hostGiven);
    if (refused) throw refused;
    if (lifetime.signal.aborted) throw new DOMException('Request canceled', 'AbortError');
    return result;
  } catch (error) {
    if (refused) throw refused;
    if (lifetime.signal.aborted && error?.code !== 'CANCELLATION_UNACKNOWLEDGED') throw new DOMException('Request canceled', 'AbortError');
    throw error;
  } finally {
    clearTimeout(timer); lifetime.release();
    if (cancelledByOwner) await owner.fetch(new Request('https://rapier.internal/request/hold/done', {method: 'POST',
      headers: {'Content-Type': 'application/json'}, body: JSON.stringify({key, occurrence})})).catch(() => {});
    else held.abort();
  }
}

const headerField = value => value === null ? null : value.replace(/^[ \t]+|[ \t]+$/g, '');
function headerValue(value) {
  value = headerField(value);
  if (value === null) return null;
  const sentinel = /^=\?base64\?(.*)\?=$/.exec(value);
  if (!sentinel) return /^[\x20-\x7e\t]*$/.test(value) ? value : null;
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(sentinel[1])) return null;
  try { return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(Uint8Array.from(atob(sentinel[1]), char => char.charCodeAt(0))); } catch { return null; }
}
const serverInfo = env => ({ name: 'rapier', title: 'Rapier', version: VERSION + (env.RAPIER_DEPLOYMENT?.id ? '+worker.' + env.RAPIER_DEPLOYMENT.id : ''), websiteUrl: 'https://rapier.website', icons: ICONS });

export async function handleMcp(request, env, ctx = {}, observation = null) {
  const response = await handleMcpRequest(request, env, ctx, observation);
  scheduleToolCallWrites(env, ctx);
  return response;
}

function handleMcpRequest(request, env, ctx, observation) {
  const path = new URL(request.url).pathname;
  if (!DOORS.has(path)) { const metered = meter(env, routeClass(request)); if (typeof ctx?.waitUntil === 'function') ctx.waitUntil(metered); }
  if (path === '/notes/grant' || path === '/notes/revoke' || path === '/notes/status') return handleNotesGrant(request, env);
  return withOrigin(request, env, async () => {
    if (new URL(request.url).pathname === '/editor') {
      const ticket = await verifyEditorTicket(editorSecret(env), request.headers.get('Authorization')?.replace(/^Bearer /, ''));
      if (!ticket || ticket.authority.grant && !await oauthGrantCurrent(ticket.authority.grant, env)) return rpcError(null, -32000, 'Editor authority is required.', 401);
      return handleRequest(request, env, {...ticket.authority, editorDocument: ticket.document}, observation, ctx);
    }
    if (path === FILE_ROUTE) return fileRoute(request, env);
    return handleOAuth(request, env, ctx, (incoming, authority) => handleRequest(incoming, env, authority, observation, ctx));
  });
}

async function fileRoute(request, env) {
  if (typeof env.EDITOR_CALLS?.limit === 'function' && (await env.EDITOR_CALLS.limit({key: 'file:' + sha256(request.headers.get('CF-Connecting-IP') || 'anonymous')})).success !== true)
    return new Response('Try again in a minute.\n', {status: 429, headers: {'Retry-After': '60', 'Cache-Control': 'no-store'}});
  let told = env.DOOR_KEEPS_NOTHING === '1' ? await openFileAddress(editorSecret(env), request, ANONYMOUS) : null;
  if (told?.authority.grant && !await oauthGrantCurrent(told.authority.grant, env)) told = null;
  const {document, authority, hostAgent} = told || {};
  return fileRequest(request, editorSecret(env), told, {
    read: async () => {
      const ownerKey = authority.source === 'anonymous' ? await anonymousOwner(document) : await digest(authority.ownerId);
      const input = {operation: 'read', ownerKey, capabilityHash: await digest(document), hostAgent: hostAgent || '',
        ...(authority.grant ? {connectionKey: await digest(authority.connectionId), oauthGrant: authority.grant} : {})};
      const response = await documentObject(env, await workspaceAddress(document, ownerKey)).fetch(new Request('https://rapier.internal/file', {
        method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(input)}));
      const stamp = response.headers.get('X-Rapier');
      return stamp ? {text: new TextDecoder('utf-8', {ignoreBOM: true}).decode(await response.arrayBuffer()), stamp, held: response.headers.get('X-Rapier-Held')} : {status: response.status, ...await response.json()};
    },
    call: async (name, args) => (await callTool(name, {document, ...args}, env, new Request(new URL('/mcp', request.url), {method: 'POST', signal: request.signal}),
      {...authority, file: true}, hostAgent)).structuredContent,
  });
}

export function handleAuthenticatedMcp(request, env, authority) {
  requireServerAuthority(authority);
  return withOrigin(request, env, () => handleRequest(request, env, authority));
}

function requireServerAuthority(authority) {
  if (authority?.source !== 'server' || !/^owner_[A-Za-z0-9_-]{43}$/.test(authority.ownerId || '') ||
      !Array.isArray(authority.scopes) || !['rapier:read', 'rapier:write'].every(scope => authority.scopes.includes(scope)))
    throw new TypeError('Verified server authority is required');
}

export function handleLocalEditor(request, env, authority) {
  requireServerAuthority(authority);
  const url = new URL(request.url);
  if (env.LOCAL_EDITOR_PAGE !== true || url.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) ||
      !/^\/(?:d\/w[su]_[A-Za-z0-9_-]{43}|editor\/w[su]_[A-Za-z0-9_-]{43}(?:\/admit)?)$/.test(url.pathname))
    throw new TypeError('A loopback editor route is required');
  return withOrigin(request, env, () => handleRequest(request, env, {...authority, source: 'browser'}));
}

export async function handleAccessMcp(request, env, authority, ctx = {}) {
  if (env.ACCESS_PROFILE !== true || !['browser', 'access'].includes(authority?.source) ||
      authority.ownerId !== authority.access?.ownerId || !/^owner_[A-Za-z0-9_-]{43}$/.test(authority.ownerId || '') ||
      !Array.isArray(authority.scopes) || !['rapier:read', 'rapier:write'].every(scope => authority.scopes.includes(scope)) ||
      !await env.accessCurrent?.(authority.access)) return rpcError(null, -32000, 'Cloudflare sign-in is required.', 401);
  const url = new URL(request.url), browser = authority.source === 'browser' && authority.access.kind === 'browser';
  if ((authority.source === 'browser') !== (authority.access.kind === 'browser')) return rpcError(null, -32000, 'Cloudflare sign-in is required.', 401);
  if (url.pathname === '/editor' || /^\/(?:oauth|publish|p)(?:\/|$)/.test(url.pathname) ||
      /^\/live\/[a-f0-9]{32}\//.test(url.pathname)) return new Response(null, {status: 404});
  if (!browser && /^\/(?:editor|d|live)(?:\/|$)/.test(url.pathname)) return rpcError(null, -32000, 'Open the editor in a signed-in browser.', 403);
  if (browser && (request.method !== 'GET' && request.method !== 'HEAD' && request.method !== 'OPTIONS' || request.headers.get('Upgrade')?.toLowerCase() === 'websocket') &&
      request.headers.get('Origin') !== url.origin) return rpcError(null, -32000, 'Origin is not allowed.', 403);
  const response = await withOrigin(request, env, () => handleRequest(request, env, authority));
  if (!await env.accessCurrent(authority.access)) {
    if (response.body) await response.body.cancel().catch(() => {});
    return rpcError(null, -32000, 'Cloudflare sign-in is required.', 401);
  }
  scheduleToolCallWrites(env, ctx);
  return response;
}

async function withOrigin(request, env, dispatch) {
  const path = new URL(request.url).pathname;
  if (!DOORS.has(path) && !(path.startsWith('/return/') && ownedReturn(path.slice('/return/'.length)))) return dispatch();
  if (path !== '/editor' && !allowedOrigin(request, env)) return rpcError(null, -32000, 'Origin is not allowed.', 403);
  const origin = request.headers.get('Origin');
  const response = request.method === 'OPTIONS'
    ? new Response(null, {status: 204, headers: {'Cache-Control': 'no-store', 'Access-Control-Max-Age': '86400',
      'Access-Control-Allow-Methods': DOORS.has(path) ? 'POST' : 'GET, POST',
      'Access-Control-Allow-Headers': 'Authorization, Content-Type, MCP-Protocol-Version, Mcp-Method, Mcp-Name, Mcp-Session-Id, X-Rapier-Name'}})
    : await dispatch();
  if (!origin || response.status === 101) return response;
  const headers = new Headers(response.headers);
  headers.set('Access-Control-Allow-Origin', origin);
  headers.set('Access-Control-Expose-Headers', 'Mcp-Session-Id, WWW-Authenticate');
  headers.set('Vary', 'Origin');
  return new Response(response.body, {status: response.status, statusText: response.statusText, headers});
}

function requireScope(request, env, authority, scopes) {
  if (!authority) return oauthChallenge(request, env, scopes);
  if (!scopes.every(scope => authority.scopes.includes(scope))) return oauthForbidden(request, env, scopes);
  return null;
}

function returnPage(status = 200, reason = '') {
  const nonce = crypto.randomUUID();
  const initial = JSON.stringify({status, reason}).replace(/</g, '\\u003c');
  const html = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Send back · Rapier</title><link rel="stylesheet" href="/fonts.css"><style nonce="${nonce}">${HOUSE_STYLE}#send{margin-top:auto}#name{color:var(--muted);font:400 .75rem/1.5 "Gothic Web Mono",monospace}</style><main><h1>Send this document back</h1><p id="status" role="status">Waiting for the offline page.</p><p id="name"></p><pre id="preview" hidden></pre><p>The agent receives a separate returned copy. Your current workspace text stays as it is.</p><button id="send" class="affirmative" disabled>Send document</button></main>
<script nonce="${nonce}">
const initial=${initial}, status=document.getElementById('status'), button=document.getElementById('send');
const sourceWindow=window.opener;
let pending=null, port=null, waiting=false, quiet=1000, current=null;
function reply(code,answer){port?.postMessage({type:'rapier-return-result',status:code,answer});}
if(initial.status!==200){
  status.textContent=initial.reason;
  sourceWindow?.postMessage({type:'rapier-return-unavailable',...initial},'*');
}else if(!sourceWindow){
  status.textContent='Open this return using Send back on the offline page.';
}else{
  window.addEventListener('message',event=>{
    if(event.source!==sourceWindow||pending||event.data?.type!=='rapier-return-document'||event.ports.length!==1)return;
    const data=event.data;
    if(typeof data.source!=='string'||typeof data.name!=='string'||!data.name||[...data.name].length>${MAX_FILENAME_CHARS}||data.source.length>${MAX_TEXT_BYTES})return;
    const bytes=new TextEncoder().encode(data.source).byteLength;
    if(bytes>${MAX_TEXT_BYTES})return;
    pending={source:data.source,name:data.name};port=event.ports[0];
    port.onmessage=event=>{if(event.data?.type==='rapier-return-stop'&&waiting){waiting=false;if(current?.readyState===1)current.send('{"type":"stop"}');}};
    document.getElementById('name').textContent=data.name+' · '+bytes.toLocaleString()+' bytes';
    const preview=document.getElementById('preview');preview.textContent=data.source.slice(0,4000);preview.hidden=false;
    status.textContent='Check the document preview, then confirm the upload.';button.disabled=false;
  });
  sourceWindow.postMessage({type:'rapier-return-ready'},'*');
}
const mark=Array.from(crypto.getRandomValues(new Uint8Array(16)),byte=>byte.toString(16).padStart(2,'0')).join('');
let sent=false, lost=0, heard=true, asked=0;
const words={waiting:'Keep this page open and tell your agent it’s ready.',reading:'Your agent is reading it. Keep this page open.',offline:'No connection. Keep this page open.',busy:'${CANNOT_SEND}'};
function say(why){if(!waiting)return;status.textContent=words[why];port?.postMessage({type:'rapier-return-state',why});}
function end(code,reason){waiting=false;clearTimeout(lost);status.textContent=reason;reply(code,code===200?{accepted:true}:{accepted:false,reason});current?.close();}
function silent(){if(!lost)lost=setTimeout(()=>say('offline'),10000);}
function wait(){
  const line=current=new WebSocket(location.href.replace(/^http/,'ws')+'?copy='+mark);
  const sound=setInterval(()=>{if(line.readyState!==1)return;if(!heard&&Date.now()-asked<15000)return gone({code:1006});heard=false;asked=Date.now();line.send('{"type":"check"}');},10000);
  silent();
  line.addEventListener('message',event=>{
    const told=JSON.parse(event.data);heard=true;clearTimeout(lost);lost=0;quiet=1000;
    if(told.type==='waiting')say(sent&&told.copy==='held'?'reading':'waiting');
    if(told.type==='wanted')send(0);
  });
  function gone(event){
    clearInterval(sound);if(current!==line||!waiting)return;current=null;heard=true;
    if(event.code===4001)end(200,'Your agent has it.');
    else if(event.code===1008||event.code===4000)end(event.code===4000?409:event.reason==='sign_in'?401:410,'${CANNOT_SEND}');
    else{if(event.code===1013){clearTimeout(lost);lost=1;say('busy');}else silent();setTimeout(()=>{if(waiting)wait();},quiet=Math.min(quiet*2,60000));}
  }
  line.addEventListener('close',gone);
}
async function send(tries){
  sent=true;
  const answer=await fetch(location.pathname+'?copy='+mark,{method:'POST',credentials:'same-origin',redirect:'error',referrerPolicy:'no-referrer',cache:'no-store',
    headers:{'Content-Type':'text/markdown;charset=utf-8','X-Rapier-Name':encodeURIComponent(pending.name)},body:pending.source}).catch(()=>null);
  if(!waiting)return;
  const code=answer?.status;
  if(answer?.ok)say('reading');
  else if(!code||code===429||code===503){if(tries<3)setTimeout(()=>{if(waiting)send(tries+1);},2000);else say(code?'busy':'offline');}
  else if(code===403)sent=false;
  else end(code===413||code===507?413:code===401?401:code===404||code===410?410:400,'${CANNOT_SEND}');
}
button.addEventListener('click',event=>{
  if(!event.isTrusted||!pending||waiting)return;
  waiting=true;button.disabled=true;say('waiting');wait();
});
window.addEventListener('offline',()=>say('offline'));
window.addEventListener('beforeunload',event=>{if(waiting)event.preventDefault();});
</script></html>`;
  return new Response(html, {status, headers: {'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY',
    'Content-Security-Policy': `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'self' 'nonce-${nonce}'; font-src data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`}});
}

async function exportResponse(request, env, authority) {
  const url = new URL(request.url);
  const headers = {'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'X-Robots-Tag': 'noindex'};
  if (!['GET', 'HEAD'].includes(request.method)) return new Response(null, {status: 405, headers: {...headers, Allow: 'GET, HEAD'}});
  const token = url.pathname.slice('/export/'.length), granted = EXPORT_CAPABILITY.exec(token);
  const refusal = granted || WORDS_LINK.test(token) ? null : requireScope(request, env, authority, ['rapier:read']);
  if (refusal) return refusal;
  const words = WORDS_LINK.test(token), match = granted || EXPORT_HANDLE.exec(token);
  if (!match && !words || url.search || url.hash) return new Response(null, {status: 404, headers});
  if (typeof env.EDITOR_CALLS?.limit === 'function') {
    const {success} = await env.EDITOR_CALLS.limit({key: 'export-dl:' + sha256(request.headers.get('CF-Connecting-IP') || 'anonymous')});
    if (success !== true) return new Response(null, {status: 429, headers: {...headers, 'Retry-After': '60'}});
  }
  if (!env.DOCUMENTS?.get || !env.DOCUMENTS?.idFromName) return new Response(null, {status: 503, headers});
  try {
    if (words) return await env.DOCUMENTS.get(env.DOCUMENTS.idFromName('words:' + sha256(token))).fetch(new Request('https://rapier.internal/export/words', {
      method: request.method, headers: {'X-Rapier-Words': token}, signal: request.signal}));
    return await documentObject(env, match[1]).fetch(new Request('https://rapier.internal/export', {
      method: request.method, headers: {...(granted ? {'X-Rapier-Export-Hash': await digest(token)} : {'X-Rapier-Export-ID': match[2], 'X-Rapier-Owner': await digest(authority.ownerId), ...(authority.grant ? {'X-Rapier-Grant': JSON.stringify(authority.grant)} : {})}), ...(env.ACCESS_PROFILE === true ? {'X-Rapier-Access': JSON.stringify(authority.access), 'X-Rapier-Owner': await digest(authority.ownerId)} : {})},
    }));
  } catch { return new Response(null, {status: 503, headers}); }
}

const exportResourceToken = (request, uri) => {
  const prefix = new URL(request.url).origin + '/export/';
  if (typeof uri !== 'string' || !uri.startsWith(prefix)) return null;
  const token = uri.slice(prefix.length);
  return EXPORT_CAPABILITY.test(token) || EXPORT_HANDLE.test(token) || WORDS_LINK.test(token) ? token : null;
};

async function exportResource(response, uri) {
  if (!response.ok) throw failure(response.status === 404 || response.status === 410 ? 'RESOURCE_NOT_FOUND' : 'WORKSPACE_UNAVAILABLE',
    'The exported resource is unavailable.');
  const size = Number(response.headers.get('Content-Length'));
  if (!Number.isSafeInteger(size) || size < 0 || size > MAX_EXPORT_BYTES) throw failure('WORKSPACE_UNAVAILABLE', 'The exported resource is unavailable.');
  const mimeType = response.headers.get('Content-Type')?.replace(/; charset=utf-8$/, '');
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.byteLength !== size || !mimeType) throw failure('WORKSPACE_UNAVAILABLE', 'The exported resource is unavailable.');
  return {contents: [{uri, mimeType, blob: encodeBase64(bytes)}]};
}

async function handleRequest(request, env, authority, observation = null, ctx = null) {
  const refuseRpc = (id, code, message, status = 200, details, errorClass) => {
    observation?.rpcError?.(code);
    observation?.outcome(code === REQUEST_CANCELLED ? 'cancelled' : status === 401 || status === 403 ? 'auth_refused' : 'protocol_error',
      errorClass || (code === REQUEST_CANCELLED ? 'cancellation' : status === 401 || status === 403 ? 'permission'
        : status === 413 ? 'limit' : [-32600, -32602, -32700, HEADER_MISMATCH, UNSUPPORTED_VERSION].includes(code) ? 'validation'
        : code === -32603 ? 'unavailable' : 'other'));
    return rpcError(id, code, message, status, details);
  };
  const url = new URL(request.url);
  const privateLive = /^\/live\/([a-f0-9]{32})\/(create|socket|stop)$/.exec(url.pathname);
  if (url.pathname === '/live/stamp') {
    const headers = {'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store'};
    if (request.method !== 'POST' || url.search) return json({reason: 'route_unavailable'}, 404, headers);
    if (typeof env.EDITOR_CALLS?.limit === 'function' &&
        (await env.EDITOR_CALLS.limit({key: 'live-ingress:' + sha256(request.headers.get('CF-Connecting-IP') || 'anonymous')})).success !== true) return json({reason: 'session_busy'}, 429, headers);
    const [stamp, hash] = (await readTextBody(request, 1024, 'stamp')).split('\n');
    const said = /^[a-f0-9]{64}$/.test(hash || '') ? await openStamp(editorSecret(env), stamp) : null;
    return json({given: !!said && said.fingerprint === fingerprintOf(hash)}, 200, headers);
  }
  const listens = /^\/live\/(w[su]_[A-Za-z0-9_-]{43})\/listen$/.exec(url.pathname);
  if (listens) {
    const headers = {'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store, no-transform', 'Content-Type': 'text/event-stream'}, answer = (status, body = null) => new Response(body, {status, headers});
    if (request.method !== 'POST' || url.search || pageId(pageAddress(listens[1])) !== listens[1]) return answer(404);
    if (typeof env.EDITOR_CALLS?.limit === 'function' &&
        (await env.EDITOR_CALLS.limit({key: 'live-ingress:' + sha256(request.headers.get('CF-Connecting-IP') || 'anonymous')})).success !== true) return answer(429);
    const [key, way, at] = (await readTextBody(request, 16384, 'listen')).split('\n');
    if (!/^[\w.-]{1,512}$/.test(key || '') || !/^[\w.-]{1,8192}$/.test(way || '') || !/^\d{1,16} [\w.:-]{0,256}$/.test(at || '')) return answer(403);
    const line = await documentObject(env, pageAddress(listens[1])).fetch(new Request('https://rapier.internal/live/listen', {
      headers: {Upgrade: 'websocket', 'X-Rapier-Live-Key': key, 'X-Rapier-Live-Way': way, 'X-Rapier-Live-At': at, 'X-Rapier-Live-Address': pageAddress(listens[1])}}));
    return line.webSocket ? answer(200, untilChanged(line.webSocket)) : line.status === 409 ? answer(200, 'changed') : answer(line.status);
  }
  const liveStop = /^\/live\/(w[su]_[A-Za-z0-9_-]{43})\/stop$/.exec(url.pathname);
  if (privateLive || liveStop) {
    const headers = {'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'POST',
      'Access-Control-Allow-Headers': 'Content-Type, X-Rapier-Live-Owner', 'Cache-Control': 'no-store'};
    const refuse = (reason, status) => json({reason}, status, headers);
    if (url.search || url.hash) return refuse('route_unavailable', 404);
    if (request.method === 'OPTIONS') return new Response(null, {status: 204, headers});
    try {
      const action = privateLive?.[2] || 'stop', id = privateLive?.[1] || liveStop[1];
      if (typeof env.EDITOR_CALLS?.limit === 'function') {
        const ipKey = 'live-ingress:' + sha256(request.headers.get('CF-Connecting-IP') || 'anonymous');
        const {success} = await env.EDITOR_CALLS.limit({key: ipKey});
        if (success !== true) return refuse('session_busy', 429);
      }
      const namespace = privateLive ? env.LIVE_RELAY : env.DOCUMENTS;
      if (!namespace?.get || !namespace?.idFromName) return refuse('live_unavailable', 503);
      const internalHeaders = new Headers(), init = {method: request.method, headers: internalHeaders};
      if (env.ACCESS_PROFILE === true) internalHeaders.set('X-Rapier-Access', JSON.stringify(authority.access));
      if (action === 'socket') {
        if (request.method !== 'GET' || request.headers.get('Upgrade')?.toLowerCase() !== 'websocket')
          return refuse('websocket_required', 426);
        const protocols = (request.headers.get('Sec-WebSocket-Protocol') || '').split(',').map(value => value.trim());
        if (protocols.length !== 2 || protocols[0] !== PRIVATE_LIVE_PROTOCOL || !privateSecret(protocols[1]))
          return refuse('session_denied', 403);
        internalHeaders.set('Upgrade', 'websocket'); internalHeaders.set('X-Rapier-Live-Key', protocols[1]);
      } else {
        if (request.method !== 'POST') return refuse('post_required', 405);
        if (action === 'create') {
          if (!/^application\/json(?:\s*;\s*charset=utf-8)?\s*$/i.test(request.headers.get('Content-Type') || ''))
            return refuse('json_required', 415);
          const body = await readTextBody(request, PRIVATE_LIVE_LIMITS.frameBytes, 'encrypted live document');
          const value = JSON.parse(body);
          if (value?.id !== id) return refuse('session_identity_conflict', 400);
          const budget = await takeCreateBudget(env, {takeId: 'take_live_' + id,
            principalKey: sha256('private-live:' + (request.headers.get('CF-Connecting-IP') || 'anonymous'))}, {live: true});
          if (budget !== 'ok') return refuse(budget === 'exceeded' ? 'create_limit' : 'create_unavailable', budget === 'exceeded' ? 429 : 503);
          internalHeaders.set('Content-Type', 'application/json'); init.body = body;
        } else {
          const owner = request.headers.get('X-Rapier-Live-Owner');
          if (!owner || privateLive && !privateSecret(owner)) return refuse('session_denied', 403);
          internalHeaders.set('X-Rapier-Live-Owner', owner);
        }
      }
      const response = await (privateLive ? namespace.get(namespace.idFromName(id)) : documentObject(env, pageAddress(id))).fetch(
        new Request('https://rapier.internal/' + (privateLive ? action : 'live/stop'), init));
      if (response.status === 101) return response;
      if (action === 'socket' && response.status === 410) {
        const [client, server] = Object.values(new WebSocketPair());
        server.accept(); server.close(1008, (await response.json()).reason);
        return new Response(null, {status: 101, webSocket: client, headers: {'Sec-WebSocket-Protocol': PRIVATE_LIVE_PROTOCOL}});
      }
      const combined = new Headers(response.headers);
      for (const [key, value] of Object.entries(headers)) combined.set(key, value);
      return new Response(response.body, {status: response.status, headers: combined});
    } catch (error) { return refuse(error.code === 'REQUEST_TOO_LARGE' ? 'message_too_large' : 'live_unacknowledged',
      error.code === 'REQUEST_TOO_LARGE' ? 413 : error instanceof SyntaxError ? 400 : 503); }
  }
  const live = /^\/live\/(w[su]_[A-Za-z0-9_-]{43})$/.exec(url.pathname);
  if (live) {
    if (request.method !== 'GET' || request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') return new Response(null, {status: 426, headers: {Upgrade: 'websocket'}});
    if (url.search || url.hash || pageId(pageAddress(live[1])) !== live[1]) return new Response(null, {status: 404});
    const protocols = (request.headers.get('Sec-WebSocket-Protocol') || '').split(',').map(value => value.trim());
    if (protocols.length !== 2 || protocols[0] !== LIVE_PROTOCOL || (env.ACCESS_PROFILE === true ? protocols[1] !== authority.access?.principalId : !/^ek1\.[A-Za-z0-9_-]{22}\.[0-9]{1,16}\.[A-Za-z0-9_-]{43}$/.test(protocols[1]))) return new Response(null, {status: 403});
    if (!env.DOCUMENTS?.get) return new Response(null, {status: 503});
    if (typeof env.EDITOR_CALLS?.limit === 'function') {
      const {success} = await env.EDITOR_CALLS.limit({key: 'live-ws:' + sha256(request.headers.get('CF-Connecting-IP') || 'anonymous')});
      if (success !== true) return new Response(null, {status: 429, headers: {'Retry-After': '60'}});
    }
    return documentObject(env, pageAddress(live[1])).fetch(new Request('https://rapier.internal/live', {
      headers: {Upgrade: 'websocket', 'X-Rapier-Live-Key': protocols[1], 'X-Rapier-Live-Address': pageAddress(live[1]),
        ...(env.ACCESS_PROFILE === true ? {'X-Rapier-Access': JSON.stringify(authority.access)} : {})},
    }));
  }
  if (url.pathname.startsWith('/export/')) return exportResponse(request, env, authority);
  if (url.pathname.startsWith('/return/')) {
    const token = url.pathname.slice('/return/'.length), owned = ownedReturn(token), socket = request.headers.get('Upgrade')?.toLowerCase() === 'websocket';
    const refused = (reason, status) => json({ accepted: false, reason }, status, owned ? {} : RETURN_CORS), browserPage = !!owned && !socket && request.method === 'GET';
    if (!owned && request.method === 'OPTIONS') return new Response(null, { status: 204, headers: { ...RETURN_CORS, 'Cache-Control': 'no-store' } });
    if (!browserPage && !(socket && request.method === 'GET') && request.method !== 'POST') return refused('Use POST to send this document back.', 405);
    if (owned) {
      const refusal = requireScope(request, env, authority, ['rapier:read', 'rapier:write']);
      if (refusal && socket) return closedLine(1008, 'sign_in');
      if (refusal) return browserPage ? returnPage(refusal.status, CANNOT_SEND) : refusal;
      if (!browserPage && authority.source === 'browser' && request.headers.get('Origin') !== url.origin) return refused('Confirm the upload on the return page.', 403);
    }
    const query = url.searchParams, given = name => /^[a-f0-9]{32}$/.exec(query.get(name) || '')?.[0], from = given('from'), mark = given('copy') || '';
    const known = [...query.keys()].every(name => given(name) && (name === 'copy' || name === 'from' && !owned));
    const claims = !known ? null : owned ? {...owned, owner: await digest(authority.ownerId), mark} : from && await openReturn(editorSecret(env), token);
    if (!claims || claims.expiresAt <= Date.now()) return socket ? closedLine(1008, 'return_ended') : browserPage ? returnPage(404, CANNOT_SEND) : refused(CANNOT_SEND, claims ? 410 : 404);
    if (!owned) Object.assign(claims, {from, mark});
    if (!socket && !browserPage && !/^text\/markdown(?:\s*;\s*charset=utf-8)?\s*$/i.test(request.headers.get('Content-Type') || '')) return refused('Content-Type must be text/markdown with UTF-8 text.', 415);
    if (!browserPage && typeof env.EDITOR_CALLS?.limit === 'function') {
      const {success} = await env.EDITOR_CALLS.limit({key: 'return-post:' + sha256(request.headers.get('CF-Connecting-IP') || 'anonymous')});
      if (success !== true) return socket ? closedLine(1013, 'busy') : refused('Too many return requests. Retry after a minute.', 429);
    }
    if (!env.DOCUMENTS?.get || !env.DOCUMENTS?.idFromName) return refused('The return service is unavailable.', 503);
    const told = {'X-Rapier-Return': JSON.stringify(claims), ...(owned ? {'X-Rapier-Owner': claims.owner, ...(authority.grant ? {'X-Rapier-Grant': JSON.stringify(authority.grant)} : {}),
      ...(env.ACCESS_PROFILE === true ? {'X-Rapier-Access': JSON.stringify(authority.access)} : {})} : {})};
    if (socket) return documentObject(env, claims.address).fetch(new Request('https://rapier.internal/return', {headers: {Upgrade: 'websocket', ...told}}));
    try {
      const headers = new Headers(request.headers);
      for (const name of ['X-Rapier-Owner', 'X-Rapier-Grant', 'X-Rapier-Access']) headers.delete(name);
      for (const [name, value] of Object.entries(told)) headers.set(name, value);
      headers.delete('Authorization');
      headers.delete('Cookie');
      const failedSource = new AbortController();
      let relay, cancel = async () => {}, transfer = Promise.resolve(true);
      if (request.body) {
        const reader = request.body.getReader();
        let stopped = false, controller, finish;
        transfer = new Promise(resolve => { finish = resolve; });
        const stop = async () => {
          if (stopped) return;
          stopped = true;
          await reader.cancel().catch(() => {});
          finish(false);
        };
        relay = new ReadableStream({
          start(value) { controller = value; },
          async pull(controller) {
            try {
              const chunk = await reader.read();
              if (stopped) return;
              if (chunk.done) { stopped = true; controller.close(); finish(true); }
              else controller.enqueue(chunk.value);
            } catch (error) {
              if (!stopped) {
                stopped = true; finish(false);
                failedSource.abort(error);
                controller.error(error);
              }
            }
          },
          cancel: stop,
        });
        cancel = async () => {
          if (stopped) return;
          controller.close();
          await stop();
        };
      }
      let response;
      try {
        const forwarded = new Request('https://rapier.internal/return', {method: request.method, headers,
          signal: AbortSignal.any([request.signal, failedSource.signal]),
          ...(relay ? {body: relay, duplex: 'half'} : {})});
        response = await documentObject(env, claims.address).fetch(forwarded);
      } finally {
        if (!response?.ok) await cancel();
        const transferred = await transfer;
        if (response?.ok && !transferred) throw new Error('The returned source transfer was not confirmed.');
      }
      if (browserPage) return returnPage(response.status, (await parseJsonStream(response, {inlineBytes: 65536})).reason || '');
      if (owned) return response;
      const answered = new Headers(response.headers);
      for (const [name, value] of Object.entries(RETURN_CORS)) answered.set(name, value);
      return new Response(response.body, { status: response.status, headers: answered });
    } catch { return refused('The return receipt could not be confirmed. Ask the agent whether it arrived.', 503); }
  }
  if (url.pathname === '/health') return json({ service: 'rapier', serverInfo: serverInfo(env), protocolVersions: PROTOCOL_VERSIONS, protocolVersion: PROTOCOL_VERSION, ...deployment(env) });
  if (url.pathname === '/.well-known/mcp/server-card.json') {
    if (!['GET', 'HEAD'].includes(request.method)) return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD' } });
    const card = JSON.stringify({ ...mcpServer({ endpoint: CURRENT_DOOR }), $schema: 'https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json' }, null, 2) + '\n';
    return new Response(request.method === 'HEAD' ? null : card, { headers: { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'public, max-age=300', 'X-Content-Type-Options': 'nosniff' } });
  }
  if (url.pathname === '/.well-known/openai-apps-challenge') {
    if (request.method !== 'GET') return new Response('Not found', { status: 404, headers: { 'Cache-Control': 'no-store' } });
    const token = typeof env.OPENAI_APPS_CHALLENGE === 'string' ? env.OPENAI_APPS_CHALLENGE : '';
    return token ? new Response(token, { status: 200, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } }) : new Response('Not found', { status: 404, headers: { 'Cache-Control': 'no-store' } });
  }
  const admit = /^\/editor\/(w[su]_[A-Za-z0-9_-]{43})\/admit$/.exec(url.pathname);
  if (admit) return editorAdmission(request, env, admit[1], authority);
  const editorPage = /^\/editor\/(w[su]_[A-Za-z0-9_-]{43})$/.exec(url.pathname);
  const paired = PAIRED_PATH.exec(url.pathname) || editorPage;
  if (!DOORS.has(url.pathname) && !paired) return new Response('Not found', { status: 404 });
  const door = paired ? 'page' : url.pathname, cookies = [];
  if (door === '/muse' && !authority) return oauthChallenge(request, env, ['rapier:read', 'rapier:write', 'offline_access']);
  if (door === '/mcp') authority ??= ANONYMOUS;
  if (paired) {
    if (editorPage && url.searchParams.has('pair')) return approvePairing(request, env, paired[1], authority);
    authority = await pageCaller(request, env, paired[1], authority);
    if (!authority) return new Response('Not found', { status: 404 });
    if (!editorPage && ['GET', 'HEAD'].includes(request.method)) return pairedPage(request, env, authority);
    if (!editorPage) return new Response(null, {status: 405, headers: {Allow: 'GET, HEAD'}});
    if (request.method !== 'POST') return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD, POST' } });
    if (request.headers.get('Origin') !== url.origin || !['same-origin', null].includes(request.headers.get('Sec-Fetch-Site'))) return refuseRpc(null, -32000, 'Origin is not allowed.', 403);
  }
  if (request.method !== 'POST') {
    observation?.auth?.(authority?.source === 'anonymous' ? 'signed_out' : 'signed_in');
    if (!['GET', 'DELETE'].includes(request.method)) observation?.outcome('protocol_error', 'validation');
    return new Response(null, { status: 405, headers: { Allow: 'POST' } });
  }
  if (!/^application\/json(?:;|$)/i.test(request.headers.get('Content-Type') || '')) return refuseRpc(null, -32600, 'Content-Type must be application/json.', 415);
  const accept = (request.headers.get('Accept') || '').toLowerCase().split(',').filter(part => !/;\s*q=0(?:\.0*)?\s*(?:;|$)/.test(part)).map(part => part.split(';')[0].trim()).filter(Boolean);
  if (accept.length && !accept.some(type => ['application/json', 'application/*', '*/*'].includes(type))) return refuseRpc(null, -32600, 'Accept must allow application/json.', 406);
  let message;
  try {
    message = await readBody(request);
  } catch (error) {
    if (request.signal.aborted || error?.name === 'AbortError') return refuseRpc(null, REQUEST_CANCELLED, 'Request canceled.');
    const oversized = error?.[PUBLIC_FAILURE] && error.code === 'REQUEST_TOO_LARGE';
    observation?.coverage(oversized || error?.[PUBLIC_FAILURE] && error.code === 'JSON_TOO_DEEP' ? 'body_limit'
      : error?.[PUBLIC_FAILURE] && error.code === 'REQUEST_TIMEOUT' ? 'timeout' : 'invalid_json');
    if (error?.[PUBLIC_FAILURE] && error.code === 'JSON_TOO_DEEP') return refuseRpc(null, -32600, error.message, 400, error.details, 'limit');
    if (error?.[PUBLIC_FAILURE] && error.code === 'REQUEST_TIMEOUT') return refuseRpc(null, -32600, error.message, 408, error.details, 'limit');
    return refuseRpc(null, oversized ? -32600 : -32700, oversized ? error.message : 'Invalid UTF-8 JSON request.', oversized ? 413 : 400, oversized ? error.details : undefined);
  }
  observation?.parsed();
  if (Array.isArray(message)) observation?.coverage('rejected_batch');
  if (plain(message)) {
    const path = oversizedRpcId(message.id) ? 'id' : message.method === 'notifications/cancelled' &&
      plain(message.params) && oversizedRpcId(message.params.requestId) ? 'params.requestId' : null;
    if (path) {
      observation?.coverage('body_limit');
      return refuseRpc(null, -32600, 'String request IDs must be at most 1024 UTF-8 bytes.', 413, {path, limitBytes: MAX_RPC_ID_BYTES});
    }
  }
  const id = plain(message) && (typeof message.id === 'string' || Number.isSafeInteger(message.id)) ? message.id : undefined;
  if (!plain(message) || Object.keys(message).some(key => !['jsonrpc', 'id', 'method', 'params'].includes(key)) || message.jsonrpc !== '2.0' || typeof message.method !== 'string' || (message.params !== undefined && !plain(message.params)) || (Object.hasOwn(message, 'id') && id === undefined)) return refuseRpc(id, -32600, 'Expected one JSON-RPC 2.0 request or notification.', 400);
  observation?.parsed(message.method);
  const params = message.params || {};
  if (message.method === 'tools/call') {
    observation?.attempted(params.name);
    const schema = typeof params.name === 'string' && TOOL_BY_NAME.has(params.name) ? TOOL_BY_NAME.get(params.name).inputSchema : null;
    observation?.args?.(params.arguments, schema?.properties ? Object.keys(schema.properties) : [], schema?.required || []);
  }
  if (door === '/editor' && (message.method !== 'tools/call' || !authority?.editorDocument || params.arguments?.document !== authority.editorDocument))
    return refuseRpc(id, -32601, 'This editor transport is bound to one document.', 403);
  const header = headerField(request.headers.get('MCP-Protocol-Version'));
  if (params._meta !== undefined && !plain(params._meta)) return refuseRpc(id ?? null, -32602, 'params._meta: expected an object.', id === undefined || header === MODERN_PROTOCOL_VERSION ? 400 : 200);
  const meta = params._meta || {};
  const legacyDeclared = Object.hasOwn(meta, META_VERSION) && LEGACY_VERSIONS.includes(meta[META_VERSION]) &&
    (header === null || header === meta[META_VERSION]) && !['server/discover', 'subscriptions/listen'].includes(message.method);
  const modern = message.method !== 'initialize' && (header === MODERN_PROTOCOL_VERSION || Object.hasOwn(meta, META_VERSION) && !legacyDeclared);
  let appsClient, hostAgent = null, legacySession = false;
  if (modern) {
    const requested = meta[META_VERSION];
    observation?.protocol?.(requested, 'modern', meta[META_CLIENT]);
    if (typeof requested !== 'string') return refuseRpc(id ?? null, -32602, `${META_VERSION} must be a string in every request's _meta.`, 400);
    if (!plain(meta[META_CLIENT])) return refuseRpc(id ?? null, -32602, `${META_CLIENT} must be an object in every request's _meta.`, 400);
    if (header !== requested) return refuseRpc(id ?? null, HEADER_MISMATCH, `Header mismatch: MCP-Protocol-Version header value '${header}' does not match body value '${requested}'.`, 400);
    if (requested !== MODERN_PROTOCOL_VERSION) return refuseRpc(id ?? null, UNSUPPORTED_VERSION, 'Unsupported protocol version', 400, { supported: PROTOCOL_VERSIONS, requested });
    const method = headerField(request.headers.get('Mcp-Method'));
    if (method !== message.method) return refuseRpc(id ?? null, HEADER_MISMATCH, method === null ? 'Header mismatch: Mcp-Method header is missing.' : `Header mismatch: Mcp-Method header value '${method}' does not match body value '${message.method}'.`, 400);
    if (TASK_METHODS.has(message.method) || ['tools/call', 'resources/read', 'prompts/get'].includes(message.method)) {
      const named = TASK_METHODS.has(message.method) ? params.taskId : message.method === 'resources/read' ? params.uri : params.name;
      const name = headerValue(request.headers.get('Mcp-Name'));
      if (typeof named !== 'string' || name === null || name !== named) return refuseRpc(id ?? null, HEADER_MISMATCH, name === null ? 'Header mismatch: Mcp-Name header is missing or malformed.' : `Header mismatch: Mcp-Name header value '${name}' does not match body value '${named}'.`, 400);
    }
    const client = meta['io.modelcontextprotocol/clientInfo'];
    if (client !== undefined && (!plain(client) || typeof client.name !== 'string' || typeof client.version !== 'string'))
      return refuseRpc(id ?? null, -32602, 'io.modelcontextprotocol/clientInfo: expected name and version strings.', 400);
    if (client) {
      observation?.client(clientFamily(client.name));
      try { agentActorId('mcp', {name: client.name}); hostAgent = client.name; }
      catch (_) { if (id === undefined) return refuseRpc(null, -32602, 'clientInfo.name must be a nonempty host name of at most 96 characters, without control characters.', 400); }
    }
    appsClient = declaresAppsUi({ capabilities: meta[META_CLIENT] });
  } else {
    if (message.method !== 'initialize' && header !== null) observation?.protocol?.(header, 'legacy');
    if (message.method !== 'initialize' && header !== null && !LEGACY_VERSIONS.includes(header)) return refuseRpc(id, -32600, `Send MCP-Protocol-Version as one of ${LEGACY_VERSIONS.join(', ')} (or ${MODERN_PROTOCOL_VERSION} with _meta).`, 400);
    const session = request.headers.get('Mcp-Session-Id');
    appsClient = session ? await clientSessionApps(editorSecret(env), session, clientSessionBinding(request, authority, door)) : false;
    hostAgent = session ? clientSessionHost(session) || null : null;
    legacySession = hostAgent !== null;
  }
  observation?.auth?.(appsClient || message.method === 'initialize' && declaresAppsUi(params) ? 'apps' : authority?.source === 'anonymous' ? 'signed_out' : 'signed_in');
  const scope = requestScope(request, authority, door, modern);
  if (!Object.hasOwn(message, 'id')) {
    if (message.method === 'notifications/cancelled' && scope &&
        (typeof params.requestId === 'string' || Number.isSafeInteger(params.requestId))) {
      if (typeof env.MODEL_CALLS?.limit === 'function') {
        const {success} = await env.MODEL_CALLS.limit({key: 'cancel:' + scope});
        if (success !== true) return new Response(null, {status: 429, headers: {'Retry-After': '60', 'Cache-Control': 'no-store'}});
      }
      const response = await env.DOCUMENTS.get(env.DOCUMENTS.idFromName('request:' + scope)).fetch(new Request('https://rapier.internal/request/cancel', {
        method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({key: sha256(JSON.stringify(params.requestId))}),
      }));
      if (!response.ok) return new Response(null, {status: 503});
    }
    return new Response(null, {status: 202, headers: {'Cache-Control': 'no-store'}});
  }
  const fields = {initialize: ['protocolVersion', 'capabilities', 'clientInfo'], 'server/discover': [], 'subscriptions/listen': ['notifications'],
    ping: [], 'tools/list': ['cursor'], 'tools/call': ['name', 'arguments'],
    'prompts/list': ['cursor'], 'prompts/get': ['name', 'arguments'], 'resources/list': ['cursor'], 'resources/templates/list': ['cursor'], 'resources/read': ['uri'], 'skills/list': ['cursor'], 'skills/get': ['uri'],
    'tasks/get': ['taskId'], 'tasks/update': ['taskId', 'inputResponses'], 'tasks/cancel': ['taskId']};
  const methodFields = Object.hasOwn(fields, message.method) ? fields[message.method] : null;
  if (methodFields) for (const key of Object.keys(params)) {
    if (modern && message.method === 'tools/call' && key === 'task') continue;
    if (key !== '_meta' && !methodFields.includes(key)) return refuseRpc(id, -32602, 'params: unsupported field ' + key, 200, {path: 'params.' + key});
  }
  const dispatch = async request => {
  const authorityRequest = door === '/editor' && authority?.grant
    ? new Request(authority.grant.audience, {headers: request.headers}) : request;
  let result, headers = {};
  const cacheable = (value, ttlMs, cacheScope) => modern ? { ...value, ttlMs, cacheScope } : value;
  const skillResult = value => cacheable(value, 3600000, 'public');
  const complete = value => modern ? {...value, resultType: value.resultType === 'task' ? 'task' : 'complete',
    _meta: {...(plain(value._meta) ? value._meta : {}), [META_SERVER]: serverInfo(env)}} : value;
  if (['page', '/editor'].includes(door) && message.method !== 'tools/call') return refuseRpc(id, -32601, 'Method not found.', modern ? 404 : 200);
  if (['resources/read', 'skills/get'].includes(message.method) && (typeof params.uri !== 'string' || !params.uri.trim())) {
    if (modern && message.method === 'skills/get' && !plain(meta[META_CLIENT]?.extensions?.['io.modelcontextprotocol/skills']))
      return refuseRpc(id, -32021, 'Missing required client capability.', 400, {requiredCapabilities: {extensions: {'io.modelcontextprotocol/skills': {}}}});
    return refuseRpc(id, -32602, 'A nonempty resource URI is required.');
  }
  const challenged = refusal => {
    observation?.outcome('auth_refused', 'permission');
    const challenge = refusal.headers.get('WWW-Authenticate');
    const toolChallenge = toolChallengeOf(challenge, 'Connect Rapier with the permission this tool needs.');
    return json({jsonrpc: '2.0', id, result: complete({isError: true, content: [{type: 'text', text: 'Connect Rapier with the permission this tool needs.'}],
      _meta: {'mcp/www_authenticate': [toolChallenge]}})}, refusal.status, {'WWW-Authenticate': challenge});
  };
  if (authority?.grantUnchecked && message.method !== 'tools/call' && !await oauthGrantCurrent(authority.grant, env))
    return challenged(oauthChallenge(authorityRequest, env));
  try {
    await meter(env, 'rpc:' + String(message.method).slice(0, 40) + (message.method === 'tools/call' && typeof params.name === 'string' ? ':' + params.name.slice(0, 40) : ''),
      door, personOf(authority, params.arguments));
    switch (message.method) {
      case 'initialize':
        for (const [key, metaKey] of [['protocolVersion', META_VERSION], ['capabilities', META_CLIENT], ['clientInfo', 'io.modelcontextprotocol/clientInfo']])
          if (params[key] === undefined && meta[metaKey] !== undefined) params[key] = meta[metaKey];
        if (typeof params.protocolVersion !== 'string' || !plain(params.capabilities) || !plain(params.clientInfo) || typeof params.clientInfo.name !== 'string' || typeof params.clientInfo.version !== 'string') return refuseRpc(id, -32602, 'Call initialize with {protocolVersion, capabilities:{}, clientInfo:{name, version}}.');
        observation?.client(clientFamily(params.clientInfo.name));
        observation?.protocol?.(params.protocolVersion, 'legacy', params.capabilities);
        result = { protocolVersion: LEGACY_VERSIONS.includes(params.protocolVersion) ? params.protocolVersion : PROTOCOL_VERSION, capabilities: INITIALIZE_CAPABILITIES, serverInfo: serverInfo(env), instructions };
        const apps = declaresAppsUi(params);
        if (apps || !['oauth', 'browser'].includes(authority.source))
          headers['Mcp-Session-Id'] = await mintClientSession(editorSecret(env), apps, clientSessionBinding(request, authority, door), params.clientInfo.name);
        break;
      case 'server/discover':
        if (!modern) return refuseRpc(id, -32601, 'Method not found.');
        result = { supportedVersions: PROTOCOL_VERSIONS, capabilities: { prompts: {listChanged: false}, tools: {}, resources: {}, extensions: { 'io.modelcontextprotocol/ui': { mimeTypes: [UI_MIME] }, 'io.modelcontextprotocol/skills': {}, ...(taskHosting(env, authority) ? {[TASK_EXTENSION]: {}} : {}) } }, instructions, ttlMs: 3600000, cacheScope: 'public' };
        break;
      case 'subscriptions/listen': {
        if (!modern) return refuseRpc(id, -32601, 'Method not found.');
        if (params.notifications !== undefined && !plain(params.notifications)) return refuseRpc(id, -32602, 'params.notifications: expected an object.');
        if (params.notifications?.taskIds !== undefined) {
          if (!Array.isArray(params.notifications.taskIds) || params.notifications.taskIds.some(taskId => typeof taskId !== 'string'))
            return refuseRpc(id, -32602, 'params.notifications.taskIds: expected an array of task ID strings.');
          if (!plain(meta[META_CLIENT]?.extensions?.[TASK_EXTENSION])) return refuseRpc(id, -32021,
            'Missing required client capability.', 400, {requiredCapabilities: {extensions: {[TASK_EXTENSION]: {}}}});
        }
        const subscriptionId = {'io.modelcontextprotocol/subscriptionId': id};
        const event = message => `event: message\ndata: ${JSON.stringify({jsonrpc: '2.0', ...message})}\n\n`;
        observation?.outcome('succeeded');
        return new Response(event({method: 'notifications/subscriptions/acknowledged', params: {_meta: subscriptionId, notifications: {}}}) +
          event({id, result: {resultType: 'complete', _meta: {...subscriptionId, [META_SERVER]: serverInfo(env)}}}),
          {status: 200, headers: {'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no'}});
      }
      case 'tasks/get':
      case 'tasks/update':
      case 'tasks/cancel': {
        if (!modern || door === 'page' || !taskHosting(env, authority)) return refuseRpc(id, -32601, 'Method not found.', modern ? 404 : 200);
        if (!plain(meta[META_CLIENT]?.extensions?.[TASK_EXTENSION])) return refuseRpc(id, -32021,
          'Missing required client capability.', 400, {requiredCapabilities: {extensions: {[TASK_EXTENSION]: {}}}});
        if (typeof params.taskId !== 'string' || message.method === 'tasks/update' && !plain(params.inputResponses))
          return refuseRpc(id, -32602, 'Task requests require taskId and updates require inputResponses.');
        result = await taskRoute(message.method.slice('tasks/'.length), params.taskId, params.inputResponses,
          {...authority, door}, env);
        break;
      }
      case 'ping':
        if (modern) return refuseRpc(id, -32601, 'Method not found.', 404);
        result = {}; break;
      case 'tools/list':
        if (Object.hasOwn(params, 'cursor')) return refuseRpc(id, -32602, 'Call tools/list with {} and no cursor to receive all eight tools in one page.');
        result = door === '/muse' ? cacheable({ tools: MUSE_DESCRIPTORS }, 3600000, 'public')
          : cacheable({ tools: listedTools(env, appsClient, authority) }, env.HOST_TOOLS_LISTING === 'all' ? 3600000 : 0, env.HOST_TOOLS_LISTING === 'all' ? 'public' : 'private'); break;
      case 'tools/call': {
        if (typeof params.name !== 'string' || (params.arguments !== undefined && !plain(params.arguments))) {
          observation?.errorCode?.('invalid_arguments');
          return refuseRpc(id, -32602, 'Call tools/call with a listed tool name (open, read, edit, undo, show, export, convert, feedback) and an arguments object.');
        }
        if (!['page', '/editor'].includes(door)) params.name = guessedToolName(params.name) || params.name;
        if (!TOOL_BY_NAME.has(params.name) || !['page', '/editor'].includes(door) && !TOOLS.some(tool => tool.name === params.name)) throw failure('UNKNOWN_TOOL', unknownToolMessage(params.name, params.arguments));
        const descriptor = TOOL_BY_NAME.get(params.name);
        const remark = params.name === 'open' && !['page', '/editor'].includes(door) && remarkInNote(params.arguments);
        if (!['page', '/editor'].includes(door)) params.arguments = meantArguments(params.name, params.arguments, descriptor.inputSchema);
        let toolArgs = door === 'page' ? (params.arguments || {}) : withoutNulls(params.arguments || {}, descriptor.inputSchema);
        if (params.name === 'show' && plain(toolArgs) && toolArgs.target === undefined)
          toolArgs = {...toolArgs, target: showTarget(toolArgs)};
        params.arguments = toolArgs;
        const reads = descriptor.annotations.readOnlyHint || params.name === 'open' &&
          (toolArgs.document !== undefined || toolArgs.url !== undefined || toolArgs.name !== undefined) && toolArgs.note === undefined;
        const refusal = requireScope(authorityRequest, env, authority, reads ? ['rapier:read'] : ['rapier:read', 'rapier:write']);
        if (refusal) return challenged(refusal);
        const presented = typeof toolArgs.document === 'string' ? toolArgs.document
          : params.name === 'read' && typeof toolArgs.cursor === 'string' && toolArgs.cursor.startsWith(CURSOR_PREFIX) ? (await openCursor(env, toolArgs.cursor))?.document : undefined;
        const acting = door !== 'page' && await keptDocument(env, authority, presented) ? await keptAuthority(authority) : authority;
        const hostedTask = acting === authority && modern && door !== 'page' && taskTool(params.name, toolArgs) && plain(meta[META_CLIENT]?.extensions?.[TASK_EXTENSION]) && taskHosting(env, authority);
        observation?.mode?.(!!hostedTask, appsClient, modern ? 'modern' : 'legacy');
        const precheckGrant = hostedTask || params.name === 'feedback', hopsStartedAt = Date.now();
        if (precheckGrant && authority?.grantUnchecked && !await oauthGrantCurrent(authority.grant, env)) return challenged(oauthChallenge(authorityRequest, env));
        const admission = await timedHop(env, 'tool-budget', params.name, () => takeToolBudget(request, env, acting, params.name, toolArgs, door, meta['rapier/editorKey'], {deferOAuth: !precheckGrant}));
        if (admission && !admission.deferred) throw failure('TOOL_INVOCATION_ADMISSION', 'Tool invocation admission refused.', admission);
        if (door !== 'page') {
          const share = await takeDailyShare(env, personOf(authority, toolArgs, await callerOf(request, env)),
            {creating: params.name === 'open' && toolArgs.document === undefined && toolArgs.url === undefined && toolArgs.name === undefined});
          if (share) throw failure('TOOL_INVOCATION_ADMISSION', 'Tool invocation admission refused.', share);
        }
        if (door === 'page' && params.name === PAIR_STATUS) { result = await pairStatus(request, env, authority, toolArgs, cookies); break; }
        result = hostedTask
          ? await createTask(params.name, toolArgs, request, authority, env, hostAgent, door, observation, appsClient && door === '/mcp', legacySession)
          : await requestTool(params.name, toolArgs, env, request, acting, hostAgent, door, meta['rapier/editorKey'], meta['rapier/editorActivity'], scope, id, meta['rapier/visual'] ?? null, admission, observation, appsClient && door === '/mcp', ctx, legacySession);
        if (remark && plain(result?.structuredContent) && !result.isError)
          result = {...result, structuredContent: {...result.structuredContent, message: [result.structuredContent.message, REMARK_LEFT_OUT].filter(Boolean).join(' ')}};
        if (appsClient && door !== 'page') result = viewRecovery(params.name, result);
        if (authority?.grant && !(params.name === 'feedback' && authority.grantUnchecked) && !await timedHop(env, 'grant-recheck', params.name, () => oauthGrantCurrent(authority.grant, env)))
          return challenged(oauthChallenge(authorityRequest, env));
        noteHop(env, 'tool-total', params.name, Date.now() - hopsStartedAt);
        if (admission?.deferred && !admission.sent) {
          const refusal = await takeToolBudget(request, env, acting, params.name, toolArgs, door, meta['rapier/editorKey']);
          if (refusal) throw failure('TOOL_INVOCATION_ADMISSION', 'Tool invocation admission refused.', refusal);
        }
        if (env.ACCESS_PROFILE !== true && door === 'page') {
          const {pairExpiresAt, pairAlone} = authority.authority, rotated = params.name === ROTATE && result.structuredContent?.rotated === true;
          const {agentsOut, bearer} = result._meta?.rapier || {}, out = bearer === true && typeof agentsOut === 'string', lasts = out ? PAIR_ALONE_MS : PAIR_SESSION_MS;
          const alone = pairAlone === true && !result.isError && out && pairExpiresAt < Date.now() + PAIR_ALONE_MS - PAIR_SESSION_MS;
          if (rotated || alone) cookies.push(...setCookies(authority.id, sessionCookie(authority.id),
            await mintSession(editorSecret(env), authority.id, rotated ? result.structuredContent.rotations : authority.authority.pairEpoch, lasts), lasts / 1000));
        }
        break;
      }
      case 'skills/list': {
        if (modern && !plain(meta[META_CLIENT]?.extensions?.['io.modelcontextprotocol/skills'])) return refuseRpc(id, -32021,
          'Missing required client capability.', 400, {requiredCapabilities: {extensions: {'io.modelcontextprotocol/skills': {}}}});
        const bundle = await skillsBundle(request, env);
        const cursor = position => bundle.cursorKey + ':' + position;
        const start = Object.hasOwn(params, 'cursor')
          ? bundle.skills.findIndex((_, position) => position > 0 && position % SKILLS_PAGE_SIZE === 0 && params.cursor === cursor(position)) : 0;
        if (start < 0) return refuseRpc(id, -32602, 'Call skills/list with {} and no cursor (or nextCursor from the latest skills/list response).');
        const end = start + SKILLS_PAGE_SIZE;
        result = skillResult({skills: bundle.skills.slice(start, end), ...(end < bundle.skills.length ? {nextCursor: cursor(end)} : {})}); break;
      }
      case 'skills/get': {
        if (modern && !plain(meta[META_CLIENT]?.extensions?.['io.modelcontextprotocol/skills'])) return refuseRpc(id, -32021,
          'Missing required client capability.', 400, {requiredCapabilities: {extensions: {'io.modelcontextprotocol/skills': {}}}});
        const skill = (await skillsBundle(request, env)).skills.find(entry => entry.uri === params.uri);
        if (!skill) return refuseRpc(id, -32602, 'Call skills/list first, then call skills/get with a listed skill uri.');
        result = skillResult({skill}); break;
      }
      case 'resources/list': {
        if (Object.hasOwn(params, 'cursor')) return refuseRpc(id, -32602, 'Call resources/list with {} and no cursor to receive all resources in one page.');
        const bundle = await skillsBundle(request, env);
        const skills = bundle.skills.flatMap(skill => skill.resources.map(entry => ({
          uri: entry.uri, name: entry.uri === skill.uri ? skill.frontmatter.name : entry.uri.slice('skill://'.length), mimeType: bundle.contents[entry.uri].mimeType,
          ...(entry.uri === skill.uri ? { description: skill.frontmatter.description } : {}) })));
        result = cacheable({ resources: [...GUIDE_RESOURCES, ...(door === '/muse' ? [] : [{ uri: UI_RESOURCE, name: 'rapier-editor', title: 'Rapier document workspace', mimeType: UI_MIME, description: 'The full Rapier editor, connected to the canonical document through the MCP Apps bridge.' }]), ...skills] }, 3600000, 'public'); break;
      }
      case 'prompts/list':
        if (Object.hasOwn(params, 'cursor')) return refuseRpc(id, -32602, 'Call prompts/list with {} and no cursor to receive all prompts in one page.');
        result = cacheable({prompts: PROMPTS}, 3600000, 'public'); break;
      case 'prompts/get': {
        if (typeof params.name !== 'string' || (params.arguments !== undefined && !plain(params.arguments)))
          return refuseRpc(id, -32602, 'Call prompts/list first, then call prompts/get with a listed prompt name and optional arguments object.');
        const prompt = promptResult(params.name, params.arguments || {});
        if (!prompt) return refuseRpc(id, -32602, 'Call prompts/list first, then call prompts/get with one of the listed prompt names.');
        result = prompt; break;
      }
      case 'resources/templates/list':
        if (Object.hasOwn(params, 'cursor')) return refuseRpc(id, -32602, 'Call resources/templates/list with {} and no cursor.');
        result = cacheable({resourceTemplates: []}, 3600000, 'public'); break;
      case 'resources/read': {
        if (params.uri.startsWith('skill://')) {
          result = skillResult(await resource(request, env, params.uri)); break;
        }
        if (exportResourceToken(request, params.uri)) {
          const response = await exportResponse(new Request(params.uri, {signal: request.signal}), env, authority);
          if (response.status === 401 || response.status === 403) return response;
          result = cacheable(await exportResource(response, params.uri), 0, 'private'); break;
        }
        if (params.uri === UI_RESOURCE) {
          if (door === '/muse') throw failure('RESOURCE_NOT_FOUND', 'Unknown resource.');
          const refusal = requireScope(authorityRequest, env, authority, ['rapier:read']);
          if (refusal) return refusal;
        }
        result = cacheable(await resource(request, env, params.uri), 0, 'private'); break;
      }
      default: return refuseRpc(id, -32601, 'Method not found.', modern ? 404 : 200);
    }
  } catch (error) {
    if (request.signal.aborted || error?.name === 'AbortError') {
      const response = refuseRpc(id, REQUEST_CANCELLED, 'Request canceled.');
      if (error?.code === 'CANCELLATION_UNACKNOWLEDGED') observation?.outcome('unknown', 'unavailable');
      return response;
    }
    if ((TASK_METHODS.has(message.method) || message.method === 'tools/call') && Number.isSafeInteger(error?.code)) return refuseRpc(id, error.code, error.message, 200, error.data);
    if (error?.[PUBLIC_FAILURE] && error.code === 'TOOL_INVOCATION_ADMISSION') {
      const admission = error.details;
      observation?.errorCode?.(admission?.code);
      observation?.outcome(admission.status === 429 ? 'budget_refused' : admission.status === 401 || admission.status === 403 ? 'auth_refused' : 'unknown',
        admission.status === 429 ? 'limit' : admission.status === 401 || admission.status === 403 ? 'permission' : 'unavailable');
      return json({error: {code: admission.code, message: admission.message,
        ...(admission.retryAfter ? {retryAfter: admission.retryAfter} : {})}}, admission.status,
        admission.retryAfter ? {'Retry-After': String(admission.retryAfter)} : {});
    }
    if (error?.[PUBLIC_FAILURE] && error.code === 'REQUEST_ID_IN_USE') return refuseRpc(id, -32600, error.message);
    if (error?.[PUBLIC_FAILURE] && error.code === 'UNKNOWN_TOOL') {
      observation?.errorCode?.('UNKNOWN_TOOL');
      return refuseRpc(id, -32602, error.message);
    }
    if (error?.[PUBLIC_FAILURE] && error.code === 'RESOURCE_NOT_FOUND') return refuseRpc(id, modern || /^skill:/i.test(params.uri) ? -32602 : -32002, error.message, 200,
      typeof params.uri === 'string' ? {uri: params.uri} : undefined);
    if (error?.[PUBLIC_FAILURE] && ['UI_NOT_BUILT', 'INVALID_UI_CONFIGURATION', 'UI_RESOURCE_TOO_LARGE', 'SKILLS_NOT_BUILT'].includes(error.code)) return refuseRpc(id, -32603, error.message, 200, error.details);
    if (message.method === 'prompts/get' && error instanceof TypeError) return refuseRpc(id, -32602, error.message);
    if (message.method === 'tools/call') {
      try { console.error('rapier tool_exception', JSON.stringify({tool: typeof params?.name === 'string' ? params.name.slice(0, 40) : '', kind: String(error?.name || typeof error).slice(0, 40),
        retryable: error?.retryable === true, at: String(error?.stack || '').split('\n').slice(1, 3).map(line => line.replace(/^\s*at\s+/, '').replace(/\(?[^()]*\/([^/()]+:\d+:\d+)\)?$/, '$1').slice(0, 80))})); } catch {}
      result = toolError(failure('WORKSPACE_ERROR', ['page', '/editor'].includes(door) ? 'The workspace operation was not acknowledged. Retry an editor commit only with the same commitId.'
        : 'Rapier did not confirm this call, so ' + (params?.arguments?.document ? 'read the document again.' : 'try again.')));
    }
    else return refuseRpc(id, -32603, 'The server could not complete this request.');
  }
  if (message.method === 'tools/call') observeToolOutcome(observation, result);
  else observation?.outcome(TASK_METHODS.has(message.method) ? 'unknown' : 'succeeded');
  if (message.method === 'tools/call' && appsClient && door !== '/muse' && result.structuredContent?.outcome === 'pending' &&
      result.structuredContent.pending?.requirements?.kind === 'material' && typeof result.structuredContent.next === 'string')
    result.structuredContent = {...result.structuredContent, next: materialWait(result.structuredContent, result.structuredContent.editor_url,
      Boolean(result.structuredContent.operation_id || (typeof params.arguments?.operation_id === 'string' && params.arguments.operation_id !== '')), true).next};
  if (message.method === 'tools/call' && result.resultType !== 'task') result = publicToolResult(params.name, result, door, {workspaceNotes: true});
  if (door === '/muse' && message.method === 'tools/call' && result.resultType !== 'task' && params.name === 'export' && params.arguments?.format === 'markdown' && parseReply(result.content[0].text).outcome === 'ok') {
    const link = result.content.find(item => item.type === 'resource_link');
    const file = link ? await handleRequest(new Request(link.uri), env, authority) : null;
    const text = file?.ok ? await file.text() : null;
    if (text !== null) result.content[0].text += '\n' + (text.length <= MUSE_EXPORT_TEXT_CHARS ? text
      : `The Markdown is ${text.length} characters, more than one result carries. Read it in pages with read.`);
  }
  if (request.signal.aborted) return refuseRpc(id, REQUEST_CANCELLED, 'Request canceled.');
  result = complete(result);
  const envelope = {jsonrpc: '2.0', id, result};
  const reply = preparedJsonResponse(envelope, ['result', 'contents'], 200, headers) || json(envelope, 200, headers);
  for (const cookie of cookies) reply.headers.append('Set-Cookie', cookie);
  return reply;
  };
  if (message.method !== 'tools/call' || door === 'page') {
    const pageReply = await dispatch(request);
    scheduleToolCallWrites(env, ctx);
    return pageReply;
  }
  const lifetime = createRequestLifetime(request.signal);
  const releaseObservation = observation?.hold();
  const pending = dispatch(new Request(request.url, {method: 'POST', headers: request.headers, signal: lifetime.signal}))
    .catch(error => { observation?.outcome('unknown', 'unavailable'); throw error; })
    .finally(() => { lifetime.release(); releaseObservation?.(); scheduleToolCallWrites(env, ctx); });
  return responsiveJson(pending, {signal: request.signal, onDisconnect: () => {
    lifetime.cancel();
    return pending.then(() => undefined);
  }});
}

async function approvePairing(request, env, id, authority) {
  const url = new URL(request.url), reference = url.searchParams.get('pair');
  const display = (status, body) => {
    const nonce = crypto.randomUUID();
    return new Response(request.method === 'HEAD' ? null : `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Approve a browser · Rapier</title><link rel="stylesheet" href="/fonts.css"><style nonce="${nonce}">${HOUSE_STYLE}</style><main><h1>Approve a browser</h1>${body}</main></html>`, {
      status, headers: {'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'strict-origin',
        'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY',
        'Content-Security-Policy': `default-src 'none'; style-src 'self' 'nonce-${nonce}'; font-src data:; form-action 'self'; frame-ancestors 'none'; base-uri 'none'`},
    });
  };
  const unavailable = () => display(404, '<p>This browser request is unavailable or has expired.</p>');
  if (!/^[a-f0-9]{64}$/.test(reference || '') || [...url.searchParams].length !== 1 || url.hash || pageId(pageAddress(id)) !== id) return unavailable();
  if (!['GET', 'HEAD', 'POST'].includes(request.method)) return new Response(null, {status: 405, headers: {Allow: 'GET, HEAD, POST'}});
  if (authority?.source !== 'browser') return display(401, '<p>Open this link in the browser where you connected Rapier. That browser approves access to this document.</p>');
  let action = 'owner-status';
  if (request.method === 'POST') {
    if (request.headers.get('Origin') !== url.origin || request.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() !== 'application/x-www-form-urlencoded')
      return display(403, '<p>Approve this request on its Rapier page.</p>');
    let form;
    try { form = new URLSearchParams(await readTextBody(request, 1024, 'browser approval')); }
    catch { return display(400, '<p>The browser decision is invalid.</p>'); }
    const decision = form.get('decision');
    if ([...form].length !== 1 || !['allow', 'cancel'].includes(decision)) return display(400, '<p>Choose Allow or Cancel.</p>');
    action = 'owner-' + decision;
  }
  if (!env.DOCUMENTS?.get || !env.DOCUMENTS?.idFromName) return display(503, '<p>Browser approval is temporarily unavailable.</p>');
  try {
    const response = await documentObject(env, pageAddress(id)).fetch(new Request('https://rapier.internal/pair', {
      method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({action, secretHash: reference, ownerKey: await digest(authority.ownerId)}),
    }));
    if (!response.ok) return display(503, '<p>Browser approval is temporarily unavailable.</p>');
    const value = await parseJsonStream(response, {inlineBytes: 65536});
    if (value.status === 'owner-approved') return display(200, '<p>Approved. Choose Allow in the browser showing the code to finish connecting it.</p>');
    if (value.status === 'cancelled') return display(200, '<p>This browser request was canceled.</p>');
    if (value.status !== 'owner-required') return unavailable();
    const escape = text => String(text).replace(/[&<>"']/g, character => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[character]));
    return display(200, `<p>Connect the browser showing <strong>${escape(value.code)}</strong> to <strong>${escape(value.filename)}</strong>?</p>${typeof value.where === 'string' ? `<p class="where">That browser: ${escape(value.where)}.</p>` : ''}<p>It can read and edit this document and control its agent permissions for one day.</p><form method="post" action="${escape(url.pathname + url.search)}"><button type="submit" name="decision" value="allow" class="affirmative">Allow browser</button><button type="submit" name="decision" value="cancel" class="negative">Cancel</button></form>`);
  } catch { return display(503, '<p>The browser decision could not be confirmed. Retry the same request.</p>'); }
}

async function pageCaller(request, env, id, browser) {
  const address = pageAddress(id);
  if (pageId(address) !== id) return null;
  const authority = {};
  if (browser?.source === 'browser') authority.ownerKey = await digest(browser.ownerId);
  if (env.ACCESS_PROFILE === true) {
    if (browser?.access?.kind !== 'browser' || !await env.accessCurrent(browser.access)) return null;
    authority.access = browser.access;
    return Object.freeze({source: 'page', id, address, authority, access: browser.access, scopes: browser.scopes});
  }
  const held = readCookie(request, sessionCookie(id));
  const session = editorSecret(env) ? await verifySession(editorSecret(env), id, held) : null;
  if (session) Object.assign(authority, {pairEpoch: session.epoch, pairSessionHash: await digest(held), pairExpiresAt: session.expiresAt, pairAlone: session.alone});
  return Object.freeze({source: 'page', id, address, authority, scopes: ANONYMOUS.scopes});
}

async function pageAdmission(env, page, rotationRetry) {
  if (!Object.keys(page.authority).length) return {admitted: false};
  const response = await documentObject(env, page.address).fetch(new Request('https://rapier.internal/page', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({authority: page.authority, ...(rotationRetry ? {rotationRetry} : {})})}));
  return response.ok ? response.json() : {admitted: false};
}

async function pageSuccessor(env, page, editorKey) {
  const retry = await digest(editorKey + ':' + (page.authority.pairSessionHash || 'owner'));
  const admission = await pageAdmission(env, page, retry);
  if (!admission.admitted || !/^rpr_[A-Za-z0-9_-]{22}$/.test(admission.prefix || '')) return null;
  const suffix = objectIdSuffix({objectAddress: page.address});
  if (env.ACCESS_PROFILE === true) return {capability: admission.prefix +
    base64url(Uint8Array.from((await digest('access-page-rotation:' + admission.prefix + ':' + admission.epoch + ':' + retry)).match(/../g), byte => parseInt(byte, 16))).slice(0, 21) + suffix, epoch: admission.epoch, retry};
  const key = await editorSecretHmacKey(editorSecret(env), 'rapier-page-rotation-v1:');
  const secret = new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(admission.prefix + ':' + admission.epoch + ':' + retry)));
  return {capability: admission.prefix + base64url(secret).slice(0, 21) + suffix, epoch: admission.epoch, retry};
}

const PAIRED_PAGE_PARTS = new WeakMap();
const APPS_HOST_FLAG = /globalThis\.RAPIER_APPS_HOST\s*=\s*true;/;
async function pairedPageParts(env, request) {
  let held = PAIRED_PAGE_PARTS.get(env.ASSETS);
  if (!held) PAIRED_PAGE_PARTS.set(env.ASSETS, held = new Map());
  const origin = new URL(request.url).origin;
  if (!held.has(origin)) held.set(origin, (async () => {
    const response = await env.ASSETS.fetch(new Request(new URL('/rapier-app.html', request.url)));
    if (!response.ok) return null;
    let html = await readTextBody(response, MAX_UI_BYTES, 'editor page', 'UI_RESOURCE_TOO_LARGE');
    const versions = [...html.matchAll(/<meta\s+name="rapier-version"\s+content="([^"]+)"\s*\/?\s*>/gi)];
    if (versions.length !== 1 || versions[0][1] !== VERSION) return null;
    html = html.replace(/(<link\b[^>]*\bhref=)(["'])(icon-(?:192|512)\.png)\2/gi, (_, prefix, quote, name) => prefix + quote + '/' + name + quote);
    html = html.replace(/<\/title>\n?/, all => all + PAIRED_PREVIEW);
    const flag = APPS_HOST_FLAG.exec(html);
    return flag ? {before: encoder.encode(html.slice(0, flag.index)), after: encoder.encode(html.slice(flag.index + flag[0].length))} : null;
  })().catch(() => null));
  const parts = await held.get(origin);
  if (!parts) held.delete(origin);
  return parts;
}

async function pairedPage(request, env, page) {
  const socketOrigin = new URL(request.url).origin.replace(/^http/, 'ws');
  const headers = {'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY', 'X-Robots-Tag': 'noindex', 'Content-Security-Policy': PAGE_CSP.replace("connect-src 'self'", "connect-src 'self' " + socketOrigin)};
  const unavailable = () => new Response('The editor is unavailable.', {status: 503, headers: {'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store'}});
  if (!env.ASSETS?.fetch || !env.DOCUMENTS?.get || env.ACCESS_PROFILE !== true && !editorSecret(env)) return unavailable();
  try {
    const parts = await pairedPageParts(env, request);
    if (!parts) return unavailable();
    const admitted = (await pageAdmission(env, page)).admitted === true;
    const fileOrigins = configuredFileOrigins(env);
    const flags = pageFlagText({id: page.id, editorKey: admitted ? env.ACCESS_PROFILE === true ? page.access.principalId : await mintEditorKey(editorSecret(env), Date.now(), {workspace: page.address, connection: page.authority.ownerKey || ''}) : '', fileOrigins});
    const middle = encoder.encode("globalThis.RAPIER_APPS_HOST = !(window.parent === window && new URLSearchParams(location.hash.slice(1)).has('live') && new URLSearchParams(location.hash.slice(1)).has('key')); "
      + flags + ' globalThis.RAPIER_ASSET_BASE = ' + JSON.stringify(new URL('/editor-assets/', request.url).href) + ';' + FONT_BASE_FLAG);
    if (request.method === 'HEAD') return new Response(null, {headers});
    const body = new Uint8Array(parts.before.length + middle.length + parts.after.length);
    body.set(parts.before); body.set(middle, parts.before.length); body.set(parts.after, parts.before.length + middle.length);
    return new Response(body, {headers});
  } catch { return unavailable(); }
}

async function editorAdmission(request, env, id, browser) {
  const headers = {'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff'};
  if (!['POST', 'DELETE'].includes(request.method)) return new Response(null, {status: 405, headers: {...headers, Allow: 'POST, DELETE'}});
  const url = new URL(request.url);
  if (url.search || request.headers.get('Origin') !== url.origin || !['same-origin', null].includes(request.headers.get('Sec-Fetch-Site')))
    return json({admitted: false}, 403, headers);
  if (request.method === 'DELETE') {
    const page = editorSecret(env) ? await pageCaller(request, env, id, browser) : null;
    if (page && Object.keys(page.authority).length) await documentObject(env, page.address).fetch(new Request('https://rapier.internal/page/left', {method: 'POST'})).catch(() => {});
    const reply = json({admitted: false}, 200, headers);
    for (const name of [sessionCookie(id), pendingCookie(id)]) for (const cookie of setCookies(id, name, '', 0)) reply.headers.append('Set-Cookie', cookie);
    return reply;
  }
  if (!env.DOCUMENTS?.get || env.ACCESS_PROFILE !== true && !editorSecret(env)) return json({admitted: false}, 503, headers);
  const page = await pageCaller(request, env, id, browser);
  if (!page) return json({admitted: false}, 404, headers);
  try {
    const body = await parseJsonStream(request, {inlineBytes: 1024}).catch(() => null), admission = await pageAdmission(env, page);
    if (admission.admitted !== true) return json({admitted: false}, 200, headers);
    if (plain(body) && body.stopped === true) {
      const reply = json({admitted: true}, 200, headers);
      if (admission.out === true && admission.bearer === true && Number.isSafeInteger(page.authority.pairEpoch))
        for (const cookie of setCookies(id, sessionCookie(id), await mintSession(editorSecret(env), id, page.authority.pairEpoch, PAIR_ALONE_MS), PAIR_ALONE_MS / 1000)) reply.headers.append('Set-Cookie', cookie);
      return reply;
    }
    const fileOrigins = configuredFileOrigins(env);
    const identity = admission.empty === true ? {empty: true} : {prefix: admission.prefix, ownerKey: admission.ownerKey,
      capabilityHash: admission.capabilityHash, bearer: admission.bearer === true};
    const reply = json({admitted: true, ...(typeof admission.out === 'boolean' ? {out: admission.out} : {}), editorKey: env.ACCESS_PROFILE === true ? page.access.principalId : await mintEditorKey(editorSecret(env), Date.now(), {workspace: page.address, connection: page.authority.ownerKey || ''}), fileOrigins,
      identity: {...identity, ...(Number.isSafeInteger(page.authority.pairExpiresAt) ? {expiresAt: page.authority.pairExpiresAt} : {})}}, 200, headers);
    if (Number.isSafeInteger(admission.pressed)) { const lasts = admission.bearer === true ? PAIR_ALONE_MS : PAIR_SESSION_MS;
      for (const cookie of setCookies(id, sessionCookie(id), await mintSession(editorSecret(env), id, admission.pressed, lasts), lasts / 1000)) reply.headers.append('Set-Cookie', cookie); }
    return reply;
  } catch { return json({admitted: false}, 503, headers); }
}

async function takePairingStart(request, env) {
  if (!env.BUDGET?.get || !env.BUDGET?.idFromName) return false;
  try {
    const key = 'pairing-start:' + await digest(request.headers.get('CF-Connecting-IP') || 'unknown');
    const response = await env.BUDGET.get(env.BUDGET.idFromName(key)).fetch(new Request('https://rapier.internal/take', {
      method: 'POST', headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({limit: DOOR_LIMITS.pairingStartsPerMinute, windowMs: DOOR_LIMITS.minuteMs}),
    }));
    return response.ok && (await parseJsonStream(response, {inlineBytes: 65536})).allowed === true;
  } catch { return false; }
}

const remarkInNote = args => plain(args) && typeof args.text === 'string' && typeof args.filename === 'string' && !!args.filename.trim() &&
  !(typeof args.document === 'string' && args.document.trim()) && typeof args.note === 'string' && !!args.note.trim() && !/^(?:new$|note_|\[\[)/.test(args.note.trim());
const REMARK_LEFT_OUT = 'Your note was left out because this made a document. For a Note call open {document, note:"new", title, text}.';

function meantArguments(name, args, schema) {
  if (!plain(args) || !plain(schema?.properties)) return args;
  const meant = {};
  for (const [key, value] of Object.entries(args)) {
    const property = schema.properties[key];
    if (typeof value !== 'string' || !plain(property)) continue;
    const text = value.trim();
    if (property.type === 'integer' && /^\d{1,15}$/.test(text)) meant[key] = Number(text);
    else if (property.type === 'boolean' && /^(true|false)$/i.test(text)) meant[key] = text.toLowerCase() === 'true';
    else if (Array.isArray(property.enum) && !property.enum.includes(value) && property.enum.includes(text.toLowerCase())) meant[key] = text.toLowerCase();
  }
  if (name === 'export' && typeof args.format === 'string') {
    const said = args.format.trim().toLowerCase().replace(/^\./, ''), format = {md: 'markdown', text: 'txt', plaintext: 'txt', word: 'docx', htm: 'html'}[said] ?? said;
    if (schema.properties.format?.enum?.includes(format)) meant.format = format;
  }
  if (name === 'export' && typeof args.to === 'string' && args.to.trim().toLowerCase() === 'download') meant.to = 'file';
  if (name === 'edit' && plain(args.changes)) meant.changes = [args.changes];
  if (name === 'read') {
    const lines = args.lines, pair = typeof lines === 'string' ? /^\[?\s*(\d{1,9})(?:\s*(?:-|,|:|\.\.|to|\s)\s*(\d{1,9}))?\s*\]?$/.exec(lines.trim()) : null;
    if (pair) meant.lines = [Number(pair[1]), Number(pair[2] ?? pair[1])];
    else if (Number.isSafeInteger(lines) && lines >= 1) meant.lines = [lines, lines];
    else if (Array.isArray(lines) && lines.length >= 1 && lines.length <= 2 && lines.every(line => Number.isSafeInteger(line) || typeof line === 'string' && /^\d{1,9}$/.test(line.trim())))
      meant.lines = [Number(lines[0]), Number(lines[lines.length - 1])];
    const limit = meant.limit ?? args.limit, most = schema.properties.limit?.maximum;
    if (Number.isSafeInteger(limit) && Number.isSafeInteger(most) && limit > most) meant.limit = most;
  }
  if (name === 'open') {
    const blank = ['note', 'name', 'url', 'createToken'].filter(key => typeof args[key] === 'string' && !args[key].trim());
    if (blank.length && args.text && typeof args.document === 'string' && !args.document.trim()) blank.push('document');
    for (const key of blank) meant[key] = null;
    if (remarkInNote(args)) meant.note = null;
  }
  if (name === 'export' && args.to === 'sync') {
    const synced = {...args, ...meant};
    for (const key of ['text', 'block', 'heading', 'revision', 'compare_id']) delete synced[key];
    return synced;
  }
  return Object.keys(meant).length ? {...args, ...meant} : args;
}

async function pairStatus(request, env, page, args, cookies) {
  if (!plain(args) || args.document !== page.id) return toolError(failure('INVALID_DOCUMENT', 'The page names its own workspace.'));
  if (Object.keys(args).some(key => !['document', 'decision'].includes(key)) ||
      args.decision !== undefined && !['allow', 'cancel'].includes(args.decision)) return toolError(failure('INVALID_DOCUMENT_INPUT', 'Choose allow or cancel for this pairing.'));
  if (env.ACCESS_PROFILE === true) return (await pageAdmission(env, page)).admitted === true
    ? envelope({outcome: 'paired', paired: true}) : toolError(failure('DOCUMENT_UNAVAILABLE', 'This workspace is unavailable to the connected identity.'));
  if (!editorSecret(env)) return toolError(failure('EDITOR_KEY_UNCONFIGURED', 'This deployment cannot pair a browser.'));
  const ask = async body => (await documentObject(env, page.address).fetch(new Request('https://rapier.internal/pair', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)}))).json();
  const left = row => Number.isSafeInteger(row.expiresAt) ? {codeLeftMs: Math.max(0, row.expiresAt - Date.now())} : {};
  const held = readCookie(request, pendingCookie(page.id));
  if (/^[A-Za-z0-9_-]{43}$/.test(held || '')) {
    const status = await ask({action: args.decision || 'status', secretHash: await digest(held)});
    if (status.status === 'absent') return toolError(failure('DOCUMENT_UNAVAILABLE', 'This workspace is unknown, deleted or expired.'));
    if (status.waits === true) cookies.push(...setCookies(page.id, pendingCookie(page.id), held, PAIR_WAITS_MS / 1000));
    if (status.status === 'waiting') return envelope({outcome: 'waiting', paired: false, pairingCode: status.code, codeExpiresAt: new Date(status.expiresAt).toISOString(), ...left(status), ...(status.inChat === true ? {inChat: true} : {})});
    if (status.status === 'owner-required') return envelope({outcome: 'owner_confirmation_required', paired: false, ...left(status),
      owner_approval_url: new URL('/editor/' + page.id + '?pair=' + await digest(held), request.url).href});
    if (status.status === 'confirmation_required') return envelope({outcome: 'confirmation_required', paired: false, ...left(status)});
    if (status.status === 'cancelled') {
      cookies.push(...setCookies(page.id, pendingCookie(page.id), '', 0));
      return envelope({outcome: 'cancelled', paired: false});
    }
    if (status.status === 'paired') {
      cookies.push(...setCookies(page.id, sessionCookie(page.id), await mintSession(editorSecret(env), page.id, status.epoch), PAIR_SESSION_MS / 1000), ...setCookies(page.id, pendingCookie(page.id), '', 0));
      return envelope({outcome: 'paired', paired: true});
    }
  }
  if (args.decision) return envelope({outcome: 'refused', reason: 'pairing_not_ready', paired: false});
  if (!await takePairingStart(request, env)) return envelope({outcome: 'refused', reason: 'busy', paired: false});
  const secret = newSecret(), started = await ask({action: 'start', secretHash: await digest(secret), codes: [newCode(), newCode(), newCode(), newCode()], where: browserWhere(request)});
  if (started.status === 'absent') return toolError(failure('DOCUMENT_UNAVAILABLE', 'This workspace is unknown, deleted or expired.'));
  if (!started.code) return envelope({outcome: 'refused', reason: 'busy', paired: false});
  cookies.push(...setCookies(page.id, pendingCookie(page.id), secret, (env.DOOR_KEEPS_NOTHING === '1' ? PAIR_WAITS_MS : PAIR_CODE_MS * 3) / 1000));
  return envelope({outcome: 'waiting', paired: false, pairingCode: started.code, codeExpiresAt: new Date(started.expiresAt).toISOString(), ...left(started), ...(started.inChat === true ? {inChat: true} : {})});
}

export default { fetch: handleMcp };

const BUDGET_LEASE_MS = 24 * 60 * 60 * 1000;
export class RapierBudget {
  constructor(ctx, env) { this.ctx = ctx; this.env = env; this.window = null; this.lease = undefined; }
  storedLease() {
    if (this.lease === undefined) this.lease = this.ctx.storage.kv.get('lease') || null;
    return this.lease;
  }
  receipts(now) {
    const retained = this.ctx.storage.kv.get('receipts');
    return Array.isArray(retained) ? retained.filter(entry => entry?.allowed && entry.resetAt > now) : [];
  }
  async fetch(request) {
    let takeId = null;
    if (request.method === 'POST' && new URL(request.url).pathname === '/door-rows') {
      const body = await parseJsonStream(request, {inlineBytes: 1024}).catch(() => null);
      const today = new Date(Date.now()).toISOString().slice(0, 10), kv = this.ctx.storage.kv;
      if (!plain(body) || body.day !== today) return new Response('Bad request', {status: 400});
      const stored = kv.get('door-rows'), day = stored?.day === today ? stored : {day: today, rows: 0};
      if (body.peek === true) return json(day);
      if (!Number.isSafeInteger(body.rows) || body.rows < 0 || body.rows > 1e7) return new Response('Bad request', {status: 400});
      const next = {day: today, rows: day.rows + body.rows + 1};
      this.ctx.storage.transactionSync(() => kv.put('door-rows', next));
      await this.ctx.storage.sync();
      return json(next);
    }
    if (request.method === 'POST' && new URL(request.url).pathname === '/tool-calls') {
      const body = await parseJsonStream(request, {inlineBytes: 1024}).catch(() => null);
      if (!plain(body) || !Number.isSafeInteger(body.count) || body.count <= 0 || body.count > 1e7)
        return new Response('Bad request', {status: 400});
      const kv = this.ctx.storage.kv, now = Date.now(), stored = kv.get('calls');
      const next = {
        count: (Number.isSafeInteger(stored?.count) ? stored.count : 0) + body.count,
        ...(Number.isSafeInteger(body.windowStart) ? {windowStart: body.windowStart} : {}),
        ...(Number.isSafeInteger(body.windowCount) ? {windowCount: body.windowCount} : {}),
        updatedAt: now,
      };
      this.ctx.storage.transactionSync(() => kv.put('calls', next));
      await this.ctx.storage.sync();
      return json(next);
    }
    if (request.method === 'POST' && new URL(request.url).pathname === '/oauth-store') {
      const body = await parseJsonStream(request, {inlineBytes: 1048576});
      if (body?.op === 'watch') {
        const answer = await oauthStoreRequest(this.ctx, {op: 'get', key: body.key});
        if (answer.state === 'value') answer.watchUntil = watchGrant(this.ctx, body);
        return json(answer);
      }
      const answer = await oauthStoreRequest(this.ctx, body);
      if (body?.op === 'delete' && typeof body.key === 'string' && body.key.startsWith('grant:')) await tellRevoked(this.ctx, this.env, body.key);
      return json(answer);
    }
    if (request.method === 'POST' && new URL(request.url).pathname === '/owner-documents') {
      const body = await parseJsonStream(request, {inlineBytes: 65536}).catch(() => null);
      if (!plain(body)) return new Response('Bad request', {status: 400});
      const kv = this.ctx.storage.kv, now = Date.now();
      const keepUntilOf = ownerRowKeepUntil;
      if (body.op === 'list') {
        const documents = [];
        for (const [, row] of kv.list({prefix: 'd:'})) {
          if (plain(row) && keepUntilOf(row) > now) documents.push(row);
        }
        return json({documents});
      }
      const address = body.address;
      if (!/^u?[a-f0-9]{64}$/.test(address || '') || !['put', 'expire', 'delete', 'saved'].includes(body.op))
        return new Response('Bad request', {status: 400});
      const key = 'd:' + address, existing = kv.get(key);
      let nextRow = null;
      if (body.op === 'put') {
        if (typeof body.name !== 'string' || !body.name || !Number.isSafeInteger(body.lastUsedAt) || !Number.isSafeInteger(body.expiresAt))
          return new Response('Bad request', {status: 400});
        const saved = savedCopyOf(body.saved) || savedCopyOf(existing?.saved);
        nextRow = {address, name: body.name, lastUsedAt: body.lastUsedAt, expiresAt: body.expiresAt,
          ...(typeof body.kept === 'string' && body.kept && body.kept.length <= 256 ? {kept: body.kept} : {}), ...(saved ? {saved} : {})};
      } else if (body.op === 'expire') {
        const name = typeof body.name === 'string' && body.name ? body.name : existing?.name;
        if (!name) return json({ok: true});
        const expiredAt = Number.isSafeInteger(body.expiredAt) ? body.expiredAt : now;
        const lastUsedAt = Number.isSafeInteger(existing?.lastUsedAt) ? existing.lastUsedAt : Number.isSafeInteger(body.lastUsedAt) ? body.lastUsedAt : expiredAt;
        const expiresAt = Number.isSafeInteger(body.expiresAt) ? body.expiresAt : Number.isSafeInteger(existing?.expiresAt) ? existing.expiresAt : expiredAt;
        const saved = savedCopyOf(existing?.saved);
        nextRow = {address, name, lastUsedAt, expiresAt, expiredAt, ...(saved ? {saved} : {})};
      } else if (body.op === 'saved') {
        const saved = savedCopyOf(body.saved);
        if (!saved || !plain(existing) || typeof existing.kept !== 'string') return json({ok: true});
        nextRow = {...existing, saved, lastUsedAt: Math.max(existing.lastUsedAt || 0, saved.at)};
      }
      const stale = [], expiredKeys = [];
      let earliest = nextRow ? keepUntilOf(nextRow) : 0;
      for (const [k, row] of kv.list({prefix: 'd:'})) {
        if (k === key) continue;
        const until = keepUntilOf(row);
        if (until <= now) stale.push(k);
        else {
          earliest = earliest ? Math.min(earliest, until) : until;
          if (row?.expiredAt) expiredKeys.push([k, row.expiredAt]);
        }
      }
      if (nextRow?.expiredAt && expiredKeys.length >= MAX_EXPIRED_OWNER_DOCUMENTS) {
        expiredKeys.sort((a, b) => a[1] - b[1]);
        while (expiredKeys.length >= MAX_EXPIRED_OWNER_DOCUMENTS) stale.push(expiredKeys.shift()[0]);
      }
      this.ctx.storage.transactionSync(() => {
        for (const k of stale) kv.delete(k);
        if (nextRow) kv.put(key, nextRow);
        else if (existing !== undefined) kv.delete(key);
      });
      const currentAlarm = await this.ctx.storage.getAlarm();
      if (earliest > 0 && (currentAlarm === null || earliest < currentAlarm)) await this.ctx.storage.setAlarm(earliest);
      await this.ctx.storage.sync();
      return json({ok: true});
    }
    try {
      if (this.ctx.storage) this.ctx.storage.operation = 'budget.take';
      if (request.method !== 'POST' || new URL(request.url).pathname !== '/take') return new Response('Not found', { status: 404 });
      let body;
      try { body = await parseJsonStream(request, {inlineBytes: 65536}); } catch { return new Response('Bad request', { status: 400 }); }
      const limit = Number.isSafeInteger(body?.limit) && body.limit > 0 ? body.limit : 1, windowMs = Number.isSafeInteger(body?.windowMs) && body.windowMs > 0 ? body.windowMs : 3600000;
      takeId = typeof body.takeId === 'string' && /^take_[A-Za-z0-9_-]{1,96}$/.test(body.takeId) ? body.takeId : null;
      const now = Date.now(), lease = this.storedLease();
      let window = this.window;
      if (!window || now - window.start >= window.windowMs) {
        const raised = !window && lease?.held?.until > now ? lease.held : null;
        const held = !window && !raised && lease && lease.until > now, resume = held && Number.isSafeInteger(lease.start) && now - lease.start < windowMs;
        window = this.window = raised ? {start: raised.start, windowMs, count: Math.min(limit, raised.reserved), held: true}
          : {start: resume ? lease.start : now, windowMs, count: held ? Math.min(limit, lease.reserved) : 0, held: !!held};
      }
      const resetAt = window.start + window.windowMs;
      const receipts = takeId ? this.receipts(now) : [];
      if (takeId) {
        const prior = receipts.find(entry => entry.id === takeId);
        if (prior) return json({ allowed: prior.allowed, remaining: prior.remaining, resetAt: prior.resetAt, replayed: true, takeId });
      }
      const below = Number.isSafeInteger(body.below) && body.below >= 0 && body.below < limit ? body.below : limit;
      const allowed = window.count < below;
      if (body.peek === true && !takeId) return json({ allowed, remaining: Math.max(0, limit - window.count), resetAt, peeked: true });
      if (!allowed) return json({ allowed, remaining: 0, resetAt, ...(takeId ? { takeId } : {}) });
      const count = window.count + 1, remaining = Math.max(0, limit - count), step = takeId ? 0 : Math.max(0, Math.ceil(limit / 10) - 1);
      const base = lease && lease.until > now ? lease : null;
      const leaseUntil = body.exactWindow === true || takeId ? resetAt : Math.max(now + BUDGET_LEASE_MS, resetAt);
      const covered = window.held ? lease?.held?.until >= resetAt && lease.held.reserved >= count && lease.held.start === window.start
        : base && base.until >= resetAt && base.reserved >= count;
      const next = covered ? lease : takeId ? {start: window.start, until: resetAt, reserved: count} : window.held
        ? {...(base || {start: window.start, until: leaseUntil, reserved: step}), held: {start: window.start, until: resetAt, reserved: Math.min(limit, count + step)}}
        : {start: window.start, until: leaseUntil, reserved: Math.min(limit, Math.max(base ? base.reserved : 0, count + step))};
      if (!covered || takeId) {
        this.ctx.storage.transactionSync(() => {
          if (!covered) this.ctx.storage.kv.put('lease', next);
          if (takeId) this.ctx.storage.kv.put('receipts', [...receipts, { id: takeId, allowed, remaining, resetAt }].slice(-256));
        });
        this.lease = next; window.count = count;
        if (!covered && await this.ctx.storage.getAlarm() === null) await this.ctx.storage.setAlarm(Math.max(next.until, next.held?.until || 0));
        await this.ctx.storage.sync();
      } else window.count = count;
      return json({ allowed, remaining, resetAt, ...(takeId ? { takeId } : {}) });
    } catch (error) {
      this.window = null; this.lease = undefined;
      if (takeId) {
        const prior = this.receipts(Date.now()).find(entry => entry.id === takeId);
        if (prior) return json({ allowed: prior.allowed, remaining: prior.remaining, resetAt: prior.resetAt, replayed: true, takeId, code: 'WORKSPACE_UNAVAILABLE' });
      }
      return json({ allowed: false, code: 'WORKSPACE_UNAVAILABLE', message: 'The budget operation was not acknowledged.' });
    }
  }
  async alarm() {
    try { if (this.ctx.storage) this.ctx.storage.operation = 'budget.alarm'; } catch {}
    const now = Date.now(), kv = this.ctx.storage.kv, staleDocs = [];
    let docNext = 0;
    for (const [key, row] of kv.list({prefix: 'd:'})) {
      const until = ownerRowKeepUntil(row);
      if (until <= now) staleDocs.push(key);
      else docNext = docNext ? Math.min(docNext, until) : until;
    }
    if (staleDocs.length) this.ctx.storage.transactionSync(() => { for (const key of staleDocs) kv.delete(key); });
    const lease = kv.get('lease');
    const resetAt = Math.max(kv.get('resetAt') ?? 0, lease?.until ?? 0, lease?.held?.until ?? 0, docNext);
    if (resetAt > now) {
      if (await this.ctx.storage.getAlarm() !== resetAt) await this.ctx.storage.setAlarm(resetAt);
      return;
    }
    await this.ctx.storage.deleteAll();
    this.lease = undefined;
  }
}

function leaseMarks(contexts = {}) {
  const rows = [];
  for (const [key, row] of Object.entries(contexts)) {
    if (row.drawing) return null;
    const {sequence, updatedAt, expiresAt, ...kept} = row;
    rows.push([key, kept]);
  }
  return JSON.stringify(rows);
}

const linesOn = (lines, line, base, acts = []) => ({path: [...lines.path, line + '@' + base].slice(-32), acts: [...lines.acts, ...acts.map(row => String(row.id).slice(-10))].slice(-256)});

export class RapierDocument {
  constructor(ctx, env) {
    ctx.setWebSocketAutoResponse?.(new WebSocketRequestResponsePair('{"type":"check"}', '{"type":"alive"}'));
    this.ctx = keepingNothing(ctx, env);
    this.agentsOff = new AgentsOff(this.ctx);
    this.agentsOff.bringCodes(this.ctx.storage.kv);
    this.env = env;
    this.grantVerdicts = new GrantVerdicts(env);
    this.pending = Promise.resolve();
    this.pageAt = -Infinity;
    this.aheadAt = -Infinity;
    this.leased = null;
    this.persisted = null;
    this.changes = changeSignal();
    this.viewAsked = -Infinity;
    this.cachedState = null;
    this.cachedJournal = null;
    this.writtenChunks = new Map();
    this.live = new LiveSessions(this);
    this.relay = new PageRelay(this, {
      markdown: {analyze: analyzeMarkdown, check: checkMarkdownReferences},
      caller: input => ({...resolveCaller({actor: 'agent', principal: remotePrincipal(input), requestId: input.operationId}, {transport: 'mcp'}),
        ...this.calledBy(input)}),
      inFlight: (input, head, caller) => [this.returnWaiter, this.visualWaiter, this.exportWaiter, this.editorWaiter, head.materialOwner].filter(row => row &&
        row.capabilityHash === input.capabilityHash && row.caller.invocationKey !== caller.invocationKey).map(row => row.caller),
      facts: (head, operation) => ({returns: this.listedReturns(head),
        editorContext: {preferences: head.editorPreferences || null, receipts: (head.editorReceipts || []).map(row => row.receipt)},
        ...(operation === 'read' ? {paintBrushes: agentPaintBrushRegistry(), material: true} : {})}),
      decorate: (operation, value, head) => {
        const material = operation === 'read' && value.outcome === 'ok' && materialReport(head);
        return material ? {...value, material} : value;
      },
      envelope: (operation, value, head) => json(operationEnvelope(operation, value, head, {notesVersions: true, keeps: this.ctx.keepsNothing !== true})),
      heldOtherText,
      gone: () => json(toolError(failure('DOCUMENT_UNAVAILABLE', DOCUMENT_UNAVAILABLE_RECOVERY, {reason: 'page_away'}))),
      reopenClosed: async (input, head) => {
        const rev = this.relay.memory?.rev ?? head.revision ?? 0;
        const result = envelope({
          outcome: 'resumed',
          created: false,
          resumed: true,
          awaiting_page: true,
          message: 'Rapier requested the view for this document in the chat, so end this reply so the view opens and reconnects, then run your next call.',
        }, {...head, revision: rev}, {
          snapshot: {
            documentId: head.documentId,
            revision: rev,
            text: '',
            filename: head.filename,
            docKind: head.docKind,
            journal: [],
            historyComplete: true,
            ...(head.bearer ? {} : {agentAccess: head.agentAccess !== false}),
          },
        });
        const current = this.ctx.storage.kv.get('head');
        if (!result.isError && current && current.expiresAt > Date.now()) result._meta = {...result._meta,
          rapier: {...result._meta?.rapier, live: await this.live.grant(current, input)}};
        return json(result);
      },
      opened: async (input, value, head, state, collaboration) => {
        const result = envelope({...value, outcome: value.outcome === 'ok' ? 'resumed' : value.outcome, created: false, resumed: true}, head,
          {snapshot: {...snapshot(state, collaboration, head.viewIntent, head.visualIntent, head.exportIntent, head.editorIntent),
            ...(head.bearer ? {} : {agentAccess: head.agentAccess !== false}),
            ...(head.askIntent && (this.returnWaiter?.askId === head.askIntent.id || head.askIntent.keptUntil > Date.now()) ? {askIntent: {id: head.askIntent.id, question: head.askIntent.question}} : {}),
            ...(head.humanMessages?.length ? {messagesQueued: head.humanMessages.length} : {})}});
        const current = this.ctx.storage.kv.get('head');
        if (!result.isError && current && current.expiresAt > Date.now()) result._meta = {...result._meta,
          rapier: {...result._meta?.rapier, live: await this.live.grant(current, input)}};
        return json(result);
      },
    });
    this.pace = new WritePace();
    this.returnWaiter = null;
    this.returnLines = new ReturnLines(ctx, createRequestWait);
    this.visualWaiter = null;
    this.exportWaiter = null;
    this.editorWaiter = null;
    this.activeRequests = new Map();
    this.taskCalls = new Map();
    this.requestCalls = new Map();
    this.stoppingRequests = new Set();
    this.materialRetries = new Set();
    this.retention = bounded(env.RETENTION_DAYS, 30, 1, 365) * DAY;
    this.notesReadReceipts = new Map();
    this.notesUndoLog = [];
    this.notesCursors = new Map();
    this.notesSeq = 0;
    this.notesTail = Promise.resolve();
    this.ownerGrantSeen = false;
    this.maxStateBytes = bounded(env.MAX_STATE_MIB, 48, 8, 64) * 1024 * 1024;
  }

  exclusive(operation, silent = false) {
    const task = this.pending.then(operation);
    this.pending = task.catch(() => {}).finally(() => { if (!silent && this.changes.size) this.changes.notify(); });
    task.then(() => this.noticeSoon(), () => this.noticeSoon());
    return task;
  }

  peek(input) { return this.exclusive(() => this.operate(input, undefined, undefined, undefined, input.signal), true); }
  async answer(input) {
    if (input.args.as === 'image') {
      const response = await this.inspectVisual(input, input.signal);
      input.signal?.throwIfAborted();
      return response.json();
    }
    return this.exclusive(() => this.operate(input, undefined, undefined, undefined, input.signal), true);
  }
  grantCurrent(grant) { return oauthGrantCurrent(grant, this.env); }

  waiting() {
    const head = this.ctx.storage.kv.get('head');
    return [this.returnWaiter, this.visualWaiter, this.exportWaiter, this.editorWaiter, head?.materialOwner].filter(Boolean).length;
  }
  noticeSoon() { try { this.live.notify(this.waiting()); } catch {} }

  tasks() {
    const complete = (input, result) => {
      if (input.appsCall === true) result = viewRecovery(input.name, result);
      const projected = publicToolResult(input.name, result, input.door, {workspaceNotes: true});
      return {result: {...projected, resultType: 'complete', _meta: {...projected._meta, [META_SERVER]: serverInfo(this.env)}}};
    };
    return this.taskLifetime ||= new TaskLifetime(this.ctx, {
      authorize: async (input, authority) => { const held = await taskDocument(input, authority, this.env); return held?.admitted === true || held?.gone === true; },
      recover: async input => {
        const held = await taskDocument(input, input.authority, this.env, true);
        if (held?.gone === true) return null;
        if (held?.admitted !== true || Object.hasOwn(held, 'result') && !plain(held.result))
          throw Object.assign(new Error('Task recovery was not acknowledged.'), {code: -32603});
        if (!Object.hasOwn(held, 'result')) return null;
        const result = held.result;
        if (!result.isError && plain(result.structuredContent))
          result.structuredContent = {...result.structuredContent, document: input.args.document};
        return complete(input, result);
      },
      execute: async (input, signal) => {
        try {
          const result = await callTool(input.name, input.args, this.env, new Request(input.url, {method: 'POST', signal}),
            input.authority, input.hostAgent, input.door, null, false, input.task, false, null, null, null, null, input.appsCall === true, null, input.hostGiven === true);
          return complete(input, result);
        } catch (error) {
          if (error?.code === 'CANCELLATION_UNACKNOWLEDGED') throw error;
          return {error: {code: signal.aborted ? REQUEST_CANCELLED : -32603,
            message: signal.aborted ? 'Request canceled.' : 'Task execution failed.'}};
        }
      },
    });
  }

  requestStopped(input) {
    return !!input?.requestKey && (this.stoppingRequests.has(input.requestKey) ||
      (this.ctx.storage.kv.get('requestStops') || []).some(row => row.key === input.requestKey && row.expiresAt > Date.now()));
  }

  async stopRequest(key, expiresAt, active) {
    const today = new Date(Date.now()).toISOString().slice(0, 10);
    const knownDoor = this.accountRows?.day === today ? this.accountRows : getKnownDoorRows(this.env, today);
    const doorLimit = Number(this.env.DOOR_ROWS_PER_DAY) || DOOR_LIMITS.doorRowsPerDay;
    const docLimit = Number(this.env.DOCUMENT_ROWS_PER_DAY) || DOOR_LIMITS.documentRowsPerDay;
    const stopSpent = this.stopWrites?.day === today ? this.stopWrites.rows : 0;
    this.stoppingRequests.add(key);
    while (this.stoppingRequests.size > 256) this.stoppingRequests.delete(this.stoppingRequests.keys().next().value);
    active?.lifetime.cancel();
    if ((knownDoor && knownDoor.rows >= doorLimit) || stopSpent >= docLimit) return new Response(null, {status: 204});
    let written = 0;
    await this.exclusive(async () => {
      const rows = (this.ctx.storage.kv.get('requestStops') || []).filter(row => row.expiresAt > Date.now() && row.key !== key).slice(-63);
      rows.push({key, expiresAt});
      this.ctx.storage.transactionSync(() => { written++; this.ctx.storage.kv.put('requestStops', rows); });
      const alarm = await this.ctx.storage.getAlarm();
      const nextAlarm = Math.min(alarm || Infinity, ...rows.map(row => row.expiresAt));
      if (alarm !== nextAlarm) { written++; await this.ctx.storage.setAlarm(nextAlarm); }
      await this.ctx.storage.sync();
    });
    this.stopWrites = {day: today, rows: stopSpent + written};
    await this.reportRows(today, written);
    if (active?.done) {
      try { await active.done; }
      catch {
        if (!active.cleanupFailed || !active.input) return new Response(null, {status: 503});
        try {
          await this.exclusive(() => this.cancelOperation(active.input));
          active.cleanupFailed = false;
          if (this.activeRequests.get(key) === active) this.activeRequests.delete(key);
        } catch { return new Response(null, {status: 503}); }
      }
    }
    return new Response(null, {status: 204});
  }

  async cancelRequestOperation(request) {
    const input = await parseJsonStream(request, {inlineBytes: 65536});
    if (!/^request_[a-f0-9]{32}$/.test(input.requestKey || '') || !Number.isSafeInteger(input.requestExpiresAt) ||
        input.requestExpiresAt > Date.now() + REQUEST_LEASE_MS + CLOCK_SKEW_MS) return new Response(null, {status: 400});
    const active = this.activeRequests.get(input.requestKey);
    return this.stopRequest(input.requestKey, input.requestExpiresAt, active);
  }

  async cancelRequestCall(request) {
    const input = await parseJsonStream(request, {inlineBytes: 65536});
    if (!/^[a-f0-9]{64}$/.test(input.key || '')) return new Response(null, {status: 400});
    const active = this.requestCalls.get(input.key);
    if (input.occurrence !== undefined) {
      if (!/^request_[a-f0-9]{32}$/.test(input.occurrence)) return new Response(null, {status: 400});
      return this.stopRequest(input.occurrence, Date.now() + REQUEST_LEASE_MS,
        active?.occurrence === input.occurrence ? active : null);
    }
    if (!active) {
      const found = await new Promise(resolve => {
        const timer = setTimeout(() => { if (this.earlyCancels.get(input.key) === entry) this.earlyCancels.delete(input.key); resolve(null); },
          Number(this.env.REQUEST_OWNER_AFTER_MS ?? REQUEST_OWNER_AFTER_MS) + 1000);
        const entry = {at: Date.now(), dismiss: () => { clearTimeout(timer); resolve(null); }, found: row => { clearTimeout(timer); resolve(row); }};
        const map = (this.earlyCancels ??= new Map());
        while (map.size >= 256) {
          const [oldestKey, oldest] = map.entries().next().value;
          map.delete(oldestKey);
          oldest.dismiss?.();
        }
        map.set(input.key, entry);
      });
      if (!found) return new Response(null, {status: 204});
      return this.stopRequest(found.occurrence, Date.now() + REQUEST_LEASE_MS, found);
    }
    return this.stopRequest(active.occurrence, Date.now() + REQUEST_LEASE_MS, active);
  }

  async holdRequestCall(request) {
    const input = await parseJsonStream(request, {inlineBytes: 4096});
    if (!/^[a-f0-9]{64}$/.test(input.key || '') || !/^request_[a-f0-9]{32}$/.test(input.occurrence || '') || !Number.isSafeInteger(input.startedAt))
      return new Response(null, {status: 400});
    if (this.requestCalls.has(input.key)) return json({inUse: true});
    const lifetime = createRequestLifetime(), ended = Promise.withResolvers();
    const row = {lifetime, occurrence: input.occurrence, done: ended.promise, ended, held: true};
    this.requestCalls.set(input.key, row);
    const finish = () => {
      lifetime.release(); this.stoppingRequests.delete(input.occurrence);
      if (this.requestCalls.get(input.key) === row) this.requestCalls.delete(input.key);
      ended.resolve();
    };
    request.signal?.addEventListener('abort', () => { if (!lifetime.signal.aborted) finish(); }, {once: true});
    const answer = new Promise(resolve => lifetime.signal.addEventListener('abort', () => resolve(json({cancelled: true})), {once: true}));
    const early = this.earlyCancels?.get(input.key);
    if (early && early.at >= input.startedAt) { this.earlyCancels.delete(input.key); early.found(row); }
    else if (this.stoppingRequests.has(input.occurrence) || (this.ctx.storage.kv.get('requestStops') || []).some(stop => stop.key === input.occurrence && stop.expiresAt > Date.now()))
      lifetime.cancel();
    row.finish = finish;
    return answer;
  }

  holdDone(input) {
    const row = this.requestCalls.get(input?.key);
    if (row?.held && row.occurrence === input.occurrence) row.finish();
    return new Response(null, {status: 204});
  }

  async runRequestCall(request) {
    const key = request.headers.get('X-Rapier-Request'), occurrence = request.headers.get('X-Rapier-Occurrence');
    if (!/^[a-f0-9]{64}$/.test(key || '') || !/^request_[a-f0-9]{32}$/.test(occurrence || '')) return new Response(null, {status: 400});
    if (this.requestCalls.has(key)) return json({error: {code: 'REQUEST_ID_IN_USE', message: 'This request ID is already in use.'}});
    const lifetime = createRequestLifetime(request.signal), row = {lifetime, occurrence, done: null};
    this.requestCalls.set(key, row);
    if (this.stoppingRequests.has(occurrence) || (this.ctx.storage.kv.get('requestStops') || []).some(stop => stop.key === occurrence && stop.expiresAt > Date.now())) lifetime.cancel();
    row.done = (async () => {
      const input = await parseJsonStream(request, {inlineBytes: 65536});
      if (input.key !== key || !plain(input.call)) return new Response(null, {status: 400});
      const call = input.call;
      try {
        const result = await callTool(call.name, call.args, this.env, new Request(call.url, {
          method: 'POST', headers: call.headers, signal: lifetime.signal,
        }), call.authority, call.hostAgent, call.door, call.editorProof, call.editorActivity);
        return lifetime.signal.aborted ? json({cancelled: true}) : json({result});
      } catch (error) {
        if (error?.code === 'CANCELLATION_UNACKNOWLEDGED') throw error;
        if (lifetime.signal.aborted || error?.name === 'AbortError') return json({cancelled: true});
        return json({error: error?.[PUBLIC_FAILURE] ? {code: error.code, message: error.message, details: error.details}
          : {code: 'WORKSPACE_UNAVAILABLE', message: 'The workspace operation was not acknowledged.'}});
      }
    })().finally(() => {
      lifetime.release(); this.stoppingRequests.delete(occurrence);
      if (this.requestCalls.get(key) === row) this.requestCalls.delete(key);
    });
    return row.done;
  }

  async cancelOperation(input) {
    this.cachedState = null; this.cachedJournal = null; this.writtenChunks.clear();
    let head = this.ctx.storage.kv.get('head');
    if (!head || head.ownerKey !== input.ownerKey || head.capabilityHash !== input.capabilityHash || head.expiresAt <= Date.now()) return;
    if (head.custody) return;
    for (const kind of ['visual', 'export']) {
      const held = head[kind + 'TaskInput'], intent = head[kind + 'Intent'];
      if (input.task && held?.task?.key === input.task.key && held.operationId === input.operationId &&
          held.capabilityHash === input.capabilityHash && intent?.task === input.task.key)
        head = await this.retireSurfaceIntent(kind, intent.id, head);
    }
    const caller = this.materialCaller(input), held = this.readMaterial(head);
    if (held?.key === caller.invocationKey) await this.retireMaterial(held, 'cancelled');
    if (!getTool(input.operation) && !(input.humanTool && getHumanOperation(input.operation))) return;
    const current = this.ctx.storage.kv.get('head'), journal = this.readJournal();
    const kernel = createKernel({state: this.readState(current), clock: Date.now, mintId,
      invocationJournal: journal.filter(row => row.key !== caller.invocationKey || row.output?.outcome !== 'pending')});
    const output = await kernel.invoke(input.operation, input.args, {...caller, signal: AbortSignal.abort()});
    if (output.replayed) return;
    await this.persist(current, kernel.snapshot(), kernel.invocationJournal({readonly: true}), true);
  }

  *storedParts(prefix, count, ids = null) {
    if (count === undefined) throw failure('WORKSPACE_UNAVAILABLE', 'This workspace representation is unavailable. Open a fresh workspace from an exported copy.');
    if (!Number.isSafeInteger(count) || count < 1 || count > Math.ceil(this.maxStateBytes / (HISTORY_PART_CHARS >> 1)) ||
        ids && (!Array.isArray(ids) || ids.length !== count)) throw failure('CORRUPT_WORKSPACE', 'The stored workspace is incomplete.');
    const known = ids ? new Map() : null;
    for (let index = 0; index < count; index++) {
      const chunk = this.ctx.storage.kv.get(ids ? partKey(prefix, ids[index]) : prefix + index);
      if (typeof chunk !== 'string') throw failure('CORRUPT_WORKSPACE', 'The stored workspace is incomplete.');
      if (known) known.set(chunk, ids[index]);
      yield chunk;
    }
    if (known) this.writtenChunks.set(prefix, known);
  }

  readParts(prefix, count, ids) { return [...this.storedParts(prefix, count, ids)].join(''); }

  readJsonParts(prefix, count, ids) { return count <= 32 ? JSON.parse(this.readParts(prefix, count, ids)) : parseJsonChunks(this.storedParts(prefix, count, ids)); }

  readRecord(head, prefix) {
    const {field, ids} = RECORDS[prefix];
    if (head?.custody && !head[field]) throw failure('EDITOR_REQUEST_EXPIRED', PAGE_LATE);
    return this.readJsonParts(prefix, head?.[field], head?.[ids] ?? null);
  }

  readState(head) {
    if (this._checkpointOverride) return structuredClone(this._checkpointOverride.state);
    requireWorkspaceFormat(head);
    if (this.cachedState) return this.cachedState;
    const state = readWorkspaceState(head, this.readRecord(head, 'state:'));
    this.verifiedMetadata = VERIFIED_STATES.get(state) || null;
    const human = this.readRecord(head, 'human:');
    this.cachedState = { ...state, ...human, clock: Number(head.clock) || 0 };
    return this.cachedState;
  }

  readJournal() {
    if (this._checkpointOverride) return structuredClone(this._checkpointOverride.journal);
    requireWorkspaceFormat(this.ctx.storage.kv.get('head'));
    if (this.cachedJournal) return this.cachedJournal;
    const journal = this.readRecord(this.ctx.storage.kv.get('head'), 'journal:');
    if (Array.isArray(journal)) for (const row of journal) if (row?.output && typeof row.output === 'object') admitOwnedJson(row.output);
    this.cachedJournal = journal;
    return this.cachedJournal;
  }

  readMaterial(head = this.ctx.storage.kv.get('head')) {
    return head?.materialParts ? this.readRecord(head, 'material:') : null;
  }

  readTaskResult(input, head) {
    const row = input.task && head.taskResults?.find(row => row.key === input.task.key &&
      row.owner === input.capabilityHash && row.expiresAt > Date.now());
    if (!row) return null;
    const text = this.readParts('task-result:' + row.key + ':', row.parts);
    if (contentBytes(text) !== row.bytes) throw failure('CORRUPT_WORKSPACE', 'The stored task result is incomplete.');
    return JSON.parse(text);
  }

  requestAuthority(request) {
    if (this.env.ACCESS_PROFILE === true) {
      const reference = request.headers.get('X-Rapier-Access');
      return {access: reference ? JSON.parse(reference) : null, ownerKey: request.headers.get('X-Rapier-Owner')};
    }
    const reference = request.headers.get('X-Rapier-Grant');
    return reference ? {oauthGrant: JSON.parse(reference), ownerKey: request.headers.get('X-Rapier-Owner')} : {};
  }

  retainedAuthority(input) {
    return Object.fromEntries(['ownerKey', 'connectionKey', 'oauthGrant', ...(this.env.ACCESS_PROFILE === true ? ['access'] : [])].filter(field => input[field] !== undefined).map(field => [field, input[field]]));
  }

  async ownerLinkHash(input) {
    const head = this.ctx.storage.kv.get('head');
    if (!head || head.bearer || head.ownerKey !== input.ownerKey || head.agentAccess === false || head.expiresAt <= Date.now()) return null;
    if (input.capabilityHash === undefined && head.rotations > 0) return null;
    if (input.capabilityHash !== undefined && input.capabilityHash !== head.capabilityHash && input.capabilityHash !== await digest(await linkCapability(head, this.env))) return null;
    return head.capabilityHash;
  }

  async assertAuthority(input, {remembered = false} = {}) {
    assertRequestActive(input);
    if (Array.isArray(input)) {
      for (const authority of input) if (authority) await this.assertAuthority(authority, {remembered});
      assertRequestActive(input);
      return;
    }
    if (this.env.ACCESS_PROFILE === true) {
      const grant = input.access || input.page?.access, ownerKey = input.ownerKey || input.page?.ownerKey;
      if (!grant || ownerKey !== await digest(grant.ownerId) || input.editorAuthorized === true && grant.kind !== 'browser' ||
          !await this.env.accessCurrent(grant)) throw failure('OAUTH_AUTHORITY_REVOKED', 'Cloudflare sign-in no longer authorizes this operation.');
      input.signal?.throwIfAborted();
      return;
    }
    if (!input.oauthGrant && !input.connectionKey) return;
    const reference = input.oauthGrant;
    if (!validGrantReference(reference) || input.ownerKey !== await digest(reference.ownerId) ||
        input.connectionKey && input.connectionKey !== await digest(reference.connectionId) ||
        !await timedHop(this.env, remembered ? 'grant-do' : 'grant-commit', input.operation, () => this.grantVerdicts.current(reference, {remembered})))
      throw failure('OAUTH_AUTHORITY_REVOKED', 'This connection no longer authorizes the pending operation.');
    input.signal?.throwIfAborted();
  }

  leaseOnly(head, state, journal) {
    const mark = this.persisted, stored = this.ctx.storage.kv.get('head');
    if (!mark || !stored || stored.version !== head.version || stored.version !== mark.version || stored.revision !== mark.revision ||
        stored.contextParts !== mark.contextParts || String(stored.contextIds) !== mark.contextIds || stored.expiresAt - Date.now() < this.retention - 86400000) return false;
    if (JSON.stringify(head.viewIntent ?? null) !== mark.view || journal.length !== mark.journalLength || journal.at(-1)?.key !== mark.journalLast) return false;
    const contexts = leaseMarks(state.humanContexts);
    return contexts !== null && contexts === mark.contexts;
  }
  leasedHead(head) {
    const held = this.leased;
    if (!held || !head || this.cachedState !== held.state || JSON.stringify(head) !== held.stored) { this.leased = null; return head; }
    return {...head, nextExpiryAt: held.nextExpiryAt, collaboration: held.collaboration, collaborationContext: held.collaborationContext};
  }

  async reportRows(day, rows) {
    if (!this.env.BUDGET?.idFromName || rows <= 0 || this.ctx.keepsNothing === true) return;
    const held = this.unreportedRows?.day === day ? this.unreportedRows : {day, rows: 0};
    held.rows += rows; this.unreportedRows = held;
    if (this.accountRows?.day === day && held.rows < 100 || this.rowsSending) return;
    const sent = this.sendRows(day, held).finally(() => { this.rowsSending = null; });
    this.rowsSending = sent;
    if (typeof this.ctx?.waitUntil === 'function') this.ctx.waitUntil(sent); else await sent;
  }
  async sendRows(day, held) {
    const count = held.rows;
    try {
      const response = await this.env.BUDGET.get(this.env.BUDGET.idFromName('door-rows')).fetch(new Request('https://rapier.internal/door-rows', {
        method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({day, rows: count})}));
      const total = response.ok ? await response.json() : null;
      if (total?.day === day && Number.isSafeInteger(total.rows)) {
        this.accountRows = total; setKnownDoorRows(this.env, total); held.rows = Math.max(0, held.rows - count);
      }
    } catch {   }
  }

  preflightWriteBudget(head, estimatedRows = 1, {allowOverDocBudget = false} = {}) {
    const today = new Date(Date.now()).toISOString().slice(0, 10);
    const retryAfter = Math.ceil((Date.parse(today) + DAY - Date.now()) / 1000);
    const doorLimit = Number(this.env.DOOR_ROWS_PER_DAY) || DOOR_LIMITS.doorRowsPerDay;
    const known = this.accountRows?.day === today ? this.accountRows : getKnownDoorRows(this.env, today);
    if (known?.day === today && known.rows >= doorLimit)
      throw Object.assign(failure('DOOR_WRITE_BUDGET', DOOR_WRITE_BUDGET_WORDS, {retryAfter}), {nonMutating: true});
    const spent = head?.writes?.day === today ? head.writes.rows : 0;
    const docLimit = Number(this.env.DOCUMENT_ROWS_PER_DAY) || DOOR_LIMITS.documentRowsPerDay;
    if (!allowOverDocBudget && (spent >= docLimit || (estimatedRows > 32 && spent + estimatedRows > docLimit + 32)))
      throw Object.assign(failure('DOCUMENT_WRITE_BUDGET', DOCUMENT_WRITE_BUDGET_WORDS, {retryAfter}), {nonMutating: true});
    return {today, spent, retryAfter, doorLimit, docLimit};
  }

  recordHeadRows(head, rows, {allowOverDocBudget = false} = {}) {
    const {today, spent} = this.preflightWriteBudget(head, rows, {allowOverDocBudget});
    if (head) head.writes = {day: today, rows: spent + rows};
    return today;
  }

  async scheduleAlarm(at) {
    if (await this.ctx.storage.getAlarm() !== at) await this.ctx.storage.setAlarm(at);
  }

  async recordOwnerDocument(op, head, name = head?.filename, expiredAt = undefined, saved = undefined, {settle = false} = {}) {
    const told = this.tellOwnerDocument(op, head, name, expiredAt, saved);
    if (settle || typeof this.ctx?.waitUntil !== 'function') await told; else this.ctx.waitUntil(told);
  }
  async tellOwnerDocument(op, head, name, expiredAt, saved) {
    if (!head || head.bearer || typeof head.ownerKey !== 'string' || !/^rpr_[A-Za-z0-9_-]{22}$/.test(head.prefix || '')) return;
    const address = this.objectAddress || (UNIQUE_ADDRESS.test(head.objectAddress || '') ? head.objectAddress : await workspaceAddress(head.prefix, head.ownerKey)), now = Date.now();
    if (op === 'delete') return noteOwnerDocument(this.env, head.ownerKey, {op: 'delete', address});
    if (op === 'expire') return noteOwnerDocument(this.env, head.ownerKey, {op: 'expire', address, name, expiresAt: head.expiresAt, expiredAt: expiredAt ?? now});
    if (typeof name === 'string' && name && !unnamed(head))
      return noteOwnerDocument(this.env, head.ownerKey, {op: 'put', address, name, lastUsedAt: now, expiresAt: head.expiresAt, ...(saved ? {saved} : {})});
  }

  noteSavedCopy(head, fileId, revision) {
    const now = Date.now(), written = this.savedNote;
    if (written && written.fileId === fileId && written.revision === revision) return false;
    this.savedPending = {saved: {fileId, revision, at: now}, head};
    if (written && now < written.writtenAt + SAVED_NOTE_MS) {
      if (!this.savedTimer) {
        this.savedTimer = setTimeout(() => { this.savedTimer = null; void this.writeSavedCopy(); }, written.writtenAt + SAVED_NOTE_MS - now);
        this.savedTimer.unref?.();
      }
      return true;
    }
    void this.writeSavedCopy();
    return true;
  }
  flushSavedCopy() {
    if (!this.savedPending || Date.now() < (this.savedNote?.writtenAt ?? 0) + SAVED_NOTE_MS) return;
    clearTimeout(this.savedTimer);
    this.savedTimer = null;
    void this.writeSavedCopy();
  }
  async writeSavedCopy() {
    const pending = this.savedPending;
    if (!pending) return;
    this.savedPending = null;
    const startedAt = Date.now();
    const told = this.tellSavedCopy(pending.head, pending.saved, this.keepers).then(ok => {
      if (ok) this.savedNote = {...pending.saved, writtenAt: startedAt};
      else if (!this.savedPending) this.savedPending = pending;
    });
    if (typeof this.ctx?.waitUntil === 'function') this.ctx.waitUntil(told); else await told;
  }
  async tellSavedCopy(head, saved, keepers) {
    if (!head.bearer) return (await this.tellOwnerDocument('put', head, head.filename, undefined, saved)) === true;
    if (!keepers?.size || !/^rpr_[A-Za-z0-9_-]{22}$/.test(head.prefix || '')) return true;
    const address = this.objectAddress || (UNIQUE_ADDRESS.test(head.objectAddress || '') ? head.objectAddress : await workspaceAddress(head.prefix, head.ownerKey));
    return (await Promise.all([...keepers].map(keeper => noteOwnerDocument(this.env, keeper, {op: 'saved', address, saved})))).every(Boolean);
  }
  noteKeeper(head, keeper) {
    this.keepers ??= new Set();
    if (this.keepers.has(keeper) || this.keepers.size >= 16) return;
    this.keepers.add(keeper);
    const latest = this.savedPending?.saved || this.savedNote;
    if (latest) void this.tellSavedCopy(head, {fileId: latest.fileId, revision: latest.revision, at: latest.at}, new Set([keeper]));
  }

  async persist(head, state, journal, contextOnly = false, exported = null, material = undefined, authority = null, taskResult = null) {
    if (this._checkpointOverride) {
      this._checkpointOverride.state = structuredClone(state);
      this._checkpointOverride.journal = structuredClone(journal);
      if (!exported) return;
      const savedOverride = this._checkpointOverride;
      this._checkpointOverride = null;
      try {
        const storedHead = structuredClone(this.ctx.storage.kv.get('head'));
        const baseState = storedHead?.parts ? this.readState(storedHead) : null;
        const baseJournal = storedHead?.parts ? this.readJournal() : null;
        storedHead.exports = head.exports;
        storedHead.version = Math.max((storedHead.version || 0) + 1, head.version || 0);
        return await this.persist(storedHead, baseState, baseJournal, false, exported, undefined, authority, null);
      } finally {
        this._checkpointOverride = savedOverride;
      }
    }
    const admittedUntil = head.expiresAt;
    const assertUnexpired = () => {
      if (admittedUntil !== undefined && admittedUntil <= Date.now()) throw failure('DOCUMENT_UNAVAILABLE', 'This workspace expired before the operation could commit.');
    };
    assertUnexpired();
    const previousHead = this.ctx.storage.kv.get('head');
    const live = state && !contextOnly ? this.live.prepare(state, previousHead?.parts ? this.readState(previousHead) : null) : null;
    let text, human, journalText, materialText;
    if (material !== undefined) {
      materialText = material === null ? {bytes: 0, parts: 0, *[Symbol.iterator]() {}} : jsonRecord(material, CHUNK_CHARS, {contentDefined: true});
      head.materialBytes = materialText.bytes;
    }
    const expired = (head.exports || []).filter(row => row.expiresAt <= Date.now() || row.owner !== head.capabilityHash);
    if (expired.length) head.exports = head.exports.filter(row => !expired.includes(row));
    head.exportBytes = (head.exports || []).reduce((sum, row) => sum + row.bytes, 0);
    const expiredTasks = (head.taskResults || []).filter(row => row.expiresAt <= Date.now() ||
      row.owner !== head.capabilityHash || row.key === taskResult?.task.key);
    let retainedTask;
    if (head.taskResults || taskResult) {
      head.taskResults = (head.taskResults || []).filter(row => !expiredTasks.includes(row));
      if (taskResult) {
        const text = jsonRecord(taskResult.result, CHUNK_CHARS);
        const row = {key: taskResult.task.key, owner: head.capabilityHash, expiresAt: taskResult.task.expiresAt,
          completedAt: Date.now(), bytes: text.bytes, parts: text.parts};
        if (row.bytes > 16 * 1024 * 1024) throw failure('WORKSPACE_STATE_LIMIT', 'The task result exceeds its storage limit.');
        head.taskResults.push(row);
        retainedTask = {row, text};
      }
      head.taskBytes = head.taskResults.reduce((sum, row) => sum + row.bytes, 0);
    }
    if (state) {
      requireWorkspaceFormat(head);
      if (state.commitResults) state.commitResults = state.commitResults.filter(row => head.receipts.some(receipt => receipt.id === row.id));
      const { humanContexts, contextSequences, clock, ...canonical } = state;
      human = jsonRecord({ humanContexts, contextSequences }, CHUNK_CHARS, {contentDefined: true});
      head.clock = Number(clock) || 0;
      head.contextBytes = human.bytes;
      if (!contextOnly) {
        const {start, head: metaHead, verified} = workspaceMetadata(canonical, null, this.verifiedMetadata);
        this.verifiedMetadata = verified;
        text = jsonRecord({format: WORKSPACE_STATE_FORMAT, metadata: {start, head: metaHead}, state: canonical}, STATE_PART_CHARS, {contentDefined: true});
        head.stateBytes = text.bytes;
      }
      if (Array.isArray(journal)) {
        journalText = jsonRecord(journal.map(keptReceipt), JOURNAL_PART_CHARS, {contentDefined: true});
        head.journalBytes = journalText.bytes;
      }

    }
    const expiresAt = Date.now() + this.retention;
    const renew = !(head.expiresAt > expiresAt - DAY);
    if (!state && !renew && !expired.length && !expiredTasks.length && !exported && !taskResult && material === undefined) return;
    if (renew) head.expiresAt = expiresAt;
    const records = [
      {prefix: 'state:', field: 'parts', text, chars: STATE_PART_CHARS},
      {prefix: 'human:', field: 'contextParts', text: human, chars: CHUNK_CHARS},
      {prefix: 'journal:', field: 'journalParts', text: journalText, chars: JOURNAL_PART_CHARS},
      {prefix: 'material:', field: 'materialParts', text: materialText, chars: CHUNK_CHARS},
    ].filter(row => row.text !== undefined).map(row => ({...row, ...RECORDS[row.prefix]}));
    let idBytes = 0;
    for (const row of records) {
      head[row.field] = row.text.parts ?? Math.ceil(row.text.chars / (row.chars >> 1));
      idBytes += head[row.field] * (PART_ID_CHARS + 3) - JSON.stringify(head[row.ids] ?? []).length;
    }
    const headBytes = contentBytes(JSON.stringify(head)) + Math.max(0, idBytes);
    const retainedBytes = (head.stateBytes || 0) + (head.contextBytes || 0) + (head.journalBytes || 0) +
      head.exportBytes + (head.materialBytes || 0) + (head.taskBytes || 0) + headBytes;
    if (retainedBytes > this.maxStateBytes) throw failure('WORKSPACE_STATE_LIMIT', 'This would exceed the workspace size. Let pending work or temporary exports finish before adding more.', {limitBytes: this.maxStateBytes});
    if (headBytes > 2_000_000 - 1024) throw failure('WORKSPACE_STATE_LIMIT', 'The workspace metadata is full. Let temporary exports expire before creating another.', {limitBytes: this.maxStateBytes});
    const estimatedRows = 1 + records.reduce((sum, row) => {
      const prevSlots = previousHead ? (Array.isArray(previousHead[row.ids]) ? previousHead[row.ids].length : (previousHead[row.field] || 0)) : 0;
      return sum + (row.text.bytes > 0 ? Math.max(1, Math.ceil(row.text.bytes / row.chars) - prevSlots) : 0);
    }, 0) + (exported?.grant?.parts || 0) + (retainedTask?.row?.parts || 0);
    const today = new Date(Date.now()).toISOString().slice(0, 10);
    const doorLimit = Number(this.env.DOOR_ROWS_PER_DAY) || DOOR_LIMITS.doorRowsPerDay;
    if (this.accountRows?.day !== today && (getKnownDoorRows(this.env, today)?.rows || 0) < doorLimit && estimatedRows > 16) {
      const peeked = await peekDoorRows(this.env, today);
      if (peeked) this.accountRows = peeked;
    }
    const {spent} = this.preflightWriteBudget(previousHead, estimatedRows);
    if (this.env.ACCESS_PROFILE === true && typeof this.beforePersist === 'function') await this.beforePersist(head, state, journal, authority);
    const chunkUpdates = [];
    const remembered = new Map(this.writtenChunks);
    this.storageTouched = true;
    this.writtenChunks.clear();
    let written = 0;
    await this.ctx.storage.transaction(async () => {
      chunkUpdates.length = 0;
      let rows = 0;
      const put = (key, value) => { rows++; this.ctx.storage.kv.put(key, value); }, remove = key => { rows++; this.ctx.storage.kv.delete(key); };
      if (authority) await this.assertAuthority(authority, {remembered: authority.operation === 'read'});
      assertRequestActive(authority);
      assertUnexpired();
      for (const row of expired) for (let index = 0; index < row.parts; index++) remove('export:' + row.id + ':' + index);
      for (const row of expiredTasks) for (let index = 0; index < row.parts; index++) remove('task-result:' + row.key + ':' + index);
      if (retainedTask) {
        let index = 0;
        for (const chunk of retainedTask.text) put('task-result:' + retainedTask.row.key + ':' + index++, chunk);
      }
      if (exported) for (let index = 0; index < exported.grant.parts; index++) {
        put('export:' + exported.grant.id + ':' + index, exported.bytes.slice(index * CHUNK_CHARS, (index + 1) * CHUNK_CHARS));
      }
      const stored = this.ctx.storage.kv.get('head');
      for (const row of records) {
        const kept = Array.isArray(stored?.[row.ids]) ? stored[row.ids] : null, held = new Set(kept || []);
        let known = kept ? remembered.get(row.prefix) : null;
        if (kept && !(known && [...known.values()].every(slot => held.has(slot)))) {
          known = new Map();
          for (const slot of held) { const chunk = this.ctx.storage.kv.get(partKey(row.prefix, slot)); if (typeof chunk === 'string') known.set(chunk, slot); }
        }
        const next = new Map(), claimed = new Set(), ids = [], waiting = [];
        for (const chunk of row.text) {
          let slot = next.get(chunk);
          if (slot === undefined) {
            slot = known?.get(chunk) ?? -1;
            if (slot !== -1) claimed.add(slot);
            next.set(chunk, slot);
          }
          if (slot === -1) waiting.push([ids.length, chunk]);
          ids.push(slot);
        }
        const spare = kept && Array.isArray(stored[row.spare]) ? stored[row.spare] : [];
        const free = [...[...held].filter(slot => !claimed.has(slot)), ...spare.filter(slot => !held.has(slot))];
        let fresh = held.size || spare.length ? Math.max(...held, ...spare) + 1 : 0;
        for (const [index, chunk] of waiting) {
          let slot = next.get(chunk);
          if (slot === -1) {
            slot = free.length ? free.shift() : fresh++;
            put(partKey(row.prefix, slot), chunk);
            next.set(chunk, slot);
          }
          ids[index] = slot;
        }
        const keep = free.splice(0, ids.length);
        for (const slot of free) remove(partKey(row.prefix, slot));
        if (!kept) for (let index = 0; index < (stored?.[row.field] || 0); index++) remove(row.prefix + index);
        head[row.field] = ids.length; head[row.ids] = ids;
        if (keep.length) head[row.spare] = keep; else delete head[row.spare];
        chunkUpdates.push([row.prefix, next]);
      }
      head.writes = {day: today, rows: spent + rows + 2};
      written = rows + 2;
      put('head', head);
      const stops = this.ctx.storage.kv.get('requestStops') || [];
      await this.scheduleAlarm(Math.min(head.expiresAt, head.materialIntent?.expiresAt || Infinity, head.pairing?.nextExpiry ?? Infinity, this.live.nextAlarm(),
        ...(head.taskResults || []).map(row => row.expiresAt), ...(head.exports || []).map(row => row.expiresAt), ...stops.map(row => row.expiresAt)));
      assertRequestActive(authority);
    });
    await this.ctx.storage.sync();
    await this.reportRows(today, written);
    for (const [prefix, known] of remembered) if (!records.some(row => row.prefix === prefix)) this.writtenChunks.set(prefix, known);
    for (const [prefix, known] of chunkUpdates) this.writtenChunks.set(prefix, known);
    this.leased = null;
    const prior = this.persisted;
    this.persisted = {version: head.version, revision: head.revision, contextParts: head.contextParts, contextIds: String(head.contextIds), view: JSON.stringify(head.viewIntent ?? null),
      journalLength: Array.isArray(journal) ? journal.length : prior?.journalLength, journalLast: Array.isArray(journal) ? journal.at(-1)?.key : prior?.journalLast,
      contexts: state ? leaseMarks(state.humanContexts) : prior?.contexts ?? null};
    if (state) this.cachedState = state;
    if (journalText !== undefined) this.cachedJournal = journal.map(row => row.output?.kind === 'return' ? keptReceipt(row) : row);
    if (live) this.live.publish(live, head);
    this.wakeMaterialRetries();
    const currentName = state?.filename ?? head.filename;
    if (!this.fencedCreating && !head.bearer && (!previousHead || currentName !== previousHead.filename || head.expiresAt - (previousHead.expiresAt || 0) >= DAY))
      await this.recordOwnerDocument('put', head, currentName, undefined, undefined, {settle: !previousHead || currentName !== previousHead.filename});
  }

  isDoorNotesOperation(operation, args) {
    if (this.env.ACCESS_PROFILE === true) return false;
    if (operation === 'edit' && args) args = documentEdit(args);
    return args?.note !== undefined || args?.search !== undefined || args?.to === 'sync' ||
      (typeof args?.cursor === 'string' && args.cursor.startsWith('notes')) ||
      /^notes-(?:controls|source):/.test(args?.act || '') ||
      (operation === 'undo' && typeof args?.turn_id === 'string') ||
      (typeof operation === 'string' && operation.startsWith('notes.'));
  }

  async resolveNotesGrantId(input, head = this.ctx.storage.kv.get('head')) {
    let grantId = head?.notesGrantId || null;
    if (!grantId && head && !head.bearer && head.ownerKey && input.ownerKey === head.ownerKey) {
      grantId = await ownerNotesGrant(this.env, head.ownerKey);
      if (grantId) this.ownerGrantSeen = true;
    }
    return grantId;
  }

  async notesHost(input, head = this.ctx.storage.kv.get('head'), {onSyncedNote} = {}) {
    if (!this.isDoorNotesOperation(input.operation, input.args)) return null;
    const grantId = await this.resolveNotesGrantId(input, head);
    const hadGrant = head?.notesGrantHad === true || this.ownerGrantSeen === true || Boolean(grantId);
    const host = createDoorNotesHost({
      env: this.env,
      grantId,
      hadGrant,
      readReceipts: this.notesReadReceipts,
      undoLog: this.notesUndoLog,
      nextSeq: () => this.notesSeq++,
      syncedNote: head?.syncedNote || null,
      onSyncedNote,
    });
    return Object.fromEntries(Object.entries(host).map(([name, value]) => [name, typeof value !== 'function' || name === 'withNotesSession' ? value : async request => {
      const prior = this.notesTail;
      let release;
      this.notesTail = new Promise(resolve => { release = resolve; });
      await prior;
      try {
        await this.assertAuthority(input, {remembered: true});
        return await value(request);
      } finally {
        release();
      }
    }]));
  }

  describe(state, head, version, collaboration) {
    const expiries = [collaboration.nextExpiryAt, head.viewIntent?.status === 'pending' && head.viewIntent.kind !== 'mode' ? head.viewIntent.expiresAt : null, head.editorIntent?.expiresAt, head.materialIntent?.expiresAt].filter(value => Number.isFinite(value) && value > 0);
    return { ...head, ...(collaboration.presence ? {pageSeen: true} : {}), documentId: state.documentId, revision: state.revision, filename: state.filename, docKind: state.docKind, chars: state.text.length, version, collaboration: collaborationSummary(collaboration), collaborationContext: collaborationContext(collaboration), nextExpiryAt: expiries.length ? Math.min(...expiries) : null };
  }

  asItStands(head, state) {
    if (!state.journal.some(row => row.splices.some(splice => splice.removed))) return null;
    const at = Date.now(), line = mintId('line_');
    Object.assign(head, {line, lineBase: state.revision, lineFrom: 'page', ...(head.line ? {lineOf: head.line} : {}), lines: head.lines && linesOn(head.lines, line, state.revision, state.journal), lineVersion: at, version: Math.max(at, head.version + 1)});
    this.live.reset();
    return {...state, journal: [], live: {sessions: []}, history: {earliestRevision: state.revision, trimmedBytes: 0, complete: true}};
  }

  async fetch(request) {
    this.flushSavedCopy();
    const response = await this.serve(request);
    if (this.ctx.keepsNothing !== true || response.status === 101 || response.webSocket || new URL(request.url).pathname !== '/operation') return response;
    const marked = new Response(response.body, response);
    marked.headers.set(HELD_ONLY_HEADER, '1');
    marked.headers.set(LIVES_HEADER, this.lives());
    return marked;
  }
  lives() {
    const head = this.ctx.storage.kv.get('head'), presence = head?.collaboration?.presence;
    if (head?.syncedNote) return 'notes';
    if (head && (this.savedNote || head.fileHydration?.status === 'complete')) return 'library';
    if (this.agentsOff.inBrowser()) return 'browser';
    if (!head) return '';
    if (presence?.active && presence.expiresAt > Date.now() || head.custody && this.relay.holder(head)) return 'view';
    return pageSeen(head) ? '' : head.file === undefined ? 'copy' : 'file:' + encodeURIComponent(head.file);
  }

  async serve(request) {
    if (this.ctx.keepsNothing === true && !this.ctx.storage.kv.get('head')) this.relay.rehydrate();
    const path = new URL(request.url).pathname;
    if (path === '/live' && request.method === 'GET') return this.exclusive(() => this.live.upgrade(request));
    if (path === '/live/listen') return this.exclusive(() => this.live.listen(request));
    if (path === '/live/stop' && request.method === 'POST') return (async () => {
      const head = this.ctx.storage.kv.get('head');
      const access = this.env.ACCESS_PROFILE === true ? this.requestAuthority(request).access : undefined;
      if (head?.custody && (await this.live.admit(head, request.headers.get('X-Rapier-Live-Owner'), this.live.stopBinding.bind(this.live), access)).ok)
        await this.relay.recall();
      return this.exclusive(() => this.live.stop(request));
    })();
    if (path === '/legacy-export' && request.method === 'POST') return this.exclusive(async () => {
      const head = this.ctx.storage.kv.get('head');
      if (!head || !(head.expiresAt > Date.now())) return json({gone: true});
      return json({rows: [...this.ctx.storage.kv.list()]});
    });
    if (path === '/legacy-import' && request.method === 'POST') return this.exclusive(async () => {
      const body = await parseJsonStream(request, {inlineBytes: MAX_RPC_BODY_BYTES}).catch(() => null);
      const rows = Array.isArray(body?.rows) ? body.rows.filter(row => Array.isArray(row) && row.length === 2 && typeof row[0] === 'string') : [];
      const head = rows.find(([key]) => key === 'head')?.[1];
      if (this.ctx.storage.kv.get('head') || !head || !(head.expiresAt > Date.now())) return json({imported: false});
      this.ctx.storage.transactionSync(() => { for (const [key, value] of rows) this.ctx.storage.kv.put(key, key === 'head' ? {...value, adopted: true} : value); });
      await this.ctx.storage.setAlarm(head.expiresAt);
      await this.ctx.storage.sync();
      this.leased = null;
      return json({imported: true});
    });
    if (path === '/grant-revoked' && request.method === 'POST') {
      const body = await parseJsonStream(request, {inlineBytes: 4096}).catch(() => null);
      return new Response(null, {status: this.grantVerdicts.revoked(body?.key) ? 204 : 400});
    }
    if (path === '/owner-link' && request.method === 'POST') {
      if (this.ctx.keepsNothing === true && !this.ctx.storage.kv.get('head')) await this.live.wanted(undefined, request.signal);
      return this.exclusive(async () => {
      const input = await parseJsonStream(request, {inlineBytes: 65536}), head = this.ctx.storage.kv.get('head');
      if (head && head.expiresAt > Date.now() && head.ownerKey === input.ownerKey) this.grantVerdicts.learn(input.workspaceAddress);
      try {await this.assertAuthority(input, {remembered: true});} catch {return json({admitted: false});}
      if (!head) return json({admitted: false, gone: true});
      if (head.bearer || head.ownerKey !== input.ownerKey) return json({admitted: false});
      if (head.expiresAt <= Date.now()) return json({admitted: false, expired: true, expiresAt: head.expiresAt});
      if (head.agentAccess === false) return json({admitted: false, disconnected: true});
      if (input.capabilityHash === undefined && !input.byName && head.rotations > 0) return json({admitted: false});
      const document = await linkCapability(head, this.env);
      if (input.capabilityHash !== undefined && input.capabilityHash !== head.capabilityHash && input.capabilityHash !== await digest(document)) return json({admitted: false});
      return json({document, capabilityHash: head.capabilityHash, filename: head.filename});
      });
    }
    if (['/task/authority', '/task/recover'].includes(path) && request.method === 'POST') return this.exclusive(async () => {
      const input = await parseJsonStream(request, {inlineBytes: 65536});
      try { await this.assertAuthority(input); } catch { return json({admitted: false}); }
      const head = this.ctx.storage.kv.get('head');
      const admitted = !!head && head.expiresAt > Date.now() && head.agentAccess !== false &&
        head.ownerKey === input.ownerKey && head.capabilityHash === input.capabilityHash;
      if (!admitted) return json({admitted: false, ...(!head && this.ctx.keepsNothing === true && !this.shutOut(input) ? {gone: true} : {})});
      if (path === '/task/recover' && /^[a-f0-9]{64}$/.test(input.taskKey || '') && Number.isSafeInteger(input.deadline)) {
        const held = head.taskResults?.find(row => row.key === input.taskKey && row.owner === input.capabilityHash &&
          row.expiresAt > Date.now() && Number.isSafeInteger(row.completedAt) && row.completedAt <= input.deadline);
        if (held) return json({admitted: true, result: this.readTaskResult({...input, task: {key: input.taskKey}}, head)});
      }
      return json({admitted: true, ...(head.bearer ? {bearer: true, filename: head.filename, expiresAt: head.expiresAt} : {})});
    });
    if (['/task/create', '/task/get', '/task/update', '/task/cancel'].includes(path) && request.method === 'POST') {
      const body = await parseJsonStream(request, {inlineBytes: 65536});
      try {
        const tasks = this.tasks();
        const result = path === '/task/create' ? await tasks.create(body.taskId, body.input, body.authority)
          : path === '/task/get' ? await tasks.get(body.taskId, body.authority)
          : path === '/task/update' ? await tasks.update(body.taskId, body.input, body.authority)
          : await tasks.cancel(body.taskId, body.authority);
        return json({result});
      } catch (error) { return json({error: {code: Number.isSafeInteger(error?.code) ? error.code : -32603,
        message: Number.isSafeInteger(error?.code) ? error.message : 'Task unavailable.'}}); }
    }
    if (path === '/request/call' && request.method === 'POST') return this.runRequestCall(request).catch(() => new Response(null, {status: 503}));
    if (path === '/request/hold' && request.method === 'POST') return this.holdRequestCall(request).catch(() => new Response(null, {status: 503}));
    if (path === '/request/hold/done' && request.method === 'POST') return parseJsonStream(request, {inlineBytes: 4096}).then(input => this.holdDone(input), () => new Response(null, {status: 400}));
    if (path === '/request/cancel' && request.method === 'POST') return this.cancelRequestCall(request).catch(() => new Response(null, {status: 503}));
    if (path === '/operation/cancel' && request.method === 'POST') return this.cancelRequestOperation(request).catch(() => new Response(null, {status: 503}));
    if (path === '/return' && request.headers.get('Upgrade') === 'websocket') return this.exclusive(() => this.openReturnLine(request));
    if (path === '/return' && ['GET', 'POST'].includes(request.method)) return this.acceptReturn(request);
    if (path === '/export/words' && ['GET', 'HEAD'].includes(request.method)) return this.writeWords(request);
    if (path === '/export' && ['GET', 'HEAD'].includes(request.method)) return this.exclusive(() => this.readExport(request));
    if (path === '/pair' && request.method === 'POST') return this.env.ACCESS_PROFILE === true ? new Response(null, {status: 404}) : (async () => {
      if (this.ctx.storage.kv.get('head')?.custody && this.letsIn(await request.clone().json().catch(() => null))) await this.relay.recall();
      return this.exclusive(() => this.pairing(request));
    })();
    if (path === '/page' && request.method === 'POST') return this.exclusive(async () => {
      const head = this.ctx.storage.kv.get('head'), body = await parseJsonStream(request, {inlineBytes: 65536}).catch(() => null);
      if (this.env.ACCESS_PROFILE === true) {
        try {await this.assertAuthority(body?.authority || {});} catch {return json({admitted: false});}
      }
      const pressed = plain(body?.authority) ? this.agentsOff.pressed(body.authority) : null;
      if (!head && this.ctx.keepsNothing === true && this.env.ACCESS_PROFILE !== true && plain(body?.authority) &&
          (Number.isSafeInteger(body.authority.pairEpoch) || typeof body.authority.ownerKey === 'string'))
        return json(this.agentsOff.before(body.authority) && pressed === null ? {admitted: false} : {admitted: true, empty: true, ...(pressed === null ? {} : {pressed}), bearer: typeof body.authority.ownerKey !== 'string',
          ...(typeof body.authority.ownerKey === 'string' ? {ownerKey: body.authority.ownerKey} : {}), epoch: body.authority.pairEpoch || 0});
      const replaying = body?.rotationRetry && this.replaysPageRotation(head, body.authority, body.rotationRetry);
      const admitted = !!head && head.expiresAt > Date.now() && plain(body?.authority) && (this.admits(head, body.authority) || replaying || pressed !== null && pressed === head.pairEpoch);
      return json(admitted ? { admitted, ...(pressed === null ? {} : {pressed}), prefix: head.prefix, ownerKey: head.ownerKey, capabilityHash: head.capabilityHash, bearer: head.bearer === true, out: typeof this.agentsOff.tells(head) === 'string', epoch: replaying ? head.rotation.pageEpoch : head.pairEpoch || 0 } : { admitted });
    });
    if (path === '/page/left' && request.method === 'POST') { await this.agentsOff.browserHas(false); return json({}); }
    if (path === '/file' && request.method === 'POST') return this.fileText(await request.json(), request.signal);
    try {
      if (request.method !== 'POST' || path !== '/operation') return new Response(null, { status: 404 });
      const input = await parseJsonStream(request, {inlineBytes: 65536});
      if (this.env.ACCESS_PROFILE === true) {
        if (!plain(input)) return new Response(null, {status: 400});
        await this.assertAuthority(input);
      }
      const learnedAddress = plain(input) ? input.workspaceAddress : undefined;
      if (plain(input)) delete input.workspaceAddress;
      if (plain(input) && UNIQUE_ADDRESS.test(input.objectAddress || '') && (!this.ctx.id || String(this.ctx.id) === input.objectAddress.slice(1)))
        this.objectAddress = input.objectAddress;
      if (plain(input)) delete input.objectAddress;
      const currentHead = plain(input) && learnedAddress !== undefined ? this.ctx.storage.kv.get('head') : null;
      if (currentHead && currentHead.expiresAt > Date.now() && currentHead.ownerKey === input.ownerKey &&
          (currentHead.capabilityHash === input.capabilityHash || input.ownerLink === true)) this.grantVerdicts.learn(learnedAddress);
      if (plain(input) && input.ownerLink !== undefined) {
        if (input.ownerLink !== true || input.page) return new Response(null, {status: 400});
        delete input.ownerLink;
        const linked = await this.ownerLinkHash(input);
        if (linked) input.capabilityHash = linked;
      }
      if (plain(input) && plain(input.page)) {
        const head = this.ctx.storage.kv.get('head');
        const kept = input.args?.identity;
        if (!head && this.ctx.keepsNothing === true && this.env.ACCESS_PROFILE !== true &&
            (Number.isSafeInteger(input.page.pairEpoch) || typeof input.page.ownerKey === 'string')) {
          if (input.operation !== 'document.restore' || !plain(kept)) return json(toolError(failure('DOCUMENT_UNAVAILABLE', DOCUMENT_UNAVAILABLE_RECOVERY)));
          delete input.pageBudgetAddress;
          Object.assign(input, {ownerKey: kept.ownerKey, capabilityHash: kept.capabilityHash});
        } else {
        const replaying = input.operation === ROTATE && this.replaysPageRotation(head, input.page, input.page.rotationRetry);
        if (!head || head.expiresAt <= Date.now() || !this.admits(head, input.page) && !replaying ||
            input.operation === ROTATE && input.page.rotationEpoch !== (replaying ? head.rotation.pageEpoch : head.pairEpoch || 0))
          return json(toolError(failure('PAIRING_REQUIRED', NOT_PAIRED)));
        if (input.pageBudgetAddress !== undefined) {
          if (typeof input.pageBudgetAddress !== 'string') return new Response(null, {status: 400});
          const admission = await takeVerifiedToolBudget(this.env, true,
            head.bearer ? 'address:' + input.pageBudgetAddress : 'page-owner:' + head.ownerKey);
          delete input.pageBudgetAddress;
          if (admission) return json({toolAdmission: admission});
        }
        Object.assign(input, { capabilityHash: replaying ? head.rotation.predecessorHash : head.capabilityHash, ownerKey: head.ownerKey,
          ...(input.operation === ROTATE ? {pageRetry: input.page.rotationRetry, ...(input.page.pairSessionHash ? {pageSessionHash: input.page.pairSessionHash} : {})} : {}) });
        }
      }
      if (!plain(input) || !/^[a-f0-9]{64}$/.test(input.ownerKey || '') || !/^[a-f0-9]{64}$/.test(input.capabilityHash || '') || (input.connectionKey !== undefined && (!/^[a-f0-9]{64}$/.test(input.connectionKey) || !validGrantReference(input.oauthGrant))) || typeof input.operation !== 'string' || !plain(input.args) || (input.prefix !== undefined && !/^rpr_[A-Za-z0-9_-]{22}$/.test(input.prefix)) || (input.rotateToHash !== undefined && !/^[a-f0-9]{64}$/.test(input.rotateToHash)) || (input.operationId !== undefined && (typeof input.operationId !== 'string' || !input.operationId.length || input.operationId.length > 256 || [...input.operationId].length > 128)) || (input.returnAddress !== undefined && !DOCUMENT_ADDRESS.test(input.returnAddress)) || (input.exportAddress !== undefined && !DOCUMENT_ADDRESS.test(input.exportAddress))) return new Response(null, { status: 400 });
      if (input.create === true && (!plain(input.createBudget) || !/^take_[a-f0-9]{32}$/.test(input.createBudget.takeId || '') || !/^[a-f0-9]{64}$/.test(input.createBudget.principalKey || '') || typeof input.createBudget.retryable !== 'boolean' || ![undefined, true].includes(input.createBudget.anonymous))) return new Response(null, { status: 400 });
      if (input.appsCall !== undefined && (input.appsCall !== true || input.page || input.editorAuthorized)) return new Response(null, {status: 400});
      if (input.appsOpen !== undefined && (input.appsOpen !== true || input.appsCall !== true || input.create !== true || input.operation !== 'open' || input.page))
        return new Response(null, {status: 400});
      if (input.waitBound !== undefined && (!(input.operation === 'show' && input.args.target === 'ask') || ![MUSE_WAIT_MS, 120000].includes(input.waitBound))) return new Response(null, {status: 400});
      if (input.holdBound !== undefined && (!['edit', 'undo'].includes(input.operation) || input.holdBound !== MUSE_WAIT_MS)) return new Response(null, {status: 400});
      if (input.peek !== undefined && (input.peek !== true || input.operation !== 'read')) return new Response(null, {status: 400});
      if (input.waitFor !== undefined && (!validWait(input.waitFor, input.operation) || input.peek !== undefined)) return new Response(null, {status: 400});
      if (input.oauthBudget !== undefined) {
        if (input.oauthBudget !== true || !input.oauthGrant || !input.connectionKey || input.page) return new Response(null, {status: 400});
        if (!(input.create === true && input.operation === 'open')) {
          await this.assertAuthority(input, {remembered: input.operation !== PAIR_BROWSER});
          const admission = await this.consumeOAuthBudget(input);
          if (admission) return json({toolAdmission: admission});
        }
      }
      input.operationId ??= crypto.randomUUID();
      if (input.task !== undefined && (!plain(input.task) || !/^[a-f0-9]{64}$/.test(input.task.key || '') ||
          !Number.isSafeInteger(input.task.expiresAt) || input.task.expiresAt <= Date.now() || input.task.expiresAt > Date.now() + TASK_TTL_MS + CLOCK_SKEW_MS ||
          !Number.isSafeInteger(input.task.deadline) || input.task.deadline > input.task.expiresAt || !taskTool(input.operation, input.args)))
        return new Response(null, {status: 400});
      const lifetime = createRequestLifetime(request.signal);
      const key = input.requestKey;
      const expiresAt = input.requestExpiresAt;
      if (key !== undefined && (!/^request_[a-f0-9]{32}$/.test(key) || !Number.isSafeInteger(expiresAt) || expiresAt > Date.now() + REQUEST_LEASE_MS + CLOCK_SKEW_MS))
        return new Response(null, {status: 400});
      const heldTask = input.task && this.taskCalls.get(input.task.key);
      if (heldTask) {
        lifetime.release();
        if (key) this.activeRequests.set(key, heldTask);
        const abort = () => heldTask.lifetime.cancel();
        request.signal.addEventListener('abort', abort, {once: true});
        if (request.signal.aborted || this.stoppingRequests.has(key) ||
            (this.ctx.storage.kv.get('requestStops') || []).some(row => row.key === key && row.expiresAt > Date.now())) abort();
        try {
          const reply = await heldTask.done;
          return new Response(reply.body, {status: reply.status, headers: reply.headers});
        } finally {
          request.signal.removeEventListener('abort', abort);
          if (key && this.activeRequests.get(key) === heldTask) this.activeRequests.delete(key);
          this.stoppingRequests.delete(key);
        }
      }
      Object.defineProperty(input, 'signal', {value: lifetime.signal});
      const record = {input, lifetime, done: null};
      if (key && this.activeRequests.has(key)) return new Response(null, {status: 409});
      if (key) this.activeRequests.set(key, record);
      if (input.task) this.taskCalls.set(input.task.key, record);
      const stopped = this.stoppingRequests.has(key) || (this.ctx.storage.kv.get('requestStops') || []).some(row => row.key === key && row.expiresAt > Date.now());
      if (stopped || Number.isSafeInteger(expiresAt) && expiresAt <= Date.now()) lifetime.cancel();
      const timer = Number.isSafeInteger(expiresAt) ? setTimeout(() => lifetime.cancel(), Math.max(0, expiresAt - Date.now())) : null;
      const operate = async () => {
        const result = await this.operate(input, undefined, undefined, undefined, lifetime.signal);
        if (result.toolAdmission) return json(result);
        if (!result.isError && (input.operation === 'open' || input.editorAuthorized === true)) {
          const head = this.ctx.storage.kv.get('head');
          if (input.page && head) { await this.agentsOff.renew(); await this.agentsOff.browserHas(); }
          if (head && head.expiresAt > Date.now()) result._meta = {...result._meta,
            rapier: {...result._meta?.rapier, live: await timedHop(this.env, 'live-grant', input.operation, () => this.live.grant(head, input)),
              ...(input.page ? {agentsOut: this.agentsOff.tells(head), bearer: head.bearer === true} : {})}};
        }
        if (input.editorAuthorized === true && input.editorActivity === true && !result.isError && ['document.commit', 'document.human_context'].includes(input.operation)) {
          const head = this.ctx.storage.kv.get('head'), now = Date.now();
          if (head && head.expiresAt > now) {
            if (!(head.editorIssuedAt > now - 60000 && head.editorIssuedAt <= now)) {
              head.editorIssuedAt = now;
              this.ctx.storage.transactionSync(() => this.ctx.storage.kv.put('head', head));
              await this.ctx.storage.sync();
            }
            result._meta = {...result._meta, rapier: {...result._meta?.rapier, editorIssuedAt: now}};
          }
        }
        return json(result);
      };
      const run = async () => {
      if (this.env.ACCESS_PROFILE === true) await this.assertAuthority(input);
      const shut = this.shutOut(input);
      if (shut) return json(shut);
      if (input.page || input.editorAuthorized === true) this.pageAt = Date.now();
      if (input.operation === 'document.human_context') this.aheadAt = input.args?.ahead === true ? Date.now() : -Infinity;
      if (input.handBack === true) await this.takeCopy(input);
      if (FILE_WAITS.has(input.operation) && !input.page && input.editorAuthorized !== true) {
        const head = this.ctx.storage.kv.get('head');
        if (fileComes(head)) return json(toolError(failure('FILE_NOT_HERE_YET',
          'Nothing was read or changed. ' + (pictureFile(head.filename) ? FILE_PICTURE : input.afterReply === true || Date.now() - head.createdAt > FILE_FAIR_MS ? FILE_MISSED : FILE_COMES))));
      }
      const fault = input.revisionStamp ? await this.stampFault(input.revisionStamp) : null;
      if (fault) return json(fault);
      if (this.ctx.keepsNothing === true && !input.page && input.create !== true && input.operation !== 'document.restore' && !this.ctx.storage.kv.get('head')) {
        if (await this.live.wanted(undefined, lifetime.signal) === false)
          return json(toolError(failure('DOCUMENT_UNAVAILABLE', PAGE_AWAY, input.editorAuthorized === true ? {reason: 'page_away'} : {})));
        if (input.editorAuthorized === true) this.viewAsked = Date.now();
        else for (let left; !this.ctx.storage.kv.get('head') && (left = this.viewAsked + VIEW_BRINGS_MS - Date.now()) > 0;)
          try { await this.changes.next(left, lifetime.signal); } catch { break; }
      }
      if (input.carriesAll === true && input.operation === 'export') {
        const {text, ...rest} = input.args;
        if (!this.ctx.storage.kv.get('head')) {
          const back = {...input, operation: 'open', handBack: true, carriesAll: false, copyStamp: input.revisionStamp, args: {text}};
          await this.takeCopy(back);
          if (back.args.documentId) {
            const refused = await this.exclusive(async () => { await this.assertAuthority(input); return this.ctx.storage.kv.get('head') ? null : this.operate(back); });
            if (refused?.isError) return json(refused);
            input.args = rest;
          }
        }
      } else if (input.carriesAll === true && !this.ctx.storage.kv.get('head') && names(input.revisionStamp)) {
        if (!await openStamp(editorSecret(this.env), input.revisionStamp)) return json(stampBroken());
        const {changes: [{text}], filename, agent} = input.args;
        Object.assign(input, {operation: 'open', handBack: true, copyStamp: input.revisionStamp, args: {text, ...(filename ? {filename} : {}), ...(agent ? {agent} : {})}});
        await this.takeCopy(input);
      }
      if (input.operation === 'document.restore' && await this.live.brought(input.args, lifetime.signal)) input.behind = true;
      if (input.oauthBudget === true) {
        const created = await this.exclusive(() => this.ctx.storage.kv.get('head') ? null : operate());
        if (created) return created;
        await this.assertAuthority(input, {remembered: true});
        const admission = await this.consumeOAuthBudget(input);
        if (admission) return json({toolAdmission: admission});
      }
      const paced = await this.paceWrite(input);
      if (paced) return json(paced);
      const fromPage = await this.exportFromPage(input, lifetime.signal);
      if (fromPage) return fromPage;
      const mayMove = OWN_ROUND.has(input.operation) && !this.ctx.storage.kv.get('head')?.custody;
      const relayed = await this.relay.route(input, lifetime.signal);
      if (relayed) {
        let answer = relayed;
        if (this.ctx.storage.kv.get('head')?.notKept) {
          const told = await relayed.clone().json();
          if (plain(told?.structuredContent)) answer = json(await this.notKeptTold(told, input));
        }
        if (input.operation === 'edit') {
          const result = await answer.clone().json();
          if (result.structuredContent?.previews?.length)
            return json(await this.drawingPreviews(input, lifetime.signal, result));
        }
        return answer;
      }
      if (input.operation === 'document.material_ack') {
        const result = await this.exclusive(() => this.operate(input));
        await this.resumeMaterial();
        return json(result);
      }
      if (input.operation === 'document.sync') await this.resumeMaterial();
      if (input.waitFor) return await this.relay.ask(async () => json(await waitInObject(this, input, lifetime.signal)));
      this.returnLines.sweep();
      if (input.operation === 'read' && input.args.return_id && this.asksReturns(input)) {
        await this.assertAuthority(input);
        await this.returnLines.ask(this.returnLines.senders(this.ctx.storage.kv.get('head'), input.args.return_id), {signal: lifetime.signal});
      }
      if (input.operation === 'show' && input.args.target === 'ask') return await this.relay.ask(() => this.waitForReturn(input, lifetime.signal));
      if (input.operation === 'read' && input.args.as === 'image') return await this.relay.ask(() => this.inspectVisual(input, lifetime.signal));
      if (input.operation === 'export' && ['docx', 'pdf', 'page'].includes(input.args.format)) return await this.relay.ask(() => this.exportDocument(input, lifetime.signal));
      if (input.operation === 'show' && ['view', 'passage', 'block', 'preferences', 'file', 'record', 'attachment', 'read_aloud', 'plugin', 'playback'].includes(input.args.target) || input.operation === 'export' && input.args.to === 'clipboard') return await this.relay.ask(() => this.requestEditor(input, lifetime.signal));
      if (['edit', 'undo'].includes(input.operation) ||
          input.operation === 'document.read' && input.args.paintSample) return await this.requestMaterials(input, lifetime.signal);
      let answered = await this.exclusive(() => mayMove && this.ctx.storage.kv.get('head')?.custody ? null : operate(), input.operation === 'read');
      if (!answered) {
        const moved = await this.relay.route(input, lifetime.signal);
        if (moved) return moved;
        answered = await this.exclusive(operate);
      }
      if (input.wholeReturn && !lifetime.signal.aborted) this.returnLines.taken(input.wholeReturn);
      this.relay.offer();
      return answered;
      };
      record.done = (async () => {
        let response;
        try {
          response = await run();
          if (this.env.ACCESS_PROFILE === true) await this.assertAuthority(input);
        }
        catch (error) { if (!lifetime.signal.aborted && error?.name !== 'AbortError') throw error; }
        if (lifetime.signal.aborted) {
          try { await this.exclusive(() => this.cancelOperation(input)); }
          catch (error) { record.cleanupFailed = true; throw error; }
          return new Response(null, {status: 499});
        }
        return response;
      })().then(async response => input.task ? {body: await response.arrayBuffer(), status: response.status,
        headers: [...response.headers]} : response).finally(() => {
        clearTimeout(timer); lifetime.release();
        this.stoppingRequests.delete(key);
        if (key && !record.cleanupFailed && this.activeRequests.get(key) === record) this.activeRequests.delete(key);
        if (input.task && this.taskCalls.get(input.task.key) === record) this.taskCalls.delete(input.task.key);
      });
      const reply = await record.done;
      scheduleToolCallWrites(this.env, this.ctx);
      return input.task ? new Response(reply.body, {status: reply.status, headers: reply.headers}) : reply;
    } catch (error) {
      if (!error?.nonMutating) {
        this.cachedState = null;
        this.cachedJournal = null;
        this.live.reset();
      }
      if (this.storageTouched) {
        this.writtenChunks.clear();
        this.storageTouched = false;
      }
      const inputVerdict = error instanceof TypeError && ['filename_invalid', 'document_kind_invalid'].includes(error.message);
      return json(toolError(inputVerdict ? failure('INVALID_DOCUMENT_INPUT', error.message) : error));
    }
  }

  webSocketMessage(socket, message) {
    if (isReturnLine(socket)) return this.returnLines.said(socket, message);
    if (this.env.ACCESS_PROFILE === true) return (async () => {
      const attached = this.live.attachment(socket);
      if (!attached?.access || !await this.env.accessCurrent(attached.access)) {this.live.close(socket); return;}
      return this.relay.intercept(socket, message) ?? this.exclusive(() => this.live.message(socket, message));
    })();
    const go = () => this.relay.intercept(socket, message) ?? this.exclusive(() => this.live.message(socket, message));
    return this.live.askFirst(socket, message)?.then(go) ?? go();
  }
  webSocketClose(socket) { if (isReturnLine(socket)) return; this.live.hasLeft(socket); this.relay.disconnected(socket); return this.exclusive(() => this.live.disconnected(socket)); }
  webSocketError(socket) { if (isReturnLine(socket)) return; this.relay.disconnected(socket); return this.exclusive(() => this.live.disconnected(socket)); }

  admits(head, authority) {
    if (this.env.ACCESS_PROFILE === true) return !!head && !head.bearer && authority?.access?.kind === 'browser' &&
      authority.ownerKey === head.ownerKey && authority.ownerKey === sha256(authority.access.ownerId) &&
      this.env.accessLease(authority.access) > Date.now();
    return !head.bearer && typeof authority.ownerKey === 'string' && authority.ownerKey === head.ownerKey
      || Number.isSafeInteger(authority.pairEpoch) && (authority.pairEpoch === (head.pairEpoch || 0) || this.ctx.keepsNothing === true && authority.pairEpoch > (head.pairEpoch || 0));
  }

  replaysPageRotation(head, authority, retry) {
    const rotation = head?.rotation;
    if (!plain(authority) || typeof retry !== 'string' || rotation?.pageRetry !== retry ||
        rotation.pageEpoch + 1 !== head.pairEpoch) return false;
    return rotation.pageSessionHash
      ? authority.pairSessionHash === rotation.pageSessionHash && authority.pairEpoch === rotation.pageEpoch
      : !head.bearer && authority.ownerKey === head.ownerKey && authority.pairEpoch === undefined;
  }

  inChat(now) { return this.viewReportedAt > now - 600000 ? {inChat: true} : {}; }
  codeLasts(told = false) { return this.ctx.keepsNothing === true ? PAIR_WAITS_MS : (told ? 2 : 1) * PAIR_CODE_MS; }
  async savePairing(head, change, epoch = head.pairEpoch || 0) {
    const store = new PairingStore(this.ctx.storage.kv, epoch), now = Date.now();
    if (!head) { store.expire(now); change(store); return await this.agentsOff.keepCodes(store, PAIR_WAITS_MS, now); }
    const today = this.recordHeadRows(head, 4);
    this.storageTouched = true;
    this.ctx.storage.transactionSync(() => {
      store.expire(now);
      change(store);
      head.pairing = store.summary();
      this.ctx.storage.kv.put('head', head);
    });
    if (this.leased) this.leased.stored = JSON.stringify(head);
    await this.ctx.storage.sync();
    await this.agentsOff.keepCodes(store, PAIR_WAITS_MS, now);
    const alarm = await this.ctx.storage.getAlarm();
    await this.scheduleAlarm(Math.min(alarm ?? Infinity, head.expiresAt, head.pairing.nextExpiry ?? Infinity));
    await this.reportRows(today, 4);
    this.noticeSoon();
  }

  letsIn(body) {
    if (body?.action !== 'allow' || !/^[a-f0-9]{64}$/.test(body.secretHash || '')) return false;
    const head = this.ctx.storage.kv.get('head'), row = head && new PairingStore(this.ctx.storage.kv, head.pairEpoch || 0).current(body.secretHash, Date.now());
    return !!row?.confirmedAt && (!!head.bearer || !!row.ownerApprovedAt);
  }

  async pairing(request) {
    try {
      const body = await parseJsonStream(request, {inlineBytes: 65536}), now = Date.now();
      const held = structuredClone(this.ctx.storage.kv.get('head')), head = held?.expiresAt > now ? held : null;
      const off = head ? null : this.agentsOff.row(now);
      if (!head && (held || this.ctx.keepsNothing !== true || off?.stopped > 0)) return json({ status: 'absent' });
      if (!plain(body) || !/^[a-f0-9]{64}$/.test(body.secretHash || '')) return new Response(null, { status: 400 });
      const epoch = head ? head.pairEpoch || 0 : off?.epoch || 0, store = new PairingStore(this.ctx.storage.kv, epoch);
      let row = store.current(body.secretHash, now);
      if (row?.agent && head && row.agent !== head.capabilityHash) { await this.savePairing(head, pairs => pairs.remove(row)); row = null; }
      if (['owner-status', 'owner-allow', 'owner-cancel'].includes(body.action)) {
        if (!head || head.bearer || body.ownerKey !== head.ownerKey) return json({status: 'absent'});
        if (!row?.confirmedAt) return json({status: 'absent'});
        if (body.action === 'owner-cancel') {
          await this.savePairing(head, pairs => pairs.remove(row));
          return json({status: 'cancelled'});
        }
        if (body.action === 'owner-allow' && !row.ownerApprovedAt) {
          const approved = {...row, ownerApprovedAt: now};
          await this.savePairing(head, pairs => pairs.put(approved, now));
          return json({status: 'owner-approved'});
        }
        return json(row.ownerApprovedAt ? {status: 'owner-approved'} : {status: 'owner-required', code: row.code, filename: head.filename, where: row.where});
      }
      if (['status', 'allow', 'cancel'].includes(body.action)) {
        if (!row) {
          const expired = store.row(body.secretHash);
          if (expired) await this.savePairing(head, pairs => pairs.remove(expired), epoch);
          return json({ status: 'expired' });
        }
        if (body.action === 'status' && !head) {
          const expiresAt = now + this.codeLasts();
          await this.savePairing(head, pairs => pairs.put({...row, askedAt: now, expiresAt}, now), epoch);
          return json({status: 'waiting', code: row.code, expiresAt, waits: true, ...this.inChat(now)});
        }
        if (body.action === 'status' && this.ctx.keepsNothing === true && !(row.askedAt > now - PAIR_CODE_MS / 2)) await this.savePairing(head, pairs => pairs.put({...row, askedAt: now}, now), epoch);
        const ownerRequired = row.confirmedAt && head && !head.bearer && !row.ownerApprovedAt;
        if (body.action === 'status') return json(ownerRequired ? {status: 'owner-required', expiresAt: row.expiresAt} : row.confirmedAt
          ? {status: 'confirmation_required', expiresAt: row.expiresAt} : {status: 'waiting', code: row.code, expiresAt: row.expiresAt, ...this.inChat(now)});
        if (body.action === 'allow' && !row.confirmedAt) return json({status: 'not_ready'});
        if (body.action === 'allow' && ownerRequired) return json({status: 'owner-required'});
        if (body.action === 'allow' && !head) return json({status: 'absent'});
        if (body.action === 'allow') {
          head.pairedAt = now;
          if (head.custody) head.letIn = true;
          else {
            const state = this.asItStands(head, this.readState(head));
            if (state) {
              await this.persist(head, state, this.readJournal());
              for (const socket of this.live.sockets()) this.live.close(socket, 1012, 'document_restored');
            }
          }
        }
        await this.savePairing(head, pairs => pairs.remove(row), epoch);
        return json(body.action === 'allow' ? {status: 'paired', epoch} : {status: 'cancelled'});
      }
      if (body.action !== 'start' || !Array.isArray(body.codes)) return new Response(null, { status: 400 });
      if (row) return json({status: 'waiting', code: row.code, expiresAt: row.expiresAt, ...this.inChat(now)});
      const code = body.codes.find(value => PAIR_CODE.test(value) && !store.code(value, now));
      if (!code) return json({ status: 'busy' });
      const where = typeof body.where === 'string' && body.where.length <= 120 ? {where: body.where} : {};
      await this.savePairing(head, pairs => pairs.put({code, secretHash: body.secretHash, askedAt: now, expiresAt: now + this.codeLasts(), ...where}, now), epoch);
      return json({ status: 'waiting', code, expiresAt: now + this.codeLasts(), ...this.inChat(now) });
    } catch { return new Response(null, { status: 503 }); }
  }

  async readExport(request) {
    const headers = EXPORT_HEADERS;
    try {
      const head = this.ctx.storage.kv.get('head'), byHash = request.headers.get('X-Rapier-Export-Hash');
      const authority = this.requestAuthority(request);
      await this.assertAuthority(authority);
      if (head && (byHash ? !head.bearer && head.agentAccess === false : head.bearer || head.ownerKey !== request.headers.get('X-Rapier-Owner'))) return new Response(null, {status: 404, headers});
      if (!head || head.expiresAt <= Date.now()) return new Response(null, {status: 410, headers});
      const row = head.exports?.find(row => byHash ? row.hash === byHash : row.id === request.headers.get('X-Rapier-Export-ID'));
      if (!row) return new Response(null, {status: 404, headers});
      if (byHash && row.authority) {
        try { await this.assertAuthority({...row.authority}); } catch { return new Response(null, {status: 404, headers}); }
      }
      if (row.expiresAt <= Date.now() || row.owner !== head.capabilityHash) return new Response(null, {status: 410, headers});
      if (!Number.isSafeInteger(row.bytes) || row.bytes < 0 || row.bytes > MAX_EXPORT_BYTES ||
          row.parts !== Math.ceil(row.bytes / CHUNK_CHARS)) throw new Error('export byte limit');
      const bytes = new Uint8Array(row.bytes);
      for (let index = 0; index < row.parts; index++) {
        const part = this.ctx.storage.kv.get('export:' + row.id + ':' + index);
        if (!(part instanceof Uint8Array) || part.length !== Math.min(CHUNK_CHARS, row.bytes - index * CHUNK_CHARS)) throw new Error('export incomplete');
        bytes.set(part, index * CHUNK_CHARS);
      }
      const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), byte => byte.toString(16).padStart(2, '0')).join('');
      if (hash !== row.sha256) throw new Error('export changed');
      await this.assertAuthority(authority);
      return exportedFile(request, headers, row, bytes);
    } catch { return new Response(null, {status: 503, headers}); }
  }

  async writeWords(request) {
    const said = await openWords(editorSecret(this.env), request.headers.get('X-Rapier-Words') || '');
    if (!said || said.expired) return new Response(null, {status: said ? 410 : 404, headers: EXPORT_HEADERS});
    try {
      const {text, filename, docKind, format} = said, renderer = this.env.EXPORT_RENDERER || exportRenderer();
      const file = ['markdown', 'txt'].includes(format) ? await exportFile(this.env, {format, filename, docKind, text, signal: request.signal})
        : await renderer.renderArtifact({source: text, filename, format, docKind, signal: request.signal}).then(({filename: name, mimeType, data}) => ({name, mimeType, bytes: Uint8Array.from(atob(data), char => char.charCodeAt(0))}));
      return file?.bytes ? exportedFile(request, EXPORT_HEADERS, {...file, bytes: file.bytes.byteLength}, file.bytes) : new Response(null, {status: 503, headers: EXPORT_HEADERS});
    } catch { return new Response(null, {status: 503, headers: EXPORT_HEADERS}); }
  }

  async acceptReturn(request) {
    try {
      const head = this.ctx.storage.kv.get('head'), claims = JSON.parse(request.headers.get('X-Rapier-Return'));
      const authority = this.requestAuthority(request);
      if (claims.owner) await this.assertAuthority(authority);
      if (!head && request.method === 'GET') return returnReply({ready: true});
      if (!head || head.expiresAt <= Date.now()) return returnRefused('This return session has expired or was deleted.', 410);
      if (!returnIsOf(claims, head)) return returnRefused('This return address is unknown.', 404);
      const grant = claims.owner && head.returns?.find(row => row.id === claims.id);
      if (grant && (grant.expiresAt <= Date.now() || grant.owner !== head.capabilityHash)) return returnRefused('This return address has expired.', 410);
      if (request.method === 'GET') return returnReply({ready: true});
      if (!this.returnLines.wanted.has(senderOf(claims))) return returnRefused(CANNOT_SEND, 403);
      let name;
      try { name = decodeURIComponent(request.headers.get('X-Rapier-Name') || 'document.md'); } catch { return returnRefused('The document name is not valid URI-encoded text.', 400); }
      if (!name || [...name].length > MAX_FILENAME_CHARS || /[\\/\x00-\x1f\x7f]/.test(name)) return returnRefused(`The document name must be a filename of at most ${MAX_FILENAME_CHARS} characters.`, 400);
      const said = request.headers.get('Content-Length'), room = this.returnRoom(claims), size = /^\d+$/.test(said || '') ? Number(said) : Math.max(room, 0);
      if (size > MAX_TEXT_BYTES) return returnRefused(`The returned document must be at most ${MAX_TEXT_BYTES} bytes.`, 413);
      if (size > room) return returnRefused('The workspace cannot retain this return.', 507);
      if (this.returnLines.coming + size > room) return returnRefused('Another copy is coming in. Send this one again in a moment.', 429);
      let text;
      this.returnLines.coming += size;
      try { text = await readTextBody(request, Math.min(size, MAX_TEXT_BYTES), 'returned document', 'RETURN_TOO_LARGE', true, AbortSignal.any([request.signal, AbortSignal.timeout(RETURN_BODY_MS)])); }
      finally { this.returnLines.coming -= size; }
      const bytes = contentBytes(text);
      if (claims.owner) await this.assertAuthority(authority);
      const now = this.ctx.storage.kv.get('head');
      if (!now || now.capabilityHash !== head.capabilityHash) return returnRefused('This return session has expired or was deleted.', 410);
      if (bytes > this.returnRoom(claims)) return returnRefused('The workspace cannot retain this return.', 507);
      const sender = this.returnLines.arrived(claims, {name, receivedAt: new Date().toISOString(), bytes, chars: text.length, text});
      const [row] = this.returnLines.senders(now, sender), {confirmed: _confirmed, ...receipt} = this.returnLines.facts(row);
      if (this.returnWaiter?.mode === 'message') this.returnWaiter.finish(this.heardReturn(now, row));
      return returnReply({accepted: true, ...receipt});
    } catch (error) {
      if (error?.[PUBLIC_FAILURE] && error.code === 'RETURN_TOO_LARGE') return returnRefused(error.message, 413);
      if (error instanceof TypeError) return returnRefused('The document is not valid UTF-8 text.', 400);
      return returnRefused('The return receipt could not be confirmed. Ask the agent whether it arrived.', 503);
    } finally {
      if (request.body && !request.bodyUsed) await request.body.cancel().catch(() => {});
    }
  }

  returnRoom(claims) {
    const head = this.ctx.storage.kv.get('head');
    return this.maxStateBytes - ['stateBytes', 'contextBytes', 'journalBytes', 'materialBytes', 'exportBytes', 'taskBytes'].reduce((sum, field) => sum + (head[field] || 0), contentBytes(JSON.stringify(head))) -
      this.returnLines.bytes(senderOf(claims));
  }

  asksReturns(input) {
    const head = this.ctx.storage.kv.get('head');
    return !!head && head.ownerKey === input.ownerKey && head.capabilityHash === input.capabilityHash && head.agentAccess !== false && head.expiresAt > Date.now();
  }

  heardReturn(head, row) {
    const rows = this.returnLines.senders(head, row.id);
    if (rows.length > 1) return {outcome: 'refused', reason: 'return_several', hint: HINTS.return_several, returns: rows.map(row => this.returnLines.facts(row))};
    if (row.copy) row.copy.told = true;
    return {outcome: 'ok', returned: this.returnLines.facts(row), ...this.returnHint(row)};
  }
  returnHint(row) { return this.returnLines.several.has(row.id) ? {hint: HINTS.return_several} : {}; }

  listedReturns(head) { return this.returnLines.senders(head).map(row => { const {name, ...listed} = this.returnLines.facts(row); return listed; }); }

  async openReturnLine(request) {
    const claims = JSON.parse(request.headers.get('X-Rapier-Return')), head = this.ctx.storage.kv.get('head');
    let ended = !!head && !returnIsOf(claims, head);
    if (claims.owner) {
      try { await this.assertAuthority(this.requestAuthority(request)); } catch { ended = true; }
      const grant = head?.returns?.find(row => row.id === claims.id);
      if (grant && grant.owner !== head.capabilityHash) ended = true;
      claims.expiresAt = grant?.expiresAt || Date.now() + DAY;
    }
    if (ended) return closedLine(1008, 'return_ended');
    const answer = this.returnLines.accept(claims);
    if (this.returnWaiter?.mode === 'message') void this.returnLines.ask(this.returnLines.senders(head, senderOf(claims)));
    return answer;
  }

  readReturn(head, input, call) {
    const [sender] = input.copy === undefined ? [] : this.returnLines.byStamp(input.copy) || [], rows = this.returnLines.senders(head, sender || input.return_id);
    if (rows.length > 1) return {outcome: 'refused', reason: 'return_several', hint: HINTS.return_several, returns: rows.map(row => this.returnLines.facts(row))};
    const [row] = rows, copy = row?.copy;
    if (!copy) return {outcome: 'refused', reason: 'return_unavailable', hint: NO_RETURN};
    if (input.copy !== undefined && !sender) return {outcome: 'refused', reason: 'return_changed', hint: HINTS.return_changed};
    if (['ref', 'context_handle', 'cursor', 'end'].some(key => input[key] !== undefined)) return { outcome: 'refused', reason: 'return_read_uses_start_and_limit' };
    const start = Math.min(input.start ?? 0, copy.chars), limit = bounded(input.limit, LIMITS.readChars, 256, LIMITS.readChars);
    if (/[\udc00-\udfff]/.test(copy.text.charAt(start)) && /[\ud800-\udbff]/.test(copy.text.charAt(start - 1))) return { outcome: 'refused', reason: 'range_splits_character' };
    let text = copy.text.slice(start, start + limit);
    while (text.length && (/[\ud800-\udbff]/.test(text.at(-1)) || contentBytes(JSON.stringify(text)) > LIMITS.resultBytes - 2000)) text = text.slice(0, -1);
    const end = start + text.length, complete = end === copy.chars;
    copy.told = true; copy.at = Date.now();
    const on = input.copy === undefined ? -1 : copy.reading.indexOf(start);
    if (on >= 0) copy.reading.splice(on, 1);
    if (!complete) copy.reading.push(end);
    if (complete && call) call.wholeReturn = copy.stamp;
    return { outcome: 'ok', ...this.returnLines.facts(row), text, start, end, complete, remaining: copy.chars - end, copy: copy.stamp, ...(start === 0 ? this.returnHint(row) : {}) };
  }

  async waitForReturn(input, signal) {
    const abandoned = () => new Response(null, {status: 499});
    if (signal?.aborted) return abandoned();
    const prepared = await this.exclusive(async () => {
      if (signal?.aborted) return {aborted: true};
      await this.assertAuthority(input);
      const head = this.ctx.storage.kv.get('head'), mode = input.args.wait || 'message';
      const refused = reason => ({ value: { outcome: 'refused', reason } });
      if (!this.asksReturns(input)) return refused('return_unavailable');
      const key = resolveCaller({ actor: 'agent', principal: remotePrincipal(input), requestId: input.operationId }, { transport: 'mcp' }).invocationKey;
      if (this.readJournal().some(row => row.key === key || row.spent?.some(([heldKey]) => heldKey === key))) return { value: null };
      if (this.returnWaiter) return refused('wait_already_pending');
      if (mode === 'selection' && input.args.after_return_id !== undefined) return refused('return_cursor_needs_message_mode');
      const after = input.args.after_return_id, senders = mode === 'message' ? this.returnLines.senders(head) : [], latest = senders.findLast(row => row.copy);
      if (after && !/^return_[a-f0-9]{32}$/.test(after)) return refused('return_unavailable');
      const several = senders.find(row => senders.some(other => other !== row && other.id === row.id) && !senders.some(other => other.id === row.id && [other.id, other.sender].includes(after)));
      if (several) return { value: this.heardReturn(head, several) };
      if (latest && !(latest.copy.told && [latest.id, latest.sender].includes(after))) return { value: this.heardReturn(head, latest) };
      if (mode === 'message' && head.humanMessages?.length) {
        const words = head.humanMessages;
        const dropped = head.humanMessagesDropped || 0;
        const state = this.readState(head);
        const writeDay = this.recordHeadRows(head, 1);
        head.humanMessages = []; delete head.humanMessagesDropped; head.version++;
        this.storageTouched = true; this.ctx.storage.kv.put('head', head);
        await this.reportRows(writeDay, 1);
        return { value: {
          outcome: 'message',
          text: words.map(row => row.text).join('\n'),
          count: words.length,
          messages: words.map(row => deliverHumanMessage(row, state)),
          truncated: words.some(row => row.truncated === true),
          ...(dropped ? {dropped} : {}),
        } };
      }
      const now = Date.now(), present = head.collaboration?.presence?.active && head.collaboration.presence.expiresAt > now;
      const returnOpen = senders.length > 0 || (head.returns || []).some(row => row.expiresAt > now);
      if (!present && (mode === 'selection' || !returnOpen)) return refused('editor_unavailable');
      const waiter = createRequestWait({signal, timeoutMs: input.task ? Math.max(0, input.task.deadline - Date.now()) : waitTimeout(input.args.timeout_ms, input.waitBound),
        onFinish: settled => { if (this.returnWaiter === settled) this.returnWaiter = null; }});
      waiter.mode = mode;
      waiter.capabilityHash = input.capabilityHash;
      if (mode === 'message') {
        const askDay = this.recordHeadRows(head, 1);
        waiter.askId = mintId('ask_');
        head.askIntent = {id: waiter.askId, question: typeof input.args.question === 'string' ? input.args.question.slice(0, 500) : ''};
        head.version++; this.storageTouched = true; this.ctx.storage.kv.put('head', head);
        await this.reportRows(askDay, 1);
        const askId = waiter.askId;
        const settle = result => void this.exclusive(async () => {
          const current = this.ctx.storage.kv.get('head');
          if (current?.askIntent?.id !== askId) return;
          if (result?.kind === 'timeout') current.askIntent = {...current.askIntent, keptUntil: Date.now() + ASK_KEPT_MS};
          else delete current.askIntent;
          const settleDay = this.recordHeadRows(current, 1, {allowOverDocBudget: true});
          current.version++; this.storageTouched = true; this.ctx.storage.kv.put('head', current);
          await this.reportRows(settleDay, 1);
        });
        waiter.promise.then(settle, () => settle(null));
        void this.returnLines.ask(senders.filter(row => !row.fresh), {signal, timeoutMs: Math.max(RETURN_WAIT_MS, waitTimeout(input.args.timeout_ms, input.waitBound))});
      }
      waiter.operationId = input.operationId;
      waiter.caller = {...resolveCaller({actor: 'agent', principal: remotePrincipal(input),
        requestId: input.operationId}, {transport: 'mcp'}), agent: input.args.agent};
      this.returnWaiter = waiter;
      return {promise: waiter.promise};
    });
    const result = prepared.promise ? await prepared.promise : {kind: 'value', value: prepared.value};
    if (prepared.aborted || signal?.aborted || result.kind === 'aborted') return abandoned();
    const value = result.kind === 'timeout' ? {outcome: 'timeout', reason: 'wait_timed_out',
      ...((input.args.wait || 'message') === 'message' ? {status: 'awaiting_reply', next: 'The question stays shown in the editor. The person\'s reply arrives in messages on your next read.'} : {})} : result.value;
    return this.exclusive(async () => signal?.aborted ? abandoned() : json(await this.operate(input, value)));
  }

  async exportFromPage(input, signal) {
    const format = input.args?.format ?? 'markdown', to = input.args?.to;
    const notesSync = to === 'sync' && this.env.ACCESS_PROFILE !== true;
    if (input.operation !== 'export' || input.page || input.task || !notesSync && (format === 'pdf' || to !== undefined && to !== 'file')) return null;
    this.relay.rehydrate();
    const head = this.ctx.storage.kv.get('head');
    if (!head?.custody) return null;
    try { await this.assertAuthority(input); } catch { return null; }
    if (head.agentAccess === false || head.ownerKey !== input.ownerKey || head.capabilityHash !== input.capabilityHash || head.expiresAt <= Date.now()) return null;
    if (notesSync) {
      const grantId = await this.resolveNotesGrantId(input, head);
      if (!grantId) return await this.exclusive(async () => json(await this.operate(input)));
    }
    const source = await this.relay.source(head, signal);
    if (!source) return this.relay.holder(this.ctx.storage.kv.get('head')) ? null
      : json(operationEnvelope('export', {outcome: 'refused', reason: 'page_closed', hint: this.relay.closedHint()}, head, {notesVersions: true}));
    if (notesSync) {
      const override = {
        state: createState({documentId: head.documentId, revision: source.revision, filename: source.filename || head.filename, text: source.text, docKind: source.docKind || head.docKind}),
        journal: [],
      };
      return await this.exclusive(() => this.withCheckpoint(override, async () => json(await this.operate(input))));
    }
    if (input.args.revision !== undefined && String(input.args.revision) !== String(source.revision))
      return json(operationEnvelope('export', {outcome: 'refused', reason: 'revision_changed', revision: source.revision,
        hint: 'The document is now at revision ' + source.revision + ', so call export again without revision, or read it first.'}, head));
    const made = await this.runClosedCheckpointSurface(input, {...source, at: Date.now()}, head, 'export', 'page');
    const {reason} = (await made.clone().json())?.structuredContent || {};
    return reason === 'editor_unavailable' && this.relay.holder(this.ctx.storage.kv.get('head')) ? null : made;
  }

  async withCheckpoint(override, run) {
    const prev = this._checkpointOverride;
    this._checkpointOverride = override;
    try { return await run(); }
    finally { this._checkpointOverride = prev; }
  }

  async runClosedCheckpointSurface(input, checkpoint, head, kind, origin = 'checkpoint') {
    const baseState = head?.parts ? this.readState(head)
      : createState({documentId: head.documentId, revision: checkpoint.revision, filename: checkpoint.filename || head.filename, text: checkpoint.text, docKind: checkpoint.docKind || head.docKind});
    const override = {
      state: {...structuredClone(baseState), filename: checkpoint.filename || head.filename, text: checkpoint.text, revision: checkpoint.revision},
      journal: [],
    };
    let response;
    if (kind === 'visual') response = await this.requestSurface(input, input.signal, 'visual', override);
    else if (['docx', 'page'].includes(input.args?.format)) response = await this.requestSurface(input, input.signal, 'export', override);
    else if (input.args?.format === 'pdf') return json(operationEnvelope('export', {outcome: 'refused', reason: 'editor_unavailable'}, head, {notesVersions: true}));
    else response = await this.exclusive(() => this.withCheckpoint(override, async () => json(await this.operate(input))));
    const payload = await response.json();
    if (payload?.structuredContent && typeof payload.structuredContent === 'object') {
      payload.structuredContent.source = origin;
      if (origin === 'checkpoint') payload.structuredContent.checkpointAt = new Date(checkpoint.at).toISOString();
    }
    return json(payload);
  }

  inspectVisual(input, signal) { return this.requestSurface(input, signal, 'visual'); }
  exportDocument(input, signal) { return this.requestSurface(input, signal, 'export'); }

  pagePresence(head = this.ctx.storage.kv.get('head')) {
    const held = this.leased, presence = (held && this.cachedState === held.state && JSON.stringify(head) === held.stored
      ? held.collaboration : head?.collaboration)?.presence;
    return presence?.active && presence.expiresAt > Date.now() ? presence : null;
  }

  async endWithPage(capture, signal) {
    for (let there; there = this.pagePresence();) try { await this.changes.next(Math.min(there.expiresAt - Date.now(), 2 ** 31 - 1), signal); } catch { return; }
    if (!this.ctx.storage.kv.get('head')?.exportOwner) capture.wait.finish({...capture.request, outcome: 'refused', reason: 'editor_unavailable', exportStage: 'editor'});
  }

  async firstReport(input, signal) {
    const started = Date.now();
    for (;;) {
      const head = this.ctx.storage.kv.get('head'), now = Date.now();
      if (!head || signal?.aborted || head.expiresAt <= now) return;
      if (this.pagePresence(head)) return;
      const appsCaller = input.appsCall === true && !input.page && !input.editorAuthorized && head.agentAccess !== false &&
        head.ownerKey === input.ownerKey && head.capabilityHash === input.capabilityHash;
      const shownAt = Math.max(head.appsOpen === true && Number.isSafeInteger(head.createdAt) ? head.createdAt : 0,
        Number.isSafeInteger(head.appsShownAt) ? head.appsShownAt : 0);
      const deadline = Math.max(head.pairedAt ? Math.min(started + FIRST_REPORT_WAIT_MS, head.pairedAt + FIRST_REPORT_WINDOW_MS) : 0,
        appsCaller && shownAt > 0 && shownAt <= now ? Math.min(started + APPS_FIRST_REPORT_WAIT_MS, shownAt + APPS_FIRST_REPORT_WINDOW_MS) : 0);
      const left = Math.min(deadline, input.requestExpiresAt ?? Infinity, input.task?.deadline ?? Infinity) - now;
      if (left <= 0) return;
      try { await this.changes.next(left, signal); } catch { return; }
    }
  }

  materialCaller(input) {
    const actor = input.humanTool === true ? 'human' : 'agent';
    return {...resolveCaller({actor, principal: actor === 'human' ? 'remote:' + input.capabilityHash : remotePrincipal(input),
      ...(actor === 'human' ? {session: 'editor'} : {}), requestId: input.operationId}, {transport: 'mcp'}), agent: input.args.agent};
  }

  async requestMaterials(input, signal) {
    if (signal?.aborted) return new Response(null, {status: 499});
    const writing = ['edit', 'undo'].includes(input.operation);
    const until = Math.min(Date.now() + (input.holdBound ?? MATERIAL_RETRY_WAIT_MS), Number.isSafeInteger(input.requestExpiresAt) ? input.requestExpiresAt : Infinity);
    for (;;) {
      if (writing) await this.resumeMaterial();
      const step = await this.exclusive(async () => {
        if (signal?.aborted) return {abandoned: true};
        const timeoutMs = writing ? await this.materialRetryWait(input, until) : 0;
        if (!timeoutMs) return {result: await this.advanceMaterial(input)};
        const wait = createRequestWait({signal, timeoutMs, onFinish: settled => this.materialRetries.delete(settled)});
        this.materialRetries.add(wait);
        return {wait};
      });
      if (step.abandoned) return new Response(null, {status: 499});
      if (step.result) return json(await this.drawingPreviews(input, signal, step.result));
      if ((await step.wait.promise).kind === 'aborted') return new Response(null, {status: 499});
    }
  }

  async drawingPreviews(input, signal, result) {
    const value = result.structuredContent;
    if (input.operation !== 'edit' || !(['applied', 'rebased'].includes(value?.outcome) || value?.page_behind) || !value.previews?.length) return result;
    let recalled = false;
    try { if (!signal?.aborted) recalled = await this.relay.recall(); } catch {   }
    if (!recalled) return {...result, structuredContent: {...value,
      previews: value.previews.map(row => ({block: row.block, outcome: 'unavailable', reason: signal?.aborted ? 'cancelled' : 'editor_not_present'}))}};
    const previews = [], content = [];
    const chars = Math.min(DRAWING_PREVIEW_CHARS, Math.floor(DRAWING_PREVIEW_TOTAL_CHARS / value.previews.length));
    for (const target of value.previews) {
      try {
        const read = {...input, operation: 'read', args: {as: 'image', block: target.block, ...(input.args.agent ? {agent: input.args.agent} : {})},
          operationId: crypto.randomUUID(), peek: true, visualPreview: {...target, chars}};
        delete read.task;
        const response = await this.requestSurface(read, signal, 'visual');
        const observed = response.status === 499 ? {structuredContent: {reason: 'cancelled'}} : await response.json();
        const observation = observed.structuredContent;
        const image = observed.content?.find(row => row.type === 'image');
        if (observation?.outcome === 'ok' && image) {
          previews.push({block: target.block, outcome: 'ok', observation: observation.observation});
          content.push(image);
        } else previews.push({block: target.block, outcome: 'unavailable', reason: observation?.reason || 'visual_render_unavailable'});
      } catch (error) {
        previews.push({block: target.block, outcome: 'unavailable', reason: signal?.aborted ? 'cancelled' : 'visual_render_unavailable'});
      }
    }
    await this.assertAuthority(input);
    return {...result, structuredContent: {...value, previews}, content: [...result.content, ...content]};
  }

  async materialRetryWait(input, until) {
    const stored = this.readMaterial(), head = this.ctx.storage.kv.get('head'), now = Date.now();
    if (input.operationId === undefined || !stored || !head || stored.key !== this.materialCaller(input).invocationKey ||
        this.requestStopped(stored.input) || head.materialIntent?.status !== 'pending' ||
        stored.results.some(([job]) => job === stored.request.job)) return 0;
    const presence = head.collaboration?.presence;
    if (!presence?.active || !(presence.expiresAt > now)) return 0;
    if (stored.argumentsHash !== await digest(canonicalJson({operation: input.operation, args: input.args}))) return 0;
    return Math.max(0, Math.min(until, head.materialIntent.expiresAt, presence.expiresAt) - now);
  }

  wakeMaterialRetries() {
    for (const wait of [...this.materialRetries]) wait.finish(null);
  }

  async advanceMaterial(input, stored = this.readMaterial()) {
    const caller = this.materialCaller(input), key = caller.invocationKey;
    if (stored?.key === key && this.requestStopped(stored.input)) {
      await this.retireMaterial(stored, 'cancelled');
      return this.operate(input);
    }
    const argumentsHash = await digest(canonicalJson({operation: input.operation, args: input.args}));
    if (stored && stored.key === key && stored.argumentsHash !== argumentsHash) return this.operate(input);
    if (stored && stored.key === key) {
      const head = this.ctx.storage.kv.get('head');
      if (head.materialIntent?.status === 'pending' && head.materialIntent.expiresAt > Date.now() &&
          !stored.results.some(([job]) => job === stored.request.job)) return this.operate(input);
    }
    const own = stored?.key === key ? stored : null;
    const work = {key, argumentsHash, caller, input: own?.input || Object.fromEntries([
      'operation', 'args', 'ownerKey', 'capabilityHash', 'connectionKey', 'oauthGrant', 'operationId', 'hostAgent', 'hostGiven',
      'humanTool', 'editorAuthorized', 'page', 'requestKey', 'requestExpiresAt', ...(this.env.ACCESS_PROFILE === true ? ['access'] : [])].filter(field => input[field] !== undefined).map(field => [field,
        input[field]])),
      record: own, results: new Map(own?.results || []), acks: own?.acks || [], request: null,
      binding: own?.binding || null, presentationBinding: own ? own.presentationBinding : undefined, resumeId: own?.id || null,
      failure: stored && !own ? 'material_busy' : null};
    if (own) {
      const intent = this.ctx.storage.kv.get('head')?.materialIntent;
      if (!intent || intent.status === 'refused') work.failure = intent?.reason || 'document_changed';
      else if (intent.expiresAt <= Date.now() && !work.results.has(own.request.job)) work.failure = 'material_request_expired';
    }
    try {
      const execution = {...work.input};
      if (input.signal) Object.defineProperty(execution, 'signal', {value: input.signal});
      const result = await this.operate(execution, undefined, undefined, undefined, input.signal, work);
      if (own && result.structuredContent?.pending?.requirements?.kind !== 'material' && this.readMaterial()?.key === key) {
        const head = this.ctx.storage.kv.get('head');
        if (head) await this.retireMaterial(stored, head.agentAccess === false ? 'agent_access_disconnected'
          : result.structuredContent?.reason || 'document_changed');
      }
      return result;
    } catch (error) {
      this.cachedState = null; this.cachedJournal = null; this.writtenChunks.clear();
      if (own && error?.code === 'OAUTH_AUTHORITY_REVOKED') {
        const head = this.ctx.storage.kv.get('head');
        if (head) await this.retireMaterial(stored, 'oauth_authority_revoked');
      }
      if (own && error?.code === 'WORKSPACE_STATE_LIMIT') {
        await this.retireMaterial(stored, 'workspace_state_limit');
        return this.operate(input);
      }
      throw error;
    }
  }

  async retireMaterial(record, reason) {
    const head = this.ctx.storage.kv.get('head');
    if (!head || this.readMaterial(head)?.key !== record.key) return;
    const journal = this.readJournal(), row = journal.find(row => row.key === record.key && row.output?.pending?.requestId === record.id);
    if (row) {
      const {pending, ...output} = row.output;
      row.output = {...output, outcome: 'refused', reason,
        ...(output.receipt ? {receipt: {...output.receipt, state: 'unavailable', presentation: 'unavailable'}} : {})};
    }
    head.materialIntent = null; head.materialOwner = null; head.materialReceipts = record.acks;
    head.materialEnded = {reason, operation: record.input.operation, at: Date.now()}; head.version++;
    await this.persist(head, this.readState(head), journal, false, null, null);
  }

  async resumeMaterial() {
    return this.exclusive(async () => {
      const stored = this.readMaterial(), head = this.ctx.storage.kv.get('head');
      if (!stored || head.materialIntent?.status === 'pending' && head.materialIntent.expiresAt > Date.now()) return;
      try { return await this.advanceMaterial(stored.input, stored); }
      catch (error) { if (error?.code !== 'OAUTH_AUTHORITY_REVOKED') throw error; }
    });
  }

  calledBy(input) {
    const head = this.ctx.storage.kv.get('head'), called = nameForCall({given: input.args?.agent, handshake: input.hostAgent, held: head?.agentNames});
    if (head && called.held !== head.agentNames && Object.keys(called.held).length) this.ctx.storage.kv.put('head', {...head, agentNames: called.held});
    return shownAs(input, called.held);
  }

  async stampFault(stamp) {
    const head = this.ctx.storage.kv.get('head'), named = stampNames(stamp);
    if (!head || !named) return null;
    if (named.documentId !== head.documentId) return toolError(failure('STAMP_OTHER_DOCUMENT', 'This stamp is another document\'s, so nothing was changed. Read this document and use the stamp that comes with it.'));
    if (names(stamp) && !await openStamp(editorSecret(this.env), stamp)) return stampBroken();
    if (head.custody || !head.parts) return null;
    const state = this.readState(head);
    let text = state.text, revision = state.revision;
    for (const row of state.journal.toReversed()) {
      if (revision <= named.revision) break;
      if (row.revision !== revision || (text = transformSplices(text, row.splices, true)) === null) return null;
      revision = row.baseRevision;
    }
    if (revision !== named.revision || await stampedCopy(editorSecret(this.env), stamp, text) || await stampedCopy(editorSecret(this.env), stamp, await fileSource(text, head.docKind || 'markdown'))) return null;
    return stampBroken();
  }

  async fileText(input, signal) {
    await this.assertAuthority(input);
    if (this.shutOut(input)) return json({why: AGENTS_OFF}, 410);
    if (!this.ctx.storage.kv.get('head') && await this.live.wanted(undefined, signal) === false) return json({why: PAGE_AWAY_PLAIN}, 503);
    const head = this.ctx.storage.kv.get('head');
    if (!head) return this.agentsOff.inBrowser() ? json({why: IN_BROWSER}, 409) : json({why: LET_GO, gone: true}, 404);
    if (head.capabilityHash !== input.capabilityHash || head.ownerKey !== input.ownerKey || head.agentAccess === false) return json({why: AGENTS_OFF}, 410);
    if (fileComes(head)) return json({why: FILE_COMES}, 409);
    const held = head.custody ? await this.relay.source(head, signal) : await this.exclusive(() => this.readState(this.ctx.storage.kv.get('head')), true);
    if (!held) return json({why: this.agentsOff.inBrowser() ? IN_BROWSER : PAGE_AWAY_PLAIN}, 409);
    const now = this.ctx.storage.kv.get('head');
    if (now.file !== input.hostAgent) this.ctx.storage.kv.put('head', {...now, file: input.hostAgent});
    const text = await fileSource(held.text, head.docKind || held.docKind || 'markdown'), hash = sourceHash(held.text);
    return new Response(text, {headers: {'X-Rapier': await copyStamp(editorSecret(this.env), head.documentId, held.revision, text === held.text ? hash : sourceHash(text), pageSeen(now)),
      ...(text === held.text ? {} : {'X-Rapier-Held': fingerprintOf(hash)})}});
  }

  async takeCopy(input) {
    const back = await handedBack(editorSecret(this.env), input.copyStamp, input.args.text, input.args.filename);
    input.copyText = input.args.text; input.args.text = back.text; input.copyInPart = back.inPart === true;
    const from = !back.proven && (input.file === true || input.carriesAll === true) ? await openStamp(editorSecret(this.env), input.copyStamp) : null;
    if (from) { Object.assign(input.args, {documentId: from.documentId, revision: from.revision + 1}); input.copyPaged = from.paged; input.copyChanged = true; }
    if (!back.proven) return;
    const {paged, ...copy} = back.proven;
    Object.assign(input.args, copy); input.copyPaged = paged;
  }

  async requestSurface(input, signal, kind, override = null) {
    const inTurn = run => this.exclusive(override ? () => this.withCheckpoint(override, run) : run);
    const exporting = kind === 'export', slot = exporting ? 'exportWaiter' : 'visualWaiter', intentKey = kind + 'Intent';
    const expired = exporting ? 'export_expired' : 'visual_capture_expired';
    if (signal?.aborted) return new Response(null, {status: 499});
    if (!(exporting && typeof this.env.EXPORT_RENDERER?.renderArtifact === 'function')) await this.firstReport(input, signal);
    const started = await inTurn(async () => {
      if (signal?.aborted) return {abandoned: true};
      const result = await this.operate(input);
      const pending = result.structuredContent?.pending;
      if (!input.task && !exporting && result.structuredContent?.outcome === 'ok' && result.structuredContent?.representation === 'visual') return {result: envelope({outcome: 'refused', reason: expired, representation: 'visual'})};
      if (result.structuredContent?.outcome !== 'pending' || pending?.kind !== 'surface-fact' || pending.requirements?.kind !== kind) return {result};
      if (this[slot]?.id === pending.requestId && this[slot].capabilityHash === input.capabilityHash) return {result};
      const request = pending.requirements;
      const refuse = (reason, exportStage = 'render') => ({...request, outcome: 'refused', reason, ...(exporting ? {exportStage} : {})});
      const resume = fact => this.operate(input, undefined, {requestId: pending.requestId, fact});
      if (result.structuredContent.replayed && (exporting || !input.task)) {
        if (exporting) await this.retireSurfaceIntent(kind, pending.requestId);
        return {result: await resume(refuse(expired))};
      }
      if (signal?.aborted) return {result: await resume(refuse('cancelled'))};
      if (this[slot]) return {result: await resume(refuse(exporting ? 'export_busy' : 'visual_capture_busy'))};
      const portRenderer = this.env.EXPORT_RENDERER || exportRenderer();
      const hostedExport = exporting && (typeof this.env.EXPORT_RENDERER?.renderArtifact === 'function' ||
        (!result.structuredContent.collaboration?.presence?.active && ['docx', 'page', 'pdf'].includes(request.format) && typeof portRenderer?.renderArtifact === 'function'));
      const hostedVisual = !exporting && !result.structuredContent.collaboration?.presence?.active && typeof portRenderer?.renderVisual === 'function';
      const hosted = hostedExport || hostedVisual;
      if (!hosted && !result.structuredContent.collaboration?.presence?.active) return {result: await resume(refuse(exporting ? 'editor_unavailable' : 'editor_not_present', 'editor'))};
      const now = Date.now(), deadline = Math.min(input.requestExpiresAt || now + REQUEST_LEASE_MS, input.task?.deadline || Infinity);
      const timeoutMs = exporting ? Math.max(0, Math.min(EXPORT_LEASE_MS, deadline - now))
        : input.task ? Math.max(0, input.task.deadline - now) : VIEW_LEASE_MS;
      if (!timeoutMs) return {result: await resume(refuse(expired))};
      const renderControl = new AbortController();
      const wait = createRequestWait({signal, timeoutMs, onFinish: () => renderControl.abort()});
      const capture = {wait, input, id: pending.requestId, request, capabilityHash: input.capabilityHash,
        ...(exporting ? {deadline, expiresAt: now + timeoutMs} : {}),
        operationId: input.operationId,
        caller: {...resolveCaller({actor: 'agent', principal: remotePrincipal(input),
          requestId: input.operationId}, {transport: 'mcp'}), agent: input.args.agent}};
      this[slot] = capture;
      if (hostedExport) {
        const state = this.readState(this.ctx.storage.kv.get('head'));
        return {capture, hosted: {source: typeof request.part?.text === 'string' ? request.part.text : state.text, filename: request.filename, format: request.format, docKind: state.docKind,
          signal: renderControl.signal}};
      }
      if (hostedVisual) {
        const state = this.readState(this.ctx.storage.kv.get('head'));
        return {capture, hostedVisual: {source: state.text, docKind: state.docKind, request, signal: renderControl.signal}};
      }
      try {
        const head = structuredClone(this.ctx.storage.kv.get('head'));
        head[intentKey] = {id: capture.id, ...request, status: 'pending', expiresAt: now + timeoutMs,
          ...(exporting ? {deadline} : {}),
          ...(input.task ? {task: input.task.key} : {})};
        if (input.task) head[kind + 'TaskInput'] = {...input};
        head.version++;
        await this.persist(head, this.readState(head), this.readJournal(), true, null, undefined, input);
      } catch (error) {
        wait.finish(refuse(exporting ? 'export_unavailable' : 'visual_render_unavailable'));
        try { await this.retireSurfaceIntent(kind, capture.id); } catch {}
        if (this[slot] === capture) this[slot] = null;
        throw error;
      }
      if (exporting && this.pagePresence()) void this.endWithPage(capture, renderControl.signal);
      return {capture};
    });
    if (started.abandoned) return new Response(null, {status: 499});
    if (started.result) return json(started.result);
    const {capture} = started;
    if (started.hosted) {
      const portRenderer = this.env.EXPORT_RENDERER || exportRenderer();
      Promise.resolve().then(() => portRenderer.renderArtifact(started.hosted)).then(
        artifact => capture.wait.finish({...capture.request, outcome: 'ok', artifact, exportStage: 'file'}),
        error => capture.wait.finish({...capture.request, outcome: 'refused', reason: signal?.aborted ? 'cancelled'
          : /^[A-Za-z][A-Za-z0-9_]{0,127}$/.test(error?.code || '') ? error.code : 'export_unavailable', exportStage: 'render'}));
    } else if (started.hostedVisual) {
      const portRenderer = this.env.EXPORT_RENDERER || exportRenderer();
      Promise.resolve().then(() => portRenderer.renderVisual(started.hostedVisual)).then(
        fact => capture.wait.finish(fact || {...capture.request, outcome: 'refused', reason: 'editor_not_present'}),
        () => capture.wait.finish({...capture.request, outcome: 'refused', reason: signal?.aborted ? 'cancelled' : 'visual_render_unavailable'}));
    }
    const settled = await capture.wait.promise;
    const fact = settled.kind === 'value' ? settled.value : {...capture.request, outcome: 'refused', reason: settled.kind === 'aborted' ? 'cancelled' : expired};
    return inTurn(async () => {
      try {
        await this.retireSurfaceIntent(kind, capture.id);
        return json(await this.operate(input, undefined, {requestId: capture.id, fact}, undefined, signal));
      } finally {
        if (this[slot] === capture) this[slot] = null;
      }
    });
  }

  async retireSurfaceIntent(kind, id, head = this.ctx.storage.kv.get('head')) {
    const key = kind + 'Intent';
    if (!head?.[key] || head[key].id !== id) return head;
    const next = {...head, [key]: null, ...(kind === 'export' ? {exportOwner: null} : {}),
      ...(head[kind + 'TaskInput'] ? {[kind + 'TaskInput']: null} : {}), version: head.version + 1};
    const today = this.recordHeadRows(next, 1, {allowOverDocBudget: true});
    this.storageTouched = true;
    this.ctx.storage.transactionSync(() => this.ctx.storage.kv.put('head', next));
    await this.ctx.storage.sync();
    await this.reportRows(today, 1);
    return next;
  }

  recoverSurfaceCapture(head, kind) {
    const intent = head[kind + 'Intent'], input = head[kind + 'TaskInput'];
    if (!intent?.task || !input?.task || intent.task !== input.task.key || intent.expiresAt <= Date.now() ||
        intent.revision !== head.revision || input.capabilityHash !== head.capabilityHash) return null;
    const {id, status, expiresAt, deadline, task, ...request} = intent;
    return {id, request, input, expiresAt, deadline, capabilityHash: input.capabilityHash, wait: {finish: () => true}};
  }

  async renewExport(input, capture) {
    if (this.exportWaiter !== capture || !capture.wait.pending)
      return envelope({outcome: 'refused', reason: 'export_expired'}, this.ctx.storage.kv.get('head'));
    const refused = async reason => {
      capture.wait.finish({...capture.request, outcome: 'refused', reason});
      await this.retireSurfaceIntent('export', capture.id);
      return envelope({outcome: 'refused', reason}, this.ctx.storage.kv.get('head'));
    };
    const stopped = () => capture.input.signal?.aborted || this.requestStopped(capture.input);
    const current = () => {
      const head = this.ctx.storage.kv.get('head'), intent = head?.exportIntent;
      return this.exportWaiter === capture && capture.wait.pending && head && head.expiresAt > Date.now() && head.agentAccess !== false &&
        intent?.id === capture.id && intent.status === 'pending' && head.capabilityHash === capture.capabilityHash &&
        input.capabilityHash === capture.capabilityHash && head.ownerKey === capture.input.ownerKey &&
        (!input.page || this.admits(head, input.page)) && head.revision === capture.request.revision &&
        intent.documentId === capture.request.documentId && intent.revision === capture.request.revision &&
        intent.format === capture.request.format && intent.part?.sha256 === capture.request.part?.sha256 &&
        intent.expiresAt > Date.now() && Number.isSafeInteger(intent.deadline) && intent.deadline === capture.deadline &&
        intent.deadline > Date.now() && input.exportEditor?.expiresAt > Date.now() ? {head, intent} : null;
    };
    const answer = (reason, head) => envelope({outcome: 'refused', reason}, head);
    const renewal = ({head, intent}) => {
      const owner = head.exportOwner, fact = input.args.fact;
      if (owner && (owner.id !== capture.id || owner.key !== input.exportEditor?.key)) return 'export_owner_changed';
      if (owner && fact.leaseSequence === owner.sequence && fact.expiresAt === owner.predecessor) return 'retry';
      return fact.leaseSequence === (owner ? owner.sequence + 1 : 0) && fact.expiresAt === intent.expiresAt ? 'next' : 'export_lease_changed';
    };
    if (stopped()) return refused('cancelled');
    let held = current();
    if (!held) return refused('export_expired');
    let decision = renewal(held);
    if (!['retry', 'next'].includes(decision)) return answer(decision, held.head);
    const pageAuthority = {...input};
    try {
      await this.assertAuthority([input, capture.input]);
      if (stopped()) return refused('cancelled');
      held = current();
      if (!held) return refused('export_expired');
      decision = renewal(held);
      if (!['retry', 'next'].includes(decision)) return answer(decision, held.head);
      const {head, intent} = held;
      if (decision === 'next') {
        const expiresAt = Math.min(Date.now() + EXPORT_LEASE_MS, intent.deadline, input.exportEditor.expiresAt, head.expiresAt);
        const next = {...head, exportIntent: {...intent, expiresAt}, exportOwner: {id: capture.id, key: input.exportEditor.key,
          sequence: input.args.fact.leaseSequence, predecessor: input.args.fact.expiresAt}, version: head.version + 1};
        const today = this.recordHeadRows(next, 1);
        this.leasedHead(head);
        this.storageTouched = true;
        this.ctx.storage.transactionSync(() => this.ctx.storage.kv.put('head', next));
        if (this.leased) this.leased.stored = JSON.stringify(next);
        await this.ctx.storage.sync();
        await this.reportRows(today, 1);
      }
      await this.assertAuthority([pageAuthority, capture.input]);
      if (stopped()) return refused('cancelled');
      held = current();
      if (!held) return refused('export_expired');
      if (!capture.wait.renew(held.intent.expiresAt - Date.now())) return refused('export_expired');
      capture.expiresAt = held.intent.expiresAt;
      return envelope({outcome: 'pending', exportId: capture.id, leaseExpiresAt: capture.expiresAt,
        leaseSequence: held.head.exportOwner.sequence, deadline: held.intent.deadline}, held.head);
    } catch (error) {
      if (stopped()) return refused('cancelled');
      if (error?.name === 'AbortError') return answer('cancelled', this.ctx.storage.kv.get('head'));
      if (error?.code === 'OAUTH_AUTHORITY_REVOKED') return refused('oauth_authority_revoked');
      throw error;
    }
  }

  async requestEditor(input, signal) {
    if (signal?.aborted) return new Response(null, {status: 499});
    await this.firstReport(input, signal);
    const started = await this.exclusive(async () => {
      if (signal?.aborted) return {abandoned: true};
      const result = await this.operate(input, undefined, undefined, undefined, signal), pending = result.structuredContent?.pending;
      if (result.structuredContent?.outcome !== 'pending' || pending?.kind !== 'surface-fact' || pending.requirements?.kind !== 'editor') return {result};
      if (this.editorWaiter?.id === pending.requestId && this.editorWaiter.capabilityHash === input.capabilityHash) return {result};
      const request = pending.requirements;
      const refuse = reason => ({kind: 'editor', documentId: request.documentId, revision: request.revision,
        operation: request.operation, receipt: {id: request.id, status: 'unavailable', reason}});
      const resume = fact => this.operate(input, undefined, undefined, {requestId: pending.requestId, fact});
      const head = structuredClone(this.ctx.storage.kv.get('head'));
      const received = head.editorReceipts?.find(row => row.receipt.id === pending.requestId);
      if (received) return {result: await resume(returnedEditorFact(received))};
      if (result.structuredContent.replayed) return {result: await resume(refuse('editor_request_expired'))};
      if (signal?.aborted) return {result: await resume(refuse('cancelled'))};
      const same = row => editorHoldable(request) && row.operation === request.operation && (request.preference ? row.preference === request.preference : row.plugin === request.plugin);
      if (head.editorIntent?.held && !this.editorWaiter) head.editorIntent = null;
      if (head.editorIntent || this.editorWaiter) return {result: await resume(refuse('editor_request_pending'))};
      if (head.heldEditor?.some(same)) head.heldEditor = head.heldEditor.filter(row => !same(row));
      if (!result.structuredContent.collaboration?.presence?.active) {
        if (!editorHoldable(request)) return {result: await resume(refuse('editor_unavailable'))};
        const receipt = {id: request.id, status: 'held', ...(request.preference ? {preference: request.preference, value: request.value} : {action: request.action})};
        head.heldEditor = [...(head.heldEditor || []).filter(row => !same(row)), {...request, authority: this.retainedAuthority(input)}].slice(-EDITOR_LIMITS.receipts);
        retainEditorReceipt(head, request, receipt);
        head.version++;
        await this.persist(head, this.readState(head), this.readJournal(), true, null, undefined, input);
        return {result: await resume({kind: 'editor', documentId: request.documentId, revision: request.revision, operation: request.operation, receipt})};
      }
      const timeoutMs = VIEW_LEASE_MS;
      const wait = createRequestWait({signal, timeoutMs}), capture = {id: request.id, input, request, capabilityHash: input.capabilityHash, wait,
        operationId: input.operationId,
        caller: {...resolveCaller({actor: 'agent', principal: remotePrincipal(input),
          requestId: input.operationId}, {transport: 'mcp'}), agent: input.args.agent}};
      this.editorWaiter = capture;
      try {
        head.editorIntent = {...request, status: 'pending', expiresAt: Date.now() + timeoutMs};
        head.editorAuthority = {id: request.id, ...this.retainedAuthority(input)};
        head.version++;
        await this.persist(head, this.readState(head), this.readJournal(), true, null, undefined, input);
      } catch (error) {
        wait.finish(refuse('editor_unavailable'));
        try {await this.retireEditorIntent(capture.id, undefined, 'editor_unavailable');} catch {}
        if (this.editorWaiter === capture) this.editorWaiter = null;
        throw error;
      }
      return {capture};
    });
    if (started.abandoned) return new Response(null, {status: 499});
    if (started.result) return json(started.result);
    const {capture} = started, settled = await capture.wait.promise;
    const fact = settled.kind === 'value' ? settled.value : {kind: 'editor', documentId: capture.request.documentId,
      revision: capture.request.revision, operation: capture.request.operation,
      receipt: {id: capture.id, status: 'unavailable', reason: settled.kind === 'aborted' ? 'cancelled' : 'editor_request_expired'}};
    return this.exclusive(async () => {
      try {
        if (fact.receipt.status !== 'waiting') await this.retireEditorIntent(capture.id, undefined, fact.receipt.status === 'unavailable' ? fact.receipt.reason : undefined);
        const result = await this.operate(input, undefined, undefined, {requestId: capture.id, fact});
        if (fact.receipt.reason === 'editor_request_expired' && plain(result.structuredContent)) result.structuredContent = {...result.structuredContent, hint: PAGE_LATE};
        return json(result);
      } finally {
        if (this.editorWaiter === capture) this.editorWaiter = null;
      }
    });
  }

  async retireEditorIntent(id, head = this.ctx.storage.kv.get('head'), reason) {
    if (!head?.editorIntent || head.editorIntent.id !== id) return head;
    const request = head.editorIntent, next = {...head, editorIntent: null, version: head.version + 1};
    if (reason && !request.held) retainEditorReceipt(next, request, {id, status: 'unavailable', reason,
      ...(request.preference ? {preference: request.preference} : {action: request.action})});
    const today = this.recordHeadRows(next, 1, {allowOverDocBudget: true});
    this.storageTouched = true;
    this.ctx.storage.transactionSync(() => this.ctx.storage.kv.put('head', next));
    await this.ctx.storage.sync();
    await this.reportRows(today, 1);
    return next;
  }

  async paceWrite(input) {
    if (!PACED_OPERATIONS.has(input.operation)) return null;
    const head = this.ctx.storage.kv.get('head');
    if (head) {
      try { this.preflightWriteBudget(head); }
      catch (budgetErr) { return toolError(budgetErr, head); }
    }
    const now = Date.now(), held = this.pace.check(now), editor = input.editorAuthorized === true;
    if (held) return toolError(failure(held.code, editor ? PACE_WORDS.editor : PACE_WORDS.agent, {retryAfter: held.retryAfter}));
    this.pace.admit(now);
    return null;
  }

  async consumeOAuthBudget(input) {
    const principal = 'oauth:' + input.oauthGrant.ownerId + ':' + input.oauthGrant.connectionId;
    const admission = input.operation === PAIR_BROWSER && await takePairingAttempt(this.env, principal)
      || await takeVerifiedToolBudget(this.env, input.editorAuthorized === true, principal);
    delete input.oauthBudget;
    return admission;
  }

  async notKeptTold(result, input) {
    if (input.page || input.editorAuthorized === true || !['open', 'read', 'edit', 'undo', 'show', 'export'].includes(input.operation) || !plain(result?.structuredContent)) return result;
    const head = this.ctx.storage.kv.get('head');
    if (!head?.notKept || head.agentAccess === false || head.capabilityHash !== input.capabilityHash) return result;
    const {notKept, ...rest} = head;
    this.ctx.storage.kv.put('head', rest);
    await this.agentsOff.told();
    this.relay.forgetNotKept?.();
    const value = result.structuredContent, key = result.isError ? 'hint' : 'message';
    if (value.reason === 'revision_unknown') { result.structuredContent = {...value, not_kept: notKept}; return result; }
    const told = notKeptLine(notKept);
    result.structuredContent = {...value, not_kept: notKept, [key]: told + (typeof value[key] === 'string' ? ' ' + value[key] : '')};
    return result;
  }

  async viewStamped(result) {
    const kept = result?._meta?.rapier?.snapshot;
    if (this.ctx.keepsNothing !== true || typeof kept?.text !== 'string') return result;
    const stamp = await copyStamp(editorSecret(this.env), kept.documentId, kept.revision, sourceHash(kept.text), pageSeen(this.ctx.storage.kv.get('head')));
    return stamp ? {...result, _meta: {...result._meta, rapier: {...result._meta.rapier, snapshot: {...kept, stamp}}}} : result;
  }

  async operate(...call) {
    const answered = await this.viewStamped(await this.notKeptTold(await this.carryOut(...call), call[0])), input = call[0], ahead = !input.page && input.editorAuthorized !== true &&
      ['open', 'read', 'edit', 'undo'].includes(input.operation) && Date.now() - this.aheadAt < VIEW_LEASE_MS && plain(answered?.structuredContent);
    const result = ahead ? {...answered, structuredContent: {...answered.structuredContent, page_ahead: true,
      message: (typeof answered.structuredContent.message === 'string' ? answered.structuredContent.message + ' ' : '') + PAGE_AHEAD}} : answered;
    const value = result?.structuredContent;
    const edited = !this.fencedCreating && ['edit', 'undo'].includes(input.operation) && ['applied', 'rebased'].includes(value?.outcome);
    const newer = input.operation === 'edit' && value?.reason === 'revision_changed' && value.context?.complete === true;
    const opened = input.operation === 'open' && typeof input.args?.text === 'string';
    if (this.ctx.keepsNothing !== true || input.page || result.isError && !newer || !edited && !newer && !opened && (!['open', 'read'].includes(input.operation) || typeof value?.text !== 'string')) return result;
    const head = this.ctx.storage.kv.get('head');
    const state = head?.parts ? this.readState(head) : null;
    const sent = opened && Boolean(state && (state.text === input.args.text || await storedText(input.args.text, state.filename) === state.text));
    const shown = newer ? value.context : value;
    const proves = state && state.revision === value.revision && (edited || sent || typeof shown?.text === 'string' && (state.text === shown.text ||
      shown.complete === true && await storedText(shown.text, state.filename) === state.text));
    if (input.handBack === true && typeof value.text === 'string' && (value.text === input.copyText || state?.text === input.copyText))
      for (const key of ['text', 'complete', 'next', 'next_cursor', 'structure', 'line', 'column', 'end_line', 'end_column']) delete value[key];
    const stamp = proves
      ? await copyStamp(editorSecret(this.env), state.documentId, state.revision, sourceHash(state.text), pageSeen(head)) : null;
    if (!stamp) return result;
    const alone = edited && !(head.custody && this.relay.holder(head)); let text = state.text;
    if (alone && /<!-- *(?:rapier-block:|md-comments:v1 |rapier-word:v[12])|data:image\/svg\+xml/i.test(text)) {
      const view = await createKernel({state: {...state, journal: [], handles: {}, cursors: {}, refs: {}}, host: {retainHistory: true, liveSession: true}, clock: Date.now, mintId})
        .invoke('read', {limit: 32768}, {actor: 'agent', principal: 'copy', transport: 'mcp'});
      if (view.outcome === 'ok' && view.complete === true && await storedText(view.text, state.filename) === text) text = view.text; else if (/<!-- *rapier-word:v[12]/i.test(text)) text = null;
    }
    const whole = !alone ? null : input.file === true ? {} : head.file === (input.hostAgent || '') && input.appsCall !== true ? {message: EDIT_FILE} : text !== null && text.length <= EDIT_WHOLE_CHARS ? {text, complete: true, message: EDIT_WHOLE} : {message: EDIT_PART};
    const now = Date.now(), presence = head.collaboration?.presence;
    const away = !(presence?.active && presence.expiresAt > now || now - this.pageAt < VIEW_LEASE_MS);
    const behind = whole && pageSeen(head) ? {...(away ? {outcome: 'pending', reason: 'page_away'} : {}), page_behind: true,
      message: [whole.message, away ? PAGE_NOT_OPEN : PAGE_BEHIND].filter(Boolean).join(' ')} : whole?.complete ? {message: whole.message + ' ' + COPY_IS_ALL} : null;
    if (behind) await this.agentsOff.owe(state.revision);
    const message = [value.message, (behind || whole)?.message].filter(row => typeof row === 'string').join(' ');
    result.structuredContent = {...value, stamp, ...(whole ? {...whole, ...behind, ...(message ? {message} : {})} : {})};
    return result;
  }

  agentsOut(input) { return toolError(failure('DOCUMENT_UNAVAILABLE', AGENTS_OFF + (this.agentsOff.row()?.edited === input.capabilityHash ? DISCONNECTED_AFTER_EDIT : ''))); }

  shutOut(input) {
    const row = this.agentsOff.row(), head = this.ctx.storage.kv.get('head'), here = !!head;
    if (head?.agentAccess === false && !input.page && input.editorAuthorized !== true && input.create !== true) return this.agentsOut(input);
    if (!row) return null;
    if (!input.page && input.editorAuthorized !== true) this.agentsOff.heard(input.capabilityHash);
    if (!input.page) return !here && this.agentsOff.shuts(input.capabilityHash, input.editorAuthorized === true) ? this.agentsOut(input) : null;
    if (!here && this.agentsOff.before(input.page)) return toolError(failure('PAIRING_REQUIRED', NOT_PAIRED));
    const {identity} = plain(input.args) ? input.args : {};
    if (plain(identity) && this.agentsOff.shuts(identity.capabilityHash, true)) { identity.capabilityHash = row.key; if (!here) input.capabilityHash = row.key; }
    return null;
  }

  copyOver(head, state, args, handBack = false) {
    const numbered = args.documentId === state.documentId && Number.isSafeInteger(args.revision);
    const provenOverUnproven = head.unproven === true && state.revision === 0 &&
      typeof args.documentId === 'string' && Number.isSafeInteger(args.revision) && args.revision >= 0;
    const later = provenOverUnproven ||
      !(head.overAgent && (handBack || typeof head.lineOf === 'string' && typeof args.line === 'string' && args.line !== head.line && args.line !== head.lineOf)) &&
      (head.adopted === true || Number.isSafeInteger(head.restoredRevision) && head.restoredRevision === state.revision) && numbered && args.revision > state.revision;
    const foreign = !handBack && head.lineFrom === 'agent' && typeof args.line === 'string' && args.line !== head.line &&
      (head.unproven === true || numbered && args.revision > head.lineBase) && !state.journal.some(row => row.actor !== 'agent');
    return {later, foreign};
  }

  async carryOut(input, waitResult, observation, editor, signal = input.signal, material) {
    if (input.create !== true) await this.assertAuthority(input, {remembered: true});
    if (input.oauthBudget === true) {
      const admission = await this.consumeOAuthBudget(input);
      if (admission) return {toolAdmission: admission};
    }
    await prepareDoorLetters();
    const shut = this.shutOut(input);
    if (shut) return shut;
    const { operation, args, capabilityHash, ownerKey } = input;
    try { if (this.ctx.storage) this.ctx.storage.operation = operation; } catch {}
    let head = this.leasedHead(structuredClone(this.ctx.storage.kv.get('head')));
    if (input.page && !head && this.ctx.keepsNothing === true) {
      if (operation !== 'document.restore') return toolError(failure('DOCUMENT_UNAVAILABLE', DOCUMENT_UNAVAILABLE_RECOVERY));
    } else if (input.page) {
      const replaying = operation === ROTATE && this.replaysPageRotation(head, input.page, input.page.rotationRetry);
      if (!head || head.expiresAt <= Date.now() || !this.admits(head, input.page) && !replaying ||
          operation === ROTATE && input.page.rotationEpoch !== (replaying ? head.rotation.pageEpoch : head.pairEpoch || 0))
        return toolError(failure('PAIRING_REQUIRED', NOT_PAIRED));
    }
    if (head && head.ownerKey !== ownerKey) return toolError(failure('DOCUMENT_UNAVAILABLE', DOCUMENT_UNAVAILABLE_RECOVERY));
    if (head && head.expiresAt <= Date.now()) {
      await this.recordOwnerDocument('expire', head, head.filename, head.expiresAt);
      this.cachedState = null;
      this.cachedJournal = null;
      this.writtenChunks.clear();
      await this.ctx.storage.deleteAll();
      this.live.reset(); this.live.expire(null);
      head = undefined;
    }
    if (head?.bearer && /^[a-f0-9]{64}$/.test(input.keeper || '')) this.noteKeeper(head, input.keeper);
    if (operation === 'document.sync' && args?.saved !== undefined) {
      const {file_id: fileId, revision: savedRevision} = plain(args.saved) ? args.saved : {};
      if (input.editorAuthorized === true && head && (input.page || head.capabilityHash === capabilityHash) &&
          SAVED_FILE_ID.test(fileId || '') && Number.isSafeInteger(savedRevision) && savedRevision >= 0)
        this.noteSavedCopy(head, fileId, savedRevision);
      delete args.saved;
    }
    const handBack = operation === 'open' && input.handBack === true;
    const closedCustody = !!head?.custody && !this.relay.holder(head);
    const knownClosedRev = closedCustody ? Math.max(head.custody.since || 0, this.relay.memory?.rev ?? 0, head.revision || 0) : 0;
    const provenOverClosed = closedCustody && typeof args.documentId === 'string' && args.documentId === head.documentId &&
      Number.isSafeInteger(args.revision) && (this.relay.letGo() || args.revision >= knownClosedRev &&
      (typeof args.line !== 'string' || typeof head.line !== 'string' || args.line === head.line));
    const comesBackOver = state => !input.behind && this.copyOver(head, state, args, handBack).later;
    if (handBack && head && (head.capabilityHash !== capabilityHash || (closedCustody ? !provenOverClosed : !comesBackOver(this.readState(head))))) {
      if (!input.page && head.capabilityHash !== capabilityHash) return this.agentsOut(input);
      if (closedCustody) return operationEnvelope('open', {outcome: 'refused', reason: 'page_closed', hint: this.relay.closedHint()}, head, {notesVersions: true});
      const state = this.readState(head);
      if (input.copyPaged) head.pageSeen = true;
      if (head.agentAccess === false) return this.agentsOut(input);
      const ignored = state.text !== args.text ? ['text', 'filename'].filter(key => Object.hasOwn(args, key)) : null;
      const kernel = createKernel({ state, host: {retainHistory: true, liveSession: true}, clock: Date.now, mintId, invocationJournal: this.readJournal() });
      const observation = await initialObservation(kernel, input);
      const collaboration = kernel.collaboration();
      head = this.describe(state, head, head.version, collaboration);
      await this.persist(head, kernel.snapshot(), kernel.invocationJournal({readonly: true}), false, null, undefined, input);
      return envelope({...observation, outcome: observation.outcome === 'ok' ? 'resumed' : observation.outcome, created: false, resumed: true,
        ...(ignored ? {ignored, hint: heldOtherText(ignored)} : {})}, head, { snapshot: snapshot(state, collaboration) });
    }
    if (operation === 'document.restore' || handBack) {
      if (!handBack && input.editorAuthorized !== true) return toolError(failure('HUMAN_AUTHORITY_REQUIRED', "This is the editor's own operation. Open the editor to make this decision."));
      if (handBack && input.copyInPart === true) return toolError(failure('COPY_IN_PART', COPY_IN_PART));
      let priorMeta = null, notKept = null, overAgent = false;
      if (head) {
        if (!input.page && head.capabilityHash !== capabilityHash) return this.agentsOut(input);
        if (closedCustody) {
          if (!provenOverClosed) return envelope({outcome: 'held', restored: false}, head);
        } else {
          const state = this.readState(head);
          const {foreign} = this.copyOver(head, state, args, handBack);
          if (!comesBackOver(state) && !foreign) {
            if (unnamed(head) && args.documentId === state.documentId && _rapierValidMetadata({filename: args.filename, docKind: state.docKind})) {
              state.filename = args.filename;
              head = this.describe(state, head, head.version + 1, head.collaboration);
              await this.persist(head, state, this.readJournal(), false, null, undefined, input);
            }
            return envelope({outcome: 'held', restored: false}, head, {snapshot: snapshot(state, head.collaboration)});
          }
          if (foreign) {
            overAgent = true;
            const changes = state.journal.filter(row => row.actor === 'agent' && row.splices?.length).length + (head.cameChanged ? 1 : 0);
            if (changes) notKept = {changes};
          }
        }
        priorMeta = {
          ...(head.liveGrants ? {liveGrants: head.liveGrants} : {}),
          pairEpoch: head.pairEpoch || 0,
          ...(head.pairedAt ? {pairedAt: head.pairedAt} : {}),
          ...(pageSeen(head) ? {pageSeen: true} : {}),
          ...(head.liveStopped ? {liveStopped: true} : {}), ...(head.agentAccess === false ? {agentAccess: false} : {}),
          ...(head.rotations ? {rotations: head.rotations} : {}),
          ...(head.notesGrantId ? {notesGrantId: head.notesGrantId, notesGrantHad: true} : head.notesGrantHad ? {notesGrantHad: true} : {}),
          ...(head.syncedNote ? {syncedNote: head.syncedNote} : {}),
          ...(head.objectAddress ? {objectAddress: head.objectAddress} : {}),
        };
        this.cachedState = null;
        this.cachedJournal = null;
        this.writtenChunks.clear();
        const waiting = [...this.ctx.storage.kv.list({prefix: 'pair'})];
        await this.ctx.storage.deleteAll();
        for (const [key, row] of waiting) this.ctx.storage.kv.put(key, row);
        this.live.reset(); this.live.expire(null, true);
        head = undefined;
      }
      else if (!handBack) notKept = this.agentsOff.missed(args.revision);
      const kept = input.page ? args.identity : null, decided = this.agentsOff.row();
      if (input.page && !(plain(kept) && /^rpr_[A-Za-z0-9_-]{22}$/.test(kept.prefix || '') && /^[a-f0-9]{64}$/.test(kept.capabilityHash || '') &&
          /^[a-f0-9]{64}$/.test(kept.ownerKey || '') && (input.page.ownerKey === undefined || input.page.ownerKey === kept.ownerKey)))
        return toolError(failure('DOCUMENT_UNAVAILABLE', DOCUMENT_UNAVAILABLE_RECOVERY));
      if (this.ctx.keepsNothing !== true || !input.page && typeof input.prefix !== 'string') return toolError(failure('DOCUMENT_UNAVAILABLE', DOCUMENT_UNAVAILABLE_RECOVERY));
      const invalid = admissibleText(args.text ?? '');
      if (invalid) throw failure('INVALID_DOCUMENT_INPUT', HINTS[invalid] || invalid);
      const stamped = handBack && typeof args.documentId === 'string', carried = input.carriesAll === true && input.copyChanged === true;
      const unsigned = handBack && (!stamped || input.copyChanged) ? signedRefusal('', args.text ?? '') : null;
      if (unsigned) return toolError(failure(unsigned.reason, HINTS.signature_copy));
      if (handBack && !stamped) {
        const budget = plain(input.createBudget) ? await takeCreateBudget(this.env, {...input.createBudget, anonymous: input.bearer === true}) : 'no-binding';
        if (budget !== 'ok') return toolError(failure(budget === 'exceeded-day' || budget === 'exceeded' ? 'CREATE_BUDGET_EXCEEDED' : 'WORKSPACE_UNAVAILABLE',
          budget === 'exceeded-day' ? 'The creation budget is full for today, and a copy handed back without its stamp counts as a new one. Send the stamp that came with your copy as revision and it is not counted.'
            : budget === 'exceeded' ? 'No more new documents can be made for now, and a copy handed back without its stamp counts as a new one. Send the stamp that came with your copy as revision and it is not counted.'
              : 'The creation budget did not admit this hand-back. Retry later.'));
      }
      let state;
      try { state = createState(handBack && !stamped ? {documentId: crypto.randomUUID(), revision: 0, filename: args.filename ?? 'Untitled.md', text: args.text, docKind: args.docKind}
        : {documentId: args.documentId, revision: args.revision, filename: args.filename, text: args.text, docKind: args.docKind}); }
      catch (error) { return toolError(failure('INVALID_DOCUMENT_INPUT', String(error?.message || 'The editor copy is not a document.').slice(0, 200))); }
      const kernel = createKernel({state, host: {retainHistory: true, liveSession: true}, clock: Date.now, mintId});
      const collaboration = kernel.collaboration(), restored = kernel.snapshot();
      const lineVersion = Date.now(), line = mintId('line_');
      head = this.describe(restored, {stateFormat: WORKSPACE_STATE_FORMAT, ...(priorMeta || {}), ...(kept
        ? {ownerKey: kept.ownerKey, capabilityHash: kept.capabilityHash, ...(kept.bearer === true ? {bearer: true} : {}), prefix: kept.prefix, ...(this.objectAddress ? {objectAddress: this.objectAddress} : {}), pairEpoch: input.page.pairEpoch || priorMeta?.pairEpoch || 0,
          pairedAt: priorMeta?.pairedAt || Date.now()}
        : {ownerKey, capabilityHash, ...(input.bearer === true ? {bearer: true} : {}), prefix: input.prefix, pairEpoch: priorMeta?.pairEpoch || 0}),
        ...(decided && !priorMeta ? {pairEpoch: decided.epoch, ...(decided.epoch ? {rotations: decided.epoch} : {}), ...(decided.stopped ? {...(decided.ended ? {liveStopped: true} : {}), agentAccess: false} : {})} : {}),
        pairing: new PairingStore(this.ctx.storage.kv, priorMeta ? priorMeta.pairEpoch : decided?.epoch || 0).summary(),
        ...(handBack && !input.copyPaged ? {} : {pageSeen: true}), createdAt: Date.now(), receipts: [], parts: 0, viewIntent: null, ...(handBack && !stamped ? {unproven: true} : {restoredRevision: restored.revision}),
        line, lineBase: restored.revision - (carried ? 1 : 0), lineFrom: handBack ? 'agent' : 'page', ...(carried ? {cameChanged: true} : {}), ...(handBack && stamped && args.filename === undefined ? {cameUnnamed: true} : {}), ...(!handBack && typeof args.line === 'string' ? {lineOf: args.line, ...(plain(args.lines) ? {lines: linesOn(args.lines, line, restored.revision)} : {})} : {}), ...(overAgent ? {overAgent} : {}), lineVersion, ...(notKept ? {notKept} : {})}, lineVersion, collaboration);
      await this.persist(head, restored, kernel.invocationJournal({readonly: true}), false, null, undefined, input);
      const observation = handBack ? await initialObservation(kernel, input) : {};
      return envelope({...observation, outcome: carried ? 'applied' : 'restored', restored: true, ...(handBack ? {message: HANDED_BACK} : {})}, head, {snapshot: snapshot(restored, collaboration)});
    }
    if (input.create === true) {
      if (operation !== 'open') return toolError(failure('WORKSPACE_EXISTS', 'A workspace cannot be created at this capability.'));
      if (head) {
        if (head.capabilityHash !== capabilityHash) return toolError(failure('WORKSPACE_EXISTS', 'A workspace cannot be created at this capability.'));
        if (input.hostFileBinding && head.fileHydration?.binding !== input.hostFileBinding)
          return toolError(failure('HOST_FILE_CHANGED', 'This creation token belongs to a different source. Resume its workspace or use a new creation token.'));
        if (head.agentAccess === false) return this.agentsOut(input);
        const state = this.readState(head);
        const kernel = createKernel({ state, host: {retainHistory: true, liveSession: true}, clock: Date.now, mintId, invocationJournal: this.readJournal() });
        const observation = await initialObservation(kernel, input);
        const collaboration = kernel.collaboration();
        head = this.describe(state, head, head.version, collaboration);
        await this.persist(head, kernel.snapshot(), kernel.invocationJournal({readonly: true}), false, null, undefined, input);
        return envelope({...observation, outcome: observation.outcome === 'ok' ? 'resumed' : observation.outcome, created: false, resumed: true, replayed: true}, head, { snapshot: snapshot(state, collaboration) });
      }
      const invalid = admissibleText(args.text ?? '');
      if (invalid) throw failure('INVALID_DOCUMENT_INPUT', HINTS[invalid] || invalid);
      const unsigned = this.env.OWN_SOURCE === true ? null : signedRefusal('', args.text ?? '');
      if (unsigned) return toolError(failure(unsigned.reason, HINTS.signature_copy));
      let fenced;
      try { fenced = fencedBlocks(args.text || '').length > 0; }
      catch (error) { return toolError(failure('INVALID_DOCUMENT_INPUT', String(error?.message || 'A Rapier block is malformed.').slice(0, 200))); }
      const budget = await timedHop(this.env, 'create-budget', 'open', () => takeCreateBudget(this.env, {...input.createBudget, anonymous: input.bearer === true}));
      if (budget === 'no-binding') return toolError(failure('WORKSPACE_CREATION_UNAVAILABLE', 'The workspace creation budget binding is unavailable.'));
      if (budget === 'uncertain') return toolError(failure('WORKSPACE_UNAVAILABLE', input.createBudget.retryable ? 'The creation budget did not answer. Retry with the same createToken.' : 'The creation budget did not answer, so no workspace was made. Retry. A createToken makes the next create retryable.'));
      if (budget !== 'ok') return toolError(failure('CREATE_BUDGET_EXCEEDED', budget === 'exceeded-day' ? 'The creation budget is full for today. Reopen an existing document capability, or create tomorrow.' : 'The creation budget is full for this hour. Reopen an existing document capability, or create later.'));
      const kernel = createKernel({ state: createState({ id: crypto.randomUUID(), filename: args.filename ?? 'Untitled.md', text: fenced ? '' : args.text ?? '', docKind: args.docKind }), host: {retainHistory: true, liveSession: true}, clock: Date.now, mintId });
      const observation = await initialObservation(kernel, input);
      const collaboration = kernel.collaboration(), state = kernel.snapshot();
      if (input.connectionKey) this.grantVerdicts.learn(this.objectAddress || await workspaceAddress(input.prefix, ownerKey));
      const line = mintId('line_');
      head = this.describe(state, { stateFormat: WORKSPACE_STATE_FORMAT, line, lineBase: 0, lineFrom: 'new', lines: linesOn({path: [], acts: []}, line, 0), ownerKey, capabilityHash, ...(input.bearer === true ? { bearer: true } : {}), prefix: input.prefix, ...(this.objectAddress ? {objectAddress: this.objectAddress} : {}), pairEpoch: 0, createdAt: Date.now(), ...(input.appsOpen === true ? {appsOpen: true} : {}), receipts: [], parts: 0, viewIntent: null,
        ...(input.hostFileBinding ? {fileHydration: {id: mintId('hydrate_'), binding: input.hostFileBinding, status: 'pending', baseRevision: state.revision}} : {}) }, 1, collaboration);
      if (fenced && typeof this.ctx.storage.hold === 'function') this.ctx.storage.hold();
      if (fenced) this.fencedCreating = true;
      let edited;
      try {
        await this.persist(head, state, kernel.invocationJournal({readonly: true}), false, null, undefined, input);
        if (fenced) edited = await this.advanceMaterial({...input, create: false, operation: 'edit', args: {revision: state.revision, changes: [{text: args.text}], ...(args.agent ? {agent: args.agent} : {})}});
      } finally { this.fencedCreating = false; }
      if (fenced) {
        if (edited.isError) {
          this.cachedState = null;
          this.cachedJournal = null;
          this.writtenChunks.clear();
          await this.ctx.storage.deleteAll();
          await this.ctx.storage.sync();
          this.live.reset(); this.live.expire(null);
          const {created: _c, resumed: _r, documentId: _d, revision: _v, documentRevision: _dr, currentRevision: _cr, version: _n,
            filename: _f, docKind: _k, chars: _ch, collaboration: _co, view: _w, expiresAt: _e, pairing: _p, ...refusal} = edited.structuredContent || {};
          return envelope(refusal, null);
        }
        const latest = this.ctx.storage.kv.get('head');
        let currentState = this.readState(latest);
        await this.recordOwnerDocument('put', latest, currentState.filename, undefined, undefined, {settle: true});
        if (typeof this.ctx.storage.release === 'function') { this.ctx.storage.release(currentState.revision); await this.ctx.storage.sync(); }
        let seen = null;
        if (edited.structuredContent?.outcome === 'applied') {
          try {
            const seenKernel = createKernel({state: currentState, host: {retainHistory: true, liveSession: true}, clock: Date.now, mintId});
            const {outcome: _o, created: _c, resumed: _r, ...fields} = await initialObservation(seenKernel, input);
            if (fields.next_cursor) {
              currentState = seenKernel.snapshot();
              await this.persist(latest, currentState, this.readJournal(), false, null, undefined, input);
            }
            seen = fields;
          } catch (_) {}
        }
        const {lines: _el, lines_written: _ew, hash: _eh, passage: _ep, previews: _epr, blocks: editBlocks, hint: editHint, ...editRest} = edited.structuredContent || {};
        const keepEditHint = editHint && !_epr?.length ? {hint: editHint} : {};
        const keepEditBlocks = editBlocks && !(seen?.complete === true && typeof seen?.text === 'string') ? {blocks: editBlocks} : {};
        return {...edited, structuredContent: {...seen, ...editRest, ...keepEditHint, ...keepEditBlocks, ...(edited.structuredContent?.outcome === 'applied' ? {outcome: 'created'} : {}), created: true, resumed: false},
          _meta: {rapier: {...edited._meta?.rapier, snapshot: snapshot(currentState, latest.collaboration), editorIssuedAt: latest.editorIssuedAt ?? latest.createdAt}}};
      }
      const asked = operation === 'open' && !nameForCall({given: args.agent, handshake: input.hostAgent}).named
        ? {ask: 'Say who you are: pass agent with your name on your next call, so the person sees who is working with them.'} : {};
      return envelope({...observation, outcome: observation.outcome === 'ok' ? 'created' : observation.outcome, created: true, resumed: false, ...asked}, head, { snapshot: snapshot(state, collaboration) });
    }
    if (!head || head.capabilityHash !== capabilityHash) {
      if (operation === 'document.delete' && !head) return envelope({ outcome: 'deleted', deleted: true });
      if (operation === PAIR_BROWSER && !head && this.ctx.keepsNothing === true) {
        const now = Date.now(), epoch = this.agentsOff.row(now)?.epoch || 0, row = new PairingStore(this.ctx.storage.kv, epoch).code(String(args.code || '').toUpperCase(), now);
        if (row && (!row.confirmedAt || row.agent === capabilityHash)) {
          await this.savePairing(null, pairs => pairs.put({...row, confirmedAt: now, agent: capabilityHash, expiresAt: now + this.codeLasts(true)}, now), epoch);
          return envelope({outcome: 'confirmation_required', paired: false, ...(input.bearer ? {} : {ownerApprovalId: row.secretHash}), message: PAGE_WAITS}, null);
        }
      }
      if (head && operation === ROTATE && head.rotation && head.rotation.predecessorHash === capabilityHash && input.rotateToHash === head.capabilityHash && (!input.page || this.replaysPageRotation(head, input.page, input.page.rotationRetry))) {
        return envelope({ outcome: 'rotated', rotated: true, replayed: true, rotations: head.rotations, rotatedAt: new Date(head.rotatedAt).toISOString() }, head);
      }
      return head ? this.agentsOut(input) : toolError(failure('DOCUMENT_UNAVAILABLE', DOCUMENT_UNAVAILABLE_RECOVERY));
    }
    if (head.agentAccess === false && input.editorAuthorized !== true) return this.agentsOut(input);
    if (head.agentAccess === false) await this.agentsOff.keep(head);
    if (input.editorAuthorized === true && !input.page && typeof input.requestKey === 'string') this.viewReportedAt = Date.now();
    const retainedTask = this.readTaskResult(input, head);
    if (retainedTask) return retainedTask;
    const principal = 'remote:' + capabilityHash;
    const actor = (['comments.write', 'document.read'].includes(operation) || operation === 'comparison.present' && args.action === 'close') && input.humanTool === true ? 'human' : 'agent';
    const agentCaller = () => ({...resolveCaller({ actor, principal: actor === 'human' ? principal : remotePrincipal(input), ...(actor === 'human' ? {session: 'editor'} : {}), requestId: input.operationId }, { transport: 'mcp' }), ...(actor === 'agent' ? shownAs(input, head?.agentNames) : {})});
    const queued = actor === 'agent' && queuedConflict(this.ctx.storage.kv, {operationId: input.operationId,
      agent: {principal: agentCaller().principal}, same: {operation, args}});
    if (queued) return operationEnvelope(operation, queued, head, {notesVersions: true, keeps: this.ctx.keepsNothing !== true});
    const invocationKey = agentCaller().invocationKey;
    const inFlight = [this.returnWaiter, this.visualWaiter, this.exportWaiter, this.editorWaiter, head.materialOwner].filter(row => row &&
      row.capabilityHash === capabilityHash && row.caller.invocationKey !== invocationKey).map(row => row.caller);
    const doorNotesCall = this.isDoorNotesOperation(operation, args);
    const notesOnlyShell = doorNotesCall && !this._checkpointOverride && !head.parts && !!head.custody;
    if (operation !== ROTATE && (getTool(operation) || input.humanTool && getHumanOperation(operation)) && !observation && !editor && !material?.resumeId && !notesOnlyShell) {
      const caller = agentCaller(), journal = this.readJournal();
      if (journal.some(row => row.key === caller.invocationKey || row.spent?.some(([key]) => key === caller.invocationKey))) {
        const replay = createKernel({state: this.readState(head), host: {retainHistory: true, liveSession: true}, invocationJournal: journal, inFlight, clock: Date.now, mintId}).replay(operation, args, caller);
        if (replay) return operationEnvelope(operation, replay, head, {notesVersions: true, keeps: this.ctx.keepsNothing !== true});
      }
    }
    for (const kind of ['visual', 'export']) {
      const intent = head[kind + 'Intent'], capture = this[kind + 'Waiter'];
      if (intent && ((!capture && !intent.task) || capture && (capture.id !== intent.id || capture.capabilityHash !== capabilityHash) ||
          intent.expiresAt <= Date.now() || intent.revision !== head.revision)) {
        if (capture?.id === intent.id) capture.wait.finish({...capture.request, outcome: 'refused',
          reason: intent.expiresAt <= Date.now() ? kind === 'export' ? 'export_expired' : 'visual_capture_expired' : 'document_changed'});
        head = await this.retireSurfaceIntent(kind, intent.id, head);
      }
    }
    const editorIntent = head.editorIntent;
    if (editorIntent && (editorIntent.expiresAt <= Date.now() || editorIntent.revision !== head.revision ||
        editorIntent.status === 'pending' && !editorIntent.held && (!this.editorWaiter || this.editorWaiter.id !== editorIntent.id || this.editorWaiter.capabilityHash !== capabilityHash))) {
      const reason = editorIntent.revision !== head.revision ? 'document_changed' : 'editor_request_expired';
      if (this.editorWaiter?.id === editorIntent.id) this.editorWaiter.wait.finish({...editorIntent,
        receipt: {id: editorIntent.id, status: 'unavailable', reason}});
      head = await this.retireEditorIntent(editorIntent.id, head, reason);
    }
    if (operation === 'document.delete') {
      await this.assertAuthority(input);
      if (this.env.ACCESS_PROFILE === true && typeof this.beforeDocumentDelete === 'function') await this.beforeDocumentDelete(head, input);
      await this.recordOwnerDocument('delete', head);
      this.cachedState = null;
      this.cachedJournal = null;
      this.writtenChunks.clear();
      await this.ctx.storage.deleteAll();
      await this.ctx.storage.sync();
      this.live.reset(); this.live.expire(null);
      this.returnWaiter?.finish({ outcome: 'refused', reason: 'document_deleted' });
      this.returnLines.end();
      this.visualWaiter?.wait.finish({...this.visualWaiter.request, outcome: 'refused', reason: 'document_changed'});
      this.exportWaiter?.wait.finish({...this.exportWaiter.request, outcome: 'refused', reason: 'document_changed'});
      this.editorWaiter?.wait.finish({...this.editorWaiter.request, receipt: {id: this.editorWaiter.id, status: 'unavailable', reason: 'document_changed'}});
      return envelope({ outcome: 'deleted', deleted: true, documentId: head.documentId });
    }
    if (operation === ROTATE) {
      if (!input.rotateToHash) return toolError(failure('INVALID_DOCUMENT_INPUT', 'Rotation needs a successor.'));
      if (head.editorIntent) head = await this.retireEditorIntent(head.editorIntent.id, head, 'document_changed');
      const lately = Date.now() - 60000, edited = this.relay.editedAt > lately ||
        !head.custody && this.readState(head).journal.some(row => row.actor === 'agent' && row.splices?.length && row.createdAt > lately);
      const retiring = [head.capabilityHash, ...(head.bearer ? [] : [await digest(await linkCapability(head, this.env))])];
      head.rotation = { predecessorHash: head.capabilityHash, generation: (head.rotations || 0) + 1,
        ...(input.page ? {pageRetry: input.pageRetry, pageEpoch: head.pairEpoch || 0, ...(input.pageSessionHash ? {pageSessionHash: input.pageSessionHash} : {})} : {}) };
      head.capabilityHash = input.rotateToHash;
      delete head.liveStopped;
      if (head.bearer) delete head.agentAccess; else { head.agentAccess = false; head.version++; }
      head.pairEpoch = (head.pairEpoch || 0) + 1;
      head.pairing = new PairingStore(this.ctx.storage.kv, head.pairEpoch).summary();
      head.materialIntent = null; head.materialOwner = null; head.materialReceipts = [];
      const materialKeys = [...new Set(recordKeys(head, 'material:', {spare: true}))];
      const rotateRows = materialKeys.length + 1;
      const rotateToday = new Date(Date.now()).toISOString().slice(0, 10);
      const rotationsToday = head.rotationsDay?.day === rotateToday ? head.rotationsDay.count : 0;
      const writeDay = this.recordHeadRows(head, rotateRows, {allowOverDocBudget: rotationsToday < 20});
      head.rotationsDay = {day: rotateToday, count: rotationsToday + 1};
      head.materialParts = 0; head.materialBytes = 0; delete head.materialIds; delete head.materialSpare;
      head.rotatedAt = Date.now();
      head.rotations = (head.rotations || 0) + 1;
      delete head.agentCall;
      await this.assertAuthority(input);
      if (this.env.ACCESS_PROFILE === true && typeof this.beforeHeadChange === 'function') await this.beforeHeadChange(head, input);
      this.storageTouched = true;
      this.ctx.storage.transactionSync(() => {
        for (const key of materialKeys) this.ctx.storage.kv.delete(key);
        this.ctx.storage.kv.put('head', head);
      });
      await this.ctx.storage.sync();
      await this.agentsOff.keep(head, retiring, edited ? retiring[0] : undefined, Date.now(), input.pageSessionHash);
      await this.reportRows(writeDay, rotateRows);
      this.live.expire(head);
      this.returnWaiter?.finish({ outcome: 'refused', reason: 'document_disconnected' });
      this.returnLines.end();
      this.visualWaiter?.wait.finish({...this.visualWaiter.request, outcome: 'refused', reason: 'document_changed'});
      this.exportWaiter?.wait.finish({...this.exportWaiter.request, outcome: 'refused', reason: 'document_changed'});
      this.editorWaiter?.wait.finish({...this.editorWaiter.request, receipt: {id: this.editorWaiter.id, status: 'unavailable', reason: 'document_changed'}});
      return envelope({ outcome: 'rotated', rotated: true, rotations: head.rotations, rotatedAt: new Date(head.rotatedAt).toISOString() }, head);
    }
    if (operation === 'document.pair_pending' || operation === 'document.pair_confirm') {
      if (input.editorAuthorized !== true) return toolError(failure('HUMAN_AUTHORITY_REQUIRED', "This is the editor's own operation."));
      const store = new PairingStore(this.ctx.storage.kv, head.pairEpoch || 0);
      if (operation === 'document.pair_pending') return envelope({outcome: 'ok', pending: store.waiting(Date.now()).map(row =>
        ({requestId: row.secretHash, code: row.code, expiresAt: new Date(row.expiresAt).toISOString()}))}, head);
      await this.assertAuthority(input);
      const now = Date.now(), waiting = store.waiting(now), row = store.current(String(args.requestId), now);
      const refuse = (reason, message) => envelope({outcome: 'refused', reason, paired: false, message}, head);
      if (!row || row.confirmedAt) return refuse('pairing_request_gone', 'That browser is no longer waiting. Open the link again to get a new code.');
      if (row.code !== args.code) return refuse('pairing_request_changed', 'That browser now shows another code.');
      if (waiting.length !== 1) return refuse('pairing_requests_several', 'More than one browser is waiting. Tell your assistant the code your browser shows.');
      const confirmed = {...row, confirmedAt: now, confirmedBy: 'editor', agent: capabilityHash, expiresAt: now + this.codeLasts(true)};
      await this.savePairing(head, pairs => pairs.put(confirmed, now));
      return envelope({outcome: 'confirmation_required', paired: false, ...(head.bearer
        ? {message: 'The browser showing that code can now choose ALLOW or CANCEL.'}
        : {ownerApprovalId: row.secretHash, message: 'Approve this browser as its owner, then choose ALLOW on the page showing the code.'})}, head);
    }
    if (operation === PAIR_BROWSER) {
      const code = String(args.code || '').toUpperCase();
      const locked = () => envelope({outcome: 'refused', reason: 'pairing_locked', paired: false, message: 'Pairing is locked for this code window. Try again after the window ends.'}, head);
      const windowAt = at => head.pairingAttempts?.expiresAt > at ? head.pairingAttempts : {misses: 0, expiresAt: at + PAIR_CODE_MS};
      if (windowAt(Date.now()).misses >= DOOR_LIMITS.pairingMissesPerWindow) return locked();
      await this.assertAuthority(input);
      const now = Date.now(), attempts = windowAt(now);
      if (attempts.misses >= DOOR_LIMITS.pairingMissesPerWindow) return locked();
      const store = new PairingStore(this.ctx.storage.kv, head.pairEpoch || 0), found = store.code(code, now);
      const row = found?.confirmedAt && found.agent !== capabilityHash ? null : found;
      if (!row) {
        if (NOTES_CODE.test(code.replace(/[\s-]/g, '')) && this.env.NOTES_PAIR_CALLS && (await this.env.NOTES_PAIR_CALLS.limit({key: input.pairCaller})).success !== true) return {toolAdmission: TOOL_LIMIT_REACHED};
        const notesGrantId = await consumeNotesGrantCode(this.env, code);
        if (notesGrantId) {
          head.notesGrantId = notesGrantId;
          head.notesGrantHad = true;
          delete head.syncedNote;
          this.notesReadReceipts?.clear?.();
          if (this.notesUndoLog) this.notesUndoLog.length = 0;
          this.notesCursors?.clear?.();
          if (head.ownerKey && !head.bearer) await bindOwnerNotesGrant(this.env, head.ownerKey, notesGrantId);
          const notesPairDay = this.recordHeadRows(head, 1);
          head.agentCall = {id: 'pair_' + crypto.randomUUID(), at: now, operation: PAIR_BROWSER};
          this.storageTouched = true;
          this.ctx.storage.transactionSync(() => this.ctx.storage.kv.put('head', head));
          if (this.leased) this.leased.stored = JSON.stringify(head);
          await this.ctx.storage.sync();
          await this.reportRows(notesPairDay, 1);
          return envelope({outcome: 'paired', paired: true, notes: 'granted', message: 'Notes library connected.'}, head);
        }
        const missDay = this.recordHeadRows(head, 1, {allowOverDocBudget: true});
        head.pairingAttempts = {...attempts, misses: attempts.misses + 1};
        this.storageTouched = true;
        this.ctx.storage.transactionSync(() => this.ctx.storage.kv.put('head', head));
        if (this.leased) this.leased.stored = JSON.stringify(head);
        await this.ctx.storage.sync();
        await this.reportRows(missDay, 1);
        return head.pairingAttempts.misses >= DOOR_LIMITS.pairingMissesPerWindow ? locked()
          : envelope({outcome: 'refused', reason: 'pairing_code_unknown', message: 'No browser is waiting with that code. A code works once, for ' + (this.ctx.keepsNothing === true ? 'ten minutes' : 'one minute') + ': ask for the code the page shows now.' + (code.length === 4 ? ' ' + NOTES_IN_TEXT : '')}, head);
      }
      const confirmed = {...row, confirmedAt: now, agent: capabilityHash, expiresAt: now + this.codeLasts(true)};
      head.agentCall = {id: 'pair_' + crypto.randomUUID(), at: now, operation: PAIR_BROWSER};
      await this.savePairing(head, pairs => pairs.put(confirmed, now));
      return envelope({outcome: 'confirmation_required', paired: false, ...(head.bearer
        ? {message: 'The browser showing that code can now choose ALLOW or CANCEL.'}
        : {ownerApprovalId: row.secretHash, message: 'Open owner_approval_url in the browser where Rapier was connected and approve this browser. Then choose ALLOW on the page showing the code.'})}, head);
    }
    const elapsed = head.nextExpiryAt !== null && head.nextExpiryAt <= Date.now();
    if (operation === 'document.sync' && !elapsed &&
        (head.collaboration?.agentPresence?.inFlight || 0) === inFlight.length &&
        args.afterVersion === head.version && (args.afterRevision === undefined || args.afterRevision === head.revision)) {
      return envelope({ outcome: 'current', unchanged: true, ...agentReport(head) }, head);
    }
    let state = notesOnlyShell
      ? createState({documentId: head.documentId, revision: head.revision, filename: head.filename, text: '', docKind: head.docKind})
      : this.live.heldState(this.readState(head)), collaboration;
    let viewKey = JSON.stringify(head.viewIntent);
    const human = handle => ({ ...resolveCaller({ actor: 'human', principal, session: 'editor', requestId: handle }, { transport: 'mcp' }), serverNow: Date.now() });
    const queueView = (kind, request) => {
      const presence = kernel.collaboration().presence;
      const pointer = request.pointer;
      if (pointer?.expiresAt <= Date.now()) return {ok: false, status: 'expired', reason: 'pointer_expired'};
      const awaitsView = !pointer && (kind === 'document' || kind === 'mode') && !presence?.active && input.appsCall === true;
      if (!pointer && !presence?.active && !awaitsView) return { ok: false, reason: 'editor_not_present' };
      if (!pointer && kind !== 'mode' && presence?.editing) return { ok: false, reason: 'human_edit_in_progress' };
      if (kind === 'mode' && !awaitsView && !presence.view) return {ok: false, reason: 'view_unavailable'};
      const prior = head.viewIntent;
      if (prior?.status === 'pending' && prior.expiresAt > Date.now() && !awaitsView &&
          kind !== 'mode' && !(pointer && prior.pointer)) return { ok: false, reason: 'presentation_already_pending' };
      head.viewIntent = { id: crypto.randomUUID(), kind, revision: request.revision, status: 'pending',
        expiresAt: pointer?.expiresAt ?? Date.now() + (awaitsView ? VIEW_AWAIT_MS : VIEW_LEASE_MS),
        ...(pointer ? {pointer} : {}),
        ...(kind === 'mode' ? {view: request.view, fromView: presence?.view ?? null} : kind === 'document' ? { start: request.start, end: request.end } : { compareId: request.compareId, changeId: request.changeId }) };
      return { pending: true, viewId: head.viewIntent.id, ...(!presence?.active ? {reason: 'editor_not_present'} : presence?.editing ? {reason: 'human_edit_in_progress'} : {}) };
    };
    let exported = null, exportStage = operation === 'export' && observation
      ? observation.fact.exportStage || (observation.fact.outcome === 'ok' ? 'file' : 'render') : null;
    const presentationBinding = () => {
      if (material?.presentationBinding !== undefined) return material.presentationBinding;
      const row = Object.values(state.humanContexts).filter(row => row.visible && row.expiresAt > Date.now() && row.revision === state.revision)
        .sort((a, b) => b.updatedAt - a.updatedAt)[0];
      const binding = row ? {contextId: row.contextId, contextOwner: row.owner, navigationSequence: row.navigationSequence || 0} : null;
      if (material) material.presentationBinding = binding;
      return binding;
    };
    const commitFence = createCommitFence(() => kernel, () => state.text, analyzeMarkdown);
    const liveSessions = this.live;
    if (doorNotesCall && this.notesCursors?.size) {
      for (const [id, cur] of this.notesCursors.entries()) state.cursors[id] = structuredClone(cur);
    }
    let nextSyncedNote = null;
    const notesHost = typeof this.notesHost === 'function' ? await this.notesHost(input, head, {
      onSyncedNote: value => { nextSyncedNote = value; },
    }) : null;
    const kernel = createKernel({ state, inFlight, host: {...notesHost, retainHistory: true,
      ...(operation === 'document.human_context' && this.live.holds(args.contextId) ? {presenceMs: LIVE_LIMITS.heldContextMs} : {}),
      get liveSession() {
        const currentHead = liveSessions.owner.ctx.storage.kv.get('head');
        return liveSessions.sockets().some(socket => !!liveSessions.valid(socket, currentHead)?.client);
      },
      liveComposition: splices => this.live.collision(kernel.snapshot(), splices), exportScope: true,
      clipboardText: request => clipboardText(this.env, request), exportFile: async request => {
      exportStage = 'publication';
      if (this.env.ACCESS_PROFILE !== true && !editorSecret(this.env) || !input.exportAddress) return {reason: 'export_unavailable'};
      if (request.guard?.() === false) return {reason: 'document_changed'};
      exportStage = request.file ? 'file' : 'render';
      const file = request.file || await exportFile(this.env, {...request, signal});
      if (request.format === 'docx' && file.bytes) {
        try { await verifyWordExport(file.bytes, {signal}); }
        catch { return {reason: signal?.aborted ? 'cancelled' : 'export_artifact_invalid'}; }
      }
      if (request.guard?.() === false) return {reason: 'document_changed'};
      exported = file.bytes && file.bytes.byteLength <= MAX_EXPORT_BYTES ? {...file, id: mintId('export_')} : file;
      if (exported.id && this.ctx.keepsNothing === true && head.bearer && !request.base && !kernel.collaboration().presence?.active)
        exported = {...exported, words: await sealWords(editorSecret(this.env), request)};
      if (exported.id) exportStage = 'publication';
      return exported;
    }, markdown: analyzeMarkdown, referenceCheck: checkMarkdownReferences, commitFence, drawingPresentationBinding: presentationBinding,
      paint: (strokes, options = {}) => paintAgentStrokes(strokes, options.seed, options.target, options),
      material: request => {
        if (material?.results.has(request.job)) return material.results.get(request.job);
        if (material?.failure) return {...materialDescription(request), outcome: 'refused', reason: material.failure, ...(HINTS[material.failure] ? {hint: HINTS[material.failure]} : {})};
        if (material) material.request = request;
        return null;
      },
      paintSheet: agentPaintSheetHolds, paintBrushes: agentPaintBrushRegistry, paintStrokesFault: agentStrokesFault, paintReplay: replayAgentPainting, paintRaster: validatePaintRaster, paintSample: sampleAgentPainting,
      setView: request => queueView('mode', request), view: () => ({current: kernel.collaboration().presence?.view || null}),
      editorContext: () => ({preferences: head.editorPreferences || null, receipts: (head.editorReceipts || []).map(row => row.receipt)}),
      returns: () => this.listedReturns(head),
      readReturn: args => this.readReturn(head, args, input),
      createReturn: async () => {
        if (!input.returnAddress || !editorSecret(this.env)) return { outcome: 'refused', reason: 'return_unavailable' };
        const retained = (head.returns || []).filter(row => row.expiresAt > Date.now() && row.owner === head.capabilityHash);
        if (retained.length >= MAX_RETURNS) return { outcome: 'refused', reason: 'return_envelopes_full' };
        const grant = { id: mintId('return_'), owner: head.capabilityHash, expiresAt: Math.min(Date.now() + DAY, head.expiresAt) };
        const token = !head.bearer ? 'rpret_' + input.returnAddress + '.' + grant.id : await sealReturn(editorSecret(this.env), {address: input.returnAddress, id: grant.id, expiresAt: grant.expiresAt, capabilityHash: head.capabilityHash});
        head.returns = [...retained, grant];
        return { outcome: 'ok', return_url: configuredOrigin(this.env.RETURN_ORIGIN || oauthOrigin(this.env), 'RETURN_ORIGIN', true) + '/return/' + token, return_id: grant.id, return_expires_at: new Date(grant.expiresAt).toISOString(), max_bytes: MAX_TEXT_BYTES };
      },
      wait: async () => waitResult || { outcome: 'refused', reason: 'wait_unavailable' },
      save: async request => ({ok: true, saved: true, verified: true, confirmed: true, destination: 'workspace',
        savedDocumentId: request.documentId, savedDocumentRevision: request.revision}), reveal: request => queueView('document', request), revealChange: request => queueView('compare', request) }, clock: Date.now, mintId,
      invocationJournal: notesOnlyShell ? [] : observation || editor || material?.resumeId ? this.readJournal().filter(row =>
        row.output?.pending?.requestId !== ((observation || editor)?.requestId || material.resumeId)) : this.readJournal() });
    const resolveStructureFact = requirements => {
      if (!requirements || !['outline', 'find'].includes(requirements.mode) || state.filename !== requirements.filename) return null;
      const value = analyzeDocument({ text: state.text, filename: state.filename, mode: requirements.mode,
        ...(requirements.mode === 'find' ? { docKind: requirements.docKind, query: requirements.query, kind: requirements.kind, within: requirements.within, offset: requirements.offset } : {}) });
      return { mode: requirements.mode, revision: state.revision, filename: state.filename,
        ...(requirements.mode === 'find' ? { query: requirements.query, kind: requirements.kind, within: requirements.within, offset: requirements.offset } : {}), value };
    };
    const refresh = (capture = true) => {
      collaboration = kernel.collaboration();
      let next = capture ? kernel.snapshot() : state;
      if (state.filename !== next.filename || state.docKind !== next.docKind) head.metadataRevision = next.revision;
      if (head.viewIntent?.pointer && ['pending', 'presented'].includes(head.viewIntent.status)) {
        const view = head.viewIntent;
        const pointer = Object.values(next.pointers).find(row => row.id === view.pointer.id);
        if (!pointer || pointer.status === 'expired' || view.expiresAt <= Date.now() || view.revision !== next.revision) {
          if (pointer && pointer.status !== 'expired') {
            kernel.pointResult({pointerId: pointer.id, status: 'expired', reason: 'document_changed'}, human(view.id));
            next = kernel.snapshot();
          }
          head.viewIntent = {...view, status: 'expired', reason: pointer?.reason || 'pointer_expired', pointer: {...view.pointer, status: 'expired'}};
          collaboration = kernel.collaboration();
        } else head.viewIntent = {...view, pointer: {...pointer}};
      } else if (head.viewIntent?.status === 'pending') {
        const view = head.viewIntent;
        if (view.kind === 'mode') head.viewIntent = {...view, revision: next.revision};
        else if (view.revision !== next.revision || (view.kind === 'compare' && view.compareId !== next.compare?.id)) head.viewIntent = { ...view, status: 'invalidated', reason: 'document_changed' };
        else if (view.expiresAt <= Date.now()) head.viewIntent = { ...view, status: 'expired', reason: 'presentation_expired' };
      }
      if (head.materialIntent?.status === 'pending' &&
          (!materialMatches(head.materialIntent, next, kernel.drawingContext()) || head.materialIntent.expiresAt <= Date.now())) {
        head.materialIntent = {...head.materialIntent, status: 'refused', reason:
          head.materialIntent.expiresAt <= Date.now() ? 'material_request_expired' : 'document_changed'};
        head.version++;
      }
      const nextViewKey = JSON.stringify(head.viewIntent);
      const changed = viewChanged(state, next) || nextViewKey !== viewKey ||
        (head.collaboration?.agentPresence?.inFlight || 0) !== collaboration.agentPresence.inFlight;
      const prevChars = head.chars;
      head = this.describe(next, head, head.version + (changed ? 1 : 0), collaboration);
      if (notesOnlyShell) head.chars = prevChars;
      state = next;
      viewKey = nextViewKey;
    };
    const initialVersion = head.version, initialExpiry = head.nextExpiryAt;
    refresh(elapsed || Object.keys(state.humanContexts).length > 0 || !!head.viewIntent);
    if (!notesOnlyShell && (elapsed || head.version !== initialVersion || (initialExpiry !== null && initialExpiry <= Date.now()))) {
      const journal = observation || editor || material?.resumeId ? this.readJournal() : kernel.invocationJournal({readonly: true});
      await this.persist(head, state, journal, false, null, undefined, input);
    }
    const current = () => ({...snapshot(state, collaboration, head.viewIntent, head.visualIntent, head.exportIntent, head.editorIntent),
      ...(head.materialIntent ? {materialIntent: {...head.materialIntent,
        ...(head.materialIntent.status === 'pending' ? {payload: this.readMaterial(head)?.request.payload} : {})}} : {}),
      ...(head.bearer ? {} : {agentAccess: head.agentAccess !== false}),
      ...(head.askIntent && (this.returnWaiter?.askId === head.askIntent.id || head.askIntent.keptUntil > Date.now()) ? {askIntent: {id: head.askIntent.id, question: head.askIntent.question}} : {}),
      ...(head.humanMessages?.length ? {messagesQueued: head.humanMessages.length} : {})});
    if (operation === 'document.human_message') {
      const {text, truncated} = clipHumanMessage(args.text);
      const referent = admitHumanReferent(args.referent);
      const waiter = this.returnWaiter;
      if (waiter?.mode === 'message' && waiter.askId && waiter.finish({
        outcome: 'message', text, truncated,
        ...(referent ? {referent: resolveHumanReferent(referent, state)} : {}),
      }))
        return envelope({outcome: 'ok', delivered: 'answered', ...(truncated ? {truncated: true} : {})}, head, {snapshot: current()});
      delete head.askIntent;
      const queued = [...head.humanMessages || [], {
        id: mintId('msg_'), text, at: Date.now(), truncated,
        ...(referent ? {referent} : {}),
      }];
      const dropped = Math.max(0, queued.length - HUMAN_MESSAGE_KEEP);
      head.humanMessages = queued.slice(-HUMAN_MESSAGE_KEEP);
      if (dropped) head.humanMessagesDropped = (head.humanMessagesDropped || 0) + dropped;
      const msgDay = this.recordHeadRows?.(head, 1);
      head.version++; this.storageTouched = true; this.ctx.storage.kv.put('head', head);
      if (msgDay) void this.reportRows?.(msgDay, 1);
      return envelope({outcome: 'ok', delivered: 'queued',
        ...(truncated ? {truncated: true} : {}),
        ...(dropped ? {dropped} : {})}, head, {snapshot: current()});
    }
    if (operation === 'document.material_ack') {
      const record = this.readMaterial(head);
      const answerHash = await digest(canonicalJson(args.fact));
      const previous = [...record?.acks || [], ...head.materialReceipts || []].find(row => row.id === args.materialId);
      if (previous) return envelope(previous.hash === answerHash && previous.capabilityHash === capabilityHash
        ? {outcome: 'ok', materialId: args.materialId, replayed: true} : {outcome: 'refused', reason: 'material_result_mismatch'}, head);
      if (!record || record.id !== args.materialId || record.input.capabilityHash !== capabilityHash)
        return envelope({outcome: 'refused', reason: 'material_request_expired'}, head);
      if (this.requestStopped(record.input)) {
        await this.retireMaterial(record, 'cancelled');
        return envelope({outcome: 'refused', reason: 'cancelled'}, this.ctx.storage.kv.get('head'));
      }
      try { await this.assertAuthority(record.input); }
      catch (error) {
        if (error?.code !== 'OAUTH_AUTHORITY_REVOKED') throw error;
        await this.retireMaterial(record, 'oauth_authority_revoked');
        return envelope({outcome: 'refused', reason: 'oauth_authority_revoked'}, this.ctx.storage.kv.get('head'));
      }
      if (head.materialIntent?.status !== 'pending' || args.expectedRevision !== state.revision ||
          !materialMatches(record.request, state, kernel.drawingContext()))
        return envelope({outcome: 'refused', reason: 'document_changed'}, head);
      const checked = admitMaterialResult(record.request, args.fact);
      if (checked.reason === 'material_result_mismatch' || args.fact.outcome === 'ok' && checked.outcome !== 'ok') return envelope(checked, head);
      record.results.push([record.request.job, {...materialDescription(record.request), ...checked}]);
      if (contentBytes(serializeJson(record.results)) > MATERIAL_LIMITS.bytes) {
        record.results.pop();
        record.results.push([record.request.job, {...materialDescription(record.request), outcome: 'refused', reason: 'material_too_large'}]);
      }
      record.acks.push({id: record.id, hash: answerHash, capabilityHash});
      head.materialIntent = {...head.materialIntent, status: 'prepared'};
      head.version++;
      await this.persist(head, state, kernel.invocationJournal({readonly: true}), false, null, record, [input, record.input]);
      return envelope({outcome: 'ok', materialId: args.materialId}, head);
    }
    if (operation === 'document.export_ack') {
      const capture = this.exportWaiter || this.recoverSurfaceCapture(head, 'export');
      if (!capture || capture.id !== args.exportId || capture.capabilityHash !== capabilityHash) return toolError(failure('EXPORT_UNAVAILABLE', 'This export is no longer pending.'), head);
      if (head.exportOwner && (head.exportOwner.id !== capture.id || head.exportOwner.key !== input.exportEditor?.key))
        return envelope({outcome: 'refused', reason: 'export_owner_changed'}, head);
      await this.assertAuthority(input);
      try { await this.assertAuthority(capture.input); }
      catch (error) {
        if (error?.code === 'OAUTH_AUTHORITY_REVOKED') capture.wait.finish({...capture.request, outcome: 'refused', reason: 'oauth_authority_revoked'});
        throw error;
      }
      if (capture.request.revision !== state.revision) {
        capture.wait.finish({...capture.request, outcome: 'refused', reason: 'document_changed'});
        return toolError(failure('REVISION_CONFLICT', 'The document changed before the export arrived.'), head);
      }
      if (args.expectedRevision !== state.revision)
        return toolError(failure('REVISION_CONFLICT', 'This acknowledgement names another document revision.'), head);
      if (args.fact.documentId !== capture.request.documentId || args.fact.revision !== capture.request.revision || args.fact.format !== capture.request.format ||
          args.fact.part !== capture.request.part?.sha256)
        return envelope({outcome: 'refused', reason: 'export_target_changed'}, head);
      if (args.fact.outcome === 'pending') return this.renewExport(input, capture);
      if (this.exportWaiter === capture && !capture.wait.pending || head.exportIntent?.id !== capture.id ||
          head.exportIntent.status !== 'pending' || head.exportIntent.expiresAt <= Date.now() ||
          Math.min(capture.input.requestExpiresAt || Infinity, capture.input.task?.deadline || Infinity) <= Date.now())
        return toolError(failure('EXPORT_UNAVAILABLE', 'This export is no longer pending.'), head);
      const file = admitExportArtifact(capture.request, args.fact);
      const fact = {...args.fact, exportStage: args.fact.outcome === 'ok' ? 'file' : 'render'};
      const invalid = args.fact.outcome === 'ok' && !file.bytes;
      if (capture.input.task) {
        const result = await this.operate(capture.input, undefined, {requestId: capture.id, fact});
        await this.retireSurfaceIntent('export', capture.id);
        if (result.isError) { capture.wait.finish(fact); return result; }
      }
      if (!capture.wait.finish(fact)) return toolError(failure('EXPORT_UNAVAILABLE', 'This export is no longer pending.'), head);
      if (invalid) return envelope({outcome: 'refused', reason: file.reason, exportStage: 'file',
        ...(file.limitBytes ? {limitBytes: file.limitBytes} : {}), ...(file.byteLength ? {bytes: file.byteLength} : {})}, head);
      return envelope({outcome: 'ok', exportId: args.exportId}, head);
    }
    if (operation === 'document.editor_ack') {
      const active = head.editorIntent?.id === args.editorId ? head.editorIntent : null;
      const prior = head.editorReceipts?.find(row => row.receipt.id === args.editorId);
      const request = active || prior?.request;
      if (!request) return envelope(editorFailure('editor_request_unavailable'), head);
      if (active && head.editorAuthority?.id === args.editorId) {
        try { await this.assertAuthority(head.editorAuthority); }
        catch (error) {
          if (error?.code === 'OAUTH_AUTHORITY_REVOKED') {
            await this.retireEditorIntent(args.editorId, head, 'oauth_authority_revoked');
            this.editorWaiter?.wait.finish({...request, receipt: {id: args.editorId, status: 'unavailable', reason: 'oauth_authority_revoked'}});
          }
          throw error;
        }
      }
      const acknowledge = (row, replayed = false) => {
        if (this.editorWaiter?.id === args.editorId && this.editorWaiter.capabilityHash === capabilityHash)
          this.editorWaiter.wait.finish(returnedEditorFact(row));
        return envelope({outcome: 'ok', editorId: args.editorId, receipt: row.receipt, ...(replayed ? {replayed: true} : {})}, head);
      };
      const verdict = editorResult(request, args.fact);
      if (verdict.receipt?.id !== args.editorId) return envelope(verdict, head);
      const receipt = verdict.receipt;
      if (!active) {
        if (prior?.receipt.status === 'applied' && receipt.status === 'applied' &&
            receipt.value === prior.receipt.value && receipt.previous === prior.receipt.previous) {
          if (receipt.superseded !== true || JSON.stringify(receipt) === JSON.stringify(prior.receipt))
            return acknowledge(prior, true);
          retainEditorReceipt(head, request, receipt);
          if (head.editorPreferences) head.editorPreferences = {...head.editorPreferences, [receipt.preference]: receipt.current};
          head.version++;
          await this.persist(head, state, kernel.invocationJournal({readonly: true}), false, null, undefined, [input, active ? head.editorAuthority : null]);
          return acknowledge(head.editorReceipts.find(row => row.receipt.id === args.editorId));
        }
        if (JSON.stringify(receipt) === JSON.stringify(prior?.receipt)) return acknowledge(prior, true);
        return envelope(editorFailure('editor_request_unavailable'), head);
      }
      if (args.expectedRevision !== state.revision || active.revision !== state.revision) return envelope(editorFailure('document_changed'), head);
      if (prior && JSON.stringify(receipt) === JSON.stringify(prior.receipt)) return acknowledge(prior, true);
      if (active.status === 'waiting' && !['done', 'declined', 'unavailable'].includes(receipt.status)) return envelope(editorFailure('editor_receipt_invalid'), head);
      retainEditorReceipt(head, request, receipt);
      if (receipt.status === 'applied' && head.editorPreferences) head.editorPreferences = {...head.editorPreferences, [receipt.preference]: receipt.value};
      head.editorIntent = receipt.status === 'waiting' ? {...active, status: 'waiting', expiresAt: Date.now() + EDITOR_LIMITS.cardMs} : null;
      if (active.held && receipt.status !== 'waiting') head.heldEditor = head.heldEditor?.filter(row => row.id !== active.id);
      head.version++;
      await this.persist(head, state, kernel.invocationJournal({readonly: true}), false, null, undefined, [input, active ? head.editorAuthority : null]);
      return acknowledge(head.editorReceipts.find(row => row.receipt.id === args.editorId));
    }
    if (operation === 'document.visual_ack') {
      const capture = this.visualWaiter || this.recoverSurfaceCapture(head, 'visual');
      if (!capture || capture.id !== args.visualId || capture.capabilityHash !== capabilityHash) return toolError(failure('VISUAL_UNAVAILABLE', 'This visual observation is no longer pending.'), head);
      await this.assertAuthority(input);
      try { await this.assertAuthority(capture.input); }
      catch (error) {
        if (error?.code === 'OAUTH_AUTHORITY_REVOKED') capture.wait.finish({...capture.request, outcome: 'refused', reason: 'oauth_authority_revoked'});
        throw error;
      }
      if (args.expectedRevision !== state.revision || capture.request.revision !== state.revision) {
        capture.wait.finish({...capture.request, outcome: 'refused', reason: 'document_changed'});
        return toolError(failure('REVISION_CONFLICT', 'The document changed before the observation arrived.'), head);
      }
      if ((capture.request.drawing || !capture.request.detail) && !sameVisualDrawing(capture.request.drawing, kernel.drawingContext())) {
        capture.wait.finish({...capture.request, outcome: 'refused', reason: 'visual_target_changed'});
        return envelope({outcome: 'refused', reason: 'visual_target_changed', representation: 'visual'}, head);
      }
      let fact = args.fact;
      if (input.visualObservation) {
        const meta = input.visualObservation;
        if (meta.visualId !== capture.id || meta.documentId !== capture.request.documentId || meta.revision !== capture.request.revision)
          return envelope({outcome: 'refused', reason: 'visual_target_changed', representation: 'visual'}, head);
        const pick = keys => Object.fromEntries(keys.filter(key => meta[key] !== undefined).map(key => [key, meta[key]]));
        fact = {...fact, ...pick(['state', 'projection']), ...(fact.image ? {image: {...fact.image,
          ...pick(['nativeWidth', 'nativeHeight', 'reduced'])}} : {})};
      }
      const verdict = visualResult(capture.request, fact);
      if (fact.outcome === 'ok' && verdict.outcome !== 'ok') return envelope(verdict, head);
      if (capture.input.task) {
        const result = await this.operate(capture.input, undefined, {requestId: capture.id, fact});
        if (result.isError) { capture.wait.finish(fact); return result; }
        await this.retireSurfaceIntent('visual', capture.id);
      }
      if (!capture.wait.finish(fact)) return toolError(failure('VISUAL_UNAVAILABLE', 'This visual observation is no longer pending.'), head);
      return envelope({outcome: 'ok', visualId: args.visualId}, head);
    }
    if (operation === 'open' || operation === 'document.sync') {
      if (operation === 'open') {
        const observation = await initialObservation(kernel, input);
        state = kernel.snapshot();
        if (!doorNotesCall) {
          if (input.appsCall === true) head.appsShownAt = Date.now();
          refresh();
          await this.persist(head, state, kernel.invocationJournal({readonly: true}), false, null, undefined, input);
        }
        return envelope({...observation, outcome: observation.outcome === 'ok' ? 'resumed' : observation.outcome, created: false, resumed: true}, head, {snapshot: current()});
      }
      const ahead = args.afterVersion > 0 && args.afterVersion < head.lineVersion && args.afterRevision > head.lineBase;
      return envelope({outcome: 'current', unchanged: false, ...agentReport(head)}, ahead ? {...head, version: 0} : head, {snapshot: current()});
    }
    if (operation === 'document.human_context') {
      const priorVersion = head.version;
      const value = kernel.humanContext(args, human(args.contextId));
      const view = head.viewIntent;
      if (value.acknowledged && args.visible && args.view && view?.kind === 'mode' && view.status === 'pending' && view.fromView == null && args.view !== view.view)
        head.viewIntent = {...view, fromView: args.view};
      else if (value.acknowledged && args.visible && args.view && view?.kind === 'mode' && view.status === 'pending' && args.view !== view.fromView) {
        head.viewIntent = {...view, status: args.view === view.view ? 'presented' : 'refused',
          ...(args.view === view.view ? {} : {reason: 'human_view_changed'})};
      }
      if (value.outcome === 'ok' && value.acknowledged === true && args.visible && args.editor) {
        const preferences = editorPreferences(args.editor.preferences);
        if (preferences && JSON.stringify(preferences) !== JSON.stringify(head.editorPreferences)) {
          head.editorPreferences = preferences;
          head.version++;
        }
        const held = head.heldEditor?.[0];
        if (held && !head.editorIntent) {
          const {authority, ...request} = held;
          head.editorIntent = {...request, documentId: state.documentId, revision: state.revision, status: 'pending', held: true, expiresAt: Date.now() + VIEW_LEASE_MS};
          head.editorAuthority = {id: request.id, ...authority};
          head.version++;
        }
      }
      refresh();
      const journal = kernel.invocationJournal({readonly: true});
      const coalesceContext = head.version === priorVersion && value.acknowledged === true && (
        this.leaseOnly(head, state, journal) ||
        (args.visible && this.persisted && this.lastContextPersistAt && Date.now() - this.lastContextPersistAt < 5000 &&
         JSON.stringify(head.viewIntent ?? null) === this.persisted.view && journal.length === this.persisted.journalLength)
      );
      if (coalesceContext) {
        this.cachedState = state;
        this.leased = {state, stored: JSON.stringify(this.ctx.storage.kv.get('head')), nextExpiryAt: head.nextExpiryAt,
          collaboration: head.collaboration, collaborationContext: head.collaborationContext};
      } else {
        this.lastContextPersistAt = Date.now();
        await this.persist(head, state, journal, head.version === priorVersion, null, undefined, input);
      }
      if (value.outcome === 'ok' && value.acknowledged === true && args.visible && args.selection && this.returnWaiter?.mode === 'selection') this.returnWaiter.finish({ outcome: 'ok', selection: args.selection });
      return envelope({ ...value, contextId: args.contextId, contextExpiresAt: value.expiresAt ?? null, ...(value.outcome === 'conflict' ? { code: 'HUMAN_CONTEXT_STALE' } : {}) }, head);
    }
    if (operation === 'document.view_ack') {
      const view = head.viewIntent;
      if (!view || view.id !== args.viewId) return toolError(failure('VIEW_UNAVAILABLE', 'This presentation request is no longer current.'), head);
      if (!['presented', 'refused', 'expired'].includes(args.status) || args.status === 'expired' && !view.pointer) return toolError(failure('INVALID_VIEW_ACK', 'This presentation acknowledgment is not supported.'), head);
      if (view.pointer && args.status === 'expired') {
        const value = kernel.pointResult({pointerId: view.pointer.id, status: 'expired', reason: args.reason || 'dismissed'}, human(args.viewId));
        head.viewIntent = {...view, status: 'expired', reason: args.reason || 'dismissed', pointer: {...view.pointer, status: 'expired'}};
        refresh();
        await this.persist(head, state, kernel.invocationJournal({readonly: true}), false, null, undefined, input);
        return envelope({...value, outcome: 'ok', viewId: view.id, presented: false}, head);
      }
      if (view.status !== 'pending') {
        if (view.status === args.status && (view.reason || '') === (args.reason || '')) return envelope({ outcome: 'ok', replayed: true, viewId: view.id }, head);
        return toolError(failure('VIEW_UNAVAILABLE', 'This presentation request has already settled or expired.'), head);
      }
      if (args.expectedRevision !== state.revision || view.revision !== state.revision || (view.kind === 'compare' && (view.compareId !== state.compare?.id || !state.compare.changes.some(row => row.id === view.changeId)))) return toolError(failure('REVISION_CONFLICT', 'The target changed before presentation was acknowledged.'), head, { snapshot: current() });
      head.viewIntent = { ...view, status: args.status, ...(args.reason ? { reason: args.reason } : {}) };
      if (view.pointer) kernel.pointResult({pointerId: view.pointer.id,
        status: args.status === 'presented' ? 'shown' : 'expired', ...(args.reason ? {reason: args.reason} : {})}, human(args.viewId));
      refresh();
      await this.persist(head, state, kernel.invocationJournal({readonly: true}), false, null, undefined, input);
      return envelope({ outcome: 'ok', viewId: view.id, presented: args.status === 'presented' }, head);
    }
    if (operation === 'document.connect_agents') {
      const id = input.operationId;
      const hash = await digest(JSON.stringify({operation, expectedRevision: args.expectedRevision, expectedVersion: args.expectedVersion}));
      const receipt = head.receipts.find(entry => entry.id === id);
      if (receipt) {
        if (receipt.hash !== hash) return toolError(failure('OPERATION_ID_REUSED', 'This operation_id already identifies another operation.'), head, {snapshot: current()});
        return envelope({...receipt.result, replayed: true}, head, {snapshot: current()});
      }
      if (args.expectedRevision !== state.revision || args.expectedVersion !== head.version)
        return toolError(failure('REVISION_CONFLICT', 'The workspace changed. Inspect its current state before reconnecting.'), head, {snapshot: current()});
      if (head.bearer) return toolError(failure('INVALID_ACCESS_OPERATION', 'An anonymous workspace is shared by its document capability.'), head);
      const changed = head.agentAccess === false;
      if (changed) {head.agentAccess = true; delete head.liveStopped; head.version++;}
      const value = {outcome: 'ok', connected: true, changed};
      head.receipts = [...head.receipts, {id, hash, revision: state.revision, version: head.version, result: value}].slice(-MAX_RECEIPTS);
      await this.persist(head, state, kernel.invocationJournal({readonly: true}), false, null, undefined, input);
      if (changed) await this.agentsOff.keep(head);
      return envelope(value, head, {snapshot: current()});
    }
    if (operation === 'document.commit') {
      const invalid = admissibleText(args.text);
      if (invalid) throw failure('INVALID_DOCUMENT_INPUT', invalid);
      if (!args.commitId) return toolError(failure('INVALID_COMMIT_ID', 'commitId must be a nonempty identifier for this exact draft.'));
      const who = human(args.commitId), client = row => row.id ? 'act:' + row.id : row.actor + ':' + row.principal + ':' + row.requestId;
      const hash = await digest(canonicalJson({ expectedRevision: args.expectedRevision, text: args.text,
        splices: args.splices ?? null, acts: args.acts ?? null, filename: args.filename ?? null,
        docKind: args.docKind ?? null, turnId: args.turn_id ?? null, label: args.label ?? null, hydrationId: args.hydration_id ?? null }));
      const receipt = head.receipts.find(entry => entry.id === args.commitId);
      if (receipt) {
        if (receipt.hash !== hash) return toolError(failure('COMMIT_ID_REUSED', 'This commitId already identifies different content. Keep an identifier stable only for an identical retry.'), head, { snapshot: current() });
        await this.persist(head, null, null, false, null, undefined, input);
        const draftEdits = state.commitResults?.find(row => row.id === receipt.id)?.edits || [];
        const text = replay(args.text, draftEdits);
        const accepted = {...(head.version === receipt.version ? current() : { documentId: head.documentId,
          revision: receipt.revision, text, filename: receipt.filename, docKind: receipt.docKind,
          journal: pageJournal(text, state.journal.filter(row => row.revision <= receipt.revision)) }), historyComplete: receipt.historyComplete === true, draftEdits, draftClient: receipt.draftClient};
        const acceptedHead = { ...head, revision: receipt.revision, version: receipt.version, filename: receipt.filename, docKind: receipt.docKind, chars: text.length };
        return envelope({ outcome: 'committed', replayed: true, commitId: receipt.id, acceptedRevision: receipt.revision, acceptedVersion: receipt.version, currentRevision: head.revision, currentVersion: head.version }, acceptedHead, { snapshot: accepted, ...(head.version !== receipt.version ? { currentSnapshot: current() } : {}) });
      }
      if (args.hydration_id !== undefined && (!head.fileHydration || args.hydration_id !== head.fileHydration.id ||
          head.fileHydration.status !== 'pending' || args.expectedRevision !== head.fileHydration.baseRevision || state.revision !== head.fileHydration.baseRevision))
        return toolError(failure('HOST_FILE_HYDRATION_CHANGED', 'This workspace was hydrated or edited already. Its current source was retained.'), head, {snapshot: current()});
      const unsigned = args.hydration_id === undefined ? null : signedRefusal('', args.text ?? '');
      if (unsigned) return toolError(failure(unsigned.reason, HINTS.signature_copy), head, {snapshot: current()});
      if (state.journal.some(row => row.principal === who.principal && row.requestId === args.commitId))
        return toolError(failure('COMMIT_RECEIPT_EXPIRED', 'This draft was already committed, but its exact receipt is no longer retained.'), head, { snapshot: current() });
      let held = false;
      if (Array.isArray(args.acts) && plain(args.acts[0])) {
        let skip = 0, at = args.expectedRevision;
        while (skip < args.acts.length) {
          const act = args.acts[skip], row = state.journal.find(entry => entry.baseRevision === at);
          if (!plain(act) || !row || row.id !== act.id || !Array.isArray(act.splices) || canonicalJson(row.splices) !== canonicalJson(act.splices) ||
              canonicalJson(row.metadata ?? null) !== canonicalJson(act.metadata ?? null)) break;
          skip++; at = row.revision;
        }
        held = skip === args.acts.length;
        if (skip) {
          const spliced = args.acts.slice(0, skip).reduce((sum, act) => sum + act.splices.length, 0);
          Object.assign(args, {acts: skip < args.acts.length ? args.acts.slice(skip) : undefined, expectedRevision: at, ...(Array.isArray(args.splices) ? {splices: args.splices.slice(spliced)} : {})});
        }
      }
      let original = state.text, originalMetadata = {filename: state.filename, docKind: state.docKind};
      let revision = state.revision, text, draftEdits, committedMetadata, draftClient = client(who);
      const log = [], remoteFields = new Set(), entries = [];
      const canonical = row => ({splices: row.splices, ...(Object.hasOwn(row, 'authored') ? {authored: row.authored} : {}), ...(row.metadata ? {metadata: row.metadata} : {}), transaction: row});
      try {
        for (let index = state.journal.length - 1; revision > args.expectedRevision && index >= 0; index--) {
          const row = state.journal[index];
          if (row.revision !== revision || row.baseRevision !== revision - 1 || row.operation === 'document.replace') throw new Error('draft_base_unavailable');
          const before = transformSplices(original, row.splices, true);
          const beforeMetadata = _rapierTransformMetadata(originalMetadata, row.metadata, true);
          if (before === null || !beforeMetadata) throw new Error('draft_base_unavailable');
          for (const field of Object.keys(row.metadata || {})) remoteFields.add(field);
          log.unshift(...row.splices.map(splice => ({client: client(row),
            splices: [{at: splice.pos, remove: splice.removed.length, insert: splice.inserted}]})));
          original = before; originalMetadata = beforeMetadata; revision = row.baseRevision;
        }
        if (revision !== args.expectedRevision) throw new Error('draft_base_unavailable');
        if (held) {
          if (original !== args.text || (args.filename ?? originalMetadata.filename) !== originalMetadata.filename ||
              (args.docKind ?? originalMetadata.docKind) !== originalMetadata.docKind || args.splices?.length) throw new Error('canonical_act_invalid');
          text = state.text; committedMetadata = {filename: state.filename, docKind: state.docKind}; draftEdits = log;
        } else if (args.acts !== undefined) {
          const boundedText = (value, limit) => typeof value === 'string' && value.length > 0 && value.length <= limit &&
            value.isWellFormed() && !/[\u0000-\u001f\u007f]/.test(value);
          if (!Array.isArray(args.acts) || !args.acts.length || args.acts.length > 1024) throw new Error('canonical_act_invalid');
          let sourceStart = state.text;
          for (let index = state.journal.length - 1; index >= 0; index--) sourceStart = transformSplices(sourceStart, state.journal[index].splices, true);
          const retained = state.journal.map(canonical), ids = new Set(state.journal.map(row => row.id));
          let localText = original, localMetadata = {...originalMetadata}, localRevision = args.acts[0]?.baseRevision;
          text = state.text; committedMetadata = {filename: state.filename, docKind: state.docKind}; draftEdits = log;
          const authoredPrior = state.journal.filter(row => row.revision <= args.expectedRevision).map(canonical);
          for (const row of args.acts) {
            if (!plain(row) || !boundedText(row.id, 256) || ids.has(row.id) ||
                !Number.isSafeInteger(row.baseRevision) || row.baseRevision < 0 || row.baseRevision !== localRevision ||
                row.revision !== row.baseRevision + 1 || !Array.isArray(row.splices) || row.splices.length > 64 ||
                !plain(row.author) || !['human', 'agent', 'system'].includes(row.author.kind) || !boundedText(row.author.id, 160) ||
                row.author.name !== undefined && !boundedText(row.author.name, 120) || !boundedText(row.operation, 96) ||
                !(row.createdAt === null || Number.isSafeInteger(row.createdAt) && row.createdAt >= 0) ||
                row.label != null && (typeof row.label !== 'string' || row.label.length > 120 || !row.label.isWellFormed() || /[\u0000-\u001f\u007f]/.test(row.label)) ||
                row.turnId !== undefined && !boundedText(row.turnId, 160) ||
                row.affectedBlockIds !== undefined && (!Array.isArray(row.affectedBlockIds) ||
                  row.affectedBlockIds.some(id => !Number.isSafeInteger(id) || id < 0)) ||
                row.metadata !== undefined && !_rapierValidMetadataEffect(row.metadata) ||
                Object.hasOwn(row, 'authored') && !_rapierValidAuthored(row.authored)) throw new Error('canonical_act_invalid');
            if (Object.keys(row.metadata || {}).some(field => remoteFields.has(field))) throw new Error('metadata_changed');
            const nextLocalText = transformSplices(localText, row.splices);
            const nextLocalMetadata = _rapierTransformMetadata(localMetadata, row.metadata);
            const nextMetadata = _rapierTransformMetadata(committedMetadata, row.metadata);
            if (nextLocalText === null || !nextLocalMetadata || !nextMetadata) throw new Error('canonical_act_invalid');
            const submittedIds = authoredPrior.map(row => row.transaction.id), transported = retained.some(record => !submittedIds.includes(record.transaction.id));
            let authored = null, merged;
            try {
              const placement = row.authored ?? authoredPlacement(localText, row.splices, authoredBasis(authoredPrior));
              const proved = row.authored || transported ? transposeAuthored(sourceStart, retained, {...canonical(row), authored: placement}, submittedIds)
                : {text: nextLocalText, splices: row.splices, against: [], submittedBefore: localText, submitted: nextLocalText};
              if (proved.submittedBefore !== localText || proved.submitted !== nextLocalText) throw new Error('canonical_act_rebase_conflict');
              merged = {...proved, remote: proved.against.flatMap(record => record.splices.map(splice => ({client: client(record.transaction),
                splices: [{at: splice.pos, remove: splice.removed.length, insert: splice.inserted}]})))};
              authored = placement;
            } catch (error) {
              if (row.authored || error.message === 'canonical_act_rebase_conflict' || unsign(localText, nextLocalText, nextLocalText) !== nextLocalText) throw error;
              merged = mergeSource(localText, row.splices, client(row), draftEdits);
              merged.splices = liveOrder(text, merged.splices);
            }
            const baseRevision = state.revision + entries.length;
            const turnBaseRevision = row.turnId ? [...state.journal, ...entries].find(entry => entry.turnId === row.turnId &&
              entry.author?.kind === row.author.kind && entry.author?.id === row.author.id)?.turnBaseRevision ?? baseRevision : null;
            const entry = {...who, id: row.id, actor: row.author.kind, author: {...row.author},
              baseRevision, revision: baseRevision + 1, operation: row.operation, createdAt: row.createdAt,
              label: row.label ?? null, affectedBlockIds: (row.affectedBlockIds || []).slice(), splices: merged.splices, ...(authored && (row.authored || transported) ? {authored: structuredClone(authored)} : {}),
              ...(row.metadata ? {metadata: structuredClone(row.metadata)} : {}),
              ...(row.turnId ? {turnId: row.turnId, turnBaseRevision} : {}),
              ...(row.sourceTransactionId ? {sourceTransactionId: row.sourceTransactionId} : {}),
              ...(row.sourceTransactionIds?.length ? {sourceTransactionIds: row.sourceTransactionIds.slice()} : {}),
              ...(row.reverts ? {reverts: row.reverts} : {}), ...(row.reapplies ? {reapplies: row.reapplies} : {})};
            if (!entry.splices.length && !Object.values(entry.metadata || {}).some(pair => pair.before !== pair.after) &&
                !_rapierHasHistoryEffect(canonical(entry), retained)) throw new Error('canonical_act_invalid');
            retained.push(canonical(entry)); ids.add(row.id); entries.push(entry); authoredPrior.push(canonical(row));
            localText = nextLocalText; localMetadata = nextLocalMetadata; localRevision = row.revision;
            text = merged.text; committedMetadata = nextMetadata; draftEdits = merged.remote;
          }
          if (localText !== args.text || (args.filename ?? originalMetadata.filename) !== localMetadata.filename ||
              (args.docKind ?? originalMetadata.docKind) !== localMetadata.docKind || args.splices !== undefined &&
              canonicalJson(args.splices) !== canonicalJson(args.acts.flatMap(row => row.splices))) throw new Error('canonical_act_invalid');
          try { if (retained.some(record => Object.hasOwn(record, 'authored'))) authoredHistory(sourceStart, retained); } catch (_) { throw new Error('canonical_act_invalid'); }
          let baseline = {filename: state.filename, docKind: state.docKind};
          for (let index = state.journal.length - 1; baseline && index >= 0; index--)
            baseline = _rapierTransformMetadata(baseline, state.journal[index].metadata, true);
          const replayedMetadata = baseline && _rapierReplayMetadata(baseline, retained);
          if (!replayedMetadata || canonicalJson(replayedMetadata) !== canonicalJson(committedMetadata)) throw new Error('canonical_act_invalid');
        } else {
          const filename = args.filename ?? state.filename, docKind = args.docKind ?? state.docKind;
          const assigned = ['filename', 'docKind'].filter(field => Object.hasOwn(args, field));
          if (assigned.some(field => remoteFields.has(field))) throw new Error('metadata_changed');
          committedMetadata = {filename, docKind};
          if (!_rapierValidMetadata(committedMetadata)) throw new Error('canonical_act_invalid');
          let authored = args.splices;
          try { if (authored === undefined) authored = sourceEdits(original, args.text); }
          catch (error) {
            if (log.length || error.message !== 'source_diff_limit') throw error;
            authored = [minimalSplice(original, args.text)];
          }
          if (args.splices === undefined && !log.length && authored.length > 64) authored = [minimalSplice(original, args.text)];
          if (transformSplices(original, authored) !== args.text)
            return toolError(failure('INVALID_DOCUMENT_EDITS', 'The local journal does not produce this exact draft from its acknowledged source.'), head, {snapshot: current()});
          const rawActId = mintId('change_'); draftClient = client({id: rawActId});
          const submitted = state.journal.filter(row => row.revision <= args.expectedRevision).map(canonical), retained = state.journal.map(canonical);
          let merged, placement = null, sourceStart = state.text;
          for (let index = state.journal.length - 1; index >= 0; index--) sourceStart = transformSplices(sourceStart, state.journal[index].splices, true);
          try {
            if (retained.length === submitted.length) { merged = mergeSource(original, authored, draftClient, log); }
            else {
            const originalPlacement = authoredPlacement(original, authored, authoredBasis(submitted));
            const proved = transposeAuthored(sourceStart, retained, {transaction: {id: rawActId}, splices: authored, authored: originalPlacement}, submitted.map(row => row.transaction.id));
            if (proved.submittedBefore !== original || proved.submitted !== args.text) throw new Error('canonical_act_invalid');
            merged = {...proved, remote: proved.against.flatMap(record => record.splices.map(splice => ({client: client(record.transaction),
              splices: [{at: splice.pos, remove: splice.removed.length, insert: splice.inserted}]})))};
            placement = originalPlacement;
            }
          } catch (_) { merged = mergeSource(original, authored, draftClient, log); }
          if (!placement) merged.splices = liveOrder(state.text, merged.splices);
          if (merged.splices.length > 64) throw new Error('canonical_act_rebase_conflict');
          text = merged.text; draftEdits = merged.remote;
          const changed = text !== state.text || filename !== state.filename || docKind !== state.docKind;
          if (!changed) draftClient = client(who);
          const effect = _rapierMetadataDelta({filename: state.filename, docKind: state.docKind}, committedMetadata, {assign: assigned});
          if (changed) entries.push({id: rawActId, ...who, author: {kind: 'human', id: 'local'},
            baseRevision: state.revision, revision: state.revision + 1, operation: 'document.human_edit', createdAt: Date.now(),
            ...(args.turn_id ? {turnId: args.turn_id, turnBaseRevision: state.journal.find(row => row.turnId === args.turn_id &&
              row.author?.kind === 'human' && row.author?.id === 'local')?.turnBaseRevision ?? state.revision} : {}),
            ...(args.label !== undefined ? {label: args.label} : {}), splices: merged.splices,
            ...(placement ? {authored: placement} : {}), ...(effect ? {metadata: effect} : {})});
        }
        const late = state.journal.filter(row => row.revision > args.expectedRevision), signing = entries.find(row => row.splices.some(({inserted}) => /rapier-signature|data:image\/svg/.test(inserted)));
        const unseen = signing?.authored ? new Set(unseenBy(signing.authored, [...state.journal, ...entries]).map(row => row.id)) : new Set(), others = state.journal.filter(row => late.includes(row) || unseen.has(row.id));
        let read = original, start = original, signed = args.text, rows = [...others, ...entries];
        if (others.length > late.length) {
          const had = paperBefore(state.journal, others, state.text);
          start = had.start; read = had.read; rows = [...had.rows, ...entries];
          signed = entries.filter(row => row.label !== standsRow({}).label).reduce(asWritten, read);
          if (signed === null) { read = null; signed = text; }
        }
        const stands = (start === null ? null : signedStands({read, start, signed, text, rows, others, still: signsStill(entries)})) ?? (entries.length ? underSignature(original, state.text, text) : null);
        if (stands) {
          const id = mintId('change_'), baseRevision = state.revision + entries.length;
          entries.push({id, ...who, author: entries.at(-1)?.author || {kind: 'human', id: 'local'}, baseRevision, revision: baseRevision + 1,
            createdAt: Date.now(), ...standsRow(stands)});
          draftEdits = [...draftEdits, {client: 'act:' + id, splices: [{at: stands.splice.pos, remove: stands.splice.removed.length, insert: stands.splice.inserted}]}];
          text = stands.text;
        }
      } catch (error) {
        const code = error.message === 'metadata_changed' ? 'DOCUMENT_METADATA_CHANGED' : error.message === 'canonical_act_invalid'
          ? 'INVALID_CANONICAL_ACTS' : error.message === 'canonical_act_rebase_conflict' ? 'CANONICAL_ACT_REBASE_CONFLICT' : 'DRAFT_BASE_UNAVAILABLE';
        if (code === 'DRAFT_BASE_UNAVAILABLE') try { console.error('rapier draft_base', JSON.stringify({why: /^[a-z_]{1,60}$/.test(error.message) ? error.message : String(error.name).slice(0, 40), acts: args.acts?.length ?? 0})); } catch {}
        const message = code === 'DOCUMENT_METADATA_CHANGED' ? 'The same document metadata changed while this draft was being edited.'
          : code === 'INVALID_CANONICAL_ACTS' ? 'The canonical acts do not replay this exact draft and its metadata.'
            : code === 'CANONICAL_ACT_REBASE_CONFLICT' ? 'Concurrent edits prevent preserving this exact act. Its draft remains in the editor.'
              : 'The retained history cannot rebase this draft. Its source remains in the editor.';
        return toolError(failure(code, message), head, {snapshot: current()});
      }
      const mergedInvalid = admissibleText(text);
      if (mergedInvalid) return toolError(failure('INVALID_DOCUMENT_INPUT', mergedInvalid), head, { snapshot: current() });
      const nextRevision = state.revision + entries.length;
      kernel.reconcile({ documentId: state.documentId, revision: nextRevision, text, ...committedMetadata,
        ...(entries.length ? {journal: [...state.journal, ...entries]} : {}) }, who);
      const admitted = kernel.snapshot();
      if (admitted.revision !== nextRevision || admitted.text !== text || admitted.filename !== committedMetadata.filename ||
          admitted.docKind !== committedMetadata.docKind || entries.some(entry => {
            const retained = admitted.journal.find(row => row.id === entry.id);
            return !retained || retained.createdAt !== entry.createdAt ||
              canonicalJson(retained.splices) !== canonicalJson(entry.splices) ||
              canonicalJson(retained.metadata ?? null) !== canonicalJson(entry.metadata ?? null) ||
              canonicalJson(retained.author) !== canonicalJson(entry.author);
          })) throw failure('INVALID_CANONICAL_ACTS', 'The canonical commit did not preserve this draft history.');
      refresh();
      head.receipts = [...head.receipts, { id: args.commitId, hash, draftClient, revision: state.revision, version: head.version, filename: state.filename, docKind: state.docKind, historyComplete: state.history.complete === true }].slice(-MAX_RECEIPTS);
      if (args.hydration_id) head.fileHydration = {...head.fileHydration, status: 'complete', revision: state.revision};
      if (draftEdits.length) state.commitResults = [...(state.commitResults || []), {id: args.commitId, edits: draftEdits}];
      await this.persist(head, state, kernel.invocationJournal({readonly: true}), false, null, undefined, input);
      return envelope({ outcome: 'committed', commitId: args.commitId, acceptedRevision: state.revision, acceptedVersion: head.version }, head, { snapshot: {...current(), draftEdits, draftClient} });
    }
    if (!getTool(operation) && !(input.humanTool && getHumanOperation(operation))) return toolError(failure('UNKNOWN_TOOL', 'Unknown operation.'));
    const documentId = head.documentId;
    let value = await kernel.invoke(operation, args, { ...agentCaller(), signal, ...(material?.binding ? {materialBinding: material.binding} : {}),
      ...(input.visualPreview ? {visualPreview: input.visualPreview} : {}),
      world: { presence: WORKER_PRESENCE, ...(observation ? {[operation === 'export' ? 'export' : 'visual']: observation.fact} : {}), ...(editor ? {editor: editor.fact} : {}) } });
    for (let guard = 0; guard < 4 && value.outcome === 'pending' && value.pending?.kind === 'surface-fact'; guard++) {
      const fact = resolveStructureFact(value.pending.requirements);
      if (!fact) break;
      value = await kernel.invoke(operation, args, { ...agentCaller(), signal, continues: value.pending.requestId, world: { presence: WORKER_PRESENCE, structure: fact } });
    }
    refresh();
    if (operation === 'read' && value.outcome === 'ok') {
      const material = materialReport(head);
      if (material) value = {...value, material};
      if (actor === 'agent' && !value.replayed && head.humanMessages?.length && input.peek) value = {...value, messagesQueued: head.humanMessages.length};
      else if (actor === 'agent' && !value.replayed && head.humanMessages?.length) {
        const dropped = head.humanMessagesDropped || 0;
        value = {
          ...value,
          messages: head.humanMessages.map(row => deliverHumanMessage(row, state)),
          ...(dropped ? {dropped} : {}),
        };
        head.humanMessages = []; delete head.humanMessagesDropped; head.version++;
      }
    }
    if (state.documentId !== documentId) return toolError(failure('DOCUMENT_IDENTITY_CHANGED', 'This operation cannot replace the remote workspace identity.'));
    const called = nameForCall({given: args.agent, handshake: input.hostAgent, held: head.agentNames});
    const calledBy = called.name;
    if (called.held !== head.agentNames) head.agentNames = called.held;
    const reported = operation === 'read' && typeof args.kind === 'string' && !args.cursor ? 'document.find' : operation === 'read' && args.as === 'outline' ? 'document.outline' : operation;
    if (actor === 'agent' && !value.replayed) head.agentCall = { id: input.operationId, at: Date.now(), operation: reported, ...(reported === 'document.find' && typeof args.kind === 'string' ? { kind: args.kind.slice(0, 24) } : {}), ...(calledBy ? { name: calledBy } : {}) };
    let download = null, publication = null;
    const exportId = value.exportId;
    if (operation === 'export' && exportStage && value.outcome !== 'pending' && !value.replayed) value = {...value, exportStage};
    if (operation === 'export' && value.exportId) {
      let grant = head.exports?.find(row => row.id === value.exportId);
      if (exported?.id) {
        grant = await createExportGrant(exported, capabilityHash, input.exportAddress, this.env, head.bearer, head.bearer ? null : this.retainedAuthority(input));
        head.exports = [...head.exports || [], grant];
        publication = {grant, bytes: exported.bytes};
      }
      if (!grant || grant.owner !== capabilityHash || grant.expiresAt <= Date.now()) value = unavailableExport(value, 'export_expired');
      else {
        const words = exported?.words || null, token = !input.exportAddress ? null : words ? words : grant.hash && editorSecret(this.env) ? await exportToken(input.exportAddress, grant, this.env)
          : !head.bearer ? exportHandle(input.exportAddress, grant) : null;
        if (!token || !words && grant.hash && await digest(token) !== grant.hash) value = unavailableExport(value, 'export_unavailable');
        else {
          download = {type: 'resource_link', uri: input.exportOrigin + '/export/' + token, name: grant.name, mimeType: grant.mimeType, size: grant.bytes};
          const heldOnly = this.ctx.keepsNothing === true && !words, until = new Date(grant.expiresAt).toISOString();
          value = {...value, filename: grant.name, mimeType: grant.mimeType, bytes: grant.bytes, downloadUrl: download.uri,
            artifact: {...value.artifact, status: 'created', destination: 'hosted_export', access: 'expiring_http_link', ...(heldOnly ? {} : {expiresAt: until})},
            ...(heldOnly ? {message: (typeof value.message === 'string' && value.message ? value.message + ' ' : '') + DOWNLOAD_NOW} : {exportExpiresAt: until})};
        }
      }
    }
    if (download) value = {...value, hostedDownload: download};
    let retainedResult;
    if (!value.replayed) {
      const journal = doorNotesCall ? (notesOnlyShell ? [] : this.readJournal()) : kernel.invocationJournal({readonly: true});
      this.live.observe(state, journal, {...agentCaller(), ...(args.agent ? {agent: args.agent} : {})}, value);
      if (operation === 'export' && value.outcome !== 'pending' || operation === 'read' && value.messages) {
        const caller = agentCaller(), owner = JSON.stringify([caller.transport, caller.actor, caller.principal]);
        const record = journal.find(row => row.key === caller.invocationKey && row.owner === owner && row.documentId === documentId && row.operation === operation && (!exportId || row.output?.exportId === exportId));
        if (exportId && !record) throw failure('WORKSPACE_UNAVAILABLE', 'The exported result was not retained. Retry with the same operation identity.');
        if (record) record.output = structuredClone(value);
      }
      let retainedMaterial;
      if (material && !material.failure) {
        const pending = value.pending;
        if (value.outcome === 'pending' && pending?.requirements?.kind === 'material' && material.request) {
          material.binding ||= materialDescription(material.request);
          retainedMaterial = {key: material.key, argumentsHash: material.argumentsHash, input: material.input,
            id: pending.requestId, binding: material.binding, presentationBinding: material.presentationBinding ?? null, request: material.request,
            results: [...material.results], acks: material.acks};
          head.materialIntent = {...materialDescription(material.request), id: pending.requestId, status: 'pending',
            expiresAt: Date.now() + MATERIAL_LIMITS.lifetimeMs};
          head.materialOwner = {capabilityHash, caller: material.caller};
          delete head.materialEnded;
          head.version++;
        } else if (material.record) {
          retainedMaterial = null;
          head.materialReceipts = material.acks;
          if (['ok', 'applied', 'rebased', 'unchanged'].includes(value.outcome) || value.receipt?.state === 'committed') delete head.materialEnded;
          else head.materialEnded = {reason: value.reason || 'document_changed', operation, at: Date.now(),
            ...(value.field ? {field: value.field} : {})};
          head.materialIntent = null; head.materialOwner = null; head.version++;
        }
      } else if (material?.record) {
        retainedMaterial = null;
        head.materialReceipts = material.acks;
        head.materialEnded = {reason: value.reason || material.failure || 'document_changed', operation, at: Date.now(),
          ...(value.field ? {field: value.field} : {})};
        head.materialIntent = null; head.materialOwner = null; head.version++;
      }
      const taskResult = input.task && value.outcome !== 'pending' ? operationEnvelope(operation, value, head, {notesVersions: true, keeps: this.ctx.keepsNothing !== true}) : null;
      if (taskResult && operation === 'read' && value.outcome === 'ok' && observation?.fact?.image)
        taskResult.content.push({type: 'image', mimeType: 'image/png', data: observation.fact.image.data});
      if (doorNotesCall) {
        this.notesCursors.clear();
        for (const [id, cur] of Object.entries(state.cursors || {})) {
          if (id.startsWith('notes_')) {
            this.notesCursors.set(id, structuredClone(cur));
            delete state.cursors[id];
          }
        }
        while (this.notesCursors.size > 64) this.notesCursors.delete(this.notesCursors.keys().next().value);
        if (nextSyncedNote && JSON.stringify(nextSyncedNote) !== JSON.stringify(head.syncedNote || null)) {
          head.syncedNote = nextSyncedNote;
          const storedHead = this.ctx.storage.kv.get('head');
          if (storedHead) {
            const updatedHead = {...storedHead, syncedNote: nextSyncedNote};
            this.ctx.storage.transactionSync(() => this.ctx.storage.kv.put('head', updatedHead));
            if (this.leased) this.leased.stored = JSON.stringify(updatedHead);
            this.relay.rememberSyncedNote?.(updatedHead);
            if (this.ctx.keepsNothing !== true) await this.ctx.storage.sync();
          }
        }
      }
      const pureRead = operation === 'read' && !doorNotesCall && !value.messages && !publication && !taskResult &&
        retainedMaterial === undefined && head.version === initialVersion && !elapsed;
      let holdReadInMemory = false;
      if (pureRead) {
        const today = new Date(Date.now()).toISOString().slice(0, 10);
        const spent = head.writes?.day === today ? head.writes.rows : 0;
        const docLimit = Number(this.env.DOCUMENT_ROWS_PER_DAY) || DOOR_LIMITS.documentRowsPerDay;
        const doorLimit = Number(this.env.DOOR_ROWS_PER_DAY) || DOOR_LIMITS.doorRowsPerDay;
        const knownDoor = (this.accountRows?.day === today ? this.accountRows : getKnownDoorRows(this.env, today))?.rows || 0;
        if (spent >= Math.floor(docLimit / 2) || knownDoor >= doorLimit) {
          holdReadInMemory = true;
          this.cachedState = state;
          this.cachedJournal = journal;
        }
      }
      const unchanged = holdReadInMemory || notesOnlyShell ||
        (doorNotesCall && !publication && !taskResult && retainedMaterial === undefined && head.version === initialVersion) ||
        (['edit', 'undo'].includes(operation) && ['conflict', 'refused'].includes(value.outcome) &&
        !publication && !taskResult && retainedMaterial === undefined && head.version === initialVersion);
      if (!unchanged) {
        try { await this.persist(head, state, journal, false, publication, retainedMaterial, input,
          taskResult ? {task: input.task, result: taskResult} : null); }
        catch (error) {
          if (operation !== 'export' || !publication) throw error;
          throw error?.[PUBLIC_FAILURE] ? failure(error.code, error.message, {...error.details, exportStage: 'publication'})
            : failure('WORKSPACE_UNAVAILABLE', 'The workspace operation was not acknowledged. Retry with the same operation identity.', {exportStage: 'publication'});
        }
      }
      retainedResult = taskResult;
    }
    await this.assertAuthority(input, {remembered: true});
    if (retainedResult) return retainedResult;
    const result = operationEnvelope(operation, value, head, {notesVersions: true, keeps: this.ctx.keepsNothing !== true});
    if (operation === 'read' && value.outcome === 'ok' && observation?.fact?.image) result.content.push({type: 'image', mimeType: 'image/png', data: observation.fact.image.data});
    if (!result.isError && input.editorAuthorized === true && input.humanTool === true && ['comments.write', 'comparison.present'].includes(operation))
      result._meta = {...result._meta, rapier: {...result._meta?.rapier, snapshot: current()}};
    return result;
  }

  alarm() {
    if (this.ctx.storage.kv.get('task')) return this.tasks().alarm();
    return this.exclusive(async () => {
      if (await this.agentsOff.alarm()) return;
      try { if (this.ctx.storage) this.ctx.storage.operation = 'alarm'; } catch {}
      const storedStops = this.ctx.storage.kv.get('requestStops');
      const stops = (storedStops || []).filter(row => row.expiresAt > Date.now());
      this.stoppingRequests = new Set(stops.map(row => row.key));
      if (storedStops !== undefined && stops.length !== storedStops.length) {
        this.ctx.storage.transactionSync(() => {
          if (stops.length) this.ctx.storage.kv.put('requestStops', stops);
          else this.ctx.storage.kv.delete('requestStops');
        });
      }
      const head = this.ctx.storage.kv.get('head');
      this.live.expire(head);
      if (!head && stops.length) {
        await this.scheduleAlarm(Math.min(...stops.map(row => row.expiresAt)));
        return;
      }
      if (!head || head.expiresAt <= Date.now()) {
        if (head) await this.recordOwnerDocument('expire', head, head.filename, head.expiresAt);
        this.cachedState = null;
        this.cachedJournal = null;
        this.writtenChunks.clear();
        await this.ctx.storage.deleteAll();
        await this.ctx.storage.sync();
      }
      else {
        const material = this.readMaterial(head);
        if (material && head.materialIntent?.expiresAt <= Date.now()) {
          try { await this.advanceMaterial(material.input, material); }
          catch (error) { if (error?.code !== 'OAUTH_AUTHORITY_REVOKED') throw error; }
        }
        const current = this.ctx.storage.kv.get('head');
        if (current) {
          this.leasedHead(current);
          this.ctx.storage.transactionSync(() => {
            const pairs = new PairingStore(this.ctx.storage.kv, current.pairEpoch || 0);
            if (pairs.expire(Date.now())) {
              current.pairing = pairs.summary();
              this.ctx.storage.kv.put('head', current);
            }
          });
          if (this.leased) this.leased.stored = JSON.stringify(current);
          const lapsed = (current.exports || []).filter(row => row.expiresAt <= Date.now() || row.owner !== current.capabilityHash);
          if (lapsed.length) {
            current.exports = current.exports.filter(row => !lapsed.includes(row));
            current.exportBytes = current.exports.reduce((sum, row) => sum + row.bytes, 0);
            this.ctx.storage.transactionSync(() => {
              for (const row of lapsed) for (let index = 0; index < row.parts; index++) this.ctx.storage.kv.delete('export:' + row.id + ':' + index);
              this.ctx.storage.kv.put('head', current);
            });
            if (this.leased) this.leased.stored = JSON.stringify(current);
            await this.ctx.storage.sync();
          }
          const expired = (current.taskResults || []).filter(row => row.expiresAt <= Date.now() || row.owner !== current.capabilityHash);
          if (expired.length) {
            current.taskResults = current.taskResults.filter(row => !expired.includes(row));
            current.taskBytes = current.taskResults.reduce((sum, row) => sum + row.bytes, 0);
            this.ctx.storage.transactionSync(() => {
              for (const row of expired) for (let index = 0; index < row.parts; index++)
                this.ctx.storage.kv.delete('task-result:' + row.key + ':' + index);
              this.ctx.storage.kv.put('head', current);
            });
            if (this.leased) this.leased.stored = JSON.stringify(current);
            await this.ctx.storage.sync();
          }
          await this.scheduleAlarm(Math.min(current.expiresAt, current.materialIntent?.expiresAt || Infinity, current.pairing?.nextExpiry ?? Infinity, this.live.nextAlarm(),
            ...(current.taskResults || []).map(row => row.expiresAt), ...(current.exports || []).map(row => row.expiresAt), ...stops.map(row => row.expiresAt)));
        }
      }
    });
  }
}

