// SPDX-License-Identifier: AGPL-3.0-only

export const ENCODER = /^(rapier|max|upload|capture|capture-complete|animation|format)(\.(edge-light|workerd))?$/;
const DECODER = /(^|\/)(decode-[\w-]+|brotli-dictionary(-native)?|v7\/decode|v7\/decode-limits)\.mjs$/;

export function refuseDecoder(name, inputs) {
  if (!ENCODER.test(name)) return;
  const held = inputs.filter(input => DECODER.test(input));
  if (held.length) throw new Error(name + '.mjs is an encoder and holds the decoder: ' + held.map(input => input.replace(/.*images\/jxl\//, '')).join(', '));
}

const HEADER_READER = /(^|\/)decode-(header|bits|tables|entropy)\.mjs$/;
const RECONSTRUCTION = /(^|\/)(jpeg-reconstruction|jpeg|v7\/jpeg|v7\/verify-own|brotli|brotli-dictionary(-native)?)\.mjs$/;
export function refuseBrowserVerifyDecoder(name, inputs) {
  if (name !== 'verify' && !/^resumable(\.|$)/.test(name)) return;
  const held = inputs.filter(input => DECODER.test(input) && !HEADER_READER.test(input) || RECONSTRUCTION.test(input));
  if (held.length) throw new Error(name + '.mjs requires a configured decoder but holds one: ' + held.map(input => input.replace(/.*images\/jxl\//, '')).join(', '));
}

export function refuseSecondAnsWriter(name, modules) {
  const writers = modules.filter(module => module.exports.some(item => /^ansFlush/.test(item)));
  if (writers.length > 1) throw new Error(name + '.mjs holds two ANS writers: ' + writers.map(module => module.name).join(', '));
}

const RANS_STEP = /\(state >>> 20\) >= /;
export function refuseSecondRans(name, sources) {
  const copies = sources.filter(([path, text]) => !/(^|\/)ans-core\.mjs$/.test(path) && !/(^|\/)decode-[\w-]+\.mjs$/.test(path) && RANS_STEP.test(text));
  if (copies.length) throw new Error(name + '.mjs holds a second rANS encoder: ' + copies.map(([path]) => path.replace(/.*images\/jxl\//, '')).join(', '));
}

const BUTTERAUGLI = /(^|\/)(gpu-ba|gpu-search\/aq|(gpu-)?butteraugli|butteraugli-(arithmetic|kernels-bytes))\.mjs$/;
export function refuseSecondScorer(name, inputs, kernels = []) {
  const held = [...inputs.filter(input => BUTTERAUGLI.test(input)).map(input => input.replace(/.*images\/jxl\//, '')), ...kernels.filter(item => /^baMetric/.test(item))];
  if (held.length) throw new Error(name + '.mjs searches with SSIMULACRA 2 and holds Butteraugli: ' + held.join(', '));
}

const BUTTERAUGLI_KEY = /\.butteraugli(?![\w$])|\bbutteraugli\s*:|"photo-measure:butteraugli"/;
export function refuseEncoderButteraugliText(name, text) {
  if (!ENCODER.test(name)) return;
  const hit = BUTTERAUGLI_KEY.exec(text);
  if (hit) throw new Error(name + '.mjs is an encoder and holds Butteraugli: ' + hit[0]);
}

export function refusePageGlobals(name, text) {
  if (!/^rapier(\.|$)/.test(name) || process.env.JXL_TEACH === '1') return;
  const globals = [...new Set(text.match(/__RAPIER_JXL_[A-Z0-9_]+/g) ?? [])];
  if (globals.length) throw new Error(name + '.mjs reads page globals a published build must not: ' + globals.join(', '));
}

export const FORMAT_FREE = /^(rapier|max|upload|capture|capture-complete|animation|format|still|jpeg|verify|resumable|capture-complete\.groups)(\.(worker|helper|edge-light|workerd|node))?$/;
const OTHER_ENCODE = /\b(?:toBlob|convertToBlob)\s*\([^;]{0,160}?image\/(?:webp|avif)/;
const WEBP_KEY = /\.webp(?![\w$])|(?<![\w$.])webp\s*:|[{,]\s*webp\s*[,}]/g;
export const WEBP_NAME = /[a-z0-9_$]Webp|(?<![\w$.\/-])webp[A-Z_][\w$]*|\bWEBP_[A-Z]/g;
export function refuseOtherFormat(name, text) {
  if (!FORMAT_FREE.test(name)) return;
  const encodes = OTHER_ENCODE.exec(text);
  if (encodes) throw new Error(name + '.mjs encodes another format: ' + encodes[0].slice(0, 80));
  const taken = [...text.matchAll(WEBP_KEY), ...text.matchAll(WEBP_NAME)];
  if (taken.length) throw new Error(name + '.mjs takes a webp fidelity: ' + taken.map(({index}) => text.slice(Math.max(0, index - 30), index + 20)).join(' | '));
}
