// SPDX-License-Identifier: MIT

export const EXTENSION = 'website.rapier/speedracer';
const SANDBOX = 'allow-scripts allow-same-origin allow-forms allow-modals allow-popups';
const FEATURES = {camera: 'camera', microphone: 'microphone', geolocation: 'geolocation', clipboardWrite: 'clipboard-write'};

export function descriptorOf(html) {
	const found = [...String(html).matchAll(/<script\b[^>]*\btype=["']application\/speedracer-app\+json["'][^>]*>([\s\S]*?)<\/script>/gi)];
	if (found.length !== 1) throw new Error('An app has exactly one speedracer descriptor; found ' + found.length + '.');
	const value = JSON.parse(found[0][1]);
	if (value?.speedracer !== 1 || !/^[a-z0-9-]{1,64}$/.test(value.name || '') || typeof value.version !== 'string')
		throw new Error('The descriptor needs speedracer: 1, a name and a version.');
	return {uses: [], csp: {}, permissions: {}, ...value};
}

export function frameCsp({csp = {}}) {
	const list = key => (csp[key] || []).filter(entry => /^(https?|wss?):\/\/[a-z0-9.*:-]+$/i.test(entry)).join(' ');
	return [
		"default-src 'self' data: blob:",
		"script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' blob: " + list('resourceDomains'),
		"style-src 'self' 'unsafe-inline' " + list('resourceDomains'),
		"img-src 'self' data: blob: " + list('resourceDomains'),
		"font-src 'self' data: " + list('resourceDomains'),
		"media-src 'self' data: blob: " + list('resourceDomains'),
		"connect-src 'self' " + list('connectDomains'),
		"frame-src 'self' " + list('frameDomains'),
		"worker-src 'self' blob:",
		"base-uri 'self' " + list('baseUriDomains'),
		"object-src 'none'",
		"form-action 'none'",
	].map(row => row.trim()).join('; ');
}

export function frameAllow({permissions = {}}) {
	return Object.keys(permissions).filter(key => Object.hasOwn(FEATURES, key)).map(key => FEATURES[key]).join('; ');
}

const refuse = (reason, extra = {}) => Object.assign(new Error(reason), {rpc: {code: -31010, message: reason, data: {reason, ...extra}}});

const bytesOf = value => value instanceof Blob ? value.size : new TextEncoder().encode(JSON.stringify(value) ?? '').length;
const STORE_BYTES = 32 * 1024 * 1024, STORE_TOTAL_BYTES = 256 * 1024 * 1024, FILE_BYTES = 64 * 1024 * 1024;

export function memoryStore(records = new Map()) {
	const value = record => record.value instanceof Blob ? record.value : structuredClone(record.value);
	const check = (key, ifVersion) => {
		if (typeof key !== 'string' || !key.length || key.length > 512) throw refuse('failed');
		const version = records.get(key)?.version || 0;
		if (ifVersion != null && ifVersion !== version) throw refuse('conflict', {version});
		return version;
	};
	return {
		records,
		get: ({key}) => records.has(key) ? {value: value(records.get(key)), version: records.get(key).version} : {value: null, version: 0},
		put: ({key, value: next, ifVersion}) => {
			const version = check(key, ifVersion) + 1;
			const size = bytesOf(next);
			if (size > STORE_BYTES) throw refuse('too_large');
			let total = size;
			for (const [other, record] of records) if (other !== key) total += bytesOf(record.value);
			if (total > STORE_TOTAL_BYTES) throw refuse('too_large');
			records.set(key, {value: next instanceof Blob ? next : structuredClone(next), version});
			return {version};
		},
		delete: ({key, ifVersion}) => { check(key, ifVersion); records.delete(key); return {}; },
		list: ({prefix = ''} = {}) => ({keys: [...records].filter(([key]) => key.startsWith(prefix)).map(([key, record]) => ({key, version: record.version}))}),
	};
}

export function memoryFiles(pick) {
	const files = new Map(), handles = new Map();
	const add = (name, type, content) => {
		const id = crypto.randomUUID();
		files.set(id, {name, type, content, version: crypto.randomUUID()});
		return id;
	};
	const handle = (fileId, readOnly) => { const id = 'h-' + crypto.randomUUID(); handles.set(id, {fileId, readOnly, revoked: false}); return id; };
	const held = id => {
		const entry = handles.get(id);
		if (!entry) throw refuse('not_found');
		if (entry.revoked) throw refuse('revoked');
		if (!files.has(entry.fileId)) throw refuse('not_found');
		return entry;
	};
	const shown = (id, file) => ({id, name: file.name, type: file.type, version: file.version, content: file.content});
	return {
		files, add, revoke: id => { if (handles.has(id)) handles.get(id).revoked = true; },
		open: async ({types, readOnly = false} = {}) => {
			const fileId = await pick({purpose: 'open', types, readOnly, files});
			if (!fileId) return {cancelled: true};
			const id = handle(fileId, readOnly);
			return shown(id, files.get(fileId));
		},
		read: ({id}) => shown(id, files.get(held(id).fileId)),
		write: ({id, content, ifVersion}) => {
			const entry = held(id), file = files.get(entry.fileId);
			if (entry.readOnly) throw refuse('denied');
			if (ifVersion != null && ifVersion !== file.version) throw refuse('conflict', {version: file.version});
			if (!(content instanceof Blob)) throw refuse('failed');
			if (content.size > FILE_BYTES) throw refuse('too_large');
			Object.assign(file, {content, version: crypto.randomUUID()});
			return {version: file.version, name: file.name};
		},
		create: async ({name, type, content}) => {
			if (content instanceof Blob && content.size > FILE_BYTES) throw refuse('too_large');
			const chosen = await pick({purpose: 'create', name, type, files});
			if (!chosen) return {cancelled: true};
			const fileId = add(String(chosen), String(type || ''), content);
			const file = files.get(fileId);
			return {id: handle(fileId, false), name: file.name, type: file.type, version: file.version};
		},
	};
}

export function mount({container, url, descriptor, store, files, onStatus = () => {}, confirm = () => false}) {
	const origin = new URL(url).origin, frame = document.createElement('iframe');
	frame.name = 'speedracer';
	frame.setAttribute('sandbox', SANDBOX);
	frame.allow = frameAllow(descriptor);
	frame.src = url;
	const services = {};
	if (descriptor.uses.includes('store') && store) services.store = store;
	if (descriptor.uses.includes('files') && files) services.files = files;
	const grants = Object.fromEntries(Object.keys(services).map(name => [name, name === 'store' ? {maxValueBytes: STORE_BYTES} : {maxBytes: FILE_BYTES}]));
	const pending = new Map(), status = {title: '', dirty: false};
	let sequence = 0, initialized, heard = false, toolsChanged = () => {};
	const ready = new Promise(resolve => { initialized = resolve; });
	const post = message => frame.contentWindow.postMessage({jsonrpc: '2.0', ...message}, origin);
	const request = (method, params = {}) => new Promise((resolve, reject) => {
		const id = 'host-' + ++sequence;
		pending.set(id, {resolve, reject});
		post({id, method, params});
	});
	async function answer(message) {
		const [, service, verb] = /^speedracer\/(store|files)\/(get|put|delete|list|open|read|write|create)$/.exec(message.method) || [];
		if (message.method === 'ui/initialize') return {protocolVersion: message.params?.protocolVersion, hostInfo: {name: 'speedracer-host', version: '1'},
			hostCapabilities: {openLinks: {}, extensions: {[EXTENSION]: grants}}, hostContext: {theme: 'light', platform: 'web'}};
		if (!heard) throw refuse('denied');
		if (message.method === 'ui/open-link') {
			const link = URL.parse(String(message.params?.url || ''));
			if (!/^https?:$/.test(link?.protocol)) throw refuse('denied');
			window.open(link.href, '_blank', 'noopener');
			return {};
		}
		if (!service) throw Object.assign(new Error('Method not found'), {rpc: {code: -32601, message: 'Method not found'}});
		if (!services[service] || !services[service][verb]) throw refuse('denied');
		return services[service][verb](message.params || {});
	}
	function listen(event) {
		const message = event.data;
		if (event.source !== frame.contentWindow || event.origin !== origin || message?.jsonrpc !== '2.0') return;
		if (message.method && message.id != null) {
			Promise.resolve().then(() => answer(message)).then(result => post({id: message.id, result}),
				error => post({id: message.id, error: error.rpc || {code: -31010, message: String(error.message), data: {reason: 'failed'}}}));
		} else if (message.method === 'ui/notifications/initialized') { heard = true; initialized(); }
		else if (message.method === 'notifications/tools/list_changed') toolsChanged();
		else if (message.method === 'speedracer/notifications/status') {
			const {title, dirty} = message.params || {};
			if (typeof title === 'string') status.title = title;
			if (typeof dirty === 'boolean') status.dirty = dirty;
			onStatus({...status});
		}
		else if (!message.method && pending.has(message.id)) {
			const waiter = pending.get(message.id); pending.delete(message.id);
			if (message.error) waiter.reject(Object.assign(new Error(message.error.message), {data: message.error.data}));
			else waiter.resolve(message.result);
		}
	}
	window.addEventListener('message', listen);
	container.append(frame);
	return {
		frame, ready, status, grants,
		onToolsChanged: callback => { toolsChanged = callback; },
		tools: async () => { await ready; return (await request('tools/list')).tools; },
		call: async (name, args = {}, {agent} = {}) => {
			await ready;
			return request('tools/call', {name, arguments: args, ...(agent ? {_meta: {[EXTENSION]: {agent}}} : {})});
		},
		teardown: async (reason = 'closed') => {
			const kept = await request('ui/resource-teardown', {reason}).then(() => true, () => false);
			if (!kept && !await confirm({reason, status: {...status}})) return false;
			window.removeEventListener('message', listen);
			frame.remove();
			return true;
		},
	};
}
