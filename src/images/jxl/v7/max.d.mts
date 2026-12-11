import type {PackageDecode, JpegRestore, JpegRecompress, Effort as StillEffort, EncodeOptions as StillOptions,
  ImageInput, PreparationInput, FitOptions, VariantsOptions, CodecConfig} from './types.mjs';
import type {EncodedResult, ImageResult, ImageJob as StillJob} from './result.mjs';
import type {ResumableFunction} from './resumable.mjs';
export type * from './types.mjs';
export type {CaptureCompleteOptions, CapturePhotoFidelity as CaptureFidelity} from './capture-complete.mjs';
/** 1 (fastest) to 10 (the most search for the smallest file). Default 7. Higher efforts spend more time searching for smaller files. */
export type Effort = StillEffort | 10;
/** encode's options in jpegxl/max: efforts 1-10, default 7, with JPEG inputs, progressive, firstRegion and {ssimulacra2}. */
export type EncodeOptions = Omit<StillOptions, 'effort'> & {
  /** 1 (fastest) to 10 (smallest file). Default 7. Higher efforts take longer for smaller files, and effort 10 can take minutes. */
  effort?: Effort};
/** An image operation whose encode options can request effort 10. Other operations keep their own options. */
export type ImageJob = Exclude<StillJob, {readonly verb: 'encode'}> |
  {readonly verb: 'encode'; readonly options?: EncodeOptions};
/** jpegxl/max: the full still encoder with efforts 1-10 (default 7), JPEG preservation, progressive passes, {ssimulacra2} targets, firstRegion, row sources, GPU textures and resumable steps.
 * @example const {bytes} = await encode(file, {fidelity: {quality: 90}}) */
export const encode: ResumableFunction<(input: ImageInput, options?: EncodeOptions) => Promise<EncodedResult>>;
/** Fit the same oriented dimensions to maxBytes within explicit fidelity bounds. Efforts 1-9, default 7.
 * @example const {bytes, meetsTarget} = await fit(file, {maxBytes: 100_000}) // bytes is null when nothing fits */
export const fit: ResumableFunction<(input: PreparationInput, options: FitOptions) => Promise<ImageResult>>;
/** Acquire and orient once and encode each explicitly sized output independently. Efforts 1-9, default 7.
 * @example const [small, large] = await variants(file, {outputs: [{width: 480}, {width: 1440}]}) */
export const variants: ResumableFunction<(input: PreparationInput, options: VariantsOptions) => Promise<ImageResult[]>>;
/** Compile the WebAssembly kernels ahead of the first job.
 * @example await prepare() */
export function prepare(): Promise<void>;
/** Whether this realm compiles the WebAssembly kernels with SIMD, or offers a usable WebGPU adapter.
 * @example const gpu = await supported('webgpu') */
export function supported(feature?: 'webgpu'): Promise<boolean>;
/** Configure the JPEG reader and lossless recompression hooks on runtimes without a built-in JPEG decoder.
 * @example configureDecoder((await import('jpegxl/decode')).decode, null, (await import('jpegxl/jpeg')).recompress) */
export function configureDecoder(decode: PackageDecode | null, restore?: JpegRestore | null, recompress?: JpegRecompress | null): void;
/** Configure worker and helper settings before the first call or after close() resolves.
 * @example configure({helpers: {count: 3, memoryBytes: 1 << 30}}) */
export function configure(settings?: CodecConfig): void;
/** Close this module's worker and helpers.
 * @example await close() */
export function close(): Promise<void>;
