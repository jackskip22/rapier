// SPDX-License-Identifier: AGPL-3.0-only
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {handleMcp, PROTOCOL_VERSION} from '../mcp/worker.mjs';
import {stubRuntime, realBudgetBinding, rpc, editorKeyFromPage, toolValue, operationId} from './witnesses/_hosted-lib.mjs';

const ORIGIN = 'https://rapier.example';
const page = async (env, id, name, args, cookie = '', address = '192.0.2.1') => {
	const response = await handleMcp(new Request(ORIGIN + '/editor/' + id, {method: 'POST', headers: {'Content-Type': 'application/json', Accept: 'application/json, text/event-stream',
		'MCP-Protocol-Version': PROTOCOL_VERSION, Origin: ORIGIN, 'Sec-Fetch-Site': 'same-origin', 'CF-Connecting-IP': address, ...(cookie ? {Cookie: cookie} : {})},
		body: JSON.stringify({jsonrpc: '2.0', id: operationId('page'), method: 'tools/call', params: {name, arguments: args}})}), env);
	return {headers: response.headers, value: toolValue((await response.json()).result)};
};
const cookieOf = (response, prefix) => response.headers.getSetCookie().map(value => value.split(';')[0]).find(value => value.startsWith(prefix) && !value.endsWith('=')) || '';
async function workspace() {
	const env = stubRuntime({BUDGET: realBudgetBinding()});
	const opened = toolValue((await rpc(env, 'tools/call', {name: 'open', arguments: {text: 'Shared.\n'}})).result);
	const id = new URL(opened.editor_url).pathname.slice(3), editorKey = await editorKeyFromPage(env, opened.document);
	const view = async (name, args = {}) => toolValue((await rpc(env, 'tools/call', {name, arguments: {document: opened.document, editorKey, ...args}})).result);
	const browser = async (address = '192.0.2.1') => {
		const asked = await page(env, id, 'document.pair_status', {document: id}, '', address);
		return {cookie: cookieOf(asked, 'rapier_pairing_' + id), code: asked.value.pairingCode};
	};
	const allow = async held => { const answer = await page(env, id, 'document.pair_status', {document: id, decision: 'allow'}, held.cookie); return {...answer.value, session: cookieOf(answer, 'rapier_pair_' + id)}; };
	return {env, opened, id, editorKey, view, browser, allow};
}

test('the editor approves the one waiting browser; that browser\'s ALLOW collects, once', async () => {
	const w = await workspace(), held = await w.browser();
	const listed = await w.view('document.pair_pending');
	assert.equal(listed.pending.length, 1);
	assert.equal(listed.pending[0].code, held.code);
	assert.match(listed.pending[0].requestId, /^[a-f0-9]{64}$/);
	assert.equal(JSON.stringify(listed).includes(held.cookie.split('=')[1]), false, 'the list carries no browser secret');
	const approved = await w.view('document.pair_confirm', {requestId: listed.pending[0].requestId, code: held.code});
	assert.equal(approved.outcome, 'confirmation_required', JSON.stringify(approved));
	assert.equal((await w.view('document.pair_confirm', {requestId: listed.pending[0].requestId, code: held.code})).reason, 'pairing_request_gone', 'a repeat approval is refused');
	const status = await page(w.env, w.id, 'document.pair_status', {document: w.id}, held.cookie);
	assert.equal(status.value.outcome, 'confirmation_required', 'approval grants nothing until the browser chooses');
	const collected = await w.allow(held);
	assert.equal(collected.outcome, 'paired');
	assert.ok(collected.session, 'ALLOW collects the day\'s session');
	const again = await w.allow(held);
	assert.notEqual(again.outcome, 'paired', 'a second collection finds nothing');
	assert.equal((await w.view('document.pair_pending')).pending.length, 0);
});

test('two waiting browsers: no approval; a wrong code or a replaced request is refused', async () => {
	const w = await workspace(), first = await w.browser('192.0.2.1'), second = await w.browser('192.0.2.2');
	const listed = (await w.view('document.pair_pending')).pending;
	assert.equal(listed.length, 2);
	const row = listed.find(entry => entry.code === first.code);
	assert.equal((await w.view('document.pair_confirm', {requestId: row.requestId, code: first.code})).reason, 'pairing_requests_several');
	assert.equal((await w.view('document.pair_confirm', {requestId: row.requestId, code: second.code})).reason, 'pairing_request_changed');
	assert.equal((await w.view('document.pair_confirm', {requestId: 'f'.repeat(64), code: first.code})).reason, 'pairing_request_gone');
	assert.equal((await page(w.env, w.id, 'document.pair_status', {document: w.id, decision: 'allow'}, first.cookie)).value.reason, 'pairing_not_ready', 'nothing was approved');
});

test('an expired request is refused; a caller without the editor key is refused', async () => {
	const w = await workspace(), held = await w.browser();
	const {requestId} = (await w.view('document.pair_pending')).pending[0];
	const real = Date.now;
	try {
		Date.now = () => real() + 61000;
		assert.equal((await w.view('document.pair_confirm', {requestId, code: held.code})).reason, 'pairing_request_gone');
	} finally { Date.now = real; }
	const anonymous = toolValue((await rpc(w.env, 'tools/call', {name: 'document.pair_confirm', arguments: {document: w.opened.document, editorKey: 'ek1.x.1.y', requestId, code: held.code}})).result);
	assert.notEqual(anonymous?.outcome, 'confirmation_required', 'a forged key approves nothing: ' + JSON.stringify(anonymous));
	assert.ok(['HUMAN_AUTHORITY_REQUIRED', 'INVALID_DOCUMENT_INPUT'].includes(anonymous?.code) || anonymous?.outcome === 'refused' || anonymous === undefined, JSON.stringify(anonymous));
});

test('Disconnect between approval and collection retires the approval', async () => {
	const w = await workspace(), held = await w.browser();
	const {requestId} = (await w.view('document.pair_pending')).pending[0];
	assert.equal((await w.view('document.pair_confirm', {requestId, code: held.code})).outcome, 'confirmation_required');
	const rotated = await w.view('document.rotate_capability');
	assert.equal(rotated.rotated, true, JSON.stringify(rotated));
	assert.equal((await page(w.env, w.id, 'document.pair_status', {document: w.id, decision: 'allow'}, held.cookie)).value.reason, 'pairing_not_ready');
});

async function clockJumpsDuringAuthority(w, run) {
	const real = Date.now, instance = [...w.env.__instances.values()].find(row => row.ctx.storage.kv.get('head'));
	const original = instance.assertAuthority;
	let offset = 0;
	Date.now = () => real() + offset;
	instance.assertAuthority = async function (...args) { const value = await original.apply(this, args); if (args.length === 1) offset = 61000; return value; };
	try { return await run(); } finally { Date.now = real; instance.assertAuthority = original; }
}
test('an approval or a typed code that expires during the authority check is refused', async () => {
	const w = await workspace(), held = await w.browser();
	const {requestId} = (await w.view('document.pair_pending')).pending[0];
	const viewed = await clockJumpsDuringAuthority(w, () => w.view('document.pair_confirm', {requestId, code: held.code}));
	assert.equal(viewed.reason, 'pairing_request_gone', JSON.stringify(viewed));
	const v = await workspace(), typed = await v.browser();
	const shown = await clockJumpsDuringAuthority(v, async () => toolValue((await rpc(v.env, 'tools/call', {name: 'show', arguments: {target: 'pair', document: v.opened.document, code: typed.code}})).result));
	assert.notEqual(shown.outcome, 'confirmation_required', JSON.stringify(shown));
	assert.equal(shown.reason, 'pairing_code_unknown', JSON.stringify(shown));
});

test('a browser is told inChat only after the chat view called', async () => {
	const w = await workspace();
	const first = await page(w.env, w.id, 'document.pair_status', {document: w.id});
	assert.equal(first.value.outcome, 'waiting');
	assert.equal(first.value.inChat, undefined, 'no view has called yet');
	const held = {cookie: cookieOf(first, 'rapier_pairing_' + w.id), code: first.value.pairingCode};
	await w.view('document.pair_pending');
	const again = await page(w.env, w.id, 'document.pair_status', {document: w.id}, held.cookie);
	assert.equal(again.value.outcome, 'waiting');
	assert.equal(again.value.inChat, true);
	const real = Date.now;
	try { Date.now = () => real() + 601000;
		const later = await page(w.env, w.id, 'document.pair_status', {document: w.id}, '', '192.0.2.9');
		assert.equal(later.value.inChat, undefined, 'ten minutes after the view, the typed words return');
	} finally { Date.now = real; }
});
