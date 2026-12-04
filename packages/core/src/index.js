import { createRequire } from 'node:module';

import { BuildGatesError, codes } from './diagnostics.js';
import { configDigest, findConfig, loadConfig, loadConfigFresh, validateConfig } from './config.js';
import { resolveTarget } from './target.js';

export { BuildGatesError, codes } from './diagnostics.js';
export {
  PACKAGE_KEY, configDigest, configFileNames, findConfig, loadConfig, loadConfigFresh, validateConfig,
} from './config.js';
export { TARGET_ENV_VAR, resolveTarget, targetSources } from './target.js';
export { COMPILE_TIME_SPECIFIER, supportedExtensions, transform } from './compile.js';

const { version } = createRequire(import.meta.url)('../package.json');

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
 * the config is discovered from `cwd` upward.
 *
 * @param {{
 *   cwd?: string,
 *   cli?: { target?: unknown, config?: unknown },
 *   options?: { target?: unknown, config?: unknown },
 *   env?: Record<string, string | undefined>,
 * }} [inputs]
 */
export function resolveBuildGates(inputs = {}) {
  const found = locate(inputs);
  return finish(found, loadConfig(found), inputs);
}

/**
 * Like `resolveBuildGates`, but reads the current config file contents,
 * bypassing Node's module caches. Use it to re-resolve after a watched config
 * file changes.
 *
 * @param {Parameters<typeof resolveBuildGates>[0]} [inputs]
 */
export async function resolveBuildGatesFresh(inputs = {}) {
  const found = locate(inputs);
  return finish(found, await loadConfigFresh(found), inputs);
}

function locate({ cwd = process.cwd(), cli = {}, options = {} }) {
  return findConfig({ cwd, configFile: selectConfigFile(cli.config, options.config) });
}

function finish(found, value, { cli = {}, options = {}, env = process.env }) {
  const config = validateConfig(value, found.file);
  const { target, source, overridden } = resolveTarget(config, {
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
    // Hosts fold this into every transform cache key so results never cross
    // targets, configs, or core versions.
    cacheKey: JSON.stringify(['build-gates', version, digest, target]),
    // Files whose changes must invalidate watch and persistent caches.
    dependencies: Object.freeze([found.file]),
  });
}
