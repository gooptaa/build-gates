// Production evidence for build-gates/jest (TEST-001). Installs the packed
// package into a copy of examples/jest and runs the Jest CLI with Babel,
// SWC and ts-jest after Build Gates, in CommonJS and ESM modes. Every run shares one
// Jest cache, so a stale cache entry, after a target, config, or group
// change, would show up as a wrong result.
import assert from 'node:assert/strict';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import {
  allNames, cleanEnv, configSource, createRoot, groupConfig, groupedCheckout, prepareConsumer, resolutionError,
  runIn, installTeamLibrary,
} from '../support.mjs';
import { spec, toolSpec } from '../hosts.mjs';

// Plain output to match against: Jest colors it in CI even without a TTY.
const baseEnv = { ...cleanEnv(), NO_COLOR: '1' };
delete baseEnv.FORCE_COLOR;
const root = await createRoot('jest');
const run = runIn(root, baseEnv);
const configFile = join(root, 'build-gates.config.js');
const sourceFile = join(root, 'src/checkout.ts');
const bothPassed = /Tests:\s+2 passed, 2 total/;
// The suite that uses Build Gates fails to load; the unrelated one passes.
const oneFailed = /Test Suites:\s+1 failed, 1 passed, 2 total/;
let jest;

const tsJestOptions = (esm, isolatedModules = true) => ({
  useESM: esm, diagnostics: false,
  tsconfig: { isolatedModules, target: 'es2022', module: esm ? 'esnext' : 'commonjs', moduleResolution: 'bundler', allowImportingTsExtensions: true, noEmit: false },
});
const downstreams = {
  babel: { transformer: 'babel-jest' },
  swc: { transformer: '@swc/jest', transformerOptions: { jsc: { parser: { syntax: 'typescript' } } } },
  // ts-jest is CommonJS compiled from an ES module: its transformer is one
  // `default` further in (#166).
  tsJest: { transformer: 'ts-jest', transformerOptions: esm => tsJestOptions(esm) },
  custom: { transformer: './custom-transformer.cjs', transformerOptions: { module: 'commonjs' } },
};

async function prepare() {
  await prepareConsumer({
    root, run, example: 'jest',
    files: ['src', 'build-gates.config.js', 'babel.config.json', 'jest.config.js', 'jest.swc.config.js'],
    packages: [spec('jest'), ...['@babel/core', '@babel/preset-env', '@babel/preset-typescript', '@swc/core', '@swc/jest', 'ts-jest', 'typescript'].map(toolSpec)],
  });
  jest = join(root, 'node_modules/jest/bin/jest.js');
  // A module that throws on the same line as a replaced call, for stack traces.
  await writeFile(join(root, 'src/boom.ts'),
    "import { env } from 'build-gates/compile-time';\n\nif (env('E3')) throw new Error('boom');\n");
  // A transformer exported as a plain object, with no factory, that reads its
  // options from transformerConfig in process, as Jest documents.
  await writeFile(join(root, 'custom-transformer.cjs'), [
    "const { transformSync } = require('@swc/core');",
    'module.exports = {',
    '  process(source, filename, { transformerConfig }) {',
    "    if (!transformerConfig.module) throw new Error('custom transformer: missing module option');",
    '    return transformSync(source, {',
    "      filename, sourceMaps: 'inline', jsc: { parser: { syntax: 'typescript' } },",
    '      module: { type: transformerConfig.module },',
    '    });',
    '  },',
    '};',
  ].join('\n'));
  await writeFile(join(root, 'boom.test.ts'),
    "test('imports the module', async () => { await import('./src/boom.ts'); });\n");
}

/** A Jest config for one profile, as JSON on the command line. */
function jestConfig({ downstream, esm, gates = true, transformIgnorePatterns, testMatch = ['<rootDir>/src/**/*.test.ts'], options }) {
  const { transformer, transformerOptions: given } = downstreams[downstream];
  const transformerOptions = options ?? (typeof given === 'function' ? given(esm) : given);
  return JSON.stringify({
    rootDir: root,
    testEnvironment: 'node',
    testMatch,
    ...(transformIgnorePatterns && { transformIgnorePatterns }),
    cacheDirectory: join(root, '.jest-cache'),
    extensionsToTreatAsEsm: esm ? ['.ts'] : [],
    transform: {
      '\\.[jt]sx?$': gates
        ? ['build-gates/jest', { transformer, ...(transformerOptions && { transformerOptions }) }]
        : [transformer, transformerOptions ?? {}],
    },
  });
}

function jestRun(profile, { target, fails, env = {}, ...options } = {}) {
  return run([
    ...(profile.esm ? ['--experimental-vm-modules'] : []),
    jest, '--ci', '--config', jestConfig({ ...profile, ...options }),
  ], { env: { ...(target === undefined ? {} : { BUILD_GATES_TARGET: target }), ...env }, fails }).output;
}

/** Issue #155: the pattern the guide gives for an installed library, in pnpm's layout. */
async function verifyPackages() {
  await installTeamLibrary(root);
  // Jest runs a "type": "module" package as an ES module only in its ESM mode.
  const manifest = join(root, 'node_modules/@acme/ui/package.json');
  await writeFile(manifest, (await readFile(manifest, 'utf8')).replace('"type":"module",', ''));
  await writeFile(join(root, 'packages.test.ts'), "import { ui } from '@acme/ui';\n\n" +
    "test('the library is compiled', () => {\n" +
    "  expect(ui()).toBe(process.env.BUILD_GATES_TARGET === 'E3' ? 'ui for E3' : 'ui for another target');\n});\n");
  const testMatch = ['<rootDir>/packages.test.ts'];
  for (const downstream of ['babel', 'swc']) {
    const profile = { downstream, esm: false, testMatch };
    for (const target of ['E2', 'E3']) {
      assert.match(jestRun(profile, { target, testMatch, transformIgnorePatterns: ['/node_modules/(?!(\\.pnpm|@acme/ui)/)'] }),
        /Tests:\s+1 passed, 1 total/);
    }
    jestRun(profile, { target: 'E3', testMatch, fails: /Test Suites:\s+1 failed/ });
    // The same run with Build Gates removed.
    jestRun(profile, { target: 'E3', testMatch, transformIgnorePatterns: ['/node_modules/(?!(\\.pnpm|@acme/ui)/)'], gates: false, fails: resolutionError });
  }
}

async function verifyCustom() {
  const profile = { downstream: 'custom', esm: false };
  for (const target of ['E2', 'E3']) {
    const output = jestRun(profile, { target });
    assert.match(output, bothPassed, target);
    assert.doesNotMatch(output, /\[BG007\]/);
  }

  // A stray BUILD_GATES_CLI_TARGET outranks BUILD_GATES_TARGET: the test,
  // which expects E2, gets code compiled for E3. The run says why (#63).
  const output = jestRun(profile, { target: 'E2', env: { BUILD_GATES_CLI_TARGET: 'E3' }, fails: oneFailed });
  assert.match(output, /\[BG007\] Build Gates: the target "E3" from the BUILD_GATES_CLI_TARGET environment variable overrides "E2" from the BUILD_GATES_TARGET[^]*env -u BUILD_GATES_CLI_TARGET -u BUILD_GATES_TARGET/);
}

/**
 * Without isolatedModules, ts-jest's type checker reads a file it has not seen
 * from disk, not the code it is given (#166). A test file that calls env() then
 * keeps the import, which fails to load: it never runs with a wrong branch.
 */
async function verifyTypeChecked() {
  await writeFile(join(root, 'own.test.ts'), [
    "import { env } from 'build-gates/compile-time';",
    "test('own', () => { expect(env('E3') ? 'E3' : 'other').toBe('E3'); });",
  ].join('\n'));
  const testMatch = ['<rootDir>/own.test.ts'];
  const profile = { downstream: 'tsJest', esm: false, testMatch };
  assert.match(jestRun(profile, { target: 'E3' }), /Tests:\s+1 passed/);
  jestRun(profile, { target: 'E3', options: tsJestOptions(false, false), fails: /Cannot find module 'build-gates\/compile-time'/ });
}

async function verifyProfile(profile) {
  // E2 and E3, each run twice against the shared cache.
  for (const target of ['E2', 'E3', 'E2', 'E3']) assert.match(jestRun(profile, { target }), bothPassed, target);

  // A missing or unknown target fails the tests that use Build Gates only.
  for (const [target, code] of [[undefined, 'BG001'], ['E9', 'BG002'], ['e3', 'BG002']]) {
    const output = jestRun(profile, { target, fails: new RegExp(`\\[${code}\\]`) });
    assert.match(output, oneFailed, `${target}: unrelated test`);
  }

  // Without build-gates/jest, the import has no runtime module.
  jestRun(profile, { target: 'E3', gates: false, fails: resolutionError });

  // A compiler diagnostic names the file and line, after the cache held a
  // passing compile of the same file for the same target.
  await writeFile(configFile, configSource(['E3']));
  try {
    const source = await readFile(sourceFile, 'utf8');
    const line = source.split('\n').findIndex(text => text.includes("env('E2')")) + 1;
    const output = jestRun(profile, { target: 'E3', fails: /\[BG102\]/ });
    assert.match(output, new RegExp(`src/checkout\\.ts:${line}:\\d+`));
  } finally {
    await writeFile(configFile, configSource(allNames));
  }

  // A group's membership changes the module's result with the same target
  // (ADR 0013): the shared cache must not return the earlier compile. The
  // test expects the new checkout for E3, so it fails once the group no
  // longer includes E3.
  const source = await readFile(sourceFile, 'utf8');
  await writeFile(sourceFile, groupedCheckout(source));
  try {
    await writeFile(configFile, groupConfig(['E3']));
    for (let run = 0; run < 2; run += 1) assert.match(jestRun(profile, { target: 'E3' }), bothPassed, 'group with E3');
    await writeFile(configFile, groupConfig(['E2']));
    assert.match(jestRun(profile, { target: 'E3', fails: /Tests:\s+1 failed/ }),
      /Expected: "new checkout"\s+Received: "classic checkout"/, 'a cached module ignored a group change');
  } finally {
    await writeFile(sourceFile, source);
    await writeFile(configFile, configSource(allNames));
  }

  // `throw` and `new` start at columns 16 and 22 in the source, and 5 columns
  // earlier after Build Gates, so only a chained source map gives these.
  // ts-jest does not read the map it is given: its line is right, and its
  // column is the one after Build Gates.
  const output = jestRun(profile, { target: 'E3', testMatch: ['<rootDir>/boom.test.ts'], fails: /boom/ });
  assert.match(output, profile.downstream === 'tsJest' ? /src\/boom\.ts:3:(?:11|17)\b/ : /src\/boom\.ts:3:(?:16|22)\b/);
}

try {
  await prepare();
  for (const downstream of ['babel', 'swc', 'tsJest']) {
    for (const esm of [false, true]) {
      const name = `${downstreams[downstream].transformer} ${esm ? 'ESM' : 'CommonJS'}`;
      await verifyProfile({ downstream, esm });
      console.log(`jest: ${name} passed every case`);
    }
  }
  await verifyTypeChecked();
  console.log('jest: a test file that calls env() passed through ts-jest with isolatedModules, and failed to load without it');
  await verifyPackages();
  console.log('jest: babel-jest and @swc/jest compiled an installed library that transformIgnorePatterns lets through');
  await verifyCustom();
  console.log('jest: a plain-object transformer that reads transformerConfig passed E2 and E3; a stray BUILD_GATES_CLI_TARGET warned with BG007');
} finally {
  await rm(root, { recursive: true, force: true });
}
