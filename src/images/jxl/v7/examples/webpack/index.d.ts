import type {Fidelity, Effort} from 'rapier-jxl/max';

export interface JxlOptions {
  /** As rapier-jxl's encode for PNG sources (and every source when `read` is set). The package default when unset. A JPEG without `read` is kept exactly. */
  fidelity?: Fidelity;
  /** 1 (fastest) to 9 (smallest). Default 3 (fast, not the smallest files). Higher efforts such as 7 take longer for smaller files. */
  effort?: Exclude<Effort, 10>;
  /** Your own decoder for any source, returning 8-bit RGBA ({width, height, data}). With it JPEGs are encoded at `fidelity`. */
  read?: (bytes: Uint8Array, file: string) => Promise<{width: number; height: number; data: Uint8Array | Uint8ClampedArray}>;
  /** Keep encoded files in node_modules/.cache/rapier-jxl, keyed by the source, these options and the package version. Default true. */
  cache?: boolean;
  /** true writes a .jxl beside every JPEG and PNG the build emits (a RegExp: those whose names match). Default false. */
  beside?: boolean | RegExp;
}
/** The plug-in, for webpack 5's or Rspack's `plugins`. */
export function jxl(options?: JxlOptions): {apply(compiler: unknown): void};
/** A generator for image-minimizer-webpack-plugin's `generator` list (`implementation`). */
export function jxlGenerator(options?: Omit<JxlOptions, 'beside'>): (original: {filename: string; data: Uint8Array; warnings: Error[]; errors: Error[]; info: object}) => Promise<object | null>;

/** The raw loader used by the plug-in's image rule. */
export default function loader(this: {
  resourcePath: string;
  rootContext?: string;
  async(): (error: Error | null, source?: string) => void;
  emitFile(name: string, bytes: Uint8Array): void;
}, content: Uint8Array): Promise<void>;
export const raw: true;
