import {performance} from 'node:perf_hooks';
import {writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {cpus, totalmem, platform, release} from 'node:os';
import '../agent/markdown-server.mjs';
import {markdownParser} from '../images/assets.mjs';
import {beginSearchIndex, stepSearchIndex, search, projectSearchBytes, projectText, buildSearchIndex} from '../notes/search.mjs';
import {writeBackupStream} from '../notes/backup-stream.mjs';
import {emptyIndex, serializeIndex} from '../notes/model.mjs';

const COUNT = Number(process.env.RAPIER_PROFILE_COUNT || 5000);
const STAMP = 1720000000000;
const OUT = process.env.RAPIER_PROFILE_OUT || '/tmp/rapier-c1-c2-node.json';

function scaleNotes(n, pictures) {
	const out = [];
	for (let i = 1; i <= n; i++) {
		const tier = (i - 1) % 100, chars = tier < 70 ? 512 : tier < 94 ? 4096 : tier < 99 ? 32768 : 131072;
		const name = 'Library ' + String(i).padStart(5, '0') + '.md';
		const line = 'Field journal ' + (i % 137) + ': observations, measurements, appointments and working notes.\n\n';
		let text = '# Library note ' + i + '\n\n' + line.repeat(Math.ceil(chars / line.length)).slice(0, chars);
		if (i % 10 === 0) text += '\n\n- [ ] Review the journal\n- [x] File the receipt\n';
		if (i % 13 === 0) text += '\n\n[Related note](Library%20' + String(Math.max(1, i - 1)).padStart(5, '0') + '.md)\n';
		if (i === n) text += '\n\nscaleuniquetarget\n';
		if (pictures.length && i % 50 === 0) text = '![Field picture][photo]\n\n' + text + '\n\n[photo]: ' + pictures[(i / 50 - 1) % pictures.length] + '\n';
		out.push({name, text});
	}
	return out;
}

function pictureUrl(seed, bytes) {
	const buf = Buffer.alloc(bytes);
	let s = seed >>> 0 || 1;
	for (let i = 0; i < bytes; i++) { s ^= s << 13; s ^= s >>> 17; s ^= s << 5; buf[i] = s >>> 24; }
	return 'data:image/png;base64,' + buf.toString('base64');
}

const now = () => performance.now();
function mark(label, t0) { return {label, ms: Math.round((now() - t0) * 10) / 10}; }

async function main() {
	const tAll = now();
	const pictures = [];
	const picBytes = Number(process.env.RAPIER_PROFILE_PIC_BYTES || 1_050_000);
	const tPic = now();
	for (let i = 0; i < 8; i++) pictures.push(pictureUrl(0x715e + i, picBytes));
	const notes = scaleNotes(COUNT, pictures);
	const index = emptyIndex();
	for (let i = 0; i < notes.length; i++) {
		index.notes[notes[i].name] = {id: 'scale:' + (i + 1), order: String(i + 1).padStart(6, '0'), pinned: false, skill: false, archived: false, trashed: false, colour: '', labels: [], created: STAMP, modified: STAMP};
	}
	const sidecarText = serializeIndex(index);
	const asBytes = notes.map(n => ({name: n.name, bytes: new TextEncoder().encode(n.text), text: n.text}));
	const pictureNotes = asBytes.filter(n => /data:image\//.test(n.text));
	const textOnly = asBytes.filter(n => !/data:image\//.test(n.text));
	const totalBytes = asBytes.reduce((s, n) => s + n.bytes.length, 0) + Buffer.byteLength(sidecarText);
	const pictureBytes = pictureNotes.reduce((s, n) => s + n.bytes.length, 0);

	const report = {
		kind: 'Node CPU floor, same fixture shape as notes-library-scale-budget',
		not: 'Chromium, phone, native, or OPFS. A source build never establishes those.',
		machine: {os: platform(), release: release(), cpu: cpus()[0]?.model, logicalCpus: cpus().length, hostMemory: totalmem(), node: process.version},
		fixture: {count: COUNT, notes: notes.length, totalBytes, pictureNotes: pictureNotes.length, pictureBytes, sidecarBytes: Buffer.byteLength(sidecarText), pictureUrlBytes: pictures.map(p => Buffer.byteLength(p)), generatedMs: mark('generate', tPic).ms},
		search: {},
		backup: {},
	};

	const parser = markdownParser();
	const projectBytes = bytes => projectSearchBytes(bytes, {parser});
	const tProjPic = now();
	let projectedChars = 0, payloadBytesDropped = 0;
	for (const n of pictureNotes) {
		const p = projectBytes(n.bytes);
		projectedChars += p.searchText.length;
		payloadBytesDropped += p.payloadRanges.reduce((s, r) => s + (r.end - r.start), 0);
	}
	report.search.projectSearchBytesPictures = {ms: mark('', tProjPic).ms, notes: pictureNotes.length, projectedChars, payloadBytesDropped};

	const tDecodePic = now();
	let decodedChars = 0;
	const decoder = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true});
	for (const n of pictureNotes) decodedChars += decoder.decode(n.bytes).length;
	report.search.fullUtf8DecodePictures = {ms: mark('', tDecodePic).ms, notes: pictureNotes.length, decodedChars};

	const tDecodeAll = now();
	let allChars = 0;
	for (const n of asBytes) allChars += decoder.decode(n.bytes).length;
	report.search.fullUtf8DecodeAll = {ms: mark('', tDecodeAll).ms, notes: asBytes.length, chars: allChars};

	const tProjAll = now();
	const projected = [];
	for (const n of asBytes) {
		const p = /data:image\//.test(n.text) ? projectBytes(n.bytes) : {searchText: n.text};
		projected.push({name: n.name, searchText: p.searchText});
	}
	report.search.projectSearchBytesAll = {ms: mark('', tProjAll).ms, notes: projected.length};

	const tProjectText = now();
	const texts = new Map();
	for (const p of projected) {
		projectText(p.searchText, index.notes[p.name]);
		texts.set(p.name, p.searchText);
	}
	report.search.projectTextAll = {ms: mark('', tProjectText).ms, notes: texts.size};

	const tBuild = now();
	buildSearchIndex(texts, index);
	report.search.buildSearchIndexWhole = {ms: mark('', tBuild).ms};

	const tSliced = now();
	let state = beginSearchIndex(texts, index);
	let slices = 0;
	while (!state.done) { state = stepSearchIndex(state, {notes: 16, own: true}); slices++; }
	report.search.stepSearchIndex16own = {ms: mark('', tSliced).ms, slices, notes: state.index.notes.size};

	const tSearch = now();
	const answer = search(state.index, 'scaleuniquetarget', {limit: 50});
	report.search.query = {ms: mark('', tSearch).ms, results: answer.results.map(r => r.file), confirm: answer.confirm.length, first: answer.results[0]?.file};
	console.error('search floor ready', JSON.stringify(report.search));

	const tTextOnly = now();
	const textMap = new Map(textOnly.map(n => [n.name, n.text]));
	let s2 = beginSearchIndex(textMap, index);
	while (!s2.done) s2 = stepSearchIndex(s2, {notes: 16, own: true});
	report.search.stepSearchIndexTextOnly = {ms: mark('', tTextOnly).ms, notes: textMap.size};

	const tPicOnly = now();
	const picMap = new Map();
	for (const n of pictureNotes) picMap.set(n.name, projectBytes(n.bytes).searchText);
	let s3 = beginSearchIndex(picMap, index);
	while (!s3.done) s3 = stepSearchIndex(s3, {notes: 16, own: true});
	report.search.stepSearchIndexPicturesProjected = {ms: mark('', tPicOnly).ms, notes: picMap.size};

	const tBackup = now();
	let written = 0, writes = 0;
	const sink = {
		async write(chunk) { writes++; written += chunk.length; },
		async close() {},
		async abort() {},
	};
	const CHUNK = 64 * 1024;
	async function* source() {
		for (const n of asBytes) {
			const bytes = n.bytes;
			yield {
				name: n.name, size: bytes.length, modified: STAMP,
				async *chunks() {
					for (let at = 0; at < bytes.length; at += CHUNK) yield bytes.subarray(at, Math.min(bytes.length, at + CHUNK));
				},
			};
		}
		const side = new TextEncoder().encode(sidecarText);
		yield {
			name: 'notes.json', size: side.length, modified: STAMP,
			async *chunks() {
				for (let at = 0; at < side.length; at += CHUNK) yield side.subarray(at, Math.min(side.length, at + CHUNK));
			},
		};
	}
	const staged = await writeBackupStream(source(), sink, {
		appVersion: 'profile', stamp: STAMP, assertCurrent: async () => true,
	});
	report.backup.stream64kNoOpfs = {
		ms: mark('', tBackup).ms, files: staged.files, bytes: staged.bytes, payloadBytes: staged.payloadBytes, writes, written,
	};

	report.backup.chunkBound = 'producer refuses chunks > 65536; 64 KiB is the law of notes/backup-stream.mjs';

	report.wallMs = mark('', tAll).ms;
	report.sha256 = createHash('sha256').update(JSON.stringify({count: COUNT, totalBytes, pictureBytes})).digest('hex');
	await writeFile(OUT, JSON.stringify(report, null, 2) + '\n');
	console.log(JSON.stringify(report, null, 2));
	console.error('wrote ' + OUT);
}

main().catch(err => { console.error(err); process.exit(1); });
