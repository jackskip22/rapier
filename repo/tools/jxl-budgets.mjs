// SPDX-License-Identifier: AGPL-3.0-only
export const MODULES = Object.freeze(['animation', 'capture', 'captureComplete', 'captureCompleteQueued', 'captureQueued', 'cli',
  'decode', 'decodeNode', 'format', 'hdr', 'jpeg', 'jpegNode', 'max', 'maxQueued', 'metadata', 'metadataNode', 'polyfill', 'serve', 'serveNode', 'rapier', 'rapierQueued', 'upload', 'uploadQueued', 'verify']);

export function reportSizes(modules) {
  const missing = MODULES.filter(name => !Number.isFinite(modules[name]));
  if (missing.length) throw new Error('refused: no measured size for ' + missing.join(', '));
  return MODULES.map(name => `${name.padEnd(22)} gzip ${modules[name].toLocaleString('en-US')}`).join('\n');
}

