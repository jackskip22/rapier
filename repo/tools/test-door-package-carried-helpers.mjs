// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import {carriedPackageCase} from './witnesses/door-package-carried-helpers.mjs';

test('a carried package begins with its own usable embed helpers', carriedPackageCase);
