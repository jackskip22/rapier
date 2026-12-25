// SPDX-License-Identifier: AGPL-3.0-only
export const WATERCOLOR_FIRST = Object.freeze(['ultramarine', 'sap-green', 'dioxazine-violet', 'pyrrol-scarlet', 'phthalo-turquoise']);
export const WATERCOLOR_BRUSH_FIRST = Object.freeze(['water/round', 'water/rigger', 'water/filbert', 'water/mop', 'water/spatter']);
const firstThenRest = (first, rows) => [...first.map(id => rows.find(row => row.id === id)).filter(Boolean),
	...rows.filter(row => !first.includes(row.id))];
export const watercolorOrdered = rows => firstThenRest(WATERCOLOR_FIRST, rows);
export const watercolorBrushesOrdered = rows => firstThenRest(WATERCOLOR_BRUSH_FIRST, rows);

const FIRST_TWELVE = Object.freeze({colors: 12, brushes: 6});
export const WATERCOLOR_CARRIED = Object.freeze({ios: FIRST_TWELVE, linux: FIRST_TWELVE});
export const watercolorCarriedColors = (pigments, host) => new Set(watercolorOrdered(pigments).slice(0, WATERCOLOR_CARRIED[host].colors).map(row => row.id));
export const watercolorCarriedBrushes = (brushes, host) => new Set(watercolorBrushesOrdered(brushes).slice(0, WATERCOLOR_CARRIED[host].brushes).map(row => row.id));

export const APPS_WATERCOLOR_FREE = Object.freeze({colors: 7, brushes: 5});
export const WATERCOLOR_FREE = Object.freeze({
	rapier: APPS_WATERCOLOR_FREE,
	watercolor: APPS_WATERCOLOR_FREE,
	web: WATERCOLOR_CARRIED.ios,
	ios: WATERCOLOR_CARRIED.ios,
});
export const watercolorFreeTier = environment =>
	environment?.id === 'ios' && environment?.app === 'watercolor' ? 'ios'
		: environment?.id === 'web' ? 'web'
		: environment?.app === 'watercolor' ? 'watercolor'
		: 'rapier';
export const watercolorFreeCounts = (app = 'rapier') =>
	globalThis.RapierProducts?.WATERCOLOR_FREE?.[app] || WATERCOLOR_FREE[app];
export const watercolorFreeColors = (pigments, app = 'rapier') => new Set(watercolorOrdered(pigments).slice(0, watercolorFreeCounts(app).colors).map(row => row.id));
export const watercolorFreeBrushes = (brushes, app = 'rapier') => new Set(watercolorBrushesOrdered(brushes).slice(0, watercolorFreeCounts(app).brushes).map(row => row.id));
