// SPDX-License-Identifier: MIT
// Stages the built rapier-jxl WebAssembly/JS modules and Mediabunny 1.66.5 video reader into
// `ios-jpegxl/JPEGXL/EngineWeb/`, writes SHA-256 verified `manifest.json` and `build-version.xcconfig`,
// prepares `JPEGXLAppIcon.icon`, stages test fixtures + Node reference vectors into `ios-jpegxl/JPEGXLTests/Fixtures/`,
// and provides self-contained CI helpers (`select-simulators`, `export-attachments`, `prepare-signing`).
//
// Usage (from repo/):
//   node ios-jpegxl/stage-jxl.mjs [--repo <dir>] [--package <dir>] [--package-tgz <file>]
//                                 [--fixtures <dir>] [--version <x.y.z>] [--build-number <n>] [--release]
import * as nodeBuffer from 'node:buffer';
import { execFileSync } from 'node:child_process';
import * as nodeCrypto from 'node:crypto';
import { createHash } from 'node:crypto';
import * as nodeFs from 'node:fs';
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from 'node:fs';
import * as nodeOs from 'node:os';
import { tmpdir } from 'node:os';
import * as nodePath from 'node:path';
import { basename, dirname, extname, join, resolve } from 'node:path';
import * as nodeUrl from 'node:url';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as nodeWorker from 'node:worker_threads';
import { gunzipSync } from 'node:zlib';

const here = dirname(fileURLToPath(import.meta.url));
const defaultRepo = resolve(here, '..');

const sha256Hex = (bytes) => createHash('sha256').update(bytes).digest('hex');
const VERSION_RE = /^\d+\.\d+\.\d+$/;
export const APP_MARKETING_VERSION = '8.6.0';

function maxSemver(a, b) {
	if (!VERSION_RE.test(String(a || ''))) return b;
	if (!VERSION_RE.test(String(b || ''))) return a;
	const pa = a.split('.').map(Number);
	const pb = b.split('.').map(Number);
	for (let i = 0; i < 3; i++) {
		if (pa[i] !== pb[i]) return pa[i] > pb[i] ? a : b;
	}
	return a;
}

// Pinned SHA-256 of gunzipped `apps/video-shrinker/vendor/mediabunny-1.66.5.min.cjs.gz` (`apps/video-shrinker/build.mjs`).
export const MEDIABUNNY_VERSION = '1.66.5';
export const MEDIABUNNY_SHA256 = '36c271a0888166ea2109668d0ae83eadf1494a84bd7cd30aa06d415054e0b71f';

// Modules carried by app.jpegxl: max.mjs covers efforts 1-10 (`encode`, `fit`, `variants`) with identical
// output to rapier.mjs across shared efforts while adding effort 1, effort 10, fit, variants, and progressive.
export const CARRIED_JXL_MODULES = Object.freeze([
	'max',
	'jpeg',
	'decode',
	'verify',
	'metadata',
	'resumable',
	'animation',
	'hdr',
]);

// Verified deterministic rapier-jxl 8.6.0 reference outputs in Node for context/fixtures/.
export const PINNED_FIXTURE_VECTORS_860 = Object.freeze({
	packageVersion: '8.6.0',
	fixtures: {
		'kodim03.png': {
			sourceBytes: 502888,
			sourceSha256: 'e25ca1ff2f0c0cb5fdfd5f9b0a0bb21ac4c3de3c84a67f35b09a85d3306249db',
			width: 768,
			height: 512,
			cases: {
				exact_e3: {
					op: 'encode',
					options: { fidelity: 'exact', effort: 3 },
					bytes: 363533,
					sha256: '8732340a329c231eb86daf8278aeb03783d0d7441ea90de42e5f3c031decf192',
				},
				lossy_q80_e3: {
					op: 'encode',
					options: { quality: 80, effort: 3 },
					bytes: 29133,
					sha256: 'e701ee38d8a4746116c03c5922243f5782a69eb5743bb2796f388f948fc5f3c5',
				},
				default_q90_e7: {
					op: 'encode',
					options: { quality: 90, effort: 7 },
					bytes: 41876,
					sha256: '3bf88e02dc8e69166913b133a2c9386df7664a187db1adc8373260dfa76aae0b',
				},
			},
		},
		'kodim23.png': {
			sourceBytes: 557596,
			sourceSha256: 'e3111a2fd4da24af15d6459ef9eacfe54106b38e27b4a21821b75c3f5d2d5baf',
			width: 768,
			height: 512,
			cases: {
				exact_e3: {
					op: 'encode',
					options: { fidelity: 'exact', effort: 3 },
					bytes: 403522,
					sha256: '2f3e45759ef5b1d62ef3a4263e21f05509b0b6aa10a9ee0713f0026b95fdf49b',
				},
				lossy_q80_e3: {
					op: 'encode',
					options: { quality: 80, effort: 3 },
					bytes: 24545,
					sha256: '915fe45734b73cc334c92db1da500c2be097606ae9ce7ee9db7f700e72ae2205',
				},
				default_q90_e7: {
					op: 'encode',
					options: { quality: 90, effort: 7 },
					bytes: 40414,
					sha256: 'd43abea4d1199e4559d9c21164249a514d377b3c1d4ad51fdeb8649d88fdd8e9',
				},
			},
		},
	},
});

// Verified deterministic rapier-jxl 8.5.0 reference outputs in Node for context/fixtures/.
// Used as baseline check and fallback when --skip-node-vectors is requested; otherwise
// stage-jxl.mjs executes the staged package directly in Node to regenerate and cross-verify them.
export const PINNED_FIXTURE_VECTORS_850 = Object.freeze({
	packageVersion: '8.5.0',
	fixtures: {
		'kodim03.png': {
			sourceBytes: 502888,
			sourceSha256: 'e25ca1ff2f0c0cb5fdfd5f9b0a0bb21ac4c3de3c84a67f35b09a85d3306249db',
			width: 768,
			height: 512,
			cases: {
				exact_e3: {
					op: 'encode',
					options: { fidelity: 'exact', effort: 3 },
					bytes: 363533,
					sha256: '8732340a329c231eb86daf8278aeb03783d0d7441ea90de42e5f3c031decf192',
				},
				lossy_q80_e3: {
					op: 'encode',
					options: { quality: 80, effort: 3 },
					bytes: 34330,
					sha256: '998edcc671c14d35af32ebad8661cb1b1ed38a1e697b9bd511ef4392dfaefdce',
				},
				default_q90_e7: {
					op: 'encode',
					options: { quality: 90, effort: 7 },
					bytes: 41331,
					sha256: '022d9802f4f7e190364ca589da602e9a999661debce11acbfeeacfff8c4a34f4',
				},
			},
		},
		'kodim23.png': {
			sourceBytes: 557596,
			sourceSha256: 'e3111a2fd4da24af15d6459ef9eacfe54106b38e27b4a21821b75c3f5d2d5baf',
			width: 768,
			height: 512,
			cases: {
				exact_e3: {
					op: 'encode',
					options: { fidelity: 'exact', effort: 3 },
					bytes: 403522,
					sha256: '2f3e45759ef5b1d62ef3a4263e21f05509b0b6aa10a9ee0713f0026b95fdf49b',
				},
				lossy_q80_e3: {
					op: 'encode',
					options: { quality: 80, effort: 3 },
					bytes: 30383,
					sha256: 'fa0e9f748bb0ccf6f2ee9c6aa1bece60d7fcda9d1c20a5337b611caebcdc0e83',
				},
				default_q90_e7: {
					op: 'encode',
					options: { quality: 90, effort: 7 },
					bytes: 34366,
					sha256: '8c420bcb7cad525a26d10815c7a5b4a2b357a06d8917831c136e758becf76d3a',
				},
			},
		},
		'phone01-pixel9.jpg': {
			sourceBytes: 1822054,
			sourceSha256: 'e7d895a01fd1733fd90477a27920ae53936894e16c35e55f25dec4b996b5bc92',
			width: 3072,
			height: 4080,
			cases: {
				recompress_e7: {
					op: 'recompress',
					options: { effort: 7, gainMap: true },
					bytes: 1353898,
					sha256: 'a7f71eee2956077acacbd735080bc296e7d4a39317aaafe29baaca6507baa2d6',
					restoredSha256: 'e7d895a01fd1733fd90477a27920ae53936894e16c35e55f25dec4b996b5bc92',
				},
				recompress_e3: {
					op: 'recompress',
					options: { effort: 3, gainMap: true },
					bytes: 1355337,
					sha256: 'bc6ed99d664688b5e8caf43d3b29102f15cf2481ef7bee4f990d819fe317e87d',
					restoredSha256: 'e7d895a01fd1733fd90477a27920ae53936894e16c35e55f25dec4b996b5bc92',
				},
				lossy_pixels_q80_e3: {
					op: 'encode',
					options: { quality: 80, effort: 3, jpegPixels: true },
					bytes: 349020,
					sha256: 'e8b5ab13741d58b497a333376d59987677aff3769cf6724210c635d6fd9e274f',
				},
			},
		},
	},
});

export function stageAppIconCatalog(iosDir, { required = false } = {}) {
	// The App Icon is his Icon Composer bundle (JPEGXL/JPEGXLAppIcon.icon, project.yml), compiled by actool. The old
	// AppIcon-1024.png catalog is removed so it never ships beside it.
	rmSync(join(iosDir, 'JPEGXL', 'Assets.xcassets'), { recursive: true, force: true });
	const icon = join(iosDir, 'JPEGXL', 'JPEGXLAppIcon.icon', 'icon.json');
	const staged = existsSync(icon);
	if (staged) JSON.parse(readFileSync(icon, 'utf8'));
	else if (required) throw new Error('A release needs the app icon at ios-jpegxl/JPEGXL/JPEGXLAppIcon.icon');
	return staged;
}

function isBuiltJxlPackageDir(dir) {
	if (!dir || !existsSync(join(dir, 'package.json'))) return false;
	return CARRIED_JXL_MODULES.every((m) => existsSync(join(dir, 'dist', `${m}.mjs`)));
}

function extractTarballToTemp(tgzPath) {
	const scratch = mkdtempSync(join(tmpdir(), 'rapier-jxl-pkg-'));
	execFileSync('tar', ['-xzf', tgzPath, '-C', scratch]);
	const unpacked = join(scratch, 'package');
	if (!isBuiltJxlPackageDir(unpacked)) {
		rmSync(scratch, { recursive: true, force: true });
		throw new Error(`Tarball ${tgzPath} did not unpack a built rapier-jxl package.`);
	}
	return { packageDir: unpacked, cleanupDir: scratch };
}

export function resolveJxlPackage({ repoDir = defaultRepo, packageDir = null, packageTgz = null } = {}) {
	const envPkg = packageDir || process.env.JXL_PACKAGE;
	if (envPkg) {
		const resolved = resolve(envPkg);
		if (!isBuiltJxlPackageDir(resolved)) {
			throw new Error(`Configured JXL_PACKAGE (${resolved}) is missing built dist/*.mjs modules.`);
		}
		return { packageDir: resolved, cleanupDir: null };
	}

	const envTgz = packageTgz || process.env.JXL_PACKAGE_TGZ;
	if (envTgz && existsSync(resolve(envTgz))) {
		return extractTarballToTemp(resolve(envTgz));
	}

	const candidateDirs = [
		join(repoDir, 'build', 'jxl-package'),
		join(repoDir, 'dist', 'jxl-package'),
		join(repoDir, 'dist', 'rapier-jxl'),
		join(repoDir, 'dist', 'jpegxl'),
		join(repoDir, 'images', 'jxl', 'pkg'),
		join(repoDir, 'images', 'jxl'),
		join(repoDir, 'node_modules', 'rapier-jxl'),
		join(repoDir, 'node_modules', 'jpegxl'),
		resolve(repoDir, '..', 'rapier-jxl'),
	];
	for (const candidate of candidateDirs) {
		if (isBuiltJxlPackageDir(candidate)) {
			return { packageDir: candidate, cleanupDir: null };
		}
	}

	const candidateTarballs = [
		join(repoDir, 'build', 'PACKAGE.tgz'),
		resolve(repoDir, '..', 'context', 'rapier-jxl', 'PACKAGE.tgz'),
		resolve(repoDir, '..', '..', 'context', 'rapier-jxl', 'PACKAGE.tgz'),
		resolve(repoDir, '..', 'context', 'jpegxl-8.5.0.tgz'),
		resolve(repoDir, '..', '..', 'context', 'jpegxl-8.5.0.tgz'),
		resolve(repoDir, '..', 'context', 'package', 'jpegxl-8.5.0.tgz'),
		resolve(repoDir, '..', '..', 'context', 'package', 'jpegxl-8.5.0.tgz'),
		resolve(repoDir, '..', 'context', 'package', 'rapier-jxl-8.6.0.tgz'),
		resolve(repoDir, '..', '..', 'context', 'package', 'rapier-jxl-8.6.0.tgz'),
		resolve(repoDir, '..', 'context', 'package', 'jpegxl-8.6.0.tgz'),
		resolve(repoDir, '..', '..', 'context', 'package', 'jpegxl-8.6.0.tgz'),
		resolve(repoDir, '..', 'context', 'package', 'jpegxl-8.6.0-candidate.tgz'),
		resolve(repoDir, '..', '..', 'context', 'package', 'jpegxl-8.6.0-candidate.tgz'),
		resolve(repoDir, '..', 'context', 'rapier-jxl-8.6.0.tgz'),
		resolve(repoDir, '..', '..', 'context', 'rapier-jxl-8.6.0.tgz'),
		resolve(repoDir, '..', 'context', 'jpegxl-8.6.0-candidate.tgz'),
		resolve(repoDir, '..', '..', 'context', 'jpegxl-8.6.0-candidate.tgz'),
	];
	for (const tgz of candidateTarballs) {
		if (existsSync(tgz)) {
			return extractTarballToTemp(tgz);
		}
	}

	throw new Error(
		'Could not locate built rapier-jxl package. Run `node tools/stage-jxl-repo.mjs` first or pass `--package <dir>` / `--package-tgz <file>`.',
	);
}

export function resolveMediabunnySources(repoDir = defaultRepo) {
	const findFirst = (candidates, label) => {
		for (const candidate of candidates) {
			if (candidate && existsSync(candidate)) return candidate;
		}
		throw new Error(`Missing ${label} (searched from ${repoDir})`);
	};

	const vendorGzPath = findFirst(
		[
			process.env.MEDIABUNNY_VENDOR_GZ && resolve(process.env.MEDIABUNNY_VENDOR_GZ),
			resolve(repoDir, '..', 'apps', 'video-shrinker', 'vendor', 'mediabunny-1.66.5.min.cjs.gz'),
			resolve(repoDir, 'vendor', 'mediabunny-1.66.5.min.cjs.gz'),
			resolve(defaultRepo, '..', 'apps', 'video-shrinker', 'vendor', 'mediabunny-1.66.5.min.cjs.gz'),
		],
		'mediabunny-1.66.5.min.cjs.gz',
	);

	const licensePath = findFirst(
		[
			resolve(dirname(vendorGzPath), 'MPL-2.0.txt'),
			resolve(repoDir, '..', 'apps', 'video-shrinker', 'vendor', 'MPL-2.0.txt'),
			resolve(defaultRepo, '..', 'apps', 'video-shrinker', 'vendor', 'MPL-2.0.txt'),
		],
		'MPL-2.0.txt',
	);

	const readerPath = findFirst(
		[
			join(repoDir, 'jxl', 'mediabunny-reader.mjs'),
			join(defaultRepo, 'jxl', 'mediabunny-reader.mjs'),
		],
		'jxl/mediabunny-reader.mjs',
	);

	return { vendorGzPath, licensePath, readerPath };
}

export function resolveVideoTrimSource(repoDir = defaultRepo) {
	for (const candidate of [
		join(repoDir, 'family', 'video-trim.mjs'),
		join(defaultRepo, 'family', 'video-trim.mjs'),
	]) {
		if (candidate && existsSync(candidate)) return candidate;
	}
	throw new Error(`Missing family/video-trim.mjs (searched from ${repoDir})`);
}

export function resolveFixturesDirectory(repoDir, explicitFixturesDir = null) {
	const candidates = [
		explicitFixturesDir && resolve(explicitFixturesDir),
		process.env.JXL_FIXTURES && resolve(process.env.JXL_FIXTURES),
		join(repoDir, 'images', 'jxl', 'test', 'fixtures'),
		join(repoDir, 'test', 'fixtures'),
		resolve(repoDir, '..', 'context', 'fixtures'),
		resolve(repoDir, '..', '..', 'context', 'fixtures'),
	].filter(Boolean);
	for (const dir of candidates) {
		if (existsSync(join(dir, 'kodim03.png')) && existsSync(join(dir, 'kodim23.png'))) {
			return dir;
		}
	}
	return null;
}

function ensureNodeBuiltins() {
	if (typeof process.getBuiltinModule !== 'function') {
		const builtins = {
			fs: nodeFs, 'node:fs': nodeFs,
			path: nodePath, 'node:path': nodePath,
			url: nodeUrl, 'node:url': nodeUrl,
			buffer: nodeBuffer, 'node:buffer': nodeBuffer,
			worker_threads: nodeWorker, 'node:worker_threads': nodeWorker,
			os: nodeOs, 'node:os': nodeOs,
			crypto: nodeCrypto, 'node:crypto': nodeCrypto,
		};
		process.getBuiltinModule = (id) => builtins[id];
	}
	if (!globalThis.Deno && Number(process.versions.node.split('.')[0]) < 22) {
		globalThis.Deno = { version: { deno: '2.0.0' } };
	}
}

async function computeLiveNodeVectors(pkgDir, fixturesOutDir) {
	ensureNodeBuiltins();
	const maxMod = await import(pathToFileURL(join(pkgDir, 'dist', 'max.mjs')).href);
	const jpegMod = await import(pathToFileURL(join(pkgDir, 'dist', 'jpeg.mjs')).href);
	const decodeMod = await import(pathToFileURL(join(pkgDir, 'dist', 'decode.mjs')).href);
	maxMod.configureDecoder(decodeMod.decode, jpegMod.restore, jpegMod.recompress);

	const pkgJson = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8'));
	const out = { packageVersion: pkgJson.version || '0.0.0', generatedByNode: process.versions.node, fixtures: {} };

	for (const name of ['kodim03.png', 'kodim23.png']) {
		const fixturePath = join(fixturesOutDir, name);
		if (!existsSync(fixturePath)) continue;
		const raw = readFileSync(fixturePath);
		const src = new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
		const exactRes = await maxMod.encode(new Blob([src], { type: 'image/png' }), { effort: 3, fidelity: 'exact', webgpu: false });
		const q80Res = await maxMod.encode(new Blob([src], { type: 'image/png' }), { effort: 3, fidelity: { quality: 80 }, webgpu: false });
		const q90Res = await maxMod.encode(new Blob([src], { type: 'image/png' }), { effort: 7, fidelity: { quality: 90 }, webgpu: false });

		const stem = basename(name, extname(name));
		writeFileSync(join(fixturesOutDir, `${stem}.exact_e3.node.jxl`), exactRes.bytes);
		writeFileSync(join(fixturesOutDir, `${stem}.lossy_q80_e3.node.jxl`), q80Res.bytes);
		writeFileSync(join(fixturesOutDir, `${stem}.default_q90_e7.node.jxl`), q90Res.bytes);

		out.fixtures[name] = {
			sourceBytes: raw.length,
			sourceSha256: sha256Hex(raw),
			width: exactRes.width,
			height: exactRes.height,
			cases: {
				exact_e3: {
					op: 'encode',
					options: { fidelity: 'exact', effort: 3 },
					nodeFile: `${stem}.exact_e3.node.jxl`,
					bytes: exactRes.bytes.byteLength,
					sha256: sha256Hex(exactRes.bytes),
				},
				lossy_q80_e3: {
					op: 'encode',
					options: { quality: 80, effort: 3 },
					nodeFile: `${stem}.lossy_q80_e3.node.jxl`,
					bytes: q80Res.bytes.byteLength,
					sha256: sha256Hex(q80Res.bytes),
				},
				default_q90_e7: {
					op: 'encode',
					options: { quality: 90, effort: 7 },
					nodeFile: `${stem}.default_q90_e7.node.jxl`,
					bytes: q90Res.bytes.byteLength,
					sha256: sha256Hex(q90Res.bytes),
				},
			},
		};
	}

	const phonePath = join(fixturesOutDir, 'phone01-pixel9.jpg');
	if (existsSync(phonePath)) {
		const jpgRaw = readFileSync(phonePath);
		const jpgSrc = new Uint8Array(jpgRaw.buffer, jpgRaw.byteOffset, jpgRaw.byteLength);
		const rec7 = await jpegMod.recompress(jpgSrc, { effort: 7, gainMap: true });
		const rec3 = await jpegMod.recompress(jpgSrc, { effort: 3, gainMap: true });
		const restored = await jpegMod.restore(rec7.bytes);
		const lossyJpg = await maxMod.encode(new Blob([jpgSrc], { type: 'image/jpeg' }), {
			effort: 3,
			fidelity: { quality: 80 },
			jpeg: 'pixels',
			webgpu: false,
		});

		if (Buffer.compare(jpgRaw, Buffer.from(restored.bytes)) !== 0) {
			throw new Error('phone01-pixel9.jpg failed exact JPEG restoration check in Node staging.');
		}

		writeFileSync(join(fixturesOutDir, 'phone01-pixel9.recompress_e7.node.jxl'), rec7.bytes);
		writeFileSync(join(fixturesOutDir, 'phone01-pixel9.recompress_e3.node.jxl'), rec3.bytes);
		writeFileSync(join(fixturesOutDir, 'phone01-pixel9.lossy_pixels_q80_e3.node.jxl'), lossyJpg.bytes);

		out.fixtures['phone01-pixel9.jpg'] = {
			sourceBytes: jpgRaw.length,
			sourceSha256: sha256Hex(jpgRaw),
			width: rec7.width,
			height: rec7.height,
			cases: {
				recompress_e7: {
					op: 'recompress',
					options: { effort: 7, gainMap: true },
					nodeFile: 'phone01-pixel9.recompress_e7.node.jxl',
					bytes: rec7.bytes.byteLength,
					sha256: sha256Hex(rec7.bytes),
					restoredSha256: sha256Hex(restored.bytes),
				},
				recompress_e3: {
					op: 'recompress',
					options: { effort: 3, gainMap: true },
					nodeFile: 'phone01-pixel9.recompress_e3.node.jxl',
					bytes: rec3.bytes.byteLength,
					sha256: sha256Hex(rec3.bytes),
					restoredSha256: sha256Hex(restored.bytes),
				},
				lossy_pixels_q80_e3: {
					op: 'encode',
					options: { quality: 80, effort: 3, jpegPixels: true },
					nodeFile: 'phone01-pixel9.lossy_pixels_q80_e3.node.jxl',
					bytes: lossyJpg.bytes.byteLength,
					sha256: sha256Hex(lossyJpg.bytes),
				},
			},
		};
	}

	await Promise.allSettled([maxMod.close?.(), jpegMod.close?.(), decodeMod.close?.()]);
	return out;
}

export async function stageJpegxlApp({
	repoDir = defaultRepo,
	iosDir = join(repoDir, 'ios-jpegxl'),
	packageDir = null,
	packageTgz = null,
	fixturesDir = null,
	versionOverride = null,
	buildNumber = process.env.RAPIER_BUILD_NUMBER || '1',
	release = false,
	skipNodeVectors = false,
} = {}) {
	if (!/^\d+$/.test(String(buildNumber)) || Number(buildNumber) < 1) {
		throw new Error('Invalid build number: ' + buildNumber);
	}

	const { packageDir: resolvedPkg, cleanupDir } = resolveJxlPackage({ repoDir, packageDir, packageTgz });
	try {
		const pkgManifest = JSON.parse(readFileSync(join(resolvedPkg, 'package.json'), 'utf8'));
		const packageVersion = pkgManifest.version || APP_MARKETING_VERSION;
		const marketingVersion =
			versionOverride ||
			process.env.RAPIER_MARKETING_VERSION ||
			maxSemver(APP_MARKETING_VERSION, packageVersion);
		if (!VERSION_RE.test(marketingVersion)) {
			throw new Error('Invalid marketing version: ' + marketingVersion);
		}

		const engineWebDir = join(iosDir, 'JPEGXL', 'EngineWeb');
		const jpegxlOutDir = join(engineWebDir, 'jpegxl');
		const vendorOutDir = join(engineWebDir, 'vendor');
		rmSync(jpegxlOutDir, { recursive: true, force: true });
		rmSync(vendorOutDir, { recursive: true, force: true });
		mkdirSync(jpegxlOutDir, { recursive: true });
		mkdirSync(vendorOutDir, { recursive: true });

		for (const hostFile of ['encoder.html', 'page.mjs', 'encoder.mjs', 'trim.html', 'trim.mjs']) {
			if (!existsSync(join(engineWebDir, hostFile))) {
				throw new Error(`Missing EngineWeb host file: ${join(engineWebDir, hostFile)}`);
			}
		}

		// Stage Mediabunny 1.66.5 (verified against pinned SHA-256), `mediabunny-reader.mjs`,
		// its MPL-2.0 license, and the shared Video Shrinker trim module (`family/video-trim.mjs`).
		const { vendorGzPath, licensePath, readerPath } = resolveMediabunnySources(repoDir);
		const videoTrimPath = resolveVideoTrimSource(repoDir);
		const mediabunnyBytes = gunzipSync(readFileSync(vendorGzPath));
		const mediabunnySha = sha256Hex(mediabunnyBytes);
		if (mediabunnySha !== MEDIABUNNY_SHA256) {
			throw new Error(
				`Mediabunny ${MEDIABUNNY_VERSION} checksum mismatch: got ${mediabunnySha}, expected ${MEDIABUNNY_SHA256}`,
			);
		}
		const mediabunnyRelPath = `vendor/mediabunny-${MEDIABUNNY_VERSION}.min.js`;
		writeFileSync(join(engineWebDir, mediabunnyRelPath), mediabunnyBytes);

		const readerRelPath = 'vendor/mediabunny-reader.mjs';
		copyFileSync(readerPath, join(engineWebDir, readerRelPath));

		const videoTrimRelPath = 'vendor/video-trim.mjs';
		copyFileSync(videoTrimPath, join(engineWebDir, videoTrimRelPath));

		const mplRelPath = 'vendor/MPL-2.0.txt';
		const mplBytes = readFileSync(licensePath);
		copyFileSync(licensePath, join(engineWebDir, mplRelPath));

		const stagedModules = [];
		for (const modName of CARRIED_JXL_MODULES) {
			const src = join(resolvedPkg, 'dist', `${modName}.mjs`);
			if (!existsSync(src)) {
				throw new Error(`Missing rapier-jxl module dist/${modName}.mjs in ${resolvedPkg}`);
			}
			const bytes = readFileSync(src);
			const dst = join(jpegxlOutDir, `${modName}.mjs`);
			copyFileSync(src, dst);
			stagedModules.push({
				id: modName,
				path: `jpegxl/${modName}.mjs`,
				bytes: bytes.length,
				sha256: sha256Hex(bytes),
			});
		}

		// Verify no unrequested module entered EngineWeb/jpegxl.
		for (const entry of readdirSync(jpegxlOutDir)) {
			const expected = CARRIED_JXL_MODULES.map((m) => `${m}.mjs`);
			if (!expected.includes(entry)) {
				throw new Error('Refused unexpected file in EngineWeb/jpegxl: ' + entry);
			}
		}

		const notices = [];
		for (const noticeName of ['LICENSE', 'THIRD_PARTY_NOTICES']) {
			const src = join(resolvedPkg, noticeName);
			if (existsSync(src)) {
				const bytes = readFileSync(src);
				const relPath = `jpegxl/${noticeName}`;
				copyFileSync(src, join(jpegxlOutDir, noticeName));
				notices.push({
					path: relPath,
					bytes: bytes.length,
					sha256: sha256Hex(bytes),
				});
			}
		}
		notices.push({
			path: mplRelPath,
			bytes: mplBytes.length,
			sha256: sha256Hex(mplBytes),
		});

		const hostPins = [
			'encoder.html',
			'page.mjs',
			'encoder.mjs',
			'trim.html',
			'trim.mjs',
			mediabunnyRelPath,
			readerRelPath,
			videoTrimRelPath,
		].map((file) => {
			const bytes = readFileSync(join(engineWebDir, file));
			return {
				path: file,
				bytes: bytes.length,
				sha256: sha256Hex(bytes),
			};
		});

		const manifest = {
			app: 'jpegxl',
			bundleId: 'app.jpegxl',
			packageName: pkgManifest.name || 'rapier-jxl',
			packageVersion,
			marketingVersion,
			buildNumber: Number(buildNumber),
			carriedModules: [...CARRIED_JXL_MODULES],
			hostFiles: hostPins,
			modules: stagedModules,
			notices,
		};

		writeFileSync(join(engineWebDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');

		const xcconfigPath = join(iosDir, 'build-version.xcconfig');
		writeFileSync(
			xcconfigPath,
			'// SPDX-License-Identifier: MIT\n' +
				'// Generated by node ios-jpegxl/stage-jxl.mjs.\n' +
				`RAPIER_MARKETING_VERSION = ${marketingVersion}\n` +
				`RAPIER_BUILD_NUMBER = ${buildNumber}\n`,
		);

		const iconStaged = stageAppIconCatalog(iosDir, { required: release });

		// Stage test fixtures and reference vectors when available (non-release or CI test runs).
		let fixturesStaged = false;
		let liveVectorsGenerated = false;
		const resolvedFixtures = resolveFixturesDirectory(repoDir, fixturesDir);
		const fixturesOutDir = join(iosDir, 'JPEGXLTests', 'Fixtures');
		rmSync(fixturesOutDir, { recursive: true, force: true });
		if (resolvedFixtures && !release) {
			mkdirSync(fixturesOutDir, { recursive: true });
			for (const fixtureName of ['kodim03.png', 'kodim23.png', 'phone01-pixel9.jpg']) {
				const srcPath = join(resolvedFixtures, fixtureName);
				if (existsSync(srcPath)) {
					copyFileSync(srcPath, join(fixturesOutDir, fixtureName));
				}
			}
			let vectors = PINNED_FIXTURE_VECTORS_860;
			if (!skipNodeVectors) {
				vectors = await computeLiveNodeVectors(resolvedPkg, fixturesOutDir);
				liveVectorsGenerated = true;
			}
			writeFileSync(join(fixturesOutDir, 'expected-vectors.json'), JSON.stringify(vectors, null, 2) + '\n');
			fixturesStaged = true;
		}

		const totalBytes =
			hostPins.reduce((s, f) => s + f.bytes, 0) +
			stagedModules.reduce((s, m) => s + m.bytes, 0) +
			notices.reduce((s, n) => s + n.bytes, 0);

		return {
			...manifest,
			totalBytes,
			iconStaged,
			fixturesStaged,
			liveVectorsGenerated,
			engineWebDir,
			xcconfigPath,
		};
	} finally {
		if (cleanupDir) {
			rmSync(cleanupDir, { recursive: true, force: true });
		}
	}
}

// CI helper: chooses one available iPad Pro / iPad and one iPhone Pro / iPhone simulator matching SDK_VER.
export function selectSimulators(sdkVer, simJson) {
	const devicesByRuntime = simJson?.devices || {};
	const majorMinor = String(sdkVer).split('.').slice(0, 2).join('-');
	const majorOnly = String(sdkVer).split('.')[0];

	const runtimeEntries = Object.entries(devicesByRuntime).filter(
		([runtime, list]) => runtime.includes('iOS') && Array.isArray(list) && list.some((d) => d.isAvailable),
	);
	runtimeEntries.sort(([a], [b]) => {
		const score = (r) => (r.includes(`iOS-${majorMinor}`) ? 2 : r.includes(`iOS-${majorOnly}`) ? 1 : 0);
		return score(b) - score(a) || b.localeCompare(a);
	});
	if (!runtimeEntries.length) {
		throw new Error(`No available iOS simulator runtimes found for SDK ${sdkVer}`);
	}
	const [chosenRuntime, devices] = runtimeEntries[0];
	const available = devices.filter((d) => d.isAvailable);

	const pickBest = (family, preferredTerms) => {
		const pool = available.filter((d) => d.name.includes(family));
		for (const term of preferredTerms) {
			const match = pool.find((d) => d.name.includes(term));
			if (match) return match;
		}
		return pool[0] || null;
	};

	const ipad = pickBest('iPad', ['iPad Pro 13-inch', 'iPad Pro', 'iPad Air', 'iPad']);
	const iphone = pickBest('iPhone', ['iPhone 17 Pro', 'iPhone 16 Pro', 'iPhone 15 Pro', 'iPhone']);
	if (!ipad || !iphone) {
		throw new Error(`Could not find both iPad and iPhone simulators in ${chosenRuntime}`);
	}

	return {
		SIM_RUNTIME: chosenRuntime,
		IPAD_NAME: ipad.name,
		IPAD_UDID: ipad.udid,
		IPHONE_NAME: iphone.name,
		IPHONE_UDID: iphone.udid,
	};
}

export function exportAttachments(rawDir, outDir, kind) {
	if (!existsSync(rawDir)) return 0;
	mkdirSync(outDir, { recursive: true });
	const manifestPath = join(rawDir, 'manifest.json');
	let copied = 0;
	if (existsSync(manifestPath)) {
		try {
			const items = JSON.parse(readFileSync(manifestPath, 'utf8'));
			const walk = (node) => {
				if (Array.isArray(node)) {
					for (const child of node) walk(child);
					return;
				}
				if (!node || typeof node !== 'object') return;
				if (node.exportedFileName && existsSync(join(rawDir, node.exportedFileName))) {
					const label = (node.suggestedHumanReadableName || node.exportedFileName).replace(/[^a-zA-Z0-9._-]+/g, '_');
					copyFileSync(join(rawDir, node.exportedFileName), join(outDir, `${kind}-${label}`));
					copied += 1;
				}
				for (const val of Object.values(node)) walk(val);
			};
			walk(items);
		} catch {}
	}
	if (copied === 0) {
		for (const f of readdirSync(rawDir)) {
			const full = join(rawDir, f);
			if (statSync(full).isFile() && f !== 'manifest.json') {
				copyFileSync(full, join(outDir, `${kind}-${f}`));
				copied += 1;
			}
		}
	}
	return copied;
}

export function prepareSigning(keyOutPath, exportOptionsOutPath, templatePath) {
	const teamId = (process.env.APPLE_TEAM_ID || '').trim();
	const rawKey = (process.env.ASC_PRIVATE_KEY || '').trim();
	if (!teamId || !rawKey) {
		throw new Error('prepare-signing requires APPLE_TEAM_ID and ASC_PRIVATE_KEY');
	}
	writeFileSync(keyOutPath, rawKey + '\n', { mode: 0o600 });
	const tpl = readFileSync(templatePath, 'utf8').replaceAll('__APPLE_TEAM_ID__', teamId);
	writeFileSync(exportOptionsOutPath, tpl);
}

function parseCli(argv) {
	const opts = {};
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === '--repo') opts.repoDir = resolve(argv[++i]);
		else if (arg === '--package') opts.packageDir = resolve(argv[++i]);
		else if (arg === '--package-tgz') opts.packageTgz = resolve(argv[++i]);
		else if (arg === '--fixtures') opts.fixturesDir = resolve(argv[++i]);
		else if (arg === '--version') opts.versionOverride = argv[++i];
		else if (arg === '--build-number') opts.buildNumber = argv[++i];
		else if (arg === '--release') opts.release = true;
		else if (arg === '--skip-node-vectors') opts.skipNodeVectors = true;
		else throw new Error('Unknown option: ' + arg);
	}
	return opts;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const [subcommand, ...rest] = process.argv.slice(2);
	if (subcommand === 'select-simulators') {
		const [sdkVer, jsonPath] = rest;
		const envMap = selectSimulators(sdkVer, JSON.parse(readFileSync(jsonPath, 'utf8')));
		for (const [k, v] of Object.entries(envMap)) {
			console.log(`${k}=${v}`);
		}
	} else if (subcommand === 'export-attachments') {
		const [rawDir, outDir, kind] = rest;
		exportAttachments(rawDir, outDir, kind || 'sim');
	} else if (subcommand === 'prepare-signing') {
		const [keyPath, exportOut, tplPath] = rest;
		prepareSigning(keyPath, exportOut, tplPath);
	} else {
		const summary = await stageJpegxlApp(parseCli(process.argv.slice(2)));
		console.log(
			JSON.stringify({
				app: summary.app,
				bundleId: summary.bundleId,
				packageVersion: summary.packageVersion,
				marketingVersion: summary.marketingVersion,
				buildNumber: summary.buildNumber,
				carriedModules: summary.carriedModules,
				moduleCount: summary.modules.length,
				totalBytes: summary.totalBytes,
				iconStaged: summary.iconStaged,
				fixturesStaged: summary.fixturesStaged,
				liveVectorsGenerated: summary.liveVectorsGenerated,
			}),
		);
	}
}
