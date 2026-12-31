// SPDX-License-Identifier: AGPL-3.0-only
const LINE = Object.freeze({ko: '서명자: ', ja: '署名者: ', zh: '签署人：', ru: 'Подписант: '});

export const cleanSignerLanguage = value => Object.hasOwn(LINE, String(value ?? '')) ? String(value) : '';
export const pageLanguage = () => cleanSignerLanguage(globalThis.RapierWords?.language);
export const signedBy = (signerName, language = '') => (LINE[cleanSignerLanguage(language)] || 'Signed by ') + signerName;
