// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import {ownEditCases} from './witnesses/door-own-edit-attribution.mjs';

for (const [name, run] of Object.entries(ownEditCases)) test(name, run);
