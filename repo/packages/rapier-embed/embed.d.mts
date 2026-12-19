// SPDX-License-Identifier: MIT
import type {AssetType, Refusal, Settings, AcceptedSettings} from './contract.mjs';
export type {Feature, Accent, AssetType, Limits, Refusal, Settings, AcceptedSettings} from './contract.mjs';

export type Revision = number | string;
export type Theme = 'light' | 'dark' | 'system';
export type DocKind = 'markdown' | 'text' | 'code';
export type Build = 'full' | 'reader';

export interface LoadRecord { content: string; revision: Revision; filename?: string; readOnly?: boolean; title?: string;
  baseUrl?: string; }
export interface SaveRequest { content: string; filename: string; docKind: DocKind; codeLang: string; requestId: string; baseRevision: Revision; }
export interface DocumentState { loaded: boolean; dirty: boolean; saving: boolean; closing: boolean; readOnly: boolean; filename?: string; docKind?: DocKind; }
export interface AssetRequest { requestId: string; baseRevision: Revision; bytesSha256: string; mediaType: AssetType; bytes: Uint8Array; signal: AbortSignal; }
export interface ReaderStyle { css?: string; fonts?: {family: string; source: string | ArrayBuffer | ArrayBufferView; descriptors?: FontFaceDescriptors}[]; }
export interface LoadResult { revision: Revision; recoveredDraft: boolean; readOnly: boolean; }
export interface CompareResult { filename: string; }
export type CloseAnswer = 'save' | 'discard' | 'cancel';
export type CloseResult = {saved: true} | {discarded: true} | {forced: true} | {cancelled: true};

export interface MountOptions {
  build?: Build;
  src?: string;
  sessionId?: string;
  documentId?: string;
  load?: LoadRecord | (() => Promise<LoadRecord>);
  save?(request: SaveRequest): {revision: Revision} | Promise<{revision: Revision}>;
  onState?(state: DocumentState): void;
  compare?: boolean;
  onClose?(state: {dirty: boolean}): CloseAnswer | Promise<CloseAnswer>;
  agent?: boolean;
  agentName?: string;
  assets?(request: AssetRequest): Promise<{url: string}>;
  openFile?(request: {requestId: string; baseRevision: Revision; signal: AbortSignal}): File | null | Promise<File | null>;
  settings?: Settings;
  theme?: Theme;
  style?: ReaderStyle;
  plugins?: string;
  approvePlugins?: boolean;
  title?: string;
  timeout?: number;
  onError?(error: Refusal | Error): void;
}

export interface EditorEvents {
  connected: {settings?: AcceptedSettings} & Record<string, unknown>;
  state: DocumentState;
  'close-request': Record<string, unknown>;
  closed: CloseResult;
  error: Refusal | Error;
}

export interface MountedEditor {
  readonly iframe: HTMLIFrameElement;
  readonly ready: Promise<MountedEditor>;
  readonly connected: boolean;
  readonly version: string | null;
  readonly contract: number | null;
  load(content: string, options?: {revision?: Revision; filename?: string; readOnly?: boolean; title?: string; baseUrl?: string}): Promise<LoadResult>;
  load(record: {content: string; revision?: Revision; filename?: string; readOnly?: boolean; title?: string; baseUrl?: string}): Promise<LoadResult>;
  save(): Promise<{revision: Revision}>;
  compare(content: string, options?: {filename?: string}): Promise<CompareResult>;
  close(): Promise<CloseResult>;
  theme(value: Theme): Promise<void>;
  style(value: ReaderStyle): Promise<void>;
  disconnect(): void;
  on<K extends keyof EditorEvents>(type: K, listener: (value: EditorEvents[K]) => void): () => void;
}

export const Rapier: {
  mount(target: HTMLIFrameElement | HTMLElement, options?: MountOptions): MountedEditor;
  conflict(currentRevision: Revision): Error & {code: 'conflict'; currentRevision: Revision};
  readonly version: string;
  readonly contract: 1;
};

export class RapierEditor extends HTMLElement {
  static readonly formAssociated: true;
  value: string;
  name: string;
  disabled: boolean;
  required: boolean;
  readonly form: HTMLFormElement | null;
  readonly labels: NodeList;
  readonly validity: ValidityState;
  readonly validationMessage: string;
  readonly willValidate: boolean;
  checkValidity(): boolean;
  reportValidity(): boolean;
  setCustomValidity(message: string): void;
  save(): Promise<string>;
}
export function defineRapierEditor(registry?: CustomElementRegistry): typeof RapierEditor;

declare global {
  interface HTMLElementTagNameMap { 'rapier-editor': RapierEditor; }
}
