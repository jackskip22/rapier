// SPDX-License-Identifier: AGPL-3.0-only
export const isNativeAppsEnabled = (env = process.env) => env?.RAPIER_NATIVE_APPS === '1';
export const applyNativeOnly = (_path, text) => text;
export const webWelcome = text => text;
