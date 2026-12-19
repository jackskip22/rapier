// SPDX-License-Identifier: MIT
import type {RenderOptions, RenderResult, MathError} from './index.js';
import type {MathSession} from './stream.js';
export interface IntegrationOptions {
  accessible?: boolean;
  renderOptions?: RenderOptions;
  maxFormulas?: number;
  maxOutputLength?: number;
}
export type FormulaResult = (RenderResult & {markup: string}) | {errors: MathError[]};
export function createFormulaRenderer(options?: IntegrationOptions, session?: MathSession):
  (source: string, displayMode: boolean, inLink?: boolean) => FormulaResult;
export function escapeText(text: string): string;
