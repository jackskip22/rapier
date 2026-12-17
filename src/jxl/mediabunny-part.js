// SPDX-License-Identifier: AGPL-3.0-only
// open (jxl/frames.mjs readVideo) is read through it. tools/build.mjs writes the reviewed MPL-2.0 bundle into the one mark below.
(() => {
	if (globalThis._rapierMediabunnyPart) return;
	const Mediabunny = JSON.parse('RAPIER_MEDIABUNNY_VENDOR');
	globalThis._rapierMediabunnyPart = globalThis.RapierMediabunnyReader.createMediabunnyReader(Mediabunny);
})();
