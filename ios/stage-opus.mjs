#!/usr/bin/env node
// Stages the canonical Opus.html and third-party license notices (including Mediabunny 1.66.5 MPL-2.0)
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateOpusIntentsSwift } from '../../apps/opus-converter/ios-intents.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const defaultOpusDir = resolve(here, '..', '..', 'apps', 'opus-converter');

const sha256Hex = bytes => createHash('sha256').update(bytes).digest('hex');
const VERSION_RE = /^\d+\.\d+\.\d+$/;

export const OPUS_IOS_SCHEME = 'opus-app';
export const OPUS_IOS_ORIGIN = 'opus-app://localhost';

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

function replaceExactOnce(source, needle, replacement, label) {
  const idx = source.indexOf(needle);
  if (idx < 0) {
    throw new Error(`Could not adapt Opus.html for ${OPUS_IOS_ORIGIN}: missing ${label}`);
  }
  if (source.indexOf(needle, idx + needle.length) >= 0) {
    throw new Error(`Ambiguous Opus.html anchor while adapting ${label}`);
  }
  return source.slice(0, idx) + replacement + source.slice(idx + needle.length);
}

export function stripExternalStoreAndPurchaseMarkup(htmlText) {
  return String(htmlText)
    .replace(/<p\b[^>]*\bid="family-line"[^>]*>[\s\S]*?<\/p>/g, '<p class="sheet-note" id="family-line" hidden></p>')
    .replace(/<a\b[^>]*\bid="about-coffee"[^>]*>[\s\S]*?<\/a>/g, '<a id="about-coffee" hidden></a>')
    .replace(
      /<p\b[^>]*\bid="about-pro"[^>]*>[\s\S]*?<\/p>/g,
      '<p id="about-pro">Opus Converter is free. Conversion happens locally. Saved or shared media goes only to the destination you choose.</p>'
    )
    .replace(
      /<p\b[^>]*\bid="about-diagnostics"[^>]*>[\s\S]*?<\/p>/g,
      '<p id="about-diagnostics">Nothing is uploaded automatically.</p>'
    )
    .replace(
      /<p>The Android host also uses AndroidX[\s\S]*?<\/p>\s*<details><summary>AndroidX and Kotlin[^<]*<\/summary>[\s\S]*?<\/details>/gi,
      ''
    )
    .replace(
      /\/\*\s*BEGIN GENERATED ABOUT APPS\s*\*\/[\s\S]*?\/\*\s*END GENERATED ABOUT APPS\s*\*\//g,
      'const ABOUT_APPS = null;'
    );
}

export function adaptOpusHtmlForScheme(htmlText) {
  if (htmlText.includes("const IOS_LOOPBACK_INPUT = /^opus-app:\\/\\/localhost\\/imports\\/[0-9a-f]{32}\\/media$/;")
    && !htmlText.includes("bytesBase64")) {
    return stripExternalStoreAndPurchaseMarkup(htmlText);
  }

  let out = stripExternalStoreAndPurchaseMarkup(htmlText);

  out = replaceExactOnce(
    out,
    'connect-src https://appassets.androidplatform.net http://127.0.0.1:* blob:',
    'connect-src opus-app: blob:',
    'meta CSP connect-src'
  );

  out = replaceExactOnce(
    out,
    [
      "  const IOS_LOOPBACK_INPUT = /^http:\\/\\/127\\.0\\.0\\.1:\\d+\\/imports\\/[0-9a-f]{32}\\/media$/;",
      "  function isNativeSourceFile(file) {",
      "    if (!file || typeof file.nativeUrl !== 'string') return false;",
      "    if (NATIVE_INPUT.test(file.nativeUrl)) return true;",
      "    if (file.iosLoopback !== true) return false;",
      "    const workerOrigin = typeof self !== 'undefined' && typeof self.origin === 'string' ? self.origin : '';",
      "    return /^http:\\/\\/127\\.0\\.0\\.1:\\d+$/.test(workerOrigin)",
      "      && file.nativeUrl.startsWith(workerOrigin + '/imports/')",
      "      && IOS_LOOPBACK_INPUT.test(file.nativeUrl);",
      "  }",
    ].join('\n'),
    [
      "  const IOS_LOOPBACK_INPUT = /^opus-app:\\/\\/localhost\\/imports\\/[0-9a-f]{32}\\/media$/;",
      "  function isNativeSourceFile(file) {",
      "    if (!file || typeof file.nativeUrl !== 'string') return false;",
      "    if (NATIVE_INPUT.test(file.nativeUrl)) return true;",
      "    if (file.iosLoopback !== true) return false;",
      "    const workerOrigin = (typeof self !== 'undefined' && typeof self.origin === 'string' && self.origin !== 'null')",
      "      ? self.origin",
      "      : (/^blob:(opus-app:\\/\\/localhost)\\//.exec(String(typeof self !== 'undefined' && self.location?.href || ''))?.[1] || '');",
      "    return workerOrigin === 'opus-app://localhost'",
      "      && file.nativeUrl.startsWith(workerOrigin + '/imports/')",
      "      && IOS_LOOPBACK_INPUT.test(file.nativeUrl);",
      "  }",
    ].join('\n'),
    'worker IOS_LOOPBACK_INPUT check'
  );

  out = replaceExactOnce(
    out,
    "  const iosOriginOk = /^http:\\/\\/127\\.0\\.0\\.1:\\d+$/.test(String(location.origin || '')) || globalThis.__OPUS_NATIVE_SWITCH === true;",
    "  const iosOriginOk = String(location.origin || '') === 'opus-app://localhost' || /^opus-app:\\/\\/localhost\\//.test(String(location.href || '')) || globalThis.__OPUS_NATIVE_SWITCH === true;",
    'platform iosOriginOk'
  );

  out = replaceExactOnce(
    out,
    "      const hostOrigin = String(location.origin || '');",
    "      const hostOrigin = (String(location.origin || '') && String(location.origin || '') !== 'null') ? String(location.origin) : (/^(opus-app:\\/\\/localhost)\\//.exec(String(location.href || ''))?.[1] || '');",
    'iosAcceptFiles hostOrigin'
  );

  out = replaceExactOnce(
    out,
    [
      "          if (stream.writeUrl && typeof fetch === 'function' && /^http:\\/\\/127\\.0\\.0\\.1:\\d+\\/outputs\\//.test(stream.writeUrl)) {",
      "            const headers = { 'Content-Type': 'application/octet-stream' };",
      "            if (iosCapabilityToken) headers['X-Opus-Token'] = iosCapabilityToken;",
      "            const resp = await fetch(`${stream.writeUrl}?offset=${position}`, {",
      "              method: 'POST', credentials: 'omit', cache: 'no-store', headers, body: buffer,",
      "            });",
      "            if (!resp.ok) {",
      "              const errBody = await resp.json().catch(() => null);",
      "              throw failure(errBody?.message || 'Opus Converter could not write the converted audio.');",
      "            }",
      "            result = await resp.json();",
      "          } else {",
      "            const bytes = new Uint8Array(buffer);",
      "            let binary = '';",
      "            for (let i = 0; i < bytes.length; i += 8192) {",
      "              binary += String.fromCharCode(...bytes.subarray(i, i + 8192));",
      "            }",
      "            const encoded = typeof btoa === 'function' ? btoa(binary) : Buffer.from(bytes).toString('base64');",
      "            result = await iosCall('files.chunk', { token: stream.token, offset: position, bytesBase64: encoded }, 30000);",
      "          }",
    ].join('\n'),
    [
      "          if (!stream.writeUrl || typeof fetch !== 'function' || !/^opus-app:\\/\\/localhost\\/outputs\\/[0-9a-f]{32}\\/chunk$/.test(stream.writeUrl)) {",
      "            throw failure('Opus Converter could not write the converted audio.');",
      "          }",
      "          const headers = { 'Content-Type': 'application/octet-stream' };",
      "          if (iosCapabilityToken) headers['X-Opus-Token'] = iosCapabilityToken;",
      "          const resp = await fetch(`${stream.writeUrl}?offset=${position}`, {",
      "            method: 'POST', credentials: 'omit', cache: 'no-store', headers, body: buffer,",
      "          });",
      "          if (!resp.ok) {",
      "            const errBody = await resp.json().catch(() => null);",
      "            throw failure(errBody?.message || 'Opus Converter could not write the converted audio.');",
      "          }",
      "          result = await resp.json();",
    ].join('\n'),
    'iosCreateOutput stream.write'
  );

  out = replaceExactOnce(
    out,
    [
      "  platform.onArtwork?.(async detail => {",
      "    if (!detail || !state.metadata || state.phase === 'converting') return;",
      "    if (typeof detail.bytesBase64 === 'string' && detail.bytesBase64) {",
      "      const bin = atob(detail.bytesBase64);",
      "      const bytes = new Uint8Array(bin.length);",
      "      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);",
      "      const file = new File([bytes], String(detail.name || 'cover.png'), { type: String(detail.mime || 'image/png') });",
      "      await changeArtwork(file);",
      "      notifyControls();",
      "    }",
      "  });",
    ].join('\n'),
    [
      "  platform.onArtwork?.(async detail => {",
      "    if (!detail || !state.metadata || state.phase === 'converting') return;",
      "    if (typeof detail.artworkUrl === 'string' && /^opus-app:\\/\\/localhost\\/artwork\\/[0-9a-f]{32}$/.test(detail.artworkUrl)) {",
      "      const resp = await fetch(detail.artworkUrl, { credentials: 'omit', cache: 'no-store' });",
      "      if (!resp.ok) return;",
      "      const buf = await resp.arrayBuffer();",
      "      const file = new File([buf], String(detail.name || 'cover.png'), { type: String(detail.mime || 'image/png') });",
      "      await changeArtwork(file);",
      "      notifyControls();",
      "    }",
      "  });",
    ].join('\n'),
    'platform.onArtwork raw fetch'
  );

  return out;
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
  const rawSection = htmlText
    .slice(noticesStart, noticesEnd)
    .replace(/<p>The Android host also uses AndroidX[\s\S]*?<\/p>/gi, '')
    .replace(/<details><summary>AndroidX and Kotlin[^<]*<\/summary>[\s\S]*?<\/details>/gi, '');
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
  const rawHtmlText = readFileSync(htmlPath, 'utf8');
  const pageVersion = extractOpusVersion(rawHtmlText);
  const marketingVersion = versionOverride || pageVersion;
  if (!VERSION_RE.test(marketingVersion)) {
    throw new Error('Invalid marketing version: ' + marketingVersion);
  }
  const resolvedBuild = buildNumber ? Number(buildNumber) : computeVersionCode(marketingVersion);
  if (!Number.isSafeInteger(resolvedBuild) || resolvedBuild < 1) {
    throw new Error('Invalid build number: ' + buildNumber);
  }

  const generatedIntentsPath = join(iosDir, 'OpusConverter', 'Generated', 'OpusIntents.swift');
  const expectedIntents = generateOpusIntentsSwift();
  if (!existsSync(generatedIntentsPath) || readFileSync(generatedIntentsPath, 'utf8') !== expectedIntents) {
    throw new Error('Stale or missing OpusIntents.swift at ' + generatedIntentsPath + ' (run node apps/opus-converter/ios-intents.mjs)');
  }

  const { mplText, plainNotices } = extractNoticesFromOpusHtml(rawHtmlText);
  const adaptedHtmlBytes = Buffer.from(adaptOpusHtmlForScheme(rawHtmlText), 'utf8');

  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });

  writeFileSync(join(outDir, 'Opus.html'), adaptedHtmlBytes);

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
      bytes: adaptedHtmlBytes.length,
      sha256: sha256Hex(adaptedHtmlBytes),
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
  copyFileSync(resolve(here, '..', '..', 'apps', 'media-apps', 'tests', 'places.json'), join(here, 'OpusConverterTests', 'places.json'));
  console.log(
    `stage-opus: staged Opus.html (${result.manifest.html.bytes} B), ` +
    `${result.manifest.notices.length} license files -> ${result.outDir} ` +
    `(v${result.manifest.marketingVersion} build ${result.manifest.buildNumber})`
  );
}
