// SPDX-License-Identifier: AGPL-3.0-only
import {readFile} from 'node:fs/promises';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export async function heicResources({root = ROOT} = {}) {
	const rows = JSON.parse(await readFile(join(root, 'images/heic-resources.json'), 'utf8'));
	return rows.map(file => ({
		id: 'rapier-heic-' + file.name,
		plugin: 'heic',
		hostFile: file.flat,
		url: file.url,
		sri: file.sri,
		bytes: file.bytes,
		path: join(root, file.path),
	}));
}
