// SPDX-License-Identifier: MIT
export type Json = null | string | number | boolean | readonly Json[] | {readonly [key: string]: Json};
export type Revision = string | number;
export interface GrammarIdentity {
  readonly id: string;
  readonly options: {readonly [key: string]: Json};
  readonly [key: string]: Json;
}
export interface Utf16Span { readonly start: number; readonly end: number; readonly unit: 'utf16'; }
export interface TokenSpan extends Utf16Span { readonly scope: 'lines'; }
export interface MarkdownTokenInput {
  readonly type: string;
  readonly tag?: string;
  readonly nesting: -1 | 0 | 1;
  readonly level?: number;
  readonly block?: boolean;
  readonly hidden?: boolean;
  readonly content?: string;
  readonly markup?: string;
  readonly info?: string;
  readonly attrs?: unknown;
  readonly meta?: unknown;
  readonly map?: readonly [number, number] | null;
  readonly children?: readonly MarkdownTokenInput[] | null;
}
export interface ParsedMarkdown {
  readonly source: string;
  readonly revision: Revision;
  readonly grammar: GrammarIdentity;
  readonly complete: true;
  readonly bodyOffset?: number;
  readonly tokens: readonly MarkdownTokenInput[];
  readonly env?: {
    readonly references?: unknown;
    readonly abbreviations?: unknown;
    readonly footnotes?: {readonly list?: readonly {readonly label?: string; readonly count?: number}[]};
  };
}
export interface ProjectedToken {
  readonly type: string;
  readonly tag: string;
  readonly nesting: -1 | 0 | 1;
  readonly level: number | null;
  readonly block: boolean;
  readonly hidden: boolean;
  readonly content: string;
  readonly markup: string;
  readonly info: string;
  readonly attrs: Json;
  readonly meta: Json;
  readonly span: TokenSpan | null;
  readonly children: readonly ProjectedToken[] | null;
}
export interface MarkdownProjection {
  readonly format: 'rapier-parsed/1';
  readonly source: {
    readonly revision: Revision;
    readonly chars: number;
    readonly hash: {readonly algorithm: 'sha256'; readonly encoding: 'utf16le'; readonly value: string};
  };
  readonly grammar: GrammarIdentity;
  readonly body: Utf16Span;
  readonly frontmatter: Utf16Span | null;
  readonly tokens: readonly ProjectedToken[];
  readonly definitions: Json;
  readonly coverage: {readonly tokens: 'complete'; readonly tokenCount: number; readonly spans: 'complete' | 'partial'};
  readonly omissions: readonly {readonly domain: string; readonly reason: string; readonly count?: number}[];
}
export function projectMarkdown(parsed: ParsedMarkdown): MarkdownProjection;
export function projectionMatches(projection: MarkdownProjection, current: {
  readonly source: string; readonly revision: Revision; readonly grammar: GrammarIdentity;
}): boolean;
