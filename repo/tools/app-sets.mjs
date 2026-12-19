// SPDX-License-Identifier: AGPL-3.0-only
import {PART_IDS} from './parts.mjs';
import {carriedParts} from './watercolor-profile.mjs';

export const APP_SETS = Object.freeze({
	rapier: Object.freeze({parts: PART_IDS, plugins: false}),
	watercolor: Object.freeze({parts: Object.freeze(carriedParts()), plugins: Object.freeze(['letters'])}),
	converter: Object.freeze({parts: Object.freeze(['archive', 'partshared', 'largephoto', 'jxl', 'jxlscene', 'jxlglitch', 'jxlcomplete', 'mediabunny', 'jxlmax']), plugins: Object.freeze(['heic'])}),
});

export function appSet(app) {
	const set = APP_SETS[app];
	if (!set) throw new Error('No such app: ' + app + ' (' + Object.keys(APP_SETS).join(', ') + ')');
	for (const id of set.parts) if (!PART_IDS.includes(id)) throw new Error(app + ' names a part tools/parts.mjs does not have: ' + id);
	if (set.plugins !== true && set.plugins !== false && !(Array.isArray(set.plugins) && set.plugins.every(id => typeof id === 'string' && id)))
		throw new Error(app + ' names its plug-ins as true, false or a list of plug-in ids');
	return set;
}
