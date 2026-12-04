import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';

import {
  BuildGatesError, configDigest, findConfig, loadConfig, resolveBuildGates, resolveBuildGatesFresh,
  validateConfig,
} from '../src/index.js';

const root = realpathSync(mkdtempSync(join(tmpdir(), 'build-gates-core-config-')));
after(() => rmSync(root, { recursive: true, force: true }));

let counter = 0;
/** Create a fresh directory with the given files. Module paths never repeat. */
function project(files) {
  const dir = join(root, `p${counter++}`);
  for (const [name, contents] of Object.entries(files)) {
    mkdirSync(join(dir, name, '..'), { recursive: true });
    writeFileSync(join(dir, name), typeof contents === 'string' ? contents : JSON.stringify(contents));
  }
  mkdirSync(dir, { recursive: true });
  return dir;
}

const fails = code => error => error instanceof BuildGatesError && error.code === code
  && error.message.startsWith(`[${code}] `);

describe('validateConfig', () => {
  test('accepts unique non-empty names and returns a frozen copy', () => {
    const input = { environments: ['E0', 'e0', ' E1 ', 'prod-eu', 'ünïcode'] };
    const config = validateConfig(input);
    assert.deepEqual(config, input);
    assert.notEqual(config.environments, input.environments);
    assert.ok(Object.isFrozen(config) && Object.isFrozen(config.environments));
  });

  test('treats names as case-sensitive and exact', () => {
    assert.doesNotThrow(() => validateConfig({ environments: ['prod', 'PROD', 'prod '] }));
  });

  for (const [label, value] of [
    ['undefined', undefined],
    ['null', null],
    ['an array', ['E0']],
    ['a string', 'E0'],
    ['missing environments', {}],
    ['non-array environments', { environments: 'E0,E1' }],
    ['an empty set', { environments: [] }],
    ['an empty name', { environments: ['E0', ''] }],
    ['a non-string name', { environments: ['E0', 3] }],
    ['a sparse array', { environments: [, 'E1'] }], // eslint-disable-line no-sparse-arrays
    ['duplicate names', { environments: ['E0', 'E1', 'E0'] }],
    ['an unknown key', { environments: ['E0'], enviroments: ['E1'] }],
  ]) {
    test(`rejects ${label} with BG003`, () => {
      assert.throws(() => validateConfig(value, '/project/build-gates.config.js'), fails('BG003'));
    });
  }

  test('names every duplicate and the config file', () => {
    assert.throws(() => validateConfig({ environments: ['a', 'b', 'a', 'b', 'a'] }, '/x/c.js'),
      { message: /duplicate environment names: "a", "b"\. \(\/x\/c\.js\)/ });
  });
});

describe('configDigest', () => {
  test('is stable for equal configs and differs across names, case, and order', () => {
    const digest = configDigest(validateConfig({ environments: ['E0', 'E1'] }));
    assert.match(digest, /^sha256:[0-9a-f]{64}$/);
    assert.equal(digest, configDigest({ environments: ['E0', 'E1'] }));
    assert.notEqual(digest, configDigest({ environments: ['E0', 'e1'] }));
    assert.notEqual(digest, configDigest({ environments: ['E1', 'E0'] }));
    assert.notEqual(digest, configDigest({ environments: ['E0', 'E1', 'E2'] }));
  });
});

describe('findConfig and loadConfig', () => {
  const environments = ['E0', 'E1'];

  test('loads build-gates.config.js as ESM in a type module package', () => {
    const dir = project({
      'package.json': { type: 'module' },
      'build-gates.config.js': `export default ${JSON.stringify({ environments })};`,
    });
    const found = findConfig({ cwd: dir });
    assert.deepEqual(found, { file: join(dir, 'build-gates.config.js'), kind: 'module' });
    assert.deepEqual(loadConfig(found), { environments });
  });

  test('loads build-gates.config.js as CommonJS without a type module package', () => {
    const dir = project({ 'build-gates.config.js': `module.exports = ${JSON.stringify({ environments })};` });
    assert.deepEqual(loadConfig(findConfig({ cwd: dir })), { environments });
  });

  test('loads .mjs and .cjs configs', () => {
    const mjs = project({ 'build-gates.config.mjs': `export default { environments: ['M'] };` });
    const cjs = project({ 'build-gates.config.cjs': `module.exports = { environments: ['C'] };` });
    assert.deepEqual(loadConfig(findConfig({ cwd: mjs })), { environments: ['M'] });
    assert.deepEqual(loadConfig(findConfig({ cwd: cjs })), { environments: ['C'] });
  });

  test('loads the package.json key', () => {
    const dir = project({ 'package.json': { name: 'app', 'build-gates': { environments } } });
    const found = findConfig({ cwd: dir });
    assert.deepEqual(found, { file: join(dir, 'package.json'), kind: 'package.json' });
    assert.deepEqual(loadConfig(found), { environments });
  });

  test('searches parent directories and stops at the nearest config', () => {
    const dir = project({
      'build-gates.config.mjs': `export default { environments: ['outer'] };`,
      'packages/app/package.json': { name: 'app' },
      'packages/app/src/index.js': '',
      'packages/lib/build-gates.config.mjs': `export default { environments: ['inner'] };`,
    });
    assert.equal(findConfig({ cwd: join(dir, 'packages/app/src') }).file,
      join(dir, 'build-gates.config.mjs'));
    assert.equal(findConfig({ cwd: join(dir, 'packages/lib') }).file,
      join(dir, 'packages/lib/build-gates.config.mjs'));
  });

  test('rejects more than one config source in a directory with BG005', () => {
    const files = project({
      'build-gates.config.js': 'module.exports = {};',
      'build-gates.config.cjs': 'module.exports = {};',
    });
    const withPackage = project({
      'package.json': { 'build-gates': { environments } },
      'build-gates.config.mjs': 'export default {};',
    });
    assert.throws(() => findConfig({ cwd: files }), fails('BG005'));
    assert.throws(() => findConfig({ cwd: withPackage }),
      { code: 'BG005', message: /build-gates\.config\.mjs, package\.json/ });
  });

  test('reports BG004 when no config exists up to the filesystem root', () => {
    // Assumes no config in the temporary directory's ancestors.
    const dir = project({ 'package.json': { name: 'no-config' } });
    assert.throws(() => findConfig({ cwd: dir }), fails('BG004'));
  });

  test('uses an explicit config file without discovery', () => {
    const dir = project({
      'build-gates.config.mjs': `export default { environments: ['discovered'] };`,
      'config/e.mjs': `export default { environments: ['explicit'] };`,
      'config/other.json': '{}',
      'config/package.json': { name: 'no-key' },
    });
    assert.deepEqual(loadConfig(findConfig({ cwd: dir, configFile: 'config/e.mjs' })),
      { environments: ['explicit'] });
    assert.throws(() => findConfig({ cwd: dir, configFile: 'config/missing.mjs' }), fails('BG004'));
    assert.throws(() => findConfig({ cwd: dir, configFile: 'config/package.json' }), fails('BG004'));
    assert.throws(() => findConfig({ cwd: dir, configFile: 'config/other.json' }), fails('BG006'));
  });

  test('reports load failures with BG006', () => {
    const cases = {
      syntax: { 'build-gates.config.mjs': 'export default {' },
      throws: { 'build-gates.config.cjs': `throw new Error('boom');` },
      noDefault: { 'build-gates.config.mjs': `export const environments = ['E0'];` },
      topLevelAwait: { 'build-gates.config.mjs': `export default await Promise.resolve({});` },
      badPackageJson: { 'package.json': '{ "build-gates": ' },
    };
    for (const [label, files] of Object.entries(cases)) {
      const dir = project(files);
      assert.throws(() => loadConfig(findConfig({ cwd: dir })), fails('BG006'), label);
    }
    const tla = project(cases.topLevelAwait);
    assert.throws(() => loadConfig(findConfig({ cwd: tla })), { message: /top-level await/ });
  });
});

describe('resolveBuildGatesFresh', () => {
  const sources = {
    'build-gates.config.mjs': names => `export default { environments: ${JSON.stringify(names)} };`,
    'build-gates.config.js': names => `module.exports = { environments: ${JSON.stringify(names)} };`,
    'build-gates.config.cjs': names => `module.exports = { environments: ${JSON.stringify(names)} };`,
    'package.json': names => JSON.stringify({ 'build-gates': { environments: names } }),
  };
  for (const [name, write] of Object.entries(sources)) {
    test(`sees edits to ${name} that the cached loader does not`, async () => {
      const dir = project({ [name]: write(['E2', 'E3']) });
      const inputs = { cwd: dir, options: { target: 'E3' }, env: {} };
      const before = resolveBuildGates(inputs);
      writeFileSync(join(dir, name), write(['E3', 'E4']));
      const after = await resolveBuildGatesFresh(inputs);
      assert.deepEqual(after.config.environments, ['E3', 'E4']);
      assert.notEqual(after.cacheKey, before.cacheKey);
      if (name !== 'package.json') {
        assert.deepEqual(resolveBuildGates(inputs).config.environments,
          name.endsWith('.mjs') ? ['E2', 'E3'] : ['E3', 'E4'], 'sync loads keep Node module caching');
      }
      writeFileSync(join(dir, name), write(['E4']));
      await assert.rejects(resolveBuildGatesFresh(inputs), { code: 'BG002' });
    });
  }

  for (const name of ['build-gates.config.cjs', 'build-gates.config.mjs']) {
    test(`sees edits to ${name} reached through a symlinked directory`, async () => {
      const real = project({ [name]: sources[name](['E2', 'E3']) });
      const link = join(root, `link${counter++}`);
      symlinkSync(real, link, 'dir');
      const inputs = { cwd: link, options: { target: 'E3' }, env: {} };
      assert.deepEqual(resolveBuildGates(inputs).config.environments, ['E2', 'E3']);
      writeFileSync(join(real, name), sources[name](['E3', 'E4']));
      assert.deepEqual((await resolveBuildGatesFresh(inputs)).config.environments, ['E3', 'E4']);
    });
  }

  test('rejects top-level await like the synchronous loader, without evaluating it', async () => {
    const configs = {
      'build-gates.config.mjs': "export default await Promise.resolve({ environments: ['E3'] });",
      'build-gates.config.js': "export default await new Promise(() => {});",
    };
    for (const [name, source] of Object.entries(configs)) {
      const dir = project({ 'package.json': { type: 'module' }, [name]: source });
      const inputs = { cwd: dir, options: { target: 'E3' }, env: {} };
      assert.throws(() => resolveBuildGates(inputs), { code: 'BG006', message: /top-level await/ });
      await assert.rejects(resolveBuildGatesFresh(inputs), { code: 'BG006', message: /top-level await/ });
    }
    const loop = project({ 'build-gates.config.mjs':
      "for await (const x of []) {}\nexport default { environments: ['E3'] };" });
    await assert.rejects(resolveBuildGatesFresh({ cwd: loop, env: {} }), { code: 'BG006' });
    const nested = project({ 'build-gates.config.mjs':
      "const f = async () => { await 0; };\nexport default { environments: ['E3'] };" });
    assert.equal((await resolveBuildGatesFresh({ cwd: nested, options: { target: 'E3' }, env: {} })).target, 'E3');
  });

  test('reports BG006 for a broken or default-less module', async () => {
    const broken = project({ 'build-gates.config.mjs': 'export default {' });
    const noDefault = project({ 'build-gates.config.mjs': 'export const environments = [];' });
    await assert.rejects(resolveBuildGatesFresh({ cwd: broken, env: {} }), { code: 'BG006' });
    await assert.rejects(resolveBuildGatesFresh({ cwd: noDefault, env: {} }), { code: 'BG006' });
  });
});
