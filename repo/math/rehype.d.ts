// SPDX-License-Identifier: MIT
import type {Root} from 'hast';
import type {VFile} from 'vfile';
import type {IntegrationOptions} from './integration.js';
import type {MathSession} from './stream.js';
declare module 'vfile' {
  interface DataMap {
    rapierMathSession?: MathSession;
  }
}
export default function rehypeRapierMath(options?: IntegrationOptions): (tree: Root, file?: VFile) => void;
