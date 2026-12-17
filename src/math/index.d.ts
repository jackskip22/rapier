// SPDX-License-Identifier: MIT
export interface MathError {
  code: string;
  message: string;
  offset: number;
  command?: string;
  messageTruncated?: boolean;
  commandTruncated?: boolean;
  sourceOmitted?: boolean;
  suggestion?: string;
}
export interface RenderOptions {
  displayMode?: boolean;
  maxWidth?: number;
  screen?: {fontSize: number; pixelRatio: number; dark: boolean};
  preview?: boolean;
  caret?: number;
  spans?: boolean;
}
export interface RenderResult {
  svg: string;
  width: number;
  height: number;
  depth: number;
  lines: number;
  fitted: boolean;
  errors: MathError[];
}
export interface MathMLOptions {displayMode?: boolean}
export interface MathMLResult {
  mathml: string;
  status: 'complete' | 'presentation-fallback' | 'refused';
  errors: MathError[];
  source: {encoding: 'application/x-tex' | 'application/x-rapier-tex-utf16' | null; omitted?: boolean};
  metrics: {nodes: number; depth: number; outputCodeUnits: number; links: number};
}
export interface SemanticRenderResult extends RenderResult {semantics: MathMLResult}
export interface MathNode {type: string; [field: string]: unknown}
export interface MathContainer {readonly nodeType: number}
export const version: string;
export function render(source: unknown, options?: RenderOptions): RenderResult;
export function renderToString(source: unknown, options?: RenderOptions): string;
export function parse(source: string): MathNode;
export function fit(container: MathContainer): number;
export function observe(container: MathContainer): () => void;
declare const RapierMath: Readonly<{
  version: typeof version; render: typeof render; renderToString: typeof renderToString;
  parse: typeof parse; fit: typeof fit; observe: typeof observe;
}>;
export default RapierMath;
