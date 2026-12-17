// SPDX-License-Identifier: AGPL-3.0-only
const clone = value => value && typeof value === 'object' ? structuredClone(value) : value;

export class MemoryStorage {
  constructor() {
    this.rows = new Map();
    this.alarm = null;
    const rows = this.rows;
    this.kv = {
      get: key => clone(rows.get(key)),
      put: (key, value) => { rows.set(key, clone(value)); },
      delete: key => rows.delete(key),
      list({prefix = '', start, startAfter, end, reverse = false, limit = Infinity} = {}) {
        const keys = [...rows.keys()].filter(key => String(key).startsWith(prefix) && (start === undefined || key >= start) &&
          (startAfter === undefined || key > startAfter) && (end === undefined || key < end)).sort();
        if (reverse) keys.reverse();
        return keys.slice(0, limit).map(key => [key, clone(rows.get(key))]);
      },
    };
  }
  transactionSync(run) {
    const before = new Map(this.rows), alarm = this.alarm;
    try { return run(); } catch (error) {
      this.rows.clear(); for (const [key, value] of before) this.rows.set(key, value);
      this.alarm = alarm;
      throw error;
    }
  }
  async transaction(run) {
    const before = new Map(this.rows), alarm = this.alarm;
    try { return await run(this); } catch (error) {
      this.rows.clear(); for (const [key, value] of before) this.rows.set(key, value);
      this.alarm = alarm;
      throw error;
    }
  }
  async sync() {}
  async setAlarm(at) { this.alarm = at; }
  async getAlarm() { return this.alarm; }
  async deleteAlarm() { this.alarm = null; }
  async deleteAll() { this.rows.clear(); this.alarm = null; }
  dump() {
    const keys = [...this.rows.keys()].sort();
    return {keys, values: Object.fromEntries(keys.map(key => [key, clone(this.rows.get(key))])), alarm: this.alarm};
  }
}

const underneath = new WeakMap();
export const storedStorage = ctx => underneath.get(ctx) ?? ctx.storage;
export function keepingNothing(ctx, env) {
  if (env?.DOOR_KEEPS_NOTHING !== '1') return ctx;
  let stored = false;
  try { stored = ctx.storage?.kv?.get('head') !== undefined; } catch {}
  if (stored) return ctx;
  const storage = new MemoryStorage();
  const kept = new Proxy(ctx, {get(target, name) {
    if (name === 'storage') return storage;
    if (name === 'keepsNothing') return true;
    const value = Reflect.get(target, name);
    return typeof value === 'function' ? value.bind(target) : value;
  }});
  underneath.set(kept, ctx.storage);
  return kept;
}
