// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {CLOUDFLARE_SYNC, OTHER_SYNC, clientRegistered, syncAvailability} from '../notes/sync-config.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = file => fs.readFileSync(path.join(ROOT, file), 'utf8');

test('Cloudflare is not registered and says so, Microsoft is registered', () => {
	const gate = syncAvailability({url: 'https://rapier.website/notes', native: false, framed: false});
	assert.equal(clientRegistered(CLOUDFLARE_SYNC), false);
	assert.equal(gate.ready, false);
	assert.equal(gate.reason, 'sign in with cloudflare will be available soon.');
	assert.equal(clientRegistered(OTHER_SYNC.onedrive), true);
	assert.equal(OTHER_SYNC.onedrive.redirectUri, 'https://rapier.website/notes');
});

test('the website fades an unregistered Cloudflare box and a tap only shows the line', () => {
	const notes = read('notes/notes.js');
	assert.match(notes, /b\.style\.opacity = !facts\.connected && globalThis\.RapierPlatform\?\.environment\?\.native !== true && !_rapierNotesIsApp\(\) && globalThis\.RapierNotesSyncSession\?\.syncAvailability\?\.\([^\n]*\)\?\.ready !== true \? '\.45' : ''/);
	assert.match(notes, /showToast\('sign in with cloudflare will be available soon\.', 'info'\); return; \}/);
});

test('Docs panel shows Apple and the other options while no Notes load is under way', () => {
	assert.match(read('notes/notes.js'), /const wait = pendingState && \(!!el\.closest\?\.\('#rapier-notes-settings-panel'\) \|\| \(!facts\.app && !!_rapierNotes\.loadRequest\)\);/);
});

test('the site publishes the Microsoft publisher proof and deploys it', () => {
	assert.match(read('tools/stage-site.mjs'), /microsoft-identity-association\.json[^\n]*associatedApplications: \[\{applicationId: OTHER_SYNC\.onedrive\.clientId\}\]/);
	assert.match(read('.assetsignore'), /^!\/\.well-known\/microsoft-identity-association\.json$/m);
});
