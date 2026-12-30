export type FileCondition = RegExp | ((file: string) => boolean) | readonly (RegExp | ((file: string) => boolean))[];

export interface BuildGatesOptions {
  /** The active target. Outranks BUILD_GATES_TARGET; outranked by the Build Gates CLI. */
  target?: string;
  /** An explicit config path, resolved against the working directory. Skips discovery. */
  config?: string;
  /** Module paths to compile. Defaults to /\.[cm]?[jt]sx?$/. */
  include?: FileCondition;
  /** Module paths to skip. Defaults to node_modules. */
  exclude?: FileCondition;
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

/** A Rollup plugin. Place it before TypeScript, JSX, and resolution plugins. */
export declare function buildGates(options?: BuildGatesOptions): { name: string; [hook: string]: any };

/** An onwarn handler that makes unresolved imports fatal, as the supported profile requires. */
export declare function failOnUnresolvedImport(
  warning: { code?: string; message: string },
  defaultHandler: (warning: any) => void,
): void;
