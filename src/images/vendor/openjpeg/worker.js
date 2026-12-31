// SPDX-License-Identifier: AGPL-3.0-only
// The worker's side of the JPEG 2000 part, after openjpeg.js: one file in, decode.c's answer out.
async function rapierJp2Run(module, bytes, limit) {
	const from = module._malloc(bytes.length);
	if (!from) return {status: 3};
	module.HEAPU8.set(bytes, from);
	const at = module._decode(from, bytes.length, limit) >> 2;
	const [status, width, height, bits, gray, samples, profile, length] = module.HEAP32.subarray(at, at + 8);
	if (status) return {status};
	const copy = (start, n) => module.HEAPU8.slice(start >>> 0, (start >>> 0) + n);
	return {status, width, height, bits, gray: !!gray, data: copy(samples, width * height * 4 * bits / 8), ...length && {icc: copy(profile, length)}};
}
if (typeof WorkerGlobalScope === 'function') onmessage = async ({data: {bytes, limit}}) => {
	const answer = await rapierJp2Run(await RapierOpenJpeg(), bytes, limit);
	postMessage(answer, [answer.data?.buffer, answer.icc?.buffer].filter(Boolean));
};
