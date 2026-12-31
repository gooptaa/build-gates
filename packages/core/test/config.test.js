import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';

import {
  BuildGatesError, configDigest, environmentsOf, findConfig, loadConfig, loadConfigGraph, resolveBuildGates,
  resolveBuildGatesFresh, validateConfig,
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

describe('groups', () => {
  const environments = ['DEV', 'QA', 'E3-A', 'E3-B'];

  test('accepts groups of environments and returns a frozen copy', () => {
    const input = { environments, groups: { E3: ['E3-A', 'E3-B'], TEST: ['QA', 'DEV'], ALL_E3_A: ['E3-A'] } };
    const config = validateConfig(input);
    assert.deepEqual(config, input);
    assert.notEqual(config.groups, input.groups);
    assert.ok(Object.isFrozen(config.groups) && Object.isFrozen(config.groups.E3));
  });

  test('leaves out groups when there are none', () => {
    for (const groups of [undefined, {}]) {
      const config = validateConfig({ environments, groups });
      assert.deepEqual(Object.keys(config), ['environments']);
    }
  });

  test('accepts an object without a prototype and a "__proto__" group from JSON', () => {
    const bare = Object.assign(Object.create(null), { E3: ['E3-A'] });
    assert.deepEqual({ ...validateConfig({ environments, groups: bare }).groups }, { E3: ['E3-A'] });
    const config = validateConfig(JSON.parse('{"environments":["A","B"],"groups":{"__proto__":["A"]}}'));
    assert.deepEqual(Object.keys(config.groups), ['__proto__']);
    assert.deepEqual(environmentsOf(config, '__proto__'), ['A']);
    assert.equal(environmentsOf(config, 'constructor'), undefined);
  });

  for (const [label, groups, message] of [
    ['an array', [['E3-A']], /"groups" must be an object/],
    ['null', null, /"groups" must be an object/],
    ['a string', 'E3', /"groups" must be an object/],
    ['a class instance', new Map([['E3', ['E3-A']]]), /"groups" must be an object/],
    ['a prototype set by __proto__', { __proto__: ['E3-A'] }, /"groups" must be an object/],
    ['an empty group name', { '': ['E3-A'] }, /group names must be non-empty/],
    ['a group named like an environment', { QA: ['DEV'] }, /group "QA" has the name of an environment/],
    ['non-array members', { E3: 'E3-A' }, /"groups"\["E3"\] must be an array/],
    ['an empty group', { E3: [] }, /"groups"\["E3"\] must list at least one environment/],
    ['an empty member', { E3: ['E3-A', ''] }, /"groups"\["E3"\]\[1\] must be a non-empty string/],
    ['a non-string member', { E3: [3] }, /"groups"\["E3"\]\[0\] must be a non-empty string/],
    ['an unknown member', { E3: ['E3-A', 'E3-C'] }, /lists "E3-C", which is not a configured environment/],
    ['a miscased member', { E3: ['e3-a'] }, /lists "e3-a", which is not a configured environment/],
    ['a duplicate member', { E3: ['E3-A', 'E3-B', 'E3-A'] }, /lists "E3-A" more than once/],
    ['a group in a group', { E3: ['E3-A', 'E3-B'], ALL: ['DEV', 'E3'] },
      /"groups"\["ALL"\] lists the group "E3"; groups cannot contain groups/],
    ['a group that lists itself', { E3: ['E3'] }, /lists the group "E3"; groups cannot contain groups/],
  ]) {
    test(`rejects ${label} with BG003`, () => {
      assert.throws(() => validateConfig({ environments, groups }, '/p/c.js'),
        error => fails('BG003')(error) && message.test(error.message) && error.message.includes('(/p/c.js)'));
    });
  }

  test('environmentsOf expands a group and passes an environment through', () => {
    const config = validateConfig({ environments, groups: { E3: ['E3-A', 'E3-B'] } });
    assert.deepEqual(environmentsOf(config, 'E3'), ['E3-A', 'E3-B']);
    assert.deepEqual(environmentsOf(config, 'DEV'), ['DEV']);
    assert.equal(environmentsOf(config, 'E4'), undefined);
    assert.equal(environmentsOf(validateConfig({ environments }), 'E3'), undefined);
  });

  test('loads groups from the package.json key', () => {
    const groups = { E3: ['E3-A', 'E3-B'] };
    const dir = project({ 'package.json': { name: 'app', 'build-gates': { environments, groups } } });
    const resolution = resolveBuildGates({ cwd: dir, env: {}, options: { target: 'E3-B' } });
    assert.deepEqual(resolution.config.groups, groups);
  });
});

describe('configDigest', () => {
  test('is unchanged for a config without groups', () => {
    const digest = 'sha256:ddeae8d87e13f43fca9371f644fc201ac0cbfb36e609d599a77dd6f088624ff6';
    assert.equal(configDigest(validateConfig({ environments: ['E0', 'E3'] })), digest);
    assert.equal(configDigest(validateConfig({ environments: ['E0', 'E3'], groups: {} })), digest);
  });

  test('includes groups, independent of group and member order', () => {
    const environments = ['A', 'B', 'C'];
    const digest = config => configDigest(validateConfig({ environments, ...config }));
    const base = digest({ groups: { X: ['A', 'B'], Y: ['C'] } });
    assert.equal(base, digest({ groups: { Y: ['C'], X: ['B', 'A'] } }));
    assert.notEqual(base, digest({}));
    assert.notEqual(base, digest({ groups: { X: ['A'], Y: ['C'] } }));
    assert.notEqual(base, digest({ groups: { X: ['A', 'B'], Z: ['C'] } }));
    assert.notEqual(base, digest({ groups: { X: ['A', 'B'], Y: ['C'], Z: ['A'] } }));
  });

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

  // Issue #67: a watch session reloads the files the config imports too.
  const importing = {
    esm: {
      'package.json': { type: 'module' },
      'groups.js': "export const early = ['E2'];",
      'extra.json': '{ "late": ["E3"] }',
      'build-gates.config.js': "import { early } from './groups.js';\n" +
        "import extra from './extra.json' with { type: 'json' };\n" +
        "export default { environments: ['E2', 'E3'], groups: { EARLY: early, LATE: extra.late } };",
      edit: ['groups.js', "export const early = ['E3'];"],
    },
    cjs: {
      'groups.cjs': "module.exports = { early: ['E2'] };",
      'extra.json': '{ "late": ["E3"] }',
      'build-gates.config.cjs': "const { early } = require('./groups.cjs');\nconst extra = require('./extra.json');\n" +
        "module.exports = { environments: ['E2', 'E3'], groups: { EARLY: early, LATE: extra.late } };",
      edit: ['groups.cjs', "module.exports = { early: ['E3'] };"],
    },
  };
  for (const [name, { edit: [editFile, edited], ...files }] of Object.entries(importing)) {
    test(`reloads and lists the files a ${name} config imports (#67)`, async () => {
      const dir = project(files);
      const inputs = { cwd: dir, options: { target: 'E3' }, env: {} };
      const configFile = join(dir, Object.keys(files).find(file => file.startsWith('build-gates.config')));
      const before = await resolveBuildGatesFresh(inputs);
      assert.deepEqual(before.config.groups.EARLY, ['E2']);
      assert.deepEqual([...before.dependencies].sort(),
        [configFile, join(dir, editFile), join(dir, 'extra.json')].sort());

      writeFileSync(join(dir, editFile), edited);
      const after = await resolveBuildGatesFresh(inputs);
      assert.deepEqual(after.config.groups.EARLY, ['E3']);
      assert.notEqual(after.cacheKey, before.cacheKey);

      // A broken import fails with BG006 and lists it, so a host can watch it.
      writeFileSync(join(dir, editFile), 'export const early = [');
      await assert.rejects(resolveBuildGatesFresh(inputs),
        error => fails('BG006')(error) && error.dependencies.includes(join(dir, editFile)));
      writeFileSync(join(dir, editFile), edited);
      assert.deepEqual((await resolveBuildGatesFresh(inputs)).config.groups.EARLY, ['E3']);
    });
  }

  test('reuses a load while the config and its imports are unchanged', async () => {
    const dir = project(importing.esm);
    const found = findConfig({ cwd: dir });
    const first = await loadConfigGraph(found);
    assert.equal((await loadConfigGraph(found)).value, first.value, 'reloaded an unchanged config');
    writeFileSync(join(dir, 'extra.json'), '{ "late": ["E2"] }');
    const second = await loadConfigGraph(found);
    assert.notEqual(second.value, first.value);
    assert.deepEqual(second.value.groups.LATE, ['E2']);
  });

  test('sees an imported file that changed while the config was evaluating', async () => {
    // The config rewrites the file it imported, after importing it: the value
    // has the old members and the file the new ones. A hash taken after the
    // load would match the new file and keep the old value.
    const dir = project({
      'package.json': { type: 'module' },
      'groups.js': "export const early = ['E2'];",
      'build-gates.config.js': "import { writeFileSync } from 'node:fs';\nimport { early } from './groups.js';\n" +
        "writeFileSync(new URL('./groups.js', import.meta.url), \"export const early = ['E3'];\");\n" +
        "export default { environments: ['E2', 'E3'], groups: { EARLY: early } };",
    });
    const found = findConfig({ cwd: dir });
    const first = await loadConfigGraph(found);
    assert.deepEqual(first.value.groups.EARLY, ['E2']);
    // The hash a host compares against is the one read, not the file now.
    const now = createHash('sha256').update(readFileSync(join(dir, 'groups.js'))).digest('hex');
    assert.notEqual(first.hashes[join(dir, 'groups.js')], now);
    assert.deepEqual((await loadConfigGraph(found)).value.groups.EARLY, ['E3'], 'kept a value older than its import');
  });

  test('keeps watching an import that was deleted, so restoring it recovers', async () => {
    const dir = project(importing.esm);
    const inputs = { cwd: dir, options: { target: 'E3' }, env: {} };
    const groups = join(dir, 'groups.js');
    await resolveBuildGatesFresh(inputs);
    rmSync(groups);
    await assert.rejects(resolveBuildGatesFresh(inputs),
      error => fails('BG006')(error) && error.dependencies.includes(groups) && error.dependencies.includes(join(dir, 'extra.json')));
    writeFileSync(groups, "export const early = ['E3'];");
    assert.deepEqual((await resolveBuildGatesFresh(inputs)).config.groups.EARLY, ['E3']);
  });

  test('loads a config from a process started with --input-type and --eval', () => {
    const dir = project({ 'build-gates.config.mjs': "export default { environments: ['E3'] };" });
    const index = new URL('../src/index.js', import.meta.url).href;
    const result = spawnSync(process.execPath, ['--input-type=module', '-e',
      `const { resolveBuildGatesFresh } = await import(${JSON.stringify(index)});\n` +
      `console.log((await resolveBuildGatesFresh({ cwd: ${JSON.stringify(dir)}, options: { target: 'E3' }, env: {} })).target);`],
    { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), 'E3');
  });

  test('loads a config under node --watch, and one that sends messages', async () => {
    const dir = project({ 'build-gates.config.mjs':
      "import { parentPort } from 'node:worker_threads'; parentPort?.postMessage(null); export default { environments: ['E3'] };" });
    assert.equal((await resolveBuildGatesFresh({ cwd: dir, options: { target: 'E3' }, env: {} })).target, 'E3');
    const plain = project({ 'build-gates.config.mjs': "export default { environments: ['E3'] };" });
    writeFileSync(join(plain, 'build.mjs'), `const { resolveBuildGatesFresh } = await import(${JSON.stringify(new URL('../src/index.js', import.meta.url).href)});
      try { console.log((await resolveBuildGatesFresh({ cwd: import.meta.dirname, options: { target: 'E3' }, env: {} })).target); }
      finally { process.kill(process.ppid); }`);
    const { stdout, stderr } = spawnSync(process.execPath, ['--watch', join(plain, 'build.mjs')], { encoding: 'utf8', timeout: 30_000 });
    assert.match(stdout, /^E3$/m, stderr);
  });

  test('lists the config alone for a package.json config, and on a validation error', async () => {
    const dir = project({ 'package.json': { 'build-gates': { environments: ['E3'] } } });
    assert.deepEqual((await resolveBuildGatesFresh({ cwd: dir, options: { target: 'E3' }, env: {} })).dependencies,
      [join(dir, 'package.json')]);
    const invalid = project({ ...importing.esm, 'groups.js': "export const early = ['E9'];" });
    await assert.rejects(resolveBuildGatesFresh({ cwd: invalid, options: { target: 'E3' }, env: {} }),
      error => fails('BG003')(error) && error.dependencies.includes(join(invalid, 'groups.js')));
  });

  test('reports BG006 for a config value that is not plain data', async () => {
    const dir = project({ 'build-gates.config.mjs': "export default { environments: ['E3'], f() {} };" });
    await assert.rejects(resolveBuildGatesFresh({ cwd: dir, env: {} }), { code: 'BG006', message: /plain data/ });
  });

  test('reports BG006 for a broken or default-less module', async () => {
    const broken = project({ 'build-gates.config.mjs': 'export default {' });
    const noDefault = project({ 'build-gates.config.mjs': 'export const environments = [];' });
    await assert.rejects(resolveBuildGatesFresh({ cwd: broken, env: {} }), { code: 'BG006' });
    await assert.rejects(resolveBuildGatesFresh({ cwd: noDefault, env: {} }), { code: 'BG006' });
  });
});
