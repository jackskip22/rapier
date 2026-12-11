import type {PackageDecode, JpegRestore, JpegRecompress, Effort as StillEffort, EncodeOptions as StillOptions,
  PreparationInput, TextureInput, FitOptions as StillFitOptions, VariantsOptions as StillVariantsOptions,
  PixelFidelity, FitFidelity, OutputSize, CodecConfig} from './types.mjs';
import type {EncodedResult, ImageResult} from './result.mjs';
export type * from './types.mjs';
export type {CaptureCompleteOptions, CapturePhotoFidelity as CaptureFidelity} from './capture-complete.mjs';
/** Lossy efforts 6-9 (default 7) and exact efforts 2-9. Higher efforts spend more time searching for smaller files. Lossy efforts 2-5 refuse JXL_UNSUPPORTED. */
export type Effort = Exclude<StillEffort, 1>;
/** Inputs accepted by jpegxl/rapier: pixels, canvases, ImageData, ImageBitmap, VideoFrame, non-JPEG Blob or File, and DecodedImage. JPEG files and Blobs refuse JXL_UNSUPPORTED (use jpegxl/max or jpegxl/jpeg). */
export type RapierInput = Exclude<PreparationInput, TextureInput>;
type LossyEffort = 6 | 7 | 8 | 9;
type ExactFidelity = 'exact' | {quality: 100; ssimulacra2?: never; maxError?: never};
/** jpegxl/rapier encode options: lossy efforts 6-9 (default 7) and exact efforts 2-9, 'exact' or {quality: 1-100}. Higher efforts take longer for smaller files. progressive, jpeg and gainMap refuse JXL_UNSUPPORTED (use jpegxl/max). */
export type EncodeOptions = Omit<StillOptions, 'effort' | 'fidelity' | 'firstRegion' | 'progressive' | 'jpeg' | 'gainMap'> & (
  {effort?: LossyEffort; fidelity?: PixelFidelity} |
  {effort?: Effort; fidelity: ExactFidelity});
/** Retained stub type for fit on jpegxl/rapier (fit rejects with JXL_UNSUPPORTED, use jpegxl/max or jpegxl/upload). */
export type FitOptions = Omit<StillFitOptions, 'effort' | 'firstRegion'> & {
  effort?: Effort};
/** Retained stub output type for variants on jpegxl/rapier (variants rejects with JXL_UNSUPPORTED, use jpegxl/max or jpegxl/upload). */
export type VariantRequest = OutputSize & {
  effort?: Effort;
  progressive?: boolean;
  jpeg?: 'pixels';
  upscale?: boolean} & (
  {maxBytes: number; fidelity?: FitFidelity} |
  {maxBytes?: never; fidelity?: PixelFidelity});
/** Retained stub options type for variants on jpegxl/rapier (variants rejects with JXL_UNSUPPORTED, use jpegxl/max or jpegxl/upload). */
export type VariantsOptions = Omit<StillVariantsOptions, 'outputs' | 'effort' | 'fidelity' | 'firstRegion'> & {
  outputs: readonly VariantRequest[];
  effort?: Effort;
  fidelity?: PixelFidelity};
/** jpegxl/rapier: the still image encoder for single-file Markdown, drawing and painting apps, in one file.
 * Lossy efforts 6-9 (default 7) and exact efforts 2-9, WebGPU at lossy efforts 7-9, HDR and 16-bit samples,
 * ICC and alpha. Refuses effort 1, effort 10, lossy efforts 2-5, JPEG inputs,
 * progressive: true, jpeg, gainMap, fit, variants, measured fidelity, firstRegion, row sources, GPU textures
 * and resumable steps with JXL_UNSUPPORTED.
 * @example const {bytes} = await encode(file, {fidelity: {quality: 90}}) */
export function encode(input: RapierInput, options?: EncodeOptions): Promise<EncodedResult>;
/** Unsupported in jpegxl/rapier: always rejects with JXL_UNSUPPORTED. Import fit from jpegxl/max or jpegxl/upload. */
export function fit(input: RapierInput, options: FitOptions): Promise<ImageResult>;
/** Unsupported in jpegxl/rapier: always rejects with JXL_UNSUPPORTED. Import variants from jpegxl/max or jpegxl/upload. */
export function variants(input: RapierInput, options: VariantsOptions): Promise<ImageResult[]>;
/** Compile the WebAssembly kernels ahead of the first job.
 * @example await prepare() */
export function prepare(): Promise<void>;
/** Whether this realm compiles the WebAssembly kernels with SIMD, or offers a usable WebGPU adapter.
 * @example const gpu = await supported('webgpu') */
export function supported(feature?: 'webgpu'): Promise<boolean>;
/** Register the package decoder hooks in this realm. JPEG inputs belong to jpegxl/max and jpegxl/jpeg.
 * @example configureDecoder((await import('jpegxl/decode')).decode) */
export function configureDecoder(decode: PackageDecode | null, restore?: JpegRestore | null, recompress?: JpegRecompress | null): void;
/** Configure worker and helper settings before the first call or after close() resolves.
 * @example configure({helpers: {count: 3, memoryBytes: 1 << 30}}) */
export function configure(settings?: CodecConfig): void;
/** Close this module's worker and helpers.
 * @example await close() */
export function close(): Promise<void>;
