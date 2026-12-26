import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const read = (...name) => readFileSync(join(here, ...name), 'utf8');
const native = name => read('OpusConverter', 'Native', name);

test('The start screen is his two lines and two buttons, the title grows with the text size, and a short screen puts them side by side', () => {
  const start = /struct OpusStartScreen[\s\S]*?\n\}/.exec(native('OpusFileScreen.swift'))[0];
  assert.deepEqual([...start.matchAll(/(?:Text|OpusButtonTitle)\("([^"]+)"\)/g)].map(m => m[1]),
    ['.opus converter', 'powered by shrinker.video', 'Choose Audio', 'Cancel', 'Video from Photos']);
  assert.match(start, /@ScaledMetric\(relativeTo: \.largeTitle\) private var titleSize/);
  assert.match(native('OpusFileScreen.swift'), /verticalSizeClass == \.compact && !typeSize\.isAccessibilitySize[\s\S]*?HStackLayout[\s\S]*?VStackLayout/);
});

test('A file on its way in shows progress, is announced, and can be canceled', () => {
  const store = native('ControlStore.swift'), controller = read('OpusConverter', 'OpusViewController.swift');
  assert.match(store, /private\(set\) var isPreparingImport: Bool = false/);
  assert.match(store, /postVoiceOverAnnouncement\("Preparing file\."\)/);
  assert.match(store, /func cancelPreparingImport\(\)/);
  assert.match(controller, /controlStore\.setPreparingImport\(isExternalOpenInFlight\)/);
  assert.match(controller, /func cancelExternalOpen\(\)/);
  const screens = native('OpusFileScreen.swift');
  assert.match(screens, /ProgressView\(\)\.accessibilityLabel\("Preparing file"\)/);
  assert.equal((screens.match(/store\.cancelPreparingImport\(\)/g) || []).length, 2, 'on the start screen and over an open file');
  assert.match(screens, /\.accessibilityIdentifier\("opus\.cancelExternalOpen"\)/);
  assert.match(read('Shared', 'OpusRules.swift'), /case cancelPreparingImport/);
});

test('A file shared while another is open is announced and one tap away, and nothing can be edited until the file is read', () => {
  assert.match(native('ControlStore.swift'), /return "Shared audio is ready\."/);
  const screens = native('OpusFileScreen.swift');
  assert.equal((screens.match(/store\.state\.hasQueuedFile == true \? "Open Shared File"/g) || []).length, 2, 'on the file and the done screen');
  assert.match(screens, /private var isWaiting: Bool \{ store\.isBusy \|\| store\.isPreparingImport \}/);
  assert.match(screens, /OpusIcon\(symbol, label, id: id\) \{ store\.activeSheet = sheet \}\s*\.disabled\(isWaiting\)/);
});

test('With Convert off the settings say nothing more', () => {
  const words = native('LiquidGlassComponents.swift');
  assert.match(words, /if !isConvertEnabled \{\s*return nil\s*\}/);
  assert.doesNotMatch(words + native('OpusSheets.swift') + native('OpusFileScreen.swift'), /without re-encoding|No re-encode/);
});

test('A typed time is kept when the sheet closes, a held button lets go when the app does, and every trim target is a finger wide', () => {
  const trim = native('OpusTrimControls.swift');
  assert.match(trim, /\.onDisappear\(perform: finish\)/);
  assert.match(trim, /case \.cancelled, \.failed: action\(\.cancel, point\)/);
  assert.match(read('OpusConverter', 'OpusApp.swift'), /func sceneWillResignActive\(_ scene: UIScene\) \{\s*didResignActive = true\s*Self\.releaseHeldTouchRecognizers\(in: window\)/);
  assert.match(native('LiquidGlassComponents.swift'), /static let sheetTarget: CGFloat = 48/);
  assert.match(trim, /\.frame\(minWidth: OpusTheme\.sheetTarget, maxWidth: [^,]*, minHeight: OpusTheme\.sheetTarget/);
  assert.match(trim, /\.frame\(width: OpusTheme\.sheetTarget, height: OpusTheme\.sheetTarget\)/);
  for (const height of trim.matchAll(/minHeight: (\d+)|\.frame\(height: (\d+)\)/g)) assert.ok(Number(height[1] ?? height[2]) >= 48, height[0]);
});

test('A tag keeps what is typed until the field is left, and a picture that cannot be used says so', () => {
  const store = native('ControlStore.swift'), sheets = native('OpusSheets.swift');
  assert.match(store, /private\(set\) var metadataResetGeneration: Int = 0/);
  assert.match(store, /func publishNativeArtworkStatus\(_ message: String\)/);
  assert.match(store, /var effectiveArtworkStatus: String\?/);
  assert.equal((read('OpusConverter', 'OpusViewController.swift').match(/publishNativeArtworkStatus\(OpusIntakeRules\.artworkErrorMessage/g) || []).length, 3);
  assert.match(sheets, /static func resolvedDraftOnPageChange\(/);
  assert.match(sheets, /\.onChange\(of: store\.metadataResetGeneration\)/);
  assert.match(sheets, /if let problem = store\.effectiveArtworkStatus, !problem\.isEmpty/);
  assert.match(sheets, /\.accessibilityIdentifier\("opus\.artworkStatus"\)/);
});

test('Cancel answers at once, long names lose their middle, and ranges are spoken as words', () => {
  const store = native('ControlStore.swift'), screens = native('OpusFileScreen.swift'), words = native('LiquidGlassComponents.swift');
  assert.match(store, /private\(set\) var isCancelingConversion: Bool = false/);
  assert.match(screens, /store\.isCancelingConversion \? "Canceling…" : "Cancel"/);
  assert.match(screens, /\.disabled\(store\.isCancelingConversion/);
  assert.match(store, /func noteScenePhaseChanged\(isActive: Bool\)/);
  assert.match(words, /static func spokenRangeText\(_ text: String\) -> String/);
  assert.equal((screens.match(/\.truncationMode\(\.middle\)/g) || []).length, 2, 'the open file and the finished one');
  assert.match(screens, /line\(store\.backgroundNotice, "opus\.backgroundNotice"\)/);
  assert.match(words, /if reduceTransparency \|\| contrast == \.increased/);
});

test('The report opens tall, the share sheet has full targets and Escape, and a keyboard saves and pauses', () => {
  const report = native('OpusFeedback.swift'), rules = read('Shared', 'OpusRules.swift'), share = read('OpusShareExtension', 'ShareViewController.swift');
  assert.match(report, /OpusSheet\(title: "Report", id: "opus-feedback", isTall: true\)/);
  assert.match(report, /tooLong \? "This report is too long\. Please shorten it\."/);
  assert.match(rules, /case saveOutput/);
  assert.match(rules, /title: "Save to Files"/);
  assert.match(read('OpusConverter', 'OpusViewController.swift'), /session\.controlStore\.trigger\("trim\.play", value: \.bool\(!isPlaying\)\)/);
  assert.match(share, /spinner\.isAccessibilityElement = false/);
  assert.match(share, /cancelButton\.heightAnchor\.constraint\(greaterThanOrEqualToConstant: 44\)/);
  assert.match(share, /doneButton\.heightAnchor\.constraint\(greaterThanOrEqualToConstant: 44\)/);
  assert.match(share, /override var keyCommands: \[UIKeyCommand\]\?/);
});

test('Glass is Apple\'s own on the screens and the approved page\'s on a glass sheet, where iOS 26 draws none', () => {
  const all = ['OpusRoot.swift', 'OpusFileScreen.swift', 'OpusSheets.swift', 'OpusTrimControls.swift', 'OpusFeedback.swift', 'LiquidGlassComponents.swift'].map(native).join('\n');
  assert.doesNotMatch(all, /\.blur\(|\.shadow\(|UIVisualEffectView|UIBlurEffect|Canvas\b/);
  assert.equal((all.match(/Gradient\(/g) || []).length, 1, 'the round button of the page is the one gradient');
  for (const name of ['OpusSheets.swift', 'OpusTrimControls.swift']) assert.doesNotMatch(native(name), /glassEffect|GlassEffectContainer|\.glass\(/, name);
  assert.equal((all.match(/Color\(red:/g) || []).length, 1, 'his green is the one color');
});
