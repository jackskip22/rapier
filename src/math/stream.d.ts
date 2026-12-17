// SPDX-License-Identifier: MIT
export interface MathReuseLimits {
  maxEntries?: number;
  maxRetainedBytes?: number;
  maxEntryBytes?: number;
}
export interface MathReuseStats {
  readonly entries: number;
  readonly retainedBytes: number;
  readonly keyBytes: number;
  readonly artifactBytes: number;
  readonly peakRetainedBytes: number;
  readonly hits: number;
  readonly evaluations: number;
  readonly bypasses: number;
  readonly evictions: number;
  readonly disposed: boolean;
}
export interface MathSession {
  clear(): void;
  dispose(): void;
  readonly stats: MathReuseStats;
}
export function createMathSession(limits?: MathReuseLimits): MathSession;
export interface MarkdownSnapshot {source: string; html: string; revision: number; final: boolean}
export interface MarkdownStream {
  write(chunk: string): MarkdownSnapshot | null;
  finish(): MarkdownSnapshot;
  abort(): void;
  reset(): MarkdownStream;
  readonly revision: number;
}
export function createMarkdownStream(renderMarkdown: (source: string, session: MathSession) => string, options?: {
  maxSourceLength?: number; previewEvery?: number;
  reuse?: MathReuseLimits | false;
}): MarkdownStream;
