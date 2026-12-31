// SPDX-License-Identifier: AGPL-3.0-only
import {readFile} from 'node:fs/promises';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

async function pair(plugin, root) {
	const rows = JSON.parse(await readFile(join(root, 'images/' + plugin + '-resources.json'), 'utf8'));
	return rows.map(file => ({
		id: 'rapier-' + plugin + '-' + file.name,
		plugin,
		hostFile: file.flat,
		url: file.url,
		sri: file.sri,
		bytes: file.bytes,
		path: join(root, file.path),
	}));
}
export const heicResources = ({root = ROOT} = {}) => pair('heic', root);
export const rawResources = ({root = ROOT} = {}) => pair('raw', root);
