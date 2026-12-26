import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const read = name => readFileSync(join(here, 'OpusConverter', 'Native', name), 'utf8');

export function stripSwiftStringsAndComments(source) {
  const chars = Array.from(source);
  const n = chars.length;
  let i = 0;
  const blank = idx => {
    if (chars[idx] !== '\n') chars[idx] = ' ';
  };
  while (i < n) {
    if (chars[i] === '/' && chars[i + 1] === '/') {
      while (i < n && chars[i] !== '\n') {
        blank(i);
        i += 1;
      }
      continue;
    }
    if (chars[i] === '/' && chars[i + 1] === '*') {
      blank(i);
      blank(i + 1);
      i += 2;
      while (i < n && !(chars[i] === '*' && chars[i + 1] === '/')) {
        blank(i);
        i += 1;
      }
      if (i < n) blank(i);
      if (i + 1 < n) blank(i + 1);
      i += 2;
      continue;
    }
    let hashes = 0;
    while (i + hashes < n && chars[i + hashes] === '#') hashes += 1;
    if (i + hashes < n && chars[i + hashes] === '"') {
      const isTriple = chars[i + hashes + 1] === '"' && chars[i + hashes + 2] === '"';
      const openLen = hashes + (isTriple ? 3 : 1);
      for (let k = 0; k < openLen; k += 1) blank(i + k);
      i += openLen;
      while (i < n) {
        if (!isTriple && hashes === 0 && chars[i] === '\\') {
          blank(i);
          if (i + 1 < n) blank(i + 1);
          i += 2;
          continue;
        }
        const closeQuoteOk = isTriple
          ? chars[i] === '"' && chars[i + 1] === '"' && chars[i + 2] === '"'
          : chars[i] === '"';
        if (closeQuoteOk) {
          const qLen = isTriple ? 3 : 1;
          let matchedHashes = true;
          for (let h = 0; h < hashes; h += 1) {
            if (chars[i + qLen + h] !== '#') {
              matchedHashes = false;
              break;
            }
          }
          if (matchedHashes) {
            for (let k = 0; k < qLen + hashes; k += 1) blank(i + k);
            i += qLen + hashes;
            break;
          }
        }
        blank(i);
        i += 1;
      }
      continue;
    }
    i += 1;
  }
  return chars.join('');
}

export function extractSwiftBlock(source, header) {
  const start = source.indexOf(header);
  assert.ok(start >= 0, `Missing ${header}`);
  const open = source.indexOf('{', start);
  assert.ok(open >= 0, `Missing opening brace for ${header}`);
  const cleaned = stripSwiftStringsAndComments(source);
  let depth = 0;
  for (let i = open; i < cleaned.length; i += 1) {
    if (cleaned[i] === '{') depth += 1;
    else if (cleaned[i] === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  assert.fail(`Unclosed block for ${header}`);
}

const KEPT = new Set([
  'Bool', 'Button', 'CGFloat', 'CGSize', 'ControlStore', 'GeometryReader', 'Int', 'OpusButtonTitle', 'OpusConvertingScreen',
  'OpusGlassNumber', 'OpusPhaseRules', 'Self', 'String', 'VStack', 'View',
]);

export function verifyOnlyTheNumberAndCancel(source) {
  const screen = stripSwiftStringsAndComments(extractSwiftBlock(source, 'struct OpusConvertingScreen: View'));
  for (const name of new Set(screen.match(/\b[A-Z][A-Za-z0-9_]*\b/g))) assert.ok(KEPT.has(name), `Unexpected "${name}" while converting`);
  assert.equal((screen.match(/\bOpusGlassNumber\s*\(/g) || []).length, 1);
  assert.equal((screen.match(/\bButton\s*\{/g) || []).length, 1);
  assert.doesNotMatch(screen, /\.(?:background|overlay|border|stroke|strokeBorder|glassEffect|shadow|blur)\b/);
  assert.doesNotMatch(screen, /\b(?:progressText|backgroundNotice)\b/);
}

test('While it converts there is the percentage, Cancel and nothing else', () => {
  const screens = read('OpusFileScreen.swift');
  verifyOnlyTheNumberAndCancel(screens);
  const cancel = 'Button { store.trigger("cancel") }';
  assert.ok(screens.includes(cancel));
  for (const added of ['Text(store.state.progressText ?? "")', 'Image(systemName: "waveform")', 'Capsule()', 'RadialGradient(colors: [], center: .center, startRadius: 0, endRadius: 1)']) {
    assert.throws(() => verifyOnlyTheNumberAndCancel(screens.replace(cancel, `${added}\n${cancel}`)), added);
  }
});

test('The corners are empty while it converts, no screen has a navigation bar, and every sheet has the head iOS gives it', () => {
  const corners = extractSwiftBlock(read('OpusRoot.swift'), 'private var corners: some View');
  assert.deepEqual([...corners.matchAll(/(?:if|else if) ([^{]+) \{/g)].map(m => m[1]),
    ['showsResult && store.hasSource', '!store.hasLoadedMedia', 'store.hasCompletedOutput && store.convertsAgain']);
  for (const name of ['OpusRoot.swift', 'OpusFileScreen.swift', 'OpusTrimControls.swift', 'OpusFeedback.swift']) {
    assert.doesNotMatch(stripSwiftStringsAndComments(read(name)), /NavigationStack|navigationTitle|\.toolbar\b|ellipsis/, name);
  }
  const sheets = read('OpusSheets.swift');
  assert.equal((sheets.match(/NavigationStack \{/g) || []).length, 1);
  assert.match(sheets, /ToolbarItem\(placement: \.confirmationAction\) \{\s*Button\("Done", systemImage: "checkmark", role: \.confirm\) \{ dismiss\(\) \}/);
  assert.match(sheets, /ToolbarItem\(placement: \.cancellationAction\) \{\s*Button\("Cancel", systemImage: "xmark", role: \.cancel\) \{\s*cancel\(\)\s*dismiss\(\)/);
  const titles = ['OpusSheets.swift', 'OpusTrimControls.swift', 'OpusFeedback.swift'].flatMap(name => [...read(name).matchAll(/OpusSheet\(title: "([^"]+)"/g)].map(m => m[1]));
  assert.deepEqual(titles.sort(), ['About', 'Licenses', 'Metadata', 'Report', 'Settings', 'Trim']);
});
