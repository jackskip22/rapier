// SPDX-License-Identifier: AGPL-3.0-only
async function _rapierPictureWithoutPlace(bytes, signal) {
    const {withoutLocation, withoutPreview} = globalThis.RapierPicturePlace, codec = globalThis.RapierEmbeddedImages.codec;
    const clean = given => { const placed = withoutLocation(given), small = withoutPreview(placed?.bytes || given); return {bytes: small.bytes, removed: !!placed?.removed || small.removed}; };
    try {
        if (globalThis.RapierImageAssets.isJxl(bytes)) try {
            const jpeg = clean(await codec('restore', bytes.slice(), {}, {signal}));
            return jpeg.removed ? await codec('recompress', jpeg.bytes, {effort: 7}, {signal}) : bytes;
        } catch (error) { if (error?.name === 'AbortError') throw error; }
        return clean(bytes).bytes;
    } catch (error) {
        if (error?.name === 'AbortError') throw error;
        console.warn('[rapier] the place could not be taken out', error);
        return bytes;
    }
}
