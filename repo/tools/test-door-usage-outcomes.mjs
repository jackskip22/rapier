// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import {usageCases} from './witnesses/door-usage-outcomes.mjs';

for (const [name, run] of Object.entries(usageCases)) test(name, run);
