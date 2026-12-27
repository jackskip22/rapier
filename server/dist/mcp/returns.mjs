// SPDX-License-Identifier: AGPL-3.0-only
import {base64url} from '../agent/door-identity.mjs';
import {sha256} from '../kit/ledger/hash.mjs';
import {editorSecretUsable, editorSecretHmacKey} from './editor-keys.mjs';
import {fingerprintOf} from './stamp.mjs';

const FORM = /^(rpret_(u?[a-f0-9]{64})\.([a-f0-9]{32})\.([0-9a-z]{8,9})\.([A-Za-z0-9_-]{22}))\.([A-Za-z0-9_-]{22})$/;
const OWNED = /^rpret_(u?[a-f0-9]{64})\.(return_[a-f0-9]{32})$/;
const seal = async (secret, body) => base64url(new Uint8Array(await crypto.subtle.sign('HMAC', await editorSecretHmacKey(secret, 'rapier-return-v1:'), new TextEncoder().encode(body))).subarray(0, 16));

export async function sealReturn(secret, {address, id, expiresAt, capabilityHash}) {
	const body = `rpret_${address}.${id.slice('return_'.length)}.${expiresAt.toString(36)}.${fingerprintOf(capabilityHash)}`;
	return body + '.' + await seal(secret, body);
}
export async function openReturn(secret, token) {
	const found = editorSecretUsable(secret) ? FORM.exec(token) : null;
	if (!found) return null;
	const right = await seal(secret, found[1]);
	let differs = 0;
	for (let i = 0; i < right.length; i++) differs |= right.charCodeAt(i) ^ found[6].charCodeAt(i);
	return differs ? null : {address: found[2], id: 'return_' + found[3], expiresAt: parseInt(found[4], 36), value: found[5]};
}
export const ownedReturn = token => { const found = OWNED.exec(token); return found && {address: found[1], id: found[2]}; };
export const returnIsOf = (claims, head) => claims.owner ? !head.bearer && head.ownerKey === claims.owner : fingerprintOf(head.capabilityHash) === claims.value;

export const senderOf = claims => 'return_' + sha256(claims.id + '.' + (claims.owner ? 'owner' : claims.from)).slice(0, 32);

export function closedLine(code, reason) {
	const [client, server] = Object.values(new WebSocketPair());
	server.accept(); server.close(code, reason);
	return new Response(null, {status: 101, webSocket: client});
}

export const RETURN_WAIT_MS = 20000, RETURN_LINES = 16;
export const RETURN_KEPT_MS = 5 * 60 * 1000;
const lineOf = socket => { try { return socket.deserializeAttachment()?.returnLine || null; } catch { return null; } };
export const isReturnLine = socket => !!lineOf(socket);
export class ReturnLines {
	constructor(ctx, createWait) { this.ctx = ctx; this.createWait = createWait; this.wanted = new Map(); this.copies = new Map(); this.read = new Map(); this.several = new Set(); this.coming = 0; }
	open() { return (this.ctx.getWebSockets?.() || []).filter(socket => socket.readyState === 1).map(socket => ({socket, line: lineOf(socket)})).filter(row => row.line && row.line.expiresAt > Date.now()); }
	accept(claims) {
		const sender = senderOf(claims), whose = line => line.owner || line.value, open = this.open().filter(({line}) => whose(line) === whose(claims)), same = open.filter(row => row.line.sender === sender);
		if (open.length - same.length >= RETURN_LINES) return closedLine(1013, 'busy');
		const [client, server] = Object.values(new WebSocketPair());
		for (const {socket} of same) socket.close(4000, 'opened_again');
		this.ctx.acceptWebSocket(server);
		const copy = this.copies.get(sender), held = !!claims.mark && copy?.mark === claims.mark;
		server.serializeAttachment({returnLine: {id: claims.id, sender, expiresAt: claims.expiresAt, ...(claims.owner ? {owner: claims.owner} : {value: claims.value}), ...(held ? {sent: copy.stamp, mark: copy.mark} : {})}});
		if (claims.mark && this.read.get(sender) === claims.mark) { server.close(4001, claims.mark); return new Response(null, {status: 101, webSocket: client}); }
		server.send(JSON.stringify({type: 'waiting', ...(claims.mark ? {copy: held ? 'held' : 'gone'} : {})}));
		if (this.wanted.has(sender)) server.send('{"type":"wanted"}');
		return new Response(null, {status: 101, webSocket: client});
	}
	said(socket, message) { const line = lineOf(socket); if (message === '{"type":"stop"}' && line) { this.copies.delete(line.sender); socket.close(1000, 'stopped'); } }
	sweep() {
		for (const [sender, copy] of this.copies) if (copy.at < Date.now() - RETURN_KEPT_MS) {
			this.copies.delete(sender);
			for (const {socket, line} of this.open()) if (line.sent === copy.stamp) { const {sent, mark, ...rest} = line; socket.serializeAttachment({returnLine: rest}); socket.send('{"type":"waiting"}'); }
		}
	}
	senders(head, id) {
		const rows = new Map();
		for (const {socket, line} of head ? this.open() : []) {
			if (returnIsOf(line, head)) rows.set(line.sender, {sender: line.sender, id: line.id, confirmed: !!line.owner, socket, line});
			else socket.close(1008, 'return_ended');
		}
		for (const [sender, copy] of this.copies) { const row = rows.get(sender) || {sender, id: copy.id, confirmed: copy.confirmed}; rows.delete(sender); rows.set(sender, {...row, copy, fresh: !row.line || row.line.sent === copy.stamp}); }
		const all = [...rows.values()];
		for (const row of all) if (all.some(other => other !== row && other.id === row.id)) this.several.add(row.id);
		for (const row of all) row.name = this.several.has(row.id) ? row.sender : row.id;
		return id === undefined ? all : all.filter(row => row.sender === id || row.id === id);
	}
	facts({name, id, confirmed, copy}) {
		return {return_id: name, ...(name === id ? {} : {of: id}), ...(copy ? {name: copy.name, receivedAt: copy.receivedAt, bytes: copy.bytes, chars: copy.chars} : {waiting: true}), confirmed};
	}
	async ask(rows, {signal, timeoutMs = RETURN_WAIT_MS} = {}) {
		await Promise.all(rows.filter(row => row.line).map(async ({sender, socket}) => {
			if (signal?.aborted) return;
			const own = this.createWait({signal, timeoutMs}), until = Date.now() + timeoutMs;
			let wanted = this.wanted.get(sender);
			if (!wanted) {
				this.wanted.set(sender, wanted = this.createWait({timeoutMs, onFinish: () => this.wanted.delete(sender)}));
				wanted.until = until; socket.send('{"type":"wanted"}');
			} else if (until > wanted.until) { wanted.until = until; wanted.renew(timeoutMs); }
			await Promise.race([wanted.promise, own.promise]);
			own.finish();
		}));
	}
	bytes(but) { let bytes = 0; for (const [sender, copy] of this.copies) if (sender !== but) bytes += copy.bytes; return bytes; }
	arrived(claims, copy) {
		const sender = senderOf(claims), earlier = this.copies.get(sender), same = earlier?.text === copy.text && earlier.name === copy.name;
		const now = same ? {...earlier, mark: claims.mark, at: Date.now()} : {...copy, id: claims.id, confirmed: !!claims.owner, mark: claims.mark, stamp: crypto.randomUUID(), at: Date.now(), reading: []};
		this.copies.delete(sender); this.copies.set(sender, now);
		for (const {socket, line} of this.open()) if (line.sender === sender) socket.serializeAttachment({returnLine: {...line, sent: now.stamp, mark: now.mark}});
		this.wanted.get(sender)?.finish(true);
		return sender;
	}
	byStamp(stamp) { return [...this.copies].find(([, copy]) => copy.stamp === stamp); }
	taken(stamp) {
		const [sender, copy] = this.byStamp(stamp) || [];
		if (!copy) return;
		if (!copy.reading.length) this.copies.delete(sender);
		this.read.delete(sender); this.read.set(sender, copy.mark); if (this.read.size > 64) this.read.delete(this.read.keys().next().value);
		for (const {socket, line} of this.open()) if (line.sent === stamp) socket.close(4001, line.mark || '');
	}
	end() { this.copies.clear(); this.read.clear(); for (const {socket} of this.open()) socket.close(1008, 'return_ended'); }
}
