// SPDX-License-Identifier: MIT
const is = (b, at, ...values) => values.every((value, i) => b[at + i] === value);
const text = (b, at, said) => is(b, at, ...[...said].map(c => c.charCodeAt(0)));
const said = (b, from, to) => String.fromCharCode(...b.subarray(from, to));
const endingOf = name => /\.([a-z0-9]+)$/i.exec(name)?.[1].toLowerCase() ?? '';
const brands = b => text(b, 4, 'ftyp') ? (said(b, 8, 12) + said(b, 16, Math.min(b.length, 256, b[2] << 8 | b[3]))).match(/.{4}/gs) ?? [] : [];
const branded = (b, pattern) => brands(b).some(brand => pattern.test(brand));
const AVIF = /^avi[fso]$/, HEVC = /^he(?:i[cxms]|v[cxms])$/, HEIF = /^m[is]f1$/;
const tiff = b => is(b, 0, 0x49, 0x49, 42, 0) || is(b, 0, 0x4D, 0x4D, 0, 42);
function tagged(b, tag) {
	if (!tiff(b) || b.length < 8) return false;
	const view = new DataView(b.buffer, b.byteOffset, b.byteLength), little = b[0] === 0x49, at = view.getUint32(4, little);
	for (let i = 0; at + 2 <= b.length && i < view.getUint16(at, little) && at + 14 + i * 12 <= b.length; i++) if (view.getUint16(at + 2 + i * 12, little) === tag) return true;
	return false;
}
export const FORMATS = Object.freeze([
	['jpeg', 'still', 'image/jpeg', 'jpg jpeg jpe jfif', 'browser', b => is(b, 0, 0xFF, 0xD8, 0xFF)],
	['png', 'moving', 'image/png', 'png apng', 'browser', b => is(b, 0, 0x89, 0x50, 0x4E, 0x47)],
	['webp', 'moving', 'image/webp', 'webp', 'browser', b => text(b, 0, 'RIFF') && text(b, 8, 'WEBP')],
	['gif', 'moving', 'image/gif', 'gif', 'browser', b => text(b, 0, 'GIF8')],
	['jxl', 'moving', 'image/jxl', 'jxl', 'part:jxlcomplete', b => is(b, 0, 0xFF, 0x0A) || is(b, 0, 0, 0, 0, 12, 0x4A, 0x58, 0x4C, 0x20)],
	['heic', 'still', 'image/heic', 'heic heif hif', 'part:heic', b => branded(b, HEVC) || branded(b, HEIF) && !branded(b, AVIF)],
	['avif', 'moving', 'image/avif', 'avif', 'browser', b => branded(b, AVIF)],
	['svg', 'still', 'image/svg+xml', 'svg', 'browser', b => /^(?:\xEF\xBB\xBF)?\s*(?:<\?xml[^>]*>\s*)?(?:<!DOCTYPE[^>]*>\s*|<!--[\s\S]*?-->\s*)*<svg[\s>]/i.test(said(b, 0, Math.min(b.length, 1024)))],
	['bmp', 'still', 'image/bmp', 'bmp dib rle', 'browser', b => text(b, 0, 'BM') && is(b, 15, 0, 0, 0) && [12, 40, 52, 56, 64, 108, 124].includes(b[14])],
	['ico', 'still', 'image/x-icon', 'ico cur', 'browser', b => is(b, 0, 0, 0) && (b[2] === 1 || b[2] === 2) && b[3] === 0 && (b[4] || b[5]) > 0],
	['exr', 'still', 'image/x-exr', 'exr', 'part:jxlcomplete', b => is(b, 0, 0x76, 0x2F, 0x31, 1)],
	['hdr', 'still', 'image/vnd.radiance', 'hdr', 'part:jxlcomplete', b => text(b, 0, '#?RADIANCE') || text(b, 0, '#?RGBE') || text(b, 0, 'FORMAT=32-bit_rle_')],
	['dng', 'raw', 'image/x-adobe-dng', 'dng', 'ours', (b, name) => tagged(b, 0xC612) || tiff(b) && endingOf(name) === 'dng'],
	['camraw', 'raw', 'image/x-raw', 'cr2 cr3 nef nrw arw sr2 srf raf orf rw2 pef', 'part:libraw', (b, name) => tiff(b) && text(b, 8, 'CR') || text(b, 4, 'ftypcrx ') || text(b, 0, 'FUJIFILMCCD-RAW')
		|| text(b, 0, 'IIRO') || text(b, 0, 'IIRS') || text(b, 0, 'MMOR') || is(b, 0, 0x49, 0x49, 0x55, 0) || tiff(b) && ['nef', 'nrw', 'arw', 'sr2', 'srf', 'pef'].includes(endingOf(name))],
	['tiff', 'still', 'image/tiff', 'tif tiff', 'system', (b, name) => tiff(b) && ['', 'tif', 'tiff'].includes(endingOf(name)) && !text(b, 8, 'CR')],
	['psd', 'still', 'image/vnd.adobe.photoshop', 'psd', 'ours', b => text(b, 0, '8BPS') && b[5] === 1],
	['jxr', 'still', 'image/vnd.ms-photo', 'jxr wdp hdp', 'system', b => is(b, 0, 0x49, 0x49, 0xBC, 1)],
	['mov', 'moving', 'video/quicktime', 'mov', 'browser', b => brands(b)[0] === 'qt  ' || ['moov', 'mdat', 'wide', 'free', 'skip'].some(box => text(b, 4, box))],
	['mp4', 'moving', 'video/mp4', 'mp4 m4v 3gp', 'browser', b => brands(b).length > 0 && brands(b)[0] !== 'crx '],
	['webm', 'moving', 'video/webm', 'webm', 'browser', b => is(b, 0, 0x1A, 0x45, 0xDF, 0xA3) && said(b, 4, 64).includes('webm')],
	['mkv', 'moving', 'video/x-matroska', 'mkv', 'part:mediabunny', b => is(b, 0, 0x1A, 0x45, 0xDF, 0xA3)],
	['jp2', 'still', 'image/jp2', 'jp2 j2k j2c jpf jpx', 'part:openjpeg', b => is(b, 0, 0, 0, 0, 12, 0x6A, 0x50, 0x20, 0x20) || is(b, 0, 0xFF, 0x4F, 0xFF, 0x51)],
	['icns', 'still', 'image/icns', 'icns', 'ours', b => text(b, 0, 'icns')],
	['dds', 'still', 'image/vnd-ms.dds', 'dds', 'ours', b => text(b, 0, 'DDS ')],
	['qoi', 'still', 'image/qoi', 'qoi', 'ours', b => text(b, 0, 'qoif')],
	['pnm', 'still', 'image/x-portable-anymap', 'pnm pbm pgm ppm pam', 'ours', b => b[0] === 0x50 && b[1] >= 0x31 && b[1] <= 0x37 && [9, 10, 13, 32].includes(b[2])],
	['pfm', 'still', 'image/x-portable-floatmap', 'pfm', 'ours', b => b[0] === 0x50 && (b[1] === 0x46 || b[1] === 0x66) && [9, 10, 13, 32].includes(b[2])],
	['tga', 'still', 'image/x-tga', 'tga icb vda vst', 'ours', (b, name) => ['tga', 'icb', 'vda', 'vst'].includes(endingOf(name)) && [1, 2, 3, 9, 10, 11].includes(b[2])],
].map(([id, kind, type, endings, opens, looks, where]) => Object.freeze({id, kind, type, endings: Object.freeze(endings.split(' ')), opens, looks, where})));

export const formatOf = (bytes, name = '') => FORMATS.find(format => format.looks(bytes, name)) ?? null;
export const formatNamed = name => FORMATS.find(format => format.endings.includes(endingOf(name))) ?? null;
export const opened = ({system = false} = {}) => FORMATS.filter(format => system || format.opens !== 'system');
export const acceptOf = (formats = opened()) => [...new Set(formats.map(({type}) => type.split('/')[0] + '/*')), ...formats.flatMap(({endings}) => endings.map(ending => '.' + ending))].join(',');
