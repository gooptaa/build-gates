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
  // The CLI source when no flag was given in-process: build-gates test sets it.
  cliVariable: `the ${CLI_TARGET_ENV_VAR} environment variable`,
  option: 'the adapter target option',
  env: `the ${TARGET_ENV_VAR} environment variable`,
};

const overrideHints = {
  cliVariable: `build-gates test sets ${CLI_TARGET_ENV_VAR} and ${TARGET_ENV_VAR} for the commands it runs, so ` +
    'that a pinned target cannot replace the targets it tests. To build another target inside it, remove both ' +
    `for that build, for example with env -u ${CLI_TARGET_ENV_VAR} -u ${TARGET_ENV_VAR}. ` +
    'If no build-gates test is running, unset the variable.',
  option: `The adapter target option outranks ${TARGET_ENV_VAR}. Remove one of them, or make them agree.`,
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
 *   overridden: { source: string, value: unknown }[], warnings: string[] }}
 */
export function resolveTarget(config, inputs = {}) {
  const selected = selectTarget(inputs);
  if (!selected) {
    throw new BuildGatesError(codes.MISSING_TARGET, 'no target was supplied.', { hint });
  }

  const { value: target, source, overridden } = selected;
  const label = source === 'cli' && inputs.cli === undefined ? 'cliVariable' : source;
  if (typeof target !== 'string' || target === '') {
    throw new BuildGatesError(codes.MISSING_TARGET,
      `${describe[label]} must be a non-empty string; received ${JSON.stringify(target) ?? String(target)}.`,
      { hint });
  }
  if (config.groups && Object.hasOwn(config.groups, target)) {
    throw new BuildGatesError(codes.UNKNOWN_TARGET,
      `target ${JSON.stringify(target)} from ${describe[label]} is a group, not an environment: ` +
      `a build has one target. Its environments: ${config.groups[target].map(name => JSON.stringify(name)).join(', ')}.`,
      { hint: 'Choose one of its environments. build-gates test --all-targets runs a command for each environment.' });
  }
  if (!config.environments.includes(target)) {
    throw new BuildGatesError(codes.UNKNOWN_TARGET,
      `target ${JSON.stringify(target)} from ${describe[label]} is not a configured environment. ` +
      `Configured: ${config.environments.map(name => JSON.stringify(name)).join(', ')}.`,
      { hint: 'Environment names are case-sensitive and match exactly.' });
  }

  return { target, source, overridden, warnings: overrideWarnings(target, label, overridden) };
}

/**
 * A warning when a lower source named a different target than the one that
 * decided (issue #63). The ranking is deliberate (ADR 0002, ADR 0008), but an
 * override should not be silent. A --target flag given in-process is explicit,
 * so it does not warn.
 *
 * @returns {string[]} The `BG007` message, or none.
 */
function overrideWarnings(target, label, overridden) {
  const differing = overridden.filter(({ value }) => value !== target);
  if (label === 'cli' || differing.length === 0) return [];
  const names = differing.map(({ source, value }) =>
    `${JSON.stringify(value) ?? String(value)} from ${describe[source]}`);
  return [`[${codes.TARGET_OVERRIDDEN}] Build Gates: the target ${JSON.stringify(target)} from ` +
    `${describe[label]} overrides ${names.join(' and ')}.\n${overrideHints[label]}`];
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
