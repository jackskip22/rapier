// SPDX-License-Identifier: AGPL-3.0-only
import {cp, mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';

export async function withPrivateFiles(out, files, run) {
	const scratch = await mkdtemp(join(tmpdir(), 'rapier-private-check-'));
	try {
		const dir = join(scratch, 'tree');
		await cp(out, dir, {recursive: true});
		for (const [path, bytes] of files) {
			await mkdir(dirname(join(dir, path)), {recursive: true});
			await writeFile(join(dir, path), bytes, {flag: 'wx'});
		}
		return await run(dir);
	} finally { await rm(scratch, {recursive: true, force: true}); }
}
