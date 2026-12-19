// SPDX-License-Identifier: AGPL-3.0-only
import {existsSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {test} from 'node:test';
import {fileURLToPath, pathToFileURL} from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const kit = join(here, '..', 'apple-kit', 'kit.mjs');
const appId = 'watercolor';
const skip = appId.startsWith('__') ? 'this is the source, not an app copy' : existsSync(kit) ? false : 'repo/apple-kit is not in this tree';

test('The files this app takes from repo/apple-kit are the ones kit.mjs writes', {skip}, async () => {
	const {assertKitFresh} = await import(pathToFileURL(kit).href);
	assertKitFresh(appId, here);
});
