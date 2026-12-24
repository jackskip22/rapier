export interface CarriedPart {name: string; type?: string; at?: number; data: Uint8Array}
export function packParts(parts: readonly CarriedPart[], shrink?: (data: Uint8Array) => Uint8Array | null): Uint8Array;
export function isParts(body: Uint8Array): boolean;
export function unpackParts(body: Uint8Array, unpack?: (data: Uint8Array, length: number) => Uint8Array | Promise<Uint8Array>, most?: number): Promise<(CarriedPart & {data: Uint8Array})[]>;
