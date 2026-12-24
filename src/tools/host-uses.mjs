// SPDX-License-Identifier: AGPL-3.0-only
export const HOST_USES = {
	RapierHeic: ['parseHeicMeta'],
	RapierImageAssets: ['imageDimensions', 'inspectJPEGXL'],
	RapierJxlConvert: ['STILL_EFFORT', 'liftToLabel', 'effortOf', 'SLOW_WORDS', 'hdrShareCopies', 'toJxlDng', 'rawOf', 'convert', 'withoutLocation', 'withPngMetadata', 'metadataOf', 'withMetadata', 'unpackedMetadata', 'outputName', 'pixelsOf'],
};

export const hostUseSource = () => Object.entries(HOST_USES).flatMap(([global, names]) => names.map(name => global + '.' + name + ';')).join('\n') + '\n';
