// SPDX-License-Identifier: AGPL-3.0-only
const DOOR_ORIGIN = 'https://rapier.website';
const PROVIDERS = Object.freeze(['icloud', 'onedrive', 'dropbox', 'cloudflare']);

function transport(platform) {
	const call = platform?.host?.syncTransport;
	return typeof call === 'function' ? call : null;
}

export function signingHandOver({id, provider, workerOrigin, senderToken, filename, expiresAt}) {
	if (typeof id !== 'string' || !id || typeof senderToken !== 'string' || !senderToken || !PROVIDERS.includes(provider)) return null;
	const origin = provider === 'cloudflare' ? String(workerOrigin || '').replace(/\/+$/, '') : DOOR_ORIGIN;
	const expires = Number(expiresAt);
	if (!origin.startsWith('https://') || !Number.isFinite(expires) || expires <= 0) return null;
	return {id, provider, origin, statusToken: senderToken, filename: String(filename || '').slice(0, 256), expiresAt: Math.floor(expires)};
}

export async function handSigningLinkToApps(link, platform = globalThis.RapierPlatform) {
	const call = transport(platform);
	const row = signingHandOver(link || {});
	if (!call || !row) return false;
	try { await call('signing.put', row); return true; } catch { return false; }
}

export async function dropSigningLinkFromApps(id, platform = globalThis.RapierPlatform) {
	const call = transport(platform);
	if (!call || typeof id !== 'string' || !id) return false;
	try { await call('signing.remove', {id}); return true; } catch { return false; }
}
