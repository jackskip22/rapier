import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

function walkSwift(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return walkSwift(full);
    return entry.name.endsWith('.swift') ? [full] : [];
  });
}

function stripStringsAndComments(source) {
  let out = '';
  let i = 0;
  const n = source.length;
  while (i < n) {
    if (source[i] === '/' && source[i + 1] === '/') {
      while (i < n && source[i] !== '\n') i += 1;
      continue;
    }
    if (source[i] === '/' && source[i + 1] === '*') {
      i += 2;
      while (i < n && !(source[i] === '*' && source[i + 1] === '/')) {
        if (source[i] === '\n') out += '\n';
        i += 1;
      }
      i += 2;
      continue;
    }
    let hashes = 0;
    while (source[i + hashes] === '#') hashes += 1;
    if (source[i + hashes] === '"') {
      const closingQuote = '"' + '#'.repeat(hashes);
      const tripleOpen = '""' + '"';
      if (source.slice(i + hashes, i + hashes + 3) === tripleOpen) {
        const closingTriple = tripleOpen + '#'.repeat(hashes);
        i += hashes + 3;
        while (i < n && source.slice(i, i + closingTriple.length) !== closingTriple) {
          if (source[i] === '\n') out += '\n';
          if (source[i] === '\\' && hashes === 0) i += 2;
          else i += 1;
        }
        i += closingTriple.length;
        out += '""';
        continue;
      }
      i += hashes + 1;
      while (i < n && source.slice(i, i + closingQuote.length) !== closingQuote) {
        if (source[i] === '\n') out += '\n';
        if (source[i] === '\\' && hashes === 0) i += 2;
        else i += 1;
      }
      i += closingQuote.length;
      out += '""';
      continue;
    }
    out += source[i];
    i += 1;
  }
  return out;
}

test('Swift 6 shipping targets avoid NSLock, @unchecked Sendable, nonisolated(unsafe), DispatchQueue.main, and untyped scheme/bridge NSErrors', () => {
  const shippingFiles = [
    ...walkSwift(join(here, 'OpusConverter')),
    ...walkSwift(join(here, 'OpusShareExtension')),
    ...walkSwift(join(here, 'Shared')),
  ];
  assert.ok(shippingFiles.length >= 21);

  for (const file of shippingFiles) {
    const cleaned = stripStringsAndComments(readFileSync(file, 'utf8'));
    assert.doesNotMatch(cleaned, /\bNSLock\b/, `Unexpected NSLock in ${file}`);
    assert.doesNotMatch(cleaned, /@unchecked\s+Sendable/, `Unexpected @unchecked Sendable in ${file}`);
    assert.doesNotMatch(cleaned, /nonisolated\s*\(\s*unsafe\s*\)/, `Unexpected nonisolated(unsafe) in ${file}`);
    assert.doesNotMatch(cleaned, /DispatchQueue\.main\b/, `Unexpected DispatchQueue.main in ${file}`);
    assert.doesNotMatch(cleaned, /OpusGlassHeroLogo/, `Dead OpusGlassHeroLogo must remain removed in ${file}`);
  }

  const bridge = stripStringsAndComments(readFileSync(join(here, 'OpusConverter', 'OpusBridge.swift'), 'utf8'));
  const scheme = stripStringsAndComments(readFileSync(join(here, 'OpusConverter', 'OpusSchemeHandler.swift'), 'utf8'));
  assert.match(bridge, /enum OpusBridgeError:\s*LocalizedError,\s*CustomNSError,\s*Equatable,\s*Sendable/);
  assert.doesNotMatch(bridge, /NSError\s*\(/);
  assert.match(scheme, /enum OpusSchemeHandlerError:\s*LocalizedError,\s*CustomNSError,\s*Equatable,\s*Sendable/);
  assert.doesNotMatch(scheme, /NSError\s*\(/);
});

test('Intent cancellation, non-destructive artwork HEAD/query checks, Sendable glyph paths, and extracted debug media stay intact', () => {
  const intents = readFileSync(join(here, 'OpusConverter', 'OpusIntentDispatcher.swift'), 'utf8');
  assert.match(intents, /withTaskCancellationHandler/);
  assert.match(intents, /private func cancelWaiter\(id: UUID\)/);

  const scheme = readFileSync(join(here, 'OpusConverter', 'OpusSchemeHandler.swift'), 'utf8');
  assert.match(
    scheme,
    /guard queryString\.isEmpty,\s*let artwork = \(method == "GET"\s*\? fileStore\.takeArtwork\(token: artworkToken\)\s*: fileStore\.peekArtwork\(token: artworkToken\)\)/
  );

  const lg = readFileSync(join(here, 'OpusConverter', 'Native', 'LiquidGlassComponents.swift'), 'utf8');
  assert.match(lg, /struct OpusGlyphShape: Shape \{\s*let outlinePath: Path\s*let boundingBox: CGRect/);
  assert.doesNotMatch(lg, /let outline: CGPath/);

  const samplePath = join(here, 'OpusConverter', 'OpusSampleAudio.swift');
  assert.equal(existsSync(samplePath), true);
  assert.match(readFileSync(samplePath, 'utf8'), /^#if DEBUG[\s\S]*enum OpusSampleAudio[\s\S]*#endif\s*$/);

  const tour = readFileSync(join(here, 'OpusConverterUITests', 'OpusConverterReviewTourUITests.swift'), 'utf8');
  assert.match(tour, /func testReviewTourLight\(\) throws/);
  assert.match(tour, /func testReviewTourDark\(\) throws/);
  assert.doesNotMatch(tour, /func testReviewTourLightAndDark\(\) throws/);
});

test('Every Swift file in repo/ios-opus balances delimiters and every test* method resides in an XCTestCase type or extension', () => {
  const allSwift = walkSwift(here);
  assert.ok(allSwift.length >= 30);

  for (const file of allSwift) {
    const cleaned = stripStringsAndComments(readFileSync(file, 'utf8'));
    const lines = cleaned.split('\n');
    let braces = 0;
    let parens = 0;
    let brackets = 0;
    let pendingTopDecl = '';
    let activeTopDecl = '';

    for (let idx = 0; idx < lines.length; idx += 1) {
      const line = lines[idx];
      if (braces === 0) {
        const declMatch = /\b(?:class|struct|enum|protocol|extension|actor)\s+([A-Za-z0-9_]+)/.exec(line);
        if (declMatch) pendingTopDecl = declMatch[1];
      }
      if (braces === 1 && (file.includes('OpusConverterTests/') || file.includes('OpusConverterUITests/'))) {
        const fnMatch = /^\s*func\s+(test[A-Za-z0-9_]+)\s*\(/.exec(line);
        if (fnMatch) {
          assert.match(
            activeTopDecl,
            /Tests$/,
            `Test method ${fnMatch[1]} at ${file}:${idx + 1} is nested inside ${activeTopDecl} instead of an XCTestCase`
          );
        }
      }
      for (const ch of line) {
        if (ch === '{') {
          if (braces === 0) {
            activeTopDecl = pendingTopDecl;
            pendingTopDecl = '';
          }
          braces += 1;
        } else if (ch === '}') {
          braces -= 1;
          assert.ok(braces >= 0, `Unmatched closing brace in ${file}:${idx + 1}`);
          if (braces === 0) activeTopDecl = '';
        } else if (ch === '(') {
          parens += 1;
        } else if (ch === ')') {
          parens -= 1;
          assert.ok(parens >= 0, `Unmatched closing paren in ${file}:${idx + 1}`);
        } else if (ch === '[') {
          brackets += 1;
        } else if (ch === ']') {
          brackets -= 1;
          assert.ok(brackets >= 0, `Unmatched closing bracket in ${file}:${idx + 1}`);
        }
      }
    }
    assert.equal(braces, 0, `Unbalanced braces in ${file}`);
    assert.equal(parens, 0, `Unbalanced parens in ${file}`);
    assert.equal(brackets, 0, `Unbalanced brackets in ${file}`);
  }
});
