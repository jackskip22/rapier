import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const readText = (...parts) => readFileSync(join(here, ...parts), 'utf8');

test('Main converter queue converts videos and fits animations under Size limit with media row notes', () => {
  const projectYml = readText('project.yml');
  const typesSwift = readText('Shared', 'JXLTypes.swift');
  const filesSwift = readText('JPEGXL', 'IO', 'JXLFilesService.swift');
  const photosSwift = readText('JPEGXL', 'IO', 'JXLPhotosService.swift');
  const queueSwift = readText('JPEGXL', 'Queue', 'JXLConversionQueue.swift');
  const rootSwift = readText('JPEGXL', 'UI', 'JXLRootView.swift');
  const libSwift = readText('JPEGXL', 'UI', 'JXLLibraryScreen.swift');
  const listSwift = readText('JPEGXL', 'UI', 'JXLResultsListView.swift');

  assert.equal((projectYml.match(/CFBundleTypeName:/g) || []).length, 2);
  assert.match(projectYml, /- public\.movie/);
  assert.match(typesSwift, /public static var libraryFileImportTypes: \[UTType\]/);
  for (const ext of ['mp4', 'mov', 'm4v', 'webm', 'mkv', 'ogv', 'ogg', 'ts', 'mts', 'm2ts']) {
    assert.match(filesSwift, new RegExp(`"${ext}"`));
  }
  assert.match(photosSwift, /selectAssetResource\(/);
  assert.match(photosSwift, /asset\.mediaType == \.video/);
  assert.match(photosSwift, /allowVideo: true/);
  assert.match(rootSwift, /FullQualityPhotoPickerSheet\(selectionLimit: 0, filter: \.any\(of: \[\.images, \.videos\]\)\)/);
  assert.match(rootSwift, /allowedContentTypes: JXLUTType\.libraryFileImportTypes/);
  assert.match(libSwift, /\.onDrop\(of: \[\.fileURL, \.folder, \.image, \.movie, JXLUTType\.jpegXL\]/);
  assert.match(libSwift, /JXLDropStager\.stageProviders\(providers, allowVideo: true\)/);
  assert.match(queueSwift, /JXLVideoContainerRouter\.classify\(fileAt: sourceURL\)/);
  assert.match(queueSwift, /JXLMakerMediaReader\.readVideoForQueue\(/);
  assert.match(queueSwift, /encodeAnimationFittingBudget\(/);
  assert.match(listSwift, /cut to fit this device/);
  assert.match(listSwift, /sound dropped/);
});
