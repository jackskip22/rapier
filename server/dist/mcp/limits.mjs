// SPDX-License-Identifier: AGPL-3.0-only
import {MAX_TEXT_BYTES} from '../agent/operation-contracts.mjs';
export const MAX_RPC_BODY_BYTES = MAX_TEXT_BYTES * 3 + 1024 * 1024;
export const MAX_RPC_DEPTH = 128;
export const RPC_BODY_TIMEOUT_MS = 60_000;
export const DOOR_LIMITS = Object.freeze({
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
  pairingStartsPerMinute: 5,
  pairingAttemptsPerMinute: 5,
  pairingMissesPerWindow: 5,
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
