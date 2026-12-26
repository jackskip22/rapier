import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const here = dirname(fileURLToPath(import.meta.url));
const swift = readFileSync(join(here, 'OpusConverter', 'Native', 'LiquidGlassComponents.swift'), 'utf8');
const swiftTests = readFileSync(join(here, 'OpusConverterTests', 'OpusConverterTests.swift'), 'utf8');
const pagePath = join(here, '..', '..', 'apps', 'opus-converter', 'Opus.html');

function swiftFileSizeBody() {
  const begin = swift.indexOf('static func fileSize(_ count: Int64?) -> String? {');
  assert.ok(begin >= 0, 'OpusFormat.fileSize is in LiquidGlassComponents.swift');
  const end = swift.indexOf('\n    }\n', begin);
  assert.ok(end > begin, 'OpusFormat.fileSize has an end');
  return swift.slice(begin, end);
}

function fileSizeAsSwiftWritesIt(count) {
  if (!(count > 0)) return null;
  if (count < 1000) return `${count} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = count / 1000, unit = units[0];
  for (const next of units.slice(1)) {
    if (value >= 1000) { value /= 1000; unit = next; }
  }
  return `${value >= 100 ? value.toFixed(0) : value >= 10 ? value.toFixed(1) : value.toFixed(2)} ${unit}`;
}

function pinnedSwiftCases() {
  return [...swiftTests.matchAll(/XCTAssertEqual\(OpusFormat\.fileSize\(([0-9_]+)\), "([^"]+)"\)/g)]
    .map(match => [Number(match[1].replaceAll('_', '')), match[2]]);
}

test('Opus Converter for iOS counts 1000 bytes to the kilobyte, as the Files app does', () => {
  const body = swiftFileSizeBody();
  assert.match(body, /if count < 1000 \{/);
  assert.match(body, /Double\(count\) \/ 1000\.0/);
  assert.match(body, /where value >= 1000\.0 \{/);
  assert.match(body, /value \/= 1000\.0/);
  assert.equal(body.includes('1024'), false, 'no 1024 left in OpusFormat.fileSize');
});

test('The sizes pinned in the Swift tests are the ones the steps give', () => {
  const cases = pinnedSwiftCases();
  assert.ok(cases.length >= 6, 'the Swift tests pin file sizes');
  for (const [count, text] of cases) assert.equal(fileSizeAsSwiftWritesIt(count), text, `fileSize(${count})`);
});

test('The page and the native screens give the same size text on iOS', { skip: existsSync(pagePath) ? false : 'Opus.html is not in this tree' }, () => {
  const html = readFileSync(pagePath, 'utf8');
  const app = html.match(/<script\b[^>]*\bid="app-source"[^>]*>([\s\S]*?)<\/script>/)[1];
  const begin = app.search(/^function formatBytes\(/m);
  assert.ok(begin >= 0, 'formatBytes is in Opus.html');
  const source = app.slice(begin, app.indexOf('\n}', begin) + 2);
  const ios = vm.createContext({ platform: { isIOS: true } });
  vm.runInContext(source, ios);
  const android = vm.createContext({ platform: { isAndroid: true } });
  vm.runInContext(source, android);
  for (const [count, text] of pinnedSwiftCases()) assert.equal(ios.formatBytes(count), text, `formatBytes(${count}) on iOS`);
  for (const count of [1, 512, 999, 1000, 1023, 1024, 99_949, 99_950, 999_499, 999_500, 1_000_000, 123_456_789, 2_147_483_648, 5_000_000_000_000]) {
    assert.equal(ios.formatBytes(count), fileSizeAsSwiftWritesIt(count), `formatBytes(${count}) on iOS`);
  }
  assert.equal(android.formatBytes(1536), '1.50 KB', 'the other platforms still count 1024');
  assert.equal(android.formatBytes(2 * 1024 * 1024), '2.00 MB', 'the other platforms still count 1024');
});
