// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readdirSync, readFileSync} from 'node:fs';
import {dirname, join, relative} from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

function walkSwift(dir, out = []) {
	for (const entry of readdirSync(dir, {withFileTypes: true})) {
		const full = join(dir, entry.name);
		if (entry.isDirectory()) walkSwift(full, out);
		else if (entry.name.endsWith('.swift')) out.push(full);
	}
	return out;
}

test('JPEG XL iOS wires Log.swift into app and Share Extension targets and logs every dropped-error site', () => {
	const kitLog = readFileSync(join(here, 'JPEGXL', 'Kit', 'Log.swift'), 'utf8');
	assert.match(kitLog, /static let subsystem = "app\.jpegxl"/);
	assert.match(kitLog, /\\\(action, privacy: \.public\)/);
	assert.match(kitLog, /\\\(fault, privacy: \.private\)/);

	const projectYml = readFileSync(join(here, 'project.yml'), 'utf8');
	assert.match(projectYml, /JPEGXLShareExtension:[\s\S]*?- path: JPEGXL\/Kit\/Log\.swift/);

	const files = [
		...walkSwift(join(here, 'JPEGXL')),
		...walkSwift(join(here, 'Shared')),
		...walkSwift(join(here, 'JPEGXLShareExtension')),
	].filter(f => !f.endsWith('Kit/Log.swift'));

	let logCalls = 0;
	let stayedTry = 0;

	for (const file of files) {
		const rel = relative(here, file).replaceAll('\\', '/');
		const lines = readFileSync(file, 'utf8').split('\n');
		lines.forEach((line, index) => {
			const matches = [...line.matchAll(/\bLog\.(io|bridge|engine|ui)\.(dropped|catching|catchingOptional|catchingAsync|catchingAsyncOptional)\(\s*"([^"]+)"/g)];
			for (const m of matches) {
				logCalls += 1;
				const label = m[3];
				assert.equal(label.includes('\\('), false, `${rel}:${index + 1} dynamic interpolation in log label`);
				assert.equal(/[\/\\]/.test(label), false, `${rel}:${index + 1} path separator in log label`);
			}
			if (/\btry\?/.test(line)) {
				stayedTry += 1;
				const next = lines[index + 1] ?? '';
				const allowed = /removeItem|createDirectory|\.close\(\)|Task\.sleep|linkItem/.test(line + ' ' + next);
				assert.equal(allowed, true, `${rel}:${index + 1} unexpected unlogged try?: ${line.trim()}`);
			}
		});
	}

	assert.equal(logCalls, 201);
	assert.equal(stayedTry, 157);
});
