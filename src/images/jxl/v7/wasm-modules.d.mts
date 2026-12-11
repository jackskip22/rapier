/** The package's canonical WebAssembly modules, compiled by the host. */
export type WasmModuleName = 'kernels' | 'jpeg' | 'decode' | 'rebuild' | 'general' | 'unified';
export type WasmModules = Partial<Record<WasmModuleName, WebAssembly.Module>>;

/** Supply canonical modules before the first codec call in this realm. Each entry uses its own instance memory.
 * Import the modules and assets from the same package version. Repeated calls preserve modules already supplied. */
export function provideWasm(modules: WasmModules): void;
