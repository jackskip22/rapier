import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {admitWaterFinish, waterPigmentFinish, WATER_SPECIALTY_PIGMENTS} from './water-specialty.mjs';
import {admitWaterPigment, admitWaterAction, mixWaterPigments, waterBrushDefinition} from './water-data.mjs';
import {WaterBrush} from './water.mjs';
import {launch, openPage} from '../tools/witness.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..', '..');

test('Specialty finish definitions stay frozen and cloned across admission, mixing, brush refusal, and strokes', async () => {
	for (const entry of WATER_SPECIALTY_PIGMENTS) {
		assert.equal(Object.isFrozen(entry), true);
		assert.equal(Object.isFrozen(entry.finish), true);
		assert.equal(Object.isFrozen(entry.finish.sheen), true);

		const snap = structuredClone({
			settling: entry.finish.settling,
			sheen: [...entry.finish.sheen],
			iridescence: entry.finish.iridescence,
		});

		const finishCopy = waterPigmentFinish(entry.id);
		assert.notEqual(finishCopy, entry.finish);
		assert.notEqual(finishCopy.sheen, entry.finish.sheen);
		finishCopy.settling = 0.01;
		finishCopy.sheen[0] = 0.02;
		assert.deepEqual(entry.finish, snap);

		const rawFinish = {settling: 0.4, sheen: [0.3, 0.5, 0.7], iridescence: 0.2};
		const admittedFinish = admitWaterFinish(rawFinish);
		rawFinish.sheen[1] = 0.99;
		assert.deepEqual(admittedFinish.sheen, [0.3, 0.5, 0.7]);
		admittedFinish.sheen[2] = 0.11;
		assert.equal(rawFinish.sheen[2], 0.7);

		const sharedFinish = {settling: 0.55, sheen: [0.95, 0.65, 0.19], iridescence: 0};
		const rawPigment = {
			coefficients: entry.coefficients.slice(),
			granulation: 0.65,
			staining: 0,
			source: 'pigment',
			finish: sharedFinish,
		};
		const admittedA = admitWaterPigment(rawPigment);
		const admittedB = admitWaterPigment(rawPigment);
		admittedA.finish.settling = 0.12;
		admittedA.finish.sheen[0] = 0.13;
		assert.deepEqual(sharedFinish, {settling: 0.55, sheen: [0.95, 0.65, 0.19], iridescence: 0});
		assert.deepEqual(admittedB.finish, sharedFinish);

		const mixed = mixWaterPigments(entry.id, 'ultramarine', 0.4);
		mixed.finish.sheen[0] = 0;
		mixed.finish.settling = 0;
		assert.deepEqual(entry.finish, snap);

		const action = admitWaterAction({
			kind: 'stroke',
			seed: 7,
			brush: 'water/round',
			pigment: rawPigment,
			controls: {size: 20, water: 0.6, load: 0.5},
			paths: [[[10, 10, 0.7, 0], [20, 10, 0.7, 1]]],
		});
		action.pigment.finish.sheen[1] = 0.01;
		assert.deepEqual(sharedFinish, {settling: 0.55, sheen: [0.95, 0.65, 0.19], iridescence: 0});

		assert.throws(
			() => new WaterBrush(waterBrushDefinition('water/round', {pigment: rawPigment})),
			err => err?.code === 'WATER_UNSUPPORTED'
		);
		const plainBrush = new WaterBrush(waterBrushDefinition('water/round', {pigment: 'ultramarine'}));
		assert.throws(
			() => plainBrush.setPigment(rawPigment),
			err => err?.code === 'WATER_UNSUPPORTED'
		);
		assert.deepEqual(sharedFinish, {settling: 0.55, sheen: [0.95, 0.65, 0.19], iridescence: 0});
		assert.deepEqual(entry.finish, snap);
	}

	if (!process.env.RAPIER_CHROME && fs.existsSync('/usr/lib/chromium/chromium')) {
		process.env.RAPIER_CHROME = '/usr/lib/chromium/chromium';
		process.env.RAPIER_WITNESS_ANY_BROWSER = '1';
	}
	process.env.RAPIER_WITNESS_WEBGPU = '1';

	const mimes = {'.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json'};
	const server = http.createServer((req, res) => {
		const u = new URL(req.url, 'http://127.0.0.2');
		if (u.pathname === '/finish.html') {
			res.writeHead(200, {'Content-Type': 'text/html'});
			res.end('<!doctype html><meta charset="utf-8">');
			return;
		}
		const fp = path.join(repoRoot, u.pathname);
		if (!fp.startsWith(repoRoot) || !fs.existsSync(fp) || fs.statSync(fp).isDirectory()) {
			res.writeHead(404);
			res.end();
			return;
		}
		res.writeHead(200, {'Content-Type': mimes[path.extname(fp)] || 'application/octet-stream'});
		res.end(fs.readFileSync(fp));
	});
	await new Promise(resolve => server.listen(0, '127.0.0.2', resolve));
	const port = server.address().port;
	const profile = fs.mkdtempSync(path.join(process.env.TMPDIR || '/tmp', 'water-finish-'));
	const browser = await launch(profile);
	let page;
	try {
		page = await openPage(browser, `http://127.0.0.2:${port}/finish.html`, null);
		const ok = await page.eval(`(async () => {
			const W = await import('/repo/draw/water.mjs');
			const surface = new W.WaterSurface(64, 48, {pixelScale: 1, paper: 'cold-press'});
			await surface.ready;
			try {
				const sharedFinish = {settling: 0.55, sheen: [0.95, 0.65, 0.19], iridescence: 0};
				const special = {
					coefficients: W.WATER_SPECIALTY_PIGMENTS[0].coefficients.slice(),
					granulation: 0.65,
					staining: 0,
					source: 'pigment',
					finish: sharedFinish
				};
				let refused = false;
				try {
					await surface.applyWater({
						kind: 'stroke',
						seed: 5,
						brush: 'water/round',
						pigment: special,
						controls: {size: 15, water: 0.6, load: 0.5},
						paths: [[[10, 20, 0.7, 0], [40, 20, 0.7, 1]]]
					});
				} catch (e) {
					refused = e?.code === 'WATER_UNSUPPORTED';
				}
				if (!refused || sharedFinish.sheen[0] !== 0.95 || sharedFinish.settling !== 0.55) return false;

				const yellow = 'hansa-yellow';
				const custom = W.mixWaterPigments('ultramarine', yellow, 0.4);
				const snapshot = structuredClone(custom);
				const brush = new W.WaterBrush(W.waterBrushDefinition('water/round', {pigment: custom, size: 15}));
				await brush.strokeTo(surface, 12, 24, 0.7, 0, 0, 1 / 60, 1, 0, 0, 'mouse', 0);
				await brush.strokeTo(surface, 36, 24, 0.7, 0, 0, 1 / 60, 1, 0, 0, 'mouse', 16);
				await brush.strokeTo(surface, 36, 24, 0, 0, 0, 1 / 60, 1, 0, 0, 'mouse', 32);
				custom.coefficients[0] = -999;
				brush.water.pigment.coefficients[1] = -999;
				const recorded = surface.waterReplay().actions.find(a => a.kind === 'stroke').pigment;
				return JSON.stringify(recorded) === JSON.stringify(snapshot);
			} finally {
				surface.dispose();
			}
		})()`);
		assert.equal(ok, true);
	} finally {
		try { page?.ws?.close(); } catch {}
		try { browser.proc.kill('SIGKILL'); } catch {}
		await new Promise(r => setTimeout(r, 150));
		server.closeAllConnections?.();
		server.close();
		fs.rmSync(profile, {recursive: true, force: true});
	}
});
