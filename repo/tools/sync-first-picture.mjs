// SPDX-License-Identifier: AGPL-3.0-only
import {readFileSync} from 'node:fs'
import {dirname, join} from 'node:path'
import {fileURLToPath} from 'node:url'
import vm from 'node:vm'
import markdownit from '../agent/vendor/markdownit.mjs'
import {markdownPlugins} from '../agent/markdown-plugins.mjs'
import {RAPIER_MARKDOWN_SPEC, applyMarkdownSpec, installMarkdownMath, splitOpeningFrontmatter} from '../agent/markdown-spec.mjs'
import {configureParser, installMarkdownImages, serializeAsset, appendAssetText, normalizeLabel} from '../spec/md-assets.mjs'
import {replaceLedgerText} from '../kit/ledger/format.mjs'
import {createFolder} from '../notes/folder.mjs'
import {emptyIndex, serializeIndex} from '../notes/model.mjs'
import {sha256, exactBytes} from '../notes/integrity.mjs'
import {readSyncState} from '../notes/sync-state.mjs'
import {readReplicaCheckpoint, replica} from '../notes/sync-replica.mjs'
import {createWebDAVPlainStore} from '../notes/plain-webdav.mjs'
import {createS3PlainStore} from '../notes/plain-s3.mjs'
import {createDropboxPlainStore} from '../notes/plain-dropbox.mjs'
import * as SyncApi from '../notes/sync-api.mjs'
import * as Integrity from '../notes/integrity.mjs'
import {declarations} from './check-satellite-support.mjs'
import {otherWorld, WEBDAV_FIXTURE, S3_FIXTURE, REGISTRATIONS} from './witnesses/_other-storage-fakes.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = join(HERE, '..')
const te = new TextEncoder()

const parser = applyMarkdownSpec(markdownit(RAPIER_MARKDOWN_SPEC.options), markdownPlugins)
installMarkdownMath(parser, RAPIER_MARKDOWN_SPEC.rules.mathBlock)
installMarkdownImages(parser)
configureParser(parser, splitOpeningFrontmatter)

const notesSource = readFileSync(join(REPO_ROOT, 'notes/notes.js'), 'utf8')
const notesProgram = declarations(notesSource, [
	'_rapierNotesSave',
	'_rapierNotesTake',
	'_rapierNotesDocumentBound',
	'_rapierNotesCopyIndex',
	'_rapierNotesIsLocked',
	'_rapierNotesLock',
])
const syncUiSource = readFileSync(join(REPO_ROOT, 'notes/sync-ui.js'), 'utf8')

export const FIXTURE_PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEUlEQVR4nGP476DwH4QZYAwAVYoJeQXE9TAAAAAASUVORK5CYII='

export async function createPictureFixture(runId = '0123456789abcdef01234567') {
	const pngBytes = Uint8Array.from(Buffer.from(FIXTURE_PNG_BASE64, 'base64'))
	const digest = await sha256(pngBytes)
	const label = 'image-' + digest
	const asset = {
		id: normalizeLabel(label),
		label,
		reference: label,
		url: 'data:image/png;base64,' + FIXTURE_PNG_BASE64,
		codec: 'image/png',
		width: 2,
		height: 2,
		byteLength: pngBytes.length,
		bytes: pngBytes,
		title: '',
	}
	asset.block = serializeAsset(asset)
	const stem = 'Sync-proof-' + runId
	const note = stem + '.md'
	const seed = '# Sync proof\n\n' + runId + '\n\nBrowser A: base.\n\nBrowser B: base.\n'
	const withReference = seed + '\n![Picture][' + label + ']\n'
	const initial = appendAssetText(withReference, asset).source
	return {runId, stem, place: stem, note, pngBytes, asset, seed, initial}
}

export function classifyNameShape(name) {
	if (name === '.rapier-sync' || name === '.rapier-cards.json') return name
	if (/^Sync-proof-[0-9a-f]{24}\.md$/.test(name)) return 'Sync-proof-<24-hex>.md'
	if (/^Sync-proof-[0-9a-f]{24} kept(?:\s+\d+)?\.md$/.test(name)) return 'Sync-proof-<24-hex> kept.md'
	if (/^Sync-proof-[0-9a-f]{24} \(conflict \d{4}-\d{2}-\d{2}(?: [0-9a-f]{12})?\)\.md$/.test(name)) {
		return 'Sync-proof-<24-hex> (conflict YYYY-MM-DD).md'
	}
	if (/^Sync-proof-[0-9a-f]{24} \d+\.md$/.test(name)) return 'Sync-proof-<24-hex> <N>.md'
	if (/\.md$/i.test(name)) return '<Title>.md'
	return '<other>'
}

export function createDeviceFolder({id = 'device-' + crypto.randomUUID(), diskDelayMs = 0, clock = () => 1700000000000} = {}) {
	const data = new Map([['notes.json', te.encode(serializeIndex(emptyIndex()))]])
	let hook = null
	const wait = async (op, key) => {
		if (diskDelayMs > 0) await new Promise(resolve => setTimeout(resolve, diskDelayMs))
		if (hook) await hook(op, key)
	}
	const bytes = {
		async read(key) {
			await wait('read', key)
			return data.get(key)?.slice() ?? null
		},
		async write(key, value) {
			await wait('write', key)
			data.set(key, value instanceof Uint8Array ? value.slice() : exactBytes(String(value)))
		},
		async remove(key) {
			await wait('remove', key)
			data.delete(key)
		},
		async list(prefix = '') {
			await wait('list', prefix)
			return [...data.keys()]
				.filter(name => (prefix ? name.startsWith(prefix + '/') && !name.slice(prefix.length + 1).includes('/') : !name.includes('/')))
				.map(name => (prefix ? name.slice(prefix.length + 1) : name))
				.sort()
		},
	}
	const folder = createFolder({store: bytes, shared: false, namespace: () => id, clock})
	return {
		data,
		folder,
		setHook(fn) {
			hook = fn
		},
	}
}

function createMemoryReplicaDisk() {
	const map = new Map()
	return {
		async get(key) {
			return map.get(key)?.slice()
		},
		async put(key, bytes) {
			map.set(key, new Uint8Array(bytes).slice())
		},
		async delete(key) {
			map.delete(key)
		},
		async keys() {
			return [...map.keys()]
		},
	}
}

function createMemoryDeviceStorage() {
	let record = null
	return {
		available: true,
		async update(change) {
			const next = change(structuredClone(record))
			if (next !== undefined) record = structuredClone(next)
			return structuredClone(record)
		},
	}
}

function createPendingStorage() {
	const map = new Map()
	return {
		getItem: key => (map.has(key) ? map.get(key) : null),
		setItem: (key, value) => {
			map.set(key, String(value))
		},
		removeItem: key => {
			map.delete(key)
		},
	}
}

class SheetElement {
	constructor(tag) {
		this.tagName = tag.toUpperCase()
		this.children = []
		this.listeners = {}
		this.attributes = {}
		this.dataset = {}
		this.style = {}
		this.className = ''
		this.value = ''
		this.own = ''
		this.disabled = false
	}
	set textContent(value) {
		this.own = String(value)
		this.children = []
	}
	get textContent() {
		return this.own + this.children.map(child => child.textContent).join('')
	}
	append(...nodes) {
		this.children.push(...nodes)
	}
	replaceChildren(...nodes) {
		this.children = nodes
	}
	setAttribute(key, value) {
		this.attributes[key] = String(value)
	}
	toggleAttribute(key, force) {
		const next = force === undefined ? !(key in this.attributes) : !!force
		if (next) this.attributes[key] = ''
		else delete this.attributes[key]
		return next
	}
	addEventListener(key, fn) {
		const list = this.listeners[key] || (this.listeners[key] = [])
		list.push(fn)
	}
	click() {
		for (const fn of this.listeners.click || []) fn({target: this})
	}
	focus() {}
	querySelectorAll(selector) {
		const found = []
		const match = el =>
			selector.split(',').some(part => {
				const parsed = /^([a-z]*)(?:\.([\w-]+))?(?:\[type="(\w+)"\])?$/.exec(part.trim())
				return (
					parsed &&
					(!parsed[1] || el.tagName === parsed[1].toUpperCase()) &&
					(!parsed[2] || el.className.split(/\s+/).includes(parsed[2])) &&
					(!parsed[3] || el.type === parsed[3])
				)
			})
		const walk = el => {
			for (const child of el.children) {
				if (match(child)) found.push(child)
				walk(child)
			}
		}
		walk(this)
		return found
	}
	querySelector(selector) {
		return this.querySelectorAll(selector)[0] || null
	}
}

async function openDropboxToken(world) {
	const authUrl =
		'https://www.dropbox.com/oauth2/authorize?' +
		new URLSearchParams({
			client_id: REGISTRATIONS.dropbox.clientId,
			redirect_uri: REGISTRATIONS.dropbox.redirectUri,
			response_type: 'code',
			code_challenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
			code_challenge_method: 'S256',
			token_access_type: 'offline',
			scope: 'files.metadata.read files.content.read files.content.write',
			state: 'state-' + 'a'.repeat(32),
		})
	const back = new URL(world.consent(authUrl))
	const res = await world.fetch('https://api.dropboxapi.com/oauth2/token', {
		method: 'POST',
		headers: {'Content-Type': 'application/x-www-form-urlencoded'},
		body: new URLSearchParams({
			grant_type: 'authorization_code',
			code: back.searchParams.get('code'),
			client_id: REGISTRATIONS.dropbox.clientId,
			redirect_uri: REGISTRATIONS.dropbox.redirectUri,
			code_verifier: 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk',
		}).toString(),
	})
	return res.json()
}

export async function runDirectCoreFirstPicture(provider, {runId = '0123456789abcdef01234567'} = {}) {
	const world = otherWorld()
	const facts = await createPictureFixture(runId)
	let store
	if (provider === 'webdav') {
		store = createWebDAVPlainStore({
			fetch: world.fetch,
			endpoint: WEBDAV_FIXTURE.endpoint + facts.place + '/',
			username: WEBDAV_FIXTURE.username,
			password: WEBDAV_FIXTURE.password,
			authorizeEndpoint: async ({network, cleartext}) => network === 'public' && !cleartext,
			disk: createMemoryReplicaDisk(),
		})
	} else if (provider === 's3') {
		store = createS3PlainStore({
			fetch: world.fetch,
			endpoint: S3_FIXTURE.endpoint,
			bucket: S3_FIXTURE.bucket,
			region: S3_FIXTURE.region,
			addressingStyle: 'path',
			folder: facts.place,
			accessKeyId: S3_FIXTURE.accessKeyId,
			secretAccessKey: S3_FIXTURE.secretAccessKey,
			disk: createMemoryReplicaDisk(),
		})
	} else if (provider === 'dropbox') {
		const token = await openDropboxToken(world)
		store = createDropboxPlainStore({
			fetch: world.fetch,
			folder: '/' + facts.place,
			token: Object.freeze({provider: 'dropbox', tokenType: 'Bearer', accessToken: token.access_token}),
			disk: createMemoryReplicaDisk(),
		})
	} else {
		throw new Error('Unsupported provider: ' + provider)
	}
	await store.destinationIdentity({create: true})
	await store.connect()
	const connectRequests = world.requests.length
	const core = await replica({disk: createMemoryReplicaDisk(), store, device: 'device-a'})
	const cardsBytes = te.encode(
		JSON.stringify({
			version: 1,
			notes: {[facts.note]: {at: 1700000000000, pinned: false, colour: '', category: '', archived: false, order: ''}},
			sections: {at: 0, list: []},
		})
	)
	await core.save(facts.note, exactBytes(facts.seed))
	await core.save('.rapier-cards.json', cardsBytes)
	await core.save(facts.note, exactBytes(facts.initial))
	await core.sync()
	const syncResult = core.status()
	const snap = core.snapshot()
	const listing = await store.list()
	return {
		provider,
		connectRequests,
		postConnectRequests: world.requests.length - connectRequests,
		state: syncResult.state,
		coreLast: snap.last,
		pending: Object.keys(snap.pending),
		outcomesCount: Object.keys(snap.outcomes).length,
		baseShapes: Object.keys(snap.base).map(classifyNameShape).sort(),
		remoteShapes: listing.map(row => classifyNameShape(row.name)).sort(),
	}
}

export async function createPageHarness({
	provider,
	world = otherWorld(),
	runId = '0123456789abcdef01234567',
	diskDelayMs = 0,
	settleDelayMs = 0,
	flushSavesOpenNote = false,
} = {}) {
	const facts = await createPictureFixture(runId)
	const deviceFolder = createDeviceFolder({id: 'page-' + provider + '-' + crypto.randomUUID(), diskDelayMs})
	const {folder} = deviceFolder
	const devices = new Map()
	const deviceStorage = scope => {
		if (!devices.has(scope)) devices.set(scope, createMemoryDeviceStorage())
		return devices.get(scope)
	}
	let keySession = null
	let providerSession = null
	let sessionSyncError = null

	const sessionApi = {
		...SyncApi,
		WEB_SYNC_PRO: true,
		providerGate: () => ({ready: true, reason: ''}),
		createDeviceStorage: ({scope}) => deviceStorage(scope),
		createPlainRelay: () => (...args) => world.fetch(...args),
		createPlainKeySession(opts) {
			const raw = SyncApi.createPlainKeySession(opts)
			keySession = Object.freeze({
				...raw,
				async syncNow(...args) {
					try {
						return await raw.syncNow(...args)
					} catch (err) {
						sessionSyncError = {code: err?.code ?? null, notesSyncStarted: err?.notesSyncStarted}
						throw err
					}
				},
			})
			return keySession
		},
		createProviderSession(opts) {
			const raw = SyncApi.createProviderSession({
				...opts,
				registrations: REGISTRATIONS,
				listed: [{id: provider, ready: true}],
			})
			if ((opts.provider || 'cloudflare') === provider) {
				providerSession = Object.freeze({
					...raw,
					async plainSyncNow(...args) {
						try {
							return await raw.plainSyncNow(...args)
						} catch (err) {
							sessionSyncError = {code: err?.code ?? null, notesSyncStarted: err?.notesSyncStarted}
							throw err
						}
					},
				})
				return providerSession
			}
			return raw
		},
	}

	const notesState = {
		current: null,
		currentProof: null,
		index: (await folder.read()).index,
		texts: new Map(),
		attempted: new Map(),
		attemptedLedger: new Map(),
		captured: new Set(),
		selected: new Set(),
		thumbQueue: [],
		locking: false,
	}
	const identity = {authority: null, epoch: 1}
	const store = {
		folder,
		bytes: folder.store,
		kind: async () => 'persistent',
		read: async name => {
			const bytes = await folder.store.read(name)
			return bytes ? new TextDecoder().decode(bytes) : null
		},
		settle: async () => {
			if (settleDelayMs > 0) await new Promise(resolve => setTimeout(resolve, settleDelayMs))
		},
	}
	const overlay = new SheetElement('div')
	const body = new SheetElement('div')
	const closeButton = new SheetElement('button')
	body.className = 'notes-sync-body'
	closeButton.className = 'notes-sync-close'
	overlay.append(body, closeButton)
	const timers = new Map()
	let timerId = 0
	let navUrl = null

	const context = vm.createContext({
		console,
		structuredClone,
		crypto,
		URL,
		URLSearchParams,
		DOMException,
		TextEncoder,
		TextDecoder,
		Uint8Array,
		AbortController,
		window: {fetch: (...args) => world.fetch(...args), addEventListener() {}},
		location: {
			href: 'https://rapier.website/notes',
			origin: 'https://rapier.website',
			protocol: 'https:',
			pathname: '/notes',
			search: '',
			hash: '',
			assign(url) {
				navUrl = url
			},
		},
		history: {replaceState() {}},
		navigator: {onLine: true},
		sessionStorage: createPendingStorage(),
		addEventListener() {},
		removeEventListener() {},
		document: {
			hidden: false,
			addEventListener() {},
			createElement: tag => new SheetElement(tag),
			querySelector: () => null,
			getElementById: id => (id === 'notes-sync-overlay' ? overlay : null),
		},
		setTimeout: (fn, delay) => {
			const id = ++timerId
			timers.set(id, {fn, delay})
			return id
		},
		clearTimeout: id => timers.delete(id),
		openDialog() {},
		closeDialog() {},
		renderSettings() {},
		showToast() {},
		_rapierProgressOver: () => ({open: () => ({set() {}, end() {}}), release() {}}),
		RapierNotesSyncSession: sessionApi,
		RapierNotesIntegrity: Integrity,
		RapierStorage: {scope: ''},
		RapierProducts: {WEB_FREE_SYNC: ['cloudflare']},
		RapierPlatform: {environment: {id: 'web'}, pro: {supported: true, state: () => ({unlocked: true})}},
		_rapierFeatureAllowed: () => true,
		_rapierRequireFeature: () => true,
		_rapierBootFactsPublished: Promise.resolve(),
		_rapierBootPathAndQuery: () => '/notes',
		_rapierNotes: notesState,
		_rapierNotesStore: store,
		rapier: {identity, document: {filename: facts.note}},
		_rapierProgressOpen: () => ({set() {}, end() {}}),
		_rapierNotesReady: async () => {},
		_rapierNotesRemindSync() {},
		_rapierNotesAskPersistenceOnce() {},
		_rapierNotesFolderChanged: async () => {
			notesState.index = (await folder.read()).index
		},
		_rapierNotesPending: {known: () => null},
		_rapierMutationStamp: () => ({}),
		_rapierMutationStampIsCurrent: () => true,
		_rapierNotesStorageKind: async () => 'persistent',
		_rapierIsDirty: () => false,
		_rapierNotesHasStore: () => true,
		_rapierNotesFlush: async () => {
			if (flushSavesOpenNote && notesState.current && notesState.currentProof) {
				const cur = await folder.readCanonical({file: notesState.current, id: notesState.currentProof.id})
				await context._rapierNotesSave(notesState.current, notesState.currentProof.text, cur.ledger, {exact: true})
			}
			await store.settle()
			return {}
		},
		_rapierNotesEditor: async () => false,
		_rapierNotesLoad: async () => {},
	})
	context.window.top = context.window
	vm.runInContext(notesProgram + '\n' + syncUiSource + '\nglobalThis.__sync = _rapierNotesSyncUi\n', context)
	const syncUi = context.__sync

	async function connect() {
		syncUi.open({others: true})
		while (syncUi.status().busy || !body.children.length) await new Promise(resolve => setTimeout(resolve, 2))
		if (provider === 'webdav' || provider === 's3') {
			const choiceButton = body.children.find(el => el.dataset?.syncKey === 'plain-key:' + provider)
			choiceButton.click()
			while (!body.children.find(el => el.dataset?.syncKey === 'plain-connect')) {
				await new Promise(resolve => setTimeout(resolve, 2))
			}
			const textInputs = body.querySelectorAll('input').filter(el => el.type === 'text' || el.type === 'password')
			const values =
				provider === 'webdav'
					? [WEBDAV_FIXTURE.endpoint, WEBDAV_FIXTURE.username, WEBDAV_FIXTURE.password, facts.place]
					: [
							S3_FIXTURE.endpoint,
							S3_FIXTURE.bucket,
							S3_FIXTURE.region,
							S3_FIXTURE.accessKeyId,
							S3_FIXTURE.secretAccessKey,
							facts.place,
						]
			textInputs.forEach((el, index) => {
				el.value = values[index]
			})
			body.children.find(el => el.dataset?.syncKey === 'plain-connect').click()
		} else {
			navUrl = null
			body.children.find(el => el.dataset?.syncKey === 'provider:' + provider).click()
			while (!navUrl) await new Promise(resolve => setTimeout(resolve, 2))
			const back = new URL(world.consent(navUrl))
			context.location.href = back.href
			syncUi.consume({params: back.searchParams, hash: back.hash})
		}
		while (!(await readSyncState(folder)).plain?.replica || syncUi.status().busy) {
			await new Promise(resolve => setTimeout(resolve, 2))
		}
	}

	async function openNoteInEditor(file) {
		const {index} = await folder.read()
		notesState.index = index
		const entry = index.notes[file]
		const opened = await folder.readCanonical({file, id: entry.id})
		identity.authority = opened.ledger.documentAuthority
		identity.epoch++
		notesState.current = file
		notesState.currentProof = Object.freeze({
			file,
			id: entry.id,
			text: opened.text,
			digest: opened.digest,
			ledger: opened.ledger.sha256,
			folder: store.folder,
			bytes: store.bytes,
			authority: identity.authority,
			epoch: identity.epoch,
		})
		return opened
	}

	async function inspect() {
		const plain = (await readSyncState(folder)).plain
		const journal = plain?.replica ? await readReplicaCheckpoint(plain.replica) : null
		const index = (await folder.read()).index
		const liveNotes = Object.entries(index.notes)
			.filter(([, row]) => !row.trashed)
			.map(([name]) => name)
			.sort()
		const sessionState = provider === 'webdav' || provider === 's3' ? await keySession?.status() : providerSession?.status()
		const uiState = syncUi.status()
		const coreSettled = Boolean(
			journal &&
				!Object.keys(journal.pending).length &&
				!journal.moves?.length &&
				!Object.keys(journal.holds || {}).length &&
				Object.entries(journal.files).every(([name, hash]) => journal.base[name]?.hash === hash) &&
				Object.keys(journal.base).every(name => Object.hasOwn(journal.files, name))
		)
		return {
			liveCount: liveNotes.length,
			liveShapes: liveNotes.map(classifyNameShape),
			sessionBusy: sessionState?.busy === true,
			sessionHasBusyField: sessionState != null && Object.hasOwn(sessionState, 'busy'),
			uiBusy: uiState?.busy === true,
			snapshotBusy: Boolean(sessionState?.busy === true || uiState?.busy === true),
			coreState: journal?.last ?? null,
			coreSettled,
			pending: journal ? Object.keys(journal.pending) : [],
			outcomes: journal ? Object.keys(journal.outcomes) : [],
			baseShapes: journal ? Object.keys(journal.base).map(classifyNameShape).sort() : [],
			fileShapes: journal ? Object.keys(journal.files).map(classifyNameShape).sort() : [],
		}
	}

	return {
		provider,
		world,
		facts,
		folder,
		deviceFolder,
		syncUi,
		closeSheet: () => closeButton.click(),
		saveNote: (file, text, ledger, opts) => context._rapierNotesSave(file, text, ledger, opts),
		openNoteInEditor,
		connect,
		inspect,
		get keySession() {
			return keySession
		},
		get providerSession() {
			return providerSession
		},
		clearSessionSyncError() {
			sessionSyncError = null
		},
		get sessionSyncError() {
			return sessionSyncError
		},
		close: () => folder.close(),
	}
}

export async function runOverlappingSaveAndSync(provider) {
	const h = await createPageHarness({provider, diskDelayMs: 2})
	try {
		await h.connect()
		const connectRequests = h.world.requests.length
		const created = await h.folder.create(h.facts.seed, h.facts.note)
		h.closeSheet()
		await h.openNoteInEditor(created.file)
		await h.saveNote(created.file, h.facts.initial)
		const duringHandoff = await h.inspect()
		h.clearSessionSyncError()
		const syncAnswer = await h.syncUi.syncNow()
		const postConnectRequests = h.world.requests.length - connectRequests
		await new Promise(resolve => setTimeout(resolve, 120))
		const afterHandoff = await h.inspect()
		return {
			provider,
			connectRequests,
			postConnectRequests,
			duringHandoff: {
				sessionHasBusyField: duringHandoff.sessionHasBusyField,
				sessionBusy: duringHandoff.sessionBusy,
				uiBusy: duringHandoff.uiBusy,
				snapshotBusy: duringHandoff.snapshotBusy,
			},
			syncAnswer,
			sessionSyncError: h.sessionSyncError,
			afterHandoff: {
				coreState: afterHandoff.coreState,
				coreSettled: afterHandoff.coreSettled,
				pending: afterHandoff.pending,
				outcomes: afterHandoff.outcomes,
				baseShapes: afterHandoff.baseShapes,
				fileShapes: afterHandoff.fileShapes,
			},
		}
	} finally {
		await h.close()
	}
}

export async function runFlushTriggeredHandoffDuringSync(provider) {
	const h = await createPageHarness({provider, diskDelayMs: 1, settleDelayMs: 18, flushSavesOpenNote: true})
	try {
		await h.connect()
		const connectRequests = h.world.requests.length
		const created = await h.folder.create(h.facts.seed, h.facts.note)
		h.closeSheet()
		await h.openNoteInEditor(created.file)
		await h.saveNote(created.file, h.facts.initial)
		for (let i = 0; i < 100; i++) {
			const st = await h.inspect()
			if (!st.snapshotBusy && st.fileShapes.includes('Sync-proof-<24-hex>.md')) break
			await new Promise(resolve => setTimeout(resolve, 10))
		}
		await new Promise(resolve => setTimeout(resolve, 20))
		await h.openNoteInEditor(created.file)
		h.clearSessionSyncError()
		const syncAnswer = await h.syncUi.syncNow()
		const postConnectRequests = h.world.requests.length - connectRequests
		const afterSync = await h.inspect()
		return {
			provider,
			postConnectRequests,
			syncAnswer,
			sessionSyncError: h.sessionSyncError,
			afterSync: {
				coreState: afterSync.coreState,
				coreSettled: afterSync.coreSettled,
				baseShapes: afterSync.baseShapes,
			},
		}
	} finally {
		await h.close()
	}
}

export async function runExtraLiveNoteComparison() {
	const world = otherWorld()
	const hA = await createPageHarness({provider: 'dropbox', world})
	const hB = await createPageHarness({provider: 'dropbox', world})
	try {
		const beforeConnect = await hA.inspect()
		await hA.connect()
		const afterConnect = await hA.inspect()
		const dropboxRoot = '/rapier notes'
		const listRemoteShapes = () =>
			[...world.stores.dropbox.entries()]
				.filter(([path, entry]) => path.startsWith(dropboxRoot + '/') && !entry.folder)
				.map(([, entry]) => classifyNameShape(entry.name))
				.sort()
		const storageAfterConnect = listRemoteShapes()

		const created = await hA.folder.create(hA.facts.seed, hA.facts.note)
		const seedCanonical = await hA.folder.readCanonical({file: created.file, id: created.id})
		await hA.openNoteInEditor(created.file)
		await hA.saveNote(created.file, hA.facts.initial)
		await new Promise(resolve => setTimeout(resolve, 60))
		const afterCleanPicture = await hA.inspect()

		const afterImageCanonical = await hA.folder.readCanonical({file: created.file, id: created.id})
		const cutText = hA.facts.initial.replace(/\n\nBrowser B: base\.\n/, '\n\nBrowser B: base.\n\n')
		const rewoundLedger = replaceLedgerText(seedCanonical.ledger, cutText, {
			actor: {kind: 'human', id: 'local'},
			operation: 'Insert image',
			at: 1700000001000,
		})
		const keptReceipt = await hA.folder.save({
			file: created.file,
			id: created.id,
			expectedDigest: [afterImageCanonical.digest],
			text: cutText,
			ledger: rewoundLedger,
		})
		const afterUntouchedEdgeCut = await hA.inspect()
		await hA.syncUi.handoffLocal()
		const syncA = await hA.syncUi.syncNow()
		const storageAfterSync = listRemoteShapes()

		await hB.connect()
		const syncB = await hB.syncUi.syncNow()
		const profileBAfterSync = await hB.inspect()

		return {
			beforeConnect: {count: beforeConnect.liveCount, shapes: beforeConnect.liveShapes},
			afterConnect: {count: afterConnect.liveCount, shapes: afterConnect.liveShapes},
			storageAfterConnect: {count: storageAfterConnect.length, shapes: storageAfterConnect},
			afterCleanPicture: {count: afterCleanPicture.liveCount, shapes: afterCleanPicture.liveShapes},
			keptCopyTriggered: Boolean(keptReceipt.copied),
			keptCopyShape: classifyNameShape(keptReceipt.file),
			afterUntouchedEdgeCut: {count: afterUntouchedEdgeCut.liveCount, shapes: afterUntouchedEdgeCut.liveShapes},
			syncA,
			storageAfterSync: {count: storageAfterSync.length, shapes: storageAfterSync},
			syncB,
			profileBAfterSync: {count: profileBAfterSync.liveCount, shapes: profileBAfterSync.liveShapes},
		}
	} finally {
		await hA.close()
		await hB.close()
	}
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
	const directCore = {}
	const overlapRace = {}
	const flushRace = {}
	for (const provider of ['webdav', 's3', 'dropbox']) {
		directCore[provider] = await runDirectCoreFirstPicture(provider)
		overlapRace[provider] = await runOverlappingSaveAndSync(provider)
		flushRace[provider] = await runFlushTriggeredHandoffDuringSync(provider)
	}
	const extraLiveNote = await runExtraLiveNoteComparison()
	process.stdout.write(JSON.stringify({directCore, overlapRace, flushRace, extraLiveNote}, null, 2) + '\n')
}
