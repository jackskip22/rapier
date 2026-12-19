// SPDX-License-Identifier: AGPL-3.0-only
import {readFile, readdir, writeFile, mkdir} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {resolve, dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {mathComponents} from './math-components.mjs';
import {mermaidResourceFiles} from './mermaid-resources.mjs';
import {fontSubsetResourceFiles} from './font-subset-resources.mjs';

const here = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const refuse = (code, message) => { throw Object.assign(new Error(message), {code}); };

export async function pluginNotices({root = here} = {}) {
	const records = [
		{pin: mermaidResourceFiles(root).find(file => file.name === 'zenuml'), owner: 'zenuml', version: 'adapter',
			notice: 'rapier-zenuml-NOTICES.txt', output: 'zenuml-NOTICE.txt'},
		{pin: fontSubsetResourceFiles(root).find(file => file.name === 'subset'), owner: 'font-subset', version: 'version',
			notice: 'NOTICES.txt', output: 'font-subset-NOTICE.txt'},
	];
	const files = {};
	for (const {pin, owner, version, notice, output} of records) {
		if (!pin?.path) refuse('compliance_stale', 'the ' + owner + ' notice has no local resource pin');
		const directory = resolve(root, 'shell/vendor', owner);
		const provenance = JSON.parse(await readFile(join(directory, 'PROVENANCE.json'), 'utf8'));
		const payload = await readFile(pin.path), text = await readFile(join(directory, notice));
		const sha256 = createHash('sha256').update(payload).digest('hex');
		const sha384 = createHash('sha384').update(payload).digest('base64');
		if (payload.length !== pin.bytes || sha384 !== pin.sri || payload.length !== provenance.bytes ||
			sha256 !== provenance.sha256 || sha384 !== provenance.sha384 || pin.version !== provenance[version])
			refuse('compliance_stale', 'the ' + owner + ' payload differs from its resource pin or source-derived provenance');
		if (createHash('sha256').update(text).digest('hex') !== provenance.noticesSha256)
			refuse('compliance_stale', 'the ' + owner + ' notice differs from its source-derived provenance');
		files[output] = text.toString('utf8');
	}
	files['font-subset-adapter-LICENSE.txt'] = await readFile(resolve(root, 'LICENSE-MIT'), 'utf8');
	files['libheif-NOTICE.txt'] = await readFile(resolve(root, 'images/vendor/libheif/NOTICES.txt'), 'utf8');
	files['libheif-LGPL-3.0.txt'] = await readFile(resolve(root, 'images/vendor/libheif/LGPL-3.0.txt'), 'utf8');
	files['libheif-GPL-3.0.txt'] = await readFile(resolve(root, 'images/vendor/libheif/GPL-3.0.txt'), 'utf8');
	return files;
}

const EMBEDDED = [
	{name: 'perfect-freehand', version: 'NOASSERTION', license: 'MIT', file: 'draw/freehand.mjs', marker: 'Copyright (c) 2021 Stephen Ruiz Ltd', source: 'https://github.com/steveruizok/perfect-freehand'},
	{name: 'roughjs', version: 'NOASSERTION', license: 'MIT', file: 'draw/rough.mjs', marker: 'Copyright (c) 2019 Preet Shihn', source: 'https://github.com/rough-stuff/rough'},
	{name: 'linkify-it', version: '6.1.0', license: 'MIT', file: 'agent/vendor/NOTICE.txt', marker: 'linkify-it 6.1.0', source: 'https://github.com/markdown-it/linkify-it', note: 'inside the markdown-it build'},
	{name: 'Geist', version: 'NOASSERTION', license: 'OFL-1.1', file: 'shell/fonts/Geist.wght400-700.woff2', source: 'https://github.com/vercel/geist-font', note: 'font, weight axis 400 to 700'},
	{name: 'Geist Mono', version: 'NOASSERTION', license: 'OFL-1.1', file: 'shell/fonts/GeistMono.wght400-700.woff2', source: 'https://github.com/vercel/geist-font', note: 'font, weight axis 400 to 700'},
	{name: 'Feather icons', version: 'NOASSERTION', license: 'MIT', file: 'editor/ui.html', marker: 'Feather icons', source: 'https://github.com/feathericons/feather'},
];

async function components(root, build) {
	const vendor = JSON.parse(await readFile(resolve(root, 'shell/vendor/PROVENANCE.json'), 'utf8')).files;
	const found = [];
	const pluginElements = new Set((build.apps?.plugins || []).map(group => group.element));
	for (const [container, spans] of [['rapier', build.profiles[build.profile].spans], ['rapier-apps', build.apps?.spans || []]]) {
		for (const span of spans) {
			if (span.name.startsWith('rapier-') || container === 'rapier-apps' && pluginElements.has(span.element)) continue;
			if (span.element === 'rapier-jxl-worker') {
				const pin = JSON.parse(await readFile(resolve(root, 'images/vendor/rapier-jxl/PIN.json'), 'utf8'));
				if (pin.files?.[span.name]?.sha256 !== span.sha256) refuse('compliance_stale', 'the build shipped ' + span.name + ' unlike its rapier-jxl pin');
				const held = found.find(item => item.name === 'rapier-jxl');
				if (held) { if (!held.containers.includes(container)) held.containers.push(container); held.files.push(span.name); continue; }
				found.push({name: 'rapier-jxl', version: pin.version, license: 'MIT', containers: [container], files: [span.name],
					source: 'https://github.com/jackskip22/rapier-jxl', file: 'images/vendor/rapier-jxl/',
					note: 'JPEG XL encoder; third-party notices in images/jxl/v7/THIRD_PARTY_NOTICES'});
				continue;
			}
			const record = Object.values(vendor).find(item => span.name.startsWith(item.package + '-' + item.version));
			const license = record?.license?.split(' (')[0].trim();
			if (!record || !license) refuse('compliance_unlicensed', 'the build shipped ' + span.name + ' with no license entry in shell/vendor/PROVENANCE.json');
			const held = found.find(item => item.name === record.package && item.version === record.version && item.sha256 === span.sha256);
			if (held) { if (!held.containers.includes(container)) held.containers.push(container); continue; }
			found.push({name: record.package, version: record.version, license, containers: [container],
				source: 'https://www.npmjs.com/package/' + record.package + '/v/' + record.version, file: record.path, sha256: span.sha256});
		}
	}
	const pretext = JSON.parse(await readFile(resolve(root, 'agent/vendor/pretext/SOURCE.json'), 'utf8'));
	const shared = build.apps ? ['rapier', 'rapier-apps'] : ['rapier'];
	found.push({name: pretext.package, version: pretext.version, license: pretext.license, source: pretext.repository, file: 'agent/vendor/pretext/', containers: shared});
	for (const item of EMBEDDED) {
		const path = resolve(root, item.file);
		if (!existsSync(path)) refuse('compliance_stale', item.name + ': ' + item.file + ' is gone');
		if (item.marker && !(await readFile(path, 'utf8')).includes(item.marker)) refuse('compliance_stale', item.name + ': ' + item.file + ' no longer carries ' + item.marker);
		found.push({...item, containers: shared});
	}
	return found;
}

const spdxId = name => 'SPDXRef-' + name.replace(/[^A-Za-z0-9.-]/g, '-');

function spdx(build, items, fontLicenses) {
	const release = build.release;
	return {
		spdxVersion: 'SPDX-2.3', dataLicense: 'CC0-1.0', SPDXID: 'SPDXRef-DOCUMENT', name: 'rapier-' + release,
		documentNamespace: 'https://rapier.website/spdx/rapier-' + release + '-' + build.editor.sha256.slice(0, 16),
		creationInfo: {created: build.builtAt, creators: ['Tool: rapier-compliance-pack', 'Organization: rapier.website']},
		packages: [
			{name: 'rapier', SPDXID: 'SPDXRef-rapier', versionInfo: release, downloadLocation: 'https://rapier.website/rapier.html', filesAnalyzed: false,
				licenseConcluded: 'AGPL-3.0-only', licenseDeclared: 'AGPL-3.0-only', copyrightText: 'NOASSERTION',
				checksums: [{algorithm: 'SHA256', checksumValue: build.editor.sha256}]},
			...(build.apps ? [{name: 'rapier-apps', SPDXID: 'SPDXRef-rapier-apps', versionInfo: release,
				downloadLocation: 'https://mcp.rapier.website/', filesAnalyzed: false, licenseConcluded: 'AGPL-3.0-only',
				licenseDeclared: 'AGPL-3.0-only', copyrightText: 'NOASSERTION',
				checksums: [{algorithm: 'SHA256', checksumValue: build.apps.sha256}]}] : []),
			...items.map(item => ({name: item.name, SPDXID: spdxId(item.name), versionInfo: item.version, downloadLocation: item.source, filesAnalyzed: false,
				licenseConcluded: item.license, licenseDeclared: item.declaredLicense || item.license, copyrightText: item.copyright || 'NOASSERTION',
				...(item.sha256 ? {checksums: [{algorithm: 'SHA256', checksumValue: item.sha256}]} : {}),
				...(item.note ? {comment: item.note} : {})})),
		],
		hasExtractedLicensingInfos: fontLicenses,
		relationships: [{spdxElementId: 'SPDXRef-DOCUMENT', relationshipType: 'DESCRIBES', relatedSpdxElement: 'SPDXRef-rapier'},
			...(build.apps ? [{spdxElementId: 'SPDXRef-DOCUMENT', relationshipType: 'DESCRIBES', relatedSpdxElement: 'SPDXRef-rapier-apps'}] : []),
			...items.flatMap(item => item.containers.map(container => item.buildOnly
				? {spdxElementId: spdxId(item.name), relationshipType: 'BUILD_DEPENDENCY_OF', relatedSpdxElement: spdxId(container)}
				: {spdxElementId: spdxId(container), relationshipType: 'CONTAINS', relatedSpdxElement: spdxId(item.name)}))],
	};
}

async function storage(root) {
	const apis = [['navigator.storage.getDirectory', 'origin private file system'], ['indexedDB.open', 'IndexedDB'], ['localStorage', 'localStorage'],
		['caches.open', 'Cache Storage (the service worker)'], ['showDirectoryPicker', 'a folder the person picks']];
	const seen = new Set();
	for (const dir of ['editor', 'notes', 'draw', 'shell', 'agent', 'images']) {
		for (const entry of await readdir(resolve(root, dir), {recursive: true})) {
			if (!/\.(m?js)$/.test(entry)) continue;
			const text = await readFile(join(root, dir, entry), 'utf8');
			for (const [needle, label] of apis) if (text.includes(needle)) seen.add(label);
		}
	}
	return apis.map(([, label]) => label).filter(label => seen.has(label));
}

async function hostedSpan(root, pin) {
	const {readPluginFile} = await import('./stage-plugin-pack.mjs');
	const {bytes} = await readPluginFile(pin, pin.path ? null : join(root, 'dist/plugin-cache', pin.id));
	return {bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex')};
}

export async function compliancePack({root = here, build, releaseMarkdown = null} = {}) {
	if (!build?.release || !build.editor?.sha256) refuse('compliance_build', 'the pack needs dist/BUILD.json');
	const [{csp, CSP_SURFACES}, {PROTOCOL_VERSIONS}, {pluginPackFiles}] = await Promise.all([
		import('../security/csp.mjs'), import('../mcp/worker.mjs'), import('./stage-plugin-pack.mjs'),
	]);
	const items = await components(root, build);
	const math = await mathComponents({root, created: build.builtAt});
	const pins = new Map((await pluginPackFiles()).map(file => [file.id, file]));
	const includedMath = (build.apps?.plugins || []).some(group => group.id === 'math');
	const includedZen = (build.apps?.plugins || []).some(group => group.files.some(file => file.id === 'rapier-mermaid-zenuml'));
	const includedSubset = (build.apps?.plugins || []).some(group => group.id === 'font-subset');
	const notices = await pluginNotices({root});
	const subsetFiles = includedSubset ? Object.fromEntries(Object.entries(notices).filter(([name]) => name.startsWith('font-subset-'))) : {};
	const zen = JSON.parse(await readFile(resolve(root, 'shell/vendor/zenuml/PROVENANCE.json'), 'utf8'));
	for (const group of build.apps?.plugins || []) {
		const license = {math: math.sbom.packages[0].licenseConcluded, mermaid: 'MIT', 'mermaid-zenuml': 'AGPL-3.0-only', letters: 'CC0-1.0', 'font-subset': 'MIT AND MIT-Modern-Variant', heic: 'LGPL-3.0-or-later'}[group.id];
		if (!license) refuse('compliance_unlicensed', 'the editor resource has no license entry for plug-in group ' + group.id);
		const hosted = group.asset?.file && group.asset.sri && !build.apps.spans.some(row => row.element === group.element);
		for (const file of group.files) {
			const pin = pins.get(file.id);
			const span = hosted && pin ? await hostedSpan(root, pin) : build.apps.spans.find(row => row.element === group.element && row.name === file.name);
			if (!pin || file.bytes !== pin.bytes || file.sri !== pin.sri || pin.version && file.version !== pin.version || !span || span.bytes !== file.bytes)
				refuse('compliance_stale', 'the editor resource plug-in differs from its pin or packed span: ' + file.id);
			items.push({name: file.id, version: file.version || 'NOASSERTION', license: file.id === 'rapier-mermaid-zenuml' ? 'AGPL-3.0-only' : license, containers: ['rapier-apps'], source: pin.url || 'https://github.com/jackskip22/rapier-plugins/tree/main/letters',
				sha256: span.sha256, note: 'built into the agent editor resource; optional in the standalone page'});
		}
	}
	if (includedMath) items.push(...math.components.map(item => ({...item, containers: ['rapier-math']})));
	if (includedZen) items.push(
		{name: '@zenuml/core', version: zen.core, license: 'MIT', source: 'https://github.com/mermaid-js/zenuml-core/tree/' + zen.coreGitHead, containers: ['rapier-mermaid-zenuml']},
		{name: 'antlr4', version: zen.antlr4, license: 'BSD-3-Clause', source: 'https://www.npmjs.com/package/antlr4/v/' + zen.antlr4, containers: ['rapier-mermaid-zenuml']},
		{name: 'marked', version: zen.marked, license: 'MIT', source: 'https://www.npmjs.com/package/marked/v/' + zen.marked, containers: ['rapier-mermaid-zenuml']}
	);
	const sbom = spdx(build, items, includedMath ? math.licenses : []);
	const md = ['# Components in Rapier ' + build.release, '', 'The standalone page `rapier.html` (' + build.editor.bytes.toLocaleString('en-US') + ' bytes, SHA-256 `' + build.editor.sha256 + '`)' +
		(build.apps ? ' and the agent editor resource (' + build.apps.bytes.toLocaleString('en-US') + ' bytes, SHA-256 `' + build.apps.sha256 + '`)' : '') +
		', generated from the build receipt and vendor records. `components.json` is the SPDX 2.3 record: each resource contains only its own declared components. Rapier itself is AGPL-3.0-only. The optional math plugin has its component inventory in `math-components.json`, the renderer terms in `math-LICENSE.txt` and the font terms in `math-font-LICENSE.txt`. The native ZenUML adapter, its upstream dependencies and IBM Plex Sans font carry their complete terms in `zenuml-NOTICE.txt`.' +
		(includedSubset ? ' The font subsetter carries its complete upstream terms in `font-subset-NOTICE.txt` and adapter terms in `font-subset-adapter-LICENSE.txt`.' : ''), '',
		'| Component | Version | License | Source |', '| --- | --- | --- | --- |',
		...(build.apps ? ['| rapier-apps | ' + build.release + ' | AGPL-3.0-only | https://mcp.rapier.website/ |'] : []),
		...items.map(item => '| ' + item.name + ' | ' + (item.version === 'NOASSERTION' ? 'not stated upstream' : item.version) + ' | ' + item.license + ' | ' + item.source + (item.note ? ' (' + item.note + ')' : '') + ' |'), ''].join('\n');
	const engine = await readFile(resolve(root, 'editor/engine.js'), 'utf8');
	const contract = /RAPIER_EMBED_CONTRACT = (\d+);/.exec(engine)?.[1] || refuse('compliance_build', 'the embed contract number is not in the engine');
	const security = ['# Security statement, Rapier ' + build.release, '', 'Facts the receipts hold, generated; nothing here is typed by hand.', '',
		'## The artifact', '', '- `rapier.html`: ' + build.editor.bytes.toLocaleString('en-US') + ' bytes, SHA-256 `' + build.editor.sha256 + '`, built ' + build.builtAt + ' (' + build.mode + ', Node ' + build.node + ').',
		'- One file. No server holds a person\'s documents; the page runs from the file or from rapier.website.', '',
		'## Content Security Policy', '', 'The build refuses any drift between this policy and the page, `_headers`, Android and Windows (`security/csp.mjs`, the sole owner). Network reach is the `connect-src` line: the page\'s own origin, the pinned optional resources on cdn.jsdelivr.net, the person\'s own sync vault when they turn sync on, and the page return address.', '',
		...CSP_SURFACES.flatMap(surface => ['- ' + surface + ': `' + csp(surface) + '`']), '',
		'## HTML sinks', '', '- ' + build.htmlSinks.named + ' named HTML sinks in ' + build.htmlSinks.files + ' files, every one in the inventory `' + build.htmlSinks.inventory + '`; the build refuses an unnamed sink.', '',
		'## Doors for agents and hosts', '', '- Embed contract spoken: ' + contract + ' (a host asking for another number is refused with `contract_unsupported`).',
		'- MCP protocol versions spoken: ' + PROTOCOL_VERSIONS.join(', ') + '.', '- Agent tools published: ' + (build.tools?.length ?? 0) + '.', '',
		'## Storage the page uses', '', ...(await storage(root)).map(label => '- ' + label), '', 'All of it is on the person\'s own device, in the browser\'s storage for the page\'s origin, except a folder the person picks and a sync vault they connect.', '',
		'## Signing', '', '- Releases are identified by the SHA-256 above; they are not yet signed.', ''].join('\n');
	return {release: build.release, files: {...math.files, ...subsetFiles, 'zenuml-NOTICE.txt': notices['zenuml-NOTICE.txt'], 'libheif-NOTICE.txt': notices['libheif-NOTICE.txt'], 'libheif-LGPL-3.0.txt': notices['libheif-LGPL-3.0.txt'], 'libheif-GPL-3.0.txt': notices['libheif-GPL-3.0.txt'], 'components.json': JSON.stringify(sbom, null, 2) + '\n', 'components.md': md, 'security.md': security,
		'release.md': releaseMarkdown ?? '# Release ' + build.release + '\n\nThe certified receipts for this release are in `docs/release.md` of the repository, generated by `tools/release-truth.mjs` from `build.json`, `qualify.json` and `witness.json`. Artifact SHA-256 `' + build.editor.sha256 + '`, ' + build.editor.bytes.toLocaleString('en-US') + ' bytes.\n'}};
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const docs = resolve(process.argv[2] || resolve(here, '../docs'));
	const build = JSON.parse(await readFile(resolve(here, 'dist/BUILD.json'), 'utf8'));
	const releasePath = resolve(docs, 'release.md');
	const pack = await compliancePack({build, releaseMarkdown: existsSync(releasePath) ? await readFile(releasePath, 'utf8') : null});
	const out = resolve(here, 'dist/compliance', pack.release);
	await mkdir(out, {recursive: true});
	for (const [name, text] of Object.entries(pack.files)) await writeFile(resolve(out, name), text);
	console.log('compliance pack: ' + out + ' (' + Object.keys(pack.files).join(', ') + ')');
}
