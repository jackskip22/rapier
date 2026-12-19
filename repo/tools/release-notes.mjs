// SPDX-License-Identifier: AGPL-3.0-only
import {readFileSync, writeFileSync, existsSync} from 'node:fs';
import {changelogSection, changelogShapeHits} from './changelog.mjs';

export const notesPath = stage => stage + '.notes.md';
export const OBSIDIAN_NOTES_HEADING = 'JPEG XL for Obsidian';

export function sectionNotes(text, version, label = 'changelog') {
	if (typeof text !== 'string') throw new Error(label + ' ' + version + ': no CHANGELOG.md in the source.');
	const heading = text.split('\n').find(line => line === '## ' + version || line.startsWith('## ' + version + ' '));
	const body = changelogSection(text, version);
	if (!heading || !body) throw new Error(label + ' ' + version + ': CHANGELOG.md has no "## ' + version + '" section.');
	const long = plainNotesFaults(body);
	if (long.length) throw new Error(label + ' ' + version + ': release notes are a few plain words (his 14 Dec 19:53): ' + long.join('; '));
	return heading + '\n\n' + body + '\n';
}

export function plainNotesFaults(body) {
	const lines = String(body).split('\n').map(line => line.replace(/^[-*]\s+/, '').trim()).filter(Boolean);
	const faults = lines.filter(line => line.split(/\s+/).length > 12).map(line => 'over twelve words: "' + line.slice(0, 60) + '"');
	if (lines.length > 5) faults.push(lines.length + ' lines, five at most');
	for (const line of lines) if (/\b(comments?|source|refactor|works the same|under the hood)\b/i.test(line)) faults.push('about the source, not the person: "' + line.slice(0, 60) + '"');
	return faults;
}

export function notesFromMessage(message, version = null) {
	const lines = String(message).split('\n');
	const start = lines.findIndex(line => /^## \d+\.\d+\.\d+(?: |$)/.test(line) && (!version || line === '## ' + version || line.startsWith('## ' + version + ' ')));
	if (start < 0) return null;
	const end = lines.findIndex((line, index) => index > start && line.startsWith('## '));
	const body = lines.slice(start + 1, end < 0 ? undefined : end).join('\n').trim();
	if (!body) return null;
	return {version: /^## (\d+\.\d+\.\d+)/.exec(lines[start])[1], heading: lines[start], body};
}

export const releaseMessage = (subject, notes) => notes ? subject + '\n\n' + notes.trimEnd() : subject;

export async function notesFindings(notes) {
	const {voiceHits, BYTE_FLOURISH} = await import('./public-voice.mjs');
	const text = '# Changelog\n\n' + notes, lines = text.split('\n'), findings = [];
	for (const {line, match} of changelogShapeHits(text)) findings.push('notes line ' + (line - 2) + ': ' + match);
	for (const hit of voiceHits(text, 'CHANGELOG.md')) console.log('NOTICE notes line ' + (hit.line - 2) + ' [' + hit.kind + '] ' + hit.match + ', fix after the release');
	lines.forEach((line, index) => { const match = BYTE_FLOURISH.exec(line); if (match) console.log('NOTICE notes line ' + (index - 1) + ' [byte flourish] ' + match[0] + ', fix after the release'); });
	if (/__[A-Z][A-Z_0-9]*__/.test(notes)) findings.push('notes carry an unfilled placeholder ' + notes.match(/__[A-Z][A-Z_0-9]*__/)[0]);
	return findings;
}

export async function writeNotes(stage, notes, label) {
	if (existsSync(stage + '/CHANGELOG.md')) throw new Error(label + ': the staged tree carries a CHANGELOG.md; notes ship only in the GitHub Release.');
	const findings = await notesFindings(notes);
	if (findings.length) throw new Error(label + ': release notes refused:\n  ' + findings.join('\n  '));
	writeFileSync(notesPath(stage), notes);
	return notes;
}

export function readNotes(stage) {
	try { return readFileSync(notesPath(stage), 'utf8'); } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

export function notesShell(indent = '') {
	return [
		'escaped=$(printf \'%s\' "$version" | sed \'s/\\./\\\\./g\')',
		'release=$(git log -1 --format=%H -E --grep="^## $escaped( |\\$)" "$SHA")',
		'if [ -z "$release" ]; then echo "no commit at or before $SHA carries the $version notes" >&2; exit 1; fi',
		'git log -1 --format=%B "$release" | awk -v v="$version" \'f && /^## /{exit} f{print} $0 == "## " v || index($0, "## " v " ") == 1 {f=1}\' | sed -e \'/./,$!d\' > "$notes_file"',
		'if ! grep -q \'[^[:space:]]\' "$notes_file"; then echo "the $version notes are empty" >&2; exit 1; fi',
	].map(line => indent + line).join('\n');
}

export function notesMatch(section, body, {prefix = false} = {}) {
	if (typeof section !== 'string' || typeof body !== 'string') return false;
	const pattern = section.trim().split(/(__[A-Z][A-Z_0-9]*__)/).map((part, index) => index % 2 ? '[^\\n]+?' : part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('');
	return new RegExp('^' + pattern + (prefix ? '(?:\\n\\n[\\s\\S]*)?$' : '$')).test(body.replace(/\r\n/g, '\n').trim());
}
