import type { BuildGatesOptions } from './rollup.js';

export type { BuildGatesManifestOptions, BuildGatesOptions, FileCondition } from './rollup.js';

/** A Vite plugin. It runs before Vite's own transforms (`enforce: 'pre'`). */
export declare function buildGates(options?: BuildGatesOptions): { name: string; enforce: 'pre'; [hook: string]: any };
