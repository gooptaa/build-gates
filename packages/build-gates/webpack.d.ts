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
}

export declare class BuildGatesPlugin {
  constructor(options?: BuildGatesPluginOptions);
  apply(compiler: any): void;
}
