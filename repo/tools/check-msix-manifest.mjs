// SPDX-License-Identifier: AGPL-3.0-only
import {createHash} from 'node:crypto';
import {open, readFile, mkdir, writeFile} from 'node:fs/promises';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {crc32, deflateSync, inflateSync} from 'node:zlib';
import {architectureMachine} from '../windows/open-build/check-machine.mjs';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const FOUNDATION = 'http://schemas.microsoft.com/appx/manifest/foundation/windows10';
const UAP = 'http://schemas.microsoft.com/appx/manifest/uap/windows10';
const UAP10 = 'http://schemas.microsoft.com/appx/manifest/uap/windows10/10';
const UAP3 = 'http://schemas.microsoft.com/appx/manifest/uap/windows10/3';
const COM = 'http://schemas.microsoft.com/appx/manifest/com/windows10';
const RESCAP = 'http://schemas.microsoft.com/appx/manifest/foundation/windows10/restrictedcapabilities';
const PUBLISHER = /^(?:CN|L|O|OU|E|C|S|STREET|T|G|I|SN|DC|SERIALNUMBER|(?:OID\.(?:0|[1-9][0-9]*)(?:\.(?:0|[1-9][0-9]*))+))=(?:(?:[^,+="<>#;])+|".*")(?:, (?:(?:CN|L|O|OU|E|C|S|STREET|T|G|I|SN|DC|SERIALNUMBER|(?:OID\.(?:0|[1-9][0-9]*)(?:\.(?:0|[1-9][0-9]*))+))=(?:(?:[^,+="<>#;])+|".*")))*$/;
const LOGOS = {
	'Assets/StoreLogo.png': [50, 50],
	'Assets/Square150x150Logo.png': [150, 150],
	'Assets/Square44x44Logo.png': [44, 44],
};

const fail = message => { const error = new Error(message); error.invalid = true; throw error; };

function args(argv) {
	const out = {manifest: join(repo, 'windows/msix/AppxManifest.xml'), version: '', architecture: process.env.ARCH || 'x64', write: '', logos: '', layout: '', icon: join(repo, 'icon-512.png'), test: false};
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		const next = () => { if (i + 1 >= argv.length) fail('missing value for ' + arg); return argv[++i]; };
		if (arg === '--manifest') out.manifest = next();
		else if (arg === '--version') out.version = next();
		else if (arg === '--arch') out.architecture = next();
		else if (arg === '--write') out.write = next();
		else if (arg === '--logos') out.logos = next();
		else if (arg === '--layout') out.layout = next();
		else if (arg === '--icon') out.icon = next();
		else if (arg === '--test') out.test = true;
		else fail('unknown argument ' + arg);
	}
	if (out.layout) out.manifest = join(out.layout, 'AppxManifest.xml');
	try { architectureMachine(out.architecture); } catch (error) { fail(error.message); }
	return out;
}

function decode(text) {
	let out = '';
	for (let i = 0; i < text.length; i++) {
		const code = text.charCodeAt(i);
		if (code < 0x20 && code !== 0x9 && code !== 0xA && code !== 0xD) fail('manifest has a control character');
		if (text[i] !== '&') { out += text[i]; continue; }
		const end = text.indexOf(';', i);
		const ent = end < 0 ? '' : text.slice(i + 1, end);
		const value = ent === 'lt' ? '<' : ent === 'gt' ? '>' : ent === 'amp' ? '&' : ent === 'quot' ? '"' : ent === 'apos' ? "'"
			: /^#x[0-9A-Fa-f]+$/.test(ent) ? String.fromCodePoint(parseInt(ent.slice(2), 16))
			: /^#[0-9]+$/.test(ent) ? String.fromCodePoint(parseInt(ent.slice(1), 10)) : '';
		if (!value) fail('manifest has an entity this checker does not accept');
		out += value;
		i = end;
	}
	return out;
}

export function parseXml(source) {
	if (source.charCodeAt(0) === 0xFEFF) fail('manifest has a BOM');
	const s = source;
	let i = 0;
	const skipWs = () => { while (i < s.length && /[ \t\r\n]/.test(s[i])) i++; };
	const readName = () => {
		if (!/[A-Za-z_:]/.test(s[i] || '')) fail('expected a name');
		const start = i++;
		while (i < s.length && /[A-Za-z0-9._:-]/.test(s[i])) i++;
		return s.slice(start, i);
	};
	const skipComment = () => {
		const end = s.indexOf('-->', i);
		if (!s.startsWith('<!--', i) || end < 0 || s.slice(i + 4, end).includes('--')) fail('bad comment');
		i = end + 3;
	};
	const skipPi = () => {
		const end = s.indexOf('?>', i);
		if (!s.startsWith('<?', i) || end < 0) fail('bad declaration');
		i = end + 2;
	};
	function element(parent) {
		if (s[i] !== '<') fail('expected an element');
		i++;
		const rawName = readName();
		const raw = [];
		let self = false;
		while (true) {
			skipWs();
			if (s.startsWith('/>', i)) { i += 2; self = true; break; }
			if (s[i] === '>') { i++; break; }
			const name = readName();
			skipWs();
			if (s[i] !== '=') fail('expected =');
			i++;
			skipWs();
			const quote = s[i];
			if (quote !== '"' && quote !== "'") fail('expected a quoted attribute');
			const start = ++i;
			while (i < s.length && s[i] !== quote) i++;
			if (i >= s.length) fail('unclosed attribute');
			raw.push({name, value: decode(s.slice(start, i))});
			i++;
		}
		const scope = new Map(parent);
		for (const attr of raw) {
			if (attr.name === 'xmlns') scope.set('', attr.value);
			else if (attr.name.startsWith('xmlns:')) scope.set(attr.name.slice(6), attr.value);
		}
		const qualify = (name, attribute) => {
			const colon = name.indexOf(':');
			if (colon < 0) return {ns: attribute ? '' : (scope.get('') || ''), local: name};
			const prefix = name.slice(0, colon);
			if (!scope.has(prefix)) fail('unbound prefix ' + prefix);
			return {ns: scope.get(prefix), local: name.slice(colon + 1)};
		};
		const attrs = new Map();
		for (const attr of raw) {
			if (attr.name === 'xmlns' || attr.name.startsWith('xmlns:')) continue;
			const q = qualify(attr.name, true);
			const key = q.ns + ' ' + q.local;
			if (attrs.has(key)) fail('repeated attribute ' + attr.name);
			attrs.set(key, attr.value);
		}
		const node = {kind: 'el', ...qualify(rawName, false), attrs, scope, children: []};
		if (self) return node;
		while (!s.startsWith('</', i)) {
			if (i >= s.length) fail('unclosed element ' + rawName);
			if (s.startsWith('<!--', i)) { skipComment(); continue; }
			if (s.startsWith('<?', i)) { skipPi(); continue; }
			if (s.startsWith('<!', i)) fail('manifest must not use a DTD');
			if (s[i] === '<') { node.children.push(element(scope)); continue; }
			const next = s.indexOf('<', i);
			if (next < 0) fail('unclosed element ' + rawName);
			node.children.push({kind: 'text', text: decode(s.slice(i, next))});
			i = next;
		}
		i += 2;
		if (readName() !== rawName) fail('mismatched end tag for ' + rawName);
		skipWs();
		if (s[i] !== '>') fail('expected >');
		i++;
		return node;
	}
	const roots = [];
	while (i < s.length) {
		skipWs();
		if (i >= s.length) break;
		if (s.startsWith('<!--', i)) { skipComment(); continue; }
		if (s.startsWith('<?', i)) { skipPi(); continue; }
		if (s.startsWith('<!', i)) fail('manifest must not use a DTD');
		if (s[i] !== '<') fail('unexpected text');
		roots.push(element(new Map([['', '']])));
	}
	if (roots.length !== 1) fail('manifest must have one root');
	return roots[0];
}

export const attr = (el, local) => el.attrs.has(' ' + local) ? el.attrs.get(' ' + local) : null;
const kids = (el, ns, local) => el.children.filter(child => child.kind === 'el' && child.ns === ns && child.local === local);
export const one = (el, ns, local) => {
	const found = kids(el, ns, local);
	if (found.length !== 1) fail(local + ' must appear once');
	return found[0];
};
export const only = (el, expected) => {
	const got = el.children.filter(child => child.kind === 'el').map(child => child.ns + ' ' + child.local);
	const want = expected.map(([ns, local]) => ns + ' ' + local);
	if (got.join('|') !== want.join('|')) fail(el.local + ' children do not match');
};
export const text = el => {
	let value = '';
	for (const child of el.children) {
		if (child.kind !== 'text') fail(el.local + ' cannot contain another element');
		value += child.text;
	}
	if (value !== value.trim()) fail(el.local + ' has surrounding space');
	return value;
};
const quad = value => {
	const match = /^([0-9]{1,5})\.([0-9]{1,5})\.([0-9]{1,5})\.([0-9]{1,5})$/.exec(value || '');
	if (!match) return null;
	const parts = match.slice(1).map(Number);
	if (parts.some(part => part > 65535)) return null;
	return parts;
};
const logoPath = value => {
	const normal = String(value || '').replaceAll('\\', '/');
	if (!/^Assets\/[A-Za-z0-9]+\.png$/.test(normal)) return '';
	return normal;
};
export const releaseQuad = version => {
	const match = /^([1-9][0-9]{0,4})\.([1-9][0-9]{0,4}|0)\.([1-9][0-9]{0,4}|0)$/.exec(version || '');
	if (!match) return '';
	const parts = match.slice(1).map(Number);
	if (parts.some(part => part > 65535)) return '';
	return parts.join('.') + '.0';
};

function manifestModel(root) {
	if (root.ns !== FOUNDATION || root.local !== 'Package') fail('root must be a Windows package');
	const xmlns = [...root.scope.entries()].sort((a, b) => a[0] < b[0] ? -1 : 1);
	const protocolApp = root.scope.get('uap3') === UAP3;
	const signingApp = root.scope.get('com') === COM;
	const expectedNs = [['', FOUNDATION], ...(signingApp ? [['com', COM]] : []), ['rescap', RESCAP], ['uap', UAP], ['uap10', UAP10], ...(protocolApp ? [['uap3', UAP3]] : [])];
	if (JSON.stringify(xmlns) !== JSON.stringify(expectedNs)) fail('manifest namespaces are not the desktop set');
	const ignorable = signingApp ? 'uap uap3 uap10 com rescap' : protocolApp ? 'uap uap3 uap10 rescap' : 'uap uap10 rescap';
	if (attr(root, 'IgnorableNamespaces') !== ignorable) fail('IgnorableNamespaces must be ' + ignorable);
	if (root.attrs.size !== 1) fail('the package element has an unexpected attribute');
	const names = root.children.filter(child => child.kind === 'el').map(child => child.local);
	if (names.join(' ') !== 'Identity Properties Resources Dependencies Capabilities Applications') fail('package children are missing or out of order');
	const identity = one(root, FOUNDATION, 'Identity');
	const name = attr(identity, 'Name');
	const publisher = attr(identity, 'Publisher');
	const version = attr(identity, 'Version');
	const arch = attr(identity, 'ProcessorArchitecture');
	if (identity.attrs.size !== 4) fail('Identity has an unexpected attribute');
	if (!/^(?=.*[A-Za-z0-9])[-.A-Za-z0-9]{3,50}$/.test(name || '')) fail('Identity Name is not a package name');
	if (!publisher || publisher.length > 8192 || !PUBLISHER.test(publisher)) fail('Identity Publisher is not a distinguished name');
	const parts = quad(version);
	if (!parts || parts[0] === 0 || parts[3] !== 0) fail('Identity Version must be Major.Minor.Build.0 with Major at least 1');
	try { architectureMachine(arch); } catch { fail('Identity ProcessorArchitecture must be x64 or arm64'); }
	const properties = one(root, FOUNDATION, 'Properties');
	const display = text(one(properties, FOUNDATION, 'DisplayName'));
	const publisherDisplay = text(one(properties, FOUNDATION, 'PublisherDisplayName'));
	const description = text(one(properties, FOUNDATION, 'Description'));
	const logo = logoPath(text(one(properties, FOUNDATION, 'Logo')));
	only(properties, [[FOUNDATION, 'DisplayName'], [FOUNDATION, 'PublisherDisplayName'], [FOUNDATION, 'Description'], [FOUNDATION, 'Logo']]);
	if (![display, publisherDisplay].every(value => value.length >= 1 && value.length <= 256) || description.length < 1 || description.length > 2048) fail('a display string is empty or too long');
	if (logo !== 'Assets/StoreLogo.png') fail('Logo must be Assets\\StoreLogo.png');
	const resources = one(root, FOUNDATION, 'Resources');
	only(resources, [[FOUNDATION, 'Resource']]);
	const resource = one(resources, FOUNDATION, 'Resource');
	if (attr(resource, 'Language') !== 'en-us' || resource.attrs.size !== 1) fail('Resource Language must be en-us');
	const dependencies = one(root, FOUNDATION, 'Dependencies');
	only(dependencies, [[FOUNDATION, 'TargetDeviceFamily']]);
	const family = one(dependencies, FOUNDATION, 'TargetDeviceFamily');
	if (attr(family, 'Name') !== 'Windows.Desktop' || attr(family, 'MinVersion') !== '10.0.19041.0') fail('TargetDeviceFamily must be Windows.Desktop from 10.0.19041.0');
	if (!quad(attr(family, 'MaxVersionTested'))) fail('MaxVersionTested is not a version');
	const min = quad(attr(family, 'MinVersion'));
	const max = quad(attr(family, 'MaxVersionTested'));
	const compare = (left, right) => left.reduce((result, part, index) => result || Math.sign(part - right[index]), 0);
	if (compare(max, min) < 0) fail('MaxVersionTested is older than MinVersion');
	if (family.attrs.size !== 3) fail('TargetDeviceFamily has an unexpected attribute');
	const capabilities = one(root, FOUNDATION, 'Capabilities');
	only(capabilities, [[RESCAP, 'Capability']]);
	const capability = one(capabilities, RESCAP, 'Capability');
	if (attr(capability, 'Name') !== 'runFullTrust' || capability.attrs.size !== 1) fail('the only capability is runFullTrust');
	const applications = one(root, FOUNDATION, 'Applications');
	only(applications, [[FOUNDATION, 'Application']]);
	const application = one(applications, FOUNDATION, 'Application');
	if (!['Rapier', 'Watercolor'].includes(attr(application, 'Id')) || attr(application, 'Executable') !== 'rapier-host.exe') fail('the application must be rapier-host.exe');
	if (application.attrs.get(UAP10 + ' RuntimeBehavior') !== 'packagedClassicApp' || application.attrs.get(UAP10 + ' TrustLevel') !== 'mediumIL') fail('the application must be a full-trust packaged classic app');
	if (application.attrs.size !== 4) fail('the application has an unexpected attribute');
	only(application, protocolApp ? [[UAP, 'VisualElements'], [FOUNDATION, 'Extensions']] : [[UAP, 'VisualElements']]);
	if (protocolApp) {
		const extensions = one(application, FOUNDATION, 'Extensions');
		const items = kids(extensions, UAP3, 'Extension');
		if (items.length < 1 || items.length > (signingApp ? 3 : 2)) fail('protocol extensions must be Pro, optional Sign' + (signingApp ? ' and the signing link' : ''));
		only(extensions, [...items.map(() => [UAP3, 'Extension']), ...(signingApp ? [[COM, 'Extension']] : [])]);
		const seen = new Set();
		for (const extension of items) {
			if (attr(extension, 'Category') !== 'windows.protocol' || extension.attrs.size !== 1) fail('only windows.protocol extensions are permitted');
			only(extension, [[UAP3, 'Protocol']]);
			const protocol = one(extension, UAP3, 'Protocol');
			const pname = attr(protocol, 'Name') || '';
			const ok = /^rapier-(?:pro|sign)-[a-z]+(-[a-z]+)*$/.test(pname) || (signingApp && pname === 'rapier-signing');
			if (!ok || seen.has(pname) || attr(protocol, 'Parameters') !== '"%1"' || protocol.attrs.size !== 2) fail('each protocol must be unique rapier-<pro|sign>-<app>' + (signingApp ? ' or rapier-signing' : '') + ' with "%1"');
			seen.add(pname);
		}
		if (![...seen].some(p => p.startsWith('rapier-pro-'))) fail('the Pro protocol must be present');
		if (signingApp && !seen.has('rapier-signing')) fail('the signing protocol must be rapier-signing');
		if (signingApp) {
			const server = kids(extensions, COM, 'Extension')[0];
			if (attr(server, 'Category') !== 'windows.comServer' || server.attrs.size !== 1) fail('the COM extension must be windows.comServer');
			only(server, [[COM, 'ComServer']]);
			const comServer = one(server, COM, 'ComServer');
			only(comServer, [[COM, 'ExeServer']]);
			const exe = one(comServer, COM, 'ExeServer');
			if (attr(exe, 'Executable') !== 'rapier-host.exe' || attr(exe, 'Arguments') !== '--check-signing' || attr(exe, 'DisplayName') !== 'Rapier signing notice' || exe.attrs.size !== 3) fail('the COM server must be rapier-host.exe --check-signing');
			only(exe, [[COM, 'Class']]);
			const klass = one(exe, COM, 'Class');
			if (attr(klass, 'Id') !== '7B3D5C1E-2A64-4F8B-9D0E-5C6A8E2F1B47' || attr(klass, 'DisplayName') !== 'Rapier signing notice' || klass.attrs.size !== 2) fail('the COM class is the signing check task');
		}
	}
	const visuals = one(application, UAP, 'VisualElements');
	if (attr(visuals, 'DisplayName') !== display || attr(visuals, 'Description') !== description) fail('tile name and description must match the package');
	if (!/^#[0-9A-Fa-f]{6}$|^transparent$/.test(attr(visuals, 'BackgroundColor') || '')) fail('BackgroundColor must be #RRGGBB or transparent');
	const square150 = logoPath(attr(visuals, 'Square150x150Logo'));
	const square44 = logoPath(attr(visuals, 'Square44x44Logo'));
	if (square150 !== 'Assets/Square150x150Logo.png' || square44 !== 'Assets/Square44x44Logo.png' || visuals.attrs.size !== 5) fail('tile logos must be the 150 and 44 pixel assets');
	return {name, publisher, version, architecture: arch, display, publisherDisplay, description};
}

function pngChunk(type, data) {
	const length = Buffer.alloc(4);
	length.writeUInt32BE(data.length);
	const body = Buffer.concat([Buffer.from(type), data]);
	const sum = Buffer.alloc(4);
	sum.writeUInt32BE(crc32(body) >>> 0);
	return Buffer.concat([length, body, sum]);
}

function readPng(bytes) {
	if (!bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) fail('a logo is not a PNG');
	let pos = 8, width = 0, height = 0, color = 0, idat = [];
	while (pos + 8 <= bytes.length) {
		const length = bytes.readUInt32BE(pos);
		const type = bytes.subarray(pos + 4, pos + 8);
		const data = bytes.subarray(pos + 8, pos + 8 + length);
		if (pos + 12 + length > bytes.length) fail('a PNG chunk is truncated');
		const sum = crc32(Buffer.concat([type, data])) >>> 0;
		if (sum !== bytes.readUInt32BE(pos + 8 + length)) fail('a PNG chunk checksum is wrong');
		if (type.toString() === 'IHDR') {
			width = data.readUInt32BE(0); height = data.readUInt32BE(4);
			if (data[8] !== 8 || data[10] !== 0 || data[11] !== 0 || data[12] !== 0 || (data[9] !== 2 && data[9] !== 6)) fail('a logo PNG must be 8-bit RGB or RGBA');
			color = data[9];
		} else if (type.toString() === 'IDAT') idat.push(data);
		else if (type.toString() === 'IEND') break;
		pos += 12 + length;
	}
	const channels = color === 6 ? 4 : 3;
	const raw = inflateSync(Buffer.concat(idat));
	const stride = width * channels;
	const rgba = new Uint8Array(width * height * 4);
	let offset = 0;
	let previous = new Uint8Array(stride);
	const paeth = (left, up, upLeft) => {
		const estimate = left + up - upLeft;
		const dl = Math.abs(estimate - left), du = Math.abs(estimate - up), dlu = Math.abs(estimate - upLeft);
		return dl <= du && dl <= dlu ? left : du <= dlu ? up : upLeft;
	};
	for (let y = 0; y < height; y++) {
		const filter = raw[offset++];
		const row = raw.subarray(offset, offset + stride);
		offset += stride;
		const current = new Uint8Array(stride);
		for (let x = 0; x < stride; x++) {
			const left = x >= channels ? current[x - channels] : 0;
			const up = previous[x];
			const upLeft = x >= channels ? previous[x - channels] : 0;
			const sample = row[x];
			const value = filter === 0 ? sample : filter === 1 ? sample + left : filter === 2 ? sample + up
				: filter === 3 ? sample + Math.floor((left + up) / 2) : filter === 4 ? sample + paeth(left, up, upLeft) : NaN;
			if (!Number.isFinite(value)) fail('a PNG filter is unknown');
			current[x] = value & 255;
		}
		for (let x = 0; x < width; x++) {
			const at = (y * width + x) * 4;
			const from = x * channels;
			rgba[at] = current[from]; rgba[at + 1] = current[from + 1]; rgba[at + 2] = current[from + 2];
			rgba[at + 3] = channels === 4 ? current[from + 3] : 255;
		}
		previous = current;
	}
	if (offset !== raw.length) fail('a PNG has leftover data');
	return {width, height, rgba};
}

function writePng(width, height, rgba) {
	const stride = width * 4;
	const raw = Buffer.alloc((stride + 1) * height);
	for (let y = 0; y < height; y++) {
		raw[(stride + 1) * y] = 0;
		Buffer.from(rgba.buffer, rgba.byteOffset + y * stride, stride).copy(raw, (stride + 1) * y + 1);
	}
	const header = Buffer.alloc(13);
	header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4);
	header[8] = 8; header[9] = 6;
	return Buffer.concat([
		Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
		pngChunk('IHDR', header),
		pngChunk('IDAT', deflateSync(raw)),
		pngChunk('IEND', Buffer.alloc(0)),
	]);
}

function resize(src, sw, sh, dw, dh) {
	const dst = new Uint8Array(dw * dh * 4);
	for (let y = 0; y < dh; y++) {
		const y0 = y * sh / dh, y1 = (y + 1) * sh / dh;
		for (let x = 0; x < dw; x++) {
			const x0 = x * sw / dw, x1 = (x + 1) * sw / dw;
			let r = 0, g = 0, b = 0, a = 0, weight = 0;
			for (let yy = Math.floor(y0); yy < Math.ceil(y1); yy++) {
				const wy = Math.min(yy + 1, y1) - Math.max(yy, y0);
				for (let xx = Math.floor(x0); xx < Math.ceil(x1); xx++) {
					const wx = Math.min(xx + 1, x1) - Math.max(xx, x0);
					const w = wx * wy;
					const i = (yy * sw + xx) * 4;
					r += src[i] * w; g += src[i + 1] * w; b += src[i + 2] * w; a += src[i + 3] * w; weight += w;
				}
			}
			const o = (y * dw + x) * 4;
			dst[o] = Math.round(r / weight); dst[o + 1] = Math.round(g / weight); dst[o + 2] = Math.round(b / weight); dst[o + 3] = Math.round(a / weight);
		}
	}
	let low = 765, high = 0;
	for (let i = 0; i < dst.length; i += 4) {
		const tone = dst[i] + dst[i + 1] + dst[i + 2];
		low = Math.min(low, tone); high = Math.max(high, tone);
	}
	if (high <= 680 || high - low < 400) fail('a scaled logo lost the mark');
	return dst;
}

async function writeLogos(icon, dir) {
	const image = readPng(await readFile(icon));
	if (image.width !== image.height || image.width < 150) fail('the icon must be a square of at least 150 pixels');
	await mkdir(join(dir, 'Assets'), {recursive: true});
	for (const [name, [size]] of Object.entries(LOGOS)) {
		await writeFile(join(dir, name), writePng(size, size, resize(image.rgba, image.width, image.height, size, size)));
	}
}

async function checkLayout(dir) {
	for (const [name, [width, height]] of Object.entries(LOGOS)) {
		const image = readPng(await readFile(join(dir, name)));
		if (image.width !== width || image.height !== height) fail(name + ' is ' + image.width + 'x' + image.height);
	}
	const exe = join(dir, 'rapier-host.exe');
	const handle = await open(exe, 'r');
	const magic = Buffer.alloc(2);
	await handle.read(magic, 0, 2, 0);
	await handle.close();
	if (magic[0] !== 0x4d || magic[1] !== 0x5a) fail('rapier-host.exe is not a Windows executable');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) try {
	const options = args(process.argv.slice(2));
	const source = await readFile(options.manifest);
	if (source[0] === 0xEF && source[1] === 0xBB && source[2] === 0xBF) fail('manifest has a BOM');
	const xml = source.toString('utf8');
	const model = manifestModel(parseXml(xml));
	const placeholders = [model.name, model.publisher, model.display, model.publisherDisplay].filter(value => value.includes('PLACEHOLDER'));
	if (placeholders.length && !options.test) {
		console.log('refused: Partner Center identity is still a placeholder, so the MSIX was not packaged');
		process.exit(2);
	}
	const wanted = releaseQuad(options.version);
	if (!wanted) fail('pass --version as Major.Minor.Build from the executable');
	if (options.layout && model.version !== wanted) fail('layout Identity Version does not match ' + wanted);
	if (!options.write && model.architecture !== options.architecture) fail('Identity ProcessorArchitecture does not match ' + options.architecture);
	let packaged = xml;
	if (model.version !== wanted || model.architecture !== options.architecture) {
		const tag = xml.match(/<Identity\b[^>]*>/);
		if (!tag || !/\bVersion="[^"]*"/.test(tag[0])) fail('Identity Version could not be replaced');
		if (!/\bProcessorArchitecture="[^"]*"/.test(tag[0])) fail('Identity ProcessorArchitecture could not be replaced');
		packaged = xml.replace(tag[0], tag[0].replace(/\bVersion="[^"]*"/, 'Version="' + wanted + '"')
			.replace(/\bProcessorArchitecture="[^"]*"/, 'ProcessorArchitecture="' + options.architecture + '"'));
		const written = manifestModel(parseXml(packaged));
		if (written.version !== wanted) fail('Identity Version was not replaced');
		if (written.architecture !== options.architecture) fail('Identity ProcessorArchitecture was not replaced');
	}
	const body = packaged.endsWith('\n') ? packaged : packaged + '\n';
	if (options.write) {
		await mkdir(dirname(options.write), {recursive: true});
		await writeFile(options.write, body);
	}
	if (options.logos) await writeLogos(options.icon, options.logos);
	if (options.layout) await checkLayout(options.layout);
	console.log('ready ' + wanted + ' ' + createHash('sha256').update(body).digest('hex'));
} catch (error) {
	if (error && error.invalid) {
		console.error('invalid: ' + error.message);
		process.exit(1);
	}
	throw error;
}

