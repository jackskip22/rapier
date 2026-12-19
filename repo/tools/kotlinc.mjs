import {createHash} from 'node:crypto';
import {access, chmod, mkdir, mkdtemp, readFile, rename, rm, writeFile} from 'node:fs/promises';
import {constants} from 'node:fs';
import {homedir, tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawn} from 'node:child_process';

const RELEASE = Object.freeze({
	version: '2.1.0',
	url: 'https://github.com/JetBrains/kotlin/releases/download/v2.1.0/kotlin-compiler-2.1.0.zip',
	bytes: 86409360,
	sha256: 'b6698d5728ad8f9edcdd01617d638073191d8a03139cc538a391b4e3759ad297',
});

export const KOTLIN_RELEASE = RELEASE;

function cacheRoot() {
	return process.env.RAPIER_TOOLCHAIN || join(homedir(), '.cache', 'rapier-toolchain');
}

async function usable(path) {
	try { await access(path, constants.X_OK); return true; } catch (_) { return false; }
}

function run(command, args, options = {}) {
	return new Promise(resolve => {
		const child = spawn(command, args, {stdio: ['ignore', 'pipe', 'pipe'], ...options});
		let out = '';
		child.stdout.on('data', value => { out += value; });
		child.stderr.on('data', value => { out += value; });
		child.on('error', error => resolve({code: -1, out: String(error.message || error)}));
		child.on('close', code => resolve({code, out}));
	});
}

async function onPath(name) {
	const found = await run(process.platform === 'win32' ? 'where' : 'which', [name]);
	return found.code === 0 && found.out.trim() ? name : '';
}

async function fetchPinned(into, release = RELEASE) {
	let response;
	try { response = await fetch(release.url, {redirect: 'follow'}); }
	catch (error) { throw new Error('kotlin_download_failed: ' + String(error?.cause?.message || error?.message || error)); }
	if (!response.ok) throw new Error('kotlin_download_failed: ' + response.status + ' ' + response.statusText);
	const bytes = new Uint8Array(await response.arrayBuffer());
	if (bytes.length !== release.bytes) {
		throw new Error('kotlin_download_wrong_size: ' + bytes.length + ' bytes, pinned ' + release.bytes +
			' -- the network handed back something other than the release');
	}
	const digest = createHash('sha256').update(bytes).digest('hex');
	if (digest !== release.sha256) {
		throw new Error('kotlin_download_wrong_digest: ' + digest + ', pinned ' + release.sha256 +
			' -- refused, nothing was unpacked');
	}
	await writeFile(into, bytes);
	return into;
}

const ORG_JSON = Object.freeze({
	url: 'https://repo1.maven.org/maven2/org/json/json/20240303/json-20240303.jar',
	bytes: 78332,
	sha256: '3cf6cd6892e32e2b4c1c39e0f52f5248a2f5b37646fdfbb79a66b46b618414ed',
});
let jsonResolving = null;
export function resolveOrgJson() {
	if (!jsonResolving) jsonResolving = (async () => {
		const root = cacheRoot(), path = join(root, 'json-20240303.jar');
		try {
			const held = await readFile(path);
			if (held.length === ORG_JSON.bytes && createHash('sha256').update(held).digest('hex') === ORG_JSON.sha256) return path;
		} catch (_) {}
		await mkdir(root, {recursive: true});
		const part = path + '.' + process.pid + '.part';
		try { await rename(await fetchPinned(part, ORG_JSON), path); }
		finally { await rm(part, {force: true}); }
		return path;
	})().catch(error => { jsonResolving = null; throw error; });
	return jsonResolving;
}

let resolving = null;

export function resolveKotlinc() {
	if (!resolving) resolving = (async () => {
		if (process.env.KOTLINC && await usable(process.env.KOTLINC)) return process.env.KOTLINC;
		const onward = await onPath('kotlinc');
		if (onward) return onward;
		const root = cacheRoot(), home = join(root, 'kotlinc-' + RELEASE.version), bin = join(home, 'kotlinc', 'bin', 'kotlinc');
		if (await usable(bin)) return bin;
		await mkdir(root, {recursive: true});
		const staging = await mkdtemp(join(tmpdir(), 'rapier-kotlin-'));
		try {
			const zip = await fetchPinned(join(staging, 'kotlin-compiler.zip'));
			const unzipped = join(staging, 'out');
			await mkdir(unzipped, {recursive: true});
			const unzip = await run('unzip', ['-q', zip, '-d', unzipped]);
			if (unzip.code !== 0) throw new Error('kotlin_unzip_failed: ' + unzip.out.trim().slice(0, 200));
			for (const name of ['kotlinc', 'kotlinc-jvm', 'kotlin']) {
				try { await chmod(join(unzipped, 'kotlinc', 'bin', name), 0o755); } catch (_) {}
			}
			await rm(home, {recursive: true, force: true});
			await rename(unzipped, home);
		} finally { await rm(staging, {recursive: true, force: true}); }
		if (!await usable(bin)) throw new Error('kotlin_unpacked_but_not_runnable: ' + bin);
		return bin;
	})().catch(error => { resolving = null; throw error; });
	return resolving;
}

export async function resolveJava() {
	if (process.env.JAVA && await usable(process.env.JAVA)) return process.env.JAVA;
	const onward = await onPath('java');
	if (onward) return onward;
	throw new Error('java_not_found: the B09 witnesses run the compiled jar, which needs a JRE on the path or in JAVA');
}

if (process.argv[1] && process.argv[1].endsWith('kotlinc.mjs')) {
	resolveKotlinc().then(path => { console.log(path); }, error => {
		console.error(String(error.message || error));
		process.exit(1);
	});
}

export async function hexOwnerFile(root, work) {
	const documents = await readFile(join(root, 'android/app/src/main/java/app/rapier/RapierDocuments.kt'), 'utf8');
	const digits = /^private const val HEX_DIGITS = [^\n]+/m.exec(documents)?.[0];
	const toHex = /^internal fun ByteArray\.toHex\(\)[\s\S]*?^\}/m.exec(documents)?.[0];
	if (!digits || !toHex) throw new Error('RapierDocuments.kt no longer owns ByteArray.toHex');
	const file = join(work, 'HexOwner.kt');
	await writeFile(file, 'package app.rapier\n\n' + digits + '\n\n' + toHex + '\n');
	return file;
}
