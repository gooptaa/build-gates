export interface BuildGatesConfig {
  /** The closed, case-sensitive set of target names. */
  environments: readonly string[];
}

export declare function defineConfig<const T extends BuildGatesConfig>(config: T): T;
