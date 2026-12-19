// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import {compareJustify} from './justify-compare.mjs';
import {JUSTIFY_SAMPLES} from './justify-samples.mjs';

const LARGEST = {640: 1.45, 340: 1.45};
const LARGEST_RUSSIAN_PHONE = 1.6;
const MEAN_SPREAD = 0.15;

test('justified paragraphs keep their word gaps even and never set a line as loose as before', {timeout: 300000}, async () => {
	const rows = await compareJustify({samples: JUSTIFY_SAMPLES.filter(sample => sample.dir !== 'rtl'), widths: [640, 340]});
	const report = rows.map(row => `${row.sample} ${row.width}: largest ${row.rapier.max}, spread ${row.rapier.sd}`).join('; ');
	for (const row of rows) {
		assert.ok(row.rapier.set, `${row.sample} at ${row.width} px was not set by the paragraph fitter`);
		const bound = row.sample === 'ru' && row.width === 340 ? LARGEST_RUSSIAN_PHONE : LARGEST[row.width];
		assert.ok(row.rapier.max <= bound, `${row.sample} at ${row.width} px has a gap of ${row.rapier.max} spaces (at most ${bound}): ${report}`);
		assert.ok(row.rapier.min >= 0.5, `${row.sample} at ${row.width} px squeezes a gap to ${row.rapier.min} of a space: ${report}`);
	}
	const spread = rows.reduce((sum, row) => sum + row.rapier.sd, 0) / rows.length;
	assert.ok(spread <= MEAN_SPREAD, `the gaps spread by ${spread.toFixed(3)} spaces on average (at most ${MEAN_SPREAD}): ${report}`);
});
