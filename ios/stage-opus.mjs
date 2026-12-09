#!/usr/bin/env node
// Stages the canonical Opus.html and third-party license notices (including Mediabunny 1.66.5 MPL-2.0)
// into repo/ios-opus/OpusConverter/WebBundle, updates build-version.xcconfig from Opus.html's version meta tag,
// checks that Generated/OpusIntents.swift matches the control registry, and stages Assets.xcassets/AppIcon.appiconset.
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateOpusIntentsSwift } from '../../apps/opus-converter/ios-intents.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const defaultOpusDir = resolve(here, '..', '..', 'apps', 'opus-converter');

const sha256Hex = bytes => createHash('sha256').update(bytes).digest('hex');
const VERSION_RE = /^\d+\.\d+\.\d+$/;

export function extractOpusVersion(htmlText) {
  const match = /<meta\s+name="opus-version"\s+content="([^"]+)"\s*\/?>/i.exec(htmlText);
  if (!match || !VERSION_RE.test(match[1])) {
    throw new Error('Could not read a valid x.y.z version from <meta name="opus-version"> in Opus.html');
  }
  return match[1];
}

export function computeVersionCode(version) {
  const [major, minor, patch] = version.split('.').map(Number);
  return major * 1_000_000 + minor * 1_000 + patch;
}

function decodeHtmlEntities(text) {
  return text
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

export function extractNoticesFromOpusHtml(htmlText) {
  const mplMatch = /<summary>MediaBunny[^<]*MPL 2\.0<\/summary><div[^>]*>([\s\S]*?)<\/div><\/details>/i.exec(htmlText);
  if (!mplMatch) {
    throw new Error('Could not locate embedded MediaBunny MPL 2.0 text in Opus.html');
  }
  const mplText = decodeHtmlEntities(mplMatch[1]).trim() + '\n';
  if (!mplText.includes('Mozilla Public License Version 2.0')) {
    throw new Error('Extracted MPL-2.0 text is incomplete');
  }

  const noticesStart = htmlText.indexOf('<div id="third-party-notices">');
  const noticesEnd = htmlText.indexOf('</div></div></aside>', noticesStart);
  if (noticesStart < 0 || noticesEnd < 0) {
    throw new Error('Could not locate #third-party-notices section in Opus.html');
  }
  const rawSection = htmlText.slice(noticesStart, noticesEnd);
  const plainNotices = decodeHtmlEntities(
    rawSection
      .replace(/<summary>([\s\S]*?)<\/summary>/gi, '\n\n=== $1 ===\n\n')
      .replace(/<\/p>/gi, '\n\n')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<[^>]+>/g, '')
  )
    .replace(/\n{3,}/g, '\n\n')
    .trim() + '\n';

  return { mplText, plainNotices };
}

export function stageAppIconCatalog(iosDir, { required = false } = {}) {
  // The App Icon is his Icon Composer bundle (OpusConverter/OpusAppIcon.icon, project.yml), compiled by actool. The old
  // AppIcon-1024.png catalog is removed so it never ships beside it.
  rmSync(join(iosDir, 'OpusConverter', 'Assets.xcassets'), { recursive: true, force: true });
  const icon = join(iosDir, 'OpusConverter', 'OpusAppIcon.icon', 'icon.json');
  const staged = existsSync(icon);
  if (staged) JSON.parse(readFileSync(icon, 'utf8'));
  else if (required) throw new Error('A release needs the app icon at ios-opus/OpusConverter/OpusAppIcon.icon');
  return staged;
}

export function stageOpusWeb({
  opusDir = defaultOpusDir,
  iosDir = here,
  outDir = join(iosDir, 'OpusConverter', 'WebBundle'),
  versionOverride = null,
  buildNumber = null,
  release = false,
} = {}) {
  const htmlPath = join(opusDir, 'Opus.html');
  if (!existsSync(htmlPath)) {
    throw new Error('Missing canonical Opus.html at ' + htmlPath);
  }
  const htmlBytes = readFileSync(htmlPath);
  const htmlText = htmlBytes.toString('utf8');
  const pageVersion = extractOpusVersion(htmlText);
  const marketingVersion = versionOverride || pageVersion;
  if (!VERSION_RE.test(marketingVersion)) {
    throw new Error('Invalid marketing version: ' + marketingVersion);
  }
  const resolvedBuild = buildNumber ? Number(buildNumber) : computeVersionCode(marketingVersion);
  if (!Number.isSafeInteger(resolvedBuild) || resolvedBuild < 1) {
    throw new Error('Invalid build number: ' + buildNumber);
  }

  // Enforce App Intents freshness whenever staging runs
  const generatedIntentsPath = join(iosDir, 'OpusConverter', 'Generated', 'OpusIntents.swift');
  const expectedIntents = generateOpusIntentsSwift();
  if (!existsSync(generatedIntentsPath) || readFileSync(generatedIntentsPath, 'utf8') !== expectedIntents) {
    throw new Error('Stale or missing OpusIntents.swift at ' + generatedIntentsPath + ' (run node apps/opus-converter/ios-intents.mjs)');
  }

  const { mplText, plainNotices } = extractNoticesFromOpusHtml(htmlText);

  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });

  copyFileSync(htmlPath, join(outDir, 'Opus.html'));

  const notices = [];
  const writeNotice = (fileName, bytes) => {
    writeFileSync(join(outDir, fileName), bytes);
    notices.push({
      file: fileName,
      bytes: bytes.length,
      sha256: sha256Hex(bytes),
    });
  };

  writeNotice('MPL-2.0.txt', Buffer.from(mplText, 'utf8'));
  writeNotice('THIRD_PARTY_NOTICES.txt', Buffer.from(plainNotices, 'utf8'));

  const appLicensePath = join(opusDir, 'LICENSE');
  if (existsSync(appLicensePath)) {
    const licBytes = readFileSync(appLicensePath);
    writeNotice('LICENSE', licBytes);
  }

  const manifest = {
    app: 'opus-converter',
    bundleId: 'app.opusconverter',
    version: pageVersion,
    marketingVersion,
    buildNumber: resolvedBuild,
    mediabunnyVersion: '1.66.5',
    mediabunnyLicense: 'MPL-2.0',
    html: {
      file: 'Opus.html',
      bytes: htmlBytes.length,
      sha256: sha256Hex(htmlBytes),
    },
    notices,
  };
  writeFileSync(join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');

  const xcconfig = [
    '// Generated by repo/ios-opus/stage-opus.mjs from apps/opus-converter/Opus.html.',
    `RAPIER_MARKETING_VERSION = ${marketingVersion}`,
    `RAPIER_BUILD_NUMBER = ${resolvedBuild}`,
    '',
  ].join('\n');
  writeFileSync(join(iosDir, 'build-version.xcconfig'), xcconfig, 'utf8');

  const appIconStaged = stageAppIconCatalog(iosDir, { required: release });
  return { manifest, outDir, appIconStaged };
}

function parseArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--opus-dir') opts.opusDir = resolve(argv[++i]);
    else if (arg === '--out') opts.outDir = resolve(argv[++i]);
    else if (arg === '--version') opts.versionOverride = argv[++i];
    else if (arg === '--build-number') opts.buildNumber = argv[++i];
    else if (arg === '--release') opts.release = true;
    else throw new Error('Unknown argument: ' + arg);
  }
  return opts;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = stageOpusWeb(parseArgs(process.argv.slice(2)));
  console.log(
    `stage-opus: staged Opus.html (${result.manifest.html.bytes} B), ` +
    `${result.manifest.notices.length} license files -> ${result.outDir} ` +
    `(v${result.manifest.marketingVersion} build ${result.manifest.buildNumber})`
  );
}
