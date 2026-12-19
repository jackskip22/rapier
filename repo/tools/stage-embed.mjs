// SPDX-License-Identifier: AGPL-3.0-only
import {mkdir, readFile, writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {dirname, join} from 'node:path';
import {VERSION} from '../version.mjs';
import {inlineParts, PART_DIRECTORY} from './parts.mjs';

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const EDITOR = 'rapier.html';
const READER = 'rapier-reader.html';

async function releaseRecord(receipt, profile, name, bytes) {
  const record = receipt.profiles?.[profile];
  if (receipt.release !== VERSION || record?.path !== name || record.bytes !== bytes.length ||
      record.sha256 !== sha256(bytes) || record.mode !== 'release' || record.packing !== 'zopfli') {
    throw new Error('refused: the build receipt does not describe this release ' + profile + ' profile; build the profiles, full last, before staging');
  }
  return record;
}

export async function prepareEmbeds({root, receipt, profiles = ['editor']}) {
  if (profiles[0] !== 'editor' || profiles.some(profile => !['editor', 'reader'].includes(profile)))
    throw new Error('refused: embeds are the full page with its parts inline, then the reader');
  const pages = [];
  for (const profile of profiles) {
    if (profile === 'reader') {
      const bytes = await readFile(join(root, READER));
      await releaseRecord(receipt, 'reader', READER, bytes);
      pages.push({profile, name: READER, bytes, sha256: sha256(bytes), current: 'embed/' + READER, derived: false});
      continue;
    }
    const page = await readFile(join(root, EDITOR));
    const record = await releaseRecord(receipt, 'full', EDITOR, page);
    if (receipt.profile !== 'full') throw new Error('refused: the build receipt does not describe this release full profile; build the profiles, full last, before staging');
    const parts = [];
    for (const part of record.parts || []) {
      const body = await readFile(join(root, PART_DIRECTORY, part.file));
      if (body.length !== part.bytes || createHash('sha384').update(body).digest('base64') !== part.sri)
        throw new Error('refused: ' + part.file + ' is not the part this page pins');
      parts.push({id: part.id, body: body.toString('utf8')});
    }
    const bytes = Buffer.from(inlineParts(page.toString('utf8'), parts));
    pages.push({profile: 'editor', name: EDITOR, bytes, sha256: sha256(bytes), current: 'embed/rapier.html', derived: true});
  }
  const files = new Map(pages.map(page => [page.current, page.bytes]));
  if (profiles.includes('reader')) {
    const built = await readFile(join(root, 'dist/plugins/rapier-plugins.json')).catch(() => null), packaged = await readFile(join(root, 'packages/rapier-embed/rapier-plugins.json')).catch(() => null);
    if (!built || !packaged || !built.equals(packaged)) throw new Error('refused: packages/rapier-embed/rapier-plugins.json is not the manifest of this reader build; build the reader as a release and commit the manifest it wrote');
    if (JSON.parse(built).release !== VERSION) throw new Error('refused: the reader\'s plug-in manifest is not this release\'s');
    files.set('embed/rapier-plugins.json', built);
  }
  const [first] = pages;
  return {
    current: first.current, bytes: first.bytes.length, sha256: first.sha256,
    pages: pages.map(({profile, current, bytes, sha256, derived}) => ({profile, current, bytes: bytes.length, sha256, derived})),
    async stage(out) {
      for (const [path, bytes] of files) {
        await mkdir(dirname(join(out, path)), {recursive: true});
        await writeFile(join(out, path), bytes);
      }
    },
  };
}
