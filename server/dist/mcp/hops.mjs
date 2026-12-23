// SPDX-License-Identifier: AGPL-3.0-only
export const HOPS = Object.freeze(['tool-budget', 'do-call', 'grant-do', 'grant-commit', 'create-budget', 'live-grant', 'grant-recheck', 'tool-total']);
const TOOLS = new Set(['open', 'read', 'edit', 'undo', 'show', 'export', 'convert', 'feedback']);

export function noteHop(env, hop, tool, ms) {
	try {
		if (typeof env?.DOOR_METER?.writeDataPoint !== 'function' || !HOPS.includes(hop) || !Number.isFinite(ms)) return;
		env.DOOR_METER.writeDataPoint({blobs: ['hop', hop, TOOLS.has(tool) ? tool : 'other'], doubles: [Math.max(0, Math.round(ms))], indexes: [TOOLS.has(tool) ? tool : 'other']});
	} catch {}
}

export async function timedHop(env, hop, tool, work) {
	const started = Date.now();
	try { return await work(); }
	finally { noteHop(env, hop, tool, Date.now() - started); }
}
