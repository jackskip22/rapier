// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFileSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

import {
	HEIC_VERSION,
	HEIC_FILES,
	isHeic,
	isHeicLoaded,
	parseHeicMeta,
	heicBitDepth,
	heicIcc,
	heicCicp,
	extractHeicMetadata,
	carryHeicMetadata,
	decodeHeic,
	resetHeicWorker,
	heicToBitmap,
	heicToBlob,
	heicToBlobUrl,
} from '../images/heic.mjs';
import {pixelsOf, cropPixels} from '../jxl/large-photo.mjs';
import {embeddedProfile, displayP3Profile} from '../jxl/profile.mjs';
import {metadataOf} from '../jxl/meta.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const fromB64 = s => new Uint8Array(Buffer.from(s, 'base64'));

const HEVC_8BIT_RED_BLUE = {
	hvcC: fromB64('AQQIAAAAn6gAAAAAHvAA/P34+AAAAwOgAAEAF0ABDAH//wQIAAADAJ+oAAADAAAeugJAoQABACdCAQEECAAAAwCfqAAAAwAAHqAggxZbq5MrwFoCAAADAAIAAAMAMhCiAAEABkQBwXPAiQ=='),
	sample: fromB64('AAAI7k4BBf//////////6Syi3gm1F0fbu1Wk/n/C/E54MjY1IChidWlsZCAxOTkpIC0gMy41KzEtZjBjMTAyMmI2OltMaW51eF1bR0NDIDEyLjIuMF1bNjQgYml0XSA4Yml0KzEwYml0KzEyYml0IC0gSC4yNjUvSEVWQyBjb2RlYyAtIENvcHlyaWdodCAyMDEzLTIwMTggKGMpIE11bHRpY29yZXdhcmUsIEluYyAtIGh0dHA6Ly94MjY1Lm9yZyAtIG9wdGlvbnM6IGNwdWlkPTExMTEwMzkgZnJhbWUtdGhyZWFkcz0xIG5vLXdwcCBuby1wbW9kZSBuby1wbWUgbm8tcHNuciBuby1zc2ltIGxvZy1sZXZlbD0tMSBiaXRkZXB0aD04IGlucHV0LWNzcD0xIGZwcz0yNS8xIGlucHV0LXJlcz02NHg0OCBpbnRlcmxhY2U9MCB0b3RhbC1mcmFtZXM9MCBsZXZlbC1pZGM9MCBoaWdoLXRpZXI9MSB1aGQtYmQ9MCByZWY9MSBuby1hbGxvdy1ub24tY29uZm9ybWFuY2UgcmVwZWF0LWhlYWRlcnMgYW5uZXhiIG5vLWF1ZCBuby1ocmQgaW5mbyBoYXNoPTAgbm8tdGVtcG9yYWwtbGF5ZXJzIG5vLW9wZW4tZ29wIG1pbi1rZXlpbnQ9MSBrZXlpbnQ9MSBnb3AtbG9va2FoZWFkPTAgYmZyYW1lcz0wIGItYWRhcHQ9MCBuby1iLXB5cmFtaWQgYmZyYW1lLWJpYXM9MCByYy1sb29rYWhlYWQ9MCBsb29rYWhlYWQtc2xpY2VzPTAgc2NlbmVjdXQ9MCBoaXN0LXNjZW5lY3V0PTAgcmFkbD0wIG5vLXNwbGljZSBuby1pbnRyYS1yZWZyZXNoIGN0dT0zMiBtaW4tY3Utc2l6ZT04IG5vLXJlY3Qgbm8tYW1wIG1heC10dS1zaXplPTMyIHR1LWludGVyLWRlcHRoPTEgdHUtaW50cmEtZGVwdGg9MSBsaW1pdC10dT0wIHJkb3EtbGV2ZWw9MCBkeW5hbWljLXJkPTAuMDAgbm8tc3NpbS1yZCBzaWduaGlkZSBuby10c2tpcCBuci1pbnRyYT0wIG5yLWludGVyPTAgbm8tY29uc3RyYWluZWQtaW50cmEgc3Ryb25nLWludHJhLXNtb290aGluZyBtYXgtbWVyZ2U9MyBsaW1pdC1yZWZzPTEgbm8tbGltaXQtbW9kZXMgbWU9MSBzdWJtZT0yIG1lcmFuZ2U9NTcgdGVtcG9yYWwtbXZwIG5vLWZyYW1lLWR1cCBuby1obWUgbm8td2VpZ2h0cCBuby13ZWlnaHRiIG5vLWFuYWx5emUtc3JjLXBpY3MgZGVibG9jaz0wOjAgc2FvIG5vLXNhby1ub24tZGVibG9jayByZD0zIHNlbGVjdGl2ZS1zYW89NCBlYXJseS1za2lwIHJza2lwIG5vLWZhc3QtaW50cmEgbm8tdHNraXAtZmFzdCBuby1jdS1sb3NzbGVzcyBiLWludHJhIG5vLXNwbGl0cmQtc2tpcCByZHBlbmFsdHk9MCBwc3ktcmQ9Mi4wMCBwc3ktcmRvcT0wLjAwIG5vLXJkLXJlZmluZSBuby1sb3NzbGVzcyBjYnFwb2Zmcz0wIGNycXBvZmZzPTAgcmM9Y3JmIGNyZj0yOC4wIHFjb21wPTAuNjAgcXBzdGVwPTQgc3RhdHMtd3JpdGU9MCBzdGF0cy1yZWFkPTAgaXByYXRpbz0xLjQwIGFxLW1vZGU9MiBhcS1zdHJlbmd0aD0xLjAwIG5vLWN1dHJlZSB6b25lLWNvdW50PTAgbm8tc3RyaWN0LWNiciBxZy1zaXplPTMyIG5vLXJjLWdyYWluIHFwbWF4PTY5IHFwbWluPTAgbm8tY29uc3QtdmJ2IHNhcj0xIG92ZXJzY2FuPTAgdmlkZW9mb3JtYXQ9NSByYW5nZT0wIGNvbG9ycHJpbT0yIHRyYW5zZmVyPTIgY29sb3JtYXRyaXg9MiBjaHJvbWFsb2M9MCBkaXNwbGF5LXdpbmRvdz0wIGNsbD0wLDAgbWluLWx1bWE9MCBtYXgtbHVtYT0yNTUgbG9nMi1tYXgtcG9jLWxzYj04IHZ1aS10aW1pbmctaW5mbyB2dWktaHJkLWluZm8gc2xpY2VzPTEgbm8tb3B0LXFwLXBwcyBuby1vcHQtcmVmLWxpc3QtbGVuZ3RoLXBwcyBuby1tdWx0aS1wYXNzLW9wdC1ycHMgc2NlbmVjdXQtYmlhcz0wLjA1IGhpc3QtdGhyZXNob2xkPTAuMDMgbm8tb3B0LWN1LWRlbHRhLXFwIG5vLWFxLW1vdGlvbiBuby1oZHIxMCBuby1oZHIxMC1vcHQgbm8tZGhkcjEwLW9wdCBuby1pZHItcmVjb3Zlcnktc2VpIGFuYWx5c2lzLXJldXNlLWxldmVsPTAgYW5hbHlzaXMtc2F2ZS1yZXVzZS1sZXZlbD0wIGFuYWx5c2lzLWxvYWQtcmV1c2UtbGV2ZWw9MCBzY2FsZS1mYWN0b3I9MCByZWZpbmUtaW50cmE9MCByZWZpbmUtaW50ZXI9MCByZWZpbmUtbXY9MSByZWZpbmUtY3R1LWRpc3RvcnRpb249MCBuby1saW1pdC1zYW8gY3R1LWluZm89MCBuby1sb3dwYXNzLWRjdCByZWZpbmUtYW5hbHlzaXMtdHlwZT0wIGNvcHktcGljPTEgbWF4LWF1c2l6ZS1mYWN0b3I9MS4wIG5vLWR5bmFtaWMtcmVmaW5lIG5vLXNpbmdsZS1zZWkgbm8taGV2Yy1hcSBuby1zdnQgbm8tZmllbGQgcXAtYWRhcHRhdGlvbi1yYW5nZT0xLjAwIHNjZW5lY3V0LWF3YXJlLXFwPTBjb25mb3JtYW5jZS13aW5kb3ctb2Zmc2V0cyByaWdodD0wIGJvdHRvbT0wIGRlY29kZXItbWF4LXJhdGU9MCBuby12YnYtbGl2ZS1tdWx0aS1wYXNzgAAAACAoAa949wQD/9uj/+0n0vbDfv//XWUvukxf6jRkj4M83A=='),
};
const HEVC_8BIT_THUMB = {
	hvcC: fromB64('AQQIAAAAn6gAAAAAHvAA/P34+AAAAwOgAAEAF0ABDAH//wQIAAADAJ+oAAADAAAeugJAoQABACdCAQEECAAAAwCfqAAAAwAAHqBCCFlurkyvAWgIAAADAAgAAAMAyECiAAEABkQBwXPAiQ=='),
	sample: fromB64('AAAI7k4BBf//////////6Syi3gm1F0fbu1Wk/n/C/E54MjY1IChidWlsZCAxOTkpIC0gMy41KzEtZjBjMTAyMmI2OltMaW51eF1bR0NDIDEyLjIuMF1bNjQgYml0XSA4Yml0KzEwYml0KzEyYml0IC0gSC4yNjUvSEVWQyBjb2RlYyAtIENvcHlyaWdodCAyMDEzLTIwMTggKGMpIE11bHRpY29yZXdhcmUsIEluYyAtIGh0dHA6Ly94MjY1Lm9yZyAtIG9wdGlvbnM6IGNwdWlkPTExMTEwMzkgZnJhbWUtdGhyZWFkcz0xIG5vLXdwcCBuby1wbW9kZSBuby1wbWUgbm8tcHNuciBuby1zc2ltIGxvZy1sZXZlbD0tMSBiaXRkZXB0aD04IGlucHV0LWNzcD0xIGZwcz0yNS8xIGlucHV0LXJlcz0zMngzMiBpbnRlcmxhY2U9MCB0b3RhbC1mcmFtZXM9MCBsZXZlbC1pZGM9MCBoaWdoLXRpZXI9MSB1aGQtYmQ9MCByZWY9MSBuby1hbGxvdy1ub24tY29uZm9ybWFuY2UgcmVwZWF0LWhlYWRlcnMgYW5uZXhiIG5vLWF1ZCBuby1ocmQgaW5mbyBoYXNoPTAgbm8tdGVtcG9yYWwtbGF5ZXJzIG5vLW9wZW4tZ29wIG1pbi1rZXlpbnQ9MSBrZXlpbnQ9MSBnb3AtbG9va2FoZWFkPTAgYmZyYW1lcz0wIGItYWRhcHQ9MCBuby1iLXB5cmFtaWQgYmZyYW1lLWJpYXM9MCByYy1sb29rYWhlYWQ9MCBsb29rYWhlYWQtc2xpY2VzPTAgc2NlbmVjdXQ9MCBoaXN0LXNjZW5lY3V0PTAgcmFkbD0wIG5vLXNwbGljZSBuby1pbnRyYS1yZWZyZXNoIGN0dT0zMiBtaW4tY3Utc2l6ZT04IG5vLXJlY3Qgbm8tYW1wIG1heC10dS1zaXplPTMyIHR1LWludGVyLWRlcHRoPTEgdHUtaW50cmEtZGVwdGg9MSBsaW1pdC10dT0wIHJkb3EtbGV2ZWw9MCBkeW5hbWljLXJkPTAuMDAgbm8tc3NpbS1yZCBzaWduaGlkZSBuby10c2tpcCBuci1pbnRyYT0wIG5yLWludGVyPTAgbm8tY29uc3RyYWluZWQtaW50cmEgc3Ryb25nLWludHJhLXNtb290aGluZyBtYXgtbWVyZ2U9MyBsaW1pdC1yZWZzPTEgbm8tbGltaXQtbW9kZXMgbWU9MSBzdWJtZT0yIG1lcmFuZ2U9NTcgdGVtcG9yYWwtbXZwIG5vLWZyYW1lLWR1cCBuby1obWUgbm8td2VpZ2h0cCBuby13ZWlnaHRiIG5vLWFuYWx5emUtc3JjLXBpY3MgZGVibG9jaz0wOjAgc2FvIG5vLXNhby1ub24tZGVibG9jayByZD0zIHNlbGVjdGl2ZS1zYW89NCBlYXJseS1za2lwIHJza2lwIG5vLWZhc3QtaW50cmEgbm8tdHNraXAtZmFzdCBuby1jdS1sb3NzbGVzcyBiLWludHJhIG5vLXNwbGl0cmQtc2tpcCByZHBlbmFsdHk9MCBwc3ktcmQ9Mi4wMCBwc3ktcmRvcT0wLjAwIG5vLXJkLXJlZmluZSBuby1sb3NzbGVzcyBjYnFwb2Zmcz0wIGNycXBvZmZzPTAgcmM9Y3JmIGNyZj0yOC4wIHFjb21wPTAuNjAgcXBzdGVwPTQgc3RhdHMtd3JpdGU9MCBzdGF0cy1yZWFkPTAgaXByYXRpbz0xLjQwIGFxLW1vZGU9MiBhcS1zdHJlbmd0aD0xLjAwIG5vLWN1dHJlZSB6b25lLWNvdW50PTAgbm8tc3RyaWN0LWNiciBxZy1zaXplPTMyIG5vLXJjLWdyYWluIHFwbWF4PTY5IHFwbWluPTAgbm8tY29uc3QtdmJ2IHNhcj0xIG92ZXJzY2FuPTAgdmlkZW9mb3JtYXQ9NSByYW5nZT0wIGNvbG9ycHJpbT0yIHRyYW5zZmVyPTIgY29sb3JtYXRyaXg9MiBjaHJvbWFsb2M9MCBkaXNwbGF5LXdpbmRvdz0wIGNsbD0wLDAgbWluLWx1bWE9MCBtYXgtbHVtYT0yNTUgbG9nMi1tYXgtcG9jLWxzYj04IHZ1aS10aW1pbmctaW5mbyB2dWktaHJkLWluZm8gc2xpY2VzPTEgbm8tb3B0LXFwLXBwcyBuby1vcHQtcmVmLWxpc3QtbGVuZ3RoLXBwcyBuby1tdWx0aS1wYXNzLW9wdC1ycHMgc2NlbmVjdXQtYmlhcz0wLjA1IGhpc3QtdGhyZXNob2xkPTAuMDMgbm8tb3B0LWN1LWRlbHRhLXFwIG5vLWFxLW1vdGlvbiBuby1oZHIxMCBuby1oZHIxMC1vcHQgbm8tZGhkcjEwLW9wdCBuby1pZHItcmVjb3Zlcnktc2VpIGFuYWx5c2lzLXJldXNlLWxldmVsPTAgYW5hbHlzaXMtc2F2ZS1yZXVzZS1sZXZlbD0wIGFuYWx5c2lzLWxvYWQtcmV1c2UtbGV2ZWw9MCBzY2FsZS1mYWN0b3I9MCByZWZpbmUtaW50cmE9MCByZWZpbmUtaW50ZXI9MCByZWZpbmUtbXY9MSByZWZpbmUtY3R1LWRpc3RvcnRpb249MCBuby1saW1pdC1zYW8gY3R1LWluZm89MCBuby1sb3dwYXNzLWRjdCByZWZpbmUtYW5hbHlzaXMtdHlwZT0wIGNvcHktcGljPTEgbWF4LWF1c2l6ZS1mYWN0b3I9MS4wIG5vLWR5bmFtaWMtcmVmaW5lIG5vLXNpbmdsZS1zZWkgbm8taGV2Yy1hcSBuby1zdnQgbm8tZmllbGQgcXAtYWRhcHRhdGlvbi1yYW5nZT0xLjAwIHNjZW5lY3V0LWF3YXJlLXFwPTBjb25mb3JtYW5jZS13aW5kb3ctb2Zmc2V0cyByaWdodD0wIGJvdHRvbT0wIGRlY29kZXItbWF4LXJhdGU9MCBuby12YnYtbGl2ZS1tdWx0aS1wYXNzgAAAABEoAa949wQD/9uj/+zJH+iJwA=='),
};
const HEVC_10BIT_GRAD = {
	hvcC: fromB64('AQQIAAAAnagAAAAAHvAA/P36+gAAAwOgAAEAF0ABDAH//wQIAAADAJ2oAAADAAAeugJAoQABACdCAQEECAAAAwCdqAAAAwAAHqAggxNlurkyvAWgIAAAAwAgAAADAyGiAAEABkQBwXPAiQ=='),
	sample: fromB64('AAAI5U4BBf//////////4Cyi3gm1F0fbu1Wk/n/C/E54MjY1IChidWlsZCAxOTkpIC0gMy41KzEtZjBjMTAyMmI2OltMaW51eF1bR0NDIDEyLjIuMF1bNjQgYml0XSAxMGJpdCAtIEguMjY1L0hFVkMgY29kZWMgLSBDb3B5cmlnaHQgMjAxMy0yMDE4IChjKSBNdWx0aWNvcmV3YXJlLCBJbmMgLSBodHRwOi8veDI2NS5vcmcgLSBvcHRpb25zOiBjcHVpZD0xMTExMDM5IGZyYW1lLXRocmVhZHM9MSBuby13cHAgbm8tcG1vZGUgbm8tcG1lIG5vLXBzbnIgbm8tc3NpbSBsb2ctbGV2ZWw9LTEgYml0ZGVwdGg9MTAgaW5wdXQtY3NwPTEgZnBzPTI1LzEgaW5wdXQtcmVzPTY0eDQ4IGludGVybGFjZT0wIHRvdGFsLWZyYW1lcz0wIGxldmVsLWlkYz0wIGhpZ2gtdGllcj0xIHVoZC1iZD0wIHJlZj0xIG5vLWFsbG93LW5vbi1jb25mb3JtYW5jZSByZXBlYXQtaGVhZGVycyBhbm5leGIgbm8tYXVkIG5vLWhyZCBpbmZvIGhhc2g9MCBuby10ZW1wb3JhbC1sYXllcnMgbm8tb3Blbi1nb3AgbWluLWtleWludD0xIGtleWludD0xIGdvcC1sb29rYWhlYWQ9MCBiZnJhbWVzPTAgYi1hZGFwdD0wIG5vLWItcHlyYW1pZCBiZnJhbWUtYmlhcz0wIHJjLWxvb2thaGVhZD0wIGxvb2thaGVhZC1zbGljZXM9MCBzY2VuZWN1dD0wIGhpc3Qtc2NlbmVjdXQ9MCByYWRsPTAgbm8tc3BsaWNlIG5vLWludHJhLXJlZnJlc2ggY3R1PTMyIG1pbi1jdS1zaXplPTggbm8tcmVjdCBuby1hbXAgbWF4LXR1LXNpemU9MzIgdHUtaW50ZXItZGVwdGg9MSB0dS1pbnRyYS1kZXB0aD0xIGxpbWl0LXR1PTAgcmRvcS1sZXZlbD0wIGR5bmFtaWMtcmQ9MC4wMCBuby1zc2ltLXJkIHNpZ25oaWRlIG5vLXRza2lwIG5yLWludHJhPTAgbnItaW50ZXI9MCBuby1jb25zdHJhaW5lZC1pbnRyYSBzdHJvbmctaW50cmEtc21vb3RoaW5nIG1heC1tZXJnZT0zIGxpbWl0LXJlZnM9MSBuby1saW1pdC1tb2RlcyBtZT0xIHN1Ym1lPTIgbWVyYW5nZT01NyB0ZW1wb3JhbC1tdnAgbm8tZnJhbWUtZHVwIG5vLWhtZSBuby13ZWlnaHRwIG5vLXdlaWdodGIgbm8tYW5hbHl6ZS1zcmMtcGljcyBkZWJsb2NrPTA6MCBzYW8gbm8tc2FvLW5vbi1kZWJsb2NrIHJkPTMgc2VsZWN0aXZlLXNhbz00IGVhcmx5LXNraXAgcnNraXAgbm8tZmFzdC1pbnRyYSBuby10c2tpcC1mYXN0IG5vLWN1LWxvc3NsZXNzIGItaW50cmEgbm8tc3BsaXRyZC1za2lwIHJkcGVuYWx0eT0wIHBzeS1yZD0yLjAwIHBzeS1yZG9xPTAuMDAgbm8tcmQtcmVmaW5lIG5vLWxvc3NsZXNzIGNicXBvZmZzPTAgY3JxcG9mZnM9MCByYz1jcmYgY3JmPTI4LjAgcWNvbXA9MC42MCBxcHN0ZXA9NCBzdGF0cy13cml0ZT0wIHN0YXRzLXJlYWQ9MCBpcHJhdGlvPTEuNDAgYXEtbW9kZT0yIGFxLXN0cmVuZ3RoPTEuMDAgbm8tY3V0cmVlIHpvbmUtY291bnQ9MCBuby1zdHJpY3QtY2JyIHFnLXNpemU9MzIgbm8tcmMtZ3JhaW4gcXBtYXg9NjkgcXBtaW49MCBuby1jb25zdC12YnYgc2FyPTEgb3ZlcnNjYW49MCB2aWRlb2Zvcm1hdD01IHJhbmdlPTAgY29sb3JwcmltPTIgdHJhbnNmZXI9MiBjb2xvcm1hdHJpeD0yIGNocm9tYWxvYz0wIGRpc3BsYXktd2luZG93PTAgY2xsPTAsMCBtaW4tbHVtYT0wIG1heC1sdW1hPTEwMjMgbG9nMi1tYXgtcG9jLWxzYj04IHZ1aS10aW1pbmctaW5mbyB2dWktaHJkLWluZm8gc2xpY2VzPTEgbm8tb3B0LXFwLXBwcyBuby1vcHQtcmVmLWxpc3QtbGVuZ3RoLXBwcyBuby1tdWx0aS1wYXNzLW9wdC1ycHMgc2NlbmVjdXQtYmlhcz0wLjA1IGhpc3QtdGhyZXNob2xkPTAuMDMgbm8tb3B0LWN1LWRlbHRhLXFwIG5vLWFxLW1vdGlvbiBuby1oZHIxMCBuby1oZHIxMC1vcHQgbm8tZGhkcjEwLW9wdCBuby1pZHItcmVjb3Zlcnktc2VpIGFuYWx5c2lzLXJldXNlLWxldmVsPTAgYW5hbHlzaXMtc2F2ZS1yZXVzZS1sZXZlbD0wIGFuYWx5c2lzLWxvYWQtcmV1c2UtbGV2ZWw9MCBzY2FsZS1mYWN0b3I9MCByZWZpbmUtaW50cmE9MCByZWZpbmUtaW50ZXI9MCByZWZpbmUtbXY9MSByZWZpbmUtY3R1LWRpc3RvcnRpb249MCBuby1saW1pdC1zYW8gY3R1LWluZm89MCBuby1sb3dwYXNzLWRjdCByZWZpbmUtYW5hbHlzaXMtdHlwZT0wIGNvcHktcGljPTEgbWF4LWF1c2l6ZS1mYWN0b3I9MS4wIG5vLWR5bmFtaWMtcmVmaW5lIG5vLXNpbmdsZS1zZWkgbm8taGV2Yy1hcSBuby1zdnQgbm8tZmllbGQgcXAtYWRhcHRhdGlvbi1yYW5nZT0xLjAwIHNjZW5lY3V0LWF3YXJlLXFwPTBjb25mb3JtYW5jZS13aW5kb3ctb2Zmc2V0cyByaWdodD0wIGJvdHRvbT0wIGRlY29kZXItbWF4LXJhdGU9MCBuby12YnYtbGl2ZS1tdWx0aS1wYXNzgAAAACwoAa949+qEBQnjzmkKdZ48rIwaoIh9ko7TZuIRm0FFVKIJA5FDWQx0Y84NsA=='),
};
const DISPLAY_P3_ICC = fromB64('AAAB0AAAAAAEAAAAbW50clJHQiBYWVogAAAAAAAAAAAAAAAAYWNzcAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAPbWAAEAAAAA0y0AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAJZGVzYwAAAPAAAAAkY3BydAAAARQAAAAMd3RwdAAAASAAAAAUclhZWgAAATQAAAAUZ1hZWgAAAUgAAAAUYlhZWgAAAVwAAAAUclRSQwAAAXAAAAAgZ1RSQwAAAZAAAAAgYlRSQwAAAbAAAAAgZGVzYwAAAAAAAAALRGlzcGxheSBQMwAAAAAAAAAAAAAAAAAAdGV4dAAAAABDQzAAWFlaIAAAAAAAAPbWAAEAAAAA0y1YWVogAAAAAAAAg94AAD2/////uFhZWiAAAAAAAABKwQAAsTQAAAq6WFlaIAAAAAAAACg4AAARDQAAyLtwYXJhAAAAAAADAAAAAmZmAADypwAADVkAABPQAAAKW3BhcmEAAAAAAAMAAAACZmYAAPKnAAANWQAAE9AAAApbcGFyYQAAAAAAAwAAAAJmZgAA8qcAAA1ZAAAT0AAACls=');

const concat = parts => {
	const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
	let at = 0;
	for (const p of parts) { out.set(p, at); at += p.length; }
	return out;
};
const box = (type, ...parts) => {
	const body = concat(parts);
	const out = new Uint8Array(8 + body.length);
	new DataView(out.buffer).setUint32(0, out.length, false);
	for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
	out.set(body, 8);
	return out;
};
const fullBox = (type, version, flags, ...parts) => {
	const vf = new Uint8Array([version, (flags >> 16) & 255, (flags >> 8) & 255, flags & 255]);
	return box(type, vf, ...parts);
};
const u16be = v => new Uint8Array([(v >> 8) & 255, v & 255]);
const u32be = v => new Uint8Array([(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255]);
const cstr = s => Uint8Array.from(s + '\0', c => c.charCodeAt(0));

function makeTiffExif({orientation = 1, make = 'Apple', dateTime = '2026:12:14 10:00:00'} = {}) {
	const makeBytes = cstr(make);
	const dtBytes = cstr(dateTime);
	const entriesCount = 3;
	const ifdStart = 8;
	const valuesStart = ifdStart + 2 + entriesCount * 12 + 4;
	const out = new Uint8Array(valuesStart + makeBytes.length + dtBytes.length);
	const v = new DataView(out.buffer);
	out[0] = 0x49; out[1] = 0x49;
	v.setUint16(2, 42, true);
	v.setUint32(4, ifdStart, true);
	v.setUint16(ifdStart, entriesCount, true);
	let e = ifdStart + 2;
	v.setUint16(e, 0x010F, true); v.setUint16(e + 2, 2, true);
	v.setUint32(e + 4, makeBytes.length, true); v.setUint32(e + 8, valuesStart, true);
	out.set(makeBytes, valuesStart);
	e += 12;
	v.setUint16(e, 0x0112, true); v.setUint16(e + 2, 3, true);
	v.setUint32(e + 4, 1, true); v.setUint16(e + 8, orientation, true);
	e += 12;
	v.setUint16(e, 0x0132, true); v.setUint16(e + 2, 2, true);
	v.setUint32(e + 4, dtBytes.length, true); v.setUint32(e + 8, valuesStart + makeBytes.length, true);
	out.set(dtBytes, valuesStart + makeBytes.length);
	return out;
}

function buildHeicContainer({
	hevc,
	width,
	height,
	bitDepth = 8,
	icc = null,
	nclx = null,
	irot = null,
	imir = null,
	exif = null,
	xmp = null,
	brand = 'heic',
}) {
	const ftyp = box('ftyp', Uint8Array.from(brand, c => c.charCodeAt(0)), u32be(0), Uint8Array.from('mif1heicheix', c => c.charCodeAt(0)));
	const hdlr = fullBox('hdlr', 0, 0, u32be(0), Uint8Array.from('pict', c => c.charCodeAt(0)), new Uint8Array(12), cstr('pict'));
	const pitm = fullBox('pitm', 0, 0, u16be(1));

	const infes = [fullBox('infe', 2, 0, u16be(1), u16be(0), Uint8Array.from('hvc1', c => c.charCodeAt(0)), cstr(''))];
	const payloads = [{id: 1, data: hevc.sample}];
	const refs = [];
	let nextId = 2;
	if (exif) {
		const exifId = nextId++;
		infes.push(fullBox('infe', 2, 0, u16be(exifId), u16be(0), Uint8Array.from('Exif', c => c.charCodeAt(0)), cstr('')));
		payloads.push({id: exifId, data: concat([u32be(0), exif])});
		refs.push(box('cdsc', u16be(exifId), u16be(1), u16be(1)));
	}
	if (xmp) {
		const xmpId = nextId++;
		infes.push(fullBox('infe', 2, 0, u16be(xmpId), u16be(0), Uint8Array.from('mime', c => c.charCodeAt(0)), cstr(''), cstr('application/rdf+xml'), cstr('')));
		payloads.push({id: xmpId, data: xmp});
		refs.push(box('cdsc', u16be(xmpId), u16be(1), u16be(1)));
	}
	const iinf = fullBox('iinf', 0, 0, u16be(infes.length), ...infes);
	const iref = refs.length ? fullBox('iref', 0, 0, ...refs) : new Uint8Array(0);

	const props = [
		fullBox('ispe', 0, 0, u32be(width), u32be(height)),
		box('hvcC', hevc.hvcC),
		fullBox('pixi', 0, 0, new Uint8Array([3, bitDepth, bitDepth, bitDepth])),
	];
	const assoc = [
		{idx: 1, essential: false},
		{idx: 2, essential: true},
		{idx: 3, essential: false},
	];
	if (icc) {
		props.push(box('colr', Uint8Array.from('prof', c => c.charCodeAt(0)), icc));
		assoc.push({idx: props.length, essential: false});
	} else if (nclx) {
		const body = new Uint8Array(7);
		const v = new DataView(body.buffer);
		v.setUint16(0, nclx.primaries, false);
		v.setUint16(2, nclx.transfer, false);
		v.setUint16(4, nclx.matrix, false);
		body[6] = nclx.fullRange ? 0x80 : 0;
		props.push(box('colr', Uint8Array.from('nclx', c => c.charCodeAt(0)), body));
		assoc.push({idx: props.length, essential: false});
	}
	if (irot !== null) {
		props.push(box('irot', new Uint8Array([irot & 3])));
		assoc.push({idx: props.length, essential: true});
	}
	if (imir !== null) {
		props.push(box('imir', new Uint8Array([imir & 1])));
		assoc.push({idx: props.length, essential: true});
	}
	const ipco = box('ipco', ...props);
	const ipmaBody = concat([
		u32be(1),
		u16be(1),
		new Uint8Array([assoc.length, ...assoc.map(a => (a.essential ? 0x80 : 0) | a.idx)]),
	]);
	const ipma = fullBox('ipma', 0, 0, ipmaBody);
	const iprp = box('iprp', ipco, ipma);

	const makeIloc = mdatDataOffset => {
		let cur = mdatDataOffset;
		const items = payloads.map(p => {
			const rec = concat([u16be(p.id), u16be(0), u16be(0), u16be(1), u32be(cur), u32be(p.data.length)]);
			cur += p.data.length;
			return rec;
		});
		return fullBox('iloc', 1, 0, new Uint8Array([0x44, 0x00]), u16be(items.length), ...items);
	};
	const dummyIloc = makeIloc(0);
	const dummyMeta = fullBox('meta', 0, 0, hdlr, pitm, dummyIloc, iinf, iref, iprp);
	const mdatDataOffset = ftyp.length + dummyMeta.length + 8;
	const realMeta = fullBox('meta', 0, 0, hdlr, pitm, makeIloc(mdatDataOffset), iinf, iref, iprp);
	const mdat = box('mdat', ...payloads.map(p => p.data));
	return concat([ftyp, realMeta, mdat]);
}

function buildMultiImagePitmHeic() {
	const ftyp = box('ftyp', Uint8Array.from('heic', c => c.charCodeAt(0)), u32be(0), Uint8Array.from('mif1heic', c => c.charCodeAt(0)));
	const hdlr = fullBox('hdlr', 0, 0, u32be(0), Uint8Array.from('pict', c => c.charCodeAt(0)), new Uint8Array(12), cstr('pict'));
	const pitm = fullBox('pitm', 0, 0, u16be(2));
	const infes = [
		fullBox('infe', 2, 0, u16be(1), u16be(0), Uint8Array.from('hvc1', c => c.charCodeAt(0)), cstr('')),
		fullBox('infe', 2, 0, u16be(2), u16be(0), Uint8Array.from('hvc1', c => c.charCodeAt(0)), cstr('')),
		fullBox('infe', 2, 0, u16be(3), u16be(0), Uint8Array.from('Exif', c => c.charCodeAt(0)), cstr('')),
		fullBox('infe', 2, 0, u16be(4), u16be(0), Uint8Array.from('Exif', c => c.charCodeAt(0)), cstr('')),
	];
	const iinf = fullBox('iinf', 0, 0, u16be(infes.length), ...infes);
	const iref = fullBox(
		'iref', 0, 0,
		box('thmb', u16be(1), u16be(1), u16be(2)),
		box('cdsc', u16be(3), u16be(1), u16be(1)),
		box('cdsc', u16be(4), u16be(1), u16be(2)),
	);
	const props = [
		fullBox('ispe', 0, 0, u32be(32), u32be(32)),
		box('hvcC', HEVC_8BIT_THUMB.hvcC),
		fullBox('ispe', 0, 0, u32be(64), u32be(48)),
		box('hvcC', HEVC_8BIT_RED_BLUE.hvcC),
	];
	const ipco = box('ipco', ...props);
	const ipma = fullBox('ipma', 0, 0, concat([
		u32be(2),
		u16be(1), new Uint8Array([2, 1, 0x80 | 2]),
		u16be(2), new Uint8Array([2, 3, 0x80 | 4]),
	]));
	const iprp = box('iprp', ipco, ipma);
	const thumbExif = concat([u32be(0), makeTiffExif({make: 'ThumbCam'})]);
	const primaryExif = concat([u32be(0), makeTiffExif({make: 'PrimaryCam'})]);
	const payloads = [
		{id: 1, data: HEVC_8BIT_THUMB.sample},
		{id: 2, data: HEVC_8BIT_RED_BLUE.sample},
		{id: 3, data: thumbExif},
		{id: 4, data: primaryExif},
	];
	const makeIloc = mdatDataOffset => {
		let cur = mdatDataOffset;
		const items = payloads.map(p => {
			const rec = concat([u16be(p.id), u16be(0), u16be(0), u16be(1), u32be(cur), u32be(p.data.length)]);
			cur += p.data.length;
			return rec;
		});
		return fullBox('iloc', 1, 0, new Uint8Array([0x44, 0x00]), u16be(items.length), ...items);
	};
	const dummyMeta = fullBox('meta', 0, 0, hdlr, pitm, makeIloc(0), iinf, iref, iprp);
	const realMeta = fullBox('meta', 0, 0, hdlr, pitm, makeIloc(ftyp.length + dummyMeta.length + 8), iinf, iref, iprp);
	return concat([ftyp, realMeta, box('mdat', ...payloads.map(p => p.data))]);
}

test('heic.mjs preserves every exported function name expected by Rapier and the Obsidian lane and has zero CDN URLs', () => {
	for (const fn of [
		isHeic,
		isHeicLoaded,
		parseHeicMeta,
		heicBitDepth,
		heicIcc,
		heicCicp,
		extractHeicMetadata,
		carryHeicMetadata,
		decodeHeic,
		resetHeicWorker,
		heicToBitmap,
		heicToBlob,
		heicToBlobUrl,
	]) {
		assert.equal(typeof fn, 'function');
	}
	assert.equal(HEIC_VERSION, 'libheif-1.23.7');
	assert.equal(HEIC_FILES.length, 2);
	const heicSource = readFileSync(join(REPO_ROOT, 'images/heic.mjs'), 'utf8');
	const provenanceSource = readFileSync(join(REPO_ROOT, 'images/vendor/libheif/PROVENANCE.json'), 'utf8');
	assert.equal(/jsdelivr|unpkg|cdnjs/i.test(heicSource), false, 'heic.mjs must contain zero CDN URLs');
	assert.equal(/jsdelivr|unpkg|cdnjs/i.test(provenanceSource), false, 'PROVENANCE.json must contain zero CDN URLs');
});

test('on-demand loading fetches libheif only when first HEIC arrives and FAILS if any URL outside our own origin is fetched', async () => {
	resetHeicWorker();
	assert.equal(isHeicLoaded(), false, 'libheif stays unloaded before first HEIC arrives');
	assert.equal(isHeic(new Uint8Array([0x89, 0x50, 0x4E, 0x47, 13, 10, 26, 10])), false);
	assert.equal(isHeicLoaded(), false, 'non-HEIC inspection never loads libheif');

	const vendorJs = readFileSync(join(REPO_ROOT, 'images/vendor/libheif/libheif.js'));
	const vendorWasm = readFileSync(join(REPO_ROOT, 'images/vendor/libheif/libheif.wasm'));
	const requestedUrls = [];
	const server = createServer((req, res) => {
		requestedUrls.push(req.url);
		if (req.url === '/plugins/libheif-1.23.7.js') {
			res.writeHead(200, {'content-type': 'text/javascript; charset=utf-8'});
			res.end(vendorJs);
			return;
		}
		if (req.url === '/plugins/libheif-1.23.7.wasm') {
			res.writeHead(200, {'content-type': 'application/wasm'});
			res.end(vendorWasm);
			return;
		}
		res.writeHead(404);
		res.end('not found');
	});
	await new Promise(ok => server.listen(0, '127.0.0.1', ok));
	const ownOrigin = 'http://127.0.0.1:' + server.address().port;

	const realFetch = globalThis.fetch;
	const oldLocation = globalThis.location;
	const oldOrigin = globalThis.__RAPIER_HEIC_ORIGIN;
	const externalFetches = [];

	globalThis.fetch = async (input, init) => {
		const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
		const parsed = new URL(rawUrl, ownOrigin);
		if (parsed.origin !== ownOrigin) {
			externalFetches.push(parsed.href);
			throw new Error('Forbidden external fetch outside own origin: ' + parsed.href);
		}
		return realFetch(parsed.href, init);
	};

	try {
		globalThis.__RAPIER_HEIC_ORIGIN = ownOrigin;
		globalThis.location = new URL(ownOrigin + '/jxl');
		const fixture = buildHeicContainer({
			hevc: HEVC_8BIT_RED_BLUE,
			width: 64,
			height: 48,
			icc: DISPLAY_P3_ICC,
		});
		const decoded = await decodeHeic(fixture);
		assert.equal(externalFetches.length, 0, 'zero URLs outside our own origin may ever be fetched for HEIC');
		assert.deepEqual(
			requestedUrls.sort(),
			['/plugins/libheif-1.23.7.js', '/plugins/libheif-1.23.7.wasm'],
			'loaded pinned libheif-1.23.7.js and libheif-1.23.7.wasm from our own origin',
		);
		assert.equal(isHeicLoaded(), true);
		assert.equal(decoded.width, 64);
		assert.equal(decoded.height, 48);

		requestedUrls.length = 0;
		const decoded2 = await decodeHeic(fixture);
		assert.equal(decoded2.width, 64);
		assert.equal(requestedUrls.length, 0, 'subsequent HEIC decode makes zero repeat downloads');

		resetHeicWorker();
		globalThis.location = new URL(ownOrigin + '/jxl?plugins=https://external.example.invalid/libheif/');
		await assert.rejects(
			() => decodeHeic(fixture),
			err => err?.code === 'IMAGE_UNSUPPORTED',
			'cross-origin ?plugins= URL must be refused',
		);
		assert.equal(externalFetches.length, 0, 'cross-origin ?plugins= rejected before fetch()');

		resetHeicWorker();
		globalThis.location = new URL(ownOrigin + '/jxl');
		globalThis.__RAPIER_LIBHEIF_URLS = {
			jsUrl: 'https://external.example.invalid/libheif.js',
			wasmUrl: 'https://external.example.invalid/libheif.wasm',
		};
		await assert.rejects(
			() => decodeHeic(fixture),
			err => err?.code === 'IMAGE_UNSUPPORTED',
		);
		assert.equal(externalFetches.length, 0, 'cross-origin URL rejected before fetch()');
	} finally {
		delete globalThis.__RAPIER_LIBHEIF_URLS;
		if (oldOrigin === undefined) delete globalThis.__RAPIER_HEIC_ORIGIN;
		else globalThis.__RAPIER_HEIC_ORIGIN = oldOrigin;
		if (oldLocation === undefined) delete globalThis.location;
		else globalThis.location = oldLocation;
		globalThis.fetch = realFetch;
		resetHeicWorker();
		await new Promise(ok => server.close(ok));
	}
});

test('real libheif 1.23.7 WebAssembly decodes 8-bit Display P3 HEIC with Exif and XMP preserved', async () => {
	resetHeicWorker();
	const exif = makeTiffExif({orientation: 1, make: 'Apple', dateTime: '2026:08:15 14:22:10'});
	const xmp = new TextEncoder().encode(
		'<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">' +
		'<rdf:Description xmlns:tiff="http://ns.adobe.com/tiff/1.0/" xmlns:xmp="http://ns.adobe.com/xap/1.0/" ' +
		'tiff:Orientation="1" xmp:CreatorTool="iPhone 16 Pro"/></rdf:RDF></x:xmpmeta>'
	);
	const heic = buildHeicContainer({
		hevc: HEVC_8BIT_RED_BLUE,
		width: 64,
		height: 48,
		icc: DISPLAY_P3_ICC,
		exif,
		xmp,
	});
	assert.ok(displayP3Profile(DISPLAY_P3_ICC), 'fixture ICC profile is valid Display P3');

	const decoded = await decodeHeic(heic);
	assert.equal(decoded.width, 64);
	assert.equal(decoded.height, 48);
	assert.equal(decoded.bitDepth, 8);
	const leftIdx = (24 * 64 + 8) * 4;
	const rightIdx = (24 * 64 + 56) * 4;
	assert.ok(decoded.data[leftIdx] > 180 && decoded.data[leftIdx + 2] < 60, 'left half decoded as red');
	assert.ok(decoded.data[rightIdx + 2] > 180 && decoded.data[rightIdx] < 60, 'right half decoded as blue');
	assert.deepEqual(decoded.icc, DISPLAY_P3_ICC);
	assert.deepEqual(embeddedProfile(heic), DISPLAY_P3_ICC);
	assert.ok(new TextDecoder().decode(decoded.exif).includes('Apple'));
	assert.ok(new TextDecoder().decode(decoded.xmp).includes('iPhone 16 Pro'));

	const carriedJxl = carryHeicMetadata(new Uint8Array([0xFF, 0x0A, 0x00]), heic);
	const jxlMeta = await metadataOf(carriedJxl);
	assert.ok(new TextDecoder().decode(jxlMeta.exif).includes('Apple'));
	assert.ok(new TextDecoder().decode(jxlMeta.xmp).includes('iPhone 16 Pro'));
});

test('real libheif 1.23.7 WebAssembly applies irot and imir orientation once and resets Exif and XMP orientation to 1', async () => {
	const exifRot6 = makeTiffExif({orientation: 6, make: 'Apple'});
	const xmpRot6 = new TextEncoder().encode(
		'<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:tiff="http://ns.adobe.com/tiff/1.0/" tiff:Orientation="6"/></rdf:RDF>'
	);
	const heic = buildHeicContainer({
		hevc: HEVC_8BIT_RED_BLUE,
		width: 64,
		height: 48,
		irot: 1,
		imir: 1,
		exif: exifRot6,
		xmp: xmpRot6,
	});
	const decoded = await decodeHeic(heic);
	assert.equal(decoded.width, 48, 'irot=1 swaps dimensions to 48x64');
	assert.equal(decoded.height, 64);

	const tiff = decoded.exif;
	const view = new DataView(tiff.buffer, tiff.byteOffset, tiff.byteLength);
	const ifd0 = view.getUint32(4, true), count = view.getUint16(ifd0, true);
	let orientVal = null;
	for (let i = 0; i < count; i++) {
		const off = ifd0 + 2 + i * 12;
		if (view.getUint16(off, true) === 0x0112) orientVal = view.getUint16(off + 8, true);
	}
	assert.equal(orientVal, 1, 'Exif orientation reset to 1');
	assert.match(new TextDecoder().decode(decoded.xmp), /tiff:Orientation="1"/);
});

test('real libheif 1.23.7 WebAssembly decodes 10-bit HEVC to wide 16-bit samples preserving >8-bit depth and Rec.2020 PQ nclx CICP', async () => {
	const heic10 = buildHeicContainer({
		hevc: HEVC_10BIT_GRAD,
		width: 64,
		height: 48,
		bitDepth: 10,
		nclx: {primaries: 9, transfer: 16, matrix: 9, fullRange: true},
	});
	assert.equal(heicBitDepth(heic10), 10);
	assert.deepEqual(heicCicp(heic10), {colorSpace: 'rec2020', transferFunction: 'pq'});

	const decoded = await decodeHeic(heic10, {wide: true});
	assert.equal(decoded.width, 64);
	assert.equal(decoded.height, 48);
	assert.equal(decoded.bitDepth, 16);
	assert.equal(decoded.sourceBitDepth, 10);
	assert.ok(decoded.data instanceof Uint16Array);
	let sub8Bit = 0;
	for (let i = 0; i < decoded.data.length; i += 4) {
		if (decoded.data[i] % 257 !== 0 || decoded.data[i + 1] % 257 !== 0) sub8Bit++;
	}
	assert.ok(sub8Bit > 0, 'retains >8-bit sample precision');

	const file = new File([heic10], 'hdr10.heic', {type: 'image/heic', lastModified: 1734000000000});
	const px = await pixelsOf(file, {raw: true, wide: true});
	assert.equal(px.bitDepth, 16);
	assert.ok(px.data instanceof Uint16Array);
	const cropped = cropPixels(px, {angle: 5, cx: 0, cy: 0, hw: 0.35, hh: 0.35});
	assert.equal(cropped.data[3], 65535);
});

test('multi-image HEIC decodes pitm primary image and selects primary Exif over thumbnail Exif via iref cdsc', async () => {
	const multi = buildMultiImagePitmHeic();
	const decoded = await decodeHeic(multi);
	assert.equal(decoded.width, 64, 'decoded primary 64x48 image rather than 32x32 thumbnail');
	assert.equal(decoded.height, 48);
	const exifStr = new TextDecoder().decode(decoded.exif);
	assert.ok(exifStr.includes('PrimaryCam'));
	assert.equal(exifStr.includes('ThumbCam'), false);
	const jxlMeta = await metadataOf(multi);
	assert.ok(new TextDecoder().decode(jxlMeta.exif).includes('PrimaryCam'));
});

test('desktop platform resources load libheif from inside the app with zero network calls', async () => {
	resetHeicWorker();
	const vendorJs = readFileSync(join(REPO_ROOT, 'images/vendor/libheif/libheif.js'));
	const vendorWasm = readFileSync(join(REPO_ROOT, 'images/vendor/libheif/libheif.wasm'));
	const realFetch = globalThis.fetch;
	const oldPlatform = globalThis.RapierPlatform;
	const oldOrigin = globalThis.__RAPIER_HEIC_ORIGIN;
	let fetchCalls = 0;
	globalThis.fetch = async () => {
		fetchCalls++;
		throw new Error('Desktop in-app load must not call fetch()');
	};
	globalThis.__RAPIER_HEIC_ORIGIN = 'app://rapier';
	globalThis.RapierPlatform = {
		resources: {
			ensure: async () => true,
			read: async id => {
				if (id === 'rapier-heic-runtime') return new Uint8Array(vendorJs);
				if (id === 'rapier-heic-wasm') return new Uint8Array(vendorWasm);
				return null;
			},
		},
	};
	try {
		const fixture = buildHeicContainer({
			hevc: HEVC_8BIT_RED_BLUE,
			width: 64,
			height: 48,
		});
		const blob = await heicToBlob(fixture);
		assert.equal(fetchCalls, 0);
		assert.equal(blob.type, 'image/png');
		const png = new Uint8Array(await blob.arrayBuffer());
		assert.deepEqual([...png.subarray(0, 4)], [137, 80, 78, 71]);
	} finally {
		globalThis.fetch = realFetch;
		if (oldPlatform === undefined) delete globalThis.RapierPlatform;
		else globalThis.RapierPlatform = oldPlatform;
		if (oldOrigin === undefined) delete globalThis.__RAPIER_HEIC_ORIGIN;
		else globalThis.__RAPIER_HEIC_ORIGIN = oldOrigin;
		resetHeicWorker();
	}
});

test('libheif 1.23.7 provenance, SHA-256 digests, LGPL-3.0 notices, ui.html license entry, and plugin manifest match verbatim', async () => {
	const {createHash} = await import('node:crypto');
	const {heicResources} = await import('./heic-resources.mjs');
	const jsBuf = readFileSync(join(REPO_ROOT, 'images/vendor/libheif/libheif.js'));
	const wasmBuf = readFileSync(join(REPO_ROOT, 'images/vendor/libheif/libheif.wasm'));
	const prov = JSON.parse(readFileSync(join(REPO_ROOT, 'images/vendor/libheif/PROVENANCE.json'), 'utf8'));
	assert.equal(prov.version, '1.23.7');
	assert.equal(prov.sourceArchive.sha256, '58c805ba246597339c3d2bc11a3d76884d1c6bb0d483dbb996d003204d763d1a');
	assert.equal(createHash('sha256').update(jsBuf).digest('hex'), prov.files['libheif.js'].sha256);
	assert.equal(createHash('sha256').update(wasmBuf).digest('hex'), prov.files['libheif.wasm'].sha256);
	const res = await heicResources({root: REPO_ROOT});
	assert.equal(res.length, 2);
	assert.deepEqual(res.map(r => r.url), [
		'https://rapier.website/plugins/libheif-1.23.7.js',
		'https://rapier.website/plugins/libheif-1.23.7.wasm',
	]);
	const notices = readFileSync(join(REPO_ROOT, 'images/vendor/libheif/NOTICES.txt'), 'utf8');
	const lgpl = readFileSync(join(REPO_ROOT, 'images/vendor/libheif/LGPL-3.0.txt'), 'utf8');
	const gpl = readFileSync(join(REPO_ROOT, 'images/vendor/libheif/GPL-3.0.txt'), 'utf8');
	assert.match(notices, /Struktur AG/);
	assert.equal(notices.includes(';'), false, 'NOTICES.txt prose has zero semicolons');
	assert.match(lgpl, /GNU LESSER GENERAL PUBLIC LICENSE/);
	assert.match(gpl, /GNU GENERAL PUBLIC LICENSE/);
	const uiHtml = readFileSync(join(REPO_ROOT, 'editor/ui.html'), 'utf8');
	assert.ok(uiHtml.includes('libheif 1.23.7 · libde265 (optional)'));
	assert.ok(uiHtml.includes('LGPL-3.0-or-later'));
	const embedPlugins = JSON.parse(readFileSync(join(REPO_ROOT, 'packages/rapier-embed/rapier-plugins.json'), 'utf8'));
	const heicEntry = embedPlugins.plugins.find(p => p.name === 'heic');
	assert.ok(heicEntry, 'rapier-plugins.json includes heic plugin');
	assert.equal(heicEntry.files.length, 2);
});
