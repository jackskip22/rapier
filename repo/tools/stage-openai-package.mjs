#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
import {cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync} from 'node:fs';
import {basename, dirname, join, relative, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {checkInstalledPlugin} from './plugin-package.mjs';
import {checkPublicTree} from './public-package-boundary.mjs';
import {mcpDescriptors, publishedSchema, UI_RESOURCE} from '../agent/catalog.mjs';

function updateReview(testCases) {
  return {status: 'NOT RUN', test_cases: structuredClone(testCases), host_acceptance: {
    status: 'NOT RUN',
    target: 'Installed ChatGPT package 1.2.5 or later at the approved /mcp URL. Run in the actual host. A fixed-iframe harness is not acceptance.',
    cases: [
      ['inline-first-editor', 'Open the supplied Markdown fixture in a new chat with one intended Rapier installation selected.',
        'A populated editor appears inline with one active document surface. A launcher or pill alone does not pass. Record the installed version, tool name, resource URI and actual initial display mode.'],
      ['repeated-open', 'Resume the same document twice across turns, then read and make one focused edit.',
        'One authoritative editor remains, with no duplicate controls or stale second document. Readback contains the edit and later human work. Caret and scroll do not reset unexpectedly.'],
      ['bounded-scroll', 'Open a document longer than the viewport. Scroll to the last paragraph and back, type there and read back the exact source.',
        'One bounded scrolling editor keeps all text reachable and the conversation usable. Exercise desktop wheel or trackpad and phone touch separately. Record actual-host results.'],
      ['fullscreen-return', 'Expand the same editor through a host-supported mode, type, collapse and navigate back.',
        'The same document, source and selection remain coherent. No second unsynchronized editor or human edit is lost. Record unavailable modes honestly. Metadata alone is not proof.'],
    ].map(([id, description, expected_behavior]) => ({id, status: 'NOT RUN', description, expected_behavior})),
  }};
}

export const OPENAI_PACKAGE_ENDPOINT = 'https://mcp.rapier.website/mcp';
export const STARTERS = Object.freeze([
  'Write a weekend garden plan in Rapier, tighten it, and show me both versions side by side.',
  'Draw a flowchart in Rapier of how a web request works, with boxes I can move around.',
  'Write a day-hike packing list in Rapier and export it as an HTML file I can edit offline.',
]);
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
export const LISTING_WORDS = Object.freeze(JSON.parse(readFileSync(new URL('./openai-listing-words.json', import.meta.url), 'utf8')));
const REFUSED_CLAIMS = [/\bin 20 years\b/i, /other encoders/i, /\bthan (?:other|any|the rest|most)\b/i, /\b(?:better|smaller|faster|lighter|sharper|cheaper|safer|easier) than\b/i, /\bunlike\b/i];
export function refuseListingClaims(manifest) {
  const extension = manifest.extensions?.['com.openai'] || {};
  const texts = [manifest.description, extension.interface?.shortDescription, extension.interface?.longDescription,
    extension.publication?.release_notes, ...(extension.interface?.defaultPrompt || [])];
  for (const text of texts) for (const claim of REFUSED_CLAIMS)
    if (typeof text === 'string' && claim.test(text)) throw new Error('ChatGPT listing text carries a claim OpenAI refuses (' + claim + '): ' + text.slice(0, 120));
}
const json = path => JSON.parse(readFileSync(path, 'utf8'));
const write = (path, text) => { mkdirSync(dirname(path), {recursive: true}); writeFileSync(path, text); };
const writeJson = (path, value) => write(path, JSON.stringify(value, null, 2) + '\n');
const inside = (root, path) => { const part = relative(root, path); return part === '' || !part.startsWith('../') && part !== '..' && !part.startsWith('/'); };
function physicalPath(path) {
  const tail = [];
  while (!lstatSync(path, {throwIfNoEntry: false})) {
    tail.unshift(basename(path));
    const parent = dirname(path);
    if (parent === path) throw new Error('No existing output ancestor');
    path = parent;
  }
  return resolve(realpathSync(path), ...tail);
}
function files(root) {
  return readdirSync(root, {withFileTypes: true}).flatMap(entry => {
    if (entry.isSymbolicLink()) throw new Error('Symlink refused: ' + entry.name);
    const path = join(root, entry.name);
    return entry.isDirectory() ? files(path) : [path];
  }).sort();
}

export function checkedRuntimeContract(contract, canonicalTools) {
  if (!contract || contract.endpoint !== OPENAI_PACKAGE_ENDPOINT || typeof contract.sourceCommit !== 'string' ||
      !/^[a-f0-9]{40}$/.test(contract.sourceCommit) || !Array.isArray(contract.tools))
    throw new Error('Staging requires the complete runtime contract and immutable sourceCommit');
  const names = canonicalTools.map(tool => tool.name), actualNames = contract.tools.map(tool => tool?.name);
  if (canonicalTools.length !== 8 || new Set(names).size !== names.length || actualNames.length !== names.length ||
      new Set(actualNames).size !== names.length || actualNames.some(name => !names.includes(name)))
    throw new Error('Runtime contract must contain exactly the shared eight tools');
  for (const tool of canonicalTools) {
    if (JSON.stringify(contract.tools.find(value => value.name === tool.name)) !== JSON.stringify(tool))
      throw new Error('Runtime contract differs from the complete current tool: ' + tool.name);
  }
  return structuredClone(contract.tools);
}

export function checkedReviewCases(cases, tools) {
  const names = new Set(tools.map(tool => tool.name));
  for (const [kind, count, fields] of [
    ['positive', 5, ['description', 'prompt', 'tools_triggered', 'expected_behavior']],
    ['negative', 3, ['description', 'prompt']],
  ]) {
    if (!Array.isArray(cases?.[kind]) || cases[kind].length !== count)
      throw new Error('Explicit review cases require five positive and three negative cases');
    for (const row of cases[kind]) {
      if (!row || fields.some(field => typeof row[field] !== 'string' || !row[field].trim()))
        throw new Error('Review cases require nonblank text fields');
      if (kind === 'positive' && row.tools_triggered.split(/\s*,\s*/).some(name => !names.has(name)))
        throw new Error('Review cases must use only the current tool names');
    }
  }
  return structuredClone(cases);
}

export function stageOpenAiPackage({source, approved, out, version, endpoint, contract, reviewCases}) {
  source = realpathSync(resolve(source)); approved = realpathSync(resolve(approved)); out = physicalPath(resolve(out));
  if (endpoint !== OPENAI_PACKAGE_ENDPOINT) throw new Error('Use the approved same ChatGPT endpoint');
  if (typeof version !== 'string' || !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version))
    throw new Error('An explicit numeric package version is required');
  const [major, minor, patch] = version.split('.').map(Number);
  if (major < 1 || major === 1 && (minor < 2 || minor === 2 && patch < 5))
    throw new Error('The permanent package version must be at least 1.2.5');
  if (existsSync(out) || inside(source, out) || inside(approved, out)) throw new Error('Output must be a new directory outside both inputs');
  checkPublicTree(source); checkPublicTree(approved);
  const input = checkInstalledPlugin(source, 'agent');
  if (input.problems.length) throw new Error('Invalid source snapshot: ' + input.problems.join('; '));
  const sourceIdentity = json(join(source, 'SKILLS.json')), manifest = json(join(approved, 'plugin.json'));
  const oldMcp = json(join(approved, 'mcp.json'));
  if (manifest.name !== 'rapier' || oldMcp.mcpServers?.rapier?.url !== 'https://mcp.rapier.website/mcp') throw new Error('Approved Rapier identity is required');
  if (!manifest.extensions?.['com.openai']?.review || !manifest.extensions?.['com.openai']?.publication) throw new Error('Approved review and publication metadata are required');
  if (version === manifest.version) throw new Error('The update must use a new package version');
  if (sourceIdentity.endpoint !== endpoint || (sourceIdentity.packageVersion || sourceIdentity.release) !== version)
    throw new Error('Use a canonical shared snapshot staged for this endpoint and package version');
  const catalogue = json(join(source, 'skills/rapier-agent-door/references/AGENT-TOOLS.json'));
  const canonical = mcpDescriptors({uiResource: UI_RESOURCE}).map(tool => ({...tool, inputSchema: publishedSchema(tool.inputSchema)}));
  if (JSON.stringify(catalogue.mcp) !== JSON.stringify(canonical))
    throw new Error('The shared catalogue differs from the canonical generator');
  if (JSON.stringify(catalogue.mcp.map(tool => tool.name)) !== JSON.stringify(['open', 'read', 'edit', 'undo', 'show', 'export','convert','feedback']))
    throw new Error('The canonical catalogue must contain the shared eight tools');
  const tools = checkedRuntimeContract(contract, canonical);
  const testCases = checkedReviewCases(reviewCases, tools);
  const presentation = manifest.extensions['com.openai'].interface;
  for (const field of ['websiteURL', 'supportURL', 'privacyPolicyURL', 'termsOfServiceURL']) {
    const value = presentation?.[field];
    let url; try { url = new URL(value); } catch { }
    if (typeof value !== 'string' || value.length > 1024 || url?.protocol !== 'https:' || url.username || url.password)
      throw new Error('Invalid approved public URL: ' + field);
  }
  for (const field of ['composerIcon', 'logo']) {
    const asset = presentation[field], path = typeof asset === 'string' ? resolve(approved, asset) : null;
    if (!path || !asset.startsWith('./') || !inside(approved, path) || !lstatSync(path, {throwIfNoEntry: false})?.isFile())
      throw new Error('Invalid approved asset path: ' + field);
  }
  const destination = out;
  mkdirSync(dirname(destination), {recursive: true});
  out = mkdtempSync(join(dirname(destination), '.rapier-package-'));
  try {
    for (const name of ['skills', 'SKILLS.json', 'LICENSE', 'PRIVACY.md']) cpSync(join(source, name), join(out, name), {recursive: true});
    manifest.version = version;
    manifest.repository = 'https://github.com/jackskip22/rapier-plugins';
    const extension = manifest.extensions['com.openai'];
    manifest.description = LISTING_WORDS.description;
    manifest.keywords = [...new Set([...manifest.keywords, 'art', 'painting', 'collaboration', 'jpeg xl', 'image converter'])];
    extension.interface.displayName = 'Rapier - Markdown Editor & Art';
    extension.interface.shortDescription = LISTING_WORDS.shortDescription;
    extension.interface.defaultPrompt = [...STARTERS];
    extension.interface.longDescription = LISTING_WORDS.longDescription;
    extension.publication.release_notes = 'Rapier ' + version + ': trace pictures to SVG and convert them to JPEG XL right in the chat. Rapier also paints watercolor and knows when it fits: documents, notes and diagrams you keep editing.';
    extension.review = {...extension.review, test_cases: testCases};
    refuseListingClaims(manifest);
    for (const field of ['composerIcon', 'logo']) {
      const asset = extension.interface[field];
      const target = join(out, asset); mkdirSync(dirname(target), {recursive: true}); cpSync(join(approved, asset), target);
    }
    writeJson(join(out, 'plugin.json'), manifest);
    writeJson(join(out, 'mcp.json'), {$schema: 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json', mcpServers: {rapier: {type: 'streamable-http', url: endpoint}}});
    writeJson(join(out, 'UPDATE-REVIEW.json'), updateReview(testCases));
    checkPublicTree(out);
    const checked = checkInstalledPlugin(out, 'openai');
    if (checked.problems.length) throw new Error('Invalid OpenAI package: ' + checked.problems.join('; '));
    const receipt = {out: destination, version, endpoint, snapshotId: sourceIdentity.snapshotId, tools: tools.length, files: files(out).length,
      sourceSnapshot: sourceIdentity.snapshotId, offlinePackages: sourceIdentity.packages,
      validation: 'package-only', submissionReady: false,
      contractSourceCommit: contract.sourceCommit, toolsSha256: sha(JSON.stringify(tools)), reviewCasesSha256: sha(JSON.stringify(testCases)),
      remaining: ['Current hosted guide and inline-editor journeys', 'Evidence for the supplied five positive and three negative cases, including the converter', 'Lead approval before upload']};
    if (lstatSync(destination, {throwIfNoEntry: false})) throw new Error('Output appeared during staging');
    renameSync(out, destination);
    return receipt;
  } catch (error) {
    rmSync(out, {recursive: true, force: true});
    throw error;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2), read = key => { const i = args.indexOf('--' + key); return i < 0 ? undefined : args[i + 1]; };
  console.log(JSON.stringify(stageOpenAiPackage({source: read('source'), approved: read('approved'), out: read('out'), version: read('version'), endpoint: read('endpoint'), ...(read('contract') ? {contract: json(read('contract'))} : {}), ...(read('review-cases') ? {reviewCases: json(read('review-cases'))} : {})}), null, 2));
}
