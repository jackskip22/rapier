// SPDX-License-Identifier: AGPL-3.0-only
import {readFile} from 'node:fs/promises';
import {resolve, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {assembleMath, readOwn} from './build-math.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const id = name => 'SPDXRef-' + name.replace(/[^A-Za-z0-9.-]/g, '-');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const refuse = message => { throw Object.assign(new Error(message), {code: 'compliance_stale'}); };
const text = value => typeof value === 'string' && value.trim().length > 0;
const digest = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const path = value => typeof value === 'string' && /^[A-Za-z0-9_-][A-Za-z0-9._/-]*$/.test(value) &&
  value.split('/').every(part => part && part !== '.' && part !== '..');
const size = value => Number.isSafeInteger(value) && value > 0;

function recordedInputs(resources) {
  if (!resources || typeof resources.version !== 'string' ||
      !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(resources.version) ||
      resources.bundle !== 'rapier-math-' + resources.version + '.js' || !path(resources.packageBundle) ||
      !size(resources.bytes) || !digest(resources.sha256) ||
      typeof resources.sha384 !== 'string' || !/^[A-Za-z0-9+/]{64}$/.test(resources.sha384) ||
      !Array.isArray(resources.sources) || !resources.sources.length ||
      !Array.isArray(resources.recipe) || !resources.recipe.length ||
      resources.adoption !== undefined && !Array.isArray(resources.adoption))
    refuse('The math resource receipt has no valid payload and source identity');
  const inputs = [...resources.sources, ...resources.recipe, ...(resources.adoption || [])];
  const files = new Set(), packageFiles = new Set();
  for (const input of inputs) {
    if (!input || !path(input.file) || !path(input.packageFile) || !size(input.bytes) || !digest(input.sha256) ||
        files.has(input.file) || packageFiles.has(input.packageFile))
      refuse('The math source receipt has an invalid or duplicate input identity');
    files.add(input.file); packageFiles.add(input.packageFile);
  }
  const font = resources.font;
  if (!font || !path(font.licenseFile) || !size(font.licenseBytes) || !digest(font.licenseSha256) ||
      !digest(font.sourceSha256) || !['name', 'version', 'license', 'licenseName', 'source', 'licenseSource', 'copyright'].every(key => text(font[key])) ||
      resources.license !== 'MIT AND ' + font.license ||
      !Array.isArray(resources.components) || !resources.components.length ||
      resources.components.some(item => !item || !['name', 'version', 'license', 'source'].every(key => text(item[key])) || !digest(item.sha256)) ||
      new Set(resources.components.map(item => item.name)).size !== resources.components.length ||
      resources.components.filter(item => item.name === font.name && item.version === font.version &&
        item.license === font.license && item.source === font.source && item.sha256 === font.sourceSha256).length !== 1)
    refuse('The math font identity differs from its component receipt');
  const fontRecord = resources.recipe.find(input => input.file === font.licenseFile);
  if (!fontRecord || fontRecord.bytes !== font.licenseBytes || fontRecord.sha256 !== font.licenseSha256)
    refuse('The math font license differs from its source receipt');
  if (!resources.recipe.some(input => input.file === 'math/LICENSE-MIT'))
    refuse('The math source receipt has no renderer license identity');
  return inputs;
}

async function mathLoaderPin(root) {
  const loader = await readFile(resolve(root, 'shell/plugin-loader.js'), 'utf8');
  const version = /\bMATH_VERSION = '([^']+)'/.exec(loader)?.[1];
  const block = /key: 'math',[\s\S]*?bytes: (\d+),[\s\S]*?sri: '([^']+)'[\s\S]*?url: '([^']+)'/.exec(loader);
  if (!version || !block) refuse('The math loader pin could not be located');
  return {version, url: block[3], bytes: Number(block[1]), sri: block[2]};
}

export async function mathComponents({root = ROOT, created = new Date().toISOString(), candidate = false} = {}) {
  const assembled = candidate ? await assembleMath({root}) : null;
  const receiptBytes = assembled ? Buffer.from(JSON.stringify(assembled.resources, null, 2) + '\n') :
    await readFile(resolve(root, 'shell/math-resources.json'));
  const resources = assembled?.resources || JSON.parse(receiptBytes.toString('utf8'));
  const inputs = recordedInputs(resources);
  const pin = candidate ? {url: 'NOASSERTION'} : await mathLoaderPin(root);
  const provenance = candidate ? null : JSON.parse(await readFile(resolve(root, 'shell/vendor/PROVENANCE.json'), 'utf8')).files[resources.bundle];
  if (!candidate && (provenance?.package !== 'rapier-math' || provenance.version !== resources.version ||
      provenance.license?.split(' (')[0] !== resources.license))
    refuse('The math payload identity differs from its vendor provenance');
  const bytes = assembled?.bytes || await readFile(resolve(root, 'shell/vendor', resources.bundle));
  const sha256 = hash(bytes);
  if ((!candidate && (bytes.length !== provenance?.bytes || sha256 !== provenance?.sha256)) || bytes.length !== resources.bytes || sha256 !== resources.sha256)
    refuse('The math payload differs from its source provenance');
  if ((!candidate && (pin.version !== resources.version || pin.bytes !== bytes.length || pin.sri !== resources.sha384)) || createHash('sha384').update(bytes).digest('base64') !== resources.sha384)
    refuse('The math payload differs from its loader pin');
  for (const input of candidate ? inputs : []) {
    const content = await readOwn(root, input.file);
    if (content.length !== input.bytes || hash(content) !== input.sha256) refuse('The math source differs from its build receipt: ' + input.file);
  }
  const fontLicense = await readFile(resolve(root, resources.font.licenseFile));
  if (fontLicense.length !== resources.font.licenseBytes || hash(fontLicense) !== resources.font.licenseSha256 || !bytes.includes(fontLicense.toString('utf8').trim()))
    refuse('The math payload is missing its complete font license');
  if (!resources.font.copyright || !fontLicense.includes(resources.font.copyright)) refuse('The math font copyright differs from its license');
  const ownLicenseBytes = await readFile(resolve(root, 'math/LICENSE-MIT'));
  const ownLicenseRecord = resources.recipe.find(input => input.file === 'math/LICENSE-MIT');
  if (ownLicenseBytes.length !== ownLicenseRecord.bytes || hash(ownLicenseBytes) !== ownLicenseRecord.sha256)
    refuse('The math renderer license differs from its source receipt');
  const ownLicense = ownLicenseBytes.toString('utf8');
  if (!bytes.includes(ownLicense.trim())) refuse('The math payload is missing its complete renderer license');
  const receipt = {file: 'math-resources.json', bytes: receiptBytes.length, sha256: hash(receiptBytes)};
  const sourceInfo = (candidate ? 'Verified current build inputs: ' : 'Original build inputs: ') +
    receipt.file + ' (SHA-256 ' + receipt.sha256 + ').' +
    (candidate ? '' : ' Current source is independent of this pinned payload.');
  const components = resources.components.map(item => ({copyright: resources.font.copyright,
    note: 'SVG outlines and OpenType MATH metrics; complete license in math-font-LICENSE.txt', ...item}));
  const licenses = [{licenseId: resources.font.license, name: resources.font.licenseName,
    extractedText: fontLicense.toString('utf8'), seeAlsos: [resources.font.licenseSource]}];
  const sbom = {
    spdxVersion: 'SPDX-2.3', dataLicense: 'CC0-1.0', SPDXID: 'SPDXRef-DOCUMENT', name: 'rapier-math-' + resources.version,
    documentNamespace: 'https://rapier.website/spdx/rapier-math-' + resources.version + '-' + sha256,
    creationInfo: {created, creators: ['Tool: rapier-math-components', 'Organization: rapier.website']},
    packages: [
      {name: 'rapier-math', SPDXID: id('rapier-math'), versionInfo: resources.version, downloadLocation: pin.url,
        filesAnalyzed: false, licenseConcluded: resources.license, licenseDeclared: resources.license,
        copyrightText: 'NOASSERTION', sourceInfo, checksums: [{algorithm: 'SHA256', checksumValue: sha256}]},
      ...components.map(item => ({name: item.name, SPDXID: id(item.name), versionInfo: item.version, downloadLocation: item.source,
        filesAnalyzed: false, licenseConcluded: item.license, licenseDeclared: item.license, copyrightText: item.copyright,
        checksums: [{algorithm: 'SHA256', checksumValue: item.sha256}], comment: item.note})),
    ],
    hasExtractedLicensingInfos: licenses,
    relationships: [{spdxElementId: 'SPDXRef-DOCUMENT', relationshipType: 'DESCRIBES', relatedSpdxElement: id('rapier-math')},
      ...components.map(item => ({spdxElementId: id('rapier-math'), relationshipType: 'CONTAINS', relatedSpdxElement: id(item.name)}))],
  };
  return {resources, receipt, components, licenses, sbom, bytes, modules: assembled?.modules, files: {
    'math-resources.json': receiptBytes.toString('utf8'),
    'math-components.json': JSON.stringify(sbom, null, 2) + '\n',
    'math-LICENSE.txt': ownLicense,
    'math-font-LICENSE.txt': fontLicense.toString('utf8'),
  }};
}
