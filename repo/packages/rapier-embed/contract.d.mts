// SPDX-License-Identifier: MIT
export type Feature = 'draw' | 'paint' | 'notes' | 'readAloud' | 'share' | 'find';
export type Accent = 'Teal' | 'Blue' | 'Amber' | 'Green' | 'Red' | 'Purple' | 'Pink' | 'Gray';
export type AssetType = 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif' | 'image/jxl' | 'image/svg+xml';
export interface Limits { readonly documentBytes: number; readonly pictureBytes: number; }
export const FEATURES: readonly Feature[];
export const LIMITS: Limits;
export const ASSET_TYPES: readonly AssetType[];
export interface Refusal extends Error { code: string; }
export function refusal(code: string, reason?: string): Refusal;
export function coded<T extends ErrorConstructor>(code: string, Type: T, message: string): InstanceType<T> & {code: string};
export interface Settings {
  features?: Feature[];
  language?: string;
  limits?: Partial<Limits>;
  palette?: {accent: Accent};
}
export interface AcceptedSettings {
  readonly features: readonly Feature[];
  readonly language: string;
  readonly limits: Limits;
  readonly palette?: {readonly accent: Accent};
}
export function normalizeSettings(value?: Settings, policy?: {features?: readonly Feature[]; accents?: readonly Accent[]; languages?: readonly string[]; limits?: Limits}): AcceptedSettings;
export function snapshotSettings(value: Settings | undefined): Readonly<Partial<AcceptedSettings>> | undefined;
export function pickDeviceFile(document: Document, signal?: AbortSignal): Promise<File | null>;
export interface FilePickerSnapshot {
  port: unknown;
  portGeneration: unknown;
  baseRevision: number | string | null;
  timer?: ReturnType<typeof setTimeout>;
  reading?: boolean;
  committing?: boolean;
}
export type FilePickerPending<Snapshot extends FilePickerSnapshot = FilePickerSnapshot> =
  Omit<Snapshot, 'requestId' | 'controller' | 'started' | 'host' | 'timer' | 'reading' | 'committing'> & {
    requestId: string;
    controller: AbortController;
    started(value: boolean): void;
    host: boolean;
    timer?: ReturnType<typeof setTimeout>;
    reading?: boolean;
    committing?: boolean;
  };
export type FilePickerReply = {requestId: string; baseRevision: number | string | null} & (
  {type: 'open-ack'; payload?: Record<string, never>} |
  {type: 'open-result'; payload: {file: File | null}} |
  {type: 'open-nack'; payload: {code: string; reason: string}}
);
export interface FilePickerPorts<Snapshot extends FilePickerSnapshot = FilePickerSnapshot> {
  document: Document;
  refusal(): string | null | undefined;
  snapshot(): Snapshot;
  current(row: FilePickerPending<Snapshot>): boolean;
  settle(): boolean;
  post(type: 'open-request' | 'open-cancel', payload: Record<string, never>, requestId: string, baseRevision: number | string | null): boolean;
  open(file: File, row: FilePickerPending<Snapshot>): unknown;
  notify(code: string): void;
  error(failure: unknown): void;
}
export interface FilePicker<Snapshot extends FilePickerSnapshot = FilePickerSnapshot> {
  pending: FilePickerPending<Snapshot> | null;
  refusal(): string | null | undefined;
  current(row: FilePickerPending<Snapshot> | null | undefined): boolean;
  check(): void;
  cancel(code?: string, tellHost?: boolean): void;
  begin(event?: Pick<Event, 'isTrusted'> | null): false | Promise<boolean>;
  answer(data: FilePickerReply): string;
  selected(file: File | null, row: FilePickerPending<Snapshot>): Promise<void>;
}
export function createFilePicker<Snapshot extends FilePickerSnapshot>(ports: FilePickerPorts<Snapshot>): FilePicker<Snapshot>;
export function assetURL(value: string): string;
export function assetBytes(value: Uint8Array, limit?: number): Uint8Array;
export function bytesHash(bytes: BufferSource): Promise<string>;
export function externalImage(raw: string, asset: {label: string; title?: string}, url: string | null | undefined, base?: string): string;
export interface BrokerAsset {
  bytes: Uint8Array;
  codec: AssetType;
  [metadata: string]: unknown;
}
export interface RetainedAsset extends BrokerAsset { bytes: Uint8Array<ArrayBuffer>; }
export interface AssetBrokerState {
  identity: unknown;
  generation: unknown;
  connected: boolean;
  granted: boolean;
  pictureBytes: number;
  baseRevision: number | string | null;
}
export type AssetBrokerResult = {url: string} | {code: string};
export interface AssetBrokerPorts {
  current(): AssetBrokerState;
  send(type: 'asset-request', payload: {bytesSha256: string; mediaType: AssetType; bytes: Uint8Array<ArrayBuffer>}, requestId: string, baseRevision: number | string | null): boolean;
}
export interface AssetBroker {
  request(asset: BrokerAsset): Promise<AssetBrokerResult>;
  answer(message: {type: 'asset-ack' | 'asset-nack'; requestId: string; baseRevision: number | string | null; payload?: {url?: string; code?: string; reason?: string}}): AssetBrokerResult;
  cancel(code?: string): void;
  lookup(url: string): RetainedAsset | null;
}
export function createAssetBroker(ports: AssetBrokerPorts): Readonly<AssetBroker>;
export function pictureBase(value: string | null | undefined): (((src: string) => string | null) & {vouched: Set<string>; base: string}) | null;
