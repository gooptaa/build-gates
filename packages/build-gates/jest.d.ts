/** Options for the build-gates/jest transformer. Every value must be JSON-serializable. */
export interface BuildGatesJestOptions {
  /** The target. Defaults to the BUILD_GATES_TARGET environment variable. */
  target?: string;
  /** The config path. Defaults to the nearest config above the working directory. */
  config?: string;
  /** The Jest transformer that runs after Build Gates, as a module name or path. Defaults to `babel-jest`. */
  transformer?: string;
  /** Options for that transformer. */
  transformerOptions?: Record<string, unknown>;
}

/** Create the transformer. Jest calls this once per test file. */
export declare function createTransformer(options?: BuildGatesJestOptions): Promise<{
  canInstrument: boolean;
  getCacheKey(source: string, filename: string, options: any): string;
  getCacheKeyAsync(source: string, filename: string, options: any): Promise<string>;
  process(source: string, filename: string, options: any): any;
  processAsync(source: string, filename: string, options: any): Promise<any>;
}>;

declare const transformer: { createTransformer: typeof createTransformer };
export default transformer;
