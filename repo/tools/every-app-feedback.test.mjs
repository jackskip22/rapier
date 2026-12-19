// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {PARTS} from './parts.mjs';
import {WATERCOLOR_APP_SCRIPTS, strictMarkup} from './watercolor-profile.mjs';
import {WORDS as EMDASH_WORDS} from '../images/jxl/v7/examples/emdash/media-words.mjs';
import {FEEDBACK_WORDS, feedbackUrl} from '../shell/feedback-link.mjs';

test('Rapier, Watercolor, and shipped plug-ins expose Feedback title and Report button sending an offline-safe browser URL to feedback.html', () => {
	assert.equal(FEEDBACK_WORDS.title, 'Feedback');
	assert.equal(FEEDBACK_WORDS.report, 'Report');
	assert.equal(FEEDBACK_WORDS.ask, 'Report a bug or request a feature');
	assert.equal(FEEDBACK_WORDS.hint, '');
	const ui = readFileSync(new URL('../editor/ui.html', import.meta.url), 'utf8');
	assert.match(ui, /class="settings-section__title">feedback<\/div>/i);
	assert.match(ui, /id="feedback-report-open"[^>]*>report<\/button>/i);
	assert.ok(WATERCOLOR_APP_SCRIPTS.includes('editor/feedback.js'));
	assert.match(strictMarkup(ui, {app: true}), /id="feedback-report-open"/);
	assert.ok(PARTS.find(p => p.id === 'sheets').scripts.includes('editor/feedback.js'));
	const editorFeedback = readFileSync(new URL('../editor/feedback.js', import.meta.url), 'utf8');
	assert.match(editorFeedback, /<label class="feedback-label" for="feedback-message">Report a bug or request a feature<\/label>/);
	assert.doesNotMatch(editorFeedback, /<textarea[^>]*id="feedback-message"[^>]*placeholder=/i);
	assert.match(readFileSync(new URL('../draw/draw.js', import.meta.url), 'utf8'), /data-draw-act="appSettings"/);
	const url = feedbackUrl({kind: 'bug', message: 'Brush lag on stroke start', version: '1.3.0', source: 'watercolor'});
	assert.match(url, /^https:\/\/rapier\.website\/feedback#r=/);
	const payload = JSON.parse(Buffer.from(new URL(url).hash.slice(3), 'base64url').toString('utf8'));
	assert.equal(payload.source, 'watercolor');
	assert.equal(payload.kind, 'bug');
	const feedbackPage = readFileSync(new URL('../feedback.html', import.meta.url), 'utf8');
	assert.match(feedbackPage, /\/api\/feedback/);
	assert.match(feedbackPage, /<label for="message">Report a bug or request a feature<\/label>/);
	assert.doesNotMatch(feedbackPage, /<textarea[^>]*id="message"[^>]*placeholder=/i);
});

test('every human feedback form carries the exact reply note and external GitHub link', () => {
	const expectedNote = "All feedback is received and actioned, but I cannot reply to these anonymous reports. If you would like a response, or if you have a more serious bug or feature request, please open an issue or discussion on GitHub instead: github.com/jackskip22";
	const expectedLead = "All feedback is received and actioned, but I cannot reply to these anonymous reports. If you would like a response, or if you have a more serious bug or feature request, please open an issue or discussion on GitHub instead: ";
	assert.equal(FEEDBACK_WORDS.note, expectedNote);
	assert.equal(EMDASH_WORDS.feedbackNote, expectedNote);
	assert.equal(
		readFileSync(new URL('../jxl-obsidian/src/feedback-link.mjs', import.meta.url), 'utf8'),
		readFileSync(new URL('../shell/feedback-link.mjs', import.meta.url), 'utf8')
	);

	for (const [label, rel] of [
		['editor/feedback.js', '../editor/feedback.js'],
		['feedback.html', '../feedback.html'],
		['wordpress/rapier-jxl.php', '../images/jxl/v7/examples/wordpress/rapier-jxl.php'],
		['windows/converter/host.js', '../windows/converter/host.js'],
		['apps/opus-converter/Opus.html', '../../apps/opus-converter/Opus.html'],
		['apps/video-shrinker/src/template.html', '../../apps/video-shrinker/src/template.html'],
		['apps/video-shrinker/shrinker.html', '../../apps/video-shrinker/shrinker.html'],
	]) {
		const text = readFileSync(new URL(rel, import.meta.url), 'utf8');
		assert.ok(text.includes(expectedLead), label + ' carries note lead');
		assert.ok(text.includes('https://github.com/jackskip22'), label + ' links https://github.com/jackskip22');
		assert.ok(text.includes('github.com/jackskip22'), label + ' displays github.com/jackskip22');
	}

	for (const [label, rel, wordExpr] of [
		['jxl-obsidian/src/main.ts', '../jxl-obsidian/src/main.ts', 'W.note'],
		['jxl-vscode/src/feedback.ts', '../jxl-vscode/src/feedback.ts', 'W.note'],
		['jxl-figma/src/ui.ts', '../jxl-figma/src/ui.ts', 'FEEDBACK_WORDS.note'],
		['emdash/media-admin.mjs', '../images/jxl/v7/examples/emdash/media-admin.mjs', 'WORDS.feedbackNote'],
	]) {
		const text = readFileSync(new URL(rel, import.meta.url), 'utf8');
		assert.ok(text.includes(wordExpr), label + ' reads shared ' + wordExpr);
		assert.ok(text.includes('https://github.com/jackskip22'), label + ' links https://github.com/jackskip22');
	}

	for (const [label, rel] of [
		['ios-jpegxl JXLFeedback.swift', '../ios-jpegxl/JPEGXL/UI/JXLFeedback.swift'],
		['ios-opus OpusFeedback.swift', '../ios-opus/OpusConverter/Native/OpusFeedback.swift'],
		['ios WatercolorFeedbackSheet.swift', '../ios/Watercolor/Native/WatercolorFeedbackSheet.swift'],
	]) {
		const text = readFileSync(new URL(rel, import.meta.url), 'utf8');
		assert.equal(text.split(expectedNote).length - 1, 1, label + ' carries exact note once');
		assert.ok(text.includes('https://github.com/jackskip22'), label + ' links https://github.com/jackskip22');
		assert.ok(text.includes('attributedNote'), label + ' renders attributedNote');
	}

	const vscodeLinks = readFileSync(new URL('../vscode/src/links.ts', import.meta.url), 'utf8');
	const vscodeExt = readFileSync(new URL('../vscode/src/extension.ts', import.meta.url), 'utf8');
	assert.ok(vscodeLinks.includes('https://github.com/jackskip22'), 'vscode/src/links.ts routes https://github.com/jackskip22');
	assert.ok(vscodeExt.includes('https://github.com/jackskip22'), 'vscode/src/extension.ts opens https://github.com/jackskip22 externally');
});
