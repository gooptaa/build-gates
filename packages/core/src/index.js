import { createRequire } from 'node:module';

import { BuildGatesError, codes } from './diagnostics.js';
import { configDigest, findConfig, loadConfig, loadConfigGraph, validateConfig } from './config.js';
import { CLI_CONFIG_ENV_VAR, resolveTarget } from './target.js';

export { BuildGatesError, codes } from './diagnostics.js';
export {
  PACKAGE_KEY, configDigest, configFileNames, environmentsOf, findConfig, loadConfig, loadConfigFresh, loadConfigGraph,
  validateConfig,
} from './config.js';
export {
  CLI_CONFIG_ENV_VAR, CLI_TARGET_ENV_VAR, TARGET_ENV_VAR, resolveTarget, selectTarget, targetSources,
} from './target.js';
export {
  DEFAULT_MANIFEST_FILE, createManifest, parseManifestOption, serializeManifest,
} from './manifest.js';
export { componentExtensions, componentReferencesCompileTime, unsupportedFileReason } from './components.js';
export { isCompiledComponent } from './component-view.js';
export { inlineScripts } from './html.js';
export { retire } from './retire.js';
export { supportedNode, unsupportedNodeHint } from './node-version.js';
export { beginOutputs, combineOutputs, settleOutputs, settlePromised } from './outputs.js';
export { createProvenanceCheck, manifestRecords, stampComment, stampsIn, targetStamp, mentionsStamp } from './provenance.js';
export {
  COMPILE_TIME_SPECIFIER, mentionsSpecifier, referencesCompileTime, supportedExtensions, transform,
} from './compile.js';

const { version } = createRequire(import.meta.url)('../package.json');

/** The core version, part of every cache key. */
export const coreVersion = version;

function selectConfigFile(cli, option) {
  const value = cli ?? option;
  if (value !== undefined && (typeof value !== 'string' || value === '')) {
    throw new BuildGatesError(codes.CONFIG_NOT_FOUND,
      `the config path must be a non-empty string; received ${JSON.stringify(value) ?? String(value)}.`);
  }
  return value;
}

/**
 * Resolve the config and the active target for one build or test invocation.
 * Adapters and the CLI call this before transforming any source.
 *
 * Precedence, highest first, for both the target and an explicit config path:
 * the Build Gates CLI flag, then the adapter option, then (target only) the
 * BUILD_GATES_TARGET environment variable. Without an explicit config path,
 * the config is discovered from `cwd` upward. In a process the CLI started,
 * BUILD_GATES_CLI_TARGET and BUILD_GATES_CLI_CONFIG carry its flags.
 *
 * @param {{
 *   cwd?: string,
 *   cli?: { target?: unknown, config?: unknown },
 *   options?: { target?: unknown, config?: unknown },
 *   env?: Record<string, string | undefined>,
 * }} [inputs]
 */
export function resolveBuildGates(inputs = {}) {
  const found = locateConfig(inputs);
  return withConfigFile(found, () => finish(found, loadConfig(found), inputs));
}

/**
 * Like `resolveBuildGates`, but reads the current contents of the config file
 * and the files it imports, bypassing Node's module caches. Use it to
 * re-resolve after one of the resolution's `dependencies` changes. Its
 * `dependencyHashes` give each file's contents as they were read. A
 * resolution error carries the files known so far in `dependencies` too, and
 * their hashes in `hashes`.
 *
 * @param {Parameters<typeof resolveBuildGates>[0]} [inputs]
 */
export async function resolveBuildGatesFresh(inputs = {}) {
  const found = locateConfig(inputs);
  return withConfigFile(found, async () => {
    const { value, dependencies, hashes } = await loadConfigGraph(found);
    try {
      return finish(found, value, inputs, dependencies, hashes);
    } catch (error) {
      if (error instanceof BuildGatesError) {
        error.dependencies ??= dependencies;
        error.hashes ??= hashes;
      }
      throw error;
    }
  });
}

/**
 * Once the config is located, every resolution error carries its path as
 * `configFile`, and the files to watch as `dependencies`, so watch-mode hosts
 * can rebuild when the config is fixed.
 */
function withConfigFile(found, resolve) {
  const tag = error => {
    if (error instanceof BuildGatesError) {
      error.configFile = found.file;
      error.dependencies ??= Object.freeze([found.file]);
    }
    throw error;
  };
  try {
    const result = resolve();
    return result instanceof Promise ? result.catch(tag) : result;
  } catch (error) {
    return tag(error);
  }
}

/**
 * Find the config file `resolveBuildGates` would load, without loading it.
 *
 * @param {Parameters<typeof resolveBuildGates>[0]} [inputs]
 */
export function locateConfig({ cwd = process.cwd(), cli = {}, options = {}, env = process.env } = {}) {
  return findConfig({ cwd, configFile: selectConfigFile(cli.config ?? env[CLI_CONFIG_ENV_VAR], options.config) });
}

function finish(found, value, { cli = {}, options = {}, env = process.env }, dependencies = [found.file], hashes) {
  const config = validateConfig(value, found.file);
  const { target, source, overridden, warnings } = resolveTarget(config, {
    cli: cli.target, option: options.target, env,
  });
  const digest = configDigest(config);

  return Object.freeze({
    config,
    configFile: found.file,
    configDigest: digest,
    target,
    targetSource: source,
    overridden: Object.freeze(overridden),
    // Messages hosts show as warnings, such as a target override (BG007).
    warnings: Object.freeze(warnings),
    // Hosts fold this into every transform cache key so results never cross
    // targets, configs, or core versions.
    cacheKey: JSON.stringify(['build-gates', version, digest, target]),
    // Files whose changes must invalidate watch and persistent caches: the
    // config, and from a fresh resolution the local files it imports.
    dependencies: Object.freeze([...dependencies]),
    // From a fresh resolution: each dependency's content hash as it was read,
    // before evaluation (see loadConfigGraph).
    ...(hashes && { dependencyHashes: hashes }),
  });
}
