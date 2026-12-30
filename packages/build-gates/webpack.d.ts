/** A Webpack rule condition, such as a RegExp, an absolute path, or a predicate. */
export type RuleCondition =
  | string
  | RegExp
  | ((value: string) => boolean)
  | readonly RuleCondition[]
  | { and?: readonly RuleCondition[]; or?: readonly RuleCondition[]; not?: RuleCondition };

export interface BuildGatesPluginOptions {
  /** The active target. Outranks BUILD_GATES_TARGET; outranked by the Build Gates CLI. */
  target?: string;
  /** An explicit config path, resolved against the Webpack context. Skips discovery. */
  config?: string;
  /** Modules to compile. Defaults to /\.[cm]?[jt]sx?$/. */
  test?: RuleCondition;
  include?: RuleCondition;
  /** Modules to skip. Defaults to node_modules. */
  exclude?: RuleCondition;
  /**
   * Installed packages to compile too, by name, such as ['@acme/ui']: libraries
   * published with their env() calls in place. Not with `exclude`.
   */
  packages?: readonly string[];
  /**
   * The manifest that names the target, written into the output directory
   * by default as build-gates.json: a relative file name or an object to
   * name it otherwise, or `false` to write none. A build that compiled a
   * module also records its stamp there and in each compiled module, so a
   * later build can tell what it was compiled for (ADR 0016).
   */
  manifest?: boolean | string | BuildGatesManifestOptions;
}

export interface BuildGatesManifestOptions {
  /** Relative to the output directory. Defaults to build-gates.json. */
  fileName?: string;
  /** Recorded as sourceRevision, such as a commit SHA. */
  sourceRevision?: string;
}

export declare class BuildGatesPlugin {
  constructor(options?: BuildGatesPluginOptions);
  apply(compiler: any): void;
}
