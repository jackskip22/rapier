// SPDX-License-Identifier: AGPL-3.0-only
import {MAX_TEXT_BYTES} from '../agent/catalog.mjs';
export const MAX_RPC_BODY_BYTES = MAX_TEXT_BYTES * 3 + 1024 * 1024;
export const MAX_RPC_DEPTH = 128;
export const RPC_BODY_TIMEOUT_MS = 60_000;
export const DOOR_LIMITS = Object.freeze({
  toolCallsPerMinute: 600,
  modelCallsPerMinute: 600,
  editorCallsPerMinute: 1200,
  principalCreatesPerHour: 1000,
  deploymentCreatesPerHour: 50000,
  liveCreatesPerAddressPerHour: 1000,
  liveCreatesPerHour: 50000,
  anonymousCreatesPerHour: 20000,
  registrationsPerHour: 1000,
  issuerDiscoveriesPerHour: 1000,
  consentsPerAddressPerHour: 600,
  pairingStartsPerMinute: 120,
  pairingAttemptsPerMinute: 5,
  pairingMissesPerWindow: 5,
  notesPairingsPerAddressPerMinute: 90,
  documentRowsPerDay: 20000,
  doorRowsPerDay: 80000,
  dayMs: 24 * 60 * 60 * 1000,
  hourMs: 60 * 60 * 1000,
  minuteMs: 60 * 1000,
});

const KNOWN_DOOR_ROWS = new WeakMap();
export function getKnownDoorRows(env, day) {
  if (!env?.BUDGET || typeof env.BUDGET !== 'object') return null;
  const known = KNOWN_DOOR_ROWS.get(env.BUDGET);
  return known?.day === day ? known : null;
}
export function setKnownDoorRows(env, total) {
  if (!env?.BUDGET || typeof env.BUDGET !== 'object') return;
  if (total && typeof total.day === 'string' && Number.isSafeInteger(total.rows)) {
    const prev = KNOWN_DOOR_ROWS.get(env.BUDGET);
    if (!prev || prev.day !== total.day || total.rows >= prev.rows) KNOWN_DOOR_ROWS.set(env.BUDGET, {day: total.day, rows: total.rows});
  }
}
export async function peekDoorRows(env, day) {
  if (!env?.BUDGET?.idFromName || !env?.BUDGET?.get) return null;
  try {
    const response = await env.BUDGET.get(env.BUDGET.idFromName('door-rows')).fetch(new Request('https://rapier.internal/door-rows', {
      method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({day, rows: 0, peek: true}),
    }));
    const total = response.ok ? await response.json() : null;
    if (total?.day === day && Number.isSafeInteger(total.rows)) {
      setKnownDoorRows(env, total);
      return total;
    }
  } catch {}
  return null;
}

const ISOLATE_TOOL_CALLS = new WeakMap();
function isolateCallState(env) {
  const owner = env?.BUDGET && typeof env.BUDGET === 'object' ? env.BUDGET : env && typeof env === 'object' ? env : null;
  if (!owner) return null;
  let state = ISOLATE_TOOL_CALLS.get(owner);
  if (!state) {
    state = {callers: new Map(), pending: new Set()};
    ISOLATE_TOOL_CALLS.set(owner, state);
  }
  return state;
}
function callerEntry(state, key, limit, windowMs, now) {
  let entry = state.callers.get(key);
  if (!entry) {
    if (state.callers.size >= 4096) {
      for (const [k, v] of state.callers) {
        if (now - v.windowStart >= v.windowMs && v.total <= v.written && !v.writing) state.callers.delete(k);
        if (state.callers.size < 3072) break;
      }
    }
    entry = {key, limit, windowMs, windowStart: now, windowCount: 0, total: 0, written: 0, lastWriteAt: -Infinity, writing: false};
    state.callers.set(key, entry);
  }
  entry.limit = limit;
  entry.windowMs = windowMs;
  if (now - entry.windowStart >= windowMs) {
    entry.windowStart = now;
    entry.windowCount = 0;
  }
  return entry;
}
export function takeIsolateToolCall(env, key, limit, windowMs = DOOR_LIMITS.minuteMs, now = Date.now(), {enforce = true} = {}) {
  const state = isolateCallState(env);
  if (!state) return {allowed: true, count: 1, resetAt: now + windowMs};
  const entry = callerEntry(state, key, limit, windowMs, now);
  const resetAt = entry.windowStart + windowMs;
  if (enforce && entry.windowCount >= limit) return {allowed: false, count: entry.windowCount, resetAt};
  entry.windowCount += 1;
  entry.total += 1;
  if (env?.BUDGET?.get && env?.BUDGET?.idFromName) state.pending.add(key);
  return {allowed: true, count: entry.windowCount, resetAt};
}
export function scheduleToolCallWrites(env, ctx, now = Date.now()) {
  if (typeof ctx?.waitUntil !== 'function' || !env?.BUDGET?.get || !env?.BUDGET?.idFromName) return;
  const state = isolateCallState(env);
  if (!state || !state.pending.size) return;
  for (const key of [...state.pending]) {
    const entry = state.callers.get(key);
    if (!entry || entry.total <= entry.written) {
      state.pending.delete(key);
      continue;
    }
    if (entry.writing || now - entry.lastWriteAt < entry.windowMs) continue;
    let stub;
    try { stub = env.BUDGET.get(env.BUDGET.idFromName(key)); }
    catch { continue; }
    entry.writing = true;
    entry.lastWriteAt = now;
    state.pending.delete(key);
    const write = new Promise(resolve => setTimeout(resolve, 0)).then(async () => {
      const target = entry.total, delta = target - entry.written;
      if (delta <= 0) return;
      try {
        const payload = JSON.stringify({count: delta, total: target, windowStart: entry.windowStart, windowCount: entry.windowCount, limit: entry.limit, windowMs: entry.windowMs});
        const response = await stub.fetch(new Request('https://rapier.internal/tool-calls', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: payload}));
        if (response.ok) {
          entry.written = Math.max(entry.written, target);
          if (entry.total > entry.written) state.pending.add(key);
        } else {
          entry.lastWriteAt = -Infinity;
          state.pending.add(key);
        }
      } catch {
        entry.lastWriteAt = -Infinity;
        state.pending.add(key);
      } finally {
        entry.writing = false;
      }
    });
    try { ctx.waitUntil(write); } catch {}
  }
}
