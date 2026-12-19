// SPDX-License-Identifier: AGPL-3.0-only
import {createRequire} from 'node:module';
import {mkdirSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
const {chromium} = createRequire(import.meta.url)('playwright');
export const PICTURES = fileURLToPath(new URL('../../handover/returns/jobs/uf1/', import.meta.url));

export async function shoot(name, open, {width = 640, height = 520, dir = PICTURES} = {}) {
  mkdirSync(dir, {recursive: true});
  const browser = await chromium.launch({executablePath: process.env.CHROMIUM || undefined}), files = [];
  try {
    for (const scheme of ['light', 'dark']) {
      const page = await browser.newPage({viewport: {width, height}, colorScheme: scheme, deviceScaleFactor: 1});
      await open(page, scheme);
      const file = dir + name + '-' + scheme + '.png';
      await page.screenshot({path: file});
      files.push(file);
      await page.close();
    }
  } finally { await browser.close(); }
  return files;
}
