import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const readText = (...parts) => readFileSync(join(here, ...parts), 'utf8');

test('Share Extension and ConvertToJPEGXLIntent accept videos, JPEG XL convert-back, and Advanced options', () => {
  const projectYml = readText('project.yml');
  const typesSwift = readText('Shared', 'JXLTypes.swift');
  const sharedSwift = readText('Shared', 'JXLSharedContainer.swift');
  const intentSwift = readText('JPEGXL', 'Intents', 'ConvertToJPEGXLIntent.swift');

  assert.match(projectYml, /UTI-CONFORMS-TO "public\.movie"/);
  assert.match(projectYml, /UTI-CONFORMS-TO "public\.jpeg-xl"/);
  assert.match(typesSwift, /public static func hasRecognizedMediaHeader\(at url: URL\) -> Bool/);
  assert.match(sharedSwift, /UTType\.movie\.identifier/);
  assert.match(sharedSwift, /allowVideo: true/);
  assert.match(sharedSwift, /JXLSignature\.hasRecognizedMediaHeader\(at: destURL\)/);
  assert.match(intentSwift, /supportedContentTypes: \[\.image, \.movie\]/);
  assert.match(typesSwift, /public static var jpegXL: UTType \{\s*\.jpegxl\s*\}/);
  assert.match(intentSwift, /public var sizeLimitKB: Int\?/);
  assert.match(intentSwift, /public var longerSide: Int\?/);
  assert.match(intentSwift, /public var removeLocation: Bool/);
  assert.match(intentSwift, /if JXLSignature\.isValidJPEGXL\(at: stagedURL\)/);
  assert.match(intentSwift, /throw JXLError\(code: "JXL_RECONSTRUCTION", plain: "Could not restore original JPEG: /);
  assert.match(intentSwift, /JXLWords\.kind/, 'the sentence names what was made');
  assert.match(intentSwift, /if let videoRoute = JXLVideoContainerRouter\.classify\(fileAt: stagedURL\)/);
});
