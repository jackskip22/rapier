// SPDX-License-Identifier: AGPL-3.0-only
import {readdir, stat} from 'node:fs/promises';
import {join} from 'node:path';

export const GALLERY_PATHS = Object.freeze(['elements/', 'templates/', 'lettersets/', 'letters/']);
export const CDN_PATHS = Object.freeze([
  'plugins/', 'parts/', 'embed/', 'math/', 'flowchart/', 'pdf/', 'pdfjs-dist-', 'docx/', 'runtime/', 'assets/',
]);
export const CDN_LIMIT_BYTES = 50_000_000;
export const CDN_WARN_BYTES = 45 * 1024 * 1024;
export const CDN_PATHS_FILE = 'cdn-paths.txt';
export const GALLERY_PATHS_FILE = 'cdn-gallery-paths.txt';
const listed = paths => () => paths.join('\n') + '\n';
export const cdnPathsText = listed(CDN_PATHS);
export const CDN_TAGS = Object.freeze([
  Object.freeze({prefix: 'cdn-', file: CDN_PATHS_FILE, paths: CDN_PATHS, text: cdnPathsText}),
  Object.freeze({prefix: 'cdn-g-', file: GALLERY_PATHS_FILE, paths: GALLERY_PATHS, text: listed(GALLERY_PATHS)}),
]);
export const tagOf = path => CDN_TAGS.find(tag => tag.paths.some(prefix => path.startsWith(prefix))) ?? null;
export const inCdnTree = path => tagOf(path) !== null;

export async function cdnBudget(directory, paths = CDN_PATHS) {
  const folders = new Map(), files = [];
  const walk = async (dir, rel) => {
    for (const entry of await readdir(dir, {withFileTypes: true})) {
      if (entry.name === '.git') continue;
      const path = rel + entry.name;
      if (entry.isDirectory()) await walk(join(dir, entry.name), path + '/');
      else if (paths.some(prefix => path.startsWith(prefix))) {
        const size = (await stat(join(dir, entry.name))).size, top = path.includes('/') ? path.slice(0, path.indexOf('/')) : path;
        folders.set(top, (folders.get(top) || 0) + size);
        files.push({path, size});
      }
    }
  };
  await walk(directory, '');
  const bytes = [...folders.values()].reduce((sum, size) => sum + size, 0);
  return {bytes, folders: Object.fromEntries([...folders].sort((a, b) => b[1] - a[1])), files};
}

export function refuseOverBudget(budget, tag = '') {
  const folders = Object.entries(budget.folders).map(([name, size]) => name + ' ' + (size / 1048576).toFixed(2) + ' MiB').join(', ');
  if (budget.bytes > CDN_LIMIT_BYTES)
    throw new Error('refused: the CDN tag ' + (tag ? tag + ' ' : '') + 'would hold ' + budget.bytes + ' bytes, over jsDelivr\'s ' + CDN_LIMIT_BYTES + ': ' + folders);
  if (budget.bytes > CDN_WARN_BYTES)
    console.warn('warning: the CDN tag ' + (tag ? tag + ' ' : '') + 'holds ' + (budget.bytes / 1048576).toFixed(2) + ' MiB, past ' + (CDN_WARN_BYTES / 1048576) + ' MiB of jsDelivr\'s 50 MB: plan another tag. ' + folders);
}
