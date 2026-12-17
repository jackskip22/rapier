// SPDX-License-Identifier: MIT
import type {RenderOptions, SemanticRenderResult} from './index.js';
export interface AccessibleResult extends SemanticRenderResult {
  html: string;
  presentation: 'svg-mathml' | 'mathml' | 'refused';
}
export function renderAccessible(source: unknown, options?: Omit<RenderOptions, 'preview' | 'caret'>): AccessibleResult;
