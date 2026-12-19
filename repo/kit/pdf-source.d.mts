// SPDX-License-Identifier: MIT
export function readPdfPageCount(input: Uint8Array | ArrayBuffer): number;
export function attachPdfSource(input: Uint8Array | ArrayBuffer, options: {source: string; filename: string; maxBytes?: number; check?: () => void}): Promise<Uint8Array>;
