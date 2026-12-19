#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {buildWatercolorControls} from '../agent/controls.mjs';
import {IOS_OMITTED_DRAW_TOOLS} from './carried-palette.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..');

const SWIFT_KEYWORDS = new Set([
	'associatedtype', 'class', 'deinit', 'enum', 'extension', 'fileprivate', 'func', 'import',
	'init', 'inout', 'internal', 'let', 'open', 'operator', 'private', 'precedencegroup',
	'protocol', 'public', 'rethrows', 'static', 'struct', 'subscript', 'typealias', 'var',
	'break', 'case', 'catch', 'continue', 'default', 'defer', 'do', 'else', 'fallthrough',
	'for', 'guard', 'if', 'in', 'repeat', 'return', 'throw', 'switch', 'where', 'while',
	'as', 'false', 'is', 'nil', 'self', 'Self', 'super', 'throws', 'true', 'try', 'Type',
]);

function pascalIdentifier(raw) {
	const parts = String(raw)
		.replace(/^water\//, '')
		.split(/[^A-Za-z0-9]+/)
		.filter(Boolean);
	const joined = parts.map(part => part[0].toUpperCase() + part.slice(1)).join('');
	if (!joined) return 'Item';
	return /^[0-9]/.test(joined) ? 'Item' + joined : joined;
}

function camelCaseCaseName(raw) {
	const pascal = pascalIdentifier(raw);
	const camel = pascal[0].toLowerCase() + pascal.slice(1);
	return SWIFT_KEYWORDS.has(camel) ? '`' + camel + '`' : camel;
}

function swiftString(value) {
	return '"' + String(value)
		.replace(/\\/g, '\\\\')
		.replace(/"/g, '\\"')
		.replace(/\n/g, '\\n') + '"';
}

const CHOICE_ENUM_SPECS = Object.freeze({
	drawTool: {typeName: 'WatercolorDrawToolChoice', intentName: 'ChooseDrawToolIntent', title: 'Choose Canvas Tool', paramName: 'tool', paramTitle: 'Canvas Tool'},
	pigment: {typeName: 'WatercolorPigmentChoice', intentName: 'ChooseColorIntent', title: 'Choose Color', paramName: 'color', paramTitle: 'Color'},
	brush: {typeName: 'WatercolorBrushChoice', intentName: 'ChooseBrushIntent', title: 'Choose Brush', paramName: 'brush', paramTitle: 'Brush'},
	paper: {typeName: 'WatercolorPaperChoice', intentName: 'ChoosePaperIntent', title: 'Choose Paper', paramName: 'paper', paramTitle: 'Paper'},
	strength: {typeName: 'WatercolorStrengthChoice', intentName: 'ChooseStrengthIntent', title: 'Choose Strength', paramName: 'strength', paramTitle: 'Strength'},
	tool: {typeName: 'WatercolorToolChoice', intentName: 'ChooseToolIntent', title: 'Choose Tool', paramName: 'tool', paramTitle: 'Tool'},
});

const ACTION_INTENT_SPECS = Object.freeze({
	undo: {intentName: 'UndoPaintingIntent', title: 'Undo'},
	redo: {intentName: 'RedoPaintingIntent', title: 'Redo'},
	clear: {intentName: 'ClearPaintingIntent', title: 'Clear Painting'},
	new: {intentName: 'NewPaintingIntent', title: 'New Painting'},
	open: {intentName: 'OpenPaintingIntent', title: 'Open Painting'},
	save: {intentName: 'SavePaintingIntent', title: 'Save Painting'},
	share: {intentName: 'SharePaintingIntent', title: 'Share Painting'},
	timelapse: {intentName: 'TimelapsePaintingIntent', title: 'Make Time-lapse'},
	set: {intentName: 'SetPaintingLayerIntent', title: 'Set Layer'},
});

export function generateWatercolorIntentsSwift(registry = buildWatercolorControls()) {
	const lines = [
		'// SPDX-License-Identifier: AGPL-3.0-only',
		'// Generated from repo/agent/controls.mjs by repo/tools/ios-intents.mjs. Do not edit by hand.',
		'import AppIntents',
		'import Foundation',
		'',
	];

	for (const control of registry.controls) {
		if (control.kind !== 'choice') continue;
		const spec = CHOICE_ENUM_SPECS[control.id] || {
			typeName: 'Watercolor' + pascalIdentifier(control.id) + 'Choice',
			intentName: 'Choose' + pascalIdentifier(control.id) + 'Intent',
			title: 'Choose ' + control.label,
			paramName: 'choice',
			paramTitle: control.label,
		};
		const omitted = control.id === 'drawTool' ? new Set(IOS_OMITTED_DRAW_TOOLS) : null;
		const items = (registry.options[control.options] || []).filter(option => !omitted?.has(option.id));
		lines.push(`enum ${spec.typeName}: String, AppEnum, CaseIterable, Sendable {`);
		for (const option of items) {
			lines.push(`    case ${camelCaseCaseName(option.id)} = ${swiftString(option.id)}`);
		}
		lines.push('');
		lines.push('    static var typeDisplayRepresentation: TypeDisplayRepresentation {');
		lines.push(`        TypeDisplayRepresentation(name: ${swiftString(control.label)})`);
		lines.push('    }');
		lines.push('');
		lines.push(`    static var caseDisplayRepresentations: [${spec.typeName}: DisplayRepresentation] {`);
		lines.push('        [');
		for (const option of items) {
			lines.push(`            .${camelCaseCaseName(option.id)}: DisplayRepresentation(title: ${swiftString(option.label)}),`);
		}
		lines.push('        ]');
		lines.push('    }');
		lines.push('}');
		lines.push('');

		lines.push(`struct ${spec.intentName}: AppIntent {`);
		lines.push(`    static var title: LocalizedStringResource = ${swiftString(spec.title)}`);
		lines.push(`    static var description = IntentDescription(${swiftString(spec.title + ' in Watercolor.')})`);
		lines.push('    static var openAppWhenRun: Bool = true');
		lines.push('');
		lines.push(`    @Parameter(title: ${swiftString(spec.paramTitle)})`);
		lines.push(`    var ${spec.paramName}: ${spec.typeName}`);
		lines.push('');
		lines.push('    init() {}');
		lines.push(`    init(${spec.paramName}: ${spec.typeName}) {`);
		lines.push(`        self.${spec.paramName} = ${spec.paramName}`);
		lines.push('    }');
		lines.push('');
		lines.push('    @MainActor');
		lines.push('    func perform() async throws -> some IntentResult {');
		lines.push(`        try await WatercolorIntentDispatcher.shared.performControl(id: ${swiftString(control.id)}, value: .string(${spec.paramName}.rawValue))`);
		lines.push('        return .result()');
		lines.push('    }');
		lines.push('}');
		lines.push('');
	}

	for (const control of registry.controls) {
		if (control.kind !== 'action') continue;
		const spec = ACTION_INTENT_SPECS[control.id];
		if (!spec) continue;
		lines.push(`struct ${spec.intentName}: AppIntent {`);
		lines.push(`    static var title: LocalizedStringResource = ${swiftString(spec.title)}`);
		lines.push(`    static var description = IntentDescription(${swiftString(spec.title + ' in Watercolor.')})`);
		lines.push('    static var openAppWhenRun: Bool = true');
		lines.push('');
		lines.push('    init() {}');
		lines.push('');
		lines.push('    @MainActor');
		lines.push('    func perform() async throws -> some IntentResult {');
		lines.push(`        try await WatercolorIntentDispatcher.shared.performControl(id: ${swiftString(control.id)}, value: nil)`);
		lines.push('        return .result()');
		lines.push('    }');
		lines.push('}');
		lines.push('');
	}

	lines.push('struct WatercolorShortcutsProvider: AppShortcutsProvider {');
	lines.push('    @AppShortcutsBuilder');
	lines.push('    static var appShortcuts: [AppShortcut] {');
	lines.push('            AppShortcut(');
	lines.push('                intent: UndoPaintingIntent(),');
	lines.push('                phrases: ["Undo in \\(.applicationName)", "Undo stroke in \\(.applicationName)"],');
	lines.push('                shortTitle: "Undo",');
	lines.push('                systemImageName: "arrow.uturn.backward"');
	lines.push('            )');
	lines.push('            AppShortcut(');
	lines.push('                intent: SavePaintingIntent(),');
	lines.push('                phrases: ["Save painting in \\(.applicationName)", "Save in \\(.applicationName)"],');
	lines.push('                shortTitle: "Save Painting",');
	lines.push('                systemImageName: "square.and.arrow.down"');
	lines.push('            )');
	lines.push('            AppShortcut(');
	lines.push('                intent: SharePaintingIntent(),');
	lines.push('                phrases: ["Share painting in \\(.applicationName)", "Share in \\(.applicationName)"],');
	lines.push('                shortTitle: "Share Painting",');
	lines.push('                systemImageName: "square.and.arrow.up"');
	lines.push('            )');
	lines.push('            AppShortcut(');
	lines.push('                intent: ChooseColorIntent(),');
	lines.push('                phrases: ["Choose \\(\\.$color) in \\(.applicationName)", "Paint with \\(\\.$color) in \\(.applicationName)"],');
	lines.push('                shortTitle: "Choose Color",');
	lines.push('                systemImageName: "paintpalette"');
	lines.push('            )');
	lines.push('            AppShortcut(');
	lines.push('                intent: ChooseBrushIntent(),');
	lines.push('                phrases: ["Choose \\(\\.$brush) in \\(.applicationName)", "Paint with \\(\\.$brush) in \\(.applicationName)"],');
	lines.push('                shortTitle: "Choose Brush",');
	lines.push('                systemImageName: "paintbrush.pointed"');
	lines.push('            )');
	lines.push('    }');
	lines.push('}');
	lines.push('');

	return lines.join('\n');
}

function defaultOutputPath() {
	const direct = join(repoRoot, 'ios', 'Watercolor', 'Generated', 'WatercolorIntents.swift');
	if (existsSync(join(repoRoot, 'ios'))) return direct;
	const splitPacket = resolve(repoRoot, '..', '..', 'ios-shell', 'repo', 'ios', 'Watercolor', 'Generated', 'WatercolorIntents.swift');
	if (existsSync(resolve(repoRoot, '..', '..', 'ios-shell', 'repo', 'ios'))) return splitPacket;
	return direct;
}

function parseArgs(argv) {
	let check = false;
	let outPath = null;
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === '--check') check = true;
		else if (arg === '--out') outPath = resolve(argv[++i]);
		else throw new Error('Unknown argument: ' + arg);
	}
	return {check, outPath: outPath || defaultOutputPath()};
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const {check, outPath} = parseArgs(process.argv.slice(2));
	const expected = generateWatercolorIntentsSwift();
	if (check) {
		if (!existsSync(outPath)) {
			console.error('Missing generated App Intents file: ' + outPath);
			process.exit(1);
		}
		const actual = readFileSync(outPath, 'utf8');
		if (actual !== expected) {
			console.error('Stale generated App Intents file: ' + outPath + ' (run node repo/tools/ios-intents.mjs)');
			process.exit(1);
		}
		console.log('ios-intents: up to date (' + outPath + ')');
	} else {
		mkdirSync(dirname(outPath), {recursive: true});
		writeFileSync(outPath, expected, 'utf8');
		console.log('ios-intents: wrote ' + outPath);
	}
}
