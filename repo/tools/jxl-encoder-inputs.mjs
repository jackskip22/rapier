// SPDX-License-Identifier: MIT
const ENCODERS = /\/(rapier|max|still|upload|capture|capture-complete|animation|format)(\.(worker|helper|groups\.worker))?\.mjs$/;
const DECODER = /(^|\/)(decode-[^/]*|brotli-dictionary[^/]*|decode-kernels-bytes)\.mjs$/;
export function encoderDecoderInputs(metafile) {
  const found = [];
  for (const [output, {inputs = {}}] of Object.entries(metafile.outputs ?? {})) {
    if (!ENCODERS.test(output)) continue;
    const decoders = Object.keys(inputs).filter(input => DECODER.test(input));
    if (decoders.length) found.push({output: output.split('/').pop(), inputs: decoders.map(input => input.split('/').pop())});
  }
  return found;
}
const CAPTURE = /\/capture(\.(worker|helper|groups\.worker))?\.mjs$/;
const COMPLETE = /\/capture-complete(\.(worker|helper|groups\.worker))?\.mjs$/;
const REBUILD = /(^|\/)(rebuild-kernels-bytes|photo-rebuild|photo-whole-rebuild)\.mjs$/, WHOLE_REBUILD = /(^|\/)photo-whole-rebuild\.mjs$/;
export function captureRebuildInputs(metafile) {
  const found = [];
  for (const [output, {inputs = {}}] of Object.entries(metafile.outputs ?? {})) {
    if (!CAPTURE.test(output) && !COMPLETE.test(output)) continue;
    const carried = Object.keys(inputs).filter(input => (CAPTURE.test(output) ? REBUILD : WHOLE_REBUILD).test(input));
    if (carried.length) found.push({output: output.split('/').pop(), inputs: carried.map(input => input.split('/').pop())});
  }
  return found;
}
if (import.meta.url === `file://${process.argv[1]}`) {
  const {readFileSync} = await import('node:fs');
  const metafile = JSON.parse(readFileSync(process.argv[2], 'utf8'));
  for (const {output, inputs} of [...encoderDecoderInputs(metafile), ...captureRebuildInputs(metafile)]) console.log(output, inputs.join(' '));
}
