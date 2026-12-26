import assert from 'node:assert/strict';
import { File } from 'node:buffer';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { adaptOpusHtmlForScheme, OPUS_IOS_ORIGIN } from './stage-opus.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const html = adaptOpusHtmlForScheme(fs.readFileSync(path.join(here, '..', '..', 'apps', 'opus-converter', 'Opus.html'), 'utf8'));
const script = id => new RegExp(`<script\\b[^>]*\\bid="${id}"[^>]*>([\\s\\S]*?)<\\/script>`).exec(html)[1];

function wav(seconds, rate = 48000) {
  const bytes = Buffer.alloc(44 + seconds * rate * 2);
  bytes.write('RIFF', 0); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(rate, 24); bytes.writeUInt32LE(rate * 2, 28); bytes.writeUInt16LE(2, 32); bytes.writeUInt16LE(16, 34);
  bytes.write('data', 36); bytes.writeUInt32LE(bytes.length - 44, 40);
  for (let i = 0; i < seconds * rate; i++) bytes.writeInt16LE(Math.round(Math.sin(i / 17) * 9000), 44 + i * 2);
  return bytes;
}

function phone(source) {
  const token = 'a'.repeat(32), files = new Map([['b'.repeat(32), source]]);
  const host = {
    sealed: 0,
    postMessage(raw) {
      const { id, operation, arguments: args } = JSON.parse(raw);
      let result = {};
      if (operation === 'platform.state') result = { capabilityToken: 'c'.repeat(32), files: [] };
      if (operation === 'files.begin') {
        files.set(token, Buffer.alloc(0));
        result = { token, chunkBytes: 262144, writeUrl: `${OPUS_IOS_ORIGIN}/outputs/${token}/chunk`, readUrl: `${OPUS_IOS_ORIGIN}/imports/${token}/media` };
      }
      if (operation === 'files.seal') { host.sealed = files.get(token).length; result = { token, size: args.size }; }
      queueMicrotask(() => host.onmessage({ data: { type: 'response', id, ok: true, result } }));
    },
  };
  const fetch = async (url, init = {}) => {
    const at = new URL(url), query = name => Number(at.searchParams.get(name)), name = at.pathname.split('/')[2];
    if (init.method === 'POST') {
      const offset = query('offset'), body = Buffer.from(init.body), old = files.get(name);
      const next = Buffer.alloc(Math.max(old.length, offset + body.length));
      old.copy(next); body.copy(next, offset); files.set(name, next);
      return Response.json({ offset: offset + body.length });
    }
    const whole = files.get(name), part = whole.subarray(query('start'), query('end'));
    return new Response(part, { headers: { 'X-Opus-Range': `${query('start')}-${query('start') + part.length}/${whole.length}` } });
  };
  return { host, fetch };
}

function context(extra) {
  const ctx = vm.createContext({ console, require: createRequire(import.meta.url), process, Blob, File, TextEncoder, TextDecoder, ReadableStream,
    WritableStream, DecompressionStream, Response, AbortController, DOMException, URL, WebAssembly, performance, setTimeout, clearTimeout,
    queueMicrotask, Uint8Array, ArrayBuffer, ...extra });
  ctx.globalThis = ctx.self = ctx;
  return ctx;
}

async function convertOnPhone(most) {
  const source = wav(6), { host, fetch } = phone(source);
  const page = context({ fetch, RapierHost: host, __OPUS_NATIVE_SWITCH: true, navigator: {}, document: {},
    location: { origin: OPUS_IOS_ORIGIN, href: `${OPUS_IOS_ORIGIN}/Opus.html` } });
  vm.runInContext(script('platform-source'), page);
  const stream = await page.OpusPlatform.createOutput('Interview.wav', 'audio/wav');

  const worker = context({ fetch, origin: OPUS_IOS_ORIGIN, location: { origin: OPUS_IOS_ORIGIN, href: `blob:${OPUS_IOS_ORIGIN}/1` } });
  for (const id of ['mediabunny-source', 'codec-source', 'config-source', 'engine-source', 'preview-source', 'worker-app-source'])
    vm.runInContext(script(id), worker);
  vm.runInContext(`{
    const next = Mediabunny.EncodedPacketSink.prototype.getNextPacket;
    Mediabunny.EncodedPacketSink.prototype.getNextPacket = async function (...args) {
      const packet = await next.apply(this, args);
      return packet && packet.timestamp < ${most} ? packet : null;
    };
  }`, worker);
  return new Promise((resolve, reject) => {
    worker.postMessage = async message => {
      if (message.type === 'response') {
        if (message.ok) resolve({ size: message.value.size, sealed: host.sealed });
        else reject(Object.assign(new Error(message.error.message), { name: message.error.name }));
      }
      if (message.type !== 'output') return;
      const reply = { type: 'output-response', id: message.id, requestId: message.requestId };
      try {
        const value = message.action === 'write' ? await stream.write(message.position, message.bytes)
          : message.action === 'finish' ? await stream.finish(message.size, message.mime) : await stream.abort();
        worker.onmessage({ data: { ...reply, ok: true, value } });
      } catch (error) { worker.onmessage({ data: { ...reply, ok: false, error } }); }
    };
    worker.onmessage({ data: { type: 'convert', id: 1, sourceId: 1, format: 'wav', convert: false,
      file: { name: 'Interview.wav', size: source.length, type: 'audio/wav', iosLoopback: true, nativeUrl: `${OPUS_IOS_ORIGIN}/imports/${'b'.repeat(32)}/media` },
      nativeOutput: { token: stream.token, chunkBytes: stream.chunkBytes, readUrl: stream.readUrl } } });
  });
}

test('the iPhone reads its new file again before it is done', async () => {
  const whole = await convertOnPhone(99);
  assert.equal(whole.size, whole.sealed);
  assert.ok(whole.sealed >= 6 * 48000 * 2);
  await assert.rejects(convertOnPhone(3), { name: 'IncompleteOutputError' });
});
