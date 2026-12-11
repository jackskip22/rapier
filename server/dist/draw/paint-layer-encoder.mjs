// SPDX-License-Identifier: AGPL-3.0-only
import {admitPixels} from '../images/jxl/admit.mjs';
import {withArenaLease, withinCall} from '../images/jxl/call-scope.mjs';
import {effortJob} from '../images/jxl/effort-job.mjs';
import {encodeBands, WHOLE} from '../images/jxl/v7/bands.mjs';
import {recodeBand} from '../images/jxl/v7/band-recode.mjs';
import {drainPlain} from '../images/jxl/v7/drain.mjs';
import {kernelsReady} from '../images/jxl/v7/kernels-ready.mjs';
import {declared} from '../images/jxl/v7/primitives.mjs';

const settings = Object.freeze({quality: 100, effort: 2, colorSpace: 'srgb'});
const encodeBand = ({data, width, height}, hooks) =>
	drainPlain(effortJob(data, width, height, settings), hooks);

export async function encodePaintLayer({data, width, height}, signal) {
	try {
		admitPixels(data, width, height);
		const hooks = {signal: signal ?? new AbortController().signal};
		return await withinCall(() => withArenaLease(hooks.signal, async () => {
			await kernelsReady();
			if (width * height <= WHOLE) return encodeBand({data, width, height}, hooks);
			const read = (y, rows) => ({data: data.subarray(y * width * 4, (y + rows) * width * 4), width, height: rows});
			return encodeBands({width, height, read}, encodeBand,
				(band, header) => recodeBand(band, settings, header), drainPlain, hooks);
		}));
	} catch (error) { throw declared(error); }
}
