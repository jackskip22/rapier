// SPDX-License-Identifier: MIT
export type WillLaw = 'keep' | 'append' | 'edit';
export type WillFault = 'malformed_marker' | 'unpaired_marker' | 'unknown_version' | 'unknown_law' | 'intent_over_bound';
export interface WillRegion {
  index: number; law: WillLaw; intent: string | null;
  openerLine: number; openerStart: number; openerEnd: number; openerContentEnd: number;
  closerLine: number; closerStart: number; closerEnd: number;
  start: number; end: number;
}
export interface WillMarker { kind: 'open' | 'close' | 'near'; law: WillLaw | ''; intent: string | null; content: string; fault?: WillFault; line?: number; start?: number; end?: number; contentEnd?: number; }
export interface Will {
  present: boolean;
  fault: WillFault | '';
  faults: {mode: WillFault; line: number; start: number; end: number}[];
  blocks: {start: number; end: number}[];
  markers: WillMarker[];
  regions: WillRegion[];
  text: string;
}
export function hasWillMarkers(text: string): boolean;
export function parseWill(text: string): Will;
export function willGovern(will: Will, start: number, end: number): WillLaw;
export function willRegionsIn(will: Will, start: number, end: number): WillRegion[];
export function willTouchesMarker(will: Will, start: number, end: number): WillRegion | {law: 'keep'} | null;
export function willIntentOf(will: Will, start: number, end: number): string;
export function willMarkerOf(line: string): WillMarker | null;
export function terminatorWidth(last: number, prior: number): number;
export function stripOneTerminator(text: string): string;
export interface WillSplice {pos: number; removed: string; inserted: string;}
export interface WillRestoreOptions {
  restores?: readonly WillSplice[] | null;
}
export interface WillTransitionOptions extends WillRestoreOptions {
  restored?: Map<number, WillSplice[]> | null;
}
export type WillTransitionRefusal =
  | {law: 'keep'; rule: 'before_faulted' | 'result_faulted'; faults: {mode: WillFault; line: number}[]; start: number; end: number}
  | {law: WillLaw; rule: 'marker_span_touched'; editIndex: number; region: number; start: number; end: number}
  | {law: 'keep'; rule: 'marker_sequence_mismatch'; start: number; end: number}
  | {law: 'keep' | 'append'; rule: 'law_violated'; region: number; start: number; end: number};
export function willOffsetBefore(rows: readonly WillSplice[], offset: number): number;
export function willTransition(beforeText: string, afterText: string, splices: readonly WillSplice[],
  markerSplices?: readonly WillSplice[], options?: WillTransitionOptions): WillTransitionRefusal | null;
export type WillEvaluation =
  | {outcome: 'applied'}
  | {outcome: 'invalid'; reason: 'precondition'; rule: 'invalid_unicode' | 'malformed_splice' | 'out_of_range_splice' | 'source_mismatch'}
  | ({outcome: 'refused'; reason: 'document_law'} & WillTransitionRefusal);
export function evaluateWill(beforeText: string, splices: readonly WillSplice[], options?: WillRestoreOptions): WillEvaluation;
