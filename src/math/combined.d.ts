// SPDX-License-Identifier: MIT
import type {RenderOptions, SemanticRenderResult} from './index.js';
export function renderWithMathML(source: unknown, options?: Omit<RenderOptions, 'preview' | 'caret'>): SemanticRenderResult;
