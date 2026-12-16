import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';

import {
  BuildGatesError, CLI_CONFIG_ENV_VAR, CLI_TARGET_ENV_VAR, TARGET_ENV_VAR, locateConfig, configDigest, resolveBuildGates, resolveBuildGatesFresh, resolveTarget,
  selectTarget, validateConfig,
} from '../src/index.js';

const config = validateConfig({ environments: ['E0', 'E1', 'E2', 'E3'] });
const env = target => ({ [TARGET_ENV_VAR]: target });
const fails = code => error => error instanceof BuildGatesError && error.code === code;

describe('resolveTarget', () => {
  test('selects one target from a single source', () => {
    assert.deepEqual(resolveTarget(config, { cli: 'E1', env: {} }),
      { target: 'E1', source: 'cli', overridden: [], warnings: [] });
    assert.deepEqual(resolveTarget(config, { option: 'E2', env: {} }),
      { target: 'E2', source: 'option', overridden: [], warnings: [] });
    assert.deepEqual(resolveTarget(config, { env: env('E3') }),
      { target: 'E3', source: 'env', overridden: [], warnings: [] });
  });

  test('ranks the CLI flag over the adapter option over the environment', () => {
    assert.deepEqual(resolveTarget(config, { cli: 'E1', option: 'E2', env: env('E3') }), {
      target: 'E1', source: 'cli',
      overridden: [{ source: 'option', value: 'E2' }, { source: 'env', value: 'E3' }], warnings: [],
    });
    const { warnings, ...rest } = resolveTarget(config, { option: 'E2', env: env('E3') });
    assert.deepEqual(rest, { target: 'E2', source: 'option', overridden: [{ source: 'env', value: 'E3' }] });
    assert.equal(warnings.length, 1);
  });

  test('warns with BG007 when a lower source names another target (#63)', () => {
    const [optionOverEnv] = resolveTarget(config, { option: 'E2', env: env('E3') }).warnings;
    assert.match(optionOverEnv, /^\[BG007\] Build Gates: the target "E2" from the adapter target option overrides "E3" from the BUILD_GATES_TARGET environment variable\.\n/);
    assert.match(optionOverEnv, /Remove one of them/);

    // build-gates test passes its target in BUILD_GATES_CLI_TARGET; a nested
    // build that pins another target is told how to leave it.
    const [nested] = resolveTarget(config, {
      option: 'E2', env: { ...env('E1'), [CLI_TARGET_ENV_VAR]: 'E0' },
    }).warnings;
    assert.match(nested, /the target "E0" from the BUILD_GATES_CLI_TARGET environment variable overrides "E2" from the adapter target option and "E1" from the BUILD_GATES_TARGET/);
    assert.match(nested, /env -u BUILD_GATES_CLI_TARGET -u BUILD_GATES_TARGET\./);

    // No warning when every source agrees, or for an in-process --target flag.
    assert.deepEqual(resolveTarget(config, { option: 'E2', env: { ...env('E2'), [CLI_TARGET_ENV_VAR]: 'E2' } }).warnings, []);
    assert.deepEqual(resolveTarget(config, { cli: 'E1', option: 'E2', env: env('E3') }).warnings, []);
    // Only differing sources are named.
    const [some] = resolveTarget(config, { option: 'E0', env: { ...env('E2'), [CLI_TARGET_ENV_VAR]: 'E0' } }).warnings;
    assert.doesNotMatch(some, /adapter target option/);
    assert.match(some, /overrides "E2" from the BUILD_GATES_TARGET environment variable\./);
  });

  test('names BUILD_GATES_CLI_TARGET in errors when it decides', () => {
    assert.throws(() => resolveTarget(config, { env: { [CLI_TARGET_ENV_VAR]: 'E9' } }),
      { message: /"E9" from the BUILD_GATES_CLI_TARGET environment variable is not a configured/ });
    assert.throws(() => resolveTarget(config, { cli: 'E9', env: {} }),
      { message: /"E9" from the build-gates --target flag/ });
  });

  test('reports a missing target with BG001 and never defaults', () => {
    assert.throws(() => resolveTarget(config, { env: {} }), fails('BG001'));
    assert.throws(() => resolveTarget(config, { env: {} }), { message: /--target.*BUILD_GATES_TARGET/s });
  });

  test('selectTarget applies precedence without validating', () => {
    assert.equal(selectTarget({ env: {} }), undefined);
    assert.deepEqual(selectTarget({ option: 'nope', env: env('E3') }),
      { value: 'nope', source: 'option', overridden: [{ source: 'env', value: 'E3' }] });
    assert.deepEqual(selectTarget({ cli: '', env: {} }), { value: '', source: 'cli', overridden: [] });
  });

  test('reads process.env by default', () => {
    const previous = process.env[TARGET_ENV_VAR];
    process.env[TARGET_ENV_VAR] = 'E0';
    try {
      assert.equal(resolveTarget(config).target, 'E0');
    } finally {
      if (previous === undefined) delete process.env[TARGET_ENV_VAR];
      else process.env[TARGET_ENV_VAR] = previous;
    }
  });

  test('fails on an empty or non-string value instead of falling through', () => {
    for (const inputs of [
      { cli: '', option: 'E2', env: env('E3') },
      { option: '', env: env('E3') },
      { option: null, env: env('E3') },
      { option: 3, env: {} },
      { env: env('') },
    ]) {
      assert.throws(() => resolveTarget(config, inputs), fails('BG001'), JSON.stringify(inputs));
    }
  });

  test('rejects unknown targets with BG002, matching case and whitespace exactly', () => {
    for (const target of ['E99', 'e3', ' E3', 'E3 ']) {
      assert.throws(() => resolveTarget(config, { option: target, env: {} }), fails('BG002'), target);
    }
    assert.throws(() => resolveTarget(config, { cli: 'E99', option: 'E2', env: {} }),
      { code: 'BG002', message: /"E99" from the build-gates --target flag.*Configured: "E0", "E1", "E2", "E3"/ });
  });

  test('escapes a target with a look-alike character in BG002 (#80)', () => {
    assert.throws(() => resolveTarget(config, { option: 'E\u0433', env: {} }),
      { code: 'BG002', message: /target "E\u0433" \("E\\u0433"\) from the adapter target option is not a configured environment\. Configured: "E0", "E1"/ });
    // A printable ASCII name is quoted as before.
    assert.throws(() => resolveTarget(config, { option: 'E9', env: {} }), { message: /target "E9" from/ });
  });

  test('rejects a group as the target with BG002, from every source, naming its environments', () => {
    const grouped = validateConfig({ environments: ['DEV', 'E3-A', 'E3-B'], groups: { E3: ['E3-A', 'E3-B'] } });
    for (const inputs of [{ cli: 'E3', env: {} }, { option: 'E3', env: {} }, { env: env('E3') }]) {
      assert.throws(() => resolveTarget(grouped, inputs), {
        code: 'BG002',
        message: /target "E3" from .* is a group, not an environment: a build has one target\. Its environments: "E3-A", "E3-B"\.\nChoose one of its environments/,
      });
    }
    assert.equal(resolveTarget(grouped, { option: 'E3-B', env: {} }).target, 'E3-B');
  });
});

describe('resolveBuildGates', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'build-gates-core-target-')));
  after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, 'build-gates.config.cjs'),
    `module.exports = { environments: ['E0', 'E1', 'E2', 'E3'] };`);
  writeFileSync(join(root, 'alt.config.cjs'), `module.exports = { environments: ['E2', 'E3', 'E4'] };`);

  test('resolves config and target together', () => {
    const resolution = resolveBuildGates({ cwd: root, options: { target: 'E2' }, env: env('E3') });
    assert.equal(resolution.target, 'E2');
    assert.equal(resolution.targetSource, 'option');
    assert.deepEqual(resolution.overridden, [{ source: 'env', value: 'E3' }]);
    assert.equal(resolution.configFile, join(root, 'build-gates.config.cjs'));
    assert.equal(resolution.configDigest, configDigest(config));
    assert.deepEqual(resolution.dependencies, [join(root, 'build-gates.config.cjs')]);
    assert.ok(Object.isFrozen(resolution));
  });

  test('gives distinct cache keys to distinct targets and configs', () => {
    const key = inputs => resolveBuildGates({ cwd: root, env: {}, ...inputs }).cacheKey;
    const e2 = key({ options: { target: 'E2' } });
    assert.equal(e2, key({ cli: { target: 'E2' } }));
    assert.notEqual(e2, key({ options: { target: 'E3' } }));
    assert.notEqual(e2, key({ options: { target: 'E2', config: 'alt.config.cjs' } }));
  });

  test('ranks the CLI config path over the adapter config option', () => {
    const resolution = resolveBuildGates({
      cwd: root, env: {},
      cli: { config: 'alt.config.cjs', target: 'E4' },
      options: { config: 'build-gates.config.cjs' },
    });
    assert.equal(resolution.configFile, join(root, 'alt.config.cjs'));
    assert.equal(resolution.target, 'E4');
    assert.throws(() => resolveBuildGates({ cwd: root, env: {}, options: { config: '', target: 'E2' } }),
      fails('BG004'));
  });

  test('reads the CLI flags a parent build-gates process passed in the environment', () => {
    const passed = { [CLI_TARGET_ENV_VAR]: 'E4', [CLI_CONFIG_ENV_VAR]: join(root, 'alt.config.cjs') };
    const resolution = resolveBuildGates({
      cwd: root, options: { target: 'E2', config: 'build-gates.config.cjs' }, env: { ...env('E3'), ...passed },
    });
    assert.equal(resolution.configFile, join(root, 'alt.config.cjs'));
    assert.equal(resolution.target, 'E4');
    assert.equal(resolution.targetSource, 'cli');
    assert.deepEqual(resolution.overridden, [{ source: 'option', value: 'E2' }, { source: 'env', value: 'E3' }]);
    assert.equal(locateConfig({ cwd: root, env: passed }).file, join(root, 'alt.config.cjs'));
    // An in-process flag still outranks the environment.
    assert.equal(resolveBuildGates({ cwd: root, cli: { target: 'E3' }, env: passed }).target, 'E3');
    assert.equal(selectTarget({ env: { [CLI_TARGET_ENV_VAR]: '' } }).source, 'cli');
  });

  test('tags errors raised after locating the config with its path', async () => {
    const configFile = join(root, 'build-gates.config.cjs');
    for (const inputs of [{ env: {} }, { env: {}, options: { target: 'E9' } }]) {
      assert.throws(() => resolveBuildGates({ cwd: root, ...inputs }), { configFile });
      await assert.rejects(resolveBuildGatesFresh({ cwd: root, ...inputs }), { configFile });
    }
    assert.throws(() => resolveBuildGates({ cwd: root, env: {}, options: { config: 'missing.cjs' } }),
      error => error.code === 'BG004' && error.configFile === undefined);
  });

  test('validates the config before the target', () => {
    assert.throws(() => resolveBuildGates({ cwd: root, env: {}, options: { config: 'missing.cjs' } }),
      fails('BG004'));
  });
});
