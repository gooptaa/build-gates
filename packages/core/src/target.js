import { BuildGatesError, codes } from './diagnostics.js';

export const TARGET_ENV_VAR = 'BUILD_GATES_TARGET';

/**
 * How the Build Gates CLI passes its --target and --config flags to the host
 * processes it starts. Hosts read them as the CLI source, so they outrank the
 * adapter options, as the flags do in-process.
 */
export const CLI_TARGET_ENV_VAR = 'BUILD_GATES_CLI_TARGET';
export const CLI_CONFIG_ENV_VAR = 'BUILD_GATES_CLI_CONFIG';

/** Target sources, highest precedence first. */
export const targetSources = Object.freeze(['cli', 'option', 'env']);

const describe = {
  cli: 'the build-gates --target flag',
  option: 'the adapter target option',
  env: `the ${TARGET_ENV_VAR} environment variable`,
};

const hint = `Pass --target, set the adapter's target option, or set ${TARGET_ENV_VAR}.`;

/**
 * Select the one active target for an invocation and check it against the
 * configured environments.
 *
 * A source counts as supplied when its value is not `undefined`. The
 * highest-precedence supplied source wins, and it must hold a configured
 * name: an empty or non-string value fails instead of falling through to a
 * lower source.
 *
 * @param {{ environments: readonly string[] }} config A validated config.
 * @param {{ cli?: unknown, option?: unknown, env?: Record<string, string | undefined> }} inputs
 *   `env` defaults to `process.env`.
 * @returns {{ target: string, source: 'cli' | 'option' | 'env',
 *   overridden: { source: string, value: unknown }[] }}
 */
export function resolveTarget(config, inputs = {}) {
  const selected = selectTarget(inputs);
  if (!selected) {
    throw new BuildGatesError(codes.MISSING_TARGET, 'no target was supplied.', { hint });
  }

  const { value: target, source, overridden } = selected;
  if (typeof target !== 'string' || target === '') {
    throw new BuildGatesError(codes.MISSING_TARGET,
      `${describe[source]} must be a non-empty string; received ${JSON.stringify(target) ?? String(target)}.`,
      { hint });
  }
  if (config.groups && Object.hasOwn(config.groups, target)) {
    throw new BuildGatesError(codes.UNKNOWN_TARGET,
      `target ${JSON.stringify(target)} from ${describe[source]} is a group, not an environment: ` +
      `a build has one target. Its environments: ${config.groups[target].map(name => JSON.stringify(name)).join(', ')}.`,
      { hint: 'Choose one of its environments. build-gates test --all-targets runs a command for each environment.' });
  }
  if (!config.environments.includes(target)) {
    throw new BuildGatesError(codes.UNKNOWN_TARGET,
      `target ${JSON.stringify(target)} from ${describe[source]} is not a configured environment. ` +
      `Configured: ${config.environments.map(name => JSON.stringify(name)).join(', ')}.`,
      { hint: 'Environment names are case-sensitive and match exactly.' });
  }

  return { target, source, overridden };
}

/**
 * Apply target precedence without validating the value. Returns `undefined`
 * when no source supplies a value. Hosts use this for cache identity before
 * the config is loaded; `resolveTarget` validates the same selection.
 *
 * @param {{ cli?: unknown, option?: unknown, env?: Record<string, string | undefined> }} inputs
 * @returns {{ value: unknown, source: 'cli' | 'option' | 'env',
 *   overridden: { source: string, value: unknown }[] } | undefined}
 */
export function selectTarget({ cli, option, env = process.env } = {}) {
  const values = { cli: cli ?? env[CLI_TARGET_ENV_VAR], option, env: env[TARGET_ENV_VAR] };
  const [source, ...rest] = targetSources.filter(name => values[name] !== undefined);
  if (!source) return undefined;
  return {
    value: values[source], source,
    overridden: rest.map(lower => ({ source: lower, value: values[lower] })),
  };
}
