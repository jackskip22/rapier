// SPDX-License-Identifier: AGPL-3.0-only

const USER_KEY = /^(?:grant|token):([^:]+):/;
const DAY_MS = 86400000, TOMBSTONE_SECONDS = 90 * 24 * 60 * 60;

export function storeShard(key) {
  const user = USER_KEY.exec(key);
  if (user) return 'oauth-store:u:' + user[1];
  if (key.startsWith('client:')) return 'oauth-store:c:' + key.slice('client:'.length);
  return 'oauth-store:k:' + key;
}
export function listShard(prefix) {
  const user = USER_KEY.exec(prefix);
  if (!user) throw new Error('The OAuth store lists one user\'s grants or tokens at a time.');
  return 'oauth-store:u:' + user[1];
}

const expirationOf = (options = {}) => Number.isSafeInteger(options.expiration) ? options.expiration
  : Number.isFinite(options.expirationTtl) ? Math.floor(Date.now() / 1000) + Math.ceil(options.expirationTtl) : undefined;

export function objectStore(env) {
  const objects = env.BUDGET;
  const seen = new Map();
  const ask = async (shard, body) => {
    const response = await objects.get(objects.idFromName(shard)).fetch(new Request('https://rapier.internal/oauth-store',
      {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)}));
    if (!response.ok) throw new Error('The OAuth store is unavailable.');
    return response.json();
  };
  const read = async key => {
    const answer = await ask(storeShard(key), {op: 'get', key});
    return answer.state === 'value' ? answer.value : null;
  };
  return {
    async get(key, options) {
      if (!seen.has(key)) seen.set(key, read(key));
      let value;
      try { value = await seen.get(key); } catch (error) { seen.delete(key); throw error; }
      return value !== null && value !== undefined && (options === 'json' || options?.type === 'json') ? JSON.parse(value) : value ?? null;
    },
    async put(key, value, options = {}) {
      seen.delete(key);
      await ask(storeShard(key), {op: 'put', key, value: String(value), metadata: options.metadata, expiration: expirationOf(options)});
    },
    async claim(key, value, options = {}) {
      seen.delete(key);
      const answer = await ask(storeShard(key), {op: 'claim', key, value: String(value), metadata: options.metadata, expiration: expirationOf(options)});
      return answer.state === 'stored';
    },
    async swap(key, value, options = {}, tokenId, grantExpiresAt) {
      seen.delete(key);
      const answer = await ask(storeShard(key), {op: 'swap', key, value: String(value), metadata: options.metadata, expiration: expirationOf(options),
        tokenId, grantExpiresAt});
      return answer.state === 'stored';
    },
    async delete(key) {
      seen.delete(key);
      await ask(storeShard(key), {op: 'delete', key});
    },
    async list({prefix = ''} = {}) {
      const answer = await ask(listShard(prefix), {op: 'list', prefix});
      const keys = answer.keys;
      keys.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
      return {keys, list_complete: true, cursor: ''};
    },
  };
}

export async function oauthStoreRequest(ctx, {op, key, value, metadata, expiration, prefix, tokenId, grantExpiresAt}) {
  const kv = ctx.storage.kv, now = Date.now(), live = row => !(row.expiration && row.expiration * 1000 <= now);
  if (op === 'get') {
    const row = kv.get('o:' + key);
    if (!row) return {state: 'unknown'};
    return row.gone || !live(row) ? {state: 'gone'} : {state: 'value', value: row.value};
  }
  if (op === 'list') {
    const keys = [], gone = [];
    for (const [name, row] of kv.list({prefix: 'o:' + prefix})) {
      if (row.gone || !live(row)) gone.push(name.slice(2));
      else keys.push({name: name.slice(2), ...(row.metadata !== undefined ? {metadata: row.metadata} : {}), ...(row.expiration ? {expiration: row.expiration} : {})});
    }
    return {keys, gone};
  }
  if (op !== 'put' && op !== 'delete' && op !== 'claim' && op !== 'swap' && op !== 'import') throw new TypeError('Unknown OAuth store operation');
  if (op === 'import' && kv.get('o:' + key)) return {state: 'held'};
  if (op === 'claim') {
    const held = kv.get('o:' + key);
    if (held && !held.gone && live(held)) return {state: 'present'};
  }
  if (op === 'swap') {
    if (!key.startsWith('grant:') || typeof tokenId !== 'string' || !tokenId) throw new TypeError('A swap names a grant and its token');
    const passed = at => at !== undefined && at !== null && !(Number.isSafeInteger(at) && at * 1000 > now);
    if (passed(grantExpiresAt)) return {state: 'changed'};
    const held = kv.get('o:' + key);
    let grant = null;
    try { grant = held && !held.gone && live(held) ? JSON.parse(held.value) : null; } catch {}
    if (!grant || grant.refreshTokenId !== tokenId || passed(grant.expiresAt)) return {state: 'changed'};
  }
  const expired = [];
  for (const [name, row] of kv.list({prefix: 'o:'})) if (name !== 'o:' + key && !live(row)) expired.push(name);
  const row = op !== 'delete' ? {value, ...(metadata !== undefined ? {metadata} : {}), ...(expiration ? {expiration} : {})}
    : {gone: true, expiration: Math.floor(now / 1000) + TOMBSTONE_SECONDS};
  let lasting = !row.expiration, until = (row.expiration || 0) * 1000;
  for (const [name, other] of kv.list({prefix: 'o:'})) if (name !== 'o:' + key && !expired.includes(name)) {
    if (!other.expiration) lasting = true; else until = Math.max(until, other.expiration * 1000);
  }
  const resetAt = kv.get('resetAt');
  const extend = !lasting && !(Number.isFinite(resetAt) && resetAt >= until);
  ctx.storage.transactionSync(() => {
    for (const name of expired) kv.delete(name);
    kv.put('o:' + key, row);
    if (extend) kv.put('resetAt', until + DAY_MS);
    else if (lasting && resetAt !== undefined) kv.delete('resetAt');
  });
  if (extend) await ctx.storage.setAlarm(until + DAY_MS);
  else if (lasting && resetAt !== undefined) await ctx.storage.deleteAlarm();
  return {state: op !== 'delete' ? 'stored' : 'gone'};
}

export async function copyKvRecords(kv, objects) {
  const counts = {listed: 0, imported: 0, held: 0, skipped: 0};
  let cursor;
  do {
    const page = await kv.list({...(cursor ? {cursor} : {})});
    for (const {name, expiration} of page.keys) {
      counts.listed++;
      if (!/^(?:client|grant|token):/.test(name)) { counts.skipped++; continue; }
      const value = await kv.get(name);
      if (value === null) { counts.skipped++; continue; }
      const response = await objects.get(objects.idFromName(storeShard(name))).fetch(new Request('https://rapier.internal/oauth-store',
        {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({op: 'import', key: name, value, ...(expiration ? {expiration} : {})})}));
      const answer = response.ok ? await response.json() : {state: 'failed'};
      if (answer.state === 'stored') counts.imported++; else if (answer.state === 'held') counts.held++; else counts.skipped++;
    }
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
  return counts;
}
