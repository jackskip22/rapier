// SPDX-License-Identifier: AGPL-3.0-only
import {createPlainSession} from './sync-plain-session.mjs';
import {deviceLabel} from './sync-device.mjs';
import {plainStore, plainPlace} from './plain-stores.mjs';
import {readSyncState, updateSyncState} from './sync-state.mjs';
import {createProviderMetadata} from './sync-provider-metadata.mjs';
import {createDoorGrantClient} from './door-grant-client.mjs';
import {publicStorageAddress} from './plain-relay.mjs';

export const KEY_PLAIN_PROVIDERS = Object.freeze(['webdav', 's3']);
export const KEY_PLAIN_LABELS = Object.freeze({webdav: 'WebDAV', s3: 'S3-compatible storage'});
export function plainCorsRule(origin) {
	return [{AllowedOrigins: [origin], AllowedMethods: ['GET', 'PUT', 'POST', 'HEAD', 'DELETE'],
		AllowedHeaders: ['authorization', 'content-type', 'x-amz-content-sha256', 'x-amz-date', 'if-match', 'if-none-match', 'x-amz-copy-source', 'x-amz-copy-source-if-match', 'cf-copy-destination-if-none-match'], ExposeHeaders: ['ETag', 'Date', 'Retry-After'], MaxAgeSeconds: 3600}];
}
const fail = (code, message) => Object.assign(new Error(message), {code});
const sameConnection = (a, b) => ['provider', 'place', 'device', 'connectionId', 'destination'].every(key => a[key] === b[key]) && JSON.stringify(a.binding) === JSON.stringify(b.binding);
const text = value => typeof value === 'string' ? value.trim() : '';
const authorizeEndpoint = async ({network, cleartext}) => network === 'public' && !cleartext;

function publicAddress(raw, words) {
	const text = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : 'https://' + raw;
	let url; try { url = new URL(text); } catch { throw fail('connection', words); }
	if (/[?#]/.test(text) || !publicStorageAddress(url)) throw fail('connection', words);
	return url;
}
const FIELDS = Object.freeze({webdav: ['endpoint', 'username', 'password'], s3: ['endpoint', 'bucket', 'region', 'accessKeyId', 'secretAccessKey']});
const typedOf = (provider, input) => Object.fromEntries(FIELDS[provider].map(name => [name, typeof input?.[name] === 'string' ? input[name] : '']));
const AWS_S3_HOST = /^s3(?:[.-][a-z0-9-]+)*\.amazonaws\.com(?:\.cn)?$/;
export function s3AddressingStyle(endpoint, bucket) {
	let host = '';
	try { host = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(endpoint) ? endpoint : 'https://' + endpoint).hostname.toLowerCase(); } catch { return 'path'; }
	return AWS_S3_HOST.test(host) && !String(bucket).includes('.') ? 'virtual-host' : 'path';
}
export function plainKeySettings(provider, input = {}) {
	if (provider === 'webdav') {
		const endpoint = text(input.endpoint), username = text(input.username), password = typeof input.password === 'string' ? input.password : '';
		if ((input.preset === 'nextcloud' || input.preset === 'owncloud') && !text(input.server)) throw fail('connection', 'enter the server address.');
		if (!/^https:\/\/[^\s/?#]+\/[^\s?#]*$/i.test(endpoint.replace(/\/?$/, '/'))) throw fail('connection', 'enter the webdav address, starting with https://.');
		publicAddress(endpoint, 'enter the public webdav address, starting with https://, with no name or password in it.');
		if (!username || !password) throw fail('credential', 'enter the webdav user name and app password.');
		return Object.freeze({endpoint: endpoint.replace(/\/?$/, '/'), username, password});
	}
	if (provider === 's3') {
		const endpoint = text(input.endpoint), bucket = text(input.bucket), region = text(input.region).toLowerCase();
		const accessKeyId = text(input.accessKeyId), secretAccessKey = typeof input.secretAccessKey === 'string' ? input.secretAccessKey.trim() : '';
		if (input.preset === 'r2' && (!endpoint || !bucket)) throw fail('connection', 'enter the account id and bucket.');
		if (input.preset === 'aws' && (!bucket || !region)) throw fail('connection', 'enter the bucket and region.');
		if (input.preset === 'tigris' && !bucket) throw fail('connection', 'enter the bucket.');
		if (!endpoint || !bucket || !region) throw fail('connection', 'enter the endpoint, bucket and region.');
		publicAddress(endpoint, 'enter the public https endpoint, with no name or password in it.');
		if (!accessKeyId || !secretAccessKey) throw fail('credential', 'enter the access key id and secret access key.');
		return Object.freeze({endpoint, bucket, region, addressingStyle: s3AddressingStyle(endpoint, bucket), accessKeyId, secretAccessKey});
	}
	throw fail('config', 'choose webdav or s3-compatible storage.');
}

async function destinationOf(provider, settings) {
	const endpoint = new URL(settings.endpoint);
	if (endpoint.username || endpoint.password || endpoint.search || endpoint.hash) throw fail('connection', 'the sync folder changed.');
	const value = JSON.stringify([provider, endpoint.href.replace(/\/+$/, ''), settings.bucket || '', settings.region || '', settings.username || '']);
	return [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)))].map(n => n.toString(16).padStart(2, '0')).join('');
}

export function createPlainKeySession({folder, fetch: fetchFn, device = null, doorStorage = null, doorFetch = fetchFn, personal = null, origin = 'https://rapier.website', now = Date.now, onLock = () => {}} = {}) {
	if (!folder?.owner || typeof fetchFn !== 'function') throw fail('config', 'sync needs the notes folder and the network.');
	const doorClient = createDoorGrantClient({storage: doorStorage, fetch: doorFetch});
	let held = null, bound = null, transport = null, remember = !!device && device.available !== false, inspected = false, running = null, activePlain = null, idlePlain = null, epoch = 0, locked = false, closing = null, stopping = null, locking = null;
	const binding = (kept, identity) => JSON.stringify({kind: 'plain-keys', folder: identity, provider: kept.provider, place: kept.place, connectionId: kept.connectionId, origin});
	const observing = new Set(), localHandoffs = new Set(), plainStops = new Set();
	const trackLocal = work => { const entry = work.finally(() => localHandoffs.delete(entry)); entry.catch(() => {}); localHandoffs.add(entry); return work; };
	function kept() {
		const remember = !closing && !stopping;
		const reading = (async () => {
			const plain = (await readSyncState(folder)).plain;
			if (!plain || !KEY_PLAIN_PROVIDERS.includes(plain.provider)) return null;
			if (remember) bound ||= {...plain};
			return plain;
		})();
		observing.add(reading);
		const finished = () => observing.delete(reading);
		reading.then(finished, finished);
		return reading;
	}
	const nonSecretCoords = (provider, raw) => {
		if (!raw || typeof raw !== 'object') return null;
		const allow = provider === 'webdav' ? ['preset', 'server', 'endpoint', 'username'] : ['preset', 'accountId', 'endpoint', 'bucket', 'region'];
		const out = {};
		for (const k of allow) if (typeof raw[k] === 'string' && raw[k].trim()) out[k] = raw[k].trim();
		return Object.keys(out).length ? out : null;
	};
	const saveCoords = async (provider, raw) => {
		const coords = nonSecretCoords(provider, raw);
		if (!coords) return;
		try { await createProviderMetadata({folder, provider}).disk.put('coordinates', new TextEncoder().encode(JSON.stringify(coords))); } catch {}
	};
	const loadCoords = async provider => {
		try {
			const bytes = await createProviderMetadata({folder, provider}).disk.get('coordinates');
			return bytes ? nonSecretCoords(provider, JSON.parse(new TextDecoder().decode(bytes))) : null;
		} catch { return null; }
	};
	const identity = async () => (await folder.read()).index.folderDeviceId;
	async function restore(plain) {
		if (held || !device || !plain || locked) return;
		const ticket = epoch, before = JSON.stringify([plain.provider, plain.place, plain.connectionId]);
		const restored = await device.read(binding(plain, await identity()));
		const current = await kept();
		active(ticket);
		if (locked || !current || JSON.stringify([current.provider, current.place, current.connectionId]) !== before) throw fail('connection', 'the sync folder changed.');
		if (held) return;
		inspected = true; remember = restored.enabled;
		const saved = restored.data?.settings;
		if (saved) held = {provider: plain.provider, place: plain.place, connectionId: plain.connectionId, typed: typedOf(plain.provider, saved), settings: plainKeySettings(plain.provider, saved)};
	}
	async function keep(plain, ticket = epoch) {
		if (!device || !remember || !held || locked) return;
		if (!inspected) {
			const read = await device.read(binding(plain, await identity())); active(ticket); inspected = true; remember = read.enabled;
			if (!remember || locked) return;
		}
		try { active(ticket); await device.keep(binding(plain, await identity()), {settings: held.typed}); active(ticket); }
		catch (error) { if (error.code === 'cancelled') throw error; throw fail('device', 'this device could not remember the storage key. your notes are kept. try again or turn off remember this device.'); }
	}
	function localPlain(value, ticket, store = {place: value.binding?.storePlace}) {
		let retiringAt = null;
		const plain = createPlainSession({folder, store, provider: value.provider, place: value.place, device: value.device,
			deviceLabel: deviceLabel(), connectionId: value.connectionId, destination: value.destination, binding: value.binding, personal, now,
			guard: () => {
				if (retiringAt === null) active(ticket);
				else if (retiringAt !== epoch) throw fail('cancelled', 'sync stopped. your notes are kept.');
			}});
		return Object.freeze({...plain, lock() { retiringAt = epoch; return plain.lock(); }});
	}
	async function session(provider, place, settings, ticket, previous, {connect = false, typed = false} = {}) {
		const where = plainPlace(provider, place), destination = await destinationOf(provider, settings); active(ticket);
		if (previous && (previous.provider !== provider || previous.place !== where || previous.destination !== destination ||
			!previous.binding?.storePlace || !typed && bound && !sameConnection(bound, previous))) throw fail('connection', 'the sync folder changed.');
		if (transport && (transport.epoch !== ticket || transport.provider !== provider || transport.place !== where || transport.settings !== settings ||
			transport.connectionId !== previous?.connectionId || transport.destination !== destination)) { transport.store.pause(); transport = null; }
		if (!transport) {
			const metadata = createProviderMetadata({folder, provider, admit: saved => transport?.store === store && (transport.connectionId ? saved?.connectionId === transport.connectionId : !saved)});
			const guardedFetch = async (input, init) => { active(ticket); const response = await fetchFn(input, init, settings.endpoint.replace(/^(?!https:\/\/)/i, 'https://')); active(ticket); return response; };
			const store = plainStore(provider, {place: where, settings: {...settings, place: previous?.binding?.storePlace, disk: metadata.disk}, fetch: guardedFetch, authorizeEndpoint});
			transport = {store, epoch: ticket, provider, place: where, settings, connectionId: previous?.connectionId, destination};
			const identity = await store.destinationIdentity({create: connect && !previous}); active(ticket);
			await store.connect(); active(ticket);
			transport.binding = {...identity, storePlace: store.place};
			if (previous && !sameConnection({...previous, binding: transport.binding}, previous)) throw fail('connection', 'the sync folder changed.');
		}
		const id = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(folder.deviceId || '') && folder.deviceId !== 'files' ? folder.deviceId : 'rapier';
		activePlain = localPlain(previous || {provider, place: where, device: id, destination, binding: transport.binding}, ticket, transport.store);
		return {store: transport.store, plain: activePlain};
	}
	const active = ticket => { if (ticket !== epoch) throw fail('cancelled', 'sync stopped. your notes, and what waits to upload, are kept.'); };
	const isBusy = () => !!(running || closing || stopping || locking);
	const once = fn => { if (isBusy()) throw Object.assign(fail('busy', 'let the current sync finish.'), {notesSyncStarted: false}); const ticket = epoch; running = Promise.resolve().then(() => { active(ticket); return fn(ticket); }).catch(error => { transport?.store.pause(); transport = null; throw error; }).finally(() => { running = null; if (activePlain && ticket === epoch) idlePlain = activePlain; activePlain = null; }); return running; };
	const mediaSession = async ticket => {
		const plain = await kept(); active(ticket);
		if (!plain) throw fail('connection', 'connect this folder first.');
		await restore(plain); active(ticket);
		if (locked || !held || held.provider !== plain.provider || held.place !== plain.place || held.connectionId !== plain.connectionId)
			throw fail('credential', 'type the storage key again: this page does not keep it.');
		return (await session(plain.provider, plain.place, held.settings, ticket, plain)).plain;
	};
	const stop = ({retire = true} = {}) => {
		epoch++;
		for (const plain of new Set([activePlain, idlePlain].filter(Boolean))) {
			let pending; try { pending = Promise.resolve(retire ? plain.lock() : plain.pause()); } catch (error) { pending = Promise.reject(error); }
			pending.catch(() => {}); plainStops.add(pending);
		}
		if (retire) idlePlain = null;
		transport?.store.pause(); transport = null;
		if (stopping) return stopping;
		const drain = (async () => {
			await Promise.allSettled(retire ? [running, ...observing] : [running]);
			let failure;
			while (plainStops.size) {
				const pending = [...plainStops];
				for (const result of await Promise.allSettled(pending)) if (result.status === 'rejected') failure ||= result.reason;
				for (const result of pending) plainStops.delete(result);
			}
			if (failure) throw failure;
		})();
		if (!retire) return drain;
		stopping = drain;
		const finished = () => { if (stopping === drain) stopping = null; };
		drain.then(finished, finished);
		return drain;
	};
	return Object.freeze({
		busy: isBusy,
		async status() {
			let plain = await kept();
			try { await restore(plain); } catch {   }
			plain = await kept();
			return Object.freeze({connection: plain ? Object.freeze({provider: plain.provider, place: plain.place}) : null, keyHeld: !locked && !!held && !!plain && held.provider === plain.provider && held.place === plain.place && held.connectionId === plain.connectionId,
				rememberAvailable: !!device && device.available !== false, rememberDevice: remember, busy: isBusy()});
		},
		connect({provider, place, settings: typed, onProgress = null} = {}) { return once(async ticket => {
			if (!KEY_PLAIN_PROVIDERS.includes(provider)) throw fail('config', 'choose webdav or s3-compatible storage.');
			const settings = plainKeySettings(provider, typed), previous = (await readSyncState(folder)).plain; active(ticket);
			const {plain} = await session(provider, place, settings, ticket, previous, {connect: true});
			const connected = await plain.connect({expectedConnectionId: previous?.connectionId ?? null}); active(ticket);
			if (transport) transport.connectionId = connected.connectionId;
			const accepted = await kept(); active(ticket);
			if (!accepted || !sameConnection(accepted, connected)) throw fail('connection', 'the sync folder changed.');
			locked = false;
			bound = {...accepted};
			transport.connectionId = connected.connectionId;
			held = {provider, place: plain.record.place, connectionId: connected.connectionId, typed: typedOf(provider, typed), settings};
			await keep(connected, ticket); await saveCoords(provider, held.typed); active(ticket);
			return plain.syncNow({onProgress});
		}); },
		async coordinates() {
			const plain = await kept();
			if (!plain) return null;
			try { await restore(plain); } catch {}
			const fromHeld = held && held.provider === plain.provider && held.connectionId === plain.connectionId ? nonSecretCoords(plain.provider, held.typed) : null;
			const coords = fromHeld || await loadCoords(plain.provider) || {};
			return Object.freeze({provider: plain.provider, place: plain.place, ...coords});
		},
		replaceSettings({settings: typed} = {}) { return once(async ticket => {
			const plain = await kept(); active(ticket);
			if (!plain) throw fail('connection', 'connect this folder first.');
			const expectedMarker = plain.binding?.marker;
			if (typeof expectedMarker !== 'string' || !/^[0-9a-f]{32}$/.test(expectedMarker)) throw fail('connection', 'sync once before replacing storage settings.');
			const settings = plainKeySettings(plain.provider, typed);
			const where = plainPlace(plain.provider, plain.place), nextDestination = await destinationOf(plain.provider, settings); active(ticket);
			const metadata = createProviderMetadata({folder, provider: plain.provider, admit: saved => saved?.connectionId === plain.connectionId});
			const guardedFetch = async (input, init) => { active(ticket); const response = await fetchFn(input, init, settings.endpoint.replace(/^(?!https:\/\/)/i, 'https://')); active(ticket); return response; };
			const probeStore = plainStore(plain.provider, {place: where, settings: {...settings, disk: metadata.disk}, fetch: guardedFetch, authorizeEndpoint});
			let markerIdentity;
			try {
				markerIdentity = await probeStore.destinationIdentity({create: false}); active(ticket);
				if (!markerIdentity?.marker || markerIdentity.marker !== expectedMarker) {
					throw fail('connection', 'that storage folder belongs to a different sync folder. your saved key and notes are unchanged.');
				}
				await probeStore.connect(); active(ticket);
			} catch (error) {
				probeStore.pause?.();
				throw error;
			}
			const nextBinding = {...markerIdentity, storePlace: probeStore.place};
			let currentPlain = plain;
			if (nextDestination !== plain.destination || JSON.stringify(nextBinding) !== JSON.stringify(plain.binding)) {
				await updateSyncState(folder, state => {
					if (!state.plain || state.plain.connectionId !== plain.connectionId) throw fail('connection', 'the sync folder changed.');
					let nextReplica = state.plain.replica;
					if (nextReplica?.text && plain.binding?.storePlace && probeStore.place !== plain.binding.storePlace) {
						const parsed = JSON.parse(nextReplica.text);
						if (parsed.place === plain.binding.storePlace) parsed.place = probeStore.place;
						nextReplica = {...nextReplica, text: JSON.stringify(parsed)};
					}
					currentPlain = {...state.plain, destination: nextDestination, binding: nextBinding, ...(nextReplica ? {replica: nextReplica} : {})};
					return {...state, plain: currentPlain};
				}, {guard: () => active(ticket)});
				if (currentPlain.replica?.text && plain.binding?.storePlace && probeStore.place !== plain.binding.storePlace) {
					const bytes = new TextEncoder().encode(currentPlain.replica.text);
					const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(n => n.toString(16).padStart(2, '0')).join('');
					const prefix = currentPlain.replica.key.slice(0, currentPlain.replica.key.lastIndexOf('-') + 1);
					await updateSyncState(folder, state => {
						if (!state.plain || state.plain.connectionId !== plain.connectionId) throw fail('connection', 'the sync folder changed.');
						currentPlain = {...state.plain, replica: {key: prefix + digest, text: currentPlain.replica.text}};
						return {...state, plain: currentPlain};
					}, {guard: () => active(ticket)});
				}
			}
			transport?.store.pause();
			transport = {store: probeStore, epoch: ticket, provider: currentPlain.provider, place: where, settings, connectionId: currentPlain.connectionId, destination: nextDestination, binding: nextBinding};
			locked = false; inspected = false;
			bound = {...currentPlain};
			held = {provider: currentPlain.provider, place: currentPlain.place, connectionId: currentPlain.connectionId, typed: typedOf(currentPlain.provider, typed), settings};
			await keep(currentPlain, ticket); await saveCoords(currentPlain.provider, held.typed); active(ticket);
			activePlain = localPlain(currentPlain, ticket, probeStore);
			return activePlain.syncNow();
		}); },
		async pending() {
			const plain = await kept();
			return plain ? localPlain(plain, epoch).pending() : {notes: 0, pictures: 0, recordings: 0, files: 0, removals: 0, bytes: 0, total: 0};
		},
		syncNow({settings: typed, onProgress = null} = {}) {
			const runNow = () => once(async ticket => {
				const plain = await kept(); active(ticket);
				if (!plain) throw fail('connection', 'connect this folder first.');
				const candidate = typed ? {provider: plain.provider, place: plain.place, connectionId: plain.connectionId, typed: typedOf(plain.provider, typed), settings: plainKeySettings(plain.provider, typed)} : null;
				if (candidate) locked = false;
				else await restore(plain);
				active(ticket);
				const current = candidate || held;
				if (locked || !current || current.provider !== plain.provider || current.place !== plain.place || current.connectionId !== plain.connectionId) throw fail('credential', 'type the storage key again: this page does not keep it.');
				const opened = await session(plain.provider, plain.place, current.settings, ticket, plain, {typed: !!typed});
				const result = await opened.plain.syncNow({onProgress});
				active(ticket);
				if (result?.attention?.some(row => row?.reason === 'auth')) { transport?.store.pause(); transport = null; }
				else if (candidate) { held = candidate; bound = {...plain}; await keep(plain, ticket); }
				active(ticket);
				return result;
			});
			if (localHandoffs.size && !closing && !stopping && !locking) {
				const entry = epoch;
				return (async () => {
					while (localHandoffs.size && !closing && !stopping && !locking) {
						await Promise.allSettled([...localHandoffs]);
						if (entry !== epoch) throw Object.assign(fail('cancelled', 'sync stopped. your notes, and what waits to upload, are kept.'), {notesSyncStarted: false});
					}
					return runNow();
				})();
			}
			return runNow();
		},
		handoffLocal() {
			if (locked || closing || stopping || locking) return Promise.reject(fail('cancelled', 'sync stopped. your notes are kept.'));
			const runHandoff = async () => {
				const ticket = epoch, plain = await kept(); active(ticket);
				if (!plain) return {queued: false, state: 'saved'};
				if (bound && !sameConnection(bound, plain)) throw fail('connection', 'the sync folder changed.');
				for (;;) {
					active(ticket);
					if (running) { await running.catch(() => {}); continue; }
					return trackLocal(once(async () => {
						const current = await kept(); active(ticket);
						if (!current || !sameConnection(plain, current)) throw fail('connection', 'the sync folder changed.');
						activePlain = localPlain(current, ticket);
						return activePlain.handoffLocal();
					}));
				}
			};
			return !running || localHandoffs.size ? trackLocal(runHandoff()) : runHandoff();
		},
		async setRememberDevice(enabled) {
			if (!device || device.available === false || typeof device.remember !== 'function' || typeof enabled !== 'boolean') throw fail('device', 'this device cannot remember sync.');
			if (locked) throw fail('credential', 'type the storage key again to change this.');
			const plain = await kept(), owned = plain ? binding(plain, await identity()) : null;
			const {kept: sealed} = await device.remember(owned, enabled); inspected = true; remember = enabled;
			if (enabled && plain && !sealed) await keep(plain);
		},
		async conflicts() {
			const plain = await kept();
			return plain ? localPlain(plain, epoch).conflicts() : [];
		},
		syncHistory(options = {}) { return trackLocal(once(async ticket => (await mediaSession(ticket)).syncHistory(options))); },
		readNoteHistory(options = {}) { return once(async ticket => (await mediaSession(ticket)).readNoteHistory(options)); },
		restoreNoteHistoryMedia(options = {}) { return once(async ticket => (await mediaSession(ticket)).restoreNoteHistoryMedia(options)); },
		removedNotes(options = {}) { return once(async ticket => (await mediaSession(ticket)).removedNotes(options)); },
		restoreRemovedNote(target) { target = structuredClone(target); return once(async ticket => (await mediaSession(ticket)).restoreRemovedNote(target)); },
		mediaChoice(target) { target = structuredClone(target); return once(async ticket => (await mediaSession(ticket)).mediaChoice(target)); },
		resolve(choice) { choice = structuredClone(choice); return once(async ticket => {
			if (choice?.kind === 'media') return (await mediaSession(ticket)).resolve(choice);
			const plain = await kept(); active(ticket);
			if (!plain) throw fail('connection', 'connect this folder first.');
			activePlain = localPlain(plain, ticket);
			return activePlain.resolve(choice);
		}); },
		lock() {
			if (locking) return locking;
			if (closing) {
				const prior = bound && {...bound};
				locking = (async () => {
					try { await closing; return; } catch (error) {
						held = null;
						if (device && device.available !== false) {
							const plain = prior || bound || await kept(), owned = plain && binding(plain, await identity());
							if (typeof device.erase === 'function') { if (owned) await device.erase(owned); }
							else if (owned) { if (!inspected) { await device.read(owned); inspected = true; } await device.forget(); }
						}
						throw error;
					}
				})();
				return locking.finally(() => { locking = null; });
			}
			locked = true; const stopped = stop();
			locking = (async () => {
				let failure; try { await stopped; } catch (error) { failure = error; }
				held = null;
				if (device && device.available !== false) {
					try {
						const plain = bound || await kept(), owned = plain && binding(plain, await identity());
						if (typeof device.erase === 'function') { if (owned) await device.erase(owned); }
						else if (owned) { if (!inspected) { await device.read(owned); inspected = true; } await device.forget(); }
					}
					catch (error) { failure ||= error; }
				}
				if (failure) throw failure;
			})();
			return locking.finally(() => { locking = null; onLock(); });
		},
		doorStatus({doorOrigin, refresh = false} = {}) {
			return (async () => {
				const plain = await kept();
				if (!plain) return {granted: false, code: null, ownerBound: false, paired: false};
				return doorClient.status(plain, {doorOrigin, refresh});
			})();
		},
		grantDoor({doorOrigin} = {}) {
			return once(async ticket => {
				const plain = await kept(); active(ticket);
				if (!plain) throw fail('connection', 'connect this folder first.');
				await restore(plain); active(ticket);
				if (locked || !held || held.provider !== plain.provider || held.place !== plain.place || held.connectionId !== plain.connectionId)
					throw fail('credential', 'type the storage key again: this page does not keep it.');
				if (!plain.binding?.marker || !plain.binding?.storePlace) throw fail('connection', 'sync once in notes before turning on agent access.');
				const payload = {
					provider: plain.provider,
					place: plain.place,
					marker: plain.binding.marker,
					storePlace: plain.binding.storePlace,
					settings: {...held.settings},
				};
				return doorClient.grant({connection: plain, payload, doorOrigin});
			});
		},
		revokeDoor({doorOrigin} = {}) {
			return (async () => {
				const plain = await kept();
				return doorClient.revoke({connection: plain, doorOrigin});
			})();
		},
		pause: () => stop({retire: false}),
		forget() {
			if (closing) return closing;
			let expected = bound && {...bound}; locked = true;
			const stopped = stop(), ticket = epoch;
			closing = (async () => {
			await stopped; active(ticket);
			expected ||= bound && {...bound};
			const plain = await kept(); active(ticket);
			if (plain && expected && !sameConnection(plain, expected)) throw fail('connection', 'the sync folder changed.');
			const owned = plain && binding(plain, await identity()); active(ticket);
			if (plain) { await doorClient.revoke({connection: plain, quiet: true}); await localPlain(plain, ticket).forget({connectionId: plain.connectionId}); }
			active(ticket); held = null; bound = null;
			if (device && device.available !== false) {
				try {
					if (typeof device.erase === 'function') { if (owned) { active(ticket); await device.erase(owned); active(ticket); } }
					else if (owned) { if (!inspected) { await device.read(owned); active(ticket); inspected = true; } active(ticket); await device.forget(); }
				}
				catch (error) { if (error.code === 'cancelled') throw error; throw fail('device', 'the files stopped syncing, but this device could not forget its storage key. clear this site’s storage before leaving a shared device.'); }
			}
			})();
			return closing.finally(() => { closing = null; });
		},
	});
}
