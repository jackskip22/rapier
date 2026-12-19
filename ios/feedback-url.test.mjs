// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {receiveFeedback} from '../feedback-server.js';

const fixtures = JSON.parse(readFileSync(
  new URL('./WatercolorTests/FeedbackURLFixtures.json', import.meta.url), 'utf8'));
assert.equal(fixtures.schemaVersion, 1);

function requestFor(payload) {
  return new Request('https://rapier.website/api/feedback', {
    method: 'POST',
    headers: {'content-type': 'application/json', origin: 'https://rapier.website'},
    body: JSON.stringify(payload),
  });
}

function storedReportDB(payload) {
  const rows = new Map([[payload.id, structuredClone(payload)]]);
  const reads = [];
  return {
    reads,
    prepare(sql) {
      assert.match(sql, /^SELECT id,kind,message,version,source FROM feedback WHERE id\s*=\s*\?$/);
      return {
        bind(id) {
          return {
            async first() {
              reads.push(id);
              return structuredClone(rows.get(id) ?? null);
            },
          };
        },
      };
    },
    batch() {
      assert.fail('A matching stored fixture must not write a second feedback report');
    },
  };
}

for (const fixture of fixtures.valid) {
  test(`native Feedback URL is accepted by the real receiver: ${fixture.name}`, async () => {
    const url = new URL(fixture.expectedURL);
    assert.equal(url.origin, 'https://rapier.website');
    assert.equal(url.pathname, '/feedback');
    assert.equal(url.search, '');
    assert.equal(url.username, '');
    assert.equal(url.password, '');
    assert.ok(url.hash.startsWith('#r='));
    const encoded = url.hash.slice(3);
    assert.match(encoded, /^[A-Za-z0-9_-]+$/, 'base64url must have no padding or URL escapes');
    const bytes = Buffer.from(encoded, 'base64url');
    assert.equal(encoded, bytes.toString('base64url'));
    assert.ok(bytes.length <= 3800, 'The browser handoff JSON must fit its byte limit');
    const canonicalJSON = new TextDecoder('utf-8', {fatal: true}).decode(bytes);
    const payload = JSON.parse(canonicalJSON);
    assert.deepEqual(payload, fixture.expectedPayload);
    assert.equal(canonicalJSON, JSON.stringify(fixture.expectedPayload));
    assert.deepEqual(Object.keys(payload), ['id', 'kind', 'message', 'source', 'version']);
    assert.equal(payload.message, fixture.input.message.trim());
    assert.equal(payload.version, fixture.input.version);
    assert.equal(payload.id, fixture.input.id);
    assert.equal(payload.kind, 'bug');
    assert.equal(payload.source, 'watercolor-ios');

    const db = storedReportDB(fixture.expectedPayload);
    const response = await receiveFeedback(requestFor(payload), {FEEDBACK_DB: db});
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {received: true, id: fixture.input.id});
    assert.deepEqual(db.reads, [fixture.input.id]);
  });
}

const invalidPayloads = [
  ['empty message', {message: ' \n\t '}, 'invalid report'],
  ['message over 1600 UTF-16 units', {message: 'a'.repeat(1601)}, 'invalid report'],
  ['message over 3000 UTF-8 bytes', {message: '界'.repeat(1001)}, 'invalid report'],
  ['empty version', {version: ''}, 'invalid report'],
  ['version punctuation outside the contract', {version: '1.2.82+build'}, 'invalid report'],
  ['version over 40 characters', {version: 'a'.repeat(41)}, 'invalid report'],
  ['empty source', {source: ''}, 'invalid report'],
  ['source punctuation outside the contract', {source: 'watercolor_ios'}, 'invalid report'],
  ['source over 32 characters', {source: 'a'.repeat(33)}, 'invalid report'],
  ['UUID with a non-v4 version', {id: '01234567-89ab-5cde-8fab-0123456789ab'}, 'invalid report id'],
  ['UUID with an invalid variant', {id: '01234567-89ab-4cde-7fab-0123456789ab'}, 'invalid report id'],
  ['UUID with a non-hex digit', {id: 'g1234567-89ab-4cde-8fab-0123456789ab'}, 'invalid report id'],
];

for (const [name, patch, error] of invalidPayloads) {
  test(`the real receiver rejects ${name} before reading the DB`, async () => {
    let dbReads = 0;
    const db = {
      prepare() {
        dbReads++;
        throw new Error('Invalid payloads must not reach storage');
      },
    };
    const payload = {...fixtures.valid[0].expectedPayload, ...patch};
    const response = await receiveFeedback(requestFor(payload), {FEEDBACK_DB: db});
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), {error});
    assert.equal(dbReads, 0);
  });
}

test('Swift feedback sheet carries the exact reply note once and links github.com/jackskip22', async () => {
  const {readFileSync: readSwift} = await import('node:fs');
  const swiftSrc = readSwift(new URL("./Watercolor/Native/WatercolorFeedbackSheet.swift", import.meta.url), 'utf8');
  const expected = "All feedback is received and actioned, but I cannot reply to these anonymous reports. If you would like a response, or if you have a more serious bug or feature request, please open an issue or discussion on GitHub instead: github.com/jackskip22";
  assert.equal(swiftSrc.split(expected).length - 1, 1);
  assert.ok(swiftSrc.includes('https://github.com/jackskip22'));
  assert.ok(swiftSrc.includes('attributedNote'));
});
