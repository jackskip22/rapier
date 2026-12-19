#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
import {readFileSync, writeFileSync, mkdirSync} from 'node:fs';
import {basename, dirname} from 'node:path';
import {stripOwn, ownCommentHits} from './own-comments.mjs';

const [source, out] = process.argv.slice(2);
if (!source || !out) throw new Error('usage: node tools/strip-for-package.mjs <source> <out>');
const text = stripOwn(basename(source), readFileSync(source, 'utf8'));
const hits = ownCommentHits(basename(source), text);
if (hits.length) console.log('NOTICE ' + source + ' still carries ' + hits.length + ' comments of ours, first at line ' + hits[0].line + ': ' + hits[0].text);
mkdirSync(dirname(out), {recursive: true});
writeFileSync(out, text);
