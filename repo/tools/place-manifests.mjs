// SPDX-License-Identifier: AGPL-3.0-only
import {readFile, writeFile} from 'node:fs/promises';
import {join} from 'node:path';

export const PLACES = Object.freeze({notes: 'Rapier Notes', draw: 'Rapier Draw', paint: 'Rapier Paint', watercolor: 'Rapier Watercolor'});
export const PLACE_MANIFEST_NAMES = Object.freeze(Object.keys(PLACES).map(place => 'manifest-' + place + '.json'));

export function placeManifest(base, place) {
	if (!PLACES[place]) throw new Error('No installable place ' + place);
	const {file_handlers, share_target, protocol_handlers, handle_links, shortcuts, ...kept} = base;
	return {...kept, id: './' + place, start_url: './' + place, name: PLACES[place], short_name: PLACES[place].slice('Rapier '.length)};
}

export async function writePlaceManifests(root, out) {
	const base = JSON.parse(await readFile(join(root, 'manifest.json'), 'utf8'));
	for (const place of Object.keys(PLACES)) await writeFile(join(out, 'manifest-' + place + '.json'), JSON.stringify(placeManifest(base, place), null, 2) + '\n');
	return PLACE_MANIFEST_NAMES;
}
