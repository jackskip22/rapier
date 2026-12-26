import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

function listSwiftFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'DemoLibrary' || entry.name === 'EngineWeb' || entry.name === 'JPEGXLAppIcon.icon') continue;
      out.push(...listSwiftFiles(full));
    } else if (entry.isFile() && entry.name.endsWith('.swift')) {
      out.push(full);
    }
  }
  return out.sort();
}

test('App, Shared, and ShareExtension contain zero launch-argument checks, zero static ForTesting hook locks, and read JXL_TEST once under DEBUG', () => {
  const prodFiles = [
    ...listSwiftFiles(join(here, 'JPEGXL')),
    ...listSwiftFiles(join(here, 'Shared')),
    ...listSwiftFiles(join(here, 'JPEGXLShareExtension')),
  ];
  let envReads = 0;
  for (const file of prodFiles) {
    const src = readFileSync(file, 'utf8');
    assert.doesNotMatch(src, /ProcessInfo\.processInfo\.arguments/, `${file} must not read launch arguments`);
    assert.doesNotMatch(
      src,
      /\b(?:saveHooksLock|backgroundTaskHooksLock|hookLock|providerState|maxAttachmentBytesState|setSaveHooksForTesting|setBackgroundTaskHooksForTesting|installTestingHooks|installUbiquitousDownloadHookForTesting|setAvailableCapacityProviderForTesting|setMaxAttachmentBytesForTesting)\b/,
      `${file} must not retain global test slots`,
    );
    if (!file.endsWith('JXLUITestHarness.swift')) {
      assert.doesNotMatch(src, /enum\s+JXLSampleLibrary|enum\s+JXLViewerSampleSeeder|func\s+loadDebugSampleIfRequested\b/);
    }
    envReads += (src.match(/ProcessInfo\.processInfo\.environment\[/g) || []).length;
  }
  assert.equal(envReads, 1);

  for (const file of prodFiles) {
    const src = readFileSync(file, 'utf8');
    if (src.includes('testEnvironment.launch') && file.includes('/UI/')) {
      assert.match(src, /@Environment\(\\.jxlTestEnvironment\)/, `${file} must declare @Environment(\\.jxlTestEnvironment)`);
    }
  }
});

test('JXLTestLaunch in Shared matches JXLUITestLaunchPayload in JPEGXLUITests 1-to-1 and UI tests never set launchArguments', () => {
  const shared = readFileSync(join(here, 'Shared', 'JXLSharedContainer.swift'), 'utf8');
  const uiHelpers = readFileSync(join(here, 'JPEGXLUITests', 'JPEGXLUITestHelpers.swift'), 'utf8');

  const parseFields = (src, structName) => {
    const block = new RegExp(`struct\\s+${structName}:[^{]+\\{([\\s\\S]*?)\\n\\}`).exec(src);
    assert.ok(block, `Missing ${structName}`);
    const props = [];
    for (const line of block[1].split('\n')) {
      const m = line.trim().match(/^(?:public\s+)?var\s+(\w+):\s*([\w?]+)/);
      if (m && !line.includes('{')) {
        props.push(`${m[1]}:${m[2]}`);
      }
    }
    return props;
  };

  const appFields = parseFields(shared, 'JXLTestLaunch');
  const uiFields = parseFields(uiHelpers, 'JXLUITestLaunchPayload');
  assert.ok(appFields.length >= 12);
  assert.deepEqual(uiFields, appFields);

  for (const uiFile of listSwiftFiles(join(here, 'JPEGXLUITests'))) {
    const src = readFileSync(uiFile, 'utf8');
    assert.doesNotMatch(src, /\.launchArguments\s*=/, `${uiFile} must use configureJXLTest instead of launchArguments`);
  }
});
