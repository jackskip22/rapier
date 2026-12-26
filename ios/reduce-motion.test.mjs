import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const readSwift = (...parts) => readFileSync(join(here, ...parts), 'utf8');

function collectProductionSwiftFiles() {
	const out = [];
	for (const sub of ['JPEGXL', 'JPEGXLShareExtension', 'Shared']) {
		const walk = (dir) => {
			for (const entry of readdirSync(dir, { withFileTypes: true })) {
				const full = join(dir, entry.name);
				if (entry.isDirectory()) {
					if (entry.name === 'EngineWeb' || entry.name === 'DemoLibrary') continue;
					walk(full);
				} else if (entry.name.endsWith('.swift')) {
					out.push(full);
				}
			}
		};
		walk(join(here, sub));
	}
	return out.sort();
}

function stripCommentsAndStrings(src) {
	const blockRe = new RegExp('\\x2f\\*[\\s\\S]*?\\*\\x2f', 'g');
	const lineRe = new RegExp('\\x2f\\x2f.*$', 'gm');
	const multiStrRe = new RegExp('"{3}[\\s\\S]*?"{3}', 'g');
	return src
		.replace(blockRe, (m) => m.replace(/[^\n]/g, ' '))
		.replace(lineRe, '')
		.replace(multiStrRe, (m) => '""' + m.replace(/[^\n]/g, ' '))
		.replace(/"(?:\\.|[^"\\\n])*"/g, '""');
}

function extractBraceBlock(source, anchorIdx) {
	const open = source.indexOf('{', anchorIdx);
	if (open < 0) return '';
	let depth = 0;
	for (let i = open; i < source.length; i++) {
		if (source[i] === '{') depth++;
		else if (source[i] === '}' && --depth === 0) return source.slice(anchorIdx, i + 1);
	}
	return '';
}

export function findUngatedAnimationsInSwift(rawSource, relName = 'Sample.swift') {
	const clean = stripCommentsAndStrings(rawSource);
	const lines = clean.split('\n');
	const helperBlock = clean.includes('final class JXLReduceMotion')
		? extractBraceBlock(clean, clean.indexOf('final class JXLReduceMotion'))
		: '';
	const helperStartLine = helperBlock
		? clean.slice(0, clean.indexOf('final class JXLReduceMotion')).split('\n').length
		: -1;
	const helperEndLine = helperBlock
		? helperStartLine + helperBlock.split('\n').length - 1
		: -1;

	const windowText = (lineOneBased, before, after) => {
		const lo = Math.max(0, lineOneBased - 1 - before);
		const hi = Math.min(lines.length, lineOneBased + after);
		return lines.slice(lo, hi).join('\n');
	};

	const hasMotionGate = (snippet) =>
		/\breduceMotion\b|\bskipAnim\b|\bisReduceMotionEnabled\b|\bJXLReduceMotion\b|\benabled\b/.test(snippet);

	const faults = [];

	for (let idx = 0; idx < lines.length; idx++) {
		const lineNo = idx + 1;
		if (lineNo >= helperStartLine && lineNo <= helperEndLine) continue;
		const line = lines[idx];

		if (/\bwithAnimation\s*\(/.test(line)) {
			if (!hasMotionGate(windowText(lineNo, 8, 2))) {
				faults.push(`${relName}:${lineNo} ungated withAnimation`);
			}
		}

		if (/\.animation\s*\(/.test(line)) {
			if (!hasMotionGate(windowText(lineNo, 2, 2))) {
				faults.push(`${relName}:${lineNo} ungated .animation(`);
			}
		}

		if (/\.transition\s*\(/.test(line)) {
			if (!hasMotionGate(windowText(lineNo, 2, 2))) {
				faults.push(`${relName}:${lineNo} ungated .transition(`);
			}
		}

		if (/\.contentTransition\s*\(/.test(line)) {
			if (!hasMotionGate(windowText(lineNo, 2, 2))) {
				faults.push(`${relName}:${lineNo} ungated .contentTransition(`);
			}
		}

		if (/\.symbolEffect\s*\(/.test(line) && !/\.contentTransition\s*\(/.test(line)) {
			if (!hasMotionGate(windowText(lineNo, 2, 2))) {
				faults.push(`${relName}:${lineNo} ungated .symbolEffect(`);
			}
		}

		if (/\b(?:PhaseAnimator|phaseAnimator|KeyframeAnimator|keyframeAnimator|TimelineView|matchedGeometryEffect)\b/.test(line)) {
			if (!hasMotionGate(windowText(lineNo, 5, 5))) {
				faults.push(`${relName}:${lineNo} ungated continuous or geometry animator`);
			}
		}

		if (/\.matchedTransitionSource\s*\(/.test(line)) {
			if (!hasMotionGate(windowText(lineNo, 6, 2))) {
				faults.push(`${relName}:${lineNo} ungated .matchedTransitionSource(`);
			}
		}

		if (/\.navigationTransition\s*\(/.test(line)) {
			if (!hasMotionGate(windowText(lineNo, 6, 2))) {
				faults.push(`${relName}:${lineNo} ungated .navigationTransition(`);
			}
		}

		if (/\.tabBarMinimizeBehavior\s*\(/.test(line)) {
			if (!/\breduceMotion\s*\?\s*\.never\s*:\s*\.onScrollDown\b/.test(windowText(lineNo, 1, 2))) {
				faults.push(`${relName}:${lineNo} ungated .tabBarMinimizeBehavior(`);
			}
		}

		if (/\.interactive\s*\(\s*\)/.test(line)) {
			if (!hasMotionGate(windowText(lineNo, 3, 3))) {
				faults.push(`${relName}:${lineNo} ungated Glass.interactive()`);
			}
		}

		if (/\.hoverEffect\s*\(\s*\.lift\s*\)/.test(line)) {
			faults.push(`${relName}:${lineNo} ungated .hoverEffect(.lift)`);
		}

		if (/\bDisclosureGroup\s*\(/.test(line)) {
			const charOffset = lines.slice(0, idx).join('\n').length;
			const dgStart = clean.indexOf('DisclosureGroup', charOffset);
			const contentBlock = extractBraceBlock(clean, dgStart);
			const afterContentIdx = dgStart + contentBlock.length;
			const restAfterContent = clean.slice(afterContentIdx);
			const labelMatch = /^\s*label\s*:\s*\{/.exec(restAfterContent);
			const fullSpanLines = labelMatch
				? (contentBlock + extractBraceBlock(clean, afterContentIdx)).split('\n').length
				: contentBlock.split('\n').length;
			if (
				!/JXLReduceMotion\.disclosureBinding\(/.test(windowText(lineNo, 1, 3)) ||
				!/\.jxlReduceMotionDisclosure\(\s*reduceMotion\s*\)/.test(windowText(lineNo, 1, fullSpanLines + 14))
			) {
				faults.push(`${relName}:${lineNo} ungated DisclosureGroup`);
			}
		}

		if (/\b(?:UIView\.animate|UIView\.transition|UIViewPropertyAnimator|CABasicAnimation|CAKeyframeAnimation|CASpringAnimation|CAAnimationGroup|CATransition|CADisplayLink)\b/.test(line)) {
			if (!hasMotionGate(windowText(lineNo, 6, 4))) {
				faults.push(`${relName}:${lineNo} ungated UIKit or Core Animation call`);
			}
		}

		if (/\.(?:dismiss|present)\s*\([^)]*animated:\s*true\b/.test(line)) {
			faults.push(`${relName}:${lineNo} hardcoded animated: true on UIKit presentation`);
		}

		if (/\.scrollTo\s*\(/.test(line)) {
			if (!hasMotionGate(windowText(lineNo, 5, 2))) {
				faults.push(`${relName}:${lineNo} ungated ScrollViewProxy.scrollTo`);
			}
		}
	}

	return faults;
}

test('Every animation, transition, interactive glass surface, disclosure, zoom source, tab bar minimize, and UIKit dismissal in Swift follows Reduce Motion', () => {
	const files = collectProductionSwiftFiles();
	assert.ok(files.length >= 40);

	const allFaults = [];
	for (const file of files) {
		const rel = relative(here, file);
		const raw = readFileSync(file, 'utf8');
		allFaults.push(...findUngatedAnimationsInSwift(raw, rel));
	}
	assert.deepEqual(allFaults, []);
});

test('Scanner rejects synthetic ungated SwiftUI and UIKit animations so any new ungated animation fails the test', () => {
	const cases = [
		['struct A: View { var body: some View { Button("Go") { withAnimation(.snappy) { x = true } } } }', 'ungated withAnimation'],
		['struct A: View { var body: some View { Text("Hi").animation(.smooth, value: x) } }', 'ungated .animation('],
		['struct A: View { var body: some View { Text("Hi").transition(.slide) } }', 'ungated .transition('],
		['struct A: View { var body: some View { Image(systemName: "star").symbolEffect(.bounce, value: x) } }', 'ungated .symbolEffect('],
		['struct A: View { var body: some View { TabView {}.tabBarMinimizeBehavior(.onScrollDown) } }', 'ungated .tabBarMinimizeBehavior('],
		['struct A: View { var body: some View { NavigationLink(value: id) { Text("X") }.matchedTransitionSource(id: id, in: ns) } }', 'ungated .matchedTransitionSource('],
		['struct A: View { var body: some View { Text("X").glassEffect(.regular.interactive(), in: .capsule) } }', 'ungated Glass.interactive()'],
		['struct A: View { var body: some View { Button("X") {}.hoverEffect(.lift) } }', 'ungated .hoverEffect(.lift)'],
		['struct A: View { var body: some View { DisclosureGroup(isExpanded: $open) { Text("Inside") } } }', 'ungated DisclosureGroup'],
		['final class C { func close(_ vc: UIViewController) { vc.dismiss(animated: true) } }', 'hardcoded animated: true'],
		['final class C { func bounce(_ v: UIView) { UIView.animate(withDuration: 0.2) { v.alpha = 0 } } }', 'ungated UIKit or Core Animation call'],
	];

	for (const [snippet, expected] of cases) {
		const found = findUngatedAnimationsInSwift(snippet, 'Synthetic.swift');
		assert.ok(
			found.some((item) => item.includes(expected)),
			`Expected "${expected}" for snippet:\n${snippet}\nGot: ${JSON.stringify(found)}`
		);
	}
});

test('Every SwiftUI View or ViewModifier reading reduceMotion declares its own @Environment(\\.accessibilityReduceMotion) property', () => {
	const files = collectProductionSwiftFiles();
	const typeHeaderRe = /\bstruct\s+([A-Za-z0-9_]+)\s*(?:<[^>]+>)?\s*:\s*([^{]+)\{/g;

	for (const file of files) {
		const rel = relative(here, file);
		const clean = stripCommentsAndStrings(readFileSync(file, 'utf8'));
		let match;
		while ((match = typeHeaderRe.exec(clean)) !== null) {
			const typeName = match[1];
			const conformances = match[2];
			if (!/\b(?:View|ViewModifier)\b/.test(conformances)) continue;
			const block = extractBraceBlock(clean, match.index);
			if (/\breduceMotion\b/.test(block)) {
				assert.match(
					block,
					/@Environment\(\\\.accessibilityReduceMotion\)\s+private\s+var\s+reduceMotion\b/,
					`${rel} (${typeName}) reads reduceMotion without declaring @Environment(\\.accessibilityReduceMotion)`
				);
			}
		}
	}
});

test('JXLReduceMotion uses UIAccessibility.isReduceMotionEnabled property with reduceMotionStatusDidChangeNotification and preserves Reduce Motion-off behavior', () => {
	const convertSheet = readSwift('JPEGXL', 'UI', 'JXLConvertSheet.swift');
	const rootView = readSwift('JPEGXL', 'UI', 'JXLRootView.swift');
	const libraryScreen = readSwift('JPEGXL', 'UI', 'JXLLibraryScreen.swift');
	const sceneScreen = readSwift('JPEGXL', 'UI', 'JXLSceneScreen.swift');
	const sceneRenderer = readSwift('JPEGXL', 'UI', 'JXLSceneRenderer.swift');
	const makerScreen = readSwift('JPEGXL', 'UI', 'JXLAnimationMakerScreen.swift');
	const glitchScreen = readSwift('JPEGXL', 'UI', 'JXLGlitchScreen.swift');
	const cropSheet = readSwift('JPEGXL', 'UI', 'JXLCropSheet.swift');
	const viewer = readSwift('JPEGXL', 'UI', 'JXLAnimatedHDRViewer.swift');

	assert.match(convertSheet, /UIAccessibility\.isReduceMotionEnabled\b/);
	assert.doesNotMatch(convertSheet, /isReduceMotionEnabled\s*\(/);
	assert.match(convertSheet, /UIAccessibility\.reduceMotionStatusDidChangeNotification\b/);
	assert.match(convertSheet, /reduceMotion\s*\?\s*base\s*:\s*base\.interactive\(\)/);

	assert.match(rootView, /\.tabBarMinimizeBehavior\(reduceMotion \? \.never : \.onScrollDown\)/);
	assert.match(rootView, /picker\.dismiss\(animated: !JXLReduceMotion\.shared\.isEnabled\)/);
	assert.match(rootView, /if resetImmediately \|\| reduceMotion/);

	assert.match(libraryScreen, /JXLZoomTransitionSourceModifier\(enabled: !reduceMotion, id: item\.id, namespace: zoom\)/);
	assert.match(libraryScreen, /JXLZoomNavigationTransitionModifier\(enabled: !reduceMotion, sourceID: id, namespace: zoom\)/);
	assert.match(libraryScreen, /\.transition\(reduceMotion \? \.identity : \.opacity\)/);

	assert.equal((sceneScreen.match(/JXLReduceMotion\.interactiveGlass\(reduceMotion: reduceMotion\)/g) || []).length, 4);
	assert.match(makerScreen, /JXLReduceMotion\.disclosureBinding\(\$showingAdvanced, reduceMotion: reduceMotion\)/);
	assert.match(sceneScreen, /JXLReduceMotion\.disclosureBinding\(\$showingAdvanced, reduceMotion: reduceMotion\)/);
	assert.match(glitchScreen, /JXLReduceMotion\.disclosureBinding\(\$showingAdvanced, reduceMotion: reduceMotion\)/);

	assert.equal((cropSheet.match(/\.hoverEffect\(reduceMotion \? \.highlight : \.lift\)/g) || []).length, 2);

	assert.match(sceneRenderer, /JXLReduceMotion\.observeChanges/);
	assert.match(sceneScreen, /\.onChange\(of: reduceMotion\)\s*\{\s*_,\s*enabled\s+in/);
	assert.match(viewer, /\.onChange\(of: media\?\.id\)\s*\{\s*_,\s*_\s+in[\s\S]{0,120}?if reduceMotion \{\s*isPlaying = false\s*\}/);
});
