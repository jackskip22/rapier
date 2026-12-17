// SPDX-License-Identifier: MIT
import type {ColorSpace, SampleFormat, TransferFunction} from './index.mjs';
import type {ColorEncoding} from './icc.mjs';

export interface SourceImage {
  data: Uint16Array | Float32Array;
  width: number;
  height: number;
  bitDepth: 16 | 32;
  sampleFormat: SampleFormat;
  colorSpace?: ColorSpace | undefined;
  transferFunction?: TransferFunction | undefined;
  icc?: Uint8Array | undefined;
  colorEncoding?: ColorEncoding | undefined;
  alphaPremultiplied: boolean;
  intensityTarget?: number | undefined;
}

export function readSource(bytes: Uint8Array | ArrayBuffer): Promise<SourceImage>;
