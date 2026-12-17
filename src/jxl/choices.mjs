// SPDX-License-Identifier: AGPL-3.0-only
export const QUALITY = Object.freeze({high: 90, veryhigh: 95, lossless: 100});
export const qualityOf = value => Math.min(100, Math.max(1, Math.round(Number(value)) || QUALITY.high));
export const ADVANCED = Object.freeze({
	limits: Object.freeze([100e3, 250e3, 500e3, 1e6, 2e6]), limit: 500e3, limitRange: Object.freeze([1e3, 1e9]),
	sides: Object.freeze([0, 1920, 1280, 640])});
export const EFFORT = Object.freeze({min: 1, max: 9, start: 7});
export const STILL_EFFORT = Object.freeze({min: 1, max: 10, start: 7, long: 9, slow: 10});
export const SLOW_WORDS = 'A 12 MP photo can take 20 to 30 minutes, depending on your device.';
export const effortOf = (value, range = EFFORT) => Math.min(range.max, Math.max(range.min, Math.round(Number(value)) || range.start));
export const limitOf = words => {
	const text = String(words ?? '').trim().toLowerCase().replace(/,/g, '');
	if (!text) return 0;
	const match = /^(\d+(?:\.\d+)?|\.\d+)\s*(b|bytes?|k|kb|m|mb|g|gb)?$/.exec(text);
	if (!match) return null;
	const unit = {b: 1, byte: 1, bytes: 1, k: 1e3, kb: 1e3, m: 1e6, mb: 1e6, g: 1e9, gb: 1e9}[match[2] || 'kb'];
	const bytes = Math.round(Number(match[1]) * unit);
	return bytes >= ADVANCED.limitRange[0] && bytes <= ADVANCED.limitRange[1] ? bytes : null;
};
