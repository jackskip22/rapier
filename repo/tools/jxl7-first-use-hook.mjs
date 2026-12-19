// SPDX-License-Identifier: AGPL-3.0-only
import {registerHooks} from 'node:module';
import {appendFileSync} from 'node:fs';
import {relative, sep} from 'node:path';
import {fileURLToPath} from 'node:url';

const root = process.env.JXL7_FIRST_USE_DIST, log = process.env.JXL7_FIRST_USE_LOG;
if (root && log) registerHooks({load(url, context, next) {
  if (url.startsWith('file:')) {
    const file = relative(root, fileURLToPath(url));
    if (!file.startsWith('..' + sep) && file !== '..') appendFileSync(log, file.split(sep).join('/') + '\n');
  }
  return next(url, context);
}});
