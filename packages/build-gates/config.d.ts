export interface BuildGatesConfig {
  /** The closed, case-sensitive set of target names. */
  environments: readonly string[];
  /** Named lists of environments that env() accepts in place of names (ADR 0013). */
  groups?: { readonly [name: string]: readonly string[] };
}

/**
 * The groups `T` may define: each lists only `T`'s environments, under a name
 * that is not one. Unchecked when the environment names are not literals.
 */
export type ValidGroups<T extends BuildGatesConfig> = string extends T['environments'][number] ? unknown : {
  readonly groups?: {
    readonly [K in keyof T['groups']]: K extends T['environments'][number] ? never : readonly T['environments'][number][];
  };
};

export declare function defineConfig<const T extends BuildGatesConfig>(config: T & ValidGroups<T>): T;
