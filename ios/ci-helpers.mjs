// SPDX-License-Identifier: AGPL-3.0-only
// Zero-dependency Node helpers invoked by `.github/workflows/watercolor-ios.yml` for:
// 1. Selecting matching iPad + iPhone simulators from `xcrun simctl list devices available -j`
// 2. Copying and naming PNG/text attachments exported by `xcrun xcresulttool export attachments`
// 3. Writing `AuthKey_<ID>.p8` (raw PEM or base64) and rendering `ExportOptions.plist` safely
import {chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {basename, extname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

export function selectSimulators(simctlJson, sdkVersion) {
	const sdkToken = 'iOS-' + String(sdkVersion || '').trim().replaceAll('.', '-');
	const devicesByRuntime = simctlJson?.devices || {};
	const candidates = [];

	for (const [runtime, list] of Object.entries(devicesByRuntime)) {
		if (!runtime.includes('SimRuntime.iOS-') || !Array.isArray(list)) continue;
		const available = list.filter(d => d && d.isAvailable === true);
		const ipads = available.filter(d => String(d.name || '').includes('iPad'));
		const iphones = available.filter(d => String(d.name || '').includes('iPhone'));
		if (!ipads.length || !iphones.length) continue;

		const verMatch = /iOS-(\d+)-(\d+)/.exec(runtime);
		const major = verMatch ? Number(verMatch[1]) : 0;
		const minor = verMatch ? Number(verMatch[2]) : 0;
		const exact = runtime.includes(sdkToken) ? 1 : 0;
		candidates.push({exact, major, minor, runtime, ipads, iphones});
	}

	if (!candidates.length) {
		throw new Error('No available iOS Simulator runtime with both iPad and iPhone devices found');
	}

	candidates.sort((a, b) => (b.exact - a.exact) || (b.major - a.major) || (b.minor - a.minor));
	const best = candidates[0];

	const pickPreferred = (items, prefixes) => {
		for (const prefix of prefixes) {
			const hit = items.find(d => String(d.name || '').includes(prefix));
			if (hit) return hit;
		}
		return items[0];
	};

	const ipad = pickPreferred(best.ipads, ['iPad Pro 13-inch', 'iPad Pro 11-inch', 'iPad Air', 'iPad']);
	const iphone = pickPreferred(best.iphones, ['iPhone 17', 'iPhone 16', 'iPhone']);

	return {
		runtime: best.runtime,
		ipadUdid: ipad.udid,
		ipadName: ipad.name,
		iphoneUdid: iphone.udid,
		iphoneName: iphone.name,
	};
}

export function collectExportedAttachments(rawDir, outDir, kind) {
	mkdirSync(outDir, {recursive: true});
	const manifestPath = join(rawDir, 'manifest.json');
	if (!existsSync(manifestPath)) return [];

	const parsed = JSON.parse(readFileSync(manifestPath, 'utf8'));
	const entries = Array.isArray(parsed) ? parsed : [parsed];
	const copied = [];
	let index = 0;

	for (const entry of entries) {
		const attachments = Array.isArray(entry?.attachments) ? entry.attachments : [];
		for (const att of attachments) {
			const exported = String(att?.exportedFileName || '');
			if (!exported) continue;
			const src = join(rawDir, exported);
			if (!existsSync(src)) continue;
			index += 1;

			const ext = extname(exported) || '.bin';
			const human = String(att?.suggestedHumanReadableName || basename(exported, ext));
			const rawStem = extname(human) ? basename(human, extname(human)) : human;
			let stem = rawStem.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
			if (!stem.startsWith(kind)) {
				stem = `${kind}-${String(index).padStart(2, '0')}-${stem}`;
			}
			const fileName = `${stem}${ext}`;
			const dst = join(outDir, fileName);
			copyFileSync(src, dst);
			copied.push(fileName);
		}
	}
	return copied;
}

// The App Store Connect key as a repository secret comes in several shapes: the .p8 file as downloaded, the same with its
// line breaks written as \\n, only the base64 body between the BEGIN and END lines, or the whole .p8 base64-encoded once
// more. Each is the same PKCS#8 key, written back as the .p8 PEM xcodebuild reads. Anything else is refused.
export function signingKeyPem(raw) {
	let text = String(raw || '').trim().replace(/\\n/g, '\n').replace(/\r/g, '');
	const wrap = body => `-----BEGIN PRIVATE KEY-----\n${body.match(/.{1,64}/g).join('\n')}\n-----END PRIVATE KEY-----\n`;
	const pemOf = t => /-----BEGIN (EC )?PRIVATE KEY-----[\s\S]+-----END (EC )?PRIVATE KEY-----/.exec(t)?.[0];
	const found = pemOf(text);
	if (found) return found + '\n';
	const body = text.replace(/\s+/g, '');
	if (!/^[A-Za-z0-9+/]+={0,2}$/.test(body)) return null;
	const bytes = Buffer.from(body, 'base64');
	const decoded = pemOf(bytes.toString('utf8'));
	if (decoded) return decoded + '\n';
	// A DER SEQUENCE (0x30) of a key's size is the PKCS#8 body itself.
	if (bytes[0] === 0x30 && bytes.length > 60 && bytes.length < 400) return wrap(bytes.toString('base64'));
	return null;
}

export function prepareSigningFiles({
	rawPrivateKey,
	teamId,
	keyOutPath,
	exportTemplatePath,
	exportOutPath,
}) {
	const trimmedKey = String(rawPrivateKey || '').trim();
	const trimmedTeam = String(teamId || '').trim();
	if (!trimmedKey) throw new Error('APP_STORE_CONNECT_PRIVATE_KEY is empty');
	if (!/^[A-Z0-9]{10}$/.test(trimmedTeam)) {
		throw new Error('APPLE_TEAM_ID must be your 10-character Apple Developer Team ID');
	}

	const pem = signingKeyPem(trimmedKey);
	if (!pem) {
		throw new Error('APP_STORE_CONNECT_PRIVATE_KEY must be the .p8 contents, its base64 body, or the base64 of the whole .p8');
	}

	writeFileSync(keyOutPath, pem, 'utf8');
	chmodSync(keyOutPath, 0o600);

	const template = readFileSync(exportTemplatePath, 'utf8');
	writeFileSync(exportOutPath, template.replaceAll('__APPLE_TEAM_ID__', trimmedTeam), 'utf8');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const [cmd, ...rest] = process.argv.slice(2);
	if (cmd === 'select-simulators') {
		const [sdkVersion, jsonPath] = rest;
		const chosen = selectSimulators(JSON.parse(readFileSync(jsonPath, 'utf8')), sdkVersion);
		process.stdout.write(
			`SIM_RUNTIME=${chosen.runtime}\n` +
			`IPAD_UDID=${chosen.ipadUdid}\n` +
			`IPAD_NAME=${chosen.ipadName}\n` +
			`IPHONE_UDID=${chosen.iphoneUdid}\n` +
			`IPHONE_NAME=${chosen.iphoneName}\n`,
		);
	} else if (cmd === 'export-attachments') {
		const [rawDir, outDir, kind] = rest;
		const copied = collectExportedAttachments(rawDir, outDir, kind);
		console.log(JSON.stringify({kind, count: copied.length, files: copied}));
	} else if (cmd === 'prepare-signing') {
		const [keyOutPath, exportOutPath, exportTemplatePath = 'ios/ExportOptions.plist'] = rest;
		prepareSigningFiles({
			rawPrivateKey: process.env.ASC_PRIVATE_KEY,
			teamId: process.env.APPLE_TEAM_ID,
			keyOutPath,
			exportTemplatePath,
			exportOutPath,
		});
	} else {
		throw new Error('Unknown ci-helpers command: ' + cmd);
	}
}
