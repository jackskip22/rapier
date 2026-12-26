// SPDX-License-Identifier: AGPL-3.0-only
import {createHash} from 'node:crypto';

export const JXL_LAST_PUBLISHED = '9.1.0';

export const JXL_HISTORY_BASELINE = Object.freeze({
	repository: 'jackskip22/rapier-jxl', ref: 'v9.1.0', source: 'GitHub Releases', fixture: 'jxl-published-notes.json',
	fixtureSha256: 'a61163929f5d5def3a9de0580f1112a9c1f36d38246d72df6161a6663c9d4395', firstVersion: '8.0.0',
	notes: Object.freeze({
		'8.0.0': 'a05be206c4c444894e94a4042823e6d3278810cbeebb2a12981eaa78c122e34a',
		'8.0.1': '22c7b47ec1c65b551b4e0a79115a5212fd9fdd2e1f1ef00ef378d3c43c48f0d8',
		'8.1.0': 'a7a95a4f46c76f284e6d7a83b91ab0d057a938f03ecb6f7d23523265b7aa9287',
		'8.2.0': '403b91a85a2f618cf2279d9acd39c730dfce87ec8d0be25cc3033fc2f982c4fd',
		'8.3.0': 'fa1e4e7c51e8ade93727317d14a04ffc92628811830e27601bc3c618c9f95379',
		'8.3.1': 'd19e32da5dea8358c5830b6ffbd49609b30feac90cd94b0b4c9a607fbbcaea08',
		'8.3.2': '9fa1b6d6924fd28ae17076e8b41825e825b214e4a18fd7f5989fcc127f461d0c',
		'8.3.3': 'e1d7927738c7af2f24f3da7d11cc0a713fe5f3bd911b238d7905304f15dafc06',
		'8.3.4': '11966165b57e4863786b623f54657773630a69ba99b7559e9dc9cbe6df37fa50',
		'8.3.5': 'eaafdf0fdb3ebd3e58cfd0fc34af3eecdab3525904bdf79281dd2f25a69a5713',
		'8.4.0': 'd2a44374ecd44aac4da410f086754c935d84f1913bbd04449f10d0f7d3ecd962',
		'8.4.1': '5b4df72c55188a1490d4872841d13de67f724d5001ac32bb4ae86dc24225796b',
		'8.5.0': 'c596316031377aebac87f54426f4e422940f843f97f300d72919fd653825129a',
		'9.0.0': '303dd4d2d5c17733f8f306e6ac52aad65cfd71e6a6f32bf3b57d5fc3975a7ce2',
		'9.1.0': '58496e3c1f10666d2d89ab992245e0673a37e921a8bd5c66448b050fcf2fab5e',
	}),
});

export const JXL_HISTORY_REWRITES = Object.freeze({
	'8.3.0': '928d9b18c9a1526d46fa7e4e8b77f158b33722f9199cfe2a5e387d96c1893ad9',
	'8.3.2': 'd162626c115c8fb00cd1b636e0cd280773d6b062de9042d7ed76a9b9ab16f349',
});

const sha256 = text => createHash('sha256').update(text.replace(/\r\n/g, '\n')).digest('hex');

export function jxlReleaseVersion(version) {
	return /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version) && Number(version.split('.')[0]) >= 8;
}

export function jxlPublishedWords(version, notes) {
	const actual = sha256(String(notes ?? '').trim());
	return actual === JXL_HISTORY_BASELINE.notes[version] || actual === JXL_HISTORY_REWRITES[version];
}

export function changelogSection(text, version) {
	const lines = text.split('\n');
	const start = lines.findIndex(line => line.startsWith('## ' + version + ' ') || line === '## ' + version);
	if (start < 0) return null;
	const end = lines.findIndex((line, index) => index > start && line.startsWith('## '));
	return lines.slice(start + 1, end < 0 ? undefined : end).join('\n').trim();
}
