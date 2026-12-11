// SPDX-License-Identifier: AGPL-3.0-only
export const HOST_USES = {
	RapierJxlConvert: ['STILL_EFFORT', 'liftToLabel', 'effortOf', 'SLOW_WORDS', 'hdrShareCopies', 'toJxlDng', 'rawOf'],
};

export const hostUseSource = () => Object.entries(HOST_USES).flatMap(([global, names]) => names.map(name => global + '.' + name + ';')).join('\n') + '\n';
