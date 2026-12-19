// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';

const css = readFileSync(new URL('../spec/markdown-style.css', import.meta.url), 'utf8');
const doc = readFileSync(new URL('../../docs/markdown-standard.md', import.meta.url), 'utf8');
const rule = tag => new RegExp('(?:^|\\n)& ' + tag + '\\{([^}]*)\\}').exec(css)?.[1] || '';
const size = tag => { const body = rule(tag); const times = /font-size:calc\(var\(--md-text-body\) \* ([\d.]+)\)/.exec(body); return times ? Number(times[1]) : /font-size:var\(--md-text-body\)/.test(body) ? 1 : NaN; };
const lines = tag => { const times = /line-height:calc\(var\(--md-line\) \* ([\d.]+)\)/.exec(rule(tag)); return times ? Number(times[1]) : 1; };
const row = label => doc.split('\n').find(line => line.startsWith('| ' + label + ' |'))?.split('|').map(cell => cell.trim()) || [];

test('the standard states the heading sizes the reference style draws', () => {
	const [, , h1Size, h1Line] = row('h1');
	assert.equal(Number(h1Size), size('h1'));
	assert.equal(h1Line, lines('h1') + ' lines');
	const [, , h23Size, h23Line] = row('h2, h3');
	assert.deepEqual(h23Size.split(', ').map(Number), [size('h2'), size('h3')]);
	assert.equal(h23Line, lines('h2') + ' lines');
	assert.equal(lines('h2'), lines('h3'));
	const [, , h456Size] = row('h4, h5, h6');
	assert.deepEqual(h456Size.split(', ').map(Number), [size('h4'), size('h5'), size('h6')]);
});

const gap = name => { const found = new RegExp('--md-gap-' + name + ':calc\\(var\\(--md-text-body\\) \\* (\\d+) / 17\\.6\\)').exec(css); return found ? Number(found[1]) : NaN; };
const cell = (label, at) => row(label)[at] || '';

test('the standard states the spaces the reference style draws', () => {
	assert.equal(cell('Paragraph', 4), gap('paragraph') + ' px after');
	assert.equal(cell('h1', 4), gap('heading-before') + ' px before, ' + gap('heading-after') + ' after');
	assert.equal(cell('h4, h5, h6', 4), gap('heading-before') + ' px before, ' + gap('heading-after') + ' after');
	assert.equal(cell('Other blocks', 4), gap('block') + ' px after');
	assert.equal(cell('h4, h5, h6', 3), lines('h4') + ' line');
});
