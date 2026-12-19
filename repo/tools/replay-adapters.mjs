import { readFile } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveCaller, browserPresence, WORKER_PRESENCE, validateOrigin, frameAuthority } from '../agent/door-identity.mjs';
import { subset } from './vectors/compare.mjs';
import { resolveRenderedPoint } from './vectors/point-resolver.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function buildWorld(door, input = {}) {
  if (door === 'browser') {
    const caller = resolveCaller(input.wire, { actor: 'agent', transport: 'platform', session: input.session });
    const presence = browserPresence(input.presence || {});
    const frame = input.frame
      ? frameAuthority(input.frame.framed, input.frame.mode, input.frame.sameOriginParent) : null;
    return { caller, presence, ...(frame ? { frameAuthority: frame } : {}) };
  }
  if (door === 'worker') {
    const caller = resolveCaller(input.wire, { actor: 'agent', transport: 'mcp', session: input.session });
    const allowed = new Set([input.origin?.requestUrl, ...(input.origin?.allowedOrigins || [])].filter(Boolean));
    const originAllowed = input.origin ? validateOrigin(input.origin.header, allowed) : null;
    return { caller, presence: WORKER_PRESENCE, ...(input.origin ? { originAllowed } : {}) };
  }
  throw new Error('vector names a door the replayer does not know: ' + door);
}

function replay(vector) {
  if (vector.kind === 'point') {
    return { point: resolveRenderedPoint(vector.input.canonical, vector.input.blocks, vector.input.last) };
  }
  return buildWorld(vector.door, vector.input);
}

async function main() {
  const suite = JSON.parse(await readFile(resolve(root, 'tools/vectors/adapter-vectors.json'), 'utf8'));
  const results = [];
  for (const vector of suite.vectors) {
    const problems = [];
    try {
      const world = replay(vector);
      if (vector.expect) problems.push(...subset(world, vector.expect).map(String));
      if (vector.compare) {
        const other = buildWorld(vector.door, vector.compare.input);
        const same = world.caller?.invocationKey === other.caller?.invocationKey;
        if (vector.compare.sameInvocationKey === true && !same) {
          problems.push(`caller.invocationKey: expected the same key as compare.input, got ${JSON.stringify(world.caller?.invocationKey)} vs ${JSON.stringify(other.caller?.invocationKey)}`);
        }
        if (vector.compare.sameInvocationKey === false && same) {
          problems.push(`caller.invocationKey: expected a different key than compare.input, both got ${JSON.stringify(world.caller?.invocationKey)}`);
        }
      }
    } catch (error) {
      problems.push('threw: ' + (error?.message || error));
    }
    results.push({ name: vector.name, problems });
  }
  console.log(`replaying ${suite.vectors.length} adapter vectors in node, ${new Date().toISOString().replace('T', ' ').slice(0, 19)} UTC`);
  for (const row of results) {
    if (row.problems.length) { console.log('FAIL ' + row.name); for (const p of row.problems) console.log('     ' + p); }
    else console.log('PASS ' + row.name);
  }
  const failed = results.filter(r => r.problems.length).length;
  console.log(`${results.length - failed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

await main();
