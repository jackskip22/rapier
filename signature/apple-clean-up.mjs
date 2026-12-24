// SPDX-License-Identifier: AGPL-3.0-only
const ORIGIN = 'https://api.apple-cloudkit.com', DATABASE = '/database/1/iCloud.website.rapier/production/public/';
const TYPE = 'RapierSignature', LONGEST = 7 * 86400000, PAGES = 50, BATCH = 100;
const encoder = new TextEncoder(), base64 = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes)));

function asn1(raw) {
	const number = bytes => {
		let at = 0;
		while (at < bytes.length - 1 && !bytes[at]) at++;
		const body = bytes[at] > 127 ? [0, ...bytes.subarray(at)] : [...bytes.subarray(at)];
		return [2, body.length, ...body];
	};
	const both = [...number(raw.subarray(0, 32)), ...number(raw.subarray(32))];
	return new Uint8Array([48, both.length, ...both]);
}

async function asker(env, fetchFn, now) {
	const pem = String(env.APPLE_SIGNING_KEY).replace(/-----[^-]+-----|\s/g, '');
	const key = await crypto.subtle.importKey('pkcs8', Uint8Array.from(atob(pem), c => c.charCodeAt(0)), {name: 'ECDSA', namedCurve: 'P-256'}, false, ['sign']);
	return async (path, payload) => {
		const body = encoder.encode(JSON.stringify(payload)), date = new Date(now).toISOString().replace(/\.\d+Z$/, 'Z');
		const said = date + ':' + base64(await crypto.subtle.digest('SHA-256', body)) + ':' + DATABASE + path;
		const raw = new Uint8Array(await crypto.subtle.sign({name: 'ECDSA', hash: 'SHA-256'}, key, encoder.encode(said)));
		const response = await fetchFn(ORIGIN + DATABASE + path, {method: 'POST', body, headers: {'Content-Type': 'application/json',
			'X-Apple-CloudKit-Request-KeyID': env.APPLE_SIGNING_KEY_ID, 'X-Apple-CloudKit-Request-ISO8601Date': date, 'X-Apple-CloudKit-Request-SignatureV1': base64(asn1(raw))}});
		if (!response.ok) throw new Error('Apple answered ' + response.status);
		return response.json();
	};
}

export async function pruneAppleSignatures(env, now, fetchFn = fetch) {
	if (!env?.APPLE_SIGNING_KEY_ID || !env?.APPLE_SIGNING_KEY) return 0;
	const ask = await asker(env, fetchFn, now), heads = new Map(), pieces = [];
	for (let page = 0, continuationMarker; page < PAGES; page++) {
		const {records = [], continuationMarker: next} = await ask('records/query', {query: {recordType: TYPE}, desiredKeys: ['expiresAt'], resultsLimit: 200, ...(continuationMarker ? {continuationMarker} : {})});
		for (const record of records) {
			if (!record?.recordName) continue;
			if (record.recordName.startsWith('rc_')) pieces.push(record);
			else heads.set(record.recordName.slice(3), {name: record.recordName, until: Number(record.fields?.expiresAt?.value ?? 0)});
		}
		if (!next || next === continuationMarker) break;
		continuationMarker = next;
	}
	const over = [...heads].filter(([, head]) => head.until <= now), gone = new Set(over.map(([id]) => id)), names = [];
	for (const {recordName, created} of pieces) {
		const id = recordName.slice(3).replace(/_[0-9a-f]{16}_\d+$/, '');
		if (gone.has(id) || !heads.has(id) && Number(created?.timestamp) <= now - LONGEST) names.push(recordName);
	}
	names.push(...over.map(([, head]) => head.name));
	let deleted = 0;
	for (let at = 0; at < names.length; at += BATCH) {
		const {records = []} = await ask('records/modify', {atomic: false, operations: names.slice(at, at + BATCH).map(recordName => ({operationType: 'forceDelete', record: {recordName, recordType: TYPE}}))});
		deleted += records.filter(record => record?.deleted).length;
		const refused = records.find(record => record?.serverErrorCode && record.serverErrorCode !== 'NOT_FOUND');
		if (refused) throw new Error('Apple would not delete: ' + refused.serverErrorCode + ' ' + (refused.reason ?? ''));
	}
	return deleted;
}
