import type { BuildGatesOptions } from './rollup.js';

export type { BuildGatesManifestOptions, BuildGatesOptions, FileCondition } from './rollup.js';

/**
 * An esbuild plugin. Place it before plugins that load JavaScript or
 * TypeScript files, and build with `bundle: true`.
 */
export declare function buildGates(options?: BuildGatesOptions): {
  name: string;
  setup(build: any): void;
};
