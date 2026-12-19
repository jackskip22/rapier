// SPDX-License-Identifier: MIT
export declare const TRACE_MODES: readonly string[];
export type TraceMode = 'color' | 'line-art' | 'bw' | 'coloring' | 'poster' | 'silhouette';
export type TraceDetail = 'high' | 'medium' | 'low' | number;

export interface TraceOptions {
  mode?: TraceMode;
  colors?: 'auto' | number;
  detail?: TraceDetail;
  color?: string;
}

export interface TraceShape {
  recognized: 'rect' | 'circle' | 'ellipse' | 'ornament' | 'ink';
  style?: 'solid';
  ink: string;
  opacity?: number;
  cut?: boolean;
  cutWidth?: number;
  pts?: [number, number, number][];
  geom?: Record<string, number>;
  ornament?: {
    w: number;
    h: number;
    d: string;
  };
}

export interface TraceStats {
  colors: number;
  shapes: number;
  gradients?: number;
  mode: string;
}

export interface TraceResult {
  svg: string;
  shapes: TraceShape[];
  width: number;
  height: number;
  stats: TraceStats;
}

export function trace(
  rgba: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  options?: TraceOptions,
  onProgress?: ((fraction: number) => void) | null
): TraceResult;

export function traceRgbaToSvg(
  rgba: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  options?: TraceOptions,
  onProgress?: ((fraction: number) => void) | null
): TraceResult;

export function svgTraceWorkerSource(): string;
