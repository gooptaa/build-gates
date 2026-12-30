import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cp, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import ts from 'typescript';

import { verifyConfigTypes } from '../config-types.mjs';
import { verifyEnvTypes } from '../env-types.mjs';
import { releaseAgeArg } from '../hosts.mjs';
import { packageTarball } from '../support.mjs';
import { bundlers } from './bundlers.mjs';
import fixture from './transform.cjs';

const require = createRequire(import.meta.url);
// The packed Webpack plugin reads the environment; keep the developer's shell out.
delete process.env.BUILD_GATES_TARGET;
const fixturePath = name => fileURLToPath(new URL(name, import.meta.url));
const root = await realpath(await mkdtemp(join(tmpdir(), 'build-gates-rfc-001-')));
const resolutionError = /(?=.*build-gates)(?=.*compile-time)(?=.*(?:resolv|find|export|missing))/i;
const cases = [
  { mode: 'configured', target: 'E2' },
  { mode: 'configured', target: 'E3' },
  { mode: 'omitted', diagnostic: resolutionError },
  // esbuild and Rollup refuse the import at resolution with BG301; Webpack
  // fails to resolve it.
  { mode: 'skipped', target: 'E3', diagnostic: new RegExp(`\\[BG301\\]|${resolutionError.source}`, 'i') },
  { mode: 'configured', diagnostic: /\[BG001\]/ },
  { mode: 'configured', target: 'E99', diagnostic: /\[BG002\]/ },
  { mode: 'configured', target: 'e3', diagnostic: /\[BG002\]/ },
  { mode: 'configured', target: 'E3', config: 'duplicate.config.mjs', diagnostic: /\[BG003\]/ },
  { mode: 'configured', target: 'E3', config: 'missing.config.mjs', diagnostic: /\[BG004\]/ },
  // The sources test E2 and E3, so a config without E3 fails in the compiler.
  { mode: 'configured', target: 'E2', config: 'narrow.config.mjs', diagnostic: /\[BG102\]/ },
];
const label = ({ mode, target, config }) =>
  `${mode} ${target ?? '(no target)'}${config ? ` with ${config}` : ''}`;

function run(args, { diagnostic, env } = {}) {
  const result = spawnSync(process.execPath, args, {
    cwd: root, encoding: 'utf8', env: { ...process.env, ...env }, timeout: 30_000,
  });
  assert.ifError(result.error);
  const output = result.stdout + result.stderr;
  if (diagnostic) {
    assert.ok(Number.isInteger(result.status) && result.status > 0, output);
    assert.match(output, diagnostic);
  } else {
    assert.equal(result.status, 0, output);
  }
  return result.stdout.trim();
}

async function prepareConsumer() {
  const npm = process.env.npm_execpath;
  assert.ok(npm, 'Run this fixture using npm test');
  const tarball = await packageTarball(root, (args, options) => ({ stdout: run(args, options) }));
  await writeFile(join(root, 'package.json'), JSON.stringify({
    name: 'build-gates-rfc-001-consumer', private: true, type: 'module',
  }));
  run([npm, 'install', `./${tarball}`, '--ignore-scripts',
    '--no-audit', '--no-fund', '--no-package-lock', '--engine-strict', releaseAgeArg]);
  for (const name of ['flags.ts', 'index.tsx', 'flags.test.ts']) {
    await cp(fixturePath(name), join(root, name));
  }
  // The consumer's discovered config and an invalid alternative selected by path.
  await writeFile(join(root, 'build-gates.config.js'), [
    "import { defineConfig } from 'build-gates/config';",
    "export default defineConfig({ environments: ['E0', 'E1', 'E2', 'E3'] });",
  ].join('\n'));
  await writeFile(join(root, 'duplicate.config.mjs'),
    "export default { environments: ['E2', 'E3', 'E2'] };");
  await writeFile(join(root, 'narrow.config.mjs'), "export default { environments: ['E2'] };");
  await writeFile(join(root, 'tsconfig.json'), JSON.stringify({
    compilerOptions: {
      strict: true, noEmit: true, target: 'ES2022', jsx: 'preserve',
      allowImportingTsExtensions: true, verbatimModuleSyntax: true, types: [],
      allowJs: true, checkJs: true,
    },
    files: ['index.tsx', 'flags.ts', 'build-gates.config.js'],
  }));
}

async function verifyArtifact(artifact, target) {
  const source = await readFile(artifact, 'utf8');
  assert.ok(!source.includes(fixture.specifier), 'Compile-time import survived');
  assert.doesNotMatch(source, /\benv\s*\(/);
  assert.equal(run([artifact]), `marker-${target}`);
}

async function verifyBundlers() {
  for (const [host, bundle] of Object.entries(bundlers)) {
    for (const [index, scenario] of cases.entries()) {
      const artifact = join(root, `${host}-${index}.cjs`);
      const options = { ...scenario, root, artifact };
      if (scenario.diagnostic) {
        await assert.rejects(() => bundle(options), scenario.diagnostic);
        await assert.rejects(() => stat(artifact), { code: 'ENOENT' });
      } else {
        await bundle(options);
        await verifyArtifact(artifact, scenario.target);
      }
      console.log(`${host}: ${label(scenario)} passed`);
    }
    // Explicit externalization bypasses host resolution even with a missing
    // export. Document the unsupported profile by proving the residual import.
    const artifact = join(root, `${host}-external.cjs`);
    await bundle({ root, artifact, mode: 'omitted', external: true });
    assert.match(await readFile(artifact, 'utf8'), /build-gates\/compile-time/);
  }

  // Observe Rollup's stock behavior before the strict warning policy.
  const artifact = join(root, 'rollup-stock-warning.cjs');
  try {
    await bundlers.rollup({ root, artifact, mode: 'omitted', allowUnresolved: true });
  } catch (error) {
    assert.match(error.message, resolutionError);
    console.log('Rollup with node-resolve: missing export raised a hard error');
    return;
  }
  assert.match(await readFile(artifact, 'utf8'), /build-gates\/compile-time/);
  console.log('Rollup with node-resolve: stock warning policy emitted a residual import');
}

function verifyJest() {
  for (const esm of [false, true]) {
    for (const scenario of cases) {
      const config = {
        rootDir: root,
        testMatch: ['<rootDir>/flags.test.ts'],
        testEnvironment: 'node',
        extensionsToTreatAsEsm: esm ? ['.ts'] : [],
        // The packed build-gates/jest runs before the fixture's TypeScript
        // transpiler. Jest has no include or exclude option of its own, so the
        // skipped case, like the omitted one, runs the transpiler alone.
        transform: { '\\.tsx?$': scenario.mode === 'configured'
          ? ['build-gates/jest', {
            transformer: fixturePath('jest-transformer.cjs'), target: scenario.target, config: scenario.config,
          }]
          : [fixturePath('jest-transformer.cjs'), {}] },
      };
      run([
        ...(esm ? ['--experimental-vm-modules'] : []),
        require.resolve('jest/bin/jest'), '--runInBand', '--no-cache',
        '--config', JSON.stringify(config),
      ], {
        diagnostic: scenario.diagnostic,
        env: { EXPECT_MARKER: `marker-${scenario.target}` },
      });
    }
    console.log(`Jest ${esm ? 'ESM' : 'CommonJS'}: ${cases.length} cases passed`);
  }
}

try {
  await prepareConsumer();
  const tsc = require.resolve('typescript/bin/tsc');
  run([tsc, '-p', '.', '--module', 'esnext', '--moduleResolution', 'bundler']);
  run([tsc, '-p', '.', '--module', 'nodenext', '--moduleResolution', 'nodenext']);
  // The declaration requires at least one name.
  await writeFile(join(root, 'no-name.ts'), "import { env } from 'build-gates/compile-time';\nexport const x = env();\n");
  run([tsc, '--ignoreConfig', '--noEmit', '--strict', '--target', 'ES2022', '--module', 'esnext', '--moduleResolution', 'bundler',
    'no-name.ts'], { diagnostic: /no-name\.ts\(2,18\): error TS2555/ });
  await rm(join(root, 'no-name.ts'));
  console.log(`TypeScript: ${await verifyConfigTypes(root, tsc)}`);
  console.log(`TypeScript: ${await verifyEnvTypes(root, tsc)}`);
  run(['--input-type=module', '-e', `import '${fixture.specifier}'`], { diagnostic: resolutionError });
  run(['--input-type=commonjs', '-e', `require('${fixture.specifier}')`], { diagnostic: resolutionError });
  const source = await readFile(join(root, 'flags.ts'), 'utf8');
  assert.ok(fixture.transpile(source, 'flags.ts').includes(fixture.specifier));
  assert.ok(fixture.transpile(source, 'flags.ts', ts.ModuleKind.CommonJS).includes(fixture.specifier));
  console.log('TypeScript bundler and NodeNext noEmit passed, env() without a name did not; Node ESM and CJS rejected the import');
  const defineConfig = 'console.log(typeof defineConfig, defineConfig({ environments: ["E0"] }).environments[0])';
  assert.equal(run(['--input-type=module', '-e',
    `import { defineConfig } from 'build-gates/config'; ${defineConfig}`]), 'function E0');
  assert.equal(run(['--input-type=commonjs', '-e',
    `const { defineConfig } = require('build-gates/config'); ${defineConfig}`]), 'function E0');
  console.log('Node ESM and CJS loaded build-gates/config');

  await verifyBundlers();
  verifyJest();
} finally {
  await rm(root, { recursive: true, force: true });
}
