// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile, writeFile, mkdir} from 'node:fs/promises';
import {resolve, dirname, relative, sep} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const args = new Map();
for (let i = 2; i < process.argv.length; i += 2) {
	if (!['--fixtures', '--out', '--chrome', '--playwright'].includes(process.argv[i]) || !process.argv[i + 1]) throw new Error('Use --fixtures manifest.json --out directory --chrome executable --playwright module');
	args.set(process.argv[i], process.argv[i + 1]);
}
const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const {builtinFilesReuse, fillBuiltinSlot} = await import(pathToFileURL(resolve(repo, 'tools/builtin-plugins.mjs')).href);
const fixturesPath = resolve(args.get('--fixtures') || '');
if (!args.get('--fixtures')) throw new Error('A real-font fixture manifest is required.');
const output = resolve(args.get('--out') || 'font-library-proof');
const chrome = args.get('--chrome') || process.env.RAPIER_CHROME;
const playwright = args.get('--playwright') || process.env.RAPIER_PLAYWRIGHT;
if (!chrome || !playwright) throw new Error('Set the pinned Chrome executable and Playwright module.');
const {chromium} = await import(pathToFileURL(resolve(playwright)).href);
const hash = (value, algorithm = 'sha256', encoding = 'hex') => createHash(algorithm).update(value).digest(encoding);
const pin = value => 'sha384-' + hash(value, 'sha384', 'base64');
const fixtures = JSON.parse(await readFile(fixturesPath, 'utf8'));
const resources = new Map(), licenses = new Map(), provenance = [], fontTables = [];
const catalogBaseUrl = 'https://fonts.rapier.invalid/catalog.json';
function sourceTables(bytes) {
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), out = {};
	for (let at = 12, count = view.getUint16(4); count--; at += 16) {
		const tag = bytes.toString('ascii', at, at + 4);
		if (!['cmap', 'GSUB', 'GPOS', 'fvar', 'gvar', 'HVAR', 'avar'].includes(tag)) continue;
		const start = view.getUint32(at + 8), length = view.getUint32(at + 12);
		out[tag] = hash(bytes.subarray(start, start + length), 'sha384', 'base64');
	}
	return out;
}
const samples = {'Lato': 'Hamburgefonts 123 — café', 'Roboto': 'Variable font 123 — café',
	'Noto Sans Arabic': 'السلام عليكم ورحمة الله', 'Noto Sans Devanagari': 'नमस्ते दुनिया क्षत्रिय', 'Noto Sans JP': '日本語の文章 漢字 ひらがな カタカナ'};
const families = [];
for (const [index, family] of fixtures.families.entries()) {
	const id = 'gf-' + hash(family.family).slice(0, 24), files = [];
	for (const [at, file] of family.files.entries()) {
		const bytes = await readFile(file.path);
		assert.equal(hash(bytes, 'sha384'), file.sha384, 'Fixture hash: ' + file.path);
		assert.equal(bytes.length, file.bytes, 'Fixture length: ' + file.path);
		const variant = /Italic/i.test(file.filename) ? 'italic' : /Bold/i.test(file.filename) ? '700' : 'regular';
		const name = variant + '.woff2', url = 'families/' + id + '/' + name;
		resources.set(new URL(url, catalogBaseUrl).href, {bytes, type: 'font/woff2'});
		files.push({name, url, bytes: bytes.length, sri: pin(bytes), variants: [variant], sourceUrl: file.sourceUrl});
		const source = await readFile(file.sourcePath);
		assert.equal(hash(source, 'sha384'), file.sourceSha384, 'Pinned upstream fixture');
		fontTables.push({family: id, file: name, tables: sourceTables(source), glyphs: file.glyphs, cmapCodepoints: file.cmapCodepoints});
		provenance.push({family: family.family, filename: file.filename,
			sourceUrl: file.sourceUrl, sourceBytes: file.sourceBytes, sourceSha384: file.sourceSha384,
			bytes: file.bytes, sha384: file.sha384, cmapCodepoints: file.cmapCodepoints, glyphs: file.glyphs});
	}
	const license = family.licenses[0], bytes = await readFile(license.path), url = 'families/' + id + '/OFL.txt';
	assert.equal(hash(bytes, 'sha384'), license.sha384, 'Fixture license hash');
	resources.set(new URL(url, catalogBaseUrl).href, {bytes, type: 'text/plain; charset=utf-8'});
	licenses.set(id, bytes.toString('utf8'));
	families.push({id, name: family.family, category: 'sans-serif', popularity: index + 1, sourceRank: index, sourcePosition: index + 1, version: 'proof-upstream',
		lastModified: '2026-10-24', variants: files.flatMap(file => file.variants),
		axes: (family.files[0].axes || []).map(axis => ({tag: axis.tag, start: axis.min, end: axis.max})),
		subsets: [family.family.includes('Arabic') ? 'arabic' : family.family.includes('Devanagari') ? 'devanagari' : family.family.endsWith('JP') ? 'japanese' : 'latin'],
		files, license: {id: 'OFL-1.1', name: 'OFL.txt', url, bytes: bytes.length, sri: pin(bytes), sourceUrl: license.source}});
}
const scope = '/font-library-' + Date.now(), origin = 'http://127.0.0.1:8765';
const script = path => '<script src="/repo/' + path + '"></script>';
const bootstrap = `
import * as drawFonts from '/repo/draw/font.mjs';
import * as personal from '/repo/notes/personal.mjs';
import * as fontSpec from '/repo/spec/document-fonts.mjs';
import {fontCharacterMap} from '/repo/draw/font-subset.mjs';
import {createFontLibrary} from '/repo/fonts/install.mjs';
Object.assign(globalThis, {RapierDrawFonts: drawFonts, RapierPersonal: personal, RapierMarkdownSpec: fontSpec, fontCharacterMap,
  RAPIER_STORAGE_FORBIDDEN: false, RapierStorage: {scope: ${JSON.stringify(scope)}},
  RapierPreferences: {read: () => undefined, chosen: () => false},
  _rapierProviders: Object.seal({math: null}), RapierPlatform: {environment: {native: false}},
  _rapierFeatureAllowed: () => false, _rapierApplyDocumentSettings: () => {}, renderSettings: () => {},
  _rapierModalReturnFocus: () => {}, _rapierErrorWords: error => error.message,
  showToast: (...args) => console.error('Host notice', ...args),
  md: globalThis.markdownit({html: true}),
  rapier: {identity: {authority: 'proof', epoch: 1, loadToken: 1}, document: {docKind: 'markdown'}},
  proofSource: '\\uFEFF# Kept source\\r\\n\\r\\nWords \\u{1f331} stay exactly as opened.\\r\\n',
  _rapierSourceText: () => globalThis.proofSource,
  _rapierDrawState: {open: true, session: 1, recipe: {shapes: [], fonts: []}},
  proofOutcomes: [], proofProgress: [], proofImportCalls: 0,
  proofLicenseTexts: ${JSON.stringify(Object.fromEntries(licenses))},
});
const load = path => new Promise((resolve, reject) => {const element=document.createElement('script'); element.src=path; element.onload=resolve; element.onerror=reject; document.head.append(element);});
await load('/repo/editor/personal-store.js');
await load('/repo/editor/fonts.js');
await load('/repo/editor/pop.js');
await load('/repo/shell/bundle-io.js');
await load('/repo/shell/plugin-loader.js');
await load('/draw-owner.js');
const host = document.createElement('script');
host.textContent = 'globalThis.proofFonts = _rapierDocumentFonts; globalThis.proofStore = _rapierPersonalStore; globalThis.proofIO = RapierBundleIO; globalThis.proofDrawLoad = _rapierDrawLoadFonts; globalThis.proofDrawClear = _rapierDrawFontFacesClear; globalThis.proofDrawOffered = _rapierDrawOfferedFonts; globalThis.proofProgressOpen = _rapierProgressOpen;';
document.head.append(host);
globalThis.proofMakeLibrary = families => createFontLibrary({families, baseUrl: ${JSON.stringify(catalogBaseUrl)}, loader: RapierPluginLoader,
  fonts: {...proofFonts, add(files) { proofImportCalls++; return proofFonts.add(files); }},
  progress(options) {const row=proofProgressOpen(options); proofProgress.push({kind:'open'}); return {set(n,words) {proofProgress.push({kind:'set',value:n}); row.set(n,words);}, end() {proofProgress.push({kind:'end'}); row.end();}};},
  outcome(value) {proofOutcomes.push({status:value.status,family:value.family,reused:value.reused,fontIds:value.fonts?.map(font=>font.id),errorCode:value.error?.code});},
});
globalThis.proofLibrary = proofMakeLibrary(${JSON.stringify(families)});
await proofFonts.ready;
globalThis.proofReady = true;
`;
const html = '<!doctype html><meta charset="utf-8"><title>Font owner proof</title><div id="toast-root"></div><main id="samples"></main>' +
	script('shell/vendor/markdown-it-15.0.3.es2022.umd.js') + '<script type="module" src="/bootstrap.mjs"></script>';
const drawSource = await readFile(resolve(repo, 'draw/draw.js'), 'utf8');
const drawStart = drawSource.indexOf('function _rapierDrawFontFacesClear()'), drawEnd = drawSource.indexOf('async function _rapierDrawUploadFont(', drawStart);
assert.ok(drawStart >= 0 && drawEnd > drawStart, 'Draw font owner source');
const drawOwner = drawSource.slice(drawStart, drawEnd);
const loaderSource = await readFile(resolve(repo, 'shell/plugin-loader.js'), 'utf8');
const builtLoader = fillBuiltinSlot(loaderSource, '/* RAPIER_BUILTIN_FILES_REUSE */', builtinFilesReuse);
const builtProof = '<!doctype html><meta charset="utf-8"><script>' +
	'globalThis.proofExecutableCalls=0;globalThis.proofExecutableProvider={async install(){proofExecutableCalls++;}};' +
	'globalThis._rapierProviders=Object.seal({math:proofExecutableProvider});' +
	'globalThis.RapierBundledPlugins={has:id=>id==="rapier-math"};globalThis.RapierPlatform={environment:{native:false}};' +
	'</script>' + script('shell/bundle-io.js') + '<script src="/built-loader.js"></script><script>globalThis.proofBuiltReady=true;</script>';
const served = new Map(), requests = [], errors = [], failures = [];
served.set('draw/draw.js', hash(drawSource));
served.set('tools/check-font-library.mjs', hash(await readFile(fileURLToPath(import.meta.url))));
for (const path of ['tools/font-library-fixtures.py', 'tools/fixtures/font-library/sources.json']) served.set(path, hash(await readFile(resolve(repo, path))));
served.set('tools/builtin-plugins.mjs', hash(await readFile(resolve(repo, 'tools/builtin-plugins.mjs'))));
let offline = false;
await mkdir(output, {recursive: true});
const browser = await chromium.launch({executablePath: chrome, headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage']});
const result = {purpose: 'Focused real-source font installation and native IndexedDB proof, not a built-app or device journey',
	fixturePurpose: fixtures.purpose, fixtureRevisions: [...new Set(fixtures.families.map(family => family.sourceCommit))],
	fixtureEncodings: [...new Set(fixtures.families.flatMap(family => family.files.map(file => file.encoding)))],
	runtime: {node: process.version, chrome: browser.version()}, cases: [], observations: [], limitations: [
		'Editor rendering and UI settings seams are supplied by the small host. No full application build was exercised.',
		'Offline reload supplies only harness source through the test route; every font and license request is refused.',
		'Catalog entries identify real proof files. Their order is a test order, not a popularity measurement.',
		'The fixture families select seven complete font files. They do not claim every variant in the live Google catalog.',
		'No appearance metrics or typography assertions are used. Screenshots are for manual inspection.',
		'The built-in collision cell records calls to an executable-provider seam; its build transform, data loader and pin verification are actual source.',
	], provenance};
const context = await browser.newContext({viewport: {width: 1000, height: 1100}});
const page = await context.newPage();
page.on('pageerror', error => errors.push(error.message));
await context.route('**/*', async route => {
	const url = route.request().url(), resource = resources.get(url);
	if (resource) {
		requests.push({url, offline});
		if (offline) return route.abort('internetdisconnected');
		return route.fulfill({status: 200, contentType: resource.type, headers: {'Access-Control-Allow-Origin': '*'}, body: resource.bytes});
	}
	if (!url.startsWith(origin + '/')) return route.abort();
	const path = new URL(url).pathname;
	if (path === '/') return route.fulfill({status: 200, contentType: 'text/html', body: html});
	if (path === '/built-proof.html') return route.fulfill({status: 200, contentType: 'text/html', body: builtProof});
	if (path === '/built-loader.js') return route.fulfill({status: 200, contentType: 'text/javascript', body: builtLoader});
	if (path === '/bootstrap.mjs') return route.fulfill({status: 200, contentType: 'text/javascript', body: bootstrap});
	if (path === '/draw-owner.js') return route.fulfill({status: 200, contentType: 'text/javascript', body: drawOwner});
	if (!path.startsWith('/repo/')) return route.fulfill({status: 404, body: ''});
	const target = resolve(repo, decodeURIComponent(path.slice(6)));
	if (!target.startsWith(repo + sep)) return route.abort();
	try {const bytes=await readFile(target); served.set(relative(repo,target),hash(bytes)); return route.fulfill({status: 200,contentType:'text/javascript',body:bytes});}
	catch (error) {errors.push('Missing source ' + relative(repo,target)); return route.fulfill({status:404,body:''});}
});
async function run(name, body) {
	try {const detail=await body(); result.cases.push({name,status:'PASS',...detail}); console.log('PASS ' + name);}
	catch(error){result.cases.push({name,status:'FAIL',error:error.stack||String(error)}); failures.push(name); console.error('FAIL ' + name + ': ' + error.message);}
}
async function loaded() {await page.waitForFunction(() => globalThis.proofReady, null, {timeout: 30000});}
try {
	assert.equal(process.version, 'v22.23.4', 'Pinned Node');
	assert.equal(browser.version(), '155.0.8059.39', 'Pinned Chrome');
	await page.goto(origin + '/?plugins=/plugins/'); await loaded();
	await run('built data loader cannot reuse an executable provider with the same key', async () => {
		const target = await context.newPage(), file = families[0].files[0];
		try {
			await target.goto(origin + '/built-proof.html?plugins=/plugins/');
			await target.waitForFunction(() => globalThis.proofBuiltReady);
			const proof = await target.evaluate(async file => {
				const provider = RapierPluginLoader.data({key: 'math', noun: 'font', dash: ' — ', version: 'proof-collision', files: [file]});
				const distinct = provider !== proofExecutableProvider;
				await provider.install();
				const bytes = distinct ? (await provider.bytes())[file.name] : null;
				return {distinct, executableCalls: proofExecutableCalls, verified: !!bytes && await RapierBundleIO.digestSha384(bytes) === file.sri};
			}, {name: file.name, url: new URL(file.url, catalogBaseUrl).href, bytes: file.bytes, sri: file.sri.slice(7)});
			assert.deepEqual(proof, {distinct: true, executableCalls: 0, verified: true});
			return {...proof, transformSha256: hash(builtLoader)};
		} finally { await target.close(); }
	});
	await run('pin refusal leaves the persistent shelf empty', async () => {
		const before = requests.length;
		const proof = await page.evaluate(async families => {
			const bad = structuredClone(families[0]); bad.files[0].sri = 'sha384-' + 'A'.repeat(64);
			let error = null; try {await proofMakeLibrary([bad]).install(bad.id);} catch (caught) {error=caught.message;}
			return {error, imports: proofImportCalls, fonts: proofFonts.installed().length, outcomes: proofOutcomes, source: proofSource};
		}, families);
		assert.ok(proof.error, 'A refused pin must reject'); assert.equal(proof.imports, 0); assert.equal(proof.fonts, 0);
		assert.ok(requests.length > before, 'The refusal must be based on downloaded bytes'); return proof;
	});
	await run('install all seven full-font fixtures through the editor and Draw intake', async () => {
		const proof = await page.evaluate(async families => {
			const before = proofSource, details = [];
			for (const family of families) {
				await proofLibrary.install(family.id);
				const installed = await proofLibrary.installed(family.id);
				const fonts = proofFonts.installed().filter(font => font.origin?.family === family.id);
				const licenses=await proofLibrary.licenses(family.id);
				details.push({name:family.name, installed, fonts:fonts.map(font=>({id:font.id, name:font.name, family:font.family, style:font.style,weight:font.weight,axes:font.axes,
					license:{id:font.license.id,sri:font.license.sri},licenseExact:font.license.text===proofLicenseTexts[family.id],origin:font.origin,byteLength:RapierDrawFonts.fontBytes(font).length})),
					licensesExact:licenses.every(license=>license.text===proofLicenseTexts[family.id]),licenseCount:licenses.length});
			}
			return {before,after:proofSource,details,imports:proofImportCalls,progress:proofProgress,outcomes:proofOutcomes};
		}, families);
		assert.equal(proof.after,proof.before,'Add must leave exact source untouched');
		for(const row of proof.details){const family=families.find(f=>f.name===row.name);assert.ok(row.installed);assert.equal(row.fonts.length,family.files.length);assert.ok(row.licensesExact);assert.equal(row.licenseCount,1);for(const font of row.fonts){assert.ok(font.licenseExact);assert.equal(font.license.id,'OFL-1.1');}}
		assert.ok(proof.progress.some(row=>row.kind==='set'));
		assert.equal(proof.progress.filter(row=>row.kind==='open').length,proof.progress.filter(row=>row.kind==='end').length,'Every download ends its progress operation');
		proof.progress={opened:proof.progress.filter(row=>row.kind==='open').length,ended:proof.progress.filter(row=>row.kind==='end').length};
		return proof;
	});
	await run('full glyph coverage and shaping tables survive font intake', async () => {
		const proof = await page.evaluate(async () => {
			const rows = [];
			for (const font of proofFonts.installed()) {
				const bytes=RapierDrawFonts.fontBytes(font), view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength), tables={}, spans={};
				for(let at=12,count=view.getUint16(4);count--;at+=16){const tag=String.fromCharCode(...bytes.subarray(at,at+4)),start=view.getUint32(at+8),length=view.getUint32(at+12);spans[tag]=bytes.subarray(start,start+length);}
				for(const tag of ['cmap','GSUB','GPOS','fvar','gvar','HVAR','avar'])if(spans[tag])tables[tag]=await proofIO.digestSha384(spans[tag]);
				const glyphs=new DataView(spans.maxp.buffer,spans.maxp.byteOffset,spans.maxp.byteLength).getUint16(4);
				const cmapCodepoints=[...fontCharacterMap(spans.cmap,glyphs).codes()].length;
				rows.push({family:font.origin.family,file:font.origin.file,tables,glyphs,cmapCodepoints});
			}
			return rows;
		});
		for(const row of proof)assert.deepEqual(row,fontTables.find(expected=>expected.family===row.family&&expected.file===row.file));
		return{files:proof};
	});
	await run('Draw serialization and a subset preserve the license', async () => {
		const proof=await page.evaluate(async()=>{
			const font=proofFonts.installed().find(font=>font.family==='Lato'&&font.style==='normal'&&font.weight===400);
			const recipe={shapes:[{textFont:font.id}],fonts:RapierDrawFonts.fontMetadata([font])};
			const restored=RapierDrawFonts.restoreFonts(JSON.parse(JSON.stringify(recipe)),RapierDrawFonts.fontDefs([font])).fonts[0];
			const subset=await RapierDrawFonts.subsetFont(font,'Kept license');
			return{licenseSri:font.license.sri,licensePreserved:JSON.stringify(font.license)===JSON.stringify(restored.license),subsetLicensePreserved:JSON.stringify(font.license)===JSON.stringify(subset.license),origin:font.origin,restoredOrigin:restored.origin,subsetOrigin:subset.origin??null,
				before:await proofIO.digestSha384(RapierDrawFonts.fontBytes(font)),after:await proofIO.digestSha384(RapierDrawFonts.fontBytes(restored)),subsetChanged:subset.id!==font.id};
		});
		assert.ok(proof.licensePreserved);assert.ok(proof.subsetLicensePreserved);assert.deepEqual(proof.restoredOrigin,proof.origin);
		assert.equal(proof.before,proof.after);assert.ok(proof.subsetChanged);assert.equal(proof.subsetOrigin,null,'A subset must not claim the full-file catalog pin');return proof;
	});
	await run('editor and actual Draw font loaders resolve every installed face', async () => {
		const proof = await page.evaluate(async samples => {
			const fonts = proofFonts.installed(), editor = [];
			for(const font of fonts){const face=await proofFonts.preview(font);editor.push({id:font.id, status:face.status,style:face.style,weight:face.weight,stretch:face.stretch});}
			_rapierDrawState.recipe={shapes:fonts.map(font=>({textFont:font.id})),fonts:[]};
			await proofDrawLoad(_rapierDrawState.recipe, _rapierDrawState.session);
			const draw=[..._rapierDrawState.fontFaces].map(([id,{face}])=>({id,status:face.status,style:face.style,weight:face.weight,stretch:face.stretch}));
			const root=document.getElementById('samples');root.replaceChildren();
			for(const font of fonts){const row=document.createElement('section'),title=document.createElement('h2'),p=document.createElement('p'); title.textContent=font.name;
				p.textContent=samples[font.family]||'Font specimen';p.style.fontFamily=RapierDrawFonts.fontFaceFamily(font);p.style.fontSize='28px';
				const svg=document.createElementNS('http://www.w3.org/2000/svg','svg'),text=document.createElementNS(svg.namespaceURI,'text');svg.setAttribute('viewBox','0 0 920 55');
				text.setAttribute('x','8');text.setAttribute('y','36');text.setAttribute('font-family',RapierDrawFonts.fontFamily(font.id,fonts));text.setAttribute('font-size','28');text.textContent=p.textContent;svg.append(text);row.append(title,p,svg);root.append(row);}
			return{editor,draw,offered:proofDrawOffered().map(font=>font.id),fonts:fonts.map(font=>({id:font.id,family:font.family,axes:font.axes}))};
		},samples);
		assert.equal(proof.editor.length,fontTables.length);assert.equal(proof.draw.length,fontTables.length);
		for(const face of [...proof.editor,...proof.draw])assert.equal(face.status,'loaded');
		assert.deepEqual(proof.offered.sort(),proof.fonts.map(font=>font.id).sort());
		result.observations.push({name:'Browser FontFace descriptors (editor and Draw)',editor:proof.editor,draw:proof.draw});
		await page.screenshot({path:resolve(output,'font-owners.png'),fullPage:true});return{faces:proof.editor.length};
	});
	await run('manual re-upload of exact font bytes preserves its license and origin', async () => {
		const proof = await page.evaluate(async () => {
			const before = proofFonts.installed().find(font => font.family === 'Lato' && font.style === 'normal' && font.weight === 400), source = proofSource;
			const imported = await proofFonts.add([{name: 'Lato-Manual.ttf', bytes: RapierDrawFonts.fontBytes(before)}]);
			const after = proofFonts.installed().find(font => font.id === before.id);
			return {fontId: before.id, accepted: imported.fonts.map(font => font.id), refused: imported.refused,
				licensePreserved: JSON.stringify(after?.license) === JSON.stringify(before.license),
				originPreserved: JSON.stringify(after?.origin) === JSON.stringify(before.origin),
				installed: await proofLibrary.installed(before.origin.family), sourceUnchanged: source === proofSource};
		});
		assert.deepEqual(proof.accepted, [proof.fontId]); assert.deepEqual(proof.refused, []);
		assert.ok(proof.licensePreserved, JSON.stringify(proof)); assert.ok(proof.originPreserved);
		assert.ok(proof.installed); assert.ok(proof.sourceUnchanged); return proof;
	});
	const beforeReload = await page.evaluate(async () => {
		const rows=[];for(const font of proofFonts.installed()){const bytes=RapierDrawFonts.fontBytes(font);rows.push({id:font.id,sha384:await proofIO.digestSha384(bytes),licenseSha384:await proofIO.digestSha384(new TextEncoder().encode(font.license.text)),origin:font.origin});}return rows;
	});
	const beforeOffline = requests.length;
	offline=true;await context.setOffline(true);await page.reload();await loaded();
	await run('offline reload reuses exact persisted fonts and licenses', async () => {
		const proof = await page.evaluate(async families => {
			const rows=[];for(const family of families)await proofLibrary.install(family.id);
			for(const font of proofFonts.installed()){await proofFonts.preview(font);rows.push({id:font.id,sha384:await proofIO.digestSha384(RapierDrawFonts.fontBytes(font)),licenseSha384:await proofIO.digestSha384(new TextEncoder().encode(font.license.text)),origin:font.origin});}
			_rapierDrawState.recipe={shapes:rows.map(row=>({textFont:row.id})),fonts:[]};await proofDrawLoad(_rapierDrawState.recipe,_rapierDrawState.session);
			return{rows,imports:proofImportCalls,draw:[..._rapierDrawState.fontFaces.values()].map(row=>row.face.status)};
		},families);
		assert.deepEqual(proof.rows,beforeReload);assert.equal(proof.imports,0);assert.equal(requests.length,beforeOffline,'Offline reuse must not request font or license files');
		assert.ok(proof.draw.every(status=>status==='loaded'));return{faces:proof.rows.length,networkRequests:requests.length-beforeOffline};
	});
	assert.equal(errors.length,0,errors.join('\n'));
} catch(error) {failures.push('harness');result.cases.push({name:'harness',status:'FAIL',error:error.stack||String(error)});console.error(error.stack||error);}
finally {
	result.status=failures.length?'FAIL':'PASS';result.sources=Object.fromEntries([...served].sort());result.requests=requests;result.pageErrors=errors;
	await writeFile(resolve(output,'results.json'),JSON.stringify(result,null,1)+'\n');await context.close();await browser.close();
}
if(failures.length)process.exitCode=1;
