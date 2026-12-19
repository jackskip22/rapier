// SPDX-License-Identifier: MIT
export type ActorKind = 'human' | 'agent' | 'system';
export interface Actor { kind: ActorKind; id: string; name?: string; }
export type DocKind = 'markdown' | 'text' | 'code' | 'drawing' | 'svg' | 'ora';
export interface Metadata { filename: string; docKind: DocKind; }
export interface MetadataEffect {
  filename?: {before: string; after: string};
  docKind?: {before: DocKind; after: DocKind};
}
export type LedgerData = null | boolean | number | string | LedgerData[] | {[key: string]: LedgerData};
export interface Splice { pos: number; removed: string; inserted: string; }
export interface Transaction {
  id: string; documentAuthority: string; baseRevision: number; revision: number; actor: Actor;
  transport: 'platform' | 'webmcp'; operation: string; requestId: string | null; sourceTransactionId: string | null;
  affectedBlockIds: number[]; parent: string | null; reverts: string | null; reapplies: string | null;
  createdAt: number | null; turnId?: string | null; sourceTransactionIds?: string[];
  label?: string | null; turnLabel?: string | null; turnBaseRevision?: number;
  contribution?: string; contributionBaseRevision?: number; remoteTransactionId?: string;
}
export interface AuthoredPlacement { basis: string[]; source: string; splices: Splice[]; }
export type DrawingPayloadKind = 'vector-stroke' | 'raster-tile' | 'watercolor-layer';
export interface DrawingStrokeRecord { index: number; before: {[key: string]: LedgerData} | null; after: {[key: string]: LedgerData} | null; }
export interface DrawingShapeRef { id: string; recognized: string; }
export interface DrawingRasterTileRecord { id: string; px?: [number, number] | null; box?: [number, number, number, number] | null; beforeRaster: string | null; afterRaster: string | null; }
export interface DrawingWatercolorLayerRecord { id: string; paper?: string | null; opacity?: number | null; px?: [number, number] | null; box?: [number, number, number, number] | null; beforeRaster: string | null; afterRaster: string | null; }
export interface DrawingPayload {
  kind: DrawingPayloadKind;
  strokes?: DrawingStrokeRecord[];
  shapes?: DrawingShapeRef[];
  tiles?: DrawingRasterTileRecord[];
  layers?: DrawingWatercolorLayerRecord[];
  delta?: {[key: string]: LedgerData};
  selection?: string[];
  redoSelection?: string[];
  solo?: boolean;
  redoSolo?: boolean;
  shift?: {dx: number; dy: number};
  agent?: {before: string; after: string; transactionId?: string | null};
}
export interface JournalRecord {
  transaction: Transaction; splices?: Splice[]; beforeHash: string; afterHash: string;
  metadata?: MetadataEffect; authored?: AuthoredPlacement; drawing?: DrawingPayload; derivedCommentIndex?: number;
  changeSet?: {[key: string]: LedgerData};
}
export interface LedgerRecord extends JournalRecord { splices: Splice[]; }
export interface LedgerEnvelope {
  format: 'rapier-ledger/2';
  documentAuthority: string;
  start: {text: string; revision: number; root: string; sha256: string; metadata: Metadata};
  records: LedgerRecord[];
  head: {revision: number; root: string; sha256: string; metadata: Metadata};
  complete: boolean;
  sha256: string;
}
export interface AuthorshipEnvelope { format: 'rapier-authorship/1'; sha256: string; runs: [number, number, ActorKind, string, number | null][]; }
export interface ReadLedger { ledger: LedgerEnvelope; text: string; metadata: Metadata; root: string; revision: number; complete: boolean; }
export interface LedgerInput { text: string; metadata: Metadata; records: JournalRecord[]; earlier?: JournalRecord[]; documentAuthority?: string; revision?: number; root?: string; complete?: boolean; }

export function openLedger(text: string, options?: {filename?: string; docKind?: DocKind; documentAuthority?: string}): LedgerEnvelope;
export function exportLedger(input: LedgerInput): LedgerEnvelope;
export function readLedger(input: LedgerEnvelope, expectedText?: string, expectedMetadata?: Metadata): ReadLedger;
export function replaceLedgerText(input: LedgerEnvelope, text: string, options?: {actor?: Actor; operation?: string; at?: number | null}): LedgerEnvelope;
export function ledgerWithStart(input: LedgerEnvelope, text: string): LedgerEnvelope;
export interface HistoryEnvelope<Segment = unknown> {
  schemaVersion: 5; documentAuthority: string; documentRevision: number;
  ledger: LedgerRecord[]; branch: string[]; cursor: number; earliestRevision: number;
  earliestHash: string; sourceRootId: string; earliestMetadata: Metadata; documentMetadata: Metadata;
  segmentIdentity: Segment[]; historyComplete: boolean; trimReason: '' | 'carried_start'; trimmedBytes: 0;
}
export function historyEnvelope<Segment = unknown>(input: LedgerEnvelope, segmentIdentity?: Segment[], expectedText?: string, expectedMetadata?: Metadata): HistoryEnvelope<Segment>;
export function agentActorId(door: string, agent?: {name: string} | null): string;
export function textRoot(text: string): string;
export function rootAfter(root: string, splice: Splice): string;
export function sha256State(): {update(input: Uint8Array): void; finish(): string; readonly bytes: number};

export function authorship(input: LedgerEnvelope): AuthorshipEnvelope;
export function readAuthorship(input: AuthorshipEnvelope, text: string): AuthorshipEnvelope;
export function ledgerFromAuthorship(input: AuthorshipEnvelope, text: string, documentAuthority: string, metadata: Metadata): LedgerEnvelope;

export type MergeConflict =
  | {kind: 'identity'; code: 'act_identity_conflict' | 'act_order_conflict'; actId?: string}
  | {kind: 'history'; code: 'record_transport_conflict'}
  | {kind: 'metadata'; code: 'metadata_assignment_conflict' | 'inverse_target_unavailable' | 'record_transport_conflict'; fields?: (keyof Metadata)[]}
  | (TextMergeConflict & {code: 'text_overlap_unpreserved'});
export interface MergeResult {
  text: string; metadata: Metadata; ledger: LedgerEnvelope;
  clean: boolean;
  conflicts: MergeConflict[];
  review: {required: boolean; base: string; proposed: string};
}
export function merge(first: LedgerEnvelope, second: LedgerEnvelope): MergeResult;
export function transportInterval(start: number, end: number, splices: Splice[]): {start: number; end: number} | null;
export function transportTouchedInterval(start: number, end: number, splices: Splice[]): {start: number; end: number};

export type HistoryTransaction = Pick<Transaction, 'id' | 'baseRevision' | 'revision' | 'actor' | 'createdAt'> & Partial<Transaction>;
export interface HistoryRecord {
  transaction: HistoryTransaction; splices?: Splice[]; beforeHash?: string; afterHash?: string;
  metadata?: MetadataEffect; authored?: AuthoredPlacement; derivedCommentIndex?: number;
  changeSet?: {[key: string]: LedgerData};
}
export interface HistoryInput {
  source: string; metadata: Metadata; records: HistoryRecord[];
  revision?: number; earliestRevision?: number; earliestRoot?: string; complete?: boolean;
}
export interface HistoryFailure {
  ok: false;
  reason: 'history_invalid' | 'history_unavailable' | 'range_invalid' | 'act_unavailable' | 'act_invalid' | 'act_forbidden' | 'will_refused';
}
export interface HistoryAct {
  id: string; actor: Actor; createdAt: number | null; baseRevision: number; revision: number; operation: string;
  turnId?: string; contribution?: string; sourceTransactionId?: string; sourceTransactionIds?: string[];
  reverts?: string; reapplies?: string; label?: LedgerData; affectedBlockIds?: number[];
  metadata?: MetadataEffect; active?: boolean;
}
export interface HistoryGroup { id: string; actor: Actor; actIds: string[]; createdAt: number | null; turnId?: string; }
export interface HistorySnapshot { source: string; revision: number; earliestRevision: number; complete: boolean; }
export interface HistoryReplay extends HistorySnapshot {
  ok: true; initialSource: string; metadata: Metadata; initialMetadata: Metadata;
  acts: HistoryAct[]; effectiveActIds: string[]; groups: HistoryGroup[];
}
export interface HistorySourceBefore extends HistorySnapshot { ok: true; metadata: Metadata; act: HistoryAct; }
export interface HistoryRange { from?: number; to?: number; actId?: string; }
export interface HistorySourceRange { from: number; to: number; source: string; }
export interface ProjectedHistoryAct extends HistoryAct { before: HistorySourceRange; after: HistorySourceRange; }
export interface HistoryProjection extends HistorySnapshot, HistorySourceRange {
  ok: true; acts: ProjectedHistoryAct[]; groups: HistoryGroup[]; before?: HistorySourceRange;
}
export interface HistoryBlock<Id = unknown> { id: Id; from: number; to: number; }
export interface HistoryPlaces<Id = unknown> extends HistorySnapshot {
  ok: true; initialSource: string; acts: HistoryAct[];
  blocks: (HistoryBlock<Id> & {source: string; acts: ProjectedHistoryAct[]})[]; reversed: string[];
}
export interface UndoHunk {
  actId: string; spliceIndex: number; hunkIndex: number; splice: Splice;
  beforeSource: string; actSource: string; priorSplices: Splice[];
}
export interface SelectiveUndoOptions {
  actor?: Actor;
  keepHunk?: (hunk: UndoHunk) => boolean;
  splitSplice?: (input: {actId: string; beforeSource: string; splice: Splice}) => Splice[];
}
export interface SupersededHunk { actId: string; hunk: string; laterActIds: string[]; reason: 'later_edit' | 'already_undone'; }
export interface SelectiveUndo {
  ok: true; splices: Splice[]; after: string; actIds: string[]; sourceTransactionIds: string[];
  metadata: MetadataEffect | null; afterMetadata: Metadata; effectChanged: boolean; unchanged: boolean;
  superseded: SupersededHunk[]; overlaps: SupersededHunk[];
}
export function selectiveUndo(input: HistoryInput, actIds: string[], options?: SelectiveUndoOptions): SelectiveUndo | HistoryFailure;
export function replayHistory(input: HistoryInput): HistoryReplay | HistoryFailure;
export function sourceBefore(input: HistoryInput, actId: string): HistorySourceBefore | HistoryFailure;
export function historyProjection(input: HistoryInput, range?: HistoryRange): HistoryProjection | HistoryFailure;
export function historyProjections(input: HistoryInput, ranges: (HistoryRange | undefined)[]): {ok: true; projections: (HistoryProjection | HistoryFailure)[]} | HistoryFailure;
export function historyPlaces<Id>(input: HistoryInput, blocks: HistoryBlock<Id>[]): HistoryPlaces<Id> | HistoryFailure;
export function groupHistoryActs(acts: Pick<HistoryAct, 'id' | 'actor' | 'createdAt' | 'turnId'>[]): HistoryGroup[];
export function pictureHistorySplices(input: Pick<HistoryInput, 'source' | 'records'>, target: HistoryRecord, redo: boolean): Splice[] | null;
export interface SourceTransportEntry { client: string; splices: {at: number; remove: number; insert: string}[]; }
export interface AuthoredRecord {
  transaction: Pick<Transaction, 'id'> & Partial<Transaction>; splices: Splice[];
  authored?: AuthoredPlacement; metadata?: MetadataEffect; derivedCommentIndex?: number;
}
export interface SourceTransposition {
  text: string; splices: Splice[]; sourceIndices: number[];
  against: {transaction: {id: string}; splices: Splice[]}[];
}
export interface AuthoredHistory<Record extends AuthoredRecord = AuthoredRecord> {
  text: string; records: Record[]; origins: Map<string, AuthoredPlacement>;
}
export interface ProjectedAuthoredHistory<Record extends AuthoredRecord = AuthoredRecord> extends AuthoredHistory<Record> {
  sourceIndices: Map<string, number[]>;
}
export interface AuthoredTransposition<Record extends AuthoredRecord = AuthoredRecord> {
  text: string; splices: Splice[]; submittedBefore: string; submitted: string; against: Record[];
}
export function transposeSource(base: string, splices: Splice[], client: string, log: SourceTransportEntry[]): SourceTransposition;
export function authoredBasis(records: Pick<AuthoredRecord, 'transaction' | 'authored'>[]): string[];
export function authoredPlacement(source: string, splices: Splice[], basis: string[]): AuthoredPlacement;
export function authoredHistory<Record extends AuthoredRecord>(base: string, records: Record[], selected: ReadonlySet<string>): ProjectedAuthoredHistory<Record>;
export function authoredHistory<Record extends AuthoredRecord>(base: string, records: Record[], selected?: null): AuthoredHistory<Record>;
export function authoredHistory<Record extends AuthoredRecord>(base: string, records: Record[], selected?: ReadonlySet<string> | null): AuthoredHistory<Record> | ProjectedAuthoredHistory<Record>;
export function transposeAuthored<Record extends AuthoredRecord>(base: string, records: Record[], incoming: AuthoredRecord & {authored: AuthoredPlacement}, submitted: string[]): AuthoredTransposition<Record>;

export {writeDocument, readDocument, writeParts, readParts} from './ledger/carried.mjs';

export interface TextConflictVariant { device: string; text: string; }
export interface TextConflictDescriptor { start: number; end: number; block: string; variants: TextConflictVariant[]; }
export interface TextConflict extends TextConflictDescriptor { kind: 'text'; id: string; }
export type TextMergeConflict =
  | (TextConflictDescriptor & {kind: 'text' | 'no-ancestor' | 'will' | 'document-bindings' | 'ambiguous-alignment-or-budget'; base: string | null})
  | {kind: 'existing-conflict'; advisory: true};
export interface TextMerge { text: string; clean: boolean; conflicts: TextMergeConflict[]; }
export interface TextMergeOptions { oursId: string; theirsId: string; }
export function mergeText(base: string | null, ours: string, theirs: string, options?: TextMergeOptions): TextMerge;
export function inspectTextConflicts(text: string, options?: {nested?: boolean}): TextConflict[];
export function resolveTextConflict(text: string, conflict: TextConflictDescriptor, device: string | number): string;
export function mapTextConflictVariants(text: string, mapper: (variant: string) => string): string;

export function validDrawingPayload(payload: unknown): payload is DrawingPayload;
export function invertDrawingPayload(payload: DrawingPayload): DrawingPayload;
export function drawingPayloadFromDelta(entry: unknown, options?: {[key: string]: unknown}): DrawingPayload;
export function openDrawingLedger(recipe: unknown, options?: {filename?: string; docKind?: DocKind; documentAuthority?: string; rasters?: {[ref: string]: string}}): LedgerEnvelope;
export function readDrawingLedger(envelope: LedgerEnvelope, options?: {expectedText?: string; expectedMetadata?: Metadata; rasters?: {[ref: string]: string}; fonts?: unknown[]}): LedgerEnvelope;
export function drawingLedgerRasters(ledger: LedgerEnvelope): {[ref: string]: string};
export function syncDrawingLedgerRecipe(ledger: LedgerEnvelope, recipe: unknown, options?: {[key: string]: unknown}): LedgerEnvelope;
export function bindDrawingLedgerState<T extends object>(state: T): T;
export function initDrawingLedgerState(state: object, recipe: unknown, options?: {[key: string]: unknown}): LedgerEnvelope;
export function drawingUndoEntries(state: object): unknown[];
export function drawingRedoEntries(state: object): unknown[];
export function drawingAllEntries(state: object): unknown[];
export function drawingHeadEntry(state: object, redo?: boolean): unknown;
export function drawingUndoCount(state: object): number;
export function drawingRedoCount(state: object): number;
export function drawingHasHistory(state: object): boolean;
export function drawingCaptureBranch(state: object): unknown;
export function drawingRestoreBranch(state: object, saved: unknown): void;
export function drawingPushSnapshot(state: object, snapshot: unknown, amend?: boolean, restoreFn?: (entry: unknown) => unknown, historyRecipeFn?: (recipe: unknown) => unknown): unknown;
export function drawingSealSnapshot(state: object, before: unknown, entry: unknown, afterRecipe: unknown, explicitBeforeRecipe?: unknown): unknown;
export function drawingReplaceHead(state: object, entry: unknown, afterRecipe: unknown): unknown;
export function drawingCoalesceFrom(state: object, topEntry: unknown, entry: unknown, afterRecipe: unknown): boolean;
export function drawingStepAmendable(state: object, entry: unknown, ids: string[]): boolean;
export function drawingAmendEntry(state: object, entry: unknown, shapes: {id: string}[], afterRecipe: unknown, copyShapeFn?: (shape: unknown) => unknown): boolean;
export function drawingNavigate(state: object, redo?: boolean, currentHistoryRecipeFn?: () => unknown): unknown;
