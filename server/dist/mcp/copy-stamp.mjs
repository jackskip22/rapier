// SPDX-License-Identifier: AGPL-3.0-only
import {editorSecretUsable, editorSecretHmacKey} from './editor-keys.mjs';
import {fromBase64url} from '../agent/door-identity.mjs';
import {sourceHash} from './custody-wire.mjs';
import {createKernel, createState} from '../agent/kernel.mjs';
import {createCommentSourceOwner} from '../spec/md-comments.mjs';
import {fencedBlocks} from '../agent/text-surface.mjs';
import {analyzeMarkdown, checkMarkdownReferences} from '../agent/markdown-server.mjs';

const STAMP = /^r([cp])1\.([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.(0|[1-9][0-9]{0,14})\.([A-Za-z0-9_-]{43})$/;
const encoder = new TextEncoder();

const body = (documentId, revision, hash, paged) => encoder.encode(documentId + '.' + revision + '.' + hash + (paged ? '.page' : ''));

export async function copyStamp(secret, documentId, revision, hash, paged) {
  if (!editorSecretUsable(secret) || !/^[a-f0-9]{64}$/.test(hash || '')) return null;
  const key = await editorSecretHmacKey(secret, 'rapier-copy-stamp-v1:');
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, body(documentId, revision, hash, paged)));
  return (paged ? 'rp1.' : 'rc1.') + documentId + '.' + revision + '.' + btoa(String.fromCharCode(...mac)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export async function stampedCopy(secret, stamp, text) {
  const found = typeof stamp === 'string' && typeof text === 'string' && editorSecretUsable(secret) ? STAMP.exec(stamp) : null;
  if (!found || !Number.isSafeInteger(Number(found[3]))) return null;
  const key = await editorSecretHmacKey(secret, 'rapier-copy-stamp-v1:');
  const paged = found[1] === 'p';
  return await crypto.subtle.verify('HMAC', key, fromBase64url(found[4]), body(found[2], found[3], sourceHash(text), paged))
    ? {documentId: found[2], revision: Number(found[3]), paged} : null;
}

const shownBlocks = text => { try { return fencedBlocks(text).filter(block => block.kind !== 'html'); } catch (_) { return []; } };
export async function storedText(text, filename) {
  const blocks = shownBlocks(text);
  if (!blocks.length) return null;
  try {
    const kernel = createKernel({state: createState({documentId: crypto.randomUUID(), filename: filename ?? 'Untitled.md', text: ''}),
      host: {retainHistory: true, liveSession: true, markdown: analyzeMarkdown, referenceCheck: checkMarkdownReferences},
      clock: Date.now, mintId: prefix => prefix + crypto.randomUUID().replaceAll('-', '')});
    const made = await kernel.invoke('edit', {revision: 0, changes: [{text}]}, {actor: 'agent', principal: 'copy', transport: 'mcp'});
    if (made.outcome !== 'applied') return null;
    const source = kernel.snapshot().text, comments = new Map(blocks.filter(block => block.kind === 'rapier-comment').map(block => [block.id, block]));
    if (!comments.size) return source;
    const owner = createCommentSourceOwner(), parsed = owner.parseComments(source);
    const record = owner.writeComments(source, parsed.threads.map(thread => comments.has(thread.id)
      ? {...thread, messages: JSON.parse(comments.get(thread.id).body).messages} : thread), parsed);
    return record ? source.slice(0, record.pos) + record.inserted + source.slice(record.pos + record.removed.length) : source;
  } catch (_) { return null; }
}

function shownInPart(text, stored) {
  if (/<!-- rapier-image:[a-f0-9]{64} -->/.test(text)) return true;
  const blocks = shownBlocks(text), signed = block => { try { return block.attrs?.signed !== undefined || JSON.parse(block.body || '{}').signed === true; } catch (_) { return true; } };
  if (blocks.length && stored === null || blocks.some(block => block.kind === 'rapier-signature' && signed(block))) return true;
  if (blocks.some(block => block.kind === 'rapier-comment' && JSON.parse(block.body).messages?.some(row => row.author?.kind !== 'agent'))) return true;
  const words = (stored ?? text).replace(/^( {0,3})(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:\n {0,3}\2[`~]*[ \t]*(?=\n|$)|$)/gm, '').replace(/`[^`\n]+`/g, '');
  const named = new Set([...words.matchAll(/^ {0,3}\[([^\]\n]+)\]:/gm)].map(row => row[1].toLowerCase()));
  return [...words.matchAll(/!\[[^\]\n]*\]\[([^\]\n]+)\]/g)].some(row => !named.has(row[1].toLowerCase()));
}

export async function handedBack(secret, stamp, text, filename) {
  const proven = await stampedCopy(secret, stamp, text);
  if (proven) return {text, proven};
  const stored = await storedText(text, filename), copy = stored === null ? null : await stampedCopy(secret, stamp, stored);
  return {text: stored ?? text, proven: copy, inPart: !copy && shownInPart(text, stored)};
}
