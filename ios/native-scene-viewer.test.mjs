import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const readText = (...parts) => readFileSync(join(here, ...parts), 'utf8');

test('Scene wires reopenedSummary pixel verification and clipboard Paste, and completed still JPEG XL items offer Save PNG', () => {
  const sceneRenderer = readText('JPEGXL', 'UI', 'JXLSceneRenderer.swift');
  const sceneScreen = readText('JPEGXL', 'UI', 'JXLSceneScreen.swift');
  const vmSwift = readText('JPEGXL', 'UI', 'JXLConvertViewModel.swift');
  const photoScreen = readText('JPEGXL', 'UI', 'JXLPhotoScreen.swift');
  const resultsList = readText('JPEGXL', 'UI', 'JXLResultsListView.swift');
  const libScreen = readText('JPEGXL', 'UI', 'JXLLibraryScreen.swift');
  const rootView = readText('JPEGXL', 'UI', 'JXLRootView.swift');

  assert.match(sceneRenderer, /JXLSceneMetrics\.reopenedSummary\(decodedRGBA:/);
  assert.match(sceneRenderer, /func pasteFromClipboard\(append: Bool = false\)/);
  assert.match(sceneScreen, /sceneVM\.pasteFromClipboard\(append: false\)/);
  assert.match(vmSwift, /public func exportLosslessPNG\(for item: JXLQueueItem\)/);
  assert.match(vmSwift, /public func exportPNGFromOpenedJXL\(\)/);
  assert.match(photoScreen, /Button\("Save PNG", systemImage: "photo"\)/);
  assert.match(resultsList, /Button\("Save PNG", systemImage: "photo"\)/);
  assert.match(libScreen, /Button\("Save PNG", systemImage: "photo"\)/);
  assert.match(rootView, /accessibilityIdentifier\("jxl-viewer-save-png"\)/);
});
