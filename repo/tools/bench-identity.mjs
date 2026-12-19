// SPDX-License-Identifier: AGPL-3.0-only
export const identityStyles = styles => styles.map(row => ({...row, css: row.css.replace(/\/\*[\s\S]*?\*\//g, '')}));
